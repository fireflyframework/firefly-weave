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

"""The schemas and bindings of one definition share limits that count the same on every machine."""

import json
import math
from bisect import bisect_left
from collections.abc import Callable
from contextlib import suppress
from copy import deepcopy
from functools import partial
from typing import Any

import pytest
import regex
import test_action_config_hook
from hypothesis import assume, given, settings
from hypothesis import strategies as st
from test_shared_schema_checks import DOCUMENTS, EMPTY, TASK, action, answers, titled, waits, workflow

from firefly_weave.compiler import admission, analyzer, schemas
from firefly_weave.compiler.admission import admit_authoring
from firefly_weave.compiler.api import (
    CompileResult,
    compile_source,
    import_artifact,
    validate_authoring,
    validate_source,
)
from firefly_weave.compiler.catalog import CatalogSnapshot
from firefly_weave.compiler.platform_catalog import platform_event_view
from firefly_weave.compiler.schema_profile import SchemaLimits
from firefly_weave.compiler.typecheck import TypeCheckLimit, check_compatibility
from firefly_weave.contracts.definitions import load_definition
from firefly_weave.contracts.limits import Limits
from firefly_weave.contracts.values import JsonObject, JsonValue

MESSAGE = "Schema checks of the whole definition exceeded their limits."
PLATFORM_NODES = schemas._weight(platform_event_view())


@pytest.fixture
def admitted(monkeypatch):
    """Admit a document as a draft that is saved, under some limits."""

    def admit(document: JsonObject, catalog: CatalogSnapshot = EMPTY, *, total: bool = True, **limits: int) -> None:
        monkeypatch.setattr(admission, "SchemaLimits", partial(SchemaLimits, **limits))
        admit_authoring(document, catalog, incomplete=True, total=total)

    return admit


def refused(call) -> None:
    with pytest.raises(schemas.TotalLimit) as found:
        call()
    assert (found.value.code, found.value.path, found.value.message) == ("RESOURCE_LIMIT", "", MESSAGE)


def test_the_nodes_of_each_distinct_document_count_once(admitted):
    # {"type": "object"} and {"title": …, "type": …} have 2 and 3 nodes, {} has one, and the bundle has its own.
    nodes = 2 + 1 + 3 * 5 + PLATFORM_NODES
    admitted(titled(5), max_compile_schema_nodes=nodes)
    refused(lambda: admitted(titled(5), max_compile_schema_nodes=nodes - 1))
    repeated = workflow(waits([{"type": "object", "title": "t"}] * 50))
    admitted(repeated, max_compile_schema_nodes=2 + 1 + 3 + PLATFORM_NODES)


def test_the_schemas_of_the_catalog_count_once(admitted):
    catalog = CatalogSnapshot.from_definitions([], schema_bundle={"shared": {"title": "x"}})
    nodes = 2 + 1 + 3 * 5 + PLATFORM_NODES + 2
    admitted(titled(5), catalog, max_compile_schema_nodes=nodes)
    refused(lambda: admitted(titled(5), catalog, max_compile_schema_nodes=nodes - 1))


def work(admitted, document: JsonObject, catalog: CatalogSnapshot = EMPTY) -> int:
    """The least total that a draft fits."""

    def fit(limit: int) -> bool:
        try:
            admitted(document, catalog, max_compile_schema_work=limit)
        except schemas.TotalLimit:
            return False
        return True

    return bisect_left(range(1_000_000), True, key=lambda limit: fit(limit + 1)) + 1


def inputs(*found: JsonObject) -> JsonObject:
    return {"kind": "Workflow", "x": [{"inputSchema": schema} for schema in found]}


def called(sent: JsonObject) -> CatalogSnapshot:
    """A catalog with an action that takes and answers ``sent``."""
    return CatalogSnapshot.from_definitions(
        [load_definition({**action(sent), "spec": {**action(sent)["spec"], "outputSchema": sent}})],
        tasks=[{**TASK, "inputSchema": sent, "outputSchema": sent}],
    )


# An action that takes and answers eight strings, and one that takes and answers sixty, as a request of an API does.
CALLED = called({"type": "object", "properties": {f"p{k}": {"type": "string"} for k in range(8)}})
FIELD: JsonObject = {"type": "string", "maxLength": 100, "description": "A field of the request."}
WIDE = called({"type": "object", "properties": {f"p{k}": FIELD for k in range(60)}, "additionalProperties": False})


def calls(count: int, fields: int = 8) -> list[JsonValue]:
    """Calls of the action, each with the answer of the one before as its fields."""

    def value(index: int, field: int) -> JsonObject:
        return {"literal": "x"} if index == 0 else {"ref": f"/steps/c{index - 1}/output/p{field}"}

    return [
        {
            "id": f"c{i}",
            "kind": "action",
            "uses": "send@1.0.0",
            "with": {"object": {f"p{k}": value(i, k) for k in range(fields)}},
        }
        for i in range(count)
    ]


