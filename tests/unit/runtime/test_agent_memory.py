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

"""Conversation memory in the AI agent loop: the agent waits for its conversation, loads it as data, and remembers
each completed exchange, scrubbed and redacted."""

import copy
import hashlib
import json
from datetime import timedelta
from uuid import NAMESPACE_URL, uuid4, uuid5

import pytest
import rfc8785
from agent_fixtures import (
    CONVERSATION,
    LOOKUP,
    NOW,
    PROFILE,
    SHIPPED,
    Run,
    agent,
    answering,
    catalog,
    compiled,
    final,
    node_of_ir,
    tasks,
    tool_calls,
    workflow,
)

from firefly_weave.compiler.api import compile_source
from firefly_weave.contracts.agent_conversations import conversation_key_hash
from firefly_weave.contracts.agent_turns import turn_fits, wire_json
from firefly_weave.contracts.operations import MemoryLoadFact, MemoryReceipt, RecordedEvidence
from firefly_weave.operations.exports import transition_digest
from firefly_weave.runtime import kernel
from firefly_weave.runtime.agents import (
    ActivationValues,
    activate,
    memory_loaded,
    tool_failed,
    turn_completed,
)
from firefly_weave.runtime.conversations import (
    _loaded,
    deliver_memory,
    is_test_for_memory,
    memory_evidence,
    record_memory,
)
from firefly_weave.runtime.kernel import KernelError
from firefly_weave.runtime.models import Deadline, MemoryIntent, RunState, RuntimeEvent, Transition

HASH = hashlib.sha256(b"support-desk\x00C-4").hexdigest()
PROMPT = "Where is order A-17? My token is Bearer abc.def.ghi"
SECRET_OUTPUT = {
    "type": "object",
    "properties": {"status": {"type": "string"}, "token": {"type": "string", "x-secret": True}},
}


def values(prompt: str = "Where is order A-17?", conversation: str | None = HASH) -> ActivationValues:
    return ActivationValues(
        instructions="You answer order questions.",
        prompt=prompt,
        context={"customer": "C-4"},
        has_context=True,
        fixed={"lookup_order": {"region": "eu"}},
        conversation=conversation,
    )


def setup(memory=CONVERSATION, profile=None, **changes):
    ir = compiled(workflow(agent(tools=[LOOKUP], memory=memory, **changes), profile=profile))
    return ir, node_of_ir(ir)


def exchanges(count: int) -> list[dict]:
    entries: list[dict] = []
    for index in range(1, count + 1):
        entries += [
            {"role": "user", "content": f"What about A-{index}?"},
            {"role": "assistant", "content": f"A-{index} shipped."},
        ]
    return entries


def messages_of(effects) -> list[dict]:
    return [message.model_dump(mode="json", by_alias=True) for message in effects.turn.messages]


def test_a_conversation_agent_waits_for_its_memory_before_turn_1():
    ir, node = setup()

    effects = activate(ir, node, "support", values(), [], 0, NOW)

    assert effects.turn is None and effects.load == HASH
    assert effects.state is not None and effects.state.phase == "memory" and effects.state.conversation == HASH
    assert effects.state.messages == [
        {"role": "user", "content": "Where is order A-17?"},
        {"role": "context", "content": {"customer": "C-4"}},
    ]


def test_an_agent_without_a_conversation_starts_turn_1_at_once():
    ir, node = setup(memory={"scope": "step"})

    effects = activate(ir, node, "support", values(conversation=None), [], 0, NOW)

    assert effects.load is None and effects.turn is not None and effects.state.phase == "turn"
    assert effects.state.conversation is None


def test_the_loaded_conversation_is_one_data_message_before_the_prompt():
    ir, node = setup()
    waiting = activate(ir, node, "support", values(), [], 0, NOW).state
    remembered = exchanges(1)

    effects = memory_loaded(ir, node, "support", waiting, remembered, 0)

    assert effects.state.phase == "turn" and effects.turn.turn == 1
    assert messages_of(effects) == [
        {"role": "context", "content": {"memory": remembered}},
        {"role": "user", "content": "Where is order A-17?"},
        {"role": "context", "content": {"customer": "C-4"}},
    ]


def test_a_loaded_conversation_keeps_its_newest_window_in_whole_exchanges():
    ir, node = setup()
    waiting = activate(ir, node, "support", values(), [], 0, NOW).state

    newest = memory_loaded(ir, node, "support", waiting, exchanges(15), 0)
    kept = messages_of(newest)[0]["content"]["memory"]
    assert kept == exchanges(15)[-24:] and kept[0]["role"] == "user" and len(kept) == 24

    dangling = memory_loaded(ir, node, "support", waiting, exchanges(2)[1:], 0)
    assert messages_of(dangling)[0]["content"]["memory"] == exchanges(2)[2:]


