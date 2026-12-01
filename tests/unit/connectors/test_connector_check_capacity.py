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

"""A connector whose payload check finds no free slot ends its call cleanly.

Before anything is sent, the attempt fails as a transient failure that did not start, so it can be tried again. After
the answer arrived, the connector checks the answer again and never sends the request a second time. Each test runs the
real connector on a real reservation of one slot; only the destination is recorded.
"""

import asyncio
import contextlib
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

import httpx
import pytest

from firefly_weave.connectors.http import HttpConnector, HttpPolicy
from firefly_weave.connectors.http_profiles import HttpProfileConnector
from firefly_weave.connectors.kafka import KafkaConnector
from firefly_weave.connectors.postgresql import PostgresConnector, PostgresPolicy
from firefly_weave.connectors.telegram import TelegramConnector
from firefly_weave.connectors.whatsapp import WhatsAppConnector
from firefly_weave.contracts.connectors import (
    ActionContext,
    ConnectionRevision,
    ConnectorFailure,
    ConnectorInvocation,
    ResolvedSecret,
)
from firefly_weave.definitions.models import CatalogError
from firefly_weave.operations.execution import ReservedSlots

ORIGIN = "http://api.example.test"
TELEGRAM_TOKEN = "123456:synthetic_fixture_only"


class Destination:
    """Where a connector's request goes: it counts the requests and answers each one.

    ``busy`` runs while a request is out, to let another call take the reservation's slot meanwhile.
    """

    def __init__(self, response: httpx.Response, busy: Callable[[], None] | None) -> None:
        self.response, self.busy, self.requests = response, busy, 0

    async def request_bounded(self, method: str, url: str, **_: Any) -> httpx.Response:
        self.requests += 1
        if self.busy is not None:
            self.busy()
        return self.response


class Broker:
    """The Kafka clients of one call: they count what is published and acknowledge it at offset 7."""

    def __init__(self) -> None:
        self.policy, self.requests = BrokerSettings(), 0

    async def acquire(self, revision: ConnectionRevision, **_: Any) -> "Broker":
        return self

    async def start_producer(self, revision: ConnectionRevision, password: str | None) -> None:
        return None

    async def publish(self, topic: str, value: bytes, event: str) -> tuple[str, int, int]:
        self.requests += 1
        return topic, 0, 7

    async def release(self, owner: "Broker") -> None:
        return None


@dataclass
class BrokerSettings:
    cleanup_seconds: float = 1.0


class Database(PostgresConnector):
    """The PostgreSQL connector against a database that counts connection attempts and refuses each one."""

    def __init__(self) -> None:
        super().__init__(PostgresPolicy())
        self.requests = 0

    async def _connect(self, revision: Any, password: str) -> Any:
        self.requests += 1
        raise ConnectionRefusedError("the test database accepts no connections")


@dataclass
class Call:
    """One connector call: how to run it, where its requests go, and what it ends with when it gets a slot."""

    run: Callable[[], Awaitable[Any]]
    destination: Destination | Broker | Database
    ends: Any


def revision(connector: str, adapter: str, config: dict[str, Any], secrets: dict[str, str], *origins: str):
    return ConnectionRevision(
        id=uuid4(),
        revision=1,
        name="orders",
        connector_version_id=uuid4(),
        connector=connector,
        connector_digest="a" * 64,
        adapter=adapter,
        config=config,
        secretRef=secrets,
        allowed_destinations=origins,
    )


def action(
    connection: ConnectionRevision, config: dict[str, Any], name: str, output: dict[str, Any], seconds: float = 10
) -> ActionContext:
    async def credentials(slot: str) -> ResolvedSecret:
        return ResolvedSecret(value=TELEGRAM_TOKEN if slot == "botToken" else "token-value")

    async def authorize() -> None:
        return None

    invocation = ConnectorInvocation(connection, config, name, {"type": "object"}, output, 1048576, 65536)
    deadline = datetime.now(UTC) + timedelta(seconds=seconds)
    return ActionContext("operation", deadline, credentials, invocation, authorize)


def http_v1(busy: Callable[[], None] | None, seconds: float = 10) -> Call:
    destination = Destination(httpx.Response(200, json={"orderId": "O-1"}), busy)
    connection = revision("weave-http@1.0.0", "weave-http", {"baseUrl": ORIGIN, "auth": "none"}, {}, ORIGIN)
    config = {"method": "GET", "path": "/items", "statuses": [200], "maxRedirects": 0}
    context = action(connection, config, "read", {"type": "object"}, seconds)
    connector = HttpConnector(destination, HttpPolicy())
    return Call(lambda: connector.execute({}, context), destination, {"status": 200, "body": {"orderId": "O-1"}})


