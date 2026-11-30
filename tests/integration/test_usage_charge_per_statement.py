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

"""The usage charge of step instances and step facts, once per statement, on real PostgreSQL.

Each comparison runs one fixed list of writes twice, each time in a transaction it rolls back: first under the charge
these two tables had before, ``weave_usage_charge`` once for every row, then as migrated. After every write both runs
must hold the same usage counters, allocations and reservations, and refuse the same writes with the same error.
"""

import json

import pytest
from operations_support import assert_usage
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

pytestmark = pytest.mark.integration

KEYS = {"step_instances": "'run_id','node_id'", "step_facts": "'run_id','node_id','instance_key'"}
SNAPSHOT = (
    "SELECT 'usage',environment_id::text,metric,value::text FROM operation_usage "
    "WHERE tenant_id=:tenant AND project_id=:project "
    "UNION ALL SELECT 'allocation',relation,row_key,control_bytes::text FROM operation_allocations "
    "WHERE tenant_id=:tenant AND project_id=:project "
    "UNION ALL SELECT 'reservation',kind,resource_id::text,amount||'/'||outbox_slots FROM operation_reservations "
    "WHERE tenant_id=:tenant AND project_id=:project ORDER BY 1,2,3"
)
FENCE = (
    "SELECT pg_advisory_xact_lock(hashtextextended('weave.operations:'||cast(cast(:tenant AS uuid) AS text)||':'"
    "||cast(cast(:project AS uuid) AS text),0))"
)
SCOPE = (
    "SELECT set_config('weave.tenant_id',cast(cast(:tenant AS uuid) AS text),true),"
    "set_config('weave.project_id',cast(cast(:project AS uuid) AS text),true),"
    "set_config('weave.environment_id',cast(cast(:environment AS uuid) AS text),true)"
)
INSTANCE = (
    "INSERT INTO step_instances VALUES(:tenant,:project,:environment,:run,:node,'completed',cast(:output AS jsonb)) "
    "ON CONFLICT(run_id,node_id) DO UPDATE SET status=excluded.status,output=excluded.output"
)
# One fixed time: the text of a timestamp drops trailing zeros, so a clock time would vary the bytes charged.
AT = "timestamptz '2026-11-29 10:00:00.5+00'"
FACTS = (
    "INSERT INTO step_facts(tenant_id,project_id,environment_id,run_id,node_id,instance_key,kind,status,started_at) "
    f"SELECT :tenant,:project,:environment,:run,:node,:node||'['||g||']','transform','running',{AT} "
    "FROM generate_series(1,cast(:count AS integer)) g"
)
# The statement the operations projection writes a transition's step facts with (operations/facts.py).
PROJECTION = (
    "WITH projected AS (INSERT INTO step_facts(tenant_id,project_id,environment_id,run_id,node_id,"
    "instance_key,kind,status,scheduled_at,started_at,ended_at,error_code) "
    "SELECT :tenant,:project,:environment,:run,s.node_id,s.instance_key,coalesce(s.kind,known.kind),"
    "s.status,s.scheduled_at,s.started_at,s.ended_at,s.error_code FROM jsonb_to_recordset(cast(:steps AS jsonb)) "
    "AS s(node_id text,instance_key text,kind text,status text,scheduled_at timestamptz,started_at timestamptz,"
    "ended_at timestamptz,error_code text) LEFT JOIN step_facts known ON known.run_id=:run "
    "AND known.tenant_id=:tenant AND known.project_id=:project AND known.environment_id=:environment "
    "AND known.node_id=s.node_id AND known.instance_key=s.instance_key "
    "WHERE coalesce(s.kind,known.kind) IS NOT NULL ON CONFLICT(run_id,node_id,instance_key) DO UPDATE SET "
    "status=excluded.status,scheduled_at=coalesce(step_facts.scheduled_at,excluded.scheduled_at),"
    "started_at=coalesce(step_facts.started_at,excluded.started_at),"
    "ended_at=CASE WHEN step_facts.status=excluded.status THEN coalesce(step_facts.ended_at,excluded.ended_at) "
    "ELSE excluded.ended_at END,error_code=excluded.error_code WHERE step_facts.handled IS NULL "
    f"RETURNING node_id,instance_key) UPDATE step_facts SET status='cancelled',ended_at={AT} "
    "WHERE tenant_id=:tenant AND project_id=:project AND environment_id=:environment AND run_id=:run "
    "AND status IN ('scheduled','running','waiting') AND node_id='loop' "
    "AND NOT EXISTS(SELECT 1 FROM projected p WHERE p.node_id=step_facts.node_id "
    "AND p.instance_key=step_facts.instance_key)"
)
PROJECTED = json.dumps(
    [
        {"node_id": "loop", "instance_key": f"loop[{n}]", "status": "succeeded", "ended_at": "2026-11-29T10:00:00Z"}
        for n in range(1, 101)
    ]
    + [
        {"node_id": "loop", "instance_key": f"loop[{n}]", "kind": "transform", "status": "scheduled"}
        for n in range(2001, 2401)
    ]
)


