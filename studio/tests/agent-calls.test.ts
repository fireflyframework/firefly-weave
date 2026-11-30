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
// The calls of an AI agent's saved turns: their keys, the fingerprints a
// call's pinned result is stamped with, and the edits of the turns, which
// carry the calls' pins and review answers along in the same change.
import { describe, expect, it } from "vitest";
import {
  callOf,
  callPinStale,
  callPrints,
  editTurns,
} from "../src/app/editor/agents/agent-calls";
import type { Step } from "../src/app/model";
import type {
  AiTurnsEntry,
  PinEntry,
  StudioTestData,
} from "../src/app/editor/state/test-data";

const LOOKUP = {
  name: "lookup_order",
  description: "Look up an order.",
  action: "orders-get@1.0.0",
  connection: "orders",
  fixed: { object: { region: { literal: "eu" } } },
};
const ASK = {
  name: "ask_lead",
  description: "Ask a lead.",
  human: {
    assignment: "leads",
    questionSchema: { type: "object" },
    formSchema: { type: "object", properties: { answer: { type: "string" } } },
  },
};
const AGENT = {
  id: "support",
  kind: "agent",
  tools: [LOOKUP, ASK],
} as unknown as Step;
const call = (name: string, id: string) => ({ name, arguments: { id } });
const NOW = "2026-11-30T11:00:00Z";

describe("a call's key", () => {
  it("names the agent, the turn and the call, in a loop too", () => {
    expect(callOf("support#2.3")).toEqual({
      agent: "support",
      turn: 2,
      call: 3,
    });
    expect(callOf("support[4]#1.1")).toEqual({
      agent: "support[4]",
      turn: 1,
      call: 1,
    });
  });

  it("is none of the agent's own, a turn's, a review's or a phase's keys", () => {
    for (const key of [
      "support",
      "support#1",
      "support#1.1.review",
      "hold#confirm",
      "check#2.cancel",
      "support#0.1",
    ])
      expect(callOf(key), key).toBeNull();
  });
});

describe("a call's fingerprints", () => {
  const prints = (
    tool: Record<string, unknown>,
    saved = call("lookup_order", "A-17"),
  ) => callPrints(tool, saved);

  it("change with the tool's name, target, connection and fixed fields", () => {
    const base = prints(LOOKUP);
    expect(prints({ ...LOOKUP, description: "Other words." })).toEqual(base);
    for (const changed of [
      { ...LOOKUP, name: "find_order" },
      { ...LOOKUP, connection: "orders-2" },
      { ...LOOKUP, fixed: { object: { region: { literal: "us" } } } },
    ])
      expect(prints(changed).config).not.toBe(base.config);
  });

  it("read the target's reference, or a person tool's two forms, as its contract", () => {
    expect(prints({ ...LOOKUP, action: "orders-get@1.1.0" }).contract).not.toBe(
      prints(LOOKUP).contract,
    );
    const asked = prints(ASK, call("ask_lead", "A-17"));
    const otherForm = {
      ...ASK,
      human: { ...ASK.human, formSchema: { type: "object" } },
    };
    expect(prints(otherForm, call("ask_lead", "A-17")).contract).not.toBe(
      asked.contract,
    );
  });

  it("read the saved call's name and arguments as what it reads", () => {
    expect(prints(LOOKUP, call("lookup_order", "A-18")).upstream).not.toBe(
      prints(LOOKUP).upstream,
    );
  });
});

