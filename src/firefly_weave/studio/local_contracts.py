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

"""Bodies of the editor's ``/studio/local/*`` routes: simulated runs, test-data checks and decision tables.

These are Studio host payloads, so fields are camelCase like the existing host routes. The debug session routes keep
the platform ``debug.*`` shapes and are not repeated here. Hosts serialize responses with
``model_dump(mode="json", by_alias=True, exclude_unset=True)``, so a field the simulator did not report is absent.
"""

from typing import Annotated, Literal, Self

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

from firefly_weave.contracts.catalog import Digest
from firefly_weave.contracts.definitions import DecisionTableDefinition, JsonPointer, ResourceName, VersionedReference
from firefly_weave.contracts.diagnostics import Diagnostic
from firefly_weave.contracts.instance_keys import INSTANCE_KEY_PATTERN, InstanceKeyText, InstanceKeyTextOrEmpty, node_of
from firefly_weave.contracts.step_errors import StepError, StepOutcome
from firefly_weave.contracts.studio_documents import (
    ERROR_CODE_PATTERN,
    MAX_SIMULATED_ATTEMPTS,
    NOTHING_APPLIED,
    REFERENCE_PATTERN,
    AiTurnsEntry,
    CalleeReference,
    FrameKey,
    HumanEntry,
    SignalEntry,
    StudioTestData,
)
from firefly_weave.contracts.transactions import (
    PHASE_SEGMENTS,
    Effect,
    ParticipantStatus,
    TransactionState,
    UndoMode,
    split_phase,
)
from firefly_weave.contracts.values import JsonData, JsonObjectData

SOURCE_LIMIT = 1024 * 1024
MOCK_KEY_PATTERN = (
    rf"^(?:node:(?:{INSTANCE_KEY_PATTERN})|agent:(?:{INSTANCE_KEY_PATTERN})"
    rf"|tool:(?:{INSTANCE_KEY_PATTERN})/[A-Za-z][A-Za-z0-9_-]{{0,63}}|action:{REFERENCE_PATTERN[1:-1]})$"
)

type MockKey = Annotated[str, Field(max_length=1024, pattern=MOCK_KEY_PATTERN)]
# The most transactions, and the most confirms, releases and undos, one answer reports.
MAX_TRANSACTION_ENTRIES = 1000
# The longest code of a failure, simulated or answered.
ERROR_CODE_LENGTH = 128
# An in-doubt incident: the instance key it is at, and its generation ("add#undo:10").
INCIDENT_KEY_PATTERN = rf"^(?:{INSTANCE_KEY_PATTERN}):(?:0|[1-9][0-9]{{0,15}})$"
type TraceStatus = Literal["running", "waiting", "completed", "failed"]
type CheckCode = Literal[
    "WV-SCHEMA-SECRET_VALUE",
    "WV-SCHEMA-CLASSIFICATION",
    "WV-STUDIO-TESTDATA-SCHEMA",
    "WV-STUDIO-TESTDATA-UNRESOLVED",
    "WV-STUDIO-TESTDATA-PATTERN",
]


def _instance_of(node_id: str, instance_key: str) -> bool:
    """An empty key stands for the step itself; a non-empty one is a longer key of that step."""
    return instance_key == "" or (instance_key != node_id and node_of(instance_key) == node_id)


class _HostBody(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)


class CalleeSource(_HostBody):
    """A called workflow: a local draft's source and format, or only mocks for a published version."""

    source: str | None = Field(default=None, max_length=SOURCE_LIMIT)
    format: Literal["yaml", "json"] | None = None
    mocks: dict[MockKey, JsonData] = Field(default_factory=dict, max_length=1000)

    @model_validator(mode="after")
    def source_with_format(self) -> Self:
        if (self.source is None) != (self.format is None):
            raise ValueError("A callee source and its format come together")
        return self


class ExecuteScripts(_HostBody):
    signals: dict[InstanceKeyText, SignalEntry] = Field(default_factory=dict, max_length=1000)
    humans: dict[InstanceKeyText, HumanEntry] = Field(default_factory=dict, max_length=1000)
    aiTurns: dict[InstanceKeyText, AiTurnsEntry] = Field(default_factory=dict, max_length=1000)
    autoAdvanceWaits: bool = True