class TestWhatASchemaCounts:
    def test_one_that_is_checked_again_counts_ten(self, admitted):
        schema: JsonObject = {"required": [f"p{i}" for i in range(200)], "description": "d" * 10_000}
        once = work(admitted, inputs(schema))
        assert work(admitted, inputs(*[schema] * 10)) - once == 9 * 10

    def test_another_one_with_the_same_content_is_read(self, admitted):
        schema: JsonObject = {"required": [f"p{i}" for i in range(200)]}
        once = work(admitted, inputs(schema))
        # 202 nodes, and 1,304 bytes.
        assert work(admitted, inputs(*(deepcopy(schema) for _ in range(10)))) - once == 9 * (10 + 202 + 6)
        assert work(admitted, inputs(*({} for _ in range(10)))) - work(admitted, inputs({})) == 9 * 11

    def test_a_new_one_is_prepared(self, admitted):
        def named(title: str) -> JsonObject:
            return {"required": [f"p{i}" for i in range(200)], "title": title}

        both = work(admitted, inputs(named("a"), named("b")))
        # 203 nodes, and 1,416 bytes; its literals are walked in a few steps.
        assert 0 < both - work(admitted, inputs(named("a"))) - (50 + 8 * 203 + 7) < 20

    def test_its_bytes_count(self, admitted):
        short, long = ({"title": "t" * count} for count in (1_000, 201_000))
        assert work(admitted, inputs(long)) - work(admitted, inputs(short)) == 1_000

    def test_each_character_of_a_pattern_to_compile_counts_once(self, admitted):
        short, long = ({"pattern": "a" * count} for count in (200, 1_000))
        more = 4 * 800 + 800 // 200
        assert work(admitted, inputs(long)) - work(admitted, inputs(short)) == more
        named = work(admitted, inputs(long, {**short, "title": "t"})) - work(admitted, inputs(long))
        same = work(admitted, inputs(long, {**long, "title": "t"})) - work(admitted, inputs(long))
        assert named - same == 60 + 4 * 200 - 800 // 200
        key: JsonObject = {"patternProperties": {"a" * 1_000: {}}, "properties": {"n": {}}}
        # It is compiled once for its check and its search, which counts its length as before.
        assert 5_000 < work(admitted, inputs(key)) - work(admitted, inputs({"properties": {"n": {}}})) < 5_200

    def test_the_schema_that_steps_bind_to_is_prepared_once(self, admitted):
        target: JsonObject = {"required": [f"p{i}" for i in range(200)]}
        catalog = CatalogSnapshot.from_definitions([load_definition(action(target))], tasks=[TASK])
        call: JsonObject = {"kind": "action", "uses": "send@1.0.0", "with": {"object": {"a": {"literal": 1}}}}
        one, many = (work(admitted, {"kind": "Workflow", "x": [call] * count}, catalog) for count in (1, 10))
        assert one > 8 * 202
        # The schemas of the action and of its task, and the few steps of both checks.
        assert 9 * 20 < many - one < 9 * 40


class TestWhatAPatternCounts:
    """Compiling a pattern and running a search take time that the length of the pattern doesn't show."""

    def test_its_compile_and_each_search_that_the_engine_runs_count_more(self):
        with schemas.check_total(SchemaLimits()):
            total = schemas._check_total.get()
            assert total is not None
            budget = schemas._Budget(SchemaLimits(), remember=True)
            assert budget.search("a", "k") is False
            # The search and what "a" may expand to count one each, its compile 60 and 4 a character, the engine 4.
            assert total.work == 1 + 1 + 60 + 4 + 4
            assert budget.search("a", "a") is True
            assert total.work == 70 + 1 + 4
            # A search that this check already made isn't run again.
            assert budget.search("a", "k") is False
            assert total.work == 75 + 1

    def test_a_call_compiles_each_of_more_than_a_thousand_short_patterns_once(self):
        limits = SchemaLimits()
        patterns = [chr(0x4E00 + index) for index in range(1_100)]
        with schemas.shared_checks(), schemas.check_total(limits):
            total = schemas._check_total.get()
            assert total is not None
            for pattern in patterns:
                schemas._pattern(pattern, limits, "")
            assert total.work == 1_100 * 64
            for pattern in patterns:
                schemas._pattern(pattern, limits, "")
            assert total.work == 1_100 * 64

    def test_a_call_keeps_the_patterns_that_fit_what_compiling_them_costs(self, monkeypatch):
        limits = SchemaLimits()
        monkeypatch.setattr(schemas._Shared, "PATTERNS", 5 * 64)

        def compiled(count: int) -> int:
            """What compiling ``count`` short patterns twice in turn counts."""
            with schemas.shared_checks(), schemas.check_total(limits):
                total = schemas._check_total.get()
                assert total is not None
                for _ in range(2):
                    for index in range(count):
                        schemas._pattern(chr(0x4E00 + index), limits, "")
                return total.work

        assert compiled(5) == 5 * 64
        # The oldest is let go each time, so each one is compiled again.
        assert compiled(6) == 2 * 6 * 64

    def test_many_short_patterns_over_many_bindings_reach_the_work(self, admitted):
        def table(rules: int) -> JsonObject:
            output: JsonObject = {"patternProperties": {chr(0x4E00 + index): True for index in range(1_000)}}
            found = [{"output": {"literal": {"k": rule}}} for rule in range(rules)]
            return {"kind": "DecisionTable", "spec": {"outputSchema": output, "hitPolicy": "first", "rules": found}}

        # Each rule searches its name with every pattern; the time of the call doesn't decide.
        admitted(table(4), max_compile_schema_work=200_000, max_compile_cpu_seconds=10**9)
        refused(lambda: admitted(table(40), max_compile_schema_work=200_000, max_compile_cpu_seconds=10**9))


