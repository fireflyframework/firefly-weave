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
// The rows of the designer's diagnostics panel, loaded lazily. Each problem
// reads in plain words (diagnostic-copy), names the step and field it belongs
// to (diagnostic-location), and opens that field when clicked. A compiler
// suggestion becomes an "Apply suggested edit" button that hands the host the
// edited step or workflow; the host applies it as one undoable change.
import { Component, computed, input, output } from "@angular/core";
import {
  transactionFix,
  type TransactionFix,
} from "../editor/transactions/fixes";
import {
  reviewBasis,
  toolReader,
  toolTarget,
  unansweredPointer,
  type ToolRead,
} from "../editor/agents/agent-tools";
import {
  editorToolRead,
  type ToolReadsEditor,
} from "../editor/agents/tool-reads";
import type { CallSourcesHost } from "../editor/calls/call-sources";
import { eventPlace, eventProblem } from "../editor/triggers/event-diagnostics";
import { Icon } from "../icon";
import type { Workflow } from "../model";
import { describeDiagnostic, type DiagnosticView } from "./diagnostic-copy";
import {
  locateDiagnostic,
  type DiagnosticLocation,
} from "./diagnostic-location";

const WORKFLOW = "$workflow";

export interface DiagnosticInput {
  message: string;
  code?: string;
  severity?: string;
  path?: unknown;
  hint?: unknown;
  suggestedEdit?: unknown;
  [key: string]: unknown;
}

/** An edited copy of one step (by its ID) or of the whole workflow (`$workflow`). */
export interface SuggestedChange {
  stepId: string;
  value: unknown;
}

export interface Row {
  /** The finding as the check reported it. */
  finding: DiagnosticInput;
  view: DiagnosticView;
  location: DiagnosticLocation | null;
  where: string;
  /** The compiler's own edit, where Studio offers it as it is. */
  change: SuggestedChange | null;
  /** The fix of a transaction's finding. */
  fix: TransactionFix | null;
}
/** A fix chosen in a row, and where its problem is. */
export interface ChosenFix {
  fix: TransactionFix;
  location: DiagnosticLocation;
}

const stepFields: Record<string, string> = {
  id: "Step name",
  with: "Input",
  value: "Value",
  uses: "Action version",
  connection: "Connection slot",
  durationSeconds: "Duration",
  timeoutSeconds: "Timeout",
  name: "Signal name",
  payloadSchema: "Payload schema",
  assignment: "Assignment binding",
  title: "Title",
  context: "Context",
  decisions: "Decisions",
  dueSeconds: "Due after",
  expirySeconds: "Expires after",
  formSchema: "Form schema",
  concurrency: "Concurrency",
  code: "Error code",
  message: "Message",
  mode: "When it runs",
  confirm: "How it's undone",
  cancel: "How it's undone",
  compensate: "How it's undone",
  irreversible: "How it's undone",
  holdSeconds: "Hold for",
};
/** The field a finding on a whole step is about: the choice it lacks, or how long it waits. */
const findingFields: Record<string, (kind: string) => string> = {
  "WV-COMP-TXN_UNDECLARED": () => "compensate",
  "WV-COMP-TXN_HOLD_WAIT": (kind) =>
    ({ wait: "durationSeconds", signal: "timeoutSeconds" })[kind] ??
    "expirySeconds",
};
/** Fields whose name depends on the step's kind: a decision table's `uses` is its table's version. */
const kindFields: Record<string, Record<string, string>> = {
  decisionTable: { uses: "Table version" },
};
const workflowFields: Record<string, string> = {
  inputSchema: "Input schema",
  outputSchema: "Output schema",
  output: "Workflow output",
  connections: "Connection slots",
  timeoutSeconds: "Workflow timeout",
  steps: "Steps",
};