def http_profile(busy: Callable[[], None] | None) -> Call:
    destination = Destination(httpx.Response(200, json={"orderId": "O-1"}), busy)
    auth = {"kind": "api-key", "header": "X-Key"}
    connection = revision(
        "weave-http@2.0.0", "weave-http-v2", {"baseUrl": ORIGIN, "auth": auth}, {"api_key": "orders-key"}, ORIGIN
    )
    config = {
        "profileVersion": "2.0.0",
        "method": "GET",
        "path": "/items",
        "sideEffect": "read_only",
        "statuses": [200],
        "parameters": [],
    }
    context = action(connection, config, "read", {"type": "object"})
    connector = HttpProfileConnector(destination, HttpPolicy(), None)  # type: ignore[arg-type]
    return Call(lambda: connector.execute({}, context), destination, {"status": 200, "body": {"orderId": "O-1"}})


def telegram(busy: Callable[[], None] | None) -> Call:
    accepted = {"ok": True, "result": {"message_id": 91, "chat": {"id": -987}, "from": {"id": 123456, "is_bot": True}}}
    destination = Destination(httpx.Response(200, json=accepted), busy)
    config = {"account_id": "123456", "mode": "webhook", "allowed_chat_ids": ["-987"]}
    secrets = {"botToken": "bot-token", "webhookSecret": "webhook-secret"}
    connection = revision("weave-telegram@1.0.0", "weave-telegram", config, secrets, "https://api.telegram.org")
    context = action(connection, {}, "send-text", {})
    connector = TelegramConnector(destination)
    sent = {"bot_id": "123456", "chat_id": "-987", "message_id": "91", "acceptance": "accepted"}
    return Call(lambda: connector.execute({"chat_id": "-987", "text": "hello"}, context), destination, sent)


def whatsapp(busy: Callable[[], None] | None) -> Call:
    accepted = {"messaging_product": "whatsapp", "messages": [{"id": "wamid.accepted"}]}
    destination = Destination(httpx.Response(200, json=accepted), busy)
    config = {
        "app_id": "100",
        "account_id": "200",
        "phone_number_id": "300",
        "business_phone_number": "15550000000",
        "graph_version": "v26.0",
        "recipient_allowlist": ["15550000001"],
        "approved_templates": [],
    }
    secrets = {"accessToken": "access", "appSecret": "app", "verifyToken": "verify"}
    connection = revision("whatsapp", "weave-whatsapp", config, secrets, "https://graph.facebook.com")
    context = action(connection, {}, "send-text", {})
    connector = WhatsAppConnector(destination)
    sent = {"message_id": "wamid.accepted", "acceptance": "accepted"}
    return Call(lambda: connector.execute({"recipient": "15550000001", "text": "hello"}, context), destination, sent)


def kafka(busy: Callable[[], None] | None) -> Call:
    broker = Broker()
    config = {
        "driver": "kafka",
        "cluster_id": "owned",
        "topics": ["orders"],
        "bootstrap": ["kafka://127.0.0.1:9092"],
        "security_protocol": "PLAINTEXT",
    }
    connection = revision("weave-kafka@1.0.0", "weave-kafka", config, {}, "kafka://127.0.0.1:9092")
    context = action(connection, {"topic": "orders"}, "publish", {})
    connector = KafkaConnector(broker)  # type: ignore[arg-type]

    async def run() -> Any:
        published = await connector.execute({"orderId": "O-1"}, context)
        return {key: published[key] for key in ("topic", "partition", "offset")}

    return Call(run, broker, {"topic": "orders", "partition": 0, "offset": 7})


def postgresql(busy: Callable[[], None] | None) -> Call:
    database = Database()
    config = {
        "dialect": "postgresql",
        "host": "127.0.0.1",
        "port": 5432,
        "database": "shop",
        "user": "reader",
        "role": "read",
        "tls": "disable",
    }
    connection = revision(
        "weave-postgresql@1.0.0", "weave-postgresql", config, {"password": "db-password"}, "postgresql://127.0.0.1:5432"
    )
    statement = {
        "statement": "SELECT customer_id, status FROM business.customers WHERE customer_id = :customerId",
        "parameters": {"customerId": {"type": "string"}},
    }
    context = action(connection, statement, "read", {})
    # The test database refuses the connection, so a call that got past its checks ends there, having started nothing.
    return Call(
        lambda: database.execute({"parameters": {"customerId": "C-1"}}, context),
        database,
        ("SQL_FAILED", "not_started"),
    )