def nested(depth: int, group: str = "(?:") -> str:
    return group * depth + "a" + ")" * depth


# Classes as they are written, which the engine may end elsewhere: it reads "[:alpha:]" in a class as one name, and
# "[:(:]" as characters.
MEMBERS = ["]", ")", "(", "a", "[", ":", "-", "\\]", "[:alpha:]", "[:(:]", "[:^digit:]"]
CLASSES = st.builds(
    lambda opened, members: opened + "".join(members) + "]",
    st.sampled_from(["[", "[^"]),
    st.lists(st.sampled_from(MEMBERS), max_size=4),
)


class TestAPatternNestedTooDeep:
    """Groups nested more than 32 deep aren't compiled where the work of a definition counts, and none is raised."""

    def test_it_is_refused_where_the_work_counts_and_nowhere_else(self, admitted):
        admitted(inputs({"pattern": nested(32)}))
        for group in ("(?:", "("):
            with pytest.raises(schemas._Failure) as found:
                admitted(inputs({"pattern": nested(33, group)}))
            assert (found.value.code, found.value.path) == ("RESOURCE_LIMIT", "/pattern")
        compiled = compile_source(workflow(waits([{"pattern": nested(33)}])), format="object", catalog=EMPTY)
        # Admission refuses it before the analysis, at the root.
        assert [(issue.code, issue.path) for issue in compiled.diagnostics] == [("WV-SCHEMA-RESOURCE_LIMIT", "")]
        # A stored draft is read, and what was published still checks its payloads.
        admitted(inputs({"pattern": nested(40)}), total=False)
        assert schemas.validate_payload({"pattern": nested(40)}, "a", {}) == ()

    def test_one_that_the_engine_compiled_before_is_refused_too(self, admitted):
        deep = nested(150)
        regex.compile(deep, regex.ASCII | regex.VERSION0)
        with pytest.raises(schemas._Failure) as found:
            admitted(inputs({"pattern": deep}))
        assert found.value.code == "RESOURCE_LIMIT"

    def test_one_too_deep_for_the_stack_is_refused_where_nothing_counts(self, admitted):
        deepest = nested(250)
        with pytest.raises(schemas._Failure) as found:
            admitted(inputs({"pattern": deepest}), total=False)
        assert (found.value.code, found.value.path) == ("RESOURCE_LIMIT", "/pattern")

    # A "]" first in a class is a character of the class, and so is the ")" after it.
    @pytest.mark.parametrize("prefix", ["[])]", "[^])]"])
    def test_a_parenthesis_after_a_first_bracket_closes_no_group(self, admitted, prefix):
        with pytest.raises(schemas._Failure) as found:
            admitted(inputs({"pattern": prefix * 40 + nested(33)}))
        assert (found.value.code, found.value.path) == ("RESOURCE_LIMIT", "/pattern")

    def test_a_parenthesis_after_a_posix_class_closes_no_group(self, admitted):
        # Python's engine, which checks a pattern against the metaschema, ends each class at the "]" of "[:alpha:]",
        # so the parentheses after them balance there. The engine reads the class on, and nests 40 groups.
        posix = "(" * 20 + "[[:alpha:])]" * 20 + nested(20) + "[[:alpha:](]" * 20 + ")" * 20
        with pytest.raises(schemas._Failure) as found:
            admitted(inputs({"pattern": posix}))
        assert (found.value.code, found.value.path) == ("RESOURCE_LIMIT", "/pattern")

    @settings(max_examples=400, deadline=None)
    @given(st.lists(st.one_of(CLASSES, st.sampled_from(["(", ")", "a"])), max_size=6).map("".join))
    def test_the_groups_after_any_pattern_count_as_the_engine_nests_them(self, before):
        try:
            groups = regex.compile(before, regex.ASCII | regex.VERSION0).groups
        except regex.error:
            assume(False)
        limits = SchemaLimits()
        with schemas.check_total(limits):
            with pytest.raises(schemas._Failure) as found:
                schemas._pattern(before + "(" * 33 + "a" + ")" * 33, limits, "")
            assert found.value.code == "RESOURCE_LIMIT"
            if groups == 0:
                schemas._pattern(before + "(" * 32 + "a" + ")" * 32, limits, "")


def test_the_checks_of_bindings_count_together(admitted):
    fields = range(30)
    bound: JsonObject = {
        "outputSchema": {"type": "object", "properties": {f"p{i}": {} for i in fields}},
        "output": {"object": {f"p{i}": {"literal": 1} for i in fields}},
    }
    one: JsonObject = {"kind": "Workflow", "x": [bound]}
    many: JsonObject = {"kind": "Workflow", "x": [bound] * 10}
    admitted(one, max_compile_schema_work=8_000)
    refused(lambda: admitted(many, max_compile_schema_work=8_000))
    admitted(many, max_compile_schema_work=80_000)


def test_unresolved_references_count_too(admitted):
    refused(
        lambda: admitted(
            {"kind": "Workflow", "x": [{"inputSchema": {"$ref": "nothere"}}] * 50}, max_compile_schema_work=50 * 10
        )
    )


