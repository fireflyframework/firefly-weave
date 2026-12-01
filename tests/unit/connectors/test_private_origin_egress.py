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

"""HTTP connector actions, HTTP profiles and signed webhooks reach private origins only through C8."""

import asyncio
import os
import ssl
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import httpcore
import httpx
import pytest

from firefly_weave import private_origins as po
from firefly_weave.connections.secrets import ResolvedSecret
from firefly_weave.connectors.egress import EgressDenied, EgressPolicy, SecureHttpClient, _CheckedStream
from firefly_weave.connectors.http import HttpConnector, HttpPolicy
from firefly_weave.connectors.http_profiles import HttpProfileConnector
from firefly_weave.contracts.connectors import ActionContext, ConnectionRevision, ConnectorFailure, ConnectorInvocation
from firefly_weave.operations.event_delivery import delivery_egress
from firefly_weave.settings import Settings

ACME = "http://acme.acceptance.test:8080"
FIXTURE = "10.231.1.37"


def acme_policy():
    return po.PrivateOrigins(platform=po.PLATFORM).with_entries(
        [
            po.PrivateOrigin(origin=ACME, purpose=purpose, networks=("10.231.1.0/24",), credentials="bridge")
            for purpose in ("http-connector", "event-delivery")
        ]
    )


class Wire:
    """Answers each request with the next response, or raises it when it is an exception."""

    def __init__(self, *responses):
        self.responses, self.calls = list(responses), []

    async def request_bounded(self, method, url, **kwargs):
        self.calls.append((method, url, kwargs["egress_policy"]))
        answer = self.responses.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer


def v1_context(base, auth="none", seconds=10, method="GET"):
    async def credentials(slot):
        return ResolvedSecret(value="token-value")

    connection = ConnectionRevision(
        id=uuid4(),
        revision=1,
        name="acme",
        connector_version_id=uuid4(),
        connector="weave-http@1.0.0",
        connector_digest="a" * 64,
        adapter="weave-http",
        config={"baseUrl": base, "auth": auth},
        secretRef={"token": "acme-token"} if auth == "bearer" else {},
        allowed_destinations=(base,),
    )
    invocation = ConnectorInvocation(
        connection=connection,
        config={"method": method, "path": "/items", "statuses": [200], "maxRedirects": 3},
        action="read" if method in {"GET", "HEAD"} else "write",
        input_schema={"type": "object"},
        output_schema={},
        max_request_bytes=1024,
        max_response_bytes=1024,
    )
    return ActionContext("operation", datetime.now(UTC) + timedelta(seconds=seconds), credentials, invocation)


def test_an_approved_origin_is_reachable_only_inside_its_network():
    egress = HttpPolicy(origins=acme_policy()).egress("http-connector", (ACME,))
    egress.validate(ACME + "/orders/O-1/status", (FIXTURE,))
    for addresses in (("8.8.8.8",), ("10.231.2.5",), (FIXTURE, "8.8.8.8"), ("169.254.169.254",)):
        with pytest.raises(EgressDenied):
            egress.validate(ACME + "/orders/O-1/status", addresses)
    with pytest.raises(EgressDenied):
        egress.validate("http://other.acceptance.test:8080/", (FIXTURE,))


@pytest.mark.parametrize("purpose", ["http-connector", "event-delivery"])
@pytest.mark.parametrize("sends_credentials", [False, True])
def test_plain_http_to_a_public_address_keeps_working_as_today(purpose, sends_credentials):
    url, allowed, public = "http://api.example.test/x", ("http://api.example.test",), ("93.184.216.34",)
    for policy in (HttpPolicy(), HttpPolicy(("10.0.0.0/8",)), HttpPolicy(origins=acme_policy())):
        policy.egress(purpose, allowed, sends_credentials=sends_credentials).validate(url, public)
    HttpPolicy(("10.0.0.0/8",)).egress(purpose, allowed).validate(url, ("10.1.2.3",))
    with pytest.raises(EgressDenied):
        HttpPolicy().egress(purpose, allowed).validate(url, ("10.1.2.3",))
    # The connection's origin allowlist still applies to public addresses.
    with pytest.raises(EgressDenied):
        HttpPolicy().egress(purpose, ("http://other.example.test",)).validate(url, public)
    # A client that has not moved onto C8 keeps its legacy rule unchanged.
    EgressPolicy(allowed).validate(url, public)


