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
// Keep as test data after an AI agent ran for real: its answer and the turns
// its agent log shows become test data marked as the test run's, checked by
// the host; reading the log needs permission to read runs; a change of
// account, environment, draft or step while it reads keeps nothing.
import { describe, expect, it } from "vitest";
import { ApiError } from "../src/app/api";
import { keepAgentTestRun } from "../src/app/editor/agents/agent-keep";
import type { StoreBackend } from "../src/app/editor/state/browser-store";
import { TestDataService } from "../src/app/editor/state/test-data-service";
import { freshWorkflow, type Step } from "../src/app/model";
import { agentLog, call, turn } from "./agent-log-fixture";

const RUN = "7d20b5c1-0000-4000-8000-000000000001";
/** A run Debug in editor copied earlier, which left out a turn of two agents. */
const EARLIER = "3e5d7a91-0000-4000-8000-000000000002";
const EARLIER_ASSISTANT = {
  agent: "assistant",
  turn: 3,
  place: 2,
  text: "look_up_record, turn 3 · Left out.",
};
const EARLIER_TRIAGE = {
  agent: "triage",
  turn: 2,
  place: 1,
  text: "classify, turn 2 · Left out.",
};
const ENV = "0f5c3c2e-1111-4111-8111-111111111111";

function workflow() {
  const made = freshWorkflow();
  made.spec.steps.push({
    id: "assistant",
    kind: "agent",
    uses: "weave-agentic-turn@1.0.0",
    profile: "assistant",
    connection: "ai",
    instructions: { literal: "Answer." },
    prompt: { literal: "Status?" },
    tools: [
      {
        name: "look_up_record",
        description: "Reads a record.",
        action: "records.look-up@1.2.0",
        connection: "records",
      },
    ],
  } as unknown as Step);
  made.spec["llmProfiles"] = {
    assistant: {
      provider: "openai-chat",
      model: "qwen3:4b",
      outputSchema: { type: "string" },
    },
  };
  return made;
}

/** A log of two turns: one call, then the answer. */
const LOG = agentLog({
  node_id: "assistant",
  instance_key: "",
  turns: [
    turn({ calls: [call()] }),
    turn({
      turn: 2,
      calls: [],
      final: { available: true, value: "REF-1029 is open.", omissions: [] },
    }),
  ],
});

function setup(
  options: {
    log?: unknown;
    refused?: Record<string, { code: string; turns?: number[] }>;
  } = {},
) {
  const reads: string[] = [];
  const values = new Map<string, string>();
  const backend: StoreBackend = {
    keys: async () => [...values.keys()],
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => (values.set(key, value), true),
    remove: async (key) => values.delete(key),
  };
  const api = {
    environment: "/api/v1/tenants/t/environments/e",
    request: async <T>(path: string, _method?: string, body?: unknown) => {
      if (path === "/studio/local/testdata/check") {
        const data = (body as { testData: Record<string, object> }).testData;
        const paths = [
          ...Object.keys(data["aiTurns"] ?? {}).map((k) => `/aiTurns/${k}`),
          ...Object.keys(data["pins"] ?? {}).map((k) => `/pins/${k}`),
        ];
        return {
          entries: paths.map((path) =>
            options.refused?.[path]
              ? { path, ok: false, ...options.refused[path] }
              : { path, ok: true },
          ),
        } as T;
      }
      reads.push(path);
      if (options.log instanceof Error) throw options.log;
      return (options.log ?? { items: [LOG], next_cursor: null }) as T;
    },
  };
  const testData = new TestDataService({
    api,
    backend,
    now: () => new Date("2026-11-30T10:00:00Z"),
    inputs: () => ({
      source: "{}",
      definitions: [],
      schemaOf: () => ({}) as never,
    }),
    isAgent: () => true,
  });
  return { api, testData, reads };
}

const keep = (
  made: ReturnType<typeof setup>,
  holds: () => boolean = () => true,
) =>
  keepAgentTestRun(
    {
      api: made.api as never,
      testData: made.testData,
      definition: workflow(),
      now: "2026-11-30T10:00:00Z",
    },
    {
      stepId: "assistant",
      runId: RUN,
      environmentId: ENV,
      environment: "development",
      holds,
    },
  );

