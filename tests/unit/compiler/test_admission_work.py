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

import pytest
from test_shared_schema_checks import EMPTY, TASK, action, workflow

from firefly_weave.compiler import admission, schemas
from firefly_weave.compiler.admission import admit_authoring
from firefly_weave.compiler.catalog import CatalogSnapshot
from firefly_weave.contracts.definitions import load_definition
from firefly_weave.contracts.values import JsonObject, JsonValue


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
