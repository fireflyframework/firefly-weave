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

"""Secret admission for authoring, including incomplete drafts; no graph execution."""

from collections.abc import Iterator, Sequence
from typing import cast

from firefly_weave.compiler.catalog import CatalogSnapshot, ResourceKind
from firefly_weave.compiler.expressions import measure_value
from firefly_weave.compiler.platform_catalog import platform_schema_bundle
from firefly_weave.compiler.schema_profile import SchemaLimits
from firefly_weave.compiler.schemas import (
    Documents,
    _Budget,
    _Failure,
    check_total,
    pattern_total,
    shared_checks,
    timed,
    total_issue,
)
from firefly_weave.contracts.values import JsonObject, JsonValue
from firefly_weave.operations.redaction import Classification


def contains_literal(value: JsonValue) -> bool:
    if isinstance(value, dict):
        return "literal" in value or any(contains_literal(v) for v in value.values())
    return isinstance(value, list) and any(contains_literal(v) for v in value)


class _Shapes:
    """The values that a binding may have, as far as it shows them; they share the parts they have in common."""

    def __init__(self, budget: _Budget) -> None:
        self.budget = budget
        # What each expression is without choosing an operand, by its identity: they all live as long as the binding.
        self.known: dict[int, JsonValue] = {}

    def whole(self, expression: JsonObject) -> JsonValue:
        if id(expression) not in self.known:
            self.known[id(expression)] = self._whole(expression)
        return self.known[id(expression)]

    def _whole(self, expression: JsonObject) -> JsonValue:
        if "literal" in expression:
            return expression["literal"]
        fields, items = expression.get("object"), expression.get("array")
        if isinstance(fields, dict):
            return {key: self.whole(child) if isinstance(child, dict) else None for key, child in fields.items()}
        if isinstance(items, list):
            return [self.whole(child) if isinstance(child, dict) else None for child in items]
        # Every expression produces a present value; unknown nested structure is checked at runtime.
        return None

    def each(self, expression: JsonObject) -> Iterator[JsonValue]:
        self.budget.charge()
        whole = self.whole(expression)
        yield whole
        if "literal" in expression:
            return
        fields, items, operation = expression.get("object"), expression.get("array"), expression.get("op")
        if isinstance(fields, dict):
            named = cast(JsonObject, whole)
            for key, child in fields.items():
                if isinstance(child, dict):
                    for possible in self.each(child):
                        self.budget.charge(len(fields))
                        yield whole if possible is named[key] else {**named, key: possible}
        elif isinstance(items, list):
            listed = cast(list[JsonValue], whole)
            for index, child in enumerate(items):
                if isinstance(child, dict):
                    for possible in self.each(child):
                        self.budget.charge(len(items))
                        yield (
                            whole if possible is listed[index] else [*listed[:index], possible, *listed[index + 1 :]]
                        )
        elif isinstance(operation, dict) and isinstance(operation.get("args"), list):
            # Retain visible alternatives/operands without evaluating unknown references.
            for argument in cast(list[JsonValue], operation["args"]):
                if isinstance(argument, dict):
                    yield from self.each(argument)
        elif contains_literal(expression):
            raise _Failure("INVALID_INSTANCE")


def admit_binding(
    schema: JsonObject, expression: JsonObject, bundle: dict[str, JsonObject], limits: SchemaLimits
) -> None:
    check_binding(Classification(schema, bundle, limits), schema, expression)


def check_binding(policy: Classification, schema: JsonObject, expression: JsonObject) -> None:
    """Check every value that a binding may have."""
    shapes = _Shapes(policy.budget)
    whole = shapes.whole(expression)
    # What checking the whole value costs each time that it comes back, which isn't done again.
    again: int | None = None
    for possible in shapes.each(expression):
        if possible is not whole:
            policy.check(schema, possible)
        elif again is not None:
            policy.budget.count(again)
        else:
            before, compiled = policy.budget.work, sum(policy.budget.costs.values())
            policy.check(schema, possible)
            again = policy.budget.work - before - (sum(policy.budget.costs.values()) - compiled)


def admit_authoring(
    document: JsonObject,
    catalog: CatalogSnapshot,
    *,
    unresolved_literals: bool = True,
    incomplete: bool = False,
    total: bool = False,
) -> None:
    """Unresolved declarations are editable; ambiguous payload-bearing bindings are not.

    With a ``total``, the whole definition has the limits of one compile, so a draft over them isn't saved. Without it,
    as for a saved draft that is read, it only has those of time.
    """
    limits = SchemaLimits()
    with pattern_total(limits), shared_checks(), check_total(limits, counted=total), timed():
        _admit(document, _Admission(catalog, limits), unresolved_literals=unresolved_literals, incomplete=incomplete)


