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
// An AI agent's test answer: what the model does turn by turn when Execute
// step simulates it. The Test answer editor works on a draft (the turns, each
// call's arguments and result as typed, the remembered messages and the
// review shortcut); saving writes the saved turns, each call's result as a
// pin under the call's key stamped with the call's own fingerprints, and
// moves each call's review answer with it, in one change. DOM-free.
import type { Step } from "../../model";
import type { Json, KindContext } from "../ndv/registry";
import { sampleFromSchema } from "../ndv/panes/sample";
import { stampedPin } from "../state/pins-stale";
import { instanceStep } from "../state/instance-keys";
import type {
  AiTurnsEntry,
  PinEntry,
  StudioTestData,
} from "../state/test-data";
import type { Blocked } from "../state/execution";
import { callKey, callOf, callPrints, runsTurnsOf } from "./agent-calls";
import { AGENT_LIMITS } from "./agent-model";
import { toolsOf } from "./agent-slots";
import { modelParameters, toolTarget, wireJson } from "./agent-tools";

type Record_ = Record<string, unknown>;
const isRecord = (value: unknown): value is Record_ =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** One call as the editor holds it: the tool, and its arguments and result as typed. */
export interface CallDraft {
  tool: string;
  args: string;
  result: string;
  /** Its place when the editor opened ("2.1"), so its review answer moves with it; null for a new call. */
  from: string | null;
}
export type TurnDraft =
  | { kind: "calls"; calls: CallDraft[] }
  | { kind: "final"; final: string };
/**
 * One message of the conversation the agent loads, as typed: an earlier
 * prompt (the person's) or an earlier answer (the agent's). They keep their
 * order, two prompts in a row included.
 */
export interface MessageDraft {
  role: "user" | "assistant";
  content: string;
}
export interface AnswerDraft {
  turns: TurnDraft[];
  memory: MessageDraft[];
  autoApprove: boolean;
}
/** Where Studio reads a tool's action or workflow. */
export type AnswerTools = Pick<
  KindContext,
  "actionContract" | "workflowContract"
>;
/** The row a problem or a stop is on; places count from 0. */
export interface AnswerPlace {
  turn: number;
  call?: number;
  /** A remembered message's place, with `memory`. */
  message?: number;
  /**
   * A row's field; `add` is Add a turn, `insert` opens with a calls turn
   * added at `turn`, `approve` the review box, `sample` opens with Generate
   * a sample.
   */
  field:
    | "tool"
    | "args"
    | "result"
    | "final"
    | "end"
    | "add"
    | "insert"
    | "approve"
    | "sample"
    | "memory";
}
/** The Test answer editor, opened for a step on a row (a stop's), or on its first turn when `at` is null. */
export interface AnswerOpening {
  target: string;
  at: AnswerPlace | null;
}
export interface AnswerProblem extends AnswerPlace {
  text: string;
  /** Execute stops there, but the turns can be kept as they are. */
  warning?: true;
}

export const NOT_JSON = "This isn't JSON yet. Check the brackets and quotes.";
export const ENDS_EARLY = "The saved turns end before the agent answers.";
export const notATool = (name: string) =>
  `${name} isn't one of this agent's tools.`;
export const needsResult = (name: string) =>
  `${name} needs a result for this call.`;

// ------------------------------------------------------------ values

