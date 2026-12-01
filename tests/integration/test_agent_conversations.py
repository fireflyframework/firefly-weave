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

"""Conversation memory on the real platform and PostgreSQL: an agent loads what earlier runs for one key remembered,
the append lands in the completion's transaction, concurrent completions both land, expiry and the sweep, isolation
between environments and workflows, and test runs."""

import asyncio
import json
import time
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import event, text

from firefly_weave.access.audit import AuditContext
from firefly_weave.access.models import Grant
from firefly_weave.connections.registry import ConnectorRegistry
from firefly_weave.connections.secrets import EnvironmentSecretProvider, ScopedSecrets, SecretGrant
from firefly_weave.connections.service import ConnectionService
from firefly_weave.contracts.agent_conversations import (
    AgentConversationQuery,
    ConversationPurgeRequest,
    conversation_key_hash,
)
from firefly_weave.contracts.agent_turns import TURN_CAPABILITY, TURN_TASK_TYPE, turn_action_definition, turn_capability
from firefly_weave.contracts.agentic import AGENTIC_DESCRIPTOR, CONNECTOR_REFERENCE, AgenticConnectionAdapter
from firefly_weave.contracts.catalog import ActivationRequest
from firefly_weave.contracts.connectors import ConnectionRequest
from firefly_weave.contracts.operations import IncidentResolution
from firefly_weave.contracts.run_views import RunSummaryCaller
from firefly_weave.contracts.runtime import StartRunRequest
from firefly_weave.contracts.workers import InstanceRequest, ReleaseRequest
from firefly_weave.definitions.models import CatalogError
from firefly_weave.definitions.service import DefinitionService
from firefly_weave.operations import agent_conversations
from firefly_weave.operations.agent_conversations import AgentConversationService
from firefly_weave.operations.agent_log import AgentLogRepository, AgentLogService
from firefly_weave.operations.facts import RunStartFacts
from firefly_weave.operations.incidents import IncidentService
from firefly_weave.persistence.uow import UnitOfWork
from firefly_weave.runtime.conversations import _loaded, record_memory
from firefly_weave.runtime.deadlines import DeadlineService
from firefly_weave.runtime.models import MemoryIntent, RunState, RuntimeEvent, Transition
from firefly_weave.runtime.repository import RuntimeRepository
from firefly_weave.runtime.service import RuntimeService
from firefly_weave.workers.leases import TaskService
from firefly_weave.workers.service import WorkerService

pytestmark = pytest.mark.integration

WORKFLOW = "support-chat"


def support_chat() -> dict:
    """An agent that remembers each customer's conversation for an hour."""
    return {
        "apiVersion": "weave/v1alpha1",
        "kind": "Workflow",
        "metadata": {"name": WORKFLOW, "version": "1.0.0"},
        "spec": {
            "inputSchema": {
                "type": "object",
                "properties": {"customerId": {"type": "string"}, "message": {"type": "string"}},
                "required": ["customerId", "message"],
            },
            "outputSchema": {},
            "timeoutSeconds": 3600,
            "llmProfiles": {
                "support": {
                    "provider": "openai-chat",
                    "model": "fixture",
                    "options": {"max_tokens": 256},
                    "outputSchema": {},
                }
            },
            "connections": {"ai": {"connector": CONNECTOR_REFERENCE}},
            "steps": [
                {
                    "id": "support",
                    "kind": "agent",
                    "uses": "weave-agentic-turn@1.0.0",
                    "profile": "support",
                    "connection": "ai",
                    "instructions": {"literal": "You answer order questions."},
                    "prompt": {"ref": "/input/message"},
                    "tools": [],
                    "memory": {
                        "scope": "conversation",
                        "key": {"ref": "/input/customerId"},
                        "window": 24,
                        "ttlSeconds": 3600,
                    },
                }
            ],
            "output": {"ref": "/steps/support/output/result"},
        },
    }


def final(answer: str) -> dict:
    return {
        "kind": "final",
        "text": "",
        "result": answer,
        "usage": {"requests": 1, "inputTokens": 90, "outputTokens": 10},
        "provider": "openai-chat",
        "model": "fixture",
        "finishReason": "stop",
    }


