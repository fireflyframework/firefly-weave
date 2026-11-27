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

"""Stopping runs with transactions on real PostgreSQL: a force cancel that skips undoing, undoing at a full quota,
activations a running transaction may still need to undo a step, and a run in doubt whose next step takes longer
than a request may compute."""

import asyncio
import json
import threading
import time
from contextlib import asynccontextmanager
from uuid import uuid4

import pytest
from stuck_transactions import (
    NOTIFY,
    PAUSE,
    active,
    beside,
    by_key,
    confirm_stuck,
    due,
    left_by_an_earlier_version,
    resolve,
    stuck,
    stuck_beside_a_called_confirm_that_ended,
    two_stuck,
    with_a_called_step,
)
from transaction_platform import add, build, hold, submit, transaction, workflow

from firefly_weave.access.audit import AuditContext
from firefly_weave.access.authorization import AccessDenied
from firefly_weave.compiler.work import abandoned, stop_if_abandoned
from firefly_weave.contracts.human_tasks import ManualControlRequest
from firefly_weave.definitions.models import CatalogError
from firefly_weave.operations import execution
from firefly_weave.runtime import kernel, terminal_capacity
from firefly_weave.runtime.capacity import RuntimeCapacityError
from firefly_weave.runtime.transactions import HELD_INCIDENT

pytestmark = pytest.mark.integration
SATURATE = (
    "UPDATE operation_policy SET limits=jsonb_set(limits,'{ordinary_bytes}',to_jsonb((SELECT value FROM "
    "operation_usage WHERE tenant_id=:tenant AND project_id=:project "
    "AND environment_id='00000000-0000-0000-0000-000000000000' AND metric='ordinary_bytes')))"
)


@pytest.fixture
async def platform(worker_setup, services, access_db, monkeypatch):
    platform = await build(worker_setup, services, access_db, monkeypatch)
    yield platform
    await platform.shows_every_incident()


@pytest.fixture
async def reconciler(platform, access_db, provisioned):
    from firefly_weave.access.models import Grant

    access = access_db[2]
    await access.grant(provisioned[0], platform.actor.id, Grant(role="transaction_reconciler", scope=platform.scope))
    return await access.load_principal(platform.actor.id)


async def cancel(platform, run_id, *, actor=None, skip_undo=False):
    async with platform.runtime.definitions.transaction(platform.scope, None) as tx:
        return await platform.runtime.cancel(
            tx,
            run_id,
            "stop",
            actor=actor or platform.actor,
            scope=platform.scope,
            context=AuditContext(),
            skip_undo=skip_undo,
        )


async def stop_audited(platform, run_id) -> dict:
    [row] = await platform.query(
        "SELECT event->'details' AS details FROM access_audit WHERE action='run.cancel' AND target=:target",
        target=str(run_id),
    )
    return row["details"]


async def test_skip_undo_needs_the_reconcile_capability(platform, reconciler):
    activation = await platform.publish(workflow("move", [transaction(hold(), add(), submit())]))
    run = await platform.start(activation)
    await platform.complete(await platform.lease("hold"))
    adding = await platform.lease("add")
    with pytest.raises(AccessDenied):
        await cancel(platform, run.id, skip_undo=True)
    view = await cancel(platform, run.id, actor=reconciler, skip_undo=True)
    assert (view.state.status, view.external_effects_may_continue, view.pending_undo) == ("cancelled", True, False)
    assert (await platform.record(run.id))["state"] == "force_ended"
    facts = await platform.query("SELECT transaction_state FROM run_facts WHERE run_id=:run", run=run.id)
    assert facts[0]["transaction_state"] == "force_ended"
    # Nothing was undone: no release of the reservation, and the step in flight was settled.
    assert await platform.keys(run.id) == ["hold", "add"]
    assert adding.operation_key == f"{run.id}:add"


async def test_skip_undo_is_refused_while_the_step_that_cant_be_undone_is_unknown(platform, reconciler):
    activation = await platform.publish(workflow("move", [transaction(hold(), add(), submit())]))
    run = await platform.start(activation)
    await platform.complete(await platform.lease("hold"))
    await platform.complete(await platform.lease("add"))
    await platform.fail(await platform.lease("submit"), "UNAVAILABLE")
    await platform.scan()
    assert (await platform.record(run.id))["state"] == "in_doubt"
    with pytest.raises(CatalogError) as refused:
        await cancel(platform, run.id, actor=reconciler, skip_undo=True)
    assert (refused.value.status, refused.value.code) == (409, "WV-TXN-IN-DOUBT")
    # The incident stays open: a person says whether the step happened, or force ends the run from it.
    assert (await platform.record(run.id))["state"] == "in_doubt"
    [incident] = await platform.query("SELECT code FROM incidents WHERE run_id=:run AND status='active'", run=run.id)
    assert incident == {"code": "WV-TXN-PIVOT-UNKNOWN"}


