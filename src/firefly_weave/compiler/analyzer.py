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

"""Pure catalog resolution and conservative structured control/data-flow analysis."""

from __future__ import annotations

import copy
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Literal, cast

from firefly_weave.compiler.action_config import (
    ACTION_CONFIG_CODES,
    ActionConfigCheck,
    ActionConfigIssue,
    ActionConfigValidator,
)
from firefly_weave.compiler.agent_tools import runs_model_task
from firefly_weave.compiler.agents import (
    MESSAGES as AGENT_MESSAGES,
)
from firefly_weave.compiler.agents import (
    agent_expressions,
    agent_shape_issues,
    analyze_agent,
    runs_turn_task,
    secret_input,
    without_agent_shape_issues,
)
from firefly_weave.compiler.calls import (
    BUSINESS_KEY_SCHEMA,
    CALL_MESSAGES,
    CallGraph,
    call_output_schema,
    check_call_target,
    detached_failure_paths,
    without_detached_failures,
    workflow_steps,
)
from firefly_weave.compiler.catalog import CatalogResource, CatalogSnapshot, FrozenDocument, ResourceKind
from firefly_weave.compiler.decision_tables import (
    DECISION_MESSAGES,
    DecisionFailure,
    expression_roots,
    validate_decision_expressions,
)
from firefly_weave.compiler.expression_types import InferredType, SchemaShapes, infer_expression
from firefly_weave.compiler.expressions import (
    COLLECTION_COMPARISONS,
    TEXT_OPERATORS,
    ExpressionFailure,
    count_expression_nodes,
    measure_value,
    pointer_segments,
)
from firefly_weave.compiler.language_support import unsupported_uses
from firefly_weave.compiler.llm import llm_action_valid, llm_input, llm_output_schema
from firefly_weave.compiler.loops import (
    LOOP_ROOTS,
    MAX_CONCURRENT_TASKS,
    LoopScope,
    index_schema,
    item_schema,
    loops_schema,
    output_schema,
)
from firefly_weave.compiler.parser import ParsedSource
from firefly_weave.compiler.platform_catalog import platform_references, platform_schema, platform_schema_digests
from firefly_weave.compiler.platform_events import check_event_trigger, platform_view
from firefly_weave.compiler.schema_profile import DEFAULT_CONTRACT_LIMITS, SchemaLimits
from firefly_weave.compiler.schemas import (
    Documents,
    TotalLimit,
    pattern_total,
    shared_checks,
    spend,
    total_issue,
    validate_contract_payload,
    validate_payload,
    validate_schema,
)
from firefly_weave.compiler.secret_marks import (
    CLEAR,
    EVERY,
    SECRET,
    Each,
    Either,
    Fields,
    Mark,
    MarkReader,
    Schema,
    expression_mark,
    within,
)
from firefly_weave.compiler.source_map import Place, pointer_child, pointer_text
from firefly_weave.compiler.step_errors import (
    ERROR_MESSAGES,
    continued_output,
    error_path_output,
    error_shape_issues,
    without_error_shape_issues,
)
from firefly_weave.compiler.transactions import (
    RULE_CODES,
    RULE_MESSAGES,
    Choice,
    Element,
    Fork,
    Other,
    Participant,
    Repeat,
    TransactionBody,
    TransactionIssue,
    UndoFacts,
    check_transaction,
    undo_shape_issues,
    without_undo_shape_issues,
)
from firefly_weave.compiler.transactions import Sequence as StepSequence
from firefly_weave.compiler.typecheck import TypeCheckLimit, check_compatibility, schema_types
from firefly_weave.contracts.definitions import SideEffect, load_definition
from firefly_weave.contracts.diagnostics import Diagnostic, RelatedLocation, SourceRange, SuggestedEdit, bounded_path
from firefly_weave.contracts.language_features import UNDO_FIELDS, UNDO_KINDS
from firefly_weave.contracts.limits import Limits
from firefly_weave.contracts.step_errors import STEP_ERROR_SCHEMA
from firefly_weave.contracts.transactions import DEFAULT_HOLD_SECONDS, TRANSIENT_WORKER_CODES, UndoMode, UndoPhase
from firefly_weave.contracts.values import JsonObject, JsonValue

_DEFAULT_LIMITS = Limits()
_DEFAULT_SCHEMA_LIMITS = SchemaLimits()
# Text operator operands: (the schema every accepted value fits, schemas that reject the operand outright). An operand
# is rejected when its declared type, or for a list its declared item type, can never be text; an empty list still
# passes because it has no items to convert.
_TEXT_PART: JsonObject = {"type": ["string", "integer", "number", "boolean"]}
_NOT_TEXT_PART: JsonObject = {"type": ["null", "object", "array"]}
_TEXT_LIST: tuple[JsonObject, tuple[JsonObject, ...]] = (
    {"type": "array", "items": _TEXT_PART},
    (
        {"type": ["null", "object", "string", "number", "integer", "boolean"]},
        {"type": "array", "items": _NOT_TEXT_PART},
    ),
)
_SEPARATOR: tuple[JsonObject, tuple[JsonObject, ...]] = (
    {"type": "string"},
    ({"type": ["null", "object", "array", "number", "integer", "boolean"]},),
)
_POINTER = re.compile(r"^/spec(?:/(?:[^~/]|~[01])*)*$")
# The longest name of a parallel branch: the place of each step inside a branch names it.
MAX_BRANCH_NAME = 64
# The code a reference to a missing catalog resource is reported under, by the resource's kind; any other kind is
# reported as UNKNOWN_RESOURCE.
UNKNOWN_REFERENCE_CODES: dict[str, str] = {
    "Action": "UNKNOWN_ACTION",
    "Connector": "UNKNOWN_CONNECTOR",
    "TaskCapability": "UNKNOWN_TASK",
    "Adapter": "UNKNOWN_ADAPTER",
    "Workflow": "UNKNOWN_WORKFLOW",
}
UNKNOWN_RESOURCE = "UNKNOWN_RESOURCE"
_MESSAGES = {
    "BRANCH_NAME": f"A parallel branch name can have at most {MAX_BRANCH_NAME} characters.",
    "UNKNOWN_COMPATIBILITY": "Schema containment is unproved; runtime validation is required.",
    "REFERENCE_PRESENCE": "Reference presence is unproved; runtime validation is required.",
    "UNAVAILABLE_REFERENCE": "Referenced step does not dominate this expression in its lexical scope.",
    "CATALOG_PENDING": "This reference is checked against the project catalog when the definition is compiled.",
    "RESERVED_SCHEMA": "The platform provides this schema, so a catalog can't bring its own schema under that name.",
    "LOOP_ITEMS": "The items of a loop must be a list.",
    "LOOP_SCOPE": (
        "/item, /index and /loops are available only inside a forEach body, and /loops/ID must name an enclosing loop."
    ),
    "LOOP_SIGNAL": "A loop body cannot wait for a signal; move the wait before or after the loop.",
    "LOOP_BODY_INCOMPLETE": "The loop body never completes, so any non-empty list would stop the run.",
    "LOOP_FANOUT": (
        f"Nested concurrency can issue more than {MAX_CONCURRENT_TASKS:,} tasks at once; "
        "work will be spread over several turns."
    ),
    "LOOP_DEPTH": "Loops can be nested at most {limit:,} deep.",
    "LOOP_MAX_ITEMS": "maxItems exceeds this platform's limit of {limit:,}.",
    "LOOP_BUDGET": (
        "Nested loops could run more than {limit:,} iterations in one run; lower maxItems on an inner loop."
    ),
    "UNKNOWN_WORKFLOW": CALL_MESSAGES["UNKNOWN_WORKFLOW"],
    "CALL_MODE": CALL_MESSAGES["CALL_MODE"],
    "ERROR_PATH": ERROR_MESSAGES["ERROR_PATH"],
    "ON_ERROR_AMBIGUOUS": ERROR_MESSAGES["ON_ERROR_AMBIGUOUS"],
} | {RULE_CODES[key]: message for key, message in RULE_MESSAGES.items() if "{" not in message}


def _message(code: str, **values: object) -> str:
    """The message for ``code``; ``values`` fill the configured limits that some messages name."""
    template = _MESSAGES.get(code, "Definition violates the " + code.lower().replace("_", " ") + " contract.")
    return template.format(**values) if values else template


def _long_branch_name(document: JsonValue) -> str | None:
    """The place of the branches of the first parallel step with a name over ``MAX_BRANCH_NAME``.

    The walk stops there, before the places of the steps inside, which would repeat the name.
    """
    for step, path in workflow_steps(document):
        branches = step.get("branches") if step.get("kind") == "parallel" else None
        if isinstance(branches, dict) and any(len(name) > MAX_BRANCH_NAME for name in branches):
            return path + "/branches"
    return None


def reference_available(step_id: str, completed: frozenset[str]) -> bool:
    return step_id in completed


# A model runs only in an AI step, which supplies the run's token cap, the data notice and the reviewed transcript.
UNDO_MODEL_MESSAGE = "An undo action can't run an AI model: only an AI step runs a model, under the run's token cap."
# An action step carries no AI profile, so activation could never check its model against the AI policy.
ACTION_MODEL_MESSAGE = (
    "An action step can't run an AI model: use an AI step, so activation checks its model against the AI policy."
)
# What an undo phase reads besides what its step saw: the step's own operation key and outcome, and the transaction.
UNDO_ROOTS = frozenset({"participant", "transaction"})
PARTICIPANT_SCHEMA: JsonObject = {
    "type": "object",
    "properties": {"operationKey": {"type": "string"}, "outcome": {"type": "string", "enum": ["done", "unknown"]}},
    "required": ["operationKey", "outcome"],
    "additionalProperties": False,
}
TRANSACTION_SCHEMA: JsonObject = {
    "type": "object",
    "properties": {"id": {"type": "string"}, "businessKey": {"type": ["string", "null"]}},
    "required": ["id", "businessKey"],
    "additionalProperties": False,
}


def severity_for_unknown(strict: bool) -> Literal["error", "warning"]:
    return "error" if strict else "warning"


@dataclass(frozen=True)
class RuntimeGuard:
    path: str
    purpose: str
    schema: FrozenDocument


@dataclass(frozen=True)
class AnalyzedBranch:
    name: str
    path: str
    steps: tuple[AnalyzedStep, ...]
    output: FrozenDocument
    output_schema: FrozenDocument
    completes: bool


@dataclass(frozen=True)
class AnalyzedStep:
    id: str
    kind: str
    path: str
    scope: tuple[str, ...]
    definition: FrozenDocument
    output_schema: FrozenDocument
    branches: tuple[AnalyzedBranch, ...] = ()
    completes: bool = True
    reachable: bool = True
    # How a step inside a transaction is undone: mode, hold, and each phase with the reference it uses.
    participation: FrozenDocument | None = None
    # An AI agent's compiled tools, as lowering writes them.
    agent: FrozenDocument | None = None


