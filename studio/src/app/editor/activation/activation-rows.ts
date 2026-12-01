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
// The activation dialog's first two steps, as plain data: whether the
// platform runs the language features the workflow uses, and one connection
// row per slot the activation needs (the workflow's slots, each AI step's
// connection, each agent tool's slots), prefilled from the dev binding this
// computer tested while it can still be bound, else from the only
// connection the person can bind.
import { relativeTime } from "../../format";
import type { Step } from "../../model";
import { isAiStep } from "../agents/ai-steps";
import { shownText } from "../agents/agent-log-model";
import type { BindableItem } from "../connections/connections-api";
import type { DevBinding } from "../connections/dev-bindings";
import { allSteps } from "../ndv/step-walk";

/** Language features in words, as people know them from the steps that use them. */
const FEATURE_WORDS: Record<string, string> = {
  "ai.agent": "AI agents",
  "ai.memory": "agent memory",
  "flow.callWorkflow": "calls to other workflows",
  "flow.eventTrigger": "platform event triggers",
  "flow.forEach": "loops",
  "flow.onError": "error paths",
  "flow.transaction": "transactions",
  "text.concat": "text templates",
  "text.join": "joined text",
};

/** The stop message for the first feature the workflow uses that the platform doesn't run, or null. */
export function missingFeatures(
  workflowFeatures: readonly string[],
  platformFeatures: readonly string[],
): string | null {
  const supported = new Set(platformFeatures);
  const missing = workflowFeatures.find((feature) => !supported.has(feature));
  if (missing === undefined) return null;
  const words = FEATURE_WORDS[missing];
  return `This platform doesn't run ${words ? `${words} yet (${missing})` : `${missing} yet`}. Update the platform first.`;
}

/** A connection slot the activation needs. */
export interface SlotNeed {
  /** The slot name the activation binds (`connection_revision_ids` key). */
  name: string;
  /** `name@version` of the connector the slot uses. */
  connector: string;
  required: boolean;
  /** The step that needs it, for AI steps and agent tools. */
  step?: string;
  /** The agent tool that needs it. */
  tool?: string;
  /** The model an AI step runs on it, and its provider. */
  model?: string;
  provider?: string;
}
export interface ConnectionNeeds {
  /** The environment's name, as messages say it. */
  environment: string;
  slots: SlotNeed[];
  aiSteps: SlotNeed[];
  agentToolSlots: SlotNeed[];
  /** What the person can bind here, or "forbidden" when they may not bind connections. */
  bindable: BindableItem[] | "forbidden";
  /** The connections this computer bound to the workflow's slots for local runs. */
  devBindings: { slot: string; binding: DevBinding }[];
  now?: Date;
}

export type SlotSource = "workflow" | "ai-step" | "agent-tool";
export interface ConnectionRow {
  slot: string;
  connector: string;
  required: boolean;
  source: SlotSource;
  step?: string;
  tool?: string;
  candidates: BindableItem[];
  /** The revision Studio chose for the person. */
  chosen?: string;
  chosenBy?: "dev-binding" | "slot-name" | "only-candidate";
  /** "Tested 2 min ago", for a dev binding a step test used. */
  tested?: string;
  /** Why the row can't be filled here. */
  message?: string;
}

const connectorWords = (connector: string) => connector.replace("@", " ");

