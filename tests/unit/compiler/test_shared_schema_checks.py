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

"""What one admission or compile shares between its schemas changes no answer, and each document is checked once."""

import copy
import gc
import json
import runpy
import tracemalloc
from bisect import bisect_left
from collections import Counter
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from functools import partial
from pathlib import Path
from typing import Any

import pytest
import regex
import schema_reference
import yaml
from hypothesis import HealthCheck, example, given, settings
from hypothesis import strategies as st

from firefly_weave.compiler import admission, schemas
from firefly_weave.compiler.admission import admit_authoring
from firefly_weave.compiler.api import compile_source, import_artifact, validate_authoring, validate_source
from firefly_weave.compiler.catalog import CatalogSnapshot
from firefly_weave.compiler.platform_catalog import platform_event_view, platform_references
from firefly_weave.compiler.schema_profile import SchemaLimits
from firefly_weave.compiler.typecheck import check_compatibility
from firefly_weave.contracts.definitions import load_definition
from firefly_weave.contracts.values import JsonObject, JsonValue
from firefly_weave.operations import redaction
from firefly_weave.operations.redaction import Classification

EMPTY = CatalogSnapshot.empty()
PLATFORM = "weave.platform-event-v1"


def workflow(steps: list[JsonValue], **spec: JsonValue) -> JsonObject:
    defaults: JsonObject = {"inputSchema": {"type": "object"}, "outputSchema": {}, "output": {"literal": 1}}
    metadata: JsonObject = {"name": "orders", "version": "1.0.0"}
    return {
        "apiVersion": "weave/v1alpha1",
        "kind": "Workflow",
        "metadata": metadata,
        "spec": {**defaults, "steps": steps, **spec},
    }


def waits(payloads: list[JsonObject]) -> list[JsonValue]:
    return [
        {"id": f"s{i}", "kind": "signal", "name": f"n{i}", "timeoutSeconds": 30, "payloadSchema": payload}
        for i, payload in enumerate(payloads)
    ]


def titled(count: int) -> JsonObject:
    return workflow(waits([{"type": "object", "title": f"t{i}"} for i in range(count)]))


def text_of(value: JsonValue) -> str:
    return json.dumps(value, sort_keys=True)


@pytest.fixture
def checked(monkeypatch) -> Counter[str]:
    """How often each document was checked against the metaschema."""
    found: Counter[str] = Counter()
    real = schemas.Draft202012Validator.check_schema

    def check(root: JsonObject) -> None:
        found[text_of(root)] += 1
        real(root)

    monkeypatch.setattr(schemas.Draft202012Validator, "check_schema", staticmethod(check))
    return found


@contextmanager
def plainly() -> Iterator[None]:
    """Every schema prepared on its own, by the reference."""

    class Plain(Classification):
        def __init__(self, schema: JsonObject, bundle: dict[str, JsonObject], limits: SchemaLimits) -> None:
            self.__dict__.update(schema_reference.classified(schema, bundle, limits).__dict__)

        literals = schema_reference.literals

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(schemas, "_prepare", schema_reference.prepare)
        patch.setattr(redaction, "Classification", Plain)
        patch.setattr(admission, "Classification", Plain)
        yield


def outcome(call: Callable[[], object]) -> object:
    try:
        return call()
    except schemas._Failure as failure:
        return failure.code, failure.path, failure.message
    except ValueError as error:
        return type(error).__name__, str(error)


def answers(document: JsonObject, catalog: CatalogSnapshot = EMPTY) -> list[object]:
    """What the platform says of a document: its admission as a draft, its compile and its artifact, loaded again."""
    compiled = compile_source(document, format="object", catalog=catalog)
    found: list[object] = [
        outcome(lambda: admit_authoring(document, catalog, incomplete=True)),
        compiled.to_bytes(),
        validate_source(document, format="object").to_bytes(),
        validate_authoring(document, format="object").to_bytes(),
    ]
    if compiled.artifact is not None:
        value = json.loads(compiled.artifact.to_bytes())
        found.append(outcome(lambda: admission.admit_artifact(value["executable"])))
    return found


