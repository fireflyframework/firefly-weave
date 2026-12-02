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
// The step details registry, version 2: the one place step kinds, their
// parameter components and AI agent slots are registered. Step details, the
// canvas and the Add a step panel read it. Changing a type here changes the
// contract every registering module compiles against, so it needs version 3;
// version 2 added the declarative Parameters and Settings forms.
import type { Signal, Type } from "@angular/core";
import type { ReferenceScope, Schema } from "../../forms/core/scope";
import type { Step, Workflow } from "../../model";
import type { StepTestRequest } from "../state/execution";
import type { FormChange, ParamValue } from "./params/value-io";
import type { ToolRead } from "../agents/agent-tools";

export const NDV_REGISTRY_VERSION = 2 as const;
export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };
export type Path = (string | number)[];
/** One of literal | ref | object | array | op, plus forms the language adds. */
export type Expression = { [form: string]: unknown };
/**
 * An instance key: the step ID, then `[i]` per enclosing loop, `#seg.seg` for
 * repeated activations and `~n` for a loop's yields (`send[2]`, `support#2.1`).
 */
export type InstanceKey = string;

export type NodeRole =
  | "trigger"
  | "app"
  | "ai-task"
  | "ai-agent"
  | "rules"
  | "decision"
  | "parallel"
  | "loop"
  | "group"
  | "sub-workflow"
  | "transform"
  | "human"
  | "wait"
  | "signal"
  | "fail";
export type PanelCategory = "ai" | "app" | "data" | "flow" | "wait" | "human";

export interface KindContext {
  workflow: Workflow;
  /** The target's language features (`text.concat`, `flow.forEach`, …). */
  features: readonly string[];
  /** Published or local Action document. */
  actionContract(uses: string): Json | null;
  /**
   * What Studio knows of an agent's tool's action or workflow, starting its
   * read when none ran; absent, a host reads only what `actionContract` and
   * `workflowContract` already hold.
   */
  toolRead?(kind: "action" | "workflow", uses: string): ToolRead;
  /**
   * The compiler's findings in a step, by their pointer relative to it
   * (`/tools/2/name`), in the words Problems uses; absent where the host
   * shows none beside the step.
   */
  findings?(stepId: string): readonly { at: string; text: string }[];
  /**
   * Values a step's form keeps while step details stay open, by step (an
   * agent's memory options the person switched away from); forgotten when
   * step details close.
   */
  kept?(stepId: string): Map<string, unknown>;
  /** Try again on a read of a tool's action or workflow that failed. */
  retryToolRead?(kind: "action" | "workflow", uses: string): void;
  /** DecisionTable document. */
  tableContract(uses: string): Json | null;
  /**
   * Callee interface for `callWorkflow`: {inputSchema, outputSchema,
   * callable, source ("project" or "local"), schemas (shared schemas its
   * schemas may reference)}, or null when unknown.
   */
  workflowContract(uses: string): Json | null;
  /**
   * For a call step: why `uses` can't be found here ("Studio can't find …",
   * not connected, no catalog read); without `uses`, why the project's
   * workflows aren't offered; null when there's nothing to say.
   */
  callNote?(uses?: string): string | null;
  /** The recipe of an action this workflow owns (its method, path, timeout and retry), or null. */
  ownedAction?(uses: string): Json | null;
  /** The draft of a published action's next version kept on this computer, or null. */
  actionDraft?(uses: string): Json | null;
  /**
   * What an undo step runs: the document of a published action, or the
   * contract of a workflow as `workflowContract` gives it; null when unknown.
   */
  undoContract?(uses: string, kind: "action" | "callWorkflow"): Json | null;
  /** On the Runs tab: the step is read from a run, so notes about editing it say nothing. */
  viewingRun?: boolean;
}
export interface FieldSpec {
  /** Relative to the step, e.g. ["with"], ["cases", 0, "when"]. */
  path: Path;
  label: string;
  templateCapable?: boolean;
  expectedSchema?(step: Step, ctx: KindContext): Schema | null;
}
export interface ContainerSpec {
  /** Where a nested step list lives: a manifest block path plus "steps", e.g. ["body", "steps"]. */
  path: Path;
  layout: "lanes" | "frame";
  /** Lane or frame header. */
  label(step: Step, ctx: KindContext): string;
}
export interface OutputHandle {
  id: string;
  label: string;
  containerPath?: Path;
}

