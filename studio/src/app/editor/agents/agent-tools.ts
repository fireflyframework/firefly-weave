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
// An AI agent's tools: what the tool panel offers and why an entry can't be a
// tool, the writes of one tool (add, rename, fixed fields, review), which
// tools a person reviews, and how many bytes of parameters the model reads.
// The review rule and the byte count are the platform's own
// (`default_approval`, `model_parameters` written by `wire_json`), checked
// against the same corpus on both sides. Nothing here talks to the platform.
import type { Json } from "../../forms/core/json";
import { planSlot, type WorkflowSlot } from "../../integrations/slot-binding";
import type { Step, Workflow } from "../../model";
import { isRecord, type Record_ } from "../ndv/kinds/ai-task-setup";
import { FormWriteError, type FormChange } from "../ndv/params/value-io";
import type { Expression, KindContext } from "../ndv/registry";
import type { SideEffect } from "../state/execution";
import { MAX_TOOLS } from "./agent-model";

export type ToolTargetKind = "action" | "workflow" | "human";
export type Approval = "auto" | "required";
/**
 * Why Studio couldn't read a tool's action or workflow: no answer, an answer
 * with no definition, no permission, or no platform.
 */
export type ReadFailure =
  | "unavailable"
  | "no-definition"
  | "forbidden"
  | "offline";
/**
 * What Studio knows of a tool's action or workflow: its document (an
 * Action, or a workflow's call contract), still being read, a read that
 * failed (`retrying` while Try again reads), a version the project
 * doesn't have, or one Studio stopped looking for in a long action list.
 */
export type ToolRead =
  | { state: "read"; document: Json | null }
  | { state: "reading" }
  | { state: "failed"; cause: ReadFailure; retrying?: true }
  | { state: "missing" }
  | { state: "unfound" };

/** The name a structured final answer is given through; no tool may use it. */
export const RESERVED_TOOL_NAME = "final_result";
const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
/** A tool's parameters, and all of an agent's, as the compiler bounds them. */
export const MAX_TOOL_BYTES = 16_384;
export const MAX_ALL_TOOL_BYTES = 65_536;
/** Tasks that run a model: a tool can't run one. */
const AI_TASK_TYPES = new Set(["weave-agentic.generate", "weave-agentic.turn"]);

// ------------------------------------------------------------ reviews

/**
 * The platform's default: only a question to a person and a read-only action
 * skip review; every other tool is reviewed, an action whose effect is
 * unknown included.
 */
export function defaultApproval(
  target: ToolTargetKind,
  sideEffect: SideEffect | null,
): Approval {
  return target === "human" ||
    (target === "action" && sideEffect === "read_only")
    ? "auto"
    : "required";
}

/** The one target a tool names, or null when it names none or several. */
export function toolTarget(tool: Record_): ToolTargetKind | null {
  const named = (["action", "workflow", "human"] as const).filter(
    (field) => field in tool,
  );
  return named.length === 1 ? named[0] : null;
}

/** Whether each call of the tool waits for a person: its own approval, else the default. */
export function needsReview(
  tool: Record_,
  sideEffect: SideEffect | null,
): boolean {
  const explicit = tool["approval"];
  if (explicit === "auto" || explicit === "required")
    return explicit === "required";
  const target = toolTarget(tool);
  return !target || defaultApproval(target, sideEffect) === "required";
}

/** What Studio knows of each tool's action or workflow. */
export type ToolReader = (tool: Record_) => ToolRead;
const READ_NOTHING: ToolRead = { state: "read", document: null };
/**
 * The reads of `ctx`: its own when the host reads tools, else only the
 * documents and contracts it already holds, as read.
 */
export function toolReader(
  ctx: Pick<KindContext, "actionContract" | "workflowContract" | "toolRead">,
): ToolReader {
  return (tool) => {
    const target = toolTarget(tool);
    const uses =
      target === "action" || target === "workflow" ? tool[target] : null;
    if (typeof uses !== "string") return READ_NOTHING;
    return (
      ctx.toolRead?.(target as "action" | "workflow", uses) ?? {
        state: "read",
        document:
          target === "action"
            ? ctx.actionContract(uses)
            : ctx.workflowContract(uses),
      }
    );
  };
}
const CHANGING = new Set(["idempotent", "idempotency_key", "non_idempotent"]);
/**
 * What a tool's review rests on: a person answers; the action reads data,
 * changes it, or declares neither; it runs a workflow; or Studio is reading
 * the action, couldn't read it, or the project doesn't have its version.
 * Studio fails closed as the compiler does: only a read that says the action
 * reads data lets it skip a review.
 */
