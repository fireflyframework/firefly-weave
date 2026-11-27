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

"""Bounded schedule firing within the shared, authority-bearing recovery lifecycle."""

from datetime import UTC, timedelta
from functools import partial
from typing import Any
from uuid import UUID

from pyfly.container import service

from firefly_weave.access.audit import AuditContext
from firefly_weave.access.authorization import AccessDenied
from firefly_weave.access.models import Principal
from firefly_weave.access.oidc import AuthenticationFailed
from firefly_weave.access.repository import load_principal
from firefly_weave.access.scheduler import _SchedulerScope
from firefly_weave.contracts.access import Scope
from firefly_weave.contracts.runtime import StartRunRequest
from firefly_weave.definitions.models import CatalogError, capacity_rejected
from firefly_weave.operations.facts import RunStartFacts
from firefly_weave.operations.loop_health import raise_if_cancelled
from firefly_weave.persistence.uow import Transaction, savepoint
from firefly_weave.runtime.capacity import RuntimeCapacityError
from firefly_weave.runtime.repository import SCOPE, RuntimeRepository
from firefly_weave.runtime.run_failures import RunFailures
from firefly_weave.runtime.service import RuntimeService
from firefly_weave.triggers.schedules import calendar, occurrence_key, occurrence_window


@service
class Scheduler:
    def __init__(self, runtime: RuntimeService) -> None:
        self.runtime = runtime
        self.failures = RunFailures()

    async def tick(self, scope: Scope, limit: int, *, actor: Principal, context: AuditContext) -> int:
        async with self.runtime.definitions.transaction(scope, None) as tx:
            current = await load_principal(tx.session, actor.id)
            self.runtime.require(current, scope, "trigger.manage", context)
            self.runtime.require(current, scope, "run.start", context)
            return await self._tick(tx, limit)

    async def _scan_scheduled(self, authority: _SchedulerScope, limit: int) -> int:
        if not isinstance(authority, _SchedulerScope):
            raise AccessDenied()
        async with self.runtime.definitions.transaction(authority.scope, None) as tx:
            await authority.verify(tx)
            return await self._tick(tx, limit)

    async def _tick(self, tx: Transaction, limit: int) -> int:
        """Fire the due schedules of one page, each on its own; one that fails is put off, and the others fire."""
        if not 1 <= limit <= 100:
            raise ValueError("Bounded schedule page required")
        rows = await RuntimeRepository(tx).rows(
            f"SELECT s.*,r.payload,r.principal_id FROM schedules s JOIN schedule_revisions r "
            f"USING(tenant_id,project_id,environment_id,id,revision) WHERE {SCOPE} AND "
            f"status='enabled' AND next_due_at<=clock_timestamp() AND id<>ALL(cast(:skip AS uuid[])) "
            f"ORDER BY next_due_at,id LIMIT :limit FOR UPDATE OF s SKIP LOCKED",
            limit=limit,
            skip=self.failures.waiting(tx, "schedule"),
        )
        count = 0
        for row in rows:
            fire = partial(self._fire_or_block, tx, row)
            count += await self.failures.guard(tx, "schedule", row["id"], fire, name=f"schedule {row['id']}") or 0
        return count

    async def _fire_or_block(self, tx: Transaction, row: dict[str, Any]) -> int:
        """Fire one schedule; how many runs it started. One that can't start its run is blocked."""
        fired: list[int] = []

        async def fire() -> None:
            fired.append(await self._fire(tx, row))

        error = await savepoint(tx, fire, lambda error: isinstance(error, (CatalogError, RuntimeCapacityError)))
        if error is None:
            return fired[0]
        raise_if_cancelled(error)
        if isinstance(error, CatalogError) and (error.code == "WV-SCHEDULE-STALE" or capacity_rejected(error)):
            # A capacity refusal ran nothing; the savepoint undid the attempt, so the next scan retries it.
            return 0
        # Also a first event too large for any run: the same input and version never fit.
        await RuntimeRepository(tx).execute(
            f"UPDATE schedules SET status='blocked',blocked_reason='WV-SCHEDULE-READINESS' WHERE {SCOPE} AND id=:id",
            id=row["id"],
        )
        return 0

    async def _fire(self, tx: Transaction, row: dict[str, Any]) -> int:
        repository = RuntimeRepository(tx)
        now = (await repository.now()).astimezone(UTC)
        due = row["next_due_at"].astimezone(UTC)
        if due > now:
            return 0
        try:
            actor = await load_principal(tx.session, row["principal_id"])
            self.runtime.require(actor, tx.scope, "run.start", AuditContext())
        except (AccessDenied, AuthenticationFailed):
            await repository.execute(
                f"UPDATE schedules SET status='blocked',blocked_reason='WV-SCHEDULE-AUTHORITY' WHERE "
                f"{SCOPE} AND id=:id",
                id=row["id"],
            )
            return 0
        cron = calendar(row["payload"]["cron"])
        try:
            next_due, instant, through = occurrence_window(cron, due, now)
        except (ValueError, OverflowError):
            await repository.execute(
                f"UPDATE schedules SET status='blocked',blocked_reason='WV-SCHEDULE-RANGE' WHERE {SCOPE} AND id=:id",
                id=row["id"],
            )
            return 0
        if through is not None:
            await repository.execute(
                "INSERT INTO "
                "schedule_occurrences(tenant_id,project_id,environment_id,schedule_id,"
                "revision,instant,through,observed_at,kind,reason) "
                "VALUES(:tenant,:project,:environment,:id,:revision,:instant,:through,:now,'skipped','outside-minute-grace')",
                id=row["id"],
                revision=row["revision"],
                instant=due,
                through=through,
                now=now,
            )
        if instant is not None:
            run = await self.runtime.start(
                actor,
                tx.scope,
                StartRunRequest(activation_id=UUID(row["payload"]["activation_id"]), input=row["payload"]["input"]),
                occurrence_key(row["id"], row["revision"], instant),
                context=AuditContext(),
                tx=tx,
                start_facts=RunStartFacts(origin="schedule"),
                not_after=instant + timedelta(seconds=60),
            )
            await repository.execute(
                "INSERT INTO "
                "schedule_occurrences(tenant_id,project_id,environment_id,schedule_id,"
                "revision,instant,through,observed_at,kind,run_id) "
                "VALUES(:tenant,:project,:environment,:id,:revision,:instant,:instant,:now,'started',:run)",
                id=row["id"],
                revision=row["revision"],
                instant=instant,
                now=now,
                run=run.id,
            )

        await repository.execute(
            f"UPDATE schedules SET next_due_at=:due WHERE {SCOPE} AND id=:id", id=row["id"], due=max(due, next_due)
        )
        return int(instant is not None)