@dataclass(frozen=True)
class ScopeCapture:
    """What an expression at one definition path may read, captured during analysis."""

    input_schema: JsonObject
    # Steps whose outputs are visible, in execution order: step ID to (kind, output schema).
    steps: tuple[tuple[str, str, JsonObject], ...]
    # Enclosing loops, outermost first.
    loops: tuple[LoopScope, ...]
    # False when every path to the position fails, so the compiler never evaluates it.
    evaluated: bool
    # Steps whose error object may be read, in execution order: step ID, kind, and whether it is always there (inside
    # the step's own error path) rather than only after a failure.
    errors: tuple[tuple[str, str, bool], ...] = ()
    # Inside a confirm, cancel or compensate: the phase and the ID of the step it settles, whose operation key and
    # outcome, and whose transaction, the expression may read.
    undo: tuple[UndoPhase, str] | None = None


@dataclass(frozen=True)
class AnalysisResult:
    kind: Literal["Workflow", "Action", "Connector", "DecisionTable"] | None
    definition: FrozenDocument | None
    resolved_resources: tuple[CatalogResource, ...]
    typed_graph: tuple[AnalyzedStep, ...]
    runtime_guards: tuple[RuntimeGuard, ...]
    source_hash: str
    _diagnostics: tuple[FrozenDocument, ...] = field(repr=False)
    error_count: int = 0
    omitted_count: int = 0
    schema_truncated: bool = False
    # Steps that are the first irreversible step of a transaction on some path, and per transaction, the steps
    # reached only after one.
    pivots: frozenset[str] = frozenset()
    after_pivot: tuple[tuple[str, tuple[str, ...]], ...] = ()

    @property
    def diagnostics(self) -> tuple[Diagnostic, ...]:
        # Diagnostic.related and suggestedEdit are shallow model fields; copy at the boundary.
        return tuple(Diagnostic.model_validate(item.value) for item in self._diagnostics)

    @property
    def ok(self) -> bool:
        return self.definition is not None and self.error_count == 0

    @property
    def truncated(self) -> bool:
        return self.omitted_count > 0 or self.schema_truncated


def _object(properties: dict[str, JsonValue]) -> JsonObject:
    return {"type": "object", "properties": properties, "required": list(properties), "additionalProperties": False}


def _children(expression: JsonObject, path: Place) -> list[tuple[JsonObject, Place]]:
    """The operands of an expression, each with its place, which names it in full only when it is reported."""
    if "object" in expression:
        within: Place = (path, "object")
        return [
            (cast(JsonObject, child), (within, key)) for key, child in cast(JsonObject, expression["object"]).items()
        ]
    if "array" in expression:
        within = (path, "array")
        return [
            (cast(JsonObject, child), (within, str(i)))
            for i, child in enumerate(cast(list[JsonValue], expression["array"]))
        ]
    if "op" in expression:
        within = ((path, "op"), "args")
        operands = cast(list[JsonValue], cast(JsonObject, expression["op"])["args"])
        return [(cast(JsonObject, child), (within, str(i))) for i, child in enumerate(operands)]
    return []