@pytest.mark.parametrize("skip_undo", [False, True])
async def test_a_leftover_does_not_refuse_a_cancel(platform, reconciler, monkeypatch, skip_undo):
    run, _ = await left_by_an_earlier_version(platform, reconciler, monkeypatch)
    view = await cancel(platform, run.id, actor=reconciler, skip_undo=skip_undo)
    assert view.state.status == "cancelled"
    # What the person said of the transaction stays.
    assert (await platform.record(run.id))["state"] == "reconciled"


@pytest.mark.parametrize("skip_undo", [False, True])
async def test_a_run_stops_only_when_no_open_transaction_is_in_doubt(platform, reconciler, monkeypatch, skip_undo):
    other = {**transaction(hold("hold3"), add("add3")), "id": "other"}
    run, left = await left_by_an_earlier_version(platform, reconciler, monkeypatch, others=[other])
    # The incident in doubt is a leftover, and the transaction beside it is still open.
    before = await platform.state(run.id)
    with pytest.raises(CatalogError) as refused:
        await cancel(platform, run.id, actor=reconciler, skip_undo=skip_undo)
    assert (refused.value.status, refused.value.code) == (409, "WV-TXN-IN-DOUBT")
    assert await platform.state(run.id) == before
    # Closing it is the way on.
    await resolve(platform, left, "retry_safe")
    await cancel(platform, run.id, actor=reconciler, skip_undo=skip_undo)
    assert (await platform.state(run.id)).get("ending") is not None or skip_undo


@pytest.mark.parametrize("skip_undo", [False, True])
async def test_a_stop_that_closes_a_doubt_records_who_stopped_it(platform, reconciler, monkeypatch, skip_undo):
    run, left = await left_by_an_earlier_version(platform, reconciler, monkeypatch)
    await cancel(platform, run.id, actor=reconciler, skip_undo=skip_undo)
    [event] = await platform.query(
        "SELECT id,created_at FROM run_events WHERE run_id=:run AND type='cancelled'", run=run.id
    )
    [row] = await platform.query("SELECT * FROM incidents WHERE id=:id", id=left["id"])
    assert (row["status"], row["actor_id"], row["resolved_at"]) == ("resolved", reconciler.id, event["created_at"])
    assert row["resolution"] == {
        "receipt_id": str(event["id"]),
        "kind": "terminate",
        "reason": "stop",
        "output": None,
        "evidence_reference": None,
        "leftover": True,
    }
    assert row["revision"] > left["revision"]
    assert (await stop_audited(platform, run.id))["closed"] == [str(left["id"])]


@pytest.mark.parametrize("too_large", ["to read", "for the kernel"])
@pytest.mark.parametrize("skip_undo", [False, True])
async def test_a_stop_of_a_run_too_large_keeps_what_an_earlier_decision_left(
    platform, reconciler, monkeypatch, skip_undo, too_large
):
    from firefly_weave.runtime import kernel, repository

    run, left = await left_by_an_earlier_version(platform, reconciler, monkeypatch)
    with monkeypatch.context() as large:
        if too_large == "to read":
            large.setattr(repository, "RUN_FETCH_BYTES", 1)
        else:
            large.setattr(kernel, "STATE_BYTES", 1)
        await cancel(platform, run.id, actor=reconciler, skip_undo=skip_undo)
    [row] = await platform.query("SELECT * FROM incidents WHERE id=:id", id=left["id"])
    assert (row["status"], row["actor_id"]) == ("resolved", reconciler.id)
    assert (row["resolution"]["kind"], row["resolution"].get("leftover")) == ("terminate", True)
    assert (await stop_audited(platform, run.id))["closed"] == [str(left["id"])]


@pytest.mark.parametrize("too_large", ["to read", "for the kernel"])
async def test_a_stop_of_a_run_too_large_keeps_a_doubt_apart_from_what_was_left(
    platform, reconciler, monkeypatch, too_large
):
    from firefly_weave.runtime import kernel, repository

    run, incident = await confirm_stuck(platform)
    with monkeypatch.context() as large:
        if too_large == "to read":
            large.setattr(repository, "RUN_FETCH_BYTES", 1)
            await cancel(platform, run.id, actor=reconciler, skip_undo=True)
        else:
            large.setattr(kernel, "STATE_BYTES", 1)
            await resolve(platform, incident, "terminate", actor=reconciler)
    [row] = await platform.query("SELECT * FROM incidents WHERE id=:id", id=incident["id"])
    assert (row["status"], row["resolution"]["kind"]) == ("resolved", "terminate")
    # It was still to be decided, and this stop decided it.
    assert "leftover" not in row["resolution"]


async def test_force_end_of_a_held_run_keeps_what_an_earlier_decision_left(platform, reconciler, monkeypatch):
    from firefly_weave.runtime import kernel

    other = {**transaction(hold("hold3", holdSeconds=600), add("add3")), "id": "other"}
    run, left = await left_by_an_earlier_version(platform, reconciler, monkeypatch, others=[other])
    await due(platform, run.id, "other#hold", "transactions", "other", "hold_by")
    with monkeypatch.context() as large:
        large.setattr(kernel, "STATE_BYTES", 1)
        await platform.scan()
        held = (await by_key(platform, run.id))[HELD_INCIDENT]
        await resolve(platform, held, "terminate", actor=reconciler)
    ended = await by_key(platform, run.id, "resolved")
    assert ended[left["incident_key"]]["resolution"]["leftover"] is True
    assert "leftover" not in ended[HELD_INCIDENT]["resolution"]


