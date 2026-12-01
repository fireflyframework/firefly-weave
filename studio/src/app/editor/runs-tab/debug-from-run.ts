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
// A run's recorded data as test data, for Debug in editor and Copy to
// editor: the run's input, the outputs of the steps a simulation can't work
// out (actions, AI steps and calls that wait) as pins, people's answers and
// signals as scripts, and the failures steps' On error handled, and those
// that undid a transaction, as simulated failures. Every entry is marked as
// run data (its run and that run's environment), only typed values are
// copied (never people's or workers' IDs, never a failure's message), and
// the step that failed gets no output, so the simulation stops there. Pure.
import type { Step, Workflow } from "../../model";
import type { AgentCopy } from "../agents/agent-from-run";
import { callOf } from "../agents/agent-calls";
import {
  OMISSION_WORDS,
  type RunStatus,
  type StepFact,
} from "../../operate/run-contracts";
import type { Json } from "../ndv/registry";
import { allSteps } from "../ndv/step-walk";
import type { CheckCode } from "../state/execution";
import type { StepFingerprints } from "../state/fingerprints";
import { instanceStep } from "../state/instance-keys";
import type {
  AiTurnsEntry,
  ErrorEntry,
  HumanEntry,
  PinEntry,
  Provenance,
  SignalEntry,
  StudioTestData,
} from "../state/test-data";
import { emptyTestData, fitsTestData } from "../state/test-data-ops";
import { phaseKey, splitPhase, type Phase } from "../transactions/phase-keys";
import { undoChoiceOf } from "../transactions/points";
import { handledFailures, OVERLAY_FACTS_LIMIT } from "./run-overlay";
import type { RunRecord } from "./run-record";
import type { RunTransactionView } from "./run-transactions";

/** Everything about one run that test data is made from. */
export interface RunSource {
  runId: string;
  /** The environment the run is in: kept with every entry. */
  environmentId: string;
  status: RunStatus;
  record: RunRecord;
  /** Its step instances, read with their outputs. */
  facts: readonly StepFact[];
  /** The version the run used. */
  definition: Workflow;
  failedStep: { key: string; code: string | null } | null;
  /** Its transactions (runs.transactions), when read: what undid them is copied too. */
  transactions?: readonly RunTransactionView[];
  /** What its agents' logs showed of the activations that finished, when read. */
  agents?: AgentCopy;
}
export type LeftOutReason =
  | "not-in-draft"
  | "omitted"
  | "not-recorded"
  | "refused"
  /** A handled failure whose code isn't one a simulation takes. */
  | "code"
  /** A handled failure after more attempts than a simulation takes. */
  | "attempts"
  /** An undo, release or confirm that got stuck: Simulate a failure simulates it. */
  | "undo";
export interface LeftOut {
  key: string;
  reason: LeftOutReason;
  detail: string;
}
export interface RunTestData {
  data: StudioTestData;
  /** The pointer of every entry, for the host's check. */
  pointers: string[];
  leftOut: LeftOut[];
  /** Where the simulation will stop: the step that failed in the run. */
  stopAt: { key: string; code: string | null } | null;
  /** Steps of the draft that finished in the run and that Execute works out again from the copied data. */
  recomputed: string[];
  /** Every instance key and step ID of the draft that the run reached, the failed one included. */
  reached: string[];
  /** What was copied of the run's agents, for what Debug in editor says it left out. */
  agents?: AgentCopy;
}

/** Steps whose output a simulation can't work out: the run's output stands for them. */
export const PINNED_KINDS: ReadonlySet<string> = new Set([
  "action",
  "llm",
  "agent",
]);
const pinned = (kind: string, step: Step | undefined) =>
  PINNED_KINDS.has(kind) ||
  (kind === "callWorkflow" && step?.["mode"] !== "detach");
