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

"""Test data copied from a run keeps no text shaped like a key or a token, wherever no schema marks it secret."""

import json
from pathlib import Path
from typing import Any

import pytest
from test_studio_test_data_check import ACTION, PIN, WORKFLOW, client, pair

from firefly_weave.contracts.studio_documents import StudioTestData
from firefly_weave.studio.test_data_patterns import secret_shaped, with_patterns

BEARER = "Bearer q8Zt1mW4xP0aLk7r"
SK_KEY = "sk-live" + "R4nd0mK3yV4lu3s9" * 2
RUN = {
    "source": "run",
    "runId": "7f3e2a10-9c4b-4d8e-a1f6-2b5c8d9e0a13",
    "runEnvironmentId": "1d6b1a52-5d2e-4a43-9a0e-6f0c2b8f4a11",
}
LOOKUP = {"name": "lookup_order", "arguments": {"id": "A-17"}}


def data(**fields: Any) -> StudioTestData:
    document = {"schemaVersion": 1, "kind": "weave.studio/testData", "updatedAt": "2026-10-20T10:00:00Z", **fields}
    return StudioTestData.model_validate_json(json.dumps(document), by_alias=True, by_name=False)


@pytest.mark.parametrize("planted", [BEARER, SK_KEY, f"the key is {SK_KEY}."])
def test_a_run_value_holding_a_token_or_key_is_named_and_a_plain_one_is_not(planted):
    found = secret_shaped(
        data(
            input={"value": {"note": planted}, **RUN},
            pins={
                "check": {**PIN, **RUN, "output": {"reply": planted}},
                "plain": {**PIN, **RUN, "output": {"reply": "Order A-17 has shipped."}},
            },
            humans={"review": {"decision": "approve", "data": {"note": planted}, **RUN}},
            signals={"paid": {"payload": [planted], **RUN}},
        )
    )

    assert found == {"/input": None, "/pins/check": None, "/humans/review": None, "/signals/paid": None}


def test_a_key_in_an_object_s_field_name_is_found_too():
    assert secret_shaped(data(pins={"check": {**PIN, **RUN, "output": {SK_KEY: 1}}})) == {"/pins/check": None}


def test_values_a_builder_typed_are_left_to_the_builder():
    # Only data recorded from a run or a test call is copied without anybody reading it first.
    manual = data(input={"value": BEARER, "source": "manual"}, pins={"check": {**PIN, "output": BEARER}})

    assert secret_shaped(manual) == {}
    test_call = data(
        pins={
            "check": {
                **PIN,
                "source": "test-call",
                "runId": "0b9d4c21-6e7f-4a8b-9c0d-1e2f3a4b5c6d",
                "runEnvironmentId": RUN["runEnvironmentId"],
                "output": SK_KEY,
            }
        }
    )
    assert secret_shaped(test_call) == {"/pins/check": None}


def test_an_agent_s_turns_name_each_turn_whose_arguments_or_answer_hold_one():
    call = {"name": "lookup_order", "arguments": {"id": BEARER}}
    entry = {
        "turns": [{"toolCalls": [call]}, {"toolCalls": [LOOKUP]}, {"final": f"Use {SK_KEY}"}],
        **RUN,
    }

    assert secret_shaped(data(aiTurns={"support": entry})) == {"/aiTurns/support": (0, 2)}
    clean = {**entry, "turns": [{"toolCalls": [LOOKUP]}, {"final": "Order A-17 has shipped."}]}
    assert secret_shaped(data(aiTurns={"support": clean})) == {}


def test_remembered_messages_that_hold_one_refuse_the_whole_entry():
    entry = {
        "turns": [{"final": "Shipped."}],
        "memory": [{"role": "user", "content": f"my key is {SK_KEY}"}],
        **RUN,
    }

    assert secret_shaped(data(aiTurns={"support[2]": entry})) == {"/aiTurns/support[2]": None}


def test_a_called_workflow_s_mock_from_a_run_is_checked():
    mocks = {"notify@1.0.0": {"mocks": {"send": {"output": {"auth": BEARER}, **RUN}}}}

    assert secret_shaped(data(workflows=mocks)) == {"/workflows/notify@1.0.0/mocks/send": None}


def body(document: StudioTestData) -> dict[str, Any]:
    return {
        "source": json.dumps(WORKFLOW),
        "format": "json",
        "definitions": [ACTION],
        "catalog": "none",
        "testData": document.model_dump(mode="json", by_alias=True),
    }


def test_the_host_s_check_refuses_them_by_pointer_and_never_echoes_them(tmp_path: Path):
    document = data(
        input={"value": {"customerId": BEARER}, **RUN},
        pins={
            "check": {**PIN, **RUN, "output": {"eligible": True}},
            "check[2]": {**PIN, "output": {"eligible": "yes"}},
        },
    )
    with client(tmp_path) as browser:
        answer = browser.post("/studio/local/testdata/check", json=body(document), headers=pair(browser))

    assert answer.status_code == 200
    assert answer.json() == {
        "entries": [
            {"path": "/input", "ok": False, "code": "WV-STUDIO-TESTDATA-PATTERN"},
            {"path": "/pins/check", "ok": True},
            # A schema's own refusal comes first.
            {"path": "/pins/check[2]", "ok": False, "code": "WV-STUDIO-TESTDATA-SCHEMA"},
        ]
    }
    assert "q8Zt1mW4xP0aLk7r" not in answer.text


def test_a_schema_s_refusal_comes_first_and_an_agent_s_turns_are_named():
    entry = {"turns": [{"toolCalls": [{"name": "lookup_order", "arguments": {"id": SK_KEY}}]}, {"final": "x"}], **RUN}
    typed = {"turns": entry["turns"], "source": "manual"}
    document = data(aiTurns={"support": entry, "support[2]": entry, "support[3]": typed})

    verdicts = with_patterns(
        [
            ("/aiTurns/support", None),
            ("/aiTurns/support[2]", "WV-STUDIO-TESTDATA-SCHEMA"),
            ("/aiTurns/support[3]", None),
        ],
        document,
    )

    assert verdicts == [
        ("/aiTurns/support", "WV-STUDIO-TESTDATA-PATTERN", (0,)),
        ("/aiTurns/support[2]", "WV-STUDIO-TESTDATA-SCHEMA", None),
        ("/aiTurns/support[3]", None, None),
    ]
