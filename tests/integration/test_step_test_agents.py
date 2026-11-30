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
"""An AI agent's step test on the real platform and PostgreSQL: it runs alone with read-only tools, answers with its
output, fails with its code, and every refusal writes nothing."""

import json
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import text
from test_step_test_ai import approving
from test_step_test_run import CONTEXT, StepTests

from firefly_weave.access.authorization import AccessDenied
from firefly_weave.access.models import Grant
from firefly_weave.compiler.api import import_artifact
from firefly_weave.compiler.catalog import TaskCapability
from firefly_weave.connections.registry import ConnectorRegistry
from firefly_weave.connections.secrets import EnvironmentSecretProvider, ScopedSecrets, SecretGrant
from firefly_weave.connections.service import ConnectionService
from firefly_weave.contracts.agent_conversations import conversation_key_hash
from firefly_weave.contracts.agent_turns import TURN_CAPABILITY, turn_action_definition, turn_capability
from firefly_weave.contracts.agentic import AGENTIC_DESCRIPTOR, CONNECTOR_REFERENCE, AgenticConnectionAdapter
from firefly_weave.contracts.connectors import ConnectionRequest
from firefly_weave.contracts.workers import InstanceRequest, ReleaseRequest, TaskError
from firefly_weave.definitions.models import CatalogError
from firefly_weave.definitions.service import DefinitionService
from firefly_weave.operations.agent_log import AgentLogService
from firefly_weave.runtime.agent_tools import assignment_slots
from firefly_weave.runtime.kernel import workflow as workflow_ir
from firefly_weave.runtime.recovery import RecoveryService
from firefly_weave.step_tests.repository import StepTestRepository
from firefly_weave.step_tests.service import StepTestService
from firefly_weave.workers.leases import TaskService
from firefly_weave.workers.service import WorkerService

pytestmark = pytest.mark.integration
ENDPOINT = "https://api.openai.com/v1"
CANARY = "canary-value-of-a-marked-field"
TOOL_INPUT = {
    "type": "object",
    "properties": {
        "id": {"type": "string"},
        "region": {"type": "string"},
        "token": {"type": "string", "x-secret": True},
    },
    "required": ["id", "region"],
    "additionalProperties": False,
}
TOOL_OUTPUT = {"type": "object", "properties": {"status": {"type": "string"}}}
LOOKUP = {
    "name": "lookup_order",
    "description": "Look up an order's status by its id.",
    "action": "orders-lookup@1.0.0",
    "fixed": {"object": {"region": {"ref": "/input/region"}}},
}
CHANGE = {
    "name": "cancel_order",
    "description": "Cancel an order.",
    "action": "orders-cancel@1.0.0",
    "review": {"assignment": "support-leads"},
}
ORDERS = {"id": "each", "kind": "forEach", "items": {"ref": "/input/orders"}}
WORKFLOW = "support-desk"


def capability(task, effect):
    return TaskCapability(
        taskType=task,
        taskVersion="1.0.0",
        inputSchema=TOOL_INPUT,
        outputSchema=TOOL_OUTPUT,
        sideEffect=effect,
        timeoutSeconds=30,
    )


def tool_action(name, task, effect):
    return {
        "apiVersion": "weave/v1alpha1",
        "kind": "Action",
        "metadata": {"name": name, "version": "1.0.0"},
        "spec": {
            "implementation": {"kind": "worker", "taskType": task, "taskVersion": "1.0.0"},
            "inputSchema": TOOL_INPUT,
            "outputSchema": TOOL_OUTPUT,
            "sideEffect": effect,
            "timeoutSeconds": 30,
        },
    }


def support(**changes):
    return {
        "id": "support",
        "kind": "agent",
        "uses": "weave-agentic-turn@1.0.0",
        "profile": "support",
        "connection": "ai",
        "instructions": {"literal": "You answer order questions."},
        "prompt": {"ref": "/input/message"},
        "tools": [LOOKUP],
        "memory": {"scope": "conversation", "key": {"ref": "/input/customer"}, "ttlSeconds": 3600},
        **changes,
    }