const SECTION_LIMIT = 1000;
/** The codes and attempts a simulated failure takes (contracts ErrorEntry). */
const ERROR_CODE = /^[A-Z][A-Z0-9_.-]*$/;
const MAX_ATTEMPTS = 1000;
const OUTCOMES = ["not_started", "failed", "unknown"] as const;
/** The one failure of each kind that waits: it ran out of time. */
const WAIT_TIMEOUTS: Readonly<Record<string, string>> = {
  signal: "WV-SIGNAL-TIMEOUT",
  humanTask: "WV-HUMAN-EXPIRED",
};
export const CODE_LEFT_OUT = "Studio can't simulate this failure's code.";
/** Why an undo, release or confirm that got stuck is left out, and where to simulate it instead. */
const UNDO_LEFT_OUT: Readonly<Record<Phase, string>> = {
  undo: "Studio can't copy an undo's failure from a run. Use Simulate a failure… › Its undo.",
  cancel:
    "Studio can't copy a release's failure from a run. Use Simulate a failure… › Its release.",
  confirm:
    "Studio can't copy a confirm's failure from a run. Use Simulate a failure… › Its confirm.",
};
/** The same, in the list of what was left out. */
const UNDO_LEFT_OUT_SHORT: Readonly<Record<Phase, string>> = {
  undo: "use Simulate a failure… › Its undo",
  cancel: "use Simulate a failure… › Its release",
  confirm: "use Simulate a failure… › Its confirm",
};
/** The undo step a stuck status names. */
const STUCK_PHASES: Readonly<Partial<Record<string, Phase>>> = {
  undo_stuck: "undo",
  cancel_stuck: "cancel",
  confirm_stuck: "confirm",
};
export const ATTEMPTS_LEFT_OUT =
  "Studio can't simulate a failure after more than 1,000 attempts.";