/** A value on one line, as the editor's fields show it: `{ "record_id": "R-1" }`. */
export function shown(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(shown).join(", ")}]`;
  if (isRecord(value)) {
    const entries = Object.entries(value);
    return entries.length
      ? `{ ${entries.map(([key, item]) => `${JSON.stringify(key)}: ${shown(item as Json)}`).join(", ")} }`
      : "{}";
  }
  return JSON.stringify(value);
}
const parsed = (text: string): { value: Json } | null => {
  try {
    return { value: JSON.parse(text) as Json };
  } catch {
    return null;
  }
};
/** Whether the agent answers in words (its output is text) rather than fields. */
export const answersInText = (result: Json | null): boolean =>
  !isRecord(result) || result["type"] === "string";
/** An answer as typed: words as they are, fields as JSON. */
const answerText = (value: Json, text: boolean): string =>
  text && typeof value === "string" ? value : shown(value);
const answerValue = (typed: string, text: boolean) =>
  text ? { value: typed as Json } : parsed(typed);

// ------------------------------------------------------------ tools

const specOf = (document: Json | null): Record_ | null =>
  isRecord(document) && isRecord(document["spec"]) ? document["spec"] : null;
const fixedNames = (tool: Record_): string[] => {
  const fixed = tool["fixed"];
  const object = isRecord(fixed) ? fixed["object"] : null;
  return isRecord(object) ? Object.keys(object) : [];
};
/** What the model fills in for a tool (its input without the fixed fields), and what the tool returns; null when unknown. */
export function toolFields(
  tool: Record_,
  tools: AnswerTools,
): { parameters: Json | null; result: Json | null } {
  const target = toolTarget(tool);
  let input: unknown = null;
  let output: unknown = null;
  if (target === "human" && isRecord(tool["human"])) {
    input = tool["human"]["questionSchema"];
    output = tool["human"]["formSchema"];
  } else if (target === "action" && typeof tool["action"] === "string") {
    const spec = specOf(tools.actionContract(tool["action"]));
    input = spec?.["inputSchema"];
    output = spec?.["outputSchema"];
  } else if (target === "workflow" && typeof tool["workflow"] === "string") {
    const contract = tools.workflowContract(tool["workflow"]);
    input = isRecord(contract) ? contract["inputSchema"] : null;
    output = isRecord(contract) ? contract["outputSchema"] : null;
  }
  return {
    parameters: isRecord(input)
      ? modelParameters(input as Json, fixedNames(tool))
      : null,
    result: isRecord(output) ? (output as Json) : null,
  };
}
const requiredOf = (schema: Json | null): string[] =>
  isRecord(schema) && Array.isArray(schema["required"])
    ? schema["required"].filter(
        (name): name is string => typeof name === "string",
      )
    : [];
const SAMPLE_ANSWER = "Sample answer.";
/**
 * A made-up text that reads as one: the field's example, else "Sample" and
 * the field's name, or "Sample answer." for a whole answer in words. A text
 * the schema fixes (const, enum, default, format) or whose bounds would
 * refuse the words stays as the sample made it.
 */
function standIn(schema: unknown, value: Json, name: string | null): Json {
  if (!isRecord(schema)) return value;
  if (typeof value === "string") {
    const fixed = ["const", "enum", "default", "format"].some(
      (key) => key in schema,
    );
    if (schema["type"] !== "string" || fixed) return value;
    const examples = schema["examples"];
    const words =
      Array.isArray(examples) && typeof examples[0] === "string"
        ? examples[0]
        : name
          ? `Sample ${name}`
          : SAMPLE_ANSWER;
    const min = Number(schema["minLength"] ?? 0);
    const max = Number(schema["maxLength"] ?? Infinity);
    return words.length >= min && words.length <= max ? words : value;
  }
  const properties = schema["properties"];
  if (!isRecord(value) || !isRecord(properties)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      standIn(properties[key], item as Json, key),
    ]),
  );
}
const sample = (schema: Json | null): Json | undefined => {
  try {
    return schema
      ? standIn(schema, sampleFromSchema(schema) as Json, null)
      : undefined;
  } catch {
    return undefined;
  }
};
/** A tool's arguments with its required fields: sample values when `filled`, else empty. */
function startingArgs(parameters: Json | null, filled: boolean): Json {
  const made = filled ? sample(parameters) : undefined;
  return Object.fromEntries(
    requiredOf(parameters).map((name) => [
      name,
      isRecord(made) && name in made ? (made[name] as Json) : "",
    ]),
  );
}
const toolNamed = (step: Step, name: string) =>
  toolsOf(step).find((tool) => tool["name"] === name);
/** The turns the agent may take before its final answer: its limit, else the default. */
export function maxTurns(step: Step): number {
  const limits = step["limits"];
  const max = isRecord(limits) ? limits["maxIterations"] : undefined;
  return typeof max === "number" && Number.isInteger(max) && max > 0
    ? max
    : AGENT_LIMITS.maxIterations;
}

// ------------------------------------------------------------ reading

/** The saved turns that answer `key`: the item's own, else the step's for every item; with the key that holds them. */
export function answerEntry(
  data: StudioTestData,
  key: string,
): { key: string; entry: AiTurnsEntry } | null {
  const turns = data.aiTurns ?? {};
  for (const held of [key, instanceStep(key)])
    if (Object.hasOwn(turns, held)) return { key: held, entry: turns[held]! };
  return null;
}

/** The draft the Test answer editor opens with for `key` (an agent, or one of its items in a loop). */
export function answerDraft(
  data: StudioTestData,
  key: string,
  result: Json | null,
): AnswerDraft {
  const found = answerEntry(data, key);
  if (!found) return { turns: [], memory: [], autoApprove: false };
  const text = answersInText(result);
  const turns = found.entry.turns.map((turn, index): TurnDraft => {
    if ("final" in turn)
      return { kind: "final", final: answerText(turn["final"]!, text) };
    const calls = Array.isArray(turn["toolCalls"]) ? turn["toolCalls"] : [];
    return {
      kind: "calls",
      calls: calls.map((call, place) => {
        const record = isRecord(call) ? call : {};
        const pin = data.pins?.[callKey(found.key, index + 1, place + 1)];
        return {
          tool: typeof record["name"] === "string" ? record["name"] : "",
          args: shown((record["arguments"] ?? {}) as Json),
          result: pin ? shown(pin.output) : "",
          from: `${index + 1}.${place + 1}`,
        };
      }),
    };
  });
  const memory = (found.entry.memory ?? []).map(
    (message): MessageDraft => ({
      role: message.role,
      content:
        message.role === "user"
          ? typeof message.content === "string"
            ? message.content
            : shown(message.content)
          : answerText(message.content, text),
    }),
  );
  return { turns, memory, autoApprove: found.entry.autoApprove === true };
}

// ------------------------------------------------------------ checking

/** Each row's problem, in the order of the rows: the tool, its arguments, its result; a final answer; the end. */
export function answerProblems(
  draft: AnswerDraft,
  step: Step,
  tools: AnswerTools,
  result: Json | null,
): AnswerProblem[] {
  const problems: AnswerProblem[] = [];
  const text = answersInText(result);
  draft.turns.forEach((turn, index) => {
    if (turn.kind === "final") {
      if (!answerValue(turn.final, text))
        problems.push({ turn: index, field: "final", text: NOT_JSON });
      return;
    }
    turn.calls.forEach((call, place) => {
      const at = { turn: index, call: place };
      const tool = toolNamed(step, call.tool);
      if (!tool) {
        problems.push({ ...at, field: "tool", text: notATool(call.tool) });
        return;
      }
      const args = parsed(call.args);
      if (!args || !isRecord(args.value))
        problems.push({ ...at, field: "args", text: NOT_JSON });
      else {
        const { parameters } = toolFields(tool, tools);
        const missing = requiredOf(parameters).find(
          (name) => !(name in (args.value as Record_)),
        );
        if (missing)
          problems.push({
            ...at,
            field: "args",
            text: `${missing} is missing.`,
          });
      }
      // A call past the limit never runs: the agent fails first.
      if (index >= maxTurns(step)) return;
      if (!call.result.trim())
        problems.push({ ...at, field: "result", text: needsResult(call.tool) });
      else if (!parsed(call.result))
        problems.push({ ...at, field: "result", text: NOT_JSON });
    });
  });
  // An earlier answer fits the agent's output as its final answer does.
  draft.memory.forEach((message, index) => {
    if (message.role === "assistant" && !answerValue(message.content, text))
      problems.push({
        turn: 0,
        message: index,
        field: "memory",
        text: NOT_JSON,
      });
  });
  const last = draft.turns[draft.turns.length - 1];
  if (last && last.kind !== "final")
    problems.push({
      turn: draft.turns.length,
      field: "end",
      text: ENDS_EARLY,
      warning: true,
    });
  return problems;
}

// ------------------------------------------------------------ making turns

const callOfTool = (
  tool: Record_,
  tools: AnswerTools,
  filled: boolean,
): CallDraft => {
  const fields = toolFields(tool, tools);
  const made = filled ? sample(fields.result) : undefined;
  return {
    tool: String(tool["name"] ?? ""),
    args: shown(startingArgs(fields.parameters, filled)),
    result: made === undefined ? (filled ? "{}" : "") : shown(made),
    from: null,
  };
};

/**
 * Generate a sample: one turn per tool, each calling it with its required
 * fields filled and a result made from what it returns, then a final answer
 * made from the agent's output.
 */
export function sampleAnswer(
  step: Step,
  tools: AnswerTools,
  result: Json | null,
): AnswerDraft {
  const text = answersInText(result);
  const final = sample(result) ?? (text ? SAMPLE_ANSWER : {});
  return {
    turns: [
      ...toolsOf(step).map(
        (tool): TurnDraft => ({
          kind: "calls",
          calls: [callOfTool(tool, tools, true)],
        }),
      ),
      { kind: "final", final: answerText(final, text) },
    ],
    memory: [],
    autoApprove: false,
  };
}

/**
 * Add a turn: a call of the first tool, its required fields empty, before
 * the final answer; or, with `final` or an agent without tools, the final
 * answer the turns end without.
 */
export function addTurn(
  draft: AnswerDraft,
  step: Step,
  tools: AnswerTools,
  kind: "calls" | "final" = "calls",
  /** Where a calls turn goes: by default before the final answer, else at the end. */
  place?: number,
): AnswerDraft {
  const first = toolsOf(step)[0];
  const ends = draft.turns[draft.turns.length - 1]?.kind === "final";
  if (kind === "final" || !first)
    return ends
      ? draft
      : { ...draft, turns: [...draft.turns, { kind: "final", final: "" }] };
  const turn: TurnDraft = {
    kind: "calls",
    calls: [callOfTool(first, tools, false)],
  };
  const end = ends ? draft.turns.length - 1 : draft.turns.length;
  const at = place === undefined ? end : Math.max(0, Math.min(place, end));
  return {
    ...draft,
    turns: [...draft.turns.slice(0, at), turn, ...draft.turns.slice(at)],
  };
}

// ------------------------------------------------------------ saving

const pointer = (section: string, key: string) =>
  `/${section}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;