def payload(size: int) -> str:
    return json.dumps({"text": "x" * size})


WRITES = [
    ("one step instance", INSTANCE, {"node": "probe", "output": payload(1000)}),
    ("a step instance grows", INSTANCE, {"node": "probe", "output": payload(4000)}),
    ("a step instance shrinks", INSTANCE, {"node": "probe", "output": "{}"}),
    (
        "step instances of two runs",
        "INSERT INTO step_instances SELECT :tenant,:project,:environment,r.id,'many['||g||']','completed',"
        "jsonb_build_object('n',g,'pad',repeat('y',g)) FROM generate_series(1,200) g "
        "CROSS JOIN (VALUES(cast(:run AS uuid)),(cast(:second AS uuid))) r(id)",
        {},
    ),
    (
        "step instances grow and shrink",
        "UPDATE step_instances SET output=CASE WHEN (output->>'n')::int%2=0 "
        "THEN output||jsonb_build_object('more',repeat('z',50)) ELSE jsonb_build_object('n',output->'n') END "
        "WHERE run_id IN (:run,:second) AND node_id LIKE 'many[%'",
        {},
    ),
    (
        "step instances deleted",
        "DELETE FROM step_instances WHERE run_id=:run AND node_id LIKE 'many[%' AND (output->>'n')::int%3=0",
        {},
    ),
    ("1,335 step facts", FACTS, {"node": "loop", "count": 1335}),
    ("step facts projected", PROJECTION, {"steps": PROJECTED}),
    (
        "step facts updated",
        "UPDATE step_facts SET status=CASE WHEN instance_key LIKE 'loop[1%' THEN 'succeeded' ELSE 'waiting' END,"
        f"ended_at=CASE WHEN instance_key LIKE 'loop[1%' THEN {AT} END WHERE run_id=:run AND node_id='loop' "
        "AND instance_key<'loop[5'",
        {},
    ),
    (
        "step facts deleted",
        "DELETE FROM step_facts WHERE run_id=:run AND node_id='loop' AND instance_key LIKE 'loop[2%'",
        {},
    ),
    ("control of the second run", "SELECT weave_control_begin('run',:second)", {}),
    ("step facts spend the reserve", FACTS, {"run_key": "second", "node": "spend", "count": 20}),
    (
        "step facts grow from the reserve",
        "UPDATE step_facts SET status='failed',error_code=repeat('e',100) WHERE run_id=:second AND node_id='spend' "
        "AND instance_key<'spend[3'",
        {},
    ),
    (
        "a step instance grows from the reserve",
        INSTANCE,
        {"run_key": "second", "node": "spend", "output": payload(3000)},
    ),
    ("step instances of the reserve shrink", "UPDATE step_instances SET output='{}' WHERE run_id=:second", {}),
    (
        "step facts of the reserve deleted",
        "DELETE FROM step_facts WHERE run_id=:second AND node_id='spend' AND instance_key<'spend[5'",
        {},
    ),
]


