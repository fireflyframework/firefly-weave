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

"""The compile-time half of AI agent tools: one resolver per tool target.

A tool names what it runs (an action, a workflow or a person). Its resolver reads the catalog once, at compile time,
and returns what the model may see (the parameters) and what the runtime needs (the target's input and output schemas,
its side effect, its pinned dependency). Nothing about a tool is ever discovered at run time. Adding a kind of tool is
adding one resolver here and one target in ``runtime/agent_tools.py``; no other code compares tool targets.
"""

from __future__ import annotations

import copy
import re
from collections.abc import Callable, Collection, Mapping
from dataclasses import dataclass
from types import MappingProxyType
from typing import Final, Literal, Protocol, cast

from firefly_weave.compiler.calls import CallGraph, check_call_target
from firefly_weave.compiler.catalog import CatalogResource, CatalogSnapshot, ResourceKind
from firefly_weave.compiler.ir import AgentToolIR, ToolTargetKind
from firefly_weave.contracts.agent_turns import TURN_TASK_TYPE
from firefly_weave.contracts.agentic import TASK_TYPE as GENERATE_TASK_TYPE
from firefly_weave.contracts.definitions import TOOL_TARGET_FIELDS, ConnectionRequirement, SideEffect
from firefly_weave.contracts.instance_keys import InvalidInstanceKey, split_instance
from firefly_weave.contracts.limits import Limits
from firefly_weave.contracts.values import JsonObject

type Approval = Literal["auto", "required"]

# Tasks that run a model: a tool can't run one, so a model never starts another model through a tool.
AI_TASK_TYPES: Final = frozenset({GENERATE_TASK_TYPE, TURN_TASK_TYPE})


def runs_model_task(spec: JsonObject) -> bool:
    """Whether a pinned Action runs a model task, which no tool may run."""
    implementation = spec.get("implementation")
    return isinstance(implementation, dict) and implementation.get("taskType") in AI_TASK_TYPES


@dataclass(frozen=True)
class ResolvedTool:
    target: ToolTargetKind
    # What the model sees: the target's input schema without the fixed fields.
    parameters: JsonObject
    input_schema: JsonObject
    output_schema: JsonObject
    side_effect: SideEffect | None
    # The pinned action's or callee workflow's digest; none for a person.
    dependency: str | None
    connection: str | None


class AgentAnalysis(Protocol):
    """What a resolver needs from the analysis that checks the agent."""

    catalog: CatalogSnapshot
    catalog_absent: bool
    reference: str
    calls: CallGraph
    limits: Limits

    def resolve(self, kind: ResourceKind, reference: str, path: str) -> CatalogResource | None: ...

    def issue(
        self,
        code: str,
        path: str,
        *,
        stage: Literal["resolution", "semantic"] = "semantic",
        severity: Literal["error", "warning", "info"] | None = None,
        message: str | None = None,
    ) -> None: ...

    def schema(self, schema: JsonObject, path: str) -> bool: ...

    def connection(self, step: JsonObject, action: JsonObject, path: str) -> None: ...


class ToolResolver(Protocol):
    target: ToolTargetKind
    # Why an AI agent's step test refuses every tool of this kind, whatever it does; None when one may run there.
    step_test_refusal: str | None

    def resolve(self, tool: JsonObject, path: str, analysis: AgentAnalysis) -> ResolvedTool | None:
        """The resolved tool, or None after reporting why it doesn't resolve (or that the catalog is absent)."""
        ...

    def offline_action(self, tool: JsonObject, catalog: CatalogSnapshot) -> CatalogResource | None:
        """The Action a tool of this kind runs, read straight from a catalog; None when it runs none or isn't there."""
        ...


def model_parameters(input_schema: JsonObject, fixed: Collection[str]) -> JsonObject:
    """The parameters a model sees: the input schema without the fixed fields, which the step sets."""
    parameters = copy.deepcopy(input_schema)
    properties = parameters.get("properties")
    if isinstance(properties, dict):
        for name in fixed:
            properties.pop(name, None)
    required = parameters.get("required")
    if isinstance(required, list):
        parameters["required"] = [name for name in required if name not in fixed]
    return parameters


def default_approval(target: ToolTargetKind, side_effect: SideEffect | None) -> Approval:
    """Only a question to a person and a read-only action skip review by default; every other tool is reviewed.

    The rule fails closed: an action whose side effect is unknown, every sub-workflow and any target added later are
    reviewed until a rule names them safe.
    """
    return "auto" if target == "human" or (target == "action" and side_effect == "read_only") else "required"


def _target(
    analysis: AgentAnalysis, kind: Literal["Action", "Workflow"], reference: str, location: str
) -> CatalogResource | None:
    """The pinned target of a tool; one the catalog doesn't hold is a tool target error."""
    if analysis.catalog.resolve(kind, reference) is None:
        if analysis.catalog_absent:
            # Without a catalog the reference is recorded for complete compilation, which checks it.
            analysis.resolve(kind, reference, location)
        else:
            analysis.issue("AGENT_TOOL_TARGET", location, stage="resolution")
        return None
    return analysis.resolve(kind, reference, location)


