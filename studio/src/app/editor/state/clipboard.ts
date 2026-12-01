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
// Copy and paste of steps as YAML. Copy writes the selected run of steps
// with the connection slots and AI profiles they use, their pinned outputs
// (never ones recorded from a run or a test call) and the recipes of the
// actions the workflow owns for them. Paste reads that document, a list of
// steps, one step or a whole workflow; it renumbers taken IDs, follows
// references between the pasted steps, makes the pasted steps' own actions
// the new workflow's own, and finds the references the new place can't
// read. Pure: the shell applies the plan.
//
// The clipboard is untrusted text: reading it refuses more than 1 MiB, YAML
// aliases, keys that reach an object's prototype, values nested deeper than
// the canvas reads and any field the workflow language or an action recipe
// doesn't have. Copying writes only the fields a recipe has, so nothing a
// hand-edited canvas file carries beyond them reaches the clipboard.
import { parseDocument, stringify } from "yaml";
import { canonicalJson, escapeSegment } from "../../forms/core/json";
import { visibleSteps } from "../../forms/core/scope";
import {
  kinds,
  rewriteStepRefs,
  sequencesOf,
  stepIdPattern,
  stepIdPrefix,
  type Kind,
  type Step,
  type Workflow,
} from "../../model";
import type { Insertion } from "../canvas/layout-ltr";
import { ERROR_PATH, blocksOf } from "../step-blocks";
import {
  nameOfUses,
  ownedName,
  ownedUses,
  type OwnedRecipe,
} from "../ndv/owned/owned-actions";
import { ownedActionsOf, unpublished } from "../ndv/owned/owned-store";
import { enclosingTransaction } from "../transactions/group";
import { insideTransactionRefusal } from "../transactions/points";
import { emptyCanvas, type CanvasSidecar } from "./canvas-sidecar";
import { isAiStep } from "../agents/ai-steps";
import { usesSlot } from "../agents/agent-slots";
import { instanceStep } from "./instance-keys";
// Run data as test data reads it: from a run or a test call, or naming a run.
import { runDerived } from "./test-data-ops";
import type { ErrorEntry, PinEntry } from "./test-data";

export const CLIPBOARD_HEADER = "# Firefly Weave steps. Paste into Studio.";
export const CLIPBOARD_WEB_FORMAT = "web application/x-weave-steps";
export const CLIPBOARD_MAX_BYTES = 1_048_576;
export const NOT_STEPS = "The clipboard doesn't hold Weave steps.";

export interface ClipboardDocument {
  weaveClipboard: 1;
  steps: Step[];
  connections: Record<string, unknown>;
  llmProfiles: Record<string, unknown>;
  pins: Record<string, PinEntry>;
  /** What the actions the steps' workflow owned for them do, by `uses`; only when there are some. */
  actions?: Record<string, OwnedRecipe>;
  /** Failures simulated by hand on the steps, by instance key; only when there are some. */
  errors?: Record<string, ErrorEntry>;
}
export interface Copied {
  document: ClipboardDocument;
  /** For text/plain: the document as YAML under a comment. */
  yaml: string;
  /** For the web custom format. */
  json: string;
}
export interface ClipboardContent {
  steps: Step[];
  connections: Record<string, unknown>;
  llmProfiles: Record<string, unknown>;
  pins: Record<string, unknown>;
  actions: Record<string, unknown>;
  /** Simulated failures, by instance key (none from an older clipboard). */
  errors?: Record<string, unknown>;
}
export type ClipboardReading =
  | { ok: true; content: ClipboardContent }
  | { ok: false; reason: string };