describe("keeping an AI agent's real run as test data", () => {
  it("keeps the answer and every turn, each call's result as its pin, marked as the test run's", async () => {
    const made = setup();
    const outcome = await keep(made);
    expect(outcome).toMatchObject({
      kind: "kept",
      text: "Kept the answer and 2 turns as test data.",
      items: [],
    });
    expect(made.reads).toEqual([
      `/api/v1/tenants/t/environments/e/runs/${RUN}/agents/assistant/log?limit=20`,
    ]);
    const data = made.testData.data();
    const provenance = {
      source: "test-call",
      runId: RUN,
      runEnvironmentId: ENV,
    };
    expect(data.aiTurns?.["assistant"]).toEqual({
      turns: [
        {
          toolCalls: [
            { name: "look_up_record", arguments: { record_id: "REF-1029" } },
          ],
        },
        { final: "REF-1029 is open." },
      ],
      ...provenance,
    });
    expect(data.pins?.["assistant#1.1"]).toMatchObject({
      output: { status: "open", owner: "team-a" },
      ...provenance,
    });
  });
  it("offers no turn to add back when every turn was kept", async () => {
    expect(await keep(setup())).toMatchObject({ kind: "kept", addTurn: null });
  });
  it("Undo puts the test data back as it was, and takes back what Test answer says it left out", async () => {
    const made = setup({
      refused: {
        "/aiTurns/assistant": {
          code: "WV-STUDIO-TESTDATA-PATTERN",
          turns: [0],
        },
      },
    });
    const outcome = await keep(made);
    if (outcome.kind !== "kept") throw new Error(outcome.kind);
    expect(outcome.undo()).toBe(true);
    expect(made.testData.data().aiTurns).toBeUndefined();
    expect(made.testData.copyNotes()).toEqual({});
  });
  it("Undo gives the agent back what an earlier copy left out of it, and other agents keep theirs", async () => {
    const made = setup({
      refused: {
        "/aiTurns/assistant": {
          code: "WV-STUDIO-TESTDATA-PATTERN",
          turns: [0],
        },
      },
    });
    made.testData.keepCopyNotes(EARLIER, [EARLIER_ASSISTANT, EARLIER_TRIAGE]);
    const outcome = await keep(made);
    if (outcome.kind !== "kept") throw new Error(outcome.kind);
    expect(made.testData.copyNotes()["assistant"]?.runId).toBe(RUN);
    expect(outcome.undo()).toBe(true);
    expect(made.testData.copyNotes()).toEqual({
      assistant: { runId: EARLIER, notes: [EARLIER_ASSISTANT] },
      triage: { runId: EARLIER, notes: [EARLIER_TRIAGE] },
    });
  });
  it("Undo does nothing once the test data changed since, and the list stays", async () => {
    const made = setup({
      refused: {
        "/aiTurns/assistant": {
          code: "WV-STUDIO-TESTDATA-PATTERN",
          turns: [0],
        },
      },
    });
    const outcome = await keep(made);
    if (outcome.kind !== "kept") throw new Error(outcome.kind);
    const changed = await made.testData.change(
      { ...made.testData.data(), input: { value: { a: 1 }, source: "manual" } },
      [],
    );
    if (!changed.ok) throw new Error(changed.message);
    expect(outcome.undo()).toBe(false);
    expect(made.testData.data().aiTurns?.["assistant"]).toBeDefined();
    expect(made.testData.copyNotes()["assistant"]?.notes).toHaveLength(1);
  });
  it("names a turn whose arguments look like a key or a token, and keeps the rest", async () => {
    const made = setup({
      refused: {
        "/aiTurns/assistant": {
          code: "WV-STUDIO-TESTDATA-PATTERN",
          turns: [0],
        },
      },
    });
    const outcome = await keep(made);
    expect(outcome).toMatchObject({
      kind: "kept",
      text: "Kept the answer and 1 of 2 turns as test data.",
      items: [
        "look_up_record, turn 1 · Left out: these arguments hold text that looks like a key or a token.",
      ],
      // Add turn 1 puts a turn back at the start, before the answer kept.
      addTurn: 0,
    });
    expect(made.testData.data().aiTurns?.["assistant"]?.turns).toEqual([
      { final: "REF-1029 is open." },
    ]);
  });
  it("leaves Test answer the list of what it left out, with where the turn goes back, after its toast", async () => {
    const made = setup({
      refused: {
        "/aiTurns/assistant": {
          code: "WV-STUDIO-TESTDATA-PATTERN",
          turns: [0],
        },
      },
    });
    await keep(made);
    expect(made.testData.copyNotes()).toEqual({
      assistant: {
        runId: RUN,
        kept: true,
        notes: [
          {
            agent: "assistant",
            turn: 1,
            place: 0,
            text: "look_up_record, turn 1 · Left out: these arguments hold text that looks like a key or a token.",
          },
        ],
      },
    });
  });
  it("keeps what an earlier copy left out of other agents, each with its own run", async () => {
    const made = setup({
      refused: {
        "/aiTurns/assistant": {
          code: "WV-STUDIO-TESTDATA-PATTERN",
          turns: [0],
        },
      },
    });
    made.testData.keepCopyNotes(EARLIER, [EARLIER_ASSISTANT, EARLIER_TRIAGE]);
    await keep(made);
    expect(made.testData.copyNotes()).toMatchObject({
      assistant: { runId: RUN, kept: true, notes: [{ turn: 1, place: 0 }] },
      triage: { runId: EARLIER, notes: [EARLIER_TRIAGE] },
    });
    expect(made.testData.copyNotes()["triage"]).not.toHaveProperty("kept");
  });
  it("stops offering a left-out turn back once that agent's turns are saved again, and keeps its line", () => {
    const { testData } = setup();
    const other = {
      agent: "triage",
      turn: 2,
      place: 1,
      text: "classify, turn 2 · Left out.",
    };
    const line = "look_up_record, turn 1 · Left out.";
    testData.keepCopyNotes(
      RUN,
      [{ agent: "assistant", turn: 1, place: 0, text: line }, other],
      { kept: true },
    );
    testData.turnsSavedAgain("assistant");
    expect(testData.copyNotes()).toEqual({
      assistant: {
        runId: RUN,
        kept: true,
        notes: [{ agent: "assistant", turn: 1, text: line }],
      },
      triage: { runId: RUN, kept: true, notes: [other] },
    });
  });
  it("empties the agent's list an earlier copy left when it leaves nothing out, and keeps other agents'", async () => {
    const made = setup();
    made.testData.keepCopyNotes(EARLIER, [EARLIER_ASSISTANT, EARLIER_TRIAGE]);
    await keep(made);
    expect(made.testData.copyNotes()).toEqual({
      triage: { runId: EARLIER, notes: [EARLIER_TRIAGE] },
    });
  });
  it("keeps nothing when the answer looks like a key or a token", async () => {
    const made = setup({
      refused: {
        "/aiTurns/assistant": {
          code: "WV-STUDIO-TESTDATA-PATTERN",
          turns: [1],
        },
      },
    });
    expect(await keep(made)).toMatchObject({
      kind: "kept",
      text: "Nothing was kept.",
      items: [
        "assistant · Nothing was kept. Left out: this answer holds text that looks like a key or a token.",
      ],
    });
    expect(made.testData.data().aiTurns).toBeUndefined();
    expect(made.testData.data().pins).toBeUndefined();
  });
  it("says it needs permission to read runs when the platform refuses the log", async () => {
    const made = setup({
      log: new ApiError(403, { code: "WV-FORBIDDEN", message: "No." }),
    });
    expect(await keep(made)).toEqual({ kind: "no-read" });
    expect(made.testData.data().aiTurns).toBeUndefined();
  });
  it("says it couldn't read the log for any other failure", async () => {
    const made = setup({
      log: new ApiError(503, { code: "WV-UNAVAILABLE", message: "Down." }),
    });
    expect(await keep(made)).toEqual({
      kind: "refused",
      message: "Couldn't read the agent log, so nothing was kept.",
    });
  });
  it("says nothing was kept when the agent log has no turns for the step", async () => {
    for (const items of [
      [],
      [agentLog({ node_id: "other", instance_key: "" })],
    ])
      expect(await keep(setup({ log: { items, next_cursor: null } }))).toEqual({
        kind: "refused",
        message:
          "The agent log has no turns for this step, so nothing was kept.",
      });
  });
  it("keeps nothing when what it was asked for changed while it read", async () => {
    const made = setup();
    let holding = true;
    const outcome = keep(made, () => holding);
    holding = false;
    expect(await outcome).toEqual({ kind: "stale" });
    expect(made.testData.data().aiTurns).toBeUndefined();
  });
  it("says why when the platform left the answer out", async () => {
    const made = setup({
      log: {
        items: [
          agentLog({
            node_id: "assistant",
            instance_key: "",
            turns: [
              turn({
                calls: [],
                final: {
                  available: false,
                  value: null,
                  omissions: [{ path: "", reason: "classified_secret" }],
                },
              }),
            ],
          }),
        ],
        next_cursor: null,
      },
    });
    expect(await keep(made)).toMatchObject({
      kind: "refused",
      message: expect.stringContaining("Nothing was kept"),
    });
  });
});
