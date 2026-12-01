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
  agentLeftOut,
  agentLeftOutText,
  answerLeftOut,
  answerNotices,
  withoutAgentTurns,
} from "../src/app/editor/agents/agent-from-run";
import { callPrints } from "../src/app/editor/agents/agent-calls";
import { emptyTestData } from "../src/app/editor/state/test-data-ops";
import type { StudioTestData } from "../src/app/editor/state/test-data";
import type { Step, Workflow } from "../src/app/model";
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

describe("the list of what Debug in editor left out of an agent", () => {
  it("puts what holds for the whole run first, then each turn in order", () => {
    const copied = copy({
      memory: {
        scope: "conversation",
        loaded: 2,
        conversation: { key_hash: "a".repeat(64), version: 3, expired: false },
      },
      turns: [
        turn({ calls: [lookUp("assistant#1.1")] }),
        turn({
          turn: 2,
          calls: [
            call({
              instance_key: "assistant#2.1",
              name: "find_record",
              target: null,
              status: "refused",
              output: null,
            }),
          ],
        }),
        answered(),
      ],
    });
    expect(
      agentLeftOut(copied, [{ pointer: "/pins/assistant#1.1", turns: null }]),
    ).toEqual([
      {
        agent: "assistant",
        turn: null,
        text: "Messages from earlier conversations aren't copied.",
      },
      {
        agent: "assistant",
        turn: 1,
        text: "look_up_record, turn 1 · Left out: this result holds text that looks like a key or a token.",
      },
      {
        agent: "assistant",
        turn: 2,
        text: "find_record, turn 2 · Left out: the call didn't succeed in the run.",
      },
    ]);
  });

  it("names where a turn left out for its arguments goes back among the copied turns, not its turn in the run", () => {
    // Turn 1 can't be replayed, so the run's turn 2 is the first turn copied.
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
    expect(
      agentLeftOut(copied, [{ pointer: "/aiTurns/assistant", turns: [0] }]),
    ).toEqual([
      {
        agent: "assistant",
        turn: 1,
        text: "find_record, turn 1 · Left out: the call didn't succeed in the run.",
      },
      {
        agent: "assistant",
        turn: 2,
        place: 0,
        text: "look_up_record, turn 2 · Left out: these arguments hold text that looks like a key or a token.",
      },
    ]);
  });
});

describe("the same left-out line for two agents", () => {
  it("is kept for each agent, so each one's Test answer shows it", () => {
    const memory = {
      scope: "conversation" as const,
      loaded: 2,
      conversation: { key_hash: "a".repeat(64), version: 3, expired: false },
    };
    const copied = copy(
      { memory, turns: [answered()] },
      { memory, instance_key: "assistant[2]", turns: [answered()] },
    );
    expect(agentLeftOut(copied, []).map((note) => note.agent)).toEqual([
      "assistant",
      "assistant[2]",
    ]);
  });
});

describe("the left-out lines one Test answer shows", () => {
  const notes = [
    {
      agent: "assistant[1]",
      turn: 2,
      text: "look_up_record, turn 2 · Left out.",
    },
    {
      agent: "assistant[2]",
      turn: 1,
      text: "look_up_record, turn 1 · Left out.",
    },
    { agent: "other", turn: null, text: "Other's line." },
  ];

  it("shows only an item's own lines when the answer is that item's", () => {
    expect(answerLeftOut(notes, "assistant", "assistant[2]")).toEqual([
      "look_up_record, turn 1 · Left out.",
    ]);
  });

  it("keeps the lines about the whole step in an item's answer", () => {
    // The agent log couldn't be read: the line is the step's, and no item has turns.
    const unread = {
      agent: "assistant",
      turn: null,
      text: "assistant's turns aren't copied: you need permission to read runs to see its agent log.",
    };
    expect(
      answerLeftOut([...notes, unread], "assistant", "assistant[2]"),
    ).toEqual(["look_up_record, turn 1 · Left out.", unread.text]);
  });

  it("names each item's lines by the item when the answer is the step's", () => {
    expect(answerLeftOut(notes, "assistant", "assistant")).toEqual([
      "assistant[1]: look_up_record, turn 2 · Left out.",
      "assistant[2]: look_up_record, turn 1 · Left out.",
    ]);
    expect(
      answerLeftOut(
        [{ agent: "assistant", turn: null, text: "One line." }],
        "assistant",
        "assistant",
      ),
    ).toEqual(["One line."]);
  });

  it("never names an item twice when its line already starts with it", () => {
    const lines = [
      "assistant[1] · Nothing was kept: the platform left its answer out (redacted).",
      "assistant[60]'s turns aren't copied: Studio couldn't read its agent log.",
    ];
    expect(
      answerLeftOut(
        [
          { agent: "assistant[1]", turn: null, text: lines[0]! },
          { agent: "assistant[60]", turn: null, text: lines[1]! },
        ],
        "assistant",
        "assistant",
      ),
    ).toEqual(lines);
  });

  it("names an item whose line starts with a longer key of that item", () => {
    // assistant[1]'s line names an inner loop's item: it still says which item it is of.
    const text =
      "assistant[1][2]'s result isn't copied: the platform left it out (redacted).";
    expect(
      answerLeftOut(
        [{ agent: "assistant[1]", turn: 2, text }],
        "assistant",
        "assistant",
      ),
    ).toEqual([`assistant[1]: ${text}`]);
  });
});

describe("the notices one Test answer shows, a copy each", () => {
  const KEPT = "7d20b5c1-0000-4000-8000-000000000001";
  const COPIED = "3e5d7a91-0000-4000-8000-000000000002";
  const own = {
    agent: "assistant",
    turn: 1,
    place: 0,
    text: "look_up_record, turn 1 · Left out.",
  };
  const item = (n: number) => ({
    agent: `assistant[${n}]`,
    turn: 2,
    place: 1,
    text: "look_up_record, turn 2 · Left out.",
  });

  it("gives each copy its own notice, named by its run, with Add turn only for the answer's own agent", () => {
    expect(
      answerNotices(
        {
          assistant: { runId: KEPT, kept: true, notes: [own] },
          "assistant[1]": { runId: COPIED, notes: [item(1)] },
        },
        "assistant",
        "assistant",
      ),
    ).toEqual([
      {
        runId: KEPT,
        kept: true,
        agents: ["assistant"],
        lines: [own.text],
        place: 0,
      },
      {
        runId: COPIED,
        kept: false,
        agents: ["assistant[1]"],
        lines: [`assistant[1]: ${item(1).text}`],
        place: null,
      },
    ]);
  });

  it("shows what one copy left out of several items in one notice", () => {
    expect(
      answerNotices(
        {
          "assistant[1]": { runId: COPIED, notes: [item(1)] },
          "assistant[2]": { runId: COPIED, notes: [item(2)] },
        },
        "assistant",
        "assistant",
      ),
    ).toEqual([
      {
        runId: COPIED,
        kept: false,
        agents: ["assistant[1]", "assistant[2]"],
        lines: [
          `assistant[1]: ${item(1).text}`,
          `assistant[2]: ${item(2).text}`,
        ],
        place: null,
      },
    ]);
  });

  it("shows nothing another agent's copy left out", () => {
    expect(
      answerNotices(
        {
          triage: {
            runId: COPIED,
            notes: [{ agent: "triage", turn: 1, text: "Left out." }],
          },
        },
        "assistant",
        "assistant",
      ),
    ).toEqual([]);
  });
});
