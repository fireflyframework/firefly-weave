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

"""Recovery works on each item on its own, on real PostgreSQL."""

import asyncio
import json
import logging
import threading
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import create_async_engine
from transaction_platform import add, build, reaction, transaction, workflow

from firefly_weave.access.audit import AuditContext
from firefly_weave.definitions.models import CatalogError
from firefly_weave.operations import execution
from firefly_weave.runtime import kernel

pytestmark = pytest.mark.integration

CALL = {
    "id": "call",
    "kind": "callWorkflow",
    "uses": "reverse-target-addition@1.0.0",
    "mode": "wait",
    "with": {"object": {"reference": {"ref": "/input/moveId"}, "addOperation": {"literal": "a-1"}}},
}


@pytest.fixture
async def platform(worker_setup, services, access_db, monkeypatch):
    built = await build(worker_setup, services, access_db, monkeypatch)
    recovery = built.recovery
    for part in (recovery, recovery.deadlines, recovery.calls, recovery.event_starts):
        part.failures.clock = lambda: built.clock
    built.clock = 0.0
    return built


@pytest.fixture
def broken(monkeypatch):
    """Inputs (``moveId``) of runs whose transitions raise, and the error they raise."""
    moves: dict[str, Exception] = {}
    original = kernel.transition

    def transition(state, event, artifact):
        if isinstance(state.input, dict) and (error := moves.get(state.input.get("moveId"))):
            raise error
        return original(state, event, artifact)

    monkeypatch.setattr(kernel, "transition", transition)
    return moves


@pytest.fixture
def errors(caplog):
    caplog.set_level(logging.WARNING, logger="firefly_weave.runtime.run_failures")
    return lambda: [r.getMessage() for r in caplog.records if r.name == "firefly_weave.runtime.run_failures"]


def counted(platform, monkeypatch) -> list[tuple[Any, ...]]:
    from firefly_weave.persistence.uow import Transaction

    found: list[tuple[Any, ...]] = []
    original = Transaction.record

    def record(self, kind, operation, status="ok", error_code="none", **extra):
        if kind == "recovery_failure":
            self.on_commit(lambda: found.append((operation, status, error_code)))
        original(self, kind, operation, status, error_code, **extra)

    monkeypatch.setattr(Transaction, "record", record)
    return found


async def failed_task(platform, activation, move: str):
    """A run whose one worker failed for good; recovery decides what follows."""
    run = await platform.start(activation, move=move)
    await platform.fail(await platform.lease("add"), "REJECTED", outcome="failed", effect="none")
    return run


async def moving(platform):
    return await platform.publish(workflow("move", [transaction(add())]))


async def calling(platform):
    document = workflow("caller", [CALL])
    return await platform.publish(document, **{"reverse-target-addition": platform.reverse.id})


async def call_status(platform, run) -> str:
    [call] = await platform.query("SELECT status FROM run_calls WHERE caller_run_id=:run", run=run.id)
    return call["status"]


async def past_deadline(platform, *runs) -> None:
    """The time limit of each run's task passed before any worker claimed it."""
    for run in runs:
        await platform.execute(
            "UPDATE task_intents SET payload=jsonb_set(payload,'{deadline}','\"2020-01-01T00:00:00+00:00\"') "
            "WHERE run_id=:run",
            run=run.id,
        )


async def test_a_run_that_raises_is_left_out_and_the_others_go_on(platform, broken, errors, monkeypatch):
    metric = counted(platform, monkeypatch)
    activation = await moving(platform)
    # The first failed task in scan order belongs to the run that raises.
    bad = await failed_task(platform, activation, "M-bad")
    neighbor = await failed_task(platform, activation, "M-2")
    caller = await platform.start(await calling(platform), move="M-3")
    broken["M-bad"] = KeyError("secret-value")
    before = await platform.state(bad.id)
    await platform.scan(1)
    assert (await platform.state(neighbor.id))["status"] == "failed"
    assert await call_status(platform, caller) == "started"
    assert await platform.state(bad.id) == before
    [line] = errors()
    assert f"retry of run {bad.id} in environment {platform.scope.environment_id}" in line
    assert "(KeyError at firefly_weave/" in line and "secret-value" not in line
    assert metric == [("recovery.retry", "failed", "none")]
    # Once the cause is gone it goes on at the next scan after its wait.
    broken.clear()
    platform.clock += 5
    await platform.scan(1)
    assert (await platform.state(bad.id))["status"] == "failed"


