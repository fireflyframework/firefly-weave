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

"""Schema preparation and the literal walk written plainly: every document, from the start, for every schema.

The tests compare what a call shares between its schemas with this.
"""

from collections.abc import Iterator
from types import SimpleNamespace
from typing import Any, cast

from jsonschema import Draft202012Validator
from jsonschema.exceptions import SchemaError
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012

from firefly_weave.compiler.admission import contains_literal
from firefly_weave.compiler.schema_profile import (
    DIALECT,
    SCHEMA_ARRAYS,
    SCHEMA_MAPS,
    SCHEMA_SINGLE,
    SUPPORTED_FORMATS,
    SUPPORTED_KEYWORDS,
    SchemaLimits,
)
from firefly_weave.compiler.schemas import (
    _Budget,
    _Failure,
    _local_name,
    _measure,
    _no_remote,
    _ordered,
    _pattern,
    _resolve,
)
from firefly_weave.compiler.source_map import pointer_child
from firefly_weave.contracts.values import JsonObject, JsonValue
from firefly_weave.operations.redaction import Classification


def _children(schema: dict[str, Any], path: str) -> Iterator[tuple[object, str]]:
    for keyword, value in schema.items():
        child_path = pointer_child(path, keyword)
        if keyword in SCHEMA_MAPS and isinstance(value, dict):
            for name, child in value.items():
                yield child, pointer_child(child_path, name)
        elif keyword in SCHEMA_ARRAYS and isinstance(value, list):
            for index, child in enumerate(value):
                yield child, pointer_child(child_path, str(index))
        elif keyword in SCHEMA_SINGLE:
            yield value, child_path


def prepare(
    schema: JsonObject, bundle: dict[str, JsonObject], limits: SchemaLimits, *, trusted: bool = False
) -> tuple[JsonObject, Registry[Any]]:
    documents = {"": schema, **bundle}
    if "" in bundle or any(not _local_name(name) for name in bundle):
        raise _Failure("INVALID_REF")
    if isinstance(schema.get("$id"), str) and schema["$id"] in bundle:
        raise _Failure("INVALID_REF", "/$id")
    # A single bundle consumes one structural budget, including unreachable resources.
    try:
        _measure(
            documents,
            byte_limit=limits.max_schema_bytes,
            node_limit=limits.max_schema_nodes,
            depth_limit=limits.max_schema_depth,
        )
    except _Failure as failure:
        if failure.code == "INVALID_INSTANCE":
            raise _Failure("INVALID_SCHEMA") from None
        raise
    documents = {name: cast(JsonObject, _ordered(root)) for name, root in sorted(documents.items())}
    nodes: dict[tuple[str, str], dict[str, Any] | bool] = {}
    pattern_work = 0

    def charge_pattern(work: int) -> None:
        nonlocal pattern_work
        pattern_work += work
        if pattern_work > limits.max_validation_work:
            raise _Failure("RESOURCE_LIMIT")

    for name, root in documents.items():
        stack: list[tuple[object, str]] = [(root, "")]
        while stack:
            node, path = stack.pop()
            if type(node) is bool:
                nodes[name, path] = node
                continue
            if not isinstance(node, dict):
                raise _Failure("INVALID_SCHEMA", path)
            nodes[name, path] = node
            for keyword, value in node.items():
                key_path = pointer_child(path, keyword)
                if keyword not in SUPPORTED_KEYWORDS and not (trusted and keyword == "discriminator"):
                    raise _Failure("UNSUPPORTED_KEYWORD", key_path)
                if keyword == "$schema" and value != DIALECT:
                    raise _Failure("UNSUPPORTED_DIALECT", key_path)
                if keyword == "$id" and (
                    path or not isinstance(value, str) or not _local_name(value) or (name and value != name)
                ):
                    raise _Failure("INVALID_REF", key_path)
                if keyword == "format" and (not isinstance(value, str) or value not in SUPPORTED_FORMATS):
                    raise _Failure("UNSUPPORTED_FORMAT", key_path)
                if keyword == "$ref":
                    try:
                        _resolve(value, name, documents)
                    except _Failure:
                        raise _Failure("INVALID_REF", key_path) from None
                if keyword == "x-secret" and type(value) is not bool:
                    raise _Failure("INVALID_SCHEMA", key_path)
                if keyword == "pattern" and isinstance(value, str):
                    _pattern(value, limits, key_path, charge=charge_pattern)
                if keyword == "patternProperties" and isinstance(value, dict):
                    for pattern in value:
                        _pattern(pattern, limits, key_path, charge=charge_pattern)
            stack.extend(reversed(list(_children(node, path))))
        try:
            Draft202012Validator.check_schema(root)
        except SchemaError as error:
            error_path = ""
            for segment in error.absolute_path:
                error_path = pointer_child(error_path, str(segment))
            raise _Failure("INVALID_SCHEMA", error_path) from None
    active: set[tuple[str, str]] = set()
    weights: dict[tuple[str, str], int] = {}
    heights: dict[tuple[str, str], int] = {}

    def expansion(name: str, path: str, node: object, depth: int) -> int:
        identity = name, path
        if identity in active:
            if trusted:
                return 0
            raise _Failure("RECURSIVE_REF", path)
        if depth > limits.max_ref_depth:
            raise _Failure("RESOURCE_LIMIT", path)
        if identity in weights:
            if depth + heights[identity] > limits.max_ref_depth:
                raise _Failure("RESOURCE_LIMIT", path)
            return weights[identity]
        active.add(identity)
        count = 1
        height = 0
        if isinstance(node, dict):
            for child, child_path in _children(node, path):
                count += expansion(name, child_path, child, depth + 1)
                height = max(height, 1 + heights.get((name, child_path), 0))
                if count > limits.max_expansion_nodes:
                    raise _Failure("RESOURCE_LIMIT", path)
            if "$ref" in node:
                try:
                    target_name, target_path, target = _resolve(node["$ref"], name, documents)
                except _Failure:
                    raise _Failure("INVALID_REF", pointer_child(path, "$ref")) from None
                if (target_name, target_path) not in nodes:
                    raise _Failure("INVALID_REF", pointer_child(path, "$ref"))
                count += expansion(target_name, target_path, target, depth + 1)
                height = max(height, 1 + heights.get((target_name, target_path), 0))
        active.remove(identity)
        if count > limits.max_expansion_nodes:
            raise _Failure("RESOURCE_LIMIT", path)
        weights[identity] = count
        heights[identity] = height
        return count

    total = 0
    for name, root in documents.items():
        total += expansion(name, "", root, 0)
        if total > limits.max_expansion_nodes:
            raise _Failure("RESOURCE_LIMIT")
    # Explicit dialect annotations make jsonschema.evolve choose the stock validator.
    # Strip validated annotations only from our owned schema nodes before evaluation.
    for node in nodes.values():
        if isinstance(node, dict):
            node.pop("$schema", None)
    schema = documents[""]
    resources = [
        (name, Resource.from_contents(root, default_specification=DRAFT202012)) for name, root in documents.items()
    ]
    root_id = schema.get("$id")
    if isinstance(root_id, str):
        resources.append((root_id, Resource.from_contents(schema, default_specification=DRAFT202012)))
    registry = Registry(retrieve=_no_remote).with_resources(resources)  # type: ignore[call-arg]
    return schema, registry