@pytest.fixture
async def platform(services, access_db, provisioned, monkeypatch):
    admin, scopes = provisioned
    scope = scopes[0]
    project = scope.model_copy(update={"environment_id": None})
    author_id = await access_db[2].create_principal(admin, "application")
    for role in (
        "developer",
        "deployer",
        "operator",
        "viewer",
        "worker",
        "tenant_admin",
        "step_tester",
        "execution_manager",
    ):
        await access_db[2].grant(admin, author_id, Grant(role=role, scope=project if role == "developer" else scope))
    author = await access_db[2].load_principal(author_id)
    context = AuditContext()
    registry = ConnectorRegistry()
    registry.register_descriptor(AGENTIC_DESCRIPTOR, AgenticConnectionAdapter())
    secrets = ScopedSecrets(
        {"env": EnvironmentSecretProvider()}, (SecretGrant(scope, "approved", "env", "WEAVE_CONNECTION_SECRET_TEST"),)
    )
    monkeypatch.setenv("WEAVE_CONNECTION_SECRET_TEST", "private-agent-provider-key")
    graph = services(access_db[0], registry=registry, secrets=secrets)
    definitions = graph.resolve(DefinitionService)
    workers = graph.resolve(WorkerService)
    connector = await definitions.publish(
        author, scope, "Connector", json.dumps(AGENTIC_DESCRIPTOR.manifest.value), "json", "connector", context=context
    )
    revision = await graph.resolve(ConnectionService).create_revision(
        author,
        scope,
        ConnectionRequest(
            name="models",
            connector_version_id=connector.id,
            config={"provider": "openai-chat", "endpoint": "https://api.openai.com/v1", "secretSlot": "apiKey"},
            secretRef={"apiKey": "approved"},
            allowed_destinations=("https://api.openai.com",),
        ),
        context=context,
    )
    release = await workers.register_release(
        author,
        scope,
        ReleaseRequest(
            image_digest="sha256:" + "b" * 64,
            capabilities=[turn_capability()],
            credential_capabilities=[TURN_CAPABILITY],
        ),
        context=context,
    )
    await definitions.publish(
        author, scope, "Action", json.dumps(turn_action_definition()), "json", "turn", context=context
    )
    published = await definitions.publish(
        author, scope, "Workflow", json.dumps(support_chat()), "json", "flow", context=context
    )
    activation = await definitions.activate(
        author,
        scope,
        ActivationRequest(
            scope=scope,
            version_id=published.id,
            artifact_digest=published.digest,
            worker_release_ids={TURN_TASK_TYPE: release.id},
            connection_revision_ids={"ai": revision.id},
        ),
        "activation",
        context=context,
    )
    instance = await workers.register_instance(
        author,
        scope,
        InstanceRequest(release_id=release.id, task_types=[TURN_CAPABILITY], capacity=4),
        context=context,
    )
    return SimpleNamespace(
        db=access_db,
        graph=graph,
        scope=scope,
        other=scopes[1],
        author=author,
        context=context,
        definitions=definitions,
        runtime=graph.resolve(RuntimeService),
        tasks=graph.resolve(TaskService),
        activation=activation,
        instance=instance,
    )


async def start(platform, customer: str, message: str, *, test: bool = False):
    test_run = (
        {"start_facts": RunStartFacts(origin="test", test=True), "capability": "step.test", "test_activation": True}
        if test
        else {}
    )
    return await platform.runtime.start(
        platform.author,
        platform.scope,
        StartRunRequest(activation_id=platform.activation.id, input={"customerId": customer, "message": message}),
        "run-" + uuid4().hex,
        context=platform.context,
        **test_run,
    )


async def scan(platform) -> float:
    """One recovery scan of the environment; returns how long it took, in seconds."""
    began = time.perf_counter()
    async with UnitOfWork(platform.db[0]).open(platform.scope) as tx:
        await platform.graph.resolve(DeadlineService).scan(tx, 100)
    return time.perf_counter() - began


async def answer(platform, output: dict) -> dict:
    """Claim the one ready turn task and complete it with ``output``; returns the turn input the model read."""
    async with platform.definitions.transaction(platform.scope, None) as tx:
        [lease] = await platform.tasks.claim(
            tx, platform.instance.id, 1, actor=platform.author, scope=platform.scope, context=platform.context
        )
    async with platform.definitions.transaction(platform.scope, None) as tx:
        await platform.tasks.complete(
            tx, lease.proof, uuid4(), output, actor=platform.author, scope=platform.scope, context=platform.context
        )
    return lease.input


async def owner_rows(platform, sql: str, **values) -> list[dict]:
    async with platform.db[1]() as session:
        return [dict(row) for row in (await session.execute(text(sql), values)).mappings()]


async def conversation(platform, customer: str, workflow: str = WORKFLOW) -> dict | None:
    rows = await owner_rows(
        platform,
        "SELECT * FROM agent_conversations WHERE workflow=:workflow AND key_hash=:hash",
        workflow=workflow,
        hash=conversation_key_hash(workflow, customer),
    )
    return rows[0] if rows else None


async def converse(platform, customer: str, message: str, reply: str, *, test: bool = False):
    """One run for ``customer``: started, its conversation delivered by a scan, and its turn answered."""
    run = await start(platform, customer, message, test=test)
    await scan(platform)
    turn = await answer(platform, final(reply))
    return run, turn


