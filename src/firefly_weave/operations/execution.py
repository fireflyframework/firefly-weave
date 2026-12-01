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

"""Bounded isolation for pure CPU work; database sessions remain with their caller."""

import asyncio
import threading
from collections import deque
from collections.abc import AsyncIterator, Awaitable, Callable, Hashable, Iterator
from concurrent.futures import Future
from contextlib import asynccontextmanager, contextmanager
from contextvars import ContextVar, copy_context
from dataclasses import dataclass
from functools import partial, wraps
from typing import Final

from firefly_weave.compiler.work import abandoned
from firefly_weave.definitions.models import CatalogError

WORK_SLOTS = 2
CONTROL_SLOTS = 4
DEBUG_EXECUTION_SLOTS = 1
INVENTORY_SLOTS = 1
_work_slots = threading.BoundedSemaphore(WORK_SLOTS)
_control_slots = threading.BoundedSemaphore(CONTROL_SLOTS)
_debug_slots = threading.BoundedSemaphore(DEBUG_EXECUTION_SLOTS)
_inventory_slots = threading.BoundedSemaphore(INVENTORY_SLOTS)

# A request that finds every slot of its kind busy waits this long for a request that is ending to hand it one, so a
# short request such as a claim poll holding a slot does not refuse an operator's command outright. The wait is no
# longer than a project change waits for the project's operation lock.
REQUEST_SLOT_WAIT_SECONDS = 0.25
# The time all the limited pure calls of one request may take together (execute_pure).
REQUEST_PURE_SECONDS: Final = 30.0
# Long enough that the SDK lets the refusal stand: sent again by itself, the same request would take as long each time.
COMPUTED_TOO_LONG_RETRY_SECONDS: Final = 30
# The requests waiting for each kind of slot, longest first. While any of them waits, a freed slot is handed to the
# first one and never returned to its semaphore, so a request that arrives later cannot take it ahead of them.
_waiting: dict[threading.BoundedSemaphore, deque[tuple[asyncio.AbstractEventLoop, asyncio.Future[None]]]] = {}
_waiting_lock = threading.Lock()


def _capacity_unavailable() -> CatalogError:
    return CatalogError(429, "WV-OPERATION-CAPACITY", "Pure execution capacity unavailable")


class ComputedTooLong(CatalogError):
    """The limited pure calls of a request took REQUEST_PURE_SECONDS together, so the request left the last one.

    The answer is the same 429 as for busy slots, but only this one says that the request's own computation is too
    long: sent again, it would take as long. A refusal for busy slots stays a plain CatalogError.
    """

    def __init__(self) -> None:
        super().__init__(
            429,
            "WV-OPERATION-CAPACITY",
            "The computation of this request took too long",
            retry_after=COMPUTED_TOO_LONG_RETRY_SECONDS,
        )


def _free(slots: threading.BoundedSemaphore) -> None:
    """Hand a freed slot to the request that has waited longest for it, or return it when none waits; any thread."""
    try:
        current: asyncio.AbstractEventLoop | None = asyncio.get_running_loop()
    except RuntimeError:
        current = None
    while True:
        with _waiting_lock:
            queue = _waiting.get(slots)
            if not queue:
                slots.release()
                return
            loop, woken = queue.popleft()
            if not queue:
                del _waiting[slots]
        if loop is current:
            # Passed over in this loop, not by recursion: thousands of requests may have stopped waiting at once.
            if woken.done():
                continue
            woken.set_result(None)
            return
        try:
            loop.call_soon_threadsafe(_hand_over, slots, woken)
        except RuntimeError:  # Its event loop has closed, so nobody waits there any more.
            continue
        return


def _hand_over(slots: threading.BoundedSemaphore, woken: asyncio.Future[None]) -> None:
    """Give the slot to a waiting request on its own event loop, or to the next one if this request stopped waiting."""
    if woken.done():
        _free(slots)
    else:
        woken.set_result(None)


