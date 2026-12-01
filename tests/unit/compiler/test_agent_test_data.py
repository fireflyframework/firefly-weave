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
from test_agent_workflows import CANCEL, LOOKUP, agent, catalog, order_action, workflow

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
    # No schema classifies the arguments of a call to a tool the agent doesn't have, so the entry is refused.
    turns = {"turns": [{"toolCalls": [{"name": "delete_everything", "arguments": {}}]}]}

    assert check(aiTurns={"support": turns}) == {"/aiTurns/support": "WV-SCHEMA-CLASSIFICATION"}


def test_saved_tool_arguments_must_fit_the_tool():
    without_id = {"turns": [{"toolCalls": [{"name": "lookup_order", "arguments": {}}]}]}
    fixed_field = {"turns": [{"toolCalls": [{"name": "lookup_order", "arguments": {"id": "A-17", "region": "eu"}}]}]}

    assert check(aiTurns={"support": without_id}) == {"/aiTurns/support": SCHEMA}
    # The model never sees a fixed field, so a saved call can't set one, and no schema classifies its value.
    assert check(aiTurns={"support": fixed_field}) == {"/aiTurns/support": "WV-SCHEMA-CLASSIFICATION"}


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

    assert found == {"/aiTurns/support[2]": "WV-SCHEMA-CLASSIFICATION"}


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
    # A turn's key is the agent itself, not one of its calls.
    assert call_pin(OUTPUT, key="support#1") is None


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


def test_a_call_pin_of_an_agent_without_tools_is_refused_since_nothing_classifies_it():
    assert call_pin({"status": "shipped"}, tools=[]) == UNCLASSIFIED


def test_a_call_pin_of_a_person_tool_is_checked_against_its_answer_form():
    assert call_pin({"answer": "Yes, refund it."}, tools=[ASK]) is None
    assert call_pin({"answer": "Yes", "pin": "4711"}, tools=[ASK]) == SECRET
    assert call_pin({"reply": "Yes"}, tools=[ASK]) == SCHEMA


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
    # Too deep to classify, with nothing secret in it.
    {"status": "ok", "pad": json.loads("[" * 40 + "]" * 40)},
]


def simulated(document, snapshot, **request):
    from firefly_weave.studio.local_contracts import SimulationRequest
    from firefly_weave.studio.simulation import classify_test_data

    body = {"source": json.dumps(document), "format": "json", "catalog": "none", "now": "2026-11-30T09:00:00Z"}
    secret, unclassified = classify_test_data(
        document, SimulationRequest.model_validate_json(json.dumps({**body, **request})), snapshot
    )
    return bool(secret), bool(unclassified)


def test_a_simulation_and_a_save_refuse_the_same_call_results_as_secret():
    document = workflow(agent(tools=[LOOKUP, REFUND, ASK]), profile=PROFILE)
    snapshot = catalog(TOKEN_ACTION)

    def verdicts(value):
        refused = simulated(document, snapshot, mocks={"node:support#1.1": value})
        saved = dict(check_test_data(document, data(pins={"support#1.1": {**PIN, "output": value}}), snapshot))
        code = saved["/pins/support#1.1"]
        return refused, (code == SECRET, code in (UNCLASSIFIED, UNRESOLVED))

    found = [verdicts(value) for value in CALL_CORPUS]

    assert [refused for refused, _ in found] == [saved for _, saved in found]
    assert [secret for _, (secret, _) in found].count(True) == 4


# Saved turns are closed: what no schema classifies (a turn's text, an argument the tool doesn't have) is refused, and
# the remembered messages are checked too: a person's message is text, the agent's answer fits its result fields.
RESULT_PROFILE = {
    **PROFILE,
    "outputSchema": {
        "type": "object",
        "properties": {"answer": {"type": "string"}, "code": {"type": "string", "x-secret": True}},
        "required": ["answer"],
        "additionalProperties": False,
    },
}
CLEAN_SEED = [
    {"role": "user", "content": "Where is order A-17?"},
    {"role": "assistant", "content": {"answer": "It shipped on Monday."}},
]


def saved_turns(*turns, memory=None):
    entry = {"turns": list(turns), **({"memory": memory} if memory is not None else {})}
    document = workflow(agent(), profile=RESULT_PROFILE)
    return dict(check_test_data(document, data(aiTurns={"support": entry}), catalog()))["/aiTurns/support"]