async def test_a_second_run_for_one_customer_loads_the_first_runs_exchange(platform):
    first, turn = await converse(platform, "C-4", "What is the status of order A-17?", "A-17 has shipped.")
    assert [message["role"] for message in turn["messages"]] == ["user"]

    second, turn = await converse(platform, "C-4", "What order did I ask about before?", "A-17.")

    remembered = turn["messages"][0]
    assert remembered == {
        "role": "context",
        "content": {
            "memory": [
                {"role": "user", "content": "What is the status of order A-17?"},
                {"role": "assistant", "content": "A-17 has shipped."},
            ]
        },
    }
    [event] = await owner_rows(
        platform, "SELECT data FROM run_events WHERE run_id=:run AND type='memory_loaded'", run=second.id
    )
    assert event["data"]["version"] == 1 and event["data"]["key_hash"] == conversation_key_hash(WORKFLOW, "C-4")
    stored = await conversation(platform, "C-4")
    assert stored is not None and stored["version"] == 2 and len(stored["messages"]) == 4
    assert stored["last_run_id"] == second.id
    loads = await owner_rows(platform, "SELECT run_id,version,dropped FROM agent_memory_loads ORDER BY requested_at")
    assert [(row["run_id"], row["version"], row["dropped"]) for row in loads] == [
        (first.id, 0, False),
        (second.id, 1, False),
    ]
    # The raw key is in the run's input, under the run's retention, and nowhere conversation memory writes.
    written = await owner_rows(
        platform,
        "SELECT to_jsonb(c)::text AS row FROM agent_conversations c UNION ALL "
        "SELECT to_jsonb(l)::text FROM agent_memory_loads l UNION ALL "
        "SELECT coalesce(evidence->'issued_memory_loads','null')::text "
        "|| coalesce(evidence->'memory_receipt','null')::text FROM run_event_evidence",
    )
    assert written and all("C-4" not in item["row"] for item in written)


async def test_the_delivering_events_evidence_holds_a_receipt_for_its_load(platform):
    run, _ = await converse(platform, "C-4", "Hello", "Hi.")

    [issued] = await owner_rows(
        platform,
        "SELECT v.evidence FROM run_event_evidence v JOIN run_events e ON e.id=v.id "
        "WHERE e.run_id=:run AND e.type='started'",
        run=run.id,
    )
    [delivered] = await owner_rows(
        platform,
        "SELECT v.evidence FROM run_event_evidence v JOIN run_events e ON e.id=v.id "
        "WHERE e.run_id=:run AND e.type='memory_loaded'",
        run=run.id,
    )
    [load] = await owner_rows(platform, "SELECT id FROM agent_memory_loads WHERE run_id=:run", run=run.id)
    assert issued["evidence"]["issued_memory_loads"] == [
        {"load_id": str(load["id"]), "node_id": "support", "key_hash": conversation_key_hash(WORKFLOW, "C-4")}
    ]
    receipt = delivered["evidence"]["memory_receipt"]
    assert receipt["load"]["load_id"] == str(load["id"]) and receipt["version"] == 0 and receipt["test"] is False


async def test_a_waiting_conversation_agent_gets_its_memory_on_the_next_scan(platform):
    await start(platform, "C-4", "Hello")
    [pending] = await owner_rows(platform, "SELECT delivered_at FROM agent_memory_loads")
    assert pending["delivered_at"] is None

    took = await scan(platform)

    [delivered] = await owner_rows(platform, "SELECT delivered_at,dropped FROM agent_memory_loads")
    assert delivered["delivered_at"] is not None and delivered["dropped"] is False
    turns = await owner_rows(platform, "SELECT node_id FROM task_intents WHERE status='ready'")
    assert [row["node_id"] for row in turns] == ["support#1"]
    # Reported, not asserted: how long one delivering scan took on this database.
    print(f"conversation delivery scan: {took * 1000:.1f} ms")


async def decide(platform, run_id, kind: str) -> None:
    """A person's decision on the run's one active incident."""
    [incident] = await owner_rows(
        platform, "SELECT id,revision FROM incidents WHERE run_id=:run AND status='active'", run=run_id
    )
    async with platform.definitions.transaction(platform.scope, None) as tx:
        await platform.graph.resolve(IncidentService).resolve(
            tx,
            incident["id"],
            IncidentResolution(kind=kind, receipt_id=uuid4(), reason="Operator decision"),
            incident["revision"],
            actor=platform.author,
            scope=platform.scope,
            context=platform.context,
        )


async def test_a_retry_of_an_unusable_key_is_refused_with_the_way_out_and_terminate_ends_the_run(platform):
    run = await start(platform, "", "Where is order A-17?")
    opened = await owner_rows(platform, "SELECT node_id,code FROM incidents WHERE run_id=:run", run=run.id)
    assert opened == [{"node_id": "support", "code": "WV-AGENT-CONVERSATION-KEY"}]

    with pytest.raises(CatalogError) as refused:
        await decide(platform, run.id, "retry_safe")

    # A retry would read the same key: the refusal says what to do instead, and the run keeps waiting for a person.
    assert (refused.value.status, refused.value.code) == (409, "WV-RUNTIME-RECONCILIATION_REQUIRED")
    assert refused.value.message == (
        "Only terminate applies to this incident. A retry reads the same key. Fix the key's value in the run's input, "
        "or the step's key, then start a linked retry of the run."
    )
    [incident] = await owner_rows(platform, "SELECT status FROM incidents WHERE run_id=:run", run=run.id)
    [held] = await owner_rows(platform, "SELECT state->>'status' AS status FROM runs WHERE id=:run", run=run.id)
    assert (incident["status"], held["status"]) == ("active", "suspended")

    await decide(platform, run.id, "terminate")

    [ended] = await owner_rows(platform, "SELECT state->>'status' AS status FROM runs WHERE id=:run", run=run.id)
    assert ended["status"] == "cancelled"


