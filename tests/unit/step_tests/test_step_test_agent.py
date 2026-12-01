# Copyright 2026 Firefly Software Foundation.
# Author: Firefly Software Foundation
# SPDX-License-Identifier: Apache-2.0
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
"""An AI agent's step test: the agent alone, its texts and fixed values read from the input, and only read-only
action tools that nobody reviews."""

import copy
import json
import sys
from pathlib import Path
from uuid import UUID, uuid4

import pytest

sys.path.insert(0, str(Path(__file__).parents[1] / "compiler"))
sys.path.insert(0, str(Path(__file__).parents[1] / "runtime"))

from agent_fixtures import tool_calls  # noqa: E402
from test_agent_workflows import CANCEL, LOOKUP, PROFILE, agent, catalog, order_action, workflow  # noqa: E402

from firefly_weave.compiler.api import compile_source  # noqa: E402
from firefly_weave.compiler.ir import AgentNode, WorkflowIR  # noqa: E402
from firefly_weave.compiler.schemas import validate_payload  # noqa: E402
from firefly_weave.contracts.definitions import AgentLimits  # noqa: E402
from firefly_weave.contracts.step_tests import DraftStep, StepTestRequest  # noqa: E402
from firefly_weave.definitions.models import CatalogError  # noqa: E402
from firefly_weave.step_tests import synthesis  # noqa: E402
from firefly_weave.step_tests.admission import copy_refusal  # noqa: E402

MODEL = UUID("7a2e3d4c-5b6a-4798-8b1c-2d3e4f5a6b7c")
ORDERS = UUID("8b3f4e5d-6c7b-48a9-9c2d-3e4f5a6b7c8d")
CANARY = "prompt-canary-5521"
READ_ONLY = {**LOOKUP, "fixed": {"object": {"region": {"ref": "/input/region"}}}}


def draft(step, snapshot_profile=None):
    document = workflow(step, profile=snapshot_profile)
    return DraftStep(document, document["spec"]["steps"][0])


def request(step, **changes):
    values = {
        "kind": "agent",
        "step_id": step["id"],
        "uses": step["uses"],
        "profile": step["profile"],
        "input": {
            "instructions": "You answer order questions.",
            "prompt": CANARY,
            "fixed": {"lookup_order": {"region": "eu"}},
        },
        "connections": {"ai": str(MODEL), "orders": str(ORDERS)},
        "draft_id": str(uuid4()),
        "draft_revision": 2,
        "timeout_seconds": 600,
    }
    values.update(changes)
    return StepTestRequest.model_validate_json(json.dumps(values))


def synthesize(step, snapshot=None, **changes):
    return synthesis.AgentSynthesizer().synthesize(request(step, **changes), draft(step), snapshot or catalog())


def compiled(synthesized, snapshot=None):
    result = compile_source(synthesized.workflow, format="object", catalog=snapshot or catalog())
    assert result.ok and result.artifact is not None, result.diagnostics
    return result.artifact


def ir_of(artifact):
    return WorkflowIR.model_validate(artifact.executable)


def node_of(artifact):
    return next(node for node in ir_of(artifact).graph.nodes if isinstance(node, AgentNode))


def test_an_agent_becomes_a_one_step_workflow_that_reads_its_texts_and_fixed_values_from_its_input():
    step = agent(tools=[READ_ONLY], memory={"scope": "step", "window": 10, "contextTokens": 4096})
    synthesized = synthesize(step)
    spec = synthesized.workflow["spec"]
    [copied] = spec["steps"]
    assert copied == {
        "id": "support",
        "kind": "agent",
        "uses": "weave-agentic-turn@1.0.0",
        "profile": "support",
        "connection": "ai",
        "instructions": {"ref": "/input/instructions"},
        "prompt": {"ref": "/input/prompt"},
        "tools": [
            {
                "name": "lookup_order",
                "description": LOOKUP["description"],
                "action": "orders-get@1.0.0",
                "connection": "orders",
                "fixed": {"object": {"region": {"ref": "/input/fixed/lookup_order/region"}}},
            }
        ],
        "memory": {"scope": "step", "window": 10, "contextTokens": 4096},
        "limits": AgentLimits().model_dump(by_alias=True) | {"timeoutSeconds": 600},
        "review": {"assignment": "support-leads"},
        **synthesis.ends_failed("support"),
    }
    assert spec["llmProfiles"] == {"support": PROFILE}
    assert spec["connections"] == {
        "ai": {"connector": "weave-agentic-provider@1.0.0"},
        "orders": {"connector": "orders@1.0.0"},
    }
    assert spec["output"] == {"ref": "/steps/support/output"}
    assert synthesized.slots == {"ai": MODEL, "orders": ORDERS}
    assert synthesized.side_effect == "non_idempotent"
    assert synthesized.timeout_seconds == 600 and spec["timeoutSeconds"] == 600
    # What the request carries reaches the run as its input, never as text of the workflow.
    assert CANARY not in json.dumps(synthesized.workflow)
    node = node_of(compiled(synthesized))
    assert (node.memory.scope, node.memory.key) == ("step", None)
    assert [(tool.name, tool.approval, tool.review) for tool in node.tools] == [("lookup_order", "auto", None)]