async def test_a_run_that_keeps_raising_is_tried_less_and_less_often(platform, broken, errors):
    bad = await failed_task(platform, await moving(platform), "M-bad")
    broken["M-bad"] = RuntimeError()
    tried = []
    for second in range(0, 40):
        platform.clock = float(second)
        await platform.scan(1)
        if len(errors()) > len(tried):
            tried.append(second)
    assert tried == [0, 5, 15, 35]
    assert (await platform.state(bad.id))["status"] == "suspended"


async def test_more_failing_runs_than_a_scan_tries_leave_the_next_one(platform, broken):
    activation = await moving(platform)
    for index in range(12):
        await failed_task(platform, activation, f"M-bad-{index}")
        broken[f"M-bad-{index}"] = RuntimeError()
    neighbor = await failed_task(platform, activation, "M-2")
    await platform.scan(2)
    assert (await platform.state(neighbor.id))["status"] == "failed"


async def test_a_due_deadline_that_raises_leaves_the_others_due(platform, broken, errors):
    activation = await platform.publish(workflow("pause", [{"id": "w", "kind": "wait", "durationSeconds": 1}]))
    for index in range(12):
        await platform.start(activation, move=f"M-bad-{index}")
    neighbor = await platform.start(activation, move="M-2")
    await platform.query("SELECT pg_sleep_until(max(deadline)) FROM run_deadlines WHERE node_id='w'")
    for index in range(12):
        broken[f"M-bad-{index}"] = RuntimeError()
    await platform.scan(2)
    assert (await platform.state(neighbor.id))["status"] == "succeeded"
    assert len(errors()) == 12


async def test_a_task_nobody_claimed_that_raises_leaves_the_others(platform, broken, errors):
    activation = await moving(platform)
    bad = await platform.start(activation, move="M-bad")
    neighbor = await platform.start(activation, move="M-2")
    await past_deadline(platform, bad, neighbor)
    broken["M-bad"] = kernel.KernelError("WV-RUNTIME-EVENT")
    await platform.scan(1)
    assert (await platform.state(neighbor.id))["status"] == "failed"
    assert (await platform.state(bad.id))["status"] == "waiting"
    [line] = errors()
    assert f"expired of run {bad.id} " in line and "(KernelError WV-RUNTIME-EVENT at firefly_weave/" in line


def raises_right_after_the_lock(monkeypatch, bad) -> None:
    """The first thing both loops do with a locked run raises for one of them, before its state is even read."""
    from firefly_weave.runtime.service import RuntimeService

    original = RuntimeService.observe_unavailable

    async def observe_unavailable(self, tx, row):
        if row["id"] == bad.id:
            raise KeyError
        return await original(self, tx, row)

    monkeypatch.setattr(RuntimeService, "observe_unavailable", observe_unavailable)


async def test_a_retry_that_raises_right_after_its_lock_leaves_the_others(platform, monkeypatch, errors):
    activation = await moving(platform)
    bad = await failed_task(platform, activation, "M-bad")
    neighbor = await failed_task(platform, activation, "M-2")
    raises_right_after_the_lock(monkeypatch, bad)
    await platform.scan(1)
    assert (await platform.state(neighbor.id))["status"] == "failed"
    assert (await platform.state(bad.id))["status"] == "suspended"
    [line] = errors()
    assert str(bad.id) in line


async def test_an_unclaimed_task_that_raises_right_after_its_lock_leaves_the_others(platform, monkeypatch, errors):
    activation = await moving(platform)
    bad = await platform.start(activation, move="M-bad")
    neighbor = await platform.start(activation, move="M-2")
    await past_deadline(platform, bad, neighbor)
    raises_right_after_the_lock(monkeypatch, bad)
    await platform.scan(1)
    assert (await platform.state(neighbor.id))["status"] == "failed"
    assert (await platform.state(bad.id))["status"] == "waiting"
    [line] = errors()
    assert str(bad.id) in line


REFUSALS = {
    # The project's byte quota is spent, or the reserve of the run.
    "WQ001": "DO $$ BEGIN RAISE EXCEPTION USING ERRCODE='WQ001',MESSAGE='Operation allocation limit'; END $$",
    # The run's reserved bytes are gone or don't add up.
    "WQ002": "DO $$ BEGIN RAISE EXCEPTION USING ERRCODE='WQ002',MESSAGE='Reserved control unavailable'; END $$",
    # A value of the run is nested deeper than PostgreSQL reads.
    "54001": "SELECT repeat('[',100000)::jsonb",
}