/** A reference a pasted step holds that its new place can't read. */
export interface Unreadable {
  stepId: string;
  ref: string;
  /** Where the reference sits in the step. */
  path: (string | number)[];
  /** The same place as a pointer, for the scope rules. */
  fieldPath: string;
  /** The step it reads. */
  target: string;
  /** "later": the step runs later or on another path; "missing": it isn't in the workflow. */
  reason: "later" | "missing";
}
/** The workflow a paste lands in, beyond its definition. */
export interface PasteTarget {
  canvas: CanvasSidecar;
  /** Action names other documents already use (published or shared). */
  reserved: ReadonlySet<string>;
}
/** An action the paste makes the workflow's own. */
export interface OwnedAdd {
  uses: string;
  recipe: OwnedRecipe;
}
export interface PastePlan {
  at: Insertion;
  steps: Step[];
  /** The pasted steps' IDs after renumbering, in order. */
  ids: string[];
  /** Old ID to new ID, for steps whose ID was taken. */
  renamed: Record<string, string>;
  /** Connection slots and AI profiles to declare, by name. */
  addConnections: Record<string, unknown>;
  addProfiles: Record<string, unknown>;
  renamedSlots: Record<string, string>;
  renamedProfiles: Record<string, string>;
  pins: Record<string, unknown>;
  /** Simulated failures under the pasted steps' new IDs. */
  errors: Record<string, unknown>;
  ownedAdds: OwnedAdd[];
  unreadable: Unreadable[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const holder = (steps: Step[]): Workflow => ({
  apiVersion: "",
  kind: "Workflow",
  metadata: { name: "", version: "" },
  spec: { steps },
});
/** The most a sentence repeats of what it refuses. */
const ECHO_MAX = 60;
/** Text-direction and other invisible format controls, which could reorder a sentence. */
const FORMAT_CONTROLS =
  /[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
/**
 * Clipboard text as a sentence shows it: without format controls, and cut
 * to 60 characters with an ellipsis, since the clipboard can hold anything.
 */
export function shown(value: unknown): string {
  const text = String(value).replace(FORMAT_CONTROLS, "");
  const characters = [...text];
  return characters.length > ECHO_MAX
    ? `${characters.slice(0, ECHO_MAX - 1).join("")}…`
    : text;
}
const PATHLESS = (id: unknown) =>
  `The pasted step ${shown(id)} has a path without a list of steps.`;
const UNKNOWN_FIELD = (id: unknown, key: string) =>
  `The pasted step ${shown(id)} has a field Studio doesn't know: ${shown(key)}.`;
const UNREADABLE_ACTION = (uses: string) =>
  `The pasted steps bring an action Studio can't read: ${shown(uses)}.`;
const UNKNOWN_KIND = (kind: string) =>
  `This paste has a step kind Studio doesn't know: ${shown(kind)}.`;
/** The most steps one paste brings, nested ones counted. */
export const PASTE_MAX_STEPS = 500;
/** The longest step, slot or profile name Studio keeps, as elsewhere in Studio. */
export const NAME_MAX = 128;
/** What a step's failure does, and the error path that handles it, on the kinds that can fail. */
const ON_ERROR = ["onError", ERROR_PATH] as const;
/** The steps of a step's undo, each with an action or a workflow of its own. */
const UNDO_STEPS = ["confirm", "cancel", "compensate"] as const;
/** How a step in a transaction is undone. */
const UNDO = [...UNDO_STEPS, "irreversible", "holdSeconds"] as const;
/**
 * The fields each step kind has in the workflow language, which refuses any
 * other; loops and workflow calls too, for platforms whose language has them.
 */
const STEP_FIELDS: Record<string, ReadonlySet<string>> = {
  action: new Set([
    "id",
    "kind",
    "uses",
    "with",
    "connection",
    ...UNDO,
    ...ON_ERROR,
  ]),
  decisionTable: new Set(["id", "kind", "uses", "with", ...ON_ERROR]),
  llm: new Set([
    "id",
    "kind",
    "uses",
    "profile",
    "prompt",
    "context",
    "connection",
    ...ON_ERROR,
  ]),
  transform: new Set(["id", "kind", "value", ...ON_ERROR]),
  switch: new Set(["id", "kind", "cases", "default"]),
  parallel: new Set(["id", "kind", "branches", "concurrency"]),
  wait: new Set(["id", "kind", "durationSeconds"]),
  signal: new Set([
    "id",
    "kind",
    "name",
    "timeoutSeconds",
    "payloadSchema",
    ...ON_ERROR,
  ]),
  humanTask: new Set([
    "id",
    "kind",
    "assignment",
    "title",
    "context",
    "formSchema",
    "decisions",
    "dueSeconds",
    "expirySeconds",
    ...ON_ERROR,
  ]),
  fail: new Set(["id", "kind", "code", "message"]),
  agent: new Set([
    "id",
    "kind",
    "uses",
    "profile",
    "connection",
    "instructions",
    "prompt",
    "context",
    "tools",
    "memory",
    "limits",
    "review",
    ...ON_ERROR,
  ]),
  forEach: new Set([
    "id",
    "kind",
    "items",
    "concurrency",
    "maxItems",
    "collect",
    "body",
  ]),
  callWorkflow: new Set([
    "id",
    "kind",
    "uses",
    "with",
    "mode",
    "onFailure",
    "businessKey",
    ...UNDO,
    ...ON_ERROR,
  ]),
  transaction: new Set([
    "id",
    "kind",
    "businessKey",
    "policy",
    "steps",
    "output",
    ...ON_ERROR,
  ]),
};
const PATH_FIELDS = new Set(["steps", "output"]);
const CASE_FIELDS = new Set(["steps", "output", "when"]);
const DOCUMENT_FIELDS = new Set([
  "weaveClipboard",
  "steps",
  "connections",
  "llmProfiles",
  "pins",
  "actions",
  "errors",
]);
const SLOT_FIELDS = new Set(["connector", "required"]);
/** Keys that would reach an object's prototype if code ever assigned them. */
const PROTOTYPE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
/** Deeper than this, a pasted value is refused: the canvas and the forms read far less. */
const MAX_DEPTH = 64;
const HTTP_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
const RECIPE_FIELDS = {
  http: new Set([
    "kind",
    "method",
    "pathTemplate",
    "responseSample",
    "statuses",
    "description",
    "timeoutSeconds",
    "retry",
    "version",
    "published",
  ]),
  connector: new Set([
    "kind",
    "connector",
    "action",
    "timeoutSeconds",
    "retry",
    "description",
    "version",
    "published",
  ]),
} as const;
const RETRY_FIELDS = [
  "maxAttempts",
  "initialDelaySeconds",
  "maxDelaySeconds",
] as const;
const CONNECTOR_REF = /^[a-z0-9][a-z0-9-]{0,127}@\d+\.\d+\.\d+$/;
const ACTION_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const USES = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}@\d+\.\d+\.\d+$/;
/** The language's names (ResourceName), within Studio's 128 characters. */
const resourceName = (name: string) =>
  name.length <= NAME_MAX && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name);
const SEMVER =
  "(?:0|[1-9][0-9]*)\\.(?:0|[1-9][0-9]*)\\.(?:0|[1-9][0-9]*)" +
  "(?:-(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(?:\\.(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*)?" +
  "(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?";
/** A connector reference as the language reads it (VersionedReference). */
const VERSIONED = new RegExp(
  `^[A-Za-z0-9][A-Za-z0-9_.-]{0,${NAME_MAX - 1}}@${SEMVER}$`,
);

/**
 * True when a parsed value is safe to keep: no key reaches a prototype and
 * nothing nests deeper than MAX_DEPTH. Walks with its own stack, so a deep
 * value can't overflow the call stack.
 */
function safeShape(value: unknown): boolean {
  const stack: [unknown, number][] = [[value, 0]];
  while (stack.length) {
    const [current, depth] = stack.pop()!;
    if (!current || typeof current !== "object") continue;
    if (depth > MAX_DEPTH) return false;
    if (Array.isArray(current)) {
      for (const item of current) stack.push([item, depth + 1]);
      continue;
    }
    for (const key of Object.keys(current)) {
      if (PROTOTYPE_KEYS.has(key)) return false;
      stack.push([(current as Record<string, unknown>)[key], depth + 1]);
    }
    if (Object.getPrototypeOf(current) !== Object.prototype) return false;
  }
  return true;
}
const unknownKey = (
  value: Record<string, unknown>,
  known: ReadonlySet<string>,
) => Object.keys(value).find((key) => !known.has(key)) ?? null;
const positiveInteger = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/** A step and every step inside its paths and branches. */
export function stepTree(step: Step): Step[] {
  return [...sequencesOf(holder([step])).values()].flat();
}

/** The step an instance key belongs to: `send[2]` and `support#2.1` belong to send and support. */
export { instanceStep } from "./instance-keys";

/** A step, the steps of its undo and an agent's tools: everything that may name a connection slot. */
const slotHolders = (step: Step): Record<string, unknown>[] => [
  step,
  ...UNDO_STEPS.map((name) => step[name]).filter(isRecord),
  ...((step.kind as string) === "agent" && Array.isArray(step["tools"])
    ? step["tools"].filter(isRecord)
    : []),
];

export function copySteps(
  workflow: Workflow,
  ids: readonly string[],
  pins: Readonly<Record<string, PinEntry>> = {},
  owned: Readonly<Record<string, OwnedRecipe>> = {},
  errors: Readonly<Record<string, ErrorEntry>> = {},
): Copied {
  const sequences = [...sequencesOf(workflow).values()];
  const steps = ids.flatMap((id) => {
    for (const list of sequences) {
      const step = list.find((item) => item.id === id);
      if (step) return [structuredClone(step)];
    }
    return [];
  });
  const tree = steps.flatMap(stepTree);
  const slots = isRecord(workflow.spec["connections"])
    ? workflow.spec["connections"]
    : {};
  const profiles = isRecord(workflow.spec["llmProfiles"])
    ? workflow.spec["llmProfiles"]
    : {};
  const connections: [string, unknown][] = [];
  const llmProfiles: [string, unknown][] = [];
  const actions: [string, OwnedRecipe][] = [];
  for (const step of tree) {
    for (const { connection: slot } of slotHolders(step))
      if (typeof slot === "string" && Object.hasOwn(slots, slot))
        connections.push([slot, structuredClone(slots[slot])]);
    const profile = step["profile"];
    if (
      isAiStep(step) &&
      typeof profile === "string" &&
      Object.hasOwn(profiles, profile)
    )
      llmProfiles.push([profile, structuredClone(profiles[profile])]);
    const uses = step["uses"];
    const recipe =
      step.kind === "action" &&
      typeof uses === "string" &&
      Object.hasOwn(owned, uses)
        ? recipeOf(recipeFields(owned[uses]))
        : null;
    if (recipe) actions.push([uses as string, unpublished(recipe)]);
  }
  const inTree = new Set(tree.map((step) => step.id));
  // Recorded from a run, test data never leaves on the clipboard.
  const carried = <T>(entries: Readonly<Record<string, T>>) =>
    Object.entries(entries)
      .filter(
        ([key, entry]) => inTree.has(instanceStep(key)) && !runDerived(entry),
      )
      .map(([key, entry]): [string, T] => [key, structuredClone(entry)]);
  const failures = carried(errors);
  const document: ClipboardDocument = {
    weaveClipboard: 1,
    steps,
    connections: Object.fromEntries(connections),
    llmProfiles: Object.fromEntries(llmProfiles),
    pins: Object.fromEntries(carried(pins)),
    ...(actions.length ? { actions: Object.fromEntries(actions) } : {}),
    ...(failures.length ? { errors: Object.fromEntries(failures) } : {}),
  };
  return {
    document,
    yaml: `${CLIPBOARD_HEADER}\n${stringify(document)}`,
    json: JSON.stringify(document),
  };
}

function checkStep(
  step: unknown,
  known: ReadonlySet<string>,
  depth: number,
): string | null {
  if (
    !isRecord(step) ||
    typeof step["id"] !== "string" ||
    typeof step["kind"] !== "string"
  )
    return NOT_STEPS;
  if (!known.has(step["kind"])) return UNKNOWN_KIND(step["kind"]);
  const fields = STEP_FIELDS[step["kind"]];
  if (!fields) return UNKNOWN_KIND(step["kind"]);
  const unknown = unknownKey(step, fields);
  if (unknown) return UNKNOWN_FIELD(step["id"], unknown);
  if (depth > 40)
    return "The pasted steps nest too deeply for the canvas. Paste them in Source.";
  if (
    (step["kind"] === "switch" &&
      (!Array.isArray(step["cases"]) || !isRecord(step["default"]))) ||
    (step["kind"] === "parallel" && !isRecord(step["branches"])) ||
    (step["kind"] === "forEach" && !isRecord(step["body"]))
  )
    return PATHLESS(step["id"]);
  for (const block of blocksOf(step as Step)) {
    const lane: unknown = block.branch;
    if (!isRecord(lane) || !Array.isArray(lane["steps"]))
      return PATHLESS(step["id"]);
    // A transaction is its own block: its fields are the step's.
    const field = unknownKey(
      lane,
      !block.path.length
        ? fields
        : block.kind === "case"
          ? CASE_FIELDS
          : PATH_FIELDS,
    );
    if (field) return UNKNOWN_FIELD(step["id"], field);
    for (const inner of lane["steps"]) {
      const problem = checkStep(inner, known, depth + 1);
      if (problem) return problem;
    }
  }
  return null;
}

/**
 * The step kinds a workflow in Studio holds, as the model reads them: loops
 * too, which the model reads before Add step offers them, and transactions.
 */
const HELD_KINDS: ReadonlySet<string> = new Set([
  ...kinds,
  "forEach",
  "transaction",
  "agent",
]);

/** Text from the clipboard as steps, or why it isn't. */
export function readClipboard(
  text: string,
  known: ReadonlySet<string> = HELD_KINDS,
): ClipboardReading {
  if (new TextEncoder().encode(text).length > CLIPBOARD_MAX_BYTES)
    return {
      ok: false,
      reason: "The clipboard holds more than 1 MiB. Copy fewer steps.",
    };
  let value: unknown;
  try {
    const document = parseDocument(text, {
      uniqueKeys: true,
      maxAliasCount: 0,
    } as never);
    if (document.errors.length) return { ok: false, reason: NOT_STEPS };
    value = document.toJS({ maxAliasCount: 0 });
    if (!safeShape(value)) return { ok: false, reason: NOT_STEPS };
  } catch (error) {
    return {
      ok: false,
      reason: /alias/i.test(String(error))
        ? "Studio doesn't paste YAML aliases (*name). Copy the steps without them."
        : NOT_STEPS,
    };
  }
  let found: {
    steps: unknown[];
    connections?: unknown;
    llmProfiles?: unknown;
    pins?: unknown;
    actions?: unknown;
    errors?: unknown;
  } | null = null;
  if (
    isRecord(value) &&
    value["weaveClipboard"] === 1 &&
    Array.isArray(value["steps"])
  ) {
    const field = unknownKey(value, DOCUMENT_FIELDS);
    if (field)
      return {
        ok: false,
        reason: `This paste has a field Studio doesn't know: ${shown(field)}.`,
      };
    found = {
      steps: value["steps"],
      connections: value["connections"],
      llmProfiles: value["llmProfiles"],
      pins: value["pins"],
      actions: value["actions"],
      errors: value["errors"],
    };
  } else if (Array.isArray(value)) found = { steps: value };
  else if (
    isRecord(value) &&
    value["kind"] === "Workflow" &&
    isRecord(value["spec"]) &&
    Array.isArray(value["spec"]["steps"])
  )
    found = {
      steps: value["spec"]["steps"],
      connections: value["spec"]["connections"],
      llmProfiles: value["spec"]["llmProfiles"],
    };
  else if (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    typeof value["kind"] === "string"
  )
    found = { steps: [value] };
  if (!found) return { ok: false, reason: NOT_STEPS };
  if (!found.steps.length)
    return { ok: false, reason: "The clipboard holds no steps." };
  for (const step of found.steps) {
    const problem = checkStep(step, known, 0);
    if (problem) return { ok: false, reason: problem };
  }
  if ((found.steps as Step[]).flatMap(stepTree).length > PASTE_MAX_STEPS)
    return {
      ok: false,
      reason: `Studio pastes at most ${PASTE_MAX_STEPS} steps at a time. Copy fewer steps.`,
    };
  if (found.connections !== undefined && !isRecord(found.connections))
    return { ok: false, reason: NOT_STEPS };
  for (const [name, slot] of Object.entries(found.connections ?? {}))
    if (
      !resourceName(name) ||
      !isRecord(slot) ||
      unknownKey(slot, SLOT_FIELDS) ||
      typeof slot["connector"] !== "string" ||
      !VERSIONED.test(slot["connector"]) ||
      (slot["required"] !== undefined && typeof slot["required"] !== "boolean")
    )
      return {
        ok: false,
        reason: `This paste has a connection slot Studio can't read: ${shown(name)}.`,
      };
  if (found.llmProfiles !== undefined && !isRecord(found.llmProfiles))
    return { ok: false, reason: NOT_STEPS };
  for (const [name, profile] of Object.entries(found.llmProfiles ?? {}))
    if (!resourceName(name) || !isRecord(profile))
      return {
        ok: false,
        reason: `This paste has an AI profile Studio can't read: ${shown(name)}.`,
      };
  const actions: Record<string, OwnedRecipe> = {};
  if (found.actions !== undefined && !isRecord(found.actions))
    return { ok: false, reason: NOT_STEPS };
  for (const [uses, value] of Object.entries(found.actions ?? {})) {
    const recipe = USES.test(uses) ? recipeOf(value) : null;
    if (!recipe) return { ok: false, reason: UNREADABLE_ACTION(uses) };
    actions[uses] = recipe;
  }
  return {
    ok: true,
    content: {
      steps: found.steps as Step[],
      connections: isRecord(found.connections) ? found.connections : {},
      llmProfiles: isRecord(found.llmProfiles) ? found.llmProfiles : {},
      pins: isRecord(found.pins) ? found.pins : {},
      actions,
      errors: isRecord(found.errors) ? found.errors : {},
    },
  };
}

/** Every `{ref}` a step holds outside the steps of its blocks (paths, a loop's body, an error path), with where it sits. */
function refSites(
  step: Step,
): { ref: string; path: (string | number)[]; fieldPath: string }[] {
  const sites: { ref: string; path: (string | number)[]; fieldPath: string }[] =
    [];
  const lists = blocksOf(step).map((block) => [...block.path, "steps"]);
  const nested = (path: readonly (string | number)[]) =>
    lists.some(
      (list) =>
        list.length === path.length &&
        list.every((segment, i) => String(segment) === String(path[i])),
    );
  const walk = (value: unknown, path: (string | number)[]) => {
    if (nested(path)) return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, [...path, index]));
      return;
    }
    if (!isRecord(value)) return;
    const keys = Object.keys(value);
    const ref = value["ref"];
    if (keys.length === 1 && typeof ref === "string") {
      sites.push({
        ref,
        path,
        fieldPath: `/${path.map((segment) => escapeSegment(String(segment))).join("/")}`,
      });
      return;
    }
    for (const key of keys)
      if (key !== "literal") walk(value[key], [...path, key]);
  };
  for (const [key, value] of Object.entries(step))
    if (key !== "id" && key !== "kind") walk(value, [key]);
  return sites;
}

