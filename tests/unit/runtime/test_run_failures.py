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

"""Which errors of a scan are one item's own, and how long that item then waits."""

import asyncio
import re
import threading
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from functools import partial
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy.exc import DBAPIError, PendingRollbackError

from firefly_weave.access.authorization import AccessDenied
from firefly_weave.contracts.access import Scope
from firefly_weave.definitions.models import CatalogError, capacity_rejected
from firefly_weave.operations import execution
from firefly_weave.operations.execution import ReservedSlots, bounded, execute_pure
from firefly_weave.operations.telemetry import COUNTERS, attributes
from firefly_weave.persistence.uow import Transaction
from firefly_weave.runtime import run_failures
from firefly_weave.runtime.capacity import RuntimeCapacityError
from firefly_weave.runtime.kernel import KernelError, checked_deadline
from firefly_weave.runtime.run_failures import FIRST_WAIT, LONGEST_WAIT, RunFailures, unexpected


def refused(sqlstate, *, lost=False):
    original = Exception()
    original.sqlstate = sqlstate
    return DBAPIError("statement", {}, original, connection_invalidated=lost)


@pytest.mark.parametrize(
    ("error", "contained"),
    [
        (KeyError("@join:move"), True),
        (KernelError("WV-RUNTIME-EVENT"), True),
        (RecursionError(), True),
        (refused("23505"), True),
        (refused("22P02"), True),
        (refused("54001"), True),
        (refused("WQ002"), True),
        (CatalogError(404, "WV-NOT-FOUND", "no"), True),
        (CatalogError(409, "WV-CONFLICT", "no"), True),
        (CatalogError(422, "WV-VALIDATION", "no"), True),
        (refused("23505", lost=True), False),
        (refused("WQ002", lost=True), False),
        (refused("WQ003"), False),
        (refused("53200"), False),
        (refused("08006"), False),
        (refused("57P01"), False),
        (refused("40P01"), False),
        (refused("55P03"), False),
        (refused(None), False),
        (PendingRollbackError(), False),
        (ConnectionResetError(), False),
        (TimeoutError(), False),
        (CatalogError(429, "WV-OPERATION-CAPACITY", "no"), False),
        (CatalogError(503, "WV-UNAVAILABLE", "no"), False),
        (RuntimeCapacityError(), False),
        (AccessDenied(), False),
    ],
)
def test_only_an_items_own_error_is_contained(error, contained):
    assert unexpected(error) is contained


@pytest.mark.parametrize(
    ("error", "contained"),
    [
        (refused("WQ001"), True),
        (refused("55P03"), True),
        (refused("WQ001", lost=True), False),
        (refused("40P01"), False),
        (CatalogError(429, "WV-OPERATION-CAPACITY", "no"), False),
    ],
)
def test_only_the_databases_refusal_of_an_items_write_passes_for_now(error, contained):
    assert run_failures.refused(error) is contained


def test_the_log_names_an_error_by_class_code_and_line_never_by_its_message():
    with pytest.raises(KernelError) as raised:
        checked_deadline(datetime.max.replace(tzinfo=UTC), 1)
    assert re.fullmatch(
        r"KernelError WV-[A-Z-]+ at firefly_weave/runtime/kernel\.py:\d+", run_failures.cause(raised.value)
    )
    with pytest.raises(KeyError) as outside:
        {}["secret"]
    assert run_failures.cause(outside.value) == "KeyError"
    assert run_failures.cause(CatalogError(422, "WV-VALIDATION", "secret")) == "CatalogError WV-VALIDATION"
    assert run_failures.cause(refused("54001")) == "DBAPIError 54001"


async def test_the_log_names_the_environment_and_the_run_behind_an_item(caplog):
    failures, tx, run, call, caller = RunFailures(), opened(), uuid4(), uuid4(), uuid4()
    await failures.guard(tx, "retry", run, fails)
    await failures.guard(tx, "dispatch", call, fails, name=f"call {call} of run {caller}")
    where = f"in environment {tx.scope.environment_id} (KeyError at firefly_weave/runtime/run_failures.py:"
    first, second = caplog.messages
    assert first.startswith(f"Recovery failed: retry of run {run} {where}")
    assert second.startswith(f"Recovery failed: dispatch of call {call} of run {caller} {where}")