export type ReviewBasis =
  | "person"
  | "reads"
  | "changes"
  | "unknown"
  | "workflow"
  | "reading"
  | "unreadable"
  | "missing";
export function reviewBasis(tool: Record_, read: ToolRead): ReviewBasis {
  const target = toolTarget(tool);
  if (target === "human") return "person";
  if (target === "workflow") return "workflow";
  if (target !== "action") return "unknown";
  if (read.state === "reading") return "reading";
  if (read.state === "failed" || read.state === "unfound") return "unreadable";
  if (read.state === "missing") return "missing";
  const effect = specOf(read.document)?.["sideEffect"];
  return effect === "read_only"
    ? "reads"
    : CHANGING.has(String(effect))
      ? "changes"
      : "unknown";
}
/** Whether each call of a tool waits for a person, on what its review rests on. */
export function reviewedOn(tool: Record_, basis: ReviewBasis): boolean {
  const explicit = tool["approval"];
  if (explicit === "auto" || explicit === "required")
    return explicit === "required";
  return basis !== "person" && basis !== "reads";
}

// ------------------------------------------------------------ sizes

const compareCodePoints = (a: string, b: string): number => {
  const left = [...a];
  const right = [...b];
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const diff = left[i].codePointAt(0)! - right[i].codePointAt(0)!;
    if (diff) return diff;
  }
  return left.length - right.length;
};
/** A number as Python's JSON writes it: a small fraction in exponent form with two exponent digits. */
function pythonNumber(value: number): string {
  if (Number.isInteger(value))
    return Math.abs(value) >= 1e21 ? BigInt(value).toString() : String(value);
  if (Math.abs(value) < 1e-4) {
    const [mantissa, exponent] = value.toExponential().split("e");
    const sign = exponent.startsWith("-") ? "-" : "+";
    return `${mantissa}e${sign}${exponent.replace(/^[-+]/, "").padStart(2, "0")}`;
  }
  return String(value);
}
/**
 * A JSON value written as the platform writes it for a model and for its
 * count: compact, keys sorted by code point, text kept as UTF-8. A whole
 * number is written whole: JSON read in a browser can't tell 1 from 1.0.
 */
export function wireJson(value: unknown): string {
  if (value === null || typeof value === "boolean") return String(value);
  if (typeof value === "number") return pythonNumber(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(wireJson).join(",")}]`;
  const record = value as Record_;
  return `{${Object.keys(record)
    .sort(compareCodePoints)
    .map((key) => `${JSON.stringify(key)}:${wireJson(record[key])}`)
    .join(",")}}`;
}

/** The parameters a model sees: the input schema without the fixed fields. */
export function modelParameters(
  inputSchema: Json,
  fixed: readonly string[],
): Json {
  const parameters = structuredClone(inputSchema) as Record_;
  const properties = parameters["properties"];
  if (isRecord(properties)) for (const name of fixed) delete properties[name];
  const required = parameters["required"];
  if (Array.isArray(required))
    parameters["required"] = required.filter((name) => !fixed.includes(name));
  return parameters as Json;
}
const encoder = new TextEncoder();
/** The bytes of parameters a model reads for a tool, as the compiler counts them. */
export function parameterBytes(
  inputSchema: Json,
  fixed: readonly string[],
): number {
  return encoder.encode(wireJson(modelParameters(inputSchema, fixed))).length;
}
const fixedNames = (tool: Record_): string[] => {
  const fixed = tool["fixed"];
  const object = isRecord(fixed) ? fixed["object"] : null;
  return isRecord(object) ? Object.keys(object) : [];
};
/** Each tool's bytes (null when its target's schema can't be read) and their sum. */
export interface ToolsSize {
  tools: (number | null)[];
  total: number;
}
export function toolsSize(
  tools: readonly Record_[],
  inputSchemaOf: (tool: Record_) => Json | null,
): ToolsSize {
  const sizes = tools.map((tool) => {
    const schema = inputSchemaOf(tool);
    return isRecord(schema) ? parameterBytes(schema, fixedNames(tool)) : null;
  });
  return {
    tools: sizes,
    total: sizes.reduce<number>((sum, size) => sum + (size ?? 0), 0),
  };
}
const kib = (bytes: number) => Math.ceil(bytes / 1024);
/**
 * What the tool list says about sizes: from three quarters of the limit, and
 * on each tool past its own. Fixed fields lower a size: the model never sees
 * them.
 */
export function sizeNotes(size: ToolsSize): {
  total: string | null;
  tools: (string | null)[];
} {
  const total =
    size.total < MAX_ALL_TOOL_BYTES * 0.75
      ? null
      : size.total > MAX_ALL_TOOL_BYTES
        ? `The tools' fields use ${kib(size.total)} of 64 KiB, so the workflow can't be published. Remove a tool, or set some fields to Fixed.`
        : `The tools' fields use ${kib(size.total)} of 64 KiB, the most an agent can have.`;
  return {
    total,
    tools: size.tools.map((bytes) =>
      bytes !== null && bytes > MAX_TOOL_BYTES
        ? `This tool's fields use ${kib(bytes)} of 16 KiB, so the workflow can't be published. Set some of its fields to Fixed, or choose an action or workflow with fewer fields.`
        : null,
    ),
  };
}

