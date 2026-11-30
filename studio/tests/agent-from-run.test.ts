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
// Debug in editor of an AI agent: per call its log shows, the turns and the
// tools' results become test data from the run; what can't be copied is
// named; and what the host's check finds shaped like a key or a token is
// left out, turn by turn.
import { describe, expect, it } from "vitest";
import {
  agentDataFromLogs,
  agentLeftOutText,
  withoutAgentTurns,
} from "../src/app/editor/agents/agent-from-run";
import { callPrints } from "../src/app/editor/agents/agent-calls";
import {
  mergedTestData,
  testDataFromRun,
  type RunSource,
} from "../src/app/editor/runs-tab/debug-from-run";
import type { RunRecord } from "../src/app/editor/runs-tab/run-record";
import { emptyTestData } from "../src/app/editor/state/test-data-ops";
import type { StudioTestData } from "../src/app/editor/state/test-data";
import type { Step, Workflow } from "../src/app/model";
import type { StepFact } from "../src/app/operate/run-contracts";
import { agentLog, call, turn } from "./agent-log-fixture";

const RUN = "1c0d7f8a-4d66-4e7c-8b62-5a2c1d3e8f12";
const ENV = "4a1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const NOW = "2026-10-07T12:00:00Z";
const FROM_RUN = {
  source: "run",
  runId: RUN,
  runEnvironmentId: ENV,
} as const;
const LOOK_UP = {
  name: "look_up_record",
  description: "Look up a record.",
  action: "records.look-up@1.2.0",
  connection: "records",
};
const UPDATE = {
  name: "update_record",
  description: "Update a record.",
  action: "records.update@2.0.0",
  connection: "records",
};
const assistant = {
  id: "assistant",
  kind: "agent",
  profile: "assistant",
  tools: [LOOK_UP, UPDATE],
} as unknown as Step;
const draft: Workflow = {
  apiVersion: "weave/v1alpha1",
  kind: "Workflow",
  metadata: { name: "support", version: "1.0.0" },
  spec: { steps: [assistant] },
};
const ANSWER = "REF-1029 is open with team-a.";
const answered = (text = ANSWER) =>
  turn({
    turn: 3,
    final: { available: true, value: text, omissions: [] },
  });
const lookUp = (key: string, value: unknown = { status: "open" }) =>
  call({
    instance_key: key,
    output: { available: true, value, omissions: [] },
  });
const copy = (...logs: Parameters<typeof agentLog>[0][]) =>
  agentDataFromLogs(logs.map(agentLog), draft, FROM_RUN, NOW);

