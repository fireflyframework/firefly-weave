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

// An AI agent's Parameters, in the order of work: its model, what it is
// told, its prompt and its output; then the options Context, Limits and the
// model's own settings. The model's settings live in the workflow
// (`llmProfiles`), so the options that tune them wait until a model is
// chosen. An agent has no Retry setting: the platform retries a turn itself.
import { describeDiagnostic } from "../../../../designer/diagnostic-copy";
import { fieldsOf } from "../../../../forms/core/resolve";
import { typeLabels } from "../../../../forms/core/type-labels";
import type { Step } from "../../../../model";
import { memoryKeyNote } from "../../../agents/agent-memory";
import { readsSecret } from "../../../agents/agent-secrets";
import {
  AGENT_LIMITS,
  AGENT_MEMORY,
  setMemory,
  setMemoryWindow,
  type MemoryChoice,
} from "../../../agents/agent-model";
import { toolsOf } from "../../../agents/agent-slots";
import {
  renameTool,
  reviewBasis,
  reviewedOn,
  reviewerOf,
  reviewersStatus,
  setAgentReview,
  fixedFieldNames,
  setApproval,
  setFixed,
  setReview,
  toolReader,
  toolTarget,
  unreviewedWords,
  type ReviewBasis,
} from "../../../agents/agent-tools";
import type {
  Choice,
  FormSpec,
  Json,
  KindContext,
  ParamSpec,
} from "../../registry";
import { paramsFromSchema } from "../../params/schema-params";
import {
  FormWriteError,
  type FormChange,
  type ParamValue,
} from "../../params/value-io";
import {
  DEFAULT_MAX_TOKENS,
  TEXT_RESULT,
  profileNameOf,
  profileOf,
} from "../ai-task-model";
import { isRecord, type Record_ } from "../ai-task-setup";
import { durationParam } from "./shared";

const settingsPath = (step: Step, ...rest: string[]) => [
  "spec",
  "llmProfiles",
  profileNameOf(step),
  ...rest,
];
/** Options that tune the agent's settings appear once a model is chosen. */
const afterModel: Pick<ParamSpec, "showWhen" | "hiddenReason" | "whenHidden"> =
  {
    showWhen: (step, ctx) => !!profileOf(ctx.workflow, step),
    hiddenReason: () => "Choose a model first.",
    whenHidden: "keep",
  };

const limit = (
  id: keyof typeof AGENT_LIMITS,
  label: string,
  min: number,
  max: number,
  hint: string,
  rangeText: string,
): ParamSpec => ({
  id,
  path: ["limits", id],
  type: "number",
  label,
  min,
  max,
  rangeText,
  whole: true,
  default: AGENT_LIMITS[id],
  whenRemoved: "default",
  hint,
});

function limits(): ParamSpec[] {
  return [
    limit(
      "maxIterations",
      "Turns",
      1,
      32,
      "The model's turns before its final answer.",
      "Choose 1 to 32 turns.",
    ),
    limit(
      "maxToolCalls",
      "Tool calls",
      0,
      64,
      "Calls past this one are refused and the agent goes on.",
      "Choose 0 to 64 tool calls.",
    ),
    limit(
      "parallelToolCalls",
      "Calls at once",
      1,
      8,
      "Tool calls one turn may run together.",
      "Choose 1 to 8 calls at once.",
    ),
    limit(
      "maxTotalTokens",
      "Tokens in all",
      1,
      2_000_000,
      "The agent stops after the turn that passes it.",
      "Choose 1 to 2,000,000 tokens.",
    ),
    durationParam("timeoutSeconds", ["limits", "timeoutSeconds"], "Timeout", {
      max: 604_800,
      rangeText: "Choose 1 second to 7 days.",
      default: AGENT_LIMITS.timeoutSeconds,
      whenRemoved: "default",
      hint: "The step stops with an error after this time.",
    }),
    {
      id: "onToolError",
      path: ["limits", "onToolError"],
      type: "select",
      label: "When a tool fails",
      default: AGENT_LIMITS.onToolError,
      whenRemoved: "default",
      choices: [
        {
          value: "return_to_model",
          label: "The agent reads the error",
          description: "The model reads it and decides what to do next.",
        },
        {
          value: "incident",
          label: "The step fails",
          description: "The step stops with the tool's error.",
        },
      ],
    },
  ];
}

// ------------------------------------------------------------ secrets

