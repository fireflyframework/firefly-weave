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

"""Authorized run orchestration using caller-owned or service-owned transactions."""

import json
from collections.abc import Mapping
from datetime import datetime
from functools import partial
from typing import TYPE_CHECKING, Any, cast
from uuid import UUID, uuid4

from pyfly.container import service

from firefly_weave.access.audit import AuditContext
from firefly_weave.access.authorization import AccessDenied
from firefly_weave.access.models import Principal
from firefly_weave.access.repository import load_principal
from firefly_weave.access.service import audit
from firefly_weave.api.transport import encode_cursor, encode_cursor_v2
from firefly_weave.compiler.api import CompiledArtifact, import_artifact
from firefly_weave.compiler.canonical import canonical_digest
from firefly_weave.compiler.expressions import ExpressionFailure
from firefly_weave.compiler.ir import WorkflowIR
from firefly_weave.contracts.access import Scope
from firefly_weave.contracts.catalog import Activation
from firefly_weave.contracts.human_tasks import ManualControlRequest
from firefly_weave.contracts.instance_keys import node_of
from firefly_weave.contracts.operations import CancelRunRequest, RecordedResolution
from firefly_weave.contracts.run_views import RunListQuery
from firefly_weave.contracts.runtime import (
    CapacityRunAcknowledgment,
    RunCaller,
    RunListFilters,
    RunView,
    StartRunRequest,
    UnavailableRunAcknowledgment,
)
from firefly_weave.contracts.transactions import IN_DOUBT_CODES, TRANSACTION_MESSAGES
from firefly_weave.contracts.values import JsonObject, JsonValue
from firefly_weave.definitions.models import CatalogError
from firefly_weave.definitions.service import DefinitionService
from firefly_weave.operations.execution import execute_pure
from firefly_weave.operations.fact_positions import RunPosition
from firefly_weave.operations.fact_reads import FactReadRepository, unavailable
from firefly_weave.operations.facts import RunStartFacts
from firefly_weave.persistence.idempotency import Idempotency
from firefly_weave.persistence.uow import Transaction
from firefly_weave.runtime.kernel import KernelError, action_schemas, unsettled, validate, validate_action, workflow
from firefly_weave.runtime.kernel import transition_async as transition
from firefly_weave.runtime.models import RunState, RuntimeEvent, TerminalControl
from firefly_weave.runtime.repository import SCOPE, RuntimeRepository
from firefly_weave.runtime.transactions import (
    HELD_INCIDENT,
    TRANSACTION_RULES,
    incident_transaction,
    leftover,
    shapes,
)

if TYPE_CHECKING:
    from firefly_weave.runtime.calls import ChildStart
    from firefly_weave.workers.models import VerifiedTask


def event_hash(event: RuntimeEvent) -> str:
    # Time and sequence are assigned by persistence, never part of caller identity.
    return canonical_digest({"type": event.type, "data": event.data})


def view_of(row: dict[str, Any]) -> RunView:
    from firefly_weave.runtime.admission import require_available

    require_available(row)
    request = row["request"]
    return RunView(
        id=row["id"],
        activation=Activation.model_validate_json(json.dumps(row["activation"])),
        artifact_digest=row["artifact"]["digest"],
        state=RunState.model_validate_json(json.dumps(row["state"])),
        correlation_key=request["correlation_key"],
        business_key=request["business_key"],
        parent_run_id=row.get("parent_run_id"),
        external_effects_may_continue=row["state"]["status"] == "cancelled",
        caller=run_caller(row.get("call_link")),
    )


async def read_view(row: dict[str, Any]) -> RunView:
    """``view_of`` in a worker thread."""
    return await execute_pure(partial(view_of, row))


async def imported(source: Any) -> CompiledArtifact:
    """A stored artifact, imported in a worker thread."""
    return await execute_pure(partial(import_artifact, source))


def _workflow_of(source: Any) -> tuple[CompiledArtifact, WorkflowIR]:
    """An artifact and its workflow, read together in a worker thread."""
    artifact = import_artifact(source)
    return artifact, workflow(artifact)


def _read(row: dict[str, Any]) -> tuple[RunView, CompiledArtifact, WorkflowIR]:
    """A stored run's view, artifact and workflow, read together in a worker thread."""
    view = view_of(row)
    artifact = import_artifact(row["artifact"])
    return view, artifact, workflow(artifact)


def run_caller(link: dict[str, Any] | None) -> RunCaller | None:
    """The call that started a child run, from its stored call link."""
    if not link:
        return None
    from firefly_weave.contracts.instance_keys import instance_view

    view = instance_view(link["node_id"])
    fields = {
        "run_id": str(link["run_id"]),
        "node_id": view.node_id,
        "instance_key": view.instance_key,
        "iteration": view.iteration,
        "generation": link["generation"],
        "mode": link["mode"],
        "depth": link["depth"],
    }
    return RunCaller.model_validate_json(json.dumps(fields))


async def open_doubts(repository: RuntimeRepository, run_id: UUID) -> list[str]:
    """The keys of the run's active incidents in doubt: the ones a person sees and can resolve."""
    rows = await repository.rows(
        f"SELECT incident_key FROM incidents WHERE {SCOPE} AND run_id=:run AND status='active' "
        "AND code=ANY(cast(:codes AS text[])) ORDER BY incident_key",
        run=run_id,
        codes=sorted(IN_DOUBT_CODES),
    )
    return [row["incident_key"] for row in rows]


