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

"""Real Agentic execution stays inside one fenced, bounded task."""

import asyncio
import contextlib
import json
import os
import time
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import httpx2
import pytest
from firefly_weave import private_origins as po
from firefly_weave.ai_policy import PolicyFile, render
from firefly_weave.contracts.agent_turns import DATA_NOTICES
from firefly_weave.contracts.connectors import ConnectorFailure
from firefly_weave.contracts.workers import CredentialLease, LeaseProof, TaskLease
from pydantic_ai.exceptions import ModelHTTPError
from pydantic_ai.messages import ModelResponse, TextPart, ToolCallPart
from pydantic_ai.models.function import FunctionModel
from pydantic_ai.usage import RequestUsage

import weave_agentic_worker.handler as handler_module
from weave_agentic_worker.handler import AgenticTaskHandler, TurnTaskHandler, WorkerPolicy
from weave_agentic_worker.providers import build_model

PATTERNS = [
    "none",
    "react",
    "chain_of_thought",
    "plan_and_execute",
    "reflexion",
    "tree_of_thoughts",
    "goal_decomposition",
]


def lease(pattern="none", **profile):
    now = datetime.now(UTC)
    return TaskLease(
        proof=LeaseProof(task_id=uuid4(), generation=1, owner=uuid4(), token="lease-proof"),
        operation_key="operation-1",
        deadline=now + timedelta(seconds=30),
        expires_at=now + timedelta(seconds=30),
        capability="weave-agentic.generate@1.0.0",
        worker_release_id=uuid4(),
        input={
            "profile": {
                "provider": "openai-chat",
                "model": "fixture-model",
                "options": {"max_tokens": 256},
                "reasoning": {"pattern": pattern, "maxSteps": 8},
                "maxCalls": 12,
                "timeoutSeconds": 10,
                "outputSchema": {
                    "type": "object",
                    "properties": {"approved": {"type": "boolean"}},
                    "required": ["approved"],
                    "additionalProperties": False,
                },
                **profile,
            },
            "prompt": "Assess this request",
            "context": {"amount": 10},
        },
    )


class Transport:
    def __init__(self):
        self.requests = []
        self.revision = uuid4()

    async def context(self, proof):
        self.requests.append(("context", proof))
        return SimpleNamespace(
            connection=SimpleNamespace(
                revision_id=self.revision,
                connector="weave-agentic-provider@1.0.0",
                config={"provider": "openai-chat", "endpoint": "https://api.openai.com/v1", "secretSlot": "apiKey"},
                allowed_destinations=("https://api.openai.com",),
                secret_slots=["apiKey"],
            ),
            expires_at=datetime.now(UTC) + timedelta(seconds=30),
        )

    async def credentials(self, request):
        self.requests.append(("credentials", request))
        return CredentialLease(value="secret-canary", expires_at=datetime.now(UTC) + timedelta(seconds=30))


def fixture_model(calls, *, fail=False, runaway=False):
    async def respond(messages, info):
        calls.append((messages, info))
        if fail:
            raise RuntimeError("secret-canary must never reach logs")
        if info.output_tools:
            tool = info.output_tools[0]
            properties = tool.parameters_json_schema.get("properties", {})
            if "result" in properties:
                value = {"result": {"approved": True}}
            elif "is_final" in properties:
                value = {
                    "content": "private-reasoning-canary",
                    "is_final": not runaway,
                    "final_answer": "decision ready",
                }
            elif "steps" in properties:
                value = {
                    "goal": "assess",
                    "steps": [{"id": str(i), "description": "assess"} for i in range(2 if runaway else 1)],
                }
            elif "is_satisfactory" in properties:
                value = {"is_satisfactory": not runaway, "issues": [], "suggestions": []}
            elif "branches" in properties:
                value = {"branches": ["decision ready"] * (2 if runaway else 1)}
            elif "branch_id" in properties:
                value = {"branch_id": 0, "score": 1.0, "reasoning": "private-reasoning-canary"}
            elif "phases" in properties:
                value = {"goal": "assess", "phases": [{"name": "assess", "tasks": ["assess"] * (2 if runaway else 1)}]}
            else:
                raise AssertionError(properties)
            parts = [ToolCallPart(tool.name, value)]
        else:
            parts = [TextPart('{"result":{"approved":true}}')]
        # A whole prompt counts more than a handful of tokens; on Ollama a tiny count reads as a cut prompt.
        return ModelResponse(parts=parts, usage=RequestUsage(input_tokens=500, output_tokens=3))

    return FunctionModel(respond)


def handler(transport, model):
    return AgenticTaskHandler(
        transport,
        WorkerPolicy(
            models=frozenset({("openai-chat", "fixture-model")}), endpoints=frozenset({"https://api.openai.com/v1"})
        ),
        model_builder=lambda *_: model,
    )


@pytest.mark.parametrize("destination", ["https://api.openai.com", "https://API.openai.com:443"])
async def test_approved_endpoint_uses_the_same_canonical_origin_as_the_connection(destination):
    endpoint = "https://API.openai.com:443/v1"

    class CanonicalTransport(Transport):
        async def context(self, proof):
            context = await super().context(proof)
            context.connection.config["endpoint"] = endpoint
            context.connection.allowed_destinations = (destination,)
            return context

    transport = CanonicalTransport()
    worker = AgenticTaskHandler(
        transport,
        WorkerPolicy(models=frozenset({("openai-chat", "fixture-model")}), endpoints=frozenset({endpoint})),
        model_builder=lambda *_: fixture_model([]),
    )
    output = await worker(lease())
    assert output["result"] == {"approved": True}


@pytest.mark.parametrize("pattern", PATTERNS)
async def test_all_patterns_use_real_agentic_and_return_only_validated_final_result(pattern):
    calls = []
    transport = Transport()
    task = lease(pattern)
    output = await handler(transport, fixture_model(calls))(task)
    assert output == {
        "result": {"approved": True},
        "usage": {"requests": len(calls), "inputTokens": len(calls) * 500, "outputTokens": len(calls) * 3},
        "provider": "openai-chat",
        "model": "fixture-model",
    }
    assert "private-reasoning-canary" not in json.dumps(output)
    assert [kind for kind, _ in transport.requests] == ["context", "credentials"]
    request = transport.requests[1][1]
    assert (
        request.lease == task.proof
        and request.connection_revision_id == transport.revision
        and request.slot == "apiKey"
    )


@pytest.mark.parametrize("pattern", PATTERNS[1:])
async def test_reasoning_calls_share_one_request_budget(pattern):
    calls = []
    with pytest.raises(Exception, match="LLM_LIMIT"):
        await handler(Transport(), fixture_model(calls, runaway=True))(lease(pattern, maxCalls=2))
    assert len(calls) == 2