def admit_stored(documents: Sequence[JsonObject], catalog: CatalogSnapshot, *, needs_first: bool = False) -> list[bool]:
    """Whether each stored draft can be read, as ``admit_authoring`` reads one, with one total of time for them all.

    Drafts saved before the limits of one definition can each take its whole CPU time to read. A page of drafts or an
    export shares that time: once it is spent, the documents left are not read and answer as unreadable. With
    ``needs_first``, the others are of no use when the first can't be read, as for an export, which is refused when its
    newest revision can't be read: they are then not read either, and answer as unreadable.
    """
    readable: list[bool] = []
    with check_total(SchemaLimits(), counted=False):
        for document in documents:
            if total_issue() is not None or (needs_first and readable and not readable[0]):
                readable.append(False)
                continue
            try:
                admit_authoring(document, catalog, incomplete=True)
            except (_Failure, ValueError):
                readable.append(False)
            else:
                # A check that reached the shared time is not read as a pass, whatever it answered.
                readable.append(total_issue() is None)
    return readable


class _Admission:
    """A catalog as admission reads it: its schemas with the platform's, and each definition once."""

    def __init__(self, catalog: CatalogSnapshot, limits: SchemaLimits) -> None:
        self.catalog, self.limits = catalog, limits
        # Platform schemas resolve here as they do in the analysis; a catalog's own schema under a platform name wins
        # here and is refused by the analysis.
        self.bundle = Documents(
            platform_schema_bundle() | {name: value.value for name, value in catalog.schemas.items()}
        )
        self.definitions: dict[tuple[ResourceKind, str], JsonObject | None] = {}

    def definition(self, kind: ResourceKind, reference: JsonValue) -> JsonObject | None:
        key = kind, str(reference)
        if key not in self.definitions:
            resource = self.catalog.resolve(*key)
            self.definitions[key] = resource.definition.value if resource else None
        return self.definitions[key]

    def spec(self, kind: ResourceKind, reference: JsonValue) -> JsonObject | None:
        definition = self.definition(kind, reference)
        return None if definition is None else cast(JsonObject, definition.get("spec", {}))


def _admit(
    document: JsonObject, known: _Admission, *, unresolved_literals: bool = True, incomplete: bool = False
) -> None:
    measure_value(document)
    bundle = known.bundle

    def schema(value: JsonValue) -> None:
        if not isinstance(value, dict):
            return
        try:
            Classification(value, bundle, known.limits).literals()
        except _Failure as error:
            # A declaration-only unresolved reference has no stored operand to classify.
            if error.code == "INVALID_REF" and not any_literals(value):
                return
            raise

    def binding(target: JsonValue, expression: JsonValue) -> None:
        if not isinstance(expression, dict) or (incomplete and not contains_literal(expression)):
            return
        if not isinstance(target, dict):
            if unresolved_literals and contains_literal(expression):
                raise _Failure("INVALID_REF")
            return
        try:
            admit_binding(target, expression, bundle, known.limits)
        except _Failure as error:
            if error.code == "INVALID_REF" and (not unresolved_literals or not contains_literal(expression)):
                return
            raise

    def action(uses: JsonValue, bound: JsonValue) -> None:
        """Admit what a step gives to its action, by the action's own schema and by the one of what implements it."""
        spec = known.spec("Action", uses) or {}
        binding(spec.get("inputSchema"), bound)
        implementation = spec.get("implementation", {})
        secondary = None
        if isinstance(implementation, dict) and implementation.get("kind") == "worker":
            reference = f"{implementation.get('taskType')}@{implementation.get('taskVersion')}"
            task = known.definition("TaskCapability", reference)
            secondary = task.get("inputSchema") if task else None
        elif isinstance(implementation, dict) and implementation.get("kind") == "connector":
            connector = known.definition("Connector", implementation.get("uses", ""))
            if connector:
                actions = cast(JsonObject, cast(JsonObject, connector["spec"])["actions"])
                descriptor = actions.get(str(implementation.get("action", "")))
                if isinstance(descriptor, dict):
                    secondary = descriptor.get("inputSchema")
        binding(secondary, bound)

    def walk(value: JsonValue) -> None:
        if isinstance(value, list):
            for item in value:
                walk(item)
        elif isinstance(value, dict):
            for key, child in value.items():
                if key in {"inputSchema", "outputSchema", "payloadSchema", "formSchema", "authSchema", "configSchema"}:
                    schema(child)
                elif key not in {"literal", "default", "examples", "const", "enum"}:
                    walk(child)
            if value.get("kind") == "llm":
                spec = document.get("spec")
                profiles = spec.get("llmProfiles") if isinstance(spec, dict) else None
                profile = profiles.get(str(value.get("profile", ""))) if isinstance(profiles, dict) else None
                fields: JsonObject = {}
                for name in ("prompt", "context"):
                    if isinstance(value.get(name), dict):
                        fields[name] = value[name]
                if isinstance(profile, dict):
                    fields["profile"] = {"literal": profile}
                # Its fields are walked above, so the action that it calls is only bound.
                action(value.get("uses"), {"object": fields})
            if value.get("kind") == "action" and "with" in value:
                action(value.get("uses", ""), value["with"])
            if value.get("kind") == "decisionTable" and "with" in value:
                spec = known.spec("DecisionTable", value.get("uses", "")) or {}
                binding(spec.get("inputSchema"), value["with"])
            if value.get("kind") == "callWorkflow" and "with" in value:
                spec = known.spec("Workflow", value.get("uses", "")) or {}
                binding(spec.get("inputSchema"), value["with"])
            if value.get("kind") == "DecisionTable" and isinstance(value.get("spec"), dict):
                spec = cast(JsonObject, value["spec"])
                output = spec.get("outputSchema")
                row_output = (
                    output.get("items") if isinstance(output, dict) and spec.get("hitPolicy") == "collect" else output
                )
                rules = spec.get("rules")
                if isinstance(rules, list):
                    for rule in rules:
                        if isinstance(rule, dict):
                            binding(row_output, rule.get("output"))
                if "defaultOutput" in spec:
                    binding(output, spec["defaultOutput"])
            if "output" in value and "outputSchema" in value:
                binding(value["outputSchema"], value["output"])
            if value.get("kind") == "connector" and "config" in value:
                connector_spec = known.spec("Connector", value.get("uses", ""))
                actions = cast(JsonObject, (connector_spec or {}).get("actions", {}))
                descriptor = actions.get(str(value.get("action", "")), {})
                target = (
                    descriptor.get("configSchema", {})
                    if isinstance(descriptor, dict) and connector_spec is not None
                    else None
                )
                binding(target, {"literal": value["config"]})

    walk(document)