def test_an_empty_conversation_starts_with_the_prompt_alone():
    ir, node = setup()
    waiting = activate(ir, node, "support", values(), [], 0, NOW).state

    effects = memory_loaded(ir, node, "support", waiting, [], 0)

    assert [message["role"] for message in messages_of(effects)] == ["user", "context"]


def test_a_load_in_another_phase_is_refused():
    ir, node = setup()
    waiting = activate(ir, node, "support", values(), [], 0, NOW).state
    running = memory_loaded(ir, node, "support", waiting, [], 0).state

    with pytest.raises(ValueError, match="memory"):
        memory_loaded(ir, node, "support", running, exchanges(1), 0)


def test_the_completed_agent_remembers_its_prompt_and_answer_scrubbed_and_redacted():
    ir, node = setup(profile={**PROFILE, "outputSchema": SECRET_OUTPUT})
    waiting = activate(ir, node, "support", values(PROMPT), [], 0, NOW).state
    running = memory_loaded(ir, node, "support", waiting, exchanges(1), 0).state

    done = turn_completed(ir, node, "support", running, final({"status": "shipped", "token": "tok-7731"}), 0)

    assert done.memory_append == [
        {"role": "user", "content": "Where is order A-17? My token is [redacted]"},
        {"role": "assistant", "content": {"status": "shipped", "token": "[redacted]"}},
    ]
    assert "abc.def.ghi" not in wire_json(done.memory_append) and "tok-7731" not in wire_json(done.memory_append)


def test_run_memory_keeps_its_prompt_unscrubbed():
    ir, node = setup(memory={"scope": "run", "key": "orders"})
    running = activate(ir, node, "support", values(PROMPT, conversation=None), [], 0, NOW).state

    done = turn_completed(ir, node, "support", running, final("Shipped."), 0)

    assert done.memory_append[0] == {"role": "user", "content": PROMPT}


def test_a_failed_conversation_agent_remembers_nothing():
    ir, node = setup(limits={"maxIterations": 1, "maxToolCalls": 12, "maxTotalTokens": 1000})
    waiting = activate(ir, node, "support", values(), [], 0, NOW).state
    running = memory_loaded(ir, node, "support", waiting, [], 0).state

    over_budget = turn_completed(
        ir, node, "support", running, tool_calls(("lookup_order", {"id": "A"}), tokens=1200), 0
    )
    assert over_budget.failure == "WV-AGENT-BUDGET" and over_budget.memory_append is None

    looked_up = turn_completed(ir, node, "support", running, tool_calls(("lookup_order", {"id": "A"})), 0)
    forced = tool_failed_or_resolved(ir, node, looked_up)
    iterations = turn_completed(ir, node, "support", forced, tool_calls(("lookup_order", {"id": "B"}), turn=2), 0)
    assert iterations.failure == "WV-AGENT-ITERATIONS" and iterations.memory_append is None


def tool_failed_or_resolved(ir, node, effects):
    from firefly_weave.runtime.agents import tool_resolved

    call = effects.calls[0]
    return tool_resolved(ir, node, effects.state, call.key, {"status": "shipped"}, False, 0).state


def test_a_tool_failure_with_on_tool_error_incident_remembers_nothing():
    limits = {"maxIterations": 6, "maxToolCalls": 12, "maxTotalTokens": 60000, "onToolError": "incident"}
    ir, node = setup(limits=limits)
    waiting = activate(ir, node, "support", values(), [], 0, NOW).state
    running = memory_loaded(ir, node, "support", waiting, [], 0).state
    looked_up = turn_completed(ir, node, "support", running, tool_calls(("lookup_order", {"id": "A"})), 0)

    failed = tool_failed(ir, node, looked_up.state, looked_up.calls[0].key, "TIMEOUT", 0)

    assert failed.failure == "WV-AGENT-TOOL-FAILED" and failed.memory_append is None


def test_the_loaded_turn_fits_the_context_like_any_other():
    ir, node = setup(memory={**CONVERSATION, "window": 200, "contextTokens": 8192})
    waiting = activate(ir, node, "support", values(), [], 0, NOW).state
    large = [
        {"role": role, "content": f"{index} " + "x" * 2600} for index in range(100) for role in ("user", "assistant")
    ]
    assert len(wire_json(large).encode()) > 512 * 1024 // 2

    effects = memory_loaded(ir, node, "support", waiting, large, 0)

    assert turn_fits(effects.turn)
    kept = messages_of(effects)
    # Memory went first: the prompt and its context are whole, and only the newest exchanges stayed.
    assert kept[-2:] == [
        {"role": "user", "content": "Where is order A-17?"},
        {"role": "context", "content": {"customer": "C-4"}},
    ]
    remembered = kept[0]["content"]["memory"] if kept[0]["role"] == "context" and "memory" in kept[0]["content"] else []
    assert len(remembered) < 200 and remembered[-1]["content"].startswith("99 ")