// ------------------------------------------------------------ the panel's entries

/** What the tool panel lists, read by step details from the catalog. */
export interface ToolCatalog {
  /** The project's actions, published or (not yet) this workflow's own. */
  actions: readonly {
    uses: string;
    title: string;
    /** The catalog's line about it; the new tool's description. */
    description?: string;
    /** The Action document, when read; null leaves its effect unknown. */
    document: Json | null;
    published: boolean;
  }[];
  /**
   * Workflows a step may call; `disabled` says why this one may not, and
   * `detail` the whole reason when `disabled` says it in fewer words.
   */
  workflows: readonly {
    uses: string;
    title: string;
    disabled?: string;
    detail?: string;
  }[];
}
export type ToolTarget =
  | {
      kind: "action";
      uses: string;
      description?: string;
      document: Json | null;
    }
  | { kind: "workflow"; uses: string }
  | { kind: "human" };
export interface ToolEntry {
  id: string;
  label: string;
  description: string;
  icon: string;
  disabled: string | null;
  /** The whole reason, on hover, when `disabled` says it in fewer words. */
  tooltip?: string;
  target: ToolTarget;
}
export interface ToolGroup {
  heading: "Actions" | "Workflows" | "People";
  entries: ToolEntry[];
}

const specOf = (document: Json | null): Record_ | null =>
  isRecord(document) && isRecord(document["spec"]) ? document["spec"] : null;
const versionOf = (uses: string) => uses.slice(uses.lastIndexOf("@") + 1);
const toolsOf = (step: Step): Record_[] =>
  Array.isArray(step["tools"]) ? step["tools"].filter(isRecord) : [];
const EFFECT_WORDS: Record<string, string> = {
  read_only: "Reads data",
  idempotent: "Changes data",
  idempotency_key: "Changes data",
  non_idempotent: "Changes data",
};

/** Why an action can't be a tool, or null. */
function actionRefusal(entry: ToolCatalog["actions"][number]): string | null {
  const spec = specOf(entry.document);
  const input = spec?.["inputSchema"];
  if (spec && !(isRecord(input) && input["type"] === "object"))
    return "It takes no fields, so a model can't call it.";
  const implementation = spec?.["implementation"];
  if (
    isRecord(implementation) &&
    AI_TASK_TYPES.has(String(implementation["taskType"]))
  )
    return "It runs an AI model. Use an AI task instead.";
  if (!entry.published) return "Not published. Publish it to use it as a tool.";
  return null;
}

/** The tool panel's groups: Actions, Workflows and People, each entry with why it can't be added. */
export function toolEntries(catalog: ToolCatalog, step: Step): ToolGroup[] {
  const full =
    toolsOf(step).length >= MAX_TOOLS
      ? `This agent has ${MAX_TOOLS} tools.`
      : null;
  return [
    {
      heading: "Actions",
      entries: catalog.actions.map((entry) => {
        const effect = specOf(entry.document)?.["sideEffect"];
        return {
          id: `action:${entry.uses}`,
          label: entry.title,
          description: EFFECT_WORDS[String(effect)] ?? "May change data",
          icon: "action",
          disabled: full ?? actionRefusal(entry),
          target: {
            kind: "action",
            uses: entry.uses,
            ...(entry.description ? { description: entry.description } : {}),
            document: entry.document,
          },
        };
      }),
    },
    {
      heading: "Workflows",
      entries: catalog.workflows.map((entry) => ({
        id: `workflow:${entry.uses}`,
        label: entry.title,
        description: `May change data · ${versionOf(entry.uses)}`,
        icon: "callWorkflow",
        disabled: full ?? entry.disabled ?? null,
        ...(!full && entry.detail ? { tooltip: entry.detail } : {}),
        target: { kind: "workflow", uses: entry.uses },
      })),
    },
    {
      heading: "People",
      entries: [
        {
          id: "human",
          label: "Ask a person",
          description: "The agent asks and a person answers in My tasks",
          icon: "humanTask",
          disabled: full,
          target: { kind: "human" },
        },
      ],
    },
  ];
}

