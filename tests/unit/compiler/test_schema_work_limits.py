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

"""The size of one pattern search, and the pattern time of a payload check, a type check and a compile, are bounded."""

import itertools
import json
import math
import threading
from collections import OrderedDict
from collections.abc import Callable
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import UTC, datetime
from functools import partial
from types import SimpleNamespace
from uuid import uuid4

import pytest
from test_schema_search_budget import REFUSED, Machine

from firefly_weave.access.audit import AuditContext
from firefly_weave.compiler import admission, api, schemas
from firefly_weave.compiler.admission import admit_authoring
from firefly_weave.compiler.api import CompileResult, compile_source, import_artifact, validate_authoring
from firefly_weave.compiler.api import validate_source as validate_partial
from firefly_weave.compiler.catalog import CatalogSnapshot
from firefly_weave.compiler.schema_profile import SchemaLimits
from firefly_weave.compiler.scope import scope_at
from firefly_weave.compiler.typecheck import TypeCheckLimit, check_compatibility
from firefly_weave.contracts.access import Scope
from firefly_weave.contracts.definitions import load_definition
from firefly_weave.contracts.values import JsonObject, JsonValue
from firefly_weave.operations.debug import store
from firefly_weave.operations.debug.models import DebugCreate, DebugError
from firefly_weave.operations.redaction import classify

EMPTY = CatalogSnapshot.empty()
NOW = datetime(2026, 11, 25, tzinfo=UTC)


def codes(issues) -> list[str]:
    return [issue.code for issue in issues]


def workflow(**spec: JsonValue) -> JsonObject:
    defaults: JsonObject = {
        "inputSchema": {"type": "object"},
        "outputSchema": {},
        "steps": [{"id": "one", "kind": "transform", "value": {"literal": 1}}],
        "output": {"literal": 1},
    }
    metadata: JsonObject = {"name": "orders", "version": "1.0.0"}
    return {"apiVersion": "weave/v1alpha1", "kind": "Workflow", "metadata": metadata, "spec": {**defaults, **spec}}


def named(count: int, prefix: str = "n") -> JsonObject:
    """A schema whose check searches ``count`` property names."""
    names: JsonObject = {f"{prefix}-{i}": {} for i in range(count)}
    return {"type": "object", "properties": names, "patternProperties": {"^x": {}}}


def waits(count: int, names: int = 80) -> JsonObject:
    """A workflow with ``count`` schemas, no two alike, each with ``names`` property names."""
    steps: list[JsonValue] = [
        {"id": f"s{i}", "kind": "signal", "name": f"n{i}", "timeoutSeconds": 30, "payloadSchema": named(names, f"n{i}")}
        for i in range(count)
    ]
    return workflow(steps=steps)


@pytest.fixture
def machine(monkeypatch) -> Callable[..., Machine]:
    """A machine where every search costs what it is given, instead of this computer's engine and clocks."""

    def use(cost: float, *, share: float = 1.0) -> Machine:
        made = Machine(cost, share=share)
        monkeypatch.setattr(schemas, "time", made)
        monkeypatch.setattr(schemas, "_pattern", lambda *_, **__: made)
        monkeypatch.setattr(schemas, "_CPU_STEP", 0.0)
        return made

    return use


@pytest.fixture
def costly(monkeypatch) -> Callable[[], None]:
    """From its call on, every search of the real engine costs 0.5 ms of CPU."""

    def use() -> None:
        # Each clock is read once before a search and once after it, the CPU clock inside the other one.
        ticks = itertools.count()
        clock = SimpleNamespace(thread_time=lambda: next(ticks) / 2_000, perf_counter=lambda: next(ticks) / 2_000)
        monkeypatch.setattr(schemas, "time", clock)
        monkeypatch.setattr(schemas, "_CPU_STEP", 0.0)

    return use


@pytest.fixture
def small() -> SchemaLimits:
    return SchemaLimits(max_pattern_search=100)


