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

"""Check every entry of a workflow's test data against the schema it belongs to.

Test data follows the platform's rule for values: a present value at a location a schema marks ``x-secret`` or
``writeOnly`` is refused, and so is a value that can't be classified. Each entry is checked against its own schema:
the workflow input against ``spec.inputSchema``, a pinned output against the step's output schema (an action's, an AI
task profile's, a called workflow's), a signal payload against ``payloadSchema``, a person's answer against the task's
``formSchema``, and a called workflow's mocks against the steps of that version. The Studio host answers with every
entry's result; the platform's studio documents refuse secrets and entries it can't classify.
"""

import copy
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from typing import Any, Literal, cast

from firefly_weave.compiler.agent_tools import call_tools, model_parameters, offline_input_schema
from firefly_weave.compiler.agents import agent_output_schema
from firefly_weave.compiler.catalog import CatalogSnapshot
from firefly_weave.compiler.llm import llm_output_schema
from firefly_weave.compiler.platform_catalog import platform_schema_bundle
from firefly_weave.compiler.schema_profile import schema_children
from firefly_weave.compiler.schemas import _Failure, _resolve, validate_payload
from firefly_weave.contracts.instance_keys import InvalidInstanceKey, node_of
from firefly_weave.contracts.studio_documents import StudioTestData
from firefly_weave.contracts.transactions import split_phase
from firefly_weave.contracts.values import JsonObject, JsonValue
from firefly_weave.operations.redaction import classify

type CheckCode = Literal[
    "WV-SCHEMA-SECRET_VALUE", "WV-SCHEMA-CLASSIFICATION", "WV-STUDIO-TESTDATA-SCHEMA", "WV-STUDIO-TESTDATA-UNRESOLVED"
]
SECRET: CheckCode = "WV-SCHEMA-SECRET_VALUE"
UNCLASSIFIED: CheckCode = "WV-SCHEMA-CLASSIFICATION"
SCHEMA: CheckCode = "WV-STUDIO-TESTDATA-SCHEMA"
UNRESOLVED: CheckCode = "WV-STUDIO-TESTDATA-UNRESOLVED"


@dataclass(frozen=True)
class ToolResults:
    """What one call of an AI agent may return: each of the agent's tools, with every schema a live run checks that
    tool's result with. A call's saved turns decide which tool it runs, so its value is checked against all of them."""

    tools: tuple[tuple[JsonObject, ...], ...]


# A schema the entry is checked against, the tools a call's result is checked against, or the code that says why there
# is none. An AI agent's saved turns are checked against ``AgentTurns``.
type Target = JsonObject | ToolResults | AgentTurns | CheckCode

_NOTHING: JsonObject = {"type": "null"}
# The phases a step inside a transaction may be undone or confirmed with (`hold#confirm`, `add#undo`). Each runs an
# operation of its own, so its output is never checked against the schema of the step it belongs to (``pin_target``).
_PHASES = frozenset({"confirm", "cancel", "undo"})


def _phase(key: str) -> bool:
    """Whether a key names an undo or confirm phase: its activation part ends with a phase name."""
    activation = key.partition("#")[2].partition("~")[0]
    return bool(activation) and activation.rsplit(".", 1)[-1] in _PHASES


def _escape(segment: str) -> str:
    return segment.replace("~", "~0").replace("/", "~1")


def _steps(steps: object) -> Iterator[JsonObject]:
    """Every step in a step list, nested ones included (the containers the language declares)."""
    if not isinstance(steps, list):
        return
    for step in steps:
        if not isinstance(step, dict):
            continue
        yield step
        kind = step.get("kind")
        branches: list[object] = []
        if kind == "switch":
            branches = [*cast(list[object], step.get("cases") or []), step.get("default")]
        elif kind == "parallel":
            branches = list(cast(dict[str, object], step.get("branches") or {}).values())
        elif kind == "forEach":
            branches = [step.get("body")]
        elif kind == "transaction":
            branches = [step]
        # A step's error path holds steps of its own, whatever the step's kind.
        branches.append(step.get("errorPath"))
        for branch in branches:
            if isinstance(branch, dict):
                yield from _steps(branch.get("steps"))


