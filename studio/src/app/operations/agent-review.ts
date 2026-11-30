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
// The review card of an AI agent's call in My tasks, read from the task's
// context as the platform writes it (`review_intent`, `_HumanTarget.intent`):
// what the call does to data first, in words, then the tool, then the
// arguments the model wrote, each as plain text. Internal values (the
// input's digest) never show.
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
  /** A secret field the platform left out. */
  hidden: boolean;
}
export interface AgentReviewCard {
  /** A call to review, or a question a person answers. */
  kind: "review" | "question";
  /** What the call does to data; a question changes nothing. */
  effect: EffectWords | null;
  tool: string;
  /** The tool's description, then "The call waits for you."; "" for a question. */
  lead: string;
  arguments: ReviewArgument[];
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  !!value && typeof value === "object" && !Array.isArray(value);
/** The platform's mark for a value it left out. */
const REDACTED = "[redacted]";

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
      ? "Hidden (secret field)"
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
 * The card of a task an AI model wrote: a review of a tool's call, or a
 * question a person tool asks. Null for any other task.
 */
export function agentReview(context: unknown): AgentReviewCard | null {
  if (!isRecord(context) || context["aiWritten"] !== true) return null;
  const tool = typeof context["tool"] === "string" ? context["tool"] : "";
  if (!tool) return null;
  if ("question" in context)
    return {
      kind: "question",
      effect: null,
      tool: shownText(tool),
      lead: "",
      arguments: argumentsOf(context["question"], []),
    };
  const description =
    typeof context["description"] === "string" ? context["description"] : "";
  return {
    kind: "review",
    effect: effectWords(context["sideEffect"]),
    tool: shownText(tool),
    lead: `${description ? `${shownText(description)} ` : ""}The call waits for you.`,
    arguments: argumentsOf(
      context["arguments"],
      Array.isArray(context["fixed"]) ? context["fixed"] : [],
    ),
  };
}
