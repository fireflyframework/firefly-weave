/*
Copyright 2026 Firefly Software Foundation.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
Author: Firefly Software Foundation
SPDX-License-Identifier: Apache-2.0
*/
// What step details need from the editor that hosts them. The shell (App)
// already has every member; nothing here is new state of its own.
import type { LocalDrafts } from "../../local-drafts";
import type { CanvasRun } from "../canvas/run-state";
import type { RunDataPort, RunViewPort } from "../runs-tab/run-port";
import type { Signal, WritableSignal } from "@angular/core";
import type { Profile, StudioApi, Validation } from "../../api";
import type { Identity } from "../../connection";
import type { ContractGap } from "../../designer/contract-gaps";
import type { SuggestedChange } from "../../designer/diagnostics-list";
import type { StructuredCanvasAdapter } from "../../model";
import type { InferSchema } from "../../forms/ui/schema-designer";
import type { AiSheetRequest } from "../../integrations/ai-connection-sheet";
import type { ToastAction } from "../../toast";
import type { StepDetailsRequest } from "./step-details-service";
import type { ToolPanelRequest } from "../agents/tool-panel";
import { editorNextEnabled } from "../state/editor-flag";
import type { AccountScope } from "../state/browser-store";
import type { StepFingerprints } from "../state/fingerprints";
import type { TestDataService } from "../state/test-data-service";
import type { ExecuteTarget } from "../state/execution";
import type {
  ExecuteOutcome,
  ExecutionService,
} from "../state/execution-service";

