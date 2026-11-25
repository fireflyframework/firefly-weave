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

"""A run's input, a signal's payload and a webhook's payload are checked in a worker thread, in their old place."""

import asyncio
import hashlib
import hmac
import json
import threading
import time
from collections.abc import Awaitable, Callable
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest

from firefly_weave.access.audit import AuditContext
from firefly_weave.access.authorization import AccessDenied
from firefly_weave.access.oidc import AuthenticationFailed
from firefly_weave.compiler.api import compile_source
from firefly_weave.compiler.catalog import CatalogSnapshot
from firefly_weave.contracts.access import Scope
from firefly_weave.contracts.runtime import StartRunRequest
from firefly_weave.definitions.models import CatalogError
from firefly_weave.operations.execution import WORK_SLOTS, request_execution
from firefly_weave.runtime import service as runs
from firefly_weave.runtime import signals
from firefly_weave.triggers import service as webhooks
from firefly_weave.triggers.models import Trigger

SCOPE = Scope(tenant_id=uuid4(), project_id=uuid4(), environment_id=uuid4())
ACTOR = SimpleNamespace(id=uuid4())
SECRET = "webhook-canary"


class Accepted(Exception):
    """The payload passed its check: the first call that only an accepted one makes."""


def artifact() -> dict[str, Any]:
    document = {
        "apiVersion": "weave/v1alpha1",
        "kind": "Workflow",
        "metadata": {"name": "orders", "version": "1.0.0"},
        "spec": {
            "inputSchema": {"type": "integer"},
            "outputSchema": {},
            "steps": [
                {
                    "kind": "signal",
                    "id": "wait",
                    "name": "approved",
                    "timeoutSeconds": 30,
                    "payloadSchema": {"type": "integer"},
                }
            ],
            "output": {"ref": "/steps/wait/output"},
        },
    }
    result = compile_source(document, format="object", catalog=CatalogSnapshot.empty())
    assert result.artifact is not None, result.to_bytes()
    return json.loads(result.artifact.to_bytes())


@pytest.fixture
def calls() -> list[str]:
    """The calls that the path under test makes, in order."""
    return []


@pytest.fixture
def services() -> dict[str, Any]:
    """The services around the checks, for a test that changes what one of them answers."""
    return {}