def test_a_turns_text_is_refused_because_no_schema_classifies_it():
    with_text = {"toolCalls": [LOOKUP_CALL], "text": "planted-canary"}

    assert saved_turns(with_text, {"final": {"answer": "Shipped."}}) == UNCLASSIFIED
    assert saved_turns({"final": {"answer": "Shipped."}, "text": "planted canary"}) == UNCLASSIFIED


def test_an_argument_the_tool_doesnt_have_is_refused():
    call = {"name": "lookup_order", "arguments": {"id": "A-17", "apiKey": "planted-canary"}}

    assert saved_turns({"toolCalls": [call]}, {"final": {"answer": "Shipped."}}) == UNCLASSIFIED


def test_a_seed_answer_marked_secret_by_the_result_fields_is_refused():
    seed = [*CLEAN_SEED, {"role": "assistant", "content": {"answer": "Here", "code": "4711"}}]

    assert saved_turns({"final": {"answer": "Shipped."}}, memory=seed) == SECRET
    # The same entry with a clean seed is kept.
    assert saved_turns({"toolCalls": [LOOKUP_CALL]}, {"final": {"answer": "Shipped."}}, memory=CLEAN_SEED) is None


def test_a_secret_wins_over_what_no_schema_classifies():
    seed = [{"role": "assistant", "content": {"answer": "Here", "code": "4711"}}]

    assert saved_turns({"final": {"answer": "Shipped."}, "text": "x"}, memory=seed) == SECRET


def test_an_agents_answer_that_breaks_the_result_fields_is_out_of_date():
    assert saved_turns({"final": {"answer": "Shipped."}}, memory=[{"role": "assistant", "content": "Hi"}]) == SCHEMA


def test_a_persons_message_or_tool_calls_that_no_schema_reads_are_refused():
    # A person's message is text, and a turn's calls are a list: anything else holds values no schema classifies.
    assert (
        saved_turns({"final": {"answer": "Shipped."}}, memory=[{"role": "user", "content": {"q": 1}}]) == UNCLASSIFIED
    )
    assert saved_turns({"toolCalls": {"note": "planted-canary"}}, {"final": {"answer": "Shipped."}}) == UNCLASSIFIED


def test_a_call_pin_follows_the_local_references_of_each_tools_output():
    action = order_action("orders-ref", "get")
    action["spec"]["outputSchema"] = {
        "$defs": {"Token": {"type": "string", "x-secret": True}, "Status": {"type": "string"}},
        "type": "object",
        "properties": {"status": {"$ref": "#/$defs/Status"}, "token": {"$ref": "#/$defs/Token"}},
        "additionalProperties": False,
    }
    tool = {**LOOKUP, "name": "lookup_ref", "action": "orders-ref@1.0.0"}
    document = workflow(agent(tools=[ASK, tool]), profile=PROFILE)

    def pinned(value):
        found = check_test_data(document, data(pins={"support#1.1": {**PIN, "output": value}}), catalog(action))
        return dict(found)["/pins/support#1.1"]

    assert pinned({"status": "shipped"}) is None
    assert pinned({"status": 7}) == SCHEMA
    assert pinned({"token": "planted-canary"}) == SECRET


def output_tool(name, output_schema):
    action = order_action(f"orders-{name}", "get")
    action["spec"]["outputSchema"] = output_schema
    return action, {**LOOKUP, "name": f"lookup_{name}", "action": f"orders-{name}@1.0.0"}


def test_a_call_pin_is_checked_by_a_tool_whose_output_names_itself():
    # A root $id is allowed in an output schema; inside one combined schema it would no longer be at a root.
    action, tool = output_tool("named", {"$id": "OrderResult", **TOKEN_ACTION["spec"]["outputSchema"]})
    document = workflow(agent(tools=[tool, REFUND]), profile=PROFILE)

    def pinned(value):
        found = check_test_data(
            document, data(pins={"support#1.1": {**PIN, "output": value}}), catalog(action, TOKEN_ACTION)
        )
        return dict(found)["/pins/support#1.1"]

    assert pinned({"status": "shipped"}) is None
    assert pinned({"status": "ok", "token": "tok-live-9"}) == SECRET
    assert pinned({"status": 7}) == SCHEMA


