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
"""The one-step workflow a step test runs: the draft's step alone, reading its resolved input.

Synthesis is pure. What a step may change comes from its action in the catalog, never from the request; only the
step's own connection slot is declared, and its connection is the one the request chose for that slot.
"""

import copy
import re
from collections.abc import Mapping
from typing import Final, cast
from uuid import UUID

from pydantic import ValidationError
from pyfly.container import service

from firefly_weave.compiler.agent_tools import default_approval, runs_model_task, tool_target
from firefly_weave.compiler.agents import agent_output_schema
from firefly_weave.compiler.catalog import CatalogSnapshot
from firefly_weave.compiler.llm import llm_output_schema
from firefly_weave.contracts.definitions import SEMVER_PATTERN, AgentLimits, AgentMemory, SideEffect
from firefly_weave.contracts.llm import LLMProfile
from firefly_weave.contracts.step_tests import DraftStep, StepTestRequest, StepTestSynthesizer, SynthesizedTest
from firefly_weave.contracts.values import JsonObject, JsonValue
from firefly_weave.definitions.models import CatalogError

API_VERSION: Final = "weave/v1alpha1"
# An AI task's prompt and context arrive resolved, as the step test's input; context may be null but not absent.
AI_TASK_INPUT: Final[JsonObject] = {
    "type": "object",
    "required": ["prompt", "context"],
    "properties": {"prompt": {"type": "string", "minLength": 1}, "context": {}},
}


def test_version(draft_version: str, activation_id: UUID) -> str:
    """The draft's version without build metadata, marked as this test activation's: ``1.3.0+test.0123456789ab``."""
    if not re.fullmatch(SEMVER_PATTERN, draft_version):
        raise ValueError("The draft's version isn't a semantic version")
    version = draft_version.partition("+")[0] + "+test." + activation_id.hex[:12]
    if not re.fullmatch(SEMVER_PATTERN, version):
        raise ValueError("The test version isn't a semantic version")
    return version


# The run's error code when the tested step fails for good; the step's own error code stays on its record.
FAILED: Final = "STEP_TEST_FAILED"
MISMATCH: Final = "The saved draft's step doesn't match this request; save and try again"


def _mismatch() -> CatalogError:
    return CatalogError(422, "WV-STEPTEST-KIND", MISMATCH)


def _action_spec(catalog: CatalogSnapshot, uses: str) -> JsonObject:
    resource = catalog.resolve("Action", uses)
    if resource is None:
        raise CatalogError(404, "WV-NOT-FOUND", "The step's action isn't published in this project")
    return cast(JsonObject, resource.definition.value["spec"])


def _slot(draft: DraftStep, request: StepTestRequest) -> tuple[JsonObject, dict[str, UUID]]:
    """The step's slot declaration, copied from the draft, and the connection the request chose for it, if any."""
    slot = draft.step.get("connection")
    if slot is None:
        return {}, {}
    declared = cast(JsonObject, cast(JsonObject, draft.workflow.get("spec", {})).get("connections", {}))
    if not isinstance(slot, str) or not isinstance(declared.get(slot), dict):
        raise _mismatch()
    chosen = request.connections.get(slot)
    return {slot: declared[slot]}, ({slot: chosen} if chosen is not None else {})


def ends_failed(step_id: str) -> JsonObject:
    """What a tested step's final failure does: run an error path whose one step fails the run.

    Without it a final failure opens an incident, which suspends the run, so the step test reads running and keeps
    one of its creator's places until it times out. The step's own record keeps its error code.
    """
    return {
        "onError": "errorOutput",
        "errorPath": {
            "steps": [{"id": step_id + "-failed", "kind": "fail", "code": FAILED, "message": "The step failed"}],
            "output": {"literal": None},
        },
    }


def _workflow(draft: DraftStep, spec: JsonObject) -> JsonObject:
    metadata = cast(JsonObject, draft.workflow.get("metadata", {}))
    name, version = metadata.get("name"), metadata.get("version")
    if not isinstance(name, str) or not isinstance(version, str):
        raise _mismatch()
    return {"apiVersion": API_VERSION, "kind": "Workflow", "metadata": {"name": name, "version": version}, "spec": spec}