/** The plain name of a property-grid field path, in a step of `kind` when it is known. */
export function fieldName(
  field: readonly (string | number)[],
  kind?: string,
): string {
  const [first, second, third] = field;
  if (first === "spec") return workflowFields[String(second)] ?? "";
  if (first === "metadata")
    return second === "version"
      ? "Version"
      : second === "name"
        ? "Name"
        : "Details";
  if (first === "cases")
    return `Case ${Number(second) + 1} ${third === "when" ? "condition" : "output"}`;
  if (first === "default") return "Otherwise output";
  if (first === "branches") return `Branch ${String(second)} output`;
  return (
    kindFields[kind ?? ""]?.[String(first)] ?? stepFields[String(first)] ?? ""
  );
}

/** "Step check · Input", or "Workflow settings · Input schema". */
export function placeOf(
  location: DiagnosticLocation,
  kind?: string,
  code?: string,
): string {
  const about = location.field.length ? undefined : findingFields[code ?? ""];
  const field = fieldName(
    about ? [about(kind ?? "")] : location.field,
    location.stepId === WORKFLOW ? undefined : kind,
  );
  const owner =
    location.stepId === WORKFLOW
      ? "Workflow settings"
      : `Step ${location.stepId}`;
  return field ? `${owner} · ${field}` : owner;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const segmentsOf = (pointer: string) =>
  pointer
    .split("/")
    .slice(1)
    .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));

/** A copy of `target` with `value` written at `pointer`; null when the parent is missing. */
export function withPointer(
  target: unknown,
  pointer: string,
  value: unknown,
): unknown {
  const segments = segmentsOf(pointer);
  if (!segments.length) return structuredClone(value);
  const copy = structuredClone(target);
  let parent: unknown = copy;
  for (const segment of segments.slice(0, -1)) {
    parent = Array.isArray(parent)
      ? parent[Number(segment)]
      : isRecord(parent)
        ? parent[segment]
        : undefined;
    if (!parent || typeof parent !== "object") return null;
  }
  const last = segments.at(-1)!;
  if (Array.isArray(parent)) {
    const index = last === "-" ? parent.length : Number(last);
    if (!Number.isInteger(index) || index < 0 || index > parent.length)
      return null;
    parent[index] = structuredClone(value);
  } else (parent as Record<string, unknown>)[last] = structuredClone(value);
  return copy;
}

/** The node at a JSON pointer of the definition, or undefined. */
const nodeAt = (definition: unknown, pointer: string): unknown =>
  segmentsOf(pointer).reduce<unknown>(
    (node, segment) =>
      Array.isArray(node)
        ? node[Number(segment)]
        : isRecord(node)
          ? node[segment]
          : undefined,
    definition,
  );

/** The edited step or workflow a compiler suggestion stands for. */
export function suggestedChange(
  edit: unknown,
  definition: unknown,
): SuggestedChange | null {
  if (!isRecord(edit) || typeof edit["path"] !== "string" || !("value" in edit))
    return null;
  const path = edit["path"];
  const where = locateDiagnostic(path, definition);
  if (!where.exact) return null;
  if (where.stepId === WORKFLOW) {
    const value = withPointer(definition, path, edit["value"]);
    return value ? { stepId: WORKFLOW, value } : null;
  }
  const step = nodeAt(definition, where.stepPointer);
  // A suggestion may change the step's data, never its identity or kind.
  if (["/id", "/kind"].includes(where.fieldPath) || !isRecord(step))
    return null;
  const value = withPointer(step, where.fieldPath, edit["value"]);
  return value ? { stepId: where.stepId, value } : null;
}

/** What Problems reads from the editor for an agent's review findings. */
export type ProblemsEditor = ToolReadsEditor &
  CallSourcesHost & {
    /** The findings shown come from Validate against the project's catalog. */
    readonly diagnosticsFromCatalog: boolean;
    /** Whether step details show an agent's Reviewers option, empty. */
    agentReviewersAdded?: (stepId: string) => boolean;
  };