/** What a Parameters or Settings tab shows: default fields, then options offered by Add option. */
export interface FormSpec {
  /** Shown by default, in order. */
  fields: ParamSpec[];
  /** Offered by Add option, in order; shown once added, or always while required and visible. */
  options?: ParamSpec[];
}
export type ParamType =
  | "text"
  | "multiline"
  | "number"
  | "duration"
  | "boolean"
  | "select"
  | "multiSelect"
  | "dateTime"
  | "json"
  | "list"
  | "keyValue"
  | "fields"
  | "conditions"
  | "resource"
  | "connection"
  | "model"
  | "schema"
  | "formula"
  | "fileRef"
  | "urlTemplate"
  | "notice"
  | "custom";
export interface Choice {
  value: Json;
  label: string;
  description?: string;
  /** Why the choice can't be used; it stays visible. */
  disabled?: string;
  group?: string;
  /** A heading inside the group (a workflow's name over its versions). */
  heading?: string;
  /** A caution in the warning ink; the choice stays usable. */
  note?: string;
  /** A short fact at the end of the row ("Draft"). */
  aside?: string;
}
/**
 * The project's published actions as step details know them: not connected,
 * still loading, refused (no catalog.read), a failed read with what went
 * wrong, none published, or listed.
 */
export type ActionCatalogState =
  | { status: "offline" | "loading" | "forbidden" | "empty" | "ready" }
  | { status: "error"; error: { message: string; code: string } };
/**
 * The line a resource field shows about where its choices come from: why
 * there are none, with a second line, or a failed read with its fix.
 */