# Through the kernel: a workflow whose agent remembers each customer's conversation.
CUSTOMER = "C-4777"
CUSTOMER_HASH = conversation_key_hash("support-desk", CUSTOMER)
BY_CUSTOMER = {"scope": "conversation", "key": {"ref": "/input/customerId"}}
RUN_INPUT = {"message": "Where is order A-17?", "region": "eu", "orders": ["A-17"], "customerId": CUSTOMER}


def remembering(memory=BY_CUSTOMER, **changes):
    document = copy.deepcopy(answering(workflow(agent(tools=[LOOKUP], memory=memory, **changes))))
    document["spec"]["inputSchema"]["properties"]["customerId"] = {"type": "string"}
    if "onError" in changes:
        document["spec"]["output"] = {"ref": "/steps/support/error/code"}
    return document


def kernel_run(customer: str = CUSTOMER, **changes) -> Run:
    return Run(remembering(**changes), value={**RUN_INPUT, "customerId": customer})


def loaded(run: Run, messages=(), **data):
    fields = {
        "node_id": "support",
        "key_hash": CUSTOMER_HASH,
        "version": 1,
        "expired": False,
        "messages": list(messages),
    }
    return run.send("memory_loaded", **(fields | data))


def memory_intents(result) -> list[MemoryIntent]:
    return [command for command in result.commands if isinstance(command, MemoryIntent)]


def test_activation_arms_the_deadline_and_asks_for_the_conversation():
    run = kernel_run()

    started = run.send("started")

    own = [command for command in started.commands if getattr(command, "node_id", None) == "support"]
    assert own == [
        Deadline(node_id="support", deadline=NOW + timedelta(seconds=900)),
        MemoryIntent(op="load", node_id="support", workflow="support-desk", key_hash=CUSTOMER_HASH),
    ]
    assert tasks(started) == {} and run.state.agents["support"].phase == "memory"


def test_a_memory_loaded_event_starts_turn_1_with_the_conversation():
    run = kernel_run()
    run.send("started")

    result = loaded(run, exchanges(1))

    turn = tasks(result)["support#1"].input
    assert turn["messages"][0] == {"role": "context", "content": {"memory": exchanges(1)}}
    assert turn["messages"][1] == {"role": "user", "content": "Where is order A-17?"}
    assert run.state.agents["support"].phase == "turn"


@pytest.mark.parametrize(
    "data",
    [
        {"key_hash": conversation_key_hash("support-desk", "C-9")},
        {"messages": [{"role": "tool", "content": "x"}]},
        {"messages": [{"role": "user", "content": "x", "name": "C-4"}]},
        {"messages": exchanges(101)},
        {"expired": True, "messages": exchanges(1)},
        {"test": True, "messages": exchanges(1)},
        {"version": -1},
        {"version": True},
        {"expired": "no"},
        {"extra": 1},
        {"code": "AGENT.OTHER"},
        {"code": "AGENT.MEMORY_UNREADABLE", "messages": exchanges(1)},
    ],
    ids=[
        "another-key",
        "tool-role",
        "extra-field",
        "too-many",
        "expired-with-messages",
        "test-with-messages",
        "negative-version",
        "boolean-version",
        "expired-not-boolean",
        "unknown-field",
        "another-code",
        "unreadable-with-messages",
    ],
)
def test_a_malformed_memory_loaded_event_is_refused(data):
    run = kernel_run()
    run.send("started")

    refused(run, loaded(run, **data))


def refused(run: Run, result) -> None:
    # A refused event at the agent's key holds the run there, as a late turn does; no turn starts.
    assert ("support", "WV-RUNTIME-EVENT") in {(item.node_id, item.code) for item in run.state.incidents.values()}
    assert tasks(result) == {} and memory_intents(result) == []


def test_memory_loaded_a_second_time_is_refused():
    run = kernel_run()
    run.send("started")
    assert "support#1" in tasks(loaded(run))

    refused(run, loaded(run))


def test_memory_loaded_for_an_agent_without_a_conversation_is_refused():
    run = Run(answering(workflow(agent(tools=[LOOKUP]))))
    run.send("started")

    refused(run, loaded(run))


def test_an_agent_whose_memory_never_arrives_times_out():
    run = kernel_run()
    run.send("started")
    assert run.state.agents["support"].phase == "memory"
    due = run.state.waits["support"]
    run.at = due

    result = run.send("wait_elapsed", node_id="support", deadline=due.isoformat())

    assert ("support", "WV-AGENT-TIMEOUT") in {(item.node_id, item.code) for item in run.state.incidents.values()}
    assert memory_intents(result) == [] and "support" not in run.state.agents


def answered(run: Run, result="Order A-17 has shipped."):
    run.send("started")
    loaded(run, exchanges(1))
    run.answer("support#1", tool_calls(("lookup_order", {"id": "A-17"})))
    run.answer("support#1.1", SHIPPED)
    return run.answer("support#2", final(result))


