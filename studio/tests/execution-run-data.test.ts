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
// Results of an execution that ran on data from a run or a test call: they
// stay in memory and never reach this computer, whatever step they belong to.
import { describe, expect, it } from "vitest";
import type { StoreBackend } from "../src/app/editor/state/browser-store";
import type {
  ExecuteResponse,
  TraceEntry,
} from "../src/app/editor/state/execution";
import {
  ExecutionService,
  type ExecutionHost,
} from "../src/app/editor/state/execution-service";
import type { StepFingerprints } from "../src/app/editor/state/fingerprints";
import type { StudioTestData } from "../src/app/editor/state/test-data";
import type { Workflow } from "../src/app/model";
import { COMPILE, print } from "./execution-fixtures";

const WORKFLOW = {
  apiVersion: "weave/v1alpha1",
  kind: "Workflow",
  metadata: { name: "orders", version: "1.0.0" },
  spec: {
    steps: [
      { id: "ask", kind: "llm", with: {} },
      { id: "check", kind: "action", uses: "crm.check@1.0.0", with: {} },
      { id: "support", kind: "agent", with: {} },
      { id: "shape", kind: "transform", with: {} },
    ],
  },
} as unknown as Workflow;
const EMPTY: StudioTestData = {
  schemaVersion: 1,
  kind: "weave.studio/testData",
  updatedAt: "2026-10-26T10:00:00Z",
};
const RUN = {
  runId: "9d8c7b6a-1111-4222-8333-444455556666",
  runEnvironmentId: "3f2a9c1e-1111-4222-8333-444455556666",
};
const PIN = {
  pinnedAt: "2026-10-26T10:00:00Z",
  configHash: print(1).config,
  contractHash: print(1).contract,
  upstreamHash: print(1).upstream,
};
const entry = (nodeId: string, index: number, output: unknown): TraceEntry => ({
  index,
  nodeId,
  instanceKey: "",
  kind: nodeId,
  status: "completed",
  output: output as never,
});
/** Every step ran; `shape` copies what `ask` answered, as a later step would. */
const answer = (marker: string): ExecuteResponse => ({
  status: "completed",
  compile: COMPILE,
  trace: [
    entry("ask", 0, { text: marker }),
    entry("check", 1, { ok: marker }),
    entry("support", 2, { reply: marker }),
    entry("shape", 3, { copy: marker }),
  ],
});

interface Pending {
  body: unknown;
  answer: (value: unknown) => void;
}

function fixture() {
  const values = new Map<string, string>();
  const backend: StoreBackend = {
    keys: async (prefix) =>
      [...values.keys()].filter((key) => key.startsWith(prefix)),
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => (values.set(key, value), true),
    remove: async (key) => values.delete(key),
  };
  const sent: Pending[] = [];
  const state = {
    testData: EMPTY,
    prints: new Map<string, StepFingerprints>([
      ["ask", print(1)],
      ["check", print(2)],
      ["support", print(3)],
      ["shape", print(4)],
    ]),
  };
  const host: ExecutionHost = {
    api: {
      request: <T>(_path: string, _method = "GET", body?: unknown) =>
        new Promise<T>((answer) =>
          sent.push({ body, answer: answer as (value: unknown) => void }),
        ),
    },
    backend,
    now: () => new Date("2026-10-26T12:04:00Z"),
    draft: () => ({
      id: "d-1",
      revision: 1,
      source: "{}",
      format: "json",
      workflow: WORKFLOW,
    }),
    place: () => ({ prefix: "p:s:t:pr:" }),
    connected: () => false,
    definitions: () => [],
    testData: () => state.testData,
    prints: () => state.prints,
    inputSchema: () => ({ type: "object" }),
  };
  const service = new ExecutionService(host);
  /** Runs one execution to its answer. */
  const execute = async (
    response: ExecuteResponse,
    target: { mode: "workflow" | "step"; stepId?: string } = {
      mode: "workflow",
    },
  ) => {
    const done = service.execute(target);
    await new Promise((settled) => setTimeout(settled, 0));
    sent[sent.length - 1]!.answer(response);
    await done;
  };
  const kept = () => values.get("p:s:t:pr:weave.lastExecution.d-1") ?? "";
  return { service, state, sent, values, execute, kept };
}

