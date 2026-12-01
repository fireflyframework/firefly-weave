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

"""The compiler checks AI agent steps and resolves their tools through one registry of tool resolvers."""

import copy
import gc
import tracemalloc
from typing import cast

import pytest
from hypothesis import example, given, settings
from hypothesis import strategies as st

from firefly_weave.compiler import language_support, schemas, secret_marks
from firefly_weave.compiler.agent_tools import TOOL_RESOLVERS, default_approval, model_parameters
from firefly_weave.compiler.agents import reads_secret
from firefly_weave.compiler.analyzer import analyze
from firefly_weave.compiler.api import compile_source
from firefly_weave.compiler.catalog import CatalogSnapshot
from firefly_weave.compiler.ir import ToolTargetKind
from firefly_weave.compiler.language_support import unsupported_uses
from firefly_weave.compiler.parser import parse_source
from firefly_weave.compiler.schema_profile import SchemaLimits
from firefly_weave.contracts.agent_turns import turn_action_definition, turn_capability
from firefly_weave.contracts.agentic import AGENTIC_DESCRIPTOR, action_definition, task_capability
from firefly_weave.contracts.definitions import load_definition
from firefly_weave.contracts.http_profiles import HTTP_PROFILE_DESCRIPTOR

ORDER_INPUT = {
    "type": "object",
    "properties": {"id": {"type": "string"}, "region": {"type": "string", "enum": ["eu", "us"]}},
    "required": ["id", "region"],
    "additionalProperties": False,
}
ORDER_OUTPUT = {"type": "object", "properties": {"status": {"type": "string"}}}


def orders_connector():
    actions = {
        name: {"inputSchema": {}, "outputSchema": ORDER_OUTPUT, "sideEffect": effect, "timeoutSeconds": 30}
        for name, effect in EFFECTS.items()
    }
    return {
        "apiVersion": "weave/v1alpha1",
        "kind": "Connector",
        "metadata": {"name": "orders", "version": "1.0.0"},
        "spec": {
            "adapter": "http",
            "configSchema": {},
            "authSchema": {},
            "compatibility": {"apiVersion": "weave/v1alpha1"},
            "limits": {"maxRequestBytes": 100000, "maxResponseBytes": 100000, "maxTimeoutSeconds": 60},
            "actions": actions,
        },
    }


EFFECTS = {"get": "read_only", "refund": "idempotent", "reserve": "idempotency_key", "cancel": "non_idempotent"}


def order_action(name, connector_action, *, input_schema=None):
    return {
        "apiVersion": "weave/v1alpha1",
        "kind": "Action",
        "metadata": {"name": name, "version": "1.0.0"},
        "spec": {
            "implementation": {"kind": "connector", "uses": "orders@1.0.0", "action": connector_action},
            "inputSchema": input_schema or ORDER_INPUT,
            "outputSchema": ORDER_OUTPUT,
            "sideEffect": EFFECTS[connector_action],
            "timeoutSeconds": 30,
            "connection": {"connector": "orders@1.0.0"},
        },
    }


def callee(name="notify-customer", callable_field=None, calls=()):
    spec = {
        "inputSchema": {"type": "object", "properties": {"message": {"type": "string"}}, "required": ["message"]},
        "outputSchema": {"type": "object"},
        "steps": [
            {"id": f"call{index}", "kind": "callWorkflow", "uses": reference, "with": {"object": {}}}
            for index, reference in enumerate(calls)
        ],
        "output": {"literal": {}},
    }
    if callable_field is not None:
        spec["callable"] = callable_field
    return {
        "apiVersion": "weave/v1alpha1",
        "kind": "Workflow",
        "metadata": {"name": name, "version": "1.0.0"},
        "spec": spec,
    }


def author_action(name, task_type, **changes):
    value = copy.deepcopy(turn_action_definition())
    value["metadata"]["name"] = name
    value["spec"]["implementation"]["taskType"] = task_type
    if task_type == "weave-agentic.generate":
        generate = action_definition()["spec"]
        value["spec"].update(
            inputSchema=generate["inputSchema"], outputSchema=generate["outputSchema"], sideEffect="non_idempotent"
        )
        value["spec"].pop("retry")
    value["spec"].update(changes)
    return value


def catalog(*extra, schema_bundle=None, http=False):
    """The agent catalog: the agentic provider, the orders actions and a callee; ``http`` adds the HTTP profile
    connector and its adapter."""
    definitions = [
        AGENTIC_DESCRIPTOR.manifest.value,
        turn_action_definition(),
        action_definition(),
        orders_connector(),
        order_action("orders-get", "get"),
        order_action("orders-refund", "refund"),
        order_action("orders-reserve", "reserve"),
        order_action("orders-cancel", "cancel"),
        callee(callable_field={}),
        *extra,
    ]
    capabilities = [task_capability(), turn_capability()]
    adapters = ["weave-agentic-provider", "http"]
    if http:
        definitions.append(HTTP_PROFILE_DESCRIPTOR.manifest.value)
        capabilities.extend(HTTP_PROFILE_DESCRIPTOR.capabilities)
        adapters.append("weave-http-v2")
    return CatalogSnapshot.from_definitions(
        [load_definition(value) for value in definitions],
        tasks=capabilities,
        adapters=adapters,
        schema_bundle=schema_bundle,
    )


