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

"""Each attempt of an AI task writes one AI.USAGE entry with its own totals: numbers and the profile's names only."""

import asyncio
import json
import logging
from uuid import uuid4

import pytest
from firefly_weave.contracts.connectors import ConnectorFailure
from firefly_weave.contracts.workers import LeaseProof, TaskLogAccepted
from firefly_weave.sdk.task_log import TaskLog, logging_task
from pydantic_ai.messages import ModelResponse, TextPart, ToolCallPart
from pydantic_ai.models.function import FunctionModel
from pydantic_ai.usage import RequestUsage
from test_handler import Transport, fixture_model, handler, lease, turn_lease

from weave_agentic_worker.handler import TurnTaskHandler, WorkerPolicy

CANARY = "canary-text-4417"
POLICY = WorkerPolicy(
    models=frozenset({("openai-chat", "fixture-model")}), endpoints=frozenset({"https://api.openai.com/v1"})
)
STRUCTURED = {
    "type": "object",
    "properties": {"status": {"type": "string"}},
    "required": ["status"],
    "additionalProperties": False,
}


async def sent(_request):
    return TaskLogAccepted(accepted=1, dropped=0)


async def logged(task):
    """The entries a task attempt writes, and what the attempt returned or raised."""
    log = TaskLog(LeaseProof(task_id=uuid4(), generation=1, owner=uuid4(), token="proof"), sent)
    with logging_task(log):
        try:
            outcome = await task
        except Exception as error:
            outcome = error
    return [(entry.code, entry.message, entry.fields) for entry in log.pending], outcome


def answered(outcome):
    assert not isinstance(outcome, Exception), getattr(outcome, "code", outcome)
    return outcome


def answering(*responses):
    """A model that gives these responses in turn, as a provider would."""
    queue = list(responses)

    async def respond(messages, info):
        made = queue.pop(0)
        return made(info) if callable(made) else made

    return FunctionModel(respond)


def turn_handler(model):
    return TurnTaskHandler(Transport(), POLICY, model_builder=lambda *_: model)


def calls(tokens=(500, 3)):
    return ModelResponse(
        parts=[ToolCallPart("lookup_order", {"id": "A-17"}, "call_1")],
        usage=RequestUsage(input_tokens=tokens[0], output_tokens=tokens[1]),
        model_name="provider-reported-" + CANARY,
    )


def usage(input_tokens, output_tokens, requests, **more):
    fields = {"input_tokens": input_tokens, "output_tokens": output_tokens, "requests": requests}
    return ("AI.USAGE", "AI usage", fields | {"provider": "openai-chat", "model": "fixture-model"} | more)


async def test_a_turn_writes_one_entry_with_its_totals_turn_and_the_profiles_names():
    entries, outcome = await logged(turn_handler(answering(calls()))(turn_lease(model="fixture-model")))
    assert outcome["kind"] == "tool_calls"
    assert entries == [usage(500, 3, 1, turn=1)]


async def test_a_turn_that_needs_its_formatting_request_still_writes_one_entry():
    text = ModelResponse(parts=[TextPart("It has shipped.")], usage=RequestUsage(input_tokens=700, output_tokens=20))

    def formatted(info):
        return ModelResponse(
            parts=[ToolCallPart(info.output_tools[0].name, {"result": {"status": "shipped"}}, "final_1")],
            usage=RequestUsage(input_tokens=760, output_tokens=12),
        )

    task = turn_lease(model="fixture-model", outputSchema=STRUCTURED)
    entries, outcome = await logged(turn_handler(answering(text, formatted))(task))
    assert answered(outcome)["kind"] == "final" and outcome["result"] == {"status": "shipped"}
    assert entries == [usage(1460, 32, 2, turn=1)]


async def test_a_typed_call_writes_one_entry_without_a_turn():
    entries, outcome = await logged(handler(Transport(), fixture_model([]))(lease()))
    assert outcome["result"] == {"approved": True}
    assert entries == [usage(500, 3, 1)]