class _ActionTool:
    target: ToolTargetKind = "action"
    step_test_refusal: str | None = None

    def offline_action(self, tool: JsonObject, catalog: CatalogSnapshot) -> CatalogResource | None:
        reference = tool.get("action")
        return catalog.resolve("Action", reference) if isinstance(reference, str) else None

    def resolve(self, tool: JsonObject, path: str, analysis: AgentAnalysis) -> ResolvedTool | None:
        reference = cast(str, tool["action"])
        location = path + "/action"
        resource = _target(analysis, "Action", reference, location)
        if resource is None:
            return None
        spec = cast(JsonObject, resource.definition.value["spec"])
        input_schema = cast(JsonObject, spec["inputSchema"])
        if runs_model_task(spec) or input_schema.get("type") != "object":
            analysis.issue("AGENT_TOOL_TARGET", location)
            return None
        analysis.connection(tool, spec, path + "/connection")
        return ResolvedTool(
            target="action",
            parameters=input_schema,
            input_schema=input_schema,
            output_schema=cast(JsonObject, spec["outputSchema"]),
            side_effect=cast(SideEffect, spec["sideEffect"]),
            dependency=resource.digest,
            connection=cast(str | None, tool.get("connection")),
        )


class _WorkflowTool:
    target: ToolTargetKind = "workflow"
    step_test_refusal: str | None = "workflow"

    def offline_action(self, tool: JsonObject, catalog: CatalogSnapshot) -> CatalogResource | None:
        return None

    def resolve(self, tool: JsonObject, path: str, analysis: AgentAnalysis) -> ResolvedTool | None:
        reference = cast(str, tool["workflow"])
        location = path + "/workflow"
        resource = _target(analysis, "Workflow", reference, location)
        if resource is None:
            return None
        # A workflow tool is a call that waits for the child's result.
        target = check_call_target(
            analysis.reference,
            reference,
            analysis.catalog,
            max_call_depth=analysis.limits.max_call_depth,
            graph=analysis.calls,
        )
        for finding in target.issues:
            analysis.issue(finding.code, location, stage=finding.stage, message=finding.message)
        if target.issues:
            return None
        spec = cast(JsonObject, resource.definition.value["spec"])
        input_schema = cast(JsonObject, spec["inputSchema"])
        if input_schema.get("type") != "object":
            analysis.issue("AGENT_TOOL_TARGET", location)
            return None
        return ResolvedTool(
            target="workflow",
            parameters=input_schema,
            input_schema=input_schema,
            output_schema=cast(JsonObject, spec["outputSchema"]),
            side_effect=None,
            dependency=resource.digest,
            connection=None,
        )


class _HumanTool:
    target: ToolTargetKind = "human"
    step_test_refusal: str | None = "person"

    def offline_action(self, tool: JsonObject, catalog: CatalogSnapshot) -> CatalogResource | None:
        return None

    def resolve(self, tool: JsonObject, path: str, analysis: AgentAnalysis) -> ResolvedTool | None:
        human = cast(JsonObject, tool["human"])
        question = cast(JsonObject, human["questionSchema"])
        form = cast(JsonObject, human["formSchema"])
        valid = analysis.schema(question, path + "/human/questionSchema")
        valid = analysis.schema(form, path + "/human/formSchema") and valid
        if not valid:
            return None
        if question.get("type") != "object":
            analysis.issue("AGENT_TOOL_TARGET", path + "/human/questionSchema")
            return None
        return ResolvedTool(
            target="human",
            parameters=question,
            input_schema=question,
            output_schema=form,
            side_effect=None,
            dependency=None,
            connection=None,
        )


TOOL_RESOLVERS: Final[Mapping[ToolTargetKind, ToolResolver]] = MappingProxyType(
    {"action": _ActionTool(), "workflow": _WorkflowTool(), "human": _HumanTool()}
)


def tool_target(tool: JsonObject) -> ToolTargetKind | None:
    """The one target a tool names, read from the definition's target fields."""
    named = [field for field in TOOL_TARGET_FIELDS if field in tool]
    return cast(ToolTargetKind, named[0]) if len(named) == 1 else None


def offline_input_schema(tool: JsonObject, catalog: CatalogSnapshot) -> JsonObject | None:
    """A tool's target input schema read straight from a catalog, without analysis; None when it can't be read.

    Studio's test data checks read it to check saved model turns.
    """
    return _offline_schema(tool, catalog, "inputSchema", "questionSchema")


def offline_output_schema(tool: JsonObject, catalog: CatalogSnapshot) -> JsonObject | None:
    """What a tool returns, read straight from a catalog, without analysis; None when it can't be read.

    Studio's simulation reads it to check a tool's mocks for values marked secret.
    """
    return _offline_schema(tool, catalog, "outputSchema", "formSchema")


