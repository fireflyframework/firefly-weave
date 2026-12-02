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

"""Actual unfinished work, cancellation, and independent control reservation."""

import asyncio
import threading
import time

import pytest

from firefly_weave.definitions.models import CatalogError
from firefly_weave.operations.execution import execute_pure


async def test_unfinished_work_retains_two_slots_and_control_remains_responsive():
    entered = [threading.Event(), threading.Event()]
    release = threading.Event()
    exited = [threading.Event(), threading.Event()]

    def blocked(index):
        entered[index].set()
        try:
            release.wait(5)
        finally:
            exited[index].set()
        return index

    tasks = [asyncio.create_task(execute_pure(lambda i=i: blocked(i))) for i in range(2)]
    try:
        for ready in entered:
            assert await asyncio.to_thread(ready.wait, 2)
        async with asyncio.timeout(0.2):
            assert await execute_pure(lambda: "control", control=True) == "control"
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        with pytest.raises(CatalogError, match="capacity"):
            await execute_pure(lambda: "must not queue")
        assert not any(done.is_set() for done in exited)
    finally:
        release.set()
        await asyncio.gather(*tasks, return_exceptions=True)
        for done in exited:
            assert await asyncio.to_thread(done.wait, 2)
    assert await execute_pure(lambda: "recovered") == "recovered"


async def test_request_ownership_keeps_slot_after_pure_result_until_response_end():
    from firefly_weave.operations.execution import request_execution

    async with request_execution():
        assert await execute_pure(lambda: "computed") == "computed"
        async with request_execution():
            with pytest.raises(CatalogError, match="capacity"):
                async with request_execution():
                    raise AssertionError("third request admitted")
            async with request_execution(control=True):
                assert await execute_pure(lambda: "metadata") == "metadata"


async def test_machine_acquisitions_share_four_actual_slots(monkeypatch):
    from firefly_weave.connections.machine_tokens import MachineTokenService
    from firefly_weave.connectors.http import HttpPolicy
    from firefly_weave.contracts.connectors import ConnectorFailure

    entered = asyncio.Event()
    release = asyncio.Event()
    count = 0

    async def blocked(self, context, profile):
        nonlocal count
        count += 1
        if count == 4:
            entered.set()
        await release.wait()
        return object()

    monkeypatch.setattr(MachineTokenService, "_acquire", blocked, raising=False)
    instances = [MachineTokenService(HttpPolicy()) for _ in range(5)]
    tasks = [asyncio.create_task(instance.acquire(None, None)) for instance in instances[:4]]
    try:
        async with asyncio.timeout(1):
            await entered.wait()
        with pytest.raises(ConnectorFailure):
            await instances[4].acquire(None, None)
        assert count == 4
    finally:
        release.set()
        await asyncio.gather(*tasks, return_exceptions=True)


async def test_debug_slot_covers_inspection_and_actual_thread_lifetime():
    from firefly_weave.operations.execution import debug_execution

    entered, release, exited = threading.Event(), threading.Event(), threading.Event()

    def blocked():
        entered.set()
        try:
            release.wait(5)
        finally:
            exited.set()

    async def run():
        async with debug_execution():
            await execute_pure(blocked)

    task = asyncio.create_task(run())
    try:
        assert await asyncio.to_thread(entered.wait, 2)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        with pytest.raises(CatalogError):
            async with debug_execution():
                raise AssertionError("cancelled debug still running")
        assert await execute_pure(lambda: "ordinary-work") == "ordinary-work"
    finally:
        release.set()
        await asyncio.gather(task, return_exceptions=True)
        assert await asyncio.to_thread(exited.wait, 2)
    async with debug_execution():
        assert await execute_pure(lambda: "debug-recovered") == "debug-recovered"