class TestSizeOfASearch:
    def test_a_search_runs_up_to_the_size_limit_and_not_past_it(self, small):
        schema: JsonObject = {"pattern": "^a*$"}
        assert schemas.validate_payload(schema, "a" * 25, {}, limits=small) == ()
        assert codes(schemas.validate_payload(schema, "a" * 26, {}, limits=small)) == REFUSED

    @pytest.mark.parametrize(
        ("pattern", "counted"),
        [
            (r"^\d*\s\w", 8),
            (r"^[\d]*", 16),
            (r"^[^\W\S\D]*", 41),
            (r"^[.\-\\d]*", 10),
            (r"^[]\d]*", 17),
            (r"^[^]\d]*", 18),
            (r"^[x[\d]*", 18),
            (r"^[a]\d[b]\s*", 12),
            (r"^\[\d\]*", 8),
            (r"^[a[]\d*", 8),
            (r"^[x[^]\d*", 9),
            (r"^[a[:digit:]\s]*", 38),
            (r"^[:digit:]\s*", 13),
        ],
    )
    def test_a_shorthand_in_a_class_counts_as_at_least_twelve_characters(self, pattern, counted):
        # One more or one fewer than a whole number of characters of text decides.
        limits = SchemaLimits(max_pattern_search=counted * 3)
        assert codes(schemas.validate_payload({"pattern": pattern}, "---", {}, limits=limits)) in (
            [],
            ["WV-SCHEMA-INVALID_INSTANCE"],
        )
        limits = replace(limits, max_pattern_search=counted * 3 - 1)
        assert codes(schemas.validate_payload({"pattern": pattern}, "---", {}, limits=limits)) == REFUSED

    def test_the_default_limit_lets_every_pattern_search_65536_characters(self):
        # As long as a pattern may be, and it looks at one character only.
        schema: JsonObject = {"pattern": "^[" + "a" * 1021 + "]"}
        assert schemas.validate_payload(schema, "a" * 65_536, {}) == ()
        assert codes(schemas.validate_payload(schema, "a" * 65_537, {})) == REFUSED

    def test_the_default_limit_lets_64_characters_search_the_longest_payload_and_65_not(self):
        longest = "a" * (SchemaLimits().max_payload_bytes - 2)
        assert schemas.validate_payload({"pattern": "^[" + "a" * 61 + "]"}, longest, {}) == ()
        assert codes(schemas.validate_payload({"pattern": "^[" + "a" * 62 + "]"}, longest, {})) == REFUSED

    @pytest.mark.parametrize(
        "schema",
        [
            {"patternProperties": {"^a*$": {}}},
            {"patternProperties": {"^a*$": {}}, "additionalProperties": False},
            {"propertyNames": {"pattern": "^a*$"}},
        ],
    )
    def test_property_names_have_the_same_limit(self, schema, small):
        assert schemas.validate_payload(schema, {"a" * 25: 1}, {}, limits=small) == ()
        assert codes(schemas.validate_payload(schema, {"a" * 26: 1}, {}, limits=small)) == REFUSED

    def test_redaction_has_the_same_limit(self, small):
        schema: JsonObject = {"patternProperties": {"^a*$": {}}}
        classify(schema, {"a" * 25: 1}, {}, limits=small)
        with pytest.raises(schemas._Failure, match="RESOURCE_LIMIT"):
            classify(schema, {"a" * 26: 1}, {}, limits=small)

    def test_the_issues_of_a_payload_have_the_same_limit(self, small):
        schema: JsonObject = {"pattern": "^b*$"}
        assert schemas.payload_issues(schema, "a" * 25, {}, limits=small) == [("", "pattern")]
        assert schemas.payload_issues(schema, "a" * 26, {}, limits=small) is None

    def test_a_refused_search_never_starts(self, machine, small):
        used = machine(0.001)
        limits = replace(small, max_pattern_search=1)
        assert codes(schemas._payload({"pattern": "a"}, "aa", {}, limits)) == REFUSED
        assert used.timeouts == []

    @pytest.mark.parametrize("value", [0, -1, math.nan, math.inf, -math.inf, True, "1", None])
    @pytest.mark.parametrize("name", ["max_pattern_search", "max_compile_regex_seconds", "max_compile_cpu_seconds"])
    def test_the_limits_are_positive_numbers(self, name, value):
        with pytest.raises(ValueError, match=name):
            SchemaLimits(**{name: value})

    def test_a_size_is_a_whole_number_and_a_time_is_not(self):
        with pytest.raises(ValueError, match="max_pattern_search"):
            SchemaLimits(max_pattern_search=1.5)
        assert SchemaLimits(max_compile_regex_seconds=1.5).max_compile_regex_seconds == 1.5


