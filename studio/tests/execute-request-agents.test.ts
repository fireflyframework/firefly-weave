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
import { describe, expect, it } from "vitest";
import type { Workflow } from "../src/app/model";
import {
  executeRequest,
  type ExecuteParts,
} from "../src/app/editor/state/execute-request";
import type { LastResults } from "../src/app/editor/state/last-results";
import type { StudioTestData } from "../src/app/editor/state/test-data";

const AGENT = {
  id: "support",
  kind: "agent",
  uses: "weave-agentic-turn@1.0.0",
  profile: "support",
  connection: "ai",
  instructions: { literal: "You answer order questions." },
  prompt: { ref: "/input/message" },
  tools: [
    {
      name: "lookup_order",
      description: "Look up an order.",
      action: "orders-get@1.0.0",
      connection: "orders",
    },
  ],
};
const WORKFLOW = {
  apiVersion: "weave/v1alpha1",
  kind: "Workflow",
  metadata: { name: "desk", version: "1.0.0" },
  spec: {
    steps: [
      AGENT,
      {
        id: "each",
        kind: "forEach",
        items: { ref: "/input/orders" },
        body: {
          steps: [{ ...AGENT, id: "triage" }],
          output: { literal: null },
        },
      },
      { id: "after", kind: "transform", value: { literal: 1 } },
    ],
  },
} as unknown as Workflow;
const PIN = {
  source: "manual",
  pinnedAt: "2026-11-30T10:00:00Z",
  configHash: "fnv1a64:0000000000000001",
  contractHash: "fnv1a64:0000000000000002",
  upstreamHash: "fnv1a64:0000000000000003",
} as const;
const EMPTY: StudioTestData = {
  schemaVersion: 1,
  kind: "weave.studio/testData",
  updatedAt: "2026-11-30T10:00:00Z",
};
const OUTPUT = { result: "Shipped.", turns: 2 };
const TURNS = {
  turns: [
    { toolCalls: [{ name: "lookup_order", arguments: { id: "A-17" } }] },
    { final: "Shipped." },
  ],
};
const result = (output: unknown) => ({
  status: "completed" as const,
  execution: "fnv1a64:0000000000000009" as const,
  output: output as never,
});

function parts(overrides: Partial<ExecuteParts> = {}): ExecuteParts {
  return {
    source: "{}",
    format: "json",
    workflow: WORKFLOW,
    definitions: [],
    connected: false,
    testData: EMPTY,
    results: null,
    sampleInput: {},
    target: { mode: "workflow" },
    now: new Date("2026-11-30T10:00:00Z"),
    ...overrides,
  };
}
const lastResults = (steps: LastResults["steps"]): LastResults => ({
  schemaVersion: 1,
  at: "2026-11-30T09:00:00Z",
  status: "completed",
  steps,
});

describe("an execution request with an AI agent", () => {
  it("sends a pin on the agent and a pin on each of its calls", () => {
    const testData: StudioTestData = {
      ...EMPTY,
      pins: {
        support: { ...PIN, output: OUTPUT },
        "support#1.1": { ...PIN, output: { status: "shipped" } },
        "triage[2]#1.1": { ...PIN, output: { status: "lost" } },
      },
    };

    expect(executeRequest(parts({ testData })).mocks).toEqual({
      "node:support": OUTPUT,
      "node:support#1.1": { status: "shipped" },
      "node:triage[2]#1.1": { status: "lost" },
    });
  });

  it("never replays an agent's last result while it has saved turns, so the turns run", () => {
    const testData: StudioTestData = {
      ...EMPTY,
      aiTurns: { support: TURNS, "triage[1]": TURNS },
    };
    const results = lastResults({
      support: result(OUTPUT),
      "triage[0]": result(OUTPUT),
      "triage[1]": result(OUTPUT),
    });

    const request = executeRequest(parts({ testData, results }));

    expect(request.mocks).toEqual({ "node:triage[0]": OUTPUT });
    expect(request.scripts.aiTurns).toEqual(testData.aiTurns);
  });

  it("replays an agent's last result when it has no saved turns", () => {
    const results = lastResults({ support: result(OUTPUT) });

    expect(executeRequest(parts({ results })).mocks).toEqual({
      "node:support": OUTPUT,
    });
  });

  it("never replays an agent's real result from a step test", () => {
    const real = {
      runId: "9d8c7b6a-1111-4222-8333-444455556666",
      environmentId: "env-local",
      environmentName: "local",
      status: "succeeded" as const,
    };
    const results = lastResults({
      support: { ...result({ marker: "REAL-OUTPUT-7f3" }), real },
      "triage[0]": { ...result({ marker: "REAL-OUTPUT-8a1" }), real },
      "triage[1]": result(OUTPUT),
    });

    expect(executeRequest(parts({ results })).mocks).toEqual({
      "node:triage[1]": OUTPUT,
    });
  });

  it("sends a call's pin only when its agent runs", () => {
    const testData: StudioTestData = {
      ...EMPTY,
      pins: { "support#1.1": { ...PIN, output: { status: "shipped" } } },
    };
    const target = { mode: "step" as const, stepId: "support" };

    expect(executeRequest(parts({ testData, target })).mocks).toEqual({
      "node:support#1.1": { status: "shipped" },
    });
  });

  it("keeps a simulated failure of an agent in test data and doesn't send it", () => {
    const testData: StudioTestData = {
      ...EMPTY,
      errors: { support: { code: "WV-AGENT-ITERATIONS" } },
      aiTurns: { support: TURNS },
    };

    const request = executeRequest(parts({ testData }));

    expect(request.errors).toBeUndefined();
    expect(request.scripts.aiTurns).toEqual({ support: TURNS });
  });
});