def any_literals(value: JsonValue) -> bool:
    if isinstance(value, dict):
        return any(k in value for k in ("default", "examples", "const", "enum")) or any(
            any_literals(v) for v in value.values()
        )
    return isinstance(value, list) and any(any_literals(v) for v in value)


def admit_artifact(executable: JsonObject) -> None:
    """Recheck imported schemas and visible bindings without trusting envelope hashes.

    Each schema and binding has a budget of its own, as when the artifact was compiled, and all of them have no total of
    work or time, so a published artifact keeps loading.
    """
    with shared_checks():
        _admit_artifact(executable)


def _admit_artifact(executable: JsonObject) -> None:
    from firefly_weave.compiler.catalog import CatalogResource, FrozenDocument

    resources = {}
    for dependency in cast(list[JsonObject], executable["dependencies"]):
        resource = CatalogResource(
            cast(ResourceKind, dependency["kind"]),
            cast(str, dependency["reference"]),
            FrozenDocument.from_value(cast(JsonObject, dependency["document"])),
        )
        resources[(resource.kind, resource.reference)] = resource
    catalog = CatalogSnapshot(resources, {})
    known = _Admission(catalog, SchemaLimits())
    bundle = Documents({name: value.value for name, value in catalog.schemas.items()})
    for value in cast(JsonObject, executable["schemas"]).values():
        Classification(cast(JsonObject, value), bundle, known.limits).literals()
    for resource in catalog.resources.values():
        if resource.kind == "Schema":
            Classification(resource.definition.value, bundle, known.limits).literals()
        elif resource.kind == "Workflow":
            # A called workflow is an interface: its steps were admitted when it was published.
            spec = cast(JsonObject, resource.definition.value["spec"])
            interface = {key: spec[key] for key in ("inputSchema", "outputSchema")}
            _admit({"kind": "Workflow", "spec": interface}, known)
        else:
            _admit(resource.definition.value, known)
    if "spec" in executable:
        _admit({"kind": executable["kind"], "spec": executable["spec"]}, known)
    graph = executable.get("graph")
    if isinstance(graph, dict):
        schemas = cast(JsonObject, executable["schemas"])
        for node in cast(list[JsonObject], graph["nodes"]):
            # The confirm, cancel and compensate of a step inside a transaction bind their own inputs.
            participation = node.get("txn")
            phases = cast(JsonObject, participation.get("phases", {})) if isinstance(participation, dict) else {}
            for phase in phases.values():
                phase = cast(JsonObject, phase)
                kind = "Action" if phase["kind"] == "action" else "Workflow"
                used = next(r for r in resources.values() if r.kind == kind and r.digest == phase["dependency"])
                _admit({"kind": phase["kind"], "uses": used.reference, "with": phase["with"]}, known)
            if node["kind"] == "action":
                action = next(r for r in resources.values() if r.kind == "Action" and r.digest == node["dependency"])
                _admit({"kind": "action", "uses": action.reference, "with": node["with"]}, known)
            elif node["kind"] == "decisionTable":
                table = next(
                    r for r in resources.values() if r.kind == "DecisionTable" and r.digest == node["dependency"]
                )
                _admit({"kind": "decisionTable", "uses": table.reference, "with": node["with"]}, known)
            elif node["kind"] == "callWorkflow":
                called = next(r for r in resources.values() if r.kind == "Workflow" and r.digest == node["dependency"])
                _admit({"kind": "callWorkflow", "uses": called.reference, "with": node["with"]}, known)
            elif node["kind"] == "end":
                admit_binding(
                    cast(JsonObject, schemas[cast(str, executable["outputSchema"])]),
                    cast(JsonObject, node["output"]),
                    bundle,
                    known.limits,
                )