def step_at(workflow: JsonObject, key: str) -> JsonObject | None:
    """The step an instance key (`check`, `send[2]`) names, anywhere in the workflow, or None."""
    try:
        identifier = node_of(key)
    except InvalidInstanceKey:
        return None
    spec = workflow.get("spec")
    steps = spec.get("steps") if isinstance(spec, dict) else None
    return next((step for step in _steps(steps) if step.get("id") == identifier), None)


def _document(catalog: CatalogSnapshot, kind: Literal["Action", "Workflow"], reference: object) -> JsonObject | None:
    resource = catalog.resources.get((kind, reference)) if isinstance(reference, str) else None
    return resource.definition.value if resource is not None else None


def _spec(document: JsonObject | None) -> JsonObject:
    spec = document.get("spec") if document is not None else None
    return spec if isinstance(spec, dict) else {}


def output_target(workflow: JsonObject, step: JsonObject | None, catalog: CatalogSnapshot) -> Target:
    """The schema a pinned output or a mock of this step is checked against."""
    if step is None:
        return UNRESOLVED
    kind = step.get("kind")
    if kind == "action":
        document = _document(catalog, "Action", step.get("uses"))
        schema = _spec(document).get("outputSchema")
        return schema if isinstance(schema, dict) else UNRESOLVED
    if kind == "llm":
        profiles = _spec(workflow).get("llmProfiles")
        name = step.get("profile")
        profile = profiles.get(name) if isinstance(profiles, dict) and isinstance(name, str) else None
        try:
            return llm_output_schema(cast(JsonObject, profile))
        except (KeyError, TypeError, AttributeError):
            return UNRESOLVED
    if kind == "callWorkflow":
        if step.get("mode") == "detach":
            return _NOTHING
        schema = _spec(_document(catalog, "Workflow", step.get("uses"))).get("outputSchema")
        return schema if isinstance(schema, dict) else UNRESOLVED
    if kind == "agent":
        profile = _profile(workflow, step)
        return agent_output_schema(profile) if profile is not None else UNRESOLVED
    # Other kinds compute their output from their input: nothing to pin.
    return SCHEMA


def pin_target(workflow: JsonObject, key: str, catalog: CatalogSnapshot) -> Target:
    """The schema a pin or a mock at this instance key is checked against.

    One call of an AI agent (`support#1.1`) returns what one of the agent's tools returns (``ToolResults``). A
    confirm, cancel or undo (`hold#confirm`, `add[2]#undo`) returns what its own operation returns: the output of the
    action or of the called workflow the step declares for it. A phase its step doesn't declare has no schema. Any
    other key is its step's output.
    """
    step = step_at(workflow, key)
    tools = call_tools(step, key, catalog)
    if tools is not None:
        return ToolResults(tuple(tuple(schemas) for schemas in tools))
    if not _phase(key):
        return output_target(workflow, step, catalog)
    try:
        phase = split_phase(key)
    except InvalidInstanceKey:
        phase = None
    operation = step.get(phase[1]) if step is not None and phase is not None else None
    if not isinstance(operation, dict):
        return UNRESOLVED
    kind: Literal["Action", "Workflow"] = "Workflow" if operation.get("kind") == "callWorkflow" else "Action"
    schema = _spec(_document(catalog, kind, operation.get("uses"))).get("outputSchema")
    return schema if isinstance(schema, dict) else UNRESOLVED


def _profile(workflow: JsonObject, step: JsonObject) -> JsonObject | None:
    profiles = _spec(workflow).get("llmProfiles")
    name = step.get("profile")
    profile = profiles.get(name) if isinstance(profiles, dict) and isinstance(name, str) else None
    if not isinstance(profile, dict) or not isinstance(profile.get("outputSchema"), dict):
        return None
    return profile