def test_the_input_schema_takes_exactly_the_texts_the_step_has_and_its_fixed_values():
    synthesized = synthesize(agent(tools=[READ_ONLY], context={"ref": "/input/orders"}))
    schema = synthesized.workflow["spec"]["inputSchema"]
    good = {
        "instructions": "Help",
        "prompt": "Where?",
        "context": ["A-17"],
        "fixed": {"lookup_order": {"region": "eu"}},
    }
    assert not validate_payload(schema, good, {})
    for broken in (
        {**good, "prompt": ""},
        {key: value for key, value in good.items() if key != "context"},
        {**good, "fixed": {"lookup_order": {"region": "mars"}}},
        {**good, "fixed": {"lookup_order": {}}},
        {**good, "extra": 1},
    ):
        assert validate_payload(schema, broken, {}), broken
    unfixed = {key: value for key, value in READ_ONLY.items() if key != "fixed"}
    without = synthesize(agent(tools=[unfixed]), input={"instructions": "Help", "prompt": "Where?"})
    assert set(without.workflow["spec"]["inputSchema"]["properties"]) == {"instructions", "prompt"}


def test_a_fixed_field_behind_a_local_reference_keeps_its_schema():
    referenced = {
        "type": "object",
        "$defs": {"region": {"type": "string", "enum": ["eu", "us"]}},
        "properties": {"id": {"type": "string"}, "region": {"$ref": "#/$defs/region"}},
        "required": ["id", "region"],
        "additionalProperties": False,
    }
    snapshot = catalog(order_action("orders-find", "get", input_schema=referenced))
    tool = {**READ_ONLY, "action": "orders-find@1.0.0"}
    synthesized = synthesize(agent(tools=[tool]), snapshot)
    compiled(synthesized, snapshot)
    schema = synthesized.workflow["spec"]["inputSchema"]
    value = {"instructions": "Help", "prompt": "Where?", "fixed": {"lookup_order": {"region": "eu"}}}
    assert not validate_payload(schema, value, {})
    assert validate_payload(schema, {**value, "fixed": {"lookup_order": {"region": "mars"}}}, {})


@pytest.mark.parametrize(
    "limits, expected",
    [
        (
            {"maxIterations": 20, "maxToolCalls": 40, "parallelToolCalls": 8, "maxTotalTokens": 500000},
            {"maxIterations": 6, "maxToolCalls": 12, "parallelToolCalls": 4, "maxTotalTokens": 60000},
        ),
        (
            {"maxIterations": 2, "maxToolCalls": 3, "parallelToolCalls": 1, "maxTotalTokens": 4000},
            {"maxIterations": 2, "maxToolCalls": 3, "parallelToolCalls": 1, "maxTotalTokens": 4000},
        ),
    ],
    ids=["above the defaults", "below them"],
)
def test_a_step_tests_limits_are_the_drafts_capped_at_the_defaults(limits, expected):
    step = agent(tools=[READ_ONLY], limits={**limits, "timeoutSeconds": 120, "onToolError": "incident"})
    copied = synthesize(step).workflow["spec"]["steps"][0]
    assert copied["limits"] == {**expected, "timeoutSeconds": 120, "onToolError": "incident"}
    # The request's own timeout cuts a longer one.
    longer = agent(tools=[READ_ONLY], limits={"timeoutSeconds": 3600})
    assert synthesize(longer, timeout_seconds=300).workflow["spec"]["steps"][0]["limits"]["timeoutSeconds"] == 300


def test_an_agent_that_remembers_a_conversation_runs_with_its_steps_memory_only():
    step = agent(
        tools=[READ_ONLY],
        memory={"scope": "conversation", "key": {"ref": "/input/message"}, "window": 30, "ttlSeconds": 3600},
    )
    synthesized = synthesize(step)
    assert synthesized.workflow["spec"]["steps"][0]["memory"] == {"scope": "step", "window": 30, "contextTokens": 8192}
    node = node_of(compiled(synthesized))
    assert (node.memory.scope, node.memory.key, node.memory.ttl_seconds) == ("step", None, None)