class TestEachDocumentIsCheckedOnce:
    @pytest.mark.parametrize("count", [50, 1_000])
    def test_an_admission(self, checked, count):
        document = titled(count)
        admit_authoring(document, EMPTY, incomplete=True)
        own = [text_of(step["payloadSchema"]) for step in document["spec"]["steps"]]
        others = [text_of(value) for value in ({"type": "object"}, {}, platform_event_view())]
        assert checked == Counter([*own, *others])

    @pytest.mark.parametrize("count", [50, 1_000])
    def test_a_compile(self, checked, count):
        document = titled(count)
        assert compile_source(document, format="object", catalog=EMPTY).ok
        own = [text_of(step["payloadSchema"]) for step in document["spec"]["steps"]]
        others = [text_of(value) for value in ({"type": "object"}, {}, platform_event_view())]
        contract = text_of(schemas.contract_schema("workflow"))
        assert checked == Counter([*own, *others, contract])

    def test_a_document_with_the_same_content_is_the_same_document(self, checked):
        a: JsonObject = {"type": "object", "title": "a"}
        admit_authoring(workflow(waits([a, {"title": "a", "type": "object"}])), EMPTY)
        assert checked[text_of(a)] == 1
        # 1 and 1.0 are not the same document, and neither are 1 and true.
        admit_authoring(workflow(waits([{"const": 1}, {"const": 1.0}, {"const": True}])), EMPTY)
        assert [checked[f'{{"const": {value}}}'] for value in ("1", "1.0", "true")] == [1, 1, 1]

    def test_the_schemas_of_the_catalog(self, checked):
        shared: dict[str, JsonObject] = {f"s{i}": {"title": f"shared {i}"} for i in range(20)}
        catalog = CatalogSnapshot.from_definitions([], schema_bundle=shared)
        compile_source(titled(10), format="object", catalog=catalog)
        assert [checked[text_of(value)] for value in shared.values()] == [1] * 20

    def test_a_loaded_artifact(self, checked):
        artifact = compile_source(titled(20), format="object", catalog=EMPTY).artifact
        assert artifact is not None
        checked.clear()
        assert import_artifact(artifact.to_bytes() + b" \n").digest == artifact.digest
        assert max(checked.values()) == 1

    def test_a_call_keeps_nothing_for_the_next(self, checked):
        for _ in range(2):
            admit_authoring(titled(2), EMPTY)
        assert set(checked.values()) == {2}

    def test_nothing_is_kept_after_an_error(self, checked):
        for _ in range(2):
            with pytest.raises(schemas._Failure):
                admit_authoring(workflow(waits([{"type": "nonsense"}])), EMPTY)
        assert checked['{"type": "nonsense"}'] == 2
        assert schemas._shared.get() is None

    def test_an_unresolved_reference_is_answered_without_the_bundle(self, checked):
        admit_authoring(workflow(waits([{"$ref": "nothere"}] * 300)), EMPTY)
        assert checked[text_of(platform_event_view())] == 1
        assert sum(checked.values()) == 3

    def test_schemas_that_fail_by_the_bundle_check_it_once(self, checked):
        bundle: dict[str, JsonObject] = {"bad": {"type": "nonsense"}}
        with schemas.shared_checks():
            for i in range(5):
                found = schemas.validate_schema({"title": str(i)}, bundle)
                assert [(issue.code, issue.path) for issue in found] == [("WV-SCHEMA-INVALID_SCHEMA", "/type")]
        assert checked['{"type": "nonsense"}'] == 1

    def test_a_bundle_is_walked_once(self, monkeypatch):
        walked: list[object] = []
        real = Classification._walk
        monkeypatch.setattr(Classification, "_walk", lambda *call: walked.append(call[1]) or real(*call))
        bundle: dict[str, JsonObject] = {"a": {"title": "a"}, "b": {"title": "b"}}
        with schemas.shared_checks():
            for i in range(5):
                assert schemas.validate_schema({"title": str(i)}, bundle) == ()
        assert walked.count(("a", "b")) == 1
        assert walked.count(("",)) == 5


def again(value: JsonValue) -> JsonValue:
    """Another object with the same content."""
    return json.loads(json.dumps(value))


