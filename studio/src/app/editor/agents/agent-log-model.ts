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
// The agent log's one model. A run's or a step test's runs.agent_log and a
// simulation's saved turns with their calls' results become the same view:
// the totals, the memory line, then each turn and its calls in words. Text a
// model, a tool or a person wrote stays text: control, line-separator and
// direction characters are written as visible \uXXXX escapes, and nothing
// here ever becomes markup or a link.
import {
  PLATFORM_FAILURES,
  genericFailureMessage,
} from "../state/failure-codes";
import type { AiTurnsEntry } from "../state/test-data";
import type { OmissionReason } from "../../operate/run-contracts";
import type {
  AgentCall,
  AgentLog,
  AgentMemoryUse,
  AgentTurn,
  CallStatus,
  SafeProjection,
} from "./agent-log-api";
import { agentRunLine } from "./agent-run-line";

/** The tile's line without its zero parts: "1 turn · 560 tokens". */
function totalsLine(output: Parameters<typeof agentRunLine>[0]): string {
  return (agentRunLine(output) ?? "")
    .split(" · ")
    .filter((part) => !/^0 /.test(part))
    .join(" · ");
}

export type LogSource =
  | { kind: "simulated" }
  /** A step test in an environment. */
  | { kind: "test"; environment: string }
  | { kind: "run"; runId: string };
export type Tone = "success" | "warning" | "danger" | "info" | null;
/** A value: shown (one line, the first 16 KiB opened, the whole on Show all) or left out with why. */
export type LogValue =
  | {
      kind: "shown";
      /** At most 512 characters on one line; the row ends it with an ellipsis. */
      line: string;
      /** What opens: the whole value, or its first 16 KiB. */
      text: string;
      /** The whole value, for Show all. */
      full: string;
      /** The whole value's size ("1.0 MB") when `text` is shortened; else null. */
      size: string | null;
    }
  | { kind: "left-out"; words: string };
export interface LogNote {
  label: "Reason" | "Comment" | "Error";
  text: string;
}
export interface LogCall {
  id: string;
  name: string;
  /** The target kind's icon; null for a kind Studio doesn't know, shown by `reference`. */
  icon: string | null;
  reference: string | null;
  word: string;
  tone: Tone;
  statusIcon: string;
  duration: string | null;
  arguments: LogValue | null;
  result: LogValue | null;
  notes: LogNote[];
  /** The run a workflow tool started. */
  childRun: string | null;
  /** Waiting for a person's review: My tasks has it. */
  review: boolean;
  problem: boolean;
}
export interface LogTurn {
  turn: number;
  what: string;
  meta: string | null;
  /** The turn's button name: "Turn 2, 2 tool calls, 1 rejected, 961 tokens in, 88 tokens out, 2.2 s". */
  name: string;
  calls: LogCall[];
  final: LogValue | null;
  error: { sentence: string; code: string } | null;
  /** Calls past the 16 a turn keeps; none of them ran. */
  dropped: number;
  answering: boolean;
  problem: boolean;
}
export interface LogView {
  pill: string;
  totals: string;
  memory: { text: string; title: string | null };
  turns: LogTurn[];
  /** Turns that start open. */
  opened: number[];
  /** The agent still runs or waits: the log is read again. */
  live: boolean;
}