// ------------------------------------------------------------ writes

/** A tool's fields in the platform's order, so a written tool reads as its canonical form. */
const TOOL_ORDER = [
  "name",
  "description",
  "action",
  "connection",
  "workflow",
  "human",
  "fixed",
  "approval",
  "review",
];
function ordered(tool: Record_): Record_ {
  const result: Record_ = {};
  for (const key of TOOL_ORDER) if (key in tool) result[key] = tool[key];
  for (const key of Object.keys(tool))
    if (!(key in result)) result[key] = tool[key];
  return result;
}
const toolAt = (step: Step, index: number): Record_ => {
  const tool = toolsOf(step)[index];
  if (!tool) throw new FormWriteError("This tool isn't in the agent anymore.");
  return tool;
};
const writeTool = (index: number, tool: Record_): FormChange => ({
  scope: "step",
  path: ["tools", index],
  value: ordered(tool) as Json,
});

/** A free tool name from a target's name: letters, digits, `_` and `-`, starting with a letter. */
function suggestName(base: string, taken: ReadonlySet<string>): string {
  let name = base.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^[^A-Za-z]+/, "");
  name = (name || "tool").slice(0, 60);
  if (name === RESERVED_TOOL_NAME) name = `${name}_tool`;
  let free = name;
  for (let n = 2; taken.has(free); n++) free = `${name}_${n}`;
  return free;
}
const nameOf = (uses: string) => uses.slice(0, uses.lastIndexOf("@"));
const slotsOf = (workflow: Workflow): WorkflowSlot[] => {
  const connections = workflow.spec["connections"];
  return isRecord(connections)
    ? Object.entries(connections).flatMap(([name, slot]) =>
        isRecord(slot) && typeof slot["connector"] === "string"
          ? [
              {
                name,
                connector: slot["connector"],
                required: slot["required"] !== false,
              },
            ]
          : [],
      )
    : [];
};
const QUESTION: Json = {
  type: "object",
  required: ["question"],
  properties: { question: { type: "string", minLength: 1, maxLength: 2000 } },
  additionalProperties: false,
};
const ANSWER: Json = {
  type: "object",
  required: ["answer"],
  properties: { answer: { type: "string", minLength: 1, maxLength: 2000 } },
  additionalProperties: false,
};

/**
 * The changes that add one tool, as one undo step, and the new tool's index.
 * An action's connector gets the workflow's one slot for it, or a new slot;
 * a person tool starts with nobody chosen to answer.
 */
export function newTool(
  workflow: Workflow,
  step: Step,
  target: ToolTarget,
): { changes: FormChange[]; index: number } {
  const tools = toolsOf(step);
  if (tools.length >= MAX_TOOLS)
    throw new FormWriteError(`This agent has ${MAX_TOOLS} tools.`);
  const taken = new Set(tools.map((tool) => String(tool["name"])));
  const changes: FormChange[] = [];
  let tool: Record_;
  if (target.kind === "action") {
    const refusal = actionRefusal({ ...target, title: "", published: true });
    if (refusal) throw new FormWriteError(refusal);
    const name = nameOf(target.uses);
    tool = {
      name: suggestName(name, taken),
      description: (
        target.description?.trim() || `Runs the ${name} action.`
      ).slice(0, 1024),
      action: target.uses,
    };
    const requirement = specOf(target.document)?.["connection"];
    if (isRecord(requirement) && typeof requirement["connector"] === "string") {
      const plan = planSlot(
        {
          connector: requirement["connector"],
          required: requirement["required"] !== false,
        },
        slotsOf(workflow),
      );
      if (plan.add)
        changes.push({
          scope: "workflow",
          path: ["spec", "connections", plan.add.name],
          value: { connector: plan.add.connector, required: plan.add.required },
        });
      if (plan.connection) tool["connection"] = plan.connection;
    }
  } else if (target.kind === "workflow") {
    const name = nameOf(target.uses);
    tool = {
      name: suggestName(name, taken),
      description: `Runs the ${name} workflow.`,
      workflow: target.uses,
    };
  } else {
    tool = {
      name: suggestName("ask_person", taken),
      description: "Asks a person a question and waits for the answer.",
      human: { questionSchema: QUESTION, formSchema: ANSWER },
    };
  }
  changes.push({
    scope: "step",
    path: ["tools"],
    value: [...tools, ordered(tool)] as Json,
  });
  return { changes, index: tools.length };
}

