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
"""What classifies a step's output in run views and step tests: an AI agent's by its own output guard."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "runtime"))

from agent_fixtures import LOOKUP, PROFILE, agent, compiled, node_of_ir, workflow  # noqa: E402

from firefly_weave.operations.fact_reads import output_schemas  # noqa: E402
from firefly_weave.operations.redaction import project  # noqa: E402


def answered(profile=None):
    return {
        "result": "Order A-17 has shipped.",
        "usage": {"requests": 1, "inputTokens": 90, "outputTokens": 10, "toolCalls": 1},
        "text": "",
        "turns": 2,
        "stopReason": "final",
        "provider": (profile or PROFILE)["provider"],
        "model": (profile or PROFILE)["model"],
    }


def projected(value, document):
    ir = compiled(document)
    schemas = output_schemas(ir, node_of_ir(ir))
    bundle = {
        dependency.reference: dependency.document for dependency in ir.dependencies if dependency.kind == "Schema"
    }
    return [project(value, schema, bundle) for schema in schemas]


def test_an_agents_answer_is_classified_by_its_output_guard_and_shown():
    projections = projected(answered(), workflow(agent(tools=[LOOKUP])))
    assert [(item.available, item.value) for item in projections] == [(True, answered())]


def test_a_result_field_marked_secret_stays_out_of_an_agents_answer():
    profile = {
        **PROFILE,
        "outputSchema": {
            "type": "object",
            "properties": {"status": {"type": "string"}, "token": {"type": "string", "x-secret": True}},
            "required": ["status", "token"],
            "additionalProperties": False,
        },
    }
    value = {**answered(profile), "result": {"status": "shipped", "token": "canary-token-7731"}}
    projections = projected(value, workflow(agent(tools=[LOOKUP]), profile=profile))
    assert projections and not projections[0].available
    assert [omission.reason for omission in projections[0].omissions] == ["classified_secret"]
    assert "canary-token-7731" not in str(projections[0].value)


def test_an_agent_whose_artifact_has_no_output_guard_stays_withheld():
    ir = compiled(workflow(agent(tools=[LOOKUP])))
    node = node_of_ir(ir)
    unguarded = ir.model_copy(update={"guards": [guard for guard in ir.guards if guard.purpose != "agent_output"]})
    assert output_schemas(unguarded, node) == []