describe("whether a call's pin is out of date", () => {
  const turns: AiTurnsEntry = {
    turns: [{ toolCalls: [call("lookup_order", "A-17")] }, { final: "Done." }],
  };
  const stamped = (saved = call("lookup_order", "A-17")): PinEntry => {
    const now = callPrints(LOOKUP, saved);
    return {
      output: { status: "shipped" },
      source: "manual",
      pinnedAt: NOW,
      configHash: now.config,
      contractHash: now.contract,
      upstreamHash: now.upstream,
    };
  };
  const data = (pin: PinEntry, entry = turns): StudioTestData => ({
    schemaVersion: 1,
    kind: "weave.studio/testData",
    updatedAt: NOW,
    aiTurns: { support: entry },
    pins: { "support#1.1": pin },
  });

  it("is current while the call and its tool are as when it was pinned", () => {
    expect(callPinStale(data(stamped()), AGENT, "support#1.1")).toBeNull();
  });

  it("reads what changed: the tool's settings first, then what the saved call sends", () => {
    const renamed = { ...AGENT, tools: [{ ...LOOKUP, connection: "x" }, ASK] };
    expect(callPinStale(data(stamped()), renamed as Step, "support#1.1")).toBe(
      "settings",
    );
    expect(
      callPinStale(
        data(stamped(call("lookup_order", "A-99"))),
        AGENT,
        "support#1.1",
      ),
    ).toBe("upstream");
  });

  it("is out of date when the saved turns no longer hold its call", () => {
    const short: AiTurnsEntry = { turns: [{ final: "Done." }] };
    expect(callPinStale(data(stamped(), short), AGENT, "support#1.1")).toBe(
      "settings",
    );
  });
});

