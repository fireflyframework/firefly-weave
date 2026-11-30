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

"""Persist writes a transition's step changes in as few statements as it can, on real PostgreSQL: the usage charged
and the refusals are those of one statement per change under the row charge, which is how persist wrote them before."""

import json
from uuid import uuid4

import pytest
from sqlalchemy import text
from test_recovery_isolation import platform  # noqa: F401
from test_usage_charge_per_statement import FENCE, ids, replay

from firefly_weave.access.audit import AuditContext
from firefly_weave.contracts.runtime import StartRunRequest
from firefly_weave.runtime.models import StepChange
from firefly_weave.runtime.repository import STEP_INSTANCES, RuntimeRepository, step_statements

pytestmark = pytest.mark.integration
# Starts with a loop over its input's items, whose body copies a value: one transition completes every item.
LOOP = {
    "apiVersion": "weave/v1alpha1",
    "kind": "Workflow",
    "metadata": {"name": "copies", "version": "1.0.0"},
    "spec": {
        "inputSchema": {"type": "object"},
        "outputSchema": {},
        "steps": [
            {
                "id": "each",
                "kind": "forEach",
                "items": {"ref": "/input/items"},
                "maxItems": 1000,
                "concurrency": 1,
                "body": {
                    "steps": [{"id": "copy", "kind": "transform", "value": {"ref": "/input/data"}}],
                    "output": {"literal": 1},
                },
            }
        ],
        "output": {"literal": "done"},
    },
}


async def test_persist_writes_a_loops_step_changes_in_one_statement(platform, monkeypatch):  # noqa: F811
    written: list[list[str]] = []
    persist, execute = RuntimeRepository.persist, RuntimeRepository.execute

    async def counting_persist(self, *args, **kwargs):
        written.append([])
        await persist(self, *args, **kwargs)

    async def counting_execute(self, sql, **values):
        if written and sql.lstrip().upper().startswith("INSERT INTO STEP_INSTANCES"):
            written[-1].append(sql)
        await execute(self, sql, **values)

    monkeypatch.setattr(RuntimeRepository, "persist", counting_persist)
    monkeypatch.setattr(RuntimeRepository, "execute", counting_execute)
    activation = await platform.publish(LOOP)
    run = await platform.runtime.start(
        platform.actor,
        platform.scope,
        StartRunRequest(activation_id=activation.id, input={"items": list(range(200)), "data": "y" * 1000}),
        str(uuid4()),
        context=AuditContext(),
    )

    rows = await platform.query("SELECT count(*) AS n FROM step_instances WHERE run_id=:run", run=run.id)
    assert rows[0]["n"] > 200
    assert [len(statements) for statements in written if statements] == [1]


# How persist wrote a transition's step changes before: one statement for each change.
ONE_CHANGE = (
    "INSERT INTO step_instances VALUES(:tenant,:project,:environment,:run,:node,:status,cast(:output AS jsonb)) "
    "ON CONFLICT(run_id,node_id) DO UPDATE SET status=excluded.status,output=excluded.output"
)
# A transition of 300 loop items, and one step that waits, then completes with a large output, then a small one.
TRANSITION = [
    StepChange(node_id=f"body[{n}]", status="completed", output={"text": "x" * 1000, "n": n}) for n in range(300)
] + [
    StepChange(node_id="grows", status="waiting"),
    StepChange(node_id="grows", status="completed", output="y" * 40000),
    StepChange(node_id="grows", status="completed", output="z"),
]
LIMIT = (
    "UPDATE operation_policy SET limits=limits||jsonb_build_object('ordinary_bytes',"
    "(SELECT value+cast(:headroom AS bigint) FROM operation_usage WHERE tenant_id=:tenant AND project_id=:project "
    "AND environment_id='00000000-0000-0000-0000-000000000000' AND metric='ordinary_bytes')) WHERE singleton"
)


def one_by_one(changes) -> list:
    return [(ONE_CHANGE, {"node": c.node_id, "status": c.status, "output": json.dumps(c.output)}) for c in changes]


def as_persisted(changes) -> list:
    return [(STEP_INSTANCES, {"changes": statement}) for statement in step_statements(changes)]


async def test_a_transitions_step_changes_are_charged_as_one_statement_each_were(operations_case):
    case = operations_case
    params = await ids(case)
    outcomes = []
    for write in (one_by_one, as_persisted):
        writes = [
            # The transition adds about 380 kB and its large output passes 415 kB on the way.
            ("a limit the transition passes on its way", LIMIT, {"headroom": 400_000}),
            ("a transition", write(TRANSITION), {}),
            ("a limit two transitions fit", LIMIT, {"headroom": 1_000_000}),
            ("the transition again", write(TRANSITION), {}),
            ("another run's transition", write(TRANSITION), {"run_key": "second"}),
        ]
        results, _ = await replay(case, params, writes, per_row=write is one_by_one, setup=(FENCE,))
        outcomes.append(results)
    per_row, statement = outcomes

    assert [outcome for _, outcome, _ in per_row] == ["ok", ("WQ001", "Operation allocation limit"), "ok", "ok", "ok"]
    assert statement == per_row
    # The 300 items and the step's first change, then its second, then its third.
    assert len(as_persisted(TRANSITION)) == 3


async def test_a_null_output_is_stored_as_json_null(operations_case):
    """A step that waits has no output; its row holds JSON null, as when each change had its own statement."""
    case = operations_case
    params = await ids(case)
    async with case.owner() as session:
        try:
            await session.execute(text(FENCE), params)
            for sql, values in as_persisted([StepChange(node_id="waits", status="waiting")]):
                await session.execute(text(sql), {**params, **values})
            stored = await session.scalar(
                text("SELECT jsonb_typeof(output) FROM step_instances WHERE run_id=:run AND node_id='waits'"), params
            )
        finally:
            await session.rollback()
    assert stored == "null"