def test_the_drafts_own_error_handling_is_left_out():
    step = agent(
        tools=[READ_ONLY],
        onError="errorOutput",
        errorPath={"steps": [], "output": {"ref": "/input/apiKey"}},
    )
    copied = synthesize(step).workflow["spec"]["steps"][0]
    assert {key: copied[key] for key in ("onError", "errorPath")} == synthesis.ends_failed("support")


def test_two_tools_on_one_slot_declare_it_once():
    second = {**READ_ONLY, "name": "lookup_again"}
    synthesized = synthesize(
        agent(tools=[READ_ONLY, second]),
        input={
            "instructions": "Help",
            "prompt": "Where?",
            "fixed": {"lookup_order": {"region": "eu"}, "lookup_again": {"region": "us"}},
        },
    )
    assert list(synthesized.workflow["spec"]["connections"]) == ["ai", "orders"]
    assert synthesized.slots == {"ai": MODEL, "orders": ORDERS}
    compiled(synthesized)


def test_a_tool_slot_without_a_chosen_connection_is_left_for_admission_to_name():
    synthesized = synthesize(agent(tools=[READ_ONLY]), connections={"ai": str(MODEL)})
    assert "orders" in synthesized.workflow["spec"]["connections"]
    assert synthesized.slots == {"ai": MODEL}


def changing(effect_action):
    return {
        **CANCEL,
        "name": "change_order",
        "action": effect_action,
        "fixed": {"object": {"region": {"literal": "eu"}}},
    }


PERSON = {
    "name": "ask_lead",
    "description": "Ask a lead.",
    "human": {
        "questionSchema": {"type": "object", "properties": {"question": {"type": "string"}}},
        "formSchema": {"type": "object", "properties": {"answer": {"type": "string"}}},
        "assignment": "support-leads",
    },
}
CALLEE = {"name": "notify", "description": "Notify the customer.", "workflow": "notify-customer@1.0.0"}
REFUSED = {
    "a workflow": (CALLEE, "workflow"),
    "a person": (PERSON, "person"),
    "a read-only action a person reviews": ({**READ_ONLY, "approval": "required"}, "reviewed"),
    "an action that may be retried": (changing("orders-refund@1.0.0"), "changes_data"),
    "an action with an idempotency key": (changing("orders-reserve@1.0.0"), "changes_data"),
    "an action that is never retried": (changing("orders-cancel@1.0.0"), "changes_data"),
    "an action that isn't published": ({**READ_ONLY, "action": "orders-get@9.0.0"}, "unresolved"),
    "an action that changes data marked auto": (
        {**changing("orders-cancel@1.0.0"), "approval": "auto"},
        "changes_data",
    ),
}


@pytest.mark.parametrize("problem", REFUSED)
def test_a_tool_that_isnt_a_read_only_action_nobody_reviews_is_refused_by_name(problem):
    tool, reason = REFUSED[problem]
    with pytest.raises(CatalogError) as refused:
        synthesize(agent(tools=[READ_ONLY, tool]))
    assert (refused.value.status, refused.value.code) == (422, "WV-STEPTEST-AGENT-TOOL")
    assert refused.value.result == {"tools": {tool["name"]: reason}}


def test_a_read_only_tool_with_only_a_review_runs_and_its_copy_needs_no_reviewer():
    tool = {**READ_ONLY, "review": {"assignment": "support-leads"}}
    artifact = compiled(synthesize(agent(tools=[tool])))
    [copied] = node_of(artifact).tools
    assert (copied.approval, copied.review) == ("auto", None)
    assert copy_refusal(ir_of(artifact), {"lookup_order": copied.dependency}) is None


def test_a_copy_whose_tool_is_reviewed_or_pinned_to_another_action_is_refused():
    artifact = compiled(synthesize(agent(tools=[READ_ONLY])))
    ir = ir_of(artifact)
    [tool] = node_of(artifact).tools
    expected = {"lookup_order": tool.dependency}
    reviewed = copy.deepcopy(ir)
    node = next(node for node in reviewed.graph.nodes if isinstance(node, AgentNode))
    node.tools[0] = tool.model_copy(update={"approval": "required", "review": {"assignment": "support-leads"}})
    refused = copy_refusal(reviewed, expected)
    assert refused is not None and refused.result == {"tools": {"lookup_order": "reviewed"}}
    refused = copy_refusal(ir, {"lookup_order": "sha256:" + "0" * 64})
    assert refused is not None and refused.result == {"tools": {"lookup_order": "unresolved"}}
    refused = copy_refusal(ir, {})
    assert refused is not None and refused.result == {"tools": {"lookup_order": "unresolved"}}