async def test_a_stop_closes_any_other_incident_without_a_person(platform, reconciler):
    activation = await platform.publish(workflow("move", [transaction(hold(), add(), submit())]))
    run = await platform.start(activation)
    await platform.fail(await platform.lease("hold"), "UNAVAILABLE")
    failed = await active(platform, run.id)
    assert failed["code"] == "WV-TASK-FAILED"
    await cancel(platform, run.id, actor=reconciler, skip_undo=True)
    [row] = await platform.query("SELECT status,actor_id,resolution FROM incidents WHERE id=:id", id=failed["id"])
    assert row == {"status": "closed", "actor_id": None, "resolution": None}


async def test_a_stop_of_a_withheld_run_records_who_stopped_it(platform, reconciler):
    run, held = await two_stuck(platform)
    await platform.execute(
        "UPDATE runs SET state=jsonb_set(state,'{unavailable}','true'::jsonb) WHERE id=:run", run=run.id
    )
    await cancel(platform, run.id, actor=reconciler, skip_undo=True)
    ended = await by_key(platform, run.id, "resolved")
    assert {key: (row["actor_id"], row["resolution"]["reason"]) for key, row in ended.items()} == dict.fromkeys(
        held, (reconciler.id, "WV-LEGACY-UNAVAILABLE")
    )
    closed = sorted(str(row["id"]) for row in held.values())
    assert (await stop_audited(platform, run.id))["closed"] == closed


async def test_a_doubt_of_another_run_refuses_no_stop(platform, reconciler):
    doubtful, held = await two_stuck(platform)
    run = await platform.start(await platform.publish(workflow("move-b", [transaction(hold(), add())])), "M-2")
    await platform.complete(await platform.lease("hold"))
    await cancel(platform, run.id, actor=reconciler, skip_undo=True)
    assert (await platform.state(run.id))["status"] == "cancelled"
    assert await by_key(platform, doubtful.id) == held
    assert "closed" not in await stop_audited(platform, run.id)


async def test_force_end_of_a_held_run_the_kernel_takes_again_ends_all_of_it(platform, reconciler, monkeypatch):
    from firefly_weave.runtime import kernel

    other = {**transaction(hold("hold3", holdSeconds=600), add("add3")), "id": "other"}
    run = await platform.start(await platform.publish(workflow("move", [beside(transaction(hold(), submit()), other)])))
    await platform.complete(await platform.lease("hold"))
    await platform.complete(platform.leased.pop("hold3"))
    await platform.complete(await platform.lease("submit"))
    await stuck(platform, run.id, "hold#confirm")
    await due(platform, run.id, "other#hold", "transactions", "other", "hold_by")
    with monkeypatch.context() as large:
        large.setattr(kernel, "STATE_BYTES", 1)
        await platform.scan()
    rows = await by_key(platform, run.id)
    await resolve(platform, rows[HELD_INCIDENT], "terminate", actor=reconciler)
    ended = await by_key(platform, run.id, "resolved")
    assert {key: row["actor_id"] for key, row in ended.items()} == dict.fromkeys(rows, reconciler.id)
    # Each names its own incident, if it had one: the hold was about no one transaction.
    records = [await platform.record(run.id, key) for key in ("move", "other")]
    assert [record["state"] for record in records] == ["force_ended"] * 2
    assert [record["incident_key"] for record in records] == ["hold#confirm:1", None]


async def test_a_doubt_no_row_shows_refuses_no_stop_without_undoing(platform, reconciler):
    run, incident = await confirm_stuck(platform)
    # An earlier version left the state with an incident no row showed.
    await platform.execute("UPDATE incidents SET status='closed' WHERE id=:id", id=incident["id"])
    with pytest.raises(CatalogError) as refused:
        await cancel(platform, run.id)
    assert refused.value.code == "WV-TXN-IN-DOUBT"
    view = await cancel(platform, run.id, actor=reconciler, skip_undo=True)
    assert view.state.status == "cancelled"
    assert (await platform.record(run.id))["state"] == "force_ended"


async def test_a_run_in_doubt_too_large_to_read_is_still_stopped_without_undoing(platform, reconciler, monkeypatch):
    from firefly_weave.runtime import repository

    run, incident = await confirm_stuck(platform)
    with monkeypatch.context() as large:
        large.setattr(repository, "RUN_FETCH_BYTES", 1)
        # Nobody can decide it, so this stop is its way out.
        with pytest.raises(CatalogError) as refused:
            await resolve(platform, incident, "terminate", actor=reconciler)
        assert refused.value.code == "WV-RUNTIME-LIMIT"
        await cancel(platform, run.id, actor=reconciler, skip_undo=True)
    assert (await platform.state(run.id))["status"] == "cancelled"
    [row] = await platform.query("SELECT status,actor_id,resolution FROM incidents WHERE id=:id", id=incident["id"])
    assert (row["status"], row["actor_id"], row["resolution"]["kind"]) == ("resolved", reconciler.id, "terminate")