/** Names the clipboard brings that the workflow lacks; a name another value holds becomes `<name>-2`. */
function brought(
  theirs: Record<string, unknown>,
  ours: Record<string, unknown>,
  same: (ours: unknown, theirs: unknown) => boolean = (a, b) =>
    canonicalJson(a) === canonicalJson(b),
): { add: Record<string, unknown>; rename: Record<string, string> } {
  const add: [string, unknown][] = [];
  const rename: [string, string][] = [];
  const names = new Set(Object.keys(ours));
  for (const [name, value] of Object.entries(theirs)) {
    if (!Object.hasOwn(ours, name)) {
      names.add(name);
      add.push([name, value]);
      continue;
    }
    if (same(ours[name], value)) continue;
    let i = 2;
    while (names.has(`${name}-${i}`) || Object.hasOwn(theirs, `${name}-${i}`))
      i++;
    const next = `${name}-${i}`;
    names.add(next);
    rename.push([name, next]);
    add.push([next, value]);
  }
  return { add: Object.fromEntries(add), rename: Object.fromEntries(rename) };
}

/**
 * A recipe from the clipboard or a canvas, with only the fields a recipe
 * has, when it has the shape Studio writes; else null.
 */
function recipeOf(value: unknown): OwnedRecipe | null {
  if (!isRecord(value)) return null;
  const kind = value["kind"];
  if (kind !== "http" && kind !== "connector") return null;
  if (unknownKey(value, RECIPE_FIELDS[kind])) return null;
  const optional = (key: string, check: (item: unknown) => boolean) =>
    value[key] === undefined || check(value[key]);
  const common =
    optional("timeoutSeconds", positiveInteger) &&
    optional(
      "description",
      (item) => typeof item === "string" && item.length <= 2048,
    ) &&
    optional(
      "retry",
      (item) =>
        isRecord(item) &&
        !unknownKey(item, new Set(RETRY_FIELDS)) &&
        RETRY_FIELDS.every((key) => positiveInteger(item[key])),
    ) &&
    optional(
      "version",
      (item) => typeof item === "string" && /^\d+\.\d+\.\d+$/.test(item),
    ) &&
    optional(
      "published",
      (item) =>
        isRecord(item) &&
        !unknownKey(item, new Set(["version", "input"])) &&
        typeof item["version"] === "string" &&
        typeof item["input"] === "string",
    );
  if (!common) return null;
  if (kind === "http") {
    const statuses = value["statuses"];
    if (
      typeof value["method"] !== "string" ||
      !HTTP_METHODS.has(value["method"]) ||
      typeof value["pathTemplate"] !== "string" ||
      value["pathTemplate"].length > 2048 ||
      !Array.isArray(statuses) ||
      statuses.length > 100 ||
      !statuses.every(
        (code) => Number.isInteger(code) && code >= 100 && code <= 599,
      ) ||
      !positiveInteger(value["timeoutSeconds"])
    )
      return null;
  } else if (
    typeof value["connector"] !== "string" ||
    !CONNECTOR_REF.test(value["connector"]) ||
    typeof value["action"] !== "string" ||
    !ACTION_NAME.test(value["action"])
  )
    return null;
  return structuredClone(value) as unknown as OwnedRecipe;
}
/** Only the fields a recipe has: what a canvas file carries beyond them stays off the clipboard. */
function recipeFields(value: unknown): unknown {
  if (
    !isRecord(value) ||
    (value["kind"] !== "http" && value["kind"] !== "connector")
  )
    return value;
  const known = RECIPE_FIELDS[value["kind"]];
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => known.has(key)),
  );
}
const sameOperation = (a: OwnedRecipe, b: OwnedRecipe) =>
  a.kind === "connector" &&
  b.kind === "connector" &&
  a.connector === b.connector &&
  a.action === b.action;

