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
// An AI agent's test answer: the turns Execute step replays, each call's
// result, the remembered messages and the review shortcut, as the Test
// answer editor reads, checks, makes up and keeps them.
import { describe, expect, it } from "vitest";
import {
  addTurn,
  agentStopOf,
  answerDraft,
  answerMisfit,
  answerProblems,
  refusedTurns,
  limitStop,
  NOT_JSON,
  answerStop,
  sampleAnswer,
  savedAnswer,
  type AnswerDraft,
  type AnswerTools,
} from "../src/app/editor/agents/agent-answers";
import { callPrints } from "../src/app/editor/agents/agent-calls";
import type { Json } from "../src/app/editor/ndv/registry";
import type { Step } from "../src/app/model";
import type {
  PinEntry,
  StudioTestData,
} from "../src/app/editor/state/test-data";

const LOOK_UP = {
  name: "look_up_record",
  description: "Reads a record.",
  action: "records.get@1.0.0",
  connection: "records",
};
const UPDATE = {
  name: "update_record",
  description: "Updates a record.",
  action: "records.update@1.0.0",
  connection: "records",
  review: { assignment: "editors" },
};
const ASK = {
  name: "ask_lead",
  description: "Asks a lead.",
  human: {
    assignment: "leads",
    questionSchema: {
      type: "object",
      required: ["question"],
      properties: { question: { type: "string" } },
    },
    formSchema: {
      type: "object",
      required: ["decision"],
      properties: { decision: { enum: ["yes", "no"] } },
    },
  },
};
const AGENT = {
  id: "assistant",
  kind: "agent",
  tools: [LOOK_UP, UPDATE, ASK],
  review: { assignment: "leads" },
} as unknown as Step;
const action = (input: Json, output: Json) => ({
  kind: "Action",
  spec: { inputSchema: input, outputSchema: output },
});
const ACTIONS: Record<string, Json> = {
  "records.get@1.0.0": action(
    {
      type: "object",
      required: ["record_id"],
      properties: {
        record_id: { type: "string" },
        fields: { type: "array", items: { type: "string" } },
      },
    },
    {
      type: "object",
      properties: { status: { type: "string" }, owner: { type: "string" } },
    },
  ),
  "records.update@1.0.0": action(
    {
      type: "object",
      required: ["record_id", "status"],
      properties: {
        record_id: { type: "string" },
        status: { type: "string" },
      },
    },
    { type: "object", properties: { status: { type: "string" } } },
  ),
};
const TOOLS: AnswerTools = {
  actionContract: (uses) => ACTIONS[uses] ?? null,
  workflowContract: () => null,
};
const FIELDS: Json = {
  type: "object",
  required: ["answer"],
  properties: { answer: { type: "string" } },
};
const TEXT: Json = { type: "string", maxLength: 20000 };
const NOW = "2026-11-30T11:00:00Z";
const RUN = {
  source: "run" as const,
  runId: "0b6a6f62-0d0c-4b39-9a51-5f2b2c3f6e11",
  runEnvironmentId: "6e1c3c7a-0a43-4b44-8b1c-6c8d0c2c9a77",
};
const empty = (): StudioTestData => ({
  schemaVersion: 1,
  kind: "weave.studio/testData",
  updatedAt: "2026-11-30T10:00:00Z",
});
const pinned = (output: Json, extra: Partial<PinEntry> = {}): PinEntry => ({
  output,
  source: "manual",
  pinnedAt: "2026-11-30T10:00:00Z",
  configHash: "fnv1a64:0000000000000001",
  contractHash: "fnv1a64:0000000000000002",
  upstreamHash: "fnv1a64:0000000000000003",
  ...extra,
});
const draft = (turns: AnswerDraft["turns"]): AnswerDraft => ({
  turns,
  memory: [],
  autoApprove: false,
});
const callTurn = (
  tool: string,
  args: string,
  result: string,
  from: string | null = null,
) => ({ kind: "calls" as const, calls: [{ tool, args, result, from }] });
const finalTurn = (final: string) => ({ kind: "final" as const, final });

