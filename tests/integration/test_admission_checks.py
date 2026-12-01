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

"""Requests whose payload, or a schema they bring, is checked in a worker thread, beside another request."""

import asyncio
import threading
from collections.abc import Awaitable, Callable
from typing import Any
from uuid import uuid4

import pytest
import test_broker_retarget
import test_runs
import test_waits
import test_webhooks
from held_checks import held
from httpx import ASGITransport, AsyncClient, Response
from sqlalchemy import text

from firefly_weave.access.audit import AuditContext
from firefly_weave.app import make_app
from firefly_weave.definitions.models import CatalogError
from firefly_weave.runtime import service as runs
from firefly_weave.runtime import signals
from firefly_weave.settings import Settings
from firefly_weave.triggers import service as webhooks

pytestmark = pytest.mark.integration
author = test_runs.author
publication_request = test_runs.publication_request
start_request = test_runs.start_request
waiting_run = test_waits.waiting_run
webhook_setup = test_webhooks.webhook_setup
kafka = test_broker_retarget.kafka
# A schema the check admits, and one the request models take but the check refuses.
SCHEMAS = [({"type": "integer"}, None), ({"type": "nonsense"}, 422)]


@pytest.fixture
def answered(monkeypatch):
    """Send a request whose check waits until something else has happened."""

    async def send(
        module: Any, name: str, request: Callable[[], Awaitable[Response]], other: Callable[[], Awaitable[Any]]
    ) -> tuple[Response, Any]:
        checking, served, real = threading.Event(), threading.Event(), getattr(module, name)

        def check(*args: Any) -> Any:
            checking.set()
            assert served.wait(20), "the check was not released"
            return real(*args)

        monkeypatch.setattr(module, name, check)
        pending = asyncio.ensure_future(request())
        assert await asyncio.to_thread(checking.wait, 20)
        meanwhile = await other()
        assert not pending.done()
        served.set()
        first = await pending
        monkeypatch.setattr(module, name, real)
        return first, meanwhile

    return send


@pytest.mark.parametrize(("value", "status"), [(3, 201), ("three", 422)])
async def test_a_runs_input(answered, client, headers, env_url, start_request, access_db, value, status):
    response, meanwhile = await answered(
        runs,
        "validate",
        lambda: client.post(
            env_url + "/runs", headers={**headers, "Idempotency-Key": "run"}, json={**start_request, "input": value}
        ),
        lambda: client.get(env_url + "/runs", headers=headers),
    )
    assert (response.status_code, meanwhile.status_code) == (status, 200), (response.text, meanwhile.text)
    if status == 422:
        assert response.json()["code"] == "WV-RUNTIME-INPUT"
    async with access_db[1]() as session:
        # A refused start leaves nothing behind.
        for table in ("runs", "run_events"):
            assert await session.scalar(text(f"SELECT count(*) FROM {table}")) == (status == 201)
    # Its key was released with it, and a started run is replayed.
    again = await client.post(env_url + "/runs", headers={**headers, "Idempotency-Key": "run"}, json=start_request)
    assert again.status_code in {200, 201}, again.text
    assert status == 422 or again.json()["id"] == response.json()["id"]


@pytest.mark.parametrize(("approved", "status"), [(True, 202), ("yes", 422)])
async def test_a_signals_payload(answered, client, headers, env_url, waiting_run, access_db, approved, status):
    event = {**test_waits.EVENT, "payload": {"approved": approved}}
    response, meanwhile = await answered(
        signals,
        "validate",
        lambda: client.post(f"{env_url}/runs/{waiting_run}/signals", headers=headers, json=event),
        lambda: client.get(f"{env_url}/runs/{waiting_run}", headers=headers),
    )
    assert (response.status_code, meanwhile.status_code) == (status, 200), (response.text, meanwhile.text)
    if status == 422:
        assert response.json()["code"] == "WV-SIGNAL-PAYLOAD"
    assert meanwhile.json()["state"]["status"] == "waiting"
    async with access_db[1]() as session:
        assert await session.scalar(text("SELECT count(*) FROM signal_receipts")) == (status == 202)


@pytest.mark.parametrize(
    "change",
    [
        "DELETE FROM role_bindings WHERE principal_id=:id",
        "UPDATE role_bindings SET role='viewer' WHERE principal_id=:id",
        "UPDATE principals SET active=false WHERE id=:id",
    ],
    ids=["revoked", "changed to viewer", "disabled"],
)
async def test_a_signals_sender_is_authorized_again_after_the_check(
    answered, author, client, headers, env_url, waiting_run, access_db, change
):
    async def committed() -> None:
        async with access_db[1].begin() as session:
            assert (await session.execute(text(change), {"id": author[1].id})).rowcount

    response, _ = await answered(
        signals,
        "validate",
        lambda: client.post(f"{env_url}/runs/{waiting_run}/signals", headers=headers, json=test_waits.EVENT),
        committed,
    )
    assert response.status_code >= 400, response.text
    if "role_bindings" in change:
        assert (response.status_code, response.json()["code"]) == (403, "WV-FORBIDDEN")
    async with access_db[1]() as session:
        assert await session.scalar(text("SELECT count(*) FROM signal_receipts")) == 0
        assert await session.scalar(text("SELECT state->>'status' FROM runs")) == "waiting"