/** The tool's new name, checked as the compiler checks names; no change when it is the same. */
export function renameTool(
  step: Step,
  index: number,
  name: string,
): FormChange[] {
  const tool = toolAt(step, index);
  if (tool["name"] === name) return [];
  if (name === RESERVED_TOOL_NAME)
    throw new FormWriteError(
      "final_result is the agent's own answer. Choose another name.",
    );
  if (!TOOL_NAME.test(name))
    throw new FormWriteError(
      "Use up to 64 letters, numbers, _ and -, starting with a letter.",
    );
  if (toolsOf(step).some((other, at) => at !== index && other["name"] === name))
    throw new FormWriteError("Another tool of this agent has this name.");
  return [{ scope: "step", path: ["tools", index, "name"], value: name }];
}

/**
 * The fields of a fixed object: an object expression's, or a literal
 * object's as literal values (as an earlier Studio wrote them).
 */
function fixedFields(value: unknown): Record_ {
  if (!isRecord(value)) return {};
  if (isRecord(value["object"])) return { ...value["object"] };
  return isRecord(value["literal"])
    ? Object.fromEntries(
        Object.entries(value["literal"]).map(([key, item]) => [
          key,
          { literal: item },
        ]),
      )
    : {};
}
/** The names of a tool's fixed values, as its details read them, in the workflow's order. */
export const fixedFieldNames = (tool: Record_): string[] =>
  Object.keys(fixedFields(tool["fixed"]));
/** `fields` with `value` at `path`, each level an object expression; a level left empty goes. */
function placeFixed(
  fields: Record_,
  path: readonly string[],
  value: Expression | null,
): Record_ {
  const [field, ...rest] = path;
  const next = { ...fields };
  const placed = rest.length
    ? placeFixed(fixedFields(next[field]), rest, value)
    : null;
  if (placed && Object.keys(placed).length) next[field] = { object: placed };
  else if (!rest.length && value) next[field] = value;
  else delete next[field];
  return next;
}
/**
 * Fixes one input field to a value the model can't see or change; null lets
 * the model decide it. A nested field (["address", "city"]) is written inside
 * its top-level field's object expression, as the tool's schema requires.
 */
export function setFixed(
  step: Step,
  index: number,
  field: string | readonly string[],
  value: Expression | null,
): FormChange[] {
  const tool = { ...toolAt(step, index) };
  const object = placeFixed(
    fixedFields(tool["fixed"]),
    typeof field === "string" ? [field] : field,
    value,
  );
  if (Object.keys(object).length) tool["fixed"] = { object };
  else delete tool["fixed"];
  return [writeTool(index, tool)];
}

/**
 * The first problem of an agent's tool, as its row says it, or null: its
 * name, a version the project doesn't have, who reviews a call that waits for
 * a person, who answers a person tool, and the connection its action needs.
 * While Studio reads an action, who reviews it waits: the action may only
 * read data. An action Studio couldn't read is reviewed, as the compiler
 * fails closed, and its connection isn't judged.
 */