def _embedded(schema: JsonObject, at: str) -> JsonObject:
    """``schema`` placed at the pointer ``at`` of a larger schema: its local references follow it there."""
    result = copy.deepcopy(schema)
    pending: list[JsonValue] = [result]
    while pending:
        node = pending.pop()
        if isinstance(node, list):
            pending.extend(node)
        elif isinstance(node, dict):
            reference = node.get("$ref")
            if isinstance(reference, str) and reference.startswith("#"):
                node["$ref"] = "#" + at + reference[1:]
            pending.extend(schema_children(node))
    return result


def _tool_parameters(tool: JsonValue, catalog: CatalogSnapshot) -> JsonObject | None:
    """What the model may send a tool: its target's input without the fixed fields; None when it can't be read."""
    if not isinstance(tool, dict):
        return None
    source = offline_input_schema(tool, catalog)
    if source is None:
        return None
    fixed = tool.get("fixed")
    names = (
        cast(JsonObject, fixed["object"]) if isinstance(fixed, dict) and isinstance(fixed.get("object"), dict) else {}
    )
    return model_parameters(source, list(names))


@dataclass(frozen=True)
class AgentTurns:
    """What an AI agent's saved turns are checked against: ``schema`` (closed turn and call objects, calls to the
    agent's tools only, a final and the agent's remembered answers that fit its result fields, a person's remembered
    message as text) and, to find what no schema classifies, each tool's parameters and the result fields."""

    schema: JsonObject
    parameters: dict[str, JsonObject]
    result: JsonObject


def agent_turns_target(workflow: JsonObject, step: JsonObject, catalog: CatalogSnapshot) -> AgentTurns | None:
    """What an AI agent's saved turns are checked against; None when a tool or the result fields can't be read."""
    profile = _profile(workflow, step)
    tools = step.get("tools", [])
    if profile is None or not isinstance(tools, list):
        return None
    calls: list[JsonValue] = []
    parameters_of: dict[str, JsonObject] = {}
    base = "/properties/turns/items/anyOf/0/properties/toolCalls/items/anyOf"
    for tool in tools:
        parameters = _tool_parameters(tool, catalog)
        # A draft tool may not have its name yet; its calls can't be checked until it does.
        name = cast(JsonObject, tool).get("name")
        if parameters is None or not isinstance(name, str):
            return None
        parameters_of[name] = parameters
        calls.append(
            {
                "type": "object",
                "required": ["name", "arguments"],
                "additionalProperties": False,
                "properties": {
                    "name": {"const": name},
                    "arguments": _embedded(parameters, f"{base}/{len(calls)}/properties/arguments"),
                },
            }
        )
    result = cast(JsonObject, profile["outputSchema"])
    final = _embedded(result, "/properties/turns/items/anyOf/1/properties/final")
    answer = _embedded(result, "/properties/memory/items/anyOf/1/properties/content")
    call_turn: JsonObject = {
        "type": "object",
        "required": ["toolCalls"],
        "additionalProperties": False,
        "properties": {"toolCalls": {"type": "array", "items": {"anyOf": calls} if calls else False}},
    }
    final_turn: JsonObject = {
        "type": "object",
        "required": ["final"],
        "additionalProperties": False,
        "properties": {"final": final},
    }
    said: JsonObject = {
        "type": "object",
        "required": ["role", "content"],
        "properties": {"role": {"const": "user"}, "content": {"type": "string"}},
    }
    answered: JsonObject = {
        "type": "object",
        "required": ["role", "content"],
        "properties": {"role": {"const": "assistant"}, "content": answer},
    }
    schema: JsonObject = {
        "type": "object",
        "required": ["turns"],
        "properties": {
            "turns": {"type": "array", "items": {"anyOf": [call_turn, final_turn]}},
            "memory": {"type": "array", "items": {"anyOf": [said, answered]}},
        },
    }
    return AgentTurns(schema, parameters_of, result)


# The name the walk gives the schema it starts from, among the bundle's names (which never start with "#").
_ROOT = "#root"