async def test_inventory_slot_is_reserved_apart_from_request_admission():
    from firefly_weave.operations.execution import CONTROL_SLOTS, inventory_execution, request_execution

    entered, release, exited = threading.Event(), threading.Event(), threading.Event()

    def blocked():
        entered.set()
        try:
            release.wait(5)
        finally:
            exited.set()

    async def classify():
        async with inventory_execution():
            await execute_pure(blocked, control=True)

    requests = [request_execution() for _ in range(2)] + [request_execution(control=True) for _ in range(CONTROL_SLOTS)]
    for request in requests:
        await request.__aenter__()
    try:
        async with inventory_execution():
            assert await execute_pure(lambda: "classified", control=True) == "classified"
            assert await execute_pure(lambda: "classified again", control=True) == "classified again"
            with pytest.raises(CatalogError, match="capacity"):
                async with inventory_execution():
                    raise AssertionError("a second inventory owner was admitted")
    finally:
        for request in reversed(requests):
            await request.__aexit__(None, None, None)
    task = asyncio.create_task(classify())
    try:
        assert await asyncio.to_thread(entered.wait, 2)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        with pytest.raises(CatalogError, match="capacity"):
            async with inventory_execution():
                raise AssertionError("a cancelled classification was still running")
    finally:
        release.set()
        await asyncio.gather(task, return_exceptions=True)
        assert await asyncio.to_thread(exited.wait, 2)
    async with inventory_execution():
        assert await execute_pure(lambda: "recovered", control=True) == "recovered"


async def hold_work_slots():
    """Requests that hold every work slot until each one ends."""
    from firefly_weave.operations.execution import WORK_SLOTS, request_execution

    holders = [request_execution() for _ in range(WORK_SLOTS)]
    for holder in holders:
        await holder.__aenter__()
    return holders


async def waiting(task):
    """Let a new request run until it waits for a slot: it is neither admitted nor refused."""
    await asyncio.sleep(0)
    assert not task.done()


async def admitted(name, order=None, done=None):
    from firefly_weave.operations.execution import request_execution

    async with request_execution():
        if order is not None:
            order.append(name)
        if done is not None:
            await done.wait()
    return name


async def ended(tasks, holders):
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    for holder in holders:
        await holder.__aexit__(None, None, None)


@pytest.mark.parametrize(
    "moment", ["before the slot frees", "just after it stopped waiting", "after it was handed the slot"]
)
async def test_a_request_that_stops_waiting_leaves_the_freed_slot_to_the_next_one(monkeypatch, moment):
    """A cancelled waiter never keeps the slot that a finishing request owes the request waiting after it."""
    from firefly_weave.operations import execution

    monkeypatch.setattr(execution, "REQUEST_SLOT_WAIT_SECONDS", 30, raising=False)
    holders = await hold_work_slots()
    tasks = [asyncio.create_task(admitted("gone"))]
    try:
        async with asyncio.timeout(5):
            await waiting(tasks[0])
            tasks.append(asyncio.create_task(admitted("next")))
            await waiting(tasks[1])
            if moment == "before the slot frees":
                tasks[0].cancel()
                await asyncio.gather(tasks[0], return_exceptions=True)
                # It left the list as it stopped, so cancelled requests never pile up while the slots stay held.
                assert len(execution._waiting[execution._work_slots]) == 1
                await holders.pop().__aexit__(None, None, None)
            elif moment == "just after it stopped waiting":
                # Still listed when the slot frees, since it has not run since it was cancelled.
                tasks[0].cancel()
                await holders.pop().__aexit__(None, None, None)
            else:
                # The slot is handed to the request that waited longest, which is cancelled before it can use it.
                await holders.pop().__aexit__(None, None, None)
                tasks[0].cancel()
            await asyncio.gather(tasks[0], return_exceptions=True)
            assert await tasks[1] == "next"
    finally:
        await ended(tasks, holders)