def workflow(*steps, mark=None):
    text_field = {"type": "string", "minLength": 1, **(mark or {})}
    return {
        "apiVersion": "weave/v1alpha1",
        "kind": "Workflow",
        "metadata": {"name": WORKFLOW, "version": "1.0.0"},
        "spec": {
            "inputSchema": {
                "type": "object",
                "required": ["customer", "message", "region", "orders"],
                "properties": {
                    "customer": {"type": "string", "minLength": 1},
                    "message": text_field,
                    "region": {"type": "string"},
                    "orders": {"type": "array", "items": text_field},
                },
            },
            "outputSchema": {},
            "llmProfiles": {
                "support": {
                    "provider": "openai-chat",
                    "model": "fixture",
                    "options": {"max_tokens": 256},
                    "outputSchema": {},
                }
            },
            "connections": {"ai": {"connector": CONNECTOR_REFERENCE}},
            "steps": list(steps) or [support()],
            "output": {"literal": None},
        },
    }


def final(answer="Order A-17 has shipped."):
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
async def agents(services, access_db, provisioned, monkeypatch):
    """Step tests where the turn action, a model connection, two tool actions and a worker for them are ready."""
    sessions, owner, access, _ = access_db
    admin, scopes = provisioned
    scope = scopes[0]
    author_id = await access.create_principal(admin, "application")
    for role in ("developer", "deployer", "operator", "worker", "viewer", "tenant_admin"):
        role_scope = scope.model_copy(update={"environment_id": None}) if role == "developer" else scope
        await access.grant(admin, author_id, Grant(role=role, scope=role_scope))
    author = await access.load_principal(author_id)
    registry = ConnectorRegistry()
    registry.register_descriptor(AGENTIC_DESCRIPTOR, AgenticConnectionAdapter())
    secrets = ScopedSecrets(
        {"env": EnvironmentSecretProvider()}, (SecretGrant(scope, "approved", "env", "WEAVE_CONNECTION_SECRET_TEST"),)
    )
    monkeypatch.setenv("WEAVE_CONNECTION_SECRET_TEST", "private-agent-provider-key")
    graph = services(sessions, registry=registry, secrets=secrets)
    definitions = graph.resolve(DefinitionService)
    connector = await definitions.publish(
        author, scope, "Connector", json.dumps(AGENTIC_DESCRIPTOR.manifest.value), "json", "connector", context=CONTEXT
    )
    revision = await graph.resolve(ConnectionService).create_revision(
        author,
        scope,
        ConnectionRequest(
            name="models",
            connector_version_id=connector.id,
            config={"provider": "openai-chat", "endpoint": ENDPOINT, "secretSlot": "apiKey"},
            secretRef={"apiKey": "approved"},
            allowed_destinations=("https://api.openai.com",),
        ),
        context=CONTEXT,
    )
    workers = graph.resolve(WorkerService)
    release = await workers.register_release(
        author,
        scope,
        ReleaseRequest(
            image_digest="sha256:" + "c" * 64,
            capabilities=[
                turn_capability(),
                capability("orders.lookup", "read_only"),
                capability("orders.cancel", "non_idempotent"),
            ],
            credential_capabilities=[TURN_CAPABILITY],
        ),
        context=CONTEXT,
    )
    for name, document in (
        ("turn", turn_action_definition()),
        ("lookup", tool_action("orders-lookup", "orders.lookup", "read_only")),
        ("cancel", tool_action("orders-cancel", "orders.cancel", "non_idempotent")),
    ):
        await definitions.publish(author, scope, "Action", json.dumps(document), "json", name, context=CONTEXT)
    instance = await workers.register_instance(
        author,
        scope,
        InstanceRequest(release_id=release.id, task_types=[TURN_CAPABILITY, "orders.lookup@1.0.0"], capacity=4),
        context=CONTEXT,
    )
    helper = StepTests(graph.resolve(StepTestService), access, admin, admin, scope, uuid4(), owner)
    tester = await access.create_principal(admin, "application")
    for role in ("developer", "step_tester", "deployer"):
        role_scope = scope.model_copy(update={"environment_id": None}) if role == "developer" else scope
        resources = (str(revision.id),) if role == "deployer" else ()
        await access.grant(admin, tester, Grant(role=role, scope=role_scope, resources=resources))
    helper.tester = await access.load_principal(tester)
    await helper.policy("enabled")
    tasks = graph.resolve(TaskService)

    def request(**changes):
        values = {
            "kind": "agent",
            "step_id": "support",
            "uses": "weave-agentic-turn@1.0.0",
            "profile": "support",
            "input": {"instructions": "You answer order questions.", "prompt": "Where is A-17?"}
            | ({"fixed": {"lookup_order": {"region": "eu"}}} if changes.pop("fixed", True) else {}),
            "connections": {"ai": str(revision.id)},
            "acknowledged_side_effect": "non_idempotent",
            "timeout_seconds": 600,
        }
        values.update(changes)
        return helper.request(**values)

    async def save(document):
        helper.draft = uuid4()
        async with owner() as session, session.begin():
            await session.execute(
                text(
                    "INSERT INTO draft_revisions(id,tenant_id,project_id,revision,document) "
                    "VALUES(:id,:tenant,:project,1,cast(:document AS jsonb))"
                ),
                {
                    "id": helper.draft,
                    "tenant": scope.tenant_id,
                    "project": scope.project_id,
                    "document": json.dumps(document),
                },
            )

    async def start(document=None, *, key=None, **changes):
        await save(document or workflow())
        return await helper.start(helper.tester, request(**changes), key=key or uuid4().hex)

    async def refused(document=None, **changes):
        with pytest.raises(CatalogError) as raised:
            await start(document, **changes)
        assert await helper.nothing_written()
        assert await helper.scalar("SELECT count(*) FROM runs") == 0
        assert await helper.scalar("SELECT count(*) FROM access_audit WHERE action='step_test.start'") == 0
        return raised.value

    async def turn(output=None, *, fail=None):
        """Claim the one ready task and complete it with ``output``, or fail it for good with the code ``fail``."""
        authority = {"actor": author, "scope": scope, "context": CONTEXT}
        async with helper.service.uow.open(scope) as tx:
            [lease] = await tasks.claim(tx, instance.id, 1, **authority)
        async with helper.service.uow.open(scope) as tx:
            if fail is None:
                await tasks.complete(tx, lease.proof, uuid4(), output, **authority)
            else:
                await tasks.fail(
                    tx, lease.proof, TaskError(completion_id=uuid4(), code=fail, outcome="failed"), **authority
                )
        if fail is not None:
            await graph.resolve(RecoveryService).scan(scope, 100, actor=author, context=CONTEXT)
        return lease

    async def view(accepted):
        return await helper.service.read(helper.tester, scope, accepted.id, context=CONTEXT)

    async def places():
        async with helper.service.uow.open(scope, mutation=False) as tx:
            repository = StepTestRepository(tx)
            running, _ = await repository.busy(helper.tester.id, await repository.now())
        return len(running)

    return SimpleNamespace(
        start=start,
        refused=refused,
        turn=turn,
        view=view,
        places=places,
        request=request,
        save=save,
        tests=helper,
        graph=graph,
        author=author,
        scope=scope,
        definitions=definitions,
        connector=connector,
        workers=workers,
    )


