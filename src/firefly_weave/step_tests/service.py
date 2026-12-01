# Copyright 2026 Firefly Software Foundation.
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.
# Author: Firefly Software Foundation
# SPDX-License-Identifier: Apache-2.0
"""Running one step of a saved draft for real: the checks, in order, then one transaction that starts its test run.

Every refusal comes before anything is written. Only the person who started a step test can read or cancel it;
anyone else is told it doesn't exist.
"""

import copy
import json
from dataclasses import dataclass
from datetime import datetime, timedelta
from functools import partial
from typing import Any, cast
from uuid import UUID, uuid4

from pyfly.container import service

from firefly_weave.access.audit import AuditContext
from firefly_weave.access.authorization import AuthorizationService
from firefly_weave.access.models import Principal
from firefly_weave.access.repository import load_principal
from firefly_weave.access.service import audit
from firefly_weave.ai_policy import AIPolicy
from firefly_weave.compiler.api import CompiledArtifact, compile_source
from firefly_weave.compiler.catalog import CatalogSnapshot, FrozenDocument
from firefly_weave.compiler.ir import WorkflowIR
from firefly_weave.connections.repository import ConnectionRepository
from firefly_weave.connections.service import ConnectionService, no_credentials
from firefly_weave.contracts.access import Scope
from firefly_weave.contracts.catalog import Activation, ActivationRequest
from firefly_weave.contracts.connectors import BoundConnection
from firefly_weave.contracts.definitions import load_definition
from firefly_weave.contracts.run_views import RunStepQuery
from firefly_weave.contracts.runtime import StartRunRequest
from firefly_weave.contracts.step_tests import (
    DraftStep,
    StepTestAccepted,
    StepTestRequest,
    StepTestView,
    SynthesizedTest,
)
from firefly_weave.contracts.values import JsonObject
from firefly_weave.definitions.ai import uses_ai, validate_ai_bindings, validate_ai_reserved
from firefly_weave.definitions.models import CatalogError
from firefly_weave.definitions.repository import DefinitionRepository
from firefly_weave.definitions.service import DefinitionService, project_scope
from firefly_weave.operations.execution import execute_pure
from firefly_weave.operations.fact_reads import FactReadRepository, step_of
from firefly_weave.operations.facts import RunStartFacts
from firefly_weave.persistence.idempotency import Idempotency, lock
from firefly_weave.persistence.uow import Transaction, UnitOfWork
from firefly_weave.runtime.kernel import workflow as workflow_ir
from firefly_weave.runtime.service import RuntimeService
from firefly_weave.step_tests.admission import (
    ReleaseChoices,
    Reservation,
    StepTestRefusals,
    busy_refusal,
    confirmation_needed,
    copy_refusal,
    draft_step,
    input_refusal,
    release_pins,
    start_audit,
)
from firefly_weave.step_tests.inputs import draft_refusal
from firefly_weave.step_tests.policy import TestPolicyService
from firefly_weave.step_tests.synthesis import StepTestSynthesizers, agent_tool_pins, test_version
from firefly_weave.step_tests.view import StepTestDetails, step_test_view

# A step test's activation outlives its run's timeout by this much, so its result can still be read.
GRACE = timedelta(seconds=60)


def _not_found() -> CatalogError:
    return CatalogError(404, "WV-NOT-FOUND", "Step test not found")


def _mismatch(message: str = "The saved draft's step doesn't match this request; save and try again") -> CatalogError:
    return CatalogError(422, "WV-STEPTEST-KIND", message)


def _connection(slots: dict[str, str]) -> CatalogError:
    return CatalogError(
        422, "WV-STEPTEST-CONNECTION", "A connection for this step can't be used", result={"slots": slots}
    )


def _checked_copy(artifact: CompiledArtifact, agent: JsonObject | None, catalog: CatalogSnapshot) -> WorkflowIR:
    """The compiled copy's workflow, once it passes what an activation refuses; raises the first refusal.

    Its size follows the catalog's definitions, as its compile's does, so it is read where the compile runs: in a
    worker thread. ``agent`` is the draft's agent step, whose compiled copy decides again what its tools run and
    whether a person reviews their calls; None for any other kind.
    """
    ir = workflow_ir(artifact)
    if agent is not None:
        refused = copy_refusal(ir, agent_tool_pins(agent, catalog)[0])
        if refused is not None:
            raise refused
    validate_ai_reserved(ir)
    return ir