def test_the_completed_agent_asks_to_append_after_its_output_guard():
    run = kernel_run()

    result = answered(run)

    assert memory_intents(result) == [
        MemoryIntent(
            op="append",
            node_id="support",
            workflow="support-desk",
            key_hash=CUSTOMER_HASH,
            messages=[
                {"role": "user", "content": "Where is order A-17?"},
                {"role": "assistant", "content": "Order A-17 has shipped."},
            ],
            window=24,
            ttl_seconds=2_592_000,
        )
    ]
    assert run.state.status == "succeeded" and run.state.memories == {}


def test_an_answer_the_output_guard_refuses_appends_nothing(monkeypatch):
    validate = kernel.validate

    def refusing_the_step_output(ir, schema, value):
        if isinstance(value, dict) and "stopReason" in value:
            raise KernelError("WV-SCHEMA-INVALID_INSTANCE")
        validate(ir, schema, value)

    monkeypatch.setattr(kernel, "validate", refusing_the_step_output)
    run = kernel_run(onError="continue")

    result = answered(run)

    assert memory_intents(result) == []
    assert (run.state.status, run.state.output) == ("succeeded", "WV-SCHEMA-INVALID_INSTANCE")


def untyped_key_run(value, **changes) -> Run:
    """A run whose key reads an input field of any type, so only the runtime can tell the key isn't text."""
    document = remembering(**changes)
    document["spec"]["inputSchema"]["properties"]["customerId"] = {}
    return Run(document, value={**RUN_INPUT, "customerId": value})


# Keys the step can't use: empty, blank or drawing nothing, one character over the limit, and values that aren't
# text. A blank key would put every run whose input carries one into one shared conversation.
UNUSABLE_KEYS = [
    pytest.param(lambda **changes: kernel_run("", **changes), "", id="empty"),
    pytest.param(lambda **changes: kernel_run("   ", **changes), "", id="spaces"),
    pytest.param(lambda **changes: kernel_run("\u200b", **changes), "", id="zero-width-space"),
    pytest.param(lambda **changes: kernel_run(" \t\u3164\u2800\ufe0f\u00a0", **changes), "", id="nothing-that-draws"),
    pytest.param(lambda **changes: kernel_run("C" * 257, **changes), "C" * 257, id="257-characters"),
    pytest.param(lambda **changes: untyped_key_run(4777, **changes), "4777", id="a-number"),
    pytest.param(lambda **changes: untyped_key_run({"id": "C-4777"}, **changes), "C-4777", id="an-object"),
]


@pytest.mark.parametrize(("started_run", "raw"), UNUSABLE_KEYS)
def test_an_unusable_key_fails_the_agent_with_the_conversation_key_code(started_run, raw):
    run = started_run(onError="continue")

    result = run.send("started")

    [change] = [change for change in result.steps if change.node_id == "support" and change.status == "failed"]
    assert change.error is not None
    assert (change.error["code"], change.error["message"]) == (
        "WV-AGENT-CONVERSATION-KEY",
        "The conversation's key can't be used.",
    )
    assert memory_intents(result) == [] and run.state.output == "WV-AGENT-CONVERSATION-KEY"
    if raw:
        # The error and the step's record name the code, never the key's value.
        assert raw not in change.model_dump_json()


@pytest.mark.parametrize(("started_run", "raw"), UNUSABLE_KEYS)
def test_an_unusable_key_without_an_error_setting_holds_the_agents_incident(started_run, raw):
    run = started_run()

    result = run.send("started")

    assert run.state.status == "suspended" and run.state.incident == "WV-AGENT-CONVERSATION-KEY"
    assert {key: (item.node_id, item.code) for key, item in run.state.incidents.items()} == {
        "support:0": ("support", "WV-AGENT-CONVERSATION-KEY")
    }
    assert memory_intents(result) == [] and "support" not in run.state.agents


def test_a_retry_of_an_unusable_key_is_refused_and_its_incident_stays_open():
    # The agent never started, so a retry has nothing to run: accepting it would leave the run waiting on nothing.
    run = kernel_run("")
    run.send("started")

    result = run.send(
        "incident_resolved",
        incident_key="support:0",
        receipt_id=str(uuid4()),
        node_id="support",
        generation=0,
        kind="retry_safe",
        actor_id=str(uuid4()),
    )

    assert (run.state.status, run.state.incident) == ("suspended", "WV-AGENT-CONVERSATION-KEY")
    assert {key: item.code for key, item in run.state.incidents.items()} == {"support:0": "WV-AGENT-CONVERSATION-KEY"}
    assert result.commands == [] and result.steps == []