export interface ChoicesState {
  kind: "hint" | "error";
  text: string;
  detail?: { text: string; tone: "danger" | "neutral" };
  fixLabel?: string;
  fix?(): void;
}
/** A button under a field (Edit table, New table). */
export interface FieldAction {
  id: string;
  label: string;
  icon: string;
  run(ctx: NdvContext): void;
  /** Why the button can't be used now; null when it can. */
  disabled?(step: Step, ctx: NdvContext): string | null;
  /** It opens something and changes nothing, so it stays usable while the field is read only (the Runs tab). */
  whileReadOnly?: boolean;
}
/** One field of a form, drawn by the shared renderer. */
export interface ParamSpec {
  /** Stable within the kind: the `data-param` test hook and the diagnostics key. */
  id: string;
  /**
   * Where the value lives, relative to the step (default), the workflow, or the
   * workflow-owned action. A path that starts with one of the step's expression
   * fields continues as a data path inside that expression.
   */
  path: Path;
  scope?: "step" | "workflow" | "action";
  type: ParamType;
  /** A sentence-case noun phrase. */
  label: string;
  required?: boolean;
  /** The language default: a placeholder or a preselected choice. */
  default?: Json;
  /** An expression field's default when it is a mapping, such as a loop's result per item, `{ref: "/item"}`. */
  defaultExpression?: Expression;
  /** An example value, when there is no default. */
  placeholder?: string;
  /** One short sentence under the field. */
  hint?: string;
  /**
   * The hint shows only while the field's text is empty. The spec stays the
   * same as the text is typed, so the field keeps what is being typed.
   */
  hintWhileEmpty?: boolean;
  /** What the field takes, said quietly beside its label ("List"), before any error says it. */
  typeTag?: string;
  /**
   * The label names the group for assistive technology only; its hint shows
   * in the label's place and introduces the group (a decision's paths).
   */
  labelHidden?: boolean;
  /** Longer help behind the "?" toggletip. */
  description?: string;
  /** "both": Fixed | Mapped (expression paths only); "fixed": structure; "mapped": references only. */
  mapping?: "both" | "fixed" | "mapped";
  /**
   * mapping "both" only: no Fixed | Mapped switch beside the label, where a
   * choice of its own holds the field's place (a tool's fixed field: The
   * model decides or Fixed). Use data… in the field menu, "=" or "{{" in an
   * empty box, and a drop still map it.
   */
  noModeSwitch?: boolean;
  /**
   * Read a whole reference as individual input fields without rewriting it.
   * The first changed field writes these mappings as an object. Options stay
   * at their default until that object is written or the option is added.
   */
  referenceProjection?: {
    pointer: string;
    values: Record<string, Expression>;
  };
  /** Text fields that become templates with text.concat. */
  templateCapable?: boolean;
  /**
   * Never shows what a mapping resolves to, in a run or with test data: no
   * "= value" line and no Result panel value. A transaction's business key.
   */
  withholdsValue?: boolean;
  choices?: Choice[] | ((ctx: NdvContext) => Promise<Choice[]>);
  /** resource only: what an empty list says instead of "Nothing to choose from yet". */
  emptyChoices?(ctx: NdvContext): string | null;
  /**
   * resource only, in its list: why the list's source has nothing to offer
   * now (loading, a failed read, no access, none yet); null when it has.
   * It takes the place of the hint and of "required".
   */
  choicesState?(ctx: NdvContext): ChoicesState | null;
  /** resource only: what the open list's box says before anything is typed. */
  searchText?: string;
  /** resource only: a line at the top of the open list, not a choice (why some choices are missing). */
  listNote?: string;
  /** What the field says while it is required and empty, in the words of its kind. */
  requiredText?: string;
  /** Buttons in the field's action row, under its control: commands, not fields. */
  actions?: FieldAction[];
  /** From 768 px up, the action row sits beside the control; on a phone, under the field's hint. */
  actionsBeside?: boolean;
  min?: number;
  max?: number;
  /** number only: 2.5 isn't one (tries). */
  whole?: boolean;
  /**
   * number only: a value typed below `min` is an entry to finish. It stays
   * in the box with its message and isn't saved (Max tries, where one try
   * would mean Retry on fail is off).
   */
  holdBelowMin?: boolean;
  /** list only: fewest and most items. */
  minItems?: number;
  maxItems?: number;
  units?: ("seconds" | "minutes" | "hours" | "days")[];
  maxLength?: number;
  /** text only: "version" takes a semantic version (1.2.0), as the language requires. */
  format?: "version";
  /** Normalized on blur like step names. */
  identifier?: boolean;
  showWhen?(step: Step, ctx: KindContext): boolean;
  /** Why `showWhen` hides it now; Add option lists it disabled with this reason. */
  hiddenReason?(step: Step, ctx: KindContext): string;
  /** When showWhen turns false: "clear" (default) removes the stored value in the same undo step; "keep" leaves it. */
  whenHidden?: "clear" | "keep";
  /**
   * What Remove option and Reset to default write: "delete" (default) removes
   * the key; "default" writes the field's `default`, for a key the language
   * requires. The field then reads as not added because it holds its default.
   */
  whenRemoved?: "delete" | "default";
  /**
   * mapping "both" only: while the field holds its `default` (Result on
   * error's null), it reads as an empty Mapped field that shows
   * `placeholder`, until Fixed is chosen.
   */
  emptyMapped?: boolean;
  /** list items; their paths are relative to the item. */
  item?: ParamSpec;
  /** fields rows and nested groups; their paths are absolute. */
  children?(step: Step, ctx: KindContext): ParamSpec[];
  /**
   * fields only: every child shows, none waits behind its Add button while
   * it holds its default (Retry on fail shows its tries and waits together).
   */
  expandChildren?: boolean;
  /** "Add recipient", "Add header". */
  addLabel?: string;
  /**
   * list: chips for short identifier lists such as answers; select: segments
   * whatever the labels' length, or cards, one per choice with its
   * description under its label (an agent's memory).
   */
  display?: "rows" | "chips" | "segments" | "cards";
  /**
   * fields only: shown as one more card after the cards of the list just
   * before it, above that list's add button (a decision's Otherwise, after
   * its paths and before Add path).
   */
  trailingCard?: boolean;
  /** A manifest feature gate; disabled with the reason when missing. */
  feature?: string;
  /** The reason it is read-only, shown as the hint; null when editable. */
  readOnly?(step: Step, ctx: KindContext): string | null;
  /** type "custom" only: the subNode key of this kind's registerParameters() registration. */
  component?: string;
  /**
   * type "custom" only: its items show their own problems (an agent's tool
   * rows, and the fields of the open tool), so a finding inside an item is
   * never this field's line.
   */
  itemProblemsInside?: boolean;
  /**
   * What the field says out of range, in its own words ("Choose 1 to 32
   * turns."), in place of the generic sentence.
   */
  rangeText?: string;
  /**
   * The kind's own write: the changes one value makes, as one undo step,
   * where a value has to keep other settings in step with it (an agent's
   * memory option and its key, a tool's name checked against the others).
   * `{mode: "absent"}` is Reset or Remove. Throws FormWriteError to refuse.
   */
  write?(step: Step, value: ParamValue, ctx: KindContext): FormChange[];
  /** A sentence of the kind's own under the field, after the field's own rules: an error blocks, a warning informs. */
  note?(
    step: Step,
    ctx: KindContext,
  ): { kind: "error" | "warning"; text: string } | null;
  /**
   * A polite live sentence under the field, said once the person changed
   * the field in step details (the tools an agent's reviewers change); null
   * says nothing.
   */
  status?(step: Step, ctx: KindContext): string | null;
  /** type "connection" only: the connector of a slot that isn't the step's own (an agent tool's action's). */
  connector?(step: Step, ctx: KindContext): string | null;
}