@pytest.fixture
def refused(monkeypatch):
    """Runs whose write is refused, with PostgreSQL's SQLSTATE or Weave's own error."""
    from firefly_weave.runtime import recovery

    runs: dict[Any, str | CatalogError] = {}
    original = recovery.RuntimeRepository.persist

    async def persist(self, view, *args, **kwargs):
        await original(self, view, *args, **kwargs)
        refusal = runs.get(view.id)
        if isinstance(refusal, CatalogError):
            raise refusal
        if refusal is not None:
            await self.tx.session.execute(text(REFUSALS[refusal]))

    monkeypatch.setattr(recovery.RuntimeRepository, "persist", persist)
    return runs


@pytest.mark.parametrize(
    ("kind", "sqlstate", "status"),
    [
        ("retry", "WQ001", "rejected"),
        ("expired", "WQ001", "rejected"),
        ("retry", "WQ002", "failed"),
        ("retry", "54001", "failed"),
    ],
)
async def test_a_refused_write_of_one_run_leaves_the_others(
    platform, refused, errors, monkeypatch, kind, sqlstate, status
):
    metric = counted(platform, monkeypatch)
    activation = await moving(platform)
    if kind == "retry":
        bad, neighbor = [await failed_task(platform, activation, move) for move in ("M-bad", "M-2")]
    else:
        bad, neighbor = [await platform.start(activation, move=move) for move in ("M-bad", "M-2")]
        await past_deadline(platform, bad, neighbor)
    caller = await platform.start(await calling(platform), move="M-3")
    refused[bad.id] = sqlstate
    before = await platform.state(bad.id)
    await platform.scan(1)
    assert (await platform.state(neighbor.id))["status"] == "failed"
    assert await call_status(platform, caller) == "started"
    assert await platform.state(bad.id) == before
    [line] = errors()
    assert f"{kind} of run {bad.id} " in line and f"{sqlstate} at firefly_weave/" in line
    assert ("refused for now" in line) == (status == "rejected")
    assert metric == [(f"recovery.{kind}", status, "none")]
    # It is left out until its wait ends; once nothing refuses it, it goes on.
    refused.clear()
    await platform.scan(1)
    assert await platform.state(bad.id) == before
    platform.clock += 5
    await platform.scan(1)
    assert (await platform.state(bad.id))["status"] == "failed"


async def test_more_refused_runs_than_a_scan_tries_leave_the_next_one(platform, refused):
    activation = await moving(platform)
    for index in range(12):
        refused[(await failed_task(platform, activation, f"M-bad-{index}")).id] = "WQ001"
    neighbor = await failed_task(platform, activation, "M-2")
    await platform.scan(2)
    assert (await platform.state(neighbor.id))["status"] == "failed"


async def test_a_run_whose_own_value_is_refused_leaves_the_others(platform, refused, errors):
    activation = await moving(platform)
    bad, neighbor = [await failed_task(platform, activation, move) for move in ("M-bad", "M-2")]
    refused[bad.id] = CatalogError(422, "WV-VALIDATION", "secret-value")
    before = await platform.state(bad.id)
    await platform.scan(1)
    assert (await platform.state(neighbor.id))["status"] == "failed"
    assert await platform.state(bad.id) == before
    [line] = errors()
    assert f"retry of run {bad.id} " in line and "secret-value" not in line
    # The innermost line of Weave it came through, not one of the guard's.
    assert "(CatalogError WV-VALIDATION at firefly_weave/runtime/recovery.py:" in line


async def test_a_called_run_whose_start_raises_leaves_the_calls_behind_it(platform, monkeypatch, errors):
    activation = await calling(platform)
    bad = await platform.start(activation, move="M-bad")
    neighbor = await platform.start(activation, move="M-2")
    original = kernel.transition

    def transition(state, event, artifact):
        if event.type == "started" and state.input.get("reference") == "M-bad":
            raise RuntimeError
        return original(state, event, artifact)

    monkeypatch.setattr(kernel, "transition", transition)
    await platform.scan(1)
    assert (await call_status(platform, bad), await call_status(platform, neighbor)) == ("requested", "started")
    [call] = await platform.query("SELECT id FROM run_calls WHERE caller_run_id=:run", run=bad.id)
    [line] = errors()
    assert f"dispatch of call {call['id']} of run {bad.id} " in line