describe("the test answer an agent opens with", () => {
  it("reads its turns, each call's pinned result, the remembered messages and the review shortcut", () => {
    const data: StudioTestData = {
      ...empty(),
      aiTurns: {
        assistant: {
          turns: [
            {
              toolCalls: [
                { name: "look_up_record", arguments: { record_id: "R-1" } },
              ],
            },
            { final: { answer: "Open." } },
          ],
          memory: [
            { role: "user", content: "What is R-1?" },
            { role: "assistant", content: { answer: "A record." } },
          ],
          autoApprove: true,
        },
      },
      pins: { "assistant#1.1": pinned({ status: "open" }) },
    };
    expect(answerDraft(data, "assistant", FIELDS)).toEqual({
      turns: [
        callTurn(
          "look_up_record",
          '{ "record_id": "R-1" }',
          '{ "status": "open" }',
          "1.1",
        ),
        finalTurn('{ "answer": "Open." }'),
      ],
      memory: [
        { role: "user", content: "What is R-1?" },
        { role: "assistant", content: '{ "answer": "A record." }' },
      ],
      autoApprove: true,
    });
  });

  it("shows a text answer as its words, and a call with no result as an empty result", () => {
    const data: StudioTestData = {
      ...empty(),
      aiTurns: {
        assistant: {
          turns: [
            { toolCalls: [{ name: "look_up_record", arguments: {} }] },
            { final: "It is open." },
          ],
        },
      },
    };
    const opened = answerDraft(data, "assistant", TEXT);
    expect(opened.turns[0]).toEqual(
      callTurn("look_up_record", "{}", "", "1.1"),
    );
    expect(opened.turns[1]).toEqual(finalTurn("It is open."));
  });

  it("in a loop reads the item's own turns first, then the step's for every item", () => {
    const data: StudioTestData = {
      ...empty(),
      aiTurns: {
        assistant: { turns: [{ final: "Every item." }] },
        "assistant[2]": { turns: [{ final: "Item 3." }] },
      },
    };
    expect(answerDraft(data, "assistant[2]", TEXT).turns).toEqual([
      finalTurn("Item 3."),
    ]);
    expect(answerDraft(data, "assistant[4]", TEXT).turns).toEqual([
      finalTurn("Every item."),
    ]);
  });
});

describe("what the Test answer editor says is wrong", () => {
  const problems = (turns: AnswerDraft["turns"], result: Json = FIELDS) =>
    answerProblems(draft(turns), AGENT, TOOLS, result);

  it("names a tool the agent doesn't have, arguments that aren't JSON and a missing required field, each on its row", () => {
    expect(
      problems([
        callTurn("find_record", "{}", "{}"),
        callTurn("look_up_record", '{ "record_id": REF }', "{}"),
        callTurn("update_record", '{ "record_id": "R-1" }', "{}"),
        finalTurn('{ "answer": "Done." }'),
      ]),
    ).toEqual([
      {
        turn: 0,
        call: 0,
        field: "tool",
        text: "find_record isn't one of this agent's tools.",
      },
      {
        turn: 1,
        call: 0,
        field: "args",
        text: "This isn't JSON yet. Check the brackets and quotes.",
      },
      { turn: 2, call: 0, field: "args", text: "status is missing." },
    ]);
  });

  it("asks for a call's result, and says when the turns end before the agent answers", () => {
    expect(
      problems([callTurn("look_up_record", '{"record_id":"R"}', "")]),
    ).toEqual([
      {
        turn: 0,
        call: 0,
        field: "result",
        text: "look_up_record needs a result for this call.",
      },
      {
        turn: 1,
        field: "end",
        text: "The saved turns end before the agent answers.",
        warning: true,
      },
    ]);
  });

  it("checks a final answer as JSON when the agent answers in fields, and takes any words when it answers in text", () => {
    const words = [finalTurn("It is open.")];
    expect(problems(words, FIELDS)).toEqual([
      {
        turn: 0,
        field: "final",
        text: "This isn't JSON yet. Check the brackets and quotes.",
      },
    ]);
    expect(problems(words, TEXT)).toEqual([]);
  });
});

