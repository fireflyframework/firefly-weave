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

"""The work of admitting a definition grows with what it holds, and its answers don't depend on how it is nested."""

from collections import Counter
from collections.abc import Callable

import pytest
import schema_reference
from hypothesis import example, given, settings
from hypothesis import strategies as st
from test_shared_schema_checks import EMPTY, SCHEMAS, SLOW, TASK, action, text_of, workflow

from firefly_weave.compiler import admission, schemas
from firefly_weave.compiler.admission import admit_authoring
from firefly_weave.compiler.catalog import CatalogSnapshot
from firefly_weave.compiler.schema_profile import SchemaLimits
from firefly_weave.contracts.definitions import load_definition
from firefly_weave.contracts.values import JsonObject, JsonValue
from firefly_weave.operations.redaction import Classification


class TestModelSteps:
    """A model step is also admitted as the action it calls, with its prompt, its context and its profile."""

    @pytest.fixture
    def looked_up(self, monkeypatch) -> Counter[str]:
        """How often admission looked up the action of a step, by its reference."""
        found: Counter[str] = Counter()
        real = admission._Admission.spec

        def spec(known: admission._Admission, kind: str, reference: JsonValue) -> JsonObject | None:
            found[str(reference)] += 1
            return real(known, kind, reference)

        monkeypatch.setattr(admission._Admission, "spec", spec)
        return found

    @pytest.mark.parametrize("place", ["prompt", "context", "uses", "other"])
    @pytest.mark.parametrize("depth", [1, 2, 10])
    def test_each_one_is_admitted_once_however_deep_it_is(self, looked_up, place, depth):
        step: JsonObject = {"kind": "llm", "uses": "m0@1.0.0"}
        for level in range(1, depth):
            step = {"kind": "llm", "uses": f"m{level}@1.0.0", "prompt": {}, "context": {}, place: step}
        admit_authoring(workflow([step]), EMPTY, incomplete=True)
        assert sum(looked_up.values()) == depth
        assert set(looked_up.values()) == {1}

    @pytest.mark.parametrize("place", ["prompt", "context"])
    @pytest.mark.parametrize("value", ["open", "secret"])
    def test_its_literals_are_bound_to_the_schema_of_its_action(self, place, value):
        target: JsonObject = {"properties": {place: {"properties": {"secret": {"x-secret": True}}}}}
        catalog = CatalogSnapshot.from_definitions([load_definition(action(target))], tasks=[TASK])
        bound: JsonObject = {"kind": "llm", "uses": "send@1.0.0", place: {"object": {value: {"literal": 1}}}}
        if value == "open":
            admit_authoring(workflow([bound]), catalog, incomplete=True)
        else:
            with pytest.raises(schemas._Failure, match="SECRET_VALUE"):
                admit_authoring(workflow([bound]), catalog, incomplete=True)

    @pytest.mark.parametrize("value", ["open", "secret"])
    def test_its_profile_is_bound_to_the_schema_of_its_action(self, value):
        target: JsonObject = {"properties": {"profile": {"properties": {"secret": {"x-secret": True}}}}}
        catalog = CatalogSnapshot.from_definitions([load_definition(action(target))], tasks=[TASK])
        step: JsonObject = {"kind": "llm", "uses": "send@1.0.0", "profile": "p"}
        document = workflow([step], llmProfiles={"p": {value: 1}})
        if value == "open":
            admit_authoring(document, catalog, incomplete=True)
        else:
            with pytest.raises(schemas._Failure, match="SECRET_VALUE"):
                admit_authoring(document, catalog, incomplete=True)


NAMES = st.sampled_from(["a", "b", "ab"])
VALUES = st.sampled_from([1, 1.0, True, None, "a", {"a": 1}, {"ab": {"b": 1}}, [1], [], {}])
EXPRESSIONS = st.recursive(
    st.one_of(
        st.builds(lambda v: {"literal": v}, VALUES),
        st.just({"ref": "/input/a"}),
        st.just({"op": {"name": "eq", "args": 1}}),
        st.just({"op": {"name": "eq", "args": 1, "more": {"literal": 1}}}),
        st.just({"other": {"literal": 1}}),
    ),
    lambda children: st.one_of(
        st.builds(lambda v: {"object": v}, st.dictionaries(NAMES, st.one_of(children, st.just(1)), max_size=3)),
        st.builds(lambda v: {"array": v}, st.lists(st.one_of(children, st.none()), max_size=3)),
        st.builds(lambda v: {"op": {"name": "eq", "args": v}}, st.lists(children, max_size=3)),
    ),
    max_leaves=12,
)