export function toolProblem(
  step: Step,
  index: number,
  reader: ToolReader,
): string | null {
  const tools = toolsOf(step);
  const tool = tools[index];
  if (!tool) return null;
  const name = tool["name"];
  if (name === RESERVED_TOOL_NAME)
    return "final_result is the agent's own answer. Choose another name.";
  if (typeof name !== "string" || !TOOL_NAME.test(name))
    return "Use up to 64 letters, numbers, _ and -, starting with a letter.";
  // The first tool keeps the name; a later one is the duplicate.
  if (tools.slice(0, index).some((other) => other["name"] === name))
    return "Another tool of this agent has this name.";
  const target = toolTarget(tool);
  const read = reader(tool);
  const basis = reviewBasis(tool, read);
  if (basis === "missing")
    return `${String(tool[target as "action" | "workflow"])} isn't in this project.`;
  if (read.state === "unfound")
    return `Studio couldn't find ${String(tool["action"])} in this project.`;
  if (tool["approval"] === "auto" && basis !== "reading") {
    const words = unreviewedWords(basis);
    if (words) return words;
  }
  if (
    basis !== "reading" &&
    reviewedOn(tool, basis) &&
    !isRecord(tool["review"]) &&
    !isRecord(step["review"])
  )
    return "Choose who reviews this tool's calls.";
  const human = tool["human"];
  if (target === "human" && isRecord(human) && !human["assignment"])
    return "Choose who answers.";
  const document = read.state === "read" ? read.document : null;
  const requirement =
    target === "action" ? specOf(document)?.["connection"] : null;
  if (
    isRecord(requirement) &&
    requirement["required"] !== false &&
    !tool["connection"]
  )
    return "Choose the connection this tool uses.";
  return null;
}

/**
 * The error of a tool set to run without a review that it needs, by what
 * its review rests on; null when it needs none (a person, an action that
 * reads data) or Studio is still reading the action.
 */
export function unreviewedWords(basis: ReviewBasis): string | null {
  switch (basis) {
    case "workflow":
      return "This tool runs a workflow, which may change data, but is set to run without a review.";
    case "changes":
      return "This tool changes data but is set to run without a review.";
    case "unknown":
      return "Studio can't tell whether this action changes data, but this tool is set to run without a review.";
    case "unreadable":
      return "Studio couldn't read this action, but this tool is set to run without a review.";
    case "missing":
      return "This tool uses a version the project doesn't have, but it is set to run without a review.";
    default:
      return null;
  }
}

/** "Ask a person to review each call" on a tool that runs without one by default. */
export function setApproval(
  step: Step,
  index: number,
  review: boolean,
): FormChange[] {
  const tool = { ...toolAt(step, index) };
  if (review) tool["approval"] = "required";
  else delete tool["approval"];
  return [writeTool(index, tool)];
}

/** Who reviews this tool's calls, with the platform's defaults written; null leaves it to the agent's reviewers. */
export function setReview(
  step: Step,
  index: number,
  review: {
    assignment: string;
    expirySeconds?: number;
    distinctReviewer?: boolean;
  } | null,
): FormChange[] {
  const tool = { ...toolAt(step, index) };
  if (review)
    tool["review"] = {
      assignment: review.assignment,
      expirySeconds: review.expirySeconds ?? 86400,
      distinctReviewer: review.distinctReviewer ?? false,
    };
  else delete tool["review"];
  return [writeTool(index, tool)];
}

/** The agent's reviewers, with the platform's defaults written; null removes them. */
export function setAgentReview(
  step: Step,
  review: {
    assignment: string;
    expirySeconds?: number;
    distinctReviewer?: boolean;
  } | null,
): FormChange[] {
  const current = isRecord(step["review"]) ? step["review"] : {};
  return [
    {
      scope: "step",
      path: ["review"],
      value: review
        ? {
            assignment: review.assignment,
            expirySeconds:
              review.expirySeconds ??
              (current["expirySeconds"] as number | undefined) ??
              86400,
            distinctReviewer:
              review.distinctReviewer ??
              (current["distinctReviewer"] as boolean | undefined) ??
              false,
          }
        : undefined,
    },
  ];
}

/** What a tool's side effect is, from its published action; null when unknown. */
export function toolEffect(
  tool: Record_,
  actionDocument: (uses: string) => Json | null,
): SideEffect | null {
  if (toolTarget(tool) !== "action" || typeof tool["action"] !== "string")
    return null;
  const effect = specOf(actionDocument(tool["action"]))?.["sideEffect"];
  return typeof effect === "string" ? (effect as SideEffect) : null;
}