def over_budget() -> dict:
    """A turn that asks for a tool after it used more than the step's default budget of 60,000 tokens."""
    return {
        "kind": "tool_calls",
        "text": "",
        "toolCalls": [{"id": "t1c1", "name": "lookup_order", "arguments": {"id": "A-17"}}],
        "usage": {"requests": 1, "inputTokens": 60000, "outputTokens": 1},
        "provider": "openai-chat",
        "model": "fixture",
        "finishReason": "tool_calls",
    }


async def test_a_reconciled_decision_on_a_budget_stop_is_refused_with_the_retry_that_grants_a_final_turn(platform):
    run = await start(platform, "C-4", "Where is order A-17?")
    await scan(platform)
    await answer(platform, over_budget())
    opened = await owner_rows(platform, "SELECT node_id,code FROM incidents WHERE run_id=:run", run=run.id)
    assert opened == [{"node_id": "support", "code": "WV-AGENT-BUDGET"}]

    for kind in ("accept_reconciled_failure", "accept_reconciled_result"):
        with pytest.raises(CatalogError) as refused:
            await decide(platform, run.id, kind)
        # The agent has no turn a result could fit, and a retry is the way on: the refusal names it.
        assert (refused.value.status, refused.value.code) == (409, "WV-RUNTIME-RECONCILIATION_REQUIRED"), kind
        assert refused.value.message == (
            "Only retry_safe or terminate applies to this incident. "
            "A retry grants one final turn in which the model must answer without tools."
        ), kind

    await decide(platform, run.id, "retry_safe")

    forced = await answer(platform, final("A-17 has shipped."))
    assert forced["toolsEnabled"] is False
    [ended] = await owner_rows(platform, "SELECT state->>'status' AS status FROM runs WHERE id=:run", run=run.id)
    assert ended["status"] == "succeeded"


async def test_an_append_lands_in_the_completions_transaction(platform):
    await converse(platform, "C-4", "Hello", "Hi.")
    before = await conversation(platform, "C-4")
    intent = MemoryIntent(
        op="append",
        node_id="support",
        workflow=WORKFLOW,
        key_hash=conversation_key_hash(WORKFLOW, "C-4"),
        messages=[{"role": "user", "content": "Again"}, {"role": "assistant", "content": "Yes."}],
        window=24,
        ttl_seconds=3600,
    )
    event = RuntimeEvent(id=uuid4(), type="task_completed", timestamp=before["updated_at"], sequence=99, data={})

    with pytest.raises(RuntimeError, match="rolled back"):
        async with UnitOfWork(platform.db[0]).open(platform.scope) as tx:
            await record_memory(
                RuntimeRepository(tx),
                before["last_run_id"],
                event,
                Transition(state=RunState(status="waiting"), commands=[intent]),
            )
            raise RuntimeError("The completion is rolled back")

    assert await conversation(platform, "C-4") == before


async def test_two_runs_that_complete_with_one_key_at_once_both_append_in_commit_order(platform):
    await converse(platform, "C-4", "Hello", "Hi.")
    first = await start(platform, "C-4", "First question")
    second = await start(platform, "C-4", "Second question")
    await scan(platform)
    async with platform.definitions.transaction(platform.scope, None) as tx:
        leases = await platform.tasks.claim(
            tx, platform.instance.id, 2, actor=platform.author, scope=platform.scope, context=platform.context
        )
    assert len(leases) == 2

    async def complete(lease, reply):
        # A completion that finds the project's operation lock taken is refused for now and retried, as a worker does.
        for _ in range(50):
            try:
                async with platform.definitions.transaction(platform.scope, None) as tx:
                    await platform.tasks.complete(
                        tx,
                        lease.proof,
                        uuid4(),
                        final(reply),
                        actor=platform.author,
                        scope=platform.scope,
                        context=platform.context,
                    )
                return
            except CatalogError as refused:
                if refused.status != 429:
                    raise
                await asyncio.sleep(0.05)
        raise AssertionError("The completion never got the operation lock")

    await asyncio.gather(complete(leases[0], "One."), complete(leases[1], "Two."))

    stored = await conversation(platform, "C-4")
    assert stored["version"] == 3 and len(stored["messages"]) == 6
    prompts = [message["content"] for message in stored["messages"] if message["role"] == "user"]
    assert prompts[0] == "Hello" and sorted(prompts[1:]) == ["First question", "Second question"]
    assert stored["last_run_id"] in {first.id, second.id}


async def test_an_expired_conversation_loads_empty_and_the_next_append_starts_it_over(platform):
    await converse(platform, "C-4", "Old question", "Old answer.")
    async with platform.db[1].begin() as session:
        await session.execute(
            text(
                "UPDATE agent_conversations SET updated_at=updated_at-interval '2 hours',"
                "expires_at=clock_timestamp()-interval '1 second'"
            )
        )

    run, turn = await converse(platform, "C-4", "New question", "New answer.")

    assert [message["role"] for message in turn["messages"]] == ["user"]
    [event] = await owner_rows(
        platform, "SELECT data FROM run_events WHERE run_id=:run AND type='memory_loaded'", run=run.id
    )
    assert event["data"]["expired"] is True and event["data"]["messages"] == []
    stored = await conversation(platform, "C-4")
    assert stored["version"] == 2 and [m["content"] for m in stored["messages"]] == ["New question", "New answer."]