describe("an agent's turns from its log", () => {
  it("copies each call's arguments as a turn and its result as the call's pin, marked as run data", () => {
    const copied = copy({
      turns: [
        turn({ calls: [lookUp("assistant#1.1")] }),
        turn({
          turn: 2,
          calls: [lookUp("assistant#2.1", { status: "closed" })],
        }),
        answered(),
      ],
    });
    expect(copied.aiTurns).toEqual({
      assistant: {
        turns: [
          {
            toolCalls: [
              { name: "look_up_record", arguments: { record_id: "REF-1029" } },
            ],
          },
          {
            toolCalls: [
              { name: "look_up_record", arguments: { record_id: "REF-1029" } },
            ],
          },
          { final: ANSWER },
        ],
        ...FROM_RUN,
      },
    });
    const prints = callPrints(LOOK_UP, {
      name: "look_up_record",
      arguments: { record_id: "REF-1029" },
    });
    expect(copied.pins).toEqual({
      "assistant#1.1": {
        output: { status: "open" },
        pinnedAt: NOW,
        configHash: prints.config,
        contractHash: prints.contract,
        upstreamHash: prints.upstream,
        ...FROM_RUN,
      },
      "assistant#2.1": expect.objectContaining({
        output: { status: "closed" },
        ...FROM_RUN,
      }),
    });
    expect(copied.notes).toEqual([]);
  });

  it("never copies conversation messages, and says so", () => {
    const copied = copy({
      memory: {
        scope: "conversation",
        loaded: 2,
        conversation: { key_hash: "a".repeat(64), version: 3, expired: false },
      },
      turns: [answered()],
    });
    expect(copied.aiTurns["assistant"]).not.toHaveProperty("memory");
    expect(agentLeftOutText(copied, [])).toBe(
      "Messages from earlier conversations aren't copied.",
    );
  });

  it("leaves out a result the platform left out, and keeps its turn", () => {
    const copied = copy({
      turns: [
        turn({
          calls: [
            call({
              instance_key: "assistant#1.1",
              name: "update_record",
              target: { kind: "action", reference: "records.update@2.0.0" },
              output: {
                available: false,
                value: null,
                omissions: [{ path: "", reason: "classified_secret" }],
              },
            }),
          ],
        }),
        answered(),
      ],
    });
    expect(copied.aiTurns["assistant"]!.turns).toHaveLength(2);
    expect(copied.pins).toEqual({});
    expect(agentLeftOutText(copied, [])).toBe(
      "update_record's result isn't copied: the platform left it out (secret field).",
    );
  });

  it("leaves out a turn it can't replay, numbering the rest from 1", () => {
    const copied = copy({
      turns: [
        turn({
          calls: [
            call({
              instance_key: "assistant#1.1",
              name: "find_record",
              target: null,
              status: "refused",
              output: null,
            }),
          ],
        }),
        turn({ turn: 2, calls: [lookUp("assistant#2.1")] }),
        answered(),
      ],
    });
    expect(copied.aiTurns["assistant"]!.turns).toHaveLength(2);
    expect(Object.keys(copied.pins)).toEqual(["assistant#1.1"]);
    expect(copied.turns["assistant"]).toEqual([2, 3]);
    expect(agentLeftOutText(copied, [])).toBe(
      "find_record, turn 1 · Left out: the call didn't succeed in the run.",
    );
  });

  it("keeps nothing of an agent whose answer the platform left out, or that didn't finish", () => {
    const hidden = copy({
      turns: [
        turn({ calls: [lookUp("assistant#1.1")] }),
        turn({
          turn: 2,
          final: {
            available: false,
            value: null,
            omissions: [{ path: "", reason: "resource_limit" }],
          },
        }),
      ],
    });
    expect(hidden.aiTurns).toEqual({});
    expect(hidden.pins).toEqual({});
    expect(agentLeftOutText(hidden, [])).toBe(
      "assistant · Nothing was kept: the platform left its answer out (too large).",
    );
    expect(copy({ status: "failed", turns: [answered()] }).aiTurns).toEqual({});
  });
});

describe("what the host's check finds shaped like a key or a token", () => {
  const three = () =>
    copy({
      turns: [
        turn({ calls: [lookUp("assistant#1.1")] }),
        turn({ turn: 2, calls: [lookUp("assistant#2.1", { id: 2 })] }),
        answered(),
      ],
    });
  const data = (copied: ReturnType<typeof copy>): StudioTestData => ({
    ...emptyTestData(NOW),
    aiTurns: copied.aiTurns,
    pins: copied.pins,
  });

  it("drops a turn whose arguments hold one, keeping the answer and the other turn renumbered", () => {
    const copied = three();
    const kept = withoutAgentTurns(data(copied), "assistant", [0], NOW);
    expect(kept.aiTurns!["assistant"]!.turns).toEqual([
      copied.aiTurns["assistant"]!.turns[1],
      { final: ANSWER },
    ]);
    // Turn 2's result moves with its call.
    expect(kept.pins).toEqual({
      "assistant#1.1": copied.pins["assistant#2.1"],
    });
    expect(
      agentLeftOutText(copied, [{ pointer: "/aiTurns/assistant", turns: [0] }]),
    ).toBe(
      "look_up_record, turn 1 · Left out: these arguments hold text that looks like a key or a token.",
    );
  });

  it("keeps nothing of an agent whose answer holds one", () => {
    const copied = three();
    const kept = withoutAgentTurns(data(copied), "assistant", [2], NOW);
    expect(kept.aiTurns ?? {}).toEqual({});
    expect(kept.pins ?? {}).toEqual({});
    expect(withoutAgentTurns(data(copied), "assistant", null, NOW).pins).toBe(
      undefined,
    );
    expect(
      agentLeftOutText(copied, [{ pointer: "/aiTurns/assistant", turns: [2] }]),
    ).toBe(
      "assistant · Nothing was kept. Left out: this answer holds text that looks like a key or a token.",
    );
  });

  it("names a result that holds one by its tool and its turn in the run", () => {
    const copied = three();
    expect(
      agentLeftOutText(copied, [
        { pointer: "/pins/assistant#2.1", turns: null },
      ]),
    ).toBe(
      "look_up_record, turn 2 · Left out: this result holds text that looks like a key or a token.",
    );
  });
});