const NOT_RECORDED = "the platform didn't record it";
/** The undo step a step's finished status ran: undone, or released. */
const RAN_PHASES: Readonly<Partial<Record<string, Phase>>> = {
  undone: "undo",
  cancelled: "cancel",
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const TOO_LARGE_FOR_TEST_DATA =
  "This run's data is larger than test data holds (1 MB, 1,000 entries a section), so Studio kept nothing.";
export const UNKNOWN_ENVIRONMENT =
  "Studio can't tell which environment this run is from, so it can't keep its data.";
export const NO_STEPS_RECORDED =
  "Studio can't copy this run: the platform didn't record its steps.";
const FAILED = new Set<RunStatus>(["failed", "timed_out"]);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const escape = (key: string) => key.replace(/~/g, "~0").replace(/\//g, "~1");
const unescape = (key: string) => key.replace(/~1/g, "/").replace(/~0/g, "~");

export function testDataFromRun(
  source: RunSource,
  draft: Workflow,
  runPrints: ReadonlyMap<string, StepFingerprints>,
  now: string,
): RunTestData | { refused: string } {
  if (!UUID.test(source.environmentId)) return { refused: UNKNOWN_ENVIRONMENT };
  if (source.facts.length > OVERLAY_FACTS_LIMIT)
    return { refused: TOO_LARGE_FOR_TEST_DATA };
  const reached =
    Object.keys(source.record.completed).length > 0 ||
    source.record.active.length > 0 ||
    source.record.incidents.length > 0;
  if (!source.facts.length && reached) return { refused: NO_STEPS_RECORDED };
  const provenance: Required<Provenance> = {
    runId: source.runId,
    runEnvironmentId: source.environmentId,
  };
  const inDraft = new Map(
    allSteps(draft.spec.steps).map((step) => [step.id, step]),
  );
  const pins: Record<string, PinEntry> = {};
  const humans: Record<string, HumanEntry> = {};
  const signals: Record<string, SignalEntry> = {};
  const leftOut: LeftOut[] = [];
  const recomputed = new Set<string>();
  const visited = new Set<string>();
  const stopAt = FAILED.has(source.status) ? source.failedStep : null;
  for (const fact of source.facts) {
    const key = fact.instance_key || fact.node_id;
    const step = inDraft.get(fact.node_id);
    const kind = fact.kind as string;
    const copied =
      pinned(kind, step) || kind === "humanTask" || kind === "signal";
    if (step) visited.add(key).add(fact.node_id);
    if (!copied && step && fact.status === "succeeded")
      recomputed.add(fact.node_id);
    // Only what finished is copied; the failed step and steps at work get nothing.
    if (!copied || fact.status !== "succeeded" || key === stopAt?.key) continue;
    if (!step) {
      leftOut.push({
        key,
        reason: "not-in-draft",
        detail: "not in this draft",
      });
      continue;
    }
    const omitted = fact.omissions?.find((item) => item.path === "/output");
    if (omitted) {
      leftOut.push({
        key,
        reason: "omitted",
        detail: OMISSION_WORDS[omitted.reason] ?? "The platform left it out.",
      });
      continue;
    }
    if (!("output" in fact)) {
      leftOut.push({
        key,
        reason: "not-recorded",
        detail: NOT_RECORDED,
      });
      continue;
    }
    const output = fact.output as Json;
    if (kind === "humanTask") {
      // Only the typed answer: never who answered or the task's ID.
      if (!isRecord(output) || typeof output["decision"] !== "string") {
        leftOut.push({
          key,
          reason: "not-recorded",
          detail: NOT_RECORDED,
        });
        continue;
      }
      humans[key] = {
        decision: output["decision"],
        data: (output["data"] ?? {}) as Json,
        source: "run",
        ...provenance,
      };
    } else if (kind === "signal") {
      signals[key] = {
        payload: (isRecord(output) && "payload" in output
          ? output["payload"]
          : output) as Json,
        source: "run",
        ...provenance,
      };
    } else {
      const prints = runPrints.get(fact.node_id);
      if (!prints) {
        leftOut.push({
          key,
          reason: "not-in-draft",
          detail: "not in this draft",
        });
        continue;
      }
      // The run's version's hashes: a step changed since reads as stale.
      pins[key] = {
        output,
        source: "run",
        pinnedAt: now,
        configHash: prints.config,
        contractHash: prints.contract,
        upstreamHash: prints.upstream,
        ...provenance,
      };
    }
  }
  // An agent's turns and its calls' results, for the agents whose output was copied.
  const aiTurns: Record<string, AiTurnsEntry> = {};
  for (const [key, entry] of Object.entries(source.agents?.aiTurns ?? {}))
    if (pins[key]) aiTurns[key] = entry;
  for (const [key, entry] of Object.entries(source.agents?.pins ?? {}))
    if (aiTurns[callOf(key)?.agent ?? ""]) pins[key] = entry;
  // Each failure a step's On error handled becomes a simulated one: its
  // code, outcome and attempts, never its message (run data, and the
  // platform's copy for the code applies). What a simulation can't take
  // is left out, so the result is always test data Studio can keep.
  const errors: Record<string, ErrorEntry> = {};
  // A transaction's own failure follows from its steps', copied below.
  const transactions = new Set(
    (source.transactions ?? []).map(({ instance_key }) => instance_key),
  );
  for (const failure of handledFailures(source.record, source.facts)) {
    const step = inDraft.get(failure.step);
    if (
      (step?.kind as string) === "transaction" &&
      transactions.has(failure.key)
    )
      continue;
    if (!step) {
      leftOut.push({
        key: failure.key,
        reason: "not-in-draft",
        detail: "not in this draft",
      });
      continue;
    }
    // A wait's failure is its test data answer, Time out or Expire, which
    // takes its On error; Execute sends no failure for these kinds.
    const timeout = WAIT_TIMEOUTS[step.kind];
    if (timeout) {
      if (failure.code !== timeout)
        leftOut.push({
          key: failure.key,
          reason: "code",
          detail: CODE_LEFT_OUT,
        });
      else if (step.kind === "signal")
        signals[failure.key] = { outcome: "timeout" };
      else humans[failure.key] = { outcome: "expire" };
      continue;
    }
    if (!ERROR_CODE.test(failure.code) || failure.code.length > 128) {
      leftOut.push({ key: failure.key, reason: "code", detail: CODE_LEFT_OUT });
      continue;
    }
    if (failure.attempts > MAX_ATTEMPTS) {
      leftOut.push({
        key: failure.key,
        reason: "attempts",
        detail: ATTEMPTS_LEFT_OUT,
      });
      continue;
    }
    const outcome = OUTCOMES.find((known) => known === failure.outcome);
    errors[failure.key] = {
      code: failure.code,
      ...(outcome ? { outcome } : {}),
      attempts: Math.max(0, failure.attempts),
      source: "run",
      ...provenance,
    };
  }
  // What undid a transaction, or left it in doubt: the failure of each of
  // its steps, with what it may have changed, so Execute undoes the same
  // steps. Never a message. An undo that got stuck can't be copied yet.
  const facts = new Map(
    source.facts.map((fact) => [fact.instance_key || fact.node_id, fact]),
  );
  for (const view of source.transactions ?? []) {
    const failed = new Map<
      string,
      { effect: "none" | "unknown"; unknown: boolean }
    >();
    if (view.cause)
      failed.set(view.cause.instance_key, {
        effect: view.cause.effect,
        unknown: false,
      });
    for (const one of view.participants) {
      if (one.status === "failed" || one.status === "unknown")
        failed.set(one.instance_key, {
          effect: one.effect,
          unknown: one.status === "unknown",
        });
      const phase = STUCK_PHASES[one.status];
      if (phase)
        leftOut.push({
          key: phaseKey(one.instance_key, phase),
          reason: "undo",
          detail: UNDO_LEFT_OUT[phase],
        });
      // An undo step that ran without a fact of its own: Execute asks for
      // its test output, and the list says why it wasn't copied.
      const ran = RAN_PHASES[one.status];
      const ranKey = ran ? phaseKey(one.instance_key, ran) : null;
      if (
        ranKey &&
        !facts.has(ranKey) &&
        inDraft.has(instanceStep(one.instance_key))
      )
        leftOut.push({
          key: ranKey,
          reason: "not-recorded",
          detail: NOT_RECORDED,
        });
    }
    for (const [key, { effect, unknown }] of failed) {
      if (Object.hasOwn(errors, key)) continue;
      const step = inDraft.get(instanceStep(key));
      if (!step) {
        leftOut.push({
          key,
          reason: "not-in-draft",
          detail: "not in this draft",
        });
        continue;
      }
      const fact = facts.get(key);
      const code =
        fact?.error_code ??
        (view.cause?.instance_key === key ? view.cause.code : null);
      if (!code || !ERROR_CODE.test(code) || code.length > 128) {
        leftOut.push({ key, reason: "code", detail: CODE_LEFT_OUT });
        continue;
      }
      const attempts = fact?.attempts ?? 1;
      if (attempts > MAX_ATTEMPTS) {
        leftOut.push({ key, reason: "attempts", detail: ATTEMPTS_LEFT_OUT });
        continue;
      }
      errors[key] = {
        code,
        ...(unknown ? { outcome: "unknown" } : {}),
        attempts: Math.max(0, attempts),
        // What it may have changed is for a step with something to undo; an
        // unknown outcome may always have changed something.
        ...(undoChoiceOf(step) ? { effect: unknown ? "unknown" : effect } : {}),
        source: "run",
        ...provenance,
      };
    }
  }
  if (
    [pins, humans, signals, errors, aiTurns].some(
      (section) => Object.keys(section).length > SECTION_LIMIT,
    )
  )
    return { refused: TOO_LARGE_FOR_TEST_DATA };
  const data: StudioTestData = {
    ...emptyTestData(now),
    input: { value: source.record.input as Json, source: "run", ...provenance },
    ...(Object.keys(pins).length ? { pins } : {}),
    ...(Object.keys(humans).length ? { humans } : {}),
    ...(Object.keys(signals).length ? { signals } : {}),
    ...(Object.keys(errors).length ? { errors } : {}),
    ...(Object.keys(aiTurns).length ? { aiTurns } : {}),
  };
  if (!fitsTestData(data)) return { refused: TOO_LARGE_FOR_TEST_DATA };
  return {
    data,
    pointers: [
      "/input",
      ...Object.keys(pins).map((key) => `/pins/${escape(key)}`),
      ...Object.keys(humans).map((key) => `/humans/${escape(key)}`),
      ...Object.keys(signals).map((key) => `/signals/${escape(key)}`),
      ...Object.keys(errors).map((key) => `/errors/${escape(key)}`),
      ...Object.keys(aiTurns).map((key) => `/aiTurns/${escape(key)}`),
    ],
    leftOut,
    stopAt,
    recomputed: [...recomputed],
    reached: [...visited],
    ...(source.agents ? { agents: source.agents } : {}),
  };
}

/**
 * Merge: the run's entries replace the test data of every step the run
 * reached, the failed one included (Execute then stops where the run
 * failed); entries of steps the run didn't reach stay.
 */
export function mergedTestData(
  current: StudioTestData,
  fromRun: Pick<RunTestData, "data" | "reached">,
  now: string,
): StudioTestData {
  const reached = new Set(fromRun.reached);
  const merged: StudioTestData = { ...current, updatedAt: now };
  if (fromRun.data.input) merged.input = fromRun.data.input;
  for (const section of [
    "pins",
    "humans",
    "signals",
    "errors",
    "aiTurns",
  ] as const) {
    // A call's pin goes with its agent, whose turns the run's replace.
    const kept = Object.fromEntries(
      Object.entries(current[section] ?? {}).filter(
        ([key]) => !reached.has(key) && !reached.has(callOf(key)?.agent ?? ""),
      ),
    );
    const entries = { ...kept, ...(fromRun.data[section] ?? {}) };
    if (Object.keys(entries).length)
      Object.assign(merged, { [section]: entries });
    else delete merged[section];
  }
  return merged;
}

/** "check", "check and log", "check, log and send" */
export function listText(items: readonly string[]): string {
  return items.length > 1
    ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`
    : (items[0] ?? "");
}
/** A wait's answers, or only the ones where it ran out of time (Time out, Expire). */
function answers(
  section: Record<string, HumanEntry | SignalEntry> | undefined,
  ranOut: boolean,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(section ?? {}).filter(
      ([, entry]) => !!entry.outcome === ranOut,
    ),
  );
}
/** "the run's input, fetch's output, approve's answer, wait-for-reply's signal and submit's failure" */
function copiedText(data: StudioTestData): string {
  const named = (
    section: Record<string, unknown> | undefined,
    one: string,
    many: string,
  ) => {
    const counts = new Map<string, number>();
    for (const key of Object.keys(section ?? {}))
      counts.set(instanceStep(key), (counts.get(instanceStep(key)) ?? 0) + 1);
    return [...counts].map(([step, n]) => `${step}'s ${n === 1 ? one : many}`);
  };
  const parts = [
    ...(data.input ? ["the run's input"] : []),
    // A call's result is said with its agent's turns.
    ...named(
      Object.fromEntries(
        Object.entries(data.pins ?? {}).filter(([key]) => !callOf(key)),
      ),
      "output",
      "outputs",
    ),
    ...named(answers(data.humans, false), "answer", "answers"),
    ...named(answers(data.humans, true), "expiry", "expiries"),
    ...named(answers(data.signals, false), "signal", "signals"),
    ...named(answers(data.signals, true), "time out", "time outs"),
    ...named(data.errors, "failure", "failures"),
    ...named(data.aiTurns, "turns", "turns"),
  ];
  // A long run: the first few by name, then how many more.
  const shown =
    parts.length > 6
      ? [...parts.slice(0, 5), `the data of ${parts.length - 5} more steps`]
      : parts;
  return listText(shown) || "nothing";
}
/**
 * The Merge or Replace question when test data is already there, in three
 * paragraphs: what each answer does; what Studio copies and where Execute
 * stops; who can open the copied entries. Sentences start with a word, never
 * a step's name.
 */
export function mergeQuestion(
  built: RunTestData,
  existing: number,
  environment: string,
): string {
  const stop = built.stopAt
    ? ` Execute stops at ${instanceStep(built.stopAt.key)}, where the run failed.`
    : "";
  const again = built.recomputed.length
    ? ` Studio works out ${listText(built.recomputed)} again from the copied data.`
    : "";
  return [
    `Your test data already has ${existing} ${existing === 1 ? "entry" : "entries"}. Merge keeps the ones for steps this run didn't reach. Replace removes them.`,
    `Studio copies ${copiedText(built.data)}.${stop}${again}`,
    `Each entry is marked as data from a run in ${environment}, so only people who can read those runs can open it.`,
  ].join("\n\n");
}

const CHECK_PHRASES: Readonly<Record<CheckCode, string>> = {
  "WV-SCHEMA-SECRET_VALUE": "marked secret",
  "WV-SCHEMA-CLASSIFICATION": "Weave can't tell whether it's secret",
  "WV-STUDIO-TESTDATA-SCHEMA": "doesn't fit the step's fields",
  "WV-STUDIO-TESTDATA-UNRESOLVED": "its fields aren't known yet",
  "WV-STUDIO-TESTDATA-PATTERN": "looks like a key or a token",
};
const phraseOf = (item: LeftOut) =>
  item.reason === "omitted"
    ? item.detail === OMISSION_WORDS.classified_secret
      ? "marked secret"
      : "left out by the platform"
    : item.reason === "code"
      ? "a code Studio can't simulate"
      : item.reason === "attempts"
        ? "more than 1,000 attempts"
        : item.reason === "undo"
          ? UNDO_LEFT_OUT_SHORT[splitPhase(item.key)?.phase ?? "undo"]
          : item.detail;

/** "Left out 2 values: send (marked secret), log (not in this draft)."; "" when nothing was. */
export function leftOutText(
  leftOut: readonly LeftOut[],
  refused: readonly { pointer: string; code: CheckCode }[],
): string {
  const items = [
    ...leftOut.map((item) => `${item.key} (${phraseOf(item)})`),
    ...refused.map(
      ({ pointer, code }) =>
        `${unescape(pointer.split("/").slice(2).join("/") || pointer)} (${CHECK_PHRASES[code] ?? "refused"})`,
    ),
  ];
  if (!items.length) return "";
  return `Left out ${items.length} ${items.length === 1 ? "value" : "values"}: ${items.join(", ")}.`;
}

/** The left-out lines a toast shows: at most `limit`, then "and N more". */
export function leftOutItems(lines: readonly string[], limit = 3): string[] {
  return lines.length > limit
    ? [...lines.slice(0, limit), `and ${lines.length - limit} more`]
    : [...lines];
}