async def insert_expired(platform, count: int) -> None:
    async with UnitOfWork(platform.db[0]).open(platform.scope) as tx:
        await tx.session.execute(
            text(
                "INSERT INTO agent_conversations(tenant_id,project_id,environment_id,workflow,key_hash,messages,"
                "version,last_run_id,created_at,updated_at,expires_at) SELECT :tenant,:project,:environment,"
                ":workflow,encode(sha256(convert_to('k'||n,'UTF8')),'hex'),'[]'::jsonb,1,:run,"
                "now()-interval '2 days',now()-interval '2 days',now()-interval '1 day'+n*interval '1 millisecond' "
                "FROM generate_series(1,:count) n"
            ),
            {
                "tenant": platform.scope.tenant_id,
                "project": platform.scope.project_id,
                "environment": platform.scope.environment_id,
                "workflow": WORKFLOW,
                "run": uuid4(),
                "count": count,
            },
        )


async def test_the_sweep_deletes_at_most_500_expired_rows_per_pass_and_never_a_live_one(platform):
    await converse(platform, "C-4", "Hello", "Hi.")
    await insert_expired(platform, 501)

    swept = []
    for _ in range(3):
        async with UnitOfWork(platform.db[0]).open(platform.scope) as tx:
            swept.append(await agent_conversations.sweep(tx, await RuntimeRepository(tx).now()))

    assert swept == [500, 1, 0]
    left = await owner_rows(platform, "SELECT workflow,key_hash FROM agent_conversations")
    assert left == [{"workflow": WORKFLOW, "key_hash": conversation_key_hash(WORKFLOW, "C-4")}]


async def test_the_sweep_keeps_a_conversation_an_append_refreshed(platform):
    await converse(platform, "C-4", "Hello", "Hi.")
    async with platform.db[1].begin() as session:
        await session.execute(
            text("UPDATE agent_conversations SET updated_at=now()-interval '2 days',expires_at=now()-interval '1 day'")
        )
    # An append refreshes it before the sweep reaches it.
    await converse(platform, "C-4", "Again", "Yes.")

    async with UnitOfWork(platform.db[0]).open(platform.scope) as tx:
        assert await agent_conversations.sweep(tx, await RuntimeRepository(tx).now()) == 0
    assert (await conversation(platform, "C-4"))["version"] == 2


async def test_another_environment_never_sees_a_conversation(platform):
    await converse(platform, "C-4", "Hello", "Hi.")
    row = {
        "node_id": "support",
        "workflow": WORKFLOW,
        "key_hash": conversation_key_hash(WORKFLOW, "C-4"),
        "test": False,
    }

    async with UnitOfWork(platform.db[0]).open(platform.other) as tx:
        repository = RuntimeRepository(tx)
        loaded = await _loaded(repository, row, await repository.now())
        listed = (await tx.session.execute(text("SELECT count(*) FROM agent_conversations"))).scalar()

    assert (loaded["version"], loaded["messages"], listed) == (0, [], 0)


async def test_another_workflow_with_the_same_key_has_its_own_conversation(platform):
    await converse(platform, "C-4", "Hello", "Hi.")
    other = conversation_key_hash("billing-chat", "C-4")
    intent = MemoryIntent(
        op="append",
        node_id="billing",
        workflow="billing-chat",
        key_hash=other,
        messages=[{"role": "user", "content": "Bill?"}, {"role": "assistant", "content": "Paid."}],
        window=24,
        ttl_seconds=3600,
    )
    stored = await conversation(platform, "C-4")
    event = RuntimeEvent(id=uuid4(), type="task_completed", timestamp=stored["updated_at"], sequence=99, data={})
    async with UnitOfWork(platform.db[0]).open(platform.scope) as tx:
        await record_memory(
            RuntimeRepository(tx),
            stored["last_run_id"],
            event,
            Transition(state=RunState(status="waiting"), commands=[intent]),
        )

    assert (await conversation(platform, "C-4"))["version"] == 1
    billing = await conversation(platform, "C-4", "billing-chat")
    assert billing is not None and billing["key_hash"] == other != stored["key_hash"]
    assert [m["content"] for m in billing["messages"]] == ["Bill?", "Paid."]