const withData = (data: Partial<StudioTestData>): StudioTestData => ({
  ...EMPTY,
  ...data,
});
/** Test data that carries one entry from a run, in each place it can sit. */
const RUN_SOURCED: Record<string, StudioTestData> = {
  "the workflow input": withData({
    input: { value: { id: "c-1" }, source: "run", ...RUN },
  }),
  "an AI task's pin": withData({
    pins: { ask: { output: { text: "hi" }, source: "test-call", ...PIN } },
  }),
  "an action's pin": withData({
    pins: { check: { output: { ok: 1 }, source: "run", ...RUN, ...PIN } },
  }),
  "an agent's pin": withData({
    pins: { support: { output: { reply: "x" }, source: "run", ...PIN } },
  }),
  "a tool call's pinned result": withData({
    pins: {
      "support#1.1": { output: { found: true }, source: "run", ...PIN },
    },
  }),
  "an agent's saved turns": withData({
    aiTurns: {
      support: { turns: [{ final: { reply: "x" } }], source: "run", ...RUN },
    },
  }),
  "a called workflow's mock": withData({
    workflows: {
      "notify@1.0.0": {
        mocks: { send: { output: { id: "m" }, source: "run", ...RUN } },
      },
    },
  }),
  "a scripted signal": withData({
    signals: { wait: { payload: { ok: true }, source: "test-call" } },
  }),
  "a scripted person's answer": withData({
    humans: { approve: { decision: "yes", data: {}, source: "run" } },
  }),
  "a pin that names its run but says manual": withData({
    pins: { check: { output: { ok: 1 }, source: "manual", ...RUN, ...PIN } },
  }),
  "a simulated failure": withData({
    errors: { check: { code: "CRM.DOWN", source: "run" } },
  }),
};

/** The same test data entered by hand: no source from a run, no run named. */
const byHand = (data: StudioTestData): StudioTestData =>
  JSON.parse(JSON.stringify(data), (key, value) =>
    key === "runId" || key === "runEnvironmentId"
      ? undefined
      : key === "source" && (value === "run" || value === "test-call")
        ? "manual"
        : value,
  );

describe("results of an execution that ran on a run's data", () => {
  for (const [place, testData] of Object.entries(RUN_SOURCED))
    it(`are never kept on this computer when ${place} came from a run, and are when it was entered by hand`, async () => {
      const { service, state, execute, kept } = fixture();
      await service.open("d-1");
      state.testData = byHand(testData);
      await execute(answer("BY-HAND-12"));
      expect(JSON.parse(kept()).steps["shape"].output).toEqual({
        copy: "BY-HAND-12",
      });
      state.testData = testData;
      await execute(answer("RUN-DATA-41"));
      expect(kept()).not.toContain("RUN-DATA-41");
      // They stay in memory for this session.
      expect(service.results()?.steps["shape"]?.output).toEqual({
        copy: "RUN-DATA-41",
      });
    });

  it("count a run's entry only when the execution runs its step", async () => {
    const { service, state, execute, kept } = fixture();
    await service.open("d-1");
    state.testData = RUN_SOURCED["an agent's pin"]!;
    await execute(
      { ...answer("SLICE-5"), trace: [entry("ask", 0, { text: "SLICE-5" })] },
      { mode: "step", stepId: "ask" },
    );
    expect(JSON.parse(kept()).steps["ask"].output).toEqual({ text: "SLICE-5" });
    await execute(answer("WHOLE-6"));
    expect(kept()).not.toContain("WHOLE-6");
  });

  const real = {
    id: "3f2a9c1e-1111-4222-8333-444455556666",
    run_id: RUN.runId,
    status: "succeeded" as const,
    side_effect: "read_only" as const,
    pending: [],
    error: null,
    attempts: 1,
    started_at: "2026-10-26T12:00:00Z",
    ended_at: "2026-10-26T12:00:01Z",
    duration_ms: 1000,
  };
  /** What a host answers: each step's mock where it got one, else a simulated value; `shape` copies `ask`. */
  const echo = (body: unknown): ExecuteResponse => {
    const mocks = (body as { mocks: Record<string, unknown> }).mocks;
    const out = (id: string) => mocks[`node:${id}`] ?? { simulated: id };
    return {
      status: "completed",
      compile: COMPILE,
      trace: [
        entry("ask", 0, out("ask")),
        entry("check", 1, out("check")),
        entry("support", 2, out("support")),
        entry("shape", 3, { copy: out("ask") }),
      ],
    };
  };
  for (const step of ["ask", "check", "support"])
    it(`keep no value of ${step}'s real result, through two executions`, async () => {
      const { service, sent, kept } = fixture();
      await service.open("d-1");
      service.recordTestCall(
        step,
        { ...real, output: { real: "REAL-7f3" } },
        { id: "env-local", name: "local" },
        print(1).execution,
      );
      for (const round of [0, 1]) {
        const done = service.execute({ mode: "workflow" });
        await new Promise((settled) => setTimeout(settled, 0));
        sent[round]!.answer(echo(sent[round]!.body));
        await done;
        expect(kept()).not.toContain("REAL-7f3");
      }
    });

  it("an execution on test data alone, none of it from a run, keeps its results again", async () => {
    const { service, state, sent, execute, kept } = fixture();
    await service.open("d-1");
    state.testData = RUN_SOURCED["the workflow input"]!;
    await execute(answer("RUN-DATA-41"));
    expect(kept()).not.toContain("RUN-DATA-41");
    state.testData = EMPTY;
    const done = service.execute({ mode: "workflow" }, { fresh: true });
    await new Promise((settled) => setTimeout(settled, 0));
    sent[1]!.answer(answer("FRESH-3"));
    await done;
    expect(JSON.parse(kept()).steps["shape"].output).toEqual({
      copy: "FRESH-3",
    });
  });
});