def test_the_default_limits_refuse_large_schemas_and_admit_the_most_steps(admitted):
    admitted(titled(1_000))
    admitted({"kind": "Workflow", "x": [{"inputSchema": {}}] * 45_000})
    many = {f"p{i}": {"title": f"t{i}"} for i in range(4_000)}
    wide: list[JsonObject] = [{"properties": many}, {"properties": many, "title": "b"}, {"items": {"properties": many}}]
    admitted(workflow(waits(wide[:2])))
    refused(lambda: admitted(workflow(waits(wide))))


def test_a_stored_draft_is_read_without_a_total(admitted):
    refused(lambda: admitted(titled(50), max_compile_schema_nodes=1))
    admitted(titled(50), total=False, max_compile_schema_nodes=1, max_compile_schema_work=1)


def test_stored_drafts_whose_check_answers_after_their_shared_time_ran_out_are_unreadable(monkeypatch):
    # Each read of the clock is 100 s after the one before, and every charge reads it.
    reads = iter(range(0, 10**6, 100))
    monkeypatch.setattr(schemas, "_cpu", lambda: float(next(reads)))
    monkeypatch.setattr(schemas, "_CLOCK_WORK", 1)

    def answers_all_the_same(document: JsonObject, catalog: CatalogSnapshot, *, incomplete: bool) -> None:
        """A check that reaches the drafts' shared time, and answers without an issue all the same."""
        with schemas.timed(), suppress(schemas.TotalLimit):
            schemas.spend(work=1, counted=False)

    monkeypatch.setattr(admission, "admit_authoring", answers_all_the_same)
    assert admission.admit_stored([workflow([]), workflow([])], EMPTY) == [False, False]


def test_a_page_of_drafts_reads_the_others_when_its_first_can_t_be_read(monkeypatch):
    first = workflow([])

    def refuses_the_first(document: JsonObject, catalog: CatalogSnapshot, *, incomplete: bool) -> None:
        if document is first:
            raise ValueError("this draft can't be read")

    monkeypatch.setattr(admission, "admit_authoring", refuses_the_first)
    assert admission.admit_stored([first, workflow([])], EMPTY) == [False, True]
    # An export needs its newest revision, so it doesn't read the others.
    assert admission.admit_stored([first, workflow([])], EMPTY, needs_first=True) == [False, False]


class TestOneCompile:
    def compiled(self, document: JsonObject, **limits: int):
        return compile_source(document, format="object", catalog=EMPTY, schema_limits=SchemaLimits(**limits))

    @pytest.mark.parametrize("name", ["max_compile_schema_nodes", "max_compile_schema_work"])
    def test_it_is_refused_at_its_root_while_it_is_admitted(self, name):
        result = self.compiled(titled(5), **{name: 100})
        assert [(d.code, d.path, d.message) for d in result.diagnostics] == [("WV-SCHEMA-RESOURCE_LIMIT", "", MESSAGE)]

    def test_it_is_refused_at_its_schemas_while_it_is_analyzed(self):
        result = self.compiled(titled(50), max_compile_schema_work=8_000)
        assert result.artifact is None
        assert {(d.code, d.message) for d in result.diagnostics} == {("WV-SCHEMA-RESOURCE_LIMIT", MESSAGE)}
        assert "" not in {d.path for d in result.diagnostics}

    @pytest.mark.parametrize("check", [validate_source, validate_authoring])
    def test_a_validation_without_a_catalog_has_the_limits_too(self, check):
        assert check(titled(5), format="object").validation_ok
        found = check(titled(5), format="object", schema_limits=SchemaLimits(max_compile_schema_nodes=10))
        assert [d.message for d in found.diagnostics] == [MESSAGE]

    def test_its_admission_and_its_analysis_share_the_limits(self):
        nodes = 2 + 1 + 3 * 5 + PLATFORM_NODES
        assert self.compiled(titled(5), max_compile_schema_nodes=nodes).ok
        assert not self.compiled(titled(5), max_compile_schema_nodes=nodes - 1).ok

    def test_each_compile_has_limits_of_its_own(self):
        for _ in range(3):
            assert self.compiled(titled(5), max_compile_schema_work=3_000).ok

    def test_a_stored_artifact_loads_without_them(self, monkeypatch):
        artifact = self.compiled(titled(20)).artifact
        assert artifact is not None
        monkeypatch.setattr(admission, "SchemaLimits", partial(SchemaLimits, max_compile_schema_nodes=1))
        assert import_artifact(artifact.to_bytes() + b"  ").digest == artifact.digest

    def test_the_most_steps_compile(self):
        assert self.compiled(titled(1_000)).ok

    def test_the_most_calls_compile_however_long_a_search_of_weaves_own_contracts_takes(self, monkeypatch):
        # Each search takes 20 µs, so the contract's 11,994 would take 0.24 s, over the 0.1 s of one validation.
        clock = [0.0]

        class Engine:
            def __init__(self, compiled: regex.Pattern[str]) -> None:
                self.compiled = compiled

            def search(self, value: str, *, timeout: float, concurrent: bool | None) -> object:
                clock[0] += 20e-6
                return self.compiled.search(value)

        class Clocks:
            thread_time = perf_counter = staticmethod(lambda: clock[0])

        real = schemas._pattern
        monkeypatch.setattr(schemas, "time", Clocks)
        monkeypatch.setattr(schemas, "_pattern", lambda *call, **more: Engine(real(*call, **more)))
        monkeypatch.setattr(schemas, "_CPU_STEP", 0.0)
        assert compile_source(workflow(calls(1_000)), format="object", catalog=CALLED).ok