@pytest.fixture
def platform(monkeypatch, calls, services):
    """The services around the checks, without a database: each records its name, and what follows is stopped."""

    def note(name: str, result: Any = None) -> Callable[..., Any]:
        def call(*_: Any, **__: Any) -> Any:
            calls.append(name)
            if isinstance(result, Exception):
                raise result
            return result

        return call

    def later(name: str, result: Any = None) -> Callable[..., Awaitable[Any]]:
        call = note(name, result)

        async def answer(*args: Any, **kwargs: Any) -> Any:
            return call(*args, **kwargs)

        return answer

    @asynccontextmanager
    async def transaction(*_: Any, **__: Any):
        yield SimpleNamespace(scope=SCOPE, session=SimpleNamespace(info={}))

    required: list[tuple[Any, str]] = []
    loaded: list[Any] = []

    def require(principal: Any, scope: Any, capability: str, context: Any) -> None:
        calls.append("authorize")
        required.append((principal, capability))

    async def load_principal(*_: Any, **__: Any) -> Any:
        # Each read answers a principal of its own, so a check that uses an earlier one shows.
        calls.append("principal")
        loaded.append(SimpleNamespace(id=ACTOR.id))
        return loaded[-1]

    pins: dict[str, Any] = {}
    definitions = SimpleNamespace(
        require=require,
        transaction=transaction,
        outbox=None,
        registry=SimpleNamespace(require_operational=note("operational")),
        runtime_snapshot=later("snapshot", (SimpleNamespace(request=None, connector_execution_pins=pins), artifact())),
        execution_readiness=later("readiness", pins),
    )
    access = SimpleNamespace(load_principal=load_principal)
    services.update(
        required=required, loaded=loaded, access=access, definitions=definitions, registry=definitions.registry
    )
    runtime = runs.RuntimeService(definitions)  # type: ignore[arg-type]

    class Replay:
        def __init__(self, *_: Any) -> None: ...

        replay = staticmethod(later("idempotency"))

    class Runs:
        def __init__(self, *_: Any) -> None: ...

        now = staticmethod(later("accepted", Accepted()))

    class Signals:
        def __init__(self, *_: Any) -> None: ...

        run = staticmethod(later("run", {"state": {"status": "waiting"}, "artifact": artifact()}))
        rows = staticmethod(later("receipt", []))
        require_work = staticmethod(later("work"))

    monkeypatch.setattr(runs, "Idempotency", Replay)
    monkeypatch.setattr(runs, "RuntimeRepository", Runs)
    monkeypatch.setattr(signals, "RuntimeRepository", Signals)
    monkeypatch.setattr(signals, "view_of", lambda row: None)
    monkeypatch.setattr("firefly_weave.files.authority.admit_files", later("accepted", Accepted()))
    trigger = Trigger(
        id=uuid4(),
        principal_id=ACTOR.id,
        name="start",
        kind="run",
        activation_id=uuid4(),
        secret_ref="webhook",
        payload_schema={"type": "integer"},
    )
    route = {
        "tenant_id": SCOPE.tenant_id,
        "project_id": SCOPE.project_id,
        "environment_id": SCOPE.environment_id,
        "secret_ref": "webhook",
        "tolerance_seconds": 300,
        "max_body_bytes": 1_048_576,
        "disabled": False,
    }

    class Session:
        async def execute(self, *_: Any) -> Any:
            return SimpleNamespace(mappings=lambda: SimpleNamespace(first=lambda: route))

    @asynccontextmanager
    async def sessions():
        yield Session()

    class Routes:
        def __init__(self, *_: Any) -> None: ...

        async def rows(self, statement: str, **_: Any) -> Any:
            if "trigger_receipts" in statement:
                calls.append("accepted")
                raise Accepted
            calls.append("route")
            return [{**route, "payload": trigger.model_dump(mode="json")}]

    monkeypatch.setattr(webhooks, "RuntimeRepository", Routes)
    monkeypatch.setattr(webhooks, "listens_for_test", later("listens", False))
    secrets = SimpleNamespace(resolve=lambda *_: SimpleNamespace(value=SECRET), check=note("secret"))
    webhook = webhooks.WebhookService(runtime, None, access, secrets, sessions)  # type: ignore[arg-type]
    signal = signals.SignalService(runtime, access)  # type: ignore[arg-type]

    async def start(payload: Any) -> None:
        request = StartRunRequest(activation_id=uuid4(), input=payload)
        await runtime.start(ACTOR, SCOPE, request, "key", context=AuditContext())  # type: ignore[arg-type]

    async def deliver(payload: Any) -> None:
        arguments: Any = dict(actor=ACTOR, scope=SCOPE, context=AuditContext())
        await signal.deliver(SimpleNamespace(), uuid4(), "event-1", "approved", payload, **arguments)  # type: ignore[arg-type]

    async def receive(payload: Any) -> None:
        raw = json.dumps({"eventId": "event-1", "payload": payload}).encode()
        stamp = str(int(time.time()))
        signature = hmac.new(SECRET.encode(), stamp.encode() + b"." + raw, hashlib.sha256).hexdigest()
        headers = {"x-weave-timestamp": stamp, "x-weave-event-id": "event-1", "x-weave-signature": signature}
        await webhook.receive(trigger.id, raw, headers)

    return {"run": start, "signal": deliver, "webhook": receive}