def test_cgnat_keeps_needing_an_explicit_network():
    url, allowed = "http://tailnet.example.test/x", ("http://tailnet.example.test",)
    with pytest.raises(EgressDenied):
        HttpPolicy().egress("http-connector", allowed).validate(url, ("100.100.100.7",))
    listed = HttpPolicy(("100.64.0.0/10",)).egress("http-connector", allowed)
    listed.validate(url, ("100.100.100.7",))
    with pytest.raises(EgressDenied):
        listed.validate(url, ("100.100.100.200",))


def test_cluster_service_names_stay_refused_for_connectors_but_not_for_runners():
    origin = "http://weave-api.weave-system.svc:8000"
    policy = po.PrivateOrigins(platform=po.PLATFORM).with_entries(
        [po.PrivateOrigin(origin=origin, purpose="runner", networks=("10.231.4.0/24",), credentials="bridge")]
    )
    EgressPolicy((origin,), purpose="runner", origins=policy).validate(origin + "/api", ("10.231.4.9",))
    with pytest.raises(EgressDenied):
        EgressPolicy((origin,), purpose="http-connector", origins=policy).validate(origin + "/api", ("10.231.4.9",))


@pytest.mark.parametrize("purpose", ["http-connector", "event-delivery"])
@pytest.mark.parametrize("host", ["legacy_service", "a" * 64 + ".internal"])
def test_legacy_networks_keep_host_names_outside_the_canonical_form(purpose, host):
    # Compose-style underscores and labels over 63 characters reach what the legacy setting reached.
    base = f"http://{host}:8080"
    HttpPolicy(("10.0.0.0/8",)).egress(purpose, (base,)).validate(base + "/x", ("10.1.2.3",))
    for policy, addresses in (
        (HttpPolicy(), ("10.1.2.3",)),
        (HttpPolicy(("10.0.0.0/8",)), ("172.16.0.5",)),
        (HttpPolicy(("10.0.0.0/8",)), ("169.254.169.254",)),
        (HttpPolicy(("0.0.0.0/0",)), ("100.100.100.200",)),
    ):
        with pytest.raises(EgressDenied):
            policy.egress(purpose, (base,)).validate(base + "/x", addresses)


@pytest.mark.parametrize(
    "host",
    [
        "metadata.",
        "METADATA.Google.Internal.",
        "ｍｅｔａｄａｔａ",  # full-width "metadata"
        "api.weave-system.svc.",
        "API.weave-system.SVC.cluster.local.",
        "legacy_api.weave-system。svc",  # ideographic full stop
    ],
)
def test_refused_names_stay_refused_in_any_spelling_through_a_legacy_entry(host):
    origins = HttpPolicy(("10.0.0.0/8",)).origins
    url = f"http://{host}:8080/x"
    for purpose in ("http-connector", "event-delivery"):
        with pytest.raises(po.PrivateOriginDenied) as refused:
            origins.check(purpose, url, ("10.1.2.3",))
        assert refused.value.reason in {"metadata", "cluster-service"}
        with pytest.raises(EgressDenied):
            EgressPolicy((url,), purpose=purpose, origins=origins).validate(url, ("10.1.2.3",))


async def test_mixed_answers_for_an_approved_origin_never_open_a_connection():
    async def resolver(host, port):
        return (FIXTURE, "8.8.8.8")

    with pytest.raises(EgressDenied):
        await SecureHttpClient().request_bounded(
            "GET",
            ACME + "/orders/O-1/status",
            max_response_bytes=100,
            egress_policy=HttpPolicy(origins=acme_policy()).egress("http-connector", (ACME,)),
            resolver=resolver,
        )