async def test_a_test_run_neither_loads_nor_remembers(platform):
    await converse(platform, "C-4", "Hello", "Hi.")
    before = await conversation(platform, "C-4")
    async with platform.db[1].begin() as session:
        values = {
            "tenant": platform.scope.tenant_id,
            "project": platform.scope.project_id,
            "environment": platform.scope.environment_id,
            "id": platform.activation.id,
            "principal": platform.author.id,
            "draft": uuid4(),
        }
        # The activation becomes a live draft test activation, as Studio's draft test creates one.
        await session.execute(
            text("UPDATE activation_revisions SET test=true WHERE id=:id"), {"id": platform.activation.id}
        )
        await session.execute(
            text(
                "INSERT INTO test_activation_details(tenant_id,project_id,environment_id,activation_id,principal_id,"
                "source,draft_id,draft_revision,side_effect,created_at,expires_at) VALUES(:tenant,:project,"
                ":environment,:id,:principal,'draft',:draft,1,'read_only',now(),now()+interval '1 hour')"
            ),
            values,
        )
        # The environment allows test calls, as its test policy must for any test activation to run.
        await session.execute(
            text(
                "INSERT INTO environment_test_policies(tenant_id,project_id,environment_id,test_calls,revision,"
                "updated_at,updated_by) VALUES(:tenant,:project,:environment,'enabled',1,now(),:principal)"
            ),
            values,
        )

    run, turn = await converse(platform, "C-4", "Test question", "Test answer.", test=True)

    assert [message["role"] for message in turn["messages"]] == ["user"]
    [event] = await owner_rows(
        platform, "SELECT data FROM run_events WHERE run_id=:run AND type='memory_loaded'", run=run.id
    )
    assert event["data"]["test"] is True and event["data"]["messages"] == [] and event["data"]["version"] == 0
    [load] = await owner_rows(platform, "SELECT test FROM agent_memory_loads WHERE run_id=:run", run=run.id)
    assert load["test"] is True
    assert await conversation(platform, "C-4") == before

    # The store refuses a test run's append too, even if one were asked for.
    intent = MemoryIntent(
        op="append",
        node_id="support",
        workflow=WORKFLOW,
        key_hash=before["key_hash"],
        messages=[{"role": "user", "content": "x"}, {"role": "assistant", "content": "y"}],
        window=24,
        ttl_seconds=3600,
    )
    event = RuntimeEvent(id=uuid4(), type="task_completed", timestamp=before["updated_at"], sequence=99, data={})
    async with UnitOfWork(platform.db[0]).open(platform.scope) as tx:
        await record_memory(
            RuntimeRepository(tx), run.id, event, Transition(state=RunState(status="waiting"), commands=[intent])
        )
    assert await conversation(platform, "C-4") == before


async def test_a_workflow_called_from_a_test_run_neither_loads_nor_remembers(platform):
    # A test run's called workflow runs on the callee's real activation, and is a test run only in its run facts:
    # the call dispatcher starts it with the caller's test flag, as here.
    caller, _ = await converse(platform, "C-4", "Hello", "Hi.")
    before = await conversation(platform, "C-4")
    facts = RunStartFacts(
        origin="call",
        test=True,
        caller=RunSummaryCaller(run_id=caller.id, node_id="call", instance_key=""),
    )

    async def called(customer: str, message: str):
        run = await platform.runtime.start(
            platform.author,
            platform.scope,
            StartRunRequest(activation_id=platform.activation.id, input={"customerId": customer, "message": message}),
            "call-" + uuid4().hex,
            context=platform.context,
            start_facts=facts,
        )
        await scan(platform)
        return run, await answer(platform, final("Test answer."))

    known, turn = await called("C-4", "Test question")
    unknown, _ = await called("C-new", "Another test question")

    assert [message["role"] for message in turn["messages"]] == ["user"]
    for run in (known, unknown):
        [load] = await owner_rows(platform, "SELECT test FROM agent_memory_loads WHERE run_id=:run", run=run.id)
        [event] = await owner_rows(
            platform, "SELECT data FROM run_events WHERE run_id=:run AND type='memory_loaded'", run=run.id
        )
        assert load["test"] is True and event["data"]["test"] is True and event["data"]["messages"] == []
    assert await conversation(platform, "C-4") == before
    assert await conversation(platform, "C-new") is None


async def test_another_environments_session_sees_neither_table(platform):
    await converse(platform, "C-4", "Hello", "Hi.")

    async with UnitOfWork(platform.db[0]).open(platform.other) as tx:
        counts = [
            (await tx.session.execute(text(f"SELECT count(*) FROM {table}"))).scalar()
            for table in ("agent_conversations", "agent_memory_loads")
        ]

    assert counts == [0, 0]
    assert len(await owner_rows(platform, "SELECT 1 FROM agent_memory_loads")) == 1


# Listing, reading, deleting and purging conversations through the service, as the API calls it.
async def conversations(platform) -> AgentConversationService:
    return platform.graph.resolve(AgentConversationService)


async def test_a_conversation_is_listed_newest_first_and_read_by_its_key_hash(platform):
    await converse(platform, "C-4", "Hello", "Hi.")
    await converse(platform, "C-9", "Where is A-18?", "Delivered.")
    service = await conversations(platform)

    page = await service.list(platform.author, platform.scope, AgentConversationQuery(), context=platform.context)
    first = await service.list(
        platform.author, platform.scope, AgentConversationQuery(limit=1), context=platform.context
    )
    rest = await service.list(
        platform.author,
        platform.scope,
        AgentConversationQuery(limit=1, cursor=first.next_cursor),
        context=platform.context,
    )
    read = await service.read(
        platform.author, platform.scope, WORKFLOW, conversation_key_hash(WORKFLOW, "C-9"), context=platform.context
    )

    assert [item.key_hash for item in page.items] == [
        conversation_key_hash(WORKFLOW, "C-9"),
        conversation_key_hash(WORKFLOW, "C-4"),
    ]
    assert [item.key_hash for item in first.items + rest.items] == [item.key_hash for item in page.items]
    assert rest.next_cursor is None and page.items[0].message_count == 2 and page.items[0].version == 1
    assert [message.content for message in read.messages] == ["Where is A-18?", "Delivered."]