const SECRET_TO_MODEL =
  "This value is marked secret, so it can't reach the model. Choose another field.";
const SECRET_KEY =
  "This value is marked secret, so it can't be the key. Choose another field.";
/** A field's note when its value reads a secret, which the compiler refuses. */
const secretNote =
  (field: string, text: string) =>
  (step: Step, ctx: KindContext): { kind: "error"; text: string } | null => {
    const value = field === "key" ? memoryOf(step)["key"] : step[field];
    return readsSecret(ctx.workflow, value, ctx)
      ? { kind: "error", text }
      : null;
  };

// ------------------------------------------------------------ tools

const DAY = 86_400;
const fixedText = (value: ParamValue): string => {
  if (value.mode !== "fixed" || typeof value.value !== "string")
    throw new FormWriteError("Type a name.");
  return value.value;
};
const on = (value: ParamValue): boolean =>
  value.mode === "fixed" && value.value === true;
const documentSpec = (document: Json | null): Record_ | null =>
  isRecord(document) && isRecord(document["spec"]) ? document["spec"] : null;
const reviewOf = (owner: unknown): Record_ | null =>
  isRecord(owner) && isRecord(owner["review"]) ? owner["review"] : null;

/** Who reviews, Expires after and Require a different reviewer, at `base`, written whole by `write`. */
function reviewFields(
  idBase: string,
  base: (string | number)[],
  current: Record_ | null,
  write: (review: {
    assignment: string;
    expirySeconds?: number;
    distinctReviewer?: boolean;
  }) => FormChange[],
  hint: string,
): ParamSpec[] {
  const assignment =
    typeof current?.["assignment"] === "string" ? current["assignment"] : "";
  const keep = () => {
    if (!assignment) throw new FormWriteError("Choose who reviews first.");
    return assignment;
  };
  return [
    {
      id: `${idBase}.assignment`,
      path: [...base, "assignment"],
      type: "text",
      label: "Who reviews",
      required: true,
      identifier: true,
      placeholder: "reviewers",
      requiredText: "Choose who reviews this tool's calls.",
      hint,
      write: (_step, value) =>
        value.mode === "absent" ? [] : write({ assignment: fixedText(value) }),
    },
    durationParam(
      `${idBase}.expirySeconds`,
      [...base, "expirySeconds"],
      "Expires after",
      {
        default: DAY,
        max: 604_800,
        rangeText: "Choose 1 second to 7 days.",
        write: (_step, value) =>
          write({
            assignment: keep(),
            expirySeconds:
              value.mode === "fixed" ? (value.value as number) : DAY,
          }),
      },
    ),
    {
      id: `${idBase}.distinctReviewer`,
      path: [...base, "distinctReviewer"],
      type: "boolean",
      label: "Require a different reviewer",
      default: false,
      hint: "The person who started the run can't review it.",
      write: (_step, value) =>
        write({ assignment: keep(), distinctReviewer: on(value) }),
    },
  ];
}

/**
 * Why a reviewed tool is reviewed, in the words its lock shows (D57); an
 * action Studio couldn't read is reviewed as the compiler fails closed, and
 * says so by the review setting the definition holds.
 */
function lockWords(basis: ReviewBasis, tool: Record_): string {
  switch (basis) {
    case "workflow":
      return "Runs a workflow: a person reviews each call.";
    case "changes":
      return "Changes data: a person reviews each call.";
    case "unreadable":
    case "missing":
      return tool["approval"] === "required"
        ? "This tool asks a person to review each call."
        : basis === "missing"
          ? "Until this tool uses a version the project has, each call needs a review."
          : "Until Studio can read the action, each call needs a review.";
    default:
      return "Studio can't tell whether this action changes data, so a person reviews each call.";
  }
}

/**
 * The review part of a tool's details, by what its review rests on (D57,
 * D50). Nothing shows while Studio reads the action or workflow.
 */