async def test_a_rollback_finishes_at_a_full_byte_quota(platform):
    activation = await platform.publish(workflow("move", [transaction(hold(), add(), submit())]))
    run = await platform.start(activation)
    await platform.complete(await platform.lease("hold"))
    await platform.execute(SATURATE, tenant=platform.scope.tenant_id, project=platform.scope.project_id)
    view = await cancel(platform, run.id)
    assert view.pending_undo
    await platform.scan()
    await platform.complete(await platform.lease("hold#cancel"))
    assert (await platform.state(run.id))["status"] == "cancelled"
    assert (await platform.record(run.id))["state"] == "cancelled"


async def test_a_hold_deadline_undoes_at_a_full_byte_quota(platform):
    activation = await platform.publish(workflow("move", [transaction(hold(holdSeconds=30), add())]))
    run = await platform.start(activation)
    await platform.complete(await platform.lease("hold"))
    await platform.execute(SATURATE, tenant=platform.scope.tenant_id, project=platform.scope.project_id)
    await platform.scan()
    record = await platform.record(run.id)
    assert (record["state"], record["cause"]["code"]) == ("compensating", "WV-TXN-HOLD-EXPIRED")
    await platform.scan()
    await platform.complete(await platform.lease("hold#cancel"))
    assert (await platform.state(run.id))["status"] == "failed"


async def test_retiring_an_activation_pinned_as_an_undo_target_is_refused_while_a_transaction_runs(
    platform, reconciler
):
    activation = await platform.publish(
        workflow("move", [transaction(hold(), add(by_call=True), submit())]),
        **{"reverse-target-addition": platform.reverse.id},
    )
    run = await platform.start(activation)
    await platform.complete(await platform.lease("hold"))
    revision = platform.reverse.revision

    async def retire(actor, force, reason=None):
        return await platform.definitions.retire_activation(
            actor,
            platform.scope,
            platform.reverse.id,
            str(uuid4()),
            revision,
            context=AuditContext(),
            force=force,
            reason=reason,
        )

    with pytest.raises(CatalogError) as refused:
        await retire(platform.actor, False)
    assert (refused.value.status, refused.value.code) == (409, "WV-TXN-UNDO-PINNED")
    with pytest.raises(AccessDenied):
        await retire(platform.actor, True, "Replaced by a new reversal.")
    with pytest.raises(CatalogError) as refused:
        await retire(reconciler, True)
    assert (refused.value.status, refused.value.code) == (422, "WV-RETIRE-REASON")
    retired = await retire(reconciler, True, "Replaced by a new reversal.")
    assert retired.retired
    assert (await platform.record(run.id))["state"] == "open"
    [audit] = await platform.query(
        "SELECT event->'details' AS details FROM access_audit WHERE action='release.retire' AND target=:target",
        target=str(retired.id),
    )
    assert (audit["details"]["force"], audit["details"]["reason"]) == (True, "Replaced by a new reversal.")
    # If the undo is needed anyway, its call can never start: the transaction is in doubt for a person.
    await platform.fail(await platform.lease("add"), "UNAVAILABLE")
    for _ in range(3):
        await platform.scan()
    [incident] = await platform.query("SELECT * FROM incidents WHERE run_id=:run AND status='active'", run=run.id)
    assert incident["code"] == "WV-TXN-UNDO-STUCK"
    record = await platform.record(run.id)
    assert record["state"] == "in_doubt"
    assert [item["status"] for item in record["participants"] if item["instance_key"] == "add"] == ["undo_stuck"]


async def test_a_confirm_whose_result_runs_the_next_step_waits_for_quota_like_forward_work(platform):
    after = {
        "id": "after",
        "kind": "action",
        "uses": "reports.lookup@1.0.0",
        "with": {"object": {"reference": {"ref": "/input/moveId"}}},
    }
    activation = await platform.publish(workflow("move-then-report", [transaction(hold(), add(), submit()), after]))
    run = await platform.start(activation)
    await platform.complete(await platform.lease("hold"))
    await platform.complete(await platform.lease("add"))
    await platform.complete(await platform.lease("submit"))
    confirm = await platform.lease("hold#confirm")
    [policy] = await platform.query("SELECT limits FROM operation_policy WHERE singleton")
    await platform.execute(SATURATE, tenant=platform.scope.tenant_id, project=platform.scope.project_id)
    # The confirm's report also starts the step after the block: forward work, so the reserve doesn't pay for it.
    with pytest.raises(CatalogError) as refused:
        await platform.complete(confirm)
    assert (refused.value.status, refused.value.code) == (429, "WV-OPERATION-CAPACITY")
    assert (await platform.record(run.id))["state"] == "committing"
    await platform.execute(
        "UPDATE operation_policy SET limits=cast(:limits AS jsonb) WHERE singleton", limits=json.dumps(policy["limits"])
    )
    await platform.complete(confirm)
    assert (await platform.record(run.id))["state"] == "completed"
    assert "after" in await platform.keys(run.id)