class TestEachSchemaIsPreparedOnce:
    @pytest.fixture
    def prepared(self, monkeypatch) -> Counter[str]:
        """How often each schema was prepared."""
        found: Counter[str] = Counter()
        real = schemas._walk_document

        def walk(name: str, root: JsonObject, *call: Any, **more: Any) -> None:
            if not name:
                found[text_of(root)] += 1
            real(name, root, *call, **more)

        monkeypatch.setattr(schemas, "_walk_document", walk)
        return found

    @pytest.fixture
    def compiled(self, monkeypatch) -> Counter[str]:
        """How often each pattern was compiled."""
        found: Counter[str] = Counter()
        real = regex.compile

        def count(pattern: str, *call: Any) -> regex.Pattern[str]:
            found[pattern] += 1
            return real(pattern, *call)

        monkeypatch.setattr(schemas.regex, "compile", count)
        return found

    def calls(self, count: int) -> list[JsonValue]:
        call: JsonObject = {"kind": "action", "uses": "send@1.0.0", "with": {"object": {"a": {"literal": 1}}}}
        return [{**call, "id": f"c{i}"} for i in range(count)]

    def test_the_schema_that_many_steps_bind_to(self, prepared):
        target: JsonObject = {"properties": {"a": {"type": "integer"}}}
        catalog = CatalogSnapshot.from_definitions(
            [load_definition(action(target))], tasks=[{**TASK, "inputSchema": target}]
        )
        admit_authoring(workflow(self.calls(50)), catalog, incomplete=True)
        assert prepared[text_of(target)] == 1

    def test_the_same_schema_of_many_steps(self, prepared, monkeypatch):
        walked: list[object] = []
        real = Classification._walk
        monkeypatch.setattr(Classification, "_walk", lambda *call: walked.append(call[1]) or real(*call))
        document = again(workflow(waits([{"title": "a"}] * 50)))
        admit_authoring(document, EMPTY, incomplete=True)
        assert prepared == Counter([text_of({"title": "a"}), text_of({"type": "object"}), "{}"])
        assert walked.count(("",)) == 3

    def test_the_two_schemas_of_a_comparison_of_many_values(self, prepared):
        source: JsonObject = {"enum": [f"v{i}" for i in range(50)]}
        with schemas.shared_checks():
            assert check_compatibility(source, {"type": "string", "minLength": 2}, {"a": {}}) == "compatible"
        assert set(prepared.values()) == {1}
        assert len(prepared) == 2

    def test_a_schema_that_fails_fails_again(self, prepared):
        bad: JsonObject = {"properties": {"a": {"madeUp": 1}}}
        bundle: dict[str, JsonObject] = {"b": {}}
        with schemas.shared_checks():
            found = [schemas.validate_schema(value, bundle) for value in (bad, bad, again(bad))]
            (kept,) = schemas._shared.get().bundles.values()
            # Nothing of the check that failed is kept with its answer.
            assert [each.failure.__traceback__ for each in kept.prepared.values()] == [None]
        assert {(issue.code, issue.path) for (issue,) in found} == {
            ("WV-SCHEMA-UNSUPPORTED_KEYWORD", "/properties/a/madeUp")
        }
        assert prepared[text_of(bad)] == 1

    def test_a_literal_that_fails_fails_again(self):
        secret: JsonObject = {"default": 1, "x-secret": True}
        bundle: dict[str, JsonObject] = {"b": {}}
        with schemas.shared_checks():
            found = [schemas.validate_schema(value, bundle) for value in (secret, secret, again(secret))]
            (kept,) = schemas._shared.get().bundles.values()
            assert [each.literals.__traceback__ for each in kept.prepared.values()] == [None]
        assert [[issue.code for issue in issues] for issues in found] == [["WV-SCHEMA-SECRET_VALUE"]] * 3

    def test_other_limits_and_the_contracts_of_the_platform_are_prepared_apart(self):
        bundle = schemas.Documents({"a": {"properties": {"x": {}, "y": {}}}})
        tiny = SchemaLimits(max_schema_nodes=3)
        choice: JsonObject = {"discriminator": {"propertyName": "kind"}}
        with schemas.shared_checks():
            for _ in range(2):
                assert schemas.validate_schema({}, bundle) == ()
                assert [i.code for i in schemas.validate_schema({}, bundle, limits=tiny)] == [
                    "WV-SCHEMA-RESOURCE_LIMIT"
                ]
                assert [i.code for i in schemas._payload(choice, 1, bundle, SchemaLimits())] == [
                    "WV-SCHEMA-UNSUPPORTED_KEYWORD"
                ]
                assert schemas._payload(choice, 1, bundle, SchemaLimits(), trusted=True) == ()

    def test_what_evaluates_payloads_is_made_once(self, monkeypatch):
        schemas.contract_schema("workflow")
        made: list[object] = []
        real = schemas.validators.extend
        monkeypatch.setattr(schemas.validators, "extend", lambda *call, **more: made.append(1) or real(*call, **more))
        schemas._validator.cache_clear()
        for value in ("a", 1, "a" * 200):
            schemas.validate_payload({"type": "string", "pattern": "^a"}, value, {})
            schemas.payload_issues({"type": "string", "pattern": "^a"}, value, {})
            schemas.validate_contract_payload("workflow", value)
        assert len(made) == 2

    def test_each_payload_has_a_budget_of_its_own(self):
        schema: JsonObject = {"items": {"type": "integer"}}
        limits = SchemaLimits(max_validation_work=200)
        answers = [schemas.validate_payload(schema, [1] * count, {}, limits=limits) for count in (5, 150, 5, 150, 5)]
        assert [[issue.code for issue in each] for each in answers] == [
            [],
            ["WV-SCHEMA-RESOURCE_LIMIT"],
            [],
            ["WV-SCHEMA-RESOURCE_LIMIT"],
            [],
        ]
        assert schemas.payload_issues(schema, [1] * 150, {}, limits=limits) is None
        assert schemas.payload_issues(schema, ["a"] * 40, {}, limits=limits) == [
            (f"/{i}", "type") for i in sorted(range(32), key=str)
        ]
        with pytest.raises(LookupError):
            schemas._evaluated.get()

    def test_each_pattern_is_compiled_once(self, compiled):
        patterns: list[JsonValue] = [{"pattern": f"^{i}a"} for i in range(9)]
        target: JsonObject = {"allOf": patterns, "patternProperties": {"^x": {}}}
        catalog = CatalogSnapshot.from_definitions([load_definition(action(target))], tasks=[TASK])
        document = workflow([*self.calls(5), *waits([{"allOf": patterns, "title": "b"}])])
        admit_authoring(document, catalog, incomplete=True)
        assert set(compiled.values()) == {1}
        assert {"^x", *(f"^{i}a" for i in range(9))} <= set(compiled)

    def test_many_bindings_to_a_few_actions_with_many_patterns(self, compiled, prepared):
        targets: list[JsonObject] = [
            {"allOf": [{"pattern": f"{a}x{i}" + "(?:[a-z]|b)" * 20} for i in range(12)]} for a in range(7)
        ]
        definitions = []
        for number, target in enumerate(targets):
            value = action(target)
            value["metadata"]["name"] = f"send{number}"
            definitions.append(load_definition(value))
        catalog = CatalogSnapshot.from_definitions(definitions, tasks=[TASK])
        compiled.clear()
        steps: list[JsonValue] = [
            {"kind": "action", "uses": f"send{i % 7}@1.0.0", "with": {"literal": 1}} for i in range(84)
        ]
        admit_authoring({"kind": "Workflow", "x": steps}, catalog, incomplete=True, total=True)
        assert [compiled[each["pattern"]] for target in targets for each in target["allOf"]] == [1] * 84
        assert [prepared[text_of(target)] for target in targets] == [1] * 7

    def test_many_bindings_to_an_action_with_a_long_description(self, prepared):
        target: JsonObject = {"description": "é" * 460_000}
        catalog = CatalogSnapshot.from_definitions([load_definition(action(target))], tasks=[TASK])
        step: JsonObject = {"kind": "action", "uses": "send@1.0.0", "with": {"literal": 1}}
        admit_authoring({"kind": "Workflow", "x": [step] * 6_000}, catalog, incomplete=True, total=True)
        assert prepared[text_of(target)] == 1

    def test_what_a_reference_leads_to_in_a_bundle_is_a_schema(self):
        bundle: dict[str, JsonObject] = {"a": {"const": {"type": "integer"}, "items": {"title": "i"}}}
        with schemas.shared_checks():
            assert schemas.validate_schema({"$ref": "a#/items"}, bundle) == ()
            found = [schemas.validate_schema({"$ref": ref}, bundle) for ref in ("a#/const", "a#/nothere", "a#/const/x")]
        assert [(issue.code, issue.path) for (issue,) in found] == [("WV-SCHEMA-INVALID_REF", "/$ref")] * 3

    def test_a_pattern_answers_by_its_limits(self):
        with schemas.shared_checks():
            for limit in (3, 4, 3):
                found = schemas.validate_schema({"pattern": "abcd"}, {}, limits=SchemaLimits(max_pattern_length=limit))
                assert bool(found) == (limit == 3)
            for title, limit in (("a", 12), ("b", 1_000), ("c", 12)):
                found = schemas.validate_schema(
                    {"pattern": "a{20}", "title": title}, {}, limits=SchemaLimits(max_validation_work=limit)
                )
                assert [(i.code, i.path) for i in found] == [("WV-SCHEMA-RESOURCE_LIMIT", "/pattern")] * (limit == 12)

    @pytest.mark.parametrize("marked", [0, 1])
    def test_the_same_reference_of_two_schemas_leads_to_each_one(self, marked):
        pair: list[JsonObject] = [
            {"allOf": [{"$ref": "#/$defs/x"}], "$defs": {"x": {"title": str(i)}}, "default": 1} for i in range(2)
        ]
        pair[marked]["$defs"] = {"x": {"x-secret": True}}
        bundle: dict[str, JsonObject] = {"b": {}}
        with schemas.shared_checks():
            found = [[issue.code for issue in schemas.validate_schema(each, bundle)] for each in pair]
            assert [bool(issues) for issues in found] == [marked == 0, marked == 1]
            for each, refused in zip(pair, found, strict=True):
                if refused:
                    with pytest.raises(schemas._Failure, match="SECRET_VALUE"):
                        redaction.classify(each, 1, bundle)
                else:
                    redaction.classify(each, 1, bundle)

    def test_a_bundle_that_is_refused_is_expanded_once(self, monkeypatch):
        expanded: list[tuple[str, ...]] = []
        real = schemas._Expansion.add
        monkeypatch.setattr(
            schemas._Expansion, "add", lambda self, names: expanded.append(tuple(names)) or real(self, names)
        )
        bundle: dict[str, JsonObject] = {"a": {"$ref": "b"}, "b": {"$ref": "a"}}
        with schemas.shared_checks():
            for i in range(5):
                (found,) = schemas.validate_schema({"title": str(i)}, bundle)
                assert (found.code, found.path) == ("WV-SCHEMA-RECURSIVE_REF", "")
        # Each schema is expanded with it, to name the place.
        assert Counter(expanded) == Counter({("a", "b"): 1, ("", "a", "b"): 5})

    def test_the_documents_of_a_bundle_are_read_once(self):
        reads: list[str] = []

        class Read(schemas.Documents):
            def __iter__(self) -> Iterator[str]:
                reads.append("iter")
                return super().__iter__()

            def keys(self) -> Any:
                reads.append("keys")
                return super().keys()

            def items(self) -> Any:
                reads.append("items")
                return super().items()

            def values(self) -> Any:
                reads.append("values")
                return super().values()

        bundle = Read({f"s{i}": {} for i in range(50)})
        target: JsonObject = {"properties": {"a": {"$ref": "s1"}}}
        counts = []
        with schemas.shared_checks():
            for i in range(20):
                assert schemas.validate_schema({"title": str(i), "$ref": "s0"}, bundle) == ()
                redaction.classify(target, {"a": 1}, bundle)
                counts.append(len(reads))
        assert len(set(counts)) == 1

    def test_a_bundle_over_the_limits_is_measured_once(self, monkeypatch):
        measured: list[set[str]] = []
        real = schemas._measure
        monkeypatch.setattr(
            schemas, "_measure", lambda value, **limits: measured.append(set(value)) or real(value, **limits)
        )
        bundle: dict[str, JsonObject] = {"a": {"properties": {f"p{i}": {} for i in range(30)}}}
        limits = SchemaLimits(max_schema_nodes=20)
        with schemas.shared_checks():
            for i in range(5):
                (found,) = schemas.validate_schema({"title": str(i)}, bundle, limits=limits)
                assert found.code == "WV-SCHEMA-RESOURCE_LIMIT"
        assert measured.count({"a"}) == 1
        assert measured.count({""}) == 5
        assert len(measured) == 6

    @pytest.mark.parametrize("nodes", [4, 5, 6, 7, 30])
    def test_a_value_of_a_bundle_that_is_no_json_answers_by_what_comes_first(self, nodes):
        bundle: dict[str, JsonObject] = {"a": {"title": "a", "default": 2**60, "enum": [1]}}
        limits = SchemaLimits(max_schema_nodes=nodes)
        found: list[JsonObject] = [{}, {"title": "a"}]
        expected = [classified(lambda s=s: Plain(s, bundle, limits)) for s in found]
        with schemas.shared_checks():
            assert [classified(lambda s=s: Classification(s, bundle, limits)) for s in found] == expected

    def test_a_document_joins_a_bundle_and_none_is_replaced_or_removed(self):
        bundle = schemas.Documents({"a": {}})
        with schemas.shared_checks():
            assert [i.code for i in schemas.validate_schema({"$ref": "b"}, bundle)] == ["WV-SCHEMA-INVALID_REF"]
            bundle["b"] = {"type": "nonsense"}
            assert [i.code for i in schemas.validate_schema({"$ref": "b"}, bundle)] == ["WV-SCHEMA-INVALID_SCHEMA"]
        with pytest.raises(ValueError):
            bundle["a"] = {"title": "b"}
        changes: list[Callable[[], object]] = [
            lambda: bundle.__delitem__("a"),
            lambda: bundle.__ior__({"a": {}}),
            bundle.clear,
            lambda: bundle.pop("a"),
            bundle.popitem,
            lambda: bundle.setdefault("a", {}),
            lambda: bundle.update({"a": {}}),
        ]
        for change in changes:
            with pytest.raises(TypeError):
                change()
        assert bundle == {"a": {}, "b": {"type": "nonsense"}} == copy.deepcopy(bundle)

    def test_what_a_call_keeps_is_bounded(self, prepared, monkeypatch):
        def weigh(bundle: schemas._Bundle) -> int:
            assert len(bundle.identities) == len(bundle.prepared)
            assert bundle.weight == sum(kept.weight for kept in bundle.prepared.values())
            return bundle.weight

        monkeypatch.setattr(schemas._Bundle, "KEPT", 1_000)
        bundle = schemas.Documents({"a": {}})
        first: JsonObject = {"title": "first"}
        with schemas.shared_checks():
            for i in range(50):
                assert schemas.validate_schema({"title": str(i)}, bundle) == ()
                assert schemas.validate_schema(again(first), bundle) == ()
            (kept,) = schemas._shared.get().bundles.values()
            assert 0 < weigh(kept) <= 1_000
            # What is used is kept.
            assert prepared[text_of(first)] == 1
            assert schemas.validate_schema({"title": "0"}, bundle) == ()
        assert prepared[text_of({"title": "0"})] == 2
        assert prepared[text_of({"title": "49"})] == 1