def tree(depth: int, leaf: JsonObject) -> JsonObject:
    return leaf if depth == 0 else {"object": {"a": tree(depth - 1, leaf), "b": tree(depth - 1, leaf)}}


class TestBindings:
    @settings(max_examples=800, deadline=None, suppress_health_check=SLOW)
    @given(
        schema=SCHEMAS,
        expression=EXPRESSIONS,
        work=st.sampled_from([5, 10, 20, 40, 80, 160, 100_000]),
        bundle=st.sampled_from([{}, {"a": {"properties": {"a": {"x-secret": True}}}}, {"a": {}, "b": {"$ref": "a"}}]),
    )
    @example({}, tree(3, {"literal": 1}), 100_000, {})
    @example({"patternProperties": {"(a{3}){3}": {}}}, tree(2, {"literal": 1}), 100_000, {})
    @example({}, {"op": {"name": "eq", "args": [{"literal": None}, {"literal": 1}]}}, 100_000, {})
    @example(
        {"properties": {"a": {"x-secret": True}}}, {"op": {"name": "eq", "args": [tree(1, {"literal": 1})]}}, 80, {}
    )
    def test_each_one_answers_and_works_as_with_its_values_made_whole(self, schema, expression, work, bundle):
        limits = SchemaLimits(max_validation_work=work)

        def found(check: Callable[[Classification, JsonObject, JsonObject], None]) -> object:
            try:
                policy = Classification(schema, bundle, limits)
                check(policy, schema, expression)
            except schemas._Failure as failure:
                return type(failure), failure.code, failure.path, failure.message
            return policy.budget.work

        before = text_of([schema, expression])
        assert found(admission.check_binding) == found(schema_reference.check_binding)
        assert text_of([schema, expression]) == before

    @pytest.fixture
    def checked(self, monkeypatch) -> list[JsonValue]:
        """The values that bindings were checked with."""
        found: list[JsonValue] = []
        real = Classification.check

        def check(
            policy: Classification, schema: JsonValue, value: JsonValue, document: str = "", depth: int = 0
        ) -> None:
            if depth == 0:
                found.append(value)
            real(policy, schema, value, document, depth)

        monkeypatch.setattr(Classification, "check", check)
        return found

    @pytest.mark.parametrize("depth", [1, 4, 8])
    @pytest.mark.parametrize("leaf", [{"literal": 1}, {"ref": "/input"}])
    def test_one_value_is_checked_once(self, checked, depth, leaf):
        admission.admit_binding({}, tree(depth, leaf), {}, SchemaLimits())
        assert len(checked) == 1

    def test_the_values_of_an_operation_share_what_they_have_in_common(self, checked):
        choice: JsonObject = {"op": {"name": "eq", "args": [{"literal": 1}, {"literal": 2}]}}
        fixed = tree(4, {"literal": 0})
        listed: JsonObject = {"array": [choice, fixed]}
        admission.admit_binding({}, {"object": {"fixed": fixed, "choice": choice, "list": listed}}, {}, SchemaLimits())
        assert [value["choice"] for value in checked] == [None, 1, 2, None, None]
        assert [value["list"][0] for value in checked] == [None, None, None, 1, 2]
        whole = checked[0]
        assert all(value["fixed"] is whole["fixed"] for value in checked)
        assert all(value["list"][1] is whole["list"][1] for value in checked)

    def test_the_limits_of_a_draft_admit_what_they_admitted(self, checked):
        """24 bindings of 1,024 literals each."""
        bindings: list[JsonValue] = [{"outputSchema": {}, "output": tree(10, {"literal": 1})} for _ in range(24)]
        admit_authoring({"kind": "Workflow", "x": bindings}, EMPTY, incomplete=True, total=True)
        assert sum(isinstance(value, dict) and set(value) == {"a", "b"} for value in checked) == 24
