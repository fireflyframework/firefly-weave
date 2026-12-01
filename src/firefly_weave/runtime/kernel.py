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

"""Deterministic graph transitions with lexical branches and run-wide incident barriers."""

from collections.abc import Iterable, Mapping
from copy import deepcopy
from dataclasses import dataclass
from datetime import datetime, timedelta
from types import MappingProxyType
from typing import Literal, cast
from uuid import UUID

from pydantic import Field

from firefly_weave.compiler.api import CompiledArtifact
from firefly_weave.compiler.calls import BUSINESS_KEY_SCHEMA, CALL_ERROR_SCHEMA, call_output_schema
from firefly_weave.compiler.decision_tables import DecisionFailure, evaluate_decision_table
from firefly_weave.compiler.expressions import DEFAULT_LIMITS, ExpressionFailure, evaluate, measure_value, value_shape
from firefly_weave.compiler.ir import (
    ActionNode,
    AgentNode,
    BranchOutputNode,
    CallWorkflowNode,
    DecisionTableNode,
    EndNode,
    FailNode,
    ForEachNode,
    HandlesErrors,
    HumanTaskNode,
    IRNode,
    JoinNode,
    Node,
    ParallelNode,
    SignalNode,
    StartNode,
    SwitchNode,
    TransactionNode,
    TransformNode,
    WaitNode,
    WorkflowIR,
)
from firefly_weave.compiler.schemas import validate_payload
from firefly_weave.compiler.work import stop_if_abandoned
from firefly_weave.contracts.agent_conversations import conversation_key_hash, usable_conversation_key
from firefly_weave.contracts.agent_turns import TurnOutput
from firefly_weave.contracts.ai import AI_ERRORS
from firefly_weave.contracts.definitions import ActionDefinition, ContractModel, WorkerImplementation, load_definition
from firefly_weave.contracts.instance_keys import InvalidInstanceKey, node_of
from firefly_weave.contracts.limits import Limits
from firefly_weave.contracts.step_errors import HANDLED_KERNEL_CODES, StepOutcome, confirmable, step_error
from firefly_weave.contracts.transactions import (
    HOLD_MARGIN_SECONDS,
    IN_DOUBT_CODES,
    TRANSACTION_MESSAGES,
    TransactionState,
    UndoPhase,
    must_say,
    phase_key,
    split_phase,
    undo_context,
)
from firefly_weave.contracts.values import JsonObject, JsonValue
from firefly_weave.runtime.agent_tools import (
    REVIEW_DECISIONS,
    TOOL_TARGETS,
    AgentKeyRef,
    agent_key,
    review_form,
    review_intent,
)
from firefly_weave.runtime.agents import (
    ActivationValues,
    AgentEffects,
    UnsupportedRules,
    activate,
    append_memory,
    budget_granted,
    call_key,
    loaded_entries,
    memory_loaded,
    parse_agent_key,
    review_decided,
    review_key,
    tool_failed,
    tool_resolved,
    turn_completed,
    turn_key,
)
from firefly_weave.runtime.capacity import (
    ADMISSION_OUTPUT_BYTES,
    ADMISSION_REDUCTIONS,
    LOOP_TURN_UNITS,
    MAX_INTENTS,
    MAX_REDUCTIONS,
    STATE_BYTES,
    TERMINAL_STATE_BYTES,
    TRANSITION_BYTES,
    GrowingContainers,
    RuntimeCapacityError,
    admit_transition,
    capacity_failures,
    growing_containers,
    logical_size,
)
from firefly_weave.runtime.control import (
    available,
    bindings,
    branch_key,
    enclosing_suffix,
    frame,
    frame_key,
    frame_suffix,
    iteration_suffix,
    joined_output,
    loop_scope,
    loop_suffix,
)
from firefly_weave.runtime.models import (
    AgentFailure,
    AgentState,
    BranchState,
    CallIntent,
    ControlCommand,
    Deadline,
    HumanTaskIntent,
    IncidentState,
    JoinState,
    LoopState,
    MemoryIntent,
    ParticipantRecord,
    RunEnding,
    RunState,
    RuntimeEvent,
    StepChange,
    TaskIntent,
    TaskTransaction,
    TransactionCause,
    TransactionRecord,
    Transition,
)
from firefly_weave.runtime.transactions import (
    HELD_CODE,
    HELD_INCIDENT,
    HELD_NODE,
    IN_PROGRESS,
    STEP_FAILURE_CODES,
    STUCK,
    TRANSACTION_RULES,
    UNDOABLE,
    UNSETTLED,
    TransactionShapes,
    closes_with_step,
    deadline_key,
    doubted_steps,
    fold,
    in_transaction,
    incident_transaction,
    leftover,
    open_doubts,
    participant_index,
    settlement_event,
    shapes,
    split_deadline,
    step_of,
    undo_scope,
)


class KernelError(ValueError):
    pass


# Run statuses after which a run accepts no further work.
RUN_TERMINAL = frozenset({"succeeded", "failed", "cancelled", "timed_out"})

# Loop outputs are collected under the default payload budget, like every evaluated value.
LOOP_OUTPUT_BYTES = DEFAULT_LIMITS.max_payload_bytes


def checked_deadline(timestamp: datetime, duration_seconds: int) -> datetime:
    try:
        return timestamp + timedelta(seconds=duration_seconds)
    except OverflowError as error:
        raise KernelError("WV-RUNTIME-DEADLINE-RANGE") from error


def deadline_order(node_id: str, due: datetime, duration_nodes: set[str]) -> tuple[int, datetime, str]:
    """Shared observed-due arbitration: run timeout, signal timeout, then duration.

    ``node_id`` is a deadline's instance key and ``duration_nodes`` holds static step IDs.
    """
    return (0 if node_id == "@run" else 2 if node_of(node_id) in duration_nodes else 1, due, node_id)


def duration_steps(ir: WorkflowIR) -> set[str]:
    """Steps whose deadlines elapse and continue the run: duration waits, loops resuming after a yield, the hold
    and settle deadlines of transactions, and an AI agent's own deadline and its reviews'."""
    return {node.id for node in ir.graph.nodes if isinstance(node, (WaitNode, ForEachNode, TransactionNode, AgentNode))}


def unsettled(state: RunState) -> bool:
    """Whether a transaction of the run still holds work, so the run cannot end yet."""
    return any(record.status in UNSETTLED for record in state.transactions.values())


def workflow(artifact: CompiledArtifact) -> WorkflowIR:
    ir = WorkflowIR.model_validate(artifact.executable)
    return ir


# A step failure's outcome from its event; a step without the field reports an effect that may have happened.
STEP_OUTCOMES: frozenset[StepOutcome] = frozenset({"not_started", "failed", "unknown"})


def error_policy(ir: WorkflowIR, key: str) -> str:
    """What the final failure of the step instance ``key`` does: ``stop``, ``continue`` or ``errorOutput``."""
    node = next((node for node in ir.graph.nodes if node.id == node_of(key)), None)
    if isinstance(node, AgentNode) and (parsed := parse_agent_key(key)) is not None and parsed.call is not None:
        # A tool call's final failure goes to its agent, which hands it to the model or fails by its setting.
        return "continue"
    if isinstance(node, HandlesErrors) and node.on_error is not None:
        return node.on_error
    return "stop"


def runs_model(ir: WorkflowIR, key: str) -> bool:
    """Whether the step instance ``key`` is a task that runs an AI model: an AI agent's turn, or an AI step.

    Only such a task's incident can be first reported as the model's own code: a tool call, a review or an undo action
    runs no model, whatever its worker reports.
    """
    node = next((node for node in ir.graph.nodes if node.id == node_of(key)), None)
    if isinstance(node, AgentNode):
        parsed = parse_agent_key(key)
        return parsed is not None and parsed.call is None and not parsed.review
    return isinstance(node, ActionNode) and node.llm_profile is not None and split_phase(key) is None


def ambiguous(ir: WorkflowIR, node: Node) -> bool:
    """Whether an unknown outcome of this step must stop the run: an action that is never retried and changes data."""
    if not isinstance(node, ActionNode):
        return False
    dependency = next(d for d in ir.dependencies if d.digest == node.dependency and d.kind == "Action")
    return cast(JsonObject, dependency.document["spec"])["sideEffect"] == "non_idempotent"


class ContextShapes:
    """Shapes of context parts that repeat across a loop's iterations (the input, values visible at the loop).

    Each part is measured once per transition instead of once per evaluation, which keeps loop work linear in the
    number of elements. Entries keep their part alive, so an identity is never reused while it is cached.
    """

    def __init__(self, limits: Limits = DEFAULT_LIMITS) -> None:
        self.limits = limits
        self.parts: dict[int, tuple[object, tuple[int, int]]] = {}

    def shape(self, value: object) -> tuple[int, int]:
        cached = self.parts.get(id(value))
        if cached is not None and cached[0] is value:
            return cached[1]
        shape = value_shape(value, limits=self.limits)
        if len(self.parts) >= 4096:
            self.parts.clear()
        self.parts[id(value)] = (value, shape)
        return shape

    def check(self, context: JsonObject) -> None:
        """Apply the node and depth budgets of measuring the whole context, from the shapes of its parts."""
        limits = self.limits
        total = 1

        def add(value: object, depth: int) -> None:
            nonlocal total
            nodes, height = self.shape(value)
            if height and depth + height > limits.max_depth:
                raise ExpressionFailure("RESOURCE_LIMIT")
            total += nodes

        for name, value in context.items():
            if name in {"steps", "loops"}:
                # The steps and loops objects nest to depth 2 and each loop scope to depth 3, even when empty.
                if limits.max_depth < 2 or (name == "loops" and value and limits.max_depth < 3):
                    raise ExpressionFailure("RESOURCE_LIMIT")
                total += 1
                for child in cast(JsonObject, value).values():
                    if name == "steps":
                        add(child, 2)
                    else:
                        total += 2
                        add(cast(JsonObject, child)["item"], 3)
            else:
                add(value, 1)
        if total > limits.max_document_nodes:
            raise ExpressionFailure("RESOURCE_LIMIT")


@dataclass(frozen=True)
class PreparedWorkflow:
    """Read-only reduction context, rebuilt from the artifact after cursor restore."""

    ir: WorkflowIR
    nodes: Mapping[str, IRNode]
    successors: Mapping[str, str]
    # Per loop: the nodes inside its body, the intents its body can issue in one event, and whether the body
    # holds blocks of its own.
    body_sizes: Mapping[str, int]
    body_intents: Mapping[str, int]
    nested_blocks: frozenset[str]
    contexts: ContextShapes
    transactions: TransactionShapes | None = None


def completes(ir: WorkflowIR, block: TransactionNode) -> bool:
    """Whether a transaction's block can complete. Nothing follows one whose every way through reaches a fail step."""
    return any(node.id == block.join and isinstance(node, JoinNode) and node.completes for node in ir.graph.nodes)


def prepare(artifact: CompiledArtifact) -> PreparedWorkflow:
    ir = workflow(artifact)
    sizes: dict[str, int] = {}
    intents: dict[str, int] = {}
    nested: set[str] = set()
    for loop in ir.graph.nodes:
        if isinstance(loop, ForEachNode):
            inner = [*loop.scope, loop.id, "body"]
            body = [node for node in ir.graph.nodes if node.scope[: len(inner)] == inner]
            sizes[loop.id] = len(body)
            # A task, a deadline, or a human task and its expiry deadline; and the yield deadline of each nested
            # loop. A nested loop instance starts at most one iteration and one yield past the event's budget, and
            # its enclosing iteration's reservation covers both.
            intents[loop.id] = sum(
                2 if isinstance(node, HumanTaskNode) else 1
                for node in body
                if isinstance(node, (ActionNode, WaitNode, SignalNode, HumanTaskNode, ForEachNode, CallWorkflowNode))
            )
            if any(
                isinstance(node, (SwitchNode, ParallelNode, ForEachNode, TransactionNode))
                or (isinstance(node, HandlesErrors) and node.error_target is not None)
                for node in body
            ):
                nested.add(loop.id)
    nodes = {node.id: node for node in ir.graph.nodes}
    for block in ir.graph.nodes:
        if isinstance(block, TransactionNode) and block.on_error == "continue" and not completes(ir, block):
            # There is no step to continue with: its failures count as without the setting.
            nodes[block.id] = block.model_copy(update={"on_error": None})
    return PreparedWorkflow(
        ir=ir,
        nodes=MappingProxyType(nodes),
        successors=MappingProxyType({edge.source: edge.target for edge in ir.graph.edges if edge.kind == "next"}),
        body_sizes=MappingProxyType(sizes),
        body_intents=MappingProxyType(intents),
        nested_blocks=frozenset(nested),
        contexts=ContextShapes(),
        transactions=shapes(ir),
    )


def validate(ir: WorkflowIR, schema: JsonObject, value: JsonValue) -> None:
    measure_value(value)
    bundle = {d.reference: d.document for d in ir.dependencies if d.kind == "Schema"}
    issues = validate_payload(schema, value, bundle)
    if issues:
        raise KernelError(issues[0].code)


def action_schemas(
    ir: WorkflowIR, definition: ActionDefinition, direction: str, *, node: ActionNode | None = None
) -> list[JsonObject]:
    primary = definition.spec.input_schema if direction == "input" else definition.spec.output_schema
    implementation = definition.spec.implementation
    if isinstance(implementation, WorkerImplementation):
        reference = f"{implementation.task_type}@{implementation.task_version}"
        document = next(d.document for d in ir.dependencies if d.kind == "TaskCapability" and d.reference == reference)
        secondary = cast(JsonObject, document[direction + "Schema"])
    else:
        document = next(
            d.document for d in ir.dependencies if d.kind == "Connector" and d.reference == implementation.uses
        )
        descriptor = cast(
            JsonObject, cast(JsonObject, cast(JsonObject, document["spec"])["actions"])[implementation.action]
        )
        secondary = cast(JsonObject, descriptor[direction + "Schema"])
    schemas = [primary, secondary]
    if direction == "output" and node is not None and node.llm_profile is not None:
        from firefly_weave.compiler.llm import llm_output_schema

        schemas.append(llm_output_schema(node.llm_profile.model_dump(mode="json", by_alias=True)))
    return schemas


def called_workflow(ir: WorkflowIR, node: CallWorkflowNode) -> tuple[str, JsonObject]:
    """The reference and the definition spec of the workflow version a call starts, from its interface dependency."""
    dependency = next(d for d in ir.dependencies if d.kind == "Workflow" and d.digest == node.dependency)
    return dependency.reference, cast(JsonObject, dependency.document["spec"])


def call_result(ir: WorkflowIR, node: CallWorkflowNode, data: JsonObject) -> tuple[JsonValue, JsonObject | None]:
    """What a ``call_completed`` event gives its call step: ``(output, None)``, or ``(None, failure)`` to fail the run.

    The output is any JSON value the called workflow may return, null included, so only the failure says the run
    fails with the child: a failed child of a call that stops on failure, as its code and message.
    The child's output is validated against the called workflow's own output schema before it is used or wrapped
    in the envelope of a call that continues on failure; error objects carry a code and a message.
    """
    output_schema = cast(JsonObject, called_workflow(ir, node)[1]["outputSchema"])
    return call_outcome(ir, output_schema, node.mode, node.on_failure, data)


def call_outcome(
    ir: WorkflowIR, output_schema: JsonObject, mode: str, on_failure: str | None, data: JsonObject
) -> tuple[JsonValue, JsonObject | None]:
    """``call_result`` for any waiting call: the callee's output schema and the call's settings, without a node."""
    value = data.get("output")
    if data.get("reconciled") is True:
        # An operator's reconciled result: the called workflow's output, or the whole envelope when it continues.
        validate(ir, call_output_schema(mode, on_failure, output_schema), value)
        return value, None
    status, child = data.get("status"), data.get("child_run_id")
    if not isinstance(child, str):
        raise KernelError("WV-RUNTIME-EVENT")
    if status == "succeeded":
        validate(ir, output_schema, value)
        if on_failure != "continue":
            return value, None
        envelope: JsonObject = {"status": status, "runId": child, "output": value}
    elif status in {"failed", "cancelled", "timed_out"}:
        validate(ir, CALL_ERROR_SCHEMA, value)
        if on_failure != "continue":
            if status != "failed":
                raise KernelError("WV-RUNTIME-EVENT")
            return None, cast(JsonObject, value)
        envelope = {"status": status, "runId": child, "error": value}
    else:
        raise KernelError("WV-RUNTIME-EVENT")
    validate(ir, call_output_schema(mode, on_failure, output_schema), envelope)
    return envelope, None


def validate_action(
    ir: WorkflowIR,
    definition: ActionDefinition,
    direction: str,
    value: JsonValue,
    *,
    node: ActionNode | None = None,
) -> None:
    for schema in action_schemas(ir, definition, direction, node=node):
        validate(ir, schema, value)