async def _admitted(slots: threading.BoundedSemaphore, seconds: float) -> bool:
    """Take one of ``slots``: at once if one is free and nobody waits, else when a finishing request hands one over.

    Waiting requests get freed slots in the order they arrived; one that gets none within ``seconds`` is refused.
    """
    loop = asyncio.get_running_loop()
    woken: asyncio.Future[None] = loop.create_future()
    entry = (loop, woken)
    with _waiting_lock:
        if slots not in _waiting and slots.acquire(blocking=False):
            return True
        _waiting.setdefault(slots, deque()).append(entry)
    try:
        async with asyncio.timeout(seconds):
            await woken
        return True
    except TimeoutError:
        if woken.done() and not woken.cancelled():
            # A slot handed over just as the wait ran out belongs to this request; refusing would lose it.
            return True
        # The wait ran out, but a slot may have freed while the event loop was busy. Leave the list first; with nobody
        # else waiting, taking a free slot keeps the arrival order.
        with _waiting_lock:
            queue = _waiting.get(slots)
            if queue is not None and entry in queue:
                queue.remove(entry)
                if not queue:
                    del _waiting[slots]
            return slots not in _waiting and slots.acquire(blocking=False)
    except BaseException:
        if woken.done() and not woken.cancelled():
            # Handed a slot, then cancelled before it could use it: the slot goes to the next waiting request.
            _free(slots)
        raise
    finally:
        with _waiting_lock:
            queue = _waiting.get(slots)
            if queue is not None and entry in queue:
                queue.remove(entry)
                if not queue:
                    del _waiting[slots]


class _Lease:
    def __init__(
        self,
        control: bool,
        *,
        slots: threading.BoundedSemaphore | None = None,
        admitted: bool = False,
        given_back: Callable[[], None] | None = None,
        seconds: float | None = None,
    ) -> None:
        self.slots = slots if slots is not None else (_control_slots if control else _work_slots)
        # Called once as the slot is given back, before anybody else can take it.
        self.given_back = given_back
        # What is left of the time its limited pure calls may take; None: they have no limit.
        self.seconds = seconds
        if not admitted and not self.slots.acquire(blocking=False):
            raise _capacity_unavailable()
        self.lock = threading.Lock()
        self.owned = True
        self.running = False
        self.released = False

    def enter(self) -> None:
        with self.lock:
            if not self.owned or self.running:
                raise CatalogError(429, "WV-OPERATION-CAPACITY", "Concurrent execution unavailable")
            self.running = True

    def leave(self) -> None:
        with self.lock:
            self.running = False
            self.release()

    def close(self) -> None:
        with self.lock:
            self.owned = False
            self.release()

    def release(self) -> None:
        if not self.owned and not self.running and not self.released:
            self.released = True
            if self.given_back is not None:
                self.given_back()
            _free(self.slots)


_request_lease: ContextVar[_Lease | None] = ContextVar("weave_request_execution", default=None)
_debug_lease: ContextVar[_Lease | None] = ContextVar("weave_debug_execution", default=None)

# The innermost bound around the work of a task.
_bound: ContextVar[asyncio.Timeout | None] = ContextVar("weave_bound", default=None)


@asynccontextmanager
async def bounded(seconds: float) -> AsyncIterator[None]:
    """``asyncio.timeout``, known to the work inside it."""
    async with asyncio.timeout(seconds) as timeout:
        token = _bound.set(timeout)
        try:
            yield
        finally:
            _bound.reset(token)


def was_cut() -> bool:
    """Whether the nearest ``bounded`` ran out. A shutdown, or a caller that went away, cancels without that."""
    timeout = _bound.get()
    return timeout is not None and timeout.expired()


@dataclass(slots=True)
class PureWork:
    """What the pure calls of some watched work have done so far."""

    # A pure call started; one that waited for its slot and got none didn't.
    begun: bool = False
    # A pure call waits for its slot, or was cancelled while it did.
    waiting: bool = False


_watched: ContextVar[tuple[PureWork, ...]] = ContextVar("weave_watched_pure_work", default=())


@contextmanager
def watch_pure() -> Iterator[PureWork]:
    """Follow the pure calls made inside, also those made inside another watch."""
    work = PureWork()
    token = _watched.set((*_watched.get(), work))
    try:
        yield work
    finally:
        _watched.reset(token)


