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

"""The upgrade to a usage charge per statement on real PostgreSQL: no counter, allocation, reservation or row
changes, the step tables get one statement trigger for each kind of change and a row check of their scope, and the
writes after it, key changes included, keep the counters equal to the rows they charge."""

import importlib.util
from pathlib import Path

import pytest
from operations_support import assert_usage, seed_prior_head
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from test_incident_migration import upgrade

pytestmark = pytest.mark.integration
PATH = Path(__file__).resolve().parents[2] / "migrations/versions/0050_usage_charge_per_statement.py"
ACCOUNTS = (
    "SELECT 'usage',tenant_id::text||environment_id,metric,value::text FROM operation_usage "
    "UNION ALL SELECT 'allocation',relation,row_key,control_bytes::text FROM operation_allocations "
    "UNION ALL SELECT 'reservation',kind,resource_id::text,amount||'/'||outbox_slots FROM operation_reservations "
    "UNION ALL SELECT 'fact',run_id::text,node_id||instance_key,status FROM step_facts "
    "UNION ALL SELECT 'instance',run_id::text,node_id,output::text FROM step_instances ORDER BY 1,2,3"
)
TRIGGERS = (
    "SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal "
    "AND tgrelid IN ('step_instances'::regclass,'step_facts'::regclass) ORDER BY tgrelid::regclass::text,tgname"
)
STATEMENT = "AFTER {event} ON public.{table} REFERENCING {tables} FOR EACH STATEMENT EXECUTE FUNCTION "