class _Analyzer:
    def __init__(
        self,
        source: ParsedSource,
        catalog: CatalogSnapshot,
        strict: bool,
        limits: Limits,
        schema_limits: SchemaLimits,
        contract_limits: SchemaLimits,
        concurrency: int,
        action_validators: Mapping[str, ActionConfigValidator] | None = None,
        *,
        catalog_absent: bool = False,
        capture: str | None = None,
    ) -> None:
        self.source, self.catalog, self.strict = source, catalog, strict
        # A definition path whose scope analysis records in ``captured``.
        self.capture = capture
        self.captured: ScopeCapture | None = None
        self.kinds: dict[str, str] = {}
        self.action_validators = dict(action_validators or {})
        # Offline authoring: every catalog reference is pending rather than unknown.
        self.catalog_absent = catalog_absent
        self.pending: list[Diagnostic] = []
        # Steps whose output is unconstrained only because the catalog is absent.
        self.pending_outputs: set[str] = set()
        self.limits, self.schema_limits, self.contract_limits = limits, schema_limits, contract_limits
        self.concurrency = concurrency
        self.issues: list[Diagnostic] = []
        self.error_count = self.omitted_count = 0
        self.schema_truncated = False
        self.guards: list[RuntimeGuard] = []
        self.resolved: dict[tuple[ResourceKind, str], CatalogResource] = {}
        self.checked: dict[tuple[ResourceKind, str], bool] = {}
        self.bundle: dict[str, JsonObject] = Documents({key: item.value for key, item in catalog.schemas.items()})
        # Platform schema names already refused because the catalog brought its own schema under them.
        self.refused_schemas: set[str] = set()
        self.ids: dict[str, str] = {}
        self.signals: dict[str, str] = {}
        self.expression_count = self.step_count = 0
        self.input_schema: JsonObject = {}
        # The input schema inference last read, and what it reads in its place (see ``input_view``).
        self.read_input: tuple[JsonObject, JsonObject] | None = None
        # The schemas that inferences read, such as the outputs of steps, each measured once.
        self.shapes = SchemaShapes()
        for platform in (STEP_ERROR_SCHEMA, PARTICIPANT_SCHEMA, TRANSACTION_SCHEMA):
            self.shapes.keep(platform)
        self.connections: JsonObject = {}
        self.llm_profiles: JsonObject = {}
        self.kind: Literal["Workflow", "Action", "Connector", "DecisionTable"] | None = None
        self.definition: FrozenDocument | None = None
        # Loops enclosing the position being analyzed, outermost first, and where each one's item may hold a value
        # marked secret.
        self.loops: tuple[LoopScope, ...] = ()
        self.item_marks: tuple[Mark, ...] = ()
        # Where the output of each step that later steps see may hold a value marked secret, read with ``secret_marks``.
        self.output_marks: dict[str, Mark] = {}
        self.secret_marks = MarkReader(self.bundle)
        # Every loop as (path, product of the enclosing loops' maxItems, its maxItems, whether it holds no loop).
        self.loop_chains: list[tuple[str, int, int, bool]] = []
        # The analyzed workflow's exact reference, and the calls each catalog workflow makes.
        self.reference = ""
        self.calls = CallGraph(catalog)
        # The transaction enclosing the position being analyzed: its ID and its default hold; and the undo phase
        # being analyzed, whose expressions may read /participant and /transaction.
        self.transaction: tuple[str, int] | None = None
        self.undo: UndoPhase | None = None
        self.undo_step = ""
        self.participants: dict[str, Participant] = {}
        self.pivots: set[str] = set()
        self.after_pivot: dict[str, tuple[str, ...]] = {}
        # What each step's failure does once it is analyzed, and the steps whose error path is being analyzed.
        self.error_policies: dict[str, str] = {}
        self.error_owners: tuple[str, ...] = ()
        # Run memory keys of the AI agents analyzed so far: the first agent's scope and key path.
        self.run_memories: dict[str, tuple[tuple[str, ...], str]] = {}

    def location(self, path: str) -> SourceRange | None:
        while path not in self.source.locations and path:
            path = path.rsplit("/", 1)[0]
        return self.source.locations.get(path)

    @staticmethod
    def order(issue: Diagnostic) -> tuple[int, int, str, str]:
        source = issue.source
        return (source.line if source else 0, source.column if source else 0, issue.code, issue.path)

    def add(self, issue: Diagnostic, prefix: str = "") -> None:
        path = prefix + issue.path
        issue = issue.model_copy(update={"path": bounded_path(path), "source": self.location(path)})
        self.error_count += int(issue.severity == "error")
        self.schema_truncated |= issue.code == "WV-SCHEMA-DIAGNOSTICS_TRUNCATED"
        self.issues.append(issue)
        self.issues.sort(key=self.order)
        if len(self.issues) > self.limits.max_diagnostics:
            self.issues.pop()
            self.omitted_count += 1

    def issue(
        self,
        code: str,
        path: str,
        *,
        unknown: bool = False,
        stage: Literal["resolution", "semantic"] = "semantic",
        related: str | None = None,
        severity: Literal["error", "warning", "info"] | None = None,
        message: str | None = None,
        edit: SuggestedEdit | None = None,
    ) -> None:
        self.add(
            Diagnostic(
                code="WV-COMP-" + code,
                severity=severity or (severity_for_unknown(self.strict) if unknown else "error"),
                stage=stage,
                path=path,
                message=message or _message(code),
                related=[] if related is None else [RelatedLocation(path=related, source=self.location(related))],
                suggestedEdit=edit,
            )
        )

    def platform_schemas(self, schema: JsonObject, path: str) -> None:
        """Supply the platform schemas a checked schema references; a catalog may not bring its own under their names.

        Every schema the analysis checks passes here, the definition's own and those of the resources it uses, so an
        artifact carries a platform schema exactly when one of its schemas needs it.
        """
        for name, at in platform_references(schema).items():
            brought = self.catalog.schemas.get(name)
            if brought is None:
                if ("Schema", name) not in self.resolved:
                    supplied = FrozenDocument.from_value(cast(JsonObject, platform_schema(name)))
                    self.bundle[name] = supplied.value
                    self.resolved[("Schema", name)] = CatalogResource("Schema", name, supplied)
            elif brought.digest != platform_schema_digests()[name] and name not in self.refused_schemas:
                self.refused_schemas.add(name)
                self.issue("RESERVED_SCHEMA", path + at, stage="resolution")

    def refuse_reserved_schemas(self) -> None:
        """A catalog that brings its own schema under a platform schema's name is refused even where nothing uses it."""
        for name, digest in platform_schema_digests().items():
            brought = self.catalog.schemas.get(name)
            if brought is not None and brought.digest != digest and name not in self.refused_schemas:
                self.refused_schemas.add(name)
                self.issue("RESERVED_SCHEMA", "", stage="resolution")

    def freeze_schema(self, schema: JsonObject) -> FrozenDocument:
        measure_value(
            schema,
            limits=Limits(
                max_payload_bytes=self.schema_limits.max_schema_bytes,
                max_document_nodes=self.schema_limits.max_schema_nodes,
                max_depth=self.schema_limits.max_schema_depth,
            ),
        )
        return FrozenDocument.from_value(schema)

    def guard(self, path: str, purpose: str, schema: JsonObject) -> None:
        self.guards.append(RuntimeGuard(path, purpose, self.freeze_schema(schema)))

    def schema(self, schema: JsonObject, path: str) -> bool:
        self.platform_schemas(schema, path)
        issues = validate_schema(schema, self.bundle, limits=self.schema_limits)
        for issue in issues:
            self.add(issue, path)
        return not issues

    def compatibility(self, source: JsonObject, target: JsonObject, path: str, *, quiet: bool = False) -> None:
        try:
            result = check_compatibility(source, target, self.bundle, limits=self.schema_limits)
        except TypeCheckLimit:
            self.issue("RESOURCE_LIMIT", path)
            return
        if result == "incompatible":
            self.issue("TYPE_MISMATCH", path)
        elif result == "unknown":
            if not quiet:
                self.issue("UNKNOWN_COMPATIBILITY", path, unknown=True)
            self.guard(path, "compatibility", target)

    def reads_pending(self, expression: JsonObject) -> bool:
        """Whether a value reads an output that only the absent catalog leaves unconstrained."""
        pending_loops = {loop.id for loop in self.loops if loop.quiet}
        if not self.pending_outputs and not pending_loops:
            return False
        stack = [expression]
        while stack:
            node = stack.pop()
            if "ref" in node:
                segments = pointer_segments(cast(str, node["ref"]))
                if (
                    not segments
                    or (segments[0] == "steps" and (len(segments) == 1 or segments[1] in self.pending_outputs))
                    or (segments[0] == "item" and bool(self.loops) and self.loops[-1].quiet)
                    or (segments[0] == "loops" and (len(segments) == 1 or segments[1] in pending_loops))
                ):
                    return True
            stack.extend(child for child, _ in _children(node, ""))
        return False

    def resolve(self, kind: ResourceKind, reference: str, path: str) -> CatalogResource | None:
        resource = self.catalog.resolve(kind, reference)
        if resource is None and self.catalog_absent:
            # Without a catalog nothing can be resolved, so nothing is unknown yet; analysis continues
            # with an unconstrained output and complete compilation reports the real resolution.
            self.pending.append(
                Diagnostic(
                    code="WV-COMP-CATALOG_PENDING",
                    severity="info",
                    stage="resolution",
                    path=path,
                    message=_message("CATALOG_PENDING"),
                    source=self.location(path),
                )
            )
            return None
        if resource is None:
            code = UNKNOWN_REFERENCE_CODES.get(kind, UNKNOWN_RESOURCE)
            self.issue(code, path, stage="resolution")
            return None
        key = kind, reference
        self.resolved[key] = resource
        if key in self.checked:
            return resource if self.checked[key] else None
        self.checked[key] = False
        before = self.error_count
        value = resource.definition.value
        if kind in {"Action", "Connector", "DecisionTable"}:
            self.manifest(value, path, dependency=True)
        elif kind == "TaskCapability":
            self.schema(cast(JsonObject, value["inputSchema"]), path)
            self.schema(cast(JsonObject, value["outputSchema"]), path)
        elif kind == "Workflow":
            # A called workflow is an interface: its steps were checked when it was published.
            spec = cast(JsonObject, value["spec"])
            self.schema(cast(JsonObject, spec["inputSchema"]), path)
            self.schema(cast(JsonObject, spec["outputSchema"]), path)
        self.checked[key] = before == self.error_count
        return resource if self.checked[key] else None

    def manifest(self, value: JsonObject, path: str, *, dependency: bool = False, partial: bool = False) -> None:
        spec = cast(JsonObject, value["spec"])
        base = path if dependency else path + "/spec"
        kind = value["kind"]
        schema_names = ("configSchema", "authSchema") if kind == "Connector" else ("inputSchema", "outputSchema")
        valid = True
        for name in schema_names:
            valid = self.schema(cast(JsonObject, spec[name]), base + "/" + name) and valid
        if kind == "DecisionTable":
            previous_input = self.input_schema
            self.input_schema = cast(JsonObject, spec["inputSchema"])
            try:
                validate_decision_expressions(spec, limits=self.limits)
                output_schema = cast(JsonObject, spec["outputSchema"])
                if spec["hitPolicy"] == "collect" and validate_payload(
                    output_schema, [], self.bundle, limits=self.schema_limits
                ):
                    self.issue("DECISION_EMPTY_OUTPUT", base + "/outputSchema")
                row_schema = (
                    cast(JsonObject, output_schema["items"]) if spec["hitPolicy"] == "collect" else output_schema
                )
                for expression, location in expression_roots(spec):
                    location = base + location.removeprefix("/spec")
                    self.count(expression, location)
                    target: JsonObject = {"type": "boolean"} if location.endswith("/when") else row_schema
                    self.expression(expression, location, {}, target)
            except (DecisionFailure, ExpressionFailure) as failure:
                self.add(
                    Diagnostic(
                        code=failure.code,
                        severity="error",
                        stage="semantic",
                        path=base + failure.path.removeprefix("/spec"),
                        message=DECISION_MESSAGES.get(failure.code, "Decision rule violates its expression contract."),
                    )
                )
            finally:
                self.input_schema = previous_input
            return
        if kind == "Connector":
            if not partial:
                self.resolve("Adapter", cast(str, spec["adapter"]), base + "/adapter")
            limits = cast(JsonObject, spec["limits"])
            for name, descriptor in cast(JsonObject, spec["actions"]).items():
                descriptor = cast(JsonObject, descriptor)
                descriptor_path = pointer_child(base + "/actions", name)
                for key in ("inputSchema", "outputSchema", *(["configSchema"] if "configSchema" in descriptor else [])):
                    self.schema(cast(JsonObject, descriptor[key]), descriptor_path + "/" + key)
                if cast(int, descriptor["timeoutSeconds"]) > cast(int, limits["maxTimeoutSeconds"]):
                    self.issue("TIMEOUT_CONTRACT", descriptor_path + "/timeoutSeconds")
            return
        if kind == "Action" and not dependency:
            self.definite_failures(spec, base)
        if partial:
            return
        if "connection" in spec:
            requirement = cast(JsonObject, spec["connection"])
            self.resolve("Connector", cast(str, requirement["connector"]), base + "/connection/connector")
        implementation = cast(JsonObject, spec["implementation"])
        descriptor = None
        validator: ActionConfigValidator | None = None
        if implementation["kind"] == "worker":
            reference = f"{implementation['taskType']}@{implementation['taskVersion']}"
            task = self.resolve("TaskCapability", reference, base + "/implementation")
            if task is not None:
                descriptor = task.definition.value
        else:
            reference = cast(str, implementation["uses"])
            connector = self.resolve("Connector", reference, base + "/implementation/uses")
            if "routing" in spec:
                self.issue("ROUTING_CONTRACT", base + "/routing")
            if "connection" in spec and cast(JsonObject, spec["connection"])["connector"] != reference:
                self.issue("CONNECTION", base + "/connection")
            if connector is not None:
                connector_spec = cast(JsonObject, connector.definition.value["spec"])
                descriptor = cast(JsonObject, connector_spec["actions"]).get(cast(str, implementation["action"]))
                if descriptor is None:
                    self.issue("UNKNOWN_CONNECTOR_ACTION", base + "/implementation/action", stage="resolution")
                elif isinstance(descriptor, dict):
                    config_schema = cast(
                        JsonObject, descriptor.get("configSchema", {"type": "object", "maxProperties": 0})
                    )
                    if validate_payload(config_schema, implementation.get("config", {}), self.bundle):
                        self.issue("CONFIG_CONTRACT", base + "/implementation/config")
                    elif not dependency:
                        # Only the exact installed manifest selects trusted checks; published
                        # dependencies were checked when they were published.
                        validator = self.action_validators.get(connector.digest)
        if descriptor is None or not valid:
            return
        descriptor = cast(JsonObject, descriptor)
        self.compatibility(
            cast(JsonObject, spec["inputSchema"]), cast(JsonObject, descriptor["inputSchema"]), base + "/inputSchema"
        )
        self.compatibility(
            cast(JsonObject, descriptor["outputSchema"]), cast(JsonObject, spec["outputSchema"]), base + "/outputSchema"
        )
        if spec["sideEffect"] != descriptor["sideEffect"]:
            self.issue("SIDE_EFFECT_CONTRACT", base + "/sideEffect")
        if cast(int, spec["timeoutSeconds"]) > cast(int, descriptor["timeoutSeconds"]):
            self.issue("TIMEOUT_CONTRACT", base + "/timeoutSeconds")
        if validator is not None:
            self.action_config(validator, implementation, spec, base)

    def action_config(
        self, validator: ActionConfigValidator, implementation: JsonObject, spec: JsonObject, base: str
    ) -> None:
        config_path = base + "/implementation/config"
        check = ActionConfigCheck(
            action=cast(str, implementation["action"]),
            config=copy.deepcopy(implementation.get("config", {})),
            spec=copy.deepcopy(spec),
            schemas=copy.deepcopy(self.bundle),
        )
        try:
            issues = list(validator(check))
        except Exception:
            # Trusted descriptor code still fails closed with a stable, non-revealing diagnostic.
            self.issue("CONFIG_CONTRACT", config_path)
            return
        for item in issues[: self.limits.max_diagnostics]:
            if not isinstance(item, ActionConfigIssue):
                self.issue("CONFIG_CONTRACT", config_path)
                continue
            valid_path = isinstance(item.path, str) and _POINTER.fullmatch(item.path) is not None
            message = item.message if isinstance(item.message, str) and item.message.strip() else ""
            self.add(
                Diagnostic(
                    code="WV-COMP-" + (item.code if item.code in ACTION_CONFIG_CODES else "CONFIG_CONTRACT"),
                    severity="warning" if item.severity == "warning" else "error",
                    stage="semantic",
                    path=base + item.path.removeprefix("/spec") if valid_path else config_path,
                    message=message[:1000] or "Definition violates the connector configuration contract.",
                )
            )

    def preflight(self, steps: list[JsonObject], path: str, depth: int = 1) -> bool:
        for i, step in enumerate(steps):
            step_path = f"{path}/{i}"
            self.step_count += 1
            if self.step_count > self.limits.max_steps or depth > self.limits.max_depth:
                self.issue("STEP_LIMIT" if self.step_count > self.limits.max_steps else "DEPTH_LIMIT", step_path)
                return False
            identifier = cast(str, step["id"])
            if identifier in self.ids:
                self.issue("DUPLICATE_ID", step_path + "/id", related=self.ids[identifier])
            else:
                self.ids[identifier] = step_path + "/id"
            kind = step["kind"]
            if kind == "signal":
                name = cast(str, step["name"])
                if name in self.signals:
                    self.issue("DUPLICATE_SIGNAL", step_path + "/name", related=self.signals[name])
                else:
                    self.signals[name] = step_path + "/name"
                self.schema(cast(JsonObject, step["payloadSchema"]), step_path + "/payloadSchema")
            if kind == "humanTask":
                self.schema(cast(JsonObject, step["formSchema"]), step_path + "/formSchema")
                self.count(cast(JsonObject, step["title"]), step_path + "/title")
                self.count(cast(JsonObject, step["context"]), step_path + "/context")
            if kind == "llm":
                self.count(cast(JsonObject, step["prompt"]), step_path + "/prompt")
                self.count(cast(JsonObject, step["context"]), step_path + "/context")
            if kind == "agent":
                for expression, expression_path in agent_expressions(step, step_path):
                    self.count(expression, expression_path)
            if kind in {"action", "decisionTable", "transform"}:
                key = "value" if kind == "transform" else "with"
                self.count(cast(JsonObject, step[key]), step_path + "/" + key)
            if kind == "forEach":
                self.count(cast(JsonObject, step["items"]), step_path + "/items")
            if kind in {"callWorkflow", "transaction"} and "businessKey" in step:
                self.count(cast(JsonObject, step["businessKey"]), step_path + "/businessKey")
            if kind == "callWorkflow":
                self.count(cast(JsonObject, step["with"]), step_path + "/with")
            for name in ("confirm", "cancel", "compensate") if kind in UNDO_KINDS else ():
                if name in step:
                    self.count(cast(JsonObject, cast(JsonObject, step[name])["with"]), f"{step_path}/{name}/with")
            for _, child, child_path in self.branch_values(step, step_path):
                if "when" in child:
                    self.count(cast(JsonObject, child["when"]), child_path + "/when")
                if not self.preflight(cast(list[JsonObject], child["steps"]), child_path + "/steps", depth + 1):
                    return False
                self.count(cast(JsonObject, child["output"]), child_path + "/output")
        return True

    def count(self, expression: JsonObject, path: str) -> None:
        self.expression_count = count_expression_nodes(
            expression, limits=self.limits, initial_count=self.expression_count, path=path
        )

    @staticmethod
    def branch_values(step: JsonObject, path: str) -> list[tuple[str, JsonObject, str]]:
        if step["kind"] == "switch":
            return [
                (f"case:{i}", case, f"{path}/cases/{i}") for i, case in enumerate(cast(list[JsonObject], step["cases"]))
            ] + [("default", cast(JsonObject, step["default"]), path + "/default")]
        if step["kind"] == "parallel":
            return [
                (name, cast(JsonObject, branch), pointer_child(path + "/branches", name))
                for name, branch in sorted(cast(JsonObject, step["branches"]).items())
            ]
        if step["kind"] == "forEach":
            return [("body", cast(JsonObject, step["body"]), path + "/body")]
        values: list[tuple[str, JsonObject, str]] = []
        if step["kind"] == "transaction":
            # A transaction is its own block: its steps and output sit beside its other fields.
            values.append(("body", step, path))
        if isinstance(step.get("errorPath"), dict):
            values.append(("errorPath", cast(JsonObject, step["errorPath"]), path + "/errorPath"))
        return values

    def input_view(self) -> JsonObject:
        """The input schema as inference reads it: the platform's event view when the input names the platform event.

        The identity check digests the bundle's view, so it runs once per input schema, not once per reference. The
        input schema is checked, and its platform schemas supplied, before any expression reads it.
        """
        if self.read_input is None or self.read_input[0] is not self.input_schema:
            self.read_input = (self.input_schema, platform_view(self.input_schema, self.bundle) or self.input_schema)
        return self.read_input[1]

    def infer(self, expression: JsonObject, visible: dict[str, JsonObject]) -> InferredType:
        requested: set[str] = set()
        include_input = include_all = include_steps = include_loops = include_undo = False
        stack = [expression]
        while stack:
            node = stack.pop()
            if "ref" in node:
                segments = pointer_segments(cast(str, node["ref"]))
                if not segments:
                    include_input = include_all = include_steps = include_loops = True
                elif segments[0] in LOOP_ROOTS:
                    include_loops = True
                elif segments[0] in UNDO_ROOTS:
                    include_undo = True
                elif segments[0] == "input":
                    include_input = True
                elif segments[0] == "steps":
                    include_steps = True
                    if len(segments) == 1:
                        include_all = True
                    else:
                        requested.add(segments[1])
            stack.extend(child for child, _ in _children(node, ""))
        context: dict[str, JsonObject] = {}
        keep = self.shapes.keep
        if include_input:
            context["input"] = keep(self.input_view())
        if include_steps:
            entries: dict[str, JsonValue] = {
                key: self.binding(key, keep(schema))
                for key, schema in visible.items()
                if include_all or key in requested
            }
            for key in self.error_owners:
                # Inside its own error path a step has failed: its error is always there, and it has no output.
                if key not in visible and (include_all or key in requested):
                    entries[key] = _object({"error": STEP_ERROR_SCHEMA})
            context["steps"] = _object(entries)
        if include_loops and self.loops:
            context["item"] = keep(self.loops[-1].item)
            context["index"] = self.loops[-1].index
            context["loops"] = loops_schema(self.loops)
        if include_undo and self.undo is not None:
            context["participant"] = PARTICIPANT_SCHEMA
            context["transaction"] = TRANSACTION_SCHEMA
        return infer_expression(
            expression, context, limits=self.limits, schema_limits=self.schema_limits, shapes=self.shapes
        )

    def reference_mark(self, segments: tuple[str, ...], visible: dict[str, JsonObject]) -> Mark:
        """Where the value a reference reads may hold one marked secret.

        The input and each declared output are read through their schemas, and a computed output through what it was
        computed from. Step errors and the undo phase's platform values are left out: the platform fills them, never
        an input.
        """
        if not segments:
            context: dict[str, Mark] = {"input": Schema(self.input_schema), "steps": self.steps_mark(visible)}
            if self.loops:
                context.update(item=self.item_marks[-1], loops=self.loops_mark())
            return Fields(context)
        root, rest = segments[0], segments[1:]
        if root == "input":
            return within(Schema(self.input_schema), rest)
        if root == "steps":
            if not rest:
                return self.steps_mark(visible)
            if rest[0] not in visible or (len(rest) > 1 and rest[1] != "output"):
                return CLEAR
            output = self.output_marks[rest[0]]
            return Fields({"output": output}) if len(rest) == 1 else within(output, rest[2:])
        if root == "item" and self.loops:
            return within(self.item_marks[-1], rest)
        if root == "loops" and self.loops:
            return within(self.loops_mark(), rest)
        return CLEAR

    def steps_mark(self, visible: dict[str, JsonObject]) -> Mark:
        """``/steps``: the output of each step in ``visible``."""
        spend(work=len(visible))
        return Fields({key: Fields({"output": self.output_marks[key]}) for key in visible})

    def loops_mark(self) -> Mark:
        """``/loops``: the item of each enclosing loop."""
        spend(work=len(self.loops))
        return Fields({loop.id: Fields({"item": item}) for loop, item in zip(self.loops, self.item_marks, strict=True)})

    def mark(self, expression: JsonValue, visible: dict[str, JsonObject]) -> Mark:
        """Where the value of an expression may hold one marked secret, reading the steps in ``visible``."""
        try:
            return expression_mark(expression, lambda segments: self.reference_mark(segments, visible))
        except TotalLimit:
            # The compile reached the work of its total, which refuses it; no later read gets past that total either.
            return SECRET

    def binding(self, step: str, output: JsonObject) -> JsonObject:
        """What ``/steps/<step>`` holds after the step: its output, and the error object when it handles failures."""
        if self.error_policies.get(step, "stop") == "stop":
            return _object({"output": output})
        return {
            "type": "object",
            "properties": {"output": output, "error": STEP_ERROR_SCHEMA},
            "required": ["output"],
            "additionalProperties": False,
        }

    def error_reference(self, segments: tuple[str, ...], visible: dict[str, JsonObject]) -> str | None:
        """The code of a step-error rule a ``/steps`` reference breaks, if any."""
        if len(segments) < 3 or segments[0] != "steps":
            return None
        step, field = segments[1], segments[2]
        if step in self.error_owners and step not in visible and field != "error":
            return "ERROR_PATH_OUTPUT"
        if step in visible and field == "error" and self.error_policies.get(step, "stop") == "stop":
            return "ERROR_REFERENCE"
        return None

    def observe(self, path: str, visible: dict[str, JsonObject], evaluated: bool = True) -> None:
        """Record the scope at the expression ``path`` when it holds the captured position."""
        if self.capture is None or self.captured is not None:
            return
        if self.capture == path or self.capture.startswith(path + "/"):
            owners = tuple((key, self.kinds[key], True) for key in self.error_owners if key not in visible)
            handled = tuple(
                (key, self.kinds[key], False) for key in visible if self.error_policies.get(key, "stop") != "stop"
            )
            self.captured = ScopeCapture(
                self.input_schema,
                tuple((key, self.kinds[key], schema) for key, schema in visible.items()),
                self.loops,
                evaluated,
                owners + handled,
                None if self.undo is None else (self.undo, self.undo_step),
            )

    def expression(
        self, expression: JsonObject, path: str, visible: dict[str, JsonObject], target: JsonObject | None = None
    ) -> JsonObject:
        self.observe(path, visible)
        try:
            # Dominance is a syntactic requirement, including lazy operands.
            stack: list[tuple[JsonObject, Place]] = [(expression, path)]
            while stack:
                node, location = stack.pop()
                if "ref" in node:
                    segments = pointer_segments(cast(str, node["ref"]))
                    rule = self.error_reference(segments, visible)
                    if rule is not None:
                        message = ERROR_MESSAGES[rule].format(step=segments[1])
                        self.issue(rule, pointer_text((location, "ref")), message=message)
                    elif (
                        len(segments) >= 2
                        and segments[0] == "steps"
                        and segments[1] not in self.error_owners
                        and not reference_available(segments[1], frozenset(visible))
                    ):
                        self.issue("UNAVAILABLE_REFERENCE", pointer_text((location, "ref")))
                    if not self.in_loop_scope(segments):
                        self.issue("LOOP_SCOPE", pointer_text((location, "ref")))
                    if segments and segments[0] in UNDO_ROOTS and self.undo is None:
                        self.issue("TXN_SCOPE", pointer_text((location, "ref")))
                stack.extend(_children(node, location))
            self.operands(expression, path, visible)
            result = self.infer(expression, visible)
            if target is not None:
                self.compatibility(result.schema, target, path, quiet=self.reads_pending(expression))
            return result.schema
        except TotalLimit:
            # The compile reached the work of its total: it reports that once, and this expression stays unknown.
            return {}
        except ExpressionFailure as failure:
            self.add(
                Diagnostic(
                    code=failure.code,
                    severity="error",
                    stage="semantic",
                    path=path + failure.path,
                    message="Expression violates its static or resource contract.",
                )
            )
            return {}

    def operands(
        self, expression: JsonObject, path: Place, visible: dict[str, JsonObject], *, handled: bool = False
    ) -> None:
        """Check the operands of an expression, at ``path``, which is named in full only when it is reported."""
        if "ref" in expression:
            result = self.infer(expression, visible)
            segments = pointer_segments(cast(str, expression["ref"]))
            unavailable = (
                len(segments) >= 2
                and segments[0] == "steps"
                and segments[1] not in visible
                and segments[1] not in self.error_owners
            )
            outside = bool(segments) and segments[0] in UNDO_ROOTS and self.undo is None
            broken = self.error_reference(segments, visible) is not None
            if unavailable or outside or broken or not self.in_loop_scope(segments):
                return
            # In an undo phase, the step's own output is maybe missing as a whole, not per decision path.
            own = self.undo is not None and len(segments) > 1 and segments[1] == self.undo_step
            # A step that continues on error may have no output at all: that is presence, not an incomplete branch.
            continued = self.error_policies.get(segments[1]) == "continue" if len(segments) > 1 else False
            if (
                not handled
                and not own
                and not continued
                and len(segments) > 3
                and segments[0] == "steps"
                and segments[2] == "output"
            ):
                variants = [visible[segments[1]]]
                while variants:
                    variant = variants.pop()
                    if set(variant) == {"anyOf"}:
                        variants.extend(cast(list[JsonObject], variant["anyOf"]))
                    elif self.infer(expression, {segments[1]: variant}).classification == "missing":
                        self.issue("INCOMPLETE_BRANCH_OUTPUT", pointer_text(path))
                        return
            if result.classification == "missing" and not handled:
                self.issue("MISSING_REFERENCE", pointer_text(path))
            elif result.may_be_missing and not handled:
                if not self.reads_pending(expression):
                    self.issue("REFERENCE_PRESENCE", pointer_text(path), unknown=True)
                self.guard(pointer_text(path), "reference_presence", result.schema)
            return
        children = _children(expression, path)
        if "op" not in expression:
            for child, child_path in children:
                self.operands(child, child_path, visible)
            return
        name = cast(JsonObject, expression["op"])["name"]
        inferred = []
        for child, child_path in children:
            self.operands(child, child_path, visible, handled=name in {"exists", "coalesce"} and "ref" in child)
            result = self.infer(child, visible)
            inferred.append(result)
            if name in {"and", "or", "not"}:
                self.compatibility(
                    result.schema, {"type": "boolean"}, pointer_text(child_path), quiet=self.reads_pending(child)
                )
            if name == "coalesce" and result.classification == "known" and not result.may_be_missing:
                types = schema_types(result.schema)
                if ("const" in result.schema and result.schema["const"] is not None) or (types and "null" not in types):
                    break
            if name == "coalesce" and self.reads_pending(child):
                # The catalog may prove this operand present and non-null, leaving the remaining
                # fallbacks unreachable; complete compilation checks them against the real output.
                break
            if name in {"and", "or"} and "literal" in child and child["literal"] is (name == "or"):
                break
        if name in {"lt", "lte", "gt", "gte"}:
            kinds = [schema_types(item.schema) for item in inferred]
            numeric = {"number", "integer"}
            valid = all(k and k <= numeric for k in kinds) or all(k == {"string"} for k in kinds)
            if not valid:
                definite = all(k for k in kinds) and (
                    any(k.isdisjoint(numeric | {"string"}) for k in kinds)
                    or (kinds[0] <= numeric and kinds[1] == {"string"})
                    or (kinds[1] <= numeric and kinds[0] == {"string"})
                )
                if definite or not any(self.reads_pending(child) for child, _ in children):
                    self.issue(
                        "TYPE_MISMATCH" if definite else "UNKNOWN_COMPATIBILITY",
                        pointer_text(path),
                        unknown=not definite,
                    )
                if not definite:
                    self.guard(pointer_text(path), "operator_operands", {})
        elif name in TEXT_OPERATORS:
            rules = [(_TEXT_PART, (_NOT_TEXT_PART,))] * len(children) if name == "concat" else [_TEXT_LIST, _SEPARATOR]
            for (child, child_path), result, (accepted, rejected) in zip(children, inferred, rules, strict=True):
                if result.classification != "missing":
                    self.text_operand(child, pointer_text(child_path), result.schema, accepted, rejected)
        elif name in COLLECTION_COMPARISONS:
            # Membership accepts every JSON needle; only the container's type constrains it.
            domain = frozenset({"string", "array", "object", "number", "integer", "boolean", "null"})
            kinds = [schema_types(item.schema) or domain for item in inferred]
            allowed = [
                right == "array"
                if name in {"in", "notIn"}
                else left == "array" or left == right == "string"
                if name in {"contains", "notContains"}
                else left == right == "string"
                for left in kinds[0]
                for right in kinds[1]
            ]
            if not all(allowed):
                definite = not any(allowed)
                if definite or not any(self.reads_pending(child) for child, _ in children):
                    self.issue(
                        "TYPE_MISMATCH" if definite else "UNKNOWN_COMPATIBILITY",
                        pointer_text(path),
                        unknown=not definite,
                    )
                if not definite:
                    self.guard(pointer_text(path), "operator_operands", {})

    def in_loop_scope(self, segments: tuple[str, ...]) -> bool:
        """Whether a reference to a loop root names a loop enclosing the current position."""
        if not segments or segments[0] not in LOOP_ROOTS:
            return True
        if not self.loops:
            return False
        return segments[0] != "loops" or len(segments) == 1 or any(loop.id == segments[1] for loop in self.loops)

    def text_operand(
        self, operand: JsonObject, path: str, schema: JsonObject, accepted: JsonObject, rejected: tuple[JsonObject, ...]
    ) -> None:
        """One text operator operand: provably wrong is TYPE_MISMATCH; unproved needs an operand guard."""
        try:
            outcome = check_compatibility(schema, accepted, self.bundle, limits=self.schema_limits)
            if outcome == "compatible":
                return
            # A literal is one exact value, so an incompatible literal always fails at run time.
            definite = (outcome == "incompatible" and "const" in schema) or any(
                check_compatibility(schema, wrong, self.bundle, limits=self.schema_limits) == "compatible"
                for wrong in rejected
            )
        except TypeCheckLimit:
            self.issue("RESOURCE_LIMIT", path)
            return
        if definite:
            self.issue("TYPE_MISMATCH", path)
            return
        if not self.reads_pending(operand):
            self.issue("UNKNOWN_COMPATIBILITY", path, unknown=True)
        self.guard(path, "operator_operands", {})

    def connection(self, step: JsonObject, action: JsonObject, path: str) -> None:
        requirement = cast(JsonObject | None, action.get("connection"))
        name = step.get("connection")
        if name is None:
            if requirement is not None and requirement.get("required", True):
                self.issue("CONNECTION", path)
            return
        slot = cast(JsonObject | None, self.connections.get(cast(str, name)))
        if (
            slot is None
            or requirement is None
            or slot["connector"] != requirement["connector"]
            or (requirement.get("required", True) and not slot.get("required", True))
        ):
            self.issue("CONNECTION", path)

    def block(
        self, steps: list[JsonObject], path: str, incoming: dict[str, JsonObject], scope: tuple[str, ...]
    ) -> tuple[tuple[AnalyzedStep, ...], dict[str, JsonObject], bool]:
        visible = dict(incoming)
        nodes: list[AnalyzedStep] = []
        reachable = True
        for i, step in enumerate(steps):
            location = f"{path}/{i}"
            kind, identifier = cast(str, step["kind"]), cast(str, step["id"])
            output: JsonObject = {"type": "null"}
            # Where a computed output may hold a value marked secret; a declared one holds what its schema marks.
            mark: Mark | None = None
            branches: list[AnalyzedBranch] = []
            completes = kind != "fail"
            # The side effect of the action an action or AI step runs, once the catalog resolves it.
            side_effect: JsonValue = None
            agent: FrozenDocument | None = None
            if kind == "transform":
                output = self.expression(cast(JsonObject, step["value"]), location + "/value", visible)
                mark = self.mark(step["value"], visible)
                self.guard(location + "/value", "transform_output", output)
                if self.reads_pending(cast(JsonObject, step["value"])):
                    self.pending_outputs.add(identifier)
            elif kind == "llm":
                profile = cast(JsonObject | None, self.llm_profiles.get(cast(str, step["profile"])))
                if profile is None:
                    self.issue("LLM_PROFILE", location + "/profile")
                prompt = self.expression(
                    cast(JsonObject, step["prompt"]), location + "/prompt", visible, {"type": "string", "minLength": 1}
                )
                secret_input(self, cast(JsonObject, step["prompt"]), prompt, location + "/prompt", visible)
                context = self.expression(cast(JsonObject, step["context"]), location + "/context", visible)
                secret_input(self, cast(JsonObject, step["context"]), context, location + "/context", visible)
                resource = self.resolve("Action", cast(str, step["uses"]), location + "/uses")
                action_spec = cast(JsonObject, resource.definition.value["spec"]) if resource else None
                side_effect = action_spec.get("sideEffect") if action_spec else None
                if profile is not None:
                    output = llm_output_schema(profile)
                    self.guard(location, "action_output", output)
                    if action_spec is not None:
                        if not llm_action_valid(action_spec, profile):
                            self.issue("LLM_ACTION", location + "/uses")
                        self.connection(step, action_spec, location + "/connection")
                        self.expression(
                            llm_input(step, profile),
                            location + "/with",
                            visible,
                            cast(JsonObject, action_spec["inputSchema"]),
                        )
                if action_spec is None and step["connection"] not in self.connections:
                    self.issue("CONNECTION", location + "/connection")
            elif kind == "agent":
                output, facts = analyze_agent(self, step, location, visible, scope)
                agent = FrozenDocument.from_value(facts)
            elif kind == "action":
                resource = self.resolve("Action", cast(str, step["uses"]), location + "/uses")
                action_spec = cast(JsonObject, resource.definition.value["spec"]) if resource else None
                if action_spec is not None and runs_turn_task(action_spec):
                    self.issue("AGENT_ACTION", location + "/uses", message=AGENT_MESSAGES["AGENT_ACTION"])
                elif action_spec is not None and runs_model_task(action_spec):
                    self.issue("AGENT_ACTION", location + "/uses", message=ACTION_MODEL_MESSAGE)
                side_effect = action_spec.get("sideEffect") if action_spec else None
                target = cast(JsonObject, action_spec["inputSchema"]) if action_spec else None
                self.expression(cast(JsonObject, step["with"]), location + "/with", visible, target)
                if action_spec is not None:
                    self.connection(step, action_spec, location + "/connection")
                    output = cast(JsonObject, action_spec["outputSchema"])
                    self.guard(location + "/with", "action_input", cast(JsonObject, target))
                    self.guard(location, "action_output", output)
                else:
                    output = {}
                    if self.catalog_absent:
                        self.pending_outputs.add(identifier)
                        slot = step.get("connection")
                        if slot is not None and slot not in self.connections:
                            # An undeclared slot fails complete compilation whatever the Action requires.
                            self.issue("CONNECTION", location + "/connection")
            elif kind == "decisionTable":
                resource = self.resolve("DecisionTable", cast(str, step["uses"]), location + "/uses")
                table_spec = cast(JsonObject, resource.definition.value["spec"]) if resource else None
                target = cast(JsonObject, table_spec["inputSchema"]) if table_spec else None
                self.expression(cast(JsonObject, step["with"]), location + "/with", visible, target)
                output = cast(JsonObject, table_spec["outputSchema"]) if table_spec else {}
                if table_spec is not None:
                    self.guard(location + "/with", "decision_input", cast(JsonObject, target))
                    self.guard(location, "decision_output", output)
                elif self.catalog_absent:
                    self.pending_outputs.add(identifier)
            elif kind == "humanTask":
                self.expression(
                    cast(JsonObject, step["title"]),
                    location + "/title",
                    visible,
                    {"type": "string", "minLength": 1, "maxLength": 512},
                )
                self.expression(cast(JsonObject, step["context"]), location + "/context", visible, {"type": "object"})
                output = {
                    "type": "object",
                    "properties": {
                        "decision": {"type": "string", "enum": step["decisions"]},
                        "data": step["formSchema"],
                    },
                    "required": ["decision", "data"],
                    "additionalProperties": False,
                }
                self.guard(location, "human_output", output)
            elif kind == "signal":
                if self.loops:
                    self.issue("LOOP_SIGNAL", location)
                output = cast(JsonObject, step["payloadSchema"])
                self.guard(location, "signal_payload", output)
            elif kind == "forEach":
                output, mark, body = self.loop(step, location, visible, scope)
                branches.append(body)
            elif kind == "callWorkflow":
                output = self.call(step, location, visible)
            elif kind == "transaction":
                output, mark, body = self.transaction_block(step, location, visible, scope)
                branches.append(body)
                completes = body.completes
            elif kind in {"switch", "parallel"}:
                if kind == "parallel" and cast(int, step["concurrency"]) > self.concurrency:
                    self.issue("CONCURRENCY_LIMIT", location + "/concurrency")
                marks: list[Mark] = []
                for name, branch, branch_path in self.branch_values(step, location):
                    if "when" in branch:
                        self.expression(
                            cast(JsonObject, branch["when"]), branch_path + "/when", visible, {"type": "boolean"}
                        )
                    children, branch_visible, branch_completes = self.block(
                        cast(list[JsonObject], branch["steps"]),
                        branch_path + "/steps",
                        visible,
                        scope + (identifier, name),
                    )
                    expression = cast(JsonObject, branch["output"])
                    if branch_completes:
                        branch_schema = self.expression(expression, branch_path + "/output", branch_visible)
                        marks.append(self.mark(expression, branch_visible))
                    else:
                        self.observe(branch_path + "/output", branch_visible, evaluated=False)
                        branch_schema = {}
                        marks.append(CLEAR)
                    self.guard(branch_path + "/output", "branch_output", branch_schema)
                    if branch_completes and self.reads_pending(expression):
                        self.pending_outputs.add(identifier)
                    branches.append(
                        AnalyzedBranch(
                            name,
                            branch_path,
                            children,
                            FrozenDocument.from_value(expression),
                            self.freeze_schema(branch_schema),
                            branch_completes,
                        )
                    )
                if kind == "parallel":
                    output = _object({b.name: b.output_schema.value for b in branches})
                    mark = Fields({b.name: branch_mark for b, branch_mark in zip(branches, marks, strict=True)})
                    completes = all(b.completes for b in branches)
                else:
                    mark = Either(tuple(m for b, m in zip(branches, marks, strict=True) if b.completes))
                    alternatives = [b.output_schema.value for b in branches if b.completes]
                    output = (
                        alternatives[0]
                        if len(alternatives) == 1
                        else {"anyOf": cast(list[JsonValue], alternatives)}
                        if alternatives
                        else {}
                    )
                    completes = bool(alternatives)
            if mark is None:
                mark = Schema(output)
            participation = self.undo_fields(step, location, visible, output) if kind in UNDO_KINDS else None
            if step.get("onError", "stop") != "stop":
                output, mark, error_path = self.error_handling(
                    step, location, visible, scope, output, mark, side_effect
                )
                if error_path is not None:
                    branches.append(error_path)
            nodes.append(
                AnalyzedStep(
                    identifier,
                    kind,
                    location,
                    scope,
                    FrozenDocument.from_value(step),
                    self.freeze_schema(output),
                    tuple(branches),
                    completes,
                    reachable,
                    participation,
                    agent,
                )
            )
            self.kinds[identifier] = kind
            if reachable and completes:
                visible[identifier] = output
                self.output_marks[identifier] = mark
            reachable = reachable and completes
        return tuple(nodes), visible, reachable

    def error_handling(
        self,
        step: JsonObject,
        location: str,
        visible: dict[str, JsonObject],
        scope: tuple[str, ...],
        output: JsonObject,
        mark: Mark,
        side_effect: JsonValue,
    ) -> tuple[JsonObject, Mark, AnalyzedBranch | None]:
        """Check what a step's failure does; returns the output later steps see, its mark, and the analyzed error path.

        The error path's output keeps its own mark, also where its type fits the step's own output and that is the type
        later steps see.
        """
        identifier, policy = cast(str, step["id"]), cast(str, step["onError"])
        self.kinds[identifier] = cast(str, step["kind"])
        # Inside a transaction a step that is undone settles an unknown outcome by undoing it, without an incident.
        undone = self.transaction is not None and ("compensate" in step or "confirm" in step)
        if side_effect == "non_idempotent" and not undone:
            self.issue("ON_ERROR_AMBIGUOUS", location + "/onError", severity="info")
        if policy == "continue":
            self.error_policies[identifier] = policy
            return continued_output(output), mark, None
        path = cast(JsonObject, step["errorPath"])
        expression = cast(JsonObject, path["output"])
        outer, self.error_owners = self.error_owners, self.error_owners + (identifier,)
        try:
            children, path_visible, completes = self.block(
                cast(list[JsonObject], path["steps"]),
                location + "/errorPath/steps",
                visible,
                scope + (identifier, "errorPath"),
            )
            if completes:
                path_schema = self.expression(expression, location + "/errorPath/output", path_visible)
                mark = Either((mark, self.mark(expression, path_visible)))
                if self.reads_pending(expression):
                    self.pending_outputs.add(identifier)
            else:
                self.observe(location + "/errorPath/output", path_visible, evaluated=False)
                path_schema = {}
        finally:
            self.error_owners = outer
        self.error_policies[identifier] = policy
        self.guard(location + "/errorPath/output", "branch_output", path_schema)
        contained = not completes
        if completes and output and path_schema:
            try:
                contained = check_compatibility(path_schema, output, self.bundle, limits=self.schema_limits) == (
                    "compatible"
                )
            except TypeCheckLimit:
                contained = False
        branch = AnalyzedBranch(
            "errorPath",
            location + "/errorPath",
            children,
            FrozenDocument.from_value(expression),
            self.freeze_schema(path_schema),
            completes,
        )
        return error_path_output(output, path_schema, contained), mark, branch

    def loop(
        self, step: JsonObject, location: str, visible: dict[str, JsonObject], scope: tuple[str, ...]
    ) -> tuple[JsonObject, Mark, AnalyzedBranch]:
        """Check one forEach and its body; returns the loop's output schema, its mark, and its analyzed body."""
        identifier = cast(str, step["id"])
        concurrency, max_items = cast(int, step["concurrency"]), cast(int, step["maxItems"])
        if len(self.loops) >= self.limits.max_loop_depth:
            self.issue("LOOP_DEPTH", location, message=_message("LOOP_DEPTH", limit=self.limits.max_loop_depth))
        if concurrency > self.concurrency:
            self.issue("CONCURRENCY_LIMIT", location + "/concurrency")
        if max_items > self.limits.max_loop_items:
            self.issue(
                "LOOP_MAX_ITEMS",
                location + "/maxItems",
                message=_message("LOOP_MAX_ITEMS", limit=self.limits.max_loop_items),
            )
        tasks = 1
        for enclosing in self.loops:
            tasks *= enclosing.concurrency
        if self.loops and tasks <= MAX_CONCURRENT_TASKS < tasks * concurrency:
            self.issue("LOOP_FANOUT", location, severity="warning")
        items = cast(JsonObject, step["items"])
        before = self.error_count
        source = self.expression(items, location + "/items", visible)
        item = within(self.mark(items, visible), (EVERY,))
        if self.error_count == before:
            self.loop_items(source, items, location + "/items")
        # Items that are already wrong, or unknown until the catalog is present, leave /item unchecked.
        quiet = self.error_count != before or self.reads_pending(items)
        scope_entry = LoopScope(identifier, item_schema(source), index_schema(max_items), concurrency, max_items, quiet)
        body = cast(JsonObject, step["body"])
        expression = cast(JsonObject, body["output"])
        nested = len(self.loop_chains)
        self.loops += (scope_entry,)
        self.item_marks += (item,)
        try:
            children, body_visible, completes = self.block(
                cast(list[JsonObject], body["steps"]), location + "/body/steps", visible, scope + (identifier, "body")
            )
            if completes:
                body_schema = self.expression(expression, location + "/body/output", body_visible)
                body_mark = self.mark(expression, body_visible)
                if self.reads_pending(expression):
                    self.pending_outputs.add(identifier)
            else:
                self.issue("LOOP_BODY_INCOMPLETE", location + "/body")
                self.observe(location + "/body/output", body_visible, evaluated=False)
                body_schema, body_mark = {}, CLEAR
        finally:
            self.loops = self.loops[:-1]
            self.item_marks = self.item_marks[:-1]
        outer = 1
        for enclosing in self.loops:
            outer *= enclosing.max_items
        self.loop_chains.append((location, outer, max_items, len(self.loop_chains) == nested))
        self.guard(location + "/body/output", "branch_output", body_schema)
        branch = AnalyzedBranch(
            "body",
            location + "/body",
            children,
            FrozenDocument.from_value(expression),
            self.freeze_schema(body_schema),
            completes,
        )
        return output_schema(body_schema, max_items, cast(str, step["collect"])), Each(body_mark), branch

    def call(self, step: JsonObject, location: str, visible: dict[str, JsonObject]) -> JsonObject:
        """Check one callWorkflow step against the workflow it calls; returns the step's output schema."""
        identifier, reference = cast(str, step["id"]), cast(str, step["uses"])
        mode, on_failure = cast(str, step["mode"]), cast(str | None, step.get("onFailure"))
        resource = self.resolve("Workflow", reference, location + "/uses")
        callee = cast(JsonObject, resource.definition.value["spec"]) if resource else None
        if resource is not None:
            target = check_call_target(
                self.reference, reference, self.catalog, max_call_depth=self.limits.max_call_depth, graph=self.calls
            )
            for finding in target.issues:
                self.issue(finding.code, location + "/uses", stage=finding.stage, message=finding.message)
        input_schema = cast(JsonObject, callee["inputSchema"]) if callee else None
        self.expression(cast(JsonObject, step["with"]), location + "/with", visible, input_schema)
        if input_schema is not None:
            self.guard(location + "/with", "call_input", input_schema)
        if "businessKey" in step:
            self.expression(
                cast(JsonObject, step["businessKey"]), location + "/businessKey", visible, BUSINESS_KEY_SCHEMA
            )
        if mode == "detach":
            return call_output_schema(mode, on_failure, {})
        if callee is None:
            # Offline, the called workflow's output stays unconstrained; the continue envelope around it is known.
            if self.catalog_absent and on_failure != "continue":
                self.pending_outputs.add(identifier)
            return call_output_schema(mode, on_failure, {})
        output = cast(JsonObject, callee["outputSchema"])
        self.guard(location, "call_output", output)
        return call_output_schema(mode, on_failure, output)

    def transaction_block(
        self, step: JsonObject, location: str, visible: dict[str, JsonObject], scope: tuple[str, ...]
    ) -> tuple[JsonObject, Mark, AnalyzedBranch]:
        """Check one transaction and its body; returns the block's output schema, its mark, and its analyzed body."""
        identifier = cast(str, step["id"])
        if self.transaction is not None:
            self.issue("TXN_NESTED", location + "/kind")
        if "businessKey" in step:
            self.expression(
                cast(JsonObject, step["businessKey"]), location + "/businessKey", visible, BUSINESS_KEY_SCHEMA
            )
        policy = cast(JsonObject, step.get("policy", {}))
        outer, self.transaction = (
            self.transaction,
            (identifier, cast(int, policy.get("holdSeconds", DEFAULT_HOLD_SECONDS))),
        )
        try:
            children, body_visible, completes = self.block(
                cast(list[JsonObject], step["steps"]), location + "/steps", visible, scope + (identifier, "body")
            )
        finally:
            self.transaction = outer
        expression = cast(JsonObject, step["output"])
        if completes:
            output = self.expression(expression, location + "/output", body_visible)
            mark = self.mark(expression, body_visible)
            if self.reads_pending(expression):
                self.pending_outputs.add(identifier)
        else:
            self.observe(location + "/output", body_visible, evaluated=False)
            output, mark = {}, CLEAR
        self.guard(location + "/output", "branch_output", output)
        body = StepSequence(location + "/steps", self.elements(children))
        analysis = check_transaction(
            TransactionBody(identifier, location, body), max_participants=self.limits.max_transaction_participants
        )
        for finding in analysis.issues:
            self.transaction_issue(finding)
        self.pivots |= analysis.pivots
        self.after_pivot[identifier] = analysis.after_pivot
        branch = AnalyzedBranch(
            "body", location, children, FrozenDocument.from_value(expression), self.freeze_schema(output), completes
        )
        return output, mark, branch

    def elements(self, steps: tuple[AnalyzedStep, ...]) -> tuple[Element, ...]:
        """The analyzed steps of a block as the transaction rules read them.

        Steps after a path that always fails are kept: they never run, so no path reaches them, but a step there that
        changes data must still say how it is undone.
        """
        found: list[Element] = []
        for step in steps:
            value = step.definition.value
            if step.path in self.participants:
                found.append(self.participants[step.path])
            elif step.kind == "switch":
                paths = tuple(StepSequence(b.path + "/steps", self.elements(b.steps)) for b in step.branches)
                found.append(Choice(step.id, step.path, paths))
            elif step.kind == "parallel":
                paths = tuple(StepSequence(b.path + "/steps", self.elements(b.steps)) for b in step.branches)
                found.append(Fork(step.id, step.path, paths))
            elif step.kind == "forEach":
                body = step.branches[0]
                sequence = StepSequence(body.path + "/steps", self.elements(body.steps))
                found.append(Repeat(step.id, step.path, sequence, cast(int, value["maxItems"])))
            else:
                bound = {"wait": "durationSeconds", "signal": "timeoutSeconds", "humanTask": "expirySeconds"}
                seconds = value.get(bound[step.kind]) if step.kind in bound else None
                found.append(Other(step.id, step.path, step.kind, cast(int | None, seconds)))
            for path in (branch for branch in step.branches if branch.name == "errorPath"):
                # After a failure the step's error path runs instead of nothing: a choice between the two.
                paths = (
                    StepSequence(path.path + "/steps", ()),
                    StepSequence(path.path + "/steps", self.elements(path.steps)),
                )
                found.append(Choice(step.id, path.path, paths))
        return tuple(found)

    def transaction_issue(self, finding: TransactionIssue) -> None:
        edit = None
        if finding.edit is not None:
            edit = SuggestedEdit(path=finding.edit[0], value=finding.edit[1])
        elif finding.move is not None and self.definition is not None:
            steps: JsonValue = self.definition.value
            for segment in pointer_segments(finding.move[0]):
                steps = steps[segment] if isinstance(steps, dict) else cast(list[JsonValue], steps)[int(segment)]
            items = list(cast(list[JsonValue], steps))
            moved = items.pop(finding.move[1])
            edit = SuggestedEdit(path=finding.move[0], value=[*items, moved])
        self.issue(
            finding.code,
            finding.path,
            severity=finding.severity,
            message=finding.message,
            related=finding.related,
            edit=edit,
        )

    def undo_fields(
        self, step: JsonObject, location: str, visible: dict[str, JsonObject], output: JsonObject
    ) -> FrozenDocument | None:
        """How an action or call step is undone; records the step for its transaction's rules."""
        identifier, kind, reference = cast(str, step["id"]), cast(str, step["kind"]), cast(str, step["uses"])
        present = [name for name in UNDO_FIELDS if name in step]
        if kind == "callWorkflow" and step["mode"] == "detach":
            if self.transaction is not None:
                self.issue("TXN_DETACH", location + "/mode")
            return None
        if self.transaction is None:
            for name in present:
                self.issue("TXN_OUTSIDE", f"{location}/{name}")
            return None
        mode: UndoMode | None = (
            "reserve"
            if "confirm" in step
            else "compensate"
            if "compensate" in step
            else "irreversible"
            if "irreversible" in step
            else None
        )
        resource_kind: ResourceKind = "Action" if kind == "action" else "Workflow"
        resource = (
            self.resolved.get((resource_kind, reference)) if self.checked.get((resource_kind, reference)) else None
        )
        spec = cast(JsonObject, resource.definition.value["spec"]) if resource else None
        side_effect = cast(SideEffect, spec["sideEffect"]) if spec and kind == "action" else None
        if mode is None and kind == "action" and (spec is None or side_effect == "read_only"):
            # Reads only, or unknown until the catalog is present: nothing to declare.
            return None
        undo: list[UndoFacts] = []
        phases: JsonObject = {}
        for name in ("confirm", "cancel", "compensate"):
            if name in step:
                facts, phase = self.undo_phase(step, location, name, visible, output)
                undo.append(facts)
                phases[name] = phase
        hold = cast(int, step.get("holdSeconds", self.transaction[1])) if mode == "reserve" else None
        timeout = cast(int | None, spec.get("timeoutSeconds")) if spec else None
        self.participants[location] = Participant(
            identifier,
            location,
            cast(Literal["action", "callWorkflow"], kind),
            mode,
            side_effect,
            spec is not None,
            timeout,
            hold,
            tuple(undo),
        )
        if mode is None:
            return None
        value: JsonObject = {"owner": self.transaction[0], "mode": mode}
        if hold is not None:
            value["holdSeconds"] = hold
        if phases:
            value["phases"] = phases
        return FrozenDocument.from_value(value)

    def undo_phase(
        self, step: JsonObject, location: str, name: str, visible: dict[str, JsonObject], output: JsonObject
    ) -> tuple[UndoFacts, JsonObject]:
        """Check one confirm, cancel or compensate against what it uses; its scope adds the step's own output."""
        identifier = cast(str, step["id"])
        undo = cast(JsonObject, step[name])
        path, reference, expression = f"{location}/{name}", cast(str, undo["uses"]), cast(JsonObject, undo["with"])
        # A confirm runs only after its step succeeded; a cancel or compensate also runs when the step's outcome is
        # unknown, so there the step's own output may be null.
        own: JsonObject = output if name == "confirm" else {"anyOf": [output, {"type": "null"}]}
        scope = dict(visible) | {identifier: own}
        self.kinds[identifier] = cast(str, step["kind"])
        if name == "cancel":
            stack: list[tuple[JsonObject, Place]] = [(expression, path + "/with")]
            while stack:
                node, at = stack.pop()
                segments = pointer_segments(cast(str, node["ref"])) if "ref" in node else None
                # Reading every step, or the whole scope, reads the step's own output too.
                whole = segments in ((), ("steps",))
                if segments is not None and (whole or (len(segments) >= 2 and segments[:2] == ("steps", identifier))):
                    self.issue(
                        "TXN_CANCEL_OUTPUT",
                        pointer_text((at, "ref")),
                        message=RULE_MESSAGES["TXN_CANCEL_OUTPUT"].format(step=identifier),
                    )
                stack.extend(_children(node, at))
        self.undo, self.undo_step = cast(UndoPhase, name), identifier
        try:
            if undo["kind"] == "action":
                resource = self.resolve("Action", reference, path + "/uses")
                spec = cast(JsonObject, resource.definition.value["spec"]) if resource else None
                if spec is not None and runs_model_task(spec):
                    # An undo runs with none of an AI step's guards: no token cap, data notice or reviewed transcript.
                    self.issue("AGENT_ACTION", path + "/uses", message=UNDO_MODEL_MESSAGE)
                target = cast(JsonObject, spec["inputSchema"]) if spec else None
                self.expression(expression, path + "/with", scope, target)
                # The step's connection is the default only for an undo action that needs one.
                inherited = step.get("connection") if spec is not None and spec.get("connection") else None
                slot = cast(str | None, undo.get("connection", inherited))
                if spec is not None:
                    self.connection({"connection": slot} if slot is not None else {}, spec, path + "/connection")
                    self.guard(path + "/with", "undo_input", cast(JsonObject, target))
                facts = UndoFacts(
                    cast(UndoPhase, name),
                    path,
                    "action",
                    reference,
                    cast(SideEffect | None, spec["sideEffect"]) if spec else None,
                    None,
                    spec is not None,
                )
                phase: JsonObject = {"kind": "action", "uses": reference, "with": expression}
                if slot is not None:
                    phase["connection"] = slot
                return facts, phase
            resource = self.resolve("Workflow", reference, path + "/uses")
            callee = cast(JsonObject, resource.definition.value["spec"]) if resource else None
            if resource is not None:
                target_check = check_call_target(
                    self.reference, reference, self.catalog, max_call_depth=self.limits.max_call_depth, graph=self.calls
                )
                for finding in target_check.issues:
                    self.issue(finding.code, path + "/uses", stage=finding.stage, message=finding.message)
            input_schema = cast(JsonObject, callee["inputSchema"]) if callee else None
            self.expression(expression, path + "/with", scope, input_schema)
            if input_schema is not None:
                self.guard(path + "/with", "call_input", input_schema)
            facts = UndoFacts(
                cast(UndoPhase, name),
                path,
                "callWorkflow",
                reference,
                None,
                cast(int | None, callee.get("timeoutSeconds")) if callee else None,
                callee is not None,
            )
            return facts, {"kind": "callWorkflow", "uses": reference, "with": expression}
        finally:
            self.undo = None

    def definite_failures(self, spec: JsonObject, base: str) -> None:
        """An action's definite failures must prove nothing was applied, which a temporary failure never does."""
        for index, code in enumerate(cast(list[str], spec.get("definiteFailures", []))):
            if code in TRANSIENT_WORKER_CODES or code.startswith("LLM_"):
                self.issue(
                    "ACTION_DEFINITE_TRANSIENT",
                    f"{base}/definiteFailures/{index}",
                    message=RULE_MESSAGES["ACTION_DEFINITE_TRANSIENT"].format(code=code),
                )

    def loop_items(self, schema: JsonObject, items: JsonObject, path: str) -> None:
        """Items must be a list: provably not is LOOP_ITEMS; unproved warns and keeps a loop_items guard."""
        try:
            outcome = check_compatibility(schema, {"type": "array"}, self.bundle, limits=self.schema_limits)
        except TypeCheckLimit:
            self.issue("RESOURCE_LIMIT", path)
            return
        if outcome == "incompatible":
            self.issue("LOOP_ITEMS", path)
        elif outcome == "unknown":
            if not self.reads_pending(items):
                self.issue("UNKNOWN_COMPATIBILITY", path, unknown=True)
            self.guard(path, "loop_items", {"type": "array"})

    def loop_budget(self) -> None:
        """All loops together, each multiplied by the loops around it, stay within the run's iteration budget.

        The finding sits at the innermost loop with the largest product that one lower ``maxItems`` brings within
        the budget, with that edit; when no innermost loop can, it sits at the largest product without an edit.
        """
        limit = self.limits.max_run_iterations
        total = sum(outer * max_items for _, outer, max_items, _ in self.loop_chains)
        if total <= limit:
            return
        innermost = sorted(
            (chain for chain in self.loop_chains if chain[3]), key=lambda chain: chain[1] * chain[2], reverse=True
        )
        location, edit = innermost[0][0], None
        for path, outer, max_items, _ in innermost:
            lowered = min((limit - (total - outer * max_items)) // outer, self.limits.max_loop_items)
            if lowered >= 1:
                location, edit = path, SuggestedEdit(path=path + "/maxItems", value=lowered)
                break
        self.issue("LOOP_BUDGET", location, message=_message("LOOP_BUDGET", limit=limit), edit=edit)

    def refuse_over_a_total(self) -> None:
        """Refuse a compile that reached one of its totals, also where a check took that for an answer.

        Its analysis isn't the one that a larger total would give. The issue comes first, so others are omitted for it.
        """
        issue = total_issue()
        if issue is None or any(issue.message == reported.message for reported in self.issues):
            return
        self.error_count += 1
        self.issues.insert(0, issue)
        if len(self.issues) > self.limits.max_diagnostics:
            self.issues.pop()
            self.omitted_count += 1

    def settle_pending(self) -> None:
        """Catalog-pending notes are the lowest priority: they only fill capacity that findings left.

        Overflowing notes are counted as omitted. A slot is reserved for the truncation marker so
        it never replaces a finding, unless findings alone already fill the whole budget.
        """
        pending, self.pending = self.pending, []
        room = self.limits.max_diagnostics - len(self.issues)
        if len(pending) > room:
            kept = max(room - 1, 0)
            self.omitted_count += len(pending) - kept
            pending = pending[:kept]
        self.issues.extend(pending)
        self.issues.sort(key=self.order)

    def truncation_marker(self) -> Diagnostic:
        return Diagnostic(
            code="WV-COMP-DIAGNOSTICS_TRUNCATED",
            severity="error" if self.error_count else "warning",
            stage="semantic",
            path="",
            message=f"{self.omitted_count} diagnostics omitted.",
        )

    def finish(
        self,
        kind: Literal["Workflow", "Action", "Connector", "DecisionTable"] | None,
        definition: FrozenDocument | None,
        graph: tuple[AnalyzedStep, ...] = (),
    ) -> AnalysisResult:
        if definition is not None:
            self.refuse_reserved_schemas()
        self.settle_pending()
        self.refuse_over_a_total()
        issues = list(self.issues)
        if self.omitted_count:
            if len(issues) < self.limits.max_diagnostics:
                # Only catalog-pending overflow leaves room: the marker takes the reserved slot.
                issues.append(self.truncation_marker())
            else:
                self.omitted_count += 1
                issues[-1] = self.truncation_marker()
        return AnalysisResult(
            kind,
            definition,
            tuple(self.resolved[key] for key in sorted(self.resolved)),
            graph,
            tuple(self.guards),
            self.source.source_hash,
            tuple(FrozenDocument.from_value(d.model_dump(by_alias=True)) for d in issues),
            self.error_count,
            self.omitted_count,
            self.schema_truncated,
            frozenset(self.pivots),
            tuple(sorted(self.after_pivot.items())),
        )

    def run(self, *, partial: bool = False) -> AnalysisResult:
        kind = self.source.value.get("kind")
        contract = (
            kind.lower()
            if isinstance(kind, str) and kind in {"Workflow", "Action", "Connector", "DecisionTable"}
            else "definition"
        )
        # A branch name is part of the place of each step inside the branch, so a long one is refused before any walk.
        long_branch = _long_branch_name(self.source.value) if contract == "workflow" else None
        if long_branch is not None:
            self.issue("BRANCH_NAME", long_branch)
            return self.finish(None, None)
        # onFailure on a call that does not wait is reported at its field, not as an anonymous contract violation.
        detached = detached_failure_paths(self.source.value) if contract == "workflow" else []
        for path in detached:
            self.issue("CALL_MODE", path)
        document = without_detached_failures(self.source.value) if detached else self.source.value
        # So are ways of undoing a step that the definition model rejects.
        shapes = undo_shape_issues(document) if contract == "workflow" else []
        for key, path in shapes:
            self.issue(RULE_CODES[key], path, message=RULE_MESSAGES[key])
        document = without_undo_shape_issues(document) if shapes else document
        # And error settings that do not fit together.
        errors = error_shape_issues(document) if contract == "workflow" else []
        for code, path in errors:
            self.issue("CALL_MODE" if code == "ERROR_CALL_MODE" else code, path, message=ERROR_MESSAGES[code])
        document = without_error_shape_issues(document) if errors else document
        # And AI agent tools and memory settings the definition model rejects.
        agents = agent_shape_issues(document) if contract == "workflow" else []
        for code, path in agents:
            self.issue(code, path, message=AGENT_MESSAGES[code])
        document = without_agent_shape_issues(document) if agents else document
        issues = validate_contract_payload(contract, document, limits=self.contract_limits)
        for issue in issues:
            self.add(issue)
        if issues or detached or shapes or errors or agents:
            return self.finish(None, None)
        model = load_definition(self.source.value)
        value = model.model_dump(by_alias=True)
        definition = FrozenDocument.from_value(value)
        self.kind, self.definition = model.kind, definition
        self.reference = f"{model.metadata.name}@{model.metadata.version}"
        existing = self.catalog.resolve(model.kind, f"{model.metadata.name}@{model.metadata.version}")
        if existing is not None and existing.digest != definition.digest:
            self.issue("IMMUTABLE_VERSION", "/metadata/version", stage="resolution")
        # Preparation validates the entire supplied local bundle; lock every resource it consumes.
        for name in self.catalog.schemas:
            resource = self.catalog.resolve("Schema", name)
            if resource is not None:
                self.resolved[("Schema", name)] = resource
        # Constructs whose feature is not compiled yet stop here, before budgets and flow analysis read them.
        unsupported = unsupported_uses(value)
        for use in unsupported:
            self.add(
                Diagnostic(
                    code="WV-COMP-UNSUPPORTED_FEATURE",
                    severity="error",
                    stage="semantic",
                    path=use.path,
                    message=use.message,
                )
            )
        if unsupported:
            return self.finish(model.kind, definition)
        if model.kind != "Workflow":
            self.manifest(value, "", partial=partial)
            return self.finish(model.kind, definition)
        spec = cast(JsonObject, value["spec"])
        self.input_schema = cast(JsonObject, spec["inputSchema"])
        self.connections = cast(JsonObject, spec["connections"])
        self.llm_profiles = cast(JsonObject, spec.get("llmProfiles", {}))
        for name, profile in self.llm_profiles.items():
            self.schema(
                cast(JsonObject, cast(JsonObject, profile)["outputSchema"]),
                pointer_child("/spec/llmProfiles", name) + "/outputSchema",
            )
        if self.schema(self.input_schema, "/spec/inputSchema"):
            check_event_trigger(self, spec)
        self.schema(cast(JsonObject, spec["outputSchema"]), "/spec/outputSchema")
        try:
            valid = self.preflight(cast(list[JsonObject], spec["steps"]), "/spec/steps")
            self.count(cast(JsonObject, spec["output"]), "/spec/output")
        except ExpressionFailure as failure:
            self.add(
                Diagnostic(
                    code=failure.code,
                    severity="error",
                    stage="semantic",
                    path=failure.path,
                    message="Aggregate expression or literal budget exceeded.",
                )
            )
            return self.finish(model.kind, definition)
        if not valid or self.error_count:
            return self.finish(model.kind, definition)
        if partial:
            return self.finish(model.kind, definition)
        self.guard("/spec/inputSchema", "workflow_input", self.input_schema)
        for name, slot in sorted(self.connections.items()):
            self.resolve(
                "Connector", cast(str, cast(JsonObject, slot)["connector"]), pointer_child("/spec/connections", name)
            )
        graph, visible, completes = self.block(cast(list[JsonObject], spec["steps"]), "/spec/steps", {}, ())
        self.loop_budget()
        if completes:
            self.expression(
                cast(JsonObject, spec["output"]), "/spec/output", visible, cast(JsonObject, spec["outputSchema"])
            )
        else:
            self.observe("/spec/output", visible, evaluated=False)
        self.guard("/spec/output", "workflow_output", cast(JsonObject, spec["outputSchema"]))
        return self.finish(model.kind, definition, graph)


def analyze(
    source: ParsedSource,
    catalog: CatalogSnapshot,
    *,
    strict: bool = False,
    limits: Limits = _DEFAULT_LIMITS,
    schema_limits: SchemaLimits = _DEFAULT_SCHEMA_LIMITS,
    contract_limits: SchemaLimits = DEFAULT_CONTRACT_LIMITS,
    max_parallel_concurrency: int = 1000,
    action_validators: Mapping[str, ActionConfigValidator] | None = None,
) -> AnalysisResult:
    """Full definition analysis. A successful result is not an activation readiness claim."""
    if type(max_parallel_concurrency) is not int or max_parallel_concurrency < 1:
        raise ValueError("max_parallel_concurrency must be a positive integer")
    analyzer = _Analyzer(
        source,
        catalog,
        strict,
        limits,
        schema_limits,
        contract_limits,
        max_parallel_concurrency,
        action_validators,
    )
    try:
        return analyzer.run()
    except (ExpressionFailure, RecursionError) as failure:
        analyzer.issue("RESOURCE_LIMIT", failure.path if isinstance(failure, ExpressionFailure) else "")
        return analyzer.finish(analyzer.kind, analyzer.definition)


def analyze_authoring(
    source: ParsedSource,
    *,
    limits: Limits = _DEFAULT_LIMITS,
    schema_limits: SchemaLimits = _DEFAULT_SCHEMA_LIMITS,
    contract_limits: SchemaLimits = DEFAULT_CONTRACT_LIMITS,
) -> AnalysisResult:
    """Offline authoring analysis: complete flow, dominance and type checks without a catalog.

    Every Action, Connector, task capability and adapter reference reports
    ``WV-COMP-CATALOG_PENDING`` at info severity instead of an unknown-resource error, and its
    output stays unconstrained, so references into it never produce type errors. Callers must
    not lower the result: it is an authoring aid, not a compilation.
    """
    analyzer = _Analyzer(
        source, CatalogSnapshot.empty(), False, limits, schema_limits, contract_limits, 1000, catalog_absent=True
    )
    try:
        return analyzer.run()
    except (ExpressionFailure, RecursionError) as failure:
        analyzer.issue("RESOURCE_LIMIT", failure.path if isinstance(failure, ExpressionFailure) else "")
        return analyzer.finish(analyzer.kind, analyzer.definition)


def analyze_scope(source: ParsedSource, path: str, catalog: CatalogSnapshot | None = None) -> ScopeCapture | None:
    """The scope of the expression at ``path``, or ``None`` when analysis never reaches an expression there.

    Without a catalog, references resolve as in offline authoring and their outputs stay unconstrained.
    """
    analyzer = _Analyzer(
        source,
        catalog or CatalogSnapshot.empty(),
        False,
        _DEFAULT_LIMITS,
        _DEFAULT_SCHEMA_LIMITS,
        DEFAULT_CONTRACT_LIMITS,
        1000,
        catalog_absent=catalog is None,
        capture=path,
    )
    try:
        with pattern_total(_DEFAULT_SCHEMA_LIMITS), shared_checks():
            analyzer.run()
    except (ExpressionFailure, RecursionError):
        # A budget failure later in the document keeps the scope already captured.
        return analyzer.captured
    return analyzer.captured


def analyze_partial(
    source: ParsedSource,
    *,
    limits: Limits = _DEFAULT_LIMITS,
    schema_limits: SchemaLimits = _DEFAULT_SCHEMA_LIMITS,
    contract_limits: SchemaLimits = DEFAULT_CONTRACT_LIMITS,
) -> AnalysisResult:
    """Authoring-only outer/embedded schema checks; no resolution or flow analysis."""
    analyzer = _Analyzer(source, CatalogSnapshot.empty(), False, limits, schema_limits, contract_limits, 1000)
    try:
        return analyzer.run(partial=True)
    except (ExpressionFailure, RecursionError) as failure:
        analyzer.issue("RESOURCE_LIMIT", failure.path if isinstance(failure, ExpressionFailure) else "")
        return analyzer.finish(analyzer.kind, analyzer.definition)