async def answer_with_oversized_headers(received):
    """A server on loopback that records each request, then answers with headers over the client's 32 KiB."""

    async def handle(reader, writer):
        received.append(await reader.readuntil(b"\r\n\r\n"))
        writer.write(b"HTTP/1.1 200 OK\r\nX-Padding: " + b"a" * 40000 + b"\r\n\r\n")
        await writer.drain()
        writer.close()

    return await asyncio.start_server(handle, "127.0.0.1", 0)


async def test_the_transport_says_a_refusal_at_connect_came_before_it_wrote_the_request():
    async def outside_the_entry(host, port):
        return ("10.9.9.9",)

    with pytest.raises(EgressDenied) as refused:
        await SecureHttpClient().request_bounded(
            "POST",
            ACME + "/orders",
            max_response_bytes=100,
            egress_policy=HttpPolicy(origins=acme_policy()).egress("http-connector", (ACME,)),
            resolver=outside_the_entry,
        )
    assert refused.value.unsent is True


async def test_the_transport_says_a_refusal_after_it_wrote_the_request_may_have_reached_the_destination():
    received: list[bytes] = []
    server = await answer_with_oversized_headers(received)
    url = f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}"
    try:
        with pytest.raises(EgressDenied) as refused:
            await SecureHttpClient().request_bounded(
                "POST",
                url + "/orders",
                max_response_bytes=100,
                egress_policy=HttpPolicy(("127.0.0.0/8",)).egress("http-connector", (url,)),
            )
    finally:
        server.close()
        await server.wait_closed()
    assert refused.value.unsent is False
    assert len(received) == 1 and received[0].startswith(b"POST /orders HTTP/1.1")


class ConnectedPeer(httpcore.AsyncNetworkStream):
    """A connected stream that records what is written to it and reports ``address`` as its peer."""

    def __init__(self, address: str) -> None:
        self.address, self.writes = address, []

    def get_extra_info(self, info):
        return (self.address, 8443) if info == "server_addr" else None

    async def start_tls(self, ssl_context, server_hostname=None, timeout=None):
        return self

    async def write(self, buffer, timeout=None):
        self.writes.append(buffer)


@pytest.mark.parametrize(
    "accepted, refused, unsent",
    [
        pytest.param(
            0,
            lambda stream: stream.start_tls(ssl.create_default_context(), "127.0.0.1"),
            True,
            id="after-the-tls-handshake",
        ),
        pytest.param(0, lambda stream: stream.write(b"POST /orders HTTP/1.1\r\n"), True, id="at-the-first-write"),
        pytest.param(1, lambda stream: stream.write(b'{"orderId": "O-1"}'), False, id="at-the-second-write"),
    ],
)
async def test_the_checked_stream_reads_a_refusal_as_unsent_only_before_it_wrote_any_of_the_request(
    accepted, refused, unsent
):
    url = "https://127.0.0.1:8443"
    peer = ConnectedPeer("127.0.0.1")
    stream = _CheckedStream(peer, EgressPolicy((url,), ("127.0.0.0/8",)), url, "127.0.0.1")
    for _ in range(accepted):
        await stream.write(b"POST /orders HTTP/1.1\r\n")
    peer.address = "169.254.169.254"  # the peer is no longer the address the connection was pinned to
    with pytest.raises(EgressDenied) as denied:
        await refused(stream)
    assert (denied.value.unsent, len(peer.writes)) == (unsent, accepted)


async def test_a_write_the_policy_refuses_when_it_connects_did_not_start():
    async def outside_the_entry(host, port):
        return ("10.9.9.9",)

    class Client(SecureHttpClient):
        async def request_bounded(self, method, url, **kwargs):
            return await super().request_bounded(method, url, resolver=outside_the_entry, **kwargs)

    with pytest.raises(ConnectorFailure) as failure:
        await HttpConnector(Client(), HttpPolicy(origins=acme_policy())).execute({}, v1_context(ACME, method="POST"))
    assert (failure.value.code, failure.value.outcome) == ("HTTP_DESTINATION", "not_started")