describe("Debug in editor of a run with an agent", () => {
  const record: RunRecord = {
    id: RUN,
    versionId: "9e8f5b0c-cfee-4af4-8dea-d2ae9fb06b9a",
    status: "succeeded",
    input: { message: "Is REF-1029 open?" },
    completed: {},
    active: [],
    waiting: [],
    incidents: [],
  };
  const output = {
    result: ANSWER,
    usage: { requests: 2, inputTokens: 300, outputTokens: 40, toolCalls: 1 },
    turns: 2,
    stopReason: "final",
    provider: "ollama",
    model: "qwen3:4b",
  };
  const fact = {
    node_id: "assistant",
    instance_key: "",
    iteration: [],
    kind: "agent",
    status: "succeeded",
    scheduled_at: null,
    started_at: null,
    ended_at: null,
    duration_ms: null,
    queue_wait_ms: null,
    attempts: 1,
    worker_id: "w-7",
    error_code: null,
    child_run_id: null,
    log_entries: 0,
    output,
  } as unknown as StepFact;
  const source = (agents?: ReturnType<typeof copy>): RunSource => ({
    runId: RUN,
    environmentId: ENV,
    status: "succeeded",
    record,
    facts: [fact],
    definition: draft,
    failedStep: null,
    ...(agents ? { agents } : {}),
  });
  const prints = new Map([
    [
      "assistant",
      {
        config: "fnv1a64:0000000000000001",
        contract: "fnv1a64:0000000000000002",
        upstream: "fnv1a64:0000000000000003",
        execution: "fnv1a64:0000000000000004",
      } as const,
    ],
  ]);

  it("copies the output pin, the turns and the results, each with a pointer for the host's check", () => {
    const agents = copy({
      turns: [turn({ calls: [lookUp("assistant#1.1")] }), answered()],
    });
    const built = testDataFromRun(source(agents), draft, prints, NOW);
    if ("refused" in built) throw new Error(built.refused);
    expect(built.data.pins?.["assistant"]?.output).toEqual(output);
    expect(built.data.pins?.["assistant#1.1"]?.output).toEqual({
      status: "open",
    });
    expect(built.data.aiTurns?.["assistant"]?.turns).toHaveLength(2);
    expect(built.pointers).toEqual([
      "/input",
      "/pins/assistant",
      "/pins/assistant#1.1",
      "/aiTurns/assistant",
    ]);
  });

  it("Merge replaces the turns and the calls' pins of an agent the run reached", () => {
    const agents = copy({ turns: [answered()] });
    const built = testDataFromRun(source(agents), draft, prints, NOW);
    if ("refused" in built) throw new Error(built.refused);
    const old: StudioTestData = {
      ...emptyTestData(NOW),
      aiTurns: {
        assistant: {
          turns: [{ toolCalls: [] }, { final: "old" }],
          source: "manual",
        },
      },
      pins: {
        "assistant#1.1": {
          output: { status: "old" },
          source: "manual",
          pinnedAt: NOW,
          configHash: "fnv1a64:0000000000000001",
          contractHash: "fnv1a64:0000000000000002",
          upstreamHash: "fnv1a64:0000000000000003",
        },
      },
    };
    const merged = mergedTestData(old, built, NOW);
    expect(merged.aiTurns).toEqual(built.data.aiTurns);
    expect(Object.keys(merged.pins ?? {})).toEqual(["assistant"]);
  });
});