async def test_a_freed_slot_goes_to_the_request_that_waited_longest(monkeypatch):
    """A request that arrives as a slot frees waits behind the requests already waiting, in arrival order."""
    from firefly_weave.operations import execution

    monkeypatch.setattr(execution, "REQUEST_SLOT_WAIT_SECONDS", 30, raising=False)
    order: list[str] = []
    done = {name: asyncio.Event() for name in ("w1", "w2", "n")}
    holders = await hold_work_slots()
    tasks = {}
    try:
        async with asyncio.timeout(5):
            for name in ("w1", "w2"):
                tasks[name] = asyncio.create_task(admitted(name, order, done[name]))
                await waiting(tasks[name])
            await holders.pop().__aexit__(None, None, None)
            tasks["n"] = asyncio.create_task(admitted("n", order, done["n"]))
            await waiting(tasks["n"])
            await holders.pop().__aexit__(None, None, None)
            await asyncio.sleep(0)
            assert order == ["w1", "w2"]
            done["w1"].set()
            await tasks["w1"]
            await asyncio.sleep(0)
            assert order == ["w1", "w2", "n"]
    finally:
        for event in done.values():
            event.set()
        await ended(list(tasks.values()), holders)


async def test_a_slot_handed_over_as_the_wait_ends_admits_the_request(monkeypatch):
    """The wait ends, but the slot was already handed to this request: it is admitted, and the slot is not lost."""
    from firefly_weave.operations import execution

    monkeypatch.setattr(execution, "REQUEST_SLOT_WAIT_SECONDS", 0, raising=False)
    holders = await hold_work_slots()
    tasks = [asyncio.create_task(admitted("on time"))]
    try:
        async with asyncio.timeout(5):
            await waiting(tasks[0])
            # Its wait has already run out; the slot frees before the request sees that.
            await holders.pop().__aexit__(None, None, None)
            assert await tasks[0] == "on time"
            assert await admitted("after") == "after"
    finally:
        await ended(tasks, holders)


async def test_a_slot_freed_by_a_pure_call_that_outlived_its_request_goes_to_a_waiting_request(monkeypatch):
    """The pure-execution thread frees the slot, and the request waiting on the event loop is admitted."""
    from firefly_weave.operations import execution
    from firefly_weave.operations.execution import request_execution

    monkeypatch.setattr(execution, "REQUEST_SLOT_WAIT_SECONDS", 30, raising=False)
    entered, release = threading.Event(), threading.Event()

    async def outlived():
        async with request_execution():
            await execute_pure(lambda: (entered.set(), release.wait(10)))

    holders = await hold_work_slots()
    await holders.pop().__aexit__(None, None, None)
    tasks = [asyncio.create_task(outlived())]
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        # The request ends, but its pure call keeps the slot until its thread leaves.
        tasks[0].cancel()
        await asyncio.gather(tasks[0], return_exceptions=True)
        tasks.append(asyncio.create_task(admitted("waiting")))
        await waiting(tasks[1])
        release.set()
        async with asyncio.timeout(5):
            assert await tasks[1] == "waiting"
    finally:
        release.set()
        await ended(tasks, holders)


async def test_a_slot_freed_after_thousands_of_requests_stopped_waiting_reaches_the_next_one(monkeypatch):
    """Passing over many requests that stopped waiting neither fails the finishing request nor loses its slot."""
    from firefly_weave.operations import execution
    from firefly_weave.operations.execution import WORK_SLOTS

    monkeypatch.setattr(execution, "REQUEST_SLOT_WAIT_SECONDS", 30, raising=False)
    holders = await hold_work_slots()
    gone = [asyncio.create_task(admitted(index)) for index in range(2000)]
    tasks = [*gone, asyncio.create_task(admitted("last"))]
    try:
        await waiting(tasks[-1])
        # A burst of cancellations: every one of them is still listed when the slot frees.
        for task in gone:
            task.cancel()
        await holders.pop().__aexit__(None, None, None)
        async with asyncio.timeout(5):
            assert await tasks[-1] == "last"
        await asyncio.gather(*gone, return_exceptions=True)
    finally:
        await ended(tasks, holders)
    assert execution._work_slots._value == WORK_SLOTS