@pytest.mark.parametrize(
    "customer",
    ["C", "C" * 256, " C ", "\u200bC", "\u0301"],
    ids=["1-character", "256-characters", "spaces-around", "zero-width-before", "a-combining-mark"],
)
def test_a_key_at_either_limit_or_with_one_character_that_draws_still_loads_its_conversation(customer):
    run = kernel_run(customer)

    started = run.send("started")

    key_hash = conversation_key_hash("support-desk", customer)
    assert memory_intents(started) == [
        MemoryIntent(op="load", node_id="support", workflow="support-desk", key_hash=key_hash)
    ]
    assert run.state.incidents == {} and run.state.agents["support"].phase == "memory"


@pytest.mark.parametrize(
    ("customer", "digest"),
    [
        (CUSTOMER, "1e317642501e4f6a56d818f01232cdf34cfee795fd38b3e94c55ce4369c6d706"),
        ("C" * 256, "bf507e8e9dc7dbb634a0d5eb55e6a40bfbefa217206fcc8a4c3ffcc458fe64b0"),
    ],
)
def test_a_usable_key_keeps_the_transition_runs_recorded_before_the_conversation_key_code(customer, digest):
    # Replay checks each recorded transition by this digest: starting an agent with a usable key stays as recorded.
    assert transition_digest(kernel_run(customer).send("started")) == digest


def test_the_conversation_keys_value_appears_in_no_intent_state_or_event():
    # The run's own input keeps the key, under the run's retention; nothing the conversation path writes does.
    run = kernel_run()
    history = [run.send("started")]
    waiting = run.state.agents["support"].model_dump_json()
    event = {"node_id": "support", "key_hash": CUSTOMER_HASH, "version": 1, "expired": False, "messages": exchanges(1)}
    history.append(run.send("memory_loaded", **event))
    history.append(run.answer("support#1", final("Order A-17 has shipped.")))

    intents = [intent.model_dump_json() for result in history for intent in memory_intents(result)]
    assert len(intents) == 2 and CUSTOMER_HASH in waiting
    written = [
        *intents,
        waiting,
        json.dumps(event),
        *(command.model_dump_json() for result in history for command in result.commands),
        *(change.model_dump_json() for result in history for change in result.steps),
    ]
    for text in written:
        assert CUSTOMER not in text


def test_the_same_key_in_two_workflows_gives_two_hashes():
    first = kernel_run()
    renamed = remembering()
    renamed["metadata"]["name"] = "billing-desk"
    second = Run(renamed, value=RUN_INPUT)

    [one] = memory_intents(first.send("started"))
    [other] = memory_intents(second.send("started"))

    assert one.key_hash == CUSTOMER_HASH
    assert other.key_hash == conversation_key_hash("billing-desk", CUSTOMER) != CUSTOMER_HASH


def test_a_run_memory_workflows_transitions_keep_their_bytes():
    # Recorded on main before conversation memory: a run-memory agent's four transitions, joined by newlines.
    document = answering(workflow(agent(tools=[LOOKUP], memory={"scope": "run", "key": "orders"})))
    run = Run(document)
    history = [
        run.send("started"),
        run.answer("support#1", tool_calls(("lookup_order", {"id": "A-17"}))),
        run.answer("support#1.1", SHIPPED),
        run.answer("support#2", final("Order A-17 has shipped.")),
    ]
    joined = b"\n".join(item.model_dump_json().encode() for item in history)

    assert hashlib.sha256(joined).hexdigest() == "ecaf90a80a01d5d0ddc7504b05382bf6888466e0a2ec6c79091092c4415375a1"


# What the run service writes for a transition: recorded at the SQL boundary. The SQL itself runs against PostgreSQL
# in tests/integration/test_agent_conversations.py.
class Recorder:
    """A repository that records each statement and answers the reads a test programs, by a fragment of their SQL."""

    def __init__(self, answers: dict[str, list[list[dict]]] | None = None) -> None:
        self.statements: list[tuple[str, dict]] = []
        self.answers = {fragment: list(replies) for fragment, replies in (answers or {}).items()}

    async def execute(self, sql: str, **values) -> None:
        self.statements.append((sql, values))

    async def rows(self, sql: str, **values) -> list[dict]:
        self.statements.append((sql, values))
        for fragment, replies in self.answers.items():
            if fragment in sql and replies:
                return replies.pop(0)
        return []

    def writes(self, table: str) -> list[tuple[str, dict]]:
        return [(sql, values) for sql, values in self.statements if table in sql and "activation_revisions" not in sql]


RUN = uuid4()
APPEND = {"role": "user", "content": "Where is A-17?"}, {"role": "assistant", "content": "Shipped."}


def memory_transition(*intents, status="waiting") -> tuple[RuntimeEvent, Transition]:
    event = RuntimeEvent(id=uuid4(), type="task_completed", timestamp=NOW, sequence=7, data={})
    return event, Transition(state=RunState(status=status), commands=list(intents))


def load_intent(key_hash=CUSTOMER_HASH, node_id="support") -> MemoryIntent:
    return MemoryIntent(op="load", node_id=node_id, workflow="support-desk", key_hash=key_hash)