class ExecuteTarget(_HostBody):
    mode: Literal["workflow", "step", "before"]
    stepId: ResourceName | None = None
    instanceKey: InstanceKeyText | None = None

    @model_validator(mode="after")
    def target_rules(self) -> Self:
        if self.mode == "workflow" and (self.stepId is not None or self.instanceKey is not None):
            raise ValueError("Execute workflow names no step")
        if self.mode != "workflow" and self.stepId is None:
            raise ValueError("Execute step and Execute previous steps name stepId")
        if self.instanceKey is not None and node_of(self.instanceKey) != self.stepId:
            raise ValueError("instanceKey must be an instance of stepId")
        return self


class ScriptedFailure(_HostBody):
    """A failure a step reports in place of its result in this simulation; real runs never see one.

    ``outcome`` and ``attempts`` are what the platform would report after the step's own retries. ``effect`` says
    whether a step inside a transaction may have applied anything; omitted, it follows from the code and the outcome.
    """

    code: str = Field(min_length=1, max_length=ERROR_CODE_LENGTH, pattern=ERROR_CODE_PATTERN)
    outcome: StepOutcome = "failed"
    attempts: int = Field(default=1, ge=0, le=MAX_SIMULATED_ATTEMPTS)
    effect: Effect | None = None

    @model_validator(mode="after")
    def effect_rule(self) -> Self:
        if self.effect == "none" and self.outcome == "unknown":
            raise ValueError(NOTHING_APPLIED)
        return self


class SimulationRequest(_HostBody):
    """The body of a debug session; Execute adds a target."""

    source: str = Field(max_length=SOURCE_LIMIT)
    format: Literal["yaml", "json"]
    definitions: list[JsonObjectData] = Field(default_factory=list)
    workflows: dict[CalleeReference, CalleeSource] = Field(default_factory=dict, max_length=50)
    catalog: Literal["project", "none"]
    refreshCatalog: bool = False
    stubUnresolved: bool = False
    input: JsonData = None
    mocks: dict[MockKey, JsonData] = Field(default_factory=dict, max_length=1000)
    # Failures keyed like mocks; a key can't hold both.
    errors: dict[MockKey, ScriptedFailure] = Field(default_factory=dict, max_length=1000)
    scripts: ExecuteScripts = Field(default_factory=ExecuteScripts)
    now: AwareDatetime


class ExecuteRequest(SimulationRequest):
    target: ExecuteTarget


class CompileSummary(_HostBody):
    ok: bool
    sliced: bool
    artifactDigest: Digest | None = None
    diagnostics: list[Diagnostic]
    stubs: list[VersionedReference]


class TraceEntry(_HostBody):
    index: int = Field(ge=0)
    nodeId: ResourceName
    instanceKey: InstanceKeyTextOrEmpty
    kind: ResourceName
    status: TraceStatus
    input: JsonData = None
    output: JsonData = None
    virtualTime: AwareDatetime | None = None
    frame: FrameKey | None = None
    # The step's failure: one its onError setting handled (``handled`` names the setting, and with an error path the
    # output is the path's once it ended), or the one that stopped the run (no ``handled``).
    error: StepError | None = None
    handled: Literal["continue", "errorOutput"] | None = None

    @model_validator(mode="after")
    def key_of_node(self) -> Self:
        if not _instance_of(self.nodeId, self.instanceKey):
            raise ValueError("instanceKey is empty or an instance of nodeId")
        if self.handled is not None and (self.error is None or self.status != "failed"):
            raise ValueError("A handled failure is a failed step with its error")
        return self


class LoopProgress(_HostBody):
    nodeId: ResourceName
    instanceKey: InstanceKeyTextOrEmpty
    count: int = Field(ge=0)
    completed: int = Field(ge=0)
    running: int = Field(ge=0)
    nextIndex: int = Field(ge=0)
    status: Literal["running", "completed", "failed"]


class FrameView(_HostBody):
    key: FrameKey
    workflow: CalleeReference
    callNode: InstanceKeyText
    status: TraceStatus


class LoopRoot(_HostBody):
    item: JsonData
    index: int = Field(ge=0)


class SelectedScope(_HostBody):
    item: JsonData = None
    index: int | None = Field(default=None, ge=0)
    loops: dict[ResourceName, LoopRoot] = Field(default_factory=dict)


class Blocked(_HostBody):
    reason: Literal["missing_mock", "signal", "human", "path", "callee"]
    nodeId: ResourceName
    instanceKey: InstanceKeyTextOrEmpty
    message: str = Field(min_length=1, max_length=2000)
    # The called workflow's frame the step is in; omitted for a step of the simulated workflow itself.
    frame: FrameKey | None = None