def refuse_past_doubt(state: RunState, doubts: list[str], *, skip_undo: bool) -> None:
    """Refuse to stop a run past a transaction in doubt, or past the hold of a run too large to undo its transactions:
    only a person who resolves that incident, by Force end among the rest, decides it. An incident that an earlier
    decision left holds no run whose transactions all ended.

    A stop without undoing counts the active incidents (``doubts``), so a run that holds one nobody sees keeps a way
    out; any other stop counts what the run's state holds.
    """
    if skip_undo:
        held = doubts
    else:
        held = [key for key, item in state.incidents.items() if item.code in IN_DOUBT_CODES]
        held += [key for key, record in state.transactions.items() if record.status == "in_doubt"]
    if HELD_INCIDENT in held or (held and unsettled(state)):
        raise CatalogError(409, "WV-TXN-IN-DOUBT", TRANSACTION_MESSAGES["WV-TXN-IN-DOUBT"])


def stopped_resolution(event: RuntimeEvent, reason: str, *, left: bool = False) -> RecordedResolution:
    """What an incident in doubt says once a stop of its run closed it."""
    return RecordedResolution(receipt_id=event.id, kind="terminate", reason=reason, leftover=left)


def decided_by_stop(artifact: JsonObject, before: RunState, after: RunState, doubts: list[str]) -> dict[str, bool]:
    """The incidents in doubt a stop closed, and whether an earlier decision had left each of them."""
    closed = {key: before.incidents[key] for key in doubts if key in before.incidents and key not in after.incidents}
    facts = shapes(workflow(import_artifact(artifact))) if closed else None
    return {key: facts is not None and leftover(facts, before, item) for key, item in closed.items()}


async def decided_by_sql_stop(repository: RuntimeRepository, row: dict[str, Any], doubts: list[str]) -> dict[str, bool]:
    """The incidents in doubt that the stop of a run too large for the kernel closes, all of them, and whether an
    earlier decision had left each. Read from the transactions' records before the stop ends any."""
    from functools import partial

    from firefly_weave.operations.execution import execute_pure

    facts = None
    if doubts and row.get("artifact"):
        try:
            facts = shapes(workflow(await execute_pure(partial(import_artifact, row["artifact"]), control=True)))
        except ValueError:
            facts = None
    if facts is None:
        return dict.fromkeys(doubts, False)
    ended = {
        record["instance_key"]
        for record in await repository.rows(
            f"SELECT instance_key FROM run_transactions WHERE {SCOPE} AND run_id=:run "
            "AND state IN ('reconciled','force_ended')",
            run=row["id"],
        )
    }
    incidents = await repository.rows(
        f"SELECT incident_key,node_id,code FROM incidents WHERE {SCOPE} AND run_id=:run "
        "AND incident_key=ANY(cast(:keys AS text[]))",
        run=row["id"],
        keys=doubts,
    )
    return {
        item["incident_key"]: incident_transaction(facts, item["node_id"], item["code"]) in ended for item in incidents
    }


async def record_stop(
    repository: RuntimeRepository,
    run_id: UUID,
    decided: Mapping[str, bool],
    actor_id: UUID,
    event: RuntimeEvent,
    reason: str,
) -> dict[str, JsonValue]:
    """Record a stop on the incidents in doubt it closed, each with whether an earlier decision had left it; returns
    what the stop's audit row says of them."""
    closed: list[JsonValue] = []
    for left in (False, True):
        keys = [key for key, was in decided.items() if was is left]
        resolution = stopped_resolution(event, reason, left=left)
        closed += await repository.resolve_incidents(run_id, keys, actor_id, event.timestamp, resolution)
    return {"closed": sorted(closed, key=str)} if closed else {}


async def is_test_run(repository: RuntimeRepository, run_id: UUID) -> bool:
    """Whether a run is a step test's: its activation is a test activation."""
    rows = await repository.rows(
        "SELECT a.test FROM runs r JOIN activation_revisions a ON a.tenant_id=r.tenant_id "
        "AND a.project_id=r.project_id AND a.environment_id=r.environment_id AND a.id=r.activation_id "
        "WHERE r.tenant_id=:tenant AND r.project_id=:project AND r.environment_id=:environment AND r.id=:id",
        id=run_id,
    )
    return bool(rows and rows[0]["test"])