@pytest.mark.parametrize(("payload", "status"), [(b"3", 202), (b'"three"', 422)])
async def test_a_webhooks_payload(answered, webhook_setup, access_db, scheduler_url, payload, status):
    service, trigger, _, _ = webhook_setup
    url = access_db[3].render_as_string(hide_password=False)
    settings = Settings(scheduler_enabled=False, database_url=url, scheduler_database_url=scheduler_url)
    app = make_app(settings, secrets=service.secrets)
    raw = b'{"eventId":"event-1","payload":' + payload + b"}"
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app), base_url="http://local") as client,
    ):
        response, meanwhile = await answered(
            webhooks,
            "validate_payload",
            lambda: client.post(f"/webhooks/{trigger.id}", content=raw, headers=test_webhooks.signed(raw)),
            lambda: client.get(f"/webhooks/{trigger.id}"),
        )
    assert (response.status_code, meanwhile.status_code) == (status, 401), (response.text, meanwhile.text)
    if status == 422:
        assert response.json()["code"] == "WV-WEBHOOK-PAYLOAD"
    async with access_db[1]() as session:
        assert await session.scalar(text("SELECT count(*) FROM trigger_receipts")) == (status == 202)
        assert await session.scalar(text("SELECT count(*) FROM runs")) == (status == 202)


@pytest.mark.parametrize(
    ("module", "name"),
    [
        ("firefly_weave.operations.exports", "transition_digest"),
        ("firefly_weave.runtime.models", "Transition"),
        ("firefly_weave.runtime.repository", "step_statements"),
    ],
    ids=["evidence digest", "transition record", "step statements"],
)
async def test_a_runs_records_are_written_from_a_worker_thread(
    client, headers, env_url, start_request, monkeypatch, module, name
):
    import importlib

    owner = importlib.import_module(module)
    if name == "Transition":
        # The stored transition is the JSON of the kernel's result.
        owner, name = owner.Transition, "model_dump_json"
    started, threads, meanwhile = await held(
        monkeypatch,
        owner,
        name,
        lambda: client.post(env_url + "/runs", headers={**headers, "Idempotency-Key": "run"}, json=start_request),
        lambda: client.get(env_url + "/runs", headers=headers),
    )
    assert (started.status_code, meanwhile.status_code) == (201, 200), (started.text, meanwhile.text)
    assert threads and set(threads) == {"weave-pure"}


REQUESTS = {
    "read": ("GET", "", None, 200),
    "calls": ("GET", "/calls", None, 200),
    "transactions": ("GET", "/transactions", None, 200),
    "signal": ("POST", "/signals", test_waits.EVENT, 202),
    "pause": ("POST", "/pause", {"expected_revision": 0, "reason": "Review"}, 200),
    "cancel": ("POST", "/cancel", {"reason": "Stop"}, 200),
}


@pytest.mark.parametrize("request_name", REQUESTS)
async def test_a_run_request_reads_the_run_in_a_worker_thread(
    client, headers, env_url, waiting_run, monkeypatch, request_name
):
    method, path, body, status = REQUESTS[request_name]
    module = signals if request_name == "signal" else runs
    answered, threads, meanwhile = await held(
        monkeypatch,
        module,
        "view_of",
        lambda: client.request(
            method, f"{env_url}/runs/{waiting_run}{path}", headers={**headers, "Idempotency-Key": "one"}, json=body
        ),
        # Another run's read that reads no run: it isn't found.
        lambda: client.get(f"{env_url}/runs/{uuid4()}", headers=headers),
    )
    assert (answered.status_code, meanwhile.status_code) == (status, 404), answered.text
    assert threads and set(threads) == {"weave-pure"}


async def test_a_run_start_imports_its_artifact_in_a_worker_thread(
    client, headers, env_url, start_request, monkeypatch
):
    started, threads, meanwhile = await held(
        monkeypatch,
        runs,
        "import_artifact",
        lambda: client.post(env_url + "/runs", headers={**headers, "Idempotency-Key": "run"}, json=start_request),
        lambda: client.get(env_url + "/runs", headers=headers),
    )
    assert (started.status_code, meanwhile.status_code) == (201, 200), started.text
    assert threads and set(threads) == {"weave-pure"}