class TestTheMemoryOfAWalk:
    """Where a node is costs the same however long the names above it are."""

    NAME = "n" * 20_000

    def wide(self, leaf: JsonObject, name: str = NAME) -> JsonObject:
        return {"properties": {name: {"properties": {f"p{i}": copy.copy(leaf) for i in range(500)}}}}

    def peak(self, call: Callable[[], object]) -> int:
        """The most memory that a call has at a time, in bytes."""
        call()
        gc.collect()
        tracemalloc.start()
        try:
            call()
            return tracemalloc.get_traced_memory()[1]
        finally:
            tracemalloc.stop()

    @pytest.mark.parametrize("leaf", [{}, {"items": {"allOf": [{}]}}, {"$ref": "#/$defs/d"}])
    def test_a_schema(self, leaf):
        schema: JsonObject = {**self.wide(leaf), "$defs": {"d": {}}}
        assert schemas.validate_schema(schema, {}) == ()
        assert self.peak(lambda: schemas.validate_schema(schema, {})) < 3_000_000

    def test_a_schema_that_is_reached_by_a_reference(self):
        bundle: dict[str, JsonObject] = {"a": self.wide({"items": {}})}
        schema: JsonObject = {"$ref": f"a#/properties/{self.NAME}"}
        assert schemas.validate_schema(schema, bundle) == ()
        assert self.peak(lambda: schemas.validate_schema(schema, bundle)) < 4_000_000

    def test_a_payload(self):
        schema = self.wide({"type": "integer"})
        assert self.peak(lambda: schemas.validate_payload(schema, {}, {})) < 3_000_000

    def test_the_references_to_the_platform(self):
        schema = self.wide({"items": {"$ref": f"{PLATFORM}#/properties/data"}})
        assert platform_references(schema) == {PLATFORM: f"/properties/{self.NAME}/properties/p0/items/$ref"}
        assert self.peak(lambda: platform_references(schema)) < 1_000_000

    def misplaced(self, name: str) -> JsonObject:
        """A wide schema with one unknown keyword, below ``name`` and a name that needs escaping."""
        bad = self.wide({}, name)
        bad["properties"][name]["properties"]["~a/b"] = {"items": {"madeUp": 1}}
        return bad

    def test_a_place_is_named_in_full(self):
        name = "n" * 900
        (found,) = schemas.validate_schema(self.misplaced(name), {})
        assert found.path == f"/properties/{name}/properties/~0a~1b/items/madeUp"

    def test_a_place_below_a_name_too_long_to_name_is_named_by_the_nearest_place_above(self):
        (found,) = schemas.validate_schema(self.misplaced(self.NAME), {})
        assert found.path == "/properties"