async def charge_per_row(session) -> None:
    """Put back the charge the two step tables had before: one call of weave_usage_charge per row."""
    for table, keys in KEYS.items():
        for name in ("operation_usage", "operation_usage_update", "operation_usage_delete"):
            await session.execute(text(f"DROP TRIGGER IF EXISTS {name} ON {table}"))
        await session.execute(
            text(
                f"CREATE TRIGGER operation_usage AFTER INSERT OR UPDATE OR DELETE ON {table} "
                f"FOR EACH ROW EXECUTE FUNCTION weave_usage_charge({keys})"
            )
        )


async def calls(session, name: str) -> int:
    return await session.scalar(
        text(
            "SELECT coalesce(sum(calls),0) FROM pg_stat_xact_user_functions WHERE schemaname='public' AND funcname=:n"
        ),
        {"n": name},
    )


async def ids(case) -> dict:
    first, second = await case.start("first"), await case.start("second")
    return {
        "tenant": case.scope.tenant_id,
        "project": case.scope.project_id,
        "environment": case.scope.environment_id,
        "run": first.id,
        "second": second.id,
    }


async def replay(case, params, writes, *, per_row: bool, setup=(), inventory=True):
    """Each write's outcome and the accounting after it, and the charge functions each write called.

    A write is one statement, or a list of statements with their own parameters that succeed or fail together. A write
    whose parameters name ``login`` runs as the test's application login instead of the database owner. As migrated,
    the counters must also equal an inventory of the charged rows at the end, unless ``inventory`` is off because the
    writes change a reservation by hand.
    """
    results, charged = [], []
    async with case.owner() as session:
        try:
            await session.execute(text("SET LOCAL track_functions='pl'"))
            if per_row:
                await charge_per_row(session)
            await session.execute(text(SCOPE), params)
            for statement in setup:
                await session.execute(text(statement), params)
            for name, sql, extra in writes:
                statements = sql if isinstance(sql, list) else [(sql, {})]
                values = {**params, **extra}
                if "run_key" in extra:
                    values["run"] = params[extra["run_key"]]
                before = [await calls(session, f) for f in ("weave_usage_charge", "weave_usage_charge_rows")]
                try:
                    async with session.begin_nested():
                        if "login" in extra:
                            await session.execute(text(f'SET LOCAL SESSION AUTHORIZATION "{extra["login"]}"'))
                        for statement, own in statements:
                            await session.execute(text(statement), {**values, **own})
                    outcome = "ok"
                except DBAPIError as error:
                    outcome = (error.orig.sqlstate, str(error.orig).rsplit(": ", 1)[-1])
                after = [await calls(session, f) for f in ("weave_usage_charge", "weave_usage_charge_rows")]
                charged.append((name, after[0] - before[0], after[1] - before[1]))
                results.append((name, outcome, (await session.execute(text(SNAPSHOT), params)).all()))
            if inventory and not per_row:
                await assert_usage(await session.connection(), params)
        finally:
            await session.rollback()
    return results, charged


def assert_same(per_row, statement):
    assert [name for name, *_ in statement] == [name for name, *_ in per_row]
    for (name, before, accounts_before), (_, after, accounts_after) in zip(per_row, statement, strict=True):
        assert after == before, name
        assert accounts_after == accounts_before, name


async def test_step_writes_charge_the_same_usage_once_per_statement(operations_case):
    params = await ids(operations_case)
    per_row, _ = await replay(operations_case, params, WRITES, per_row=True, setup=(FENCE,))
    statement, charged = await replay(operations_case, params, WRITES, per_row=False, setup=(FENCE,))

    assert [outcome for _, outcome, _ in per_row] == ["ok"] * len(WRITES)
    assert_same(per_row, statement)
    # Every write is charged by statement: never once per row, and at most once per kind of change it makes.
    for name, per_row_calls, statement_calls in charged:
        if name != "control of the second run":
            assert (name, per_row_calls) == (name, 0)
            assert 1 <= statement_calls <= 2, name