/** The call a pin's or a person's answer's key names: whose it is, its place ("2.1") and `.review` or "". */
const callAnswered = (
  of: string,
): { owner: string; place: string; suffix: string } | null => {
  const suffix = of.endsWith(".review") ? ".review" : "";
  const at = callOf(of.slice(0, of.length - suffix.length));
  return at
    ? { owner: at.agent, place: `${at.turn}.${at.call}`, suffix }
    : null;
};

/**
 * The test data with `draft` kept as `key`'s saved turns, in one change: the
 * turns; each call's result as its pin (an unchanged result keeps its pin as
 * it was, an edited or new one is stamped with the call's fingerprints of
 * now); the pins and person answers of calls that are gone removed, and
 * those of calls that moved under their new keys. The entry keeps where it
 * came from, and so does an edited result: data from a run stays run data.
 * Refused, naming the first, while a row has a problem.
 */
export function savedAnswer(
  data: StudioTestData,
  step: Step,
  key: string,
  draft: AnswerDraft,
  tools: AnswerTools,
  result: Json | null,
  now: string,
):
  | { data: StudioTestData; pointers: string[] }
  | ({ problem: string } & AnswerPlace) {
  const first = answerProblems(draft, step, tools, result).find(
    (problem) => !problem.warning,
  );
  if (first) {
    const { text, ...at } = first;
    return { problem: text, ...at };
  }
  const text = answersInText(result);
  // The turns the draft opened with, as `answerDraft` read them: an item's
  // own, else the step's for every item. Where they and their calls' pins
  // came from stays with them under any key.
  const held = answerEntry(data, key);
  const before = held?.entry;
  const provenance = before?.runId
    ? {
        runId: before.runId,
        runEnvironmentId: before.runEnvironmentId,
      }
    : {};
  const source = before?.source ?? "manual";
  const moves = new Map<string, string>();
  const pins: Record<string, PinEntry> = {};
  const turns = draft.turns.map((turn, index): { [key: string]: Json } => {
    if (turn.kind === "final")
      return { final: answerValue(turn.final, text)!.value };
    return {
      toolCalls: turn.calls.map((call, place) => {
        const at = `${index + 1}.${place + 1}`;
        if (call.from) moves.set(call.from, at);
        const args = parsed(call.args)!.value;
        // Past the limit a call keeps no result: the simulator refuses a
        // pin there, and the agent fails before it would read one.
        if (index >= maxTurns(step))
          return { name: call.tool, arguments: args };
        const output = parsed(call.result)!.value;
        const earlier =
          call.from && held
            ? data.pins?.[`${held.key}#${call.from}`]
            : undefined;
        const tool = toolNamed(step, call.tool)!;
        pins[`${key}#${at}`] =
          earlier && wireJson(earlier.output) === wireJson(output)
            ? earlier
            : stampedPin(
                output,
                earlier?.source ?? (before?.runId ? source : "manual"),
                callPrints(tool, { name: call.tool, arguments: args }),
                now,
                earlier?.runId
                  ? {
                      runId: earlier.runId,
                      runEnvironmentId: earlier.runEnvironmentId,
                    }
                  : provenance,
              );
        return { name: call.tool, arguments: args };
      }),
    };
  });
  const memory = draft.memory.map((message) => ({
    role: message.role,
    content:
      message.role === "user"
        ? (message.content as Json)
        : answerValue(message.content, text)!.value,
  }));
  const entry: AiTurnsEntry = {
    turns,
    ...(memory.length ? { memory } : {}),
    ...(draft.autoApprove ? { autoApprove: true } : {}),
    ...(before
      ? Object.fromEntries(
          (["configHash", "upstreamHash"] as const)
            .filter((name) => before[name])
            .map((name) => [name, before[name]]),
        )
      : {}),
    source,
    ...provenance,
  };
  // The calls of these turns, `key`'s own and those of every item that runs
  // the step's turns for want of its own (as `editTurns` moves them): a call
  // that stays keeps its answers under its new place, a call that is gone
  // takes them with it. `key`'s own results are the draft's.
  const moved = <T>(
    entries: Record<string, T> | undefined,
    own: (entry: T) => boolean,
  ): Record<string, T> => {
    const next: Record<string, T> = {};
    for (const [at, entry] of Object.entries(entries ?? {})) {
      const call = callAnswered(at);
      if (!call || !runsTurnsOf(data, key, call.owner)) next[at] = entry;
      else if (moves.has(call.place) && !(call.owner === key && own(entry)))
        next[`${call.owner}#${moves.get(call.place)}${call.suffix}`] = entry;
    }
    return next;
  };
  const keptPins = moved(data.pins, () => true);
  const humans = moved(data.humans, () => false);
  const next: StudioTestData = {
    ...data,
    updatedAt: now,
    aiTurns: { ...data.aiTurns, [key]: entry },
    pins: { ...keptPins, ...pins },
    humans,
  };
  if (!Object.keys(next.pins!).length) delete next.pins;
  if (!Object.keys(next.humans!).length) delete next.humans;
  return {
    data: next,
    pointers: [
      pointer("aiTurns", key),
      ...Object.keys(pins).map((pinKey) => pointer("pins", pinKey)),
    ],
  };
}

