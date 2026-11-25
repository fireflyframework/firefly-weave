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

"""A transition nobody waits for ends between two of its steps, without a result."""

import asyncio
import json
import threading
from contextvars import copy_context
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import agent_fixtures
import pytest
import step_error_support
import transaction_support
from test_decision_tables import decision_table
from test_loop_runtime import Run, compiled, each

from firefly_weave.compiler.api import compile_source
from firefly_weave.compiler.catalog import CatalogSnapshot
from firefly_weave.compiler.work import ExecutionAbandoned, abandoned
from firefly_weave.contracts.definitions import load_definition
from firefly_weave.operations.debug.models import DebugCommand
from firefly_weave.operations.debug.simulator import Simulator
from firefly_weave.operations.execution import ReservedSlots
from firefly_weave.runtime import kernel, record_repair
from firefly_weave.runtime.models import RunState, RuntimeEvent, TransactionRecord

NOW = datetime(2026, 11, 25, tzinfo=UTC)
DATA = {"ref": "/input/data"}


def heavy_event():
    """An event that takes minutes: hundreds of iterations of eight comparisons of 30,000 values each."""
    body = [
        {"id": f"c{index}", "kind": "transform", "value": {"op": {"name": "eq", "args": [DATA, DATA]}}}
        for index in range(8)
    ]
    flow = compiled(
        [
            {"id": "pause", "kind": "wait", "durationSeconds": 1},
            each("each", body, {"literal": 1}, items={"ref": "/input/items"}, maxItems=10_000),
        ],
        {"literal": None},
    )
    run = Run(flow, {"items": list(range(2000)), "data": list(range(30_000))})
    run.start()
    event = RuntimeEvent(
        id=uuid4(),
        type="wait_elapsed",
        timestamp=run.clock + timedelta(seconds=2),
        sequence=run.state.accepted_sequence + 1,
        data={"node_id": "pause", "deadline": run.state.waits["pause"].isoformat()},
    )
    return run.state, event, flow


@pytest.fixture
def under_way(monkeypatch):
    """Says when a transition has reduced a few boundaries; ends one that a failing test left behind."""
    started, over, boundaries = threading.Event(), threading.Event(), []
    original = kernel._advance_owned

    def counting(*args, **settings):
        if over.is_set():
            raise RuntimeError("The test is over")
        boundaries.append(None)
        if len(boundaries) == 20:
            started.set()
        return original(*args, **settings)

    monkeypatch.setattr(kernel, "_advance_owned", counting)
    yield started
    over.set()


async def test_a_cut_heavy_loop_gives_its_slot_back(under_way, monkeypatch):
    original, ends = kernel.transition, []

    def transition(*args):
        try:
            ends.append(original(*args))
        except BaseException as error:
            ends.append(type(error))
            raise

    monkeypatch.setattr(kernel, "transition", transition)
    reservation, heavy = ReservedSlots(1), heavy_event()

    async def visit():
        async with reservation.execution():
            await kernel.transition_async(*heavy)

    task = asyncio.create_task(visit())
    assert await asyncio.to_thread(under_way.wait, 30)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert await asyncio.to_thread(reservation.slots.acquire, True, 10)
    assert ends == [ExecutionAbandoned]


def deciding_flow():
    """A loop whose step fails and is handled, and a decision table."""
    table = decision_table()
    document = {
        "apiVersion": "weave/v1alpha1",
        "kind": "Workflow",
        "metadata": {"name": "decide-each", "version": "1.0.0"},
        "spec": {
            "inputSchema": {"type": "object", "properties": {"amount": {"type": "number"}, "items": {"type": "array"}}},
            "outputSchema": {},
            "steps": [
                each(
                    "each",
                    [step_error_support.transform("pick", {"ref": "/item/name"}, onError="continue")],
                    {"ref": "/index"},
                    items={"ref": "/input/items"},
                ),
                {"id": "decide", "kind": "decisionTable", "uses": "payment-policy@1.0.0", "with": {"ref": "/input"}},
            ],
            "output": {"ref": "/steps/decide/output"},
        },
    }
    result = compile_source(
        json.dumps(document), format="json", catalog=CatalogSnapshot.from_definitions([load_definition(table)])
    )
    assert result.ok, result.to_bytes()
    return result.artifact