describe("Generate a sample", () => {
  it("writes one turn per tool with its required fields filled, then a final answer that fits the output", () => {
    const sample = sampleAnswer(AGENT, TOOLS, FIELDS);
    expect(sample.turns.map((turn) => turn.kind)).toEqual([
      "calls",
      "calls",
      "calls",
      "final",
    ]);
    const calls = sample.turns.flatMap((turn) =>
      turn.kind === "calls" ? turn.calls : [],
    );
    // A text reads as a stand-in: "Sample" and its field's name.
    expect(calls.map((call) => [call.tool, JSON.parse(call.args)])).toEqual([
      ["look_up_record", { record_id: "Sample record_id" }],
      [
        "update_record",
        { record_id: "Sample record_id", status: "Sample status" },
      ],
      ["ask_lead", { question: "Sample question" }],
    ]);
    expect(JSON.parse(calls[2]!.result)).toEqual({ decision: "yes" });
    const final = sample.turns[3];
    expect(final?.kind === "final" && JSON.parse(final.final)).toEqual({
      answer: "Sample answer",
    });
    expect(answerProblems(sample, AGENT, TOOLS, FIELDS)).toEqual([]);
  });

  it("answers at once for an agent with no tools, in words that read as a sample", () => {
    const alone = { ...AGENT, tools: [] } as unknown as Step;
    expect(sampleAnswer(alone, TOOLS, TEXT).turns).toEqual([
      finalTurn("Sample answer."),
    ]);
  });

  it("takes a field's example or default before its name, and keeps a text its bounds would refuse", () => {
    const shaped: Json = {
      type: "object",
      required: ["id", "tier", "short"],
      properties: {
        id: { type: "string", examples: ["REF-1029"] },
        tier: { type: "string", default: "gold" },
        short: { type: "string", maxLength: 4 },
      },
    };
    const alone = { ...AGENT, tools: [] } as unknown as Step;
    const final = sampleAnswer(alone, TOOLS, shaped).turns[0];
    expect(final?.kind === "final" && JSON.parse(final.final)).toEqual({
      id: "REF-1029",
      tier: "gold",
      short: "text",
    });
  });
});

describe("Add a turn", () => {
  it("adds a call of the first tool with its required fields empty, before the final answer", () => {
    const added = addTurn(draft([finalTurn("Done.")]), AGENT, TOOLS);
    expect(added.turns).toEqual([
      callTurn("look_up_record", '{ "record_id": "" }', ""),
      finalTurn("Done."),
    ]);
  });

  it("adds the final answer when the turns end without one", () => {
    const added = addTurn(
      draft([callTurn("look_up_record", "{}", "{}")]),
      AGENT,
      TOOLS,
      "final",
    );
    expect(added.turns[1]).toEqual(finalTurn(""));
  });

  it("puts a turn back where Keep left one out, before the turns kept after it", () => {
    const kept = callTurn("look_up_record", '{ "record_id": "R-2" }', "{}");
    const added = addTurn(
      draft([kept, finalTurn("Done.")]),
      AGENT,
      TOOLS,
      "calls",
      0,
    );
    expect(added.turns).toEqual([
      callTurn("look_up_record", '{ "record_id": "" }', ""),
      kept,
      finalTurn("Done."),
    ]);
  });
});

describe("remembered messages", () => {
  it("open and save as the list they are, two prompts in a row included", () => {
    const memory = [
      { role: "user" as const, content: "First?" },
      { role: "user" as const, content: "Second?" },
      { role: "assistant" as const, content: { answer: "Both." } },
    ];
    const data: StudioTestData = {
      ...empty(),
      aiTurns: { assistant: { turns: [{ final: { answer: "." } }], memory } },
    };
    const opened = answerDraft(data, "assistant", FIELDS);
    const saved = savedAnswer(
      data,
      AGENT,
      "assistant",
      opened,
      TOOLS,
      FIELDS,
      NOW,
    );
    if ("problem" in saved) throw new Error(saved.problem);
    expect(saved.data.aiTurns?.["assistant"]?.memory).toEqual(memory);
  });

  it("check an earlier answer on its row, and nothing is kept until it fits", () => {
    const remembered: AnswerDraft = {
      turns: [finalTurn('{ "answer": "." }')],
      memory: [
        { role: "user", content: "Hi" },
        { role: "assistant", content: "" },
      ],
      autoApprove: false,
    };
    expect(answerProblems(remembered, AGENT, TOOLS, FIELDS)).toEqual([
      { turn: 0, message: 1, field: "memory", text: NOT_JSON },
    ]);
    expect(
      savedAnswer(empty(), AGENT, "assistant", remembered, TOOLS, FIELDS, NOW),
    ).toMatchObject({ problem: NOT_JSON, message: 1, field: "memory" });
  });
});