class TestACompileOverATotalIsRefused:
    """Whatever the check that reached a total made of it."""

    OUTPUT: JsonObject = {
        "type": "object",
        "properties": {"a": {"type": "integer"}},
        "required": ["a"],
        "additionalProperties": False,
    }

    def catalog(self) -> CatalogSnapshot:
        called = action({})
        called["spec"]["outputSchema"] = self.OUTPUT
        return CatalogSnapshot.from_definitions(
            [load_definition(called)], tasks=[{**TASK, "outputSchema": self.OUTPUT}]
        )

    def document(self, output: JsonValue, steps: int = 0) -> JsonObject:
        """A step whose error path answers a value that the compile compares with the step's own output."""
        path: JsonObject = {"steps": [], "output": {"literal": output}}
        call: JsonObject = {"id": "c", "kind": "action", "uses": "send@1.0.0", "with": {"object": {}}}
        read: JsonObject = {"id": "t", "kind": "transform", "value": {"ref": "/steps/c/output"}}
        return workflow([*waits([{}] * steps), {**call, "onError": "errorOutput", "errorPath": path}, read])

    def every_total(self, document: JsonObject, name: str, **compiling: Any) -> None:
        def compiled(limits: SchemaLimits) -> CompileResult:
            return compile_source(document, format="object", schema_limits=limits, **compiling)

        with schemas.check_total(SchemaLimits()):
            whole = compiled(SchemaLimits(**{name: 10_000_000}))
            total = schemas._check_total.get()
        assert whole.ok and total is not None
        need = total.nodes if name == "max_compile_schema_nodes" else total.work
        for limit in [*range(1, need, 331), *range(max(1, need - 700), need, 23), need - 1, need, need + 1]:
            found = compiled(SchemaLimits(**{name: limit}))
            assert found.ok == (limit >= need), limit
            if found.ok:
                assert found.to_bytes() == whole.to_bytes()
            else:
                assert (found.artifact, found.error_count > 0) == (None, True)
                assert ("WV-SCHEMA-RESOURCE_LIMIT", MESSAGE) in {(d.code, d.message) for d in found.diagnostics}

    @pytest.mark.parametrize("name", ["max_compile_schema_nodes", "max_compile_schema_work"])
    def test_at_every_total(self, name):
        self.every_total(self.document({"a": 1}), name, catalog=self.catalog())

    def test_at_the_parameters_of_a_connector(self):
        document = test_action_config_hook.action(
            spec__inputSchema__properties__path__properties__petId={"type": "string", "enum": ["a", "b", "c"]}
        )
        self.every_total(
            document,
            "max_compile_schema_work",
            catalog=test_action_config_hook.catalog(),
            action_validators=test_action_config_hook.VALIDATORS,
        )

    def test_at_the_time_of_its_patterns(self, monkeypatch):
        # Only the comparison with the error path's answer searches this name.
        output: JsonObject = {"type": "object", "properties": {}, "patternProperties": {"^x": {"type": "integer"}}}
        monkeypatch.setattr(self.__class__, "OUTPUT", output)
        clock = [0.0]

        class Engine:
            def __init__(self, compiled: regex.Pattern[str]) -> None:
                self.compiled = compiled

            def search(self, value: str, *, timeout: float, concurrent: bool | None) -> object:
                clock[0] += 1 / 1024 if value == "x1" else 0
                return self.compiled.search(value)

        class Clocks:
            thread_time = perf_counter = staticmethod(lambda: clock[0])

        real = schemas._pattern
        monkeypatch.setattr(schemas, "time", Clocks)
        monkeypatch.setattr(schemas, "_pattern", lambda *call, **more: Engine(real(*call, **more)))
        monkeypatch.setattr(schemas, "_CPU_STEP", 0.0)
        document, catalog = self.document({"x1": 1}), self.catalog()
        limits = [SchemaLimits(max_compile_regex_seconds=seconds / 1024) for seconds in range(1, 8)]
        found = [compile_source(document, format="object", catalog=catalog, schema_limits=each) for each in limits]
        assert not found[0].ok and found[-1].ok
        for each in found:
            if each.ok:
                assert each.to_bytes() == found[-1].to_bytes()
            else:
                message = "Pattern searches of the whole compile exceeded their time budget."
                assert message in {d.message for d in each.diagnostics}

    @pytest.mark.parametrize("check", [validate_source, validate_authoring])
    def test_also_without_a_catalog(self, check, monkeypatch):
        def spend(*_: object, **__: object) -> tuple[()]:
            total = schemas._check_total.get()
            assert total is not None
            with pytest.raises(schemas.TotalLimit):
                total.charge(work=10_000_000)
            return ()

        monkeypatch.setattr(analyzer, "validate_schema", spend)
        found = check(titled(1), format="object")
        assert [(d.code, d.path, d.message) for d in found.diagnostics if d.severity == "error"] == [
            ("WV-SCHEMA-RESOURCE_LIMIT", "", MESSAGE)
        ]
        assert (found.validation_ok, found.error_count) == (False, 1)

    def test_also_beside_as_many_issues_as_are_reported(self, monkeypatch):
        def spend(*_: object, **__: object) -> tuple[()]:
            total = schemas._check_total.get()
            assert total is not None
            with pytest.raises(schemas.TotalLimit):
                total.charge(work=10_000_000)
            return ()

        monkeypatch.setattr(analyzer, "validate_schema", spend)
        document = workflow(
            [{"id": "a", "kind": "action", "uses": f"none{i}@1.0.0", "with": {"literal": 1}} for i in range(5)]
        )
        found = compile_source(document, format="object", catalog=EMPTY, limits=Limits(max_diagnostics=3))
        assert len(found.diagnostics) == 3
        assert found.diagnostics[0].message == MESSAGE
        assert found.diagnostics[-1].code == "WV-COMP-DIAGNOSTICS_TRUNCATED"
        assert (found.artifact, found.validation_ok) == (None, False)