async def test_requests_whose_wait_ran_out_during_a_stall_take_slots_freed_meanwhile(monkeypatch):
    """The event loop stalls: the waits run out and slots free before the waiting requests run again."""
    from firefly_weave.operations import execution

    monkeypatch.setattr(execution, "REQUEST_SLOT_WAIT_SECONDS", 0, raising=False)
    holders = await hold_work_slots()
    tasks = [asyncio.create_task(admitted(index)) for index in range(5)]
    try:
        await waiting(tasks[0])
        # With no wait left, each timeout runs on the next turn of the loop, before these requests run again.
        await asyncio.sleep(0)
        while holders:
            await holders.pop().__aexit__(None, None, None)
        async with asyncio.timeout(5):
            assert await asyncio.gather(*tasks) == list(range(5))
    finally:
        await ended(tasks, holders)


async def test_a_slot_freed_on_a_pure_execution_thread_passes_over_a_request_that_stopped_waiting(monkeypatch):
    """The thread hands the slot to a request cancelled a moment before; the event loop passes it to the next one."""
    from firefly_weave.operations import execution
    from firefly_weave.operations.execution import request_execution

    monkeypatch.setattr(execution, "REQUEST_SLOT_WAIT_SECONDS", 30, raising=False)
    entered, release = threading.Event(), threading.Event()

    async def outlived():
        async with request_execution():
            await execute_pure(lambda: (entered.set(), release.wait(10)))

    holders = await hold_work_slots()
    await holders.pop().__aexit__(None, None, None)
    tasks = [asyncio.create_task(outlived())]
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        tasks[0].cancel()
        await asyncio.gather(tasks[0], return_exceptions=True)
        for name in ("gone", "next"):
            tasks.append(asyncio.create_task(admitted(name)))
            await waiting(tasks[-1])
        # Cancelled but not yet run, so still listed: the thread frees the slot while the event loop is held here.
        tasks[1].cancel()
        release.set()
        for thread in threading.enumerate():
            if thread.name == "weave-pure":
                thread.join(5)
        async with asyncio.timeout(5):
            assert await tasks[2] == "next"
    finally:
        release.set()
        await ended(tasks, holders)


class Held:
    """A pure call that stays running until it is released."""

    def __init__(self):
        self.entered, self.release = threading.Event(), threading.Event()

    def __call__(self):
        self.entered.set()
        return self.release.wait(10)

    async def started(self):
        assert await asyncio.to_thread(self.entered.wait, 5)


async def eventually(admission):
    """A released thread gives its slot back just after its call returned."""
    async with asyncio.timeout(5):
        while True:
            try:
                return await admission()
            except CatalogError:
                await asyncio.sleep(0.01)


async def test_an_item_cut_by_its_bound_knows_it():
    """Neither a shutdown nor any other timeout is the item's own bound."""
    from firefly_weave.operations.execution import bounded, was_cut

    seen = {}

    async def item(name):
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            seen[name] = was_cut()
            raise

    async def shut_down():
        async with bounded(30):
            await item("a shutdown")

    with pytest.raises(TimeoutError):
        async with bounded(0.01):
            await item("its bound")
    task = asyncio.create_task(shut_down())
    await asyncio.sleep(0)
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    with pytest.raises(TimeoutError):
        async with asyncio.timeout(0.01), bounded(30):
            await item("another timeout")
    async with bounded(30):
        with pytest.raises(TimeoutError):
            async with bounded(0.01):
                await item("the nearest bound")
        # The bound that ran out has ended, and the one around it hasn't run out.
        assert not was_cut()
    assert seen == {"its bound": True, "a shutdown": False, "another timeout": False, "the nearest bound": True}
    assert not was_cut()