# Names, patterns and values that few enough schemas share for their checks to meet.
NAMES = st.sampled_from(["a", "b", "ab"])
VALUES = st.sampled_from([1, 1.0, True, None, "a", "ab", {"a": 1}, {"ab": {"b": 1}}, [1]])
PATTERNS = st.sampled_from(["^a", "b$", "a{3}", "(a{3}){3}", "["])
REFS = st.sampled_from(["#", "#/$defs/a", "#/properties/a", "a", "b", "c", "a#/properties/a", "b#/$defs/a", "nothere"])
LEAVES = st.one_of(
    st.just({}),
    st.builds(lambda v: {"const": v}, VALUES),
    st.builds(lambda v: {"default": v, "type": ["object", "string", "number"]}, VALUES),
    st.builds(lambda v: {"pattern": v}, PATTERNS),
    st.builds(lambda v: {"$ref": v}, REFS),
    st.sampled_from(
        [
            {"x-secret": True},
            {"writeOnly": True, "default": 1},
            {"type": "nonsense"},
            {"madeUp": 1},
            {"$schema": "https://json-schema.org/draft/2020-12/schema"},
            {"$id": "a"},
            {"format": "hostname"},
        ]
    ),
)


def containers(children: st.SearchStrategy[JsonObject]) -> st.SearchStrategy[JsonObject]:
    named = st.dictionaries(NAMES, children, max_size=3)
    listed = st.lists(children, min_size=1, max_size=3)
    return st.one_of(
        st.builds(lambda v: {"properties": v}, named),
        st.builds(lambda v, w: {"properties": v, "patternProperties": w}, named, st.dictionaries(PATTERNS, children)),
        st.builds(lambda v, w: {"properties": v, "$defs": w}, named, named),
        st.builds(lambda v: {"allOf": v}, listed),
        st.builds(lambda v: {"items": v}, children),
        st.builds(lambda v, w: {**v, "default": w}, children, VALUES),
    )


