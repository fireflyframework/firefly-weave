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

"""Pinned outputs and saved model turns of AI agent steps are checked against the step's own contracts."""

import json

import pytest
from test_agent_workflows import LOOKUP, agent, catalog, order_action, workflow

from firefly_weave.compiler.test_data import check_test_data
from firefly_weave.contracts.studio_documents import StudioTestData

SCHEMA = "WV-STUDIO-TESTDATA-SCHEMA"
PIN = {
    "source": "manual",
    "pinnedAt": "2026-10-20T10:00:00Z",
    "configHash": "fnv1a64:0000000000000001",
    "contractHash": "fnv1a64:0000000000000002",
    "upstreamHash": "fnv1a64:0000000000000003",
}
OUTPUT = {
    "result": "Order A-17 has shipped.",
    "usage": {"requests": 2, "inputTokens": 300, "outputTokens": 40, "toolCalls": 1},
    "turns": 2,
    "stopReason": "final",
    "provider": "openai-chat",
    "model": "qwen3:4b",
}
PROFILE = {
    "provider": "openai-chat",
    "model": "qwen3:4b",
    "options": {"max_tokens": 1024},
    "outputSchema": {"type": "string", "minLength": 1},
}
LOOKUP_CALL = {"name": "lookup_order", "arguments": {"id": "A-17"}}


def data(**fields):
    document = {"schemaVersion": 1, "kind": "weave.studio/testData", "updatedAt": "2026-10-20T10:00:00Z", **fields}
    return StudioTestData.model_validate_json(json.dumps(document), by_alias=True, by_name=False)


def check(**fields):
    return dict(check_test_data(workflow(profile=PROFILE), data(**fields), catalog()))


def test_a_pinned_agent_output_is_checked_against_the_agents_output_schema():
    missing_turns = {key: value for key, value in OUTPUT.items() if key != "turns"}

    assert check(pins={"support": {**PIN, "output": OUTPUT}}) == {"/pins/support": None}
    assert check(pins={"support": {**PIN, "output": missing_turns}}) == {"/pins/support": SCHEMA}
    assert check(pins={"support": {**PIN, "output": {**OUTPUT, "model": "other"}}}) == {"/pins/support": SCHEMA}


def test_saved_turns_that_fit_the_step_are_kept():
    turns = {"turns": [{"toolCalls": [LOOKUP_CALL]}, {"final": "Order A-17 has shipped."}]}

    assert check(aiTurns={"support": turns}) == {"/aiTurns/support": None}


def test_saved_turns_name_only_the_steps_tools():
    turns = {"turns": [{"toolCalls": [{"name": "delete_everything", "arguments": {}}]}]}

    assert check(aiTurns={"support": turns}) == {"/aiTurns/support": SCHEMA}


def test_saved_tool_arguments_must_fit_the_tool():
    without_id = {"turns": [{"toolCalls": [{"name": "lookup_order", "arguments": {}}]}]}
    fixed_field = {"turns": [{"toolCalls": [{"name": "lookup_order", "arguments": {"id": "A-17", "region": "eu"}}]}]}

    assert check(aiTurns={"support": without_id}) == {"/aiTurns/support": SCHEMA}
    # The model never sees a fixed field, so a saved call can't set one.
    assert check(aiTurns={"support": fixed_field}) == {"/aiTurns/support": SCHEMA}


def test_a_saved_final_must_fit_the_result_fields():
    assert check(aiTurns={"support": {"turns": [{"final": ""}]}}) == {"/aiTurns/support": SCHEMA}


def test_saved_turns_of_an_agent_in_a_loop_are_checked_by_its_step():
    loop = {
        "id": "each",
        "kind": "forEach",
        "items": {"ref": "/input/orders"},
        "body": {"steps": [workflow()["spec"]["steps"][0]], "output": {"literal": None}},
    }
    turns = {"turns": [{"toolCalls": [{"name": "delete_everything", "arguments": {}}]}]}

    found = dict(check_test_data(workflow(loop, profile=PROFILE), data(aiTurns={"support[2]": turns}), catalog()))

    assert found == {"/aiTurns/support[2]": SCHEMA}


def test_an_ai_tasks_saved_turns_keep_todays_checks():
    step = {
        "id": "summarize",
        "kind": "llm",
        "uses": "weave-agentic-generate@1.0.0",
        "profile": "support",
        "prompt": {"literal": "Summarize"},
        "context": {"literal": {}},
        "connection": "ai",
    }

    found = dict(check_test_data(workflow(step), data(aiTurns={"summarize": {"turns": []}}), catalog()))

    assert found == {"/aiTurns/summarize": "WV-STUDIO-TESTDATA-UNRESOLVED"}


def test_saved_turns_of_an_agent_with_a_nameless_draft_tool_are_unresolved():
    # Studio checks drafts, and a tool being written may not have its name yet.
    nameless = {key: value for key, value in LOOKUP.items() if key != "name"}
    draft = workflow(agent(tools=[nameless]), profile=PROFILE)
    turns = {"turns": [{"toolCalls": [LOOKUP_CALL]}, {"final": "Order A-17 has shipped."}]}

    found = dict(check_test_data(draft, data(aiTurns={"support": turns}), catalog()))

    assert found == {"/aiTurns/support": "WV-STUDIO-TESTDATA-UNRESOLVED"}


ID = {"type": "string", "pattern": "^A-[0-9]+$"}