async def test_a_watched_pure_call_says_whether_it_began():
    """Work stopped while it waits for a slot has begun nothing and says that it waited; a refused call doesn't."""
    from firefly_weave.operations.execution import ReservedSlots, watch_pure

    reservation, held, watched, inside = ReservedSlots(1), Held(), [], []

    def state(pure):
        return pure.begun, pure.waiting

    async def holder():
        async with reservation.execution():
            await execute_pure(held)

    async def item():
        with watch_pure() as pure:
            watched.append(pure)
            assert state(pure) == (False, False)
            async with reservation.execution(wait=30):
                with watch_pure() as nested:
                    await execute_pure(lambda: inside.append((state(pure), state(nested))))
            assert state(pure) == state(nested) == (True, False)

    tasks = [asyncio.create_task(holder())]
    try:
        async with asyncio.timeout(10):
            await held.started()
            for _ in range(2):
                tasks.append(asyncio.create_task(item()))
                await waiting(tasks[-1])
            assert [state(pure) for pure in watched] == [(False, True), (False, True)]
            with watch_pure() as refused, pytest.raises(CatalogError, match="capacity"):
                async with reservation.execution(wait=0.01):
                    await execute_pure(lambda: "never")
            assert state(refused) == (False, False)
            tasks[1].cancel()
            await asyncio.gather(tasks[1], return_exceptions=True)
            held.release.set()
            await tasks[2]
    finally:
        held.release.set()
        await asyncio.gather(*tasks, return_exceptions=True)
    assert inside == [((True, False), (True, False))]
    assert [state(pure) for pure in watched] == [(False, True), (True, False)]


async def test_an_owner_at_its_limit_is_refused_and_another_owner_is_admitted():
    """A call that outlived its caller still counts for its owner, and only for it."""
    from firefly_weave.operations.execution import ReservedSlots

    reservation, held = ReservedSlots(3, per_owner=1), Held()

    async def call(owner, work=lambda: "admitted", **options):
        async with reservation.execution(owner, **options):
            return await execute_pure(work)

    task = asyncio.create_task(call("one", held))
    try:
        await held.started()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        async with asyncio.timeout(5):
            # Two slots are free, and no time to wait changes whose limit it is.
            for hold in (False, True):
                with pytest.raises(CatalogError, match="capacity") as refused:
                    await call("one", wait=30, hold=hold)
                assert (refused.value.status, refused.value.code) == (429, "WV-OPERATION-CAPACITY")
            assert await call("another") == await call("another") == "admitted"
            assert await call(None) == "admitted"
    finally:
        held.release.set()
        await asyncio.gather(task, return_exceptions=True)
    assert await eventually(lambda: call("one")) == "admitted"
    assert await call("one") == "admitted"


async def test_a_full_reservation_is_waited_for_in_order():
    """A waiter that leaves, or whose wait runs out, keeps neither a slot nor its owner's place."""
    from firefly_weave.operations.execution import ReservedSlots

    reservation, held, order = ReservedSlots(1, per_owner=1), Held(), []

    async def call(owner, wait, work=None):
        async with reservation.execution(owner, wait=wait):
            return await execute_pure(work or (lambda: order.append(owner)))

    tasks = [asyncio.create_task(call("holder", 0.0, held))]
    try:
        async with asyncio.timeout(10):
            await held.started()
            for owner in ("left", "first", "second"):
                tasks.append(asyncio.create_task(call(owner, 30)))
                await waiting(tasks[-1])
            tasks[1].cancel()
            await asyncio.gather(tasks[1], return_exceptions=True)
            with pytest.raises(CatalogError, match="capacity"):
                await call("late", 0.01)
            with pytest.raises(CatalogError, match="capacity"):
                await call("in no hurry", 0.0)
            # Both may wait again: neither has a place left over.
            for owner in ("left", "late"):
                tasks.append(asyncio.create_task(call(owner, 30)))
                await waiting(tasks[-1])
            held.release.set()
            await asyncio.gather(*(task for task in tasks if task is not tasks[1]))
    finally:
        held.release.set()
        await asyncio.gather(*tasks, return_exceptions=True)
    assert order == ["first", "second", "left", "late"]
    for owner in ("holder", "left", "late"):
        await eventually(lambda owner=owner: call(owner, 0.0))
    assert reservation.slots._value == 1