/** After Debug in editor: the step Execute stopped at, where the run failed. */
export interface RunNotice {
  draftId: string;
  runId: string;
  /** The instance key where the run failed. */
  key: string;
  /** The run's error code there. */
  code: string | null;
  /** The simulation stopped there for want of test data (a step it can't run). */
  missing: boolean;
}
/** The steps of a draft that tried to execute for real without a connection for a slot (step ID to slot). */
export interface RealSetup {
  draft: string;
  steps: ReadonlyMap<string, string>;
}
export interface StepDetailsHost {
  readonly model: StructuredCanvasAdapter;
  readonly tick: Signal<number>;
  readonly api: StudioApi;
  readonly profile: Profile | null;
  /** Grows whenever an AI connection or its test changes; AI model lists reload on it. */
  readonly aiSetupGeneration?: number;
  /** Opens the AI connection side sheet (Set up AI). */
  openAiConnectionDialog?(request?: AiSheetRequest): void;
  /** Account/workspace invalidation generation and stable principal identity. */
  readonly stepDataScope?: string;
  /** Who data kept on this computer belongs to; null when it can't be told. */
  readonly runAccount?: AccountScope | null;
  /** True while a simulation runs: the workflow can't change. */
  readonly editingLocked: boolean;
  /** "Use the new editor", once the shell keeps it itself. */
  readonly editorNext?: boolean;
  readonly catalogContracts: ReadonlyMap<string, Record<string, unknown>>;
  readonly decisionContracts: ReadonlyMap<string, Record<string, unknown>>;
  readonly actionVersions: Record<string, unknown>[];
  /** Whether step details show an agent's Reviewers option, still empty; step details set it for Problems. */
  agentReviewersAdded?: (stepId: string) => boolean;
  /** The next page of the project's action list; null after its last page. */
  readonly actionNextCursor?: string | null;
  readonly catalogState: "idle" | "loading" | "ready" | "error";
  readonly diagnostics: Validation | null;
  readonly diagnosticsDefinition: unknown;
  readonly contractIssues: readonly (ContractGap & { stepId: string })[];
  readonly workflowSlots: {
    name: string;
    connector: string;
    required: boolean;
  }[];
  readonly windowWidth: number;
  /** Fields from example JSON ("Paste sample JSON"); null hides it. */
  readonly inferSchema: InferSchema | null;
  error: string;
  can(capability: string, resource?: string): boolean;
  label(kind: string): string;
  /** A toast; `detail` is a quieter second line under the text, which then reads as a title. */
  notify(
    text: string,
    action?: ToastAction,
    tone?: "neutral" | "danger",
    detail?: string,
    /** Lines under the detail, one item each. */
    items?: readonly string[],
    /** A second action, shown before `action`: what to do next beside Undo. */
    also?: ToastAction,
  ): void;
  /** Closes the toast that offers `action`, if it still shows. */
  closeToast?(action: ToastAction): void;
  /** Runs a model edit: marks the workflow changed, or shows the failure. */
  perform(edit: () => void): void;
  /** Records what publishing learned (a version is published) in the last undo step, without unsaving the workflow; false when refused. */
  recordOwned(edit: () => void): boolean;
  undo(): void;
  redo(): void;
  /**
   * A toast's Undo: settles text typed in Source, then undoes only while
   * `still` holds; "kept" when the person keeps editing Source, "locked"
   * while a simulation runs.
   */
  undoIfUnchanged(
    still: () => boolean,
  ): Promise<"undone" | "changed" | "kept" | "locked">;
  runCommand(command: "save" | "simulate" | "export"): Promise<unknown>;
  blocker(command: "simulate"): string;
  /** Settles unapplied inspector edits; false when they can't be applied. */
  ensureApplied(): Promise<boolean>;
  /** The open workflow's test data (test input, pinned output), outside undo; null until it loads. */
  readonly testData?: TestDataService | null;
  /** Every step's fingerprints now (memoized on the workflow, the canvas and the test input). */
  /** Null while the shell's copy isn't ready: step details compute their own. */
  testDataPrints?(): ReadonlyMap<string, StepFingerprints> | null;
  /** True while the test data of another workflow or account opens: what shows belongs to the one before. */
  openingTestData?(): boolean;
  /** Executes on the Studio host and keeps the last results; null until it loads. */
  readonly execution?: ExecutionService | null;
  /** Runs one execution (Execute step, Execute previous steps, Execute workflow). */
  executeIn?(target: ExecuteTarget): Promise<ExecuteOutcome>;
  /** This step's pin came from another workflow (pasted, or loaded from a file) and isn't kept yet. */
  pinFromElsewhere?(id: string): boolean;
  /** The Runs tab is open: step details show runs that happened, read-only. */
  readonly viewingRuns?: boolean;
  /** The Runs tab's state: whether its list has runs to choose. */
  readonly runView?: () => RunViewPort | null;
  /** The run open in the Runs tab: step details show its data, read-only. */
  readonly runData?: RunDataPort | null;
  /** After Debug in editor: where the run failed, shown on that step's Output. */
  readonly runNotice?: RunNotice | null;
  /** A run log row opened a step on one item of a loop (`send[2]`): a new value for each row chosen. */
  readonly openedItem?: Signal<{ draftId: string; key: string } | null>;
  /** The open draft's ID. */
  readonly draftId?: string;
  /** The open platform draft's saved revision; undefined before it's saved to the platform. */
  readonly draftRevision?: number;
  /** The workflow has changes autosave hasn't sent yet. */
  readonly dirty?: boolean;
  /** The drafts kept on this computer, which a call step may call. */
  readonly localDrafts?: LocalDrafts;
  /** Opens a workflow a call step calls, or one that calls this one (`name@version`). */
  openWorkflow?(uses: string): void;
  /** Removes a trigger choice, asking first for Called by a workflow. */
  removeTrigger?(id: string): Promise<void>;
  /** Opens a workflow by its draft's ID (Open run reaches a called workflow's draft this way). */
  restoreWorkflow?(id: string): Promise<boolean>;
  /** Shows another page: the designer, or Operate's incidents (a transaction in doubt opens its incident). */
  navigate?(view: "designer" | "incidents"): Promise<unknown>;
  /** The page shown. */
  readonly view?: string;
  /** The open workflow is kept on this computer (opened from this computer's drafts). */
  readonly keptLocally?: boolean;
  /** The connected environment's name ("local"), or null before it's known. */
  readonly environmentName?: string | null;
  /** Who is signed in to the platform; the connection form decides between creating and asking an administrator. */
  readonly identity?: Identity | null;
  /** "Acme / Payments / Production", for the connection form. */
  readonly workspaceText?: string;
  /** The step executing for real now (Execute in an environment): the canvas draws its live border. */
  readonly realStep?: WritableSignal<string | null>;
  /** Steps whose Execute in an environment found no connection for a slot, per draft: their tile asks for one. */
  readonly realSetup?: WritableSignal<RealSetup | null>;
  /** The run the canvas draws; on the Runs tab it names the steps changed since. */
  canvasRun?(): CanvasRun | null;
  /** Opens a run in Operate › Runs. */
  viewRun?(run: Record<string, unknown>): Promise<void>;
  /** Opens one connection's page in Connections, by its connection ID. */
  openConnection?(id: string): Promise<void>;
  /** Shows another view of the workflow: Back to editing selects Designer. */
  selectTab?(tab: string): Promise<boolean>;
  /** Saves a platform draft's pending edits now (closing step details); true when nothing is left. */
  flushAutosave?(): Promise<boolean>;
  /**
   * Opens step details on a step, the trigger or End the way every opener
   * does: pending inspector edits are applied first and the step becomes the
   * selection, with the inspector following it. False when it can't open.
   */
  openStepDetails(
    target: string,
    request?: Partial<StepDetailsRequest>,
  ): Promise<boolean>;
  focusStep(id: string): void;
  remove(id?: string): Promise<void>;
  duplicate(id?: string): Promise<void>;
  branchOnDecision(id?: string): Promise<void>;
  applySuggestion(change: SuggestedChange): Promise<void>;
  cacheContract(uses: string, document: Record<string, unknown> | null): void;
  cacheDecisionContract(uses: string, document: Record<string, unknown>): void;
  loadActionCatalog(append?: boolean, force?: boolean): Promise<void>;
  openConnectionDialog(slot?: string): void;
  refreshView(): void;
  /** Add a tool to an agent: the Add a step panel lists tools; Escape returns focus to `anchor`. */
  openToolPanel?(request: ToolPanelRequest, anchor: HTMLElement | null): void;
}

/** Step details follow "Use the new editor": the shell's own value once it keeps one. */
export const stepDetailsEnabled = (host: { editorNext?: boolean }): boolean =>
  host.editorNext ?? editorNextEnabled();