/** Pasted steps whose actions came with them call this workflow's own actions instead. */
function ownActions(
  workflow: Workflow,
  steps: readonly Step[],
  actions: Record<string, unknown>,
  target: PasteTarget,
): OwnedAdd[] {
  const owned = ownedActionsOf(target.canvas);
  const taken = new Set<string>([
    ...Object.keys(owned).map(nameOfUses),
    ...[...sequencesOf(workflow).values()]
      .flat()
      .map((step) => step["uses"])
      .filter((uses): uses is string => typeof uses === "string" && !!uses)
      .map(nameOfUses),
    ...target.reserved,
  ]);
  const adds: OwnedAdd[] = [];
  for (const step of steps.flatMap(stepTree)) {
    const uses = step["uses"];
    if (step.kind !== "action" || typeof uses !== "string") continue;
    const recipe = recipeOf(actions[uses]);
    if (!recipe) continue;
    if (recipe.kind === "connector") {
      const shared =
        Object.entries(owned).find(([, existing]) =>
          sameOperation(existing, recipe),
        )?.[0] ?? adds.find((add) => sameOperation(add.recipe, recipe))?.uses;
      if (shared) {
        step["uses"] = shared;
        continue;
      }
    }
    const name = nameOfUses(uses);
    const suffix =
      recipe.kind === "http"
        ? step.id
        : name.slice(name.indexOf(".") + 1) || step.id;
    const next = ownedName(workflow.metadata.name, suffix, taken);
    taken.add(next);
    const nextUses = ownedUses(next);
    adds.push({ uses: nextUses, recipe: unpublished(recipe) });
    step["uses"] = nextUses;
  }
  return adds;
}