def read_reconciliation(
    transaction: TransactionRecord, value: object, *, complete: bool
) -> tuple[Literal["completed", "compensated"], dict[str, str], JsonValue]:
    """A person's reconciliation record of a transaction, checked against its steps. ``complete`` is the second rules'
    reading: it leaves the steps the record leaves out to ``unsaid_steps``, and a reservation of a transaction that
    completed was confirmed, never only done."""
    if not isinstance(value, dict) or value.get("as") not in {"completed", "compensated"}:
        raise KernelError("WV-RUNTIME-OUTPUT")
    if set(value) - {"as", "participants", "blockOutput"}:
        raise KernelError("WV-RUNTIME-OUTPUT")
    ending = cast(Literal["completed", "compensated"], value["as"])
    known = {item.key: item for item in transaction.participants}
    outcomes: dict[str, str] = {}
    entries = value.get("participants", [])
    if not isinstance(entries, list):
        raise KernelError("WV-RUNTIME-OUTPUT")
    allowed = {"completed": {"confirmed", "done"}, "compensated": {"undone"}}[ending]
    for entry in entries:
        if not isinstance(entry, dict) or set(entry) != {"instance_key", "outcome"}:
            raise KernelError("WV-RUNTIME-OUTPUT")
        name, outcome = entry["instance_key"], entry["outcome"]
        if not isinstance(name, str) or name not in known or name in outcomes or outcome not in allowed:
            raise KernelError("WV-RUNTIME-OUTPUT")
        if outcome == "confirmed" and known[name].mode != "reserve":
            raise KernelError("WV-RUNTIME-OUTPUT")
        if complete and outcome == "done" and known[name].mode == "reserve":
            raise KernelError("WV-RUNTIME-OUTPUT")
        outcomes[name] = cast(str, outcome)
    if not complete and any(item.status in STUCK and item.key not in outcomes for item in transaction.participants):
        # Every step that couldn't finish needs a person's word on what happened to it.
        raise KernelError("WV-RUNTIME-OUTPUT")
    if (ending == "completed") != ("blockOutput" in value):
        raise KernelError("WV-RUNTIME-OUTPUT")
    output = cast(JsonValue, value.get("blockOutput"))
    if ending == "completed":
        measure_value(output)
    return ending, outcomes, output


def unsaid_steps(transaction: TransactionRecord, value: object, doubted: frozenset[str]) -> list[str]:
    """The steps a reconciliation record leaves out although a person must say what happened to them, in the order
    they were registered. A record of another shape leaves nothing out: its shape is what's wrong."""
    try:
        ending, outcomes, _ = read_reconciliation(transaction, value, complete=True)
    except ValueError:
        return []
    return [
        item.key
        for item in transaction.participants
        if item.key not in outcomes and must_say(ending, item.mode, item.status, item.key in doubted)
    ]


def check_reconciliation(
    transaction: TransactionRecord, value: object, *, complete: bool, doubted: frozenset[str]
) -> tuple[str, dict[str, str], JsonValue]:
    """Check a person's reconciliation record against a transaction: how it ended, each named step's outcome, and the
    block output (required when it completed, refused when it was undone).

    A ``complete`` record names every step whose end a person must state (``doubted`` are the steps with an open
    incident in doubt) and raises ``KernelError("WV-TXN-RECONCILE-INCOMPLETE")`` otherwise; under the first rules,
    which recorded histories keep, it names every step that couldn't finish. ``completed`` admits ``confirmed``
    (reservations only) and ``done``, ``compensated`` only ``undone``. A record that doesn't fit raises
    ``KernelError("WV-RUNTIME-OUTPUT")``.
    """
    ending, outcomes, output = read_reconciliation(transaction, value, complete=complete)
    if complete and unsaid_steps(transaction, value, doubted):
        raise KernelError("WV-TXN-RECONCILE-INCOMPLETE")
    return ending, outcomes, output


def block_output(ir: WorkflowIR, node: TransactionNode, value: JsonValue, *, goes_on: bool) -> None:
    """Validate an output a person gave a transaction's block against the block's own output schema.

    A run that ``goes_on`` after the block needs a step after it, which a block that can never complete doesn't have.
    """
    if goes_on and not completes(ir, node):
        raise KernelError("WV-RUNTIME-OUTPUT")
    for item in ir.guards:
        if item.path == f"{node.path}/output" and item.purpose == "branch_output":
            validate(ir, ir.schemas[item.schema_ref], value)


class KernelCursor(ContractModel):
    """One atomic event's checkpoint and serializable continuation; never a Python stack."""

    origin: RunState
    event: RuntimeEvent
    result: Transition
    ready: list[str] = Field(default_factory=list)
    admitted: bool = False
    done: bool = False
    current: str | None = None
    # Loop work this event has started (LOOP_TURN_UNITS), and the intents the iterations it started may issue
    # (at most MAX_INTENTS // 2); both reset per event.
    turn_units: int = Field(default=0, ge=0, exclude_if=lambda v: not v)
    turn_intents: int = Field(default=0, ge=0, exclude_if=lambda v: not v)
    # Steps whose evaluation or result failed in an earlier pass of this event, with the failure code: the event is
    # reduced again, and each of them fails as its onError setting says, or fails its transaction, instead of being
    # evaluated.
    failing: dict[str, str] = Field(default_factory=dict, exclude_if=lambda v: not v)
    # What the event's result has released so far: a result's released records are never stored, and a cursor is. Empty
    # between events.
    released: dict[str, TransactionRecord] = Field(default_factory=dict, exclude_if=lambda v: not v)


def begin(state: RunState, event: RuntimeEvent, artifact: CompiledArtifact | None) -> KernelCursor:
    """Prepare without admitting the event or evaluating any node."""
    return KernelCursor(
        origin=state.model_copy(deep=True),
        event=event.model_copy(deep=True),
        result=Transition(state=state.model_copy(deep=True)),
    )


def transition(state: RunState, event: RuntimeEvent, artifact: CompiledArtifact | None) -> Transition:
    """Reduce one event. A caller that left ends it between its parts, without a result (stop_if_abandoned)."""
    # A run whose transactions still hold work ends only after they settle: its stop is ordinary work.
    # A cancel that skips undoing force-ends the run's transactions and stops it: it is terminal control too.
    skipping = event.type == "cancelled" and event.data.get("skip_undo") is True
    if event.type in {"cancelled", "timed_out"} and (not unsettled(state) or skipping):
        # An allocation-limited retained state can still use terminal control.
        # The service falls back to bounded SQL persistence if this ceiling is exceeded.
        token = capacity_failures.set(None)
        try:
            size = logical_size(state, TERMINAL_STATE_BYTES)
            stop_if_abandoned()
            cursor = begin(state, event, artifact)
            stop_if_abandoned()
            prepared = prepare(artifact) if artifact is not None and not state.unavailable else None
            cursor = _advance_owned(cursor, prepared)
            if (
                not cursor.done
                or cursor.result.steps
                or any(
                    not isinstance(command, ControlCommand)
                    or command.kind
                    not in {"revoke_leases", "terminate", *(("transaction", "settle") if skipping else ())}
                    for command in cursor.result.commands
                )
            ):
                raise KernelError("WV-RUNTIME-TERMINAL")
            logical_size(cursor.result, size + 32768 + 3 * (len(state.branches) + len(state.joins) + len(state.loops)))
            return cursor.result
        finally:
            capacity_failures.reset(token)
    logical_size(state, STATE_BYTES)
    stop_if_abandoned()
    cursor = begin(state, event, artifact)
    reductions = unadmitted = output_bytes = measured = 0
    stop_if_abandoned()
    prepared = prepare(artifact) if artifact is not None and not state.unavailable else None
    # The event's steps and commands, and each loop's elements and outputs, only grow while it is reduced.
    growing = GrowingContainers()
    for container in (cursor.result.steps, cursor.result.commands, cursor.result.state.input):
        if isinstance(container, (list, dict)):
            growing.add(container)
    for loop in cursor.result.state.loops.values():
        growing.add(loop.items)
        growing.add(loop.outputs)
    tracking = growing_containers.set(growing)
    try:
        while not cursor.done:
            reductions += 1
            if reductions > MAX_REDUCTIONS:
                raise RuntimeCapacityError()
            cursor = _advance_owned(cursor, prepared, operational=True)
            # Admission walks the whole transition, so it is amortized: at the final checkpoint, and earlier once
            # enough reductions or new step output have accumulated. Only where a capacity error surfaces can move.
            unadmitted += 1
            stop_if_abandoned()
            changes = cursor.result.steps
            for change in changes[measured:]:
                output_bytes += logical_size(change.output, TRANSITION_BYTES)
            measured = len(changes)
            if cursor.done or unadmitted >= ADMISSION_REDUCTIONS or output_bytes >= ADMISSION_OUTPUT_BYTES:
                stop_if_abandoned()
                admit_transition(cursor.result)
                stop_if_abandoned()
                unadmitted = output_bytes = 0
    finally:
        growing_containers.reset(tracking)
    return cursor.result


def ends_now(state: RunState, event: RuntimeEvent) -> bool:
    """Whether the event ends the run without computing another step of it, so a request may always send it."""
    if event.type == "cancelled" and event.data.get("skip_undo") is True:
        return True
    stops = event.type in {"cancelled", "timed_out"} or (
        event.type == "incident_resolved" and event.data.get("kind") == "terminate"
    )
    return stops and not unsettled(state)


async def transition_async(state: RunState, event: RuntimeEvent, artifact: CompiledArtifact | None) -> Transition:
    from firefly_weave.operations.execution import execute_pure

    return await execute_pure(
        lambda: transition(state, event, artifact),
        control=event.type in {"cancelled", "timed_out"},
        limited=not ends_now(state, event),
    )


def advance(cursor: KernelCursor, artifact: CompiledArtifact | None) -> KernelCursor:
    """Reduce one boundary without mutating any previously returned cursor."""
    if cursor.done:
        raise KernelError("WV-RUNTIME-CURSOR-DONE")
    prepared = prepare(artifact) if artifact is not None and not cursor.origin.unavailable else None
    owned = cursor.model_copy(update={"result": cursor.result.model_copy(deep=True)})
    return _advance_owned(owned, prepared)