def _undeclared(schema: JsonValue, value: JsonValue, bundle: dict[str, JsonObject]) -> bool:
    """Whether a part of ``value`` sits where ``schema`` allows nothing (``false``), so no schema classifies it.

    It follows references as the classification resolves them (local ones inside the document that holds them, and the
    bundle's named schemas), properties, additional properties and items. A reference it can't follow, or a part
    deeper than 64, counts as allowing nothing, so the value is refused rather than kept. A part under a
    composed schema (``anyOf``, ``oneOf``, ``allOf``, ``if``, ``not``) or a pattern is left to the classification, which
    reads every branch. The value was measured by that classification first, so its depth is bounded; the walk is a
    loop.
    """
    documents: dict[str, object] = {**bundle, _ROOT: schema if isinstance(schema, dict) else {}}
    pending: list[tuple[JsonValue, JsonValue, str, int]] = [(schema, value, _ROOT, 0)]
    while pending:
        node, item, document, depth = pending.pop()
        # Past the depth the classification reads, nothing says the part is declared.
        if node is False or depth > 64:
            return True
        if not isinstance(node, dict):
            continue
        reference = node.get("$ref")
        if reference is not None:
            try:
                named, _, target = _resolve(reference, document, cast(dict[str, JsonObject], documents))
            except _Failure:
                return True
            pending.append((cast(JsonValue, target), item, named, depth + 1))
        if any(keyword in node for keyword in ("anyOf", "oneOf", "allOf", "if", "not", "patternProperties")):
            continue
        if isinstance(item, dict):
            properties = node.get("properties")
            declared = properties if isinstance(properties, dict) else {}
            for key, child in item.items():
                pending.append(
                    (
                        declared[key] if key in declared else node.get("additionalProperties", True),
                        child,
                        document,
                        depth + 1,
                    )
                )
        elif isinstance(item, list):
            prefix = node.get("prefixItems")
            leading = prefix if isinstance(prefix, list) else []
            for index, child in enumerate(item):
                pending.append(
                    (leading[index] if index < len(leading) else node.get("items", True), child, document, depth + 1)
                )
    return False


def _unclassified_turns(target: AgentTurns, entry: JsonValue, bundle: dict[str, JsonObject]) -> bool:
    """Whether saved turns hold a value no schema classifies: a turn's text or any other field a turn or a call
    doesn't have, calls that aren't a list, a call to a tool the agent doesn't have, an argument its tool doesn't
    have, a person's remembered message that isn't text, or a part of a final or of a remembered answer the result
    fields don't have."""
    recorded = entry if isinstance(entry, dict) else {}
    for turn in cast(list[JsonValue], recorded.get("turns") or []):
        if not isinstance(turn, dict):
            continue
        if "toolCalls" in turn:
            if set(turn) != {"toolCalls"} or not isinstance(turn["toolCalls"], list):
                return True
            for call in cast(list[JsonValue], turn["toolCalls"]):
                if not isinstance(call, dict) or not set(call) <= {"name", "arguments"}:
                    return True
                name = call.get("name")
                parameters = target.parameters.get(name) if isinstance(name, str) else None
                if parameters is None or _undeclared(parameters, call.get("arguments"), bundle):
                    return True
        elif set(turn) != {"final"} or _undeclared(target.result, turn["final"], bundle):
            return True
    for message in cast(list[JsonValue], recorded.get("memory") or []):
        if not isinstance(message, dict):
            continue
        if message.get("role") == "user" and not isinstance(message.get("content"), str):
            return True
        if message.get("role") == "assistant" and _undeclared(target.result, message.get("content"), bundle):
            return True
    return False


# The module's own callers keep the short name.
_step = step_at


def _framed(workflow: JsonObject, frame: object, catalog: CatalogSnapshot) -> JsonObject | None:
    """The called workflow a frame (`enrich`, `notify[2]/enrich`) runs in, or None when it isn't known here."""
    if not isinstance(frame, str) or not frame:
        return workflow
    current: JsonObject | None = workflow
    for part in frame.split("/"):
        call = _step(current, part) if current is not None else None
        if call is None or call.get("kind") != "callWorkflow":
            return None
        current = _document(catalog, "Workflow", call.get("uses"))
    return current