export function planPaste(
  workflow: Workflow,
  content: ClipboardContent,
  at: Insertion,
  taken: ReadonlySet<string>,
  target: PasteTarget = { canvas: emptyCanvas(), reserved: new Set() },
): PastePlan | { reason: string } {
  const list = sequencesOf(workflow).get(at.owner);
  if (!list || at.index < 0 || at.index > list.length)
    return {
      reason:
        "That place in the workflow changed. Choose where to paste again.",
    };
  const refused =
    enclosingTransaction(workflow, at.owner) &&
    insideTransactionRefusal(content.steps);
  if (refused) return { reason: refused };
  // 1. IDs: a free one stays; a taken one takes the next free ID on its base.
  const pasted = structuredClone(content.steps);
  const used = new Set(taken);
  const kept = new Set<string>();
  const renamed = new Map<string, string>();
  // Where each base's numbering goes on: the next number never looks back.
  const counters = new Map<string, number>();
  const nextFree = (base: string) => {
    let i = counters.get(base) ?? 1;
    while (used.has(`${base}-${i}`)) i++;
    counters.set(base, i + 1);
    return `${base}-${i}`;
  };
  for (const step of pasted.flatMap(stepTree)) {
    const old = step.id;
    const valid = old.length <= NAME_MAX && stepIdPattern.test(old);
    if (valid && !used.has(old)) {
      used.add(old);
      kept.add(old);
      continue;
    }
    // Room for "-<number>" within the 128 characters.
    const base = valid
      ? (old.replace(/-\d+$/, "") || old).slice(0, NAME_MAX - 8)
      : (stepIdPrefix[step.kind as Kind] ?? "step");
    const next = nextFree(base);
    used.add(next);
    if (!renamed.has(old) && !kept.has(old)) renamed.set(old, next);
    step.id = next;
  }
  // 2. References between the pasted steps follow renamed ones.
  const steps = pasted.map((step) => rewriteStepRefs(step, renamed) as Step);
  // 3. The slots, AI profiles and owned actions the steps bring.
  const slots = isRecord(workflow.spec["connections"])
    ? workflow.spec["connections"]
    : {};
  const profiles = isRecord(workflow.spec["llmProfiles"])
    ? workflow.spec["llmProfiles"]
    : {};
  // A slot of the same connector is the same connection here, unless the
  // pasted steps need it required and ours is optional: the compiler refuses
  // that pairing (CONNECTION), so such a slot takes a new name.
  const connections = brought(
    content.connections,
    slots,
    (ours, theirs) =>
      isRecord(ours) &&
      isRecord(theirs) &&
      typeof ours["connector"] === "string" &&
      ours["connector"] === theirs["connector"] &&
      (ours["required"] !== false || theirs["required"] === false),
  );
  const llmProfiles = brought(content.llmProfiles, profiles);
  for (const step of steps.flatMap(stepTree)) {
    for (const holder of slotHolders(step)) {
      const slot = holder["connection"];
      if (typeof slot === "string" && Object.hasOwn(connections.rename, slot))
        holder["connection"] = connections.rename[slot];
    }
    const profile = step["profile"];
    if (
      isAiStep(step) &&
      typeof profile === "string" &&
      Object.hasOwn(llmProfiles.rename, profile)
    )
      step["profile"] = llmProfiles.rename[profile];
  }
  const ownedAdds = ownActions(workflow, steps, content.actions, target);
  // 4. References the new place can't read.
  const draft = structuredClone(workflow);
  sequencesOf(draft)
    .get(at.owner)!
    .splice(at.index, 0, ...structuredClone(steps));
  const present = new Set(
    [...sequencesOf(draft).values()].flat().map((step) => step.id),
  );
  const unreadable: Unreadable[] = [];
  for (const step of steps.flatMap(stepTree))
    for (const site of refSites(step)) {
      const match = /^\/steps\/([^/]+)/.exec(site.ref);
      if (!match) continue;
      const visible = visibleSteps(draft, step.id, site.fieldPath);
      if (visible?.some((item) => item.id === match[1])) continue;
      unreadable.push({
        stepId: step.id,
        ...site,
        target: match[1],
        reason: present.has(match[1]) ? "later" : "missing",
      });
    }
  // 5. Pins and simulated failures follow their steps' new IDs; those
  // recorded from runs never come.
  const pastedIds = new Set(steps.flatMap(stepTree).map((step) => step.id));
  const followed = (entries: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(entries).flatMap(([key, entry]): [string, unknown][] => {
        if (!isRecord(entry) || runDerived(entry)) return [];
        const owner = instanceStep(key);
        const next = renamed.get(owner);
        const rekeyed = next ? `${next}${key.slice(owner.length)}` : key;
        return pastedIds.has(instanceStep(rekeyed)) ? [[rekeyed, entry]] : [];
      }),
    );
  const pins = followed(content.pins);
  const errors = followed(content.errors ?? {});
  return {
    at,
    steps,
    ids: steps.map((step) => step.id),
    renamed: Object.fromEntries(renamed),
    addConnections: connections.add,
    addProfiles: llmProfiles.add,
    renamedSlots: connections.rename,
    renamedProfiles: llmProfiles.rename,
    pins,
    errors,
    ownedAdds,
    unreadable,
  };
}