async def test_step_writes_meet_the_same_refusals(operations_case):
    case = operations_case
    params = await ids(case)
    login = case.url.username
    limits = (
        "UPDATE operation_policy SET limits=limits||jsonb_build_object('ordinary_bytes',"
        "(SELECT value+60000 FROM operation_usage WHERE tenant_id=:tenant AND project_id=:project "
        "AND environment_id='00000000-0000-0000-0000-000000000000' AND metric='ordinary_bytes'),"
        "'control_bytes',(SELECT sum(value)+5000 FROM operation_usage WHERE tenant_id=:tenant "
        "AND project_id=:project AND metric IN ('control_bytes','control_reserved'))) WHERE singleton"
    )
    writes = [
        # Without the project's operations lock, as the application role, every charged write is refused.
        ("unfenced", FACTS, {"node": "unfenced", "count": 1, "login": login}),
        ("operations lock", FENCE, {}),
        ("limits", limits, {}),
        ("two step facts fit the control limit", FACTS, {"node": "fits", "count": 2}),
        ("a third grows the reservation past the control limit", FACTS, {"node": "past", "count": 1}),
        (
            "the control limit raised again",
            "UPDATE operation_policy SET limits=limits||jsonb_build_object('control_bytes',4294967296) WHERE singleton",
            {},
        ),
        ("a step instance fits the usage limit", INSTANCE, {"node": "fits", "output": payload(30000)}),
        ("a second one passes it", INSTANCE, {"node": "past", "output": payload(30000)}),
        ("1,335 step facts pass it", FACTS, {"node": "loop", "count": 1335}),
        ("a step instance shrinks within it", INSTANCE, {"node": "fits", "output": payload(10)}),
        ("control of the second run", "SELECT weave_control_begin('run',:second)", {}),
        (
            "a small reserve",
            "UPDATE operation_reservations SET amount=3000 WHERE kind='run' AND resource_id=:second",
            {},
        ),
        (
            "a step instance spends from the reserve",
            INSTANCE,
            {"run_key": "second", "node": "a", "output": payload(1000)},
        ),
        ("another one overspends it", INSTANCE, {"run_key": "second", "node": "b", "output": payload(2000)}),
        ("step facts overspend it", FACTS, {"run_key": "second", "node": "spend", "count": 20}),
    ]
    per_row, _ = await replay(case, params, writes, per_row=True)
    statement, charged = await replay(case, params, writes, per_row=False, inventory=False)

    refused = {name: outcome for name, outcome, _ in per_row if outcome != "ok"}
    assert refused == {
        "unfenced": ("WQ002", "Outer operation admission required"),
        "a third grows the reservation past the control limit": ("WQ001", "Control allocation limit"),
        "a second one passes it": ("WQ001", "Operation allocation limit"),
        "1,335 step facts pass it": ("WQ001", "Operation allocation limit"),
        "another one overspends it": ("WQ001", "Reserved control bound exceeded"),
        "step facts overspend it": ("WQ001", "Reserved control bound exceeded"),
    }
    assert_same(per_row, statement)
    assert all(per_row_calls == 0 for name, per_row_calls, _ in charged if name in refused)


async def test_step_key_changes_charge_the_same_and_scope_moves_are_refused(operations_case):
    """An update may change a step row's key, as when a step is filed under a loop iteration; it is charged as the row
    deleted under its old key and inserted under its new one, the same usage as once per row. A row may still never
    move to another tenant, project or environment, whether or not its key changes in the same update."""
    case = operations_case
    params = await ids(case)
    other = "'00000000-0000-0000-0000-00000000c0de'"
    # Without the step tables' foreign keys to their run, a row can reach another scope and meet the scope check.
    unchecked = tuple(
        f"ALTER TABLE {table} DROP CONSTRAINT {table}_tenant_id_project_id_environment_id_run_id_fkey" for table in KEYS
    )
    writes = [
        ("step facts", FACTS, {"node": "keyed", "count": 3}),
        ("a step instance", INSTANCE, {"node": "probe", "output": payload(1000)}),
        (
            "a step fact's key changes",
            "UPDATE step_facts SET instance_key='keyed[2][1]' WHERE run_id=:run AND instance_key='keyed[1]'",
            {},
        ),
        (
            "a step instance's key changes and it grows",
            "UPDATE step_instances SET node_id='probe[2]',output=output||jsonb_build_object('more',repeat('m',500)) "
            "WHERE run_id=:run AND node_id='probe'",
            {},
        ),
        (
            "one step fact's key and every status change",
            "UPDATE step_facts SET instance_key=CASE WHEN instance_key='keyed[2]' THEN 'k' ELSE instance_key END,"
            "status='succeeded' WHERE run_id=:run AND node_id='keyed'",
            {},
        ),
        (
            "step facts move to the second run",
            "UPDATE step_facts SET run_id=:second WHERE run_id=:run AND node_id='keyed'",
            {},
        ),
        (
            "a step fact moves to another environment",
            f"UPDATE step_facts SET environment_id={other} WHERE run_id=:second AND instance_key='k'",
            {},
        ),
        (
            "a step fact moves to another project under a new key",
            f"UPDATE step_facts SET project_id={other},instance_key='elsewhere' "
            "WHERE run_id=:second AND instance_key='k'",
            {},
        ),
        (
            "a step instance moves to another tenant under a new key",
            f"UPDATE step_instances SET tenant_id={other},node_id='elsewhere' WHERE run_id=:run AND node_id='probe[2]'",
            {},
        ),
    ]
    per_row, _ = await replay(case, params, writes, per_row=True, setup=(FENCE, *unchecked))
    statement, _ = await replay(case, params, writes, per_row=False, setup=(FENCE, *unchecked))

    moved = ("WQ002", "Immutable allocation scope required")
    assert [outcome for _, outcome, _ in per_row] == ["ok"] * 6 + [moved] * 3
    assert_same(per_row, statement)


