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

"""Find language constructs whose feature this compiler does not compile yet.

The definition schema accepts every construct of the language; the compiler reports each use of a feature
outside ``COMPILED_FEATURES`` as ``WV-COMP-UNSUPPORTED_FEATURE`` instead of lowering it. A feature joins that
set in the release that adds its compiler support.
"""

from collections import deque
from dataclasses import dataclass
from typing import Final, cast

from firefly_weave.compiler.source_map import Place, pointer_child, pointer_text
from firefly_weave.contracts.language_features import (
    ERROR_FIELDS,
    ERROR_KINDS,
    KIND_FEATURES,
    MEMORY_SCOPE_FEATURES,
    OPERATOR_FEATURES,
    STEP_FIELD_FEATURES,
    UNDO_FIELDS,
    UNDO_KINDS,
    WORKFLOW_FIELD_FEATURES,
    LanguageFeature,
)
from firefly_weave.contracts.values import JsonObject, JsonValue

COMPILED_FEATURES: Final[frozenset[LanguageFeature]] = frozenset(
    {
        "ai.agent",
        "ai.memory",
        "flow.callWorkflow",
        "flow.eventTrigger",
        "flow.forEach",
        "flow.onError",
        "flow.transaction",
        "text.concat",
        "text.join",
    }
)

# Expression positions per step kind; blocks are walked separately.
_EXPRESSIONS: Final[dict[str, tuple[str, ...]]] = {
    "action": ("with",),
    "llm": ("prompt", "context"),
    "agent": ("instructions", "prompt", "context"),
    "transform": ("value",),
    "decisionTable": ("with",),
    "humanTask": ("title", "context"),
    "forEach": ("items",),
    "callWorkflow": ("with", "businessKey"),
    "transaction": ("businessKey",),
}


@dataclass(frozen=True)
class UnsupportedUse:
    path: str
    construct: str
    feature: LanguageFeature

    @property
    def message(self) -> str:
        return (
            f"{self.construct} needs the language feature {self.feature}, "
            "which this version of Firefly Weave does not compile yet."
        )


def unsupported_uses(document: JsonObject) -> list[UnsupportedUse]:
    """Every use of a kind or operator whose feature is not compiled, sorted by path; iterative, never recursive."""
    found: list[UnsupportedUse] = []
    expressions: list[tuple[JsonValue, str]] = []
    spec = document.get("spec")
    if not isinstance(spec, dict):
        return found
    if document.get("kind") == "Workflow":
        for name, workflow_feature in WORKFLOW_FIELD_FEATURES.items():
            if name in spec and workflow_feature not in COMPILED_FEATURES:
                found.append(UnsupportedUse(f"/spec/{name}", f"The {name} field", workflow_feature))
        blocks: deque[tuple[JsonValue, str]] = deque([(spec.get("steps"), "/spec/steps")])
        expressions.append((spec.get("output"), "/spec/output"))
        while blocks:
            steps, path = blocks.popleft()
            for index, step in enumerate(steps if isinstance(steps, list) else []):
                if not isinstance(step, dict):
                    continue
                location = f"{path}/{index}"
                kind = step.get("kind")
                feature = KIND_FEATURES.get(kind) if isinstance(kind, str) else None
                if feature is not None and feature not in COMPILED_FEATURES:
                    found.append(UnsupportedUse(location + "/kind", f"The {kind} step", feature))
                for name in _EXPRESSIONS.get(str(kind), ()):
                    if name in step:
                        expressions.append((step[name], f"{location}/{name}"))
                if kind == "agent":
                    expressions.extend(_agent_expressions(step, location))
                    found.extend(_memory_scope(step, location))
                fields = (UNDO_FIELDS if kind in UNDO_KINDS else ()) + (ERROR_FIELDS if kind in ERROR_KINDS else ())
                for name in fields:
                    field_feature = STEP_FIELD_FEATURES[name]
                    if name in step and field_feature not in COMPILED_FEATURES:
                        found.append(UnsupportedUse(f"{location}/{name}", f"The {name} field", field_feature))
                    undo = step.get(name)
                    if name in UNDO_FIELDS and isinstance(undo, dict) and "with" in undo:
                        expressions.append((undo["with"], f"{location}/{name}/with"))
                for branch, branch_path in _branches(step, location):
                    if "when" in branch:
                        expressions.append((branch["when"], branch_path + "/when"))
                    blocks.append((branch.get("steps"), branch_path + "/steps"))
                    expressions.append((branch.get("output"), branch_path + "/output"))
    elif document.get("kind") == "DecisionTable":
        rules = spec.get("rules")
        for index, rule in enumerate(rules if isinstance(rules, list) else []):
            if isinstance(rule, dict):
                expressions.append((rule.get("when"), f"/spec/rules/{index}/when"))
                expressions.append((rule.get("output"), f"/spec/rules/{index}/output"))
        if "defaultOutput" in spec:
            expressions.append((spec["defaultOutput"], "/spec/defaultOutput"))
    for expression, path in expressions:
        found.extend(_operators(expression, path))
    return sorted(found, key=lambda use: path_order(use.path))


