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

"""The language examples have their final shape, and every feature they use compiles."""

import json
from pathlib import Path

import pytest

from firefly_weave.compiler.api import compile_source, validate_authoring
from firefly_weave.compiler.catalog import CatalogSnapshot
from firefly_weave.compiler.parser import parse_source
from firefly_weave.contracts.definitions import load_definition

EXAMPLES = Path("examples/language")
EXPECTED = {
    "notify-customer.workflow.yaml": [],
    "order-summary.workflow.yaml": [],
    "notify-overdue.workflow.yaml": [],
    "order-intake.workflow.yaml": [],
    "move-between-systems.workflow.yaml": [],
    "step-errors.workflow.yaml": [],
    "notify-team.workflow.yaml": [],
}


def test_every_language_example_is_listed():
    assert sorted(path.name for path in EXAMPLES.glob("*.yaml")) == sorted(EXPECTED)


@pytest.mark.parametrize("name", sorted(EXPECTED))
def test_example_shape_is_final_and_unsupported_features_are_reported(name):
    text = (EXAMPLES / name).read_text()
    load_definition(parse_source(text, format="yaml").value)
    result = validate_authoring(text, format="yaml", filename=name)
    reported = sorted(
        (d.path, d.message.split("language feature ")[1].split(",")[0])
        for d in result.diagnostics
        if d.code == "WV-COMP-UNSUPPORTED_FEATURE"
    )
    assert reported == EXPECTED[name]
    assert [d.code for d in result.diagnostics if d.severity == "error"] == ["WV-COMP-UNSUPPORTED_FEATURE"] * len(
        EXPECTED[name]
    )


@pytest.mark.parametrize(
    "name", ["notify-customer.workflow.yaml", "order-summary.workflow.yaml", "notify-team.workflow.yaml"]
)
def test_self_contained_examples_compile(name):
    text = (EXAMPLES / name).read_text()
    result = compile_source(text, format="yaml", catalog=CatalogSnapshot.from_definitions([]))
    assert result.ok, [d.code for d in result.diagnostics]


def test_an_event_triggered_workflow_keeps_the_first_ir_version():
    """A trigger reads eventTrigger from the published definition, so the executable needs no language feature."""
    text = (EXAMPLES / "notify-team.workflow.yaml").read_text()
    result = compile_source(text, format="yaml", catalog=CatalogSnapshot.from_definitions([]))
    assert result.ok, [d.code for d in result.diagnostics]
    executable = json.loads(result.to_bytes())["artifact"]["executable"]
    assert (executable["irVersion"], executable.get("features", [])) == ("weave/ir-v1alpha1", [])


def test_order_intake_compiles_with_the_workflow_it_calls():
    callee = load_definition(
        parse_source((EXAMPLES / "notify-customer.workflow.yaml").read_text(), format="yaml").value
    )
    result = compile_source(
        (EXAMPLES / "order-intake.workflow.yaml").read_text(),
        format="yaml",
        catalog=CatalogSnapshot.from_definitions([callee]),
    )
    assert result.ok, [d.code for d in result.diagnostics]