@asynccontextmanager
async def debug_execution(*, enabled: bool = True) -> AsyncIterator[None]:
    if not enabled or _debug_lease.get() is not None:
        yield
        return
    lease = _Lease(False, slots=_debug_slots, seconds=REQUEST_PURE_SECONDS)
    token = _debug_lease.set(lease)
    try:
        yield
    finally:
        _debug_lease.reset(token)
        lease.close()


def debug_operation[**P, R](method: Callable[P, Awaitable[R]]) -> Callable[P, Awaitable[R]]:
    @wraps(method)
    async def guarded(*args: P.args, **kwargs: P.kwargs) -> R:
        async with debug_execution():
            return await method(*args, **kwargs)

    return guarded


class ReservedSlots:
    """Pure execution reserved for one lifespan owner, apart from request admission.

    In-flight requests can hold every work and control slot. Background work that borrowed them
    was refused and read the refusal as a failed recovery quantum, a blocked receipt, or a failed
    consumer turn. Inside `execution()`, each pure call takes one slot from this reservation
    instead, and any request lease the task inherited is set aside. A call still running after its
    caller was cancelled keeps its slot until it ends, so the size bounds the owner's pure threads;
    a spare slot keeps one such call from refusing the owner's next one.

    With ``per_owner``, the work of one ``execution(owner)`` never has more slots than that at once,
    counting the calls that outlived their callers. Work without an owner isn't counted.
    """

    def __init__(self, slots: int, *, per_owner: int | None = None) -> None:
        self.size = slots
        self.slots = threading.BoundedSemaphore(slots)
        self.per_owner = per_owner
        self._places: dict[Hashable, int] = {}
        self._places_lock = threading.Lock()

    @asynccontextmanager
    async def execution(
        self, owner: Hashable | None = None, *, wait: float = 0.0, hold: bool = False
    ) -> AsyncIterator[None]:
        """Run the pure calls inside on this reservation, each on its own slot and place of its ``owner``.

        An owner at its limit is refused at once. When only the slots are taken, a call waits for one up to ``wait``
        seconds, first come, first served. With ``hold``, one slot and one place are taken on entry instead, for all
        the calls inside, and given back when the block and its last thread have ended.
        """
        lease = await self.lease(owner, wait) if hold else None
        request, reserved = _request_lease.set(lease), _reservation.set(partial(self.lease, owner, wait))
        try:
            yield
        finally:
            _reservation.reset(reserved)
            _request_lease.reset(request)
            if lease is not None:
                lease.close()

    async def lease(self, owner: Hashable | None, wait: float) -> _Lease:
        self._enter(owner)
        watched = _watched.get()
        for work in watched:
            work.waiting = True
        try:
            admitted = await _admitted(self.slots, wait) if wait > 0 else self.slots.acquire(blocking=False)
        except BaseException:
            # Cancelled: the watched work still waits here as far as whoever cut it can tell.
            self._leave(owner)
            raise
        for work in watched:
            work.waiting = False
        if not admitted:
            self._leave(owner)
            raise _capacity_unavailable()
        return _Lease(False, slots=self.slots, admitted=True, given_back=partial(self._leave, owner))

    def _enter(self, owner: Hashable | None) -> None:
        if owner is None or self.per_owner is None:
            return
        with self._places_lock:
            held = self._places.get(owner, 0)
            if held >= self.per_owner:
                raise _capacity_unavailable()
            self._places[owner] = held + 1

    def _leave(self, owner: Hashable | None) -> None:
        if owner is None or self.per_owner is None:
            return
        with self._places_lock:
            held = self._places.pop(owner) - 1
            if held:
                self._places[owner] = held


# How a pure call outside a request takes its slot; None: from the slots of its kind.
_reservation: ContextVar[Callable[[], Awaitable[_Lease]] | None] = ContextVar("weave_reserved_execution", default=None)