def _agent_expressions(step: JsonObject, path: str) -> list[tuple[JsonValue, str]]:
    """An AI agent's nested expression positions: each tool's fixed values and a conversation's memory key."""
    found: list[tuple[JsonValue, str]] = []
    tools = step.get("tools")
    for index, tool in enumerate(tools if isinstance(tools, list) else []):
        if isinstance(tool, dict) and "fixed" in tool:
            found.append((tool["fixed"], f"{path}/tools/{index}/fixed"))
    memory = step.get("memory")
    if isinstance(memory, dict) and isinstance(memory.get("key"), dict):
        found.append((memory["key"], f"{path}/memory/key"))
    return found


def _memory_scope(step: JsonObject, path: str) -> list[UnsupportedUse]:
    """An AI agent's memory scope, when that scope needs a feature this compiler does not compile."""
    memory = step.get("memory")
    scope = memory.get("scope") if isinstance(memory, dict) else None
    feature = MEMORY_SCOPE_FEATURES.get(scope) if isinstance(scope, str) else None
    if feature is None or feature in COMPILED_FEATURES:
        return []
    return [UnsupportedUse(path + "/memory/scope", f"The {scope} memory scope", feature)]


def _branches(step: JsonObject, path: str) -> list[tuple[JsonObject, str]]:
    kind = step.get("kind")
    result: list[tuple[JsonObject, str]] = []
    if kind == "switch":
        cases = step.get("cases")
        for index, case in enumerate(cases if isinstance(cases, list) else []):
            if isinstance(case, dict):
                result.append((case, f"{path}/cases/{index}"))
        if isinstance(step.get("default"), dict):
            result.append((cast(JsonObject, step["default"]), path + "/default"))
    elif kind == "parallel" and isinstance(step.get("branches"), dict):
        for name, branch in sorted(cast(JsonObject, step["branches"]).items()):
            if isinstance(branch, dict):
                result.append((branch, pointer_child(path + "/branches", name)))
    elif kind == "forEach" and isinstance(step.get("body"), dict):
        result.append((cast(JsonObject, step["body"]), path + "/body"))
    elif kind == "transaction":
        # The transaction step is its own block: its steps and output sit beside its other fields.
        result.append((step, path))
    if isinstance(step.get("errorPath"), dict):
        result.append((cast(JsonObject, step["errorPath"]), path + "/errorPath"))
    return result


def _operators(expression: JsonValue, path: str) -> list[UnsupportedUse]:
    found: list[UnsupportedUse] = []
    # Each operand keeps its place, which is named in full only when it is reported.
    pending: list[tuple[JsonValue, Place]] = [(expression, path)]
    while pending:
        node, location = pending.pop()
        if not isinstance(node, dict):
            continue
        if isinstance(node.get("op"), dict):
            operation = cast(JsonObject, node["op"])
            name = operation.get("name")
            feature = OPERATOR_FEATURES.get(name) if isinstance(name, str) else None
            if feature is not None and feature not in COMPILED_FEATURES:
                found.append(UnsupportedUse(pointer_text(((location, "op"), "name")), f"The {name} operator", feature))
            arguments = operation.get("args")
            within: Place = ((location, "op"), "args")
            for index, argument in enumerate(arguments if isinstance(arguments, list) else []):
                pending.append((argument, (within, str(index))))
        elif isinstance(node.get("object"), dict):
            within = (location, "object")
            for key, child in cast(JsonObject, node["object"]).items():
                pending.append((child, (within, key)))
        elif isinstance(node.get("array"), list):
            within = (location, "array")
            for index, child in enumerate(cast(list[JsonValue], node["array"])):
                pending.append((child, (within, str(index))))
    return found


def path_order(path: str) -> tuple[tuple[int, int, str], ...]:
    """Sort key: ASCII-digit segments by length and then text, other segments after them as text.

    For digit strings without leading zeros, length then text is numeric order. Nothing calls ``int()``, whose digit
    limit would raise on a long key.
    """
    return tuple(
        (0, len(part), part) if part.isascii() and part.isdigit() else (1, 0, part) for part in path.split("/")[1:]
    )