function toolReview(
  step: Step,
  ctx: KindContext,
  tool: Record_,
  index: number,
): ParamSpec[] {
  const id = `tools.${index}`;
  const base = ["tools", index];
  const read = toolReader(ctx)(tool);
  const basis = reviewBasis(tool, read);
  // While Studio reads, one line stands in the review's place, a workflow's
  // included.
  if (basis === "person" || read.state === "reading") return [];
  const specs: ParamSpec[] = [];
  if (basis === "reads") {
    const who = reviewerOf(step, tool);
    specs.push({
      id: `${id}.approval`,
      path: [...base, "approval"],
      type: "boolean",
      label: "Ask a person to review each call",
      default: false,
      hint:
        tool["approval"] === "required"
          ? who
            ? `Reads data. Each call waits for ${who}.`
            : "Reads data. Each call waits for a person."
          : "Reads data, so its calls run without a review unless you ask for one.",
      write: (step, value) => setApproval(step, index, on(value)),
    });
  } else if (tool["approval"] === "auto") {
    // Set to run without the review it needs: the switch shows off with its
    // cause's error; turning it on writes required, and the lock takes its
    // place. Nothing turns the review off again.
    const error = unreviewedWords(basis)!;
    specs.push({
      id: `${id}.approval`,
      path: [...base, "approval"],
      type: "boolean",
      label: "Ask a person to review each call",
      default: false,
      note: () => ({ kind: "error", text: error }),
      write: (step, value) => {
        if (!on(value))
          throw new FormWriteError(
            lockWords(basis, { ...tool, approval: "required" }),
          );
        return setApproval(step, index, true);
      },
    });
  } else
    specs.push({
      id: `${id}.reviewed`,
      path: [],
      type: "notice",
      label: "Reviews",
      hint: lockWords(basis, tool),
    });
  if (!reviewedOn(tool, basis)) return specs;
  // Its own reviewers, or, while the agent has none, an empty Who reviews
  // of its own that writes nothing until a name is typed.
  const own = reviewOf(tool);
  const agents = reviewOf(step)?.["assignment"];
  if (own || typeof agents !== "string") {
    specs.push(
      ...reviewFields(
        `${id}.review`,
        [...base, "review"],
        own,
        (review) =>
          setReview(step, index, { ...ownDefaults(own ?? {}), ...review }),
        typeof agents === "string"
          ? `For this tool only. The agent's other tools use ${agents}.`
          : "For this tool only.",
      ),
    );
  }
  return specs;
}
const ownDefaults = (own: Record_) => ({
  ...(typeof own["expirySeconds"] === "number"
    ? { expirySeconds: own["expirySeconds"] }
    : {}),
  ...(typeof own["distinctReviewer"] === "boolean"
    ? { distinctReviewer: own["distinctReviewer"] }
    : {}),
});

