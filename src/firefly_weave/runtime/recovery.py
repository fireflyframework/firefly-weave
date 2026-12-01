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

"""Durable retry scheduling and the minimum run-wide ambiguity barrier."""

from collections.abc import Awaitable, Callable
from datetime import timedelta
from functools import partial
from typing import Any
from uuid import uuid4

from pyfly.container import service

from firefly_weave.access.audit import AuditContext
from firefly_weave.access.authorization import AccessDenied
from firefly_weave.access.models import Principal
from firefly_weave.access.scheduler import _SchedulerScope
from firefly_weave.access.service import AccessService
from firefly_weave.compiler.api import CompiledArtifact, import_artifact
from firefly_weave.compiler.ir import WorkflowIR
from firefly_weave.contracts.access import Scope
from firefly_weave.contracts.ai import TRANSIENT_MODEL_CODES, model_code
from firefly_weave.contracts.operations import TaskTiming
from firefly_weave.contracts.runtime import RecoveryReport, RunView
from firefly_weave.contracts.step_errors import StepOutcome
from firefly_weave.contracts.transactions import split_phase
from firefly_weave.contracts.values import JsonObject
from firefly_weave.definitions.models import CatalogError
from firefly_weave.operations.execution import execute_pure
from firefly_weave.operations.facts import task_fact_update
from firefly_weave.persistence.uow import Transaction
from firefly_weave.runtime.calls import CallService
from firefly_weave.runtime.deadlines import DeadlineService
from firefly_weave.runtime.kernel import error_policy, runs_model, workflow
from firefly_weave.runtime.kernel import transition_async as transition
from firefly_weave.runtime.models import RuntimeEvent
from firefly_weave.runtime.repository import SCOPE, RuntimeRepository
from firefly_weave.runtime.run_failures import FAILED_ITEMS, RunFailures
from firefly_weave.runtime.service import RuntimeService, event_hash, view_of
from firefly_weave.runtime.settlement import UNFINISHED_TASK_STATUSES
from firefly_weave.runtime.step_failures import LEASE_EXPIRED, attempt_outcomes, failure_data, final_failure
from firefly_weave.runtime.transactions import in_transaction, shapes
from firefly_weave.runtime.waits import TERMINAL
from firefly_weave.triggers.event_starts import EventStartService
from firefly_weave.workers.leases import TaskService

# Failure codes recovery may retry, only for read_only, idempotent and idempotency_key actions.
TRANSIENT_FAILURE_CODES = frozenset({"TRANSIENT", "UNAVAILABLE", "RATE_LIMITED", "TIMEOUT"}) | TRANSIENT_MODEL_CODES


async def attempt_history(
    repository: RuntimeRepository, task_id: Any, run_id: Any, node_id: str
) -> tuple[list[int], StepOutcome]:
    """A task's started attempts (one lease row each) and its outcome over them: what each failed attempt reported,
    and ``unknown`` for a lease lost without a report; ``not_started`` when no attempt started."""
    leases = await repository.rows(f"SELECT generation FROM task_leases WHERE {SCOPE} AND task_id=:task", task=task_id)
    reports = await repository.rows(
        f"SELECT coalesce((data->>'generation')::int,0) AS generation,"
        f"coalesce(data->'output'->>'outcome','unknown') AS outcome FROM run_events WHERE {SCOPE} "
        "AND run_id=:run AND type='task_failed' AND data->>'node_id'=:node",
        run=run_id,
        node=node_id,
    )
    generations = sorted(int(lease["generation"]) for lease in leases)
    return generations, attempt_outcomes(generations, {report["generation"]: report["outcome"] for report in reports})


def side_effect(ir: Any, node_id: str, action: str | None = None) -> str:
    """The declared side effect of the action a step instance runs; ``action`` names that action's digest when the
    step runs more than one (an AI agent's turns and tools)."""
    from firefly_weave.compiler.ir import ActionNode
    from firefly_weave.contracts.instance_keys import node_of

    if action is None:
        node = next(n for n in ir.graph.nodes if n.id == node_of(node_id))
        assert isinstance(node, ActionNode)
        action = node.dependency
    dependency = next(d for d in ir.dependencies if d.digest == action and d.kind == "Action")
    return str(dependency.document["spec"]["sideEffect"])