def _advance_owned(
    cursor: KernelCursor, prepared: PreparedWorkflow | None, *, operational: bool = False
) -> KernelCursor:
    """Reduce one boundary in an exclusively owned result; origin remains independent.

    Production owns its entire drain. Simulator commands copy their entry checkpoint
    before entering here, so failures can restore it without per-boundary deep copies.
    """
    stop_if_abandoned()
    if cursor.done:
        raise KernelError("WV-RUNTIME-CURSOR-DONE")
    state, event = cursor.origin, cursor.event
    if state.unavailable:
        if event.type not in {"cancelled", "timed_out"} or event.sequence != state.accepted_sequence + 1:
            raise KernelError("WV-LEGACY-UNAVAILABLE")
        if event.type == "timed_out":
            try:
                due = datetime.fromisoformat(str(event.data["deadline"]))
                if due.tzinfo is None or due > event.timestamp:
                    raise ValueError
            except (KeyError, ValueError):
                raise KernelError("WV-RUNTIME-EARLY-TIMEOUT") from None
        result = Transition(
            state=RunState(
                status="timed_out" if event.type == "timed_out" else "cancelled",
                accepted_sequence=event.sequence,
                unavailable=True,
            ),
            commands=[
                ControlCommand(kind="revoke_leases", node_id="@run"),
                ControlCommand(kind="terminate", node_id="@run"),
            ],
        )
        return cursor.model_copy(update={"result": result, "admitted": True, "done": True})
    if prepared is None:
        raise KernelError("WV-RUNTIME-ARTIFACT")
    ir = prepared.ir
    if event.sequence != state.accepted_sequence + 1:
        raise KernelError("WV-RUNTIME-SEQUENCE")
    if state.status not in {"queued", "waiting", "suspended"}:
        raise KernelError("WV-RUNTIME-STATE")
    result = cursor.result
    if cursor.released and not result.released:
        # The cursor was stored in the middle of its event and read back.
        result.released.update(cursor.released)
    current_state = result.state
    if not cursor.admitted:
        current_state = current_state.model_copy(update={"accepted_sequence": event.sequence})
    nodes, successors = prepared.nodes, prepared.successors
    queue = list(cursor.ready)
    current = cursor.current or str(event.data.get("node_id", ir.graph.entry))
    units, reserved = cursor.turn_units, cursor.turn_intents

    def checkpoint(value: Transition, *, done: bool = True) -> KernelCursor:
        return cursor.model_copy(
            update={
                "origin": state,
                "result": value,
                "ready": [] if done else queue,
                "admitted": True,
                "done": done,
                "current": current,
                "turn_units": 0 if done else units,
                "turn_intents": 0 if done else reserved,
                "released": {} if done else value.released,
            }
        )

    def action(node: ActionNode) -> tuple[str, ActionDefinition]:
        dependency = next(d for d in ir.dependencies if d.digest == node.dependency and d.kind == "Action")
        definition = load_definition(dependency.document)
        assert isinstance(definition, ActionDefinition)
        return dependency.reference, definition

    def successor(key: str) -> str:
        # Repeated activations ("#") and loop yields ("~") continue through their owner node.
        if "#" in key or "~" in key:
            raise KernelError("WV-RUNTIME-EVENT")
        return successors[node_of(key)] + loop_suffix(key)

    def complete(node: Node, key: str, value: JsonValue, decision: JsonObject | None = None) -> None:
        # Expressions read steps by their static IDs, so bindings keep the step ID; history keeps the instance key.
        branch = frame(current_state, node, key)
        target = current_state.steps if branch is None else branch.steps
        target[node.id] = {"output": value}
        result.steps.append(StepChange(node_id=key, status="completed", output=value, decision=decision))

    def mapping(node: Node, key: str, expression: JsonObject) -> JsonValue:
        context: JsonObject = {"input": current_state.input, "steps": bindings(current_state, node, key)}
        # Inside loop bodies: /item and /index of the innermost loop, and /loops/<id> for every enclosing loop.
        scope = loop_scope(nodes, current_state, node, key)
        if scope:
            context.update(scope)
            prepared.contexts.check(context)
            return evaluate(expression, context, measured=True)
        return evaluate(expression, context)

    def guard(path: str, purpose: str, value: JsonValue) -> None:
        for item in ir.guards:
            if item.path == path and item.purpose == purpose:
                validate(ir, ir.schemas[item.schema_ref], value)

    def incident(node_id: str, code: str, generation: int = 0, origin: str | None = None) -> None:
        nonlocal current_state
        current_state.incidents[f"{node_id}:{generation}"] = IncidentState(
            node_id=node_id, generation=generation, code=code, origin_code=origin
        )
        current_state = current_state.model_copy(
            update={"status": "suspended", "incident": current_state.incidents[min(current_state.incidents)].code}
        )

    def spawn(join: JoinState) -> None:
        suffix = loop_suffix(join.owner)
        for key in available(current_state, join):
            branch = current_state.branches[key].model_copy(update={"status": "running"})
            current_state.branches[key] = branch
            result.commands.append(ControlCommand(kind="spawn_branch", node_id=join.owner, branch=branch.name))
            queue.append(branch.target + suffix)

    def started(key: str) -> bool:
        return any(
            isinstance(command, ControlCommand) and command.kind == "spawn_branch" and command.node_id == key
            for command in result.commands
        )

    def pending_yield(loop: LoopState) -> bool:
        return bool(loop.yields) and f"{loop.owner}~{loop.yields}" in current_state.active

    def pause(key: str) -> None:
        # A yield: a zero-duration wait under its own key resumes the loop in a later event.
        loop = current_state.loops[key]
        loop = loop.model_copy(update={"yields": loop.yields + 1})
        current_state.loops[key] = loop
        wake = f"{key}~{loop.yields}"
        current_state.active.append(wake)
        current_state.waits[wake] = event.timestamp
        result.commands.append(Deadline(node_id=wake, deadline=event.timestamp))

    def start_iterations(key: str) -> None:
        """Start iterations in element order while the loop's concurrency and this event's budget allow."""
        nonlocal units, reserved
        loop = current_state.loops[key]
        if loop.status != "running" or pending_yield(loop):
            return
        node = cast(ForEachNode, nodes[node_of(key)])
        suffix = loop_suffix(key)
        cost, intents = 1 + prepared.body_sizes[node.id], prepared.body_intents[node.id]
        parent = frame_key(node, key)
        while len(loop.running) < loop.concurrency and loop.next_index < loop.count:
            # The first iteration a loop starts in an event is always allowed, so every loop progresses.
            if (units + cost > LOOP_TURN_UNITS or reserved + intents > MAX_INTENTS // 2) and started(key):
                pause(key)
                return
            index = loop.next_index
            within = iteration_suffix(suffix, index)
            current_state.branches[branch_key(node.id, "body", within)] = BranchState(
                owner=node.id, name="body", index=index, target=node.target, parent=parent, status="running"
            )
            loop.running.append(index)
            loop = loop.model_copy(update={"next_index": index + 1})
            current_state.loops[key] = loop
            units += cost
            reserved += intents
            result.commands.append(ControlCommand(kind="spawn_branch", node_id=key, branch="body", index=index))
            queue.append(node.target + within)

    def release(node: ForEachNode, key: str, index: int) -> None:
        """Delete an iteration's frame and every frame, join, loop and transaction that its body created; the result
        hands on the final record of each transaction."""
        within = iteration_suffix(loop_suffix(key), index)
        del current_state.branches[branch_key(node.id, "body", within)]
        body = [*node.scope, node.id, "body"]
        for name in [name for name in current_state.agents if loop_suffix(name).startswith(within)]:
            if nodes[node_of(name)].scope[: len(body)] == body:
                del current_state.agents[name]
        if node.id not in prepared.nested_blocks:
            return
        inner = [*node.scope, node.id, "body"]

        def inside(owner: str, suffix: str) -> bool:
            # Only blocks lexically inside this body and of this iteration; sibling blocks keep theirs.
            return nodes[owner].scope[: len(inner)] == inner and suffix.startswith(within)

        for name, branch in list(current_state.branches.items()):
            if inside(branch.owner, frame_suffix(name, branch)):
                del current_state.branches[name]
        for name in [name for name in current_state.joins if inside(node_of(name), loop_suffix(name))]:
            del current_state.joins[name]
        for name in [name for name in current_state.transactions if inside(node_of(name), loop_suffix(name))]:
            result.released[name] = current_state.transactions.pop(name)
        growing = growing_containers.get()
        for name in [name for name in current_state.loops if inside(node_of(name), loop_suffix(name))]:
            if growing is not None:
                growing.discard(current_state.loops[name].items)
                growing.discard(current_state.loops[name].outputs)
            del current_state.loops[name]

    def terminate(status: str, code: str | None = None) -> None:
        nonlocal current_state
        current_state = current_state.model_copy(
            update={
                "status": status,
                "incident": code,
                "active": [],
                "waits": {},
                "incidents": {},
                "deferred_results": [],
                "agents": {},
            }
        )
        for key, branch in current_state.branches.items():
            if branch.status in {"pending", "running"}:
                current_state.branches[key] = branch.model_copy(update={"status": "cancelled"})
        for key, join in current_state.joins.items():
            if join.status == "waiting":
                current_state.joins[key] = join.model_copy(update={"status": "terminated"})
        for key, loop in current_state.loops.items():
            if loop.status == "running":
                current_state.loops[key] = loop.model_copy(update={"status": "terminated"})
        result.commands.append(ControlCommand(kind="revoke_leases", node_id=current))
        result.commands.append(ControlCommand(kind="terminate", node_id=current))
        queue.clear()

    txns = prepared.transactions
    failing = cursor.failing

    def barrier() -> bool:
        return current_state.status == "suspended" or current_state.manual_paused

    def owner_of(key: str) -> str | None:
        return None if txns is None else txns.owner_key(key)

    def record(key: str) -> TransactionRecord:
        return current_state.transactions[key]

    def rules_2() -> bool:
        """Whether the run's transactions follow the second rules: never before an event of the run says so."""
        return current_state.transaction_rules == TRANSACTION_RULES

    def transaction_keys() -> list[str]:
        """The run's transactions, in the order commands are issued for them. The first rules take them as the state
        has them, and a state read back from the database has them in another order."""
        return sorted(current_state.transactions) if rules_2() else list(current_state.transactions)

    def close_incidents(keys: Iterable[str]) -> None:
        nonlocal current_state
        for name in keys:
            del current_state.incidents[name]
        current_state = current_state.model_copy(
            update={
                "incident": current_state.incidents[min(current_state.incidents)].code
                if current_state.incidents
                else None
            }
        )

    def stopped(names: Iterable[str]) -> None:
        """The run no longer waits for these steps: nothing is left to decide about a failure of theirs."""
        if not rules_2():
            return
        gone = set(names)
        close_incidents(
            [
                key
                for key, item in current_state.incidents.items()
                if item.node_id in gone and closes_with_step(item.code)
            ]
        )

    def moves_rules(data: JsonObject) -> bool:
        """Whether an event moves its run to the second rules of transactions. Anything else an event says of rules is
        refused, and so are rules for a workflow without a transaction."""
        if "transaction_rules" not in data:
            return False
        said = data["transaction_rules"]
        if txns is None or type(said) is not int or said != TRANSACTION_RULES:
            raise KernelError("WV-RUNTIME-EVENT")
        return True

    def update(key: str, **changes: object) -> TransactionRecord:
        changed = current_state.transactions[key]
        changed = changed.model_copy(update={**changes, "revision": changed.revision + 1})
        current_state.transactions[key] = changed
        if not any(
            isinstance(command, ControlCommand) and command.kind == "transaction" and command.node_id == key
            for command in result.commands
        ):
            result.commands.append(ControlCommand(kind="transaction", node_id=key))
        return changed

    def participant(key: str, index: int, **changes: object) -> TransactionRecord:
        participants = list(record(key).participants)
        participants[index] = participants[index].model_copy(update=changes)
        return update(key, participants=participants)

    def proceed(keys: list[str]) -> None:
        # Forward work waits behind a barrier; settlement work never does.
        if barrier():
            current_state.parked.extend(keys)
        else:
            queue.extend(keys)

    def confirming(transaction: TransactionRecord) -> bool:
        return any(item.status in {"confirming", "confirm_stuck"} for item in transaction.participants)

    def runs_now(node: Node, key: str) -> bool:
        """Whether a queued step runs now: its transaction, the run's ending and barriers hold it back or drop it."""
        owner = owner_of(key)
        if owner is not None:
            transaction = record(owner)
            if transaction.rollback or transaction.status not in {"open", "deciding", "committing", "in_doubt"}:
                # Its transaction is being undone: the rest of the body never runs.
                return False
            if transaction.decided_at_sequence is not None and (
                transaction.status == "in_doubt" or confirming(transaction)
            ):
                # After the point of no return, the body waits until every reservation is confirmed.
                update(owner, resume=[*transaction.resume, key])
                return False
        elif current_state.ending is not None and not (isinstance(node, JoinNode) and node.mode == "transaction"):
            # An ending run starts no new work outside its transactions.
            return False
        if barrier():
            current_state.parked.append(key)
            return False
        return True

    def in_doubt(key: str, code: str, at: str, generation: int, origin: str | None) -> None:
        # The transaction names the first incident that put it in doubt; any later one stays open beside it.
        update(key, status="in_doubt", incident=record(key).incident or f"{at}:{generation}")
        incident(at, code, generation, origin)

    def arm_hold(key: str) -> None:
        transaction = record(key)
        expiries = [
            item.expires_at
            for item in transaction.participants
            if item.mode == "reserve" and item.expires_at is not None and item.status in {"dispatched", *UNDOABLE}
        ]
        if transaction.status not in {"open", "deciding"} or not expiries:
            return
        due = min(expiries) - timedelta(seconds=HOLD_MARGIN_SECONDS)
        if transaction.hold_by is None or due < transaction.hold_by:
            update(key, hold_by=due)
            result.commands.append(Deadline(node_id=deadline_key(key, "hold"), deadline=due))

    def own_deadline(item: ParticipantRecord) -> datetime | None:
        """When a step in flight must have ended: a called step's child may have started only now, so it gets its
        called workflow's whole time limit from here."""
        node = nodes[node_of(item.key)]
        if isinstance(node, CallWorkflowNode) and item.deadline is not None:
            limit = cast(int, called_workflow(ir, node)[1]["timeoutSeconds"])
            return max(item.deadline, checked_deadline(event.timestamp, limit))
        return item.deadline

    def arm_settle(key: str) -> None:
        flying = [
            due
            for item in record(key).participants
            if item.status == "dispatched" and (due := own_deadline(item)) is not None
        ]
        if flying:
            # The latest own deadline of a step in flight, plus the margin; never less than the margin from now, so
            # a step whose deadline already passed still gets recovery's verdict first.
            due = max(*flying, event.timestamp) + timedelta(seconds=HOLD_MARGIN_SECONDS)
            update(key, settle_by=due)
            settle = deadline_key(key, "settle", record(key).generation)
            result.commands.append(Deadline(node_id=settle, deadline=due))

    def within_body(transaction: TransactionNode, suffix: str, node_id: str, key_suffix: str) -> bool:
        inner = [*transaction.scope, transaction.id, "body"]
        return nodes[node_id].scope[: len(inner)] == inner and key_suffix.startswith(suffix)

    def cancel_scope(key: str) -> None:
        """Stop the body of a transaction that is being undone, except participants still in flight."""
        transaction = cast(TransactionNode, nodes[node_of(key)])
        suffix = loop_suffix(key)
        for name, branch in list(current_state.branches.items()):
            here = frame_suffix(name, branch)
            mine = (branch.owner == transaction.id and here == suffix) or within_body(
                transaction, suffix, branch.owner, here
            )
            if branch.status in {"pending", "running"} and mine:
                current_state.branches[name] = branch.model_copy(update={"status": "cancelled"})
        for name, join in list(current_state.joins.items()):
            if join.status == "waiting" and within_body(transaction, suffix, node_of(name), loop_suffix(name)):
                current_state.joins[name] = join.model_copy(update={"status": "terminated"})
        for name, loop in list(current_state.loops.items()):
            if loop.status == "running" and within_body(transaction, suffix, node_of(name), loop_suffix(name)):
                current_state.loops[name] = loop.model_copy(update={"status": "terminated"})
        flying = {item.key for item in record(key).participants if item.status == "dispatched"}
        gone = [
            name
            for name in current_state.active
            if name not in flying and within_body(transaction, suffix, node_of(name), loop_suffix(name))
        ]
        for name in gone:
            current_state.active.remove(name)
            current_state.waits.pop(name, None)
            result.commands.append(ControlCommand(kind="settle", node_id=name))
        stopped(gone)
        queue[:] = [name for name in queue if not within_body(transaction, suffix, node_of(name), loop_suffix(name))]
        if rules_2():
            # No transaction owns its own join, so nothing above takes it from the parked steps: it is queued again
            # once this one has ended. Only a run's ending undoes a transaction whose join is already queued, and
            # end_run drops that join from the queue itself.
            own = transaction.join + suffix
            current_state.parked[:] = [name for name in current_state.parked if name != own]

    def abort(key: str, why: TransactionCause) -> None:
        transaction = record(key)
        if transaction.status == "deciding":
            # The step that can't be undone is in flight: its result decides the direction.
            if transaction.pending_abort is None:
                update(key, pending_abort=why)
            return
        if transaction.status != "open":
            return
        update(key, status="compensating", cause=why, rollback=True)
        rollback(key)

    def rollback(key: str) -> None:
        nonlocal current_state
        cancel_scope(key)
        if record(key).failed_beside:
            # They go back with the rest: nothing is left to decide about them.
            update(key, failed_beside=[])
        # A participant's result held behind a pause or another incident is settlement work now: the rollback
        # applies it at once instead of waiting in flight for a result Weave already has.
        flying = {item.key for item in record(key).participants if item.status == "dispatched"}
        held = [e for e in current_state.deferred_results if e.data.get("node_id") in flying]
        if held:
            current_state = current_state.model_copy(
                update={"deferred_results": [e for e in current_state.deferred_results if e not in held]}
            )
            for completion in held:
                accept(completion)
        for item in record(key).participants:
            if item.status == "dispatched":
                result.commands.append(ControlCommand(kind="settle", node_id=item.key))
        arm_settle(key)
        settle_progress(key)

    def settle_progress(key: str) -> None:
        """Once nothing is in flight, undo the next participant in reverse registration order, one at a time."""
        transaction = record(key)
        if transaction.status != "compensating" or any(i.status == "dispatched" for i in transaction.participants):
            return
        for index in range(len(transaction.participants) - 1, -1, -1):
            item = transaction.participants[index]
            if item.status in IN_PROGRESS or item.status in STUCK:
                return
            if item.status in UNDOABLE and item.mode in {"reserve", "compensate"}:
                issue(key, index, "cancel" if item.mode == "reserve" else "compensate")
                return
        undone = any(item.status == "undone" for item in transaction.participants)
        update(key, status="compensated" if undone else "cancelled", ended_at=event.timestamp)
        if current_state.ending is not None:
            maybe_end()
        else:
            proceed([cast(TransactionNode, nodes[node_of(key)]).join + loop_suffix(key)])

    def commit(key: str) -> None:
        update(key, status="committing", decided_at_sequence=event.sequence, pending_abort=None)
        beside = record(key).failed_beside
        if beside:
            update(key, failed_beside=[])
        for index, item in enumerate(record(key).participants):
            if item.mode == "reserve" and item.status == "done":
                issue(key, index, "confirm")
                if record(key).status != "committing":
                    break
        for failed in beside:
            # Nothing can be undone any more, so a step that failed for good meanwhile is stuck after it.
            in_doubt(key, failed.code, failed.node_id, failed.generation, failed.origin_code)
        commit_progress(key)

    def commit_progress(key: str) -> None:
        transaction = record(key)
        if transaction.status == "committing" and not confirming(transaction) and transaction.resume:
            update(key, resume=[])
            proceed(list(transaction.resume))

    def phase_context(key: str, item: ParticipantRecord) -> JsonObject:
        if current_state.run_id is None:
            raise KernelError("WV-RUNTIME-STATE")
        return undo_context(
            run_id=str(current_state.run_id),
            transaction_key=key,
            business_key=record(key).business_key,
            participant_key=item.key,
            outcome=item.outcome,
            input=current_state.input,
            scope=item.scope,
        )

    def issue(key: str, index: int, phase: UndoPhase) -> None:
        """Dispatch a participant's confirm, cancel or undo as settlement work at its own instance key."""
        item = record(key).participants[index]
        node = cast(ActionNode | CallWorkflowNode, nodes[node_of(item.key)])
        assert node.txn is not None
        step = node.txn.phases[phase]
        transaction = cast(TransactionNode, nodes[node_of(key)])
        name = phase_key(item.key, phase)
        context = TaskTransaction(
            id=key, branch=item.key, phase=phase, mode=item.mode, outcome=None if phase == "confirm" else item.outcome
        )
        try:
            value = evaluate(cast(JsonObject, step.input.model_dump(by_alias=True)), phase_context(key, item))
            if step.kind == "action":
                guard(f"{node.path}/{phase}/with", "undo_input", value)
                dependency = next(d for d in ir.dependencies if d.digest == step.dependency and d.kind == "Action")
                definition = load_definition(dependency.document)
                assert isinstance(definition, ActionDefinition)
                validate_action(ir, definition, "input", value)
                implementation = definition.spec.implementation
                worker = implementation if isinstance(implementation, WorkerImplementation) else None
                intent: TaskIntent | CallIntent = TaskIntent(
                    node_id=name,
                    action_digest=step.dependency,
                    action_reference=dependency.reference,
                    input=value,
                    connection_slot=step.connection,
                    task_type=worker.task_type if worker else None,
                    task_version=worker.task_version if worker else None,
                    deadline=checked_deadline(event.timestamp, transaction.policy.undo_timeout_seconds),
                    transaction=context,
                    retry_policy=cast(JsonObject, transaction.policy.undo_retry.model_dump(mode="json", by_alias=True)),
                    settlement=True,
                )
            else:
                guard(f"{node.path}/{phase}/with", "call_input", value)
                dependency = next(d for d in ir.dependencies if d.kind == "Workflow" and d.digest == step.dependency)
                validate(ir, cast(JsonObject, cast(JsonObject, dependency.document["spec"])["inputSchema"]), value)
                intent = CallIntent(
                    node_id=name,
                    workflow_digest=step.dependency,
                    workflow_reference=dependency.reference,
                    input=value,
                    mode="wait",
                    on_failure="continue",
                    transaction=context,
                    settlement=True,
                )
        except (ExpressionFailure, KernelError) as error:
            # An undo whose input cannot even be built cannot finish: a person decides.
            phase_failed(name, error.code if isinstance(error, ExpressionFailure) else str(error), 0)
            return
        result.commands.append(intent)
        current_state.active.append(name)
        result.steps.append(StepChange(node_id=name, status="waiting"))
        progress = {"confirm": "confirming", "cancel": "cancelling", "compensate": "undoing"}[phase]
        participant(key, index, status=progress, attempts=1)

    def phase_failed(name: str, code: str, generation: int) -> None:
        forward, phase = cast(tuple[str, UndoPhase], split_phase(name))
        key = cast(str, owner_of(forward))
        index = cast(int, participant_index(record(key).participants, forward))
        if name in current_state.active:
            current_state.active.remove(name)
        stuck = {"confirm": "confirm_stuck", "cancel": "cancel_stuck", "compensate": "undo_stuck"}[phase]
        participant(key, index, status=stuck)
        incident_code = {"confirm": "WV-TXN-CONFIRM-STUCK", "cancel": "WV-TXN-CANCEL-STUCK"}.get(
            phase, "WV-TXN-UNDO-STUCK"
        )
        in_doubt(key, incident_code, name, generation, code)

    def phase_result(name: str, completion: RuntimeEvent) -> None:
        forward, phase = cast(tuple[str, UndoPhase], split_phase(name))
        key = cast(str, owner_of(forward))
        index = cast(int, participant_index(record(key).participants, forward))
        node = cast(ActionNode | CallWorkflowNode, nodes[node_of(forward)])
        assert node.txn is not None
        step = node.txn.phases[phase]
        generation = completion.data.get("generation", 0)
        generation = generation if isinstance(generation, int) and not isinstance(generation, bool) else 0
        if completion.type == "step_failed":
            code = completion.data.get("code")
            phase_failed(name, code if isinstance(code, str) else "WV-TASK-FAILED", generation)
            return
        if "output" not in completion.data:
            raise KernelError("WV-RUNTIME-EVENT")
        output = completion.data["output"]
        if completion.type == "task_completed" and step.kind == "action":
            dependency = next(d for d in ir.dependencies if d.digest == step.dependency and d.kind == "Action")
            definition = load_definition(dependency.document)
            assert isinstance(definition, ActionDefinition)
            validate_action(ir, definition, "output", output)
        elif completion.type == "call_completed" and step.kind == "callWorkflow":
            if completion.data.get("status") != "succeeded":
                # A called undo that ended badly is never run again on its own.
                failure = output if isinstance(output, dict) else {}
                code = failure.get("code")
                phase_failed(name, code if isinstance(code, str) else "WV-CALL-FAILED", generation)
                return
            dependency = next(d for d in ir.dependencies if d.kind == "Workflow" and d.digest == step.dependency)
            validate(ir, cast(JsonObject, cast(JsonObject, dependency.document["spec"])["outputSchema"]), output)
        else:
            raise KernelError("WV-RUNTIME-EVENT")
        current_state.active.remove(name)
        result.steps.append(StepChange(node_id=name, status="completed", output=output))
        participant(key, index, status={"confirm": "confirmed", "cancel": "cancelled"}.get(phase, "undone"))
        if phase == "confirm":
            commit_progress(key)
        else:
            settle_progress(key)

    def route_failure(name: str, code: str, effect: object, generation: int = 0) -> None:
        """A step inside a transaction failed for good: undo the transaction, decide it, or put it in doubt."""
        if split_phase(name) is not None:
            phase_failed(name, code, generation)
            return
        key = owner_of(name)
        if key is None:
            raise KernelError("WV-RUNTIME-EVENT")
        if name in current_state.active:
            current_state.active.remove(name)
        current_state.waits.pop(name, None)
        transaction = record(key)
        index = participant_index(transaction.participants, name)
        if index is None:
            # A step that changes nothing failed: it undoes the transaction like any failure.
            if transaction.status in {"open", "deciding"}:
                abort(key, TransactionCause(code=code, instance_key=name, effect="none"))
                if rules_2() and transaction.status == "deciding":
                    stuck = IncidentState(
                        node_id=name, generation=generation, code="WV-TXN-AFTER-PIVOT-STUCK", origin_code=code
                    )
                    update(key, failed_beside=[*record(key).failed_beside, stuck])
            elif transaction.status == "committing":
                in_doubt(key, "WV-TXN-AFTER-PIVOT-STUCK", name, generation, code)
            return
        item = transaction.participants[index]
        folded = fold(item.effect, effect)
        transaction = participant(
            key,
            index,
            effect=folded,
            status="unknown" if folded == "unknown" else "failed",
            outcome="unknown" if folded == "unknown" else None,
        )
        why = TransactionCause(code=code, instance_key=name, effect=folded)
        if transaction.status == "open":
            abort(key, why)
        elif transaction.status == "deciding" and item.mode == "irreversible" and item.status == "dispatched":
            if folded == "none":
                # Nothing happened: the transaction goes back, for whichever cause came first.
                first = transaction.pending_abort or why
                update(key, status="compensating", cause=first, pending_abort=None, rollback=True)
                rollback(key)
            else:
                update(key, cause=why)
                in_doubt(key, "WV-TXN-PIVOT-UNKNOWN", name, generation, code)
        elif transaction.status == "committing":
            update(key, cause=why)
            in_doubt(key, "WV-TXN-AFTER-PIVOT-STUCK", name, generation, code)
        elif transaction.status == "compensating":
            settle_progress(key)

    def after(node: Node, key: str) -> str:
        """Where the run goes on after a step: a block goes on after its join."""
        if isinstance(node, TransactionNode):
            return successors[node.join] + loop_suffix(key)
        return successor(key)

    def handles(node: Node, name: str, effect: object) -> bool:
        """Whether a step's final failure goes to its onError setting instead of its transaction or the run.

        Inside a transaction that is going forward, only a definite failure (nothing was applied) is the step's own.
        A failure that may have applied anything, and any failure while the transaction goes back, is the transaction's.
        """
        if not isinstance(node, HandlesErrors) or node.on_error is None:
            return False
        if split_phase(name) is not None or split_deadline(name) is not None:
            # A confirm, cancel or undo, or a transaction's own deadline: only the transaction decides those.
            return False
        key = owner_of(name)
        if key is None:
            return True
        transaction = record(key)
        if transaction.rollback or transaction.status not in {"open", "deciding", "committing"}:
            return False
        index = participant_index(transaction.participants, name)
        if index is None:
            return True
        item = transaction.participants[index]
        if fold(item.effect, effect) != "none":
            return False
        # The step that can't be undone failed with nothing applied while a cause to go back waits: that cause wins.
        return not (transaction.status == "deciding" and item.mode == "irreversible" and transaction.pending_abort)

    def handled_participant(name: str) -> None:
        """A participant's definite failure that its setting handles: nothing to undo, and its transaction goes on."""
        key = owner_of(name)
        if key is None:
            return
        transaction = record(key)
        index = participant_index(transaction.participants, name)
        if index is None:
            return
        item = transaction.participants[index]
        participant(key, index, status="failed", effect="none")
        if transaction.status == "deciding" and item.mode == "irreversible" and item.status == "dispatched":
            # Nothing was applied, so nothing is decided: the transaction is open again.
            update(key, status="open", decide_by=None)

    def fail_step(node: Node, key: str, error: JsonObject) -> None:
        """A step failed for good and its onError setting handles it: continue, or run its error path."""
        assert isinstance(node, HandlesErrors) and node.on_error is not None
        holder = frame(current_state, node, key)
        target = current_state.steps if holder is None else holder.steps
        result.steps.append(StepChange(node_id=key, status="failed", output=None, error=error))
        if node.on_error == "continue":
            target[node.id] = {"output": None, "error": error}
            queue.append(after(node, key))
            return
        assert node.error_target is not None and node.error_join is not None
        target[node.id] = {"error": error}
        suffix = loop_suffix(key)
        name = branch_key(node.id, "errorPath", suffix)
        current_state.branches[name] = BranchState(
            owner=node.id, name="errorPath", target=node.error_target, parent=frame_key(node, key), status="running"
        )
        # A transaction's ended body join gives way to its error join under the same key.
        current_state.joins[key] = JoinState(
            owner=key,
            node_id=node.error_join + suffix,
            mode="error",
            branches=[name],
            concurrency=1,
            required_count=1,
        )
        result.commands.append(ControlCommand(kind="spawn_branch", node_id=key, branch="errorPath"))
        queue.append(node.error_target + suffix)

    def reported_failure(node: Node, key: str, completion: RuntimeEvent) -> JsonObject:
        """The error object of a ``step_failed`` event, after checking that the step may handle it."""
        data = completion.data
        code, outcome, attempts = data.get("code"), data.get("outcome", "unknown"), data.get("attempts", 1)
        child = data.get("child_run_id")
        if (
            not isinstance(node, HandlesErrors)
            or node.on_error is None
            or not isinstance(code, str)
            or not 0 < len(code) <= 128
            or outcome not in STEP_OUTCOMES
            or not isinstance(attempts, int)
            or isinstance(attempts, bool)
            or attempts < 0
            or (child is not None and not isinstance(child, str))
        ):
            raise KernelError("WV-RUNTIME-EVENT")
        if outcome == "unknown" and ambiguous(ir, node):
            # The barrier: an effect that may have happened is never handled; only a person may say it did not.
            raise KernelError("WV-RUNTIME-EVENT")
        if "deadline" in data:
            due = current_state.waits.get(key)
            if due is None or data["deadline"] != due.isoformat() or completion.timestamp < due:
                raise KernelError("WV-RUNTIME-EARLY-WAKEUP")
        try:
            return step_error(code, cast(StepOutcome, outcome), attempts, key, child_run_id=child)
        except ValueError as error:
            raise KernelError("WV-RUNTIME-EVENT") from error

    def settled(node: ActionNode | CallWorkflowNode, name: str, value: JsonValue, failed: object = None) -> bool:
        """Record a participant's result; True when its transaction is no longer going forward.

        ``failed`` is the effect of a called step whose child did not succeed while the body continues with its
        failure as data: the step is recorded as it ended, not as done.
        """
        key = cast(str, owner_of(name))
        index = cast(int, participant_index(record(key).participants, name))
        assert txns is not None
        scope = record(key).participants[index].scope
        if txns.reads[node.id].own_output:
            scope = {**scope, "output": value}
        if failed is not None:
            folded = fold(record(key).participants[index].effect, failed)
            transaction = participant(
                key,
                index,
                status="unknown" if folded == "unknown" else "failed",
                outcome="unknown" if folded == "unknown" else None,
                effect=folded,
                scope=scope,
            )
        else:
            transaction = participant(key, index, status="done", outcome="done", scope=scope)
        if transaction.status == "deciding" and transaction.participants[index].mode == "irreversible":
            commit(key)
            return False
        if transaction.status == "compensating":
            settle_progress(key)
        return transaction.status not in {"open", "committing"}

    def admit(node: ActionNode | CallWorkflowNode, name: str, timeout: int) -> bool:
        """Whether a participant may be dispatched now: the step that can't be undone first checks every hold."""
        assert node.txn is not None
        key = cast(str, owner_of(name))
        transaction = record(key)
        if transaction.status not in {"open", "committing"}:
            raise KernelError("WV-RUNTIME-STATE")
        if node.txn.mode != "irreversible" or transaction.status != "open":
            return True
        need = event.timestamp + timedelta(seconds=timeout + HOLD_MARGIN_SECONDS)
        if all(
            item.expires_at is None or item.expires_at >= need
            for item in transaction.participants
            if item.mode == "reserve" and item.status == "done"
        ):
            return True
        abort(key, TransactionCause(code="WV-TXN-HOLD-INSUFFICIENT", instance_key=name, effect="none"))
        return False

    def register(node: ActionNode | CallWorkflowNode, name: str, deadline: datetime) -> tuple[TaskTransaction, bool]:
        """Record a participant in the transition that dispatches it; the step that can't be undone starts deciding."""
        assert node.txn is not None and txns is not None
        key = cast(str, owner_of(name))
        transaction = record(key)
        pivot = node.txn.mode == "irreversible" and transaction.status == "open"
        scope = undo_scope(
            txns.reads[node.id], bindings(current_state, node, name), loop_scope(nodes, current_state, node, name)
        )
        expires = (
            checked_deadline(event.timestamp, node.txn.hold_seconds)
            if node.txn.mode == "reserve" and node.txn.hold_seconds is not None
            else None
        )
        entry = ParticipantRecord(key=name, mode=node.txn.mode, deadline=deadline, expires_at=expires, scope=scope)
        update(key, participants=[*transaction.participants, entry], **({"status": "deciding"} if pivot else {}))
        arm_hold(key)
        if pivot and isinstance(node, CallWorkflowNode):
            # A called step that can't be undone may wait to start, or its child may never end: the decision is
            # bounded from dispatch by the called workflow's own time limit, plus the margin.
            decide = deadline + timedelta(seconds=HOLD_MARGIN_SECONDS)
            update(key, decide_by=decide)
            result.commands.append(Deadline(node_id=deadline_key(key, "decide"), deadline=decide))
        return TaskTransaction(
            id=key, branch=name, phase="try" if node.txn.mode == "reserve" else "forward", mode=node.txn.mode
        ), pivot

    def runs_task(name: str) -> bool:
        """Whether the instance ``name`` is a task: an action step, or an action that confirms, cancels or undoes."""
        phase = split_phase(name)
        node = nodes[node_of(name)]
        if isinstance(node, AgentNode):
            reference = agent_key(ir, name, current_state.agents)
            return reference is not None and (
                reference.key.call is None
                or (
                    not reference.key.review
                    and reference.target is not None
                    and reference.target.completion == "task_completed"
                )
            )
        if phase is None:
            return isinstance(node, ActionNode)
        participation = node.txn if isinstance(node, (ActionNode, CallWorkflowNode)) else None
        return participation is not None and participation.phases[phase[1]].kind == "action"

    def observe(name: str, data: JsonObject) -> None:
        """Fold one failed attempt into a participant's effect, and count the attempts of a phase."""
        key = owner_of(name)
        if key is None or key not in current_state.transactions:
            return
        transaction = record(key)
        generation = data.get("generation", 0)
        phase = split_phase(name)
        if phase is not None:
            index = participant_index(transaction.participants, phase[0])
            if index is not None and isinstance(generation, int) and not isinstance(generation, bool):
                participant(key, index, attempts=max(transaction.participants[index].attempts, generation))
            return
        index = participant_index(transaction.participants, name)
        if index is not None:
            participant(key, index, effect=fold(transaction.participants[index].effect, data.get("effect", "unknown")))

    def deadline_due(name: str, completion: RuntimeEvent) -> None:
        """A transaction's hold or settle deadline: stale ones (rearmed or no longer relevant) change nothing."""
        key, kind = cast(tuple[str, str], split_deadline(name))
        transaction = current_state.transactions.get(key)
        due = transaction.hold_by if transaction is not None and kind == "hold" else None
        if transaction is not None and kind == "settle":
            due = transaction.settle_by
        if transaction is not None and kind == "decide":
            due = transaction.decide_by
        if transaction is None or due is None or completion.data.get("deadline") != due.isoformat():
            return
        if completion.timestamp < due:
            raise KernelError("WV-RUNTIME-EARLY-WAKEUP")
        if kind == "hold" and transaction.status in {"open", "deciding"}:
            abort(key, TransactionCause(code="WV-TXN-HOLD-EXPIRED", instance_key=key))
        elif (
            kind == "settle"
            and transaction.status == "compensating"
            and any(item.status == "dispatched" for item in transaction.participants)
        ):
            in_doubt(key, "WV-TXN-SETTLE-TIMEOUT", key, transaction.generation, None)
        elif kind == "decide" and transaction.status == "deciding":
            pivot = next(
                (i for i in transaction.participants if i.mode == "irreversible" and i.status == "dispatched"), None
            )
            if pivot is None:
                return
            if completion.data.get("started") is False:
                # The call never started, so nothing was applied: it is cancelled, and that outcome decides.
                result.commands.append(ControlCommand(kind="settle", node_id=pivot.key))
            else:
                # Its child may have applied the step, or may still do so: only a person can tell.
                update(
                    key,
                    cause=transaction.pending_abort
                    or TransactionCause(code="WV-TXN-PIVOT-UNKNOWN", instance_key=pivot.key),
                )
                in_doubt(key, "WV-TXN-PIVOT-UNKNOWN", pivot.key, 0, None)

    def maybe_end() -> None:
        nonlocal current_state
        ending = current_state.ending
        if ending is None or unsettled(current_state) or current_state.status in RUN_TERMINAL:
            return
        terminate(ending.status, ending.code)
        if ending.output is not None:
            current_state = current_state.model_copy(update={"output": ending.output})

    def ends_ahead(name: str) -> bool:
        """Whether a queued step is the join of a transaction that goes ahead: no transaction owns it, and only it ends
        that one. The join of a transaction that goes back has nothing left to do."""
        node = nodes[node_of(name)]
        if not rules_2() or not isinstance(node, JoinNode) or node.mode != "transaction":
            return False
        ahead = current_state.transactions.get(node.owner + loop_suffix(name))
        return ahead is not None and ahead.status in {"committing", "in_doubt"}

    def drop_parked_joins() -> None:
        """Leave a run that moves to the second rules as they would have left it: the first rules keep the join of a
        transaction that goes back where it waits, and add it again once that one has ended."""
        kept: list[str] = []
        for name in current_state.parked:
            node = nodes[node_of(name)]
            if isinstance(node, JoinNode) and node.mode == "transaction":
                block = current_state.transactions.get(node.owner + loop_suffix(name))
                if name in kept or (block is not None and block.rollback and block.status in UNSETTLED):
                    continue
            kept.append(name)
        current_state.parked[:] = kept

    def end_run(status: str, code: str | None = None, output: JsonValue = None) -> None:
        """End the run, or start ending it once its transactions settle: they are undone first, never abandoned."""
        nonlocal current_state
        if not unsettled(current_state):
            terminate(status, code)
            if output is not None:
                current_state = current_state.model_copy(update={"output": output})
            return
        if current_state.ending is None:
            ending = RunEnding.model_validate({"status": status, "code": code, "output": output})
            current_state = current_state.model_copy(update={"ending": ending})
        why = {"cancelled": "WV-TXN-RUN-CANCELLED", "timed_out": "WV-TXN-RUN-TIMED-OUT"}.get(status, code)
        for key in transaction_keys():
            if record(key).status in {"open", "deciding"}:
                abort(key, TransactionCause(code=why or "WV-TXN-RUN-CANCELLED", instance_key=key))
        # Work no unsettled transaction needs stops now.
        gone: list[str] = []
        for name in list(current_state.active):
            holder = None if split_phase(name) is not None else owner_of(name)
            if split_phase(name) is not None or (holder is not None and record(holder).status in UNSETTLED):
                continue
            current_state.active.remove(name)
            current_state.waits.pop(name, None)
            result.commands.append(ControlCommand(kind="settle", node_id=name))
            gone.append(name)
        stopped(gone)
        # An agent whose work stopped has ended: its state goes with it.
        for name in [name for name in current_state.agents if name not in current_state.active]:
            del current_state.agents[name]
        queue[:] = [name for name in queue if owner_of(name) is not None or ends_ahead(name)]
        maybe_end()

    def holder_of(name: str) -> str | None:
        """The transaction that owns a step instance or one of its undo phases."""
        phase = split_phase(name)
        return owner_of(phase[0] if phase is not None else name)

    def ended_by_person(name: str) -> bool:
        """Whether ``name`` is a step or phase of a transaction a person reconciled or force ended."""
        try:
            holder = holder_of(name)
        except InvalidInstanceKey:
            return False
        ended = current_state.transactions.get(holder) if holder is not None else None
        return ended is not None and ended.status in {"reconciled", "force_ended"}

    def stop_transaction(key: str) -> None:
        """A person ended a transaction in doubt: stop its body and every step or phase of it still in flight."""
        cancel_scope(key)
        for name in list(current_state.active):
            if holder_of(name) == key:
                current_state.active.remove(name)
                current_state.waits.pop(name, None)
                result.commands.append(ControlCommand(kind="settle", node_id=name))
        current_state.parked[:] = [name for name in current_state.parked if holder_of(name) != key]
        current_state.deferred_results[:] = [
            e for e in current_state.deferred_results if holder_of(str(e.data.get("node_id"))) != key
        ]
        update(key, resume=[])
        if record(key).failed_beside:
            update(key, failed_beside=[])
        if rules_2():
            # A person decided the whole transaction, so nothing is left to decide about any step of it.
            close_incidents(
                [
                    name
                    for name, item in current_state.incidents.items()
                    if txns is not None and incident_transaction(txns, item.node_id, item.code) == key
                ]
            )

    def block_ends(key: str, output: JsonValue | None, failure: JsonObject | None) -> None:
        """End a transaction's block a person decided: with an output the steps after it read, or as undone."""
        nonlocal current
        node = cast(TransactionNode, nodes[node_of(key)])
        suffix = loop_suffix(key)
        join = current_state.joins[key]
        if failure is not None:
            current_state.joins[key] = join.model_copy(update={"status": "terminated"})
            current = key
            if current_state.ending is not None:
                # The run was already ending (canceled or timed out): it ends that way once nothing else is unsettled.
                maybe_end()
            else:
                end_run("failed", cast(str, failure["code"]), failure)
            return
        complete(node, key, output)
        result.steps.append(StepChange(node_id=node.join + suffix, status="completed", output=output))
        result.commands.append(ControlCommand(kind="join", node_id=node.join + suffix))
        current_state.joins[key] = join.model_copy(update={"status": "joined"})
        if current_state.ending is not None:
            maybe_end()
        else:
            proceed([successor(node.join + suffix)])

    def reconciliation(key: str, value: JsonValue, doubted: frozenset[str]) -> tuple[str, dict[str, str], JsonValue]:
        """Check a reconciliation record against the transaction: how it ended, each step's outcome, its output."""
        ending, outcomes, output = check_reconciliation(record(key), value, complete=rules_2(), doubted=doubted)
        if ending == "completed":
            block = cast(TransactionNode, nodes[node_of(key)])
            block_output(ir, block, output, goes_on=current_state.ending is None)
        return ending, outcomes, output

    def force_end(key: str) -> None:
        """Nothing more of a transaction is done or undone: a person said so, and owns what is left outside."""
        stop_transaction(key)
        update(key, status="force_ended", incident=None, ended_at=event.timestamp)
        if key in current_state.joins:
            current_state.joins[key] = current_state.joins[key].model_copy(update={"status": "terminated"})

    def resolve_transaction(incident_key: str, prior: IncidentState, kind: object, data: JsonObject) -> None:
        """Apply a person's resolution of a transaction in doubt; nothing else moves it."""
        key: str | None
        if rules_2():
            assert txns is not None
            # Each of its incidents moves the transaction it belongs to, and the event names that transaction.
            key = incident_transaction(txns, prior.node_id, prior.code)
            if data.get("transaction") != key:
                raise KernelError("WV-RUNTIME-EVENT")
        else:
            key = next((k for k, t in current_state.transactions.items() if t.incident == incident_key), None)
        if incident_key == HELD_INCIDENT:
            # A run too large to undo its transactions: only a force end closes the hold, ending all of them.
            if kind != "terminate":
                raise KernelError("WV-RUNTIME-EVENT")
            for held in [k for k in transaction_keys() if record(k).status in UNSETTLED]:
                force_end(held)
            end_run("cancelled")
            return
        if key is None or key not in current_state.transactions:
            raise KernelError("WV-RUNTIME-STATE")
        if rules_2() and txns is not None and leftover(txns, current_state, prior):
            # A person already ended its transaction: closing it decides nothing, and it may still end the run.
            if kind == "terminate":
                end_run("cancelled")
            elif kind != "retry_safe":
                raise KernelError("WV-RUNTIME-EVENT")
            return
        transaction = record(key)
        name = prior.node_id
        if kind == "retry_safe":
            if prior.code == "WV-TXN-PIVOT-UNKNOWN":
                raise KernelError("WV-RUNTIME-EVENT")
            # While another of its incidents is open, the transaction stays in doubt and keeps naming one of them.
            rest = open_doubts(txns, current_state, key) if rules_2() and txns is not None else []
            named = transaction.incident if transaction.incident in rest else min(rest, default=None)

            def retried(status: TransactionState) -> dict[str, object]:
                return {"status": "in_doubt" if rest else status, "incident": named}

            if prior.code == "WV-TXN-SETTLE-TIMEOUT":
                update(key, **retried("compensating"), generation=transaction.generation + 1)
                if any(item.status == "dispatched" for item in record(key).participants):
                    arm_settle(key)
                else:
                    settle_progress(key)
                return
            phase = split_phase(name)
            if phase is not None:
                # A new attempt of the stuck phase, with the same operation key; the rollback or commit resumes there.
                index = cast(int, participant_index(transaction.participants, phase[0]))
                progress = {"confirm": "confirming", "cancel": "cancelling", "compensate": "undoing"}[phase[1]]
                participant(key, index, status=progress)
                update(key, **retried("committing" if phase[1] == "confirm" else "compensating"))
                current_state.active.append(name)
                return
            # A step after the point of no return runs again; it is safe to retry.
            update(key, **retried("committing"))
            after = participant_index(transaction.participants, name)
            if after is not None:
                participant(key, after, status="dispatched", outcome=None)
            if runs_task(name) or isinstance(nodes[node_of(name)], CallWorkflowNode):
                current_state.active.append(name)
            else:
                proceed([name])
            if rules_2():
                # Its confirms may have finished while it was in doubt: what waited for them goes on.
                commit_progress(key)
            return
        if kind == "accept_reconciled_failure":
            # It didn't happen: the step that can't be undone applied nothing, so the transaction goes back.
            if prior.code != "WV-TXN-PIVOT-UNKNOWN":
                raise KernelError("WV-RUNTIME-EVENT")
            index = cast(int, participant_index(transaction.participants, name))
            participant(key, index, status="failed", effect="none", outcome=None)
            first = transaction.pending_abort or transaction.cause
            update(key, status="compensating", cause=first, pending_abort=None, rollback=True, incident=None)
            rollback(key)
            return
        if kind == "accept_reconciled_result" and prior.code == "WV-TXN-PIVOT-UNKNOWN":
            # It happened: the step's output is the one a person found; the transaction goes ahead from there.
            node = nodes[node_of(name)]
            value = data.get("output")
            if isinstance(node, ActionNode):
                validate_action(ir, action(node)[1], "output", value)
                guard(node.path, "action_output", value)
            elif isinstance(node, CallWorkflowNode):
                # A reconciled result is the called workflow's output; it never carries a failure.
                value, _ = call_result(
                    ir, node, {"status": "succeeded", "output": value, "child_run_id": None, "reconciled": True}
                )
            else:
                raise KernelError("WV-RUNTIME-EVENT")
            index = cast(int, participant_index(transaction.participants, name))
            scope = transaction.participants[index].scope
            if txns is not None and txns.reads[node.id].own_output:
                scope = {**scope, "output": value}
            complete(node, name, value)
            if rules_2() and name in current_state.active:
                # The time of a called step was up while the run still waited for it: it waits no longer, and what the
                # call returned meanwhile decides nothing.
                current_state.active.remove(name)
                current_state.waits.pop(name, None)
                result.commands.append(ControlCommand(kind="settle", node_id=name))
            participant(key, index, status="done", outcome="done", scope=scope)
            update(key, incident=None, cause=None)
            commit(key)
            proceed([successor(name)])
            return
        if kind == "accept_reconciled_result":
            # The incident a person decides is out of the state already; its step is one of those in doubt.
            doubted = doubted_steps(txns, current_state, key) if txns is not None else frozenset()
            ending, outcomes, output = reconciliation(key, data.get("output"), doubted | {step_of(name)})
            stop_transaction(key)
            participants = [
                item.model_copy(
                    update={
                        "status": {"undone": "cancelled" if item.mode == "reserve" else "undone"}.get(
                            outcomes[item.key], outcomes[item.key]
                        )
                    }
                )
                if item.key in outcomes
                else item
                for item in record(key).participants
            ]
            update(
                key,
                status="reconciled",
                reconciled_as=ending,
                participants=participants,
                incident=None,
                ended_at=event.timestamp,
            )
            if ending == "completed":
                block_ends(key, output, None)
            else:
                block_ends(
                    key, None, {"code": "WV-TXN-ROLLED-BACK", "message": TRANSACTION_MESSAGES["WV-TXN-ROLLED-BACK"]}
                )
            return
        if kind == "terminate":
            # Force end: nothing more is done or undone; the run ends canceled once its other transactions settle.
            force_end(key)
            end_run("cancelled")
            return
        raise KernelError("WV-RUNTIME-EVENT")

    def refused_resolution() -> KernelCursor:
        """A resolution that doesn't fit changes nothing: the incident stays open."""
        unchanged = state.model_copy(deep=True)
        return checkpoint(Transition(state=unchanged.model_copy(update={"accepted_sequence": event.sequence})))

    def retriable(prior: IncidentState) -> bool:
        """Whether a retry of an incident's step has something to run again: the task or child run the step still
        waits for, which the platform dispatches again, or the forced final turn of an agent its budget stopped. A
        retry of a step the run no longer waits for runs nothing and only closes the incident. A step whose evaluation
        failed never started, and an agent's own key runs no task, so a retry of either would leave the run waiting
        on nothing."""
        if rules_2() and txns is not None and leftover(txns, current_state, prior):
            return True
        # A refused event may open its incident at the run itself or at a key that is no step: nothing to run there.
        if isinstance(nodes.get(node_of(prior.node_id)), AgentNode) and parse_agent_key(prior.node_id) is None:
            return prior.code == "WV-AGENT-BUDGET"
        return prior.node_id in current_state.active

    def lift() -> None:
        """A barrier lifted: run the steps it stopped, then the results it deferred."""
        nonlocal current_state
        deferred, parked = current_state.deferred_results, current_state.parked
        current_state = current_state.model_copy(update={"status": "waiting", "deferred_results": [], "parked": []})
        queue.extend(parked)
        for completion in deferred:
            if current_state.status in RUN_TERMINAL:
                break
            if rules_2():
                if completion.data.get("node_id") not in current_state.active:
                    # Its step was stopped meanwhile: the result decides nothing.
                    continue
                if barrier() and not settlement_event(txns, current_state, completion):
                    # A result before it put the barrier back: this one waits for the next lift.
                    current_state.deferred_results.append(completion)
                    continue
            accept(completion)

    def lift_if_clear() -> None:
        """Under the second rules, what stopped a run's steps may have closed the last incident that held it."""
        nonlocal current_state
        if not rules_2() or current_state.status != "suspended" or current_state.incident is not None:
            return
        if current_state.manual_paused:
            # Only the pause holds it now, and its resume lifts that.
            current_state = current_state.model_copy(update={"status": "waiting"})
        else:
            lift()

    def start_agent(node: AgentNode, key: str) -> None:
        """Activate an AI agent: evaluate its texts once, load its run memory, arm its deadline, then send turn 1 or,
        with conversation memory, ask for the conversation first."""

        def text(expression: object) -> str:
            value = mapping(node, key, cast(JsonObject, cast(ContractModel, expression).model_dump(by_alias=True)))
            validate(ir, {"type": "string", "minLength": 1}, value)
            return cast(str, value)

        context = (
            mapping(node, key, cast(JsonObject, node.context.model_dump(by_alias=True)))
            if node.context is not None
            else None
        )
        fixed = {
            tool.name: cast(JsonObject, mapping(node, key, cast(JsonObject, tool.fixed.model_dump(by_alias=True))))
            for tool in node.tools
            if tool.fixed is not None
        }
        conversation = None
        if node.memory.scope == "conversation":
            # Only the key's hash leaves this function: the raw value stays in the run's input or step outputs.
            key_value = mapping(
                node, key, cast(JsonObject, cast(ContractModel, node.memory.key).model_dump(by_alias=True))
            )
            if not isinstance(key_value, str) or not usable_conversation_key(key_value):
                # The code alone says why: the error and the incident never carry the key's value.
                raise KernelError("WV-AGENT-CONVERSATION-KEY")
            conversation = conversation_key_hash(ir.metadata.name, key_value)
        values = ActivationValues(
            instructions=text(node.instructions),
            prompt=text(node.prompt),
            context=context,
            has_context=node.context is not None,
            fixed=fixed,
            conversation=conversation,
        )
        memory = current_state.memories.get(cast(str, node.memory.key), []) if node.memory.scope == "run" else []
        try:
            effects = activate(ir, node, key, values, memory, current_state.agent_tokens, event.timestamp)
        except UnsupportedRules:
            raise KernelError("WV-RUNTIME-ACTIVATION") from None
        current_state.active.append(key)
        result.steps.append(StepChange(node_id=key, status="waiting"))
        deadline = checked_deadline(event.timestamp, node.limits.timeout_seconds)
        current_state.waits[key] = deadline
        result.commands.append(Deadline(node_id=key, deadline=deadline))
        agent_effects(node, key, effects)

    def agent_effects(node: AgentNode, key: str, effects: AgentEffects) -> None:
        """Apply one agent transition: its state, the turn and tool calls it sends, and how the step ends."""
        nonlocal current_state
        prior = current_state.agents.get(key)
        if effects.tokens:
            current_state = current_state.model_copy(
                update={"agent_tokens": current_state.agent_tokens + effects.tokens}
            )
        if effects.state is None:
            current_state.agents.pop(key, None)
        else:
            current_state.agents[key] = effects.state
        if effects.load is not None:
            result.commands.append(
                MemoryIntent(op="load", node_id=key, workflow=ir.metadata.name, key_hash=effects.load)
            )
        if effects.turn is not None and effects.state is not None:
            dependency = next(d for d in ir.dependencies if d.digest == node.dependency and d.kind == "Action")
            definition = load_definition(dependency.document)
            assert isinstance(definition, ActionDefinition)
            implementation = definition.spec.implementation
            assert isinstance(implementation, WorkerImplementation)
            name = turn_key(key, effects.state.turn)
            current_state.active.append(name)
            result.steps.append(StepChange(node_id=name, status="waiting"))
            result.commands.append(
                TaskIntent(
                    node_id=name,
                    action_digest=node.dependency,
                    action_reference=dependency.reference,
                    input=effects.turn.model_dump(mode="json", by_alias=True, exclude_none=True),
                    connection_slot=node.connection,
                    task_type=implementation.task_type,
                    task_version=implementation.task_version,
                    deadline=checked_deadline(event.timestamp, definition.spec.timeout_seconds),
                )
            )
        tools = {tool.name: tool for tool in node.tools}
        for call in effects.calls:
            tool = tools[call.name]
            if call.status == "review" and effects.state is not None:
                # The review closes by its own expiry or with the agent, whichever comes first: only an expiry before
                # the agent's deadline needs a deadline of its own, since close_agent closes the review otherwise.
                name = review_key(key, call.turn, call.index)
                expiry = effects.state.deadline
                if tool.review is not None:
                    expiry = min(checked_deadline(event.timestamp, tool.review.expiry_seconds), expiry)
                review = review_intent(
                    ir, node, tool, name, cast(JsonObject, call.input), cast(str, call.digest), expiry
                )
                current_state.active.append(name)
                result.steps.append(StepChange(node_id=name, status="waiting"))
                result.commands.append(review)
                if expiry < effects.state.deadline:
                    current_state.waits[name] = expiry
                    result.commands.append(Deadline(node_id=name, deadline=expiry))
                continue
            if call.status != "running":
                continue
            target = TOOL_TARGETS[tool.target]
            current_state.active.append(call.key)
            result.steps.append(StepChange(node_id=call.key, status="waiting"))
            result.commands.append(
                target.intent(ir, node, tool, call.key, cast(JsonObject, call.input), event.timestamp)
            )
        if effects.memory_append is not None and node.memory.scope == "run":
            name = cast(str, node.memory.key)
            current_state.memories[name] = append_memory(
                current_state.memories.get(name, []), effects.memory_append, node.memory.window
            )
        if effects.complete is not None:
            if not agent_guard(node, key, key, "agent_output", effects.complete, prior):
                return
            if effects.memory_append is not None and node.memory.scope == "conversation":
                # Remembered only once the output guard passed: a refused answer is never kept.
                if prior is None or prior.conversation is None:
                    raise KernelError("WV-RUNTIME-STATE")
                result.commands.append(
                    MemoryIntent(
                        op="append",
                        node_id=key,
                        workflow=ir.metadata.name,
                        key_hash=prior.conversation,
                        messages=effects.memory_append,
                        window=node.memory.window,
                        ttl_seconds=node.memory.ttl_seconds,
                    )
                )
            complete(node, key, effects.complete)
            close_agent(key)
            queue.append(successor(key))
        elif effects.failure is not None:
            agent_failed(node, key, effects.failure, prior, keep_state=effects.state is not None)

    def agent_failed(
        node: AgentNode,
        key: str,
        code: str,
        state: AgentState | None,
        *,
        error: JsonObject | None = None,
        keep_state: bool = False,
    ) -> None:
        """An agent failed for good. A call that changes data and is never retried, still running, may have applied: it
        keeps its key and its task under its own WV-TASK-AMBIGUOUS incident, whatever the settings, and the failure
        waits in the agent's state until a person has settled each such call (``held_call_ended``). Otherwise the
        onError setting takes the failure, or, without one, the agent's key holds the incident. Whatever else the agent
        has open ends with it; a budget stop keeps the state for one more granted turn."""
        tools = {tool.name: tool for tool in node.tools}
        # A call whose key already ended, such as the one whose failure ends the agent, holds nothing in doubt.
        effects = {
            call.key: TOOL_TARGETS[tools[call.name].target].side_effect(ir, tools[call.name])
            for call in (state.calls if state is not None else [])
            if call.status == "running" and call.key in current_state.active
        }
        held = {name for name, effect in effects.items() if effect == "non_idempotent"}
        # The agent is the step's one attempt; anything that changes data and was still running may have applied.
        outcome: StepOutcome = "unknown" if any(effect != "read_only" for effect in effects.values()) else "failed"
        failure = error or step_error(code, outcome, 1, key)
        if keep_state:
            if node.on_error is not None and not held:
                close_agent(key)
                fail_step(node, key, failure)
                return
            incident(key, code)
            return
        if held and state is not None:
            close_agent(key, keep=True, held=held)
            current_state.agents[key] = state.model_copy(update={"failure": AgentFailure(code=code, error=failure)})
            for name in sorted(held):
                incident(name, "WV-TASK-AMBIGUOUS")
            return
        if node.on_error is not None:
            close_agent(key)
            fail_step(node, key, failure)
            return
        # The agent's own key holds the incident, as an action's key does; Operate resolves it there.
        close_agent(key, keep=True)
        incident(key, code)

    def held_call_ended(
        node: AgentNode, reference: AgentKeyRef, identifier: str, state: AgentState, completion: RuntimeEvent
    ) -> None:
        """A call the failed agent held in doubt ended through a person's resolution: a reconciled result, or a failure
        confirmed to have changed nothing (the revoked lease fences the worker's own result). Once no such call is left,
        the agent's failure goes where it would have."""
        nonlocal current_state
        assert state.failure is not None
        key = reference.key.agent
        if (
            reference.key.review
            or reference.tool is None
            or completion.type not in {"task_completed", "step_failed"}
            or not any(call.key == identifier and call.status == "running" for call in state.calls)
        ):
            raise KernelError("WV-RUNTIME-EVENT")
        current_state.active.remove(identifier)
        current_state.waits.pop(identifier, None)
        # The call may have been held twice: by recovery before the agent failed, then by the agent's own failure once
        # that resolution let the deferred failure run. The resolution closed its own incident; the agent's hold, always
        # at generation 0, closes here, since one resolution settles the call.
        current_state.incidents.pop(f"{identifier}:0", None)
        current_state = current_state.model_copy(
            update={
                "incident": current_state.incidents[min(current_state.incidents)].code
                if current_state.incidents
                else None,
                # Without an incident left, the barrier its hold raised is gone again, as lift() leaves it; a manual
                # pause keeps it until the run is resumed.
                "status": "waiting"
                if current_state.status == "suspended"
                and not current_state.incidents
                and not current_state.manual_paused
                else current_state.status,
            }
        )
        if completion.type == "step_failed":
            error = tool_failure(reference, identifier, completion)[1]
            result.steps.append(StepChange(node_id=identifier, status="failed", output=None, error=error))
        else:
            result.steps.append(
                StepChange(node_id=identifier, status="completed", output=completion.data.get("output"))
            )
        calls = [call.model_copy(update={"status": "done"}) if call.key == identifier else call for call in state.calls]
        current_state.agents[key] = state.model_copy(update={"calls": calls})
        if any(call.status == "running" and call.key in current_state.active for call in calls):
            return
        if node.on_error is not None:
            close_agent(key)
            fail_step(node, key, state.failure.error)
            return
        close_agent(key, keep=True)
        incident(key, state.failure.code)

    def agent_guard(
        node: AgentNode, key: str, identifier: str, purpose: str, value: JsonValue, state: AgentState | None
    ) -> bool:
        """Whether a turn's answer or the agent's output fits its guard. One that breaks it, in an agent with an
        onError setting, fails the agent there; without a setting the run keeps its incident at the agent's key."""
        try:
            guard(node.path, purpose, value)
        except KernelError as broken:
            code = str(broken)
            if code not in HANDLED_KERNEL_CODES or node.on_error is None:
                raise
            error = step_error(code, "failed", 1, identifier)
            if identifier != key:
                # The turn ran, but its answer is refused: its own record says so.
                result.steps.append(StepChange(node_id=identifier, status="failed", output=None, error=error))
            agent_failed(node, key, code, state, error=error)
            return False
        return True

    def close_agent(key: str, *, keep: bool = False, held: set[str] | frozenset[str] = frozenset()) -> None:
        """End an agent: settle every turn, tool and review it still has open, except the calls it holds in doubt,
        and drop its state."""
        for name in [name for name in current_state.active if name.startswith(key + "#") and name not in held]:
            current_state.active.remove(name)
            current_state.waits.pop(name, None)
            result.commands.append(ControlCommand(kind="settle", node_id=name))
        current_state.agents.pop(key, None)
        current_state.waits.pop(key, None)
        if not keep and key in current_state.active:
            current_state.active.remove(key)

    def agent_event(reference: AgentKeyRef, identifier: str, completion: RuntimeEvent) -> None:
        """A turn or a tool call of an agent ended: the agent's pure loop decides what follows."""
        nonlocal current
        node, agent = reference.node, reference.key.agent
        state = current_state.agents.get(agent)
        if state is None:
            raise KernelError("WV-RUNTIME-EVENT")
        # A failure while the agent decides belongs to the agent's own key.
        current = agent
        if state.failure is not None:
            held_call_ended(node, reference, identifier, state, completion)
            return
        if reference.key.call is None and completion.type != "step_failed":
            if (
                completion.type != "task_completed"
                or "output" not in completion.data
                or reference.key.turn != state.turn
            ):
                raise KernelError("WV-RUNTIME-EVENT")
            value = completion.data["output"]
            current_state.active.remove(identifier)
            if not agent_guard(node, agent, identifier, "agent_turn_output", value, state):
                return
            result.steps.append(StepChange(node_id=identifier, status="completed", output=value))
            effects = turn_completed(
                ir, node, agent, state, TurnOutput.model_validate(value), current_state.agent_tokens
            )
        elif completion.type == "step_failed" and reference.key.call is None:
            # A turn failed for good and the agent's setting takes it: the step's error names the turn.
            if reference.key.turn != state.turn:
                raise KernelError("WV-RUNTIME-EVENT")
            code, error = turn_failure(identifier, completion)
            current_state.active.remove(identifier)
            result.steps.append(StepChange(node_id=identifier, status="failed", output=None, error=error))
            agent_failed(node, agent, code, state, error=error)
            return
        elif completion.type == "step_failed":
            if reference.key.review or reference.tool is None:
                raise KernelError("WV-RUNTIME-EVENT")
            code, error = tool_failure(reference, identifier, completion)
            current_state.active.remove(identifier)
            current_state.waits.pop(identifier, None)
            result.steps.append(StepChange(node_id=identifier, status="failed", output=None, error=error))
            try:
                effects = tool_failed(ir, node, state, identifier, code, current_state.agent_tokens)
            except ValueError:
                raise KernelError("WV-RUNTIME-EVENT") from None
        elif reference.key.review and reference.tool is not None and reference.key.call is not None:
            decision, comment, digest = review_answer(identifier, completion)
            current_state.active.remove(identifier)
            current_state.waits.pop(identifier, None)
            if decision == "expired":
                # Nobody answered in time: the open review task closes with its deadline.
                result.commands.append(ControlCommand(kind="settle", node_id=identifier))
            result.steps.append(
                StepChange(node_id=identifier, status="completed", output=completion.data.get("output"))
            )
            call = call_key(agent, reference.key.turn, reference.key.call)
            try:
                effects = review_decided(ir, node, state, call, decision, comment, digest, current_state.agent_tokens)
            except ValueError:
                raise KernelError("WV-RUNTIME-EVENT") from None
        elif not reference.key.review and reference.tool is not None and reference.target is not None:
            content, is_error = reference.target.result(ir, reference.tool, completion, state.rules)
            current_state.active.remove(identifier)
            current_state.waits.pop(identifier, None)
            result.steps.append(
                StepChange(node_id=identifier, status="completed", output=completion.data.get("output"))
            )
            effects = tool_resolved(ir, node, state, identifier, content, is_error, current_state.agent_tokens)
        else:
            raise KernelError("WV-RUNTIME-EVENT")
        agent_effects(node, agent, effects)

    def turn_failure(key: str, completion: RuntimeEvent) -> tuple[str, JsonObject]:
        """The code and error object of a turn's final failure; a turn changes nothing, so any outcome is handled."""
        data = completion.data
        code, outcome, attempts = data.get("code"), data.get("outcome", "unknown"), data.get("attempts", 1)
        if not isinstance(code, str) or outcome not in STEP_OUTCOMES or not isinstance(attempts, int):
            raise KernelError("WV-RUNTIME-EVENT")
        try:
            return code, step_error(code, cast(StepOutcome, outcome), attempts, key)
        except ValueError as error:
            raise KernelError("WV-RUNTIME-EVENT") from error

    def tool_failure(reference: AgentKeyRef, key: str, completion: RuntimeEvent) -> tuple[str, JsonObject]:
        """The code and error object of a tool call's final failure. An unknown outcome of a call that changes data
        and is never retried is never handed on: it keeps its incident until a person says what happened."""
        data = completion.data
        code, outcome, attempts = data.get("code"), data.get("outcome", "unknown"), data.get("attempts", 1)
        if (
            not isinstance(code, str)
            or not 0 < len(code) <= 128
            or outcome not in STEP_OUTCOMES
            or not isinstance(attempts, int)
            or isinstance(attempts, bool)
            or attempts < 0
        ):
            raise KernelError("WV-RUNTIME-EVENT")
        assert reference.tool is not None and reference.target is not None
        if outcome == "unknown" and reference.target.side_effect(ir, reference.tool) == "non_idempotent":
            raise KernelError("WV-RUNTIME-EVENT")
        try:
            return code, step_error(code, cast(StepOutcome, outcome), attempts, key)
        except ValueError as error:
            raise KernelError("WV-RUNTIME-EVENT") from error

    def review_answer(
        key: str, completion: RuntimeEvent
    ) -> tuple[Literal["approve", "reject", "expired"], str | None, str | None]:
        """A review's decision, its comment and the digest the task service copied from the stored task."""
        if completion.type == "wait_elapsed":
            due = current_state.waits.get(key)
            if due is None or completion.data.get("deadline") != due.isoformat() or completion.timestamp < due:
                raise KernelError("WV-RUNTIME-EARLY-WAKEUP")
            return "expired", None, None
        output = completion.data.get("output")
        if completion.type != "human_completed" or not isinstance(output, dict):
            raise KernelError("WV-RUNTIME-EVENT")
        decision, data, digest = output.get("decision"), output.get("data"), completion.data.get("input_digest")
        if decision not in REVIEW_DECISIONS or not isinstance(data, dict) or not isinstance(digest, str):
            raise KernelError("WV-RUNTIME-EVENT")
        try:
            validate(ir, review_form(), data)
        except ValueError:
            raise KernelError("WV-RUNTIME-EVENT") from None
        comment = data.get("comment")
        return cast(Literal["approve", "reject"], decision), cast(str | None, comment), digest

    def agent_timeout(key: str, completion: RuntimeEvent) -> None:
        due = current_state.waits.get(key)
        if due is None or completion.data.get("deadline") != due.isoformat() or completion.timestamp < due:
            raise KernelError("WV-RUNTIME-EARLY-WAKEUP")
        node = nodes[node_of(key)]
        assert isinstance(node, AgentNode)
        agent_failed(node, key, "WV-AGENT-TIMEOUT", current_state.agents.get(key))

    def agent_memory_loaded(node: AgentNode, key: str, completion: RuntimeEvent) -> None:
        """The agent's conversation arrived: the pure loop checks it and sends turn 1."""
        nonlocal current
        state = current_state.agents.get(key)
        if state is None:
            raise KernelError("WV-RUNTIME-EVENT")
        current = key
        try:
            entries = loaded_entries(state, completion.data)
        except ValueError:
            raise KernelError("WV-RUNTIME-EVENT") from None
        test = completion.data.get("test", False) is True
        agent_effects(node, key, memory_loaded(ir, node, key, state, entries, current_state.agent_tokens, test=test))

    def accept(completion: RuntimeEvent) -> None:
        nonlocal current, current_state
        identifier = completion.data.get("node_id")
        generation = completion.data.get("generation", 0)
        generation = generation if isinstance(generation, int) and not isinstance(generation, bool) else 0
        if isinstance(identifier, str) and identifier in failing:
            # Its result failed validation in an earlier pass: the step ran, so it may have applied.
            route_failure(identifier, failing[identifier], "unknown", generation)
            return
        if completion.type == "wait_elapsed" and split_deadline(identifier) is not None:
            deadline_due(cast(str, identifier), completion)
            return
        if isinstance(identifier, str) and identifier not in current_state.active and ended_by_person(identifier):
            # A late result of work a person already settled by hand: nothing is left for it to decide.
            return
        if not isinstance(identifier, str) or identifier not in current_state.active:
            raise KernelError("WV-RUNTIME-EVENT")
        if split_phase(identifier) is not None:
            phase_result(identifier, completion)
            return
        node = nodes[node_of(identifier)]
        if isinstance(node, AgentNode):
            reference = agent_key(ir, identifier, current_state.agents)
            if reference is not None:
                agent_event(reference, identifier, completion)
                return
            if completion.type == "wait_elapsed" and "#" not in identifier:
                agent_timeout(identifier, completion)
                return
            if completion.type == "memory_loaded" and "#" not in identifier:
                agent_memory_loaded(node, identifier, completion)
                return
            raise KernelError("WV-RUNTIME-EVENT")
        if completion.type == "step_failed":
            if handles(node, identifier, completion.data.get("effect", "unknown")):
                error = reported_failure(node, identifier, completion)
                current_state.active.remove(identifier)
                current_state.waits.pop(identifier, None)
                handled_participant(identifier)
                fail_step(node, identifier, error)
                return
            code = completion.data.get("code")
            if not isinstance(code, str) or not code or owner_of(identifier) is None:
                raise KernelError("WV-RUNTIME-EVENT")
            route_failure(identifier, code, completion.data.get("effect", "unknown"), generation)
            return
        if isinstance(node, ForEachNode) and completion.type == "wait_elapsed" and "~" in identifier:
            due = current_state.waits.get(identifier)
            if due is None or completion.data.get("deadline") != due.isoformat() or completion.timestamp < due:
                raise KernelError("WV-RUNTIME-EARLY-WAKEUP")
            current_state.active.remove(identifier)
            current_state.waits.pop(identifier)
            start_iterations(identifier.partition("~")[0])
            return
        if isinstance(node, CallWorkflowNode) and completion.type == "call_completed":
            status = completion.data.get("status")
            if (
                node.on_failure != "continue"
                and completion.data.get("reconciled") is not True
                and status in {"failed", "cancelled", "timed_out"}
                and handles(node, identifier, completion.data.get("effect", "unknown"))
            ):
                # A child that did not succeed is this step's failure, and its onError setting handles it.
                failure, child = completion.data.get("output"), completion.data.get("child_run_id")
                if not isinstance(child, str):
                    raise KernelError("WV-RUNTIME-EVENT")
                validate(ir, CALL_ERROR_SCHEMA, failure)
                failure = cast(JsonObject, failure)
                error = step_error(
                    cast(str, failure["code"]),
                    "failed" if status == "failed" else "unknown",
                    generation + 1,
                    identifier,
                    message=cast(str, failure["message"]) if status == "failed" else None,
                    child_run_id=child,
                )
                current_state.active.remove(identifier)
                handled_participant(identifier)
                fail_step(node, identifier, error)
                return
            holder = owner_of(identifier) if node.txn is not None else None
            if (
                holder is not None
                and completion.data.get("reconciled") is not True
                and completion.data.get("status") != "succeeded"
                and (node.on_failure != "continue" or record(holder).status not in {"open", "committing"})
            ):
                # A called participant that did not succeed fails its step; its own effect says what may remain.
                failure = completion.data.get("output")
                code = failure.get("code") if isinstance(failure, dict) else None
                route_failure(
                    identifier,
                    code if isinstance(code, str) else "WV-CALL-FAILED",
                    completion.data.get("effect", "unknown"),
                    generation,
                )
                return
            value, failure = call_result(ir, node, completion.data)
            if failure is not None:
                # A waiting call that stops on failure fails the run with the child's code and message.
                current = identifier
                current_state.active.remove(identifier)
                end_run("failed", cast(str, failure["code"]), failure)
                return
            if node.on_failure != "continue":
                guard(node.path, "call_output", value)
            complete(node, identifier, value)
            current_state.active.remove(identifier)
            ended = completion.data.get("status") == "succeeded" or completion.data.get("reconciled") is True
            failed = None if ended else completion.data.get("effect", "unknown")
            if node.txn is not None and settled(node, identifier, value, failed):
                return
            queue.append(successor(identifier))
            return
        if isinstance(node, WaitNode) and completion.type == "wait_elapsed":
            due = current_state.waits.get(identifier)
            if due is None or completion.data.get("deadline") != due.isoformat() or completion.timestamp < due:
                raise KernelError("WV-RUNTIME-EARLY-WAKEUP")
            complete(node, identifier, None)
            current_state.active.remove(identifier)
            current_state.waits.pop(identifier)
            queue.append(successor(identifier))
            return
        if "output" not in completion.data:
            raise KernelError("WV-RUNTIME-EVENT")
        if isinstance(node, ActionNode) and completion.type == "task_completed":
            definition = action(node)[1]
            validate_action(ir, definition, "output", completion.data["output"])
            guard(node.path, "action_output", completion.data["output"])
            schema = definition.spec.output_schema
        elif isinstance(node, HumanTaskNode) and completion.type == "human_completed":
            schema = {
                "type": "object",
                "properties": {
                    "decision": {"type": "string", "enum": cast(list[JsonValue], node.decisions)},
                    "data": node.form_schema,
                },
                "required": ["decision", "data"],
                "additionalProperties": False,
            }
        elif isinstance(node, SignalNode) and completion.type == "signal_received":
            schema = ir.schemas[node.schema_ref]
        else:
            raise KernelError("WV-RUNTIME-EVENT")
        value = completion.data["output"]
        validate(ir, schema, value)
        complete(node, identifier, value)
        current_state.active.remove(identifier)
        current_state.waits.pop(identifier, None)
        if isinstance(node, ActionNode) and node.txn is not None and settled(node, identifier, value):
            return
        queue.append(successor(identifier))

    try:
        if not cursor.admitted:
            if event.type in {"paused", "resumed"}:
                paused = event.type == "paused"
                if current_state.manual_paused == paused:
                    raise KernelError("WV-RUNTIME-STATE")
                current_state = current_state.model_copy(
                    update={"manual_paused": paused, "control_revision": current_state.control_revision + 1}
                )
                if paused or current_state.incidents or current_state.incident is not None:
                    return checkpoint(result.model_copy(update={"state": current_state}))
                lift()
                return checkpoint(result.model_copy(update={"state": current_state}), done=not queue)
            if event.type == "cancelled":
                if event.data.get("skip_undo") is True:
                    # A reconciler stops the run without undoing anything: its open transactions end where they are.
                    for open_key in [k for k in transaction_keys() if record(k).status in UNSETTLED]:
                        force_end(open_key)
                end_run("cancelled")
                lift_if_clear()
                return checkpoint(result.model_copy(update={"state": current_state}), done=not queue)
            if event.type == "incident_opened" and event.data.get("node_id") == HELD_NODE:
                # A run too large to undo its transactions holds them, open, behind an in-doubt incident that only its
                # Force end closes. It is recorded without the kernel (the run is past its limits); replay agrees.
                if (
                    event.data.get("code") != HELD_CODE
                    or not unsettled(current_state)
                    or HELD_INCIDENT in current_state.incidents
                ):
                    raise KernelError("WV-RUNTIME-EVENT")
                current_state.incidents[HELD_INCIDENT] = IncidentState(
                    node_id=HELD_NODE, code=HELD_CODE, origin_code="WV-RUNTIME-CAPACITY"
                )
                current_state = current_state.model_copy(
                    update={
                        "status": "suspended",
                        "incident": current_state.incidents[min(current_state.incidents)].code,
                    }
                )
                return checkpoint(result.model_copy(update={"state": current_state}))
            if event.type == "incident_resolved":
                key = event.data.get("incident_key")
                kind = event.data.get("kind")
                prior = current_state.incidents.get(str(key))
                if state.status != "suspended" or (prior is None and key != "@legacy"):
                    raise KernelError("WV-RUNTIME-STATE")
                try:
                    moves = moves_rules(event.data)
                except KernelError:
                    return refused_resolution()
                if moves:
                    if not rules_2():
                        drop_parked_joins()
                    current_state = current_state.model_copy(update={"transaction_rules": TRANSACTION_RULES})
                if prior is not None and prior.code in IN_DOUBT_CODES:
                    # A transaction in doubt moves only through the resolutions made for it.
                    current_state.incidents.pop(str(key))
                    current_state = current_state.model_copy(
                        update={
                            "incident": current_state.incidents[min(current_state.incidents)].code
                            if current_state.incidents
                            else None
                        }
                    )
                    current = prior.node_id
                    try:
                        resolve_transaction(str(key), prior, kind, event.data)
                    except KernelError:
                        return refused_resolution()
                    if current_state.status not in RUN_TERMINAL and not (
                        current_state.incidents or current_state.manual_paused
                    ):
                        lift()
                    return checkpoint(result.model_copy(update={"state": current_state}), done=not queue)
                if (
                    prior is not None
                    and kind not in {"retry_safe", "terminate"}
                    and rules_2()
                    and txns is not None
                    and leftover(txns, current_state, prior)
                ):
                    # The run no longer waits for this step: there is no result or failure to accept for it.
                    return refused_resolution()
                if kind == "terminate":
                    if not unsettled(current_state):
                        terminate("cancelled")
                        return checkpoint(result.model_copy(update={"state": current_state}))
                    # Its transactions are undone first; the incident is resolved now.
                    current_state.incidents.pop(str(key), None)
                    current_state = current_state.model_copy(
                        update={
                            "incident": current_state.incidents[min(current_state.incidents)].code
                            if current_state.incidents
                            else None
                        }
                    )
                    end_run("cancelled")
                    if current_state.status not in RUN_TERMINAL and not current_state.incidents:
                        if current_state.manual_paused:
                            current_state = current_state.model_copy(update={"status": "waiting"})
                        else:
                            lift()
                    return checkpoint(result.model_copy(update={"state": current_state}), done=not queue)
                if prior is None or kind not in {"retry_safe", "accept_reconciled_result", "accept_reconciled_failure"}:
                    raise KernelError("WV-RUNTIME-EVENT")
                if kind == "accept_reconciled_failure" and (
                    error_policy(ir, prior.node_id) == "stop" or not confirmable(prior.node_id, prior.code)
                ):
                    # Only a step with an On error setting can go on after its effect was confirmed not to happen.
                    raise KernelError("WV-RUNTIME-EVENT")
                if kind == "retry_safe" and not retriable(prior):
                    # Nothing would run again: only terminate ends this incident.
                    return refused_resolution()
                if kind == "accept_reconciled_result" and node_of(prior.node_id) not in nodes:
                    # An incident at the run itself or at a key that is no step: no step waits for a result there.
                    return refused_resolution()
                current_state.incidents.pop(str(key))
                current_state = current_state.model_copy(
                    update={
                        "incident": current_state.incidents[min(current_state.incidents)].code
                        if current_state.incidents
                        else None
                    }
                )
                if kind == "retry_safe" and prior.code == "WV-AGENT-BUDGET":
                    budget_node = nodes[node_of(prior.node_id)]
                    budget_state = current_state.agents.get(prior.node_id)
                    if not isinstance(budget_node, AgentNode) or budget_state is None or budget_state.granted:
                        raise KernelError("WV-RUNTIME-EVENT")
                    current = prior.node_id
                    agent_effects(
                        budget_node,
                        prior.node_id,
                        budget_granted(ir, budget_node, budget_state, current_state.agent_tokens),
                    )
                if kind == "accept_reconciled_failure":
                    attempts = event.data.get("attempts", prior.generation)
                    completion = event.model_copy(
                        update={
                            "type": "step_failed",
                            "data": {
                                "node_id": prior.node_id,
                                "generation": prior.generation,
                                "code": "WV-TASK-RECONCILED-FAILURE",
                                "outcome": "failed",
                                "attempts": attempts,
                                "effect": "none",
                            },
                        }
                    )
                    if any(e.data.get("node_id") == prior.node_id for e in current_state.deferred_results):
                        raise KernelError("WV-RUNTIME-EVENT")
                    current_state.deferred_results.append(completion)
                elif kind == "accept_reconciled_result":
                    if isinstance(nodes[node_of(prior.node_id)], CallWorkflowNode):
                        # A reconciled call result arrives as the child's successful completion.
                        completion = event.model_copy(
                            update={
                                "type": "call_completed",
                                "data": {**event.data, "status": "succeeded", "reconciled": True},
                            }
                        )
                    else:
                        completion = event.model_copy(update={"type": "task_completed"})
                    if any(e.data.get("node_id") == prior.node_id for e in current_state.deferred_results):
                        raise KernelError("WV-RUNTIME-EVENT")
                    current_state.deferred_results.append(completion)
                if current_state.incidents or current_state.manual_paused:
                    return checkpoint(result.model_copy(update={"state": current_state}))
                lift()
            elif event.type == "timed_out":
                deadline = event.data.get("deadline")
                if not isinstance(deadline, str):
                    raise KernelError("WV-RUNTIME-EVENT")
                try:
                    due = datetime.fromisoformat(deadline)
                except ValueError as error:
                    raise KernelError("WV-RUNTIME-EVENT") from error
                if due.tzinfo is None or event.timestamp < due:
                    raise KernelError("WV-RUNTIME-EARLY-TIMEOUT")
                if unsettled(current_state):
                    # The run's transactions settle first; the run then ends timed out.
                    end_run("timed_out")
                    lift_if_clear()
                    return checkpoint(result.model_copy(update={"state": current_state}), done=not queue)
                terminate("timed_out")
                # Retain historical sequential timeout transition shape.
                if not state.branches and not state.loops:
                    result.commands.clear()
                return checkpoint(result.model_copy(update={"state": current_state}))
            elif event.type == "step_failed":
                # A step failed for good. The event closes the step's interim failure incident, as a scheduled retry
                # does, then goes to the step's onError setting or its transaction (or waits behind another barrier).
                inside = in_transaction(txns, current)
                if current not in current_state.active or (not inside and error_policy(ir, current) == "stop"):
                    raise KernelError("WV-RUNTIME-EVENT")
                generation = event.data.get("generation", 0)
                if not isinstance(generation, int) or isinstance(generation, bool) or generation < 0:
                    raise KernelError("WV-RUNTIME-EVENT")
                if not isinstance(nodes[node_of(current)], AgentNode) and (
                    not inside or handles(nodes[node_of(current)], current, event.data.get("effect", "unknown"))
                ):
                    reported_failure(nodes[node_of(current)], current, event)
                interim = current_state.incidents.get(f"{current}:{generation}")
                if interim is not None and interim.code != "WV-TASK-FAILED":
                    raise KernelError("WV-RUNTIME-STATE")
                current_state.incidents.pop(f"{current}:{generation}", None)
                current_state = current_state.model_copy(
                    update={
                        "incident": current_state.incidents[min(current_state.incidents)].code
                        if current_state.incidents
                        else None,
                        "status": "suspended" if current_state.incidents else current_state.status,
                    }
                )
                observe(current, event.data)
                if (current_state.incidents or current_state.manual_paused) and not settlement_event(
                    txns, state, event
                ):
                    if any(e.data.get("node_id") == current for e in current_state.deferred_results):
                        raise KernelError("WV-RUNTIME-EVENT")
                    current_state.deferred_results.append(event.model_copy(deep=True))
                    return checkpoint(result.model_copy(update={"state": current_state}))
                accept(event)
                if current_state.status == "suspended" and not (current_state.incidents or current_state.manual_paused):
                    lift()
            elif event.type in {"task_failed", "incident_opened", "recovery_scheduled"}:
                if current not in current_state.active:
                    raise KernelError("WV-RUNTIME-EVENT")
                generation = event.data.get("generation", 0)
                if not isinstance(generation, int) or isinstance(generation, bool) or generation < 0:
                    raise KernelError("WV-RUNTIME-EVENT")
                key = f"{current}:{generation}"
                if event.type == "recovery_scheduled":
                    scheduled = event.data.get("next_attempt_at")
                    if not isinstance(scheduled, str):
                        raise KernelError("WV-RUNTIME-EVENT")
                    try:
                        due = datetime.fromisoformat(scheduled)
                    except ValueError as error:
                        raise KernelError("WV-RUNTIME-EVENT") from error
                    if due.tzinfo is None or due < event.timestamp:
                        raise KernelError("WV-RUNTIME-EVENT")
                    prior = current_state.incidents.get(key)
                    if prior is not None and prior.code != "WV-TASK-FAILED":
                        raise KernelError("WV-RUNTIME-STATE")
                    if not current_state.incidents and state.incident not in {None, "WV-TASK-FAILED"}:
                        raise KernelError("WV-RUNTIME-STATE")
                    current_state.incidents.pop(key, None)
                    current_state = current_state.model_copy(
                        update={
                            "incident": current_state.incidents[min(current_state.incidents)].code
                            if current_state.incidents
                            else None
                        }
                    )
                    observe(current, event.data)
                    if current_state.incidents or current_state.manual_paused:
                        return checkpoint(result.model_copy(update={"state": current_state}))
                    lift()
                else:
                    code = "WV-TASK-FAILED" if event.type == "task_failed" else event.data.get("code")
                    if not isinstance(code, str) or not code:
                        raise KernelError("WV-RUNTIME-EVENT")
                    if event.type == "task_failed" and not runs_task(current):
                        raise KernelError("WV-RUNTIME-EVENT")
                    if event.type == "task_failed":
                        observe(current, event.data)
                    # Recovery's incident names the model's own code it was first reported as, when there is one.
                    origin = event.data.get("origin_code") if event.type == "incident_opened" else None
                    if origin is not None and (
                        not isinstance(origin, str) or origin not in AI_ERRORS or not runs_model(ir, current)
                    ):
                        raise KernelError("WV-RUNTIME-EVENT")
                    incident(current, code, generation, origin)
                    return checkpoint(result.model_copy(update={"state": current_state}))
            elif event.type == "started":
                if state.status != "queued" or state.accepted_sequence:
                    raise KernelError("WV-RUNTIME-EVENT")
                validate(ir, ir.schemas[ir.input_schema], state.input)
                if event.data.get("admission_policy") == "classified-v1":
                    state = state.model_copy(update={"admission_policy": "classified-v1"})
                    current_state = current_state.model_copy(update={"admission_policy": "classified-v1"})
                if txns is not None:
                    # Undo steps name operation keys, which start with the run's ID.
                    try:
                        run_id = UUID(str(event.data.get("run_id")))
                    except ValueError as error:
                        raise KernelError("WV-RUNTIME-EVENT") from error
                    current_state = current_state.model_copy(update={"run_id": run_id})
                if moves_rules(event.data):
                    current_state = current_state.model_copy(update={"transaction_rules": TRANSACTION_RULES})
                queue.append(ir.graph.entry)
                ends: datetime | None = (
                    checked_deadline(event.timestamp, ir.timeout_seconds) if ir.timeout_seconds else None
                )
                cap = event.data.get("not_after")
                if cap is not None:
                    # A called step that can't be undone runs no later than the deadline its caller's hold check
                    # counted on, however late it started.
                    try:
                        bound = datetime.fromisoformat(str(cap))
                    except ValueError as error:
                        raise KernelError("WV-RUNTIME-EVENT") from error
                    if bound.tzinfo is None:
                        raise KernelError("WV-RUNTIME-EVENT")
                    ends = bound if ends is None else min(ends, bound)
                if ends is not None:
                    result.commands.append(Deadline(node_id="@run", deadline=ends))
            else:
                if (state.status == "suspended" or state.manual_paused) and not settlement_event(txns, state, event):
                    # Validate the immutable fact now, but keep every continuation behind the barrier.
                    accept(event)
                    if any(e.data.get("node_id") == current for e in state.deferred_results):
                        raise KernelError("WV-RUNTIME-EVENT")
                    current_state = state.model_copy(deep=True)
                    current_state = current_state.model_copy(update={"accepted_sequence": event.sequence})
                    current_state.deferred_results.append(event.model_copy(deep=True))
                    return checkpoint(Transition(state=current_state))
                accept(event)
                lift_if_clear()
            return checkpoint(result.model_copy(update={"state": current_state}), done=not queue)
        while queue:
            current = queue.pop(0)
            node = nodes[node_of(current)]
            suffix = loop_suffix(current)
            if current in failing:
                # Its evaluation failed in an earlier pass of this event (or a debug session scripted its failure):
                # nothing it would have done happens. Its setting handles that, or its transaction does.
                handled_code = failing[current] in HANDLED_KERNEL_CODES or owner_of(current) is None
                if handled_code and handles(node, current, "none"):
                    attempts = 0 if isinstance(node, (ActionNode, CallWorkflowNode)) else 1
                    fail_step(node, current, step_error(failing[current], "not_started", attempts, current))
                else:
                    route_failure(current, failing[current], "none")
            elif not runs_now(node, current):
                pass
            elif isinstance(node, StartNode):
                queue.append(successor(current))
            elif isinstance(node, EndNode):
                output = mapping(node, current, cast(JsonObject, node.output.model_dump(by_alias=True)))
                validate(ir, ir.schemas[ir.output_schema], output)
                current_state = current_state.model_copy(update={"output": output, "status": "succeeded"})
                return checkpoint(result.model_copy(update={"state": current_state}))
            elif isinstance(node, TransformNode):
                value = mapping(node, current, cast(JsonObject, node.value.model_dump(by_alias=True)))
                guard(node.path + "/value", "transform_output", value)
                complete(node, current, value)
                queue.append(successor(current))
            elif isinstance(node, DecisionTableNode):
                dependency = next(
                    d for d in ir.dependencies if d.digest == node.dependency and d.kind == "DecisionTable"
                )
                value = mapping(node, current, cast(JsonObject, node.input.model_dump(by_alias=True)))
                guard(node.path + "/with", "decision_input", value)
                decision = evaluate_decision_table(
                    cast(JsonObject, dependency.document["spec"]),
                    value,
                    bundle={d.reference: d.document for d in ir.dependencies if d.kind == "Schema"},
                )
                guard(node.path, "decision_output", decision.output)
                complete(
                    node,
                    current,
                    decision.output,
                    {"matched_rule_ids": list(decision.matched_rule_ids), "used_default": decision.used_default},
                )
                queue.append(successor(current))
            elif isinstance(node, FailNode):
                if owner_of(current) is not None:
                    # An explicit abort inside a transaction undoes it; the block then fails with this code.
                    route_failure(current, node.code, "none")
                else:
                    end_run("failed", node.code, {"code": node.code, "message": node.message})
                    if current_state.status in RUN_TERMINAL:
                        return checkpoint(result.model_copy(update={"state": current_state}))
            elif isinstance(node, TransactionNode):
                if current in current_state.transactions or current in current_state.joins:
                    raise KernelError("WV-RUNTIME-ACTIVATION")
                business_key = None
                if node.business_key is not None:
                    business_key = mapping(node, current, cast(JsonObject, node.business_key.model_dump(by_alias=True)))
                    validate(ir, BUSINESS_KEY_SCHEMA, business_key)
                if current_state.run_id is None:
                    raise KernelError("WV-RUNTIME-STATE")
                current_state.transactions[current] = TransactionRecord(
                    business_key=cast(str | None, business_key),
                    business_key_withheld=txns is not None and node.id in txns.withheld,
                    opened_at=event.timestamp,
                )
                result.commands.append(ControlCommand(kind="transaction", node_id=current))
                # The body runs as one block frame, joined at the transaction's join.
                key = branch_key(node.id, "body", suffix)
                current_state.branches[key] = BranchState(
                    owner=node.id,
                    name="body",
                    target=node.target,
                    parent=frame_key(node, current),
                    visible=deepcopy(bindings(current_state, node, current)),
                )
                join = JoinState(
                    owner=current,
                    node_id=node.join + suffix,
                    mode="selected",
                    branches=[key],
                    concurrency=1,
                    required_count=1,
                )
                current_state.joins[current] = join
                spawn(join)
            elif isinstance(node, CallWorkflowNode):
                if current in current_state.active:
                    raise KernelError("WV-RUNTIME-ACTIVATION")
                reference, callee = called_workflow(ir, node)
                value = mapping(node, current, cast(JsonObject, node.input.model_dump(by_alias=True)))
                # The called workflow's own input schema, even for an artifact compiled without the guard.
                validate(ir, cast(JsonObject, callee["inputSchema"]), value)
                guard(node.path + "/with", "call_input", value)
                business_key = None
                if node.business_key is not None:
                    business_key = mapping(node, current, cast(JsonObject, node.business_key.model_dump(by_alias=True)))
                    validate(ir, BUSINESS_KEY_SCHEMA, business_key)
                waits = node.mode == "wait"
                joined: tuple[TaskTransaction, bool] | None = None
                if node.txn is not None:
                    # A called participant is bounded by its called workflow's own time limit.
                    limit = cast(int, callee["timeoutSeconds"])
                    if not admit(node, current, limit):
                        if queue:
                            return checkpoint(result.model_copy(update={"state": current_state}), done=False)
                        continue
                    joined = register(node, current, checked_deadline(event.timestamp, limit))
                result.commands.append(
                    CallIntent(
                        node_id=current,
                        workflow_digest=node.dependency,
                        workflow_reference=reference,
                        input=value,
                        mode=node.mode,
                        on_failure=(node.on_failure or "stop") if waits else None,
                        business_key=cast(str | None, business_key),
                        transaction=joined[0] if joined else None,
                        settlement=bool(joined and joined[1]),
                    )
                )
                if waits:
                    current_state.active.append(current)
                    result.steps.append(StepChange(node_id=current, status="waiting"))
                else:
                    # A detached call continues at once; its child starts after this transition commits.
                    complete(node, current, None)
                    queue.append(successor(current))
            elif isinstance(node, (SwitchNode, ParallelNode)):
                if current in current_state.joins:
                    raise KernelError("WV-RUNTIME-ACTIVATION")
                if isinstance(node, ParallelNode):
                    targets = [(b.name, b.target) for b in node.branches]
                    concurrency = node.concurrency
                else:
                    targets = [("default", node.default)]
                    concurrency = 1
                    for case in node.cases:
                        choice = mapping(node, current, cast(JsonObject, case.when.model_dump(by_alias=True)))
                        if not isinstance(choice, bool):
                            raise KernelError("WV-RUNTIME-PREDICATE")
                        if choice:
                            targets = [(case.branch, case.target)]
                            break
                if operational:
                    current_size = logical_size(current_state, STATE_BYTES)
                    visible_size = logical_size(bindings(current_state, node, current), STATE_BYTES)
                    if current_size + len(targets) * (visible_size + 1024) > STATE_BYTES:
                        raise RuntimeCapacityError()
                keys = []
                for name, target in targets:
                    key = branch_key(node.id, name, suffix)
                    keys.append(key)
                    current_state.branches[key] = BranchState(
                        owner=node.id,
                        name=name,
                        target=target,
                        parent=frame_key(node, current),
                        visible=deepcopy(bindings(current_state, node, current)),
                    )
                join = JoinState(
                    owner=current,
                    node_id=node.join + suffix,
                    mode="all" if isinstance(node, ParallelNode) else "selected",
                    branches=keys,
                    concurrency=concurrency,
                    required_count=len(keys),
                )
                current_state.joins[current] = join
                spawn(join)
            elif isinstance(node, BranchOutputNode) and isinstance(nodes[node.owner], ForEachNode):
                # One iteration's result: collect it at its element position, then release the iteration.
                branch = frame(current_state, node, current)
                assert branch is not None and branch.index is not None
                if branch.status != "running":
                    raise KernelError("WV-RUNTIME-ACTIVATION")
                value = mapping(node, current, cast(JsonObject, node.output.model_dump(by_alias=True)))
                guard(node.path, "branch_output", value)
                size = measure_value(value)
                loop_node = cast(ForEachNode, nodes[node.owner])
                owner = node.owner + enclosing_suffix(current)
                loop = current_state.loops[owner]
                collected = not (loop_node.collect == "nonNull" and value is None)
                output_bytes = loop.output_bytes + (size + int(loop.output_bytes > 0) if collected else 0)
                if 2 + output_bytes > LOOP_OUTPUT_BYTES:
                    raise KernelError("WV-RUNTIME-LOOP-OUTPUT")
                loop.outputs[str(branch.index)] = value
                loop.running.remove(branch.index)
                loop = loop.model_copy(update={"completed": loop.completed + 1, "output_bytes": output_bytes})
                current_state.loops[owner] = loop
                result.steps.append(StepChange(node_id=current, status="completed", output=value))
                result.commands.append(
                    ControlCommand(kind="accept_output", node_id=current, branch=node.branch, index=branch.index)
                )
                release(loop_node, owner, branch.index)
                if loop.completed == loop.count:
                    queue.append(loop.join)
                else:
                    start_iterations(owner)
            elif isinstance(node, BranchOutputNode):
                branch = frame(current_state, node, current)
                assert branch is not None
                if branch.status != "running":
                    raise KernelError("WV-RUNTIME-ACTIVATION")
                value = mapping(node, current, cast(JsonObject, node.output.model_dump(by_alias=True)))
                guard(node.path, "branch_output", value)
                measure_value(value)
                branch = branch.model_copy(update={"output": value, "status": "completed"})
                key = branch_key(node.owner, node.branch, suffix)
                current_state.branches[key] = branch
                result.steps.append(StepChange(node_id=current, status="completed", output=value))
                result.commands.append(ControlCommand(kind="accept_output", node_id=current, branch=node.branch))
                owner = node.owner + suffix
                join = current_state.joins[owner]
                join.completed.append(key)
                join.completed.sort()
                join = join.model_copy(update={"completed_count": len(join.completed)})
                current_state.joins[owner] = join
                if join.completed_count == join.required_count:
                    queue.append(join.node_id)
                else:
                    spawn(join)
            elif isinstance(node, JoinNode) and node.mode == "error":
                owner = node.owner + suffix
                path_join = current_state.joins.get(owner)
                # A transaction's body join stays under the same key once the block succeeded.
                if path_join is not None and (
                    path_join.mode == "error" or not isinstance(nodes[node.owner], TransactionNode)
                ):
                    # The step's error path finished: the step ends failed, with the path's output.
                    if (
                        path_join.mode != "error"
                        or path_join.status != "waiting"
                        or path_join.completed_count != path_join.required_count
                    ):
                        raise KernelError("WV-RUNTIME-JOIN")
                    value = current_state.branches[path_join.branches[0]].output
                    measure_value(value)
                    owner_node = nodes[node.owner]
                    enclosing = frame(current_state, owner_node, owner)
                    owned = current_state.steps if enclosing is None else enclosing.steps
                    recorded = cast(JsonObject, cast(JsonObject, owned[owner_node.id])["error"])
                    owned[owner_node.id] = {"output": value, "error": recorded}
                    result.steps.append(StepChange(node_id=owner, status="failed", output=value, error=recorded))
                    result.steps.append(StepChange(node_id=current, status="completed", output=value))
                    result.commands.append(ControlCommand(kind="join", node_id=current))
                    # The path's frame and join live only while it runs.
                    del current_state.branches[path_join.branches[0]]
                    del current_state.joins[owner]
                # Without an error join the step succeeded and its error path never ran.
                queue.append(successor(current))
            elif isinstance(node, JoinNode) and node.mode == "each":
                owner = node.owner + suffix
                loop_node = cast(ForEachNode, nodes[node.owner])
                loop = current_state.loops[owner]
                if loop.status != "running" or loop.running or loop.completed != loop.count:
                    raise KernelError("WV-RUNTIME-JOIN")
                value = [loop.outputs[str(index)] for index in range(loop.count)]
                if loop_node.collect == "nonNull":
                    value = [item for item in value if item is not None]
                measure_value(value)
                complete(loop_node, owner, value)
                result.steps.append(StepChange(node_id=current, status="completed", output=value))
                result.commands.append(ControlCommand(kind="join", node_id=current))
                current_state.loops[owner] = loop.model_copy(
                    update={"status": "joined", "items": [], "outputs": {}, "visible": {}}
                )
                if (growing := growing_containers.get()) is not None:
                    growing.discard(loop.items)
                    growing.discard(loop.outputs)
                queue.append(successor(current))
            elif isinstance(node, JoinNode) and node.mode == "transaction":
                owner = node.owner + suffix
                join = current_state.joins[owner]
                transaction = record(owner)
                if transaction.status == "open":
                    # The body ended on a path without a step that can't be undone: that decides the transaction.
                    commit(owner)
                    transaction = record(owner)
                if transaction.status == "committing" and confirming(transaction):
                    update(owner, resume=[*transaction.resume, current])
                elif transaction.status == "committing":
                    if join.status != "waiting" or join.completed_count != join.required_count:
                        raise KernelError("WV-RUNTIME-JOIN")
                    value = joined_output(current_state, join)
                    measure_value(value)
                    complete(nodes[node.owner], owner, value)
                    result.steps.append(StepChange(node_id=current, status="completed", output=value))
                    result.commands.append(ControlCommand(kind="join", node_id=current))
                    current_state.joins[owner] = join.model_copy(update={"status": "joined"})
                    update(owner, status="completed", ended_at=event.timestamp)
                    if current_state.ending is not None:
                        maybe_end()
                    else:
                        queue.append(successor(current))
                elif transaction.status in {"compensated", "cancelled"}:
                    # A clean rollback fails the block: with the code of the fail step that asked for it, or as undone.
                    why = transaction.cause
                    asked = nodes.get(node_of(why.instance_key)) if why is not None else None
                    asked_to = False
                    if isinstance(asked, FailNode) and why is not None and why.code == asked.code:
                        failure = {"code": asked.code, "message": asked.message}
                        asked_to = True
                    else:
                        failure = {"code": "WV-TXN-ROLLED-BACK", "message": TRANSACTION_MESSAGES["WV-TXN-ROLLED-BACK"]}
                    current_state.joins[owner] = join.model_copy(update={"status": "terminated"})
                    block = cast(TransactionNode, nodes[node.owner])
                    if not asked_to and block.on_error is not None and current_state.ending is None:
                        # The block's setting handles a clean rollback: nothing it did remains applied.
                        # Its error object reads the step error copy, like every other handled failure.
                        fail_step(block, owner, step_error(failure["code"], "failed", 1, owner))
                    else:
                        current = owner
                        end_run("failed", failure["code"], cast(JsonObject, failure))
                        if current_state.status in RUN_TERMINAL:
                            return checkpoint(result.model_copy(update={"state": current_state}))
                else:
                    raise KernelError("WV-RUNTIME-JOIN")
            elif isinstance(node, JoinNode):
                owner = node.owner + suffix
                join = current_state.joins[owner]
                if join.status != "waiting" or join.completed_count != join.required_count:
                    raise KernelError("WV-RUNTIME-JOIN")
                value = joined_output(current_state, join)
                measure_value(value)
                complete(nodes[node.owner], owner, value)
                result.steps.append(StepChange(node_id=current, status="completed", output=value))
                result.commands.append(ControlCommand(kind="join", node_id=current))
                current_state.joins[owner] = join.model_copy(update={"status": "joined"})
                queue.append(successor(current))
            elif isinstance(node, ForEachNode):
                if current in current_state.loops:
                    raise KernelError("WV-RUNTIME-ACTIVATION")
                items = mapping(node, current, cast(JsonObject, node.items.model_dump(by_alias=True)))
                if not isinstance(items, list):
                    raise KernelError("WV-RUNTIME-LOOP-ITEMS")
                guard(node.path + "/items", "loop_items", items)
                if len(items) > node.max_items:
                    raise KernelError("WV-RUNTIME-LOOP-LIMIT")
                loop = LoopState(
                    owner=current,
                    join=node.join + suffix,
                    count=len(items),
                    concurrency=node.concurrency,
                    items=items,
                    visible=deepcopy(bindings(current_state, node, current)),
                )
                current_state.loops[current] = loop
                if (growing := growing_containers.get()) is not None:
                    growing.add(loop.items)
                    growing.add(loop.outputs)
                if items:
                    start_iterations(current)
                else:
                    queue.append(node.join + suffix)
            elif isinstance(node, AgentNode):
                if current in current_state.active:
                    raise KernelError("WV-RUNTIME-ACTIVATION")
                start_agent(node, current)
            elif isinstance(node, (ActionNode, SignalNode, WaitNode, HumanTaskNode)):
                if current in current_state.active:
                    raise KernelError("WV-RUNTIME-ACTIVATION")
                # A step that can't be undone is not dispatched when a reservation would not outlast it.
                if (
                    isinstance(node, ActionNode)
                    and node.txn is not None
                    and not admit(node, current, action(node)[1].spec.timeout_seconds)
                ):
                    if queue:
                        return checkpoint(result.model_copy(update={"state": current_state}), done=False)
                    continue
                current_state.active.append(current)
                result.steps.append(StepChange(node_id=current, status="waiting"))
                if isinstance(node, HumanTaskNode):
                    title = mapping(node, current, cast(JsonObject, node.title.model_dump(by_alias=True)))
                    context = mapping(node, current, cast(JsonObject, node.context.model_dump(by_alias=True)))
                    validate(ir, {"type": "string", "minLength": 1, "maxLength": 512}, title)
                    validate(ir, {"type": "object"}, context)
                    expiry = checked_deadline(event.timestamp, node.expiry_seconds) if node.expiry_seconds else None
                    result.commands.append(
                        HumanTaskIntent(
                            node_id=current,
                            assignment=node.assignment,
                            title=cast(str, title),
                            context=cast(JsonObject, context),
                            form_schema=node.form_schema,
                            decisions=node.decisions,
                            due_at=checked_deadline(event.timestamp, node.due_seconds) if node.due_seconds else None,
                            expires_at=expiry,
                        )
                    )
                    if expiry:
                        current_state.waits[current] = expiry
                        result.commands.append(Deadline(node_id=current, deadline=expiry))
                elif isinstance(node, ActionNode):
                    reference, definition = action(node)
                    value = mapping(node, current, cast(JsonObject, node.input.model_dump(by_alias=True)))
                    validate_action(ir, definition, "input", value)
                    implementation = definition.spec.implementation
                    due_by = checked_deadline(event.timestamp, definition.spec.timeout_seconds)
                    joined = register(node, current, due_by) if node.txn is not None else None
                    result.commands.append(
                        TaskIntent(
                            node_id=current,
                            action_digest=node.dependency,
                            action_reference=reference,
                            input=value,
                            connection_slot=node.connection,
                            task_type=implementation.task_type
                            if isinstance(implementation, WorkerImplementation)
                            else None,
                            task_version=implementation.task_version
                            if isinstance(implementation, WorkerImplementation)
                            else None,
                            deadline=due_by,
                            transaction=joined[0] if joined else None,
                            settlement=bool(joined and joined[1]),
                        )
                    )
                else:
                    wait_deadline = checked_deadline(
                        event.timestamp, node.duration_seconds if isinstance(node, WaitNode) else node.timeout_seconds
                    )
                    current_state.waits[current] = wait_deadline
                    result.commands.append(
                        Deadline(
                            node_id=current,
                            deadline=wait_deadline,
                            name=node.name if isinstance(node, SignalNode) else None,
                        )
                    )
            if queue:
                return checkpoint(result.model_copy(update={"state": current_state}), done=False)
        if current_state.status not in RUN_TERMINAL:
            # A transaction that went into doubt during this event keeps the run held.
            status = "suspended" if current_state.incidents else "waiting"
            current_state = current_state.model_copy(update={"status": status})
        return checkpoint(result.model_copy(update={"state": current_state}))
    except (ExpressionFailure, DecisionFailure, KernelError) as error:
        code = error.code if isinstance(error, (ExpressionFailure, DecisionFailure)) else str(error)
        step_failure = (
            isinstance(error, (ExpressionFailure, DecisionFailure))
            or code.startswith("WV-SCHEMA-")
            or code in STEP_FAILURE_CODES
        )
        failed = nodes.get(node_of(current)) if cursor.admitted else None
        # Only a step evaluated after the event was admitted is handled; a result refused while admitting it ran.
        handled = code in HANDLED_KERNEL_CODES and isinstance(failed, HandlesErrors) and failed.on_error is not None
        if current not in failing and ((step_failure and in_transaction(txns, current)) or handled):
            # A step failed: reduce the event again, failing that step instead of evaluating it. Its setting or its
            # transaction then decides what follows.
            fresh = Transition(state=cursor.origin.model_copy(deep=True))
            growing = growing_containers.get()
            if growing is not None:
                for container in (fresh.steps, fresh.commands, fresh.state.input):
                    if isinstance(container, (list, dict)):
                        growing.add(container)
                for loop in fresh.state.loops.values():
                    growing.add(loop.items)
                    growing.add(loop.outputs)
            return cursor.model_copy(
                update={
                    "result": fresh,
                    "ready": [],
                    "admitted": False,
                    "done": False,
                    "current": None,
                    "turn_units": 0,
                    "turn_intents": 0,
                    "failing": {**failing, current: code},
                    "released": {},
                }
            )
        current_state = state.model_copy(deep=True)
        current_state = current_state.model_copy(update={"accepted_sequence": event.sequence})
        incident(current, code)
        # The accepted run still owns its overall timeout, even when all partial
        # node work is rolled back behind an incident barrier.
        return checkpoint(
            Transition(
                state=current_state,
                commands=[
                    command
                    for command in result.commands
                    if isinstance(command, Deadline) and command.node_id == "@run"
                ],
            )
        )