SCHEMAS = st.recursive(LEAVES, containers, max_leaves=8)
BUNDLES = st.dictionaries(st.sampled_from(["a", "b", "c"]), SCHEMAS, max_size=3)
LIMITS = st.builds(
    SchemaLimits,
    max_schema_bytes=st.sampled_from([100, 250, 1_048_576]),
    max_schema_nodes=st.sampled_from([12, 30, 10_000]),
    max_schema_depth=st.sampled_from([4, 128]),
    max_expansion_nodes=st.sampled_from([5, 15, 100_000]),
    max_ref_depth=st.sampled_from([2, 4, 64]),
    max_validation_work=st.sampled_from([20, 60, 120, 100_000]),
)
SLOW = [HealthCheck.too_slow, HealthCheck.filter_too_much, HealthCheck.data_too_large]


def classified(policy: Callable[[], Classification]) -> object:
    try:
        made = policy()
        made.literals()
    except schemas._Failure as failure:
        return type(failure), failure.code, failure.path, failure.message
    return made.budget.work


def deep(depth: int) -> JsonObject:
    schema: JsonObject = {}
    for _ in range(depth):
        schema = {"properties": {"a": schema}}
    return schema


@settings(max_examples=600, deadline=None, suppress_health_check=SLOW)
@given(found=st.lists(SCHEMAS, min_size=1, max_size=4), bundle=BUNDLES, limits=LIMITS)
# A reference that goes too deep names the place, which depends on what was reached before it.
@example([{"allOf": [{"$ref": "a"}]}], {"a": deep(2)}, SchemaLimits(max_ref_depth=3))
@example(
    [{"properties": {"a": {"$ref": "a#/properties/a"}, "b": {"allOf": [{"allOf": [{"$ref": "a"}]}]}}}],
    {"a": deep(3)},
    SchemaLimits(max_ref_depth=5),
)
# A pattern that the schema and the bundle share is paid for once.
@example(
    [{"properties": {"a": {}}, "patternProperties": {"(a{3}){3}": {}}}] * 2,
    {"a": {"properties": {"b": {}}, "patternProperties": {"(a{3}){3}": {}}}},
    SchemaLimits(max_validation_work=170),
)
# A cycle of the bundle is reported where it is entered.
@example([{"$ref": "b"}, {}], {"a": {"$ref": "b"}, "b": {"allOf": [{"$ref": "a"}]}}, SchemaLimits())
# The name of a schema is not one of the bundle's.
@example([{"$id": "a"}], {"a": {}}, SchemaLimits())
@example([{}, {"title": "a"}], {"a": {"default": 1, "x-secret": True}}, SchemaLimits())
@example([{"title": "a" * 20}, {}], {"a": {"x-secret": 1}, "": {}}, SchemaLimits(max_schema_bytes=100))
def test_schemas_checked_together_answer_as_each_one_alone(found, bundle, limits):
    before = text_of([*found, bundle])
    expected = [classified(lambda s=s: Plain(s, bundle, limits)) for s in found]
    with schemas.shared_checks():
        together = [classified(lambda s=s: Classification(s, bundle, limits)) for s in found]
    assert together == expected
    assert text_of([*found, bundle]) == before


class Plain(Classification):
    def __init__(self, schema: JsonObject, bundle: dict[str, JsonObject], limits: SchemaLimits) -> None:
        self.__dict__.update(schema_reference.classified(schema, bundle, limits).__dict__)

    literals = schema_reference.literals


@settings(max_examples=300, deadline=None, suppress_health_check=SLOW)
@given(found=st.lists(st.tuples(SCHEMAS, VALUES), min_size=1, max_size=4), bundle=BUNDLES)
def test_payloads_checked_together_answer_as_each_one_alone(found, bundle):
    with plainly():
        expected = [schemas.validate_payload(schema, value, bundle) for schema, value in found]
    with schemas.shared_checks():
        assert [schemas.validate_payload(schema, value, bundle) for schema, value in found] == expected


def test_every_prefix_of_the_structural_and_work_limits_answers_as_alone():
    """Each limit, one by one through the sizes where the schema, the bundle and both together reach it."""
    bundle: dict[str, JsonObject] = {
        "b": {"properties": {"a": {"default": "é"}}, "patternProperties": {"a{4}": {"$ref": "a"}}},
        "a": {"$defs": {"x": {"pattern": "a{5}"}}, "allOf": [{"$ref": "#/$defs/x"}]},
    }
    found: list[JsonObject] = [
        {"properties": {"a": {"$ref": "b"}, "b": {"$ref": "a"}}, "patternProperties": {"a{4}": {"default": 1}}},
        {"title": "a"},
        {"pattern": "b{6}"},
    ]
    largest = {
        "max_schema_bytes": 400,
        "max_schema_nodes": 60,
        "max_expansion_nodes": 60,
        "max_ref_depth": 12,
        "max_validation_work": 200,
        "max_schema_depth": 12,
    }
    refused = Counter[str]()
    for name, most in largest.items():
        for value in range(1, most):
            limits = SchemaLimits(**{name: value})
            expected = [classified(lambda s=s, li=limits: Plain(s, bundle, li)) for s in found]
            with schemas.shared_checks():
                assert [classified(lambda s=s, li=limits: Classification(s, bundle, li)) for s in found] == expected, (
                    name,
                    value,
                )
            refused[name] += sum(not isinstance(answer, int) for answer in expected)
        assert all(isinstance(answer, int) for answer in expected), name
    assert all(refused[name] for name in largest)