// ------------------------------------------------------------ Execute's stops

/** What a blocked Execute says about an agent's test answer, and the row its one action opens. */
export interface AnswerStop {
  title: string;
  detail: string | null;
  action: string;
  /** What leads the sentence: a person for a review or a question, a failure for turns that don't fit. */
  icon: "info" | "user" | "failCircle";
  /** Generate a sample is offered beside the action. */
  sample?: true;
  /** The action opens the agent's Limits, not Test answer. */
  limits?: true;
  /** A line after the detail: what changed since that Execute. */
  note?: string;
  /** The action is Execute step again. */
  execute?: true;
  at: AnswerPlace;
}
const KEY = /^(.+?)#([1-9][0-9]*)(?:\.([1-9][0-9]*))?(\.review)?$/;
const assignmentOf = (value: unknown): string | null =>
  isRecord(value) && typeof value["assignment"] === "string"
    ? value["assignment"]
    : null;

/** The stop of a blocked Execute at one of `step`'s turns, calls or reviews; null for any other stop. */
export function answerStop(
  blocked: Pick<Blocked, "reason" | "nodeId" | "instanceKey">,
  step: Step,
  data: StudioTestData,
): AnswerStop | null {
  if (blocked.nodeId !== step.id) return null;
  const match = KEY.exec(blocked.instanceKey);
  if (!match || instanceStep(match[1]!) !== step.id) return null;
  const agent = match[1]!;
  const turn = Number(match[2]) - 1;
  const call = match[3] ? Number(match[3]) - 1 : null;
  const saved = answerEntry(data, agent)?.entry.turns ?? [];
  if (call === null) {
    if (blocked.reason !== "missing_mock") return null;
    // The first turn has no answer: the simulator found no saved turns.
    return turn === 0
      ? {
          title: `${step.id} has no test answer.`,
          detail: "Say what the model does, turn by turn.",
          action: "Add a turn",
          icon: "info",
          sample: true,
          at: { turn: 0, field: "add" },
        }
      : {
          title: ENDS_EARLY,
          detail: null,
          action: `Add turn ${turn + 1}`,
          icon: "info",
          at: { turn, field: "final" },
        };
  }
  const calls = saved[turn]?.["toolCalls"];
  const named = Array.isArray(calls) ? calls[call] : undefined;
  const name =
    isRecord(named) && typeof named["name"] === "string" ? named["name"] : "";
  const tool = toolNamed(step, name);
  const at = { turn, call };
  if (match[4]) {
    if (blocked.reason !== "human") return null;
    const who = assignmentOf(tool?.["review"]) ?? assignmentOf(step["review"]);
    return {
      title: `${name} waits for a review.`,
      detail: who ? `In a real run, ${who} would review it.` : null,
      action: "Approve reviews",
      icon: "user",
      at: { ...at, field: "approve" },
    };
  }
  if (blocked.reason === "human") {
    const who = assignmentOf(tool?.["human"]);
    return {
      title: `${name} waits for an answer.`,
      detail: who ? `In a real run, ${who} would answer it.` : null,
      action: `Answer ${name}`,
      icon: "user",
      at: { ...at, field: "result" },
    };
  }
  if (blocked.reason !== "missing_mock") return null;
  return {
    title: needsResult(name),
    detail: null,
    action: "Add the result",
    icon: "info",
    at: { ...at, field: "result" },
  };
}