async def test_a_refusal_that_passes_is_no_defect_in_the_log(caplog):
    async def spent():
        raise refused("WQ001")

    failures, tx, item = RunFailures(), opened(), uuid4()
    assert await failures.guard(tx, "retry", item, spent) is None
    assert failures.waiting(tx, "retry") == [item]
    [record] = caplog.records
    assert record.levelname == "WARNING" and "refused for now" in record.getMessage() and "WQ001" in record.getMessage()


class Session:
    def __init__(self):
        self.info = {}

    @asynccontextmanager
    async def begin_nested(self):
        yield

    def get_transaction(self):
        return SimpleNamespace(is_active=True)


class Counted:
    """The process's counters, which keep what is recorded whatever becomes of a transaction."""

    def __init__(self):
        self.seen = []

    def record(self, kind, *, operation, status):
        self.seen.append((kind, operation, status))


def opened(environment=None, telemetry=None):
    scope = Scope(tenant_id=uuid4(), project_id=uuid4(), environment_id=environment or uuid4())
    return Transaction(session=Session(), scope=scope, telemetry=telemetry)


async def fails():
    raise KeyError("x")


async def works():
    return await execute_pure(lambda: 7)


async def test_the_wait_doubles_to_a_bound_and_a_success_forgets_it():
    failures, now = RunFailures(), [0.0]
    failures.clock = lambda: now[0]
    tx, item, waits = opened(), uuid4(), []
    for _ in range(9):
        assert await failures.guard(tx, "retry", item, fails) is None
        start = now[0]
        while failures.waiting(tx, "retry"):
            now[0] += 5
        waits.append(now[0] - start)
    assert waits == [5, 10, 20, 40, 80, 160, 300, 300, 300]
    assert await failures.guard(tx, "retry", item, works) == 7
    await failures.guard(tx, "retry", item, fails)
    now[0] += 5
    assert failures.waiting(tx, "retry") == []


async def test_an_item_waits_only_for_its_kind_of_work_and_in_its_environment():
    failures, tx, item = RunFailures(), opened(), uuid4()
    await failures.guard(tx, "retry", item, fails)
    assert failures.waiting(tx, "retry") == [item]
    assert failures.waiting(tx, "deadline") == failures.waiting(opened(), "retry") == []


async def test_an_item_that_still_waits_is_never_forgotten():
    # However many fail, each one keeps its own wait.
    failures, tx = RunFailures(), opened()
    items = [uuid4() for _ in range(1001)]
    for item in items:
        await failures.guard(tx, "retry", item, fails)
    assert failures.waiting(tx, "retry") == items


@pytest.mark.parametrize(("idle", "wait"), [(LONGEST_WAIT - 1, 4 * FIRST_WAIT), (LONGEST_WAIT, FIRST_WAIT)])
async def test_an_item_not_tried_again_long_after_its_wait_is_forgotten(idle, wait):
    failures, now = RunFailures(), [0.0]
    failures.clock = lambda: now[0]
    tx, item = opened(), uuid4()
    await failures.guard(tx, "retry", item, fails)
    now[0] += FIRST_WAIT
    await failures.guard(tx, "retry", item, fails)
    now[0] += 2 * FIRST_WAIT + idle
    assert failures.waiting(tx, "retry") == []
    await failures.guard(tx, "retry", item, fails)
    now[0] += wait - 1
    assert failures.waiting(tx, "retry") == [item]
    now[0] += 1
    assert failures.waiting(tx, "retry") == []


async def test_an_error_with_no_run_to_put_off_ends_the_scan():
    with pytest.raises(KeyError):
        await RunFailures().guard(opened(), "retry", None, fails)


async def test_a_scan_canceled_while_an_item_fails_stops_there():
    failures, tx, item = RunFailures(), opened(), uuid4()

    async def replaces_its_cancellation():
        asyncio.current_task().cancel()
        try:
            await asyncio.sleep(0)
        except asyncio.CancelledError:
            raise KeyError from None

    with pytest.raises(asyncio.CancelledError):
        await asyncio.create_task(failures.guard(tx, "retry", item, replaces_its_cancellation))
    assert failures.waiting(tx, "retry") == []