async def test_a_held_place_is_taken_on_entry_and_given_back_after_its_last_thread():
    from firefly_weave.operations.execution import ReservedSlots, request_execution

    reservation, held = ReservedSlots(2, per_owner=1), Held()

    async def hold(owner, work=lambda: "held"):
        async with reservation.execution(owner, hold=True):
            return await execute_pure(work)

    async with request_execution(control=True), reservation.execution("one", hold=True):
        # Nothing has been computed, and both the owner's place and the slot are already taken.
        with pytest.raises(CatalogError, match="capacity"):
            await hold("one")
        async with reservation.execution("another", hold=True):
            with pytest.raises(CatalogError, match="capacity"):
                await hold("a third")
            assert await execute_pure(lambda: "another") == "another"
        assert await hold("a third") == "held"
        assert await execute_pure(lambda: "once") == "once"
        assert await execute_pure(lambda: "again") == "again"
    assert await hold("one") == "held"
    task = asyncio.create_task(hold("one", held))
    try:
        await held.started()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        with pytest.raises(CatalogError, match="capacity"):
            await hold("one")
        assert await hold("another") == "held"
    finally:
        held.release.set()
        await asyncio.gather(task, return_exceptions=True)
    assert await eventually(lambda: hold("one")) == "held"
    assert reservation.slots._value == 2


@pytest.mark.parametrize("ending", ["its caller is cancelled", "its event loop ends"])
def test_a_cancelled_call_ends_and_returns_its_slot(ending):
    """The thread learns that its result has nobody left to go to, however the wait ended."""
    from firefly_weave.compiler.work import ExecutionAbandoned, stop_if_abandoned
    from firefly_weave.operations.execution import ReservedSlots

    reservation, entered, finished, ends = ReservedSlots(1), threading.Event(), threading.Event(), []

    def computes():
        stop_if_abandoned()
        entered.set()
        try:
            # It gives up by itself so that the test can't leave a thread behind.
            while not finished.wait(0.001):
                stop_if_abandoned()
        except ExecutionAbandoned:
            ends.append("abandoned")
            raise

    async def call():
        async with reservation.execution():
            await execute_pure(computes)

    async def left():
        task = asyncio.create_task(call())
        assert await asyncio.to_thread(entered.wait, 5)
        if ending == "its caller is cancelled":
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task

    try:
        asyncio.run(left())
        assert reservation.slots.acquire(timeout=5)
        assert ends == ["abandoned"]
    finally:
        finished.set()


async def test_a_call_somebody_waits_for_is_not_abandoned():
    """Neither another call that was left, nor one that ended, ends the next one."""
    from firefly_weave.compiler.work import abandoned

    held = Held()
    task = asyncio.create_task(execute_pure(held))
    try:
        await held.started()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        for _ in range(2):
            asked = await execute_pure(lambda: abandoned.get()(), control=True)
            assert asked is False
        # Each flag is its own call's: nothing around it can ask it.
        assert abandoned.get() is None
    finally:
        held.release.set()


class Computing:
    """Pure calls that go on until nobody waits for them, or until the test ends."""

    def __init__(self):
        self.entered, self.finished = threading.Semaphore(0), threading.Event()

    def __call__(self):
        from firefly_weave.compiler.work import stop_if_abandoned

        self.entered.release()
        while not self.finished.wait(0.001):
            stop_if_abandoned()

    async def started(self, count=1):
        for _ in range(count):
            assert await asyncio.to_thread(self.entered.acquire, True, 5)


@pytest.fixture
def computing():
    call = Computing()
    yield call
    call.finished.set()


@pytest.fixture
async def clock():
    """The event loop's clock, which the test moves."""
    from test_transport import StoppedClock

    with StoppedClock() as stopped:
        yield stopped


def taking(clock, seconds, result=None):
    """A pure call that takes ``seconds`` of the stopped clock."""

    def call():
        clock.now += seconds
        return result

    return call