async def test_a_key_change_releases_the_allocation_kept_under_the_old_key(operations_case):
    """Allocations are kept by row key. A row whose key changes after its run's control leaves its allocation under
    the old key, which is released; the counters still equal an inventory of the rows and allocations."""
    case = operations_case
    params = await ids(case)
    writes = [
        ("control of the second run", "SELECT weave_control_begin('run',:second)", {}),
        ("step facts spend the reserve", FACTS, {"run_key": "second", "node": "spend", "count": 2}),
        ("the control context ends", "DELETE FROM operation_control_context WHERE transaction_id=txid_current()", {}),
        (
            "an allocated step fact's key changes",
            "UPDATE step_facts SET instance_key='renamed' WHERE run_id=:second AND instance_key='spend[1]'",
            {},
        ),
    ]
    statement, _ = await replay(case, params, writes, per_row=False, setup=(FENCE,))

    assert [outcome for _, outcome, _ in statement] == ["ok"] * len(writes)
    held = [sum(kind == "allocation" for kind, *_ in accounts) for _, _, accounts in statement]
    assert held[2:] == [2, 1]


async def test_a_write_without_a_control_context_releases_the_allocations_of_its_rows(operations_case):
    """Rows that hold allocations change in a later transaction with no control context of its own, as retention
    does with a cancelled run's steps: their allocations are released."""
    case = operations_case
    params = await ids(case)
    writes = [
        ("control of the second run", "SELECT weave_control_begin('run',:second)", {}),
        ("step facts spend the reserve", FACTS, {"run_key": "second", "node": "spend", "count": 20}),
        ("a step instance spends from it", INSTANCE, {"run_key": "second", "node": "big", "output": payload(3000)}),
        ("the control context ends", "DELETE FROM operation_control_context WHERE transaction_id=txid_current()", {}),
        (
            "allocated step facts updated",
            "UPDATE step_facts SET status='failed' WHERE run_id=:second AND node_id='spend' AND instance_key<'spend[3'",
            {},
        ),
        ("the allocated step instance shrinks", "UPDATE step_instances SET output='{}' WHERE run_id=:second", {}),
        (
            "allocated step facts deleted",
            "DELETE FROM step_facts WHERE run_id=:second AND node_id='spend' AND instance_key<'spend[5'",
            {},
        ),
        ("the allocated step instance deleted", "DELETE FROM step_instances WHERE run_id=:second", {}),
    ]
    per_row, _ = await replay(case, params, writes, per_row=True, setup=(FENCE,), inventory=False)
    statement, _ = await replay(case, params, writes, per_row=False, setup=(FENCE,), inventory=False)

    assert [outcome for _, outcome, _ in statement] == ["ok"] * len(writes)
    allocated = [{relation for kind, relation, *_ in accounts if kind == "allocation"} for _, _, accounts in statement]
    assert allocated[3] == {"step_facts", "step_instances"}
    assert allocated[-1] == {"step_facts"}
    assert_same(per_row, statement)