def decided():
    run = step_error_support.Run(deciding_flow(), {"amount": 200, "items": [{"name": "a"}, {}]})
    run.start()
    assert (run.state.status, run.state.output) == ("succeeded", "review")


def undone():
    """A step inside a transaction fails as it is evaluated, so its event is reduced again and the rest is undone."""
    steps = [
        transaction_support.hold(),
        transaction_support.add(),
        {"id": "bad", "kind": "transform", "value": {"ref": "/input/items/3"}},
        transaction_support.submit(),
    ]
    run = transaction_support.Run(transaction_support.compiled([transaction_support.transaction(steps)]))
    run.start()
    run.done("hold", {"holdId": "h-1"})
    run.done("add", {"id": "a-1"})
    run.done("add#undo", {})
    run.done("hold#cancel", {})
    assert run.state.status == "failed"


def answered():
    run = agent_fixtures.Run()
    run.send("started")
    run.answer("support#1", agent_fixtures.tool_calls(("lookup_order", {"id": "A-17"})))
    run.answer("support#1.1", agent_fixtures.SHIPPED)
    run.answer("support#2", agent_fixtures.final())
    assert run.state.status == "succeeded"


def stopped():
    run = step_error_support.Run(step_error_support.compiled(step_error_support.action("lookup")))
    run.start()
    run.send("cancelled")
    assert run.state.status == "cancelled"


@pytest.mark.parametrize("work", [decided, undone, answered, stopped])
def test_no_handler_takes_an_abandoned_event(work, monkeypatch):
    """Whenever the waiter leaves, the event ends at once: no result, no incident, no failed step, nothing changed."""
    original, events = kernel.transition, []

    def recording(state, event, artifact):
        events.append((state.model_copy(deep=True), event, artifact))
        return original(state, event, artifact)

    for support in (step_error_support, transaction_support, agent_fixtures):
        monkeypatch.setattr(support, "transition", recording)
    work()
    boundaries = []
    advance = kernel._advance_owned

    def counting(*args, **settings):
        boundaries.append(None)
        return advance(*args, **settings)

    monkeypatch.setattr(kernel, "_advance_owned", counting)

    def reduced(state, event, artifact, leaving=None):
        """How often it was asked, when the waiter leaves at the ``leaving``-th time."""
        asked = []

        def left():
            asked.append(None)
            return len(asked) == leaving

        context = copy_context()
        context.run(abandoned.set, left)
        if leaving is None:
            context.run(original, state, event, artifact)
        else:
            with pytest.raises(ExecutionAbandoned):
                context.run(original, state, event, artifact)
        return len(asked)

    assert events
    for state, event, artifact in events:
        before = state.model_dump_json()
        boundaries.clear()
        times = reduced(state, event, artifact)
        # It is asked before every boundary, and around what comes before the first and after the last one.
        assert times > len(boundaries) > 0
        for leaving in range(1, times + 1):
            assert reduced(state, event, artifact, leaving) == leaving
        assert state.model_dump_json() == before


def test_each_long_part_of_an_event_comes_after_asking(monkeypatch):
    """Copying the state, preparing the workflow, every boundary and every measuring of the result."""
    parts, original = [], kernel.transition

    def follow(name):
        part = getattr(kernel, name)

        def following(*args, **settings):
            parts.append(name)
            return part(*args, **settings)

        monkeypatch.setattr(kernel, name, following)

    for name in ("begin", "prepare", "_advance_owned", "logical_size", "admit_transition", "stop_if_abandoned"):
        follow(name)
    monkeypatch.setattr(
        step_error_support, "transition", lambda *event: (parts.append("event"), original(*event))[1], raising=True
    )
    decided()
    stopped()
    asked, measured = "stop_if_abandoned", set()
    for index, part in enumerate(parts):
        if part in {"begin", "prepare", "admit_transition"}:
            assert parts[index - 1] == asked, parts[:index]
        if part in {"_advance_owned", "admit_transition"}:
            assert parts[index + 1] == asked, parts[: index + 1]
        if part == "admit_transition":
            # A result's new output is measured just before it is admitted, and asked about in between.
            measured.add(parts[index - 2])
    # The boundaries of an ordinary event, whose new output is measured: once inside, and once before the measuring.
    ordinary = parts[: parts.index("event", 1)]
    steps = [index for index, part in enumerate(ordinary) if part == "_advance_owned"]
    assert steps and all(ordinary[index + 1 : index + 3] == [asked, asked] for index in steps)
    assert "logical_size" in measured