@pytest.mark.parametrize(
    "method, answers",
    [
        pytest.param(
            "GET",
            lambda: (httpx.Response(302, headers={"location": ACME + "/items?page=2"}), EgressDenied(unsent=True)),
            id="redirect-refused-at-connect-after-the-first-request-was-answered",
        ),
        pytest.param("POST", lambda: (EgressDenied(unsent=False),), id="refused-after-the-request-was-written"),
    ],
)
async def test_a_refusal_after_a_request_of_the_attempt_may_have_reached_the_destination_reads_unknown(method, answers):
    wire = Wire(*answers())
    with pytest.raises(ConnectorFailure) as failure:
        await HttpConnector(wire, HttpPolicy()).execute({}, v1_context(ACME, method=method))
    assert (failure.value.code, failure.value.outcome) == ("HTTP_DESTINATION", "unknown")
    assert wire.responses == []


async def test_a_destination_name_that_does_not_resolve_fails_a_connector_as_unavailable_before_it_started():
    # The pinned transport resolves the name itself; a lookup that fails is a connection that was never made.
    import socket

    async def unresolvable(host, port):
        raise socket.gaierror(socket.EAI_NONAME, "nodename nor servname provided, or not known")

    class Client(SecureHttpClient):
        async def request_bounded(self, method, url, **kwargs):
            return await super().request_bounded(method, url, resolver=unresolvable, **kwargs)

    with pytest.raises(ConnectorFailure) as failure:
        await HttpConnector(Client(), HttpPolicy(origins=acme_policy())).execute({}, v1_context(ACME))
    assert (failure.value.code, failure.value.outcome) == ("UNAVAILABLE", "not_started")


@pytest.mark.parametrize(
    "deadline, connect, failure",
    [
        # The connector gives the client its whole remaining deadline, so its own deadline, set first, ends first.
        pytest.param(0.3, None, ("TIMEOUT", "unknown"), id="connect-timeout-as-long-as-the-deadline"),
        # A client whose connect timeout ends first reports a connection that was never made.
        pytest.param(5, 0.05, ("UNAVAILABLE", "not_started"), id="connect-timeout-shorter-than-the-deadline"),
    ],
)
async def test_how_a_connector_reports_a_connection_that_never_opens_depends_on_which_deadline_ends_first(
    deadline, connect, failure
):
    async def hanging(host, port):
        await asyncio.Event().wait()

    class Client(SecureHttpClient):
        async def request_bounded(self, method, url, **kwargs):
            if connect is not None:
                kwargs["timeout"] = httpx.Timeout(kwargs["timeout"], connect=connect)
            return await super().request_bounded(method, url, resolver=hanging, **kwargs)

    with pytest.raises(ConnectorFailure) as raised:
        await HttpConnector(Client(), HttpPolicy(origins=acme_policy())).execute({}, v1_context(ACME, seconds=deadline))
    assert (raised.value.code, raised.value.outcome) == failure


async def test_an_approved_development_origin_never_follows_redirects():
    wire = Wire(httpx.Response(302, headers={"location": ACME + "/items?page=2"}), httpx.Response(200, json={}))
    with pytest.raises(ConnectorFailure) as failure:
        await HttpConnector(wire, HttpPolicy(origins=acme_policy())).execute({}, v1_context(ACME))
    assert failure.value.code == "HTTP_REDIRECT" and len(wire.calls) == 1
    egress = wire.calls[0][2]
    assert egress.purpose == "http-connector" and egress.sends_credentials is False


async def test_legacy_private_networks_keep_same_origin_read_redirects():
    base = "http://api.internal.test"
    wire = Wire(
        httpx.Response(302, headers={"location": base + "/items?page=2"}), httpx.Response(200, json={"ok": True})
    )
    result = await HttpConnector(wire, HttpPolicy(("10.0.0.0/8",))).execute({}, v1_context(base))
    assert result == {"status": 200, "body": {"ok": True}} and len(wire.calls) == 2