export interface StepKindDescriptor {
  /** The definition `kind`. */
  kind: string;
  /** Manifest feature that gates the kind, e.g. "flow.forEach". */
  feature?: string;
  label: string;
  description: string;
  keywords: string;
  /** A `<weave-icon>` name. */
  icon: string;
  /** The icon of one step when it differs by configuration; `icon` otherwise. */
  iconOf?(step: Step): string;
  role: NodeRole;
  category: PanelCategory;
  idPrefix: string;
  /** A new step with its defaults; `workflow` is the draft it goes into, for defaults that read it. */
  create(id: string, workflow?: Workflow): Step;
  /** Every expression field, for scope, references and stale marking. */
  fields(step: Step): FieldSpec[];
  containers?(step: Step): ContainerSpec[];
  /** Labeled outputs; one unlabeled output when absent. */
  outputs?(step: Step, ctx: KindContext): OutputHandle[];
  /** The tile subtitle. */
  summary(step: Step, ctx: KindContext): string;
  outputSchema(step: Step, ctx: KindContext): Schema | null;
  /** The simulator takes this step's output as a mock under `node:<instance key>` or `node:<id>`. */
  pinnable: boolean | ((step: Step) => boolean);
  /** Test data scripts the simulator needs for this kind. */
  script?: "signal" | "human" | "ai-turns";
  real?: RealExecutionSupport;
  /** The Parameters tab, drawn by the shared form renderer. */
  form?(step: Step, ctx: KindContext): FormSpec;
  /** Settings rows other than On error, Notes and About this step, which step details adds itself. */
  settings?(step: Step, ctx: KindContext): FormSpec;
}

export interface ParameterRegistration {
  kind: string;
  /** An AI agent slot ID, e.g. "model", "tools". */
  subNode?: string;
  wide?: boolean;
  /**
   * The component: a ParameterComponent shown in place of the form (the
   * decision table grid), or, for a field of type "custom", a component
   * with the inputs `session`, `spec` and `readOnly` drawn in the field.
   */
  load(): Promise<Type<ParameterComponent> | Type<unknown>>;
}
/** Implemented by the registered Angular component. */
export interface ParameterComponent {
  /** Provided with input.required(). */
  readonly context: Signal<NdvContext>;
  /**
   * A wide component may fill the Input and Output panes itself (the decision
   * table's test values and result). Step details draws each in its pane and
   * gives it `state` as its `state` input; Fold in a pane's header emits `fold`.
   */
  readonly panes?: ParameterPanes;
  /** True while the component shows its own primary action: Execute step turns secondary. */
  readonly ownsPrimary?: Signal<boolean>;
}
export interface ParameterPanes {
  input: Type<unknown>;
  output: Type<unknown>;
  state: unknown;
}

