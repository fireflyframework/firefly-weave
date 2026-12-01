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

"""The path a diagnostic names is bounded, whoever makes the diagnostic."""

import json

import pytest

from firefly_weave.compiler import parser
from firefly_weave.compiler.api import validate_source
from firefly_weave.compiler.schemas import validate_payload
from firefly_weave.contracts.diagnostics import Diagnostic, RelatedLocation

# The most characters of a path.
MOST = 1024
LONG = "~" * 5_000 + "😀"


def diagnostic(path, **fields):
    return Diagnostic(code="WV-TEST-X", severity="error", stage="schema", message="m", path=path, **fields)


def test_a_path_up_to_the_limit_is_whole_and_a_longer_one_names_the_place_above():
    whole = "/a/" + "k" * (MOST - 3)
    assert diagnostic(whole).path == whole
    assert diagnostic(whole + "k").path == "/a"
    assert diagnostic(whole + "/0").path == whole
    assert diagnostic("/" + "k" * MOST).path == ""
    assert RelatedLocation(path=whole).path == whole
    assert RelatedLocation(path=whole + "k/0").path == "/a"
    with pytest.raises(ValueError):
        diagnostic("k" * MOST + "/a")


def test_an_edit_whose_place_is_too_long_to_name_is_left_out():
    whole = "/" + "k" * (MOST - 1)
    assert diagnostic("", suggestedEdit={"path": whole, "value": 1}).suggested_edit.path == whole
    assert diagnostic("", suggestedEdit={"path": whole + "k", "value": 1}).suggested_edit is None


def duplicates(key, format, count=2):
    name = json.dumps(key, ensure_ascii=False)
    lead = "? " if format == "yaml" else ""
    return '{"a/b" : [0,{' + lead + name + " : {" + ",".join(['"c" : 1'] * count) + "}}]}"


NEAREST = {
    "k": "/a~1b/1/k/c",
    # A name counts as it is escaped.
    "~" * 507: "/a~1b/1/" + "~0" * 507 + "/c",
    "~" * 508: "/a~1b/1/" + "~0" * 508,
    "~" * 509: "/a~1b/1",
    LONG: "/a~1b/1",
}


@pytest.mark.parametrize("format", ["json", "yaml"])
def test_a_parse_failure_names_the_nearest_place_it_can(format):
    for key, path in NEAREST.items():
        with pytest.raises(parser.ParseFailure) as caught:
            parser.parse_source(duplicates(key, format), format=format, filename="f")
        (issue,) = caught.value.diagnostics
        assert issue.path == issue.related[0].path == path
        # Where it is in the text is exact.
        assert issue.source.column - issue.related[0].source.column == len('"c" : 1,')


@pytest.mark.parametrize("format", ["json", "yaml"])
def test_many_parse_failures_under_a_long_name_stay_small(format):
    with pytest.raises(parser.ParseFailure) as caught:
        parser.parse_source(duplicates(LONG, format, 150), format=format)
    assert len(caught.value.diagnostics) == 100
    assert sum(len(issue.model_dump_json()) for issue in caught.value.diagnostics) < 100_000


def test_many_payload_issues_under_a_long_name_stay_small():
    schema = {"type": "object", "properties": {LONG: {"type": "array", "items": {"type": "string"}}}}
    issues = validate_payload(schema, {LONG: [0] * 200}, {})
    assert len(issues) == 100
    assert {issue.path for issue in issues} == {""}


def test_an_issue_of_a_definition_under_a_long_name_names_the_place_above():
    action = {"inputSchema": {"$ref": "Unknown"}, "outputSchema": {}, "sideEffect": "read_only", "timeoutSeconds": 1}
    document = {
        "apiVersion": "weave/v1alpha1",
        "kind": "Connector",
        "metadata": {"name": "sample", "version": "1.0.0"},
        "spec": {
            "adapter": "fixture",
            "configSchema": {},
            "authSchema": {},
            "actions": {"k" * 5_000: action},
            "compatibility": {"apiVersion": "weave/v1alpha1"},
            "limits": {"maxRequestBytes": 1, "maxResponseBytes": 1, "maxTimeoutSeconds": 1},
        },
    }
    result = validate_source(json.dumps(document), format="json")
    assert [(issue.code, issue.path) for issue in result.diagnostics] == [("WV-SCHEMA-INVALID_REF", "/spec/actions")]