def append_intent(key_hash=CUSTOMER_HASH) -> MemoryIntent:
    return MemoryIntent(
        op="append",
        node_id="support",
        workflow="support-desk",
        key_hash=key_hash,
        messages=list(APPEND),
        window=24,
        ttl_seconds=3600,
    )


TEST_RUN = {"activation_revisions": [[{"test": True}]]}


async def test_a_load_intent_records_one_pending_load_with_the_events_sequence():
    repository = Recorder()

    await record_memory(repository, RUN, *memory_transition(load_intent()))

    [(sql, values)] = repository.writes("agent_memory_loads")
    assert sql.startswith("INSERT INTO agent_memory_loads")
    assert values["run"] == RUN and values["node"] == "support" and values["sequence"] == 7
    assert values["key_hash"] == CUSTOMER_HASH and values["workflow"] == "support-desk" and values["test"] is False
    assert values["at"] == NOW


async def test_a_test_runs_load_is_recorded_as_a_test():
    repository = Recorder(TEST_RUN)

    await record_memory(repository, RUN, *memory_transition(load_intent()))

    [(_, values)] = repository.writes("agent_memory_loads")
    assert values["test"] is True


async def test_an_append_for_a_test_run_writes_nothing():
    repository = Recorder(TEST_RUN)

    await record_memory(repository, RUN, *memory_transition(append_intent()))

    assert repository.writes("agent_conversations") == []


async def test_a_new_conversation_is_inserted_with_its_exchange_and_lifetime():
    repository = Recorder({"INSERT INTO agent_conversations": [[{"version": 1}]]})

    await record_memory(repository, RUN, *memory_transition(append_intent()))

    [(sql, values)] = repository.writes("agent_conversations")
    assert "ON CONFLICT DO NOTHING" in sql
    assert json.loads(values["messages"]) == list(APPEND)
    assert values["expires"] == NOW + timedelta(seconds=3600) and values["run"] == RUN


async def test_an_existing_conversation_is_locked_then_appended_to():
    stored = [{"messages": list(APPEND), "version": 3, "expires_at": NOW + timedelta(hours=1)}]
    repository = Recorder({"FOR UPDATE": [stored]})

    await record_memory(repository, RUN, *memory_transition(append_intent()))

    insert, locked, update = repository.writes("agent_conversations")
    assert "FOR UPDATE" in locked[0] and update[0].startswith("UPDATE agent_conversations")
    assert "version=version+1" in update[0]
    assert json.loads(update[1]["messages"]) == [*APPEND, *APPEND]
    assert update[1]["expires"] == NOW + timedelta(seconds=3600) and update[1]["run"] == RUN


async def test_an_append_to_an_expired_conversation_starts_it_over():
    stored = [
        {
            "messages": [{"role": "user", "content": "Old"}, {"role": "assistant", "content": "Gone"}],
            "version": 3,
            "expires_at": NOW,
        }
    ]
    repository = Recorder({"FOR UPDATE": [stored]})

    await record_memory(repository, RUN, *memory_transition(append_intent()))

    *_, update = repository.writes("agent_conversations")
    assert json.loads(update[1]["messages"]) == list(APPEND) and "version=version+1" in update[0]


async def test_an_append_keeps_the_newest_window():
    stored = [{"messages": exchanges(12), "version": 12, "expires_at": NOW + timedelta(hours=1)}]
    repository = Recorder({"FOR UPDATE": [stored]})

    await record_memory(repository, RUN, *memory_transition(append_intent()))

    *_, update = repository.writes("agent_conversations")
    assert json.loads(update[1]["messages"]) == [*exchanges(12)[2:], *APPEND]


async def test_two_appends_in_one_transition_lock_their_rows_in_key_hash_order():
    high, low = "f" * 64, "0" * 64
    repository = Recorder({"INSERT INTO agent_conversations": [[{"version": 1}], [{"version": 1}]]})

    await record_memory(repository, RUN, *memory_transition(append_intent(high), append_intent(low)))

    inserted = [values["key_hash"] for sql, values in repository.writes("agent_conversations") if "INSERT" in sql]
    assert inserted == [low, high]


async def test_a_terminal_transition_drops_its_runs_pending_loads():
    repository = Recorder()

    await record_memory(repository, RUN, *memory_transition(status="cancelled"))

    [(sql, values)] = repository.writes("agent_memory_loads")
    assert sql.startswith("UPDATE agent_memory_loads SET dropped=true,delivered_at=:at")
    assert "delivered_at IS NULL" in sql and values["run"] == RUN


async def test_a_transition_without_conversation_memory_writes_nothing():
    repository = Recorder()

    await record_memory(repository, RUN, *memory_transition())

    assert repository.statements == []