export type DataSource =
  | "simulated"
  | "test-call"
  | "pinned"
  | "run"
  | "manual";
export type StaleReason = "settings" | "contract" | "upstream";
export type SampleValue =
  | { state: "none" }
  | {
      state: "available";
      value: Json;
      source: DataSource;
      stale: StaleReason | null;
    }
  | { state: "omitted"; reason: string };
export interface PreviewResult {
  ok: boolean;
  value?: Json;
  error?: { code: string; message: string };
}
export interface SampleContext {
  input: Json;
  steps: Record<string, { output: Json }>;
  /** The innermost loop's current item. */
  item?: Json;
  /** Its position, from 0. */
  index?: number;
  /** Every enclosing loop, by loop step ID. */
  loops?: Record<string, { item: Json; index: number }>;
}
export interface Edit {
  path: Path;
  /** undefined deletes the key. */
  value: Json | Expression | undefined;
  /** "step" (default): path is relative to the step. "workflow": relative to the workflow document. */
  scope?: "step" | "workflow";
}

export interface NdvContext {
  readonly version: 2;
  /** Immutable snapshot; edits go through edit(). */
  readonly step: Step;
  readonly workflow: Workflow;
  /** Run overlay, read-only source, locked editing. */
  readonly readOnly: boolean;
  /** The iteration picked in the Input pane; null outside loops. */
  readonly instanceKey: InstanceKey | null;
  /** null when working locally. */
  readonly environment: {
    id: string;
    name: string;
    testCalls: "enabled" | "disabled";
  } | null;
  scope(fieldPath: Path): ReferenceScope;
  expectedSchema(fieldPath: Path): Schema | null;
  outputSchema(): Schema | null;
  evaluate(expression: Expression, at: Path): PreviewResult;
  diagnostics(
    fieldPath?: Path,
  ): { code: string; severity: string; message: string; path: string }[];
  sample: {
    context(at: Path): SampleContext | null;
    resolvedInput(): SampleValue;
    output(): SampleValue;
    setPin(value: Json): Promise<{ ok: true } | { ok: false; message: string }>;
    clearPin(): void;
    /** The signal, human or AI turns entry for this step (or instance key). */
    script(): Json | null;
    setScript(
      value: Json | null,
    ): Promise<{ ok: true } | { ok: false; message: string }>;
  };
  catalog: {
    actions(filter?: {
      connector?: string;
    }): Promise<{ uses: string; title: string }[]>;
    contract(uses: string): Promise<Json | null>;
    /** Why `actions()` has none to offer, if it hasn't; hosts without it say nothing. */
    actionsState?(): ActionCatalogState;
    /** Reads the project's published actions again (Try again). */
    reloadActions?(): void;
    /**
     * Workflows a step may call; with callableBy, those that don't allow that
     * caller carry `disabled`. `group` says where a version lives ("In this
     * project", "On this computer"); `description` is a line under it, and
     * `aside` a short fact at the end of the row ("Draft").
     */
    workflows(filter?: { callableBy?: string }): Promise<
      {
        uses: string;
        title: string;
        disabled?: string;
        group?: string;
        heading?: string;
        description?: string;
        note?: string;
        aside?: string;
      }[]
    >;
    /**
     * What may undo a step in a transaction: the project's published actions,
     * then its workflows, with the fact a row ends with and why one can't be
     * chosen. An answer that arrives after the step, the workflow or the
     * account changed is empty.
     */
    undoTargets(): Promise<
      {
        uses: string;
        title: string;
        kind: "action" | "callWorkflow";
        group: "Actions" | "Workflows";
        aside?: string;
        note?: string;
        disabled?: string;
      }[]
    >;
    /** Published decision tables, newest version first, then those on this computer. */
    tables(): Promise<{ uses: string; title: string }[]>;
    /** Why the table list is empty for now (no signed-in account yet); null otherwise. */
    tablesNote?(): string | null;
  };
  connections: {
    slot(name: string): { connector: string; required: boolean } | null;
    devBinding(slot: string): {
      connectionId: string;
      /** The connection's revision a step test sends for this slot. */
      revisionId: string;
      name: string;
      tested: "ok" | "failed" | null;
    } | null;
    /** Opens choose or create, then tests the connection. */
    bind(slot: string): Promise<void>;
  };
  /** One undo step. A burst of edits inside 600 ms merges into it. */
  edit(changes: Edit[], label: string): void;
  openAddStep(request: { slot?: string; after?: string }): void;
  /** index selects one entry of a many-valued slot (Tools). */
  openSubNode(slot: string, index?: number): void;
  /** Opens this kind's registered parameter component (the decision table grid) in place of the form. */
  openParameterComponent?(kind: string, subNode?: string): void;
  /** Back to the form from a parameter component. */
  closeParameterComponent?(): void;
  /** A toast, with an action such as Undo. */
  notify?(text: string, action?: { label: string; run(): void }): void;
  /** Opens a called workflow version: its draft on this computer, else the published version read-only. */
  openWorkflow?(uses: string): void;
  /** The decision tables this step can read and change on this computer. */
  readonly tables?: StepTables;
}