class TestOnePayloadCheck:
    """Redaction and the payload check of one value share their pattern time and their wait."""

    # Redaction looks at every branch; the payload check stops at the first one that holds.
    BRANCHES: JsonObject = {
        "properties": {
            "names": {"anyOf": [{"type": "object"}, {"type": "object", "patternProperties": {"a": {}}}]},
            "values": {"items": {"pattern": "a"}},
        }
    }

    def value(self, names: int, values: int) -> JsonObject:
        return {"names": {f"n{i}": 1 for i in range(names)}, "values": ["a"] * values}

    def test_they_share_one_cpu_budget(self, machine):
        machine(0.004)
        # 4 ms each: 24 searches spend 96 ms of the 100 ms, and 26 would spend 104 ms.
        assert schemas.validate_payload(self.BRANCHES, self.value(12, 12), {}) == ()
        assert codes(schemas.validate_payload(self.BRANCHES, self.value(13, 13), {})) == REFUSED
        # Each value that is checked has a budget of its own.
        assert schemas.validate_payload(self.BRANCHES, self.value(12, 12), {}) == ()

    def test_they_share_one_wait(self, machine):
        # Each search needs 40 ms of elapsed time, 30 ms of it in stopped tries: 333 of them wait the 10 s.
        machine(0.000_02, share=0.000_5)
        assert schemas.validate_payload(self.BRANCHES, self.value(150, 150), {}) == ()
        machine(0.000_02, share=0.000_5)
        assert codes(schemas.validate_payload(self.BRANCHES, self.value(170, 170), {})) == REFUSED

    def test_a_property_name_is_searched_once_and_the_answer_is_the_engines(self, monkeypatch):
        searched: list[str] = []
        run = schemas._Budget._run
        monkeypatch.setattr(schemas._Budget, "_run", lambda *call: searched.append(call[-1]) or run(*call))
        schema: JsonObject = {"patternProperties": {"^a": {"type": "integer"}}, "additionalProperties": False}
        assert schemas.validate_payload(schema, {"a1": 1, "a2": 2}, {}) == ()
        assert codes(schemas.validate_payload(schema, {"a1": 1, "b": 2}, {})) == ["WV-SCHEMA-INVALID_INSTANCE"]
        assert codes(schemas.validate_payload(schema, {"a1": "x"}, {})) == ["WV-SCHEMA-INVALID_INSTANCE"]
        # Redaction, the pattern's own check and that of the other properties need each name once for every value.
        assert searched == ["a1", "a2", "a1", "b", "a1"]
        # Each pattern has its own answer for a name.
        schema = {"patternProperties": {"^a": {"type": "integer"}, "1$": {"maximum": 5}, "^b": {"type": "string"}}}
        assert schemas.validate_payload(schema, {"a1": 1, "b2": "x"}, {}) == ()
        assert codes(schemas.validate_payload(schema, {"a1": 9}, {})) == ["WV-SCHEMA-INVALID_INSTANCE"]


