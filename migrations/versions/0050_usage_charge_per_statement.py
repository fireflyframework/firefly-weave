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

"""Charge the usage of step instances and step facts once per statement instead of once per row.

``weave_usage_charge`` ran for every changed row of these two tables, and a step fact insert or delete also
refreshed its run's reservation for every row, reading the run's whole state each time. A transition of a loop over
2,000 items writes thousands of such rows, and that charge was nearly all of its time in PostgreSQL.

Three statement triggers with transition tables (one each for insert, update and delete, which PostgreSQL requires)
now call ``weave_usage_charge_rows``. It takes the same steps as the row charge for every row of the statement at
once: the same operations lock and scope checks, the same bytes per row, the same allocations and reserve spending
while the run is under control, one write per counter, and one reservation refresh per run. The insert trigger keeps
the name ``operation_usage`` and the arguments of the row trigger it replaces.

Every amount charged stays the same. A refusal stays the same for every statement whose rows only grow or only shrink;
a statement whose rows do both is checked against the usage limit once, with its net total. The charge runs only from
the step tables of the public schema, with their exact key arguments.

The charge pairs each row before and after an update by its key, the only identity of a step row and the one its
allocation is kept under. An update that changes a row's key, as when a step is filed under a loop iteration, is
charged as the row deleted under its old key and inserted under its new one, the same usage as once per row; against
the usage limit the rows whose key changed count together, by their net growth. An allocation kept under the old key is
released, where the row charge left it behind. A row trigger, called only for a row whose tenant, project or
environment changes, refuses that update, as the row charge did, whether or not the key changes too.

Both charges, ``weave_usage_charge_rows`` and the row charge every other table keeps, read ``pg_catalog.pg_roles`` by
its qualified name and look up temporary objects last on their search path. The row charge is otherwise unchanged.

No row or counter changes here. Dropping the row triggers locks both tables against reads and writes for the length of
the upgrade transaction, so step reads and writes, and the run transitions that make them, wait for it.
"""

import sqlalchemy as sa
from alembic import op

revision = "0050_usage_charge_per_statement"
down_revision = "0049_unsettled_transactions"

KEYS = {"step_instances": ("run_id", "node_id"), "step_facts": ("run_id", "node_id", "instance_key")}
# pg_trigger.tgtype of a row trigger (1) after (0) inserts (4), deletes (8) and updates (16), and its tgargs.
ROW_AFTER_EVERY_CHANGE = 1 | 4 | 8 | 16
ARGUMENTS = {table: "".join(key + "\0" for key in keys) for table, keys in KEYS.items()}
TRIGGERS = (
    ("operation_usage", "INSERT", "NEW TABLE AS new_rows"),
    ("operation_usage_update", "UPDATE", "OLD TABLE AS old_rows NEW TABLE AS new_rows"),
    ("operation_usage_delete", "DELETE", "OLD TABLE AS old_rows"),
)
# An update may not move a step row to another scope. PostgreSQL evaluates the condition for each updated row and calls
# the function only for a row that moves.
SCOPE_TRIGGER = (
    "CREATE TRIGGER operation_usage_scope AFTER UPDATE ON {table} FOR EACH ROW "
    "WHEN ((OLD.tenant_id,OLD.project_id,OLD.environment_id) IS DISTINCT FROM "
    "(NEW.tenant_id,NEW.project_id,NEW.environment_id)) EXECUTE FUNCTION weave_usage_scope_immutable()"
)
# The scope, run and bytes of one charged row image ``r`` (weave_usage_charge reads the same fields).
CHANGE = """coalesce(r->>'tenant_id',r->'event'->'scope'->>'tenant_id')::uuid,
          coalesce(r->>'project_id',r->'event'->'scope'->>'project_id')::uuid,
          coalesce((r->>'environment_id')::uuid,'00000000-0000-0000-0000-000000000000'),(r->>'run_id')::uuid"""
