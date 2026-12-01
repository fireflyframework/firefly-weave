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
// values (the input's digest) never show.
import { escapeCharacters, shownText } from "../editor/agents/agent-log-model";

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
  /** A value the platform left out: a secret field, or text that looks like a secret. */
  hidden: boolean;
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
  arguments: ReviewArgument[];
  /** The platform hid the whole input: nothing of what the call sends shows here. */
  allHidden: boolean;
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  !!value && typeof value === "object" && !Array.isArray(value);
/** The platform's mark for a value it left out. */
const REDACTED = "[redacted]";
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

function argument(name: string, value: unknown, fixed: boolean) {
  const hidden = value === REDACTED;
  return {
    name: shownText(name),
    value: hidden
      ? "Hidden by the platform"
      : typeof value === "string"
        ? shownText(value)
        : escapeCharacters(JSON.stringify(value) ?? ""),
    fixed,
    hidden,
  };
}
function argumentsOf(value: unknown, fixed: readonly unknown[]) {
  // The platform hides a whole value it couldn't classify field by field.
  if (!isRecord(value))
    return value === undefined ? [] : [argument("Arguments", value, false)];
  return Object.entries(value).map(([name, item]) =>
    argument(name, item, fixed.includes(name)),
  );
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
  if (kind === "question")
    return {
      kind: "question",
      effect: null,
      tool: shownText(tool),
      lead: "",
      arguments: argumentsOf(context["question"], []),
      allHidden: context["question"] === REDACTED,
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
    arguments: argumentsOf(
      context["arguments"],
      Array.isArray(context["fixed"]) ? context["fixed"] : [],
    ),
    allHidden: context["arguments"] === REDACTED,
  };
}

/** What approving runs: never "exactly these arguments" when none of them show. */
export function approvalLine(card: AgentReviewCard): string {
  return card.allHidden
    ? `Approving runs ${card.tool} with arguments you can't see here.`
    : `Approving runs ${card.tool} with exactly these arguments.`;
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
): AnswerState {
  const record = isRecord(task) ? task : {};
  switch (record["status"]) {
    case "completed": {
      if (!me || record["decision_actor_id"] !== me) return { kind: "other" };
      const output = isRecord(record["output"]) ? record["output"] : {};
      const decision =
        typeof output["decision"] === "string" ? output["decision"] : pressed;
      return { kind: "sent", decision, first: decision !== pressed };
    }
    case "expired":
      return { kind: "expired" };
    case "cancelled":
      return { kind: "ended" };
    default:
      return { kind: "waiting" };
  }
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
      if (!review) return [];
      const first = state.first ? ["Your first answer was used."] : [];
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
        // Never "exactly these arguments" when none of them showed.
        ...(card.allHidden
          ? []
          : ["The call runs with exactly these arguments."]),
        ...first,
      ];
    }
    case "other":
      return review
        ? [
            "Someone else already answered this review.",
            "Your answer wasn't used.",
          ]
        : [];
    case "expired":
      return review
        ? [
            "This review expired.",
            "The agent was told that nobody reviewed the call.",
          ]
        : [];
    case "ended":
      return review
        ? ["The run ended.", "There is nothing left to review."]
        : [];
    case "refused":
      return [
        "Couldn't send your answer.",
        `The platform refused it: ${clause(state.reason)}`,
      ];
    default:
      return [];
  }
}