async def test_two_long_requests_end_and_another_is_admitted(computing, clock):
    """Both hold a slot until their time is over, then answer 429; the next request takes a slot they gave back."""
    from json import loads

    from test_transport import request

    from firefly_weave.operations.execution import REQUEST_PURE_SECONDS, WORK_SLOTS
    from firefly_weave.operations.transport import BodyBoundary

    async def downstream(scope, receive, send):
        if scope["path"].startswith("/long"):
            await execute_pure(computing, limited=True)
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"{}"})

    app = BodyBoundary(downstream)
    long = [asyncio.create_task(request(app, "POST", f"/long/{index}")) for index in range(WORK_SLOTS)]
    try:
        await computing.started(WORK_SLOTS)
        clock.move_to(REQUEST_PURE_SECONDS - 2 * clock.resolution)
        assert not await clock.turns_until(lambda: any(task.done() for task in long), turns=50)
        clock.move_to(REQUEST_PURE_SECONDS)
        assert await clock.turns_until(lambda: all(task.done() for task in long))
        for task in long:
            [start, body] = task.result()
            assert (start["status"], loads(body["body"])["code"]) == (429, "WV-OPERATION-CAPACITY")
            assert dict(start["headers"])[b"retry-after"] == b"30"
        # Its wait for a slot doesn't run out on a stopped clock: it ends when a thread gives its slot back.
        assert (await request(app, "POST", "/short"))[0]["status"] == 200
    finally:
        for task in long:
            task.cancel()
        await asyncio.gather(*long, return_exceptions=True)


async def test_the_calls_of_one_request_share_its_time(computing, clock):
    """Calls without the limit neither use that time nor end with it, and the next request has its own."""
    from firefly_weave.operations.execution import ComputedTooLong, request_execution

    async with request_execution():
        assert await execute_pure(taking(clock, 20, "first"), limited=True) == "first"
        assert await execute_pure(taking(clock, 100, "unlimited")) == "unlimited"
        second = asyncio.create_task(execute_pure(computing, limited=True))
        await computing.started()
        clock.now += 10 - 2 * clock.resolution
        assert not await clock.turns_until(second.done, turns=50)
        clock.now += 2 * clock.resolution
        assert await clock.turns_until(second.done)
        with pytest.raises(CatalogError) as refused:
            await second
        assert (refused.value.status, refused.value.code) == (429, "WV-OPERATION-CAPACITY")
        assert refused.value.retry_after == 30
        # Nothing more is started for it, and the refusal says that its own time ran out: Force end goes on in SQL.
        with pytest.raises(CatalogError) as refused:
            await execute_pure(lambda: pytest.fail("started"), limited=True)
        assert refused.value.retry_after == 30
        assert isinstance(refused.value, ComputedTooLong)
    async with request_execution():
        assert await execute_pure(taking(clock, 29, "another"), limited=True) == "another"


@pytest.mark.parametrize(
    ("start", "early"),
    [(None, 0.5), (524272.30975786137, 0.0)],
    ids=["the loop runs the time-out just before its deadline", "the clock's floats round the time spent short"],
)
async def test_a_request_whose_time_ran_out_starts_no_other_limited_call(computing, clock, start, early):
    """The loop runs a timer once its deadline is less than its clock's resolution away, and a clock far from zero
    rounds what a call took: neither leaves the request time once its call's time ran out. Its next limited call is
    refused as too long, not as busy, and isn't started."""
    from firefly_weave.operations.execution import ComputedTooLong, request_execution

    if start is not None:
        clock.started = clock.now = start
    async with request_execution():
        assert await execute_pure(taking(clock, 20, "first"), limited=True) == "first"
        last = asyncio.create_task(execute_pure(computing, limited=True))
        await computing.started()
        clock.now += 10 - early * clock.loop._clock_resolution
        assert await clock.turns_until(last.done)
        with pytest.raises(ComputedTooLong):
            await last
        with pytest.raises(CatalogError) as refused:
            await execute_pure(lambda: pytest.fail("started"), limited=True)
        assert isinstance(refused.value, ComputedTooLong)
        assert refused.value.retry_after == 30


async def test_a_call_that_times_out_by_itself_is_not_the_requests_limit(clock):
    from firefly_weave.operations.execution import request_execution

    def slow():
        raise TimeoutError("its own")

    async with request_execution():
        with pytest.raises(TimeoutError, match="its own"):
            await execute_pure(slow, limited=True)