def test_a_call_pin_is_checked_by_tools_that_are_large_only_together():
    # Each output is under the schema size limit; all of them together are over it.
    wide = {"type": "object", "properties": {f"f{index}": {"type": "string"} for index in range(2600)}}
    first, one = output_tool("wide-a", wide)
    second, two = output_tool("wide-b", wide)
    document = workflow(agent(tools=[one, two, REFUND]), profile=PROFILE)

    def pinned(value):
        found = check_test_data(
            document, data(pins={"support#1.1": {**PIN, "output": value}}), catalog(first, second, TOKEN_ACTION)
        )
        return dict(found)["/pins/support#1.1"]

    assert pinned({"f1": "x"}) is None
    assert pinned({"status": "ok", "token": "tok-live-9"}) == SECRET


# A tool's input or the result fields may name a bundle schema; what they don't have stays unclassified there too.
ORDER_SCHEMA = {
    "$defs": {"Meta": {"type": "object", "properties": {"note": {"type": "string"}}, "additionalProperties": False}},
    "type": "object",
    "properties": {"id": {"type": "string"}, "meta": {"$ref": "#/$defs/Meta"}},
    "required": ["id"],
    "additionalProperties": False,
}
ANSWER_SCHEMA = {
    "type": "object",
    "properties": {"answer": {"type": "string"}},
    "required": ["answer"],
    "additionalProperties": False,
}
BUNDLE = {"order.schema.json": ORDER_SCHEMA, "answer.schema.json": ANSWER_SCHEMA}


def named_turns(*turns, memory=None):
    action = order_action("orders-named", "get", input_schema={"$ref": "order.schema.json"})
    tool = {"name": "lookup_order", "description": "Look up.", "action": "orders-named@1.0.0", "connection": "orders"}
    document = workflow(agent(tools=[tool]), profile={**PROFILE, "outputSchema": {"$ref": "answer.schema.json"}})
    entry = {"turns": list(turns), **({"memory": memory} if memory is not None else {})}
    found = check_test_data(document, data(aiTurns={"support": entry}), catalog(action, schema_bundle=BUNDLE))
    return dict(found)["/aiTurns/support"]


def test_saved_turns_behind_named_references_are_kept_when_every_part_is_declared():
    call = {"name": "lookup_order", "arguments": {"id": "A-17", "meta": {"note": "rush"}}}
    seed = [{"role": "assistant", "content": {"answer": "It shipped."}}]

    assert named_turns({"toolCalls": [call]}, {"final": {"answer": "Shipped."}}, memory=seed) is None


def test_an_argument_the_tool_doesnt_have_behind_a_named_reference_is_refused():
    planted = {"name": "lookup_order", "arguments": {"id": "A-17", "apiKey": "planted-canary"}}
    nested = {"name": "lookup_order", "arguments": {"id": "A-17", "meta": {"note": "x", "apiKey": "planted-canary"}}}

    assert named_turns({"toolCalls": [planted]}, {"final": {"answer": "Shipped."}}) == UNCLASSIFIED
    assert named_turns({"toolCalls": [nested]}, {"final": {"answer": "Shipped."}}) == UNCLASSIFIED
    # A reference that names nothing classifies nothing.
    missing = order_action("orders-missing", "get", input_schema={"$ref": "gone.schema.json"})
    tool = {"name": "lookup_order", "description": "Look up.", "action": "orders-missing@1.0.0", "connection": "orders"}
    entry = {"turns": [{"toolCalls": [planted]}]}
    document = workflow(agent(tools=[tool]), profile=PROFILE)
    found = dict(check_test_data(document, data(aiTurns={"support": entry}), catalog(missing, schema_bundle=BUNDLE)))
    assert found["/aiTurns/support"] == UNCLASSIFIED


def test_a_final_or_remembered_answer_the_named_result_fields_dont_have_is_refused():
    extra = {"answer": "Shipped.", "apiKey": "planted-canary"}

    assert named_turns({"final": extra}) == UNCLASSIFIED
    assert (
        named_turns({"final": {"answer": "Shipped."}}, memory=[{"role": "assistant", "content": extra}]) == UNCLASSIFIED
    )


TURNS_CORPUS = [
    {"turns": [{"toolCalls": [LOOKUP_CALL]}, {"final": {"answer": "Shipped."}}], "memory": CLEAN_SEED},
    # A remembered answer with a field the result fields mark secret.
    {
        "turns": [{"final": {"answer": "Shipped."}}],
        "memory": [{"role": "assistant", "content": {"answer": "Here", "code": "4711"}}],
    },
    # A turn's text, which no schema classifies.
    {"turns": [{"final": {"answer": "Shipped."}, "text": "planted-canary"}]},
    # An argument the tool doesn't have.
    {"turns": [{"toolCalls": [{"name": "lookup_order", "arguments": {"id": "A-17", "apiKey": "planted-canary"}}]}]},
]