def migration():
    spec = importlib.util.spec_from_file_location("usage_charge_migration", PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


HEAD = migration().revision
PRIOR_HEAD = migration().down_revision


SCOPE = (
    "CREATE TRIGGER operation_usage_scope AFTER UPDATE ON public.{table} FOR EACH ROW WHEN "
    "((((old.tenant_id IS DISTINCT FROM new.tenant_id) OR (old.project_id IS DISTINCT FROM new.project_id)) "
    "OR (old.environment_id IS DISTINCT FROM new.environment_id))) EXECUTE FUNCTION weave_usage_scope_immutable()"
)


def expected_triggers(table: str, arguments: str) -> list[str]:
    statements = {
        name: f"CREATE TRIGGER {name} "
        + STATEMENT.format(event=event, table=table, tables=tables)
        + f"weave_usage_charge_rows({arguments})"
        for name, event, tables in (
            ("operation_usage", "INSERT", "NEW TABLE AS new_rows"),
            ("operation_usage_delete", "DELETE", "OLD TABLE AS old_rows"),
            ("operation_usage_update", "UPDATE", "OLD TABLE AS old_rows NEW TABLE AS new_rows"),
        )
    }
    # A row-level check that refuses any update moving a row to another scope, called only for such a row.
    statements["operation_usage_scope"] = SCOPE.format(table=table)
    return [statements[name] for name in sorted(statements)]


async def seeded(connection) -> dict:
    await upgrade(connection, "0031_operations_key_collation")
    ids = await seed_prior_head(connection, count=20)
    await upgrade(connection, PRIOR_HEAD)
    await connection.execute(
        text(
            "INSERT INTO step_facts(tenant_id,project_id,environment_id,run_id,node_id,instance_key,kind,status) "
            "SELECT tenant_id,project_id,environment_id,id,'loop','loop['||g||']','transform','succeeded' "
            "FROM runs CROSS JOIN generate_series(1,50) g"
        )
    )
    await connection.execute(
        text(
            "INSERT INTO step_instances SELECT tenant_id,project_id,environment_id,id,'copy['||g||']','completed',"
            "jsonb_build_object('text',repeat('x',1000)) FROM runs CROSS JOIN generate_series(1,20) g"
        )
    )
    return ids


async def test_upgrading_keeps_the_accounts_and_charges_step_writes_per_statement(empty_settings):
    engine = create_async_engine(empty_settings.database_url.get_secret_value(), hide_parameters=True)
    try:
        async with engine.begin() as connection:
            ids = await seeded(connection)
            before = (await connection.execute(text(ACCOUNTS))).all()

            await upgrade(connection, HEAD)

            assert (await connection.execute(text(ACCOUNTS))).all() == before
            assert (await connection.execute(text(TRIGGERS))).scalars().all() == expected_triggers(
                "step_facts", "'run_id', 'node_id', 'instance_key'"
            ) + expected_triggers("step_instances", "'run_id', 'node_id'")
            assert await connection.scalar(text("SELECT version FROM weave_schema_version")) == HEAD
            await assert_usage(connection, ids)
            for statement in (
                "INSERT INTO step_facts(tenant_id,project_id,environment_id,run_id,node_id,instance_key,kind,status) "
                "SELECT tenant_id,project_id,environment_id,id,'more','more['||g||']','transform','running' "
                "FROM runs CROSS JOIN generate_series(1,30) g",
                "UPDATE step_facts SET status='succeeded',error_code=NULL WHERE node_id='more'",
                "UPDATE step_instances SET output=output||jsonb_build_object('more',true) WHERE node_id LIKE 'copy[1%'",
                "UPDATE step_facts SET instance_key=instance_key||'[1]' WHERE instance_key LIKE 'loop[3%'",
                "UPDATE step_instances SET node_id=node_id||'[1]' WHERE node_id LIKE 'copy[3%'",
                "DELETE FROM step_facts WHERE instance_key LIKE 'loop[2%'",
                "DELETE FROM step_instances WHERE node_id LIKE 'copy[2%'",
            ):
                await connection.execute(text(statement))
            await assert_usage(connection, ids)
    finally:
        await engine.dispose()


async def test_both_charges_qualify_catalog_names_and_look_up_temporary_objects_last(empty_settings):
    """The row charge keeps its definition except for the catalog name of pg_roles and its search path."""
    definition = "SELECT pg_get_functiondef(cast(:function AS regprocedure))"
    settings = "SELECT proconfig FROM pg_proc WHERE oid=cast(:function AS regprocedure)"
    engine = create_async_engine(empty_settings.database_url.get_secret_value(), hide_parameters=True)
    try:
        async with engine.begin() as connection:
            await upgrade(connection, PRIOR_HEAD)
            before = await connection.scalar(text(definition), {"function": "weave_usage_charge()"})

            await upgrade(connection, HEAD)

            after = await connection.scalar(text(definition), {"function": "weave_usage_charge()"})
            assert after == before.replace(
                "SET search_path TO 'pg_catalog', 'public'\n", "SET search_path TO 'pg_catalog', 'public', 'pg_temp'\n"
            ).replace(" FROM pg_roles WHERE ", " FROM pg_catalog.pg_roles WHERE ")
            for function in ("weave_usage_charge()", "weave_usage_charge_rows()"):
                assert await connection.scalar(text(settings), {"function": function}) == [
                    "search_path=pg_catalog, public, pg_temp"
                ]
    finally:
        await engine.dispose()


async def test_upgrading_refuses_step_tables_with_other_triggers(empty_settings):
    """A trigger the upgrade does not know on a step table stops it; nothing is changed."""
    engine = create_async_engine(empty_settings.database_url.get_secret_value(), hide_parameters=True)
    try:
        async with engine.connect() as connection:
            async with connection.begin():
                await seeded(connection)
                await connection.execute(
                    text(
                        "CREATE TRIGGER audit AFTER INSERT ON step_facts "
                        "FOR EACH ROW EXECUTE FUNCTION weave_usage_charge('run_id','node_id','instance_key')"
                    )
                )
            with pytest.raises(RuntimeError, match="Unexpected triggers on step_facts"):
                async with connection.begin():
                    await upgrade(connection, HEAD)
            assert await connection.scalar(text("SELECT version FROM weave_schema_version")) == PRIOR_HEAD
            assert await connection.scalar(text("SELECT to_regprocedure('weave_usage_charge_rows()')")) is None
    finally:
        await engine.dispose()