/** The reference is still there and still can't be read where the step sits. */
export function stillUnreadable(
  workflow: Workflow,
  step: Step,
  gap: Unreadable,
): boolean {
  const value = gap.path.reduce<unknown>(
    (current, segment) =>
      isRecord(current) || Array.isArray(current)
        ? (current as Record<string | number, unknown>)[segment]
        : undefined,
    step,
  );
  if (!isRecord(value) || value["ref"] !== gap.ref) return false;
  return !visibleSteps(workflow, step.id, gap.fieldPath)?.some(
    (item) => item.id === gap.target,
  );
}

/** "3 references can't be read here (check isn't in this workflow)." */
export function unreadableMessage(list: readonly Unreadable[]): string {
  const first = list[0];
  const why =
    first.reason === "missing"
      ? `${shown(first.target)} isn't in this workflow`
      : `${shown(first.target)} runs later or on another path`;
  return `${list.length === 1 ? "1 reference" : `${list.length} references`} can't be read here (${why}).`;
}

/** What a paste says when an agent's slot took a new name, and the agent the toast opens. */
export interface PastedAgentNotice {
  /** One sentence pair per renamed slot that a pasted agent uses. */
  notes: string[];
  /** The first agent named, at its first tool on a renamed slot; `tool` is null when only its model is. */
  open: { step: string; tool: number | null } | null;
}