def _union(tools: list[tuple[JsonObject, ...]]) -> JsonObject:
    """One schema a value fits when it fits every schema of one of ``tools``; classifying a value by it reads every
    schema of every tool, so it is prepared once instead of once per schema."""
    return {
        "anyOf": [
            {"allOf": [_embedded(schema, f"/anyOf/{index}/allOf/{place}") for place, schema in enumerate(schemas)]}
            for index, schemas in enumerate(tools)
        ]
    }


def _call_verdict(target: ToolResults, value: JsonValue, bundle: dict[str, JsonObject]) -> CheckCode | None:
    """A call's result is refused when any schema of any tool marks it secret, whether it fits that tool or not; then
    unresolved when a tool's result can't be read; kept when it fits every schema of one tool.

    The tools' schemas are classified as one schema first, which prepares them once. A schema that only works at its
    own root (a root ``$id``), or schemas too large together, fail there without saying anything about the value: any
    failure but a secret is decided one schema at a time instead.
    """
    # An agent without tools has no result a call could return: nothing classifies the value.
    if not target.tools:
        return UNCLASSIFIED
    readable = [schemas for schemas in target.tools if schemas]
    if not readable:
        return UNRESOLVED
    union = _union(readable)
    try:
        classify(union, value, bundle)
    except _Failure as failure:
        if failure.code == "SECRET_VALUE":
            return SECRET
        return _call_verdict_each(target, value, bundle)
    except (RecursionError, ArithmeticError):
        return _call_verdict_each(target, value, bundle)
    if len(readable) < len(target.tools):
        return UNRESOLVED
    return SCHEMA if validate_payload(union, value, bundle) else None


def _call_verdict_each(target: ToolResults, value: JsonValue, bundle: dict[str, JsonObject]) -> CheckCode | None:
    """``_call_verdict`` one schema at a time, so a schema that only fails beside others (a root ``$id``, a joint size)
    decides nothing. A schema that fails on its own may mark the value secret where nobody can see it: the value is
    refused as unclassified, even when it fits another tool."""
    unclassified = False
    for schema in (schema for schemas in target.tools for schema in schemas):
        try:
            classify(schema, value, bundle)
        except _Failure as failure:
            if failure.code == "SECRET_VALUE":
                return SECRET
            unclassified = True
        except (RecursionError, ArithmeticError):
            unclassified = True
    if any(not schemas for schemas in target.tools):
        return UNRESOLVED
    if unclassified:
        return UNCLASSIFIED
    if any(all(not validate_payload(schema, value, bundle) for schema in schemas) for schemas in target.tools):
        return None
    return SCHEMA


def _verdict(target: Target, value: JsonValue, bundle: dict[str, JsonObject]) -> CheckCode | None:
    if isinstance(target, str):
        return target
    if isinstance(target, ToolResults):
        return _call_verdict(target, value, bundle)
    if isinstance(target, AgentTurns):
        # A secret first, then what no schema classifies, then what only misses its schema.
        verdict = _verdict(target.schema, value, bundle)
        if verdict is SECRET or verdict is UNCLASSIFIED:
            return verdict
        return UNCLASSIFIED if _unclassified_turns(target, value, bundle) else verdict
    try:
        classify(target, value, bundle)
    except _Failure as failure:
        return SECRET if failure.code == "SECRET_VALUE" else UNCLASSIFIED
    except (RecursionError, ArithmeticError):
        return UNCLASSIFIED
    return SCHEMA if validate_payload(target, value, bundle) else None