def _ai_refusal(
    ir: WorkflowIR,
    bound: dict[str, BoundConnection],
    policy: AIPolicy | None,
    draft: DraftStep,
    metadata: JsonObject,
    catalog: CatalogSnapshot,
) -> CatalogError | None:
    """Why an AI step can't run on its own, or None: a model the policy doesn't approve raises, then the inputs."""
    validate_ai_bindings(ir.graph.nodes, bound, policy)
    return draft_refusal(draft, metadata, catalog)


@dataclass(frozen=True)
class Admitted:
    draft: DraftStep
    synthesized: SynthesizedTest
    workflow: JsonObject
    artifact: CompiledArtifact
    worker_release_ids: dict[str, UUID]
    connector_release_ids: dict[UUID, UUID]


@service
class StepTestService:
    def __init__(
        self,
        uow: UnitOfWork,
        authorization: AuthorizationService,
        definitions: DefinitionService,
        connections: ConnectionService,
        runtime: RuntimeService,
        policy: TestPolicyService,
        synthesizers: StepTestSynthesizers,
        refusals: StepTestRefusals,
    ) -> None:
        self.uow, self.authorization, self.definitions = uow, authorization, definitions
        self.connections, self.runtime, self.policy, self.synthesizers = connections, runtime, policy, synthesizers
        self.refusals = refusals

    async def admit(
        self,
        actor: Principal,
        scope: Scope,
        request: StepTestRequest,
        activation_id: UUID,
        *,
        context: AuditContext,
        tx: Transaction,
    ) -> Admitted:
        """Every check a step test passes before anything is written, in this order."""
        self.authorization.require(actor, scope, "step.test", context=context)
        # The draft is a project resource: who can't read it can't run its steps.
        self.authorization.require(actor, project_scope(scope), "catalog.read", context=context)
        if not await self.policy.enabled(tx):
            raise CatalogError(403, "WV-STEPTEST-DISABLED", "Test calls are off in this environment")
        self.definitions.registry.require_operational()
        from firefly_weave.step_tests.repository import StepTestRepository

        repository = StepTestRepository(tx)
        workflow = await repository.draft(request.draft_id, request.draft_revision)
        if workflow is None:
            raise CatalogError(404, "WV-NOT-FOUND", "Draft not found")
        step = draft_step(workflow, request.step_id)
        if step is None:
            raise CatalogError(404, "WV-NOT-FOUND", "The saved draft has no such step")
        if (
            step.get("kind") != request.kind
            or step.get("uses") != request.uses
            or (request.kind in {"llm", "agent"} and step.get("profile") != request.profile)
        ):
            raise _mismatch()
        synthesizer = self.synthesizers.for_kind(request.kind)
        if synthesizer is None:
            raise _mismatch("Steps of this kind can't run for real")
        if request.tool_mocks or request.real_tools:
            raise _mismatch("A step test runs every tool as it is; it takes no tool mocks or real tools")
        catalog = await DefinitionRepository(tx).snapshot(await self.definitions.compiler_capabilities(tx))
        draft = DraftStep(workflow, step)
        synthesized = synthesizer.synthesize(request, draft, catalog)

        current = await load_principal(tx.session, actor.id)
        for chosen in request.connections.values():
            self.connections.require_revision(actor, current, scope, chosen, "connection.bind", context)
        declared = cast(JsonObject, cast(JsonObject, synthesized.workflow["spec"])["connections"])
        missing = sorted(slot for slot in declared if slot not in synthesized.slots)
        if missing:
            raise _connection({slot: f"Choose a connection for slot {slot}." for slot in missing})

        uses = cast(str, step["uses"])
        if confirmation_needed(synthesized.side_effect, request.acknowledged_side_effect):
            raise CatalogError(
                409,
                "WV-STEPTEST-CONFIRM",
                "This step changes data; confirm its effect to run it for real",
                result={
                    "side_effect": synthesized.side_effect,
                    "action": uses,
                    "environment": await repository.environment_name(),
                },
            )

        schemas = {name: document.value for name, document in catalog.schemas.items()}
        input_schema = cast(JsonObject, cast(JsonObject, synthesized.workflow["spec"])["inputSchema"])
        refused = await execute_pure(partial(input_refusal, input_schema, synthesized.input, schemas))
        if refused is not None:
            raise refused

        problems: dict[str, str] = {}
        bound: dict[str, BoundConnection] = {}
        for slot, revision_id in synthesized.slots.items():
            try:
                revision = await ConnectionRepository(tx).revision(revision_id)
            except CatalogError:
                problems[slot] = "This connection isn't available in this environment."
                continue
            if revision.connector != cast(JsonObject, declared[slot])["connector"]:
                problems[slot] = "This connection is for another connector."
                continue
            try:
                await self.connections._ready(
                    current, scope, revision, "connection.bind", context, tx, explain=True, resource=str(revision_id)
                )
            except CatalogError as error:
                diagnostics = (error.result or {}).get("diagnostics") if isinstance(error.result, dict) else None
                first = diagnostics[0] if isinstance(diagnostics, list) and diagnostics else None
                problems[slot] = (
                    str(first["message"])
                    if isinstance(first, dict) and "message" in first
                    else "This connection can't be used as configured."
                )
                continue
            bound[slot] = BoundConnection(slot, revision, no_credentials)
        if problems:
            raise _connection(problems)

        final = copy.deepcopy(synthesized.workflow)
        metadata = cast(JsonObject, final["metadata"])
        metadata["version"] = test_version(cast(str, metadata["version"]), activation_id)
        validators = self.definitions.registry.action_validators()
        compiled = await execute_pure(
            partial(compile_source, final, format="object", catalog=catalog, action_validators=validators)
        )
        if not compiled.ok or compiled.artifact is None:
            raise _mismatch("This step can't run on its own as saved; save the draft and try again")
        # What an activation refuses, a step test refuses too, before it asks which release runs the step.
        agent = step if request.kind == "agent" else None
        ir = await execute_pure(partial(_checked_copy, compiled.artifact, agent, catalog))
        if uses_ai(ir.graph.nodes):
            # The policy file is read here, as an activation reads it; the checks that use it run in a worker thread.
            policy = self.definitions.ai_policy.current()
            refused = await execute_pure(partial(_ai_refusal, ir, bound, policy, draft, metadata, catalog))
            if refused is not None:
                raise refused
        needed = await repository.release_choices(compiled.artifact)
        pinned = release_pins(needed, {str(key): value for key, value in request.releases.items()})
        if isinstance(pinned, ReleaseChoices):
            raise CatalogError(422, "WV-STEPTEST-RELEASE", pinned.message(), result=pinned.result())
        executable = compiled.artifact.executable
        worker_release_ids: dict[str, UUID] = {}
        connector_release_ids: dict[UUID, UUID] = {}
        for reference, release in pinned.pins.items():
            connector = next(
                (
                    d
                    for d in cast(list[JsonObject], executable["dependencies"])
                    if d["kind"] == "Connector" and d["reference"] == reference
                ),
                None,
            )
            if connector is None:
                worker_release_ids[reference.partition("@")[0]] = release
                continue
            version = await repository.connector_version(cast(str, connector["digest"]))
            if version is None:
                raise CatalogError(422, "WV-STEPTEST-RELEASE", f"No connector version here matches {reference}.")
            connector_release_ids[version] = release
        return Admitted(draft, synthesized, final, compiled.artifact, worker_release_ids, connector_release_ids)

    async def start(
        self,
        actor: Principal,
        scope: Scope,
        request: StepTestRequest,
        idempotency_key: str,
        *,
        context: AuditContext,
    ) -> StepTestAccepted:
        """Write the synthetic version, the test activation and its details, and start the test run, all at once.

        The limit is checked first, and the start holds a place in it from then on, so concurrent starts count each
        other. Then every check of the step and both compiles run in a transaction that holds no lock, so a slow
        check never holds the project. A start that ends in any refusal or error counts toward the limit; an
        accepted one is counted by the database once it is written. The limit is checked again under the person's
        lock before anything is written, with whether test calls are still on.
        """
        from firefly_weave.step_tests.repository import StepTestRepository

        # A stored answer goes only to someone who may still test steps here, as a run start's replay does.
        self.authorization.require(actor, scope, "step.test", context=context)
        activation_id = uuid4()
        environment = cast(UUID, scope.environment_id)
        reservation: Reservation | None = None
        written = False
        try:
            # Nothing is written here, so the transaction neither waits for nor holds the project's lock.
            async with self.uow.open(scope, admission=False) as tx:
                replay = Idempotency(
                    tx, actor.id, f"step_test.start:{environment}", idempotency_key, request.model_dump(mode="json")
                )
                prior = await replay.replay()
                if prior is not None:
                    return StepTestAccepted.model_validate_json(json.dumps(prior))
                repository = StepTestRepository(tx)
                now = await repository.now()
                reservation = await self._reserve(repository, actor, environment, now)
                admitted = await self.admit(actor, scope, request, activation_id, context=context, tx=tx)
            accepted, written = await self._write(
                actor, scope, request, idempotency_key, activation_id, admitted, context
            )
            return accepted
        finally:
            if reservation is not None:
                # A start answered by another's write compiled all the same, so it counts as a refusal does.
                if written:
                    reservation.release()
                else:
                    reservation.refuse()

    async def _write(
        self,
        actor: Principal,
        scope: Scope,
        request: StepTestRequest,
        idempotency_key: str,
        activation_id: UUID,
        admitted: Admitted,
        context: AuditContext,
    ) -> tuple[StepTestAccepted, bool]:
        """The second transaction of a start: the checks that may have changed, then every write and the run.

        Returns the answer and whether this start wrote it; False when a start with the same key wrote it first.
        """
        from firefly_weave.step_tests.repository import StepTestRepository

        environment = cast(UUID, scope.environment_id)
        # A person's starts here queue for each other before the project's lock: a start that holds the project
        # longer than that lock's wait is then counted, not answered with a capacity refusal.
        async with self.uow.open(scope, resource=f"step-test:{actor.id}:{environment}") as tx:
            replay = Idempotency(
                tx, actor.id, f"step_test.start:{environment}", idempotency_key, request.model_dump(mode="json")
            )
            prior = await replay.replay()
            if prior is not None:
                return StepTestAccepted.model_validate_json(json.dumps(prior)), False
            # What may have changed since the checks: whether test calls are on.
            if not await self.policy.enabled(tx):
                raise CatalogError(403, "WV-STEPTEST-DISABLED", "Test calls are off in this environment")
            repository = StepTestRepository(tx)
            # Concurrent starts by the same person in this environment count each other.
            await lock(tx, f"step-test:{actor.id}:{environment}")
            await self._limit(repository, actor, environment, await repository.now())
            version_id = uuid4()
            definition_digest = FrozenDocument.from_value(
                load_definition(admitted.workflow).model_dump(by_alias=True)
            ).digest
            await repository.insert_version(version_id, admitted.workflow, admitted.artifact, definition_digest)
            activation_request = ActivationRequest(
                scope=scope,
                version_id=version_id,
                artifact_digest=admitted.artifact.digest,
                connection_revision_ids=admitted.synthesized.slots,
                connector_release_ids=admitted.connector_release_ids,
                worker_release_ids=admitted.worker_release_ids,
            )
            pins = await self.definitions.execution_readiness(
                actor, scope, activation_request, admitted.artifact, capability="step.test", context=context, tx=tx
            )
            activation = Activation(
                id=activation_id,
                revision=1,
                name="test-" + activation_id.hex[:12],
                request=activation_request,
                connector_execution_pins=pins,
            )
            await repository.insert_activation(activation)
            now = await repository.now()
            expires_at = now + timedelta(seconds=admitted.synthesized.timeout_seconds) + GRACE
            await repository.insert_details(
                activation_id,
                actor.id,
                draft=request.draft_id,
                draft_revision=request.draft_revision,
                step_id=request.step_id,
                side_effect=admitted.synthesized.side_effect,
                acknowledged=request.acknowledged_side_effect,
                created_at=now,
                expires_at=expires_at,
            )
            run = await self.runtime.start(
                actor,
                scope,
                StartRunRequest(activation_id=activation_id, input=admitted.synthesized.input),
                f"step-test:{activation_id}",
                context=context,
                tx=tx,
                start_facts=RunStartFacts(origin="test", test=True),
                capability="step.test",
                test_activation=True,
            )
            await repository.record_run(activation_id, run.id)
            await audit(
                tx.session,
                actor,
                "step_test.start",
                str(activation_id),
                scope=scope,
                capability="step.test",
                context=context.model_copy(update={"run_id": run.id}),
                details=start_audit(request, admitted.synthesized.side_effect, run.id),
            )
            accepted = StepTestAccepted(
                id=activation_id,
                run_id=run.id,
                status="running",
                side_effect=admitted.synthesized.side_effect,
                expires_at=expires_at,
            )
            await replay.save(accepted.model_dump(mode="json"))
            return accepted, True

    async def _reserve(self, repository: Any, actor: Principal, environment: UUID, now: datetime) -> Reservation:
        """The start's place in the limit, or the 429 when the person runs, starts or is refused too many here."""
        running, recent = await repository.busy(actor.id, now)
        return self.refusals.reserve(actor.id, environment, now, running, recent)

    async def _limit(self, repository: Any, actor: Principal, environment: UUID, now: datetime) -> None:
        """429 when the person runs too many step tests here, or started or was refused too many in a minute."""
        running, recent = await repository.busy(actor.id, now)
        busy = busy_refusal(running, [*recent, *self.refusals.recent(actor.id, environment, now)], now)
        if busy is not None:
            raise busy

    async def _owned(self, actor: Principal, scope: Scope, identifier: UUID, tx: Transaction) -> dict[str, Any]:
        from firefly_weave.step_tests.repository import StepTestRepository

        details = await StepTestRepository(tx).details(identifier)
        # Anyone but its creator, administrators included, is told it doesn't exist.
        if details is None or details["principal_id"] != actor.id or details["run_id"] is None:
            raise _not_found()
        return details

    async def _view(self, tx: Transaction, details: dict[str, Any]) -> StepTestView:
        from firefly_weave.step_tests.repository import StepTestRepository

        run_id = cast(UUID, details["run_id"])
        status = await StepTestRepository(tx).run_status(run_id) or "running"
        facts = FactReadRepository(tx)
        rows, _ = await facts.step_rows(run_id, RunStepQuery(step=details["step_id"], limit=1), None)
        step = step_of(rows[0]) if rows else None
        outputs = await facts.outputs(run_id, rows) if rows and status == "succeeded" else {}
        output = outputs.get(rows[0]["instance_key"] or rows[0]["node_id"]) if rows else None
        return step_test_view(
            StepTestDetails(details["activation_id"], run_id, details["side_effect"], details["created_at"]),
            status,
            step,
            output,
        )

    async def read(self, actor: Principal, scope: Scope, identifier: UUID, *, context: AuditContext) -> StepTestView:
        self.authorization.require(actor, scope, "step.test", context=context)
        async with self.uow.open(scope, mutation=False) as tx:
            return await self._view(tx, await self._owned(actor, scope, identifier, tx))

    async def cancel(self, actor: Principal, scope: Scope, identifier: UUID, *, context: AuditContext) -> StepTestView:
        """Cancel a running step test; one that already ended answers as it ended."""
        from firefly_weave.step_tests.repository import StepTestRepository

        self.authorization.require(actor, scope, "step.test", context=context)
        async with self.uow.open(scope) as tx:
            details = await self._owned(actor, scope, identifier, tx)
            status = await StepTestRepository(tx).run_status(cast(UUID, details["run_id"]))
            if status not in {"succeeded", "failed", "cancelled", "timed_out"}:
                await self.runtime.cancel(
                    tx,
                    cast(UUID, details["run_id"]),
                    "Canceled from step details",
                    actor=actor,
                    scope=scope,
                    context=context,
                    capability="step.test",
                )
                await audit(
                    tx.session,
                    actor,
                    "step_test.cancel",
                    str(identifier),
                    scope=scope,
                    capability="step.test",
                    context=context,
                    details={"run_id": str(details["run_id"])},
                )
            return await self._view(tx, details)