async def test_an_agent_runs_alone_with_its_read_only_tool_and_answers_with_its_output(agents):
    accepted = await agents.start()
    assert (accepted.status, accepted.side_effect) == ("running", "non_idempotent")
    lease = await agents.turn(final())
    # The model reads the texts the request carried and only the tool the draft gave it.
    assert [tool["name"] for tool in lease.input["tools"]] == ["lookup_order"]
    view = await agents.view(accepted)
    assert (view.status, view.error, view.omitted) == ("succeeded", None, None)
    assert view.output["result"] == "Order A-17 has shipped." and view.output["turns"] == 1
    assert await agents.places() == 0


async def test_a_step_test_neither_reads_nor_changes_a_live_conversation(agents):
    tests = agents.tests
    key_hash = conversation_key_hash(WORKFLOW, "C-4")
    async with tests.owner() as session, session.begin():
        await session.execute(
            text(
                "INSERT INTO agent_conversations(tenant_id,project_id,environment_id,workflow,key_hash,messages,"
                "version,last_run_id,created_at,updated_at,expires_at) VALUES(:tenant,:project,:environment,"
                ":workflow,:hash,cast(:messages AS jsonb),3,:run,now(),now(),now()+interval '1 hour')"
            ),
            {
                "tenant": agents.scope.tenant_id,
                "project": agents.scope.project_id,
                "environment": agents.scope.environment_id,
                "workflow": WORKFLOW,
                "hash": key_hash,
                "messages": json.dumps([{"role": "user", "content": "earlier"}]),
                "run": uuid4(),
            },
        )
    before = await tests.scalar("SELECT to_jsonb(c) FROM agent_conversations c")
    accepted = await agents.start()
    lease = await agents.turn(final())
    assert [message["role"] for message in lease.input["messages"]] == ["user"]
    assert (await agents.view(accepted)).status == "succeeded"
    assert await tests.scalar("SELECT to_jsonb(c) FROM agent_conversations c") == before
    assert await tests.scalar("SELECT count(*) FROM agent_conversations") == 1
    assert await tests.scalar("SELECT count(*) FROM run_events WHERE type LIKE 'memory%'") == 0