@pytest.mark.parametrize("name", ["view_of", "validate_action", "action_schemas"])
async def test_a_workers_result_is_checked_in_a_worker_thread(
    queued_task, transaction_factory, task_service, worker_ids, monkeypatch, name
):
    async def complete() -> object:
        async with transaction_factory() as tx:
            lease = (await task_service.claim(tx, worker_ids[0], 1))[0]
            return await task_service.complete(tx, lease.proof, uuid4(), 9)

    receipt, threads, _ = await held(monkeypatch, runs, name, complete)
    assert receipt.status == "completed"
    assert threads and set(threads) == {"weave-pure"}


async def test_a_workers_lease_is_checked_against_its_run_in_a_worker_thread(
    queued_task, transaction_factory, task_service, worker_ids, monkeypatch
):
    from firefly_weave.runtime import admission

    async def complete() -> object:
        async with transaction_factory() as tx:
            lease = (await task_service.claim(tx, worker_ids[0], 1))[0]
            return await task_service.complete(tx, lease.proof, uuid4(), 9)

    receipt, threads, _ = await held(monkeypatch, admission, "require_available", complete)
    assert receipt.status == "completed"
    assert threads and set(threads) == {"weave-pure"}


async def answer(request: Awaitable[Any]) -> Any:
    """What a service answers, or the catalog error it refuses with."""
    try:
        return await request
    except CatalogError as error:
        return error


@pytest.mark.parametrize(("schema", "status"), SCHEMAS, ids=["valid", "invalid"])
async def test_a_webhooks_payload_schema_is_checked_in_a_worker_thread(webhook_setup, monkeypatch, schema, status):
    from firefly_weave.triggers.models import TriggerRequest

    service, trigger, scope, actor = webhook_setup
    request = TriggerRequest(
        name="second", kind="run", activation_id=trigger.activation_id, secret_ref="webhook", payload_schema=schema
    )
    created, threads, read = await held(
        monkeypatch,
        webhooks,
        "validate_schema",
        lambda: answer(service.create(actor, scope, request, context=AuditContext())),
        lambda: service.read(actor, scope, trigger.id, context=AuditContext()),
    )
    assert (read.id, threads) == (trigger.id, ["weave-pure"])
    if status is None:
        assert (created.name, created.payload_schema) == ("second", schema)
    else:
        assert (created.status, created.code) == (status, "WV-TRIGGER-SCHEMA")


@pytest.mark.parametrize(("schema", "status"), SCHEMAS, ids=["valid", "invalid"])
async def test_a_kafka_triggers_payload_schema_is_checked_in_a_worker_thread(kafka, monkeypatch, schema, status):
    from firefly_weave.contracts.broker import BrokerTriggerRequest
    from firefly_weave.triggers import kafka as broker

    request = BrokerTriggerRequest.model_validate(
        {
            **kafka.route.model_dump(include=set(BrokerTriggerRequest.model_fields)),
            "name": "audit",
            "payload_schema": schema,
        }
    )
    created, threads, read = await held(
        monkeypatch,
        broker,
        "validate_schema",
        lambda: answer(kafka.service.create(kafka.creator, kafka.scope, request, context=AuditContext())),
        lambda: kafka.service.read(kafka.creator, kafka.scope, kafka.route.id, context=AuditContext()),
    )
    assert (read.id, threads) == (kafka.route.id, ["weave-pure"])
    if status is None:
        assert (created.name, created.payload_schema) == ("audit", schema)
    else:
        assert (created.status, created.code) == (status, "WV-BROKER-SCHEMA")


@pytest.mark.parametrize(("schema", "status"), SCHEMAS, ids=["valid", "invalid"])
async def test_a_releases_capability_schemas_are_checked_in_a_worker_thread(worker_setup, monkeypatch, schema, status):
    from firefly_weave.compiler import schemas
    from firefly_weave.contracts.workers import ReleaseRequest

    _, _, workers, actor, scope, _, instances = worker_setup
    capability = {"taskVersion": "1.0.0", "sideEffect": "read_only", "timeoutSeconds": 30}
    request = ReleaseRequest(
        image_digest="sha256:" + "c" * 64,
        capabilities=[
            {**capability, "taskType": "first", "inputSchema": {}, "outputSchema": {}},
            {**capability, "taskType": "second", "inputSchema": {"type": "integer"}, "outputSchema": schema},
        ],
    )
    registered, threads, read = await held(
        monkeypatch,
        schemas,
        "validate_schema",
        lambda: answer(workers.register_release(actor, scope, request, context=AuditContext())),
        lambda: workers.read(actor, scope, instances[0].release_id, releases=True, context=AuditContext()),
    )
    # Both schemas of both capabilities are checked, none of them on the event loop.
    assert (read.id, threads) == (instances[0].release_id, ["weave-pure"] * 4)
    if status is None:
        assert [c.output_schema for c in registered.capabilities] == [{}, schema]
    else:
        assert (registered.status, registered.code) == (status, "WV-CAPABILITY-SCHEMA")