/** One tool's details: what the model reads, the connection, fixed fields, the review, and a person's forms. */
function toolDetails(step: Step, ctx: KindContext, index: number): ParamSpec[] {
  const tool = toolsOf(step)[index];
  const id = `tools.${index}`;
  const base = ["tools", index];
  const target = toolTarget(tool);
  const specs: ParamSpec[] = [
    {
      id: `${id}.name`,
      path: [...base, "name"],
      type: "text",
      label: "Name",
      required: true,
      maxLength: 64,
      hint: "The model calls the tool by this name.",
      write: (step, value) => renameTool(step, index, fixedText(value)),
    },
    {
      id: `${id}.description`,
      path: [...base, "description"],
      type: "multiline",
      label: "Description",
      required: true,
      maxLength: 1024,
      hint: "The model reads this to decide when to call the tool.",
    },
  ];
  if (target === "action" && typeof tool["action"] === "string") {
    // Fixed fields wait for the action: until Studio has read it, the saved
    // fixed values stay as they are, unseen.
    const read = toolReader(ctx)(tool);
    const spec = documentSpec(read.state === "read" ? read.document : null);
    const requirement = spec?.["connection"];
    const connector =
      isRecord(requirement) && typeof requirement["connector"] === "string"
        ? requirement["connector"]
        : null;
    if (connector || tool["connection"] !== undefined)
      specs.push({
        id: `${id}.connection`,
        path: [...base, "connection"],
        type: "connection",
        label: "Connection",
        required: isRecord(requirement) && requirement["required"] !== false,
        requiredText: "Choose the connection this tool uses.",
        connector: () => connector,
      });
    const input = spec?.["inputSchema"];
    if (isRecord(input)) {
      const fields = paramsFromSchema(input, [...base, "fixed"], {
        idPrefix: `${id}.fixed.`,
      });
      // The model sets every field that isn't fixed, so none is required
      // here; a value, nested ones too, is written into the tool's fixed
      // object expression, which goes when its last field does. Each field
      // is named as the model knows it, with its type, and has no default:
      // an empty field is the model's to set (The model decides).
      const fixedField = (child: ParamSpec): ParamSpec => {
        const nested = child.children;
        const shown: ParamSpec = { ...child };
        delete shown.default;
        return {
          ...shown,
          label: String(child.path.at(-1)),
          typeTag: [
            typeLabels[FIXED_TYPE[child.type] ?? "any"],
            ...(child.required ? ["Required"] : []),
          ].join(" · "),
          required: false,
          noModeSwitch: true,
          write: (step, value) =>
            setFixed(
              step,
              index,
              child.path.slice(base.length + 1).map(String),
              value.mode === "mapped"
                ? value.expression
                : value.mode === "fixed"
                  ? { literal: value.value }
                  : null,
            ),
          ...(nested
            ? {
                children: (step: Step, ctx: KindContext) =>
                  nested(step, ctx).map(fixedField),
              }
            : {}),
        };
      };
      const children = [...fields.fields, ...(fields.options ?? [])].map(
        fixedField,
      );
      // A fixed value for a field the action no longer has: a row of its
      // own, by the name the model knew, with the compiler's words, so The
      // model decides can drop it. A field the form doesn't show (a secret)
      // is still the action's.
      const known = new Set(fieldsOf(input).map((info) => info.key));
      for (const name of fixedFieldNames(tool)) {
        if (known.has(name)) continue;
        const gone = fixedField({
          id: `${id}.fixed.${name}`,
          path: [...base, "fixed", name],
          type: "json",
          label: name,
          mapping: "both",
        });
        delete gone.typeTag;
        children.push({ ...gone, note: () => FIELD_GONE });
      }
      specs.push({
        id: `${id}.fixed`,
        path: [...base, "fixed"],
        type: "fields",
        label: "Fixed fields",
        hint: "The model can't see or change a fixed field.",
        expandChildren: true,
        children: () => children,
      });
    }
  }
  if (target === "human") {
    const human = ["tools", index, "human"];
    specs.push(
      {
        id: `${id}.question`,
        path: [...human, "questionSchema"],
        type: "schema",
        label: "What the model asks",
        hint: "The fields the model fills in when it asks.",
      },
      {
        id: `${id}.answer`,
        path: [...human, "formSchema"],
        type: "schema",
        label: "What the person answers",
        hint: "The form the person fills in.",
      },
      {
        id: `${id}.assignment`,
        path: [...human, "assignment"],
        type: "text",
        label: "Who answers",
        required: true,
        identifier: true,
        placeholder: "Choose who answers",
        requiredText: "Choose who answers.",
        hint: "The task says the AI model wrote the question. The answer needs no review.",
      },
    );
  }
  specs.push(...toolReview(step, ctx, tool, index));
  return specs;
}

/** What a fixed value for a field the action no longer has says: the compiler's finding, before Validate finds it. */
const FIELD_GONE = {
  kind: "error",
  text: describeDiagnostic({ code: "WV-COMP-AGENT_TOOL_FIXED" }).text,
} as const;

/** The type word of a tool's fixed field, as Studio's schemas name types. */
const FIXED_TYPE: Partial<Record<ParamSpec["type"], string>> = {
  text: "string",
  multiline: "string",
  number: "number",
  boolean: "boolean",
  select: "choice",
  dateTime: "date-time",
  fields: "object",
  keyValue: "object",
  list: "array",
  fileRef: "file",
};

function toolsField(): ParamSpec {
  return {
    id: "tools",
    path: ["tools"],
    type: "custom",
    component: "tools",
    // Each tool's problem shows on its row and under the open tool's field;
    // the Tools field's own line is for the whole list (its size).
    itemProblemsInside: true,
    label: "Tools",
    default: [],
    whenRemoved: "default",
    // A tool's details show every field, none behind an Add button.
    expandChildren: true,
    // Every tool's details, so each finding finds its field; the tool list
    // shows one tool's at a time.
    children: (step, ctx) =>
      toolsOf(step).flatMap((_, index) => toolDetails(step, ctx, index)),
  };
}

// ------------------------------------------------------------ memory

const MEMORY_NOTE =
  "Weave keeps the prompt and the final answer for this key in this environment until they expire. People who can read runs can read them. The conversation has no owner: anyone who can start this workflow with a key gets its memory. Take the key from an identity the trigger verified.";