/** "a", "a and b", "a, b and c". */
const listed = (names: readonly string[]): string =>
  names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/**
 * The paste's notice for agents whose slot took a new name: the slot is
 * another kind of connection here, so its connection is chosen again.
 * Agents nested in the pasted steps count too.
 */
export function pastedAgentNotice(plan: PastePlan): PastedAgentNotice {
  const agents = plan.steps.flatMap(stepTree);
  const notes: string[] = [];
  let open: PastedAgentNotice["open"] = null;
  for (const [previous, next] of Object.entries(plan.renamedSlots)) {
    const onSlot = agents.filter((step) => usesSlot(step, next));
    if (!onSlot.length) continue;
    notes.push(
      `The pasted ${listed(onSlot.map((step) => step.id))} ${onSlot.length === 1 ? "uses" : "use"} a new slot, ${next}, because ${previous} here is another kind of connection. Choose its connection.`,
    );
    open ??= { step: onSlot[0].id, tool: null };
  }
  if (open) {
    const renamed = new Set(Object.values(plan.renamedSlots));
    const first = agents.find((step) => step.id === open!.step)!;
    const tools = Array.isArray(first["tools"]) ? first["tools"] : [];
    const index = tools.findIndex(
      (tool) => isRecord(tool) && renamed.has(String(tool["connection"])),
    );
    if (index >= 0) open = { ...open, tool: index };
  }
  return { notes, open };
}

/**
 * The paste's toast: what was pasted, the steps that got new IDs and the
 * agents' new slots. Its one action opens the first agent named; undo stays
 * with ⌘Z / Ctrl+Z and the toolbar, as for every paste.
 */
export function pasteToast(plan: PastePlan): {
  text: string;
  action: { label: string; step: string; tool: number | null } | null;
} {
  const renamed = Object.keys(plan.renamed).length;
  const notice = pastedAgentNotice(plan);
  const text = [
    `Pasted ${plan.ids.length === 1 ? plan.ids[0] : `${plan.ids.length} steps`}.`,
    ...(renamed
      ? [
          `${renamed === 1 ? "1 step got a new ID" : `${renamed} steps got new IDs`}, because theirs were taken.`,
        ]
      : []),
    ...notice.notes,
  ].join(" ");
  return {
    text,
    action: notice.open
      ? { label: `Open ${notice.open.step}`, ...notice.open }
      : null,
  };
}