/** One row per slot, the workflow's first; a slot several steps need appears once. */
export function connectionRows(needs: ConnectionNeeds): ConnectionRow[] {
  const rows: ConnectionRow[] = [];
  const bySlot = new Map<string, ConnectionRow>();
  const sources: [SlotSource, SlotNeed[]][] = [
    ["workflow", needs.slots],
    ["ai-step", needs.aiSteps],
    ["agent-tool", needs.agentToolSlots],
  ];
  for (const [source, slots] of sources)
    for (const slot of slots) {
      const known = bySlot.get(slot.name);
      if (known) {
        known.required ||= slot.required;
        continue;
      }
      const row: ConnectionRow = {
        slot: slot.name,
        connector: slot.connector,
        required: slot.required,
        source,
        ...(slot.step ? { step: slot.step } : {}),
        ...(slot.tool ? { tool: slot.tool } : {}),
        candidates: [],
      };
      bySlot.set(slot.name, row);
      rows.push(row);
    }

  for (const row of rows) {
    if (needs.bindable === "forbidden") {
      row.message = `You can't bind connections in ${needs.environment}. Ask an administrator for the connection binder role.`;
      continue;
    }
    row.candidates = needs.bindable.filter(
      (choice) => choice.enabled && choice.connector === row.connector,
    );
    if (!row.candidates.length) {
      row.message = `No connection for ${connectorWords(row.connector)} in ${needs.environment}. Create one in Connections.`;
      continue;
    }
    const dev = needs.devBindings.find(
      (entry) => entry.slot === row.slot,
    )?.binding;
    const bound =
      dev &&
      row.candidates.some((choice) => choice.revisionId === dev.revisionId);
    if (dev && bound) {
      row.chosen = dev.revisionId;
      row.chosenBy = "dev-binding";
      if (dev.tested?.ok)
        row.tested = `Tested ${relativeTime(dev.tested.at, needs.now)}`;
    } else if (row.required) {
      // A required slot takes the connection named like it (a connection
      // made for this slot elsewhere), else the only one. Several revisions
      // with its name stay for the person: the listing can't tell the newest.
      // An optional slot is chosen only from a choice the person made on
      // this computer.
      const named = row.candidates.filter((choice) => choice.name === row.slot);
      if (named.length === 1) {
        row.chosen = named[0].revisionId;
        row.chosenBy = "slot-name";
      } else if (row.candidates.length === 1) {
        row.chosen = row.candidates[0].revisionId;
        row.chosenBy = "only-candidate";
      }
    }
  }
  return rows;
}

type Json = Record<string, unknown>;
const record = (value: unknown): Json =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};
const text = (value: unknown) => (typeof value === "string" ? value : "");
const steps = (value: unknown): Step[] =>
  Array.isArray(value)
    ? (value.filter((item) => record(item) === item) as Step[])
    : [];

/**
 * The workflow's slots split by who uses them: each AI step's model slot
 * and each agent tool's slot, and the rest, which stay the workflow's. A
 * slot an action or any other step also uses stays the workflow's too.
 */
export function aiSlotNeeds(
  definition: unknown,
  slots: readonly Omit<SlotNeed, "step" | "tool" | "model">[],
): Pick<ConnectionNeeds, "slots" | "aiSteps" | "agentToolSlots"> {
  const spec = record(record(definition)["spec"]);
  const profiles = record(spec["llmProfiles"]);
  const declared = new Map(slots.map((slot) => [slot.name, slot]));
  const aiSteps: SlotNeed[] = [];
  const agentToolSlots: SlotNeed[] = [];
  const others = new Set<string>();
  for (const step of allSteps(steps(spec["steps"]))) {
    const slot = declared.get(text(step["connection"]));
    if (!isAiStep(step)) {
      if (slot) others.add(slot.name);
      continue;
    }
    const profile = record(profiles[text(step["profile"])]);
    if (slot)
      aiSteps.push({
        ...slot,
        step: step.id,
        provider: text(profile["provider"]),
        model: text(profile["model"]),
      });
    for (const tool of steps(step["tools"])) {
      const used = declared.get(text(tool["connection"]));
      if (used)
        agentToolSlots.push({
          ...used,
          step: step.id,
          tool: text(tool["name"]),
        });
    }
  }
  const claimed = new Set(
    [...aiSteps, ...agentToolSlots].map((need) => need.name),
  );
  return {
    slots: slots.filter(
      (slot) => others.has(slot.name) || !claimed.has(slot.name),
    ),
    aiSteps,
    agentToolSlots,
  };
}