class ActionSynthesizer:
    """An action step, alone, with ``with: {ref: /input}`` and its action's own retry and timeout."""

    kinds: frozenset[str] = frozenset({"action"})

    def synthesize(self, request: StepTestRequest, draft: DraftStep, catalog: CatalogSnapshot) -> SynthesizedTest:
        uses = draft.step.get("uses")
        if not isinstance(uses, str):
            raise _mismatch()
        action = _action_spec(catalog, uses)
        connections, slots = _slot(draft, request)
        step: JsonObject = {"id": request.step_id, "kind": "action", "uses": uses, "with": {"ref": "/input"}}
        if connections:
            step["connection"] = next(iter(connections))
        step.update(ends_failed(request.step_id))
        spec: JsonObject = {
            "inputSchema": action["inputSchema"],
            "outputSchema": action["outputSchema"],
            "connections": connections,
            "timeoutSeconds": request.timeout_seconds,
            "steps": [step],
            "output": {"ref": f"/steps/{request.step_id}/output"},
        }
        return SynthesizedTest(
            workflow=_workflow(draft, spec),
            input=request.input,
            side_effect=cast(SideEffect, action["sideEffect"]),
            slots=slots,
            timeout_seconds=request.timeout_seconds,
        )


class AiTaskSynthesizer:
    """An AI task, alone, with its profile and its prompt and context read from the input."""

    kinds: frozenset[str] = frozenset({"llm"})

    def synthesize(self, request: StepTestRequest, draft: DraftStep, catalog: CatalogSnapshot) -> SynthesizedTest:
        uses, name = draft.step.get("uses"), draft.step.get("profile")
        if not isinstance(uses, str) or not isinstance(name, str) or draft.step.get("connection") is None:
            raise _mismatch()
        profiles = cast(JsonObject, cast(JsonObject, draft.workflow.get("spec", {})).get("llmProfiles", {}))
        profile = profiles.get(name)
        if not isinstance(profile, dict):
            raise _mismatch()
        try:
            normalized = LLMProfile.model_validate(profile).model_dump(by_alias=True, mode="json", exclude_none=True)
        except ValidationError:
            raise _mismatch() from None
        action = _action_spec(catalog, uses)
        connections, slots = _slot(draft, request)
        step: JsonObject = {
            "id": request.step_id,
            "kind": "llm",
            "uses": uses,
            "profile": name,
            "prompt": {"ref": "/input/prompt"},
            "context": {"ref": "/input/context"},
            "connection": next(iter(connections)),
            **ends_failed(request.step_id),
        }
        spec: JsonObject = {
            "inputSchema": AI_TASK_INPUT,
            "outputSchema": llm_output_schema(normalized),
            "connections": connections,
            "timeoutSeconds": request.timeout_seconds,
            "llmProfiles": {name: profile},
            "steps": [step],
            "output": {"ref": f"/steps/{request.step_id}/output"},
        }
        return SynthesizedTest(
            workflow=_workflow(draft, spec),
            input=request.input,
            side_effect=cast(SideEffect, action["sideEffect"]),
            slots=slots,
            timeout_seconds=request.timeout_seconds,
        )


TEXT: Final[JsonObject] = {"type": "string", "minLength": 1}
# What an agent's step test may spend at most, whatever its draft allows: the defaults of an agent's limits.
CAPPED: Final = ("maxIterations", "maxToolCalls", "parallelToolCalls", "maxTotalTokens")
# Why a tool keeps an agent from running for real, by its name: only read-only actions nobody reviews run.
type ToolReason = str


def _escaped(segment: str) -> str:
    return segment.replace("~", "~0").replace("/", "~1")