def _offline_schema(tool: JsonObject, catalog: CatalogSnapshot, field: str, form: str) -> JsonObject | None:
    target = tool_target(tool)
    source: object = None
    if target == "action" and isinstance(tool.get("action"), str):
        resource = catalog.resolve("Action", cast(str, tool["action"]))
        source = cast(JsonObject, resource.definition.value["spec"]).get(field) if resource else None
    elif target == "workflow" and isinstance(tool.get("workflow"), str):
        resource = catalog.resolve("Workflow", cast(str, tool["workflow"]))
        source = cast(JsonObject, resource.definition.value["spec"]).get(field) if resource else None
    elif target == "human" and isinstance(tool.get("human"), dict):
        source = cast(JsonObject, tool["human"]).get(form)
    return cast(JsonObject, source) if isinstance(source, dict) else None


def agent_tools(step: JsonObject | None) -> dict[str, JsonObject]:
    """An AI agent step's tools by name; none for any other step."""
    tools = step.get("tools") if step is not None and step.get("kind") == "agent" else None
    listed = tools if isinstance(tools, list) else []
    return {cast(str, tool["name"]): tool for tool in listed if isinstance(tool, dict) and "name" in tool}


def action_outputs(catalog: CatalogSnapshot, reference: str) -> list[JsonObject]:
    """What a live run checks an Action's result with: the Action's output, and its connector action's or its worker
    task's output (``action_schemas``)."""
    resource = catalog.resources.get(("Action", reference))
    spec = resource.definition.value.get("spec") if resource is not None else None
    if not isinstance(spec, dict):
        return []
    schemas = [spec.get("outputSchema")]
    implementation = spec.get("implementation")
    if isinstance(implementation, dict) and implementation.get("kind") == "worker":
        task = f"{implementation.get('taskType')}@{implementation.get('taskVersion')}"
        capability = catalog.resources.get(("TaskCapability", task))
        schemas.append(capability.definition.value.get("outputSchema") if capability is not None else None)
    elif isinstance(implementation, dict) and isinstance(implementation.get("uses"), str):
        connector = catalog.resources.get(("Connector", cast(str, implementation["uses"])))
        connector_spec = connector.definition.value.get("spec") if connector is not None else None
        actions = connector_spec.get("actions") if isinstance(connector_spec, dict) else None
        name = implementation.get("action")
        action = actions.get(name) if isinstance(actions, dict) and isinstance(name, str) else None
        schemas.append(action.get("outputSchema") if isinstance(action, dict) else None)
    return [schema for schema in schemas if isinstance(schema, dict)]


def tool_outputs(tool: JsonObject, catalog: CatalogSnapshot) -> list[JsonObject]:
    """Every schema a live run checks an AI agent tool's result with: what the tool returns and, for a tool that runs
    an Action, the schemas of that Action's result. Empty when none of them can be read."""
    schemas = [schema] if (schema := offline_output_schema(tool, catalog)) is not None else []
    action = tool.get("action")
    return schemas + (action_outputs(catalog, action) if isinstance(action, str) else [])


_TURN = re.compile(r"[1-9][0-9]{0,3}")


def is_call_key(key: str) -> bool:
    """Whether an instance key names one tool call of an agent's turn (``support#1.1``, ``support[2]#3.1``)."""
    try:
        parsed = split_instance(key)
    except InvalidInstanceKey:
        return False
    return (
        parsed.count is None
        and len(parsed.segments) == 2
        and all(_TURN.fullmatch(segment) is not None for segment in parsed.segments)
    )


def call_tools(step: JsonObject | None, key: str, catalog: CatalogSnapshot) -> list[list[JsonObject]] | None:
    """For one call of an AI agent (``support#1.1``), the schemas of each of the agent's tools, the way
    ``tool_outputs`` reads them; None when ``key`` isn't a call of the agent ``step``. An agent without tools has
    none, and a tool whose result can't be read has an empty list."""
    if step is None or step.get("kind") != "agent" or not is_call_key(key):
        return None
    return [tool_outputs(tool, catalog) for tool in agent_tools(step).values()]


def check_pinned(
    tool: AgentToolIR,
    actions: Mapping[str, object],
    workflows: Collection[str],
    bind: Callable[[ConnectionRequirement | None], None],
) -> None:
    """Refuse an IR whose tool names a target its pinned fields don't fit: an action pinned as an Action and run on
    a declared connection, a workflow pinned as a Workflow, a person with its forms. A kind it doesn't know is refused,
    so a new kind is checked here before an IR may name it."""
    from firefly_weave.contracts.definitions import ActionDefinition

    if tool.target == "action":
        action = actions.get(cast(str, tool.dependency))
        if not isinstance(action, ActionDefinition):
            raise ValueError("Unknown AI agent tool action")
        bind(action.spec.connection)
    elif tool.target == "workflow":
        if tool.dependency not in workflows:
            raise ValueError("Unknown AI agent tool workflow")
    elif tool.target == "human":
        if tool.human is None:
            raise ValueError("A person tool needs its forms")
    else:
        raise ValueError("Unknown AI agent tool kind")