/** Refusals of mocks that may name no place: an agent's own turns may be why. */
const MOCK_REFUSALS = new Set(["WV-DEBUG-MOCK-OUTPUT", "WV-DEBUG-MOCK-KEY"]);
/**
 * Refusals whose pointer at an agent's turns says they are what was refused:
 * a mock that doesn't fit, turns no schema of the agent classifies (a call
 * to a tool it doesn't have), or a value too large or deep to check.
 */
const TURNS_REFUSALS = new Set([
  ...MOCK_REFUSALS,
  "WV-SCHEMA-CLASSIFICATION",
  "WV-SCHEMA-RESOURCE_LIMIT",
]);
/**
 * Whether a refusal of Execute is about the saved turns at `held`: `named`
 * when it points at them with a code for a value that couldn't be used or
 * checked; `unnamed` when a mock was refused with no place named, so they
 * may be why. Null otherwise: a secret, or another step's data, keeps the
 * platform's own words.
 */
export function refusedTurns(
  code: string | undefined,
  paths: readonly string[] | undefined,
  held: string | null,
): "named" | "unnamed" | null {
  if (!code) return null;
  if (!paths?.length) return MOCK_REFUSALS.has(code) ? "unnamed" : null;
  if (!held || !TURNS_REFUSALS.has(code)) return null;
  const turns = `/scripts${pointer("aiTurns", held)}`;
  return paths.some((path) => path === turns || path.startsWith(`${turns}/`))
    ? "named"
    : null;
}