async def test_a_model_that_fails_for_good_ends_the_test_failed_with_its_code_and_frees_its_place(agents):
    accepted = await agents.start()
    await agents.turn(fail="LLM_MODEL_NOT_FOUND")
    view = await agents.view(accepted)
    assert (view.status, view.error and view.error.code) == ("failed", "WV-STEP-LLM_MODEL_NOT_FOUND")
    assert await agents.places() == 0


async def test_cancel_during_a_turn_ends_the_test(agents):
    accepted = await agents.start()
    tests = agents.tests
    authority = {"actor": agents.author, "scope": agents.scope, "context": CONTEXT}
    async with tests.service.uow.open(agents.scope) as tx:
        await agents.graph.resolve(TaskService).claim(tx, (await _instance(tests)), 1, **authority)
    cancelled = await tests.service.cancel(tests.tester, agents.scope, accepted.id, context=CONTEXT)
    assert cancelled.status == "cancelled" and await agents.places() == 0


async def _instance(tests):
    return await tests.scalar("SELECT id FROM worker_instances LIMIT 1")


async def test_a_replay_with_the_same_key_starts_nothing_more(agents):
    first = await agents.start(key="click-agent")
    tests = agents.tests
    again = await tests.start(tests.tester, agents.request(), key="click-agent")
    assert again == first
    assert await tests.scalar("SELECT count(*) FROM test_activation_details") == 1


async def test_an_agent_test_without_the_acknowledgement_is_asked_to_confirm(agents):
    refused = await agents.refused(acknowledged_side_effect=None)
    assert (refused.status, refused.code) == (409, "WV-STEPTEST-CONFIRM")
    assert refused.result["side_effect"] == "non_idempotent"
    # Acknowledging what the turn action itself does isn't enough.
    refused = await agents.refused(acknowledged_side_effect="idempotent")
    assert (refused.status, refused.code) == (409, "WV-STEPTEST-CONFIRM")


async def test_an_agent_test_on_a_local_model_without_the_acknowledgement_is_asked_to_confirm_too(agents):
    from firefly_weave import private_origins as po

    origin = "http://ollama:11434"
    origins = po.PrivateOrigins(platform=po.PLATFORM).with_entries(
        [po.PrivateOrigin(origin=origin, purpose="model", networks=("10.246.27.0/24",), credentials="none")]
    )
    with po.installed(origins):
        local = await agents.graph.resolve(ConnectionService).create_revision(
            agents.author,
            agents.scope,
            ConnectionRequest(
                name="local-models",
                connector_version_id=agents.connector.id,
                config={"provider": "openai-chat", "endpoint": origin + "/v1", "secretSlot": "apiKey"},
                secretRef={"apiKey": "no-credential"},
                allowed_destinations=(origin,),
            ),
            context=CONTEXT,
        )
        tests = agents.tests
        await tests.access.grant(
            tests.admin, tests.tester.id, Grant(role="deployer", scope=agents.scope, resources=(str(local.id),))
        )
        tests.tester = await tests.access.load_principal(tests.tester.id)
        refused = await agents.refused(connections={"ai": str(local.id)}, acknowledged_side_effect=None)
    assert (refused.status, refused.code) == (409, "WV-STEPTEST-CONFIRM")
    assert refused.result["side_effect"] == "non_idempotent"