async def test_bearer_requests_declare_their_credentials_to_the_policy():
    wire = Wire(httpx.Response(200, json={}))
    await HttpConnector(wire, HttpPolicy(origins=acme_policy())).execute({}, v1_context(ACME, auth="bearer"))
    assert wire.calls[0][2].sends_credentials is True


async def test_profile_requests_use_the_http_connector_purpose_and_declare_api_keys():
    async def credentials(slot):
        return ResolvedSecret(value="key-value")

    async def authorize():
        return None

    connection = ConnectionRevision(
        id=uuid4(),
        revision=1,
        name="acme",
        connector_version_id=uuid4(),
        connector="weave-http@2.0.0",
        connector_digest="a" * 64,
        adapter="weave-http-v2",
        config={"baseUrl": ACME, "auth": {"kind": "api-key", "header": "X-Api-Key"}},
        secretRef={"api_key": "acme-api-key"},
        allowed_destinations=(ACME,),
    )
    config = {
        "profileVersion": "2.0.0",
        "method": "GET",
        "path": "/orders/{id}/status",
        "sideEffect": "read_only",
        "statuses": [200],
        "parameters": [{"name": "id", "location": "path", "type": "string", "required": True}],
    }
    invocation = ConnectorInvocation(
        connection, config, "read", {"type": "object"}, {"type": "object"}, 1048576, 1048576
    )
    context = ActionContext("op", datetime.now(UTC) + timedelta(seconds=10), credentials, invocation, authorize)
    wire = Wire(httpx.Response(200, json={"orderId": "O-1", "status": "shipped"}))
    result = await HttpProfileConnector(wire, HttpPolicy(origins=acme_policy()), None).execute(
        {"path": {"id": "O-1"}}, context
    )
    assert result == {"status": 200, "body": {"orderId": "O-1", "status": "shipped"}}
    _, url, egress = wire.calls[0]
    assert url == ACME + "/orders/O-1/status"
    assert egress.purpose == "http-connector" and egress.sends_credentials is True


def test_signed_webhooks_use_the_event_delivery_purpose():
    policy = HttpPolicy(origins=acme_policy())
    plain = delivery_egress(policy, (ACME,), "none")
    assert (plain.purpose, plain.sends_credentials) == ("event-delivery", False)
    assert delivery_egress(policy, (ACME,), "bearer").sends_credentials is True
    plain.validate(ACME + "/sink/alerts", (FIXTURE,))


@pytest.fixture
def clean_environment(monkeypatch):
    for key in [key for key in os.environ if key.startswith("WEAVE_")]:
        monkeypatch.delenv(key)
    monkeypatch.setenv("WEAVE_DATABASE_URL", "postgresql+asyncpg://weave:pw@localhost:5432/weave")
    return monkeypatch


def test_server_settings_load_the_private_origin_file(tmp_path, clean_environment):
    path = tmp_path / "private-origins.json"
    path.write_bytes(po.render(acme_policy()))
    path.chmod(0o444)
    clean_environment.setenv("WEAVE_PRIVATE_ORIGINS_FILE", str(path))
    settings = Settings.from_env()
    assert [(entry.origin, entry.purpose) for entry in settings.private_origins.entries] == [
        (ACME, "event-delivery"),
        (ACME, "http-connector"),
    ]


def test_server_settings_refuse_an_unusable_private_origin_file(tmp_path, clean_environment):
    path = tmp_path / "private-origins.json"
    path.write_text('{"format": "weave/private-origins-v1"}')
    clean_environment.setenv("WEAVE_PRIVATE_ORIGINS_FILE", str(path))
    with pytest.raises(ValueError, match="private-origin"):
        Settings.from_env()


def test_the_server_installs_its_policy_for_connection_checks():
    from firefly_weave.app import make_app

    settings = Settings(database_url="postgresql+asyncpg://user@localhost:1234/db", private_origins=acme_policy())
    with po.installed(po.PrivateOrigins.empty()):
        make_app(settings)
        assert po.active() is settings.private_origins