describe("Save test answer", () => {
  const data = (): StudioTestData => ({
    ...empty(),
    aiTurns: {
      assistant: {
        turns: [
          {
            toolCalls: [
              { name: "look_up_record", arguments: { record_id: "A" } },
              {
                name: "update_record",
                arguments: { record_id: "A", status: "x" },
              },
            ],
          },
          { final: { answer: "Done." } },
        ],
        ...RUN,
      },
      other: { turns: [{ final: "Kept." }] },
    },
    pins: {
      "assistant#1.1": pinned({ status: "open" }, RUN),
      "assistant#1.2": pinned({ status: "x" }),
      other: pinned("kept"),
    },
    humans: {
      "assistant#1.2.review": { decision: "approve", data: {} },
      "assistant#1.1.review": { decision: "reject", data: {} },
    },
  });

  it("keeps the turns, and stamps each result as its call's pin with the call's own fingerprints", () => {
    const saved = savedAnswer(
      empty(),
      AGENT,
      "assistant",
      draft([
        callTurn(
          "look_up_record",
          '{ "record_id": "R-1" }',
          '{ "status": "open" }',
        ),
        finalTurn('{ "answer": "Open." }'),
      ]),
      TOOLS,
      FIELDS,
      NOW,
    );
    if ("problem" in saved) throw new Error(saved.problem);
    expect(saved.data.aiTurns?.["assistant"]).toEqual({
      turns: [
        {
          toolCalls: [
            { name: "look_up_record", arguments: { record_id: "R-1" } },
          ],
        },
        { final: { answer: "Open." } },
      ],
      source: "manual",
    });
    const prints = callPrints(LOOK_UP, {
      name: "look_up_record",
      arguments: { record_id: "R-1" },
    });
    expect(saved.data.pins?.["assistant#1.1"]).toEqual({
      output: { status: "open" },
      source: "manual",
      pinnedAt: NOW,
      configHash: prints.config,
      contractHash: prints.contract,
      upstreamHash: prints.upstream,
    });
    expect(saved.pointers).toEqual([
      "/aiTurns/assistant",
      "/pins/assistant#1.1",
    ]);
  });

  it("moves a call's pin and review answer with the call, drops a removed call's, and keeps where the turns came from", () => {
    const opened = answerDraft(data(), "assistant", FIELDS);
    const [first, final] = opened.turns;
    if (first?.kind !== "calls") throw new Error("calls expected");
    // The update moves to a turn of its own before the look-up; the look-up's
    // result is edited, and nothing else of the other agent changes.
    const edited: AnswerDraft = {
      ...opened,
      turns: [
        { kind: "calls", calls: [first.calls[1]!] },
        {
          kind: "calls",
          calls: [{ ...first.calls[0]!, result: '{ "status": "closed" }' }],
        },
        final!,
      ],
    };
    const saved = savedAnswer(
      data(),
      AGENT,
      "assistant",
      edited,
      TOOLS,
      FIELDS,
      NOW,
    );
    if ("problem" in saved) throw new Error(saved.problem);
    expect(saved.data.aiTurns?.["assistant"]).toMatchObject(RUN);
    expect(saved.data.aiTurns?.["other"]).toEqual({
      turns: [{ final: "Kept." }],
    });
    expect(Object.keys(saved.data.pins ?? {}).sort()).toEqual([
      "assistant#1.1",
      "assistant#2.1",
      "other",
    ]);
    expect(saved.data.pins?.["assistant#1.1"]?.output).toEqual({ status: "x" });
    expect(saved.data.pins?.["assistant#2.1"]).toMatchObject({
      output: { status: "closed" },
      ...RUN,
    });
    expect(saved.data.humans).toEqual({
      "assistant#1.1.review": { decision: "approve", data: {} },
      "assistant#2.1.review": { decision: "reject", data: {} },
    });
  });

  it("writes the remembered messages and the review shortcut only when they say something", () => {
    const saved = savedAnswer(
      empty(),
      AGENT,
      "assistant",
      {
        turns: [finalTurn("Hello.")],
        memory: [
          { role: "user", content: "Hi" },
          { role: "assistant", content: "Hello before." },
        ],
        autoApprove: true,
      },
      TOOLS,
      TEXT,
      NOW,
    );
    if ("problem" in saved) throw new Error(saved.problem);
    expect(saved.data.aiTurns?.["assistant"]).toEqual({
      turns: [{ final: "Hello." }],
      memory: [
        { role: "user", content: "Hi" },
        { role: "assistant", content: "Hello before." },
      ],
      autoApprove: true,
      source: "manual",
    });
    const off = savedAnswer(
      empty(),
      AGENT,
      "assistant",
      draft([finalTurn("Hello.")]),
      TOOLS,
      TEXT,
      NOW,
    );
    if ("problem" in off) throw new Error(off.problem);
    expect(off.data.aiTurns?.["assistant"]).toEqual({
      turns: [{ final: "Hello." }],
      source: "manual",
    });
  });

  it("is refused while a row has a problem, naming the first", () => {
    expect(
      savedAnswer(
        empty(),
        AGENT,
        "assistant",
        draft([callTurn("find_record", "{}", "{}"), finalTurn("{}")]),
        TOOLS,
        FIELDS,
        NOW,
      ),
    ).toEqual({
      problem: "find_record isn't one of this agent's tools.",
      turn: 0,
      call: 0,
      field: "tool",
    });
  });
});