/** What Problems knows of an agent's tools, for the compiler's review findings. */
export interface ReviewOptions {
  /** What Studio knows of a tool's action or workflow; absent, only what the definition says. */
  toolRead?: (kind: "action" | "workflow", uses: string) => ToolRead;
  /** The findings come from Validate against the project's catalog, where the platform read each action. */
  catalogChecked?: boolean;
  /** Whether step details show an agent's Reviewers option, empty. */
  reviewersAdded?: (stepId: string) => boolean;
}
const DROP = "drop";
const REVIEW_CODES = new Set([
  "WV-COMP-AGENT_REVIEW",
  "WV-COMP-AGENT_UNREVIEWED_EFFECT",
]);
/** The index of the agent's tool a finding is at (`/tools/2/approval`), or undefined. */
const toolIndex = (location: DiagnosticLocation): number | undefined => {
  const match = /^\/tools\/(\d+)(?:\/|$)/.exec(location.fieldPath);
  return match ? Number(match[1]) : undefined;
};
/** The `name@version` of the tool's action or workflow a finding is at. */
function missingUses(
  step: unknown,
  location: DiagnosticLocation | null,
): string {
  const tools = isRecord(step) ? step["tools"] : undefined;
  const tool =
    location && Array.isArray(tools) ? tools[toolIndex(location) ?? -1] : null;
  const target = isRecord(tool) ? toolTarget(tool) : null;
  return target === "action" || target === "workflow"
    ? String(tool![target])
    : "This tool's version";
}
/**
 * Which cause of a review finding the tool shows, or DROP. The check after
 * each edit has no catalog, so it fails closed for every action tool: for an
 * action, a finding waits while Studio reads it and goes when it reads data,
 * as the platform's compile never raises it then. A workflow's findings and
 * Validate's against the catalog always show, Validate's worded by the same
 * causes as the after-edit check's.
 */
function reviewCause(
  diagnostic: DiagnosticInput,
  step: unknown,
  location: DiagnosticLocation | null,
  options: ReviewOptions,
): string | null {
  if (!REVIEW_CODES.has(String(diagnostic.code)) || !location) return null;
  const index = toolIndex(location);
  const tools = isRecord(step) ? step["tools"] : undefined;
  const tool =
    typeof index === "number" && Array.isArray(tools) ? tools[index] : null;
  if (!isRecord(tool)) return null;
  const read = toolReader({
    actionContract: () => null,
    workflowContract: () => null,
    ...(options.toolRead ? { toolRead: options.toolRead } : {}),
  })(tool);
  const basis = reviewBasis(tool, read);
  const catalog = !!options.catalogChecked;
  if (
    toolTarget(tool) === "action" &&
    (basis === "reads" || basis === "reading")
  )
    return catalog ? null : DROP;
  if (basis === "missing") return "missing";
  if (read.state === "unfound") return "unfound";
  if (basis === "unreadable")
    return read.state === "failed" &&
      (read.cause === "unavailable" || read.cause === "no-definition")
      ? "unreadable"
      : "unreadable-final";
  if (
    !catalog &&
    diagnostic.code === "WV-COMP-AGENT_REVIEW" &&
    options.reviewersAdded?.(location.stepId)
  )
    return "added";
  return basis === "workflow" || basis === "unknown" ? basis : null;
}

/**
 * Diagnostic rows: errors and warnings as rows, notes summarized after them.
 * With step details, a problem of the Platform event trigger reads as the
 * trigger says it and opens the trigger.
 */