def test_a_simulation_and_a_save_refuse_the_same_saved_turns():
    document = workflow(agent(), profile=RESULT_PROFILE)
    snapshot = catalog()

    def verdicts(entry):
        refused = simulated(document, snapshot, scripts={"aiTurns": {"support": entry}})
        code = dict(check_test_data(document, data(aiTurns={"support": entry}), snapshot))["/aiTurns/support"]
        return refused, (code == SECRET, code in (UNCLASSIFIED, UNRESOLVED))

    found = [verdicts(entry) for entry in TURNS_CORPUS]

    assert [refused for refused, _ in found] == [saved for _, saved in found]
    assert [saved for _, saved in found] == [(False, False), (True, False), (False, True), (False, True)]


@pytest.mark.parametrize(
    "unreadable",
    [{"$ref": "missing.schema.json"}, {"type": "string", "pattern": "(?<=x)y"}],
    ids=["unresolvable-reference", "unsupported-pattern"],
)
def test_a_call_result_is_refused_when_a_tool_that_marks_it_secret_cant_be_read(unreadable):
    from firefly_weave.compiler.test_data import call_verdict

    # The value fits the first tool; the second marks its token secret, but its schema can't be read as a whole.
    fits = {"type": "object", "properties": {"status": {"type": "string"}, "token": {"type": "string"}}}
    marks = {"type": "object", "properties": {"token": {"type": "string", "x-secret": True}, "other": unreadable}}

    assert call_verdict([[fits], [marks]], {"status": "ok", "token": "tok-live-7"}, {}) == UNCLASSIFIED


def refusal(document, snapshot, **request):
    from firefly_weave.studio.local_contracts import SimulationRequest
    from firefly_weave.studio.simulation import SimulationRefused, refuse_test_data

    body = {"source": json.dumps(document), "format": "json", "catalog": "none", "now": "2026-11-30T09:00:00Z"}
    with pytest.raises(SimulationRefused) as refused:
        refuse_test_data(document, SimulationRequest.model_validate_json(json.dumps({**body, **request})), snapshot)
    return refused.value


def test_a_simulation_names_the_tool_saved_turns_call_that_the_agent_doesnt_have():
    document = workflow(agent(), profile=RESULT_PROFILE)
    turns = {"turns": [{"toolCalls": [{"name": "delete_everything", "arguments": {}}]}]}

    refused = refusal(document, catalog(), scripts={"aiTurns": {"support": turns}})

    assert (refused.status, refused.code, refused.paths) == (
        422,
        "WV-SCHEMA-CLASSIFICATION",
        ["/scripts/aiTurns/support"],
    )
    assert refused.message == "The saved turns of support call delete_everything, a tool the agent doesn't have"


def test_a_simulation_shows_the_format_characters_of_a_saved_turns_tool_name():
    document = workflow(agent(tools=[LOOKUP, CANCEL]), profile=RESULT_PROFILE)
    turns = {"turns": [{"toolCalls": [{"name": "cancel​_order", "arguments": {}}]}]}

    refused = refusal(document, catalog(), scripts={"aiTurns": {"support": turns}})

    assert refused.message == "The saved turns of support call cancel\\u200b_order, a tool the agent doesn't have"


def test_a_simulation_says_saved_turns_hold_what_the_agents_schemas_cant_check():
    document = workflow(agent(), profile=RESULT_PROFILE)
    turns = {"turns": [{"final": {"answer": "Shipped."}, "text": "planted-canary"}]}

    refused = refusal(document, catalog(), scripts={"aiTurns": {"support": turns}})

    assert (refused.code, refused.paths) == ("WV-SCHEMA-CLASSIFICATION", ["/scripts/aiTurns/support"])
    assert refused.message == "The saved turns of support hold calls or messages this agent's schemas can't check"


@pytest.mark.parametrize("calls", [None, 5], ids=["null", "number"])
def test_a_simulation_refuses_saved_turns_whose_calls_arent_a_list(calls):
    document = workflow(agent(), profile=RESULT_PROFILE)
    turns = {"turns": [{"toolCalls": calls}]}

    refused = refusal(document, catalog(), scripts={"aiTurns": {"support": turns}})

    assert (refused.code, refused.paths) == ("WV-SCHEMA-CLASSIFICATION", ["/scripts/aiTurns/support"])
    assert refused.message == "The saved turns of support hold calls or messages this agent's schemas can't check"