describe("where a blocked Execute opens the Test answer editor", () => {
  const blocked = (reason: "missing_mock" | "human", instanceKey: string) => ({
    reason,
    nodeId: "assistant",
    instanceKey,
    message: "",
  });
  const saved: StudioTestData = {
    ...empty(),
    aiTurns: {
      assistant: {
        turns: [
          { toolCalls: [{ name: "look_up_record", arguments: {} }] },
          { toolCalls: [{ name: "update_record", arguments: {} }] },
          { toolCalls: [{ name: "ask_lead", arguments: {} }] },
        ],
      },
    },
  };

  it("with no turns: say what the model does, from the first turn", () => {
    expect(
      answerStop(blocked("missing_mock", "assistant#1"), AGENT, empty()),
    ).toEqual({
      title: "assistant has no test answer.",
      detail: "Say what the model does, turn by turn.",
      action: "Add a turn",
      icon: "info",
      sample: true,
      at: { turn: 0, field: "add" },
    });
  });

  it("with a call and no result: opens that call's result", () => {
    expect(
      answerStop(blocked("missing_mock", "assistant#1.1"), AGENT, saved),
    ).toEqual({
      title: "look_up_record needs a result for this call.",
      detail: null,
      action: "Add the result",
      icon: "info",
      at: { turn: 0, call: 0, field: "result" },
    });
  });

  it("with a review: the box that approves reviews, naming who would review", () => {
    expect(
      answerStop(blocked("human", "assistant#2.1.review"), AGENT, saved),
    ).toEqual({
      title: "update_record waits for a review.",
      detail: "In a real run, editors would review it.",
      action: "Approve reviews",
      icon: "user",
      at: { turn: 1, call: 0, field: "approve" },
    });
  });

  it("with a question to a person: the person's answer", () => {
    expect(answerStop(blocked("human", "assistant#3.1"), AGENT, saved)).toEqual(
      {
        title: "ask_lead waits for an answer.",
        detail: "In a real run, leads would answer it.",
        action: "Answer ask_lead",
        icon: "user",
        at: { turn: 2, call: 0, field: "result" },
      },
    );
  });

  it("when the turns end too soon: the next turn, as a final answer", () => {
    expect(
      answerStop(blocked("missing_mock", "assistant#4"), AGENT, saved),
    ).toEqual({
      title: "The saved turns end before the agent answers.",
      detail: null,
      action: "Add turn 4",
      icon: "info",
      at: { turn: 3, field: "final" },
    });
  });

  it("is none for a stop of another step or a key that isn't the agent's", () => {
    // Another step stopped, at a key that looks like the agent's turn.
    expect(
      answerStop(
        { ...blocked("missing_mock", "assistant#1"), nodeId: "lookup" },
        AGENT,
        saved,
      ),
    ).toBeNull();
    // The agent's stop, at a key of another step's turn.
    expect(
      answerStop(blocked("missing_mock", "lookup#1"), AGENT, saved),
    ).toBeNull();
  });

  it("in a loop reads the item's key: its own turns, else the step's for every item", () => {
    expect(
      answerStop(blocked("human", "assistant[2]#2.1.review"), AGENT, saved),
    ).toMatchObject({
      title: "update_record waits for a review.",
      at: { turn: 1, call: 0, field: "approve" },
    });
    const own: StudioTestData = {
      ...saved,
      aiTurns: {
        ...saved.aiTurns,
        "assistant[2]": {
          turns: [{ toolCalls: [{ name: "ask_lead", arguments: {} }] }],
        },
      },
    };
    expect(
      answerStop(blocked("human", "assistant[2]#1.1"), AGENT, own),
    ).toMatchObject({ title: "ask_lead waits for an answer." });
  });
});