const listed = (names: readonly string[]): string =>
  names.length > 3
    ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`
    : names.length > 1
      ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
      : (names[0] ?? "");
/**
 * What a change of the agent's reviewers changes, under Who reviews: the
 * tools that use them now, then each tool that keeps its own reviewers or
 * asks its own person, three at most; null without reviewers.
 */
export function reviewersStatus(step: Step, reader: ToolReader): string | null {
  const review = step["review"];
  const who = isRecord(review) ? review["assignment"] : null;
  if (typeof who !== "string" || !who) return null;
  const changed: string[] = [];
  const kept: string[] = [];
  for (const tool of toolsOf(step)) {
    const name = String(tool["name"] ?? "");
    const human = tool["human"];
    if (toolTarget(tool) === "human") {
      if (isRecord(human) && typeof human["assignment"] === "string")
        kept.push(`${name} still asks ${human["assignment"]}.`);
      continue;
    }
    if (!reviewedOn(tool, reviewBasis(tool, reader(tool)))) continue;
    const own = tool["review"];
    if (isRecord(own) && typeof own["assignment"] === "string")
      kept.push(`${name} is still reviewed by ${own["assignment"]}.`);
    else changed.push(name);
  }
  const head = changed.length
    ? `This changes ${changed.length} tool${changed.length === 1 ? "" : "s"}: ${listed(changed)}.`
    : "No tool needs a review now, so this changes none. Tools you add later use it.";
  const rest =
    kept.length > 3
      ? [
          ...kept.slice(0, 3),
          `${kept.length - 3} more tool${kept.length - 3 === 1 ? "" : "s"} keep their own.`,
        ]
      : kept;
  return [head, ...rest].join(" ");
}

/**
 * Where the schema's finding about an agent step as a whole belongs: the
 * schema refuses an Ask a person tool without Who answers on the step, so
 * the finding moves to that tool's Who answers. Null for any other finding.
 */
export function unansweredPointer(
  diagnostic: { code?: unknown; path?: unknown },
  step: unknown,
  stepPointer: string,
): string | null {
  if (
    diagnostic.code !== "WV-SCHEMA-INVALID_INSTANCE" ||
    diagnostic.path !== stepPointer ||
    !isRecord(step) ||
    step["kind"] !== "agent"
  )
    return null;
  const index = toolsOf(step as Step).findIndex((tool) => {
    const human = tool["human"];
    return (
      toolTarget(tool) === "human" &&
      isRecord(human) &&
      (typeof human["assignment"] !== "string" || !human["assignment"].trim())
    );
  });
  return index < 0 ? null : `${stepPointer}/tools/${index}/human/assignment`;
}

/** Who reviews a tool's calls: its own reviewers, else the agent's; null when nobody is chosen. */
export function reviewerOf(step: Step, tool: Record_): string | null {
  for (const review of [tool["review"], step["review"]])
    if (isRecord(review) && typeof review["assignment"] === "string")
      return review["assignment"];
  return null;
}

/** What a tool's row says in place of its effect while Studio reads its target, or after the read failed. */
const READING_WORDS = {
  action: "Reading the action…",
  workflow: "Reading the workflow…",
};
const UNREAD_WORDS = {
  action: "Couldn't read the action",
  workflow: "Couldn't read the workflow",
};

/** A tool's row in the tool list: what it is, and what it does to data in words. */
export function toolRow(
  step: Step,
  index: number,
  reader: ToolReader,
): { kind: ToolTargetKind | null; what: string; effect: string } {
  const tool = toolAt(step, index);
  const kind = toolTarget(tool);
  const named = (uses: unknown) =>
    typeof uses === "string" ? `${nameOf(uses)} ${versionOf(uses)}` : "";
  if (kind === "human") {
    const human = isRecord(tool["human"]) ? tool["human"] : {};
    const who = human["assignment"];
    return {
      kind,
      what: "Ask a person",
      effect: typeof who === "string" && who ? `Asks ${who}` : "",
    };
  }
  const what =
    kind === "action"
      ? `Action · ${named(tool["action"])}`
      : kind === "workflow"
        ? `Workflow · ${named(tool["workflow"])}`
        : "";
  const read = reader(tool);
  if (kind === "action" || kind === "workflow") {
    if (read.state === "reading")
      return { kind, what, effect: READING_WORDS[kind] };
    if (read.state === "failed" || read.state === "unfound")
      return { kind, what, effect: UNREAD_WORDS[kind] };
  }
  const basis = reviewBasis(tool, read);
  if (!reviewedOn(tool, basis))
    return { kind, what, effect: basis === "reads" ? "Reads data" : "" };
  const who = reviewerOf(step, tool);
  return { kind, what, effect: who ? `Reviewed by ${who}` : "" };
}
