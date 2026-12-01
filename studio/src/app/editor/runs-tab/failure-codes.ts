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
// The banner of an AI agent that failed in a run: what happened (the
// platform's sentence for the code), why, the code, and the one action that
// opens where it is fixed. The platform's error holds only its code, so the
// values in "why" come from what the run itself recorded: the limits of the
// version it ran, its agent log (turns, tokens, calls, model), its input,
// its environment and the AI connection its activation bound. A value the
// run doesn't hold leaves out the part that needs it; none is guessed.
import type { Step } from "../../model";
import type { RunViewsApi } from "../../operate/run-contracts";
import {
  readAgentLog,
  type AgentCall,
  type AgentLog,
} from "../agents/agent-log-api";
import { callOf } from "../agents/agent-calls";
import { showsNothing } from "../agents/agent-memory";
import { escapeCharacters, shownText } from "../agents/agent-log-model";
import type { ConnectionsApi } from "../connections/connections-api";
import { AI_CONNECTOR } from "../ndv/kinds/ai-task-model";
import { PLATFORM_FAILURES } from "../state/failure-codes";
import { instanceStep } from "../state/instance-keys";

/** OpenAI's own API, a hosted provider; any other address is a server someone runs. */
const OPENAI_ORIGIN = "https://api.openai.com";

/** What the banner reads of a run once: the activation's agent log and the AI connection it bound. */
export interface FailureReads {
  log: AgentLog | null;
  connection: FailureConnection | null;
}
/**
 * Reads the agent log of the activation at `key` and names the AI
 * connection revision the run bound; a read that fails or finds nothing
 * leaves that part null, and the banner leaves out what needs it.
 */
export async function readFailureFacts(
  runs: RunViewsApi,
  connections: ConnectionsApi,
  runId: string,
  key: string,
  revision: string | null,
): Promise<FailureReads> {
  const [log, connection] = await Promise.all([
    readAgentLog(runs, runId, key).then(
      (page) =>
        page.items.find(
          (item): item is AgentLog =>
            !("unfit" in item) && item.instance_key === key,
        ) ?? null,
      () => null,
    ),
    revision
      ? connections.bindable(AI_CONNECTOR).then(
          (items) => {
            // Only the exact revision the run bound counts: once someone
            // edits that connection, its revision changes and the banner
            // drops its name and Open connection rather than guess.
            const found = items.find((item) => item.revisionId === revision);
            return found
              ? {
                  id: found.connectionId,
                  name: found.name,
                  hosted: found.origin === OPENAI_ORIGIN,
                }
              : null;
          },
          () => null,
        )
      : Promise.resolve(null),
  ]);
  return { log, connection };
}

/** The AI connection the run's activation bound for the agent. */
export interface FailureConnection {
  /** Its connection ID, which Connections opens. */
  id: string;
  name: string;
  /** A hosted provider (OpenAI's own API), not a server someone runs. */
  hosted: boolean;
}
/** What the run recorded about the agent that failed. */
export interface AgentFailureFacts {
  /** The code the run stopped the agent with. */
  code: string;
  /** The agent as the version the run used defines it; null when Studio couldn't read that version. */
  step: Step | null;
  /** The activation's agent log; null until it is read, or when it can't be. */
  log: AgentLog | null;
  /** The model the agent ran; null when the run doesn't say. */
  model: string | null;
  /** The run's input. */
  input: unknown;
  /** The run's environment, by name; "" when unknown. */
  environment: string;
  connection: FailureConnection | null;
  /** The person may manage connections in this environment. */
  manageConnections: boolean;
  /**
   * The agent's call whose WV-TASK-AMBIGUOUS incident is open, by its
   * instance key (`assistant#2.1`); null when none. The agent keeps running
   * while it is open, so the banner shows from the incident itself.
   */
  held: string | null;
}
/** Where the banner's action goes. */
export type FailureAction =
  | { kind: "limits"; field: "maxIterations" | "maxTotalTokens" }
  | { kind: "log" }
  | { kind: "turn"; turn: number }
  | { kind: "memory" }
  | { kind: "operate" }
  | { kind: "model" }
  | { kind: "connection"; connection: string };