describe("when Execute refuses saved turns that don't fit the agent", () => {
  const turns = (name: string): StudioTestData => ({
    ...empty(),
    aiTurns: {
      assistant: {
        turns: [
          { toolCalls: [{ name, arguments: { record_id: "R" } }] },
          { final: { answer: "Done." } },
        ],
      },
    },
  });

  it("names the turn that calls a tool the agent doesn't have, and opens it", () => {
    expect(
      answerMisfit(turns("find_record"), AGENT, "assistant", TOOLS, FIELDS),
    ).toEqual({
      title: "The saved turns don't fit this agent.",
      detail: "Turn 1 calls find_record, which isn't one of its tools.",
      action: "Open turn 1",
      icon: "failCircle",
      at: { turn: 0, call: 0, field: "tool" },
    });
  });

  it("asks to check each turn when a call misses an argument, and opens that call's arguments", () => {
    expect(
      answerMisfit(turns("update_record"), AGENT, "assistant", TOOLS, FIELDS),
    ).toEqual({
      title: "The saved turns don't fit this agent.",
      detail: "Check each turn's tool and arguments.",
      action: "Open Test answer",
      icon: "failCircle",
      at: { turn: 0, call: 0, field: "args" },
    });
  });

  it("asks to check each turn when its Test answer is all the request mocks and Studio can't tell which", () => {
    expect(
      answerMisfit(turns("look_up_record"), AGENT, "assistant", TOOLS, FIELDS),
    ).toEqual({
      title: "The saved turns don't fit this agent.",
      detail: "Check each turn's tool and arguments.",
      action: "Open Test answer",
      icon: "failCircle",
      at: null,
    });
  });

  it("asks to check each turn when the refusal names the agent's turns, whatever else is mocked", () => {
    expect(
      answerMisfit(
        { ...turns("look_up_record"), pins: { lookup: pinned({}) } },
        AGENT,
        "assistant",
        TOOLS,
        FIELDS,
        true,
      ),
    ).toMatchObject({
      detail: "Check each turn's tool and arguments.",
      action: "Open Test answer",
    });
  });

  it("blames no turns when the agent has none, or another mock may be the one refused", () => {
    // The agent's own output pin, or another step's test output: the
    // platform's words stand.
    expect(answerMisfit(empty(), AGENT, "assistant", TOOLS, FIELDS)).toBeNull();
    for (const pin of ["assistant", "lookup"])
      expect(
        answerMisfit(
          { ...turns("look_up_record"), pins: { [pin]: pinned({}) } },
          AGENT,
          "assistant",
          TOOLS,
          FIELDS,
        ),
        pin,
      ).toBeNull();
  });

  it("asks no result of a call past the limit, and keeps none, since the agent never makes it", () => {
    const bounded = {
      ...AGENT,
      limits: { maxIterations: 1 },
    } as unknown as Step;
    const past = draft([
      callTurn("look_up_record", '{ "record_id": "R" }', '{ "status": "a" }'),
      callTurn("look_up_record", '{ "record_id": "R" }', ""),
      finalTurn('{ "answer": "." }'),
    ]);
    expect(answerProblems(past, bounded, TOOLS, FIELDS)).toEqual([]);
    const saved = savedAnswer(
      {
        ...empty(),
        pins: { "assistant#2.1": pinned({ status: "b" }) },
      },
      bounded,
      "assistant",
      {
        ...past,
        turns: past.turns.map((turn, index) =>
          index === 1 && turn.kind === "calls"
            ? {
                kind: "calls",
                calls: [{ ...turn.calls[0]!, result: '{ "status": "b" }' }],
              }
            : turn,
        ),
      },
      TOOLS,
      FIELDS,
      NOW,
    );
    if ("problem" in saved) throw new Error(saved.problem);
    expect(Object.keys(saved.data.pins ?? {})).toEqual(["assistant#1.1"]);
  });

  it("says the agent reached its limit when the turns call tools past it, and opens Limits", () => {
    const bounded = {
      ...AGENT,
      limits: { maxIterations: 2 },
    } as unknown as Step;
    const call = {
      toolCalls: [{ name: "look_up_record", arguments: { record_id: "R" } }],
    };
    const past: StudioTestData = {
      ...empty(),
      aiTurns: {
        assistant: { turns: [call, call, call, { final: { answer: "." } }] },
      },
    };
    const limit = {
      title: "The agent reached its limit of turns.",
      detail: "It made 2 turns without a final answer.",
      action: "Open Limits",
      icon: "failCircle",
      at: null,
      limits: true,
    };
    expect(answerMisfit(past, bounded, "assistant", TOOLS, FIELDS)).toEqual(
      limit,
    );
    expect(limitStop(bounded)).toEqual(limit);
    expect(limitStop(AGENT).detail).toBe(
      "It made 6 turns without a final answer.",
    );
  });
});