async def test_an_undo_call_of_a_capacity_blocked_run_goes_out(platform):
    body = [add(by_call=True), {"id": "pause", "kind": "wait", "durationSeconds": 600}]
    moving = await platform.publish(
        workflow("move", [transaction(*body)]), **{"reverse-target-addition": platform.reverse.id}
    )
    undone = await platform.start(moving, move="M-1")
    await platform.complete(await platform.lease("add"))
    async with platform.runtime.definitions.transaction(platform.scope, None) as tx:
        await platform.runtime.cancel(
            tx, undone.id, "stop", actor=platform.actor, scope=platform.scope, context=AuditContext()
        )
    waiting = await platform.start(await calling(platform), move="M-2")
    for run in (undone, waiting):
        await platform.execute("UPDATE runtime_capacity_blocks SET active=true WHERE run_id=:run", run=run.id)
    await platform.scan(2)
    assert (await call_status(platform, undone), await call_status(platform, waiting)) == ("started", "requested")


async def test_a_platform_event_whose_start_raises_leaves_the_starts_behind_it(platform, monkeypatch, errors):
    for name in ("first", "second"):
        await platform.bind(await platform.publish(reaction(name)), name=name, events=["transaction.compensated"])
    original = type(platform.runtime).start
    calls = []

    async def start(self, *args, **kwargs):
        facts = kwargs.get("start_facts")
        if facts is not None and facts.origin == "event":
            calls.append(1)
            if len(calls) == 1:
                raise RuntimeError
        return await original(self, *args, **kwargs)

    activation = await platform.publish(workflow("pair", [transaction(add(), add("other"))]))
    await platform.start(activation, move="M-1")
    await platform.complete(await platform.lease("add"))
    await platform.fail(await platform.lease("other"), "REJECTED", outcome="failed", effect="none")
    await platform.scan(1)
    undo = await platform.lease("add#undo")
    monkeypatch.setattr(type(platform.runtime), "start", start)
    await platform.complete(undo)
    await platform.scan(1)
    rows = await platform.query("SELECT id,trigger_id,status FROM event_trigger_starts")
    [left] = [row for row in rows if row["status"] == "requested"]
    assert sorted(row["status"] for row in rows) == ["requested", "started"]
    [line] = errors()
    assert f"event_start of start {left['id']} of trigger {left['trigger_id']} " in line


async def test_a_child_whose_cancel_raises_leaves_the_others(platform, monkeypatch, errors):
    activation = await calling(platform)
    callers = [await platform.start(activation, move=move) for move in ("M-bad", "M-2")]
    await platform.scan(1)
    broken_child = []
    original = type(platform.runtime).cancel_child

    for caller in callers:
        async with platform.runtime.definitions.transaction(platform.scope, None) as tx:
            await platform.runtime.cancel(
                tx, caller.id, "stop", actor=platform.actor, scope=platform.scope, context=AuditContext()
            )

    async def cancel_child(self, tx, child, caller, **kwargs):
        if caller == callers[0].id:
            broken_child.append(child)
            raise RuntimeError
        return await original(self, tx, child, caller, **kwargs)

    monkeypatch.setattr(type(platform.runtime), "cancel_child", cancel_child)
    await platform.scan(1)
    children = await platform.query(
        "SELECT c.caller_run_id,r.state->>'status' AS status FROM run_calls c JOIN runs r ON r.id=c.child_run_id"
    )
    assert {row["caller_run_id"]: row["status"] for row in children}[callers[1].id] == "cancelled"
    assert len(broken_child) == 1
    [line] = errors()
    assert f"cancel of run {broken_child[0]} called by run {callers[0].id} " in line


class Heavy:
    """The first item a scan computes takes longer than the scan's bound, at every visit until it is light again."""

    def __init__(self) -> None:
        self.item: str | None = None
        self.light = False
        self.left = threading.Event()

    def reduce(self, state, event, artifact) -> None:
        self.hold(json.dumps([artifact.digest, state.input, event.data.get("input")], sort_keys=True, default=str))

    def hold(self, item: str) -> None:
        """While the heavy item works, its scan's bound runs out; it goes on once the visit has left."""
        bound = execution._bound.get()
        if self.light or bound is None or self.item not in {None, item}:
            return
        self.item = item
        # The bound runs out now: this thread read it in the context it was started with.
        self.loop.call_soon_threadsafe(bound.reschedule, self.loop.time())
        self.left.wait(30)

    async def visit(self, platform) -> bool:
        """One bounded scan, as the recovery loop runs it; whether it was cut on the heavy item."""
        self.loop = asyncio.get_running_loop()
        self.left.clear()
        try:
            async with execution.bounded(60):
                await platform.scan(1)
        except TimeoutError:
            return True
        finally:
            self.left.set()
        return False