@service
class RecoveryService:
    def __init__(
        self, runtime: RuntimeService, tasks: TaskService, deadlines: DeadlineService, access: AccessService
    ) -> None:
        self.runtime, self.tasks, self.deadlines = runtime, tasks, deadlines
        self.access = access
        self.failures = RunFailures()
        self.calls = CallService(runtime)
        self.event_starts = EventStartService(runtime)

    async def scan(
        self,
        scope: Scope,
        limit: int,
        *,
        actor: Principal | None = None,
        context: AuditContext | None = None,
    ) -> RecoveryReport:
        if actor is None or context is None:
            raise AccessDenied()

        async def authorize(tx: Transaction) -> None:
            for current in (actor, await self.access.load_principal(actor.id, tx=tx)):
                self.runtime.require(current, scope, "run.retry", context)

        return await self._quanta(scope, limit, authorize)

    async def _scan_scheduled(self, authority: _SchedulerScope, limit: int) -> RecoveryReport:
        if not isinstance(authority, _SchedulerScope):
            raise AccessDenied()
        return await self._quanta(authority.scope, limit, authority.verify)

    async def _scan_terminal_scheduled(self, authority: _SchedulerScope, limit: int) -> RecoveryReport:
        if not isinstance(authority, _SchedulerScope):
            raise AccessDenied()
        return await self._quanta(authority.scope, limit, authority.verify, terminal_only=True)

    async def _quanta(
        self,
        scope: Scope,
        limit: int,
        authorize: Callable[[Transaction], Awaitable[None]],
        *,
        terminal_only: bool = False,
    ) -> RecoveryReport:
        if not 1 <= limit <= 100:
            raise ValueError("Bounded recovery page required")
        totals = {name: 0 for name in RecoveryReport.model_fields}
        # Cancelling the children of ended callers is terminal control, so it also runs while starts are refused, and
        # it runs right after due deadlines: stopping work never waits behind task recovery or call starts.
        # Platform events start their workflows last, behind the work of runs already going.
        kinds = (
            ("terminal", "cancel")
            if terminal_only
            else ("deadline", "cancel", "expired", "retry", "dispatch", "event_start")
        )
        for kind in kinds:
            for _ in range(limit):
                try:
                    async with self.runtime.definitions.transaction(scope, None) as tx:
                        await authorize(tx)
                        if kind in {"expired", "retry", "dispatch", "event_start"}:
                            self.runtime.definitions.registry.require_operational()
                        report = await self._item(tx, kind)
                        # An item that failed was put off: the items behind it are still tried.
                        failed = bool(tx.session.info.get(FAILED_ITEMS))
                except CatalogError as error:
                    if error.code == "WV-RUNTIME-LIMIT":
                        continue
                    raise
                for name, value in report.model_dump().items():
                    totals[name] += value
                if not failed and not any(report.model_dump().values()):
                    break
        return RecoveryReport(**totals)

    async def _item(self, tx: Transaction, kind: str) -> RecoveryReport:
        """One quantum of a kind. Task recovery guards the run it locks; the other kinds guard each item they scan."""
        if kind not in {"expired", "retry"}:
            return await self._recover(tx, kind)
        report = await self.failures.guard(tx, kind, None, partial(self._recover, tx, kind))
        return report if report is not None else RecoveryReport()

    async def _recover(self, tx: Transaction, kind: str) -> RecoveryReport:
        limit = 1
        if kind == "dispatch":
            started, rejected = await self.calls.dispatch(tx, 10)
            return RecoveryReport(calls_started=started, calls_rejected=rejected)
        if kind == "event_start":
            started, rejected = await self.event_starts.dispatch(tx, 10)
            return RecoveryReport(event_starts=started, event_starts_rejected=rejected)
        if kind == "cancel":
            return RecoveryReport(calls_cancelled=await self.calls.cancel_children(tx, 10))
        deadlines = (
            await self.deadlines.scan(tx, 1, terminal_only=kind == "terminal")
            if kind in {"terminal", "deadline"}
            else RecoveryReport()
        )
        resumed = incidents = failures = 0
        skip = self.failures.waiting(tx, kind)
        repository = RuntimeRepository(tx, self.runtime.definitions.outbox)
        for identifier in await repository.expired_ready(limit, skip=skip) if kind == "expired" else []:
            locked = await self.runtime.lock_task(tx, identifier, skip_locked=True)
            if locked is None:
                continue
            row, task = locked
            tx.session.info["weave_runtime_candidate"] = row["id"]
            if await self.runtime.observe_unavailable(tx, row):
                continue
            view, artifact, ir = await execute_pure(partial(_read, row))
            # Settlement work also expires while its run is held by another incident.
            if task["status"] != "ready" or (
                view.state.status != "waiting" and not (view.state.status == "suspended" and task["settlement"])
            ):
                continue
            expired: dict[str, Any] = {"node_id": task["node_id"], "code": "WV-TASK-DEADLINE"}
            kind = "incident_opened"
            inside = bool(view.state.transactions) and in_transaction(shapes(ir), task["node_id"])
            if inside or error_policy(ir, task["node_id"]) != "stop":
                # The deadline passed before any worker claimed the latest attempt: it failed for good, and only
                # earlier attempts may have applied, so the outcome is theirs (a lost lease counts as unknown). A
                # transaction already knows what they did; a step that handles its failures takes this one unless
                # that outcome is unknown on a step that changes data and is never retried.
                leases, outcome = await attempt_history(repository, identifier, row["id"], task["node_id"])
                if (
                    inside
                    or final_failure(
                        error_policy(ir, task["node_id"]),
                        side_effect(ir, task["node_id"], task["payload"]["action_digest"]),
                        outcome,
                    )
                    == "handled"
                ):
                    kind = "step_failed"
                    expired = failure_data(
                        task["node_id"], max(leases, default=0), "WV-TASK-DEADLINE", outcome, len(leases)
                    )
                    if inside:
                        expired["effect"] = "none"
            event = RuntimeEvent(
                id=uuid4(),
                type=kind,  # type: ignore[arg-type]
                timestamp=await repository.now(),
                sequence=view.state.accepted_sequence + 1,
                data=expired,
            )
            result = await transition(view.state, event, artifact)
            await repository.persist(view.model_copy(update={"state": result.state}), event, result, event_hash(event))
            if kind == "incident_opened":
                await repository.task_status(identifier, "incident", at=event.timestamp)
                tx.record("step_error", "step.incident", "failed")
            if kind == "step_failed" and not inside:
                failures += 1
            else:
                incidents += 1
        for identifier in await self.tasks.recovery_candidates(tx, limit, skip=skip) if kind == "retry" else []:
            locked = await self.runtime.lock_task(tx, identifier, skip_locked=True)
            if locked is None:
                continue
            row, task = locked
            tx.session.info["weave_runtime_candidate"] = row["id"]
            if task["status"] == "handled":
                continue
            if await self.runtime.observe_unavailable(tx, row):
                continue
            attempt = await self.tasks.recovery_attempt(tx, identifier)
            if attempt is None:
                continue
            if (
                any(
                    item[field] != getattr(tx.scope, field)
                    for item in (row, task, attempt)
                    for field in ("tenant_id", "project_id", "environment_id")
                )
                or task["run_id"] != row["id"]
                or attempt["task_id"] != task["id"]
                or task["payload"]["node_id"] != task["node_id"]
            ):
                raise AccessDenied()
            view, artifact, ir = await execute_pure(partial(_read, row))
            # Another run-wide incident must never be cleared by task recovery.
            node_incident = view.state.incidents.get(f"{task['node_id']}:{attempt['generation']}")
            if view.state.status not in TERMINAL and task["node_id"] not in view.state.active:
                # The run no longer waits for this step (a person ended its transaction, or its branch was stopped):
                # the attempt is retired with nothing to report, so recovery goes on with other work. A task whose
                # incident is still open keeps its status, which lets a person close that incident.
                await self.tasks.retire_attempt(tx, identifier, attempt["generation"])
                if node_incident is None and task["status"] in UNFINISHED_TASK_STATUSES:
                    await repository.task_status(identifier, "cancelled")
                # Counted, because nothing else shows it: a run that lost a step it still needs would wait unseen.
                tx.record("recovery", "recovery.retired", "cancelled")
                continue
            if (
                view.state.status in TERMINAL
                or (node_incident is not None and node_incident.code != "WV-TASK-FAILED")
                or (
                    view.state.status == "suspended"
                    and not view.state.incidents
                    and view.state.incident != "WV-TASK-FAILED"
                )
            ):
                await self.tasks.retire_attempt(tx, identifier, attempt["generation"])
                continue
            now = await repository.now()
            policy = attempt["policy"]
            retry = policy["retry"]
            safe = policy["side_effect"] in {"read_only", "idempotent", "idempotency_key"}
            # An expired lease is a classified transport loss. Explicit failures require a known transient code.
            transient = attempt["status"] == "active"
            failure: dict[str, Any] = {}
            if attempt["status"] == "failed":
                events = await repository.rows(
                    f"SELECT data FROM run_events WHERE {SCOPE} AND run_id=:run "
                    "AND type='task_failed' AND data->>'node_id'=:node "
                    "AND coalesce((data->>'generation')::int,:generation)=:generation ORDER BY sequence DESC LIMIT 1",
                    run=row["id"],
                    node=task["node_id"],
                    generation=attempt["generation"],
                )
                failure = events[0]["data"] if events else {}
                transient = bool(events and events[0]["data"]["output"]["code"] in TRANSIENT_FAILURE_CODES)
            # Only a run that entered a transaction has steps whose failures belong to one.
            facts = shapes(ir) if view.state.transactions else None
            transactional = in_transaction(facts, task["node_id"])
            # A step still in flight when its transaction went back is never tried again: it settles now. Any other
            # step, the one that can't be undone included, keeps its action's retries.
            owner = facts.owner_key(task["node_id"]) if facts is not None else None
            going_back = owner is not None and (
                (record := view.state.transactions.get(owner)) is not None
                and (record.rollback or record.status in {"compensating", "in_doubt"})
            )
            settles = going_back and split_phase(task["node_id"]) is None
            allowed = (
                safe
                and transient
                and not settles
                and attempt["generation"] < retry["maxAttempts"]
                and now < attempt["deadline"]
            )
            delay = min(
                retry["maxDelaySeconds"], retry["initialDelaySeconds"] * 2 ** min(attempt["generation"] - 1, 30)
            )
            next_attempt = (
                now + timedelta(seconds=delay) if delay < (attempt["deadline"] - now).total_seconds() else None
            )
            allowed = allowed and next_attempt is not None
            code = None if allowed else ("WV-TASK-AMBIGUOUS" if not safe else "WV-TASK-RETRIES-EXHAUSTED")
            kind = "recovery_scheduled" if allowed else "incident_opened"
            handled: JsonObject | None = None
            data: dict[str, Any] = {
                "node_id": task["node_id"],
                "generation": attempt["generation"],
                "code": code,
                "next_attempt_at": next_attempt.isoformat() if allowed and next_attempt is not None else None,
            }
            model_failure = model_code(failure.get("output"))
            if not allowed and model_failure is not None and runs_model(ir, task["node_id"]):
                # The incident keeps its code, which says what Operate can do, and names why the model couldn't run.
                data["origin_code"] = model_failure
            if transactional:
                # An expired lease may have applied; a failure says what its release could prove.
                effect = failure.get("effect", "unknown") if attempt["status"] == "failed" else "unknown"
                if allowed:
                    data["effect"] = effect
                else:
                    # It failed for good: its transaction decides what follows, with the worker's own code.
                    reported = failure.get("output", {}).get("code") if failure else None
                    kind = "step_failed"
                    data = {
                        "node_id": task["node_id"],
                        "generation": attempt["generation"],
                        "code": reported or code,
                        "outcome": "unknown" if effect == "unknown" else "failed",
                        "attempts": attempt["generation"],
                        "effect": effect,
                    }
            elif not allowed and (setting := error_policy(ir, task["node_id"])) != "stop":
                # A step that handles its failures takes this one, unless its effect may have happened and it is
                # never retried: then the run stops as it does today, until someone checks the effect.
                leases, outcome = await attempt_history(repository, identifier, row["id"], task["node_id"])
                if final_failure(setting, policy["side_effect"], outcome) == "handled":
                    reported = failure.get("output", {}).get("code") if attempt["status"] == "failed" else None
                    # A failed attempt whose report is missing keeps the incident's own code.
                    last = str(reported or (code if attempt["status"] == "failed" else LEASE_EXPIRED))
                    handled = failure_data(task["node_id"], attempt["generation"], last, outcome, len(leases))
                    kind = "step_failed"
                    data = handled
            event = RuntimeEvent(
                id=uuid4(),
                type=kind,  # type: ignore[arg-type]
                timestamp=now,
                sequence=view.state.accepted_sequence + 1,
                data=data,
            )
            result = await transition(view.state, event, artifact)
            await repository.persist(
                view.model_copy(update={"state": result.state}),
                event,
                result,
                event_hash(event),
                task_timing=TaskTiming(
                    kind="recovery_decision", checked_at=now, effective_deadline=attempt["deadline"]
                ),
            )
            await self.tasks.retire_attempt(tx, identifier, attempt["generation"])
            # Releasing the barrier may apply a deferred result whose continuation
            # terminates the run. Its cancellation must remain authoritative.
            if result.state.status in TERMINAL or kind == "step_failed":
                failures += int(handled is not None)
                incidents += int(kind == "step_failed" and handled is None)
                continue
            await repository.execute(
                task_fact_update(
                    f"UPDATE task_intents SET status=:status,next_attempt_at=:next WHERE {SCOPE} AND id=:id"
                ),
                at=now,
                id=identifier,
                status="ready" if allowed else "handled" if handled else "incident",
                next=next_attempt if allowed else None,
            )
            resumed += int(allowed)
            failures += int(handled is not None)
            incidents += int(not allowed and handled is None)
            if not allowed and handled is None:
                tx.record("step_error", "step.incident", "failed")
        return RecoveryReport(
            resumed=resumed,
            incidents=incidents,
            timed_out=deadlines.timed_out,
            elapsed=deadlines.elapsed,
            handled_failures=failures,
        )


def _read(row: dict[str, Any]) -> tuple[RunView, CompiledArtifact, WorkflowIR]:
    """A stored run's view, artifact and workflow, read together in a worker thread."""
    view = view_of(row)
    artifact = import_artifact(row["artifact"])
    return view, artifact, workflow(artifact)