export function diagnosticRows(
  diagnostics: readonly DiagnosticInput[],
  definition: unknown,
  stepDetails = false,
  options: ReviewOptions = {},
): { problems: Row[]; notes: Row[] } {
  const problems: Row[] = [],
    notes: Row[] = [];
  for (const found of diagnostics) {
    let diagnostic = found;
    let location =
      typeof found.path === "string"
        ? locateDiagnostic(found.path, definition)
        : null;
    // The schema's finding on an agent step without Who answers moves there.
    const moved = location
      ? unansweredPointer(
          found,
          nodeAt(definition, location.stepPointer),
          location.stepPointer,
        )
      : null;
    if (moved) {
      diagnostic = { ...found, path: moved };
      location = locateDiagnostic(moved, definition);
    }
    // A field's name can depend on its step's kind ("Table version").
    const step =
      location && location.stepId !== WORKFLOW
        ? nodeAt(definition, location.stepPointer)
        : undefined;
    const kind =
      isRecord(step) && typeof step["kind"] === "string"
        ? step["kind"]
        : undefined;
    // An agent's review finding follows what Studio read of the tool's action.
    const cause = reviewCause(diagnostic, step, location, options);
    if (cause === DROP) continue;
    const described = describeDiagnostic(
      diagnostic,
      (key) => fieldName([key], kind),
      cause,
    );
    // A version the project doesn't have, or one Studio couldn't find, is
    // named, as the tool's row names it.
    const view =
      cause === "missing"
        ? {
            ...described,
            text: `${missingUses(step, location)} isn't in this project.`,
          }
        : cause === "unfound"
          ? {
              ...described,
              text: `Studio couldn't find ${missingUses(step, location)} in this project.`,
            }
          : described;
    const change = suggestedChange(diagnostic.suggestedEdit, definition);
    const fix = transactionFix(
      view.code,
      change,
      location && {
        stepId: location.stepId,
        at: [...location.field, ...location.dataPath],
        workflow: definition as Workflow,
      },
    );
    const event = stepDetails ? eventProblem(diagnostic, definition) : null;
    const row: Row = {
      finding: found,
      view: event?.text
        ? { ...view, text: event.text, hint: event.hint }
        : view,
      location:
        location && event ? { ...location, event: event.part } : location,
      where: event
        ? eventPlace(event.part)
        : location
          ? placeOf(location, kind, view.code)
          : "",
      change: fix === undefined ? change : null,
      fix: fix ?? null,
    };
    (view.severity === "info" ? notes : problems).push(row);
  }
  return { problems, notes };
}

/** What Problems reads of the editor for an agent's review findings. */
export function reviewOptionsOf(editor: ProblemsEditor): ReviewOptions {
  return {
    toolRead: editorToolRead(editor),
    catalogChecked: editor.diagnosticsFromCatalog,
    reviewersAdded: (step) => editor.agentReviewersAdded?.(step) ?? false,
  };
}

/** A check result: its findings and what the compiler counted. */
interface CheckResult {
  diagnostics: readonly DiagnosticInput[];
  errorCount: number;
  validationOk: boolean;
}
/**
 * `result` as Problems lists it in `rows`: a finding Problems drops (an
 * agent's review of an action that only reads data) is neither listed nor
 * counted, so the strip's count says what Problems lists.
 */
export function listedResult<R extends CheckResult>(
  result: R,
  rows: readonly Row[],
): R {
  const listed = new Set(rows.map((row) => row.finding));
  const kept = result.diagnostics.filter((d) => listed.has(d));
  if (kept.length === result.diagnostics.length) return result;
  const isError = (d: DiagnosticInput) =>
    d.severity !== "warning" && d.severity !== "info";
  const dropped = result.diagnostics.filter(
    (d) => !listed.has(d) && isError(d),
  ).length;
  const errorCount = Math.max(0, result.errorCount - dropped);
  return {
    ...result,
    diagnostics: kept,
    errorCount,
    // Only the dropped findings made the check fail.
    validationOk:
      result.validationOk ||
      (dropped > 0 && errorCount === 0 && !kept.some(isError)),
  };
}

const severityLabels = { error: "Error", warning: "Warning", info: "Note" };

/**
 * Clickable diagnostic rows. Inputs: the diagnostics to show and the workflow
 * definition their pointers refer to. Outputs: `locate` (open that step or the
 * workflow settings and focus the field) and `apply` (a suggested edit).
 */
