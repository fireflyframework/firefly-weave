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
// The review card of an AI agent's call in My tasks. Only the task's key
// says it is one, as the platform reads it (`parse_agent_key`): a workflow's
// own human task can copy any input into its context, `aiWritten` included.
// The card reads the context as the platform writes it (`review_intent`,
// `_HumanTarget.intent`): what the call does to data first, in words, then
// the tool, then the arguments the model wrote, each as plain text. Internal
// values (the input's digest) never show. What the platform hid, and which
// arguments the tool doesn't declare, come only from the lists the platform
// adds to the task (`stored_review_context`), never from a value's text.
import { escapeCharacters, shownText } from "../editor/agents/agent-log-model";
import { canonicalJson } from "../forms/core/json";
import type { Schema } from "../task-schema";

/** What a call does to data, as the card and the list say it. */
export interface EffectWords {
  words: string;
  /** The list's shorter words: "Changes data", "May change data" or "Read only". */
  list: string;
  /** A read-only call is neutral; every other effect is a warning. */
  tone: "warning" | "neutral";
}
export interface ReviewArgument {
  name: string;
  /** The value as text: a string as written, anything else as its JSON. */
  value: string;
  /** The workflow set it, not the model. */
  fixed: boolean;
  /**
   * The platform left the value out: a secret field, or text that looks like
   * a secret. Read only from the platform's list, never from the value: a
   * model can write "[redacted]" itself.
   */
  hidden: boolean;
  /** The platform hid something inside the value; the rest shows. */
  partlyHidden: boolean;
  /** The tool's schema doesn't declare this argument: the model added it. */
  undeclared: boolean;
}
export interface AgentReviewCard {
  /** A call to review, or a question a person answers. */
  kind: "review" | "question";
  /** What the call does to data; a question changes nothing. */
  effect: EffectWords | null;
  tool: string;
  /**
   * The workflow a workflow tool runs, or else the tool's description, then
   * "The call waits for you."; "" for a question.
   */
  lead: string;
  /** The lead without "The call waits for you.": the workflow line or the tool's description, as text. */
  description: string;
  arguments: ReviewArgument[];
  /** The platform hid the whole input: nothing of what the call sends shows here. */
  allHidden: boolean;
  /**
   * The task carries the platform's lists of what it hid. Without them (an
   * older task, or a stored call the platform couldn't match) the card can't
   * tell what was hidden.
   */
  listed: boolean;
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  !!value && typeof value === "object" && !Array.isArray(value);
/**
 * The platform's mark for a value it left out. A model can write it too, so
 * only a whole input equal to it counts on a task without the platform's
 * lists: the platform checks that a call's input is an object first.
 */
const REDACTED = "[redacted]";
/** The platform's lists of JSON pointers into the shown value ("" is all of it). */
interface Marks {
  hidden: ReadonlySet<string>;
  partlyHidden: ReadonlySet<string>;
  undeclared: ReadonlySet<string>;
}
/** A list of the platform's pointers, or an empty one for anything else. */
const pointers = (value: unknown): ReadonlySet<string> =>
  new Set(
    Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [],
  );
/** The task's lists, or null for a task older than them. */
function marksOf(context: Json): Marks | null {
  if (!Array.isArray(context["hidden"])) return null;
  return {
    hidden: pointers(context["hidden"]),
    partlyHidden: pointers(context["partlyHidden"]),
    undeclared: pointers(context["undeclared"]),
  };
}
/** A top-level field's JSON pointer, as the platform writes it. */
const pointer = (name: string) =>
  `/${name.replace(/~/g, "~0").replace(/\//g, "~1")}`;
/** Whether the platform hid the whole value, from its list or, on an older task, the whole input's mark. */
const wholeHidden = (value: unknown, marks: Marks | null) =>
  marks ? marks.hidden.has("") : value === REDACTED;
/** A turn or a call of an agent: digit-first numbers, as the platform writes them. */
const TURN = "[1-9][0-9]{0,3}";
const AGENT_KEY = new RegExp(`^[^#~]+#${TURN}(?:\\.(${TURN})(\\.review)?)?$`);

/**
 * What an agent's task key asks of a person: `assistant#1.2.review` reviews
 * call 2 of turn 1, `assistant#1.2` answers that call's question. Null for
 * any other key, a turn's included.
 */
export function agentTaskKind(key: unknown): "review" | "question" | null {
  const match = typeof key === "string" ? AGENT_KEY.exec(key) : null;
  if (!match?.[1]) return null;
  return match[2] ? "review" : "question";
}

/**
 * The effect's words: never "safe to repeat" or "not repeatable". A
 * workflow, and any effect Studio doesn't know, may change data.
 */
export function effectWords(sideEffect: unknown): EffectWords {
  switch (sideEffect) {
    case "non_idempotent":
      return {
        words: "Changes data · never retried automatically",
        list: "Changes data",
        tone: "warning",
      };
    case "idempotent":
    case "idempotency_key":
      return {
        words: "Changes data · may be retried automatically",
        list: "Changes data",
        tone: "warning",
      };
    case "read_only":
      return {
        words: "Read only · may still send data to the system it calls",
        list: "Read only",
        tone: "neutral",
      };
    default:
      return {
        words: "May change data",
        list: "May change data",
        tone: "warning",
      };
  }
}

function argument(
  name: string,
  value: unknown,
  fixed: boolean,
  hidden: boolean,
  partlyHidden = false,
  undeclared = false,
): ReviewArgument {
  return {
    name: shownText(name),
    value: hidden
      ? "Hidden by the platform"
      : typeof value === "string"
        ? shownText(value)
        : escapeCharacters(JSON.stringify(value) ?? ""),
    fixed,
    hidden,
    partlyHidden: !hidden && partlyHidden,
    undeclared,
  };
}
function argumentsOf(
  value: unknown,
  fixed: readonly unknown[],
  marks: Marks | null,
): ReviewArgument[] {
  // The platform hides a whole value it couldn't classify field by field.
  if (!isRecord(value))
    return value === undefined
      ? []
      : [
          argument(
            "Arguments",
            value,
            false,
            wholeHidden(value, marks),
            !!marks?.partlyHidden.has(""),
          ),
        ];
  return Object.entries(value).map(([name, item]) => {
    const at = pointer(name);
    return argument(
      name,
      item,
      fixed.includes(name),
      !!marks?.hidden.has(at),
      !!marks?.partlyHidden.has(at),
      !!marks?.undeclared.has(at),
    );
  });
}

/**
 * The workflow a workflow tool's call runs, as the platform names the
 * version it pinned (`notify-team@1.2.0`): "notify-team 1.2.0". Null when
 * the platform sends no such name, as one older than the field does.
 */
function workflowWords(reference: unknown): string | null {
  if (typeof reference !== "string") return null;
  const at = reference.lastIndexOf("@");
  if (at <= 0 || at === reference.length - 1) return null;
  return `${shownText(reference.slice(0, at))} ${shownText(reference.slice(at + 1))}`;
}

/**
 * The card of an agent's task: a review of a tool's call, or a question a
 * person tool asks, as the task's key says. Null for any other task.
 */
export function agentReview(task: unknown): AgentReviewCard | null {
  if (!isRecord(task)) return null;
  const kind = agentTaskKind(task["instance_key"]);
  const context = task["context"];
  if (!kind || !isRecord(context)) return null;
  const tool = typeof context["tool"] === "string" ? context["tool"] : "";
  if (!tool) return null;
  const marks = marksOf(context);
  if (kind === "question")
    return {
      kind: "question",
      effect: null,
      tool: shownText(tool),
      lead: "",
      description: "",
      arguments: argumentsOf(context["question"], [], marks),
      allHidden: wholeHidden(context["question"], marks),
      listed: marks !== null,
    };
  const description =
    typeof context["description"] === "string" ? context["description"] : "";
  const workflow = workflowWords(context["workflow"]);
  const lead = workflow
    ? `Runs the workflow ${workflow}.`
    : description && shownText(description);
  return {
    kind: "review",
    effect: effectWords(context["sideEffect"]),
    tool: shownText(tool),
    lead: `${lead ? `${lead} ` : ""}The call waits for you.`,
    description: lead || "",
    arguments: argumentsOf(
      context["arguments"],
      Array.isArray(context["fixed"]) ? context["fixed"] : [],
      marks,
    ),
    allHidden: wholeHidden(context["arguments"], marks),
    listed: marks !== null,
  };
}

/** "1 argument" or "2 arguments". */
const argumentsWord = (count: number) =>
  `${count} argument${count === 1 ? "" : "s"}`;
/** "part of 1 argument", "parts of 2 arguments". */
const partsOf = (count: number) =>
  `${count === 1 ? "part" : "parts"} of ${argumentsWord(count)}`;
/** After a count of hidden arguments: "part of another", "parts of 2 others". */
const partsOfOthers = (count: number) =>
  count === 1 ? "part of another" : `parts of ${count} others`;
/** The sentence when the platform hid the whole input. */
const ALL_HIDDEN =
  "The platform hid this call's arguments, so you can't see what it sends.";

/** How many arguments the platform hid, wholly or in part, as its lists say. */
function hiddenCounts(card: AgentReviewCard) {
  return {
    hidden: card.arguments.filter((item) => item.hidden).length,
    partly: card.arguments.filter((item) => item.partlyHidden).length,
  };
}

/**
 * The one warning line under the arguments' header, so a flagged row never
 * hides below a long value: what the tool doesn't declare, then what the
 * platform hid, one sentence each. It counts the rows' marks, which only the
 * platform's lists set, so a task older than the lists says nothing. ""
 * when nothing is flagged.
 */
export function reviewWarning(card: AgentReviewCard): string {
  const undeclared = card.arguments.filter((item) => item.undeclared).length;
  const { hidden, partly } = hiddenCounts(card);
  const lines: string[] = [];
  if (undeclared)
    lines.push(
      undeclared === 1
        ? "1 argument isn't a field of this tool."
        : `${undeclared} arguments aren't fields of this tool.`,
    );
  if (card.allHidden) lines.push(ALL_HIDDEN);
  else if (hidden && partly)
    lines.push(
      `The platform hid ${argumentsWord(hidden)} and ${partsOfOthers(partly)}.`,
    );
  else if (hidden) lines.push(`The platform hid ${argumentsWord(hidden)}.`);
  else if (partly) lines.push(`The platform hid ${partsOf(partly)}.`);
  return lines.join(" ");
}

/**
 * Whether every argument shows whole: only then do they run "exactly" as
 * shown. A task without the platform's lists never knows, so never.
 */
const allShown = (card: AgentReviewCard) => {
  const { hidden, partly } = hiddenCounts(card);
  return card.listed && !card.allHidden && !hidden && !partly;
};

/** A long value's button: its length in characters, as a person counts them. */
export function showAllLabel(value: string): string {
  const characters = new Intl.NumberFormat("en-US").format([...value].length);
  return `Show all ${characters} characters`;
}

/** Whether an answer reached an end the platform won't change. */
export function answerSettled(state: AnswerState | null): boolean {
  return (
    !!state &&
    ["sent", "other", "taken", "expired", "ended"].includes(state.kind)
  );
}

/** The card's lead: the call waits until its answer is over, then only the tool's description. */
export function leadFor(
  card: AgentReviewCard,
  state: AnswerState | null,
): string {
  return answerSettled(state) ? card.description : card.lead;
}

/** What approving runs: "exactly these arguments" only when every one shows whole. */
export function approvalLine(card: AgentReviewCard): string {
  if (card.allHidden)
    return `Approving runs ${card.tool} with arguments you can't see here.`;
  if (allShown(card))
    return `Approving runs ${card.tool} with exactly these arguments.`;
  return card.listed
    ? `Approving runs ${card.tool} with these arguments, including the parts you can't see.`
    : `Approving runs ${card.tool} with these arguments, including any parts the platform hid.`;
}

/**
 * Where an answer to an agent's task stands: `unknown` while Studio reads
 * the task again after no answer came, `unread` when it couldn't read it
 * either, then what the task says, or the platform's refusal.
 */
export type AnswerState =
  | { kind: "sending" }
  | { kind: "unknown" }
  | { kind: "unread" }
  | { kind: "waiting" }
  | { kind: "sent"; decision: string; first: boolean }
  | { kind: "other" }
  | { kind: "taken" }
  | { kind: "expired" }
  | { kind: "ended" }
  | { kind: "refused"; reason: string };

/**
 * What a task read again says about the answer: the decision the platform
 * recorded (never the button last pressed), someone else's, or that the
 * task is over or still waits.
 */
export function readAnswer(
  task: unknown,
  me: unknown,
  pressed: string,
  /** A question's last answer sent: the first answer was used when the recorded one differs. */
  sent?: unknown,
): AnswerState {
  const record = isRecord(task) ? task : {};
  switch (record["status"]) {
    case "completed": {
      if (!me || record["decision_actor_id"] !== me) return { kind: "other" };
      const output = isRecord(record["output"]) ? record["output"] : {};
      const decision =
        typeof output["decision"] === "string" ? output["decision"] : pressed;
      const first =
        decision !== pressed ||
        (sent !== undefined &&
          canonicalJson(output["data"] ?? null) !== canonicalJson(sent));
      return { kind: "sent", decision, first };
    }
    case "expired":
      return { kind: "expired" };
    case "cancelled":
      return { kind: "ended" };
    case "claimed":
      // Reassigned: another person answers it now, so this answer can't be sent.
      return record["claimant_id"] && record["claimant_id"] !== me
        ? { kind: "taken" }
        : { kind: "waiting" };
    default:
      return { kind: "waiting" };
  }
}

/**
 * What a task read after the platform refused an answer (409: nothing
 * changed) says: the state it found, the first answer included, and the
 * refusal only while the task still waits.
 */
export function answerAfterRefusal(
  task: unknown,
  me: unknown,
  pressed: string,
  reason: string,
  sent?: unknown,
): AnswerState {
  const found = readAnswer(task, me, pressed, sent);
  return found.kind === "waiting" ? { kind: "refused", reason } : found;
}

/**
 * What a task read after "Task or workflow deadline has elapsed" says: the
 * platform sends it for an expired review and for a run that ended, so the
 * read tells them apart, and the review expired while it still shows waiting.
 */
export function answerAfterExpiry(
  task: unknown,
  me: unknown,
  pressed: string,
  sent?: unknown,
): AnswerState {
  const found = readAnswer(task, me, pressed, sent);
  return found.kind === "waiting" ? { kind: "expired" } : found;
}

/** "You aren't…" reads "you aren't…" inside a sentence, with its period. */
const clause = (reason: string) => {
  const text = reason.trim().replace(/\.$/, "");
  const lower = /^[A-Z][a-z]/.test(text)
    ? text.charAt(0).toLowerCase() + text.slice(1)
    : text;
  return `${lower}.`;
};

/** The sentences an answer's state shows on the card, in order; [] for none. */
export function answerWords(
  state: AnswerState,
  card: AgentReviewCard,
  comment: string,
): string[] {
  const review = card.kind === "review";
  switch (state.kind) {
    case "unknown":
      return [
        "Studio doesn't know whether your answer arrived.",
        "Reading the task again…",
      ];
    case "unread":
      return [
        "Studio doesn't know whether your answer arrived.",
        "It couldn't read the task again either.",
      ];
    case "waiting":
      return review
        ? [
            "This review is still waiting for an answer.",
            "Your comment is kept. Approve or reject again.",
          ]
        : [
            "This question is still waiting for an answer.",
            "Your answer is kept. Send it again.",
          ];
    case "sent": {
      const first = state.first ? ["Your first answer was used."] : [];
      if (!review)
        return [
          `Answered ${card.tool}.`,
          "The agent reads your answer.",
          ...first,
        ];
      if (state.decision === "reject")
        return [
          `Rejected ${card.tool}.`,
          comment.trim()
            ? "The agent reads your comment."
            : "The agent is told.",
          ...first,
        ];
      return [
        `Approved ${card.tool}.`,
        // Never "exactly these arguments" when any part of them didn't show.
        ...(allShown(card)
          ? ["The call runs with exactly these arguments."]
          : []),
        ...first,
      ];
    }
    case "other":
      return [
        `Someone else already answered this ${review ? "review" : "question"}.`,
        "Your answer wasn't used.",
      ];
    case "taken":
      return [
        `Someone else has this ${review ? "review" : "question"} now.`,
        "Your answer wasn't used.",
      ];
    case "expired":
      return review
        ? [
            "This review expired.",
            "The agent was told that nobody reviewed the call.",
          ]
        : [
            "This question expired.",
            "The agent was told that nobody answered.",
          ];
    case "ended":
      return [
        "The run ended.",
        `There is nothing left to ${review ? "review" : "answer"}.`,
      ];
    case "refused":
      return [
        "Couldn't send your answer.",
        `The platform refused it: ${clause(state.reason)}`,
      ];
    default:
      return [];
  }
}

/**
 * A review's form as the card shows it: the comment says the model reads it
 * when you reject. A question's form is the workflow author's, unchanged.
 */
export function reviewFormSchema(card: AgentReviewCard, form: Schema): Schema {
  const comment = form.properties?.["comment"];
  if (card.kind !== "review" || !comment) return form;
  return {
    ...form,
    properties: {
      ...form.properties,
      comment: {
        ...comment,
        description: "The model reads it when you reject.",
      },
    },
  };
}

/** A question's required fields left empty, each with "Choose an answer." under it. */
export function missingAnswers(
  card: AgentReviewCard,
  form: Schema,
  data: Record<string, unknown>,
): Record<string, string> {
  if (card.kind !== "question") return {};
  return Object.fromEntries(
    (form.required ?? [])
      .filter((name) => data[name] === undefined || data[name] === "")
      .map((name) => [name, "Choose an answer."]),
  );
}