async def test_a_tool_pinned_to_a_release_that_doesnt_offer_its_digest_writes_nothing(agents):
    def release(digit, capability, credentials=()):
        return ReleaseRequest(
            image_digest="sha256:" + digit * 64, capabilities=[capability], credential_capabilities=list(credentials)
        )

    # No release here can offer the tool's task with another digest: its contract can't change.
    changed = capability("orders.lookup", "read_only").model_copy(update={"timeout_seconds": 60})
    with pytest.raises(CatalogError) as conflict:
        await agents.workers.register_release(agents.author, agents.scope, release("d", changed), context=CONTEXT)
    assert conflict.value.message == "Immutable task contract conflict"
    other = await agents.workers.register_release(
        agents.author, agents.scope, release("e", capability("orders.audit", "read_only")), context=CONTEXT
    )
    refused = await agents.refused(releases={"orders.lookup@1.0.0": str(other.id)})
    assert (refused.status, refused.code) == (422, "WV-STEPTEST-RELEASE")
    # Only the tool's task is asked about, and only the release that offers it as the draft pins it.
    [(task, [offered])] = refused.result["choices"].items()
    assert task == "orders.lookup@1.0.0" and offered["id"] != str(other.id)


async def test_a_tool_that_changes_data_writes_nothing_and_says_which_tool(agents):
    refused = await agents.refused(workflow(support(tools=[LOOKUP, CHANGE])))
    assert (refused.status, refused.code, refused.result) == (
        422,
        "WV-STEPTEST-AGENT-TOOL",
        {"tools": {"cancel_order": "changes_data"}},
    )


async def test_a_read_only_tool_a_person_reviews_writes_nothing_and_one_with_only_a_reviewer_runs(agents):
    reviewed = {**LOOKUP, "approval": "required", "review": {"assignment": "support-leads"}}
    refused = await agents.refused(workflow(support(tools=[reviewed])))
    assert (refused.code, refused.result) == ("WV-STEPTEST-AGENT-TOOL", {"tools": {"lookup_order": "reviewed"}})
    named = {**LOOKUP, "review": {"assignment": "support-leads"}}
    accepted = await agents.start(workflow(support(tools=[named], review={"assignment": "support-leads"})))
    assert accepted.status == "running"
    stored = await agents.tests.scalar("SELECT artifact FROM definition_versions WHERE test")
    # A review that no call waits for names nobody, so the copy pins no assignment.
    assert assignment_slots(workflow_ir(import_artifact(stored))) == set()


async def test_a_tool_that_compiles_to_another_action_than_the_draft_names_writes_nothing(agents, monkeypatch):
    from firefly_weave.step_tests import service

    real = service.agent_tool_pins

    def elsewhere(step, catalog):
        # The draft's catalog names another digest than the compiled copy pins for each tool.
        pins, refused = real(step, catalog)
        return {name: "sha256:" + "0" * 64 for name in pins}, refused

    monkeypatch.setattr(service, "agent_tool_pins", elsewhere)
    refused = await agents.refused()
    assert (refused.status, refused.code, refused.result) == (
        422,
        "WV-STEPTEST-AGENT-TOOL",
        {"tools": {"lookup_order": "unresolved"}},
    )


async def test_tool_mocks_and_real_tools_are_refused(agents):
    for changes in ({"tool_mocks": {"lookup_order": {}}}, {"real_tools": ["lookup_order"]}):
        refused = await agents.refused(**changes)
        assert (refused.status, refused.code) == (422, "WV-STEPTEST-KIND"), changes


def reading(field, route):
    """The steps around the agent whose field reads the marked message."""
    value = {"ref": "/input/message"}
    if field == "fixed":
        tool = {**LOOKUP, "fixed": {"object": {"region": value}}}
        changes = {"tools": [tool]}
    else:
        changes = {field: value}
    if route == "transform":
        copied = {"id": "copy", "kind": "transform", "value": {"object": {"value": {"ref": "/input/message"}}}}
        inner = {"ref": "/steps/copy/output/value"}
        if field == "fixed":
            changes = {"tools": [{**LOOKUP, "fixed": {"object": {"region": inner}}}]}
        else:
            changes = {field: inner}
        return [copied, support(**changes)]
    if route == "loop":
        if field == "fixed":
            changes = {"tools": [{**LOOKUP, "fixed": {"object": {"region": {"ref": "/item"}}}}]}
        else:
            changes = {field: {"ref": "/item"}}
        memory = {"memory": {"scope": "step"}}
        return [{**ORDERS, "body": {"steps": [support(**changes, **memory)], "output": {"literal": None}}}]
    return [support(**changes)]


