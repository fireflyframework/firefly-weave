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

"""An HTTP connector checks its input and the answer it got in a worker thread, with the same outcome."""

import threading
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

import httpx
import pytest

from firefly_weave.connections.secrets import ResolvedSecret
from firefly_weave.connectors import http, http_profiles
from firefly_weave.contracts.connectors import (
    ActionContext,
    ConnectionRevision,
    ConnectorFailure,
    ConnectorInvocation,
)

ORIGIN = "http://api.example.test"


class Wire:
    def __init__(self, body: Any) -> None:
        self.body = body

    async def request_bounded(self, method: str, url: str, **_: Any) -> httpx.Response:
        return httpx.Response(200, json=self.body)


def context(connector: str, adapter: str, config: dict[str, Any], output_schema: dict[str, Any]) -> ActionContext:
    async def credentials(slot: str) -> ResolvedSecret:
        return ResolvedSecret(value="token-value")

    connection = ConnectionRevision(
        id=uuid4(),
        revision=1,
        name="orders",
        connector_version_id=uuid4(),
        connector=connector,
        connector_digest="a" * 64,
        adapter=adapter,
        config={
            "baseUrl": ORIGIN,
            "auth": "none" if adapter == "weave-http" else {"kind": "api-key", "header": "X-Key"},
        },
        secretRef={} if adapter == "weave-http" else {"api_key": "orders-key"},
        allowed_destinations=(ORIGIN,),
    )
    invocation = ConnectorInvocation(connection, config, "read", {"type": "object"}, output_schema, 1024, 1024)

    async def authorize() -> None:
        return None

    return ActionContext("operation", datetime.now(UTC) + timedelta(seconds=10), credentials, invocation, authorize)


async def plain(output_schema: dict[str, Any], body: Any) -> Any:
    config = {"method": "GET", "path": "/items", "statuses": [200], "maxRedirects": 0}
    connector = http.HttpConnector(Wire(body), http.HttpPolicy())
    return await connector.execute({}, context("weave-http@1.0.0", "weave-http", config, output_schema))


async def profile(output_schema: dict[str, Any], body: Any) -> Any:
    config = {
        "profileVersion": "2.0.0",
        "method": "GET",
        "path": "/items",
        "sideEffect": "read_only",
        "statuses": [200],
        "parameters": [],
    }
    connector = http_profiles.HttpProfileConnector(Wire(body), http.HttpPolicy(), None)
    return await connector.execute({}, context("weave-http@2.0.0", "weave-http-v2", config, output_schema))


CONNECTORS = {"weave-http@1": (http, plain), "weave-http@2": (http_profiles, profile)}


@pytest.fixture
def checked(monkeypatch) -> dict[str, list[str]]:
    """The threads each connector module checks payloads in."""
    threads: dict[str, list[str]] = {}
    for name, (module, _) in CONNECTORS.items():
        real = module.validate_payload

        def check(*args: Any, real: Any = real, name: str = name, **options: Any) -> Any:
            threads.setdefault(name, []).append(threading.current_thread().name)
            return real(*args, **options)

        monkeypatch.setattr(module, "validate_payload", check)
    return threads


@pytest.mark.parametrize("name", CONNECTORS)
async def test_the_input_and_the_answer_are_checked_in_a_worker_thread(checked, name):
    _, execute = CONNECTORS[name]
    result = await execute({"type": "object"}, {"orderId": "O-1"})
    assert result == {"status": 200, "body": {"orderId": "O-1"}}
    assert checked[name] == ["weave-pure", "weave-pure"]


@pytest.mark.parametrize("name", CONNECTORS)
async def test_an_answer_that_breaks_the_output_schema_fails_as_before(checked, name):
    _, execute = CONNECTORS[name]
    schema = {"type": "string"} if name == "weave-http@1" else {"type": "object", "required": ["missing"]}
    with pytest.raises(ConnectorFailure) as failure:
        await execute(schema, {"orderId": "O-1"})
    assert failure.value.code == ("HTTP_OUTPUT" if name == "weave-http@1" else "HTTP_PROFILE_OUTPUT")
    assert checked[name] == ["weave-pure", "weave-pure"]