@pytest.fixture
def heavy(monkeypatch):
    found = Heavy()
    original = kernel.transition

    def transition(state, event, artifact):
        found.reduce(state, event, artifact)
        return original(state, event, artifact)

    monkeypatch.setattr(kernel, "transition", transition)
    yield found
    found.left.set()


@pytest.fixture
def slow_read(monkeypatch):
    """The first run a scan reads in a worker thread is heavy to read, before any of its transitions computes."""
    from firefly_weave.runtime import service

    found = Heavy()
    original = service.view_of

    def view_of(row):
        # Only a read in a worker thread may wait: one on the event loop would hold up the visit it waits for.
        if threading.current_thread().name.startswith("weave-pure"):
            found.hold(str(row["id"]))
        return original(row)

    monkeypatch.setattr(service, "view_of", view_of)
    yield found
    found.left.set()


async def due_waits(platform) -> str:
    activation = await platform.publish(workflow("pause", [{"id": "w", "kind": "wait", "durationSeconds": 1}]))
    for move in ("M-1", "M-2"):
        await platform.start(activation, move=move)
    await platform.query("SELECT pg_sleep_until(max(deadline)) FROM run_deadlines WHERE node_id='w'")
    return "SELECT count(*) AS done FROM runs WHERE state->>'status'='succeeded'"


async def unclaimed_tasks(platform) -> str:
    activation = await moving(platform)
    await past_deadline(platform, *[await platform.start(activation, move=move) for move in ("M-1", "M-2")])
    return "SELECT count(*) AS done FROM runs WHERE state->>'status'='failed'"


async def failed_tasks(platform) -> str:
    activation = await moving(platform)
    for move in ("M-1", "M-2"):
        await failed_task(platform, activation, move)
    return "SELECT count(*) AS done FROM runs WHERE state->>'status'='failed'"


async def requested_calls(platform) -> str:
    activation = await calling(platform)
    for move in ("M-1", "M-2"):
        await platform.start(activation, move=move)
    return "SELECT count(*) AS done FROM run_calls WHERE status='started'"


async def children_of_ended_callers(platform) -> str:
    activation = await calling(platform)
    callers = [await platform.start(activation, move=move) for move in ("M-1", "M-2")]
    await platform.scan(1)
    for caller in callers:
        async with platform.runtime.definitions.transaction(platform.scope, None) as tx:
            await platform.runtime.cancel(
                tx, caller.id, "stop", actor=platform.actor, scope=platform.scope, context=AuditContext()
            )
    return (
        "SELECT count(*) AS done FROM run_calls c JOIN runs r ON r.id=c.child_run_id "
        "WHERE r.state->>'status'='cancelled'"
    )


async def platform_event_starts(platform) -> str:
    for name in ("first", "second"):
        await platform.bind(await platform.publish(reaction(name)), name=name, events=["transaction.compensated"])
    activation = await platform.publish(workflow("pair", [transaction(add(), add("other"))]))
    await platform.start(activation, move="M-1")
    await platform.complete(await platform.lease("add"))
    await platform.fail(await platform.lease("other"), "REJECTED", outcome="failed", effect="none")
    await platform.scan(1)
    await platform.complete(await platform.lease("add#undo"))
    return "SELECT count(*) AS done FROM event_trigger_starts WHERE status='started'"


@pytest.mark.parametrize(
    ("kind", "arrange"),
    [
        ("deadline", due_waits),
        ("expired", unclaimed_tasks),
        ("retry", failed_tasks),
        ("dispatch", requested_calls),
        ("cancel", children_of_ended_callers),
        ("event_start", platform_event_starts),
    ],
)
async def test_the_next_scan_takes_the_item_behind_a_cut_one(platform, heavy, errors, kind, arrange):
    done = await arrange(platform)

    async def count() -> int:
        return (await platform.query(done))[0]["done"]

    assert await heavy.visit(platform) and heavy.item is not None
    assert await count() == 0
    # The next visit is whole: it opens its transactions, takes the item behind the cut one, and commits.
    assert not await heavy.visit(platform)
    assert await count() == 1
    [line] = errors()
    assert line.startswith(f"Recovery was cut: {kind} of ")
    assert f" in environment {platform.scope.environment_id}; the scan tries it again in 5 s" in line
    # Once its wait ends the item is tried again, and it goes on when its computation ends in time.
    heavy.light = True
    platform.clock += 4
    assert not await heavy.visit(platform) and await count() == 1
    platform.clock += 1
    assert not await heavy.visit(platform) and await count() == 2