async def seed_live(platform, count: int, workflows: int) -> None:
    """``count`` live conversations spread over ``workflows`` workflows, each updated at its own moment."""
    async with UnitOfWork(platform.db[0]).open(platform.scope) as tx:
        await tx.session.execute(
            text(
                "INSERT INTO agent_conversations(tenant_id,project_id,environment_id,workflow,key_hash,messages,"
                "version,last_run_id,created_at,updated_at,expires_at) SELECT :tenant,:project,:environment,"
                "'flow-'||(n%:workflows),encode(sha256(convert_to('k'||n,'UTF8')),'hex'),'[]'::jsonb,1,:run,"
                "now()-n*interval '1 second',now()-n*interval '1 second',now()+interval '1 day' "
                "FROM generate_series(1,:count) n"
            ),
            {
                "tenant": platform.scope.tenant_id,
                "project": platform.scope.project_id,
                "environment": platform.scope.environment_id,
                "workflows": workflows,
                "run": uuid4(),
                "count": count,
            },
        )
    async with platform.db[1]() as session:
        await session.execute(text("ANALYZE agent_conversations"))
        await session.commit()


def plan_nodes(plan: dict):
    yield plan
    for child in plan.get("Plans", []):
        yield from plan_nodes(child)


@pytest.mark.parametrize(
    ("workflow", "index"),
    [(None, "agent_conversations_updated"), ("flow-7", "agent_conversations_recent")],
    ids=["environment", "one-workflow"],
)
async def test_listing_reads_its_index_in_order_without_sorting(platform, workflow, index):
    # Enough rows that a scan and a sort cost more than walking the index; both pages run the service's own statement.
    await seed_live(platform, 20_000, 20)
    service = await conversations(platform)
    engine = platform.db[0].kw["bind"].sync_engine
    captured: list[tuple[str, object]] = []

    def capture(connection, cursor, statement, parameters, context, executemany):
        if "FROM agent_conversations" in statement:
            captured.append((statement, parameters))

    event.listen(engine, "before_cursor_execute", capture)
    try:
        first = await service.list(
            platform.author, platform.scope, AgentConversationQuery(workflow=workflow), context=platform.context
        )
        await service.list(
            platform.author,
            platform.scope,
            AgentConversationQuery(workflow=workflow, cursor=first.next_cursor),
            context=platform.context,
        )
    finally:
        event.remove(engine, "before_cursor_execute", capture)

    assert len(captured) == 2 and first.next_cursor is not None
    for statement, parameters in captured:
        async with UnitOfWork(platform.db[0]).open(platform.scope, mutation=False) as tx:
            connection = await tx.session.connection()
            value = (await connection.exec_driver_sql("EXPLAIN (FORMAT JSON) " + statement, parameters)).scalar()
        plan = (json.loads(value) if isinstance(value, str) else value)[0]["Plan"]
        kinds = [(node["Node Type"], node.get("Index Name")) for node in plan_nodes(plan)]
        assert ("Index Scan", index) in kinds, kinds
        assert not {kind for kind, _ in kinds} & {"Sort", "Incremental Sort", "Seq Scan", "Bitmap Heap Scan"}, kinds


async def test_an_expired_conversation_is_never_listed_or_read(platform):
    await converse(platform, "C-4", "Hello", "Hi.")
    async with platform.db[1].begin() as session:
        await session.execute(
            text("UPDATE agent_conversations SET updated_at=now()-interval '2 days',expires_at=now()-interval '1 day'")
        )
    service = await conversations(platform)

    page = await service.list(platform.author, platform.scope, AgentConversationQuery(), context=platform.context)
    with pytest.raises(CatalogError) as missing:
        await service.read(
            platform.author, platform.scope, WORKFLOW, conversation_key_hash(WORKFLOW, "C-4"), context=platform.context
        )

    assert page.items == []
    assert (missing.value.status, missing.value.code) == (404, "WV-AGENT-CONVERSATION-NOT-FOUND")