@pytest.mark.parametrize(
    "ends", ["raises", "returns", "cut"], ids=["it raises", "it returns", "the request's time cuts it"]
)
async def test_only_a_call_that_answers_gives_its_caller_the_limits_it_ran_into(clock, ends):
    """Its caller rolls back what a call ran into, also when the call took the error itself and returned. A call the
    request's time cut goes on for a while, and what it runs into then belongs to nobody: the request may go on to
    record something else."""
    from firefly_weave.compiler.work import abandoned
    from firefly_weave.operations.execution import REQUEST_PURE_SECONDS, ComputedTooLong, request_execution
    from firefly_weave.runtime.capacity import RuntimeCapacityError, capacity_failures

    entered, ran_into = threading.Event(), threading.Event()

    def computes():
        asked = abandoned.get()
        entered.set()
        until = time.monotonic() + 5
        while ends == "cut" and not asked():
            assert time.monotonic() < until, "the request never left the call"
            time.sleep(0.001)
        try:
            raise RuntimeCapacityError()
        except RuntimeCapacityError:
            ran_into.set()
            # The error is a ValueError, so a handler in the kernel may take it: the mark it left still counts.
            if ends != "returns":
                raise
        return "taken"

    failures: list[bool] = []
    token = capacity_failures.set(failures)
    try:
        async with request_execution():
            call = asyncio.create_task(execute_pure(computes, limited=True))
            if ends == "cut":
                assert await asyncio.to_thread(entered.wait, 5)
                clock.now += REQUEST_PURE_SECONDS
                assert await clock.turns_until(call.done)
            if ends == "returns":
                assert await call == "taken"
            else:
                with pytest.raises(ComputedTooLong if ends == "cut" else RuntimeCapacityError):
                    await call
            assert await asyncio.to_thread(ran_into.wait, 5)
    finally:
        capacity_failures.reset(token)
    assert failures == ([] if ends == "cut" else [True])


BACKGROUND = {
    "recovery": "firefly_weave.runtime.scheduler:RECOVERY_EXECUTION",
    "broker": "firefly_weave.triggers.kafka_loop:TURN_EXECUTION",
    "provider": "firefly_weave.providers.loop:PROVIDER_EXECUTION",
    "purge": "firefly_weave.runtime.lifecycle:PURGE_EXECUTION",
    "operations": "firefly_weave.operations.loop:OPERATIONS_EXECUTION",
    "repair": "firefly_weave.operations.loop:REPAIR_EXECUTION",
}


@pytest.mark.parametrize("work", [*BACKGROUND, "connector", "held", "inventory"])
async def test_background_work_has_no_request_limit(work, clock):
    """Also when its task began inside a request whose time is over."""
    from importlib import import_module

    from firefly_weave.operations.execution import ReservedSlots, inventory_execution, request_execution

    if work in BACKGROUND:
        module, name = BACKGROUND[work].split(":")
        execution = getattr(import_module(module), name).execution()
    elif work == "inventory":
        execution = inventory_execution()
    else:
        execution = ReservedSlots(2, per_owner=1).execution("owner", hold=work == "held")
    async with request_execution():
        await execute_pure(taking(clock, 29), limited=True)
        async with execution:
            for _ in range(2):
                assert await execute_pure(taking(clock, 100, "done"), limited=True) == "done"
    assert await execute_pure(taking(clock, 100, "done"), limited=True) == "done"


@pytest.mark.parametrize("request_slot", [False, True])
async def test_a_debug_command_has_the_request_limit(computing, clock, request_slot):
    """Every pure call of a debug request counts, also one that isn't a command."""
    from contextlib import nullcontext

    from firefly_weave.operations import execution
    from firefly_weave.operations.execution import debug_execution, request_execution

    async with request_execution() if request_slot else nullcontext(), debug_execution():
        assert await execute_pure(taking(clock, 20, "restored")) == "restored"
        command = asyncio.create_task(execute_pure(computing))
        await computing.started()
        clock.now += 10
        assert await clock.turns_until(command.done)
        with pytest.raises(CatalogError) as refused:
            await command
        assert (refused.value.code, refused.value.retry_after) == ("WV-OPERATION-CAPACITY", 30)
    assert await asyncio.to_thread(execution._debug_slots.acquire, True, 5)
    execution._debug_slots.release()