const memoryOf = (step: Step): Record_ =>
  isRecord(step["memory"]) ? step["memory"] : {};

function memoryScope(ctx: KindContext): Choice[] {
  return [
    {
      value: "step",
      label: "This step only",
      description: "The agent forgets when the step ends.",
    },
    {
      value: "run",
      label: "Share within this run",
      description:
        "Agents of this run that use the same name share their messages.",
    },
    {
      value: "conversation",
      label: "Remember across runs",
      description: "The agent reads what earlier runs with the same key said.",
      ...(ctx.features.includes("ai.memory")
        ? {}
        : {
            disabled:
              "This environment's platform can't remember conversations.",
          }),
    },
  ];
}

/**
 * The option chosen. What the option left had (its name, or its key and
 * time to forget) is kept while step details stay open, and an option
 * chosen again gets it back, so a wrong click loses nothing.
 */
function chooseScope(
  step: Step,
  scope: string,
  kept: Map<string, unknown> = new Map(),
): FormChange[] {
  const memory = memoryOf(step);
  const key = memory["key"];
  if (memory["scope"] === "run" && typeof key === "string")
    kept.set("run", key);
  if (memory["scope"] === "conversation")
    kept.set("conversation", {
      key: isRecord(key) ? key : null,
      ttlSeconds: memory["ttlSeconds"],
    });
  if (scope === "run") {
    const name = kept.get("run");
    return setMemory(step, {
      scope: "run",
      name: typeof name === "string" ? name : step.id,
    });
  }
  if (scope === "conversation") {
    const earlier = kept.get("conversation") as
      | { key: unknown; ttlSeconds: unknown }
      | undefined;
    return setMemory(step, {
      scope: "conversation",
      key: (earlier?.key ?? null) as never,
      ttlSeconds:
        typeof earlier?.ttlSeconds === "number" ? earlier.ttlSeconds : null,
    });
  }
  return setMemory(step, { scope: "step" });
}

function memoryFields(step: Step): ParamSpec[] {
  const memory = memoryOf(step);
  const scope = memory["scope"] ?? "step";
  const key = isRecord(memory["key"]) ? memory["key"] : null;
  const window: ParamSpec = {
    id: "memory.window",
    path: ["memory", "window"],
    type: "number",
    label: "Messages to keep",
    default: AGENT_MEMORY.window,
    min: 2,
    max: 200,
    whole: true,
    rangeText: "Choose 2 to 200 messages.",
    write: (step, value) =>
      setMemoryWindow(
        step,
        value.mode === "fixed" ? (value.value as number) : AGENT_MEMORY.window,
      ),
  };
  if (scope === "run")
    return [
      {
        id: "memory.name",
        path: ["memory", "key"],
        type: "text",
        label: "Name",
        required: true,
        identifier: true,
        hint: "Agents of this run with this name share their messages.",
        write: (step, value) =>
          setMemory(step, { scope: "run", name: fixedText(value) }),
      },
      window,
    ];
  if (scope !== "conversation") return [];
  return [
    {
      id: "memory.key",
      path: ["memory", "key"],
      type: "formula",
      label: "Conversation key",
      required: true,
      mapping: "mapped",
      requiredText:
        "Choose what identifies the conversation, such as a sender's ID.",
      write: (step, value) =>
        setMemory(step, {
          scope: "conversation",
          key: value.mode === "mapped" ? value.expression : null,
        }),
      note: (step, ctx) => {
        const secret = secretNote("key", SECRET_KEY)(step, ctx);
        if (secret) return secret;
        const note = memoryKeyNote(ctx.workflow, step);
        return note.blocked
          ? { kind: "error", text: note.blocked }
          : note.warning
            ? { kind: "warning", text: note.warning }
            : null;
      },
    },
    {
      id: "memory.note",
      path: [],
      type: "notice",
      label: "Who can read it",
      hint: MEMORY_NOTE,
    },
    durationParam(
      "memory.ttlSeconds",
      ["memory", "ttlSeconds"],
      "Forget after",
      {
        default: 30 * DAY,
        min: 3_600,
        max: 31_536_000,
        units: ["hours", "days"],
        rangeText: "Choose 1 hour to 365 days.",
        write: (step, value) =>
          setMemory(step, {
            scope: "conversation",
            key: key as never,
            ttlSeconds: value.mode === "fixed" ? (value.value as number) : null,
          }),
      },
    ),
    window,
  ];
}