def test_a_bundle_that_is_changed_is_prepared_again():
    bundle: dict[str, JsonObject] = {"a": {}}
    with schemas.shared_checks():
        assert schemas.validate_schema({"$ref": "a"}, bundle) == ()
        assert [issue.code for issue in schemas.validate_schema({"$ref": "b"}, bundle)] == ["WV-SCHEMA-INVALID_REF"]
        bundle["b"] = {"x-secret": True}
        assert schemas.validate_schema({"$ref": "b"}, bundle) == ()
        assert [i.code for i in schemas.validate_schema({"$ref": "b", "default": 1}, bundle)] == [
            "WV-SCHEMA-SECRET_VALUE"
        ]
        bundle["b"] = {}
        assert schemas.validate_schema({"$ref": "b", "default": 1}, bundle) == ()
        bundle["b"] = {"type": "nonsense"}
        assert [i.code for i in schemas.validate_schema({}, bundle)] == ["WV-SCHEMA-INVALID_SCHEMA"]
        bundle["b"] = {}
        # Other limits are another preparation too.
        tiny = SchemaLimits(max_schema_nodes=2)
        assert [i.code for i in schemas.validate_schema({}, bundle, limits=tiny)] == ["WV-SCHEMA-RESOURCE_LIMIT"]


class TestPatternTime:
    """A bundle's searches run once, count in every check that they belong to, and in the total once."""

    BUNDLE: dict[str, JsonObject] = {
        "a": {"properties": {f"n{i}": {} for i in range(60)}, "patternProperties": {"^x": {}}}
    }

    def own(self, count: int, title: str) -> JsonObject:
        names: JsonObject = {f"{title}{i}": {} for i in range(count)}
        return {"title": title, "properties": names, "patternProperties": {"^x": {}}}

    @pytest.fixture
    def searches(self, monkeypatch) -> list[str]:
        """Every search of the pattern ^x costs 1/1024 s of CPU, and no other one costs anything."""
        made: list[str] = []
        clock = [0.0]
        real = schemas._pattern

        class Engine:
            def __init__(self, compiled: regex.Pattern[str]) -> None:
                self.compiled = compiled

            def search(self, value: str, *, timeout: float, concurrent: bool | None) -> object:
                if self.compiled.pattern == "^x":
                    clock[0] += 1 / 1024
                    made.append(value)
                return self.compiled.search(value)

        class Clocks:
            thread_time = perf_counter = staticmethod(lambda: clock[0])

        monkeypatch.setattr(schemas, "time", Clocks)
        monkeypatch.setattr(schemas, "_pattern", lambda *call, **more: Engine(real(*call, **more)))
        monkeypatch.setattr(schemas, "_CPU_STEP", 0.0)
        return made

    def test_each_check_has_the_time_of_its_bundle_in_its_budget(self, searches):
        with schemas.shared_checks():
            for title in ("p", "q"):
                assert schemas.validate_schema(self.own(30, title), self.BUNDLE) == ()
                found = schemas.validate_schema(self.own(50, title), self.BUNDLE)
                assert [issue.code for issue in found] == ["WV-SCHEMA-RESOURCE_LIMIT"]
        assert sum(value.startswith("n") for value in searches) == 60

    def test_the_total_has_it_once(self, searches):
        with schemas.pattern_total(SchemaLimits(max_compile_regex_seconds=0.2)), schemas.shared_checks():
            assert [schemas.validate_schema(self.own(10, f"p{i}"), self.BUNDLE) for i in range(10)] == [()] * 10

    def test_a_bundle_that_runs_out_of_time_is_tried_again(self, searches):
        limits = SchemaLimits(max_regex_seconds=0.05)
        with schemas.shared_checks():
            for _ in range(2):
                assert schemas.validate_schema({}, self.BUNDLE, limits=limits)
        assert len(searches) > 60

    # What a schema searches for itself: names of the bundle by a reference, names that it has too, and others.
    SHARING: list[JsonObject] = [
        {"title": "first"},
        {"$ref": "a"},
        {"properties": {"p": {"$ref": "a"}, "q": {"$ref": "a"}}},
        {"allOf": [{"$ref": "a"}], "properties": {"n1": {}, "y": {}}, "patternProperties": {"^x": {}}},
        {"properties": {f"n{i}": {} for i in range(40)}, "patternProperties": {"^x": {}}},
        {"$ref": "a"},
    ]

    @pytest.mark.parametrize("first", range(len(SHARING)))
    def test_a_search_that_a_schema_and_its_bundle_share_counts_once(self, searches, first):
        found = [*self.SHARING[first:], *self.SHARING[:first]]
        refused = Counter[bool]()
        # 60 searches of the bundle, 1 of a name of its own and 40 of names that both have.
        for seconds in (40, 41, 59, 60, 61, 62, 63, 99, 100, 101, 120, 121):
            limits = SchemaLimits(max_regex_seconds=seconds / 1024)
            expected = [classified(lambda s=s, li=limits: Plain(s, self.BUNDLE, li)) for s in found]
            with schemas.shared_checks():
                together = [classified(lambda s=s, li=limits: Classification(s, self.BUNDLE, li)) for s in found]
            assert together == expected, seconds
            refused.update(not isinstance(answer, int) for answer in expected)
        assert refused[True] and refused[False]

    @pytest.mark.parametrize("first", range(len(SHARING)))
    def test_a_stepped_clock_refuses_no_more_than_with_each_schema_alone(self, searches, monkeypatch, first):
        monkeypatch.setattr(schemas, "_CPU_STEP", 1 / 1024)
        found = [*self.SHARING[first:], *self.SHARING[:first]]
        for seconds in (37, 38, 39, 57, 58, 59, 60, 61, 97, 98, 99, 118):
            limits = SchemaLimits(max_regex_seconds=seconds / 1024)
            alone = [classified(lambda s=s, li=limits: Plain(s, self.BUNDLE, li)) for s in found]
            with schemas.shared_checks():
                together = [classified(lambda s=s, li=limits: Classification(s, self.BUNDLE, li)) for s in found]
            assert [
                each for each in zip(alone, together, strict=True) if isinstance(each[0], int) and each[0] != each[1]
            ] == []

    @pytest.mark.parametrize("count", [1, len(SHARING)])
    @pytest.mark.parametrize("first", range(len(SHARING)))
    def test_the_total_never_has_more_time_than_with_each_schema_alone(self, searches, first, count):
        found = [*self.SHARING[first:], *self.SHARING[:first]][:count]

        def least(make: Callable[[JsonObject, SchemaLimits], Classification]) -> int:
            """The least total that all of them fit, in 1/1024 s."""

            def fit(seconds: int) -> bool:
                limits = SchemaLimits(max_compile_regex_seconds=(seconds + 1) / 1024, max_regex_seconds=1)
                with schemas.pattern_total(limits), schemas.shared_checks():
                    return all(isinstance(classified(partial(make, schema, limits)), int) for schema in found)

            return bisect_left(range(1_000), True, key=fit) + 1

        alone = least(lambda s, limits: Plain(s, self.BUNDLE, limits))
        assert least(lambda s, limits: Classification(s, self.BUNDLE, limits)) <= alone

    def test_a_reference_to_the_catalog_compiles_and_its_artifact_loads(self, searches):
        catalog = CatalogSnapshot.from_definitions([], schema_bundle={"shared": self.BUNDLE["a"]})
        document = workflow(waits([{}]), inputSchema={"$ref": "shared"})
        admit_authoring(document, catalog, incomplete=True)
        artifact = compile_source(document, format="object", catalog=catalog).artifact
        assert artifact is not None
        assert import_artifact(artifact.to_bytes() + b" ").digest == artifact.digest