def test_a_test_runs_agent_remembers_that_it_is_a_test():
    ir, node = setup()
    waiting = activate(ir, node, "support", values(), [], 0, NOW).state

    running = memory_loaded(ir, node, "support", waiting, [], 0, test=True).state
    done = turn_completed(ir, node, "support", running, final("Order A-17 has shipped."), 0)

    assert running.test is True and done.complete is not None and done.memory_append is None


def test_a_test_run_asks_for_no_append():
    run = kernel_run()
    run.send("started")
    loaded(run, version=0, test=True)
    assert '"test":true' in run.state.agents["support"].model_dump_json()

    result = run.answer("support#1", final("Order A-17 has shipped."))

    assert memory_intents(result) == [] and run.state.status == "succeeded"


# Delivery under the run's lock: the scan reads the pending loads and the conversation, and accepts one event each.
class DeliveryRecorder(Recorder):
    def __init__(self, answers=None) -> None:
        super().__init__(answers)
        self.persisted: list[tuple] = []

    async def now(self):
        return NOW + timedelta(seconds=1)

    async def persist(self, view, event, result, request_hash) -> None:
        self.persisted.append((view, event, result, request_hash))


class View:
    """The run as delivery reads it: its ID and its state."""

    def __init__(self, identifier, state) -> None:
        self.id, self.state = identifier, state

    def model_copy(self, *, update):
        return View(self.id, update.get("state", self.state))


LOAD_ID = uuid4()


def waiting_run() -> tuple[Run, View]:
    run = kernel_run()
    run.send("started")
    return run, View(RUN, run.state)


def pending(**changes) -> list[dict]:
    row = {
        "id": LOAD_ID,
        "node_id": "support",
        "issued_sequence": 1,
        "workflow": "support-desk",
        "key_hash": CUSTOMER_HASH,
        "test": False,
    }
    return [row | changes]


def stored(messages=None, version=2, expires_at=None) -> list[dict]:
    return [
        {
            "messages": list(APPEND) if messages is None else messages,
            "version": version,
            "expires_at": expires_at or NOW + timedelta(days=1),
        }
    ]


async def test_a_pending_load_is_delivered_once_with_a_stable_identity():
    run, view = waiting_run()
    repository = DeliveryRecorder({"FROM agent_memory_loads": [pending(), []], "FROM agent_conversations": [stored()]})

    after, delivered = await deliver_memory(repository, view, run.flow)
    again, more = await deliver_memory(repository, after, run.flow)

    assert (delivered, more) == (1, 0) and len(repository.persisted) == 1
    _, event, result, request_hash = repository.persisted[0]
    assert event.id == uuid5(NAMESPACE_URL, f"firefly-weave/memory/{LOAD_ID}") and event.type == "memory_loaded"
    assert event.data == {
        "node_id": "support",
        "key_hash": CUSTOMER_HASH,
        "version": 2,
        "expired": False,
        "messages": list(APPEND),
    }
    assert "support#1" in tasks(result) and after.state.agents["support"].phase == "turn"
    [(sql, values)] = [item for item in repository.writes("agent_memory_loads") if item[0].startswith("UPDATE")]
    assert "delivered_at=:at" in sql and values["version"] == 2 and values["expired"] is False


async def test_a_conversation_never_stored_loads_empty_at_version_0():
    run, view = waiting_run()
    repository = DeliveryRecorder({"FROM agent_memory_loads": [pending()]})

    await deliver_memory(repository, view, run.flow)

    [(_, event, _, _)] = repository.persisted
    assert event.data["version"] == 0 and event.data["messages"] == [] and event.data["expired"] is False


@pytest.mark.parametrize("change", ["ended", "another-key", "closed"])
async def test_a_load_whose_agent_is_gone_is_dropped_not_delivered(change):
    run, view = waiting_run()
    rows = pending(key_hash="0" * 64) if change == "another-key" else pending()
    if change == "ended":
        view = View(RUN, view.state.model_copy(update={"status": "cancelled"}))
    elif change == "closed":
        view = View(RUN, view.state.model_copy(update={"agents": {}}))
    repository = DeliveryRecorder({"FROM agent_memory_loads": [rows], "FROM agent_conversations": [stored()]})

    _, delivered = await deliver_memory(repository, view, run.flow)

    assert delivered == 0 and repository.persisted == []
    [(sql, values)] = [item for item in repository.writes("agent_memory_loads") if item[0].startswith("UPDATE")]
    assert "dropped=true" in sql and values["id"] == LOAD_ID
    assert not any("FROM agent_conversations" in sql for sql, _ in repository.statements)


async def test_an_expired_conversation_loads_empty_and_says_so():
    run, view = waiting_run()
    repository = DeliveryRecorder(
        {"FROM agent_memory_loads": [pending()], "FROM agent_conversations": [stored(expires_at=NOW)]}
    )

    await deliver_memory(repository, view, run.flow)

    [(_, event, _, _)] = repository.persisted
    assert event.data["expired"] is True and event.data["messages"] == [] and event.data["version"] == 2