CHECKS = {"run": (runs, "validate"), "signal": (signals, "validate"), "webhook": (webhooks, "validate_payload")}
REFUSALS = {"run": "WV-RUNTIME-INPUT", "signal": "WV-SIGNAL-PAYLOAD", "webhook": "WV-WEBHOOK-PAYLOAD"}
# What each path has done when it checks its payload, and the only calls that may follow the check.
AFTER = {"run": ["accepted"], "signal": ["principal", "authorize", "operational", "accepted"], "webhook": ["accepted"]}
BEFORE = {
    "run": ["authorize", "idempotency", "operational", "snapshot", "readiness"],
    "signal": ["authorize", "run", "principal", "authorize", "receipt", "operational", "work"],
    "webhook": ["route", "listens", "principal", "authorize", "secret"],
}
ALL = pytest.mark.parametrize("path", ["run", "signal", "webhook"])


@pytest.fixture
def recorded(monkeypatch, calls):
    """Record each path's own check, and the thread that makes it, as one of its calls."""
    threads: list[threading.Thread] = []
    for module, name in CHECKS.values():
        real = getattr(module, name)

        def check(*args: Any, real: Any = real) -> Any:
            calls.append("check")
            threads.append(threading.current_thread())
            return real(*args)

        monkeypatch.setattr(module, name, check)
    return threads


@ALL
async def test_a_check_runs_in_a_worker_thread_in_its_place(path, platform, calls, recorded):
    with pytest.raises(Accepted):
        await platform[path](3)
    assert calls == [*BEFORE[path], "check", *AFTER[path]]
    assert [thread.name for thread in recorded] == ["weave-pure"]


@ALL
async def test_a_refused_payload_answers_as_before_and_changes_nothing(path, platform, calls, recorded):
    with pytest.raises(CatalogError) as refused:
        await platform[path]("three")
    assert (refused.value.status, refused.value.code) == (422, REFUSALS[path])
    assert calls == [*BEFORE[path], "check"]
    assert [thread.name for thread in recorded] == ["weave-pure"]


async def test_a_signal_needs_its_capability_of_the_principal_as_it_is_after_the_check(platform, services):
    with pytest.raises(Accepted):
        await platform["signal"](3)
    before, after = services["loaded"]
    assert [capability for _, capability in services["required"]] == ["run.signal"] * 3
    assert services["required"][1][0] is before and services["required"][2][0] is after


@pytest.mark.parametrize(
    ("owner", "name", "refusal"),
    [
        ("access", "load_principal", AuthenticationFailed()),
        ("definitions", "require", AccessDenied()),
        ("registry", "require_operational", CatalogError(409, "WV-RESTORE-PENDING", "Restored")),
    ],
)
async def test_a_signals_sender_is_authorized_again_after_the_check(
    owner, name, refusal, platform, services, monkeypatch, calls, recorded
):
    real = getattr(services[owner], name)

    def once_checked(*args: Any, **kwargs: Any) -> Any:
        if "check" in calls:
            raise refusal
        return real(*args, **kwargs)

    monkeypatch.setattr(services[owner], name, once_checked)
    with pytest.raises(type(refusal)):
        await platform["signal"](3)
    assert calls[: len(BEFORE["signal"]) + 1] == [*BEFORE["signal"], "check"]
    assert "accepted" not in calls


@ALL
async def test_a_check_runs_beside_the_other_work_of_the_process(path, platform, monkeypatch):
    module, name = CHECKS[path]
    real = getattr(module, name)
    checking, served = threading.Event(), threading.Event()

    def check(*args: Any) -> Any:
        checking.set()
        assert served.wait(5), "the check was not released"
        return real(*args)

    monkeypatch.setattr(module, name, check)
    request = asyncio.create_task(platform[path](3))
    assert await asyncio.to_thread(checking.wait, 5)
    served.set()
    with pytest.raises(Accepted):
        await request


@ALL
async def test_a_check_uses_the_slot_of_its_request(path, platform, recorded):
    # Every slot is taken by a request, and each request's check still runs, in the slot of its request.
    async def request() -> None:
        async with request_execution():
            with pytest.raises(Accepted):
                await platform[path](3)

    await asyncio.gather(*(request() for _ in range(WORK_SLOTS)))
    assert [thread.name for thread in recorded] == ["weave-pure"] * WORK_SLOTS