SIZE = "coalesce(({row}->>'_weave_bytes')::bigint,octet_length({row}::text))"
# The row's allocation key fields, the object weave_allocation_delta builds with jsonb_object_agg over the trigger's
# arguments (two or three of them, checked first).
IDENTITY = (
    "jsonb_build_object(keys[1],{row}->keys[1],keys[2],{row}->keys[2])"
    "||CASE WHEN cardinality(keys)=3 THEN jsonb_build_object(keys[3],{row}->keys[3]) ELSE '{{}}' END"
)


def charge_rows() -> str:
    single = IDENTITY.format(row="r")
    expected = " ".join(
        f"WHEN '{table}' THEN ARRAY[" + ",".join(f"'{key}'" for key in keys) + "]" for table, keys in KEYS.items()
    )
    return f"""CREATE FUNCTION weave_usage_charge_rows() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
      SET search_path=pg_catalog,public,pg_temp AS $$
      DECLARE relation_name text COLLATE "default" := TG_TABLE_NAME;
        -- TG_ARGV counts from 0; its slice counts from 1, as keys[1] below does.
        keys text[] := TG_ARGV[0:TG_NARGS-1];
        zero constant uuid := '00000000-0000-0000-0000-000000000000';
        changes public.weave_usage_change[]; keyed boolean; limits jsonb; scope record; measured bigint;
        ceiling bigint; spend record; target uuid;
      BEGIN
        -- Without arguments keys is NULL, as is the expected list of a table that is not a step table.
        IF TG_LEVEL<>'STATEMENT' OR TG_TABLE_SCHEMA<>'public' OR keys IS NULL
          OR keys IS DISTINCT FROM (CASE relation_name {expected} END) THEN
          RAISE EXCEPTION USING ERRCODE='WQ003',MESSAGE='Statement usage charge unsupported'; END IF;
        -- Allocations and reserve spending need each row's allocation key; without either, no row has one to read.
        keyed:=EXISTS(SELECT 1 FROM public.operation_control_context WHERE transaction_id=txid_current())
          OR EXISTS(SELECT 1 FROM public.operation_allocations WHERE relation=relation_name);
        IF TG_OP='INSERT' THEN
          SELECT array_agg(ROW({CHANGE},CASE WHEN keyed THEN {single} END,0,{SIZE.format(row="r")},false,
            NULL,0,0,NULL,0,0)::public.weave_usage_change) INTO changes
          FROM (SELECT public.weave_charged_row(relation_name,to_jsonb(n)) AS r FROM new_rows n) s;
        ELSIF TG_OP='DELETE' THEN
          SELECT array_agg(ROW({CHANGE},CASE WHEN keyed THEN {single} END,{SIZE.format(row="r")},0,false,
            NULL,0,0,NULL,0,0)::public.weave_usage_change) INTO changes
          FROM (SELECT public.weave_charged_row(relation_name,to_jsonb(o)) AS r FROM old_rows o) s;
        ELSE
          -- A row before and after the update share their key. A row whose key changed leaves each of its images
          -- without a pair: the one before is charged as a deleted row and the one after as an inserted row, each in
          -- its own scope (the scope trigger refuses a row that moves to another scope).
          SELECT array_agg(ROW({CHANGE},coalesce(n.identity,o.identity),
            CASE WHEN o.old_row IS NULL THEN 0 ELSE {SIZE.format(row="o.old_row")} END,
            CASE WHEN n.new_row IS NULL THEN 0 ELSE {SIZE.format(row="n.new_row")} END,
            o.old_row IS NULL OR n.new_row IS NULL,
            NULL,0,0,NULL,0,0)::public.weave_usage_change) INTO changes
          FROM (SELECT r AS old_row,{single} AS identity
              FROM (SELECT public.weave_charged_row(relation_name,to_jsonb(t)) AS r FROM old_rows t) x) o
            FULL JOIN (SELECT r AS new_row,{single} AS identity
              FROM (SELECT public.weave_charged_row(relation_name,to_jsonb(t)) AS r FROM new_rows t) x) n
              ON n.identity=o.identity
            CROSS JOIN LATERAL (SELECT coalesce(n.new_row,o.old_row) AS r) item;
        END IF;
        IF changes IS NULL THEN RETURN NULL; END IF;
        FOR scope IN SELECT DISTINCT c.tenant_id,c.project_id FROM unnest(changes) c
          WHERE c.tenant_id IS NOT NULL AND c.project_id IS NOT NULL ORDER BY 1,2 LOOP
          IF NOT public.weave_operation_fenced(scope.tenant_id,scope.project_id) AND
            NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=session_user AND rolsuper) THEN
            RAISE EXCEPTION USING ERRCODE='WQ002',MESSAGE='Outer operation admission required'; END IF;
        END LOOP;
        SELECT p.limits INTO limits FROM public.operation_policy p WHERE singleton;
        IF keyed THEN
          -- weave_allocation_delta for every row: bytes a control already paid for stay allocated to the row, and a
          -- row of a run under control in this transaction that grows spends its growth from the run's reserve.
          SELECT array_agg(ROW(c.tenant_id,c.project_id,c.environment_id,c.run_id,c.identity,c.old_size,
            c.new_size,c.unpaired,k.row_key,p.previous,
            least(p.previous,c.new_size)+CASE WHEN x.resource_id IS NOT NULL THEN c.new_size-c.old_size ELSE 0 END,
            x.resource_id,
            CASE WHEN x.resource_id IS NOT NULL THEN c.new_size-c.old_size+CASE WHEN p.previous=0 THEN 512 ELSE 0 END
              ELSE 0 END,
            CASE WHEN x.resource_id IS NOT NULL AND p.previous=0 THEN 512
              WHEN x.resource_id IS NULL AND least(p.previous,c.new_size)=0 AND p.previous>0 THEN -512 ELSE 0 END
            )::public.weave_usage_change) INTO changes
          FROM unnest(changes) c
          CROSS JOIN LATERAL (SELECT encode(sha256(convert_to(c.identity::text,'UTF8')),'hex') AS row_key) k
          LEFT JOIN public.operation_allocations a ON a.relation=relation_name AND a.row_key=k.row_key
          CROSS JOIN LATERAL (SELECT coalesce(a.control_bytes,0) AS previous) p
          LEFT JOIN public.operation_control_context x ON x.transaction_id=txid_current()
            AND x.tenant_id=c.tenant_id AND x.project_id=c.project_id AND x.kind='run' AND x.resource_id=c.run_id
            AND c.new_size>c.old_size
          WHERE c.tenant_id IS NOT NULL AND c.project_id IS NOT NULL;
          FOR spend IN SELECT c.spend_target,sum(c.spent) AS total FROM unnest(changes) c
            WHERE c.spend_target IS NOT NULL GROUP BY 1 ORDER BY 1 LOOP
            UPDATE public.operation_reservations SET amount=amount-spend.total
              WHERE kind='run' AND resource_id=spend.spend_target AND amount>=spend.total;
            IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='WQ001',MESSAGE='Reserved control bound exceeded'; END IF;
          END LOOP;
          INSERT INTO public.operation_allocations
            SELECT c.tenant_id,c.project_id,relation_name,c.row_key,c.retained FROM unnest(changes) c WHERE c.retained>0
            ON CONFLICT(relation,row_key) DO UPDATE SET control_bytes=excluded.control_bytes;
          DELETE FROM public.operation_allocations a USING unnest(changes) c
            WHERE c.retained=0 AND c.previous>0 AND a.relation=relation_name AND a.row_key=c.row_key;
          FOR scope IN SELECT c.tenant_id,c.project_id,sum(c.spent) AS spent,
            sum(c.retained-c.previous+c.overhead) AS kept,
            bool_or(c.retained<>c.previous OR c.overhead<>0) AS allocated FROM unnest(changes) c
            GROUP BY 1,2 ORDER BY 1,2 LOOP
            IF scope.spent>0 THEN
              PERFORM public.weave_counter_delta(scope.tenant_id,scope.project_id,'control_reserved',-scope.spent,true);
            END IF;
            IF scope.allocated THEN
              PERFORM public.weave_counter_delta(scope.tenant_id,scope.project_id,'control_bytes',scope.kept,false);
            END IF;
          END LOOP;
        END IF;
        -- A step row's only metric is its bytes (weave_row_metrics), less what stays allocated to it. A refusal
        -- needs a row that grew, as it did per row, and the statement's total over the limit. The rows whose key
        -- changed have no pair to tell which of them grew: together they count as one row, by their net growth.
        FOR scope IN SELECT c.tenant_id,c.project_id,
          sum((c.new_size-c.retained)-(c.old_size-c.previous)) AS amount,
          bool_or(NOT c.unpaired AND (c.new_size-c.retained)-(c.old_size-c.previous)>0)
            OR coalesce(sum((c.new_size-c.retained)-(c.old_size-c.previous)) FILTER (WHERE c.unpaired),0)>0 AS grew,
          bool_or((c.new_size-c.retained)-(c.old_size-c.previous)<>0) AS charged FROM unnest(changes) c
          WHERE c.tenant_id IS NOT NULL AND c.project_id IS NOT NULL GROUP BY 1,2 ORDER BY 1,2 LOOP
          CONTINUE WHEN NOT scope.charged;
          IF abs(scope.amount)>9223372036854775807 THEN
            RAISE EXCEPTION USING ERRCODE='WQ001',MESSAGE='Allocation overflow'; END IF;
          SELECT coalesce(value,0) INTO measured FROM public.operation_usage
            WHERE tenant_id=scope.tenant_id AND project_id=scope.project_id AND environment_id=zero
              AND metric='ordinary_bytes';
          IF coalesce(measured,0)::numeric+scope.amount NOT BETWEEN 0 AND 9223372036854775807 THEN
            RAISE EXCEPTION USING ERRCODE='WQ001',MESSAGE='Allocation arithmetic limit'; END IF;
          IF scope.amount<0 THEN
            UPDATE public.operation_usage SET value=(value::numeric+scope.amount)::bigint
              WHERE tenant_id=scope.tenant_id AND project_id=scope.project_id AND environment_id=zero
                AND metric='ordinary_bytes'
              RETURNING value INTO measured;
            IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='WQ002',MESSAGE='Allocation counter mismatch'; END IF;
          ELSE
            INSERT INTO public.operation_usage(tenant_id,project_id,environment_id,metric,value)
              VALUES(scope.tenant_id,scope.project_id,zero,'ordinary_bytes',scope.amount::bigint)
              ON CONFLICT(tenant_id,project_id,environment_id,metric) DO UPDATE
                SET value=(operation_usage.value::numeric+scope.amount)::bigint RETURNING value INTO measured;
          END IF;
          ceiling:=(limits->>'ordinary_bytes')::bigint;
          IF scope.grew AND ceiling IS NOT NULL AND measured>ceiling THEN
            RAISE EXCEPTION USING ERRCODE='WQ001',MESSAGE='Operation allocation limit'; END IF;
        END LOOP;
        -- weave_reservation_touch refreshes a step fact's run (weave_control_target: its run_id) after an insert or a
        -- delete, and nothing for a step instance. Every row of the statement is in place before this runs, as it was
        -- before the row triggers ran, so one refresh per run counts what one refresh per row counted.
        IF relation_name='step_facts' AND TG_OP<>'UPDATE' THEN
          FOR target IN SELECT DISTINCT c.run_id FROM unnest(changes) c
            WHERE c.tenant_id IS NOT NULL AND c.project_id IS NOT NULL AND c.run_id IS NOT NULL ORDER BY 1 LOOP
            PERFORM public.weave_reserve_refresh('run',target);
          END LOOP;
        END IF;
        RETURN NULL;
      END $$"""