async def test_deleting_a_conversation_is_audited_and_names_the_runs_that_loaded_it(platform):
    first, _ = await converse(platform, "C-4", "Hello", "Hi.")
    second, _ = await converse(platform, "C-4", "Again", "Yes.")
    # A test run for the same key loads nothing, so it is not named as a run that loaded the conversation.
    tested = await platform.runtime.start(
        platform.author,
        platform.scope,
        StartRunRequest(activation_id=platform.activation.id, input={"customerId": "C-4", "message": "Test"}),
        "call-" + uuid4().hex,
        context=platform.context,
        start_facts=RunStartFacts(
            origin="call", test=True, caller=RunSummaryCaller(run_id=first.id, node_id="call", instance_key="")
        ),
    )
    await scan(platform)
    await answer(platform, final("Test answer."))
    [load] = await owner_rows(
        platform, "SELECT test,delivered_at FROM agent_memory_loads WHERE run_id=:run", run=tested.id
    )
    assert load["test"] is True and load["delivered_at"] is not None
    service = await conversations(platform)
    key_hash = conversation_key_hash(WORKFLOW, "C-4")

    deletion = await service.delete(platform.author, platform.scope, WORKFLOW, key_hash, context=platform.context)
    again = await service.delete(platform.author, platform.scope, WORKFLOW, key_hash, context=platform.context)

    assert deletion.deleted is True and set(deletion.loaded_by) == {first.id, second.id}
    assert deletion.more_loaded_by is False
    assert again.deleted is False and await conversation(platform, "C-4") is None
    audits = await owner_rows(
        platform, "SELECT action,target FROM access_audit WHERE action LIKE 'agent_conversation.%' ORDER BY id"
    )
    assert audits == [{"action": "agent_conversation.delete", "target": f"{WORKFLOW}/{key_hash}"}] * 2
    # A run after the delete starts the conversation over.
    run, turn = await converse(platform, "C-4", "New", "Fresh.")
    assert [message["role"] for message in turn["messages"]] == ["user"]
    assert (await conversation(platform, "C-4"))["version"] == 1


async def test_no_answer_and_no_audit_row_holds_a_raw_key(platform):
    await converse(platform, "C-4777", "Hello", "Hi.")
    service = await conversations(platform)
    key_hash = conversation_key_hash(WORKFLOW, "C-4777")

    answers = [
        (await service.list(platform.author, platform.scope, AgentConversationQuery(), context=platform.context)),
        (await service.read(platform.author, platform.scope, WORKFLOW, key_hash, context=platform.context)),
        (await service.delete(platform.author, platform.scope, WORKFLOW, key_hash, context=platform.context)),
    ]

    for answer in answers:
        assert "C-4777" not in answer.model_dump_json()
    audits = await owner_rows(platform, "SELECT to_jsonb(a)::text AS row FROM access_audit a")
    assert audits and all("C-4777" not in row["row"] for row in audits)
    # The read is audited by its target alone, before the delete.
    actions = await owner_rows(
        platform, "SELECT action,target FROM access_audit WHERE action LIKE 'agent_conversation.%' ORDER BY id"
    )
    assert actions == [
        {"action": "agent_conversation.read", "target": f"{WORKFLOW}/{key_hash}"},
        {"action": "agent_conversation.delete", "target": f"{WORKFLOW}/{key_hash}"},
    ]


async def test_a_workflows_conversations_are_purged_1000_at_a_time(platform):
    await converse(platform, "C-4", "Hello", "Hi.")
    async with UnitOfWork(platform.db[0]).open(platform.scope) as tx:
        await tx.session.execute(
            text(
                "INSERT INTO agent_conversations(tenant_id,project_id,environment_id,workflow,key_hash,messages,"
                "version,last_run_id,created_at,updated_at,expires_at) SELECT :tenant,:project,:environment,"
                ":workflow,encode(sha256(convert_to('k'||n,'UTF8')),'hex'),'[]'::jsonb,1,:run,now(),now(),"
                "now()+interval '1 day' FROM generate_series(1,1000) n"
            ),
            {
                "tenant": platform.scope.tenant_id,
                "project": platform.scope.project_id,
                "environment": platform.scope.environment_id,
                "workflow": WORKFLOW,
                "run": uuid4(),
            },
        )
    service = await conversations(platform)
    request = ConversationPurgeRequest(confirm_workflow=WORKFLOW)

    purged = [
        await service.purge_workflow(platform.author, platform.scope, WORKFLOW, request, key, context=platform.context)
        for key in ("purge-1", "purge-2")
    ]
    repeated = await service.purge_workflow(
        platform.author, platform.scope, WORKFLOW, request, "purge-1", context=platform.context
    )

    assert [(item.deleted, item.more) for item in purged] == [(1000, True), (1, False)]
    assert repeated == purged[0]
    assert await owner_rows(platform, "SELECT 1 FROM agent_conversations") == []
    audits = await owner_rows(
        platform, "SELECT target FROM access_audit WHERE action='agent_conversation.purge_workflow'"
    )
    assert audits == [{"target": WORKFLOW}] * 2


async def test_the_agent_log_shows_the_loaded_conversation_with_one_read_per_page(platform, monkeypatch):
    await converse(platform, "C-4", "Hello", "Hi.")
    run, _ = await converse(platform, "C-4", "Again", "Yes.")
    reads = []
    original = AgentLogRepository.conversations

    async def counted(self, run_id, keys):
        reads.append(list(keys))
        return await original(self, run_id, keys)

    monkeypatch.setattr(AgentLogRepository, "conversations", counted)

    page = await platform.graph.resolve(AgentLogService).read(
        platform.author, platform.scope, run.id, "support", limit=20, cursor=None, context=platform.context
    )

    [log] = page.items
    assert log.memory.model_dump(mode="json") == {
        "scope": "conversation",
        "loaded": 2,
        "conversation": {"key_hash": conversation_key_hash(WORKFLOW, "C-4"), "version": 1, "expired": False},
    }
    assert reads == [["support"]]
