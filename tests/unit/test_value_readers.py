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

"""What only reads the value of a document keeps nothing else of it: no pointer, no place and no range."""

import asyncio
import gc
import hashlib
import hmac
import json
import time
import tracemalloc
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest

from firefly_weave.contracts.access import Scope
from firefly_weave.contracts.connectors import ActionContext, ConnectionRevision, ConnectorInvocation, ResolvedSecret
from firefly_weave.definitions.models import CatalogError

SCOPE = Scope(tenant_id=uuid4(), project_id=uuid4(), environment_id=uuid4())
NUMBERS = [0] * 10_000


def document(**fields):
    return json.dumps({**fields, "numbers": NUMBERS}, separators=(",", ":")).encode()


def webhook():
    from firefly_weave.triggers.webhooks import authenticate

    raw, stamp = document(eventId="e"), str(int(time.time()))
    signature = hmac.new(b"secret", stamp.encode() + b"." + raw, hashlib.sha256).hexdigest()
    with pytest.raises(CatalogError):
        authenticate(b"secret", raw, {"x-weave-timestamp": stamp, "x-weave-signature": signature}, tolerance=300)


def telegram_update():
    from firefly_weave.providers.telegram import TelegramVerifier

    config = {"account_id": "123456", "mode": "webhook", "allowed_chat_ids": ["42"]}
    secret = "A" * 40

    async def resolve(source, *, slots):
        return SimpleNamespace(config=config), {"webhookSecret": ResolvedSecret(value=secret)}

    verifier = TelegramVerifier(SimpleNamespace(resolve=resolve))
    verifier.validate_source = lambda *arguments: None
    headers = {"x-telegram-bot-api-secret-token": secret}
    with pytest.raises(CatalogError):
        asyncio.run(verifier.verify(None, document(), headers, datetime.now(UTC)))


def whatsapp_update():
    from firefly_weave.providers.whatsapp import WhatsAppVerifier

    async def resolve(source, *, slots):
        return None, {"appSecret": ResolvedSecret(value="app")}

    raw = document()
    headers = {"x-hub-signature-256": "sha256=" + hmac.new(b"app", raw, hashlib.sha256).hexdigest()}
    verifier = WhatsAppVerifier(SimpleNamespace(resolve=resolve), None)
    with pytest.raises(CatalogError):
        asyncio.run(verifier.verify(None, raw, headers, datetime.now(UTC)))


class _Stop(Exception):
    pass


class _Kafka:
    """The parts of a Kafka trigger around the record: an open route and a broker that is never reached."""

    def __init__(self, monkeypatch):
        from firefly_weave.triggers import kafka

        @asynccontextmanager
        async def transaction(scope, supplied, **options):
            yield SimpleNamespace(scope=scope)

        route = SimpleNamespace(id=uuid4(), cluster_id="c", topic="t", payload_schema={})

        async def checked(tx, authority, *, for_update=False):
            return route, None

        async def target(tx, actor, route):
            return {}, {}

        async def rows(self, sql, **parameters):
            raise _Stop

        monkeypatch.setattr(kafka.RuntimeRepository, "rows", rows)
        self.trigger = kafka.KafkaTrigger(
            SimpleNamespace(definitions=SimpleNamespace(transaction=transaction)), None, None
        )
        self.trigger.checked, self.trigger.target = checked, target
        self.record = SimpleNamespace(
            cluster_id="c",
            topic="t",
            partition=0,
            offset=0,
            valid_headers=True,
            event_id=str(uuid4()),
            raw_value=json.dumps(NUMBERS, separators=(",", ":")).encode() + b',"other":0',
        )

    def __call__(self):
        with pytest.raises(_Stop):
            asyncio.run(self.trigger.consume(self.record, authority=SimpleNamespace(scope=SCOPE)))


def action(action, config, connection, adapter, secret):
    async def credentials(slot):
        return ResolvedSecret(value=secret)

    async def authorize():
        pass

    revision = ConnectionRevision(
        id=uuid4(),
        revision=1,
        name="c",
        connector_version_id=uuid4(),
        connector=adapter + "@1.0.0",
        connector_digest="a" * 64,
        adapter=adapter,
        **connection,
    )
    invocation = ConnectorInvocation(revision, config, action, {}, {"type": "string"}, 1048576, 1048576)
    return ActionContext("op", datetime.now(UTC) + timedelta(seconds=30), credentials, invocation, authorize)


class _Wire:
    def __init__(self, content):
        self.response = httpx.Response(200, content=content, headers={"content-type": "application/json"})

    async def request_bounded(self, method, url, **options):
        return self.response


def http_action():
    from firefly_weave.connectors.http import HttpPolicy
    from firefly_weave.connectors.http_profiles import HttpProfileConnector
    from firefly_weave.contracts.connectors import ConnectorFailure

    config = {
        "profileVersion": "2.0.0",
        "method": "GET",
        "path": "/items",
        "sideEffect": "read_only",
        "statuses": [200],
        "parameters": [],
    }
    connection = {
        "config": {"baseUrl": "https://api.example.test", "auth": {"kind": "none"}},
        "secretRef": {},
        "allowed_destinations": ("https://api.example.test",),
    }
    context = action("fetch", config, connection, "fixture", "")
    # The answer is two values, so nothing reads it any further.
    wire = _Wire(json.dumps(NUMBERS, separators=(",", ":")).encode() + b',"other":0')
    with pytest.raises(ConnectorFailure) as refused:
        asyncio.run(HttpProfileConnector(wire, HttpPolicy(), None).execute({}, context))
    assert refused.value.code == "HTTP_PROFILE_OUTPUT"


def telegram_action():
    from firefly_weave.connectors.telegram import TelegramConnector
    from firefly_weave.contracts.connectors import ConnectorFailure

    connection = {
        "config": {"account_id": "123456", "mode": "webhook", "allowed_chat_ids": ["42"]},
        "secretRef": {"botToken": "b", "webhookSecret": "w"},
        "allowed_destinations": ("https://api.telegram.org",),
    }
    context = action("send-text", {}, connection, "weave-telegram", "123456:" + "A" * 35)
    with pytest.raises(ConnectorFailure) as refused:
        asyncio.run(TelegramConnector(_Wire(document(ok=True))).execute({"chat_id": "42", "text": "t"}, context))
    assert refused.value.code == "TELEGRAM_RESPONSE"


def stored_artifact():
    from firefly_weave.compiler.api import CompiledArtifact

    with pytest.raises(ValueError):
        CompiledArtifact(document())


def imported_artifact():
    from firefly_weave.compiler.api import import_artifact

    with pytest.raises(ValueError):
        import_artifact(document())


def admitted_artifact():
    from firefly_weave.runtime.admission import terminal_signals

    assert terminal_signals({"artifact": {"numbers": NUMBERS}}) is None


READERS = [
    webhook,
    telegram_update,
    whatsapp_update,
    http_action,
    telegram_action,
    stored_artifact,
    imported_artifact,
    admitted_artifact,
]


def peak(call):
    """The most memory a call held at once, in bytes, without what its first run imports or keeps."""
    call()
    gc.collect()
    tracemalloc.start()
    try:
        call()
        return tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()


@pytest.mark.parametrize("reader", READERS, ids=lambda reader: reader.__name__)
def test_a_reader_of_the_value_takes_little_memory_for_each_node(reader):
    # The text, the value, and nothing else that grows with the number of nodes.
    assert peak(reader) < 600_000


def test_a_broker_record_takes_little_memory_for_each_node(monkeypatch):
    assert peak(_Kafka(monkeypatch)) < 600_000