async def test_the_history_of_a_held_run_replays_up_to_its_hold(platform, services, access_db, monkeypatch):
    import asyncio

    from firefly_weave.operations.history import HistoryService
    from firefly_weave.runtime import kernel

    activation = await platform.publish(workflow("move", [transaction(hold(), add(), submit())], timeout=5))
    run = await platform.start(activation)
    await platform.complete(await platform.lease("hold"))
    limit = kernel.STATE_BYTES
    monkeypatch.setattr(kernel, "STATE_BYTES", 1)
    await asyncio.sleep(5.2)
    await platform.scan()
    monkeypatch.setattr(kernel, "STATE_BYTES", limit)
    assert (await platform.state(run.id))["incident"] == "WV-TXN-RUN-OVERSIZED"
    history = services(access_db[0]).resolve(HistoryService)
    async with platform.runtime.definitions.transaction(platform.scope, None, mutation=False) as tx:
        exported = await history.export(tx, run.id, actor=platform.actor, scope=platform.scope, context=AuditContext())
    report = exported.replay
    # The hold's expected transition is left out for size: replay verifies everything before it and stops there.
    assert (report.status, [d.code for d in report.diagnostics]) == ("incomplete", ["WV-REPLAY-EXPECTATION"])
    assert report.last_verified_sequence == exported.high_water_sequence - 1


async def test_force_end_works_at_a_full_byte_quota(platform, reconciler):
    from firefly_weave.contracts.operations import IncidentResolution

    activation = await platform.publish(workflow("move", [transaction(hold(), add(), submit())]))
    run = await platform.start(activation)
    await platform.complete(await platform.lease("hold"))
    await platform.fail(await platform.lease("add"), "UNAVAILABLE")
    await platform.scan()
    await platform.fail(await platform.lease("add#undo"), "REJECTED", outcome="failed")
    await platform.scan()
    [incident] = await platform.query("SELECT * FROM incidents WHERE run_id=:run AND status='active'", run=run.id)
    await platform.execute(SATURATE, tenant=platform.scope.tenant_id, project=platform.scope.project_id)
    async with platform.runtime.definitions.transaction(platform.scope, None) as tx:
        await platform.incidents.resolve(
            tx,
            incident["id"],
            IncidentResolution(receipt_id=uuid4(), kind="terminate", reason="Checked both systems."),
            incident["revision"],
            actor=reconciler,
            scope=platform.scope,
            context=AuditContext(),
        )
    assert (await platform.state(run.id))["status"] == "cancelled"
    assert (await platform.record(run.id))["state"] == "force_ended"


async def test_force_end_works_at_a_full_byte_quota_while_another_transaction_goes_back(platform, reconciler):
    """Stuck after its point of no return, and another transaction to undo: Force end leaves the run ending."""
    other = {**transaction(hold("hold3"), add("add3")), "id": "other"}
    run = await platform.start(await platform.publish(workflow("move", [beside(transaction(submit(), NOTIFY), other)])))
    await platform.complete(await platform.lease("submit"))
    await platform.complete(platform.leased.pop("hold3"))
    held = await stuck(platform, run.id, "notify")
    await platform.execute(SATURATE, tenant=platform.scope.tenant_id, project=platform.scope.project_id)
    await resolve(platform, held["notify:1"], "terminate", actor=reconciler)
    state = await platform.state(run.id)
    assert (state["status"], state["ending"]["status"]) == ("waiting", "cancelled")
    assert (await platform.record(run.id))["state"] == "force_ended"
    await platform.fail(platform.leased.pop("add3"), "REFUSED", outcome="failed")
    await platform.scan()
    await platform.complete(await platform.lease("add3#undo"))
    await platform.complete(await platform.lease("hold3#cancel"))
    assert (await platform.state(run.id))["status"] == "cancelled"


async def test_a_retry_after_the_point_of_no_return_waits_for_quota_like_forward_work(platform):
    other = {**transaction(hold("hold3"), add("add3")), "id": "other"}
    run = await platform.start(await platform.publish(workflow("move", [beside(transaction(submit(), NOTIFY), other)])))
    await platform.complete(await platform.lease("submit"))
    held = await stuck(platform, run.id, "notify")
    await platform.execute(SATURATE, tenant=platform.scope.tenant_id, project=platform.scope.project_id)
    with pytest.raises(CatalogError) as refused:
        await resolve(platform, held["notify:1"], "retry_safe")
    assert (refused.value.status, refused.value.code) == (429, "WV-OPERATION-CAPACITY")


APPROVAL = {
    "id": "approval",
    "kind": "signal",
    "name": "approve",
    "timeoutSeconds": 600,
    "payloadSchema": {"type": "integer"},
}


async def a_wait_is_due(platform, run_id) -> None:
    await due(platform, run_id, "pause", "waits", "pause")


async def a_signal_is_kept(platform, run_id) -> None:
    await platform.execute(
        "INSERT INTO signal_receipts SELECT gen_random_uuid(),tenant_id,project_id,environment_id,id,'kept','approve',"
        "'1',repeat('0',64),clock_timestamp(),false FROM runs WHERE id=:run",
        run=run_id,
    )