describe("the step's test answer in a loop", () => {
  it("moves the call pins and review answers of the items that run it, and leaves an item with turns of its own alone", () => {
    const look = {
      toolCalls: [{ name: "look_up_record", arguments: { record_id: "A" } }],
    };
    const update = {
      toolCalls: [
        { name: "update_record", arguments: { record_id: "A", status: "x" } },
      ],
    };
    const data: StudioTestData = {
      ...empty(),
      aiTurns: {
        assistant: { turns: [look, update, { final: { answer: "." } }] },
        "assistant[5]": { turns: [look, update, { final: { answer: "." } }] },
      },
      pins: {
        "assistant#1.1": pinned({ status: "a" }),
        "assistant#2.1": pinned({ status: "b" }),
        "assistant[2]#1.1": pinned({ status: "item a" }),
        "assistant[2]#2.1": pinned({ status: "item b" }),
        "assistant[5]#2.1": pinned({ status: "own b" }),
      },
      humans: {
        "assistant[2]#2.1.review": { decision: "approve", data: {} },
        "assistant[5]#2.1.review": { decision: "approve", data: {} },
      },
    };
    // Turn 1 is removed: the update's call moves from 2.1 to 1.1.
    const opened = answerDraft(data, "assistant", FIELDS);
    const saved = savedAnswer(
      data,
      AGENT,
      "assistant",
      { ...opened, turns: opened.turns.slice(1) },
      TOOLS,
      FIELDS,
      NOW,
    );
    if ("problem" in saved) throw new Error(saved.problem);
    expect(saved.data.pins?.["assistant[2]#1.1"]?.output).toEqual({
      status: "item b",
    });
    expect(saved.data.pins?.["assistant[2]#2.1"]).toBeUndefined();
    expect(saved.data.pins?.["assistant[5]#2.1"]?.output).toEqual({
      status: "own b",
    });
    expect(saved.data.humans).toEqual({
      "assistant[2]#1.1.review": { decision: "approve", data: {} },
      "assistant[5]#2.1.review": { decision: "approve", data: {} },
    });
  });
});

describe("which refusals of Execute are about an agent's turns", () => {
  const turns = "/scripts/aiTurns/assistant";

  it("names the turns when a value there couldn't be used or checked", () => {
    for (const code of [
      "WV-SCHEMA-RESOURCE_LIMIT",
      "WV-SCHEMA-CLASSIFICATION",
      "WV-DEBUG-MOCK-OUTPUT",
    ])
      expect(refusedTurns(code, [`${turns}/turns/0`], "assistant"), code).toBe(
        "named",
      );
  });

  it("keeps the platform's words for a secret in the turns, and for another step's data", () => {
    expect(
      refusedTurns("WV-SCHEMA-SECRET_VALUE", [turns], "assistant"),
    ).toBeNull();
    expect(
      refusedTurns(
        "WV-SCHEMA-RESOURCE_LIMIT",
        ["/scripts/aiTurns/assistant-2"],
        "assistant",
      ),
    ).toBeNull();
  });

  it("may be about the turns when a mock is refused with no place named", () => {
    expect(refusedTurns("WV-DEBUG-MOCK-KEY", [], "assistant")).toBe("unnamed");
    expect(
      refusedTurns("WV-SCHEMA-RESOURCE_LIMIT", [], "assistant"),
    ).toBeNull();
  });
});