@asynccontextmanager
async def request_execution(*, control: bool = False) -> AsyncIterator[None]:
    """Hold one request slot for the whole request; a request waits briefly for one to free, then is refused."""
    slots = _control_slots if control else _work_slots
    if not await _admitted(slots, REQUEST_SLOT_WAIT_SECONDS):
        raise _capacity_unavailable()
    lease = _Lease(control, slots=slots, admitted=True, seconds=REQUEST_PURE_SECONDS)
    token = _request_lease.set(lease)
    try:
        yield
    finally:
        _request_lease.reset(token)
        lease.close()


@asynccontextmanager
async def inventory_execution() -> AsyncIterator[None]:
    """Own the compatibility inventory's reserved slot for one sequential scan.

    A request burst can hold every control slot; the inventory must not read that
    refusal as an incompatible retained item. A classification still running from a
    cancelled scan keeps the slot, so the next scan is refused instead of overlapping.
    """
    lease = _Lease(True, slots=_inventory_slots)
    token = _request_lease.set(lease)
    try:
        yield
    finally:
        _request_lease.reset(token)
        lease.close()


async def execute_pure[Result](call: Callable[[], Result], *, control: bool = False, limited: bool = False) -> Result:
    """Run one pure call in its own thread.

    Inside a request, the ``limited`` calls share REQUEST_PURE_SECONDS; once that is over, the call is abandoned and
    refused with ComputedTooLong, so the request records nothing, unless its caller ends what it was for another way.
    Every call of a debug request is limited so. Background work has no such limit.
    """
    watched = _watched.get()
    inherited, debug = _request_lease.get(), _debug_lease.get()
    timed = debug if debug is not None else inherited if limited else None
    seconds = None if timed is None else timed.seconds
    if seconds is not None and seconds <= 0:
        raise ComputedTooLong()
    if inherited is not None:
        lease = inherited
    elif (reserved := _reservation.get()) is not None:
        lease = await reserved()
    else:
        lease = _Lease(control)
    try:
        lease.enter()
        try:
            if debug is not None:
                debug.enter()
        except BaseException:
            lease.leave()
            raise

        def leave() -> None:
            if debug is not None:
                debug.leave()
            lease.leave()

        from firefly_weave.runtime.capacity import capacity_failures

        future: Future[Result] = Future()
        startup = threading.Lock()
        context = copy_context()
        # The thread asks this between the parts of its work, so it ends soon after its waiter left (compiler/work.py).
        left = threading.Event()
        context.run(abandoned.set, left.is_set)
        # The limits the call runs into reach its caller only with its answer. A call that was left goes on for a
        # while, and nothing it runs into then may refuse what its caller records instead.
        failures = capacity_failures.get()
        ran_into: list[bool] | None = None if failures is None else []
        context.run(capacity_failures.set, ran_into)
        accepted = False

        def answered() -> None:
            if ran_into and failures is not None and not failures:
                failures.append(True)

        def run() -> None:
            with startup:
                if not accepted:
                    return
            if not future.set_running_or_notify_cancel():
                leave()
                return
            try:
                result = context.run(call)
            except BaseException as error:
                leave()
                future.set_exception(error)
            else:
                leave()
                future.set_result(result)

        with startup:
            try:
                threading.Thread(
                    target=run, name="weave-pure-control" if control else "weave-pure", daemon=False
                ).start()
                accepted = True
                for work in watched:
                    work.begun = True
            except BaseException:
                future.cancel()
                leave()
                raise
        loop = asyncio.get_running_loop()
        began, limit = loop.time(), asyncio.timeout(seconds)
        try:
            async with limit:
                try:
                    result = await asyncio.wrap_future(future)
                except Exception:
                    answered()
                    raise
                answered()
                return result
        except TimeoutError:
            if limit.expired():
                raise ComputedTooLong() from None
            # The call's own.
            raise
        finally:
            left.set()
            if timed is not None and timed.seconds is not None:
                # A limit that ran out ends the request's time. The clock can't tell: the loop runs a timer once its
                # deadline is less than its resolution away, and rounding can make the time spent read short.
                timed.seconds = 0 if limit.expired() else timed.seconds - (loop.time() - began)
    finally:
        if inherited is None:
            lease.close()