def agent_tool_pins(step: JsonObject, catalog: CatalogSnapshot) -> tuple[dict[str, str], dict[str, ToolReason]]:
    """The digest each tool's action resolves to in the catalog, and why each other tool can't run in a step test.

    A tool runs only when it is an action that only reads and that nobody reviews: its own approval, or else the
    default for what it does. Workflows and people are refused, whatever they do.
    """
    pins: dict[str, str] = {}
    refused: dict[str, ToolReason] = {}
    tools = step.get("tools", [])
    for tool in tools if isinstance(tools, list) else []:
        if not isinstance(tool, dict) or not isinstance(name := tool.get("name"), str):
            raise _mismatch()
        target = tool_target(tool)
        if target == "workflow":
            refused[name] = "workflow"
            continue
        if target == "human":
            refused[name] = "person"
            continue
        reference = tool.get("action")
        resource = catalog.resolve("Action", reference) if target == "action" and isinstance(reference, str) else None
        spec = cast(JsonObject, resource.definition.value["spec"]) if resource is not None else None
        if resource is None or spec is None or runs_model_task(spec):
            refused[name] = "unresolved"
            continue
        effect = cast(SideEffect, spec["sideEffect"])
        if effect != "read_only":
            refused[name] = "changes_data"
        elif tool.get("approval", default_approval("action", effect)) != "auto":
            refused[name] = "reviewed"
        else:
            pins[name] = resource.digest
    return pins, refused


def tool_refusal(refused: Mapping[str, ToolReason]) -> CatalogError:
    return CatalogError(
        422,
        "WV-STEPTEST-AGENT-TOOL",
        "Only read-only actions that nobody reviews run in an AI agent's step test",
        result={"tools": dict(sorted(refused.items()))},
    )


def _rebased(schema: JsonObject, base: str) -> JsonObject:
    """A copy of a part of a schema moved to ``base``, whose local references follow it there."""
    moved = copy.deepcopy(schema)
    pending: list[object] = [moved]
    while pending:
        node = pending.pop()
        if isinstance(node, list):
            pending.extend(node)
        elif isinstance(node, dict):
            reference = node.get("$ref")
            if isinstance(reference, str) and (reference == "#" or reference.startswith("#/")):
                node["$ref"] = "#" + base + reference[1:]
            pending.extend(node.values())
    return moved


def _fixed_schema(tool: str, fields: list[str], action_input: JsonObject) -> JsonObject:
    """The schema of the values a tool's fixed fields take: each field's schema in its action's input."""
    base = "/properties/fixed/properties/" + _escaped(tool)
    properties = cast(JsonObject, action_input.get("properties", {}))
    schema: JsonObject = {
        "type": "object",
        "properties": {field: properties.get(field, {}) for field in fields},
        "required": list[JsonValue](fields),
        "additionalProperties": False,
    }
    for definitions in ("$defs", "definitions"):
        if isinstance(action_input.get(definitions), dict):
            schema[definitions] = action_input[definitions]
    return _rebased(schema, base)