async def test_a_turn_that_fails_after_the_model_answered_writes_what_it_counted():
    cut = ModelResponse(
        parts=[TextPart("It has")], usage=RequestUsage(input_tokens=500, output_tokens=256), finish_reason="length"
    )
    entries, outcome = await logged(turn_handler(answering(cut))(turn_lease(model="fixture-model")))
    assert isinstance(outcome, ConnectorFailure) and outcome.code == "LLM_LIMIT"
    assert entries == [usage(500, 256, 1, turn=1)]


async def test_a_turn_refused_before_the_model_writes_nothing():
    asked = []
    refused = TurnTaskHandler(
        Transport(),
        WorkerPolicy(
            models=frozenset({("openai-chat", "another")}), endpoints=frozenset({"https://api.openai.com/v1"})
        ),
        model_builder=lambda *_: asked.append(1),
    )
    entries, outcome = await logged(refused(turn_lease(model="fixture-model")))
    assert isinstance(outcome, ConnectorFailure) and outcome.code == "LLM_POLICY"
    assert entries == [] and asked == []


async def test_no_text_of_the_task_or_the_provider_reaches_an_entry():
    task = turn_lease(model="fixture-model")
    task.input["messages"][0]["content"] = "Where is " + CANARY + "?"
    task.input["tools"][0]["description"] = "Look up " + CANARY
    answer = ModelResponse(
        parts=[TextPart("Answer " + CANARY)],
        usage=RequestUsage(input_tokens=500, output_tokens=3),
        model_name="provider-reported-" + CANARY,
    )
    entries, outcome = await logged(turn_handler(answering(answer))(task))
    assert answered(outcome)["kind"] == "final"
    assert entries == [usage(500, 3, 1, turn=1)] and CANARY not in json.dumps(entries)


async def test_a_usage_entry_that_cant_be_written_leaves_the_outcome_as_it_was(monkeypatch, caplog):
    def broken(self, *args, **kwargs):
        raise ValueError("refused")

    monkeypatch.setattr(TaskLog, "ai_usage", broken)
    with caplog.at_level(logging.WARNING):
        entries, outcome = await logged(turn_handler(answering(calls()))(turn_lease(model="fixture-model")))
    assert entries == [] and outcome["kind"] == "tool_calls"
    assert any("usage" in record.getMessage() for record in caplog.records)
    cut = ModelResponse(
        parts=[TextPart("It")], usage=RequestUsage(input_tokens=5, output_tokens=256), finish_reason="length"
    )
    entries, outcome = await logged(turn_handler(answering(cut))(turn_lease(model="fixture-model")))
    # The task's own error, not the log's.
    assert isinstance(outcome, ConnectorFailure) and outcome.code == "LLM_LIMIT"


async def test_a_turn_past_the_last_a_usage_entry_counts_is_answered_without_an_entry():
    task = turn_lease(model="fixture-model")
    task.input["turn"] = 40
    entries, outcome = await logged(turn_handler(answering(calls()))(task))
    assert entries == [] and outcome["kind"] == "tool_calls"


async def test_a_cancelled_turn_is_cancelled_even_when_its_usage_entry_fails(monkeypatch):
    started = asyncio.Event()
    text = ModelResponse(parts=[TextPart("It has shipped.")], usage=RequestUsage(input_tokens=700, output_tokens=20))

    async def respond(messages, info):
        if not started.is_set():
            started.set()
            return text
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            # A client that closes its connection when cancelled raises its own error, which ends the attempt as an
            # ordinary failure: only the usage entry's handler can still honor the cancellation.
            raise RuntimeError("connection closed") from None

    def broken(self, *args, **kwargs):
        raise RuntimeError("the log is gone")

    monkeypatch.setattr(TaskLog, "ai_usage", broken)
    task = turn_lease(model="fixture-model", outputSchema=STRUCTURED)
    running = asyncio.create_task(logged(turn_handler(FunctionModel(respond))(task)))
    await started.wait()
    await asyncio.sleep(0)
    running.cancel()
    with pytest.raises(asyncio.CancelledError):
        await running