describe("the stop of the agent as it was executed", () => {
  const call = {
    toolCalls: [{ name: "look_up_record", arguments: { record_id: "R" } }],
  };
  // Three turns call tools: past a limit of 2, within one of 3.
  const past: StudioTestData = {
    ...empty(),
    aiTurns: {
      assistant: { turns: [call, call, call, { final: { answer: "." } }] },
    },
  };
  const limited = (maxIterations: number) =>
    ({ ...AGENT, limits: { maxIterations } }) as unknown as Step;
  const stopOf = (notice: Parameters<typeof agentStopOf>[0], now: number) =>
    agentStopOf(notice, limited(now), past, "assistant", TOOLS, FIELDS);

  it("keeps the limit it ran with, and says nothing more while Turns is the same", () => {
    expect(
      stopOf({ reason: null, code: "WV-AGENT-ITERATIONS", turns: 2 }, 2),
    ).toMatchObject({
      detail: "It made 2 turns without a final answer.",
      action: "Open Limits",
      limits: true,
    });
  });

  it("keeps the limit stop after Turns changed, says so, and offers Execute step", () => {
    for (const notice of [
      { reason: null, code: "WV-AGENT-ITERATIONS", turns: 2 },
      { reason: null, code: "WV-DEBUG-MOCK-KEY", turns: 2 },
    ]) {
      const stop = stopOf(notice, 3);
      expect(stop, notice.code).toMatchObject({
        title: "The agent reached its limit of turns.",
        detail: "It made 2 turns without a final answer.",
        note: "You changed Turns to 3. Execute step to try the new limit.",
        action: "Execute step",
        execute: true,
      });
      expect(stop?.limits, notice.code).toBeUndefined();
    }
  });

  it("says nothing more when only a limit the stop doesn't name changed", () => {
    const timeoutChanged = {
      ...AGENT,
      limits: { maxIterations: 2, timeoutSeconds: 1200 },
    } as unknown as Step;
    const stop = agentStopOf(
      { reason: null, code: "WV-AGENT-ITERATIONS", turns: 2 },
      timeoutChanged,
      past,
      "assistant",
      TOOLS,
      FIELDS,
    );
    expect(stop).toMatchObject({ action: "Open Limits", limits: true });
    expect(stop?.note).toBeUndefined();
  });
});

describe("an item's own test answer in a loop", () => {
  it("is kept under the item's key, with its calls' pins under the item's call keys", () => {
    const saved = savedAnswer(
      empty(),
      AGENT,
      "assistant[2]",
      draft([
        callTurn("look_up_record", '{ "record_id": "R-3" }', "{}"),
        finalTurn('{ "answer": "Item 3." }'),
      ]),
      TOOLS,
      FIELDS,
      NOW,
    );
    if ("problem" in saved) throw new Error(saved.problem);
    expect(Object.keys(saved.data.aiTurns ?? {})).toEqual(["assistant[2]"]);
    expect(Object.keys(saved.data.pins ?? {})).toEqual(["assistant[2]#1.1"]);
  });

  it("keeps the run mark of the step's turns it opened with, saved unchanged or edited", () => {
    const fromRun: StudioTestData = {
      ...empty(),
      aiTurns: {
        assistant: {
          turns: [
            {
              toolCalls: [
                { name: "look_up_record", arguments: { record_id: "A" } },
              ],
            },
            { final: { answer: "Done." } },
          ],
          ...RUN,
        },
      },
      pins: { "assistant#1.1": pinned({ status: "open" }, RUN) },
    };
    const opened = answerDraft(fromRun, "assistant[2]", FIELDS);
    const [first, final] = opened.turns;
    if (first?.kind !== "calls") throw new Error("calls expected");
    const edited: AnswerDraft = {
      ...opened,
      turns: [
        {
          kind: "calls",
          calls: [{ ...first.calls[0]!, result: '{ "status": "closed" }' }],
        },
        final!,
      ],
    };
    for (const kept of [opened, edited]) {
      const saved = savedAnswer(
        fromRun,
        AGENT,
        "assistant[2]",
        kept,
        TOOLS,
        FIELDS,
        NOW,
      );
      if ("problem" in saved) throw new Error(saved.problem);
      expect(saved.data.aiTurns?.["assistant[2]"]).toMatchObject(RUN);
      expect(saved.data.pins?.["assistant[2]#1.1"]).toMatchObject(RUN);
    }
  });
});