def _targets(
    workflow: JsonObject, data: StudioTestData, catalog: CatalogSnapshot
) -> Iterator[tuple[str, Target, JsonValue]]:
    document = data.model_dump(mode="json", by_alias=True)
    spec = _spec(workflow)
    if "input" in document:
        schema = spec.get("inputSchema")
        yield "/input", schema if isinstance(schema, dict) else UNRESOLVED, document["input"]["value"]
    for key, pin in cast(dict[str, Any], document.get("pins", {})).items():
        yield f"/pins/{_escape(key)}", pin_target(workflow, key, catalog), pin["output"]
    for key, signal in cast(dict[str, Any], document.get("signals", {})).items():
        if "outcome" in signal:
            yield f"/signals/{_escape(key)}", _NOTHING, None
            continue
        frame = _framed(workflow, signal.get("frame"), catalog)
        step = _step(frame, key) if frame is not None else None
        schema = step.get("payloadSchema") if step is not None and step.get("kind") == "signal" else None
        yield f"/signals/{_escape(key)}", schema if isinstance(schema, dict) else UNRESOLVED, signal["payload"]
    for key, answer in cast(dict[str, Any], document.get("humans", {})).items():
        if "outcome" in answer:
            yield f"/humans/{_escape(key)}", _NOTHING, None
            continue
        frame = _framed(workflow, answer.get("frame"), catalog)
        step = _step(frame, key) if frame is not None else None
        if step is None or step.get("kind") != "humanTask":
            yield f"/humans/{_escape(key)}", UNRESOLVED, answer["data"]
            continue
        decisions = step.get("decisions", ["approve", "reject"])
        schema = step.get("formSchema")
        target: Target = (
            SCHEMA
            if not isinstance(decisions, list) or answer["decision"] not in decisions
            else schema
            if isinstance(schema, dict)
            else UNRESOLVED
        )
        yield f"/humans/{_escape(key)}", target, answer["data"]
    # An AI agent's recorded turns may call only its tools, with arguments that fit them, and end with an answer that
    # fits its result fields. An AI task's recorded turns are not checked here.
    for key, turns in cast(dict[str, Any], document.get("aiTurns", {})).items():
        yield f"/aiTurns/{_escape(key)}", _agent_turns(workflow, key, catalog), turns
    for reference, callee in cast(dict[str, Any], document.get("workflows", {})).items():
        called = _document(catalog, "Workflow", reference)
        for key, mock in cast(dict[str, Any], callee["mocks"]).items():
            path = f"/workflows/{_escape(reference)}/mocks/{_escape(key)}"
            yield path, pin_target(called or {}, key, catalog), mock["output"]


def _agent_turns(workflow: JsonObject, key: str, catalog: CatalogSnapshot) -> Target:
    """What the saved turns at ``key`` are checked against; unresolved when they aren't an agent's that can be read."""
    step = _step(workflow, key)
    recorded = agent_turns_target(workflow, step, catalog) if step is not None and step.get("kind") == "agent" else None
    return recorded or UNRESOLVED


def agent_turns_verdict(
    workflow: JsonObject, key: str, entry: JsonValue, catalog: CatalogSnapshot, bundle: dict[str, JsonObject]
) -> CheckCode | None:
    """Why an AI agent's saved turns at ``key`` are refused, or None: the rule a save applies, for the simulation."""
    return _verdict(_agent_turns(workflow, key, catalog), entry, bundle)


def call_verdict(
    tools: Sequence[Sequence[JsonObject]], value: JsonValue, bundle: dict[str, JsonObject]
) -> CheckCode | None:
    """Why one AI agent call's result is refused, or None, given every schema of each of the agent's tools: the rule a
    save applies, for the simulation."""
    return _call_verdict(ToolResults(tuple(tuple(schemas) for schemas in tools)), value, bundle)


def check_test_data(
    workflow: JsonObject, data: StudioTestData, catalog: CatalogSnapshot
) -> list[tuple[str, CheckCode | None]]:
    """Each entry's pointer and why it is refused, or None when it may be kept; in document order."""
    # Platform schemas resolve here as they do in the analysis; a catalog's own schema under a platform name wins
    # here and is refused by the analysis.
    bundle = platform_schema_bundle() | {name: schema.value for name, schema in catalog.schemas.items()}
    return [(path, _verdict(target, value, bundle)) for path, target, value in _targets(workflow, data, catalog)]