async def test_a_test_runs_load_delivers_empty_without_reading_the_table():
    run, view = waiting_run()
    repository = DeliveryRecorder(
        {"FROM agent_memory_loads": [pending(test=True)], "FROM agent_conversations": [stored()]}
    )

    await deliver_memory(repository, view, run.flow)

    [(_, event, _, _)] = repository.persisted
    assert event.data == {
        "node_id": "support",
        "key_hash": CUSTOMER_HASH,
        "version": 0,
        "expired": False,
        "test": True,
        "messages": [],
    }
    assert not any("FROM agent_conversations" in sql for sql, _ in repository.statements)


@pytest.mark.parametrize(
    "messages",
    [[{"role": "tool", "content": "x"}], {"role": "user"}, [{"role": "user", "content": "x"}] * 201],
    ids=["tool-role", "not-a-list", "too-many"],
)
async def test_an_unreadable_conversation_loads_empty_with_its_code(messages):
    run, view = waiting_run()
    repository = DeliveryRecorder(
        {"FROM agent_memory_loads": [pending()], "FROM agent_conversations": [stored(messages=messages)]}
    )

    await deliver_memory(repository, view, run.flow)

    [(_, event, result, _)] = repository.persisted
    assert event.data["messages"] == [] and event.data["code"] == "AGENT.MEMORY_UNREADABLE"
    assert "support#1" in tasks(result)


async def test_the_issuing_events_evidence_names_the_load():
    repository = Recorder({"FROM agent_memory_loads": [[{"id": LOAD_ID}]]})
    event, result = memory_transition(load_intent())

    issued, receipt = await memory_evidence(repository, RUN, event, result)

    assert issued == [MemoryLoadFact(load_id=LOAD_ID, node_id="support", key_hash=CUSTOMER_HASH)] and receipt is None


async def test_the_delivering_events_evidence_holds_its_receipt():
    row = {
        "id": LOAD_ID,
        "node_id": "support",
        "key_hash": CUSTOMER_HASH,
        "version": 2,
        "expired": False,
        "test": False,
    }
    repository = Recorder({"FROM agent_memory_loads": [[row]]})
    data = {"node_id": "support", "key_hash": CUSTOMER_HASH, "version": 2, "expired": False, "messages": list(APPEND)}
    event = RuntimeEvent(id=uuid4(), type="memory_loaded", timestamp=NOW, sequence=2, data=data)

    issued, receipt = await memory_evidence(repository, RUN, event, Transition(state=RunState()))

    assert issued == []
    assert receipt == MemoryReceipt(
        load=MemoryLoadFact(load_id=LOAD_ID, node_id="support", key_hash=CUSTOMER_HASH),
        version=2,
        expired=False,
        test=False,
        messages_digest=hashlib.sha256(rfc8785.dumps({"messages": list(APPEND)})).hexdigest(),
    )


async def test_evidence_without_conversation_memory_reads_nothing_and_keeps_its_bytes():
    repository = Recorder()

    issued, receipt = await memory_evidence(repository, RUN, *memory_transition())

    assert (issued, receipt, repository.statements) == ([], None, [])
    evidence = RecordedEvidence.model_construct(
        run_id=RUN,
        scope={"tenant_id": RUN, "project_id": RUN, "environment_id": RUN},
        artifact_digest="sha256:" + "0" * 64,
        lock_digest="sha256:" + "1" * 64,
    )
    dumped = json.loads(evidence.model_dump_json())
    assert "issued_memory_loads" not in dumped and "memory_receipt" not in dumped


async def test_a_test_load_returns_empty_without_reading_whatever_the_table_holds():
    repository = DeliveryRecorder({"FROM agent_conversations": [stored()]})

    data = await _loaded(repository, pending(test=True)[0], NOW)

    assert data == {
        "node_id": "support",
        "key_hash": CUSTOMER_HASH,
        "version": 0,
        "expired": False,
        "test": True,
        "messages": [],
    }
    assert repository.statements == []


async def test_a_run_started_as_a_test_counts_as_a_test_run_for_memory():
    repository = Recorder({"activation_revisions": [[{"test": True}]]})

    assert await is_test_for_memory(repository, RUN) is True
    [(sql, values)] = repository.statements
    assert "a.test OR coalesce(f.test,false)" in sql and "LEFT JOIN run_facts f" in sql and values["id"] == RUN


def test_building_a_conversation_workflow_leaves_the_shared_input_schema_alone():
    # Each workflow gets its own input schema: a test that adds a field to one never changes another's digest.
    remembering()

    assert "customerId" not in workflow()["spec"]["inputSchema"]["properties"]
    plain_digest = compile_source(workflow(), format="object", catalog=catalog()).artifact.digest
    assert plain_digest == "31600b16229771cc4a04a34f2171142cd887fd3afbdc5de725a952a14bf2760b"