class TestOneTotal:
    """Checks made under one total share its pattern time and its wait."""

    def test_the_checks_share_its_cpu_time(self, machine):
        machine(0.004)
        with schemas.pattern_total(SchemaLimits()):
            for _ in range(10):
                assert schemas._payload({"items": {"pattern": "a"}}, ["a"] * 24, {}, SchemaLimits()) == ()
            # 960 ms are spent: 9 searches fit, and 11 would pass the second.
            assert schemas._payload({"items": {"pattern": "a"}}, ["a"] * 9, {}, SchemaLimits()) == ()
            assert codes(schemas._payload({"items": {"pattern": "a"}}, ["a"] * 2, {}, SchemaLimits())) == REFUSED
            # A check that searches nothing needs none of it.
            assert schemas._payload({"items": {"type": "string"}}, ["a"] * 2, {}, SchemaLimits()) == ()

    def test_each_check_keeps_its_own_budget(self, machine):
        machine(0.004)
        with schemas.pattern_total(SchemaLimits()):
            assert codes(schemas._payload({"items": {"pattern": "a"}}, ["a"] * 26, {}, SchemaLimits())) == REFUSED
            assert schemas._payload({"items": {"pattern": "a"}}, ["a"] * 24, {}, SchemaLimits()) == ()

    def test_a_refused_search_spends_it(self, machine):
        used = machine(math.inf)
        with schemas.pattern_total(SchemaLimits()):
            for _ in range(130):
                assert codes(schemas._payload({"pattern": "a"}, "a", {}, SchemaLimits())) == REFUSED
        # 10 ms each: the total of a second ends before the 130 checks do.
        assert len(used.timeouts) == 100

    def test_the_checks_share_its_wait(self, machine):
        used = machine(0.001, share=1e-6)
        limits = SchemaLimits(max_regex_seconds=0.03)
        with schemas.pattern_total(limits):
            for _ in range(100):
                assert codes(schemas._payload({"pattern": "a"}, "a", {}, limits)) == REFUSED
        # Of the 3 s, the first check waits 2.55 s in its eight tries, and the second one ends in its sixth.
        assert used.elapsed == pytest.approx(2.55 + 0.63)

    def test_a_total_inside_another_is_the_same_total(self, machine):
        machine(0.009)
        with schemas.pattern_total(SchemaLimits(max_compile_regex_seconds=0.02)):
            for expected in ([], [], REFUSED, REFUSED):
                with schemas.pattern_total(SchemaLimits()):
                    assert codes(schemas._payload({"pattern": "a"}, "a", {}, SchemaLimits())) == expected

    def test_it_ends_with_its_block_also_after_an_error(self, machine):
        machine(0.009)
        for _ in range(4):
            with (
                pytest.raises(RuntimeError, match="stopped"),
                schemas.pattern_total(SchemaLimits(max_compile_regex_seconds=0.01)),
            ):
                assert schemas._payload({"pattern": "a"}, "a", {}, SchemaLimits()) == ()
                raise RuntimeError("stopped")
            assert schemas._payload({"pattern": "a"}, "a", {}, SchemaLimits()) == ()

    def test_another_thread_has_none_of_it(self, machine):
        machine(0.009)
        found = []
        with schemas.pattern_total(SchemaLimits(max_compile_regex_seconds=0.01)):
            assert schemas._payload({"pattern": "a"}, "a", {}, SchemaLimits()) == ()
            check = threading.Thread(
                target=lambda: found.append(schemas._payload({"pattern": "a"}, "a", {}, SchemaLimits()))
            )
            check.start()
            check.join()
        assert found == [()]