export interface AgentFailureView {
  title: string;
  /** Why; "" when the run holds none of the values it needs. */
  detail: string;
  code: string;
  action: { label: string; does: FailureAction } | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const count = (n: number) => n.toLocaleString("en-US");
const plural = (n: number, noun: string) =>
  `${count(n)} ${noun}${n === 1 ? "" : "s"}`;

/** A whole number the run's version set for one of the agent's limits; null when it didn't. */
function limit(step: Step | null, field: string): number | null {
  const limits = step?.["limits"];
  const value = isRecord(limits) ? limits[field] : undefined;
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : null;
}
/** 3600 s is "1 hour", 900 s "15 minutes", 90 s "90 seconds". */
function timeWords(seconds: number): string {
  if (seconds % 3600 === 0) return plural(seconds / 3600, "hour");
  if (seconds % 60 === 0) return plural(seconds / 60, "minute");
  return plural(seconds, "second");
}
/**
 * A call's name as the agent log shows it: the model chose it, so its hidden
 * and direction characters are escaped (the platform already wrote its
 * backslashes as two).
 */
const callName = (call: AgentCall) => escapeCharacters(call.name);
const calls = (log: AgentLog | null): AgentCall[] =>
  log?.turns.flatMap((turn) => turn.calls) ?? [];
/** The last call of `status` in the log, with its turn. */
function lastCall(
  log: AgentLog | null,
  status: AgentCall["status"],
): { call: AgentCall; turn: number } | null {
  for (const turn of [...(log?.turns ?? [])].reverse())
    for (const call of [...turn.calls].reverse())
      if (call.status === status) return { call, turn: turn.turn };
  return null;
}
/** The input field a conversation key reads (`/input/sender_id`), and whether the run's input had it empty, or blank: text that shows nothing. */
function keyField(
  step: Step | null,
  input: unknown,
): { name: string; empty: boolean; blank: boolean } | null {
  const memory = step?.["memory"];
  const key = isRecord(memory) ? memory["key"] : undefined;
  const ref = isRecord(key) ? key["ref"] : undefined;
  if (typeof ref !== "string") return null;
  const path = /^\/input\/([^/]+)$/.exec(ref);
  if (!path) return null;
  const name = path[1].replace(/~1/g, "/").replace(/~0/g, "~");
  const value = isRecord(input) ? input[name] : undefined;
  const empty = value === undefined || value === null || value === "";
  return {
    name,
    empty,
    blank: !empty && typeof value === "string" && showsNothing(value),
  };
}
const sentences = (...parts: string[]) => parts.filter(Boolean).join(" ");
const platformWords = (code: string) =>
  PLATFORM_FAILURES.find((item) => item.code === code)?.message ?? "";

const LIMITS = (field: "maxIterations" | "maxTotalTokens") => ({
  label: "Open Limits",
  does: { kind: "limits", field } as const,
});
const OPEN_LOG = { label: "Open agent log", does: { kind: "log" } as const };
const OPEN_MEMORY = { label: "Open Memory", does: { kind: "memory" } as const };
const OPEN_MODEL = { label: "Open Model", does: { kind: "model" } as const };

/**
 * The banner of an agent the run stopped with `facts.code`, or whose call in
 * doubt holds an incident; null for a code it has no banner for (the run's
 * own notice stands for those), and for a call in doubt the agent log
 * doesn't name: no name is guessed.
 */
export function agentFailure(
  facts: AgentFailureFacts,
): AgentFailureView | null {
  const { code, step, log, environment } = facts;
  const model = facts.model ? shownText(facts.model) : "";
  const connection = facts.connection
    ? { ...facts.connection, name: shownText(facts.connection.name) }
    : null;
  const env = shownText(environment);
  const view = (
    detail: string,
    action: AgentFailureView["action"],
    title = platformWords(code),
  ): AgentFailureView => ({ title, detail, code, action });
  switch (code) {
    case "WV-AGENT-ITERATIONS": {
      const turns = limit(step, "maxIterations");
      return view(
        turns === null
          ? ""
          : `It made ${plural(turns, "turn")} without a final answer.`,
        LIMITS("maxIterations"),
      );
    }
    case "WV-AGENT-BUDGET": {
      if (!log) return view("", LIMITS("maxTotalTokens"));
      const used = log.totals.input_tokens + log.totals.output_tokens;
      const budget = limit(step, "maxTotalTokens");
      const last = log.turns.at(-1)?.turn;
      // Under the step's own budget, the run's token limit stopped it.
      const of = budget !== null && used > budget ? ` of ${count(budget)}` : "";
      const by = last === undefined ? "" : ` by turn ${last}`;
      return view(
        `It used ${count(used)}${of} tokens${by}.`,
        LIMITS("maxTotalTokens"),
      );
    }
    case "WV-AGENT-TIMEOUT": {
      const seconds = limit(step, "timeoutSeconds");
      const waiting = calls(log).find((call) => call.status === "review");
      return view(
        sentences(
          seconds === null
            ? ""
            : `It didn't finish within ${timeWords(seconds)}.`,
          waiting ? `${callName(waiting)} was waiting for a review.` : "",
        ),
        OPEN_LOG,
      );
    }
    case "WV-AGENT-TOOL-FAILED": {
      const failed = lastCall(log, "failed");
      const error = failed?.call.error?.code;
      return view(
        sentences(
          failed
            ? `${callName(failed.call)} failed${error ? `: ${shownText(error)}` : ""}.`
            : "",
          "The step fails when a tool fails.",
        ),
        failed
          ? {
              label: `Open turn ${failed.turn}`,
              does: { kind: "turn", turn: failed.turn },
            }
          : OPEN_LOG,
      );
    }
    case "WV-AGENT-CONVERSATION-KEY": {
      const field = keyField(step, facts.input);
      return view(
        sentences(
          // Empty or showing nothing, the value reads as blank.
          field?.empty || field?.blank
            ? `${shownText(field.name)} was blank.`
            : "",
          "The key must be text of 1 to 256 characters, with at least one you can see.",
        ),
        OPEN_MEMORY,
        "The conversation's key can't be used.",
      );
    }
    case "WV-TASK-AMBIGUOUS": {
      // The call the incident is on: with calls side by side, more than one
      // may still be running.
      if (!facts.held) return null;
      const held = calls(log).find((call) => call.instance_key === facts.held);
      // Until the agent log names the call (it can't be read, or doesn't
      // hold it yet), the agent's step stands in for it: the incident is
      // there either way.
      const agent = instanceStep(callOf(facts.held)?.agent ?? facts.held);
      return view(
        "Nobody knows whether it finished. Someone must resolve it in Operate.",
        { label: "Open in Operate", does: { kind: "operate" } },
        held
          ? `${callName(held)} may have changed data.`
          : `One of ${agent}'s tool calls may have changed data.`,
      );
    }
    case "LLM_NO_TOOL_SUPPORT":
      return view(
        sentences(
          model ? `${model}${connection ? ` on ${connection.name}` : ""}.` : "",
          "Choose a model that can.",
        ),
        OPEN_MODEL,
      );
    case "LLM_MODEL_NOT_FOUND":
      return view(
        model && connection ? `${model} isn't on ${connection.name}.` : "",
        OPEN_MODEL,
      );
    case "LLM_CONTEXT_LIMIT":
      return view(
        "Keep fewer messages, or shorten the instructions.",
        OPEN_MEMORY,
      );
    case "LLM_POLICY":
      return view(
        sentences(
          env && model
            ? `${env} refused ${model}${connection ? ` on ${connection.name}` : ""}.`
            : "",
          // "its" names the environment of the sentence before; without it, says which.
          `Ask an administrator to check ${env && model ? "its" : "the environment's"} approved models and addresses, or choose another model.`,
        ),
        OPEN_MODEL,
      );
    case "LLM_UNREACHABLE": {
      const check = !connection
        ? ""
        : connection.hosted
          ? env
            ? `Check that ${env} can reach ${connection.name}.`
            : ""
          : `Check the address of ${connection.name} and that its server is running.`;
      if (!facts.manageConnections)
        return view(
          sentences(check, "Ask an administrator to check it."),
          null,
        );
      return view(
        check,
        connection
          ? {
              label: "Open connection",
              does: { kind: "connection", connection: connection.id },
            }
          : null,
      );
    }
    default:
      return null;
  }
}