function memoryField(): ParamSpec {
  return {
    id: "memory",
    path: [],
    type: "fields",
    label: "Memory",
    expandChildren: true,
    children: (step, ctx) => [
      {
        id: "memory.scope",
        path: ["memory", "scope"],
        type: "select",
        label: "What the agent remembers",
        labelHidden: true,
        display: "cards",
        default: "step",
        choices: memoryScope(ctx),
        write: (step, value, ctx) =>
          chooseScope(
            step,
            value.mode === "fixed" ? String(value.value) : "step",
            ctx.kept?.(step.id),
          ),
      },
      ...memoryFields(step),
    ],
  };
}

// ------------------------------------------------------------ reviewers

function reviewersField(): ParamSpec {
  return {
    id: "review",
    path: [],
    type: "fields",
    label: "Reviewers",
    description:
      "The agent's reviewers, for every tool that needs a review. Activation chooses the people.",
    expandChildren: true,
    children: (step) =>
      reviewFields(
        "review",
        ["review"],
        reviewOf(step),
        (review) => setAgentReview(step, review),
        "The agent's reviewers, for every tool that needs a review. Activation chooses the people.",
      ).map((spec) =>
        spec.id === "review.assignment"
          ? {
              ...spec,
              required: false,
              status: (step: Step, ctx: KindContext) =>
                reviewersStatus(step, toolReader(ctx)),
              write: (step, value) =>
                value.mode === "absent"
                  ? setAgentReview(step, null)
                  : setAgentReview(step, { assignment: fixedText(value) }),
            }
          : spec,
      ),
  };
}

export function agentForm(step: Step, _ctx: KindContext): FormSpec {
  return {
    fields: [
      {
        id: "model",
        path: settingsPath(step, "model"),
        scope: "workflow",
        type: "model",
        label: "Model",
        required: true,
        description:
          "The model that works in turns. Choosing one also chooses its AI connection; Studio adds the connection slot and the agent's AI settings.",
      },
      {
        id: "instructions",
        path: ["instructions"],
        type: "multiline",
        label: "Instructions",
        required: true,
        mapping: "both",
        templateCapable: true,
        hint: "What the model is told before every turn.",
        note: secretNote("instructions", SECRET_TO_MODEL),
      },
      {
        id: "prompt",
        path: ["prompt"],
        type: "multiline",
        label: "Prompt",
        required: true,
        default: "",
        whenRemoved: "default",
        mapping: "both",
        templateCapable: true,
        hint: "Sent to the model and kept with the run.",
        note: secretNote("prompt", SECRET_TO_MODEL),
      },
      toolsField(),
      memoryField(),
      {
        id: "output",
        path: settingsPath(step, "outputSchema"),
        scope: "workflow",
        type: "schema",
        label: "Output",
        default: { ...TEXT_RESULT },
        whenRemoved: "default",
        hint: "Without fields, the agent's final answer, as text.",
        ...afterModel,
      },
    ],
    options: [
      {
        id: "context",
        path: ["context"],
        type: "keyValue",
        label: "Context",
        mapping: "both",
        addLabel: "Add context field",
        hint: "Data the model reads with the prompt.",
        note: secretNote("context", SECRET_TO_MODEL),
      },
      {
        id: "limits",
        path: ["limits"],
        type: "fields",
        label: "Limits",
        default: { ...AGENT_LIMITS },
        whenRemoved: "default",
        expandChildren: true,
        children: limits,
      },
      reviewersField(),
      {
        id: "maxTokens",
        path: settingsPath(step, "options", "max_tokens"),
        scope: "workflow",
        type: "number",
        label: "Answer tokens per turn",
        default: DEFAULT_MAX_TOKENS,
        min: 1,
        max: 32768,
        whole: true,
        whenRemoved: "default",
        hint: "The longest answer the model may write in one turn.",
        ...afterModel,
      },
      {
        id: "temperature",
        path: settingsPath(step, "options", "temperature"),
        scope: "workflow",
        type: "number",
        label: "Temperature",
        min: 0,
        max: 2,
        placeholder: "Model default",
        hint: "Lower answers are more predictable.",
        ...afterModel,
      },
    ],
  };
}

/** On error, Notes and About this step come from step details; nothing else. */
export function agentSettings(_step: Step, _ctx: KindContext): FormSpec {
  return { fields: [] };
}