async def test_shrinks_and_deletes_pass_while_the_project_stays_over_its_limit(operations_case):
    """A project over its usage limit, as after the limit is lowered, may still shrink and delete, but not grow."""
    case = operations_case
    params = await ids(case)
    writes = [
        ("a step instance", INSTANCE, {"node": "a", "output": payload(5000)}),
        ("50 step facts", FACTS, {"node": "loop", "count": 50}),
        (
            "a limit far below the usage",
            "UPDATE operation_policy SET limits=limits||jsonb_build_object('ordinary_bytes',1) WHERE singleton",
            {},
        ),
        ("the step instance shrinks", INSTANCE, {"node": "a", "output": payload(10)}),
        (
            "step facts deleted",
            "DELETE FROM step_facts WHERE run_id=:run AND node_id='loop' AND instance_key<'loop[3'",
            {},
        ),
        (
            "a step fact's key changes and it shrinks",
            "UPDATE step_facts SET instance_key='s' WHERE run_id=:run AND instance_key='loop[40]'",
            {},
        ),
        ("the step instance grows", INSTANCE, {"node": "a", "output": payload(30000)}),
        (
            "a step fact's key changes and it grows",
            "UPDATE step_facts SET instance_key='loop[41]-renamed' WHERE run_id=:run AND instance_key='loop[41]'",
            {},
        ),
    ]
    per_row, _ = await replay(case, params, writes, per_row=True, setup=(FENCE,))
    statement, _ = await replay(case, params, writes, per_row=False, setup=(FENCE,))

    assert [outcome for _, outcome, _ in per_row] == ["ok"] * 6 + [("WQ001", "Operation allocation limit")] * 2
    assert_same(per_row, statement)


def reserve(accounts, run) -> int:
    [amount] = [
        int(value.split("/")[0]) for kind, _, key, value in accounts if (kind, key) == ("reservation", str(run))
    ]
    return amount


async def test_a_write_may_spend_exactly_what_is_left_of_the_reserve(operations_case):
    case = operations_case
    params = await ids(case)
    control = ("control of the second run", "SELECT weave_control_begin('run',:second)", {})
    spend = (
        "a step instance spends from the reserve",
        INSTANCE,
        {"run_key": "second", "node": "a", "output": payload(1000)},
    )
    # What the write spends, measured under the per-row charge: the reserve before it less the reserve after it.
    measured, _ = await replay(case, params, [control, spend], per_row=True, setup=(FENCE,), inventory=False)
    cost = reserve(measured[0][2], params["second"]) - reserve(measured[1][2], params["second"])
    assert cost > 1000

    set_reserve = "UPDATE operation_reservations SET amount=:amount WHERE kind='run' AND resource_id=:second"
    for amount, outcome in ((cost, "ok"), (cost - 1, ("WQ001", "Reserved control bound exceeded"))):
        writes = [control, ("a reserve of the write's cost or one byte less", set_reserve, {"amount": amount}), spend]
        per_row, _ = await replay(case, params, writes, per_row=True, setup=(FENCE,), inventory=False)
        statement, _ = await replay(case, params, writes, per_row=False, setup=(FENCE,), inventory=False)

        assert [result for _, result, _ in statement] == ["ok", "ok", outcome], amount
        assert_same(per_row, statement)


async def test_both_charges_read_pg_roles_from_the_catalog(operations_case):
    """The superuser check of the operations lock reads pg_catalog.pg_roles, never a temporary view of that name."""
    case = operations_case
    params = await ids(case)
    login = case.url.username
    temporary_view = [
        ("CREATE TEMP VIEW pg_roles AS SELECT session_user::name AS rolname, true AS rolsuper", {}),
        ("GRANT SELECT ON pg_temp.pg_roles TO PUBLIC", {}),
        (FACTS, {}),
    ]
    writes = [
        ("without the operations lock", FACTS, {"node": "plain", "count": 1, "login": login}),
        ("without it, beside a temporary pg_roles view", temporary_view, {"node": "view", "count": 1, "login": login}),
    ]
    for per_row in (True, False):
        results, _ = await replay(case, params, writes, per_row=per_row, inventory=False)

        assert [outcome for _, outcome, _ in results] == [("WQ002", "Outer operation admission required")] * 2, per_row