/** The step's decision table, as step details read and keep it. */
export interface StepTables {
  /** The table's document when Studio has it (a draft, a copy, or what it read). */
  document(uses: string): Json | null;
  /** Where that document comes from; null when Studio doesn't have it. */
  where(uses: string): "draft" | "copy" | "published" | null;
  /** Starts a new table named after the workflow and the step, moves the step to it, and answers its `uses`. */
  newTable(): Promise<string | null>;
  /**
   * Starts the next version of a published table on this computer and moves
   * the step to it in one undo step; answers the draft's `uses`, or a
   * sentence when it can't.
   */
  startDraft(uses: string): Promise<{ uses: string } | { problem: string }>;
  /** Who owns the drafts now; an edit keeps it so its save never lands in another account's store. */
  account(): string;
  /** Keeps the grid's table in the step's draft of the account it was edited in; a sentence when it can't, null when kept. */
  save(uses: string, spec: Json, account: string): Promise<string | null>;
  /**
   * Publish table: the draft goes to the platform; answers what happened in
   * words, and the step's new `uses` when the version was taken meanwhile.
   */
  publish(
    uses: string,
  ): Promise<
    | { published: true }
    | { moved: string; message: string }
    | { problem: string }
  >;
  /** Weave's own answer for a table and an input, from the Studio host (Try an input). */
  evaluate(body: { table: Json; input: Json }): Promise<unknown>;
}

/** A chip under an AI agent: data only; Studio draws it. */
export interface SubNodeChip {
  text: string;
  state: "ok" | "missing" | "error";
  /** The first problem's sentence, which the chip's tooltip says. */
  problem?: string;
}
export interface SubNodeEntry {
  id: string;
  label: string;
  icon: string;
  /** e.g. "Actions", "HTTP requests", "Sub-workflows", "Ask a person". */
  group: string;
  /** Why the entry can't be used; the entry stays visible. */
  disabled?: string;
  apply(): void;
}
export interface SubNodeSlotSpec {
  /** "model" | "memory" | "tools" | "output" for the AI agent. */
  id: string;
  /** "Model", "Memory", "Tools", "Output". */
  label: string;
  required: boolean;
  max: number | null;
  chip(step: Step, ctx: KindContext): SubNodeChip;
  /** One chip per entry of a many-valued slot (Tools), in order; openSubNode(slot, index) opens one. */
  items?(step: Step, ctx: KindContext): SubNodeChip[];
  entries(ctx: NdvContext): Promise<SubNodeEntry[]>;
}
/**
 * What a kind's own question says before it runs for real, asked every
 * time (an AI agent's): what it calls, each tool with the connection it
 * uses here (null: none), and the limits it runs with.
 */