class AgentSynthesizer:
    """An AI agent, alone, with its texts and fixed values read from the input, its step's memory only, and limits
    no higher than the defaults. Only read-only actions that nobody reviews may be its tools."""

    kinds: frozenset[str] = frozenset({"agent"})

    def synthesize(self, request: StepTestRequest, draft: DraftStep, catalog: CatalogSnapshot) -> SynthesizedTest:
        step = draft.step
        uses, name, model = step.get("uses"), step.get("profile"), step.get("connection")
        if not isinstance(uses, str) or not isinstance(name, str) or not isinstance(model, str):
            raise _mismatch()
        whole = cast(JsonObject, draft.workflow.get("spec", {}))
        profile = cast(JsonObject, whole.get("llmProfiles", {})).get(name)
        if not isinstance(profile, dict):
            raise _mismatch()
        try:
            normalized = LLMProfile.model_validate(profile).model_dump(by_alias=True, mode="json", exclude_none=True)
            memory = AgentMemory.model_validate(step.get("memory", {}))
            limits = AgentLimits.model_validate(step.get("limits", {})).model_dump(by_alias=True)
        except ValidationError:
            raise _mismatch() from None
        _, refused = agent_tool_pins(step, catalog)
        if refused:
            raise tool_refusal(refused)
        defaults = AgentLimits().model_dump(by_alias=True)
        limits.update({field: min(limits[field], defaults[field]) for field in CAPPED})
        limits["timeoutSeconds"] = min(limits["timeoutSeconds"], request.timeout_seconds)

        properties: JsonObject = {"instructions": TEXT, "prompt": TEXT}
        copied: JsonObject = {
            "id": request.step_id,
            "kind": "agent",
            "uses": uses,
            "profile": name,
            "connection": model,
            "instructions": {"ref": "/input/instructions"},
            "prompt": {"ref": "/input/prompt"},
        }
        if "context" in step:
            properties["context"] = {}
            copied["context"] = {"ref": "/input/context"}
        tools: list[JsonValue] = []
        fixed: JsonObject = {}
        slots = [model]
        for tool in cast(list[JsonObject], step.get("tools", [])):
            tool_name = cast(str, tool["name"])
            kept = {
                key: tool[key]
                for key in ("name", "description", "action", "connection", "approval", "review")
                if key in tool
            }
            if isinstance(tool.get("connection"), str) and tool["connection"] not in slots:
                slots.append(cast(str, tool["connection"]))
            if "fixed" in tool:
                values = tool["fixed"]
                if not isinstance(values, dict) or not isinstance(values.get("object"), dict):
                    raise _mismatch()
                fields = list(cast(JsonObject, values["object"]))
                prefix = "/input/fixed/" + _escaped(tool_name) + "/"
                kept["fixed"] = {"object": {field: {"ref": prefix + _escaped(field)} for field in fields}}
                action = _action_spec(catalog, cast(str, tool["action"]))
                fixed[tool_name] = _fixed_schema(tool_name, fields, cast(JsonObject, action["inputSchema"]))
            tools.append(kept)
        if fixed:
            properties["fixed"] = {
                "type": "object",
                "properties": fixed,
                "required": list(fixed),
                "additionalProperties": False,
            }
        copied["tools"] = tools
        # A test run neither loads nor keeps a conversation: the agent remembers only its own turns.
        copied["memory"] = {"scope": "step", "window": memory.window, "contextTokens": memory.context_tokens}
        copied["limits"] = limits
        if "review" in step:
            copied["review"] = step["review"]
        copied.update(ends_failed(request.step_id))

        declared = cast(JsonObject, whole.get("connections", {}))
        if any(not isinstance(declared.get(slot), dict) for slot in slots):
            raise _mismatch()
        spec: JsonObject = {
            "inputSchema": {
                "type": "object",
                "properties": properties,
                "required": list(properties),
                "additionalProperties": False,
            },
            "outputSchema": agent_output_schema(normalized),
            "connections": {slot: declared[slot] for slot in slots},
            "timeoutSeconds": request.timeout_seconds,
            "llmProfiles": {name: profile},
            "steps": [copied],
            "output": {"ref": f"/steps/{request.step_id}/output"},
        }
        return SynthesizedTest(
            workflow=_workflow(draft, spec),
            input=request.input,
            # A model chooses what it sends and its provider may bill each request, as for an AI task.
            side_effect="non_idempotent",
            slots={slot: request.connections[slot] for slot in slots if slot in request.connections},
            timeout_seconds=request.timeout_seconds,
        )


@service
class StepTestSynthesizers:
    """The synthesizer for each step kind that can run for real: actions, AI tasks and AI agents."""

    def __init__(self) -> None:
        self._by_kind: dict[str, StepTestSynthesizer] = {}
        self.register(ActionSynthesizer())
        self.register(AiTaskSynthesizer())
        self.register(AgentSynthesizer())

    def register(self, synthesizer: StepTestSynthesizer) -> None:
        taken = synthesizer.kinds & self._by_kind.keys()
        if taken:
            raise ValueError("A synthesizer is already registered for " + ", ".join(sorted(taken)))
        for kind in synthesizer.kinds:
            self._by_kind[kind] = synthesizer

    def for_kind(self, kind: str) -> StepTestSynthesizer | None:
        return self._by_kind.get(kind)