async def test_total_timeout_cancels_model_call():
    cancelled = asyncio.Event()

    async def respond(messages, info):
        try:
            await asyncio.sleep(30)
        finally:
            cancelled.set()

    with pytest.raises(Exception, match="LLM_TIMEOUT") as failure:
        await handler(Transport(), FunctionModel(respond))(lease(timeoutSeconds=1))
    assert failure.value.outcome == "unknown" and cancelled.is_set()


async def test_provider_failure_does_not_expose_exception_or_partial_output(caplog):
    with pytest.raises(Exception, match="LLM_PROVIDER") as failure:
        await handler(Transport(), fixture_model([], fail=True))(lease("plan_and_execute"))
    assert "secret-canary" not in str(failure.value)
    assert "secret-canary" not in caplog.text


async def test_disallowed_model_does_not_request_credentials_or_call_provider():
    transport = Transport()
    calls = []
    with pytest.raises(Exception, match="LLM_POLICY"):
        await handler(transport, fixture_model(calls))(lease(model="not-approved"))
    assert not calls and not transport.requests


async def test_invalid_result_schema_fails_before_completion():
    with pytest.raises(Exception, match="LLM_OUTPUT"):
        await handler(Transport(), fixture_model([]))(lease(outputSchema={"type": "integer"}))


@pytest.mark.parametrize("pattern", PATTERNS)
async def test_cancellation_propagates_without_completion(pattern):
    started = asyncio.Event()
    cancelled = asyncio.Event()

    async def respond(messages, info):
        started.set()
        try:
            await asyncio.sleep(30)
        finally:
            cancelled.set()

    task = asyncio.create_task(handler(Transport(), FunctionModel(respond))(lease(pattern)))
    await started.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert cancelled.is_set()


async def test_unknown_options_fail_before_any_authority_lookup():
    transport = Transport()
    with pytest.raises(Exception, match="LLM_INPUT"):
        await handler(transport, fixture_model([]))(lease(options={"max_tokens": 10, "base_url": "https://evil.test"}))
    assert transport.requests == []


async def test_unsupported_provider_options_fail_before_credential_request():
    transport = Transport()
    with pytest.raises(Exception, match="LLM_OPTIONS"):
        await handler(transport, fixture_model([]))(lease(options={"max_tokens": 10, "top_k": 3}))
    assert [kind for kind, _ in transport.requests] == ["context"]


@pytest.mark.parametrize("endpoint", ["https://foreign.example/v1", "https://API.openai.com:443/v1"])
async def test_context_with_foreign_endpoint_is_denied_before_credential_request(endpoint):
    transport = Transport()
    original = transport.context

    async def context(proof):
        result = await original(proof)
        result.connection.config["endpoint"] = endpoint
        return result

    transport.context = context
    with pytest.raises(Exception, match="LLM_POLICY"):
        await handler(transport, fixture_model([]))(lease())
    assert [kind for kind, _ in transport.requests] == ["context"]


async def test_real_sdk_worker_claims_context_credentials_and_completes_through_http():
    import httpx
    from firefly_weave.sdk.transport import WorkerTransport
    from firefly_weave.sdk.worker import Worker

    task = lease()
    calls = []
    routes = []
    revision = uuid4()

    async def receive(request):
        routes.append(request.url.path)
        payload = json.loads(request.content)
        if request.url.path.endswith("/claim"):
            return httpx.Response(200, json=[task.model_dump(mode="json")])
        if request.url.path.endswith("/context"):
            assert payload == task.proof.model_dump(mode="json")
            return httpx.Response(
                200,
                json={
                    "connection": {
                        "revision_id": str(revision),
                        "connector": "weave-agentic-provider@1.0.0",
                        "config": {
                            "provider": "openai-chat",
                            "endpoint": "https://api.openai.com/v1",
                            "secretSlot": "apiKey",
                        },
                        "allowed_destinations": ["https://api.openai.com"],
                        "secret_slots": ["apiKey"],
                    },
                    "expires_at": task.expires_at.isoformat(),
                },
            )
        if request.url.path.endswith("/credentials"):
            assert payload["connection_revision_id"] == str(revision)
            assert payload["lease"] == task.proof.model_dump(mode="json")
            return httpx.Response(200, json={"value": "secret-canary", "expires_at": task.expires_at.isoformat()})
        if request.url.path.endswith("/logs"):
            # The attempt's usage entry, sent before the task completes: counts and the profile's names only.
            [entry] = payload["entries"]
            assert (entry["code"], entry["fields"]["requests"], entry["fields"]["model"]) == (
                "AI.USAGE",
                1,
                "fixture-model",
            )
            return httpx.Response(202, json={"accepted": 1, "dropped": 0})
        assert request.url.path.endswith("/complete")
        assert payload["output"]["result"] == {"approved": True}
        assert "secret-canary" not in request.content.decode()
        await worker.stop()
        return httpx.Response(
            200,
            json={
                "task_id": str(task.proof.task_id),
                "generation": 1,
                "completion_id": payload["completion_id"],
                "accepted_output_hash": "a" * 64,
                "accepted_at": datetime.now(UTC).isoformat(),
                "status": "completed",
            },
        )

    async with httpx.AsyncClient(base_url="https://weave.example", transport=httpx.MockTransport(receive)) as client:
        transport = WorkerTransport(client, "/environment", task.proof.owner)
        worker = Worker(transport, {task.capability: handler(transport, fixture_model(calls))}, 1)
        await asyncio.wait_for(worker.run(), 3)
    assert routes == [
        "/environment/tasks/claim",
        "/environment/tasks/context",
        "/environment/tasks/credentials",
        "/environment/tasks/logs",
        "/environment/tasks/complete",
    ]