@pytest.mark.parametrize("arrives", [a_wait_is_due, a_signal_is_kept])
@pytest.mark.parametrize(
    ("held", "decided"),
    [(False, "hold#confirm:1"), (True, HELD_INCIDENT), (True, "hold#confirm:1")],
    ids=["stuck confirm", "held for its size", "stuck confirm of a run held for its size"],
)
async def test_force_end_of_a_run_too_large_for_the_kernel_applies_nothing_else(
    platform, reconciler, monkeypatch, held, decided, arrives
):
    from firefly_weave.runtime import kernel

    other = {**transaction(hold("hold3", holdSeconds=600), add("add3")), "id": "other"}
    block = beside(transaction(hold(), submit()), other, PAUSE, APPROVAL)
    run = await platform.start(await platform.publish(workflow("move", [block])))
    await platform.complete(await platform.lease("hold"))
    await platform.complete(platform.leased.pop("hold3"))
    await platform.complete(await platform.lease("submit"))
    await stuck(platform, run.id, "hold#confirm")
    if held:
        await due(platform, run.id, "other#hold", "transactions", "other", "hold_by")
    monkeypatch.setattr(kernel, "STATE_BYTES", 1)
    if held:
        await platform.scan()
    await arrives(platform, run.id)
    rows = await by_key(platform, run.id)
    assert (HELD_INCIDENT in rows) is held
    # It can't be applied, and nothing has to be before a run ends: the first Force end is taken.
    await resolve(platform, rows[decided], "terminate", actor=reconciler)
    assert (await platform.state(run.id))["status"] == "cancelled"
    assert {(await platform.record(run.id, key))["state"] for key in ("move", "other")} == {"force_ended"}
    # Whoever ended the run decided every incident in doubt it had.
    ended = await by_key(platform, run.id, "resolved")
    assert {key: (row["actor_id"], row["resolution"]["kind"]) for key, row in ended.items()} == dict.fromkeys(
        rows, (reconciler.id, "terminate")
    )


async def test_force_end_of_a_run_too_large_for_the_kernel_applies_no_called_result(platform, reconciler, monkeypatch):
    from firefly_weave.runtime import kernel

    run, incident = await stuck_beside_a_called_confirm_that_ended(platform)
    monkeypatch.setattr(kernel, "STATE_BYTES", 1)
    await resolve(platform, incident, "terminate", actor=reconciler)
    assert (await platform.state(run.id))["status"] == "cancelled"
    assert (await platform.record(run.id))["state"] == "force_ended"


async def test_force_end_applies_nothing_else_after_it_either(platform, reconciler, monkeypatch):
    """Force end leaves another transaction to undo, and what that one waits for is too large to apply."""
    from firefly_weave.runtime import kernel
    from firefly_weave.runtime.capacity import RuntimeCapacityError

    async def too_large(*_):
        raise RuntimeCapacityError()

    run, held, cancel_child = await with_a_called_step(platform)
    await cancel_child()
    applies = kernel.transition_async
    monkeypatch.setattr(kernel, "transition_async", too_large)
    await resolve(platform, held, "terminate", actor=reconciler)
    state = await platform.state(run.id)
    assert (state["status"], state["ending"]["status"]) == ("waiting", "cancelled")
    monkeypatch.setattr(kernel, "transition_async", applies)
    await platform.scan()
    await platform.complete(await platform.lease("hold3#cancel"))
    assert (await platform.state(run.id))["status"] == "cancelled"
    assert (await platform.record(run.id, "other"))["state"] == "cancelled"


class TooLong:
    """In a request, the step ``node`` takes longer than the request may compute: once it is reduced, the event
    loop's clock passes the request's time, and the computation goes on until the request has left it.

    With ``late``, the computation that was left runs into the kernel's limits only after the request went on to end
    the run in SQL, and its thread ends only when the request has."""

    def __init__(self, monkeypatch, node: str, *, late: bool = False) -> None:
        self.monkeypatch, self.node, self.reached, self.late = monkeypatch, node, 0, late
        self.loop: asyncio.AbstractEventLoop | None = None
        self.passed = 0.0
        # The request went on without the computation; the computation then ran into a limit; the request ended.
        self.gone_on, self.ran_into, self.ended = threading.Event(), threading.Event(), threading.Event()
        self._advance = kernel._advance_owned
        monkeypatch.setattr(kernel, "_advance_owned", self.advance)
        if late:
            ending = terminal_capacity.force_end_transactions

            async def going_on(*args):
                self.gone_on.set()
                assert await asyncio.to_thread(self.ran_into.wait, 10), "the computation that was left never went on"
                return await ending(*args)

            monkeypatch.setattr(terminal_capacity, "force_end_transactions", going_on)

    def advance(self, cursor, *args, **settings):
        cursor = self._advance(cursor, *args, **settings)
        asked = abandoned.get()
        if self.loop is None or asked is None or not any(c.node_id == self.node for c in cursor.result.steps):
            return cursor
        self.reached += 1
        self.loop.call_soon_threadsafe(self._pass)
        until = time.monotonic() + 10
        while not asked():
            assert time.monotonic() < until, "the request never left its computation"
            time.sleep(0.01)
        if self.late:
            assert self.gone_on.wait(10), "the request never went on"
            late = RuntimeCapacityError()
            self.ran_into.set()
            assert self.ended.wait(10), "the request never ended"
            raise late
        stop_if_abandoned()
        raise AssertionError("an abandoned computation went on")

    def _pass(self) -> None:
        self.passed += execution.REQUEST_PURE_SECONDS

    @asynccontextmanager
    async def request(self):
        """One request, with its own time to compute."""
        loop = asyncio.get_running_loop()
        clock, self.loop, self.passed = loop.time, loop, 0.0
        for event in (self.gone_on, self.ran_into, self.ended):
            event.clear()
        try:
            with self.monkeypatch.context() as patched:
                patched.setattr(loop, "time", lambda: clock() + self.passed, raising=False)
                async with execution.request_execution():
                    yield
        finally:
            self.loop = None
            self.gone_on.set()
            self.ended.set()