def classified(schema: JsonObject, bundle: dict[str, JsonObject], limits: SchemaLimits) -> Classification:
    """A classification that shares nothing, whose ``literals`` is ``literals`` below."""
    prepare(schema, bundle, limits)
    policy = object.__new__(Classification)
    policy.schema = schema
    policy.documents = {"": schema, **bundle}
    policy.targets, policy.bundle = {}, SimpleNamespace(targets={})
    policy.limits = limits
    policy.budget = _Budget(limits, remember=True)
    return policy


def literals(self) -> None:
    type Location = tuple[JsonObject, str]

    def mapping(node: JsonObject, key: str) -> JsonObject:
        return cast(JsonObject, node.get(key, {}))

    def sequence(node: JsonObject, key: str) -> list[JsonValue]:
        return cast(list[JsonValue], node.get(key, []))

    def expanded(nodes: list[Location], depth: int = 0) -> list[Location]:
        if not nodes:
            return []
        if depth > self.limits.max_ref_depth:
            raise _Failure("RESOURCE_LIMIT")
        result: list[Location] = []
        for node, document in nodes:
            self.budget.charge()
            result.append((node, document))
            related: list[Location] = []
            if "$ref" in node:
                name, _, target = _resolve(node["$ref"], document, self.documents)
                if isinstance(target, dict):
                    related.append((target, name))
            for keyword in ("allOf", "anyOf", "oneOf"):
                related.extend((child, document) for child in sequence(node, keyword) if isinstance(child, dict))
            related.extend(
                (cast(JsonObject, node[key]), document)
                for key in ("if", "then", "else", "not")
                if isinstance(node.get(key), dict)
            )
            related.extend(
                (child, document) for child in mapping(node, "dependentSchemas").values() if isinstance(child, dict)
            )
            result.extend(expanded(related, depth + 1))
        return result

    def walk(nodes: list[Location], inherited: bool = False, depth: int = 0) -> None:
        if not nodes:
            return
        if depth > self.limits.max_schema_depth:
            raise _Failure("RESOURCE_LIMIT")
        effective = expanded(nodes)
        marked = inherited or any(n.get("x-secret") is True or n.get("writeOnly") is True for n, _ in effective)
        for node, _ in effective:
            for keyword in ("default", "const", "examples", "enum"):
                if keyword not in node:
                    continue
                values = sequence(node, keyword) if keyword in {"examples", "enum"} else [node[keyword]]
                for value in values:
                    self.budget.charge()
                    if marked:
                        raise _Failure("SECRET_VALUE")
                    for governing, document in effective:
                        self.check(governing, value, document)

        def add(target: list[Location], child: JsonValue, document: str) -> None:
            self.budget.charge()
            if isinstance(child, dict):
                target.append((child, document))

        names = {key for node, _ in effective for key in mapping(node, "properties")}
        for key in sorted(names):
            children: list[Location] = []
            for node, document in effective:
                props, patterns = mapping(node, "properties"), mapping(node, "patternProperties")
                matched = key in props
                if matched:
                    add(children, props[key], document)
                for pattern, child in patterns.items():
                    if self.budget.search(pattern, key):
                        matched = True
                        add(children, child, document)
                if not matched:
                    add(children, node.get("additionalProperties", True), document)
            walk(children, marked, depth + 1)

        # Unknown property names conservatively union pattern overlap; concrete names above
        # retain their exact property/pattern/additional governing schemas.
        anonymous: list[Location] = []
        property_names: list[Location] = []
        for node, document in effective:
            for child in mapping(node, "patternProperties").values():
                add(anonymous, child, document)
            add(anonymous, node.get("additionalProperties", True), document)
            add(property_names, node.get("propertyNames", True), document)
            for child in mapping(node, "$defs").values():
                if isinstance(child, dict):
                    walk([(child, document)], False, depth + 1)
        walk(anonymous, marked, depth + 1)
        walk(property_names, marked, depth + 1)
        maximum = max((len(sequence(node, "prefixItems")) for node, _ in effective), default=0)
        for index in range(maximum + 1):
            children = []
            for node, document in effective:
                prefix = sequence(node, "prefixItems")
                add(children, prefix[index] if index < len(prefix) else node.get("items", True), document)
                add(children, node.get("contains", True), document)
            walk(children, marked, depth + 1)

    for name, root in self.documents.items():
        walk([(root, name)])