async def computes(expire):
    """A pure call that runs until its caller leaves it; the bound around it runs out once it has begun."""
    loop, left = asyncio.get_running_loop(), threading.Event()
    try:
        await execute_pure(lambda: loop.call_soon_threadsafe(expire) and left.wait(10))
    finally:
        left.set()


@asynccontextmanager
async def scan():
    """A scan's bound, and what makes it run out."""
    async with bounded(60):
        timeout, loop = execution._bound.get(), asyncio.get_running_loop()
        yield lambda: timeout.reschedule(loop.time()) or True


async def cut(failures, tx, item, work=computes, *, kind="deadline", name=None):
    """Guard one item's work in a scan whose bound runs out when the work says so; the error that left the guard."""
    raised = None
    with pytest.raises(TimeoutError):
        async with scan() as expire:
            try:
                await failures.guard(tx, kind, item, partial(work, expire), name=name)
            except BaseException as error:
                raised = error
                raise
    return raised


async def test_an_item_cut_while_it_computes_waits_longer_each_time_and_a_success_forgets_it():
    failures, now = RunFailures(), [0.0]
    failures.clock = lambda: now[0]
    tx, item, waits = opened(), uuid4(), []
    for _ in range(8):
        assert isinstance(await cut(failures, tx, item), asyncio.CancelledError)
        start = now[0]
        while failures.waiting(tx, "deadline"):
            now[0] += 5
        waits.append(now[0] - start)
    assert waits == [5, 10, 20, 40, 80, 160, 300, 300]
    assert await failures.guard(tx, "deadline", item, works) == 7
    await cut(failures, tx, item)
    now[0] += 5
    assert failures.waiting(tx, "deadline") == []


async def passes_its_refusal():
    """Like a dispatch: a call refused for want of capacity is left for the next scan; whether it computed."""
    try:
        await execute_pure(lambda: None)
    except CatalogError as error:
        if not capacity_rejected(error):
            raise
        return False
    return True


async def test_an_item_refused_before_it_computes_keeps_its_wait():
    # Tried again while the call of its cut is still running, the item's call is refused at once: its owner has one
    # place. The work lets that pass, but nothing was computed, so the next cut waits twice as long.
    failures, now = RunFailures(), [0.0]
    failures.clock = lambda: now[0]
    tx, item = opened(), uuid4()
    await cut(failures, tx, item)
    now[0] += FIRST_WAIT
    assert failures.waiting(tx, "deadline") == []
    places, running, release = ReservedSlots(2, per_owner=1), threading.Event(), threading.Event()
    async with places.execution("tenant"):
        outliving = asyncio.create_task(execute_pure(lambda: running.set() or release.wait(10)))
        try:
            assert await asyncio.to_thread(running.wait, 10)
            assert await failures.guard(tx, "deadline", item, passes_its_refusal) is False
        finally:
            release.set()
            await outliving
    await cut(failures, tx, item)
    start = now[0]
    while failures.waiting(tx, "deadline"):
        now[0] += FIRST_WAIT
    assert now[0] - start == 2 * FIRST_WAIT


async def test_a_cut_is_logged_with_its_run_and_counted_once_though_its_transaction_is_undone(caplog):
    counted = Counted()
    failures, tx, item, call, run = RunFailures(), opened(telemetry=counted), uuid4(), uuid4(), uuid4()
    await cut(failures, tx, item)
    await cut(failures, tx, call, kind="dispatch", name=f"call {call} of run {run}")
    environment = tx.scope.environment_id
    assert [(record.levelname, record.getMessage()) for record in caplog.records] == [
        (
            "ERROR",
            f"Recovery was cut: deadline of run {item} in environment {environment}; the scan tries it again in 5 s",
        ),
        (
            "ERROR",
            f"Recovery was cut: dispatch of call {call} of run {run} in environment {environment}; "
            "the scan tries it again in 5 s",
        ),
    ]
    assert counted.seen == [
        ("recovery_failure", "recovery.deadline", "failed"),
        ("recovery_failure", "recovery.dispatch", "failed"),
    ]
    # Nothing waits for a commit that never comes.
    assert "weave_after_commit" not in tx.session.info