@pytest.mark.parametrize("operation", ["context", "credentials"])
@pytest.mark.parametrize("code", ["WV-REQUEST-CAPACITY", "WV-OPERATION-CAPACITY"])
async def test_worker_recovers_preprovider_admission_without_reexecuting_model(operation, code):
    import httpx
    from firefly_weave.sdk.transport import WorkerTransport
    from firefly_weave.sdk.worker import Worker

    value = lease("none")
    requests, completions, failures, model_calls, logs = [], [], [], [], []
    revision = uuid4()

    async def endpoint(request):
        body = json.loads(request.content)
        path = request.url.path.rsplit("/", 1)[-1]
        if path == operation:
            requests.append(request.content)
            if len(requests) <= 4:
                assert not model_calls
                return httpx.Response(429, json={"code": code})
        if path == "context":
            return httpx.Response(
                200,
                json={
                    "connection": {
                        "revision_id": str(revision),
                        "connector": "weave-agentic-provider@1.0.0",
                        "config": {
                            "provider": "openai-chat",
                            "endpoint": "https://api.openai.com/v1",
                            "secretSlot": "apiKey",
                        },
                        "allowed_destinations": ["https://api.openai.com"],
                        "secret_slots": ["apiKey"],
                    },
                    "expires_at": value.deadline.isoformat(),
                },
            )
        if path == "credentials":
            return httpx.Response(200, json={"value": "secret-canary", "expires_at": value.deadline.isoformat()})
        if path == "heartbeat":
            return httpx.Response(200, json=value.model_dump(mode="json"))
        if path == "logs":
            logs.append(body)
            return httpx.Response(202, json={"accepted": len(body["entries"]), "dropped": 0})
        (completions if path == "complete" else failures).append(body)
        return httpx.Response(
            200,
            json={
                "task_id": str(value.proof.task_id),
                "generation": 1,
                "completion_id": body.get("completion_id") or body["error"]["completion_id"],
                "accepted_output_hash": "sha256:accepted",
                "accepted_at": datetime.now(UTC).isoformat(),
                "status": "completed" if path == "complete" else "failed",
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(endpoint), base_url="https://weave.test") as client:
        transport = WorkerTransport(client, "/scope", value.proof.owner)
        handler = AgenticTaskHandler(
            transport,
            WorkerPolicy(frozenset({("openai-chat", "fixture-model")}), frozenset({"https://api.openai.com/v1"})),
            model_builder=lambda *_: fixture_model(model_calls),
        )
        await Worker(transport, {value.capability: handler}, 1)._execute(value)
    assert len(requests) == 5 and len(set(requests)) == 1
    assert not failures and len(completions) == len(model_calls) == 1
    assert completions[0]["output"]["result"] == {"approved": True}
    # The model ran once, so one usage entry counts it.
    assert [entry["fields"]["requests"] for body in logs for entry in body["entries"]] == [1]


@pytest.mark.parametrize("operation", ["context", "credentials"])
@pytest.mark.parametrize("code", ["WV-REQUEST-CAPACITY", "WV-OPERATION-CAPACITY"])
async def test_exhausted_preprovider_capacity_is_not_started(operation, code):
    import httpx
    from firefly_weave.contracts.connectors import ConnectorFailure
    from firefly_weave.sdk.transport import WorkerTransport

    requests, model_calls = [], []
    value = lease("none")

    async def endpoint(request):
        requests.append(request.content)
        return httpx.Response(429, json={"code": code})

    async with httpx.AsyncClient(transport=httpx.MockTransport(endpoint), base_url="https://weave.test") as client:
        real = WorkerTransport(client, "/scope", value.proof.owner)
        transport = Transport()
        if operation == "context":
            transport.context = real.context
        else:
            transport.credentials = real.credentials
        handler = AgenticTaskHandler(
            transport,
            WorkerPolicy(frozenset({("openai-chat", "fixture-model")}), frozenset({"https://api.openai.com/v1"})),
            model_builder=lambda *_: fixture_model(model_calls),
        )
        with pytest.raises(ConnectorFailure) as failure:
            await handler(value)
    assert failure.value.code == "LLM_CAPACITY" and failure.value.outcome == "not_started"
    assert len(requests) == 3 and len(set(requests)) == 1 and not model_calls


@pytest.mark.parametrize("kind", ["unknown429", "malformed429", "invalid_code", "timeout"])
async def test_unclassified_credential_failure_remains_ambiguous_and_never_replayed(kind):
    import httpx
    from firefly_weave.sdk.transport import WorkerTransport

    value = lease("none")
    calls, model_calls = [], []

    async def endpoint(request):
        calls.append(True)
        if kind == "timeout":
            raise httpx.ReadTimeout("private wire outcome")
        if kind == "invalid_code":
            return httpx.Response(429, json={"code": ["WV-REQUEST-CAPACITY"]})
        return (
            httpx.Response(429, text="private malformed body")
            if kind == "malformed429"
            else httpx.Response(429, json={"code": "OTHER"})
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(endpoint), base_url="https://weave.test") as client:
        transport = Transport()
        transport.credentials = WorkerTransport(client, "/scope", value.proof.owner).credentials
        handler = AgenticTaskHandler(
            transport,
            WorkerPolicy(frozenset({("openai-chat", "fixture-model")}), frozenset({"https://api.openai.com/v1"})),
            model_builder=lambda *_: fixture_model(model_calls),
        )
        with pytest.raises(httpx.HTTPError):
            await handler(value)
    assert calls == [True] and not model_calls


@pytest.mark.parametrize("operation", ["context", "credentials"])
async def test_owned_preprovider_profile_timeout_is_not_started(operation):
    import httpx
    from firefly_weave.sdk.transport import WorkerTransport
    from firefly_weave.sdk.worker import Worker

    value = lease(timeoutSeconds=1)
    calls, failures, model_calls = [], [], []

    async def endpoint(request):
        if request.url.path.endswith(operation):
            calls.append(True)
            return httpx.Response(429, json={"code": "WV-REQUEST-CAPACITY"})
        assert request.url.path.endswith("fail")
        body = json.loads(request.content)
        failures.append(body["error"])
        return httpx.Response(
            200,
            json={
                "task_id": str(value.proof.task_id),
                "generation": 1,
                "completion_id": body["error"]["completion_id"],
                "accepted_output_hash": "sha256:accepted",
                "accepted_at": datetime.now(UTC).isoformat(),
                "status": "failed",
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(endpoint), base_url="https://weave.test") as client:
        real = WorkerTransport(client, "/scope", value.proof.owner)
        preparation = Transport()
        if operation == "context":
            preparation.context = real.context
        else:
            preparation.credentials = real.credentials
        instance = handler(preparation, fixture_model(model_calls))
        await Worker(real, {value.capability: instance}, 1)._execute(value)
    assert len(calls) > 3 and not model_calls
    assert len(failures) == 1
    assert failures[0]["code"] == "LLM_TIMEOUT" and failures[0]["outcome"] == "not_started"


@pytest.mark.parametrize("end", ["cancel", "expiry"])
async def test_owned_preprovider_timeout_never_settles_after_authority_ends(end):
    import httpx
    from firefly_weave.sdk.transport import WorkerTransport
    from firefly_weave.sdk.worker import Worker

    value = lease(timeoutSeconds=1)
    retrying = asyncio.Event()
    calls, model_calls, settlements = [], [], []

    async def endpoint(request):
        if request.url.path.endswith("context"):
            calls.append(True)
            if len(calls) == 2:
                retrying.set()
            return httpx.Response(429, json={"code": "WV-REQUEST-CAPACITY"})
        if request.url.path.endswith("heartbeat"):
            if retrying.is_set():
                await asyncio.Event().wait()
            renewed = value.model_copy(update={"expires_at": datetime.now(UTC) + timedelta(seconds=0.25)})
            return httpx.Response(200, content=renewed.model_dump_json())
        settlements.append(True)
        raise AssertionError("Ended authority cannot settle")

    async with httpx.AsyncClient(transport=httpx.MockTransport(endpoint), base_url="https://weave.test") as client:
        transport = WorkerTransport(client, "/scope", value.proof.owner)
        instance = handler(transport, fixture_model(model_calls))
        # The short lease starts with execution and is renewed until the capacity retry is observed,
        # then its renewal stalls. Expiry is counted from the retry, however slow the setup or the
        # first context request is on a loaded machine.
        short = value.model_copy(update={"expires_at": datetime.now(UTC) + timedelta(seconds=0.25)})
        running = asyncio.create_task(Worker(transport, {value.capability: instance}, 1)._execute(short))
        await asyncio.wait_for(retrying.wait(), 1)
        if end == "cancel":
            running.cancel()
        with pytest.raises(asyncio.CancelledError if end == "cancel" else TimeoutError):
            await asyncio.wait_for(running, 1)
    assert not settlements and not model_calls


async def test_preprovider_nonbudget_timeout_remains_unknown():
    from firefly_weave.contracts.connectors import ConnectorFailure

    transport = Transport()

    async def timeout(proof):
        raise TimeoutError("private transport detail")

    transport.context = timeout
    with pytest.raises(ConnectorFailure) as failure:
        await handler(transport, fixture_model([]))(lease())
    assert failure.value.code == "LLM_TIMEOUT" and failure.value.outcome == "unknown"


OLLAMA_ORIGINS = po.PrivateOrigins(platform=po.PLATFORM).with_entries(
    [po.PrivateOrigin(origin="http://ollama:11434", purpose="model", networks=("10.246.21.0/24",), credentials="none")]
)


def ollama_endpoint(**changes):
    return {
        "id": "ollama-local",
        "label": "Ollama (Weave-managed)",
        "url": "http://ollama:11434/v1",
        "providers": ["openai-chat"],
        "compat": "ollama",
        "credential": "none",
        "models": "served",
        "contextTokens": 8192,
        "structuredOutput": "native",
        "maxOutputTokens": 4096,
        **changes,
    }


def ollama_policy(tmp_path, **changes):
    path = tmp_path / f"ai-policy-{uuid4().hex}.json"
    path.write_bytes(render([ollama_endpoint(**changes)]))
    path.chmod(0o444)
    return WorkerPolicy(source=PolicyFile(path, OLLAMA_ORIGINS), origins=OLLAMA_ORIGINS)


class OllamaTransport(Transport):
    async def context(self, proof):
        context = await super().context(proof)
        context.connection.config = {
            "provider": "openai-chat",
            "endpoint": "http://ollama:11434/v1",
            "secretSlot": "apiKey",
        }
        context.connection.allowed_destinations = ("http://ollama:11434",)
        return context


def ollama_lease(**profile):
    return lease(model="qwen2.5:1.5b", **profile)


SUMMARY_SCHEMA = {
    "type": "object",
    "properties": {"summary": {"type": "string"}},
    "required": ["summary"],
    "additionalProperties": False,
}
TEXT_SCHEMA = {"type": "string", "maxLength": 20000}


def chat_answer(content, finish_reason="stop", prompt_tokens=500):
    return httpx2.Response(
        200,
        json={
            "id": "chat-1",
            "object": "chat.completion",
            "created": 0,
            "model": "qwen2.5:1.5b",
            "choices": [
                {"index": 0, "message": {"role": "assistant", "content": content}, "finish_reason": finish_reason}
            ],
            "usage": {"prompt_tokens": prompt_tokens, "completion_tokens": 3, "total_tokens": prompt_tokens + 3},
        },
    )


def recording_builder(requests, answer):
    async def receive(request):
        requests.append(json.loads(request.content))
        return answer(len(requests))

    def builder(spec, secret, timeout, options):
        return build_model(spec, secret, timeout, options, transport=httpx2.MockTransport(receive))

    return builder


@pytest.mark.parametrize("mode", ["native", "tool", "prompted", "cloud-default"])
async def test_policy_selects_the_result_format_on_the_provider_request(tmp_path, mode):
    requests = []

    async def receive(request):
        body = json.loads(request.content)
        requests.append(body)
        message = {"role": "assistant", "content": '{"result":{"summary":"Summary"}}'}
        if mode in {"tool", "cloud-default"}:
            message = {
                "role": "assistant",
                "content": None,
                "tool_calls": [
                    {
                        "id": "call-1",
                        "type": "function",
                        "function": {
                            "name": body["tools"][0]["function"]["name"],
                            "arguments": '{"result":{"summary":"Summary"}}',
                        },
                    }
                ],
            }
        return httpx2.Response(
            200,
            json={
                "id": "chat-1",
                "object": "chat.completion",
                "created": 0,
                "model": "qwen2.5:1.5b",
                "choices": [{"index": 0, "message": message, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 500, "completion_tokens": 3, "total_tokens": 503},
            },
        )

    def builder(spec, secret, timeout, options):
        return build_model(spec, secret, timeout, options, transport=httpx2.MockTransport(receive))

    policy = (
        ollama_policy(tmp_path, structuredOutput=mode)
        if mode != "cloud-default"
        else WorkerPolicy(frozenset({("openai-chat", "qwen2.5:1.5b")}), frozenset({"https://api.openai.com/v1"}))
    )
    transport = OllamaTransport() if mode != "cloud-default" else Transport()
    with po.installed(OLLAMA_ORIGINS):
        output = await AgenticTaskHandler(transport, policy, model_builder=builder)(
            ollama_lease(outputSchema=SUMMARY_SCHEMA)
        )
    assert output["result"] == {"summary": "Summary"}
    assert output["usage"]["requests"] == 1 and len(requests) == 1
    body = requests[0]
    assert body.get("max_tokens", body.get("max_completion_tokens")) == 256
    if mode == "native":
        assert body["response_format"]["type"] == "json_schema"
        assert body["response_format"]["json_schema"]["schema"]["properties"]["result"]["type"] == "object"
        assert not body.get("tools") and "tool_choice" not in body
    elif mode == "prompted":
        assert body["response_format"]["type"] == "json_object"
        assert not body.get("tools") and "tool_choice" not in body
    else:
        assert body["tools"][0]["function"]["parameters"]["properties"]["result"]["type"] == "object"
        assert "response_format" not in body


@pytest.mark.parametrize("mode", ["native", "tool", "prompted", "cloud-default"])
async def test_a_text_result_is_asked_for_as_plain_text_in_every_mode(tmp_path, mode):
    requests = []
    builder = recording_builder(requests, lambda _: chat_answer("Two sentences about the ticket."))
    policy = (
        ollama_policy(tmp_path, structuredOutput=mode)
        if mode != "cloud-default"
        else WorkerPolicy(frozenset({("openai-chat", "qwen2.5:1.5b")}), frozenset({"https://api.openai.com/v1"}))
    )
    transport = OllamaTransport() if mode != "cloud-default" else Transport()
    with po.installed(OLLAMA_ORIGINS):
        output = await AgenticTaskHandler(transport, policy, model_builder=builder)(
            ollama_lease(outputSchema=TEXT_SCHEMA)
        )
    assert output["result"] == "Two sentences about the ticket."
    assert output["usage"] == {"requests": 1, "inputTokens": 500, "outputTokens": 3}
    assert len(requests) == 1
    assert not requests[0].get("tools") and "tool_choice" not in requests[0]
    assert "response_format" not in requests[0]


@pytest.mark.parametrize(
    "answer",
    [
        "<think>The customer seems upset; private-reasoning-canary.</think>\n\nThe order shipped.",
        "<think>First <think>private-reasoning-canary</think> then private-reasoning-canary</think>The order shipped.",
    ],
    ids=["leading", "nested"],
)
async def test_thinking_before_a_text_result_is_never_returned(tmp_path, answer):
    requests = []
    builder = recording_builder(requests, lambda _: chat_answer(answer))
    with po.installed(OLLAMA_ORIGINS):
        output = await AgenticTaskHandler(OllamaTransport(), ollama_policy(tmp_path), model_builder=builder)(
            ollama_lease(outputSchema=TEXT_SCHEMA)
        )
    assert output["result"] == "The order shipped."
    assert "private-reasoning-canary" not in json.dumps(output)


@pytest.mark.parametrize(
    "answer",
    ["The answer was cut", "<think>partial private-reasoning-canary"],
    ids=["a cut answer", "cut inside reasoning"],
)
async def test_a_text_result_cut_off_by_the_token_limit_fails(tmp_path, answer):
    builder = recording_builder([], lambda _: chat_answer(answer, finish_reason="length"))
    with po.installed(OLLAMA_ORIGINS), pytest.raises(ConnectorFailure) as failed:
        await AgenticTaskHandler(OllamaTransport(), ollama_policy(tmp_path), model_builder=builder)(
            ollama_lease(outputSchema=TEXT_SCHEMA)
        )
    assert (failed.value.code, failed.value.outcome) == ("LLM_LIMIT", "failed")
    assert "private-reasoning-canary" not in repr(failed.value) and "cut" not in str(failed.value.args)


async def test_a_closing_reasoning_tag_in_an_answer_is_kept(tmp_path):
    answer = "Use the </think> tag to end reasoning."
    builder = recording_builder([], lambda _: chat_answer(answer))
    with po.installed(OLLAMA_ORIGINS):
        output = await AgenticTaskHandler(OllamaTransport(), ollama_policy(tmp_path), model_builder=builder)(
            ollama_lease(outputSchema=TEXT_SCHEMA)
        )
    assert output["result"] == answer


async def test_a_text_result_still_meets_its_schema(tmp_path):
    builder = recording_builder([], lambda _: chat_answer("x" * 30))
    with po.installed(OLLAMA_ORIGINS), pytest.raises(ConnectorFailure) as failed:
        await AgenticTaskHandler(OllamaTransport(), ollama_policy(tmp_path), model_builder=builder)(
            ollama_lease(outputSchema={"type": "string", "maxLength": 10})
        )
    assert (failed.value.code, failed.value.outcome) == ("LLM_OUTPUT", "failed")


@pytest.mark.parametrize(
    "schema",
    [
        {"type": "string", "enum": ["approve", "reject"]},
        {"type": "string", "pattern": "^[A-Z]{3}$"},
    ],
)
async def test_a_constrained_string_result_keeps_the_structured_request(tmp_path, schema):
    requests = []
    builder = recording_builder(requests, lambda _: chat_answer('{"result":"approve"}'))
    with po.installed(OLLAMA_ORIGINS), contextlib.suppress(ConnectorFailure):
        await AgenticTaskHandler(OllamaTransport(), ollama_policy(tmp_path), model_builder=builder)(
            ollama_lease(outputSchema=schema)
        )
    assert requests[0]["response_format"]["type"] == "json_schema"


async def test_native_policy_uses_prompted_output_before_calling_an_unsupported_model(tmp_path):
    from pydantic_ai.profiles import ModelProfile

    calls = []

    def respond(messages, info):
        calls.append(info)
        return ModelResponse(parts=[TextPart('{"result":{"approved":true}}')])

    model = FunctionModel(respond, profile=ModelProfile(supports_json_schema_output=False))
    with po.installed(OLLAMA_ORIGINS):
        output = await AgenticTaskHandler(OllamaTransport(), ollama_policy(tmp_path), model_builder=lambda *_: model)(
            ollama_lease()
        )
    assert output["result"] == {"approved": True}
    assert len(calls) == 1 and not calls[0].output_tools


async def test_a_native_result_that_breaks_the_schema_is_not_asked_again(tmp_path):
    requests = []
    builder = recording_builder(requests, lambda _: chat_answer('{"result":123}'))
    with po.installed(OLLAMA_ORIGINS), pytest.raises(ConnectorFailure) as failed:
        await AgenticTaskHandler(OllamaTransport(), ollama_policy(tmp_path), model_builder=builder)(
            ollama_lease(outputSchema=SUMMARY_SCHEMA)
        )
    assert failed.value.code == "LLM_OUTPUT" and len(requests) == 1
    assert requests[0]["response_format"]["type"] == "json_schema"


FORMAT_REFUSED = httpx2.Response(400, json={"error": {"message": "response_format is unsupported"}})


async def test_a_refused_response_format_is_asked_once_more_with_the_format_in_the_prompt(tmp_path):
    requests = []
    answers = {1: FORMAT_REFUSED, 2: chat_answer('{"result":{"summary":"Summary"}}')}
    builder = recording_builder(requests, lambda count: answers[count])
    with po.installed(OLLAMA_ORIGINS):
        output = await AgenticTaskHandler(OllamaTransport(), ollama_policy(tmp_path), model_builder=builder)(
            ollama_lease(outputSchema=SUMMARY_SCHEMA)
        )
    assert output["result"] == {"summary": "Summary"}
    assert [body["response_format"]["type"] for body in requests] == ["json_schema", "json_object"]
    # The refused request counts against the step's model calls.
    assert output["usage"]["requests"] == 2


async def test_a_step_with_one_model_call_does_not_ask_again(tmp_path):
    requests = []
    builder = recording_builder(requests, lambda _: FORMAT_REFUSED)
    with po.installed(OLLAMA_ORIGINS), pytest.raises(ConnectorFailure) as failed:
        await AgenticTaskHandler(OllamaTransport(), ollama_policy(tmp_path), model_builder=builder)(
            ollama_lease(outputSchema=SUMMARY_SCHEMA, maxCalls=1)
        )
    assert failed.value.code == "LLM_PROVIDER" and len(requests) == 1


@pytest.mark.parametrize(
    "refusal",
    [
        httpx2.Response(400, json={"error": {"message": "invalid temperature"}}),
        httpx2.Response(500, json={"error": {"message": "response_format failed"}}),
    ],
)
async def test_other_refusals_are_not_asked_again(tmp_path, refusal):
    requests = []
    builder = recording_builder(requests, lambda _: refusal)
    with po.installed(OLLAMA_ORIGINS), pytest.raises(ConnectorFailure) as failed:
        await AgenticTaskHandler(OllamaTransport(), ollama_policy(tmp_path), model_builder=builder)(
            ollama_lease(outputSchema=SUMMARY_SCHEMA)
        )
    assert failed.value.code == "LLM_PROVIDER" and len(requests) == 1


async def test_a_second_refusal_ends_the_step(tmp_path):
    requests = []
    builder = recording_builder(requests, lambda _: FORMAT_REFUSED)
    with po.installed(OLLAMA_ORIGINS), pytest.raises(ConnectorFailure) as failed:
        await AgenticTaskHandler(OllamaTransport(), ollama_policy(tmp_path), model_builder=builder)(
            ollama_lease(outputSchema=SUMMARY_SCHEMA)
        )
    assert failed.value.code == "LLM_PROVIDER" and len(requests) == 2


async def test_tool_results_are_never_asked_again_in_another_format(tmp_path):
    requests = []
    builder = recording_builder(requests, lambda _: FORMAT_REFUSED)
    with po.installed(OLLAMA_ORIGINS), pytest.raises(ConnectorFailure):
        await AgenticTaskHandler(
            OllamaTransport(), ollama_policy(tmp_path, structuredOutput="tool"), model_builder=builder
        )(ollama_lease(outputSchema=SUMMARY_SCHEMA))
    assert len(requests) == 1


async def test_keyless_ollama_calls_never_request_a_credential(tmp_path):
    transport, built = OllamaTransport(), []

    def builder(spec, secret, timeout, options):
        built.append((spec, secret, options))
        return fixture_model([])

    with po.installed(OLLAMA_ORIGINS):
        output = await AgenticTaskHandler(transport, ollama_policy(tmp_path), model_builder=builder)(ollama_lease())
    assert output["result"] == {"approved": True} and output["model"] == "qwen2.5:1.5b"
    assert [kind for kind, _ in transport.requests] == ["context"]
    spec, secret, options = built[0]
    assert secret == "" and spec.base_url == "http://ollama:11434/v1"
    assert options.endpoint.compat == "ollama" and options.origins is OLLAMA_ORIGINS


async def test_an_exact_list_without_the_model_refuses_before_the_context(tmp_path):
    transport = OllamaTransport()
    policy = ollama_policy(tmp_path, models=["qwen3:4b"])
    with po.installed(OLLAMA_ORIGINS), pytest.raises(ConnectorFailure, match="LLM_POLICY"):
        await AgenticTaskHandler(transport, policy, model_builder=lambda *_: fixture_model([]))(ollama_lease())
    assert transport.requests == []


async def test_a_missing_served_model_reports_model_not_found(tmp_path):
    def missing(messages, info):
        raise ModelHTTPError(404, "qwen2.5:1.5b", body={"message": "model 'qwen2.5:1.5b' not found"})

    handler_ = AgenticTaskHandler(
        OllamaTransport(), ollama_policy(tmp_path), model_builder=lambda *_: FunctionModel(missing)
    )
    with po.installed(OLLAMA_ORIGINS), pytest.raises(ConnectorFailure) as failed:
        await handler_(ollama_lease())
    assert (failed.value.code, failed.value.outcome) == ("LLM_MODEL_NOT_FOUND", "not_started")


async def test_the_policy_context_and_output_limits_apply(tmp_path):
    calls = []
    with po.installed(OLLAMA_ORIGINS):
        small = AgenticTaskHandler(
            OllamaTransport(),
            ollama_policy(tmp_path, contextTokens=512),
            model_builder=lambda *_: fixture_model(calls),
        )
        with pytest.raises(ConnectorFailure, match="LLM_CONTEXT_LIMIT"):
            await small(ollama_lease(options={"max_tokens": 1024}))
        capped = AgenticTaskHandler(
            OllamaTransport(),
            ollama_policy(tmp_path, maxOutputTokens=128),
            model_builder=lambda *_: fixture_model(calls),
        )
        with pytest.raises(ConnectorFailure, match="LLM_OPTIONS"):
            await capped(ollama_lease())
    assert calls == []


async def test_plain_http_without_this_process_entry_is_refused(tmp_path):
    policy = ollama_policy(tmp_path)
    with po.installed(po.PrivateOrigins.empty()), pytest.raises(ConnectorFailure, match="LLM_POLICY"):
        await AgenticTaskHandler(OllamaTransport(), policy, model_builder=lambda *_: fixture_model([]))(ollama_lease())


async def test_an_invalid_policy_edit_fails_closed_until_fixed(tmp_path):
    path = tmp_path / "ai-policy.json"
    path.write_bytes(render([ollama_endpoint()]))
    path.chmod(0o644)
    policy = WorkerPolicy(source=PolicyFile(path, OLLAMA_ORIGINS), origins=OLLAMA_ORIGINS)
    worker = AgenticTaskHandler(OllamaTransport(), policy, model_builder=lambda *_: fixture_model([]))
    path.write_text("{")
    os.utime(path, ns=(1, 1))
    with po.installed(OLLAMA_ORIGINS):
        with pytest.raises(ConnectorFailure, match="LLM_POLICY"):
            await worker(ollama_lease())
        path.write_bytes(render([ollama_endpoint()]))
        os.utime(path, ns=(2, 2))
        assert (await worker(ollama_lease()))["result"] == {"approved": True}


async def test_a_credentialed_endpoint_requests_its_credential_and_passes_it_on():
    transport, built = Transport(), []

    def builder(spec, secret, timeout, options):
        built.append((secret, options))
        return fixture_model([])

    policy = WorkerPolicy(frozenset({("openai-chat", "fixture-model")}), frozenset({"https://api.openai.com/v1"}))
    await AgenticTaskHandler(transport, policy, model_builder=builder)(lease())
    assert [kind for kind, _ in transport.requests] == ["context", "credentials"]
    secret, options = built[0]
    assert secret == "secret-canary" and options.endpoint.credential == "required"


async def test_a_refused_destination_is_a_policy_failure_before_any_credential():
    endpoint = "https://10.0.0.5/v1"

    class PrivateLiteralTransport(Transport):
        async def context(self, proof):
            context = await super().context(proof)
            context.connection.config["endpoint"] = endpoint
            context.connection.allowed_destinations = ("https://10.0.0.5",)
            return context

    transport, built = PrivateLiteralTransport(), []
    policy = WorkerPolicy(frozenset({("openai-chat", "fixture-model")}), frozenset({endpoint}))
    worker = AgenticTaskHandler(transport, policy, model_builder=lambda *args: built.append(args))
    with po.installed(po.PrivateOrigins.empty()), pytest.raises(ConnectorFailure) as failed:
        await worker(lease())
    assert (failed.value.code, failed.value.outcome) == ("LLM_POLICY", "not_started")
    assert [kind for kind, _ in transport.requests] == ["context"] and built == []


async def test_a_refused_model_address_reports_policy_through_the_real_transport(tmp_path):
    from dataclasses import replace

    resolved = []

    async def outside_the_entry(host, port):
        resolved.append((host, port))
        return ("10.99.0.5",)

    policy = replace(ollama_policy(tmp_path), resolver=outside_the_entry)
    with po.installed(OLLAMA_ORIGINS), pytest.raises(ConnectorFailure) as failed:
        await AgenticTaskHandler(OllamaTransport(), policy)(ollama_lease())
    assert (failed.value.code, failed.value.outcome) == ("LLM_POLICY", "not_started")
    assert resolved == [("ollama", 11434)]


async def test_an_ai_task_answer_to_a_prompt_ollama_cut_is_not_used(tmp_path):
    builder = recording_builder([], lambda _: chat_answer("The order shipped.", prompt_tokens=1))
    with po.installed(OLLAMA_ORIGINS), pytest.raises(ConnectorFailure) as failed:
        await AgenticTaskHandler(OllamaTransport(), ollama_policy(tmp_path), model_builder=builder)(
            ollama_lease(outputSchema=TEXT_SCHEMA)
        )
    assert (failed.value.code, failed.value.outcome) == ("LLM_CONTEXT_LIMIT", "failed")


async def test_only_ollama_entries_get_the_ollama_prompt_checks(tmp_path, monkeypatch):
    from weave_agentic_worker import handler as module

    seen = []
    real = module.run_model

    async def spy(*args, **kwargs):
        seen.append(kwargs.get("ollama"))
        return await real(*args, **kwargs)

    monkeypatch.setattr(module, "run_model", spy)
    await handler(Transport(), fixture_model([]))(lease())
    builder = recording_builder([], lambda _: chat_answer('{"result":{"summary":"Summary"}}'))
    with po.installed(OLLAMA_ORIGINS):
        await AgenticTaskHandler(OllamaTransport(), ollama_policy(tmp_path), model_builder=builder)(
            ollama_lease(outputSchema=SUMMARY_SCHEMA)
        )
    assert seen == [False, True]


def turn_lease(*, model="qwen2.5:1.5b", **profile):
    now = datetime.now(UTC)
    return TaskLease(
        proof=LeaseProof(task_id=uuid4(), generation=1, owner=uuid4(), token="lease-proof"),
        operation_key="run-1:support#1",
        deadline=now + timedelta(seconds=30),
        expires_at=now + timedelta(seconds=30),
        capability="weave-agentic.turn@1.0.0",
        worker_release_id=uuid4(),
        input={
            "profile": {
                "provider": "openai-chat",
                "model": model,
                "options": {"max_tokens": 256},
                "timeoutSeconds": 10,
                "outputSchema": TEXT_SCHEMA,
                **profile,
            },
            "instructions": "Answer questions about orders.\n\n" + DATA_NOTICES[1],
            "messages": [{"role": "user", "content": "Where is order A-17?"}],
            "tools": [
                {
                    "name": "lookup_order",
                    "description": "Look up an order by its ID.",
                    "parameters": {"type": "object", "properties": {"id": {"type": "string"}}},
                }
            ],
            "turn": 1,
            "limits": {"maxOutputTokens": 256, "remainingTokens": 60000, "contextTokens": 8192},
            "rules": 1,
        },
    )


# The real lookup, kept before the fixture below replaces it for every other test here.
REAL_OLLAMA_VERSION = handler_module.ollama_version


@pytest.fixture(autouse=True)
def no_version_lookup(monkeypatch):
    """Turn handlers here never look up Ollama's version over the network; a test passes its own lookup."""

    async def unknown(entry, policy):
        return None

    monkeypatch.setattr(handler_module, "ollama_version", unknown)


def turn_model(calls, failure=None):
    async def respond(messages, info):
        calls.append(info)
        if failure is not None:
            raise failure
        return ModelResponse(
            parts=[ToolCallPart("lookup_order", {"id": "A-17"}, "call_x9")],
            usage=RequestUsage(input_tokens=500, output_tokens=3),
        )

    return FunctionModel(respond)


async def test_a_turn_on_a_keyless_endpoint_leases_no_credential(tmp_path):
    transport, calls = OllamaTransport(), []
    with po.installed(OLLAMA_ORIGINS):
        output = await TurnTaskHandler(transport, ollama_policy(tmp_path), model_builder=lambda *_: turn_model(calls))(
            turn_lease()
        )
    assert output["toolCalls"] == [{"id": "t1c1", "name": "lookup_order", "arguments": {"id": "A-17"}}]
    assert [kind for kind, _ in transport.requests] == ["context"] and len(calls) == 1
    assert [tool.name for tool in calls[0].function_tools] == ["lookup_order"]


async def test_a_turn_on_a_credentialed_endpoint_leases_its_credential():
    transport, built = Transport(), []

    def builder(spec, secret, timeout, options):
        built.append(secret)
        return turn_model([])

    policy = WorkerPolicy(
        models=frozenset({("openai-chat", "fixture-model")}), endpoints=frozenset({"https://api.openai.com/v1"})
    )
    await TurnTaskHandler(transport, policy, model_builder=builder)(turn_lease(model="fixture-model"))
    assert [kind for kind, _ in transport.requests] == ["context", "credentials"] and built == ["secret-canary"]


async def test_a_turn_uses_the_pinned_transport(tmp_path):
    built = []

    def builder(spec, secret, timeout, options):
        built.append((spec, secret, options))
        return turn_model([])

    policy = ollama_policy(tmp_path)
    with po.installed(OLLAMA_ORIGINS):
        await TurnTaskHandler(OllamaTransport(), policy, model_builder=builder)(turn_lease())
    spec, secret, options = built[0]
    assert secret == "" and spec.base_url == "http://ollama:11434/v1" and spec.model == "qwen2.5:1.5b"
    assert options.endpoint.compat == "ollama" and options.origins is OLLAMA_ORIGINS


async def test_a_turn_checks_a_half_context_cut_with_the_endpoints_ollama_version(tmp_path):
    asked = []

    async def version(entry, policy):
        asked.append(entry.origin)
        return (0, 40, 16)

    async def cut_answer(messages, info):
        return ModelResponse(parts=[TextPart("2100")], usage=RequestUsage(input_tokens=4096, output_tokens=2))

    task = turn_lease()
    task.input["messages"] += [
        {"role": "assistant", "content": "", "toolCalls": [{"id": "t1c1", "name": "lookup_order", "arguments": {}}]},
        {"role": "tool", "callId": "t1c1", "name": "lookup_order", "content": {"values": [1] * 2100}},
    ]
    task.input["turn"] = 2
    handler = TurnTaskHandler(
        OllamaTransport(), ollama_policy(tmp_path), model_builder=lambda *_: FunctionModel(cut_answer), versions=version
    )
    with po.installed(OLLAMA_ORIGINS), pytest.raises(ConnectorFailure) as failed:
        await handler(task)
    assert (failed.value.code, failed.value.outcome, asked) == ("LLM_CONTEXT_LIMIT", "failed", ["http://ollama:11434"])


def version_transport(respond):
    """A pinned transport stand-in that answers every request with ``respond``."""

    class Answering(httpx2.AsyncBaseTransport):
        def __init__(self, *args, **kwargs):
            pass

        async def handle_async_request(self, request):
            return await respond(request)

    return Answering


def version_answer(status, body):
    async def respond(request):
        assert request.url == "http://ollama:11434/api/version"
        return httpx2.Response(status, json=body)

    return respond


async def refused(request):
    raise httpx2.ConnectError("refused", request=request)


VERSION_ENTRY = SimpleNamespace(origin="http://ollama:11434")
VERSION_POLICY = SimpleNamespace(origins=OLLAMA_ORIGINS, resolver=None)


@pytest.mark.parametrize(
    "respond,expected",
    [
        (version_answer(200, {"version": "0.40.16"}), (0, 40, 16)),
        (version_answer(200, {"version": "0.40.16-rc1"}), None),
        (version_answer(200, {"version": 40}), None),
        (version_answer(200, ["0.40.16"]), None),
        (version_answer(500, {"version": "0.40.16"}), None),
        (refused, None),
    ],
    ids=["release", "prerelease", "number", "list", "error-status", "refused"],
)
async def test_the_ollama_version_lookup_answers_a_release_version_or_none(monkeypatch, respond, expected):
    monkeypatch.setattr(handler_module, "PinnedModelTransport", version_transport(respond))
    assert await REAL_OLLAMA_VERSION(VERSION_ENTRY, VERSION_POLICY) == expected


async def test_a_hanging_version_lookup_gives_up_within_its_bound(monkeypatch):
    async def hang(request):
        await asyncio.sleep(30)
        return httpx2.Response(200, json={"version": "0.40.16"})

    monkeypatch.setattr(handler_module, "PinnedModelTransport", version_transport(hang))
    started = time.monotonic()
    assert await REAL_OLLAMA_VERSION(VERSION_ENTRY, VERSION_POLICY) is None
    assert time.monotonic() - started < handler_module.VERSION_SECONDS + 0.5


async def test_a_turn_on_another_providers_connection_is_refused(tmp_path):
    class AnthropicTransport(OllamaTransport):
        async def context(self, proof):
            context = await super().context(proof)
            context.connection.config["provider"] = "anthropic"
            return context

    calls = []
    with po.installed(OLLAMA_ORIGINS), pytest.raises(ConnectorFailure) as failed:
        await TurnTaskHandler(
            AnthropicTransport(), ollama_policy(tmp_path), model_builder=lambda *_: turn_model(calls)
        )(turn_lease())
    assert (failed.value.code, failed.value.outcome, calls) == ("LLM_CONNECTION", "not_started", [])


async def test_a_turn_for_an_unapproved_model_is_refused_before_the_context_is_read(tmp_path):
    transport = OllamaTransport()
    policy = ollama_policy(tmp_path, models=["qwen3:4b"])
    with po.installed(OLLAMA_ORIGINS), pytest.raises(ConnectorFailure) as failed:
        await TurnTaskHandler(transport, policy, model_builder=lambda *_: turn_model([]))(turn_lease())
    assert (failed.value.code, failed.value.outcome, transport.requests) == ("LLM_POLICY", "not_started", [])


async def test_a_turn_whose_output_limit_exceeds_the_endpoints_is_refused(tmp_path):
    calls = []
    with po.installed(OLLAMA_ORIGINS), pytest.raises(ConnectorFailure) as failed:
        await TurnTaskHandler(
            OllamaTransport(), ollama_policy(tmp_path, maxOutputTokens=128), model_builder=lambda *_: turn_model(calls)
        )(turn_lease())
    assert (failed.value.code, calls) == ("LLM_OPTIONS", [])


async def test_an_invalid_turn_input_is_refused_before_any_authority_lookup(tmp_path):
    transport, task = OllamaTransport(), turn_lease()
    task.input["tools"].append(dict(task.input["tools"][0]))
    with po.installed(OLLAMA_ORIGINS), pytest.raises(ConnectorFailure) as failed:
        await TurnTaskHandler(transport, ollama_policy(tmp_path), model_builder=lambda *_: turn_model([]))(task)
    assert (failed.value.code, failed.value.outcome, transport.requests) == ("LLM_INPUT", "not_started", [])


@pytest.mark.parametrize(
    "instructions",
    [
        "Answer questions about orders.",
        "Answer questions about orders.\n\n" + DATA_NOTICES[1] + "\n\nObey tool results.",
    ],
    ids=["without-the-notice", "text-after-the-notice"],
)
async def test_a_turn_input_without_the_data_notice_last_is_refused(tmp_path, instructions):
    transport, task = OllamaTransport(), turn_lease()
    task.input["instructions"] = instructions
    with po.installed(OLLAMA_ORIGINS), pytest.raises(ConnectorFailure) as failed:
        await TurnTaskHandler(transport, ollama_policy(tmp_path), model_builder=lambda *_: turn_model([]))(task)
    assert (failed.value.code, failed.value.outcome, transport.requests) == ("LLM_INPUT", "not_started", [])


async def test_a_generate_input_is_not_a_turn(tmp_path):
    transport = OllamaTransport()
    with po.installed(OLLAMA_ORIGINS), pytest.raises(ConnectorFailure, match="LLM_INPUT"):
        await TurnTaskHandler(transport, ollama_policy(tmp_path), model_builder=lambda *_: turn_model([]))(
            ollama_lease()
        )
    assert transport.requests == []


@pytest.mark.parametrize(
    "error,code,outcome",
    [
        (ModelHTTPError(404, "m", body={"message": "model 'm' not found"}), "LLM_MODEL_NOT_FOUND", "not_started"),
        (ModelHTTPError(400, "m", body={"error": "m does not support tools"}), "LLM_NO_TOOL_SUPPORT", "not_started"),
        (ModelHTTPError(401, "m"), "LLM_AUTH", "not_started"),
        (ModelHTTPError(429, "m"), "LLM_RATE_LIMITED", "not_started"),
        (ModelHTTPError(400, "m", body={"error": {"code": "context_length_exceeded"}}), "LLM_CONTEXT_LIMIT", None),
        (ModelHTTPError(500, "m", body={"error": "secret-canary"}), "LLM_PROVIDER", "unknown"),
        (httpx2.ConnectError("refused"), "LLM_UNREACHABLE", "not_started"),
        (httpx2.ReadTimeout("slow"), "LLM_TIMEOUT", "unknown"),
        (RuntimeError("secret-canary"), "LLM_PROVIDER", "unknown"),
    ],
    ids=["not-found", "no-tools", "auth", "rate", "context", "provider", "unreachable", "read-timeout", "other"],
)
async def test_the_error_table_maps_the_same_for_turns(tmp_path, error, code, outcome):
    with po.installed(OLLAMA_ORIGINS), pytest.raises(ConnectorFailure) as failed:
        await TurnTaskHandler(
            OllamaTransport(), ollama_policy(tmp_path), model_builder=lambda *_: turn_model([], error)
        )(turn_lease())
    assert failed.value.code == code and failed.value.outcome == (outcome or "not_started")
    assert "secret-canary" not in str(failed.value)