export interface RealQuestion {
  calls: string;
  tools: { name: string; connection: string | null }[];
  limits: string[];
}
export interface RealExecutionSupport {
  /**
   * Body for POST {ENV}/step-tests, or why the step can't run in an
   * environment. The body is the whole request except `draft_id` and
   * `draft_revision`: the editor adds the saved draft's when it sends it.
   * `confirm` is a sentence of the kind's own that the confirmation shows
   * (a cost notice, say); `question` the kind's own question, asked every
   * time in its place. `kind` reads contracts the editor already has.
   */
  request(
    ctx: NdvContext,
    kind: KindContext,
  ):
    | {
        body: Omit<StepTestRequest, "draft_id" | "draft_revision">;
        confirm?: string;
        question?: RealQuestion;
      }
    | { blocked: string };
  /**
   * Why the step can't run in the environment, known without working out
   * its input, for the menu entry; null when it can try. Absent: what the
   * step needs is said after trying.
   */
  blocked?(ctx: NdvContext, kind: KindContext): string | null;
}

export class RegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RegistryError";
  }
}

const idPrefixPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const parameterKey = (kind: string, subNode?: string) =>
  subNode ? `${kind}/${subNode}` : kind;

/** Registrations for one Studio session; `ndvRegistry` is the shared one. */
export class NdvRegistry {
  readonly version = NDV_REGISTRY_VERSION;
  private readonly descriptors = new Map<string, StepKindDescriptor>();
  private readonly components = new Map<string, ParameterRegistration>();
  private readonly slots = new Map<string, readonly SubNodeSlotSpec[]>();

  registerKind(descriptor: StepKindDescriptor): void {
    if (this.descriptors.has(descriptor.kind))
      throw new RegistryError(
        `Step kind "${descriptor.kind}" is already registered.`,
      );
    if (!idPrefixPattern.test(descriptor.idPrefix))
      throw new RegistryError(
        `Use letters, numbers, dots, underscores or hyphens in the ID prefix of "${descriptor.kind}".`,
      );
    this.descriptors.set(descriptor.kind, descriptor);
  }

  registerParameters(registration: ParameterRegistration): void {
    const key = parameterKey(registration.kind, registration.subNode);
    if (this.components.has(key))
      throw new RegistryError(
        `Parameters for "${key}" are already registered.`,
      );
    this.components.set(key, registration);
  }

  registerSubNodes(kind: string, slots: SubNodeSlotSpec[]): void {
    if (this.slots.has(kind))
      throw new RegistryError(`Slots for "${kind}" are already registered.`);
    const ids = new Set<string>();
    for (const slot of slots) {
      if (ids.has(slot.id))
        throw new RegistryError(
          `Slot "${slot.id}" is listed twice for "${kind}".`,
        );
      if (slot.max !== null && !(Number.isInteger(slot.max) && slot.max >= 1))
        throw new RegistryError(
          `Slot "${slot.id}" of "${kind}" needs a maximum of at least 1, or none.`,
        );
      ids.add(slot.id);
    }
    this.slots.set(kind, Object.freeze([...slots]));
  }

  kind(kind: string): StepKindDescriptor | undefined {
    return this.descriptors.get(kind);
  }
  /** The `<weave-icon>` of one step, or null when its kind isn't registered. */
  stepIcon(step: Step): string | null {
    const descriptor = this.descriptors.get(step.kind);
    if (!descriptor) return null;
    return descriptor.iconOf?.(step) ?? descriptor.icon;
  }
  /** Every kind, in registration order. */
  kinds(): StepKindDescriptor[] {
    return [...this.descriptors.values()];
  }
  parameters(
    kind: string,
    subNode?: string,
  ): ParameterRegistration | undefined {
    return this.components.get(parameterKey(kind, subNode));
  }
  subNodes(kind: string): readonly SubNodeSlotSpec[] {
    return this.slots.get(kind) ?? [];
  }
}

export const ndvRegistry = new NdvRegistry();
export function registerKind(descriptor: StepKindDescriptor): void {
  ndvRegistry.registerKind(descriptor);
}
export function registerParameters(registration: ParameterRegistration): void {
  ndvRegistry.registerParameters(registration);
}
export function registerSubNodes(kind: string, slots: SubNodeSlotSpec[]): void {
  ndvRegistry.registerSubNodes(kind, slots);
}