async def test_the_statement_charge_refuses_other_trigger_arguments_and_schemas(operations_case):
    """The charge reads each row's key from the trigger's arguments, so it runs only with the exact arguments of the
    step tables in the public schema; any other trigger of it is refused before it charges anything."""
    case = operations_case
    params = await ids(case)
    joined = (
        "CREATE TRIGGER joined AFTER INSERT ON step_instances REFERENCING NEW TABLE AS new_rows "
        "FOR EACH STATEMENT EXECUTE FUNCTION weave_usage_charge_rows('run_id,node_id')"
    )
    elsewhere = [
        ("CREATE SCHEMA elsewhere", {}),
        ("CREATE TABLE elsewhere.step_facts (LIKE public.step_facts INCLUDING DEFAULTS)", {}),
        (
            "CREATE TRIGGER copied AFTER INSERT ON elsewhere.step_facts REFERENCING NEW TABLE AS new_rows "
            "FOR EACH STATEMENT EXECUTE FUNCTION weave_usage_charge_rows('run_id','node_id','instance_key')",
            {},
        ),
        (FACTS.replace("INSERT INTO step_facts", "INSERT INTO elsewhere.step_facts"), {}),
    ]
    # Without arguments TG_ARGV is NULL, and so is the expected key list of a table that is not a step table.
    bare = [
        ("CREATE TABLE public.copied_facts (LIKE public.step_facts INCLUDING DEFAULTS)", {}),
        (
            "CREATE TRIGGER bare AFTER INSERT ON public.copied_facts REFERENCING NEW TABLE AS new_rows "
            "FOR EACH STATEMENT EXECUTE FUNCTION weave_usage_charge_rows()",
            {},
        ),
        (FACTS.replace("INSERT INTO step_facts", "INSERT INTO public.copied_facts"), {}),
    ]
    writes = [
        ("one argument that names both keys", [(joined, {}), (INSTANCE, {})], {"node": "joined", "output": payload(5)}),
        ("step facts in another schema", elsewhere, {"node": "elsewhere", "count": 1}),
        ("no arguments on another public table", bare, {"node": "bare", "count": 3}),
    ]
    statement, _ = await replay(case, params, writes, per_row=False, setup=(FENCE,), inventory=False)

    assert [outcome for _, outcome, _ in statement] == [("WQ003", "Statement usage charge unsupported")] * 3


async def test_charging_1335_step_facts_costs_little_more_than_inserting_them(operations_case):
    """The charge of one statement of 1,335 step facts against the same statement with the charge off."""
    case = operations_case
    params = await ids(case)
    plan = "EXPLAIN (ANALYZE,FORMAT JSON) " + FACTS

    async def best(session, *, charged: bool) -> float:
        times = []
        for _ in range(3):
            async with session.begin_nested() as savepoint:
                if not charged:
                    await session.execute(text("ALTER TABLE step_facts DISABLE TRIGGER USER"))
                result = (await session.execute(text(plan), {**params, "node": "loop", "count": 1335})).scalar()
                [explained] = json.loads(result) if isinstance(result, str) else result
                times.append(explained["Execution Time"] / 1000)
                await savepoint.rollback()
        return min(times)

    async with case.owner() as session:
        try:
            await session.execute(text(SCOPE), params)
            await session.execute(text(FENCE), params)
            bare = await best(session, charged=False)
            charged = await best(session, charged=True)
        finally:
            await session.rollback()
    print(json.dumps({"rows": 1335, "bare_seconds": round(bare, 4), "charged_seconds": round(charged, 4)}))
    # Once per row the charge took about 80 times the insert alone (1.2 s against 15 ms). Once per statement it adds
    # 30 to 50 ms, most of it measuring each row's JSON text, which the charge counts in bytes.
    assert charged < 4 * bare + 0.1