def documents() -> list[tuple[str, JsonObject]]:
    found: list[tuple[str, JsonObject]] = []
    paths = [
        *Path("examples").rglob("*.yaml"),
        *Path("tests/acceptance/fixtures").rglob("*.yaml"),
        *Path("tests/fixtures/definitions/valid").glob("*.yaml"),
    ]
    for path in sorted(paths):
        for value in yaml.safe_load_all(path.read_text(encoding="utf-8")):
            if isinstance(value, dict) and value.get("kind") in {"Workflow", "Action", "Connector", "DecisionTable"}:
                found.append((str(path), value))
    for case in json.loads(Path("tests/fixtures/compiler/corpus.json").read_text(encoding="utf-8")):
        found.append((case["name"], case["definition"]))
    return found


DOCUMENTS = documents()
GOLDEN = runpy.run_path("scripts/golden_corpus.py")["SOURCES"]


@pytest.mark.parametrize("document", [value for _, value in DOCUMENTS], ids=[name for name, _ in DOCUMENTS])
def test_every_shipped_document_answers_as_before(document):
    catalogs = [EMPTY]
    lock = json.loads(Path("tests/fixtures/catalog/onboarding.lock.json").read_text(encoding="utf-8"))
    catalogs.append(CatalogSnapshot.from_lock(lock))
    with plainly():
        expected = [answers(document, catalog) for catalog in catalogs]
    assert [answers(document, catalog) for catalog in catalogs] == expected


@pytest.mark.parametrize("source", GOLDEN, ids=lambda source: source.name)
def test_every_golden_artifact_has_the_same_bytes(source):
    with plainly():
        expected = source.load().to_bytes()
    assert source.load().to_bytes() == expected


def action(schema: JsonObject) -> JsonObject:
    return {
        "apiVersion": "weave/v1alpha1",
        "kind": "Action",
        "metadata": {"name": "send", "version": "1.0.0"},
        "spec": {
            "implementation": {"kind": "worker", "taskType": "send", "taskVersion": "1.0.0"},
            "inputSchema": schema,
            "outputSchema": {},
            "sideEffect": "read_only",
            "timeoutSeconds": 30,
        },
    }


TASK: JsonObject = {
    "taskType": "send",
    "taskVersion": "1.0.0",
    "inputSchema": {},
    "outputSchema": {},
    "sideEffect": "read_only",
    "timeoutSeconds": 30,
}


@settings(max_examples=120, deadline=None, suppress_health_check=SLOW)
@given(
    payloads=st.lists(SCHEMAS, max_size=3),
    bundle=BUNDLES,
    target=SCHEMAS,
    literal=VALUES,
    event=st.booleans(),
)
def test_generated_drafts_answer_as_before(payloads, bundle, target, literal, event):
    catalog = CatalogSnapshot.from_definitions([load_definition(action(target))], tasks=[TASK], schema_bundle=bundle)
    steps = waits(payloads)
    steps.extend(
        {"id": f"call{i}", "kind": "action", "uses": "send@1.0.0", "with": {"object": {"a": {"literal": literal}}}}
        for i in range(2)
    )
    document = workflow(steps, inputSchema={"$ref": PLATFORM} if event else {}, outputSchema=target)
    with plainly():
        expected = answers(document, catalog)
    assert answers(document, catalog) == expected