/** A stop that may open Test answer on no row, or open the agent's Limits. */
export type ShownStop = Omit<AnswerStop, "at"> & { at: AnswerPlace | null };

/** The agent used every turn its limit allows without a final answer: Open Limits. */
export function limitStop(step: Step): ShownStop {
  return {
    title: "The agent reached its limit of turns.",
    detail: `It made ${maxTurns(step)} turns without a final answer.`,
    action: "Open Limits",
    icon: "failCircle",
    at: null,
    limits: true,
  };
}

/** Whether every mock the test data gives an Execute is `key`'s Test answer: its turns and its calls' results. */
function onlyAnswerMocks(data: StudioTestData, key: string): boolean {
  const step = instanceStep(key);
  const own = (entry: string) => entry === key || entry === step;
  return (
    Object.keys(data.aiTurns ?? {}).every(own) &&
    Object.keys(data.pins ?? {}).every((pin) => {
      const call = callOf(pin);
      return !!call && own(call.agent);
    }) &&
    !Object.keys(data.workflows ?? {}).length
  );
}

/**
 * What Execute says when it refuses test data about an agent with saved
 * turns, only when they are what it refused. Turns that call tools past the
 * limit: the limit. A call of a tool the agent doesn't have: that turn. A
 * call that misses an argument: check each turn, opening that call. Nothing
 * Studio can see, when the refusal `named` the turns or they and their
 * results are all the request mocks: check each turn. Otherwise null, and
 * the platform's own words stand.
 */