async def a_lift_waits(platform, run_id) -> None:
    """The wait's time passed and recovery took it: its result waits behind the incident, for the run to go on."""
    await a_wait_is_due(platform, run_id)
    await platform.scan()
    deferred = (await platform.state(run_id))["deferred_results"]
    assert [(event["type"], event["data"]["node_id"]) for event in deferred] == [("wait_elapsed", "pause")]


async def pause(platform, run_id) -> None:
    await platform.runtime.manual_control(
        platform.actor,
        platform.scope,
        run_id,
        ManualControlRequest(reason="Stop it first.", expected_revision=0),
        str(uuid4()),
        paused=True,
        context=AuditContext(),
    )


LINGER = {"id": "linger", "kind": "wait", "durationSeconds": 3600}


@pytest.mark.parametrize("goes_back", [False, True], ids=["alone", "beside a transaction that goes back"])
@pytest.mark.parametrize("paused", [False, True], ids=["force end", "pause, then force end"])
@pytest.mark.parametrize("arrives", [a_wait_is_due, a_lift_waits], ids=["a due wait", "a lift"])
async def test_a_run_in_doubt_whose_next_step_is_too_long_can_be_ended(
    platform, reconciler, monkeypatch, arrives, paused, goes_back
):
    heavy = {"id": "heavy", "kind": "transform", "value": {"literal": "moved"}}
    branches = {
        "b0": {"steps": [transaction(hold(), submit())], "output": {"literal": None}},
        "b1": {"steps": [PAUSE, heavy], "output": {"literal": None}},
    }
    if goes_back:
        other = {**transaction(hold("hold3"), LINGER), "id": "other"}
        branches["b2"] = {"steps": [other], "output": {"literal": None}}
    block = {"id": "both", "kind": "parallel", "concurrency": len(branches), "branches": branches}
    run = await platform.start(await platform.publish(workflow("move", [block])))
    await platform.complete(await platform.lease("hold"))
    if goes_back:
        await platform.complete(platform.leased.pop("hold3"))
    await platform.complete(await platform.lease("submit"))
    held = await stuck(platform, run.id, "hold#confirm")
    await arrives(platform, run.id)
    before, too_long = await platform.state(run.id), TooLong(monkeypatch, "heavy")
    # Each decision that lets the run go on runs the step after the wait, so a request can't take it.
    with pytest.raises(CatalogError) as refused:
        async with too_long.request():
            await resolve(platform, held["hold#confirm:1"], "retry_safe")
    assert (refused.value.status, refused.value.code, refused.value.retry_after) == (429, "WV-OPERATION-CAPACITY", 30)
    assert (too_long.reached, await platform.state(run.id)) == (1, before)
    # Force end computes no step, so a request ends the run; pausing it first leaves that so.
    if paused:
        async with too_long.request():
            await pause(platform, run.id)
    async with too_long.request():
        await resolve(platform, (await by_key(platform, run.id))["hold#confirm:1"], "terminate", actor=reconciler)
    if goes_back:
        # The other transaction is undone first, and the worker's report of its undo is a request of its own.
        undo = await platform.lease("hold3#cancel")
        async with too_long.request():
            await platform.complete(undo)
        assert (await platform.record(run.id, "other"))["state"] == "cancelled"
    assert too_long.reached == 1
    assert (await platform.state(run.id))["status"] == "cancelled"
    assert (await platform.record(run.id))["state"] == "force_ended"


async def a_result_waits_for_an_undo(platform, *, timeout: int | None = None):
    """A run in doubt beside another open transaction, whose step's result came after the run stopped: Force end
    undoes that transaction, and applies the result first."""
    other = {**transaction(hold("hold3"), add("add3")), "id": "other"}
    spec = workflow("move", [beside(transaction(hold(), submit()), other)], timeout=timeout)
    run = await platform.start(await platform.publish(spec))
    await platform.complete(await platform.lease("hold"))
    await platform.complete(platform.leased.pop("hold3"))
    await platform.complete(await platform.lease("submit"))
    adding = platform.leased.pop("add3")
    held = await stuck(platform, run.id, "hold#confirm")
    await platform.complete(adding)
    return run, held


async def transactions_of(platform, run_id) -> dict[str, str]:
    return {key: (await platform.record(run_id, key))["state"] for key in ("move", "other")}