def expression_shape(expression: JsonObject) -> JsonValue:
    if "literal" in expression:
        return expression["literal"]
    if isinstance(expression.get("object"), dict):
        return {
            k: expression_shape(v) if isinstance(v, dict) else None
            for k, v in cast(JsonObject, expression["object"]).items()
        }
    if isinstance(expression.get("array"), list):
        return [
            expression_shape(v) if isinstance(v, dict) else None for v in cast(list[JsonValue], expression["array"])
        ]
    return None


def check_binding(policy: Classification, schema: JsonObject, expression: JsonObject) -> None:
    """Check every value that a binding may have, each one made whole."""

    def shapes(value: JsonObject) -> Iterator[JsonValue]:
        policy.budget.charge()
        yield expression_shape(value)
        if "literal" in value:
            return
        if isinstance(value.get("object"), dict):
            fields = cast(JsonObject, value["object"])
            for key, child in fields.items():
                if isinstance(child, dict):
                    for possible in shapes(child):
                        policy.budget.charge(len(fields))
                        yield {**cast(JsonObject, expression_shape(value)), key: possible}
        elif isinstance(value.get("array"), list):
            items = cast(list[JsonValue], value["array"])
            for index, child in enumerate(items):
                if isinstance(child, dict):
                    for possible in shapes(child):
                        policy.budget.charge(len(items))
                        candidate = cast(list[JsonValue], expression_shape(value))
                        candidate[index] = possible
                        yield candidate
        elif isinstance(value.get("op"), dict):
            arguments = cast(JsonObject, value["op"]).get("args")
            if isinstance(arguments, list):
                for argument in arguments:
                    if isinstance(argument, dict):
                        yield from shapes(argument)
            elif contains_literal(value):
                raise _Failure("INVALID_INSTANCE")
        elif contains_literal(value):
            raise _Failure("INVALID_INSTANCE")

    for possible in shapes(expression):
        policy.check(schema, possible)