def replace_triggers(table: str) -> None:
    connection = op.get_bind()
    arguments = ",".join(f"'{key}'" for key in KEYS[table])
    # The one trigger 0021 and 0032 gave the table: after each inserted, updated or deleted row, the row charge.
    current = connection.execute(
        sa.text(
            "SELECT t.tgname,n.nspname,p.proname,t.tgtype,t.tgargs FROM pg_trigger t "
            "JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace "
            "WHERE t.tgrelid=cast(:table AS regclass) AND NOT t.tgisinternal"
        ),
        {"table": "public." + table},
    ).all()
    found = [(name, schema, function, kind, bytes(args).decode()) for name, schema, function, kind, args in current]
    if found != [("operation_usage", "public", "weave_usage_charge", ROW_AFTER_EVERY_CHANGE, ARGUMENTS[table])]:
        raise RuntimeError(f"Unexpected triggers on {table}; reconcile the usage charge migration")
    op.execute(f"DROP TRIGGER operation_usage ON {table}")
    for name, event, transition in TRIGGERS:
        op.execute(
            f"CREATE TRIGGER {name} AFTER {event} ON {table} REFERENCING {transition} "
            f"FOR EACH STATEMENT EXECUTE FUNCTION weave_usage_charge_rows({arguments})"
        )
    op.execute(SCOPE_TRIGGER.format(table=table))