@pytest.mark.parametrize(
    ("target", "reason"),
    [("workflow", "workflow"), ("human", "person"), ("robot", "workflow")],
    ids=["a workflow", "a person", "a kind no registry knows"],
)
def test_a_copy_whose_tool_isnt_an_action_is_refused_whatever_its_pin(target, reason):
    artifact = compiled(synthesize(agent(tools=[READ_ONLY])))
    ir = ir_of(artifact)
    [tool] = node_of(artifact).tools
    node = next(node for node in ir.graph.nodes if isinstance(node, AgentNode))
    node.tools[0] = tool.model_copy(update={"target": target})

    refused = copy_refusal(ir, {"lookup_order": tool.dependency})

    assert refused is not None and refused.result == {"tools": {"lookup_order": reason}}


@pytest.mark.parametrize(
    "memory",
    [
        {"scope": "conversation", "key": {"ref": "/input/message"}, "ttl_seconds": 3600},
        {"scope": "run"},
        {"key": "orders"},
    ],
    ids=["a conversation", "the run", "a key"],
)
def test_a_copy_that_remembers_more_than_its_own_turns_is_refused(memory):
    artifact = compiled(synthesize(agent(tools=[READ_ONLY])))
    ir = ir_of(artifact)
    [tool] = node_of(artifact).tools
    pins = {"lookup_order": tool.dependency}
    assert copy_refusal(ir, pins) is None
    index, node = next((index, node) for index, node in enumerate(ir.graph.nodes) if isinstance(node, AgentNode))
    ir.graph.nodes[index] = node.model_copy(update={"memory": node.memory.model_copy(update=memory)})
    refused = copy_refusal(ir, pins)
    assert refused is not None and (refused.status, refused.code) == (422, "WV-STEPTEST-KIND")


class TestRun:
    """A synthesized agent's test run, driven by the kernel as the platform would."""

    __test__ = False

    def __init__(self, synthesized):
        from firefly_weave.runtime.models import RunState

        self.artifact = compiled(synthesized)
        self.state = RunState(input=synthesized.input)
        self.sequence = 0

    def send(self, kind, **data):
        from datetime import UTC, datetime

        from firefly_weave.runtime.kernel import transition
        from firefly_weave.runtime.models import RuntimeEvent

        self.sequence += 1
        at = datetime(2026, 11, 26, 9, 0, tzinfo=UTC)
        event = RuntimeEvent(id=uuid4(), type=kind, timestamp=at, sequence=self.sequence, data=data)
        self.state = transition(self.state, event, self.artifact).state

    def answer(self, key, output):
        value = (
            output.model_dump(mode="json", by_alias=True, exclude_none=True)
            if hasattr(output, "model_dump")
            else output
        )
        self.send("task_completed", node_id=key, output=value)


def ended(run):
    return run.state.status, run.state.incidents, run.state.steps["support"]["error"]["code"]


def test_an_agent_out_of_turns_ends_its_test_run_failed_with_its_code():
    run = TestRun(synthesize(agent(tools=[READ_ONLY], limits={"maxIterations": 1})))
    run.send("started")
    run.answer("support#1", tool_calls(("lookup_order", {"id": "A-17"})))
    run.answer("support#1.1", {"status": "shipped"})
    run.answer("support#2", tool_calls(("lookup_order", {"id": "A-18"}), turn=2))
    assert ended(run) == ("failed", {}, "WV-AGENT-ITERATIONS")


def test_an_agent_over_its_token_budget_ends_its_test_run_failed_with_its_code():
    run = TestRun(synthesize(agent(tools=[READ_ONLY], limits={"maxTotalTokens": 1000})))
    run.send("started")
    run.answer("support#1", tool_calls(("lookup_order", {"id": "A-17"}), tokens=1200))
    assert ended(run) == ("failed", {}, "WV-AGENT-BUDGET")


def test_a_turn_the_model_fails_for_good_ends_its_test_run_failed_with_the_models_code():
    run = TestRun(synthesize(agent(tools=[READ_ONLY])))
    run.send("started")
    run.send("step_failed", node_id="support#1", generation=1, code="LLM_MODEL_NOT_FOUND", outcome="failed", attempts=1)
    assert ended(run) == ("failed", {}, "LLM_MODEL_NOT_FOUND")
