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

"""The platform reviews AI agent tools and counts their parameters as Studio's agent tools corpus says."""

import json
from pathlib import Path
from typing import Any

import pytest

from firefly_weave.compiler.agent_tools import default_approval, model_parameters
from firefly_weave.contracts.agent_turns import wire_json

CORPUS = json.loads(Path("studio/tests/fixtures/agent-tools-corpus.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", CORPUS["approvals"], ids=lambda case: f"{case['target']} {case['sideEffect']}")
def test_default_approval_matches_the_corpus(case: dict[str, Any]) -> None:
    assert default_approval(case["target"], case["sideEffect"]) == case["approval"]


def test_the_corpus_covers_every_tool_target_and_side_effect() -> None:
    pairs = {(case["target"], case["sideEffect"]) for case in CORPUS["approvals"]}
    effects = {None, "read_only", "idempotent", "idempotency_key", "non_idempotent"}
    assert {("action", effect) for effect in effects} | {("workflow", None), ("human", None)} <= pairs


@pytest.mark.parametrize("case", CORPUS["sizes"], ids=lambda case: str(case["name"]))
def test_parameter_bytes_match_the_corpus(case: dict[str, Any]) -> None:
    parameters = model_parameters(case["inputSchema"], case["fixed"])
    assert parameters == case["parameters"]
    assert wire_json(parameters) == case["wire"]
    assert len(case["wire"].encode()) == case["bytes"]