class TestTypeCheck:
    @pytest.fixture
    def tiny(self) -> SchemaLimits:
        return SchemaLimits(max_pattern_search=3)

    def test_a_source_that_reaches_a_limit_ends_the_type_check(self, tiny):
        source: JsonObject = {"const": "aaaa", "pattern": "a"}
        with pytest.raises(TypeCheckLimit):
            check_compatibility(source, {"type": "string"}, {}, limits=tiny)
        # The same for each value that the source lists, and for a target.
        with pytest.raises(TypeCheckLimit):
            check_compatibility({"enum": ["a", "aaaa"], "pattern": "a"}, {"type": "string"}, {}, limits=tiny)
        with pytest.raises(TypeCheckLimit):
            check_compatibility({"const": "aaaa"}, {"pattern": "a"}, {}, limits=tiny)

    @pytest.mark.parametrize(
        ("value", "schema"),
        [
            # Checking a value costs some work for each of its items, and the whole cost of each pattern it is
            # searched with: 49 for this one, 98 for two, which the schemas alone may spend.
            (["a"] * 60, {"items": {"pattern": "a"}}),
            ("aaaaaaa", {"allOf": [{"pattern": "^a{1,7}"}, {"pattern": "a{1,7}$"}]}),
        ],
        ids=["items", "patterns"],
    )
    def test_a_value_that_costs_more_work_than_the_limit_ends_the_type_check(self, value, schema):
        limits = SchemaLimits(max_validation_work=98)
        with pytest.raises(TypeCheckLimit):
            check_compatibility({"const": value, **schema}, {"title": "any"}, {}, limits=limits)
        with pytest.raises(TypeCheckLimit):
            check_compatibility({"const": value}, schema, {}, limits=limits)
        assert check_compatibility({"const": value[:1], **schema}, {"title": "any"}, {}) == "compatible"

    @pytest.mark.parametrize(
        ("source", "limits"),
        [
            pytest.param({"const": [1] * 30}, SchemaLimits(max_schema_nodes=40), id="nodes with the bundle"),
            pytest.param({"const": "a" * 300}, SchemaLimits(max_schema_bytes=400), id="bytes with the bundle"),
            pytest.param({"const": [[[[1]]]]}, SchemaLimits(max_depth=3), id="depth of the value"),
            pytest.param({"enum": [1, [[[[1]]]]]}, SchemaLimits(max_depth=3), id="depth of a listed value"),
            pytest.param({"const": "a" * 300}, SchemaLimits(max_payload_bytes=200), id="bytes of the value"),
            pytest.param({"const": "a" * 90, "pattern": "a{90}"}, SchemaLimits(max_validation_work=300), id="pattern"),
            pytest.param(
                {"const": "a" * 40, "allOf": [{"pattern": "^a{30}"}, {"pattern": "a{30}$"}]},
                SchemaLimits(max_validation_work=300),
                id="patterns together",
            ),
        ],
    )
    def test_a_source_that_does_not_fit_its_structural_limits_stays_unknown(self, source, limits):
        bundle: dict[str, JsonObject] = {"shared": {"properties": {f"f{i}": {"type": "string"} for i in range(5)}}}
        target: JsonObject = {"maxLength": 500, "maxItems": 50}
        assert check_compatibility(source, target, bundle) == "compatible"
        assert check_compatibility(source, target, bundle, limits=limits) == "unknown"

    def test_a_target_that_does_not_fit_its_structural_limits_is_refused_as_before(self):
        target: JsonObject = {"enum": list(range(30))}
        with pytest.raises(TypeCheckLimit):
            check_compatibility({"const": 1}, target, {}, limits=SchemaLimits(max_schema_nodes=20))

    def test_a_source_within_its_limits_answers_as_before(self, tiny):
        source: JsonObject = {"const": "bbb", "pattern": "a"}
        assert check_compatibility(source, {"type": "string"}, {}, limits=tiny) == "unknown"
        source = {"const": "aaa", "pattern": "a"}
        assert check_compatibility(source, {"maxLength": 3}, {}, limits=tiny) == "compatible"
        assert check_compatibility(source, {"maxLength": 2}, {}, limits=tiny) == "incompatible"

    def test_a_limit_of_one_property_is_the_answer_for_all(self, machine):
        used = machine(math.inf)
        constant: JsonObject = {"const": "a", "pattern": "a"}
        source: JsonObject = {"type": "object", "properties": {f"a{i}": constant for i in range(30)}}
        target: JsonObject = {
            "type": "object",
            "properties": {f"a{i}": {"type": "string", "maxLength": i + 1} for i in range(30)},
        }
        with pytest.raises(TypeCheckLimit):
            check_compatibility(source, target, {})
        assert len(used.timeouts) == 1

    def test_the_checks_of_one_type_check_share_a_total(self, machine):
        used = machine(0.009)
        constant: JsonObject = {"const": "a", "pattern": "a"}
        source: JsonObject = {"type": "object", "properties": {f"a{i}": constant for i in range(200)}}
        target: JsonObject = {
            "type": "object",
            "properties": {f"a{i}": {"type": "string", "maxLength": i + 1} for i in range(200)},
        }
        with pytest.raises(TypeCheckLimit):
            check_compatibility(source, target, {})
        # 9 ms each, one a property: the second is spent before the 200 properties are.
        assert len(used.timeouts) == 112

    def test_a_compile_answers_a_limit_where_the_source_is_used(self):
        document = workflow(
            inputSchema={
                "type": "object",
                "required": ["p"],
                "properties": {"p": {"const": "a" * 40, "pattern": "^a{1,40}$"}},
            },
            outputSchema={"type": "object", "properties": {f"a{i}": {"maxLength": i + 40} for i in range(5)}},
            output={"object": {f"a{i}": {"ref": "/input/p"} for i in range(5)}},
        )
        assert compile_source(document, format="object", catalog=EMPTY).ok
        refused = compile_source(
            document, format="object", catalog=EMPTY, schema_limits=SchemaLimits(max_pattern_search=300)
        )
        assert [(d.code, d.path, d.severity) for d in refused.diagnostics if d.path == "/spec/output"] == [
            ("WV-COMP-RESOURCE_LIMIT", "/spec/output", "error")
        ]

    @pytest.mark.parametrize(
        ("shared", "literal", "limits"),
        [
            # A few versions of one shared schema, and a list, where a schema may have a thousand nodes.
            (
                {"type": "object", "properties": {f"f{i}": {"type": "string"} for i in range(100)}},
                list(range(250)),
                SchemaLimits(max_schema_nodes=1_000),
            ),
            # Half a megabyte of shared schemas, and a longer text.
            ({"type": "string", "description": "x" * 125_000}, "a" * 600_000, SchemaLimits()),
        ],
        ids=["nodes", "bytes"],
    )
    def test_a_compile_guards_a_literal_that_does_not_fit_beside_the_shared_schemas(self, shared, literal, limits):
        target: JsonObject = {"type": "string"} if isinstance(literal, str) else {"type": "array"}
        catalog = CatalogSnapshot.from_definitions([], schema_bundle={f"customer-{i}": shared for i in range(4)})

        def compiled(value: JsonValue) -> list[tuple[str, str, str]]:
            document = workflow(outputSchema=target, output={"literal": value})
            result = compile_source(document, format="object", catalog=catalog, schema_limits=limits)
            assert result.ok, result.to_bytes()
            return [(d.code, d.path, d.severity) for d in result.diagnostics]

        assert compiled(literal) == [("WV-COMP-UNKNOWN_COMPATIBILITY", "/spec/output", "warning")]
        assert compiled(literal[:5]) == []