def test_an_abandoned_simulator_command_changes_nothing():
    simulator = Simulator(deciding_flow(), mocks={}, input={"amount": 200, "items": [{"name": "a"}, {}]}, now=NOW)
    before = simulator.serialize()

    def command(left):
        context = copy_context()
        context.run(abandoned.set, left)
        return context.run(simulator.command, DebugCommand.model_validate({"kind": "continue"}))

    asked = []
    for leaving in range(1, 20):
        asked.clear()
        try:
            command(lambda leaving=leaving: asked.append(None) or len(asked) == leaving)
        except ExecutionAbandoned:
            assert simulator.serialize() == before
        else:
            break
    assert leaving > 3 and simulator.inspect().status == "succeeded"


async def test_a_record_repair_that_was_left_ends(under_way, monkeypatch):
    """Its own flag stays: it ends the check between its parts, and the transition's ends the event inside."""
    state, event, artifact = heavy_event()
    found = {
        "id": event.id,
        "type": event.type,
        "data": json.dumps(event.data),
        "created_at": event.timestamp,
        "before": state.model_dump_json(),
        "recorded": "{}",
        "preceded": True,
        "digest": "sha256:" + "0" * 64,
    }

    async def rows(sql, **values):
        return [found]

    history = record_repair.History(uuid4(), artifact, [], {}, False)
    reservation = ReservedSlots(1)

    async def repair():
        async with reservation.execution():
            await record_repair.read_moment(SimpleNamespace(rows=rows), history, {event.sequence: ["move"]})

    ended = threading.Event()
    ended.set()
    assert record_repair._reduce(found, event.sequence, artifact, ended) == "too_slow"
    task = asyncio.create_task(repair())
    assert await asyncio.to_thread(under_way.wait, 30)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert await asyncio.to_thread(reservation.slots.acquire, True, 10)


def holding(**records):
    """A suspended run with these transactions."""
    state = RunState(input=None, status="suspended")
    state.transactions.update({key: TransactionRecord(status=status, opened_at=NOW) for key, status in records.items()})
    return state


def sent(event_type, /, **data):
    return RuntimeEvent(id=uuid4(), type=event_type, timestamp=NOW, sequence=1, data=data)


@pytest.mark.parametrize(
    ("event", "settled", "unsettled"),
    [
        (sent("cancelled"), True, False),
        (sent("timed_out"), True, False),
        (sent("cancelled", skip_undo=True), True, True),
        (sent("incident_resolved", kind="terminate"), True, False),
        (sent("incident_resolved", kind="retry_safe"), False, False),
        (sent("incident_resolved", kind="accept_reconciled_result"), False, False),
        (sent("resumed"), False, False),
        (sent("signal_received", skip_undo=True, kind="terminate"), False, False),
        (sent("wait_elapsed"), False, False),
    ],
)
def test_ends_now(event, settled, unsettled):
    """A cancel that has something to undo, and Force end of a transaction in doubt, compute the run's next steps."""
    assert kernel.ends_now(holding(), event) is settled
    assert kernel.ends_now(holding(move="compensated"), event) is settled
    for status in ("open", "compensating", "in_doubt"):
        assert kernel.ends_now(holding(move=status), event) is unsettled


async def test_a_request_whose_time_is_over_can_still_end_the_run(monkeypatch):
    from firefly_weave.definitions.models import CatalogError
    from firefly_weave.operations import execution

    monkeypatch.setattr(execution, "REQUEST_PURE_SECONDS", 0)
    monkeypatch.setattr(kernel, "transition", lambda state, event, artifact: event.type)
    async with execution.request_execution():
        assert await kernel.transition_async(holding(), sent("cancelled"), None) == "cancelled"
        with pytest.raises(CatalogError) as refused:
            await kernel.transition_async(holding(), sent("resumed"), None)
        assert (refused.value.status, refused.value.retry_after) == (429, 30)