def transforms(steps: int, references: int) -> JsonObject:
    """Steps that each read all the steps before them ``references`` times."""
    found: list[JsonValue] = [{"id": "t0", "kind": "transform", "value": {"literal": "t0"}}]
    found += [
        {"id": f"t{index}", "kind": "transform", "value": {"array": [{"ref": "/steps"}] * references}}
        for index in range(1, steps)
    ]
    return workflow(found)


class TestTheInferenceOfACompile:
    """What the type of each expression reads and makes counts in the work of its compile."""

    def work(self, document: JsonObject) -> int:
        with schemas.check_total(SchemaLimits(max_compile_schema_work=10**9, max_compile_cpu_seconds=10**6)):
            compile_source(document, format="object", catalog=EMPTY)
            total = schemas._check_total.get()
            assert total is not None
            return total.work

    def test_it_tells_an_ordinary_draft_from_one_that_infers_too_much(self):
        # 1,000 calls with 8 references each, and 160 with 60 each, to the answer of the call before.
        for document in (workflow(calls(1_000)), workflow(calls(160, 60))):
            assert compile_source(document, format="object", catalog=WIDE).ok
        # Each step that reads all of /steps makes a type larger than all the steps before it, until one is over what
        # an expression may make and is unknown. Fewer such steps end at that limit; these reach the work of the
        # compile first.
        result = compile_source(transforms(40, 5), format="object", catalog=EMPTY)
        assert result.artifact is None
        assert ("WV-SCHEMA-RESOURCE_LIMIT", MESSAGE) in {(d.code, d.message) for d in result.diagnostics}

    def test_it_grows_with_what_an_expression_reads_and_not_with_the_steps(self):
        def read(fields: int, steps: int) -> int:
            """What a step that reads the answer of one with ``fields`` fields counts, after ``steps`` others."""
            answer = {"object": {f"f{k}": {"literal": k} for k in range(fields)}}
            found: list[JsonValue] = [{"id": "a", "kind": "transform", "value": answer}]
            found += [{"id": f"o{i}", "kind": "transform", "value": {"literal": i}} for i in range(steps)]
            reader: JsonObject = {"id": "r", "kind": "transform", "value": {"ref": "/steps/a/output"}}
            return self.work(workflow([*found, reader])) - self.work(workflow(found))

        assert 0 < read(10, 2) == read(10, 50) < read(100, 2)


def test_a_type_check_that_reaches_a_total_ends():
    with schemas.check_total(SchemaLimits(max_compile_schema_work=100)):
        for _ in range(2):
            with pytest.raises(TypeCheckLimit):
                check_compatibility({"const": 1}, {"type": "integer", "title": "any"}, {})


def test_a_bundle_refused_by_a_total_is_not_refused_for_the_next_definition():
    bundle: dict[str, JsonObject] = {"a": {"properties": {f"p{i}": {"default": i} for i in range(20)}}}
    for limits in ({"max_compile_schema_nodes": 10}, {"max_compile_schema_work": 120}):
        with schemas.shared_checks():
            with schemas.check_total(SchemaLimits(**limits)):
                for _ in range(2):
                    assert [d.message for d in schemas.validate_schema({}, bundle)] == [MESSAGE]
            assert schemas.validate_schema({}, bundle) == ()
            assert schemas.validate_schema({"title": "b"}, bundle) == ()


def test_a_place_that_is_found_by_expanding_everything_again_counts():
    deep: JsonObject = {}
    for _ in range(50):
        deep = {"items": deep}
    nested: JsonObject = {"$ref": "a"}
    for _ in range(30):
        nested = {"items": nested}
    # The schema counts about 300, and the 51 nodes of the bundle 408.
    for work, spent in ((900, False), (600, True)):
        with schemas.check_total(SchemaLimits(max_compile_schema_work=work)):
            (found,) = schemas.validate_schema(nested, {"a": deep})
        assert (found.message == MESSAGE, found.path == "") == (spent, spent)


def test_the_work_reaches_its_limit_and_not_past_it():
    with schemas.check_total(SchemaLimits(max_compile_schema_work=10)):
        budget = schemas._Budget(SchemaLimits())
        budget.charge(10)
        refused(lambda: budget.charge(1))


