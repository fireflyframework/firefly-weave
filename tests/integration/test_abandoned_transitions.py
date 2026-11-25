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

"""What a transition nobody waits for leaves behind on real PostgreSQL: nothing."""

import asyncio
import threading
from uuid import uuid4

import pytest
from transaction_platform import build, workflow

from firefly_weave.access.audit import AuditContext
from firefly_weave.compiler.work import ExecutionAbandoned
from firefly_weave.contracts.runtime import StartRunRequest
from firefly_weave.definitions.models import CatalogError
from firefly_weave.operations import execution
from firefly_weave.operations.execution import ReservedSlots, request_execution
from firefly_weave.runtime import kernel

pytestmark = pytest.mark.integration


@pytest.fixture
async def platform(worker_setup, services, access_db, monkeypatch):
    return await build(worker_setup, services, access_db, monkeypatch)


class Paused:
    """Stops the transition of the first event of one kind in the middle until it is told to go on."""

    def __init__(self, monkeypatch, kind: str) -> None:
        self.kind, self.reached, self.resumed, self.ends = kind, threading.Event(), threading.Event(), []
        self.boundaries, self.began = 0, lambda: None
        self._advance, self._transition = kernel._advance_owned, kernel.transition
        monkeypatch.setattr(kernel, "_advance_owned", self.advance)
        monkeypatch.setattr(kernel, "transition", self.transition)

    def advance(self, cursor, *args, **settings):
        if cursor.event.type == self.kind and not self.reached.is_set():
            self.boundaries += 1
            if self.boundaries == 2:
                self.reached.set()
                self.began()
                assert self.resumed.wait(30)
        return self._advance(cursor, *args, **settings)

    def transition(self, state, event, artifact):
        if event.type != self.kind:
            return self._transition(state, event, artifact)
        try:
            result = self._transition(state, event, artifact)
        except BaseException as error:
            self.ends.append(type(error))
            raise
        self.ends.append(result.state.status)
        return result


async def every_row(platform) -> dict[str, int]:
    """How many rows each table has."""
    tables = await platform.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY 1")
    counts = " UNION ALL ".join(
        f"SELECT '{t['tablename']}' AS name,count(*) AS n FROM {t['tablename']}" for t in tables
    )
    return {row["name"]: row["n"] for row in await platform.query(counts)}


async def test_a_recovery_visit_cut_inside_an_event_leaves_nothing(platform, monkeypatch):
    steps = [
        {"id": "pause", "kind": "wait", "durationSeconds": 1},
        {
            "id": "each",
            "kind": "forEach",
            "items": {"literal": list(range(50))},
            "body": {
                "steps": [{"id": "pick", "kind": "transform", "value": {"ref": "/item"}}],
                "output": {"literal": 1},
            },
        },
    ]
    run = await platform.start(await platform.publish(workflow("pause-and-loop", steps)))
    await platform.query("SELECT pg_sleep_until(max(deadline)) FROM run_deadlines WHERE node_id='pause'")
    before, state = await every_row(platform), await platform.state(run.id)
    paused, reservation = Paused(monkeypatch, "wait_elapsed"), ReservedSlots(1)

    async def visit():
        async with reservation.execution():
            await platform.scan(1)

    task = asyncio.create_task(visit())
    try:
        assert await asyncio.to_thread(paused.reached.wait, 30)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    finally:
        paused.resumed.set()
    assert await asyncio.to_thread(reservation.slots.acquire, True, 10)
    reservation.slots.release()
    assert paused.ends == [ExecutionAbandoned]
    assert (await every_row(platform), await platform.state(run.id)) == (before, state)
    # The event was never recorded, so the next visit handles it.
    await visit()
    assert paused.ends == [ExecutionAbandoned, "succeeded"]
    assert (await platform.state(run.id))["status"] == "succeeded"


LOOP = {
    "id": "each",
    "kind": "forEach",
    "items": {"literal": list(range(5))},
    "body": {"steps": [{"id": "pick", "kind": "transform", "value": {"ref": "/item"}}], "output": {"literal": 1}},
}


async def refused(monkeypatch, paused, request):
    """Send ``request``; once its transition has begun, the event loop's clock passes the request's time."""
    loop = asyncio.get_running_loop()
    clock, passed = loop.time, [0.0]
    with monkeypatch.context() as patched:
        patched.setattr(loop, "time", lambda: clock() + passed[0], raising=False)
        paused.began = lambda: loop.call_soon_threadsafe(passed.__setitem__, 0, execution.REQUEST_PURE_SECONDS)
        try:
            with pytest.raises(CatalogError) as refusal:
                async with request_execution():
                    await request()
        finally:
            paused.resumed.set()
    assert paused.reached.is_set()
    assert (refusal.value.status, refusal.value.code) == (429, "WV-OPERATION-CAPACITY")
    assert refusal.value.retry_after == 30
    # Every slot comes back once the thread has ended; a free one alone says nothing of it, since there are more.
    taken = [await asyncio.to_thread(execution._work_slots.acquire, True, 10) for _ in range(execution.WORK_SLOTS)]
    for _ in filter(None, taken):
        execution._work_slots.release()
    assert all(taken)


async def test_a_start_whose_computation_takes_too_long_leaves_nothing(platform, monkeypatch):
    activation = await platform.publish(workflow("long-start", [LOOP]))
    before, paused, key = await every_row(platform), Paused(monkeypatch, "started"), str(uuid4())
    request = StartRunRequest(activation_id=activation.id, input={"moveId": "M-1", "quantity": 2})

    async def start():
        return await platform.runtime.start(platform.actor, platform.scope, request, key, context=AuditContext())

    await refused(monkeypatch, paused, start)
    assert paused.ends == [ExecutionAbandoned]
    assert await every_row(platform) == before
    # The same key starts it later, when it takes less.
    async with request_execution():
        run = await start()
    assert run.state.status == "succeeded"
    assert (await start()).id == run.id


async def test_a_completion_whose_computation_takes_too_long_leaves_its_task_leased(platform, monkeypatch):
    lookup = {
        "id": "lookup",
        "kind": "action",
        "uses": "reports.lookup@1.0.0",
        "with": {"object": {"reference": {"ref": "/input/moveId"}}},
    }
    run = await platform.start(await platform.publish(workflow("long-completion", [lookup, LOOP])))
    lease = await platform.lease("lookup")
    before, state = await every_row(platform), await platform.state(run.id)
    paused, completion = Paused(monkeypatch, "task_completed"), uuid4()

    async def complete():
        async with platform.runtime.definitions.transaction(platform.scope, None) as tx:
            return await platform.tasks.complete(
                tx,
                lease.proof,
                completion,
                {"count": 1},
                actor=platform.actor,
                scope=platform.scope,
                context=AuditContext(),
            )

    await refused(monkeypatch, paused, complete)
    assert paused.ends == [ExecutionAbandoned]
    assert (await every_row(platform), await platform.state(run.id)) == (before, state)
    [task] = await platform.query("SELECT status FROM task_intents WHERE run_id=:run", run=run.id)
    assert task["status"] == "leased"
    async with request_execution():
        await complete()
    assert (await platform.state(run.id))["status"] == "succeeded"