class TestOneCompile:
    """Each schema of ``waits`` takes 40 ms of pattern time, or 80 ms with 160 names: less than one check may spend."""

    def compiled(self, document: JsonObject, **options) -> CompileResult:
        return compile_source(document, format="object", catalog=EMPTY, **options)

    def test_its_schemas_share_one_total(self, costly):
        costly()
        assert self.compiled(waits(4)).ok
        refused = self.compiled(waits(4), schema_limits=SchemaLimits(max_compile_regex_seconds=0.2))
        assert {d.code for d in refused.diagnostics} == {"WV-SCHEMA-RESOURCE_LIMIT"}

    def test_the_default_total_is_a_second(self, costly):
        costly()
        # Each schema is searched when the document is admitted and when it is analyzed.
        assert self.compiled(waits(11)).ok
        assert {d.code for d in self.compiled(waits(13)).diagnostics} == {"WV-SCHEMA-RESOURCE_LIMIT"}

    def test_a_spent_total_has_a_message_of_its_own(self, costly):
        costly()
        own = "Schema or payload validation resource budget exceeded."
        of_all = "Pattern searches of the whole compile exceeded their time budget."
        # One schema that spends the time of one check.
        assert {d.message for d in self.compiled(waits(1, 300)).diagnostics} == {own}
        # Schemas that spend it together: first while the document is admitted, at its root, and then in the analysis.
        refused = self.compiled(waits(4), schema_limits=SchemaLimits(max_compile_regex_seconds=0.1))
        assert [(d.code, d.path, d.message) for d in refused.diagnostics] == [("WV-SCHEMA-RESOURCE_LIMIT", "", of_all)]
        refused = self.compiled(waits(4), schema_limits=SchemaLimits(max_compile_regex_seconds=0.2))
        assert {d.path for d in refused.diagnostics} != {""}
        assert {(d.code, d.message) for d in refused.diagnostics} == {("WV-SCHEMA-RESOURCE_LIMIT", of_all)}
        # Another failure while it is admitted is at its root too, and not at a path of its schema.
        refused = self.compiled(workflow(inputSchema={"properties": {"p": {"madeUp": True}}}))
        assert [(d.code, d.path) for d in refused.diagnostics] == [("WV-SCHEMA-UNSUPPORTED_KEYWORD", "")]

    @pytest.mark.parametrize("check", [validate_partial, validate_authoring])
    def test_a_validation_without_a_catalog_has_one_too(self, costly, check):
        costly()
        assert check(waits(4), format="object").validation_ok
        limits = SchemaLimits(max_compile_regex_seconds=0.2)
        refused = check(waits(4), format="object", schema_limits=limits)
        assert "WV-SCHEMA-RESOURCE_LIMIT" in {d.code for d in refused.diagnostics}

    def test_each_compile_has_a_total_of_its_own(self, costly):
        costly()
        for _ in range(3):
            assert self.compiled(waits(4), schema_limits=SchemaLimits(max_compile_regex_seconds=0.5)).ok

    def test_a_stored_artifact_loads_without_one(self, costly):
        artifact = self.compiled(waits(14, 160)).artifact
        assert artifact is not None
        costly()
        # Its schemas need 1.1 s, and each of them 80 ms of the 100 ms of a check.
        assert {d.code for d in self.compiled(waits(14, 160)).diagnostics} == {"WV-SCHEMA-RESOURCE_LIMIT"}
        # A space makes it a text that was not loaded before.
        assert import_artifact(artifact.to_bytes() + b" ").digest == artifact.digest

    @pytest.mark.parametrize("uses", [False, True], ids=["an action", "a workflow that uses it"])
    def test_a_stored_definition_loads_without_one(self, costly, monkeypatch, uses):
        action: JsonObject = {
            "apiVersion": "weave/v1alpha1",
            "kind": "Action",
            "metadata": {"name": "send", "version": "1.0.0"},
            "spec": {
                "implementation": {"kind": "worker", "taskType": "send", "taskVersion": "1.0.0"},
                "inputSchema": named(60, "in"),
                "outputSchema": named(60, "out"),
                "sideEffect": "read_only",
                "timeoutSeconds": 30,
            },
        }
        task: JsonObject = {
            "taskType": "send",
            "taskVersion": "1.0.0",
            "inputSchema": {},
            "outputSchema": {},
            "sideEffect": "read_only",
            "timeoutSeconds": 30,
        }
        step: JsonObject = {"id": "one", "kind": "action", "uses": "send@1.0.0", "with": {"ref": "/input"}}
        catalog = CatalogSnapshot.from_definitions([load_definition(action)], tasks=[task])
        source = workflow(steps=[step]) if uses else action
        artifact = compile_source(source, format="object", catalog=catalog).artifact
        assert artifact is not None
        # Each schema of the action needs 30 ms, so one of them fits in this total and both of them don't.
        monkeypatch.setattr(admission, "SchemaLimits", partial(SchemaLimits, max_compile_regex_seconds=0.05))
        costly()
        with pytest.raises(schemas._Failure, match="RESOURCE_LIMIT"):
            admit_authoring(action, EMPTY)
        assert import_artifact(artifact.to_bytes() + b" ").digest == artifact.digest

    def test_a_draft_has_one_total(self, costly):
        costly()
        admit_authoring(waits(20), EMPTY, incomplete=True)
        with pytest.raises(schemas._Failure, match="RESOURCE_LIMIT"):
            admit_authoring(waits(30), EMPTY, incomplete=True)

    def test_the_scope_of_an_expression_has_one_total(self, costly):
        costly()
        assert scope_at(waits(10, 160), "/spec/output").found
        assert not scope_at(waits(14, 160), "/spec/output").found


