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
// Debug in editor of an AI agent: what its log shows of each activation that
// finished becomes test data from the run. Each turn of calls becomes a
// saved turn with the calls' arguments, each call's result its pin, and the
// answer the last turn. Messages loaded from earlier conversations are never
// copied (they may be another person's). A turn that can't be replayed (a
// call that didn't succeed, arguments the platform left out, a tool the
// draft doesn't have) is left out and the rest are numbered from 1; without
// the answer, nothing of the agent is kept. The host's check then names the
// turns and results that hold text shaped like a key or a token, and those
// go too. Every value left out is said, by its tool and its turn in the run.
// Pure, DOM-free.
import type { Step, Workflow } from "../../model";
import type { Json } from "../ndv/registry";
import { allSteps } from "../ndv/step-walk";
import { instanceStep } from "../state/instance-keys";
import type { CopiedNotes, CopyNote } from "../state/test-data-service";
import type {
  AiTurnsEntry,
  PinEntry,
  Provenance,
  StudioTestData,
} from "../state/test-data";
import type { AgentCall, AgentLog, SafeProjection } from "./agent-log-api";
import { callKey, callOf, callPrints, editTurns } from "./agent-calls";
import { leftOutReason } from "./agent-log-model";
import { toolsOf } from "./agent-slots";

/** What Debug in editor copies of a run's agents, and what it says it left out. */
export interface AgentCopy {
  aiTurns: Record<string, AiTurnsEntry>;
  /** Each copied call's result, under its key in the copied turns. */
  pins: Record<string, PinEntry>;
  /** What the log showed and Studio didn't copy, in the order it found it. */
  notes: AgentNote[];
  /** Each copied call by its pin's key: its tool and its turn in the run. */
  calls: Record<string, { tool: string; turn: number }>;
  /** Each agent's copied turns, by place: the turn in the run each one was. */
  turns: Record<string, number[]>;
}
/** One line of what Debug in editor or Keep left out of an agent, as Test answer keeps it after the toast. */
export type AgentNote = CopyNote;
/** An entry the host's check refused for text shaped like a key or a token: its pointer, and an agent's turns. */
export interface ShapedRefusal {
  pointer: string;
  turns: readonly number[] | null;
}

const MEMORY = "Messages from earlier conversations aren't copied.";
const LOOKS = "text that looks like a key or a token";
/** Debug in editor copies a run's data; Keep as test data a test run's. */
type RunProvenance = Required<Provenance> & { source: "run" | "test-call" };

const usable = (value: SafeProjection | null): value is SafeProjection =>
  !!value && value.available && !value.omissions.length;
const reasonOf = (value: SafeProjection | null) =>
  leftOutReason(value?.omissions[0]?.reason ?? "classification_unavailable");

/**
 * The turns and results of every activation that finished, from the logs of
 * the run's agents (`provenance` names the run), for the draft's agents.
 */
export function agentDataFromLogs(
  logs: readonly AgentLog[],
  draft: Workflow,
  provenance: RunProvenance,
  now: string,
): AgentCopy {
  const agents = new Map(
    allSteps(draft.spec.steps)
      .filter((step) => (step.kind as string) === "agent")
      .map((step) => [step.id, step]),
  );
  const copy: AgentCopy = {
    aiTurns: {},
    pins: {},
    notes: [],
    calls: {},
    turns: {},
  };
  const note = (agent: string, turn: number | null, text: string) => {
    // The same line for two agents stays for each: each Test answer shows its own.
    if (!copy.notes.some((item) => item.agent === agent && item.text === text))
      copy.notes.push({ agent, turn, text });
  };
  for (const log of logs) {
    const step = agents.get(log.node_id);
    if (!step || log.status !== "succeeded") continue;
    if (log.memory.scope === "conversation" && log.memory.loaded > 0)
      note(log.instance_key || log.node_id, null, MEMORY);
    const one = activation(log, step, provenance, now, note);
    if (!one) continue;
    const key = log.instance_key || log.node_id;
    copy.aiTurns[key] = one.entry;
    Object.assign(copy.pins, one.pins);
    Object.assign(copy.calls, one.calls);
    copy.turns[key] = one.turns;
  }
  return copy;
}

