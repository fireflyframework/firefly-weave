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

"""One lifespan-owned loop; no constructor I/O or duplicate native start hooks."""

import asyncio
import logging
from collections.abc import Callable
from contextvars import Context

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from firefly_weave.access.scheduler import next_scope, tenant_page
from firefly_weave.definitions.models import CatalogError
from firefly_weave.operations.execution import ReservedSlots, bounded
from firefly_weave.operations.loop_health import LoopHealth, raise_if_cancelled, stop_task, track
from firefly_weave.persistence.migrations import check_schema
from firefly_weave.persistence.uow import UnitOfWork
from firefly_weave.runtime.recovery import RecoveryService
from firefly_weave.settings import Settings
from firefly_weave.triggers.scheduler import Scheduler

# Requests can hold every work and control slot. A recovery cycle runs one pure call at a time; a call that outlived
# its scan keeps its slot until it ends, and each tenant has one slot at most.
RECOVERY_EXECUTION = ReservedSlots(3, per_owner=1)
# How long a call waits for a slot, within its scan's time.
SLOT_WAIT = 2.0


def failure_cause(error: Exception) -> str:
    """Name a failed scan by error class and catalog code, never by message or values."""
    if isinstance(error, CatalogError):
        return f"{type(error).__name__} {error.code}"
    return type(error).__name__


class RecoveryLoop:
    def __init__(
        self,
        settings: Settings,
        uow: UnitOfWork,
        recovery: RecoveryService,
        schedules: Scheduler,
        *,
        operational: Callable[[], bool] = lambda: True,
        health: LoopHealth | None = None,
    ) -> None:
        self.settings, self.uow, self.recovery = settings, uow, recovery
        self.schedules = schedules
        self.operational = operational
        self.health = health if health is not None else LoopHealth()
        self.engine: AsyncEngine | None = None
        self.task: asyncio.Task[None] | None = None

    async def open(self) -> None:
        if not self.settings.scheduler_enabled:
            return
        if self.settings.scheduler_database_url is None:
            raise RuntimeError(
                "Recovery requires WEAVE_SCHEDULER_DATABASE_URL; API-only replicas explicitly disable scheduler"
            )
        self.engine = create_async_engine(self.settings.scheduler_database_url.get_secret_value(), hide_parameters=True)
        try:
            async with asyncio.timeout(self.settings.database_timeout_seconds), self.engine.connect() as connection:
                await check_schema(connection)
                valid = await connection.scalar(
                    text(
                        "SELECT NOT rolsuper AND NOT rolbypassrls AND "
                        "pg_has_role(current_user,'weave_scheduler','MEMBER') AND NOT "
                        "pg_has_role(current_user,'weave_app','MEMBER') AND NOT "
                        "pg_has_role(current_user,'weave_catalog_reader','MEMBER') AND NOT "
                        "has_table_privilege(current_user,'runs','SELECT') AND NOT "
                        "has_table_privilege(current_user,'tenants','SELECT') FROM pg_roles WHERE "
                        "rolname=current_user"
                    )
                )
                if not valid:
                    raise RuntimeError("Scheduler connection must have execute-only weave_scheduler authority")
                if not await connection.scalar(
                    text("SELECT has_function_privilege(current_user,'weave_scheduler_tenants(integer)','EXECUTE')")
                ):
                    raise RuntimeError("Scheduler requires catalog traversal EXECUTE")
            # A request can open this loop. An empty context keeps the request's execution
            # lease and identity, which end with its response, out of the long-lived task.
            self.task = asyncio.create_task(self.poll(), name="weave-recovery", context=Context())
            # Schedules fire inside the recovery cycle, so they run exactly while this task runs.
            track(self.health, self.task, "recovery_loop", "schedules")
        except BaseException:
            await self.close()
            raise

    async def cycle(self) -> bool:
        """One bounded traversal; True only when every tenant's recovery scan completed.

        Schedules are reported separately, and only while the platform is operational: a cycle counts as a
        schedules success only when every visited tenant's schedule scan ran and completed.
        """
        operational = self.operational()
        if operational:
            self.health.started("schedules")
        try:
            recovered, scheduled = await self._traverse()
        except Exception:
            if operational:
                self.health.failed("schedules")
            raise
        if operational:
            if scheduled:
                self.health.succeeded("schedules")
            else:
                self.health.failed("schedules")
        return recovered

    async def _traverse(self) -> tuple[bool, bool]:
        assert self.engine is not None
        recovered = scheduled = True
        budget = min(self.settings.database_timeout_seconds, 5.0)
        async with asyncio.timeout(budget):
            tenants = await tenant_page(self.engine)
        for tenant in tenants:
            async with RECOVERY_EXECUTION.execution(tenant, wait=SLOT_WAIT):
                try:
                    async with asyncio.timeout(budget):
                        authority = await next_scope(self.uow, tenant)
                    if authority is None:
                        continue
                    # Separate transactions/time budgets reserve recovery even when
                    # starts are backpressured. A tenant gets one environment quantum.
                    async with bounded(budget):
                        if self.operational():
                            await self.recovery._scan_scheduled(authority, 10)
                        else:
                            await self.recovery._scan_terminal_scheduled(authority, 10)
                except Exception as error:
                    raise_if_cancelled(error)
                    logging.getLogger(__name__).error(
                        "Tenant recovery scan failed (%s); traversal will continue", failure_cause(error)
                    )
                    # The tenant's schedules did not run in this cycle either.
                    recovered = scheduled = False
                    continue
                if not self.operational():
                    scheduled = False
                    continue
                try:
                    async with bounded(budget):
                        await self.schedules._scan_scheduled(authority, 10)
                except Exception as error:
                    raise_if_cancelled(error)
                    logging.getLogger(__name__).error(
                        "Tenant schedule scan failed (%s); traversal will continue", failure_cause(error)
                    )
                    scheduled = False
        return recovered, scheduled

    async def poll(self) -> None:
        while True:
            self.health.started("recovery_loop")
            try:
                recovered = await self.cycle()
            except Exception as error:
                raise_if_cancelled(error)
                logging.getLogger(__name__).error(
                    "Recovery catalog scan failed (%s); retrying on next poll", failure_cause(error)
                )
                recovered = False
            # A failure a cycle caught and logged is still a failed cycle, never a success.
            if recovered:
                self.health.succeeded("recovery_loop")
            else:
                self.health.failed("recovery_loop")
            raise_if_cancelled()
            await asyncio.sleep(self.settings.scheduler_poll_seconds)

    async def close(self) -> None:
        try:
            await stop_task(self.task, "recovery_loop", self.settings.shutdown_timeout_seconds)
        finally:
            # A task still running after its bound stays owned: a later close() stops it again, open() starts none.
            if self.task is not None and self.task.done():
                self.task = None
            for name in ("recovery_loop", "schedules"):
                self.health.running(name, False)
            if self.engine is not None:
                await self.engine.dispose()
                self.engine = None