def turns_check(input_schema, field):
    action = order_action("orders-defs", "get", input_schema=input_schema)
    tool = {"name": "lookup_order", "description": "Look up.", "action": "orders-defs@1.0.0", "connection": "orders"}
    document = workflow(agent(tools=[tool]), profile=PROFILE)

    def saved(value):
        call = {"name": "lookup_order", "arguments": {field: value}}
        turns = {"turns": [{"toolCalls": [call]}, {"final": "done"}]}
        return dict(check_test_data(document, data(aiTurns={"support": turns}), catalog(action)))["/aiTurns/support"]

    return saved


@pytest.mark.parametrize("field", ["id", "default"], ids=["field", "field-named-default"])
def test_saved_tool_arguments_follow_the_tools_local_references(field):
    # The tool's schema moves inside the turns schema, so its local references must move with it, even under a
    # property whose name is also a keyword.
    saved = turns_check(
        {"type": "object", "$defs": {"Id": ID}, "properties": {field: {"$ref": "#/$defs/Id"}}, "required": [field]},
        field,
    )

    assert saved("A-17") is None
    assert saved("B") == SCHEMA


# A tool's result is pinned under its call's key (`support#1.1`), so it is checked against what the agent's tools
# return, never against the agent's own output.
SECRET = "WV-SCHEMA-SECRET_VALUE"
UNCLASSIFIED = "WV-SCHEMA-CLASSIFICATION"
UNRESOLVED = "WV-STUDIO-TESTDATA-UNRESOLVED"
TOKEN_ACTION = order_action("orders-token", "refund")
TOKEN_ACTION["spec"]["outputSchema"] = {
    "type": "object",
    "properties": {"status": {"type": "string"}, "token": {"type": "string", "x-secret": True}},
}
REFUND = {
    "name": "refund_order",
    "description": "Refund an order.",
    "action": "orders-token@1.0.0",
    "connection": "orders",
    "fixed": {"object": {"region": {"literal": "eu"}}},
}
ASK = {
    "name": "ask_lead",
    "description": "Ask a lead.",
    "human": {
        "assignment": "leads",
        "questionSchema": {"type": "object", "properties": {"question": {"type": "string"}}},
        "formSchema": {
            "type": "object",
            "properties": {"answer": {"type": "string"}, "pin": {"type": "string", "writeOnly": True}},
            "required": ["answer"],
            "additionalProperties": False,
        },
    },
}


def call_pin(value, *, tools=(LOOKUP, REFUND), key="support#1.1"):
    document = workflow(agent(tools=list(tools)), profile=PROFILE)
    found = dict(check_test_data(document, data(pins={key: {**PIN, "output": value}}), catalog(TOKEN_ACTION)))
    return found[f"/pins/{key}"]


def test_a_call_pin_that_fits_one_of_the_agents_tools_is_kept():
    assert call_pin({"status": "shipped"}) is None
    assert call_pin({"status": "shipped"}, key="support[3]#2.4") is None


def test_a_call_pin_marked_secret_by_any_tools_output_is_refused():
    # The value fits the lookup's open output too: a secret for any tool is a secret.
    assert call_pin({"status": "ok", "token": "tok-live-7"}) == SECRET


def test_a_call_pin_that_fits_none_of_the_agents_tools_is_out_of_date():
    assert call_pin({"status": 7}) == SCHEMA
    # The agent's own output is not a tool's result.
    assert call_pin(OUTPUT, tools=[ASK]) == SCHEMA


def test_a_call_pin_of_an_agent_with_a_tool_that_cant_be_read_is_unresolved():
    missing = {**LOOKUP, "name": "lookup_gone", "action": "orders-gone@1.0.0"}

    assert call_pin({"status": "shipped"}, tools=[LOOKUP, missing]) == UNRESOLVED


def test_a_call_pin_of_a_person_tool_is_checked_against_its_answer_form():
    assert call_pin({"answer": "Yes, refund it."}, tools=[ASK]) is None
    assert call_pin({"answer": "Yes", "pin": "4711"}, tools=[ASK]) == SECRET
    assert call_pin({"reply": "Yes"}, tools=[ASK]) == SCHEMA


def test_turn_and_review_keys_of_an_agent_keep_the_agents_output():
    assert call_pin(OUTPUT, key="support#1") is None


CALL_CORPUS = [
    {"status": "shipped"},
    {"status": "ok", "token": "tok-live-7"},
    {"token": "tok-live-8"},
    {"status": 7},
    {"answer": "Yes"},
    {"answer": "Yes", "pin": "4711"},
    {"pin": 4711},
    "plain text",
    None,
]


@pytest.mark.parametrize("value", CALL_CORPUS)
def test_a_simulation_and_a_save_refuse_the_same_call_results_as_secret(value):
    from firefly_weave.studio.local_contracts import SimulationRequest
    from firefly_weave.studio.simulation import classify_test_data

    document = workflow(agent(tools=[LOOKUP, REFUND, ASK]), profile=PROFILE)
    snapshot = catalog(TOKEN_ACTION)
    body = {
        "source": json.dumps(document),
        "format": "json",
        "catalog": "none",
        "now": "2026-11-30T09:00:00Z",
        "mocks": {"node:support#1.1": value},
    }
    request = SimulationRequest.model_validate_json(json.dumps(body))

    simulated, _ = classify_test_data(document, request, snapshot)
    saved = dict(check_test_data(document, data(pins={"support#1.1": {**PIN, "output": value}}), snapshot))

    assert (simulated == ["/mocks/node:support#1.1"]) == (saved["/pins/support#1.1"] == SECRET)