class TransactionCause(_HostBody):
    """Why a transaction left its normal path: a code, the step instance and what it may have applied. A fail step's
    code in its author's own spelling, or a longer one, is left out."""

    code: str | None = Field(default=None, max_length=ERROR_CODE_LENGTH, pattern=ERROR_CODE_PATTERN)
    instanceKey: InstanceKeyText
    effect: Effect


class ParticipantTrace(_HostBody):
    """One step of a transaction: how it is undone and where it stands. No values."""

    nodeId: ResourceName
    instanceKey: InstanceKeyText
    mode: UndoMode
    status: ParticipantStatus
    effect: Effect
    attempts: int | None = Field(default=None, ge=0)


class TransactionTrace(_HostBody):
    """One transaction of the simulated workflow. It carries keys, states, codes and counts only: no value, and no
    business key or anything derived from one."""

    instanceKey: InstanceKeyText
    nodeId: ResourceName
    state: TransactionState
    cause: TransactionCause | None = None
    # A cancel or a failure that waits for the step that can't be undone.
    pendingAbort: TransactionCause | None = None
    incidentKey: str | None = Field(default=None, max_length=600, pattern=INCIDENT_KEY_PATTERN)
    reconciledAs: Literal["completed", "compensated"] | None = None
    participants: list[ParticipantTrace] = Field(max_length=1000)


class PhaseEntry(_HostBody):
    """One confirm, release or undo of a step of a transaction, in the order they ended."""

    # The last trace entry before it; -1 before any.
    afterIndex: int = Field(ge=-1)
    nodeId: ResourceName
    instanceKey: InstanceKeyText
    phase: Literal["confirm", "cancel", "undo"]
    status: Literal["completed", "failed", "waiting"]
    input: JsonData = None
    output: JsonData = None

    @model_validator(mode="after")
    def key_of_phase(self) -> Self:
        found = split_phase(self.instanceKey)
        if found is None or (node_of(found[0]), PHASE_SEGMENTS[found[1]]) != (self.nodeId, self.phase):
            raise ValueError("instanceKey is this phase of an instance of nodeId")
        return self


class ExecuteResponse(_HostBody):
    status: Literal["completed", "blocked", "failed", "limit"]
    compile: CompileSummary
    trace: list[TraceEntry]
    loops: list[LoopProgress] = Field(default_factory=list)
    frames: list[FrameView] = Field(default_factory=list)
    selectedScope: SelectedScope | None = None
    blocked: Blocked | None = None
    variables: JsonObjectData = Field(default_factory=dict)
    # Debugger errors, such as a missing mock; problems with the definition are in compile.diagnostics.
    diagnostics: list[Diagnostic] = Field(default_factory=list)
    # The simulated workflow's own transactions and their confirms, releases and undos; both are left out when empty.
    transactions: list[TransactionTrace] = Field(default_factory=list, max_length=MAX_TRANSACTION_ENTRIES)
    phases: list[PhaseEntry] = Field(default_factory=list, max_length=MAX_TRANSACTION_ENTRIES)

    @model_validator(mode="after")
    def status_rules(self) -> Self:
        if (self.status == "blocked") != (self.blocked is not None):
            raise ValueError("blocked is present exactly when status is blocked")
        if not self.compile.ok and self.status != "failed":
            raise ValueError("A definition that does not compile reports status failed")
        return self


class CheckTestDataRequest(_HostBody):
    source: str = Field(max_length=SOURCE_LIMIT)
    format: Literal["yaml", "json"]
    definitions: list[JsonObjectData] = Field(default_factory=list)
    catalog: Literal["project", "none"]
    testData: StudioTestData


class CheckTestDataEntry(_HostBody):
    path: JsonPointer
    ok: bool
    code: CheckCode | None = None
    # An AI agent's saved turns from a run that hold text shaped like a key or a token: which turns, from 0. Absent
    # when the whole entry goes.
    turns: list[Annotated[int, Field(ge=0)]] | None = None

    @model_validator(mode="after")
    def code_when_refused(self) -> Self:
        if self.ok == (self.code is not None):
            raise ValueError("A refused entry names its code; an accepted one names none")
        if self.turns is not None and (self.code != "WV-STUDIO-TESTDATA-PATTERN" or not self.turns):
            raise ValueError("Only an entry refused for its text's shape names its turns")
        return self


class CheckTestDataResult(_HostBody):
    entries: list[CheckTestDataEntry]


class DecisionEvaluateRequest(_HostBody):
    """Try an input against a local decision table; the result is ``DecisionEvaluation``."""

    table: DecisionTableDefinition
    input: JsonData
