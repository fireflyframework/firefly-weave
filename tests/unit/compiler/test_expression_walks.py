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

"""The walks of an expression keep the place of each node, so the names above a node aren't repeated in it."""

import gc
import json
import tracemalloc
from collections.abc import Callable

import pytest

from firefly_weave.compiler.api import compile_source, validate_source
from firefly_weave.compiler.catalog import CatalogSnapshot
from firefly_weave.compiler.decision_tables import validate_decision_expressions
from firefly_weave.compiler.expressions import ExpressionFailure, count_expression_nodes
from firefly_weave.contracts.values import JsonObject

# A name whose pointer text is long for its bytes: "~" is written "~0", and an emoji takes 4 bytes of a string.
LONG = "~\U0001f600" * 1_700


def under(name: str) -> JsonObject:
    """An expression with 200 items under one name: a document of about 13 KB with the long one."""
    return {"object": {name: {"array": [{"literal": index} for index in range(200)]}}}


def workflow(value: JsonObject) -> JsonObject:
    step = {"id": "t", "kind": "transform", "value": value}
    return {
        "apiVersion": "weave/v1alpha1",
        "kind": "Workflow",
        "metadata": {"name": "orders", "version": "1.0.0"},
        "spec": {"inputSchema": {"type": "object"}, "outputSchema": {}, "steps": [step], "output": {"literal": 1}},
    }


CHECKS: dict[str, Callable[[JsonObject], object]] = {
    "compile": lambda value: compile_source(workflow(value), format="object", catalog=CatalogSnapshot.empty()),
    "validate": lambda value: validate_source(workflow(value), format="object"),
    "decision table": lambda value: validate_decision_expressions(
        {"rules": [{"when": {"literal": True}, "output": value}]}
    ),
    "count": count_expression_nodes,
}


def peak(check: Callable[[JsonObject], object], name: str) -> int:
    value = under(name)
    check(value)
    gc.collect()
    tracemalloc.start()
    try:
        check(value)
        return tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()


# An operator without its operand, under a name that a pointer escapes.
FAILING: JsonObject = {"object": {"a/b": {"array": [{"literal": 1}, {"op": {"name": "not", "args": []}}]}}}


def failure(check: str) -> tuple[str, str]:
    """The code and the place of what the check says of ``FAILING``."""
    try:
        found = CHECKS[check](FAILING)
    except ExpressionFailure as error:
        return error.code, error.path
    issue = next(each for each in found.diagnostics if each.severity == "error")  # type: ignore[attr-defined]
    return issue.code, issue.path


@pytest.mark.parametrize(
    ("check", "named"),
    [
        ("compile", "/spec/steps/0/value/object/a~1b/array/1/op"),
        ("count", "/object/a~1b/array/1/op"),
        ("decision table", "/spec/rules/0/output/object/a~1b/array/1/op"),
        ("validate", "/spec/steps/0/value/object/a~1b/array/1/op"),
    ],
)
def test_a_long_name_costs_its_length_once_and_a_failure_names_its_place_in_full(check, named):
    assert 12_000 < len(json.dumps(workflow(under(LONG)), ensure_ascii=False).encode()) < 14_000
    assert peak(CHECKS[check], LONG) - peak(CHECKS[check], "n") < 1_000_000
    assert failure(check) == ("WV-EXPR-ARITY", named)


def test_a_long_branch_name_is_refused_before_a_step_repeats_it():
    # A branch name has the characters of a step's name, and the place of each step inside the branch names it.
    def fork(name: str) -> JsonObject:
        inside = [{"id": f"s{index}", "kind": "transform", "value": {"literal": index}} for index in range(110)]
        found = workflow({"literal": 1})
        branches = {name: {"steps": inside, "output": {"literal": 1}}}
        found["spec"]["steps"] = [{"id": "fork", "kind": "parallel", "concurrency": 1, "branches": branches}]  # type: ignore[index]
        return found

    def compiled(name: str) -> Callable[[JsonObject], object]:
        return lambda _: compile_source(fork(name), format="object", catalog=CatalogSnapshot.empty())

    long = "b" * 6_000
    assert 12_000 < len(json.dumps(fork(long)).encode()) < 14_000
    assert peak(compiled(long), "n") - peak(compiled("n"), "n") < 1_000_000