def test_a_total_inside_another_is_the_same_total():
    with schemas.check_total(SchemaLimits(max_compile_schema_work=100)):
        found = compile_source(titled(5), format="object", catalog=EMPTY)
    assert [d.message for d in found.diagnostics] == [MESSAGE]


def test_the_contracts_of_the_platform_do_not_count():
    with schemas.check_total(SchemaLimits(max_compile_schema_nodes=1, max_compile_schema_work=1)):
        assert schemas.validate_contract_payload("workflow", titled(1)) == ()


@pytest.mark.parametrize("value", [0, -1, 1.5, math.nan, math.inf, True, "1", None])
@pytest.mark.parametrize("name", ["max_compile_schema_nodes", "max_compile_schema_work"])
def test_the_limits_are_positive_whole_numbers(name, value):
    with pytest.raises(ValueError, match=name):
        SchemaLimits(**{name: value})


class TestTheTimeOfACall:
    """The CPU time of all the checks of a call, read while they count their work."""

    CATALOG = CatalogSnapshot.from_definitions([load_definition(action({"properties": {"a": {}}}))], tasks=[TASK])
    STEPS: list[JsonValue] = [
        *waits([{"title": "a"}, {"enum": [1, 2]}]),
        {"id": "c", "kind": "action", "uses": "send@1.0.0", "with": {"object": {"a": {"literal": 1}}}},
    ]
    DOCUMENT = workflow(STEPS)

    @pytest.fixture
    def clock(self, monkeypatch) -> list[int]:
        """The clock is read at every charge, and each time it is read a second has passed."""
        reads = [0]

        def cpu() -> float:
            reads[0] += 1
            return float(reads[0])

        monkeypatch.setattr(schemas, "_cpu", cpu)
        monkeypatch.setattr(schemas, "_CLOCK_WORK", 1)
        return reads

    def sweep(self, clock: list[int], call: Callable[[SchemaLimits], bool]) -> None:
        """A call is refused under every limit that it reaches; ``call`` says whether it passed, and checks how."""

        def limited(seconds: float) -> bool:
            clock[0] = 0
            return call(SchemaLimits(max_compile_cpu_seconds=seconds))

        assert limited(1e9)
        most = clock[0]
        assert most > 100
        assert limited(most)
        passed = [limited(seconds) for seconds in (0.5, 1, *range(2, most, most // 25 + 1))]
        # Once enough time passes, more does too.
        assert passed == sorted(passed)
        assert passed.count(False) > 10

    @pytest.mark.parametrize("total", [True, False])
    def test_a_draft_that_is_saved_or_read_is_refused_over_it(self, clock, admitted, total):
        def admit(limits: SchemaLimits) -> bool:
            seconds = limits.max_compile_cpu_seconds
            try:
                admitted(self.DOCUMENT, self.CATALOG, total=total, max_compile_cpu_seconds=seconds)
            except schemas.TotalLimit as failure:
                assert (failure.code, failure.path, failure.message) == ("RESOURCE_LIMIT", "", MESSAGE)
                return False
            return True

        self.sweep(clock, admit)

    def test_a_compile_is_refused_over_it(self, clock):
        limits = SchemaLimits(max_compile_cpu_seconds=1e9)
        whole = compile_source(self.DOCUMENT, format="object", catalog=self.CATALOG, schema_limits=limits).to_bytes()

        def compiled(limits: SchemaLimits) -> bool:
            found = compile_source(self.DOCUMENT, format="object", catalog=self.CATALOG, schema_limits=limits)
            if found.ok:
                assert found.to_bytes() == whole
            else:
                assert (found.artifact, found.validation_ok) == (None, False)
                assert ("WV-SCHEMA-RESOURCE_LIMIT", MESSAGE) in {(d.code, d.message) for d in found.diagnostics}
            return found.ok

        self.sweep(clock, compiled)

    @pytest.mark.parametrize("check", [validate_source, validate_authoring])
    def test_a_validation_without_a_catalog_is_refused_over_it(self, clock, check):
        def validated(limits: SchemaLimits) -> bool:
            found = check(self.DOCUMENT, format="object", schema_limits=limits)
            assert found.validation_ok or MESSAGE in {d.message for d in found.diagnostics}
            return found.validation_ok

        self.sweep(clock, validated)

    def test_what_a_compile_does_outside_its_checks_takes_none(self, monkeypatch):
        now = [0.0]
        monkeypatch.setattr(schemas, "_cpu", lambda: now[0])

        def later(call: Any) -> Any:
            def slow(*args: Any, **options: Any) -> Any:
                assert schemas._check_total.get().started is None
                now[0] += 100
                return call(*args, **options)

            return slow

        monkeypatch.setattr(analyzer._Analyzer, "expression", later(analyzer._Analyzer.expression))
        assert compile_source(self.DOCUMENT, format="object", catalog=self.CATALOG).ok
        assert now[0] > 100

    @pytest.mark.parametrize(
        "check",
        [
            lambda: schemas.validate_schema({"title": "a"}, {}),
            lambda: schemas.validate_payload({"type": "string"}, 1, {}),
            lambda: schemas.payload_issues({"type": "string"}, 1, {}),
            lambda: schemas.validate_contract_payload("workflow", {}),
            lambda: check_compatibility({"type": "string"}, {"type": "integer"}, {}),
            lambda: admit_authoring({"kind": "Workflow"}, EMPTY),
        ],
    )
    def test_each_check_takes_its_time(self, clock, check):
        with schemas.check_total(SchemaLimits(max_compile_cpu_seconds=1e9)):
            for _ in range(2):
                before = schemas._check_total.get().spent
                check()
                assert schemas._check_total.get().spent > before
                assert schemas._check_total.get().started is None

    def test_the_checks_of_a_call_share_it(self, monkeypatch):
        now = [0.0]
        monkeypatch.setattr(schemas, "_cpu", lambda: now[0])
        monkeypatch.setattr(schemas, "_CLOCK_WORK", 1)
        with schemas.check_total(SchemaLimits(max_compile_cpu_seconds=10)):
            for _ in range(5):
                with schemas.timed():
                    now[0] += 1
                    with schemas.timed():
                        schemas.spend(work=1)
                        now[0] += 1
                now[0] += 100
            with schemas.timed():
                schemas.spend(work=1)
                now[0] += 0.5
                refused(lambda: schemas.spend(work=1))

    def test_a_comparison_of_two_schemas_that_compares_nothing_reads_it(self, clock):
        wide: JsonObject = {"type": "object", "properties": {f"p{i}": {"type": "string"} for i in range(20)}}
        with schemas.check_total(SchemaLimits(max_compile_cpu_seconds=1e9), counted=False):
            assert check_compatibility(wide, {**wide, "title": "t"}, {}) == "compatible"
            total = schemas._check_total.get()
        assert total is not None and (clock[0] > 20, total.work, total.nodes) == (True, 0, 0)
        with schemas.check_total(SchemaLimits(max_compile_cpu_seconds=5)), pytest.raises(TypeCheckLimit):
            check_compatibility(wide, {**wide, "title": "t"}, {})

    def test_it_is_not_read_for_what_is_published_or_runs(self, clock):
        limits = SchemaLimits(max_compile_cpu_seconds=1e9)
        artifact = compile_source(self.DOCUMENT, format="object", catalog=self.CATALOG, schema_limits=limits).artifact
        assert artifact is not None
        clock[0] = 0
        assert import_artifact(artifact.to_bytes() + b"   ").digest == artifact.digest
        assert schemas.validate_schema({"title": "a"}, {"b": {}}) == ()
        assert schemas.validate_payload({"enum": [1]}, 1, {}) == ()
        assert clock[0] == 0

    def test_it_is_read_before_much_work_was_done(self, monkeypatch):
        made: list[int] = []
        monkeypatch.setattr(schemas, "_cpu", lambda: made.append(1) or 0.0)
        with schemas.check_total(SchemaLimits()), schemas.timed():
            budget, trusted = schemas._Budget(SchemaLimits()), schemas._Budget(SchemaLimits(), trusted=True)
            for used in (budget, trusted):
                made.clear()
                for _ in range(10_000):
                    used.charge()
                assert 9 <= len(made) <= 11
            made.clear()
            # A document that isn't known yet costs far more than one unit a node.
            schemas.validate_schema({"required": [f"p{i}" for i in range(100)]}, {})
            assert made

    @pytest.mark.parametrize(("seconds", "saved"), [(15.0, True), (19.9, True), (20.1, False)])
    def test_a_draft_has_twenty_seconds_by_default(self, monkeypatch, seconds, saved):
        # The clock is read at every charge, and the checks seem to have spent ``seconds`` since they started.
        reads = iter([0.0])
        monkeypatch.setattr(schemas, "_cpu", lambda: next(reads, seconds))
        monkeypatch.setattr(schemas, "_CLOCK_WORK", 1)
        try:
            admit_authoring(self.DOCUMENT, self.CATALOG, incomplete=True, total=True)
        except schemas.TotalLimit:
            assert not saved
        else:
            assert saved

    def test_nothing_more_is_done_over_it(self, monkeypatch):
        over = SchemaLimits().max_compile_cpu_seconds + 0.5
        monkeypatch.setattr(schemas, "_cpu", iter([0.0, *[over] * 4]).__next__)
        with schemas.check_total(SchemaLimits(), counted=False), schemas.timed():
            schemas.spend(work=999)
            for _ in range(3):
                refused(lambda: schemas.spend(work=1))

    def test_the_units_and_nodes_of_what_is_read_are_not_limited(self, admitted):
        admitted(titled(50), total=False, max_compile_schema_nodes=1, max_compile_schema_work=1)
        refused(lambda: admitted(titled(50), total=False, max_compile_cpu_seconds=1e-9))


def test_the_shipped_documents_are_far_below_the_limits(monkeypatch):
    expected = [answers(document) for _, document in DOCUMENTS]
    tenth = partial(SchemaLimits, max_compile_schema_nodes=2_000, max_compile_schema_work=200_000)
    monkeypatch.setattr(admission, "SchemaLimits", tenth)
    for (_, document), answer in zip(DOCUMENTS, expected, strict=True):
        result = compile_source(document, format="object", catalog=EMPTY, schema_limits=tenth())
        assert json.loads(result.to_bytes()) == json.loads(answer[1])