BEFORE_SENDING = {
    "weave-http@1": http_v1,
    "weave-http@2": http_profile,
    "kafka": kafka,
    "postgresql": postgresql,
    "telegram": telegram,
    "whatsapp": whatsapp,
}
AFTER_THE_ANSWER = {name: BEFORE_SENDING[name] for name in ("weave-http@1", "weave-http@2", "telegram", "whatsapp")}


class Reservation(ReservedSlots):
    """One slot. Another call can take it while a request is out; that call ends once a check here was refused."""

    def __init__(self) -> None:
        super().__init__(1)
        self.refused = 0
        self.taken = False

    def take(self) -> None:
        assert self.slots.acquire(blocking=False)
        self.taken = True

    async def lease(self, owner: Any, wait: float) -> Any:
        try:
            return await super().lease(owner, wait)
        except CatalogError:
            self.refused += 1
            if self.taken:
                self.taken = False
                self.slots.release()
            raise


async def ending(call: Call) -> Any:
    """What the call returned, or the code and outcome it failed with."""
    try:
        return await call.run()
    except ConnectorFailure as failure:
        return failure.code, failure.outcome


@pytest.mark.parametrize("name", BEFORE_SENDING)
async def test_a_full_reservation_fails_the_input_check_as_transient_before_anything_is_sent(name):
    full, call = ReservedSlots(1), BEFORE_SENDING[name](None)
    assert full.slots.acquire(blocking=False)  # every slot busy, as under load
    try:
        async with full.execution():
            assert await ending(call) == ("TRANSIENT", "not_started")
    finally:
        full.slots.release()
    assert call.destination.requests == 0
    # The control: with its slot free, the same call passes its input check and reaches its destination.
    free, control = ReservedSlots(1), BEFORE_SENDING[name](None)
    async with free.execution():
        assert await ending(control) == control.ends
    assert control.destination.requests == 1


@pytest.mark.parametrize("name", AFTER_THE_ANSWER)
async def test_a_refused_output_check_runs_again_without_sending_the_request_again(name):
    busy = Reservation()
    call = AFTER_THE_ANSWER[name](busy.take)
    async with busy.execution():
        assert await call.run() == call.ends
    assert (call.destination.requests, busy.refused) == (1, 1)
    # The control: with its slot free all along, the same call ends the same way, and nothing was refused.
    free = Reservation()
    control = AFTER_THE_ANSWER[name](None)
    async with free.execution():
        assert await control.run() == call.ends
    assert (control.destination.requests, free.refused) == (1, 0)


async def test_an_answer_whose_check_never_gets_a_slot_ends_the_attempt_at_its_deadline_without_sending_again():
    reservation = ReservedSlots(1)

    def take() -> None:
        assert reservation.slots.acquire(blocking=False)  # held by another call until the test ends

    call = http_v1(take, seconds=0.5)
    try:
        async with reservation.execution():
            assert await ending(call) == ("TIMEOUT", "unknown")
    finally:
        reservation.slots.release()
    assert call.destination.requests == 1


class HiddenCancellation(ReservedSlots):
    """One slot, which another call takes while the request is out.

    The answer's check then waits for the slot until the attempt's deadline cancels it, and the wait ends in the
    reservation's refusal instead of the cancellation, as an error that replaces a CancelledError does. A check run
    again after that fails the test instead of waiting for a cancellation that never comes again.
    """

    def __init__(self) -> None:
        super().__init__(1)
        self.taken, self.waits = False, 0

    def take(self) -> None:
        assert self.slots.acquire(blocking=False)
        self.taken = True

    async def lease(self, owner: Any, wait: float) -> Any:
        if self.taken:
            self.waits += 1
            if self.waits > 1:
                raise AssertionError("the answer was checked again after the deadline cancelled its check")
            with contextlib.suppress(asyncio.CancelledError):
                await asyncio.Event().wait()
        return await super().lease(owner, wait)


async def test_an_answer_check_whose_cancellation_was_hidden_ends_the_attempt_at_its_deadline():
    reservation = HiddenCancellation()
    call = http_v1(reservation.take, seconds=0.5)
    try:
        async with reservation.execution():
            assert await ending(call) == ("TIMEOUT", "unknown")
    finally:
        reservation.slots.release()
    assert (call.destination.requests, reservation.waits) == (1, 1)