/** "a", "a and b", "a, b and c". */
const listed = (names: readonly string[]) =>
  names.length < 2
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/**
 * What a row is for, in the words of the AI steps and tools that need it:
 * "AI model of assistant" · "qwen3:4b · slot ai"; null for a workflow's slot.
 */
export function slotWords(
  row: ConnectionRow,
  needs: Pick<ConnectionNeeds, "aiSteps" | "agentToolSlots">,
): { title: string; detail: string } | null {
  const unique = (values: (string | undefined)[]) => [
    ...new Set(values.filter((value): value is string => !!value)),
  ];
  if (row.source === "ai-step") {
    const of = needs.aiSteps.filter((need) => need.name === row.slot);
    const models = unique(of.map((need) => need.model));
    return {
      title: `AI model of ${listed(unique(of.map((need) => need.step)))}`,
      detail: [...models, `slot ${row.slot}`].join(" · "),
    };
  }
  if (row.source === "agent-tool") {
    const of = needs.agentToolSlots.filter((need) => need.name === row.slot);
    const tools = unique(of.map((need) => need.tool));
    return {
      title: `${tools.length === 1 ? "Tool" : "Tools"} ${listed(tools)}`,
      detail: `Used by ${listed(unique(of.map((need) => need.step)))} · slot ${row.slot}`,
    };
  }
  return null;
}

/** An AI step's model, as its settings name it. */
export interface AiStepModel {
  step: string;
  provider: string;
  model: string;
}
/** An AI connection the person can bind, and who serves its models ("Ollama"). */
export interface AiConnectionFacts {
  name: string;
  provider: string;
  word: string;
}
/** What a connection's model list says about one model. */
export interface ModelList {
  approval: string;
  models: { name: string; approved: boolean }[];
}

/**
 * Who serves a step's provider, as people know it: the word of the
 * connections here that use it, when they agree; otherwise the provider's
 * own family.
 */
export function providerWord(
  provider: string,
  connections: readonly Pick<AiConnectionFacts, "provider" | "word">[],
): string {
  const words = new Set(
    connections
      .filter((connection) => connection.provider === provider)
      .map((connection) => connection.word),
  );
  if (words.size === 1) return [...words][0];
  if (provider === "anthropic") return "Anthropic";
  if (provider.startsWith("azure-")) return "Azure OpenAI";
  return provider === "openai-responses" ? "OpenAI" : "OpenAI compatible";
}

/** A provider's word inside a sentence: the label "OpenAI compatible" reads "an OpenAI-compatible connection". */
const inSentence = (word: string) =>
  word === "OpenAI compatible" ? "OpenAI-compatible" : word;

/**
 * Why the platform would refuse this AI step on the chosen connection, as
 * activation checks it: another provider, or a model the connection's policy
 * doesn't approve. Null when it fits, and whenever Studio can't tell (the
 * model isn't listed, or the platform doesn't say what it approves).
 */
export function aiConnectionProblem(
  step: AiStepModel,
  stepWord: string,
  connection: AiConnectionFacts,
  models: ModelList | null,
  environment: string,
): string | null {
  // Connection names come from other people, model names from a provider:
  // both are text, with direction marks and invisible characters escaped.
  const name = shownText(connection.name);
  // A connection that doesn't name its provider can't be compared: say nothing.
  if (
    step.provider &&
    connection.provider &&
    connection.provider !== step.provider
  )
    return `${shownText(step.step)} needs an ${inSentence(stepWord)} connection. ${name} is an ${inSentence(connection.word)} connection.`;
  if (!models || models.approval === "unknown") return null;
  const listed = models.models.find((model) => model.name === step.model);
  return listed && !listed.approved
    ? `${shownText(step.model)} isn't approved for ${name} in ${environment}. Ask an administrator to approve it.`
    : null;
}

/** "3 chosen for you · Review", or null when Studio chose none. */
export function chosenSummary(rows: ConnectionRow[]): string | null {
  const chosen = rows.filter((row) => row.chosenBy).length;
  return chosen ? `${chosen} chosen for you · Review` : null;
}