LOOKUP = {
    "name": "lookup_order",
    "description": "Look up an order's status by its id.",
    "action": "orders-get@1.0.0",
    "connection": "orders",
    "fixed": {"object": {"region": {"ref": "/input/region"}}},
}
CANCEL = {
    "name": "cancel_order",
    "description": "Cancel an order.",
    "action": "orders-cancel@1.0.0",
    "connection": "orders",
    "fixed": {"object": {"region": {"literal": "eu"}}},
}
PROFILE = {"provider": "openai-chat", "model": "qwen3:4b", "options": {"max_tokens": 1024}, "outputSchema": {}}
INPUT = {
    "type": "object",
    "properties": {
        "message": {"type": "string", "minLength": 1},
        "region": {"type": "string", "enum": ["eu", "us"]},
        "apiKey": {"type": "string", "x-secret": True},
        "password": {"type": "string", "writeOnly": True},
        "orders": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["message", "region", "apiKey", "password", "orders"],
    "additionalProperties": False,
}


def agent(**changes):
    value = {
        "id": "support",
        "kind": "agent",
        "uses": "weave-agentic-turn@1.0.0",
        "profile": "support",
        "connection": "ai",
        "instructions": {"literal": "You answer order questions."},
        "prompt": {"ref": "/input/message"},
        "tools": [LOOKUP, CANCEL],
        "review": {"assignment": "support-leads"},
    }
    value.update(changes)
    return value


def workflow(*steps, profile=None):
    return {
        "apiVersion": "weave/v1alpha1",
        "kind": "Workflow",
        "metadata": {"name": "support-desk", "version": "1.0.0"},
        "spec": {
            # Each document gets its own copy: a test that changes one never changes another's.
            "inputSchema": copy.deepcopy(INPUT),
            "outputSchema": {},
            "connections": {
                "ai": {"connector": "weave-agentic-provider@1.0.0"},
                "orders": {"connector": "orders@1.0.0"},
            },
            "llmProfiles": {"support": copy.deepcopy(profile or PROFILE)},
            "steps": list(steps) or [agent()],
            "output": {"literal": None},
        },
    }


def diagnostics(document, snapshot=None):
    result = analyze(parse_source(document, format="object"), snapshot or catalog())
    return [(item.code, item.severity, item.path) for item in result.diagnostics]


def errors(document, snapshot=None):
    return [item for item in diagnostics(document, snapshot) if item[1] == "error"]


def test_a_valid_agent_has_no_findings():
    assert diagnostics(workflow()) == []


@pytest.mark.parametrize(
    "change",
    [
        {"profile": "missing"},
        {"profile": "support", "__profile__": {**PROFILE, "reasoning": {"pattern": "tree_of_thoughts"}}},
        {"profile": "support", "__profile__": {**PROFILE, "maxCalls": 9}},
    ],
    ids=["missing", "reasoning", "max-calls"],
)
def test_the_profile_must_run_one_request_a_turn(change):
    profile = change.pop("__profile__", None)

    assert ("WV-COMP-AGENT_PROFILE", "error", "/spec/steps/0/profile") in errors(
        workflow(agent(**change), profile=profile)
    )


def test_an_agent_runs_only_the_turn_action():
    generate = errors(workflow(agent(uses="weave-agentic-generate@1.0.0")))

    assert ("WV-COMP-AGENT_ACTION", "error", "/spec/steps/0/uses") in generate


def test_an_author_action_cant_implement_the_turn_task():
    retried = author_action("my-turn", "weave-agentic.turn", retry={"maxAttempts": 5})

    found = errors(workflow(agent(uses="my-turn@1.0.0")), catalog(retried))

    assert ("WV-COMP-AGENT_ACTION", "error", "/spec/steps/0/uses") in found


def test_only_an_agent_step_runs_the_turn_action():
    action_step = {
        "id": "turn",
        "kind": "action",
        "uses": "weave-agentic-turn@1.0.0",
        "with": {"literal": {}},
        "connection": "ai",
    }
    llm_step = {
        "id": "turn",
        "kind": "llm",
        "uses": "weave-agentic-turn@1.0.0",
        "profile": "support",
        "prompt": {"literal": "Hi"},
        "context": {"literal": {}},
        "connection": "ai",
    }

    assert ("WV-COMP-AGENT_ACTION", "error", "/spec/steps/0/uses") in errors(workflow(action_step))
    assert ("WV-COMP-LLM_ACTION", "error", "/spec/steps/0/uses") in errors(workflow(llm_step))


def test_an_action_step_cant_run_an_ai_task():
    # An action step carries no AI profile, so activation could never check its model against the AI policy.
    action_step = {
        "id": "summarize",
        "kind": "action",
        "uses": "weave-agentic-generate@1.0.0",
        "with": {"literal": {}},
        "connection": "ai",
    }

    found = analyze(parse_source(workflow(action_step), format="object"), catalog()).diagnostics

    refused = [item for item in found if item.path == "/spec/steps/0/uses"]
    assert [(item.code, item.severity) for item in refused] == [("WV-COMP-AGENT_ACTION", "error")]
    assert refused[0].message == (
        "An action step can't run an AI model: use an AI step, so activation checks its model against the AI policy."
    )


MODEL_STEP = {
    "id": "summarize",
    "kind": "action",
    "uses": "weave-agentic-generate@1.0.0",
    "with": {"literal": {}},
    "connection": "ai",
}


def body(*steps):
    return {"steps": list(steps), "output": {"literal": None}}


@pytest.mark.parametrize(
    ("step", "path"),
    [
        (
            {"id": "both", "kind": "parallel", "concurrency": 2, "branches": {"a": body(MODEL_STEP), "b": body()}},
            "/branches/a/steps/0",
        ),
        (
            {"id": "each", "kind": "forEach", "items": {"ref": "/input/orders"}, "body": body(MODEL_STEP)},
            "/body/steps/0",
        ),
        (
            {
                "id": "pick",
                "kind": "switch",
                "cases": [{"when": {"literal": True}, **body(MODEL_STEP)}],
                "default": body(),
            },
            "/cases/0/steps/0",
        ),
        ({"id": "move", "kind": "transaction", **body(MODEL_STEP)}, "/steps/0"),
        (
            {
                "id": "load",
                "kind": "action",
                "uses": "orders-get@1.0.0",
                "connection": "orders",
                "with": {"object": {"id": {"literal": "A-1"}}},
                "onError": "errorOutput",
                "errorPath": body(MODEL_STEP),
            },
            "/errorPath/steps/0",
        ),
    ],
    ids=["parallel", "for-each", "switch", "transaction", "error-path"],
)
def test_a_nested_action_step_cant_run_an_ai_task(step, path):
    found = analyze(parse_source(workflow(step), format="object"), catalog()).diagnostics

    refused = [item for item in found if item.path == f"/spec/steps/0{path}/uses"]
    assert [(item.code, item.severity) for item in refused] == [("WV-COMP-AGENT_ACTION", "error")]


def compensated(uses):
    """A transaction whose refund is undone by the action ``uses`` on the AI connection."""
    refund = {
        "id": "refund",
        "kind": "action",
        "uses": "orders-refund@1.0.0",
        "connection": "orders",
        "with": {"object": {"id": {"literal": "A-1"}, "region": {"literal": "eu"}}},
        "compensate": {"kind": "action", "uses": uses, "connection": "ai", "with": {"literal": {}}},
    }
    move = {"id": "move", "kind": "transaction", "steps": [refund], "output": {"literal": "moved"}}
    return workflow(move)


@pytest.mark.parametrize("uses", ["weave-agentic-turn@1.0.0", "weave-agentic-generate@1.0.0"], ids=["turn", "generate"])
def test_an_undo_action_cant_run_an_ai_model(uses):
    # An undo runs with none of an AI step's guards: no token cap, data notice or reviewed transcript.
    path = "/spec/steps/0/steps/0/compensate/uses"

    assert ("WV-COMP-AGENT_ACTION", "error", path) in errors(compensated(uses))
    assert not [found for found in errors(compensated("orders-refund@1.0.0")) if found[2] == path]


def test_a_tool_runs_on_a_slot_of_its_actions_connector():
    tool = {**LOOKUP, "connection": "ai"}

    assert ("WV-COMP-CONNECTION", "error", "/spec/steps/0/tools/0/connection") in errors(workflow(agent(tools=[tool])))


@pytest.mark.parametrize(
    ("tools", "path"),
    [
        ([{**LOOKUP, "name": "1lookup"}], "/spec/steps/0/tools/0/name"),
        ([LOOKUP, LOOKUP], "/spec/steps/0/tools/1/name"),
        ([{**LOOKUP, "name": "final_result"}], "/spec/steps/0/tools/0/name"),
    ],
    ids=["pattern", "duplicate", "reserved"],
)
def test_tool_names_are_checked_at_their_field(tools, path):
    # The misnamed tool is set aside before the definition is validated, so its name is the only finding.
    assert errors(workflow(agent(tools=tools))) == [("WV-COMP-AGENT_TOOL_NAME", "error", path)]


def test_a_tool_set_aside_for_its_name_keeps_the_others_checked():
    # Tool 10's finding must not set aside tool 1, whose path is a prefix of tool 10's.
    tools = [{**LOOKUP, "name": f"lookup_{index}"} for index in range(11)]
    tools[1]["description"] = ""
    tools[10]["name"] = "1lookup"

    found = {(code, path) for code, _, path in errors(workflow(agent(tools=tools)))}

    assert ("WV-COMP-AGENT_TOOL_NAME", "/spec/steps/0/tools/10/name") in found
    # Tool 1's empty description is still validated, so the step reports it.
    assert ("WV-SCHEMA-INVALID_INSTANCE", "/spec/steps/0") in found


def test_a_tool_names_exactly_one_target_at_its_field():
    tool = {"name": "lookup_order", "description": "Look up."}

    assert ("WV-COMP-AGENT_TOOL_TARGET", "error", "/spec/steps/0/tools/0") in errors(workflow(agent(tools=[tool])))


@pytest.mark.parametrize(
    ("tool", "field"),
    [
        ({**LOOKUP, "action": "orders-missing@1.0.0"}, "action"),
        (
            {
                "name": "notify",
                "description": "Notify.",
                "workflow": "notify-missing@1.0.0",
                "review": {"assignment": "support-leads"},
            },
            "workflow",
        ),
    ],
    ids=["action", "workflow"],
)
def test_an_unknown_tool_target_is_a_tool_target_error(tool, field):
    found = errors(workflow(agent(tools=[tool])))

    assert found == [("WV-COMP-AGENT_TOOL_TARGET", "error", f"/spec/steps/0/tools/0/{field}")]


@pytest.mark.parametrize(
    "reference",
    ["weave-agentic-generate@1.0.0", "weave-agentic-turn@1.0.0", "my-generate@1.0.0", "my-turn@1.0.0"],
)
def test_an_ai_action_cant_be_a_tool(reference):
    extra = (author_action("my-generate", "weave-agentic.generate"), author_action("my-turn", "weave-agentic.turn"))
    tool = {"name": "think", "description": "Think.", "action": reference, "connection": "ai"}

    found = errors(workflow(agent(tools=[tool])), catalog(*extra))

    assert ("WV-COMP-AGENT_TOOL_TARGET", "error", "/spec/steps/0/tools/0/action") in found


def test_a_tool_action_takes_an_object():
    scalar = order_action("orders-scalar", "get", input_schema={"type": "string"})
    tool = {"name": "scalar", "description": "Scalar.", "action": "orders-scalar@1.0.0", "connection": "orders"}

    found = errors(workflow(agent(tools=[tool])), catalog(scalar))

    assert ("WV-COMP-AGENT_TOOL_TARGET", "error", "/spec/steps/0/tools/0/action") in found


@pytest.mark.parametrize(
    ("extra", "code"),
    [
        (callee("private-notify"), "WV-COMP-CALL_NOT_CALLABLE"),
        (callee("echo", callable_field={}, calls=("support-desk@1.0.0",)), "WV-COMP-CALL_RECURSION"),
    ],
    ids=["not-callable", "recursive"],
)
def test_a_workflow_tool_passes_the_call_checks(extra, code):
    reference = extra["metadata"]["name"] + "@1.0.0"
    tool = {"name": "notify", "description": "Notify.", "workflow": reference, "approval": "required"}

    found = errors(workflow(agent(tools=[tool])), catalog(extra))

    assert (code, "error", "/spec/steps/0/tools/0/workflow") in found


def test_a_workflow_tool_too_deep_is_refused():
    chain = [callee(f"hop{index}", {}, (f"hop{index + 1}@1.0.0",)) for index in range(8)] + [callee("hop8", {})]
    tool = {"name": "notify", "description": "Notify.", "workflow": "hop0@1.0.0"}

    found = errors(workflow(agent(tools=[tool])), catalog(*chain))

    assert ("WV-COMP-CALL_DEPTH", "error", "/spec/steps/0/tools/0/workflow") in found


def test_fixed_fields_are_hidden_from_the_model():
    assert model_parameters(ORDER_INPUT, ["region"]) == {
        "type": "object",
        "properties": {"id": {"type": "string"}},
        "required": ["id"],
        "additionalProperties": False,
    }
    assert ORDER_INPUT["required"] == ["id", "region"]


def test_tool_parameters_stay_small():
    large = {"type": "object", "properties": {f"field{index}": {"type": "string"} for index in range(700)}}
    action = order_action("orders-large", "get", input_schema=large)
    tool = {"name": "large", "description": "Large.", "action": "orders-large@1.0.0", "connection": "orders"}

    found = errors(workflow(agent(tools=[tool])), catalog(action))

    assert ("WV-COMP-AGENT_TOOL_SCHEMA", "error", "/spec/steps/0/tools/0") in found


def test_tool_parameters_hold_no_remote_reference():
    # The model reads the parameters on their own: a reference into the schema bundle would point at nothing.
    remote = {"type": "object", "properties": {"id": {"$ref": "ids.schema.json"}}, "required": ["id"]}
    action = order_action("orders-remote", "get", input_schema=remote)
    tool = {"name": "remote", "description": "Remote.", "action": "orders-remote@1.0.0", "connection": "orders"}

    found = errors(
        workflow(agent(tools=[tool])), catalog(action, schema_bundle={"ids.schema.json": {"type": "string"}})
    )

    assert ("WV-COMP-AGENT_TOOL_SCHEMA", "error", "/spec/steps/0/tools/0") in found


def test_all_tool_parameters_together_stay_small():
    medium = {"type": "object", "properties": {f"field{index}": {"type": "string"} for index in range(400)}}
    action = order_action("orders-medium", "get", input_schema=medium)
    tools = [
        {"name": f"medium{index}", "description": "Medium.", "action": "orders-medium@1.0.0", "connection": "orders"}
        for index in range(6)
    ]

    found = errors(workflow(agent(tools=tools)), catalog(action))

    assert ("WV-COMP-AGENT_TOOL_SCHEMA", "error", "/spec/steps/0/tools") in found


def test_a_fixed_field_must_exist_and_fit():
    unknown = {**LOOKUP, "fixed": {"object": {"color": {"literal": "red"}}}}
    mismatch = {**LOOKUP, "fixed": {"object": {"region": {"literal": 7}}}}

    assert ("WV-COMP-AGENT_TOOL_FIXED", "error", "/spec/steps/0/tools/0/fixed/object/color") in errors(
        workflow(agent(tools=[unknown]))
    )
    assert ("WV-COMP-AGENT_TOOL_FIXED", "error", "/spec/steps/0/tools/0/fixed/object/region") in errors(
        workflow(agent(tools=[mismatch]))
    )


@pytest.mark.parametrize(
    "tool",
    [
        {**CANCEL, "approval": "auto"},
        {**CANCEL, "action": "orders-refund@1.0.0", "approval": "auto"},
        {**CANCEL, "action": "orders-reserve@1.0.0", "approval": "auto"},
        {"name": "notify", "description": "Notify.", "workflow": "notify-customer@1.0.0", "approval": "auto"},
    ],
    ids=["non-idempotent", "idempotent", "idempotency-key", "workflow"],
)
def test_a_changing_tool_cant_skip_its_review(tool):
    assert ("WV-COMP-AGENT_UNREVIEWED_EFFECT", "error", "/spec/steps/0/tools/1/approval") in errors(
        workflow(agent(tools=[LOOKUP, tool]))
    )


def test_a_read_only_tool_may_run_without_review():
    assert errors(workflow(agent(tools=[{**LOOKUP, "approval": "auto"}]))) == []


def test_changing_tools_require_review_by_default():
    assert default_approval("action", "non_idempotent") == "required"
    assert default_approval("action", "idempotent") == "required"
    assert default_approval("action", "idempotency_key") == "required"
    assert default_approval("workflow", None) == "required"
    assert default_approval("action", "read_only") == "auto"
    assert default_approval("human", None) == "auto"


def test_a_tool_target_without_a_rule_requires_review():
    # A target added later is reviewed until someone decides it is safe: the default fails closed.
    assert default_approval(cast(ToolTargetKind, "mcp"), "non_idempotent") == "required"
    assert default_approval(cast(ToolTargetKind, "mcp"), "read_only") == "required"


def test_a_reviewed_tool_needs_reviewers():
    step = agent()
    del step["review"]

    assert ("WV-COMP-AGENT_REVIEW", "error", "/spec/steps/0/tools/1") in errors(workflow(step))


def test_a_tool_review_on_the_tool_is_enough():
    step = agent(tools=[LOOKUP, {**CANCEL, "review": {"assignment": "support-leads"}}])
    del step["review"]

    assert errors(workflow(step)) == []


def joined(pointer):
    # Joining text keeps the secret out of the result's type, so only the path the expression reads can find it.
    return {"op": {"name": "concat", "args": [{"literal": "k"}, {"ref": pointer}]}}


@pytest.mark.parametrize(
    ("change", "path"),
    [
        ({"instructions": {"ref": "/input/apiKey"}}, "/spec/steps/0/instructions"),
        ({"prompt": {"ref": "/input/password"}}, "/spec/steps/0/prompt"),
        ({"context": {"ref": "/input"}}, "/spec/steps/0/context"),
        (
            {"tools": [{**LOOKUP, "fixed": {"object": {"region": {"ref": "/input/apiKey"}}}}]},
            "/spec/steps/0/tools/0/fixed",
        ),
        (
            {"instructions": {"op": {"name": "concat", "args": [{"literal": "Key: "}, {"ref": "/input/apiKey"}]}}},
            "/spec/steps/0/instructions",
        ),
        (
            {
                "tools": [
                    {
                        **LOOKUP,
                        "fixed": {
                            "object": {
                                "region": {
                                    "op": {"name": "concat", "args": [{"literal": "eu-"}, {"ref": "/input/password"}]}
                                }
                            }
                        },
                    }
                ]
            },
            "/spec/steps/0/tools/0/fixed",
        ),
        (
            # An object whose key is "literal" still builds its value from the expression it holds.
            {
                "context": {
                    "object": {
                        "literal": {"op": {"name": "concat", "args": [{"literal": "k"}, {"ref": "/input/apiKey"}]}}
                    }
                }
            },
            "/spec/steps/0/context",
        ),
        ({"context": {"array": [joined("/input/apiKey")]}}, "/spec/steps/0/context"),
    ],
    ids=[
        "instructions",
        "prompt",
        "context",
        "fixed",
        "operator",
        "fixed-operator",
        "object-key-named-literal",
        "array-item",
    ],
)
def test_secret_inputs_are_refused_in_every_agent_text_position(change, path):
    assert ("WV-COMP-AI_SECRET_INPUT", "error", path) in errors(workflow(agent(**change)))


def with_input(document, **fields):
    document["spec"]["inputSchema"] = {**INPUT, "properties": {**INPUT["properties"], **fields}}
    return document


CREDS = {"type": "object", "properties": {"token": {"type": "string", "x-secret": True}}}
ADDRESS = {"type": "object", "properties": {"city": {"type": "string"}}}


def test_a_secret_behind_a_local_schema_reference_is_refused():
    document = with_input(workflow(agent(context={"ref": "/input"})), creds={"$ref": "#/$defs/Creds"})
    document["spec"]["inputSchema"]["$defs"] = {"Creds": CREDS}

    assert ("WV-COMP-AI_SECRET_INPUT", "error", "/spec/steps/0/context") in errors(document)


@pytest.mark.parametrize("pointer", ["/input/creds", "/input"], ids=["field", "whole-input"])
def test_a_secret_behind_a_bundled_schema_reference_is_refused(pointer):
    document = with_input(workflow(agent(context={"ref": pointer})), creds={"$ref": "creds.schema.json"})

    found = errors(document, catalog(schema_bundle={"creds.schema.json": CREDS}))

    assert ("WV-COMP-AI_SECRET_INPUT", "error", "/spec/steps/0/context") in found


def test_a_secret_two_local_references_away_is_refused():
    # The value read holds a reference whose schema holds another: both are followed inside the input's document.
    document = with_input(workflow(agent(context={"ref": "/input/account"})), account={"$ref": "#/$defs/Account"})
    document["spec"]["inputSchema"]["$defs"] = {
        "Account": {"type": "object", "properties": {"creds": {"$ref": "#/$defs/Creds"}}},
        "Creds": CREDS,
    }

    assert ("WV-COMP-AI_SECRET_INPUT", "error", "/spec/steps/0/context") in errors(document)


@pytest.mark.parametrize(
    ("fields", "pointer"),
    [
        ({"creds": {"$ref": "#/$defs/Creds"}}, "/input/creds/token"),
        ({"creds": {"$ref": "creds.schema.json"}}, "/input/creds/token"),
        ({"keys": {"type": "array", "items": {"type": "string", "x-secret": True}}}, "/input/keys/0"),
        ({"login": {"anyOf": [ADDRESS, CREDS]}}, "/input/login/token"),
    ],
    ids=["local-reference", "bundled-reference", "array-items", "any-of-branch"],
)
def test_a_secret_field_read_through_its_schema_is_refused(fields, pointer):
    document = with_input(workflow(agent(context=joined(pointer))), **fields)
    document["spec"]["inputSchema"]["$defs"] = {"Creds": CREDS}

    found = errors(document, catalog(schema_bundle={"creds.schema.json": CREDS}))

    assert ("WV-COMP-AI_SECRET_INPUT", "error", "/spec/steps/0/context") in found


class InputOnly:
    """The one analysis seam the secret check reads: where a pointer lands in the workflow input's schema."""

    bundle: dict = {}

    def __init__(self):
        # Only this seam builds marks itself; every other test reads them through a compile.
        from firefly_weave.compiler import secret_marks

        self.marks = secret_marks
        self.secret_marks = secret_marks.MarkReader({})

    def reference_mark(self, segments, visible):
        if not segments:
            return self.marks.Fields({"input": self.marks.Schema(INPUT)})
        if segments[0] == "input":
            return self.marks.within(self.marks.Schema(INPUT), segments[1:])
        return self.marks.CLEAR


@pytest.mark.parametrize(
    "expression",
    [
        {"object": {"note": "not an expression"}},
        {"op": {"name": "concat", "args": [{"literal": "k"}, {"ref": "/input/region", "literal": "x"}]}},
        {"op": {"name": "concat", "args": [{"literal": "k"}, {"ref": "input/region"}]}},
        {"op": {"name": "concat"}},
    ],
    ids=["value-outside-the-grammar", "node-with-two-tags", "pointer-that-does-not-parse", "operator-without-args"],
)
def test_an_expression_the_check_cannot_read_counts_as_reading_every_secret(expression):
    # The schema refuses these before the agent checks run; the check still fails closed if one gets through.
    assert reads_secret(InputOnly(), expression, {}) is True


WHOLE_CONTEXT = {"op": {"name": "eq", "args": [{"ref": ""}, {"literal": None}]}}
TOKEN = {"type": "object", "properties": {"token": {"type": "string", "x-secret": True}}}


def without_secret_input(document):
    schema = document["spec"]["inputSchema"] = copy.deepcopy(INPUT)
    for name in ("apiKey", "password"):
        del schema["properties"][name]
    schema["required"] = [name for name in schema["required"] if name in schema["properties"]]
    return document


@pytest.mark.parametrize(
    ("document", "path"),
    [
        (workflow(agent(context=WHOLE_CONTEXT)), "/spec/steps/0/context"),
        (
            without_secret_input(
                workflow(
                    {"id": "token", "kind": "signal", "name": "event", "timeoutSeconds": 10, "payloadSchema": TOKEN},
                    agent(context=WHOLE_CONTEXT),
                )
            ),
            "/spec/steps/1/context",
        ),
    ],
    ids=["secret-in-the-input", "secret-only-in-an-earlier-steps-output"],
)
def test_reading_the_whole_context_counts_every_secret_the_step_can_see(document, path):
    assert ("WV-COMP-AI_SECRET_INPUT", "error", path) in errors(document)


def test_reading_the_whole_context_without_any_secret_may_reach_the_model():
    assert errors(without_secret_input(workflow(agent(context=WHOLE_CONTEXT)))) == []


def test_an_expression_that_reads_no_secret_passes_the_check():
    expression = {
        "object": {"literal": {"op": {"name": "concat", "args": [{"literal": "k"}, {"ref": "/input/region"}]}}}
    }

    assert reads_secret(InputOnly(), expression, {}) is False


def test_a_secret_read_from_a_loop_item_is_refused():
    loop = {
        "id": "each",
        "kind": "forEach",
        "items": {"ref": "/input/accounts"},
        "body": {"steps": [agent(context=joined("/item/token"))], "output": {"literal": None}},
    }
    document = with_input(workflow(loop), accounts={"type": "array", "items": CREDS})

    assert ("WV-COMP-AI_SECRET_INPUT", "error", "/spec/steps/0/body/steps/0/context") in errors(document)


def test_a_field_whose_reference_holds_no_secret_may_reach_the_model():
    # The check follows the path the expression reads, so a secret elsewhere in the same schema doesn't count.
    document = with_input(workflow(agent(context={"ref": "/input/address"})), address={"$ref": "#/$defs/Address"})
    document["spec"]["inputSchema"]["$defs"] = {"Address": ADDRESS, "Creds": CREDS}

    assert errors(document) == []


# --- values computed from a marked one ----------------------------------------------------------------------------

SECRET_CONTEXT = "WV-COMP-AI_SECRET_INPUT"
# Each makes a new value from the one it is given, so its type no longer shows the mark.
OPERATORS = {
    "concat": lambda value: {"op": {"name": "concat", "args": [{"literal": "k"}, value]}},
    "join": lambda value: {"op": {"name": "join", "args": [{"array": [value]}, {"literal": ","}]}},
    "eq": lambda value: {"op": {"name": "eq", "args": [value, {"literal": "x"}]}},
}


def made(kind, output):
    """A step ``made`` of ``kind`` whose output is computed from ``output``."""
    block = {"steps": [], "output": output}
    if kind == "transform":
        return {"id": "made", "kind": "transform", "value": output}
    if kind == "loop":
        return {"id": "made", "kind": "forEach", "items": {"ref": "/input/orders"}, "body": block}
    if kind == "decision":
        return {"id": "made", "kind": "switch", "cases": [{"when": {"literal": True}, **block}], "default": block}
    if kind == "branch":
        branches = {"left": block, "right": {"steps": [], "output": {"literal": None}}}
        return {"id": "made", "kind": "parallel", "branches": branches, "concurrency": 2}
    inner = {"id": "inner", "kind": "transform", "value": {"literal": 1}}
    return {"id": "made", "kind": "transaction", "steps": [inner], "output": output}


# Where each kind of step keeps what its output was computed from.
KEPT_AT = {
    "transform": "/steps/made/output",
    "loop": "/steps/made/output/0",
    "decision": "/steps/made/output",
    "branch": "/steps/made/output/left",
    "transaction": "/steps/made/output",
}


@pytest.mark.parametrize("kind", KEPT_AT)
@pytest.mark.parametrize("operator", OPERATORS)
def test_a_value_an_operator_computes_from_a_secret_keeps_its_mark(operator, kind):
    def read(field):
        computed = made(kind, OPERATORS[operator]({"ref": f"/input/{field}"}))
        return errors(workflow(computed, agent(context={"ref": KEPT_AT[kind]})))

    assert (SECRET_CONTEXT, "error", "/spec/steps/1/context") in read("apiKey")
    assert read("message") == []


LOGIN = {"type": "object", "properties": {"token": {"type": "string", "x-secret": True}, "city": {"type": "string"}}}
LOGINS = {"type": "array", "items": LOGIN}
# Ways to write a schema whose type a compile can't infer when a reference reads through it.
SHAPES = {
    "local reference": lambda name, schema: {"$ref": f"#/$defs/{name}"},
    "bundled reference": lambda name, schema: {"$ref": f"{name}.schema.json"},
    "allOf": lambda name, schema: {"allOf": [schema]},
    "no type": lambda name, schema: {key: value for key, value in schema.items() if key != "type"},
}


def with_logins(document, shape):
    """The input with a ``login`` and a list of ``logins``, each written in ``shape``."""
    login, logins = SHAPES[shape]("login", LOGIN), SHAPES[shape]("logins", LOGINS)
    document = with_input(document, login=login, logins=logins)
    document["spec"]["inputSchema"]["$defs"] = {"login": LOGIN, "logins": LOGINS}
    return document


def shaped_catalog():
    return catalog(schema_bundle={"login.schema.json": LOGIN, "logins.schema.json": LOGINS})


@pytest.mark.parametrize("kind", ["transform", "decision"])
@pytest.mark.parametrize("shape", SHAPES)
def test_a_secret_a_step_reads_through_a_schema_without_a_known_type_keeps_its_mark(shape, kind):
    def read(field):
        computed = made(kind, {"ref": f"/input/login/{field}"})
        return errors(with_logins(workflow(computed, agent(context={"ref": KEPT_AT[kind]})), shape), shaped_catalog())

    assert (SECRET_CONTEXT, "error", "/spec/steps/1/context") in read("token")
    assert read("city") == []


@pytest.mark.parametrize("shape", SHAPES)
def test_a_secret_a_loops_item_reads_through_a_schema_without_a_known_type_keeps_its_mark(shape):
    def read(field):
        body = {"steps": [agent(context={"ref": f"/item/{field}"})], "output": {"literal": None}}
        each = {"id": "each", "kind": "forEach", "items": {"ref": "/input/logins"}, "body": body}
        return errors(with_logins(workflow(each), shape), shaped_catalog())

    assert (SECRET_CONTEXT, "error", "/spec/steps/0/body/steps/0/context") in read("token")
    assert read("city") == []


@pytest.mark.parametrize("shape", ["local reference", "bundled reference"])
def test_a_secret_in_a_referenced_schema_a_step_copies_whole_keeps_its_mark(shape):
    def read(field):
        steps = (made("transform", {"ref": "/input/login"}), agent(context={"ref": f"/steps/made/output/{field}"}))
        return errors(with_logins(workflow(*steps), shape), shaped_catalog())

    assert (SECRET_CONTEXT, "error", "/spec/steps/1/context") in read("token")
    assert read("city") == []


def test_an_error_paths_output_keeps_its_mark_where_it_fits_the_declared_output():
    def read(field):
        # The error path's object fits the action's declared output, which marks nothing.
        get = {
            "id": "get",
            "kind": "action",
            "uses": "orders-get@1.0.0",
            "with": {"object": {"id": {"literal": "o-1"}, "region": {"ref": "/input/region"}}},
            "connection": "orders",
            "onError": "errorOutput",
            "errorPath": {"steps": [], "output": {"object": {"status": {"ref": f"/input/{field}"}}}},
        }
        return errors(workflow(get, agent(context={"ref": "/steps/get/output/status"})))

    assert (SECRET_CONTEXT, "error", "/spec/steps/1/context") in read("apiKey")
    assert read("message") == []


def test_a_field_computed_beside_a_secret_may_reach_the_model():
    fields = {"key": OPERATORS["concat"]({"ref": "/input/apiKey"}), "note": {"ref": "/input/message"}}

    def read(field):
        return errors(workflow(made("transform", {"object": fields}), agent(context={"ref": f"/steps/made/{field}"})))

    assert (SECRET_CONTEXT, "error", "/spec/steps/1/context") in read("output/key")
    assert read("output/note") == []


def test_what_the_secret_check_follows_counts_in_the_work_of_its_compile():
    def work(chain, context):
        steps = [made("transform", {"ref": "/input/message"}) | {"id": "t0"}]
        steps += [
            {"id": f"t{i}", "kind": "transform", "value": OPERATORS["concat"]({"ref": f"/steps/t{i - 1}/output"})}
            for i in range(1, chain)
        ]
        with schemas.check_total(SchemaLimits(max_compile_schema_work=10**9, max_compile_cpu_seconds=10**6)):
            assert compile_source(workflow(*steps, agent(context=context)), format="object", catalog=catalog()).ok
            total = schemas._check_total.get()
            assert total is not None
            return total.work

    def checked(chain):
        """What the agent's context adds when it reads the last of ``chain`` steps, each computed from the last."""
        return work(chain, {"ref": f"/steps/t{chain - 1}/output"}) - work(chain, {"literal": "x"})

    assert 0 < checked(5) < checked(50)


def test_a_secret_check_that_reaches_the_compiles_total_leaves_the_refusal_to_it():
    with schemas.check_total(SchemaLimits(max_compile_schema_work=1)):
        assert reads_secret(InputOnly(), {"ref": "/input/apiKey"}, {}) is False
        assert schemas.total_issue() is not None


def test_a_secret_read_by_an_operator_in_an_ai_tasks_prompt_is_refused():
    step = {
        "id": "summarize",
        "kind": "llm",
        "uses": "weave-agentic-generate@1.0.0",
        "profile": "support",
        "prompt": {"op": {"name": "concat", "args": [{"literal": "Key: "}, {"ref": "/input/apiKey"}]}},
        "context": {"literal": {}},
        "connection": "ai",
    }

    assert ("WV-COMP-AI_SECRET_INPUT", "error", "/spec/steps/0/prompt") in errors(workflow(step))


def test_secret_inputs_are_refused_in_an_ai_tasks_prompt():
    step = {
        "id": "summarize",
        "kind": "llm",
        "uses": "weave-agentic-generate@1.0.0",
        "profile": "support",
        "prompt": {"ref": "/input/apiKey"},
        "context": {"ref": "/input/password"},
        "connection": "ai",
    }

    found = errors(workflow(step))

    assert ("WV-COMP-AI_SECRET_INPUT", "error", "/spec/steps/0/prompt") in found
    assert ("WV-COMP-AI_SECRET_INPUT", "error", "/spec/steps/0/context") in found


CONVERSATION = {"scope": "conversation", "key": {"ref": "/input/message"}, "window": 24, "ttlSeconds": 3600}


def test_conversation_memory_needs_ai_memory_where_it_isnt_compiled(monkeypatch):
    monkeypatch.setattr(language_support, "COMPILED_FEATURES", language_support.COMPILED_FEATURES - {"ai.memory"})
    document = workflow(agent(memory=CONVERSATION))

    assert [(use.path, use.feature) for use in unsupported_uses(document)] == [
        ("/spec/steps/0/memory/scope", "ai.memory")
    ]
    assert errors(document) == [("WV-COMP-UNSUPPORTED_FEATURE", "error", "/spec/steps/0/memory/scope")]


def test_step_and_run_memory_need_no_feature_beyond_ai_agent(monkeypatch):
    monkeypatch.setattr(language_support, "COMPILED_FEATURES", language_support.COMPILED_FEATURES - {"ai.memory"})

    assert unsupported_uses(workflow(agent(memory={"scope": "run", "key": "orders"}))) == []


def test_a_conversation_agent_compiles_with_ai_memory():
    document = workflow(agent(memory=CONVERSATION))
    result = compile_source(document, format="object", catalog=catalog())

    assert errors(document) == []
    assert result.ok and result.artifact is not None
    assert result.artifact.executable["features"] == ["ai.agent", "ai.memory"]


def test_a_conversation_key_must_read_as_a_string():
    memory = {**CONVERSATION, "key": {"ref": "/input/count"}}
    document = with_input(workflow(agent(memory=memory)), count={"type": "integer"})

    assert errors(document) == [("WV-COMP-AGENT_MEMORY", "error", "/spec/steps/0/memory/key")]


def test_a_conversation_key_longer_than_256_characters_is_refused():
    memory = {**CONVERSATION, "key": {"literal": "C" * 257}}

    assert errors(workflow(agent(memory=memory))) == [("WV-COMP-AGENT_MEMORY", "error", "/spec/steps/0/memory/key")]


@pytest.mark.parametrize("literal", ["   ", "\u200b", "\u2800", "\t\u3000\ufe0f"])
def test_a_fixed_conversation_key_that_shows_nothing_is_refused(literal):
    # Every run would fail with WV-AGENT-CONVERSATION-KEY, so the workflow mustn't publish.
    memory = {**CONVERSATION, "key": {"literal": literal}}

    result = analyze(parse_source(workflow(agent(memory=memory)), format="object"), catalog())

    assert [(item.code, item.path, item.message) for item in result.diagnostics if item.severity == "error"] == [
        (
            "WV-COMP-AGENT_MEMORY",
            "/spec/steps/0/memory/key",
            "A conversation's key must show at least one character; this one is blank or draws nothing.",
        )
    ]


def test_a_conversation_key_that_reads_a_secret_is_refused():
    memory = {**CONVERSATION, "key": {"ref": "/input/apiKey"}}

    assert errors(workflow(agent(memory=memory))) == [("WV-COMP-AI_SECRET_INPUT", "error", "/spec/steps/0/memory/key")]


def test_a_conversation_key_with_a_broken_reference_is_reported_at_the_key():
    memory = {**CONVERSATION, "key": {"ref": "/steps/missing/output"}}

    assert "/spec/steps/0/memory/key/ref" in [path for _, _, path in errors(workflow(agent(memory=memory)))]


@pytest.mark.parametrize(("concurrency", "warned"), [(2, True), (1, False)])
def test_conversation_memory_inside_a_loop_that_runs_items_in_parallel_warns(concurrency, warned):
    loop = {
        "id": "each",
        "kind": "forEach",
        "items": {"ref": "/input/orders"},
        "concurrency": concurrency,
        "body": {"steps": [agent(memory={**CONVERSATION, "key": {"ref": "/item"}})], "output": {"literal": None}},
    }

    found = diagnostics(workflow(loop))

    assert (("WV-COMP-AGENT_MEMORY", "warning", "/spec/steps/0/body/steps/0/memory/key") in found) is warned
    assert [item for item in found if item[1] == "error"] == []


def test_run_memory_shared_by_parallel_agents_warns():
    memory = {"scope": "run", "key": "orders"}
    parallel = {
        "id": "both",
        "kind": "parallel",
        "concurrency": 2,
        "branches": {
            "a": {"steps": [agent(id="first", memory=memory)], "output": {"literal": None}},
            "b": {"steps": [agent(id="second", memory=memory)], "output": {"literal": None}},
        },
    }

    found = diagnostics(workflow(parallel))

    assert ("WV-COMP-AGENT_MEMORY", "warning", "/spec/steps/0/branches/b/steps/0/memory/key") in found


def test_run_memory_in_a_concurrent_loop_warns():
    loop = {
        "id": "each",
        "kind": "forEach",
        "items": {"ref": "/input/orders"},
        "concurrency": 4,
        "body": {"steps": [agent(memory={"scope": "run", "key": "orders"})], "output": {"literal": None}},
    }

    assert ("WV-COMP-AGENT_MEMORY", "warning", "/spec/steps/0/body/steps/0/memory/key") in diagnostics(workflow(loop))


def test_run_memory_in_a_sequential_loop_is_fine():
    loop = {
        "id": "each",
        "kind": "forEach",
        "items": {"ref": "/input/orders"},
        "body": {"steps": [agent(memory={"scope": "run", "key": "orders"})], "output": {"literal": None}},
    }

    assert diagnostics(workflow(loop)) == []


def test_limits_that_can_never_be_reached_warn():
    step = agent(limits={"maxIterations": 10, "maxTotalTokens": 5000})

    assert ("WV-COMP-AGENT_LIMITS", "warning", "/spec/steps/0/limits/maxTotalTokens") in diagnostics(workflow(step))


def test_many_concurrent_agents_warn_about_run_state():
    loop = {
        "id": "each",
        "kind": "forEach",
        "items": {"ref": "/input/orders"},
        "concurrency": 40,
        "body": {"steps": [agent()], "output": {"literal": None}},
    }

    assert ("WV-COMP-AGENT_STATE", "warning", "/spec/steps/0/body/steps/0") in diagnostics(workflow(loop))


def test_an_agent_inside_a_transaction_is_refused():
    transaction = {"id": "all", "kind": "transaction", "steps": [agent()], "output": {"literal": None}}

    assert ("WV-COMP-TXN_AGENT", "error", "/spec/steps/0/steps/0") in errors(workflow(transaction))


def test_tools_resolve_through_one_registry_per_target():
    assert sorted(TOOL_RESOLVERS) == ["action", "human", "workflow"]
    assert all(resolver.target == target for target, resolver in TOOL_RESOLVERS.items())


def test_an_ask_a_person_tool_runs_without_review():
    ask = {
        "name": "ask_desk",
        "description": "Ask the order desk.",
        "human": {
            "questionSchema": {"type": "object", "properties": {"question": {"type": "string"}}},
            "formSchema": {"type": "object", "properties": {"answer": {"type": "string"}}},
            "assignment": "order-desk",
        },
    }
    step = agent(tools=[LOOKUP, ask])
    del step["review"]

    assert diagnostics(workflow(step)) == []


def test_a_person_tool_asks_with_an_object():
    ask = {
        "name": "ask_desk",
        "description": "Ask the order desk.",
        "human": {"questionSchema": {"type": "string"}, "formSchema": {"type": "object"}, "assignment": "order-desk"},
    }

    assert ("WV-COMP-AGENT_TOOL_TARGET", "error", "/spec/steps/0/tools/0/human/questionSchema") in errors(
        workflow(agent(tools=[ask]))
    )


def coalesced(count):
    """``count`` transforms that each read both fields of the one before through ``coalesce``.

    A read of the last reaches the first by twice as many paths as a read of the one before it.
    """
    steps = [made("transform", {"object": {"a": {"ref": "/input/message"}, "b": {"ref": "/input/region"}}})]
    steps[0]["id"] = "c0"
    for i in range(1, count):
        earlier = f"/steps/c{i - 1}/output"
        pick = {"op": {"name": "coalesce", "args": [{"ref": earlier + "/a/a"}, {"ref": earlier + "/b/b"}]}}
        steps.append({"id": f"c{i}", "kind": "transform", "value": {"object": {"a": pick, "b": pick}}})
    return steps


def read_of_coalesced(count, context=None):
    return workflow(*coalesced(count), agent(context=context or {"ref": f"/steps/c{count - 1}/output/a"}))


def test_a_value_reached_by_many_paths_keeps_the_work_of_its_check_small():
    def checked(count):
        """What the agent's context adds to the work of a compile when it reads the last of ``count`` steps."""
        found = []
        for context in ({"ref": f"/steps/c{count - 1}/output/a"}, {"literal": "x"}):
            with schemas.check_total(SchemaLimits(max_compile_cpu_seconds=10**6)):
                result = compile_source(read_of_coalesced(count, context), format="object", catalog=catalog())
                assert result.ok, [item.code for item in result.diagnostics]
                found.append(schemas._check_total.get().work)
        return found[0] - found[1]

    # The paths double with each step; the work grows with the steps alone.
    assert checked(10) > 0
    assert checked(20) < 8 * checked(10)


def test_a_value_reached_by_many_paths_keeps_the_memory_of_its_check_small():
    def peak(context):
        document = read_of_coalesced(16, context)
        compile_source(document, format="object", catalog=catalog())
        gc.collect()
        tracemalloc.start()
        try:
            assert compile_source(document, format="object", catalog=catalog()).ok
            return tracemalloc.get_traced_memory()[1]
        finally:
            tracemalloc.stop()

    assert peak({"ref": "/steps/c15/output/a"}) - peak({"literal": "x"}) < 5_000_000


def test_a_read_counts_each_segment_of_a_path_it_holds_in_the_work_of_the_compile():
    """What a check keeps grows with the length of its paths, so the compile's total bounds it."""

    def read(length):
        with schemas.check_total(SchemaLimits(max_compile_schema_work=1_000)):
            return secret_marks.MarkReader({}).marked(secret_marks.within(secret_marks.CLEAR, ("a",) * length))

    assert read(900) is False
    with pytest.raises(schemas.TotalLimit):
        read(1_100)


def read_fields(count, names, copied):
    """An agent's context reads the named fields of a step that computes ``count`` clear fields beside a marked
    ``key``: one by one, or whole through a step that copies them."""
    computed = {f"f{index}": {"ref": "/input/message"} for index in range(count)}
    source = {"id": "src", "kind": "transform", "value": {"object": {**computed, "key": concat_of_api_key()}}}
    fields = {"object": {name: {"ref": f"/steps/src/output/{name}"} for name in names}}
    if not copied:
        return workflow(source, agent(context=fields))
    copied_fields = {"id": "copy", "kind": "transform", "value": fields}
    return workflow(source, copied_fields, agent(context={"ref": "/steps/copy/output"}))


def clear_fields(count):
    return [f"f{index}" for index in range(count)]


COPIED = pytest.mark.parametrize("copied", [False, True], ids=["one by one", "through a copy"])


@COPIED
@pytest.mark.parametrize("count", [17, 272])
def test_a_text_may_read_many_clear_fields_of_a_value_that_holds_a_marked_one(copied, count):
    assert errors(read_fields(count, clear_fields(count), copied)) == []


@COPIED
@pytest.mark.parametrize("first", [True, False], ids=["read first", "read last"])
def test_the_marked_field_of_a_value_is_found_beside_many_clear_ones(copied, first):
    names = ["key", *clear_fields(17)] if first else [*clear_fields(17), "key"]
    found = errors(read_fields(17, names, copied))
    assert (SECRET_CONTEXT, "error", f"/spec/steps/{2 if copied else 1}/context") in found


@COPIED
def test_a_value_read_at_more_fields_than_a_check_follows_is_read_whole(copied):
    # The check follows 16 paths into one value and 256 more by their first segment, then reads the value whole,
    # which holds the marked field.
    found = errors(read_fields(273, clear_fields(273), copied))
    assert (SECRET_CONTEXT, "error", f"/spec/steps/{2 if copied else 1}/context") in found


# Schemas a read follows into: properties, items, combinators, references and dynamic references.
NAMES = st.sampled_from(["a", "b", "0", "1"])
SCHEMAS = st.recursive(
    st.sampled_from([{}, {"type": "string"}, {"x-secret": True}, {"$ref": "#/$defs/d"}, {"$dynamicRef": "#d"}]),
    lambda inner: st.one_of(
        st.dictionaries(NAMES, inner, max_size=3).map(lambda fields: {"properties": fields}),
        inner.map(lambda item: {"items": item}),
        inner.map(lambda item: {"additionalProperties": item}),
        st.lists(inner, min_size=1, max_size=2).map(lambda items: {"prefixItems": items}),
        st.lists(inner, min_size=1, max_size=2).map(lambda branches: {"anyOf": branches}),
    ),
    max_leaves=8,
)


@settings(max_examples=400, deadline=None)
@given(SCHEMAS, SCHEMAS, st.lists(NAMES, max_size=4))
# A dynamic reference in a schema read whole may resolve to a marked value deep in its document.
@example(
    {"additionalProperties": {"$dynamicRef": "#d"}},
    {"additionalProperties": {"additionalProperties": {"additionalProperties": {"prefixItems": [{"x-secret": True}]}}}},
    ["a", "a"],
)
def test_a_read_at_a_path_finds_nothing_a_read_of_any_part_of_the_path_misses(schema, defined, path):
    """A check reads a value reached by many paths whole, which finds what a read at any of those paths finds."""
    document = {**schema, "$defs": {"d": defined}}
    reader = secret_marks.MarkReader({})
    if reader.marked(secret_marks.Schema(document), tuple(path)):
        assert all(reader.marked(secret_marks.Schema(document), tuple(path[:end])) for end in range(len(path)))


def concat_of_api_key():
    return OPERATORS["concat"]({"ref": "/input/apiKey"})


def each(items, steps=(), output=None, **changes):
    body = {"steps": list(steps), "output": output or {"literal": None}}
    return {"id": "each", "kind": "forEach", "items": items, "maxItems": 2, "concurrency": 1, "collect": "all"} | {
        "body": body,
        **changes,
    }


def test_a_decisions_marked_case_keeps_its_mark_beside_a_clear_default():
    route = {
        "id": "route",
        "kind": "switch",
        "cases": [{"when": {"literal": True}, "steps": [], "output": concat_of_api_key()}],
        "default": {"steps": [], "output": {"literal": "none"}},
    }
    found = errors(workflow(route, agent(context={"ref": "/steps/route/output"})))
    assert (SECRET_CONTEXT, "error", "/spec/steps/1/context") in found


def test_a_field_of_a_loops_item_is_read_by_its_index_in_what_the_loop_collects():
    def read(field):
        output = {"object": {"k": concat_of_api_key(), "n": {"ref": "/input/message"}}}
        loop = each({"ref": "/input/orders"}, output=output)
        return errors(workflow(loop, agent(context={"ref": f"/steps/each/output/0/{field}"})))

    assert (SECRET_CONTEXT, "error", "/spec/steps/1/context") in read("k")
    assert read("n") == []


def test_a_loops_item_from_a_list_it_makes_keeps_the_mark_of_every_element():
    loop = each({"array": [concat_of_api_key()]}, [agent(context={"ref": "/item"})])
    assert (SECRET_CONTEXT, "error", "/spec/steps/0/body/steps/0/context") in errors(workflow(loop))


def test_an_outer_loops_item_read_through_loops_keeps_its_mark():
    inner = each({"ref": "/input/orders"}, [agent(context={"ref": "/loops/out/item"})], id="in")
    outer = each({"array": [concat_of_api_key()]}, [inner], id="out")
    found = errors(workflow(outer))
    assert (SECRET_CONTEXT, "error", "/spec/steps/0/body/steps/0/body/steps/0/context") in found


@pytest.mark.parametrize("segment", ["²", "01"])
def test_a_segment_that_isnt_an_index_reads_no_element_of_a_list(segment):
    # A run reads no element of a list at such a segment, so neither does the check, and it never fails on one.
    clear, marked = {"type": "string"}, {"type": "string", "x-secret": True}
    elements = {"type": "array", "prefixItems": [clear, marked], "items": False}
    document = with_input(workflow(agent(context={"ref": f"/input/t/{segment}"})), t=elements)
    assert SECRET_CONTEXT not in {code for code, _, _ in errors(document)}
    document = with_input(workflow(agent(context={"ref": "/input/t/1"})), t=elements)
    assert SECRET_CONTEXT in {code for code, _, _ in errors(document)}
