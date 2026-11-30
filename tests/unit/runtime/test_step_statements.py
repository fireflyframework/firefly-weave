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

"""How persist groups a transition's step changes into statements."""

import json

from firefly_weave.runtime.models import StepChange
from firefly_weave.runtime.repository import step_statements


def written(statements: list[str]) -> list[list[tuple[str, str, object]]]:
    return [[(c["node_id"], c["status"], c["output"]) for c in json.loads(s)] for s in statements]


def test_distinct_steps_share_one_statement_in_their_order():
    changes = [StepChange(node_id=f"work[{n}]", status="completed", output={"n": n}) for n in range(500)]

    assert written(step_statements(changes)) == [[(f"work[{n}]", "completed", {"n": n}) for n in range(500)]]


def test_a_step_changed_twice_is_written_twice_in_order():
    changes = [
        StepChange(node_id="a", status="waiting"),
        StepChange(node_id="b", status="completed", output=1),
        StepChange(node_id="a", status="completed", output=[2]),
        StepChange(node_id="a", status="failed"),
    ]

    assert written(step_statements(changes)) == [
        [("a", "waiting", None), ("b", "completed", 1)],
        [("a", "completed", [2])],
        [("a", "failed", None)],
    ]


def test_no_statement_holds_more_than_its_bound_unless_one_change_does(monkeypatch):
    from firefly_weave.runtime import repository

    # Each of these changes is 154 bytes of JSON: two fit in 400 bytes with the brackets and a comma, three do not.
    monkeypatch.setattr(repository, "STEP_STATEMENT_BYTES", 400)
    changes = [StepChange(node_id=f"s{n}", status="completed", output="x" * 100) for n in range(5)]
    changes.append(StepChange(node_id="big", status="completed", output="y" * 1000))

    statements = step_statements(changes)

    assert written(statements) == [
        [("s0", "completed", "x" * 100), ("s1", "completed", "x" * 100)],
        [("s2", "completed", "x" * 100), ("s3", "completed", "x" * 100)],
        [("s4", "completed", "x" * 100)],
        [("big", "completed", "y" * 1000)],
    ]
    assert [len(statement) for statement in statements[:3]] == [311, 311, 156]


def test_no_change_needs_no_statement():
    assert step_statements([]) == []