async def test_an_agent_whose_texts_or_fixed_values_read_a_value_marked_secret_writes_nothing(agents):
    for mark in ({"x-secret": True}, {"writeOnly": True}):
        for field in ("instructions", "prompt", "context", "fixed"):
            for route in ("direct", "transform", "loop"):
                # The marked value itself is in the request, as a person would send it.
                sent = {"instructions": CANARY, "prompt": CANARY, "fixed": {"lookup_order": {"region": CANARY}}}
                if field == "context":
                    sent["context"] = CANARY
                refused = await agents.refused(workflow(*reading(field, route), mark=mark), input=sent)
                assert (refused.status, refused.code) == (422, "WV-STEPTEST-DRAFT"), (mark, field, route)
                assert CANARY not in json.dumps(refused.result)


BROKEN = {
    "an unfinished step it reads": [
        {"id": "before", "kind": "action", "uses": "", "with": {"literal": {}}},
        support(context={"ref": "/steps/before/output"}),
    ],
    "an unknown field": [{**support(), "bogus": 1}],
    "an unknown kind": [{"id": "before", "kind": "nope"}, support(context={"ref": "/steps/before/output"})],
    "a duplicate ID": [support(), support()],
    "an action it reads that isn't published": [
        {"id": "before", "kind": "action", "uses": "orders-lookup@9.0.0", "with": {"literal": {}}},
        support(context={"ref": "/steps/before/output"}),
    ],
}


@pytest.mark.parametrize("problem", BROKEN)
async def test_a_broken_draft_writes_nothing(agents, problem):
    steps = BROKEN[problem]
    sent = {"instructions": "Help", "prompt": "Where?", "fixed": {"lookup_order": {"region": "eu"}}}
    if any("context" in step for step in steps):
        sent["context"] = "Earlier"
    refused = await agents.refused(workflow(*steps), input=sent)
    expected = (404, "WV-NOT-FOUND") if problem == "a duplicate ID" else (422, "WV-STEPTEST-DRAFT")
    assert (refused.status, refused.code) == expected


async def test_a_model_the_ai_policy_doesnt_approve_writes_nothing(agents):
    agents.definitions.ai_policy = approving("another")
    refused = await agents.refused()
    assert (refused.status, refused.code) == (422, "WV-ACTIVATION-AI-MODEL")
    agents.definitions.ai_policy = approving("fixture")
    assert (await agents.start()).status == "running"


async def test_an_agent_on_an_authors_copy_of_the_turn_action_writes_nothing(agents):
    copied = turn_action_definition()
    copied["metadata"]["name"] = "my-turn"
    await agents.definitions.publish(
        agents.author, agents.scope, "Action", json.dumps(copied), "json", "my-turn", context=CONTEXT
    )
    refused = await agents.refused(workflow(support(uses="my-turn@1.0.0")), uses="my-turn@1.0.0")
    # Its compile refuses it first; the reserved check of an activation stands behind it.
    assert (refused.status, refused.code) == (422, "WV-STEPTEST-KIND")


async def test_a_fixed_value_for_a_field_marked_secret_is_refused(agents):
    secret = {**LOOKUP, "fixed": {"object": {"region": {"ref": "/input/region"}, "token": {"literal": "x"}}}}
    refused = await agents.refused(
        workflow(support(tools=[secret])),
        input={
            "instructions": "Help",
            "prompt": "Where?",
            "fixed": {"lookup_order": {"region": "eu", "token": CANARY}},
        },
    )
    assert (refused.status, refused.code) == (422, "WV-SCHEMA-SECRET_VALUE")
    assert CANARY not in json.dumps(refused.result)


async def test_a_disabled_test_policy_refuses_an_agent_test(agents):
    await agents.tests.policy("disabled")
    refused = await agents.refused()
    assert (refused.status, refused.code) == (403, "WV-STEPTEST-DISABLED")


async def test_a_step_tester_without_run_read_cant_read_its_agent_log(agents):
    accepted = await agents.start()
    await agents.turn(final())
    with pytest.raises(AccessDenied):
        await agents.graph.resolve(AgentLogService).read(
            agents.tests.tester, agents.scope, accepted.run_id, "support", limit=1, cursor=None, context=CONTEXT
        )