function activation(
  log: AgentLog,
  step: Step,
  provenance: RunProvenance,
  now: string,
  note: (agent: string, turn: number | null, text: string) => void,
) {
  const key = log.instance_key || log.node_id;
  const tools = new Map(toolsOf(step).map((tool) => [tool["name"], tool]));
  const turns: { [key: string]: Json }[] = [];
  const numbers: number[] = [];
  const pins: Record<string, PinEntry> = {};
  const calls: AgentCopy["calls"] = {};
  const answer = log.turns.find((turn) => turn.final);
  if (!answer || !usable(answer.final)) {
    note(
      key,
      null,
      `${key} · Nothing was kept: the platform left its answer out (${reasonOf(answer?.final ?? null)}).`,
    );
    return null;
  }
  for (const turn of log.turns) {
    if (turn === answer) break;
    // A turn replays only whole: every call succeeded, with its arguments, on a tool the draft has.
    const unfit = turn.calls
      .map((call) => [call, whyNot(call, tools)] as const)
      .find(([, why]) => why);
    if (!turn.calls.length) continue;
    if (unfit) {
      note(
        key,
        turn.turn,
        `${unfit[0].name}, turn ${turn.turn} · Left out: ${unfit[1]}.`,
      );
      continue;
    }
    const place = turns.length + 1;
    turns.push({
      toolCalls: turn.calls.map((call) => ({
        name: call.name,
        arguments: call.arguments.value as Json,
      })),
    });
    numbers.push(turn.turn);
    turn.calls.forEach((call, index) => {
      if (!usable(call.output)) {
        note(
          key,
          turn.turn,
          `${call.name}'s result isn't copied: the platform left it out (${reasonOf(call.output)}).`,
        );
        return;
      }
      const saved = {
        name: call.name,
        arguments: call.arguments.value as Json,
      };
      const prints = callPrints(tools.get(call.name)!, saved);
      const at = callKey(key, place, index + 1);
      pins[at] = {
        output: call.output.value as Json,
        pinnedAt: now,
        configHash: prints.config,
        contractHash: prints.contract,
        upstreamHash: prints.upstream,
        ...provenance,
      };
      calls[at] = { tool: call.name, turn: turn.turn };
    });
  }
  turns.push({ final: answer.final!.value as Json });
  numbers.push(answer.turn);
  return {
    entry: { turns, ...provenance } satisfies AiTurnsEntry,
    pins,
    calls,
    turns: numbers,
  };
}

function whyNot(
  call: AgentCall,
  tools: ReadonlyMap<unknown, Record<string, unknown>>,
): string | null {
  if (call.status !== "succeeded") return "the call didn't succeed in the run";
  if (!tools.has(call.name)) return "this agent has no tool of that name now";
  if (!usable(call.arguments))
    return `the platform left its arguments out (${reasonOf(call.arguments)})`;
  return null;
}

/**
 * The test data without the turns of `agent` the host's check named (from
 * 0), the other turns renumbered with their calls' pins. Without its answer,
 * or for `null` (the whole entry), nothing of the agent stays: neither its
 * turns nor its calls' pins.
 */
export function withoutAgentTurns(
  data: StudioTestData,
  agent: string,
  turns: readonly number[] | null,
  now: string,
): StudioTestData {
  const entry = data.aiTurns?.[agent];
  if (!entry) return data;
  if (!turns || turns.some((index) => "final" in (entry.turns[index] ?? {}))) {
    const aiTurns = { ...data.aiTurns };
    delete aiTurns[agent];
    const pins = Object.fromEntries(
      Object.entries(data.pins ?? {}).filter(
        ([key]) => callOf(key)?.agent !== agent,
      ),
    );
    const next: StudioTestData = { ...data, updatedAt: now, aiTurns, pins };
    if (!Object.keys(aiTurns).length) delete next.aiTurns;
    if (!Object.keys(pins).length) delete next.pins;
    return next;
  }
  // From the last, so each place still names the turn it named.
  let next = data;
  for (const index of [...new Set(turns)].sort((a, b) => b - a))
    next = editTurns(next, agent, { op: "removeTurn", at: index }, now);
  return next;
}

const unescape = (key: string) => key.replace(/~1/g, "/").replace(/~0/g, "~");

/**
 * What Debug in editor or Keep as test data left out of the run's agents,
 * one line each: the log's own notes and each turn and result the host's
 * check refused; what holds for a whole activation first, then by turn.
 */