/** Up to this many turns all start open. */
const OPEN_ALL = 5;
/** What opens of a long value before Show all. */
export const SHOWN_BYTES = 16 * 1024;
const LINE = 512;
// Control, format, separator and direction characters, and every character
// that draws nothing (variation selectors, fillers, the Braille blank), so no
// text can hide or turn round in what the log shows. Stacked combining marks
// are capped after these are escaped (capMarks).
const UNSAFE =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu;
const UNSAFE_KEEPING_LINES =
  /(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu;
/** \u202e, or \u{e0041} past U+FFFF, so no escape reads as a shorter one and a digit. */
function escape(character: string): string {
  const point = character.codePointAt(0)!;
  const hex = point.toString(16);
  return point > 0xffff ? `\\u{${hex}}` : `\\u${hex.padStart(4, "0")}`;
}
// Three or more combining marks in a row (\p{Mn}, \p{Me}): stacked on one
// character, they draw over the text around them. Two, as in "ệ", stay.
const STACKED = /[\p{Mn}\p{Me}]{3,}/gu;
/** A run of combining marks with every mark after the second escaped. */
function capMarks(text: string): string {
  return text.replace(STACKED, (run) => {
    const marks = [...run];
    return marks.slice(0, 2).join("") + marks.slice(2).map(escape).join("");
  });
}
/** The unsafe characters escaped, backslashes as they are: JSON already writes its own as two. */
export function escapeCharacters(text: string, keepLines = false): string {
  return capMarks(
    text.replace(keepLines ? UNSAFE_KEEPING_LINES : UNSAFE, escape),
  );
}

/**
 * The pattern a final answer is shown with: a whole recommended emoji
 * (`\p{RGI_Emoji}`, a closed list, its selectors, joiners and tags included)
 * is kept, and every other unsafe character is escaped. Built only when
 * asked, with the `v` flag a string can carry: an engine without it (WebKit
 * on macOS 11) gets null, and final answers keep the strict rule, instead of
 * a module that fails to load.
 */
export function emojiPattern(flags = "gv"): RegExp | null {
  try {
    // Today's unsafe class, kept as one source: a change there reaches final answers too.
    return new RegExp(`(\\p{RGI_Emoji})|${UNSAFE_KEEPING_LINES.source}`, flags);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}
let prose: RegExp | null | undefined;
/** The final answers' pattern, built once on first use; a refusal is kept too. */
function prosePattern(): RegExp | null {
  if (prose === undefined) prose = emojiPattern();
  return prose;
}
/** A final answer as the log shows it: shownText's rule, with whole recommended emoji kept. */
export function shownProse(
  text: string,
  pattern: RegExp | null = prosePattern(),
): string {
  if (!pattern) return shownText(text, true);
  return capMarks(
    text
      .replace(/\\/g, "\\\\")
      .replace(pattern, (match: string, emoji: string | undefined) =>
        emoji === undefined ? escape(match) : emoji,
      ),
  );
}

/**
 * Text as the log shows it: a backslash as two, so text that spells an
 * escape never looks like one, and control, separator, direction and
 * invisible characters escaped.
 */
export function shownText(text: string, keepLines = false): string {
  return escapeCharacters(text.replace(/\\/g, "\\\\"), keepLines);
}

const count = (n: number) => n.toLocaleString("en-US");
const plural = (n: number, noun: string) =>
  `${count(n)} ${noun}${n === 1 ? "" : "s"}`;
const shortRun = (id: string) => id.slice(0, 8);
function size(length: number): string {
  return length >= 1024 * 1024
    ? `${(length / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(length / 1024))} KB`;
}
/** The first `limit` characters, never cutting a character in two. */
function head(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const code = text.charCodeAt(limit - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? limit - 1 : limit);
}
/** How many leading UTF-16 units of `text` fit in `limit` bytes of UTF-8, whole characters only. */
function fitBytes(text: string, limit: number): number {
  let used = 0;
  let units = 0;
  for (const character of text) {
    const point = character.codePointAt(0)!;
    const size = point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    if (used + size > limit) break;
    used += size;
    units += character.length;
  }
  return units;
}

/**
 * A value shown as text: a string as written, anything else as JSON. A value
 * over 16 KiB of UTF-8 opens at its first 16 KiB, cut between characters
 * before it is escaped, and says its own size.
 */
function shownValue(value: unknown, prose: boolean): LogValue {
  const asText = prose && typeof value === "string";
  const raw = asText ? (value as string) : (JSON.stringify(value) ?? "null");
  const escape = (text: string) =>
    asText ? shownProse(text) : escapeCharacters(text);
  const fit = fitBytes(raw, SHOWN_BYTES);
  const cut = fit < raw.length;
  const full = escape(raw);
  return {
    kind: "shown",
    line: escape(head(raw, LINE)).replace(/[\n\t]+/g, " "),
    text: cut ? escape(raw.slice(0, fit)) : full,
    full,
    size: cut ? size(new TextEncoder().encode(raw).length) : null,
  };
}
const LEFT_OUT: Readonly<Record<OmissionReason, string>> = {
  classified_secret: "secret field",
  confidential_text: "secret field",
  resource_limit: "too large",
  classification_unavailable: "no reason given",
  uncertain_derived: "no reason given",
};
/**
 * `table`'s own entry for `key`, never an object's built-in name such as
 * "constructor": a newer platform may answer words this Studio doesn't know.
 */
function own<T>(table: Readonly<Record<string, T>>, key: string): T | null {
  return Object.hasOwn(table, key) ? table[key] : null;
}
/** Why the platform left a value out, in the log's words: "secret field", "too large" or "no reason given". */
export const leftOutReason = (reason: string): string =>
  own(LEFT_OUT, reason) ?? "no reason given";
function projected(
  value: SafeProjection | null,
  prose = false,
): LogValue | null {
  if (!value) return null;
  if (!value.available) {
    const reason = value.omissions[0]?.reason ?? "classification_unavailable";
    return {
      kind: "left-out",
      words: `The platform left this out (${leftOutReason(reason)}).`,
    };
  }
  return shownValue(value.value, prose);
}

/** 180 ms; 2.1 s; 12 s; 4 min; 1 h 5 min. */
export function duration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  const seconds = ms / 1000;
  if (seconds < 10) return `${seconds.toFixed(1)} s`;
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60
    ? `${minutes} min`
    : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
/** A duration as a screen reader says it: "1.9 seconds", "1 minute", "1 h 5 min" as "1 hour 5 minutes". */
function spokenDuration(shown: string): string {
  const units: Record<string, [string, string]> = {
    ms: ["millisecond", "milliseconds"],
    s: ["second", "seconds"],
    min: ["minute", "minutes"],
    h: ["hour", "hours"],
  };
  return shown.replace(
    /([\d.]+) (ms|s|min|h)\b/g,
    (_, amount: string, unit: string) => {
      const [one, many] = units[unit];
      return `${amount} ${amount === "1" ? one : many}`;
    },
  );
}
function between(start: string | null, end: string | null): number | null {
  if (!start || !end) return null;
  const ms = Date.parse(end) - Date.parse(start);
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

const ICONS: Readonly<Record<string, string>> = {
  action: "action",
  workflow: "callWorkflow",
  human: "humanTask",
};
const REFUSALS: Readonly<Record<string, string>> = {
  UNKNOWN_TOOL: "No tool has this name.",
  INVALID_ARGUMENTS: "The arguments don't fit its fields.",
  REPEATED_CALL: "It repeats an earlier call.",
  TOOL_BUDGET_EXHAUSTED: "The agent used all its tool calls.",
};
const STATUS: Readonly<
  Record<CallStatus, { word: string; tone: Tone; icon: string }>
> = {
  queued: { word: "Waiting its turn", tone: null, icon: "wait" },
  review: { word: "Waiting for a review", tone: "info", icon: "user" },
  running: { word: "Running", tone: null, icon: "spinner" },
  succeeded: { word: "Succeeded", tone: "success", icon: "ok" },
  failed: { word: "Failed", tone: "danger", icon: "failCircle" },
  refused: { word: "Refused", tone: "warning", icon: "failCircle" },
  rejected: { word: "Rejected", tone: "warning", icon: "revoke" },
  expired: { word: "Expired", tone: "warning", icon: "stale" },
  not_run: { word: "Not run", tone: null, icon: "off" },
  cancelled: { word: "Canceled", tone: null, icon: "off" },
};
/** Statuses a turn's line counts, in this order: "1 failed · 1 rejected". */
const PROBLEMS: readonly [CallStatus, string][] = [
  ["failed", "failed"],
  ["refused", "refused"],
  ["rejected", "rejected"],
  ["expired", "expired"],
];
const isProblem = (status: CallStatus | "test") =>
  PROBLEMS.some(([problem]) => problem === status);

function notes(call: AgentCall): LogNote[] {
  const code = call.error?.code;
  switch (call.status) {
    case "refused":
      return code
        ? [{ label: "Reason", text: own(REFUSALS, code) ?? shownText(code) }]
        : [];
    case "expired":
      return [{ label: "Reason", text: "Nobody reviewed it in time." }];
    case "not_run":
      return [{ label: "Reason", text: "The agent stopped first." }];
    case "rejected":
      return call.review?.comment
        ? [{ label: "Comment", text: shownText(call.review.comment, true) }]
        : [];
    case "failed":
      return code ? [{ label: "Error", text: shownText(code) }] : [];
    default:
      return [];
  }
}

/** A status this Studio doesn't know shows as its own word, neutral. */
const unknownStatus = (status: string) => ({
  word: shownText(status),
  tone: null,
  icon: "info",
});
function platformCall(call: AgentCall): LogCall {
  const status = own(STATUS, call.status) ?? unknownStatus(call.status);
  const kind = call.target?.kind ?? null;
  const icon = kind === null ? null : own(ICONS, kind);
  const succeeded = call.status === "succeeded";
  const word = !succeeded
    ? status.word
    : kind === "human"
      ? "Answered"
      : call.review?.decision === "approve"
        ? "Approved"
        : status.word;
  const took = between(call.started_at, call.ended_at);
  return {
    id: call.instance_key,
    // The platform's shown_name already escapes the model's tool name: a
    // backslash as two, a control or format character as \u0007. Here only
    // what an older platform left (format characters) is escaped and stacked
    // marks are capped; shownText would double its backslashes, and a real
    // BEL would read as text the model typed.
    // Simulated names come from raw test data and keep shownText.
    name: escapeCharacters(call.name),
    icon,
    reference:
      !icon && call.target?.reference ? shownText(call.target.reference) : null,
    word,
    tone: status.tone,
    statusIcon: status.icon,
    duration: took === null ? null : duration(took),
    arguments: projected(call.arguments),
    result: projected(call.output),
    notes: notes(call),
    childRun: call.child_run_id,
    review: call.status === "review",
    problem: isProblem(call.status),
  };
}

function turnLine(
  calls: { problem: boolean; word: string; status?: CallStatus }[],
  statuses: (CallStatus | "test")[],
): string {
  const parts = [plural(calls.length, "tool call")];
  for (const [problem, word] of PROBLEMS) {
    const found = statuses.filter((status) => status === problem).length;
    if (found) parts.push(`${count(found)} ${word}`);
  }
  return parts.join(" · ");
}
function turnName(
  n: number,
  what: string,
  meta: { shown: string; spoken: string }[],
) {
  return [
    `Turn ${n}`,
    ...what.split(" · "),
    ...meta.map((part) => part.spoken),
  ].join(", ");
}
function failureSentence(code: string): string {
  return (
    PLATFORM_FAILURES.find((item) => item.code === code)?.message ??
    genericFailureMessage(shownText(code))
  );
}

function platformTurn(turn: AgentTurn, last: boolean, live: boolean): LogTurn {
  const calls = turn.calls.map(platformCall);
  const answering =
    live &&
    last &&
    !turn.ended_at &&
    !turn.calls.length &&
    !turn.final &&
    !turn.error;
  const what = answering
    ? "The model is answering"
    : turn.error
      ? "Failed"
      : turn.final
        ? turn.forced
          ? "Final answer · forced last turn"
          : "Final answer"
        : turnLine(
            calls,
            turn.calls.map((call) => call.status),
          );
  const took = between(turn.started_at, turn.ended_at);
  const tokens = (n: number | null, way: string) =>
    n === null
      ? []
      : [{ shown: `${count(n)} ${way}`, spoken: `${count(n)} tokens ${way}` }];
  const metaParts = [
    ...tokens(turn.input_tokens, "in"),
    ...tokens(turn.output_tokens, "out"),
    ...(took === null
      ? []
      : [{ shown: duration(took), spoken: spokenDuration(duration(took)) }]),
  ];
  const meta = metaParts.map((part) => part.shown).join(" · ");
  return {
    turn: turn.turn,
    what,
    meta: meta || null,
    name: turnName(turn.turn, what, metaParts),
    calls,
    final: projected(turn.final, true),
    error: turn.error
      ? {
          sentence: failureSentence(turn.error.code),
          code: shownText(turn.error.code),
        }
      : null,
    dropped: turn.dropped_tool_calls,
    answering,
    problem: !!turn.error || calls.some((call) => call.problem),
  };
}

function memoryLine(
  memory: AgentMemoryUse,
  name: string | null | undefined,
): LogView["memory"] {
  const conversation = memory.conversation;
  if (memory.scope === "step") return { text: "This step only", title: null };
  if (memory.scope === "run") {
    const shared = name
      ? `Shared within this run as ${shownText(name)}`
      : "Shared within this run";
    return {
      text: memory.loaded
        ? `${shared} · ${plural(memory.loaded, "message")} loaded`
        : shared,
      title: null,
    };
  }
  if (conversation?.test)
    return { text: "A test starts with an empty conversation.", title: null };
  if (conversation?.expired)
    return {
      text: "The conversation had expired, so the agent started empty.",
      title: null,
    };
  return {
    text: memory.loaded
      ? `Loaded ${plural(memory.loaded, "message")} from earlier runs`
      : "Loaded no messages from earlier runs.",
    title: conversation ? `Conversation version ${conversation.version}` : null,
  };
}

/** Every turn of a log of up to five; else the turns with a problem and the last. */
function opened(turns: LogTurn[]): number[] {
  if (turns.length <= OPEN_ALL) return turns.map((turn) => turn.turn);
  return turns
    .filter((turn, index) => turn.problem || index === turns.length - 1)
    .map((turn) => turn.turn);
}

function pill(source: LogSource): string {
  switch (source.kind) {
    case "simulated":
      return "Simulated";
    case "test":
      return `From ${shownText(source.environment)}`;
    case "run":
      return `Run ${shortRun(source.runId)}`;
  }
}

/** A run's or a step test's log, as runs.agent_log answers one activation. */
export function platformLog(
  log: AgentLog,
  context: { source: LogSource; memoryName?: string | null },
): LogView {
  const live = log.status === "running" || log.status === "waiting";
  const turns = log.turns.map((turn, index) =>
    platformTurn(turn, index === log.turns.length - 1, live),
  );
  return {
    pill: pill(context.source),
    totals: totalsLine({
      turns: log.totals.turns,
      usage: {
        toolCalls: log.totals.tool_calls,
        inputTokens: log.totals.input_tokens,
        outputTokens: log.totals.output_tokens,
      },
    }),
    memory: memoryLine(log.memory, context.memoryName),
    turns,
    opened: opened(turns),
    live,
  };
}

/** A tool of the agent as a simulation reads it. */
export interface SimulatedTool {
  name: string;
  /** action, workflow or human. */
  kind: string;
  /** Each call waits for a person's review. */
  reviewed: boolean;
}

/**
 * A simulation's log: the saved turns of `key` (an agent step or one of its
 * activations), each call with the result saved under its own key
 * (`assistant[2]#1.1`, else the step's `assistant#1.1`). No times, no tokens.
 */
export function simulatedLog(input: {
  key: string;
  entry: Pick<AiTurnsEntry, "turns" | "memory" | "autoApprove">;
  pins: Readonly<Record<string, { output: unknown } | undefined>>;
  tools: readonly SimulatedTool[];
  memory: AgentMemoryUse["scope"];
}): LogView {
  const step = input.key.replace(/\[.*$/, "");
  const result = (turn: number, index: number) =>
    input.pins[`${input.key}#${turn}.${index}`] ??
    input.pins[`${step}#${turn}.${index}`];
  let calls = 0;
  const turns = input.entry.turns.map((saved, index): LogTurn => {
    const n = index + 1;
    const toolCalls = Array.isArray(saved["toolCalls"])
      ? (saved["toolCalls"] as { name?: unknown; arguments?: unknown }[])
      : [];
    const shownCalls = toolCalls.map((item, at): LogCall => {
      const name = typeof item.name === "string" ? item.name : "";
      const tool = input.tools.find((candidate) => candidate.name === name);
      const approved = !!tool?.reviewed && !!input.entry.autoApprove;
      const pinned = result(n, at + 1);
      return {
        id: `${input.key}#${n}.${at + 1}`,
        name: shownText(name),
        icon: tool ? own(ICONS, tool.kind) : null,
        reference: null,
        word: approved ? "Approved in test data" : "Test data",
        tone: approved ? "success" : null,
        statusIcon: "ok",
        duration: null,
        arguments: shownValue(item.arguments ?? {}, false),
        result: pinned ? shownValue(pinned.output, false) : null,
        notes: [],
        childRun: null,
        review: false,
        problem: false,
      };
    });
    calls += shownCalls.length;
    const final = "final" in saved ? shownValue(saved["final"], true) : null;
    const what = final ? "Final answer" : turnLine(shownCalls, []);
    return {
      turn: n,
      what,
      meta: null,
      name: turnName(n, what, []),
      calls: shownCalls,
      final,
      error: null,
      dropped: 0,
      answering: false,
      problem: false,
    };
  });
  const remembered = input.entry.memory?.length ?? 0;
  return {
    pill: "Simulated",
    totals: totalsLine({ turns: turns.length, usage: { toolCalls: calls } }),
    memory: {
      text: remembered
        ? `${plural(remembered, "remembered message")} from test data`
        : input.memory === "step"
          ? "This step only"
          : "No remembered messages in test data.",
      title: null,
    },
    turns,
    opened: opened(turns),
    live: false,
  };
}