@pytest.mark.parametrize("late", [False, True], ids=["it ends", "it runs into a limit later"])
@pytest.mark.parametrize("paused", [False, True], ids=["force end", "pause, then force end"])
async def test_a_force_end_that_takes_longer_than_its_request_ends_the_run_without_undoing(
    platform, reconciler, monkeypatch, paused, late
):
    """When applying what the undo needs takes longer than the request may compute, Force end ends every transaction
    where it is and cancels the run, as for a run too large for the kernel. What the computation the request left does
    after that changes nothing."""
    run, held = await a_result_waits_for_an_undo(platform)
    too_long = TooLong(monkeypatch, "add3", late=late)
    if paused:
        async with too_long.request():
            await pause(platform, run.id)
    async with too_long.request():
        await resolve(platform, (await by_key(platform, run.id))["hold#confirm:1"], "terminate", actor=reconciler)
    assert too_long.reached == 1
    assert (await platform.state(run.id))["status"] == "cancelled"
    assert await transactions_of(platform, run.id) == {"move": "force_ended", "other": "force_ended"}
    ended = await by_key(platform, run.id, "resolved")
    assert {key: (row["actor_id"], row["resolution"]["kind"]) for key, row in ended.items()} == {
        "hold#confirm:1": (reconciler.id, "terminate")
    }


@pytest.mark.parametrize("paused", [False, True], ids=["force end", "pause, then force end"])
async def test_a_force_end_whose_run_timeout_is_due_ends_the_run_without_undoing(
    platform, reconciler, monkeypatch, paused
):
    """The run's timeout fell due, so Force end applies it first, and that undoes the other transaction too. When
    applying it takes longer than the request may compute, Force end still ends every transaction where it is and
    cancels the run: no other request could end it."""
    run, held = await a_result_waits_for_an_undo(platform, timeout=3600)
    too_long = TooLong(monkeypatch, "add3")
    if paused:
        async with too_long.request():
            await pause(platform, run.id)
    await platform.execute(
        "UPDATE run_deadlines SET deadline=clock_timestamp()-interval '1 second' WHERE run_id=:run AND node_id='@run'",
        run=run.id,
    )
    async with too_long.request():
        await resolve(platform, (await by_key(platform, run.id))["hold#confirm:1"], "terminate", actor=reconciler)
    assert too_long.reached == 1
    assert (await platform.state(run.id))["status"] == "cancelled"
    assert await transactions_of(platform, run.id) == {"move": "force_ended", "other": "force_ended"}
    ended = await by_key(platform, run.id, "resolved")
    assert {key: (row["actor_id"], row["resolution"]["kind"]) for key, row in ended.items()} == {
        "hold#confirm:1": (reconciler.id, "terminate")
    }
    # The timeout is not left for recovery to apply to the run that ended.
    assert await platform.query("SELECT id FROM run_deadlines WHERE run_id=:run AND NOT consumed", run=run.id) == []


async def test_a_force_end_whose_run_timeout_is_due_still_needs_a_reconciler(platform, reconciler, monkeypatch):
    """Ending the run in SQL after the timeout took the request's time skips no check: a resolver who may not
    reconcile transactions is denied, and the run stays as it was."""
    run, held = await a_result_waits_for_an_undo(platform, timeout=3600)
    too_long = TooLong(monkeypatch, "add3")
    await platform.execute(
        "UPDATE run_deadlines SET deadline=clock_timestamp()-interval '1 second' WHERE run_id=:run AND node_id='@run'",
        run=run.id,
    )
    before = (await platform.state(run.id), await transactions_of(platform, run.id))
    with pytest.raises(AccessDenied):
        async with too_long.request():
            await resolve(platform, held["hold#confirm:1"], "terminate")
    assert too_long.reached == 1
    assert (await platform.state(run.id), await transactions_of(platform, run.id)) == before
    assert (await by_key(platform, run.id)).keys() == held.keys()


@asynccontextmanager
async def every_work_slot_taken():
    """Other requests hold every work slot while this lasts."""
    taken, done = asyncio.Semaphore(0), asyncio.Event()

    async def another_request():
        async with execution.request_execution():
            taken.release()
            await done.wait()

    others = [asyncio.create_task(another_request()) for _ in range(execution.WORK_SLOTS)]
    try:
        for _ in others:
            await taken.acquire()
        yield
    finally:
        done.set()
        await asyncio.gather(*others)


async def test_a_force_end_refused_for_busy_slots_changes_nothing(platform, reconciler):
    """Only a request's own time ends the run in SQL: a Force end whose computation finds no free slot is refused."""
    run, held = await a_result_waits_for_an_undo(platform)
    before = (await platform.state(run.id), await transactions_of(platform, run.id))
    async with every_work_slot_taken():
        with pytest.raises(CatalogError) as refused:
            await resolve(platform, held["hold#confirm:1"], "terminate", actor=reconciler)
    assert (refused.value.status, refused.value.code, refused.value.retry_after) == (429, "WV-OPERATION-CAPACITY", None)
    assert (await platform.state(run.id), await transactions_of(platform, run.id)) == before
    assert (await by_key(platform, run.id)).keys() == held.keys()