export function agentLeftOut(
  copy: AgentCopy,
  shaped: readonly ShapedRefusal[],
): AgentNote[] {
  const lines = [...copy.notes];
  for (const { pointer, turns } of shaped) {
    const [, section, ...rest] = pointer.split("/");
    const key = unescape(rest.join("/"));
    if (section === "pins" && copy.calls[key]) {
      const { tool, turn } = copy.calls[key];
      lines.push({
        agent: callOf(key)?.agent ?? key,
        turn,
        text: `${tool}, turn ${turn} · Left out: this result holds ${LOOKS}.`,
      });
      continue;
    }
    if (section !== "aiTurns" || !copy.aiTurns[key]) continue;
    const saved = copy.aiTurns[key].turns;
    const answer =
      !turns || turns.some((index) => "final" in (saved[index] ?? {}));
    if (answer) {
      lines.push({
        agent: key,
        turn: null,
        text: `${key} · Nothing was kept. Left out: this answer holds ${LOOKS}.`,
      });
      continue;
    }
    for (const index of turns) {
      const names = (saved[index]?.["toolCalls"] as { name: string }[]) ?? [];
      const tools = [...new Set(names.map((call) => call.name))].join(", ");
      const turn = copy.turns[key]?.[index] ?? index + 1;
      lines.push({
        agent: key,
        turn,
        place: index,
        text: `${tools}, turn ${turn} · Left out: these arguments hold ${LOOKS}.`,
      });
    }
  }
  // Sorted, not grouped by how each was found: whole activations, then turns.
  return lines
    .map((line, place) => ({ line, place }))
    .sort(
      (a, b) => (a.line.turn ?? 0) - (b.line.turn ?? 0) || a.place - b.place,
    )
    .map(({ line }) => line);
}

/** The same lines as one paragraph. */
export function agentLeftOutText(
  copy: AgentCopy,
  shaped: readonly ShapedRefusal[],
): string {
  return agentLeftOut(copy, shaped)
    .map((line) => line.text)
    .join(" ");
}

/** Whether a pointer is one of the copied agents' entries or calls' pins, which `agentLeftOutText` names. */
export function agentPointer(copy: AgentCopy, pointer: string): boolean {
  const [, section, ...rest] = pointer.split("/");
  const key = unescape(rest.join("/"));
  return section === "aiTurns"
    ? Object.hasOwn(copy.aiTurns, key)
    : section === "pins" && Object.hasOwn(copy.calls, key);
}

/**
 * The left-out lines one Test answer shows: an item's own and the whole
 * step's when it is the item's answer; for the step's, every item's, each
 * led by the item it is of.
 */
export function answerLeftOut(
  notes: readonly AgentNote[],
  stepId: string,
  key: string,
): string[] {
  if (key !== stepId)
    return notes
      .filter((note) => note.agent === key || note.agent === stepId)
      .map((note) => note.text);
  // A line that already starts with its item ("assistant[1] · Nothing was
  // kept…", "assistant[1]'s turns…") isn't led by it again; one that starts
  // with a longer key ("assistant[1][2]'s…") is.
  return notes
    .filter((note) => instanceStep(note.agent) === stepId)
    .map((note) =>
      note.agent === stepId ||
      note.text.startsWith(`${note.agent} `) ||
      note.text.startsWith(`${note.agent}'s`)
        ? note.text
        : `${note.agent}: ${note.text}`,
    );
}

/** One notice in Test answer: what one copy from a run left out of the answer's agents. */
export interface AnswerNotice {
  runId: string;
  /** Kept as test data from a step test, rather than copied from a run. */
  kept: boolean;
  /** The agents whose lines it shows, which its Dismiss takes away. */
  agents: string[];
  lines: string[];
  /**
   * The first place among the copied turns where a turn of the answer's
   * own agent left out for its arguments goes back; null when none.
   */
  place: number | null;
}

/**
 * The notices one Test answer shows, a copy each: every agent's lines come
 * from the latest copy that wrote its turns, so the lines of a step and of
 * its items can come from different runs.
 */
export function answerNotices(
  copies: Readonly<Record<string, CopiedNotes>>,
  stepId: string,
  key: string,
): AnswerNotice[] {
  const notices: AnswerNotice[] = [];
  for (const [agent, copy] of Object.entries(copies)) {
    const lines = answerLeftOut(copy.notes, stepId, key);
    if (!lines.length) continue;
    const kept = !!copy.kept;
    let notice = notices.find(
      (one) => one.runId === copy.runId && one.kept === kept,
    );
    if (!notice) {
      notice = { runId: copy.runId, kept, agents: [], lines: [], place: null };
      notices.push(notice);
    }
    notice.agents.push(agent);
    notice.lines.push(...lines);
    for (const note of copy.notes)
      if (note.agent === key && note.place !== undefined)
        notice.place = Math.min(notice.place ?? note.place, note.place);
  }
  return notices;
}