describe("editing saved turns", () => {
  const pin = (status: string): PinEntry => ({
    output: { status },
    source: "manual",
    pinnedAt: NOW,
    configHash: "fnv1a64:0000000000000001",
    contractHash: "fnv1a64:0000000000000002",
    upstreamHash: "fnv1a64:0000000000000003",
  });
  const twoTurns: AiTurnsEntry = {
    turns: [
      { toolCalls: [call("lookup_order", "A"), call("lookup_order", "B")] },
      { toolCalls: [call("ask_lead", "C")] },
      { final: "Done." },
    ],
    source: "run",
    runId: "0b6a6f62-0d0c-4b39-9a51-5f2b2c3f6e11",
    runEnvironmentId: "6e1c3c7a-0a43-4b44-8b1c-6c8d0c2c9a77",
  };
  const before: StudioTestData = {
    schemaVersion: 1,
    kind: "weave.studio/testData",
    updatedAt: "2026-11-30T10:00:00Z",
    aiTurns: {
      support: twoTurns,
      "support[2]": { turns: [{ toolCalls: [call("lookup_order", "D")] }] },
      "triage[1]": { turns: [] },
    },
    pins: {
      "support#1.1": pin("a"),
      "support#1.2": pin("b"),
      "support#2.1": pin("c"),
      // An item without turns of its own runs the step's: its calls move with them.
      "support[1]#1.2": pin("item b"),
      // An item with turns of its own, and another agent's: never touched.
      "support[2]#1.1": pin("own item"),
      "triage[1]#1.1": pin("other agent"),
    },
    humans: {
      "support#1.2.review": { decision: "approve", data: {} },
      "support[1]#1.1.review": { decision: "approve", data: {} },
      "support#2.1": { decision: "approve", data: {} },
    },
  };

  it("moves a turn and its calls' pins and review answers in one change", () => {
    const after = editTurns(
      before,
      "support",
      { op: "moveTurn", from: 1, to: 0 },
      NOW,
    );

    expect(
      after.aiTurns!["support"]!.turns.map((turn) => Object.keys(turn)[0]),
    ).toEqual(["toolCalls", "toolCalls", "final"]);
    expect(after.pins).toEqual({
      "support#1.1": pin("c"),
      "support#2.1": pin("a"),
      "support#2.2": pin("b"),
      "support[1]#2.2": pin("item b"),
      "support[2]#1.1": pin("own item"),
      "triage[1]#1.1": pin("other agent"),
    });
    expect(after.humans).toEqual({
      "support#2.2.review": { decision: "approve", data: {} },
      "support[1]#2.1.review": { decision: "approve", data: {} },
      "support#2.1": { decision: "approve", data: {} },
    });
    expect(after.updatedAt).toBe(NOW);
  });

  it("removes a call's pin with its call, and renumbers the calls after it", () => {
    const after = editTurns(
      before,
      "support",
      { op: "removeCall", turn: 0, at: 0 },
      NOW,
    );

    expect(after.aiTurns!["support"]!.turns[0]).toEqual({
      toolCalls: [call("lookup_order", "B")],
    });
    expect(Object.keys(after.pins!).sort()).toEqual([
      "support#1.1",
      "support#2.1",
      "support[1]#1.1",
      "support[2]#1.1",
      "triage[1]#1.1",
    ]);
    expect(after.pins!["support#1.1"]).toEqual(pin("b"));
    expect(after.pins!["support[1]#1.1"]).toEqual(pin("item b"));
    expect(after.pins!["support[2]#1.1"]).toEqual(pin("own item"));
    expect(after.humans!["support#1.1.review"]).toBeDefined();
    expect(after.humans!["support[1]#1.1.review"]).toBeUndefined();
  });

  it("removes a turn whose last call goes, and every pin of a removed turn", () => {
    const one = editTurns(
      before,
      "support",
      { op: "removeCall", turn: 1, at: 0 },
      NOW,
    );
    expect(one.aiTurns!["support"]!.turns).toHaveLength(2);
    expect(one.pins!["support#2.1"]).toBeUndefined();

    const gone = editTurns(before, "support", { op: "removeTurn", at: 0 }, NOW);
    expect(gone.pins!["support#1.1"]).toEqual(pin("c"));
    expect(gone.pins!["support#1.2"]).toBeUndefined();
    expect(gone.humans!["support#1.2.review"]).toBeUndefined();
  });

  it("inserts a turn or a call and moves the pins after it", () => {
    const turn = editTurns(
      before,
      "support",
      {
        op: "insertTurn",
        at: 0,
        turn: { toolCalls: [call("lookup_order", "Z")] },
      },
      NOW,
    );
    expect(turn.pins!["support#2.2"]).toEqual(pin("b"));
    expect(turn.pins!["support#1.1"]).toBeUndefined();

    const added = editTurns(
      before,
      "support",
      { op: "insertCall", turn: 0, at: 0, call: call("lookup_order", "Z") },
      NOW,
    );
    expect(added.pins!["support#1.2"]).toEqual(pin("a"));
    expect(added.pins!["support#1.3"]).toEqual(pin("b"));
  });

  it("keeps where the turns came from, so run data stays run data", () => {
    const after = editTurns(
      before,
      "support",
      { op: "moveCall", turn: 0, from: 1, to: 0 },
      NOW,
    );
    const { source, runId, runEnvironmentId } = after.aiTurns!["support"]!;

    expect({ source, runId, runEnvironmentId }).toEqual({
      source: "run",
      runId: twoTurns.runId,
      runEnvironmentId: twoTurns.runEnvironmentId,
    });
    expect(after.pins!["support#1.1"]).toEqual(pin("b"));
  });

  it("leaves the document as it is for an edit that changes nothing", () => {
    expect(
      editTurns(before, "support", { op: "moveTurn", from: 0, to: 0 }, NOW),
    ).toBe(before);
    expect(editTurns(before, "nobody", { op: "removeTurn", at: 0 }, NOW)).toBe(
      before,
    );
  });

  it("renumbers a thousand calls in one pass, without recursion", () => {
    const calls = Array.from({ length: 16 }, (_, index) =>
      call("lookup_order", String(index)),
    );
    const many: StudioTestData = {
      ...before,
      aiTurns: {
        support: {
          turns: Array.from({ length: 33 }, () => ({ toolCalls: calls })),
        },
      },
      pins: Object.fromEntries(
        Array.from({ length: 33 }, (_, turn) =>
          Array.from({ length: 16 }, (_, index) => [
            `support#${turn + 1}.${index + 1}`,
            pin(`${turn}.${index}`),
          ]),
        ).flat(),
      ),
    };

    const after = editTurns(many, "support", { op: "removeTurn", at: 0 }, NOW);

    expect(Object.keys(after.pins!)).toHaveLength(32 * 16);
    expect(after.pins!["support#1.1"]).toEqual(pin("1.0"));
    expect(after.pins!["support#32.16"]).toEqual(pin("32.15"));
  });
});