export function answerMisfit(
  data: StudioTestData,
  step: Step,
  key: string,
  tools: AnswerTools,
  result: Json | null,
  /** The refusal names the agent's saved turns as what it refused. */
  named = false,
): ShownStop | null {
  const found = answerEntry(data, key);
  if (!found) return null;
  const draft = answerDraft(data, key, result);
  const calling = draft.turns.filter((turn) => turn.kind === "calls").length;
  if (calling > maxTurns(step)) return limitStop(step);
  const problems = answerProblems(draft, step, tools, result);
  const title = "The saved turns don't fit this agent.";
  const check = "Check each turn's tool and arguments.";
  const unknown = problems.find((problem) => problem.field === "tool");
  const turn = unknown ? draft.turns[unknown.turn] : undefined;
  const name =
    turn?.kind === "calls" ? turn.calls[unknown!.call ?? 0]?.tool : undefined;
  if (unknown && name !== undefined)
    return {
      title,
      detail: `Turn ${unknown.turn + 1} calls ${name}, which isn't one of its tools.`,
      action: `Open turn ${unknown.turn + 1}`,
      icon: "failCircle",
      at: { turn: unknown.turn, call: unknown.call, field: "tool" },
    };
  const argument = problems.find((problem) => problem.field === "args");
  if (argument)
    return {
      title,
      detail: check,
      action: "Open Test answer",
      icon: "failCircle",
      at: { turn: argument.turn, call: argument.call, field: "args" },
    };
  return named || onlyAnswerMocks(data, found.key)
    ? {
        title,
        detail: check,
        action: "Open Test answer",
        icon: "failCircle",
        at: null,
      }
    : null;
}

/** What the last Execute said about an agent: why it stopped, failed or was refused, and where. */
export interface StopNotice {
  reason: Blocked["reason"] | null;
  instanceKey?: string;
  code?: string;
  paths?: string[];
  /** The agent's limit of turns when it was executed. */
  turns?: number;
}
/**
 * The stop the agent `step` shows for an Execute, as its Output pane and
 * step details' announcement give it; null when the platform's own words
 * stand. `key` is where its answer is kept (the item picked in a loop).
 */
export function agentStopOf(
  notice: StopNotice,
  step: Step,
  data: StudioTestData,
  key: string,
  tools: AnswerTools,
  result: Json | null,
): ShownStop | null {
  // The stop explains that Execute: the agent with the limit it ran with.
  const now = maxTurns(step);
  const ranWith = notice.turns ?? now;
  const ran =
    ranWith === now
      ? step
      : ({
          ...step,
          limits: {
            ...(isRecord(step["limits"]) ? step["limits"] : {}),
            maxIterations: ranWith,
          },
        } as Step);
  const stop = stopOfRun(notice, ran, data, key, tools, result);
  if (!stop?.limits || ranWith === now) return stop;
  // Turns changed since: the limit stop stays, and Execute step tries the new one.
  const { limits: _opens, ...rest } = stop;
  return {
    ...rest,
    note: `You changed Turns to ${now}. Execute step to try the new limit.`,
    action: "Execute step",
    execute: true,
  };
}
function stopOfRun(
  notice: StopNotice,
  step: Step,
  data: StudioTestData,
  key: string,
  tools: AnswerTools,
  result: Json | null,
): ShownStop | null {
  // The simulated agent used every turn its limit allows.
  if (notice.code === "WV-AGENT-ITERATIONS") return limitStop(step);
  const refused =
    !notice.reason && !notice.instanceKey
      ? refusedTurns(
          notice.code,
          notice.paths,
          answerEntry(data, key)?.key ?? null,
        )
      : null;
  if (refused)
    return answerMisfit(data, step, key, tools, result, refused === "named");
  if (!notice.reason || !notice.instanceKey) return null;
  return answerStop(
    { reason: notice.reason, nodeId: step.id, instanceKey: notice.instanceKey },
    step,
    data,
  );
}
/** A stop as a screen reader hears it: the sentence, then why. */
export const stopWords = (stop: ShownStop): string =>
  stop.detail ? `${stop.title} ${stop.detail}` : stop.title;
