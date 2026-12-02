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
// Keep as test data after an AI agent ran for real in an environment: the
// answer and the turns its agent log shows become the agent's saved turns,
// each call's result its pin, all marked as the test run's data, so the
// platform reads them back only for people who may read that run. The log
// is read with the person's own permission to read runs; the host's check
// sees every entry before it is kept, as Debug in editor's copy, and what
// holds text shaped like a key or a token is left out and named, in the
// toast and in Test answer after it. Nothing is kept when what it was asked
// for changed while it read.
import type { Workflow } from "../../model";
import type { RunViewsApi } from "../../operate/run-contracts";
import { formatPointer } from "../../forms/core/json";
import type { TestDataService } from "../state/test-data-service";
import type { StudioTestData } from "../state/test-data";
import {
  agentDataFromLogs,
  agentLeftOut,
  agentPointer,
  withoutAgentTurns,
} from "./agent-from-run";
import { logFailure, readAgentLog, type AgentLog } from "./agent-log-api";
import { callOf } from "./agent-calls";
import { keptUntilClosed } from "../state/session-only";
import { PATTERN_CODE } from "../state/test-data-check";
import { leftOutText } from "../runs-tab/debug-from-run";

/** The agent log holds no turns for the step: its line sits under a result that counts them. */
const NO_TURNS =
  "The agent log has no turns for this step, so nothing was kept.";

export interface KeepRunHost {
  api: RunViewsApi;
  testData: Pick<
    TestDataService,
    | "data"
    | "keepFromRun"
    | "restore"
    | "version"
    | "sessionOnly"
    | "copyNotes"
    | "keepCopyNotes"
    | "dismissCopyNotes"
  >;
  /** The draft the turns are kept for, as it is now. */
  definition: Workflow;
  now: string;
}
export interface KeepRunRequest {
  stepId: string;
  runId: string;
  /** The environment the test ran in: its ID (kept with the data) and name. */
  environmentId: string;
  environment: string;
  /** Whether the account, environment, draft, step and run it was asked for still hold. */
  holds(): boolean;
}
export type KeepRunOutcome =
  | {
      kind: "kept";
      /** The toast: what was kept, or that nothing was. */
      text: string;
      /** What was left out, one line each. */
      items: string[];
      /**
       * The toast's Undo: puts the test data back as it was, with what Test
       * answer said an earlier copy left out of the agent; false, changing
       * nothing, when the test data changed since.
       */
      undo(): boolean;
      /**
       * Where the first turn left out for its arguments goes back among the
       * kept turns: its Add turn N, with N one more; null when none was.
       */
      addTurn: number | null;
    }
  /** The person can't read runs there: only the answer can be kept. */
  | { kind: "no-read" }
  | { kind: "refused"; message: string }
  | { kind: "stale" };

const plural = (n: number, word: string) =>
  `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;

export async function keepAgentTestRun(
  host: KeepRunHost,
  request: KeepRunRequest,
): Promise<KeepRunOutcome> {
  const { stepId, runId } = request;
  let log: AgentLog | undefined;
  try {
    // A step test runs the agent once: its one activation is on the first page.
    const page = await readAgentLog(host.api, runId, stepId);
    log = page.items.find(
      (item): item is AgentLog =>
        !("unfit" in item) && (item.instance_key || item.node_id) === stepId,
    );
  } catch (error) {
    if (!request.holds()) return { kind: "stale" };
    return logFailure(error).kind === "refused"
      ? { kind: "no-read" }
      : {
          kind: "refused",
          message: "Couldn't read the agent log, so nothing was kept.",
        };
  }
  if (!request.holds()) return { kind: "stale" };
  if (!log) return { kind: "refused", message: NO_TURNS };
  const copy = agentDataFromLogs(
    [log],
    host.definition,
    {
      source: "test-call",
      runId,
      runEnvironmentId: request.environmentId,
    },
    host.now,
  );
  const entry = copy.aiTurns[stepId];
  if (!entry)
    return {
      kind: "refused",
      message: copy.notes.map((note) => note.text).join(" ") || NO_TURNS,
    };
  const previous = host.testData.data();
  // The test run's turns replace the agent's, and its calls' results theirs.
  const pins = Object.fromEntries(
    Object.entries(previous.pins ?? {}).filter(
      ([key]) => callOf(key)?.agent !== stepId,
    ),
  );
  const next: StudioTestData = {
    ...previous,
    updatedAt: host.now,
    aiTurns: { ...(previous.aiTurns ?? {}), [stepId]: entry },
    pins: { ...pins, ...copy.pins },
  };
  const pointers = [
    formatPointer(["aiTurns", stepId]),
    ...Object.keys(copy.pins).map((key) => formatPointer(["pins", key])),
  ];
  const kept = await host.testData.keepFromRun(
    next,
    pointers,
    request.holds,
    (data, agent, turns) => withoutAgentTurns(data, agent, turns, host.now),
  );
  if (!kept.ok)
    return "stale" in kept
      ? { kind: "stale" }
      : { kind: "refused", message: kept.message };
  // What the check found shaped like a key or a token, by its tool and turn.
  const shaped = kept.refused
    .filter(
      (item) => item.code === PATTERN_CODE && agentPointer(copy, item.pointer),
    )
    .map((item) => ({ pointer: item.pointer, turns: item.turns ?? null }));
  const others = leftOutText(
    [],
    kept.refused.filter(
      (item) => !shaped.some((one) => one.pointer === item.pointer),
    ),
  );
  const lines = agentLeftOut(copy, shaped);
  const items = [
    ...lines.map((line) => line.text),
    ...(others ? [others] : []),
  ];
  // Test answer keeps the same lines after the toast, with Add turn N there;
  // a Keep that left nothing out empties what an earlier copy left out of
  // this agent, and other agents keep theirs.
  const before = host.testData.copyNotes()[stepId];
  host.testData.keepCopyNotes(runId, lines, { kept: true, agents: [stepId] });
  const total = log.turns.length;
  const saved = host.testData.data().aiTurns?.[stepId];
  const count = saved?.turns.length ?? 0;
  const until = host.testData.sessionOnly(formatPointer(["aiTurns", stepId]));
  const text = !saved
    ? "Nothing was kept."
    : until
      ? keptUntilClosed(count)
      : count === total
        ? `Kept the answer and ${plural(count, "turn")} as test data.`
        : `Kept the answer and ${count} of ${plural(total, "turn")} as test data.`;
  // The turns before the first one left out are all kept, so it goes back
  // at its own place.
  const own = shaped.find(
    (item) => item.pointer === formatPointer(["aiTurns", stepId]),
  );
  const addTurn = saved && own?.turns?.length ? Math.min(...own.turns) : null;
  return {
    kind: "kept",
    text,
    items,
    undo: () => {
      if (!host.testData.restore(kept.previous, kept.version)) return false;
      if (before)
        host.testData.keepCopyNotes(before.runId, before.notes, {
          kept: !!before.kept,
          agents: [stepId],
        });
      else host.testData.dismissCopyNotes([stepId]);
      return true;
    },
    addTurn,
  };
}