@service
class RuntimeService:
    def __init__(self, definitions: DefinitionService) -> None:
        self.definitions = definitions

    def require(self, actor: Principal, scope: Scope, capability: str, context: AuditContext) -> None:
        self.definitions.require(actor, scope, capability, context)
        if scope.environment_id is None:
            raise CatalogError(422, "WV-SCOPE", "Runtime requires an environment")

    async def manual_control(
        self,
        actor: Principal,
        scope: Scope,
        identifier: UUID,
        request: ManualControlRequest,
        idempotency_key: str,
        *,
        paused: bool,
        context: AuditContext,
    ) -> RunView:
        capability = "run.pause" if paused else "run.resume"
        self.require(actor, scope, capability, context)
        async with self.definitions.transaction(scope, None) as tx:
            repository = RuntimeRepository(tx, self.definitions.outbox)
            row = await repository.run(identifier, lock=True)
            actor = await load_principal(tx.session, actor.id)
            self.require(actor, scope, capability, context)
            replay = Idempotency(
                tx,
                actor.id,
                f"{capability}:{scope.environment_id}:{identifier}",
                idempotency_key,
                request.model_dump(mode="json"),
            )
            prior = await replay.replay()
            if prior is not None:
                return RunView.model_validate_json(json.dumps(prior))
            if not paused:
                self.definitions.registry.require_operational()
                await repository.require_work(identifier, row["state"])
            from firefly_weave.runtime.waits import TERMINAL, settle

            await settle(repository, row, terminal_only=True)
            row = await repository.run(identifier)
            view = await read_view(row)
            if view.state.status in TERMINAL or view.state.manual_paused == paused:
                raise CatalogError(409, "WV-RUN-CONTROL", "Run cannot apply this manual control")
            if view.state.control_revision != request.expected_revision:
                raise CatalogError(409, "WV-RUN-CONTROL-REVISION", "Manual control revision changed")
            event = RuntimeEvent(
                id=uuid4(),
                type="paused" if paused else "resumed",
                timestamp=await repository.now(),
                sequence=view.state.accepted_sequence + 1,
                data={
                    "actor_id": str(actor.id),
                    "reason": request.reason,
                    "control_revision": request.expected_revision + 1,
                },
            )
            result = await transition(view.state, event, await imported(row["artifact"]))
            view = view.model_copy(update={"state": result.state})
            await repository.persist(view, event, result, event_hash(event))
            await replay.save(view.model_dump(mode="json"))
            await audit(
                tx.session,
                actor,
                capability,
                str(identifier),
                scope=scope,
                capability=capability,
                context=context,
                details={"reason": request.reason, "control_revision": result.state.control_revision},
            )
            return view

    async def start(
        self,
        actor: Principal,
        scope: Scope,
        request: StartRunRequest,
        idempotency_key: str,
        *,
        context: AuditContext,
        tx: Transaction | None = None,
        not_after: datetime | None = None,
        start_facts: RunStartFacts | None = None,
        child: "ChildStart | None" = None,
        capability: str = "run.start",
        test_activation: bool = False,
    ) -> RunView:
        """Start a run; with ``child``, the child run of a claimed call, linked to its call before its first event.

        A step test starts its own test activation's run under ``step.test`` with ``test_activation``; every other
        start needs ``run.start`` and never finds a test activation.
        """
        if (capability == "step.test") != test_activation or capability not in {"run.start", "step.test"}:
            raise ValueError("A step test's run starts under step.test, and only a step test's run does")
        self.require(actor, scope, capability, context)
        start_facts = start_facts if start_facts is not None else RunStartFacts()
        if not isinstance(start_facts, RunStartFacts):
            raise ValueError("Trusted start facts required")
        async with self.definitions.transaction(scope, tx) as enlisted:
            # Child starts and event starts keep their keys apart from public starts, so no public start can claim a
            # call's key or an event's.
            operation = "call" if child is not None else "event" if start_facts.origin == "event" else "start"
            replay = Idempotency(
                enlisted,
                actor.id,
                f"run.{operation}:{scope.environment_id}",
                idempotency_key,
                request.model_dump(mode="json"),
            )
            prior = await replay.replay()
            if prior is not None:
                from firefly_weave.runtime.admission import require_available

                stored = await RuntimeRepository(enlisted, self.definitions.outbox).run(UUID(prior["id"]))
                await execute_pure(partial(require_available, stored))
                return RunView.model_validate_json(json.dumps(prior))
            self.definitions.registry.require_operational()
            activation, envelope = await self.definitions.runtime_snapshot(
                actor, scope, request.activation_id, context=context, tx=enlisted, test=test_activation
            )
            try:
                artifact, ir = await execute_pure(partial(_workflow_of, envelope))
                pins = await self.definitions.execution_readiness(
                    actor, scope, activation.request, artifact, capability=capability, context=context, tx=enlisted
                )
                if pins != activation.connector_execution_pins:
                    raise ValueError("Connector execution pins changed")
                await execute_pure(partial(validate, ir, ir.schemas[ir.input_schema], request.input))
            except (ValueError, ExpressionFailure) as error:
                raise CatalogError(
                    422, "WV-RUNTIME-INPUT", "Unsupported artifact, readiness or invalid run input"
                ) from error
            repository = RuntimeRepository(enlisted, self.definitions.outbox)
            now = await repository.now()
            if not_after is not None and now >= not_after:
                raise CatalogError(409, "WV-SCHEDULE-STALE", "Occurrence grace expired during admission")
            run_id = uuid4()
            data: dict[str, JsonValue] = {"admission_policy": "classified-v1", "origin": start_facts.origin}
            if any(node.kind == "transaction" for node in ir.graph.nodes):
                # Undo steps name operation keys, which start with the run's ID.
                data["run_id"] = str(run_id)
                data["transaction_rules"] = TRANSACTION_RULES
            if child is not None and child.not_after is not None:
                data["not_after"] = child.not_after.isoformat()
            event = RuntimeEvent(id=uuid4(), type="started", timestamp=now, sequence=1, data=data)
            result = await transition(RunState(input=request.input), event, artifact)
            self.require(await load_principal(enlisted.session, actor.id), scope, capability, context)
            self.definitions.registry.require_operational()
            if not_after is not None and await repository.now() >= not_after:
                raise CatalogError(409, "WV-SCHEDULE-STALE", "Occurrence grace expired during reduction")
            view = RunView(
                id=run_id,
                activation=activation,
                artifact_digest=artifact.digest,
                state=result.state,
                correlation_key=request.correlation_key,
                business_key=request.business_key,
                caller=None
                if child is None
                else run_caller(
                    {
                        "run_id": child.caller_run_id,
                        "node_id": child.node_id,
                        "generation": child.generation,
                        "mode": child.mode,
                        "depth": child.depth,
                    }
                ),
            )
            await repository.insert(
                view, envelope, request, actor.id, start_facts=start_facts, at=now, imported=artifact, ir=ir
            )
            from firefly_weave.files.authority import admit_files, admit_run_files

            if child is None:
                await admit_files(enlisted, view.id, request.input, actor, context=context)
            else:
                # The link exists before the child's first event, so a child that ends in it reaches its call row.
                await repository.execute(
                    "INSERT INTO run_call_links(tenant_id,project_id,environment_id,run_id,caller_run_id,node_id,"
                    "generation,mode,depth) VALUES(:tenant,:project,:environment,:run,:caller,:node,:generation,"
                    ":mode,:depth)",
                    run=view.id,
                    caller=child.caller_run_id,
                    node=child.node_id,
                    generation=child.generation,
                    mode=child.mode,
                    depth=child.depth,
                )
                await admit_run_files(enlisted, child.caller_run_id, view.id, request.input)
            await admit_files(enlisted, view.id, envelope, actor, context=context)
            await repository.persist(view, event, result, event_hash(event))
            await replay.save(view.model_dump(mode="json"))
            await audit(
                enlisted.session,
                actor,
                "run.start",
                str(view.id),
                scope=scope,
                capability=capability,
                context=context.model_copy(update={"run_id": view.id}),
                details=None
                if child is None
                else {"caller_run_id": str(child.caller_run_id), "call": child.node_id, "generation": child.generation},
            )
            return view

    async def read(
        self, actor: Principal, scope: Scope, identifier: UUID, *, context: AuditContext, tx: Transaction | None = None
    ) -> RunView:
        self.require(actor, scope, "run.read", context)
        async with self.definitions.transaction(scope, tx, mutation=False) as enlisted:
            return await read_view(await RuntimeRepository(enlisted, self.definitions.outbox).run(identifier))

    async def calls(
        self,
        actor: Principal,
        scope: Scope,
        identifier: UUID,
        *,
        limit: int = 50,
        cursor: UUID | None = None,
        context: AuditContext,
    ) -> dict[str, Any]:
        """The calls a run made; each names its child run and never carries input or output."""
        if not 1 <= limit <= 100:
            raise CatalogError(422, "WV-PAGE", "A bounded page is required")
        self.require(actor, scope, "run.read", context)
        async with self.definitions.transaction(scope, None, mutation=False) as tx:
            self.require(await load_principal(tx.session, actor.id), scope, "run.read", context)
            repository = RuntimeRepository(tx, self.definitions.outbox)
            await read_view(await repository.run(identifier))
            from firefly_weave.runtime.calls import call_page

            return await call_page(repository, identifier, limit, cursor)

    async def transactions(
        self,
        actor: Principal,
        scope: Scope,
        identifier: UUID,
        *,
        limit: int = 50,
        cursor: tuple[str, str] | None = None,
        context: AuditContext,
    ) -> dict[str, Any]:
        """The transactions a run opened, from their records; each carries keys and states, never values."""
        if not 1 <= limit <= 100:
            raise CatalogError(422, "WV-PAGE", "A bounded page is required")
        self.require(actor, scope, "run.read", context)
        async with self.definitions.transaction(scope, None, mutation=False) as tx:
            self.require(await load_principal(tx.session, actor.id), scope, "run.read", context)
            repository = RuntimeRepository(tx, self.definitions.outbox)
            await read_view(await repository.run(identifier))
            from firefly_weave.runtime.settlement import transaction_page

            return await transaction_page(repository, identifier, limit, cursor)

    async def apply(
        self,
        actor: Principal,
        scope: Scope,
        run_id: UUID,
        event: RuntimeEvent,
        *,
        context: AuditContext,
        tx: Transaction | None = None,
    ) -> RunView:
        self.require(actor, scope, "run.start", context)
        # Worker leases and retries must supply fenced completion/inbox authority before enabling these events.
        # An event DTO or operator grant is never worker-completion proof.
        if event.type != "started":
            raise AccessDenied()
        async with self.definitions.transaction(scope, tx) as enlisted:
            repository = RuntimeRepository(enlisted, self.definitions.outbox)
            row = await repository.run(run_id, lock=True)
            prior = await repository.event(run_id, event.id)
            fingerprint = event_hash(event)
            if prior is not None:
                if prior["request_hash"] != fingerprint:
                    raise CatalogError(409, "WV-EVENT-CONFLICT", "Event ID was used for another payload")
                await read_view(row)
                return RunView.model_validate_json(json.dumps(prior["response"]))
            previous = await read_view(row)
            accepted = event.model_copy(
                update={"sequence": previous.state.accepted_sequence + 1, "timestamp": await repository.now()}
            )
            try:
                result = await transition(previous.state, accepted, await imported(row["artifact"]))
            except KernelError as error:
                raise CatalogError(409, str(error), "Event cannot advance this run") from error
            view = previous.model_copy(update={"state": result.state})
            await repository.persist(view, accepted, result, fingerprint)
            await audit(
                enlisted.session, actor, "run.apply", str(run_id), scope=scope, capability="run.start", context=context
            )
            return view

    async def task_candidates(self, tx: Transaction, release_id: UUID, task_references: list[str]) -> list[UUID]:
        """Internal polling port; workers never query runtime tables."""
        return await RuntimeRepository(tx, self.definitions.outbox).candidates(release_id, task_references)

    async def lock_task(
        self, tx: Transaction, identifier: UUID, *, skip_locked: bool = False
    ) -> tuple[dict[str, Any], dict[str, Any]] | None:
        """All task mutations first lock their run, then their task."""
        return await RuntimeRepository(tx, self.definitions.outbox).locked_task(identifier, skip_locked=skip_locked)

    async def observe_unavailable(self, tx: Transaction, row: dict[str, Any]) -> bool:
        """Whether a scanner must leave this run alone; only legacy evidence records a permanent policy block.

        A run whose IR this platform does not run is skipped without a block, so an upgrade runs it again.
        """
        from firefly_weave.runtime.admission import admission

        decision = await execute_pure(partial(admission, row))
        if decision == "unavailable":
            await RuntimeRepository(tx, self.definitions.outbox).observe_policy_block(row)
        return decision != "available"

    async def set_task_status(
        self, tx: Transaction, identifier: UUID, status: str, *, at: datetime | None = None
    ) -> None:
        await RuntimeRepository(tx, self.definitions.outbox).task_status(identifier, status, at=at)

    async def finish_verified_task(
        self,
        tx: Transaction,
        verified: "VerifiedTask",
        completion_id: UUID,
        output: "JsonValue",
        *,
        failed: bool = False,
        rejection_code: str | None = None,
    ) -> None:
        """Trusted domain port accepting only the lease service's verified, locked attempt."""
        from firefly_weave.contracts.operations import TaskTiming
        from firefly_weave.workers.models import VerifiedTask

        if not isinstance(verified, VerifiedTask) or verified.transaction is not tx:
            raise AccessDenied()
        scope_fields = ("tenant_id", "project_id", "environment_id")
        if (
            any(
                row[field] != getattr(tx.scope, field)
                for row in (verified.run, verified.task, verified.attempt)
                for field in scope_fields
            )
            or verified.task["run_id"] != verified.run["id"]
            or verified.task["id"] != verified.attempt["task_id"]
            or verified.task["payload"]["node_id"] != verified.task["node_id"]
            or verified.task["node_id"] not in verified.run["state"]["active"]
            or verified.task["status"] != "leased"
            or verified.attempt["status"] != "active"
            or verified.checked_at is None
            or verified.checked_at >= verified.attempt["deadline"]
            or verified.checked_at >= verified.attempt["expires_at"]
        ):
            raise AccessDenied()
        tx.session.info["weave_runtime_candidate"] = verified.run["id"]
        repository = RuntimeRepository(tx, self.definitions.outbox)
        previous, artifact, ir = await execute_pure(partial(_read, verified.run))
        key, generation = verified.task["node_id"], verified.attempt["generation"]
        data: dict[str, JsonValue] = {
            "node_id": key,
            "generation": generation,
            **({"code": rejection_code} if rejection_code else {"output": output}),
        }
        kind = "incident_opened" if rejection_code else ("task_failed" if failed else "task_completed")
        participation = verified.task["payload"].get("transaction")
        if participation is not None and participation["phase"] in {"try", "forward"} and failed:
            # Whether the attempt may have applied, judged by the release that claimed it.
            from firefly_weave.runtime.transactions import failure_effect

            action = next(
                d["document"]["spec"]
                for d in verified.run["artifact"]["executable"]["dependencies"]
                if d["kind"] == "Action" and d["digest"] == verified.task["payload"]["action_digest"]
            )
            data["effect"] = failure_effect(
                action,
                output if isinstance(output, dict) else {},
                transaction_aware=verified.attempt["transaction_aware"],
            )
        if participation is not None and rejection_code:
            # The step ran and its output was refused: it failed for good and may have applied.
            kind = "step_failed"
            data.update(outcome="unknown", attempts=generation, effect="unknown")
        event = RuntimeEvent(
            id=completion_id,
            type=kind,  # type: ignore[arg-type]
            data=data,
            timestamp=await repository.now(),
            sequence=previous.state.accepted_sequence + 1,
        )
        if not failed and rejection_code is None:
            from firefly_weave.files.authority import require_task_output_files

            await require_task_output_files(verified, output)
            action = next(
                d
                for d in ir.dependencies
                if d.kind == "Action" and d.digest == verified.task["payload"]["action_digest"]
            )
            from firefly_weave.contracts.definitions import ActionDefinition, load_definition

            definition = cast(ActionDefinition, load_definition(action.document))
            await execute_pure(partial(validate_action, ir, definition, "output", output))
        result = await transition(previous.state, event, artifact)
        from firefly_weave.workers.repository import WorkerRepository

        checked_at = await WorkerRepository(tx).now()
        if checked_at >= min(verified.attempt["expires_at"], verified.attempt["deadline"]):
            raise AccessDenied()
        view = previous.model_copy(update={"state": result.state})
        await repository.persist(
            view,
            event,
            result,
            event_hash(event),
            task_timing=TaskTiming(
                kind="live_admission", checked_at=verified.checked_at, effective_deadline=verified.attempt["deadline"]
            ),
        )
        if rejection_code and event.type == "incident_opened":
            await repository.task_status(verified.task["id"], "incident", at=event.timestamp)
        elif failed:
            await repository.task_status(verified.task["id"], "failed", at=event.timestamp)
        else:
            from firefly_weave.runtime.waits import settle

            await settle(repository, await repository.run(verified.run["id"]))

    def classify_task_output(self, verified: "VerifiedTask", output: "JsonValue") -> str | None:
        from firefly_weave.compiler.ir import ActionNode
        from firefly_weave.compiler.schemas import _Failure
        from firefly_weave.operations.redaction import classify

        ir = workflow(import_artifact(verified.run["artifact"]))
        action = next(
            d for d in ir.dependencies if d.kind == "Action" and d.digest == verified.task["payload"]["action_digest"]
        )
        step = node_of(verified.task["node_id"])
        found = next(n for n in ir.graph.nodes if n.id == step)
        # A confirm, cancel or undo runs its own action, possibly for a called participant: only a step's own
        # action carries a model profile.
        node = found if isinstance(found, ActionNode) and "#" not in verified.task["node_id"] else None
        bundle = {d.reference: d.document for d in ir.dependencies if d.kind == "Schema"}
        try:
            from firefly_weave.contracts.definitions import ActionDefinition, load_definition

            for schema in action_schemas(
                ir, cast(ActionDefinition, load_definition(action.document)), "output", node=node
            ):
                classify(schema, output, bundle)
        except _Failure as error:
            return "WV-SCHEMA-SECRET_VALUE" if error.code == "SECRET_VALUE" else "WV-SCHEMA-CLASSIFICATION"
        return None

    async def task_deadline(self, tx: Transaction, run_id: UUID, deadline: datetime) -> datetime:
        return await RuntimeRepository(tx, self.definitions.outbox).task_deadline(run_id, deadline)

    async def cancel(
        self,
        tx: Transaction,
        run_id: UUID,
        reason: str,
        *,
        actor: Principal,
        scope: Scope,
        context: AuditContext,
        skip_undo: bool = False,
        capability: str = "run.cancel",
    ) -> RunView | UnavailableRunAcknowledgment | CapacityRunAcknowledgment:
        return await self._cancel(
            tx, run_id, reason, actor=actor, scope=scope, context=context, skip_undo=skip_undo, capability=capability
        )

    async def cancel_child(self, tx: Transaction, run_id: UUID, caller_run_id: UUID, *, reason: str = "") -> None:
        """Cancel a child run because its caller ended or its caller's transaction is undone: the caller's call is the
        authority, not a grant.

        The cancellation is audited under the principal the child runs as, with the caller run's ID.
        """
        from firefly_weave.runtime.calls import CALLER_ENDED

        principal = await self._stored_principal(tx, run_id)
        await self._cancel(
            tx,
            run_id,
            reason or CALLER_ENDED,
            actor=principal,
            scope=tx.scope,
            context=AuditContext(),
            caller=caller_run_id,
        )

    @staticmethod
    async def _stored_principal(tx: Transaction, run_id: UUID) -> Principal:
        from sqlalchemy import text

        row = (
            (
                await tx.session.execute(
                    text("SELECT p.id,p.kind FROM runs r JOIN principals p ON p.id=r.principal_id WHERE r.id=:run"),
                    {"run": run_id},
                )
            )
            .mappings()
            .one()
        )
        return Principal(id=row["id"], kind=row["kind"])

    async def _cancel(
        self,
        tx: Transaction,
        run_id: UUID,
        reason: str,
        *,
        actor: Principal,
        scope: Scope,
        context: AuditContext,
        caller: UUID | None = None,
        skip_undo: bool = False,
        capability: str = "run.cancel",
    ) -> RunView | UnavailableRunAcknowledgment | CapacityRunAcknowledgment:
        from firefly_weave.runtime.waits import TERMINAL

        if capability not in {"run.cancel", "step.test"}:
            raise ValueError("A run is cancelled under run.cancel, or its step test's creator under step.test")
        request = CancelRunRequest(reason=reason, skip_undo=skip_undo)
        # A child whose caller ended is cancelled on the caller's authority; everyone else needs run.cancel, or, for
        # a step test's run, step.test, after the step test service checked the person started it.
        if caller is None:
            self.require(actor, scope, capability, context)
        if skip_undo:
            # Stopping without undoing leaves other systems as they are: a reconciler's decision.
            self.require(actor, scope, "transaction.reconcile", context)
        cascade = {} if caller is None else {"caller_run_id": str(caller)}
        async with self.definitions.transaction(scope, tx) as tx:
            repository = RuntimeRepository(tx, self.definitions.outbox)
            from firefly_weave.runtime.terminal_capacity import (
                force_end_transactions,
                hold_transactions,
                oversized_row,
                persist_terminal,
            )

            oversized = await oversized_row(repository, run_id)
            row = oversized or await repository.run(run_id, lock=True)
            if caller is None:
                self.require(await load_principal(tx.session, actor.id), scope, capability, context)
            if capability == "step.test" and not await is_test_run(repository, run_id):
                # step.test reaches a step test's own run only; any other run needs run.cancel.
                raise AccessDenied()
            if skip_undo:
                self.require(await load_principal(tx.session, actor.id), scope, "transaction.reconcile", context)
            skipped = {"skip_undo": True} if skip_undo else {}
            # The incidents in doubt a stop closes say who stopped the run.
            doubts = await open_doubts(repository, run_id)
            if oversized is not None:
                if row["state"]["status"] == "cancelled":
                    return CapacityRunAcknowledgment(
                        id=run_id, status="cancelled", accepted_sequence=row["state"]["accepted_sequence"]
                    )
                event = RuntimeEvent(
                    id=uuid4(),
                    type="cancelled",
                    timestamp=await repository.now(),
                    sequence=row["state"]["accepted_sequence"] + 1,
                    data={"actor_id": str(actor.id), "reason": request.reason, **skipped},
                )
                decided = await decided_by_sql_stop(repository, row, doubts)
                if skip_undo:
                    await force_end_transactions(repository, row, event.timestamp)
                await hold_transactions(repository, row, event)
                capacity_ack = await persist_terminal(repository, row, event, event_hash(event))
                closed = await record_stop(repository, run_id, decided, actor.id, event, request.reason)
                await audit(
                    tx.session,
                    actor,
                    "run.cancel",
                    str(run_id),
                    scope=scope,
                    capability=capability,
                    context=context.model_copy(update={"run_id": run_id}),
                    details={
                        "external_effects_may_continue": True,
                        "reason": request.reason,
                        **skipped,
                        **cascade,
                        **closed,
                    },
                )
                return capacity_ack
            from firefly_weave.runtime.admission import unavailable

            quarantined = unavailable(row)
            previous: RunView | TerminalControl
            if quarantined:
                state = RunState(
                    status=row["state"]["status"], accepted_sequence=row["state"]["accepted_sequence"], unavailable=True
                )
                previous = TerminalControl(id=run_id, scope=scope, state=state)
            else:
                previous = await read_view(row)
            if previous.state.status == "cancelled":
                return (
                    UnavailableRunAcknowledgment(id=run_id, accepted_sequence=previous.state.accepted_sequence)
                    if isinstance(previous, TerminalControl)
                    else previous
                )
            if previous.state.status in TERMINAL:
                raise CatalogError(409, "WV-RUNTIME-TERMINAL", "Historical terminal runs cannot be cancelled")
            if isinstance(previous, RunView):
                # A run this platform withholds takes no decision on its incidents, so stopping it stays the way out.
                refuse_past_doubt(previous.state, doubts, skip_undo=skip_undo)
            if previous.state.ending is not None and isinstance(previous, RunView) and not skip_undo:
                # Already undoing its transactions before it ends.
                return previous.model_copy(update={"pending_undo": True})
            event = RuntimeEvent(
                id=uuid4(),
                type="cancelled",
                timestamp=await repository.now(),
                sequence=previous.state.accepted_sequence + 1,
                data={
                    "actor_id": str(actor.id),
                    **({"code": "WV-LEGACY-UNAVAILABLE"} if quarantined else {"reason": request.reason}),
                    **({} if quarantined else skipped),
                },
            )
            from firefly_weave.runtime.capacity import RuntimeCapacityError

            try:
                result = await transition(
                    previous.state, event, None if quarantined else await imported(row["artifact"])
                )
            except RuntimeCapacityError:
                decided = await decided_by_sql_stop(repository, row, doubts)
                if skip_undo:
                    await force_end_transactions(repository, row, event.timestamp)
                await hold_transactions(repository, row, event)
                capacity_ack = await persist_terminal(repository, row, event, event_hash(event))
                closed = await record_stop(repository, run_id, decided, actor.id, event, request.reason)
                await audit(
                    tx.session,
                    actor,
                    "run.cancel",
                    str(run_id),
                    scope=scope,
                    capability=capability,
                    context=context.model_copy(update={"run_id": run_id}),
                    details={
                        "external_effects_may_continue": True,
                        "reason": request.reason,
                        **skipped,
                        **cascade,
                        **closed,
                    },
                )
                return capacity_ack
            draining = result.state.status not in TERMINAL
            if not draining:
                # Terminal control spends the run's reserve, so a stop works at a full quota. A run that undoes its
                # transactions first is ordinary work until they settle.
                await repository.execute("SELECT weave_control_begin('run',:id)", id=run_id)
            view = previous.model_copy(update={"state": result.state})
            if isinstance(view, RunView):
                # A run that undoes its transactions first leaves nothing of them applied once it ends.
                view = view.model_copy(update={"external_effects_may_continue": not draining, "pending_undo": draining})
            ack = (
                UnavailableRunAcknowledgment(id=run_id, accepted_sequence=result.state.accepted_sequence)
                if quarantined
                else None
            )
            await repository.persist(view, event, result, event_hash(event), safe_response=ack)
            if isinstance(previous, RunView):
                decided = decided_by_stop(row["artifact"], previous.state, result.state, doubts)
                reason = request.reason
            else:
                # Its audit row names the code of the stop instead of a reason, and so do its incidents.
                decided, reason = dict.fromkeys(doubts, False), "WV-LEGACY-UNAVAILABLE"
            closed = await record_stop(repository, run_id, decided, actor.id, event, reason)
            await audit(
                tx.session,
                actor,
                "run.cancel",
                str(run_id),
                scope=scope,
                capability=capability,
                context=context.model_copy(update={"run_id": run_id}),
                details={
                    "external_effects_may_continue": not draining,
                    **({"pending_undo": True} if draining else {}),
                    **({} if quarantined else {"reason": request.reason, **skipped}),
                    **cascade,
                    **closed,
                },
            )
            if ack is not None:
                return ack
            assert isinstance(view, RunView)
            return view

    async def retry_run(
        self,
        tx: Transaction,
        run_id: UUID,
        request: StartRunRequest,
        idempotency_key: str,
        *,
        actor: Principal,
        scope: Scope,
        context: AuditContext,
    ) -> RunView:
        from firefly_weave.runtime.waits import TERMINAL

        self.require(actor, scope, "run.retry", context)
        async with self.definitions.transaction(scope, tx) as tx:
            repository = RuntimeRepository(tx, self.definitions.outbox)
            parent = await repository.run(run_id, lock=True)
            current = await load_principal(tx.session, actor.id)
            self.require(current, scope, "run.retry", context)
            replay = Idempotency(tx, actor.id, f"run.retry:{run_id}", idempotency_key, request.model_dump(mode="json"))
            prior = await replay.replay()
            if prior is not None:
                await read_view(await repository.run(UUID(prior["id"])))
                return RunView.model_validate_json(json.dumps(prior))
            if parent["state"]["status"] not in TERMINAL:
                raise CatalogError(409, "WV-RUNTIME-STATE", "Only a terminal run can create a linked retry")
            # Retry replay is owned by the outer receipt; the nested start gets a fresh identity.
            start_key = str(uuid4())
            # A retry keeps its source's place in a chain of reactions, and spends the same chain's budget.
            source = await repository.rows(
                f"SELECT event_depth,root_event_id FROM run_facts WHERE {SCOPE} AND run_id=:run", run=run_id
            )
            view = await self.start(
                current,
                scope,
                request,
                start_key,
                context=context,
                tx=tx,
                start_facts=RunStartFacts(
                    origin="retry",
                    retried_from_run_id=run_id,
                    event_depth=source[0]["event_depth"] if source else 0,
                    root_event_id=source[0]["root_event_id"] if source else None,
                ),
            )
            await repository.execute(
                "INSERT INTO run_retry_links VALUES(:tenant,:project,:environment,:run,:parent)",
                run=view.id,
                parent=run_id,
            )
            view = view.model_copy(update={"parent_run_id": run_id})
            await replay.save(view.model_dump(mode="json"))
            await audit(
                tx.session,
                actor,
                "run.retry",
                str(view.id),
                scope=scope,
                capability="run.retry",
                context=context.model_copy(update={"run_id": view.id}),
                details={"parent_run_id": str(run_id)},
            )
            return view

    async def list(
        self,
        actor: Principal,
        scope: Scope,
        *,
        limit: int = 50,
        cursor: UUID | None = None,
        filters: RunListFilters | None = None,
        query: RunListQuery | None = None,
        position: RunPosition | UUID | None = None,
        context: AuditContext,
    ) -> dict[str, Any]:
        from firefly_weave.access.repository import load_principal
        from firefly_weave.persistence.paging import PAGE_BYTES

        # The keyword arguments are the original contract: ID order and raw UUID positions in both directions.
        legacy_adapter = query is None
        if query is None:
            values = (filters or RunListFilters()).model_dump(mode="json")
            values["status"] = [values["status"]] if values["status"] is not None else []
            query = RunListQuery.model_validate_json(json.dumps({**values, "limit": limit, "order": "id"}))
            position = cursor
        elif filters is not None or cursor is not None:
            raise ValueError("Use either a query or legacy list arguments")
        if query.order != "id" and isinstance(position, UUID):
            raise ValueError("Chronological order requires a time position")
        if query.order == "id" and isinstance(position, RunPosition):
            raise ValueError("ID order requires an ID position")

        self.require(actor, scope, "run.read", context)
        async with self.definitions.transaction(scope, None, mutation=False) as tx:
            actor = await load_principal(tx.session, actor.id)
            self.require(actor, scope, "run.read", context)
            repository = FactReadRepository(tx)
            rows = await repository.legacy_rows(query, position)
            limit = query.limit
            # Measure the whole visible page before any full run is fetched; the lookahead row is not charged.
            if await repository.page_bytes([row["run_id"] for row in rows[:limit]]) > PAGE_BYTES:
                raise CatalogError(429, "WV-PAGE-LIMIT", "Selected page exceeds the logical byte limit")
            items = []
            for row in rows[:limit]:
                identifier = row["run_id"]
                # Only a policy block withholds a full-run item here; the authoritative read classifies the rest.
                if row["policy_blocked"]:
                    items.append(unavailable(identifier).model_dump(mode="json"))
                    continue
                try:
                    items.append(
                        (await self.read(actor, scope, identifier, context=context, tx=tx)).model_dump(mode="json")
                    )
                except CatalogError as error:
                    # A run waiting for an upgrade (ir_unsupported) is listed like legacy evidence.
                    if error.code not in {"WV-LEGACY-UNAVAILABLE", "WV-IR-UNSUPPORTED"}:
                        raise
                    items.append(
                        {
                            "id": str(identifier),
                            "unavailable": True,
                            "omissions": [{"path": "", "reason": "classification_unavailable"}],
                        }
                    )
            next_cursor = None
            if len(rows) > limit:
                last = rows[limit - 1]
                if query.order == "id":
                    next_cursor = (
                        str(last["run_id"])
                        if legacy_adapter
                        else encode_cursor(scope, query.cursor_collection(), last["run_id"])
                    )
                else:
                    at = last["updated_at"] if query.order == "updated_desc" else last["started_at"]
                    next_cursor = encode_cursor_v2(
                        scope, query.cursor_collection(), at.isoformat() if at else None, str(last["run_id"])
                    )
            return {"items": items, "next_cursor": next_cursor}