@Component({
  selector: "weave-diagnostics-list",
  standalone: true,
  imports: [Icon],
  styles: `
    /* A fix sits at the row's right end, across its lines. */
    .diagnostic-row.has-fix {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      column-gap: var(--space-4);
      align-items: start;
    }
    .diagnostic-row.has-fix > * {
      grid-column: 1;
    }
    .diagnostic-row.has-fix > .diagnostic-fix {
      grid-column: 2;
      grid-row: 1 / span 4;
      min-height: 32px;
      padding: 0 var(--space-3);
      white-space: nowrap;
    }
    @media (max-width: 767px), (pointer: coarse) {
      .diagnostic-row.has-fix > .diagnostic-fix {
        min-height: 44px;
      }
    }
    @media (max-width: 479px) {
      .diagnostic-row.has-fix {
        grid-template-columns: minmax(0, 1fr);
      }
      .diagnostic-row.has-fix > .diagnostic-fix {
        grid-column: 1;
        grid-row: auto;
        justify-self: start;
        margin: var(--space-1) 0 var(--space-1) 24px;
      }
    }
  `,
  template: `
    @if (rows().problems.length) {
      <ul class="diagnostic-rows" aria-label="Problems found">
        @for (row of rows().problems; track $index) {
          <li
            class="diagnostic-row"
            [class.has-fix]="!!row.fix"
            [attr.data-severity]="row.view.severity"
          >
            <p class="diagnostic-target">
              <weave-icon
                class="diagnostic-icon"
                [name]="
                  row.view.severity === 'warning' ? 'warning' : 'failCircle'
                "
                [size]="16"
              />
              <span class="diagnostic-severity">{{
                severity(row.view.severity)
              }}</span>
              <span class="diagnostic-text">{{ row.view.text }}</span>
              @if (row.location) {
                <button
                  type="button"
                  class="text-link diagnostic-where"
                  (click)="locate.emit(row.location)"
                >
                  {{ row.where }}
                </button>
              }
            </p>
            @if (row.view.hint) {
              <p class="diagnostic-hint">{{ row.view.hint }}</p>
            }
            @if (row.fix; as fix) {
              <button
                type="button"
                class="diagnostic-fix"
                [attr.aria-label]="fix.name"
                [disabled]="readonly() && changes(fix)"
                (click)="fixed.emit({ fix, location: row.location! })"
              >
                {{ fix.label }}
              </button>
            }
            @if (row.change) {
              <p class="diagnostic-detail">
                <button
                  type="button"
                  class="text-link"
                  [disabled]="readonly()"
                  (click)="apply.emit(row.change)"
                >
                  Apply suggested edit
                </button>
              </p>
            }
            @if (
              row.view.code ||
              (row.view.technical && row.view.technical !== row.view.text)
            ) {
              <details class="diagnostic-details">
                <summary>Details</summary>
                @if (
                  row.view.technical && row.view.technical !== row.view.text
                ) {
                  <p class="diagnostic-technical">{{ row.view.technical }}</p>
                }
                @if (row.view.code) {
                  <small class="support-code"
                    >Support code: {{ row.view.code }}</small
                  >
                }
              </details>
            }
          </li>
        }
      </ul>
    }
    @if (rows().notes.length) {
      <details class="diagnostic-notes">
        <summary>
          {{ rows().notes.length }}
          {{ rows().notes.length === 1 ? "note" : "notes" }}
        </summary>
        <ul>
          @for (row of rows().notes; track $index) {
            <li>
              {{ row.view.text }}
              @if (row.where) {
                <span class="diagnostic-where">{{ row.where }}</span>
              }
            </li>
          }
        </ul>
      </details>
    }
  `,
})
export class DiagnosticsList {
  diagnostics = input<readonly DiagnosticInput[]>([]);
  /** The workflow definition the diagnostic pointers refer to. */
  definition = input<unknown>(null);
  readonly = input(false);
  /** Whether step details can open what a problem is of. */
  stepDetails = input(false);
  /** The editor, whose reads of agents' tool actions word their review findings. */
  editor = input<ProblemsEditor | null>(null);
  locate = output<DiagnosticLocation>();
  apply = output<SuggestedChange>();
  /** A transaction finding's fix was chosen. */
  fixed = output<ChosenFix>();
  /** A fix that changes the workflow; the others only open a place. */
  changes({ kind }: TransactionFix): boolean {
    return ["suggestion", "move", "clearUndo", "waitForCall"].includes(kind);
  }
  rows = computed(() =>
    diagnosticRows(
      this.diagnostics(),
      this.definition(),
      this.stepDetails(),
      this.reviewOptions(),
    ),
  );
  private reviewOptions(): ReviewOptions {
    const editor = this.editor();
    return editor ? reviewOptionsOf(editor) : {};
  }
  severity(value: keyof typeof severityLabels) {
    return severityLabels[value];
  }
}