async def test_an_item_cut_while_its_run_is_read_is_put_off(platform, slow_read, errors):
    done = await due_waits(platform)

    async def count() -> int:
        return (await platform.query(done))[0]["done"]

    # Reading a run in a worker thread is that item's own work, as its transition is.
    assert await slow_read.visit(platform) and slow_read.item is not None
    assert await count() == 0
    assert not await slow_read.visit(platform)
    assert await count() == 1
    [line] = errors()
    assert line.startswith("Recovery was cut: deadline of ")
    assert "the scan tries it again in 5 s" in line
    slow_read.light = True
    platform.clock += 5
    assert not await slow_read.visit(platform) and await count() == 2


async def test_a_call_that_outlives_its_scan_counts_for_its_own_tenant(
    platform, services, access_db, provisioned, scheduler_url, monkeypatch
):
    from firefly_weave.access.models import Grant
    from firefly_weave.persistence.uow import UnitOfWork
    from firefly_weave.runtime import scheduler
    from firefly_weave.settings import Settings
    from firefly_weave.triggers.scheduler import Scheduler

    access = access_db[2]
    other = type(platform)(**{**vars(platform), "scope": provisioned[1][1]})
    for role in ("developer", "deployer", "operator", "viewer"):
        scope = other.scope.model_copy(update={"environment_id": None}) if role == "developer" else other.scope
        await access.grant(provisioned[0], platform.actor.id, Grant(role=role, scope=scope))
    other.actor = platform.actor = await access.load_principal(platform.actor.id)
    pause = workflow("pause", [{"id": "w", "kind": "wait", "durationSeconds": 1}])
    activation, others = await platform.publish(pause), await other.publish(pause)

    async def due(tenant, of, move):
        run = await tenant.start(of, move=move)
        await platform.query("SELECT pg_sleep_until(max(deadline)) FROM run_deadlines WHERE node_id='w'")
        return run

    async def status(run):
        return (await platform.state(run.id))["status"]

    entered, release, loop = [], threading.Event(), asyncio.get_running_loop()
    original = kernel.transition

    def transition(state, event, artifact):
        if event.type == "wait_elapsed" and state.input["moveId"] == "M-1" and not release.is_set():
            # It goes on after the scan's bound ran out, and no slot comes back before it ends.
            entered.append(event.id)
            bound = execution._bound.get()
            loop.call_soon_threadsafe(bound.reschedule, loop.time())
            release.wait(60)
        return original(state, event, artifact)

    monkeypatch.setattr(kernel, "transition", transition)
    engine = create_async_engine(scheduler_url, hide_parameters=True)
    recovery = scheduler.RecoveryLoop(
        Settings(scheduler_enabled=False, database_url=access_db[3].render_as_string(hide_password=False)),
        UnitOfWork(access_db[0]),
        platform.recovery,
        services(access_db[0]).resolve(Scheduler),
    )
    recovery.engine = engine
    try:
        mine = await due(platform, activation, "M-1")
        for move in ("M-2", "M-3", "M-4"):
            theirs = await due(other, others, move)
            platform.clock += 600
            await recovery.cycle()
            assert (await status(theirs), await status(mine)) == ("succeeded", "waiting")
            # Its call still runs, and it got no second slot.
            assert len(entered) == 1
    finally:
        release.set()
        await engine.dispose()


async def test_a_lost_connection_still_ends_the_scan(platform, broken, errors, monkeypatch):
    from firefly_weave.runtime import recovery

    activation = await moving(platform)
    bad = await failed_task(platform, activation, "M-bad")
    original = recovery.RuntimeRepository.persist

    async def persist(self, *args, **kwargs):
        # The server ends this connection before the write.
        pid = await self.tx.session.scalar(text("SELECT pg_backend_pid()"))
        await platform.query("SELECT pg_terminate_backend(:pid)", pid=pid)
        return await original(self, *args, **kwargs)

    monkeypatch.setattr(recovery.RuntimeRepository, "persist", persist)
    with pytest.raises(DBAPIError):
        await platform.scan(1)
    assert errors() == []
    monkeypatch.undo()
    await platform.scan(1)
    assert (await platform.state(bad.id))["status"] == "failed"