def patch_function(signature: str, anchor: str, replacement: str) -> None:
    connection = op.get_bind()
    body = connection.scalar(
        sa.text("SELECT pg_get_functiondef(cast(:signature AS regprocedure))"), {"signature": signature}
    )
    if not isinstance(body, str) or body.count(anchor) != 1:
        raise RuntimeError(f"Unexpected definition of {signature}; reconcile the usage charge migration")
    # CREATE OR REPLACE keeps the owner, the grants and the SET options of the function.
    connection.exec_driver_sql(body.replace(anchor, replacement))


def upgrade() -> None:
    # One changed row of a charged statement: its scope and run, its allocation key, its bytes before and after, whether
    # it is an image of an updated row whose key changed, and what weave_allocation_delta would decide for it.
    op.execute("""CREATE TYPE weave_usage_change AS (tenant_id uuid,project_id uuid,environment_id uuid,run_id uuid,
      identity jsonb,old_size bigint,new_size bigint,unpaired boolean,row_key text,previous bigint,retained bigint,
      spend_target uuid,spent bigint,overhead bigint)""")
    op.execute(charge_rows())
    op.execute("GRANT CREATE ON SCHEMA public TO weave_retention_owner")
    op.execute("ALTER FUNCTION weave_usage_charge_rows() OWNER TO weave_retention_owner")
    op.execute("REVOKE CREATE ON SCHEMA public FROM weave_retention_owner")
    op.execute("REVOKE ALL ON FUNCTION weave_usage_charge_rows() FROM PUBLIC")
    # The scope trigger's function only refuses: it reads and writes nothing, so it runs with the caller's rights.
    op.execute("""CREATE FUNCTION weave_usage_scope_immutable() RETURNS trigger LANGUAGE plpgsql
      SET search_path=pg_catalog,public,pg_temp AS $$
      BEGIN
        RAISE EXCEPTION USING ERRCODE='WQ002',MESSAGE='Immutable allocation scope required';
      END $$""")
    op.execute("REVOKE ALL ON FUNCTION weave_usage_scope_immutable() FROM PUBLIC")
    # The row charge, which every other charged table keeps, reads the same catalog name with the same search path.
    patch_function("public.weave_usage_charge()", " FROM pg_roles WHERE ", " FROM pg_catalog.pg_roles WHERE ")
    op.execute("ALTER FUNCTION weave_usage_charge() SET search_path=pg_catalog,public,pg_temp")
    for table in KEYS:
        replace_triggers(table)
    op.execute(f"UPDATE weave_schema_version SET version='{revision}'")


def downgrade() -> None:
    raise RuntimeError("Destructive downgrades are not supported")
