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

"""What a webhook checks, and in which order: the signature, the route's limit, then the body."""

import hashlib
import hmac
import time
from contextlib import asynccontextmanager
from types import SimpleNamespace
from uuid import uuid4

import pytest

from firefly_weave.connections.secrets import EnvironmentSecretProvider, ScopedSecrets, SecretGrant
from firefly_weave.contracts.access import Scope
from firefly_weave.definitions.models import CatalogError
from firefly_weave.triggers import webhooks
from firefly_weave.triggers.service import WebhookService

SCOPE = Scope(tenant_id=uuid4(), project_id=uuid4(), environment_id=uuid4())
SECRET = "WEAVE_CONNECTION_SECRET_WEBHOOK"
BODY = b'{"eventId":"event-1","payload":3}'


def signed(body, *, key=b"key", stamp=None):
    stamp = stamp or str(int(time.time()))
    signature = hmac.new(key, stamp.encode() + b"." + body, hashlib.sha256).hexdigest()
    return {"X-Weave-Timestamp": stamp, "X-Weave-Signature": signature}


class Reached(Exception):
    """A request that passed every check of the route goes on to its project."""


@pytest.fixture
def parsed(monkeypatch):
    """The bodies the parser was given."""
    bodies = []
    parse = webhooks.parse_value

    def spy(body, **options):
        bodies.append(body)
        return parse(body, **options)

    monkeypatch.setattr(webhooks, "parse_value", spy)
    return bodies


@pytest.fixture
def receive(monkeypatch):
    """Deliver a body to a route whose row is stored; the project it opens next is not."""
    monkeypatch.setenv(SECRET, "key")

    async def deliver(body, headers, *, limit=1_048_576):
        row = {
            "id": uuid4(),
            "tenant_id": SCOPE.tenant_id,
            "project_id": SCOPE.project_id,
            "environment_id": SCOPE.environment_id,
            "secret_ref": "webhook",
            "tolerance_seconds": 300,
            "max_body_bytes": limit,
        }
        rows = SimpleNamespace(mappings=lambda: SimpleNamespace(first=lambda: row))

        async def execute(statement, values):
            return rows

        @asynccontextmanager
        async def sessions():
            yield SimpleNamespace(execute=execute)

        def transaction(scope, supplied):
            raise Reached

        runtime = SimpleNamespace(definitions=SimpleNamespace(transaction=transaction))
        secrets = ScopedSecrets({"env": EnvironmentSecretProvider()}, (SecretGrant(SCOPE, "webhook", "env", SECRET),))
        await WebhookService(runtime, None, None, secrets, sessions).receive(row["id"], body, headers)

    return deliver


@pytest.mark.parametrize(
    "headers",
    [
        {},
        signed(BODY, key=b"other"),
        signed(BODY + b" "),
        signed(BODY, stamp="1000"),
        {**signed(BODY), "X-Weave-Signature": "0" * 64},
    ],
    ids=["none", "another key", "another body", "old", "another signature"],
)
async def test_a_body_without_its_signature_is_never_parsed(receive, parsed, headers):
    for limit in (1_048_576, 10):
        with pytest.raises(CatalogError) as refused:
            await receive(BODY, headers, limit=limit)
        assert (refused.value.status, refused.value.code) == (401, "WV-WEBHOOK-AUTH")
    assert parsed == []


async def test_a_signed_body_over_the_limit_of_its_route_is_never_parsed(receive, parsed):
    for body in (BODY, b"[" * len(BODY)):
        with pytest.raises(CatalogError) as refused:
            await receive(body, signed(body), limit=len(BODY) - 1)
        assert (refused.value.status, refused.value.code) == (413, "WV-WEBHOOK-SIZE")
    assert parsed == []


async def test_a_signed_body_within_the_limit_of_its_route_is_parsed_once(receive, parsed):
    with pytest.raises(Reached):
        await receive(BODY, signed(BODY), limit=len(BODY))
    assert parsed == [BODY]
    with pytest.raises(CatalogError) as refused:
        await receive(b"[]", signed(b"[]"))
    assert (refused.value.status, refused.value.code) == (401, "WV-WEBHOOK-AUTH")


@pytest.mark.parametrize("blank", ["", " ", "\n", "\t \r\n"])
async def test_a_blank_secret_authenticates_nothing(receive, parsed, monkeypatch, blank):
    monkeypatch.setenv(SECRET, blank)
    with pytest.raises(CatalogError) as refused:
        await receive(BODY, signed(BODY, key=blank.encode()))
    assert (refused.value.status, refused.value.code) == (401, "WV-WEBHOOK-AUTH")
    headers = {name.lower(): value for name, value in signed(BODY, key=blank.encode()).items()}
    with pytest.raises(CatalogError) as refused:
        webhooks.authenticate(blank.encode(), BODY, headers, tolerance=300)
    assert (refused.value.status, refused.value.code) == (401, "WV-WEBHOOK-AUTH")
    assert parsed == []


@pytest.mark.parametrize(
    "key,signing_key",
    [(b"\x00", b""), (b"\x00" * 64, b""), (b"\x00 \n", b"\x00 \n")],
    ids=["NUL signed with no key", "64 NUL signed with no key", "NUL and white space"],
)
def test_a_key_of_nul_bytes_and_white_space_authenticates_nothing(parsed, key, signing_key):
    headers = {name.lower(): value for name, value in signed(BODY, key=signing_key).items()}
    with pytest.raises(CatalogError) as refused:
        webhooks.authenticate(key, BODY, headers, tolerance=300)
    assert (refused.value.status, refused.value.code) == (401, "WV-WEBHOOK-AUTH")
    assert parsed == []