async def test_a_cut_without_an_identifier_puts_off_the_run_the_work_locked():
    failures, tx, run = RunFailures(), opened(), uuid4()

    async def locks(expire):
        tx.session.info["weave_runtime_candidate"] = run
        await computes(expire)

    await cut(failures, tx, None, locks, kind="retry")
    assert failures.waiting(tx, "retry") == [run]


async def test_a_counter_that_fails_changes_nothing_of_a_cut():
    def broken(kind, **labels):
        raise RuntimeError

    failures, tx, item = RunFailures(), opened(telemetry=SimpleNamespace(record=broken)), uuid4()
    assert isinstance(await cut(failures, tx, item), asyncio.CancelledError)
    assert failures.waiting(tx, "deadline") == [item]


async def test_a_cut_that_ends_in_another_error_is_still_a_cut():
    # What follows a cancelled statement: its connection closes, and the savepoint's end fails on it.
    failures, tx, item = RunFailures(), opened(), uuid4()

    async def loses_its_connection(expire):
        try:
            await computes(expire)
        except asyncio.CancelledError:
            raise refused("08003", lost=True) from None

    with pytest.raises(DBAPIError):
        async with scan() as expire:
            await failures.guard(tx, "deadline", item, partial(loses_its_connection, expire))
    assert failures.waiting(tx, "deadline") == [item]


async def shut_down(failures, tx, item):
    async def loop():
        async with scan():
            await failures.guard(tx, "deadline", item, partial(computes, asyncio.current_task().cancel))

    with pytest.raises(asyncio.CancelledError):
        await asyncio.create_task(loop())


async def left_by_a_plain_timeout(failures, tx, item):
    with pytest.raises(TimeoutError):
        async with scan(), asyncio.timeout(60) as timeout:
            now = asyncio.get_running_loop().time()
            await failures.guard(tx, "deadline", item, partial(computes, lambda: timeout.reschedule(now) or True))


async def waiting_for_a_slot(failures, tx, item):
    slots = ReservedSlots(1)

    async def waits(expire):
        # Its first call ended in time; the second one finds the slot taken.
        await execute_pure(lambda: None)
        assert slots.slots.acquire(blocking=False)
        asyncio.get_running_loop().call_soon(expire)
        await execute_pure(lambda: None)

    async with slots.execution(wait=60):
        await cut(failures, tx, item, waits)
    slots.slots.release()


async def slow_before_any_computation(failures, tx, item):
    async def queries(expire):
        expire()
        await asyncio.Event().wait()

    await cut(failures, tx, item, queries)


async def no_run_locked_yet(failures, tx, item):
    await cut(failures, tx, None)


@pytest.mark.parametrize(
    "ended",
    [shut_down, left_by_a_plain_timeout, waiting_for_a_slot, slow_before_any_computation, no_run_locked_yet],
    ids=lambda ended: ended.__name__,
)
async def test_only_a_bound_that_runs_out_on_an_items_own_computation_puts_it_off(ended, caplog):
    counted = Counted()
    failures, tx, item = RunFailures(), opened(telemetry=counted), uuid4()
    await ended(failures, tx, item)
    assert failures.waiting(tx, "deadline") == [] and counted.seen == [] and caplog.messages == []
    # The same item, cut on its own computation, is put off.
    await cut(failures, tx, item)
    assert failures.waiting(tx, "deadline") == [item]


async def test_effects_registered_before_the_error_are_dropped():
    failures, tx = RunFailures(), opened()
    tx.session.info["weave_after_commit"] = ["kept"]

    async def half():
        tx.session.info["weave_after_commit"].append("dropped")
        tx.session.info["weave_runtime_candidate"] = uuid4()
        raise KeyError("x")

    await failures.guard(tx, "deadline", uuid4(), half)
    assert tx.session.info["weave_after_commit"] == ["kept"]
    assert tx.session.info["weave_runtime_candidate"] is None


@pytest.mark.parametrize("kind", ["deadline", "cancel", "expired", "retry", "dispatch", "event_start", "schedule"])
def test_every_kind_of_work_has_its_own_metric_label(kind):
    assert COUNTERS["recovery_failure"] == "weave.recovery_failures"
    assert attributes(f"recovery.{kind}", "failed")["operation"] == f"recovery.{kind}"