def test_the_documents_the_limits_are_meant_for_are_far_below_them():
    # 400 steps with a name of their own: every reference and identifier of the document is searched.
    steps: list[JsonValue] = [
        {"id": f"step-{i}", "kind": "transform", "value": {"literal": "a" * 64}} for i in range(400)
    ]
    document = workflow(
        steps=steps,
        inputSchema={
            "type": "object",
            "properties": {"email": {"type": "string", "pattern": "^[^@ ]+@[^@ ]+$", "maxLength": 254}},
            "patternProperties": {"^x-[a-z]+$": {"type": "string", "pattern": "^[A-Za-z0-9+/]+={0,2}$"}},
        },
    )
    limits = SchemaLimits(max_compile_regex_seconds=0.5, max_pattern_search=1_000_000)
    result = compile_source(json.dumps(document), format="json", catalog=EMPTY, schema_limits=limits)
    assert result.ok, result.to_bytes()


class TestDebugRequest:
    """What a debug request supplies, its artifact, called workflows, mocks and input, has one total."""

    async def create(self, monkeypatch, artifact: JsonValue, **body: JsonValue) -> object:
        class Sessions:
            def __init__(self, tx: object) -> None: ...

            async def rows(self, sql: str, **values: object) -> list[dict[str, object]]:
                return [{"id": uuid4(), "revision": 1, "created_at": NOW, "expires_at": NOW}]

        @asynccontextmanager
        async def transaction(*_: object, **__: object):
            yield None

        async def load_principal(*_: object, **__: object) -> object:
            return actor

        actor = SimpleNamespace(id=uuid4())
        monkeypatch.setattr(store, "DebugRepository", Sessions)
        definitions = SimpleNamespace(require=lambda *_: None, transaction=transaction)
        service = store.DebugService(definitions, SimpleNamespace(load_principal=load_principal))  # type: ignore[arg-type]
        request = {"artifact": artifact, "mocks": {}, "input": {}, "now": NOW.isoformat()} | body
        return await service.create(
            None,  # type: ignore[arg-type]
            DebugCreate.model_validate_json(json.dumps(request)),
            actor=actor,  # type: ignore[arg-type]
            scope=Scope(tenant_id=uuid4(), project_id=uuid4()),
            context=AuditContext(),
        )

    def artifact(self, count: int) -> JsonObject:
        artifact = compile_source(waits(count), format="object", catalog=EMPTY).artifact
        assert artifact is not None
        return json.loads(artifact.to_bytes())

    async def test_its_checks_share_one_total(self, monkeypatch, costly):
        small, large = self.artifact(5), self.artifact(30)
        costly()
        assert await self.create(monkeypatch, small)
        with pytest.raises(ValueError, match="unclassifiable"):
            await self.create(monkeypatch, large)
        # The next request has a total of its own.
        assert await self.create(monkeypatch, small)

    async def test_the_artifact_and_the_called_workflows_share_it(self, monkeypatch, costly):
        called: JsonObject = {**waits(15), "metadata": {"name": "called", "version": "1.0.0"}}
        called["spec"] = {
            **called["spec"],
            "callable": {},
            "outputSchema": {"type": "object"},
            "output": {"ref": "/input"},
        }
        call: JsonObject = {"id": "next", "kind": "callWorkflow", "uses": "called@1.0.0", "with": {"ref": "/input"}}
        caller = waits(15)
        caller["spec"] = {**caller["spec"], "steps": [*caller["spec"]["steps"], call]}
        catalog = CatalogSnapshot.from_definitions([load_definition(called)])
        root = compile_source(caller, format="object", catalog=catalog).artifact
        answer = compile_source(called, format="object", catalog=EMPTY).artifact
        assert root is not None and answer is not None
        workflows: JsonValue = {"called@1.0.0": {"artifact": json.loads(answer.to_bytes()), "mocks": {}}}
        costly()
        # Neither one spends a second, and both together do; a loaded artifact is kept, so each request loads them.
        monkeypatch.setattr(api, "_imported", OrderedDict())
        assert await self.create(monkeypatch, json.loads(root.to_bytes()))
        assert await self.create(monkeypatch, json.loads(root.to_bytes()), workflows=workflows)
        monkeypatch.setattr(api, "_imported", OrderedDict())
        with pytest.raises(DebugError, match="WV-DEBUG-WORKFLOW"):
            await self.create(monkeypatch, json.loads(root.to_bytes()), workflows=workflows)
