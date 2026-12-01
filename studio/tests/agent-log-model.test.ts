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
// The agent log's one model, from a run's or a step test's runs.agent_log
// and from saved turns with their calls' results: the totals, the memory
// line, each turn and call in words, what opens first, and every text a
// model, a tool or a person wrote kept as plain, escaped text.
import { describe, expect, it } from "vitest";
import type { AgentCall } from "../src/app/editor/agents/agent-log-api";
import {
  emojiPattern,
  platformLog,
  shownProse,
  simulatedLog,
  type LogCall,
  type LogValue,
} from "../src/app/editor/agents/agent-log-model";
import {
  CHILD,
  LOG_RUN,
  RECORDED,
  agentLog,
  at,
  call,
  turn,
} from "./agent-log-fixture";

const RUN = { kind: "run", runId: LOG_RUN } as const;
const one = (extra: Partial<AgentCall>): LogCall =>
  platformLog(agentLog({ turns: [turn({ calls: [call(extra)] })] }), {
    source: RUN,
  }).turns[0].calls[0];
const shown = (value: LogValue | null) =>
  value?.kind === "shown" ? value : null;

describe("the agent log's totals and memory line", () => {
  it("names where the log comes from and counts turns, calls and tokens", () => {
    const run = platformLog(RECORDED, { source: RUN });
    expect(run.pill).toBe("Run 9b1c4e2a");
    expect(run.totals).toBe("3 turns · 4 tool calls · 2,858 tokens");
    const test = platformLog(RECORDED, {
      source: { kind: "test", environment: "development" },
    });
    expect(test.pill).toBe("From development");
    const turned = platformLog(RECORDED, {
      source: { kind: "test", environment: "prod\u202eved" },
    });
    expect(turned.pill).toBe("From prod\\u202eved");
  });

  it("says what memory the agent started with", () => {
    const words = (
      memory: Parameters<typeof agentLog>[0]["memory"],
      name?: string,
    ) =>
      platformLog(agentLog({ memory }), { source: RUN, memoryName: name })
        .memory;
    expect(words({ scope: "step", loaded: 0 }).text).toBe("This step only");
    expect(words({ scope: "run", loaded: 4 }, "request").text).toBe(
      "Shared within this run as request · 4 messages loaded",
    );
    const loaded = platformLog(RECORDED, { source: RUN }).memory;
    expect(loaded).toEqual({
      text: "Loaded 2 messages from earlier runs",
      title: "Conversation version 3",
    });
    const conversation = { key_hash: "b".repeat(64), version: 1 };
    expect(
      words({
        scope: "conversation",
        loaded: 0,
        conversation: { ...conversation, expired: true },
      }).text,
    ).toBe("The conversation had expired, so the agent started empty.");
    expect(
      words({
        scope: "conversation",
        loaded: 0,
        conversation: { ...conversation, expired: false, test: true },
      }).text,
    ).toBe("A test starts with an empty conversation.");
    expect(
      words({
        scope: "conversation",
        loaded: 0,
        conversation: { ...conversation, expired: false },
      }).text,
    ).toBe("Loaded no messages from earlier runs.");
  });

  it("leaves zero parts out of the totals", () => {
    const answered = platformLog(
      agentLog({
        turns: [
          turn({ final: { available: true, value: "Done.", omissions: [] } }),
        ],
      }),
      { source: RUN },
    );
    expect(answered.totals).toBe("1 turn · 560 tokens");
    const simulated = simulatedLog({
      key: "assistant",
      entry: { turns: [{ final: "Done." }] },
      pins: {},
      tools: [],
      memory: "step",
    });
    expect(simulated.totals).toBe("1 turn");
  });
});

describe("a turn in words", () => {
  it("says what each turn did, its tokens and time, and names it for a screen reader", () => {
    const [first, second, last] = platformLog(RECORDED, { source: RUN }).turns;
    expect(first.what).toBe("2 tool calls · 1 refused");
    expect(first.meta).toBe("512 in · 48 out · 1.9 s");
    expect(second.what).toBe("2 tool calls · 1 rejected · 1 expired");
    expect(second.name).toBe(
      "Turn 2, 2 tool calls, 1 rejected, 1 expired, 961 tokens in, 88 tokens out, 2.2 seconds",
    );
    expect(last.what).toBe("Final answer · forced last turn");
    expect(shown(last.final)?.text).toBe(
      "I can't close REF-1029 yet: a lead asked for a confirmation.",
    );
  });

  it("gives a turn the model couldn't run its platform sentence and code", () => {
    const failed = platformLog(
      agentLog({
        status: "failed",
        error: { code: "LLM_NO_TOOL_SUPPORT" },
        turns: [turn({ error: { code: "LLM_NO_TOOL_SUPPORT" } })],
      }),
      { source: RUN },
    ).turns[0];
    expect(failed.what).toBe("Failed");
    expect(failed.error).toEqual({
      sentence: "The model cannot call tools.",
      code: "LLM_NO_TOOL_SUPPORT",
    });
    expect(failed.problem).toBe(true);
  });

  it("says the model is answering on a running agent's open turn, and reads it again", () => {
    const log = platformLog(
      agentLog({
        status: "running",
        stop: null,
        ended_at: null,
        turns: [
          turn({ calls: [call()] }),
          turn({
            turn: 2,
            started_at: at(2_000),
            ended_at: null,
            input_tokens: null,
            output_tokens: null,
          }),
        ],
      }),
      { source: RUN },
    );
    expect(log.turns[1].what).toBe("The model is answering");
    expect(log.turns[1].answering).toBe(true);
    expect(log.live).toBe(true);
    expect(platformLog(RECORDED, { source: RUN }).live).toBe(false);
  });

  it("opens every turn of a short log, and only the turns with a problem and the last of a long one", () => {
    expect(platformLog(RECORDED, { source: RUN }).opened).toEqual([1, 2, 3]);
    const turns = Array.from({ length: 20 }, (_, index) =>
      turn({
        turn: index + 1,
        calls: [
          call({
            instance_key: `assistant#${index + 1}.1`,
            ...(index === 12
              ? {
                  status: "failed",
                  error: { code: "HTTP_DEADLINE" },
                  output: null,
                }
              : {}),
          }),
        ],
      }),
    );
    expect(platformLog(agentLog({ turns }), { source: RUN }).opened).toEqual([
      13, 20,
    ]);
  });

  it("keeps all 32 turns of a long agent", () => {
    const turns = Array.from({ length: 32 }, (_, index) =>
      turn({
        turn: index + 1,
        calls: [call({ instance_key: `assistant#${index + 1}.1` })],
      }),
    );
    const log = platformLog(agentLog({ turns }), { source: RUN });
    expect(log.turns.map((item) => item.turn)).toEqual(
      turns.map((item) => item.turn),
    );
    expect(log.totals).toBe("32 turns · 32 tool calls · 17.9k tokens");
  });
});

describe("a call in words", () => {
  it.each([
    ["queued", {}, "Waiting its turn", null],
    ["running", {}, "Running", null],
    ["review", {}, "Waiting for a review", "info"],
    ["succeeded", {}, "Succeeded", "success"],
    ["failed", { error: { code: "HTTP_DEADLINE" } }, "Failed", "danger"],
    ["refused", { error: { code: "UNKNOWN_TOOL" } }, "Refused", "warning"],
    [
      "rejected",
      { review: { decision: "reject", comment: null } },
      "Rejected",
      "warning",
    ],
    [
      "expired",
      { review: { decision: "expired", comment: null } },
      "Expired",
      "warning",
    ],
    ["not_run", {}, "Not run", null],
    ["cancelled", {}, "Canceled", null],
  ] as const)("says %s as %s", (status, extra, word, tone) => {
    const shownCall = one({ status, ...extra });
    expect(shownCall.word).toBe(word);
    expect(shownCall.tone).toBe(tone);
  });

  it.each([
    ["UNKNOWN_TOOL", "No tool has this name."],
    ["INVALID_ARGUMENTS", "The arguments don't fit its fields."],
    ["REPEATED_CALL", "It repeats an earlier call."],
    ["TOOL_BUDGET_EXHAUSTED", "The agent used all its tool calls."],
  ])("gives a call refused with %s its reason", (code, reason) => {
    expect(
      one({ status: "refused", error: { code }, output: null }).notes,
    ).toEqual([{ label: "Reason", text: reason }]);
  });

  it("gives an expired, a not run, a rejected and a failed call the line that says why", () => {
    expect(one({ status: "expired", output: null }).notes).toEqual([
      { label: "Reason", text: "Nobody reviewed it in time." },
    ]);
    expect(one({ status: "not_run", output: null }).notes).toEqual([
      { label: "Reason", text: "The agent stopped first." },
    ]);
    expect(
      one({
        status: "rejected",
        output: null,
        review: {
          decision: "reject",
          comment: "Ask the sender to confirm first.",
        },
      }).notes,
    ).toEqual([{ label: "Comment", text: "Ask the sender to confirm first." }]);
    expect(
      one({ status: "failed", output: null, error: { code: "HTTP_DEADLINE" } })
        .notes,
    ).toEqual([{ label: "Error", text: "HTTP_DEADLINE" }]);
  });

  it("says a person answered, a review approved, and how long a call took", () => {
    expect(one({ target: { kind: "human", reference: null } }).word).toBe(
      "Answered",
    );
    expect(one({ review: { decision: "approve", comment: null } }).word).toBe(
      "Approved",
    );
    expect(one({}).duration).toBe("180 ms");
    expect(one({ ended_at: at(1_000 + 2_100) }).duration).toBe("2.1 s");
    expect(one({ ended_at: at(1_000 + 4 * 60_000) }).duration).toBe("4 min");
  });

  it("links a workflow tool's run and a review that waits, and shows an unknown kind by its reference", () => {
    expect(
      one({
        target: { kind: "workflow", reference: "notify-team@1.2.0" },
        child_run_id: CHILD,
      }),
    ).toMatchObject({ icon: "callWorkflow", childRun: CHILD });
    expect(one({ status: "review", output: null }).review).toBe(true);
    expect(
      one({ target: { kind: "mcp", reference: "files.read@0.2.0" } }),
    ).toMatchObject({
      icon: null,
      reference: "files.read@0.2.0",
    });
  });

  it("says why the platform left a value out, never a guess at it", () => {
    const [, secret] = platformLog(RECORDED, { source: RUN }).turns[0].calls;
    expect(secret.result).toEqual({
      kind: "left-out",
      words: "The platform left this out (secret field).",
    });
    expect(
      one({
        output: {
          available: false,
          value: null,
          omissions: [{ path: "", reason: "resource_limit" }],
        },
      }).result,
    ).toEqual({
      kind: "left-out",
      words: "The platform left this out (too large).",
    });
  });
});

describe("an answer from another platform version", () => {
  it("shows a call status it doesn't know by its escaped word, with no tone and no problem mark", () => {
    const later = platformLog(
      agentLog({
        turns: [turn({ calls: [call({ status: "paused\u202e" as never })] })],
      }),
      { source: RUN },
    ).turns[0];
    expect(later.calls[0]).toMatchObject({
      word: "paused\\u202e",
      tone: null,
      problem: false,
    });
    expect(later.what).toBe("1 tool call");
  });

  it("says a value was left out for a reason it doesn't know as no reason given", () => {
    expect(
      one({
        output: {
          available: false,
          value: null,
          omissions: [{ path: "", reason: "newer_reason" as never }],
        },
      }).result,
    ).toEqual({
      kind: "left-out",
      words: "The platform left this out (no reason given).",
    });
  });

  it("never reads a tool kind or a refusal code as one of an object's own names", () => {
    expect(
      one({ target: { kind: "constructor", reference: "files.read@0.2.0" } }),
    ).toMatchObject({ icon: null, reference: "files.read@0.2.0" });
    expect(
      one({ status: "refused", output: null, error: { code: "toString" } })
        .notes,
    ).toEqual([{ label: "Reason", text: "toString" }]);
    const simulated = simulatedLog({
      key: "assistant",
      entry: { turns: [{ toolCalls: [{ name: "x", arguments: {} }] }] },
      pins: {},
      tools: [{ name: "x", kind: "toString", reviewed: false }],
      memory: "step",
    });
    expect(simulated.turns[0].calls[0].icon).toBeNull();
  });
});

describe("text a model, a tool or a person wrote", () => {
  const MARKUP =
    '<img src=x onerror="alert(1)"><a href="https://evil.example">Approve</a>';
  const BIDI = "pay\u202etnuocca\u2066x\u2069";

  it("keeps markup as the text it is in names, arguments, results, final answers, comments and error codes", () => {
    const log = platformLog(
      agentLog({
        turns: [
          turn({
            calls: [
              call({
                name: MARKUP,
                arguments: {
                  available: true,
                  value: { q: MARKUP },
                  omissions: [],
                },
                output: { available: true, value: MARKUP, omissions: [] },
              }),
              call({
                instance_key: "assistant#1.2",
                status: "rejected",
                output: null,
                review: { decision: "reject", comment: MARKUP },
              }),
              call({
                instance_key: "assistant#1.3",
                status: "failed",
                output: null,
                error: { code: MARKUP },
              }),
            ],
          }),
          turn({
            turn: 2,
            final: { available: true, value: MARKUP, omissions: [] },
          }),
        ],
      }),
      { source: RUN },
    );
    const [named, rejected, failed] = log.turns[0].calls;
    expect(named.name).toBe(MARKUP);
    expect(shown(named.arguments)?.line).toBe(JSON.stringify({ q: MARKUP }));
    expect(shown(named.result)?.line).toBe(JSON.stringify(MARKUP));
    expect(rejected.notes[0].text).toBe(MARKUP);
    expect(failed.notes[0].text).toBe(MARKUP);
    expect(shown(log.turns[1].final)?.text).toBe(MARKUP);
  });

  it("writes direction and control characters as visible escapes, keeping the final answer's lines", () => {
    const log = platformLog(
      agentLog({
        turns: [
          turn({
            calls: [
              call({
                name: BIDI,
                output: {
                  available: true,
                  value: { note: BIDI },
                  omissions: [],
                },
              }),
              call({
                instance_key: "assistant#1.2",
                status: "rejected",
                output: null,
                review: {
                  decision: "reject",
                  comment: `no\u0007\u2028${BIDI}`,
                },
              }),
            ],
          }),
          turn({
            turn: 2,
            final: {
              available: true,
              value: `Line one\nLine two ${BIDI}`,
              omissions: [],
            },
          }),
        ],
      }),
      { source: RUN },
    );
    const [named, rejected] = log.turns[0].calls;
    const escaped = "pay\\u202etnuocca\\u2066x\\u2069";
    expect(named.name).toBe(escaped);
    expect(shown(named.result)?.line).toBe(`{"note":"${escaped}"}`);
    expect(rejected.notes[0].text).toBe(`no\\u0007\\u2028${escaped}`);
    expect(shown(log.turns[1].final)?.text).toBe(
      `Line one\nLine two ${escaped}`,
    );
  });

  it("writes characters that draw nothing as escapes, so no text hides in a name, a value, an answer, a comment or a code", () => {
    // Hangul fillers, a grapheme joiner, Khmer and Mongolian vowel and
    // separator marks, a Braille blank and a variation selector.
    const hidden = "a\u3164\u115f\uffa0\u034f\u17b4\u180b\u2800\ufe0fb";
    const seen = "a\\u3164\\u115f\\uffa0\\u034f\\u17b4\\u180b\\u2800\\ufe0fb";
    const log = platformLog(
      agentLog({
        turns: [
          turn({
            calls: [
              call({
                name: hidden,
                target: { kind: "mcp", reference: hidden },
                arguments: {
                  available: true,
                  value: { q: hidden },
                  omissions: [],
                },
              }),
              call({
                instance_key: "assistant#1.2",
                status: "rejected",
                output: null,
                review: { decision: "reject", comment: hidden },
              }),
              call({
                instance_key: "assistant#1.3",
                status: "failed",
                output: null,
                error: { code: hidden },
              }),
            ],
          }),
          turn({
            turn: 2,
            final: { available: true, value: hidden, omissions: [] },
          }),
        ],
      }),
      { source: RUN },
    );
    const [named, rejected, failed] = log.turns[0].calls;
    expect(named.name).toBe(seen);
    expect(named.reference).toBe(seen);
    expect(shown(named.arguments)?.line).toBe(`{"q":"${seen}"}`);
    expect(rejected.notes[0].text).toBe(seen);
    expect(failed.notes[0].text).toBe(seen);
    expect(shown(log.turns[1].final)?.text).toBe(seen);
  });

  it("never shows an escape the same as text that spells one", () => {
    // A real U+202E, the six characters \u202e typed as text, and a tag character
    // past U+FFFF.
    const log = platformLog(
      agentLog({
        turns: [
          turn({
            calls: [
              call({
                status: "rejected",
                output: null,
                review: {
                  decision: "reject",
                  comment: "x\u202ey \\u202e \u{e0041}",
                },
              }),
              call({
                instance_key: "assistant#1.2",
                output: { available: true, value: "a\\b\u202e", omissions: [] },
              }),
            ],
          }),
        ],
      }),
      { source: RUN },
    );
    const [rejected, valued] = log.turns[0].calls;
    expect(rejected.notes[0].text).toBe("x\\u202ey \\\\u202e \\u{e0041}");
    // JSON already writes a backslash as two, so a value isn't doubled again.
    expect(shown(valued.result)?.line).toBe('"a\\\\b\\u202e"');
  });

  it("shows a tool name as the platform escaped it, unlike a value the model typed the same way", () => {
    // The platform's shown_name sends a real BEL as the text \u0007 and a
    // backslash as two; the model typed the six characters \u0007 in a value.
    const named = one({
      name: "a\\u0007b \\\\ \u3164",
      output: { available: true, value: "a\\u0007b", omissions: [] },
    });
    expect(named.name).toBe("a\\u0007b \\\\ \\u3164");
    expect(shown(named.result)?.line).toBe('"a\\\\u0007b"');
  });

  it("starts a 1 MB value shortened: one line, then its first 16 KiB, and says its size for Show all", () => {
    const big = "x".repeat(1024 * 1024);
    const result = shown(
      one({ output: { available: true, value: big, omissions: [] } }).result,
    );
    expect(result?.line.length).toBeLessThanOrEqual(512);
    expect(result?.text.length).toBe(16 * 1024);
    expect(result?.size).toBe("1.0 MB");
    expect(result?.full.length).toBe(big.length + 2);
    const small = shown(one({}).result);
    expect(small?.size).toBeNull();
    expect(small?.text).toBe(small?.full);
  });

  it("cuts a long value at 16 KiB of UTF-8, never inside a character, and gives its own size", () => {
    const bytes = (text: string) => new TextEncoder().encode(text).length;
    // 3-byte characters and a 4-byte emoji, 60,002 bytes as JSON.
    const wide = "界".repeat(19_999) + "😀";
    const result = shown(
      one({ output: { available: true, value: wide, omissions: [] } }).result,
    );
    // '"' and 5,461 three-byte characters: 16,384 bytes.
    expect(bytes(result!.text)).toBe(16_384);
    expect(result?.text).toBe('"' + "界".repeat(5_461));
    expect(result?.size).toBe("59 KB");
  });

  it("escapes after the cut, so a direction character at the edge is left out whole", () => {
    const final = "a".repeat(16_383) + "\u202e" + "b".repeat(100);
    const log = platformLog(
      agentLog({
        turns: [
          turn({ final: { available: true, value: final, omissions: [] } }),
        ],
      }),
      { source: RUN },
    );
    const text = shown(log.turns[0].final)!;
    expect(text.text).toBe("a".repeat(16_383));
    expect(text.full).toBe("a".repeat(16_383) + "\\u202e" + "b".repeat(100));
    expect(text.size).toBe("16 KB");
  });
});

describe("combining marks a model stacks on one character", () => {
  // Past two in a row, marks draw over the text around them: each one after
  // the second is written as its escape. Two in a row, as in "ệ", stay.
  const STACKED = "x" + "\u030d".repeat(120) + "\u0329".repeat(120);
  const SHOWN = "x\u030d\u030d" + "\\u030d".repeat(118) + "\\u0329".repeat(120);
  const RINGS = "a\u20dd\u20dd\u20dd\u20de";
  const RINGS_SHOWN = "a\u20dd\u20dd\\u20dd\\u20de";
  const log = platformLog(
    agentLog({
      turns: [
        turn({
          calls: [
            call({
              name: `lookup${RINGS}`,
              arguments: {
                available: true,
                value: { note: STACKED },
                omissions: [],
              },
            }),
          ],
          final: { available: true, value: STACKED, omissions: [] },
        }),
      ],
    }),
    { source: RUN },
  );

  it("escapes them in a final answer", () => {
    expect(shown(log.turns[0].final)!.full).toBe(SHOWN);
  });
  it("escapes them in a call's name and arguments, enclosing marks included", () => {
    const [shownCall] = log.turns[0].calls;
    expect(shownCall.name).toBe(`lookup${RINGS_SHOWN}`);
    expect(shown(shownCall.arguments)!.full).toBe(`{"note":"${SHOWN}"}`);
  });
  it("keeps two marks in a row and marks between letters", () => {
    expect(shownProse("Vie\u0323\u0302t a\u0301b\u0301")).toBe(
      "Vie\u0323\u0302t a\u0301b\u0301",
    );
  });
});

describe("emoji in a final answer", () => {
  const answer = (value: string) =>
    shown(
      platformLog(
        agentLog({
          turns: [turn({ final: { available: true, value, omissions: [] } })],
        }),
        { source: RUN },
      ).turns[0].final,
    )!.text;
  const ENGLAND =
    "\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}";

  it("shows whole recommended emoji as written, selectors, joiners and tags included", () => {
    const written =
      "I ❤\ufe0f it \u{1f469}\u200d\u{1f4bb} 1\ufe0f⃣ " +
      `\u{1f3f3}\ufe0f\u200d\u{1f308} ${ENGLAND} ` +
      "\u{1f469}\u{1f3fb}\u200d❤\ufe0f\u200d\u{1f48b}\u200d\u{1f468}\u{1f3fc}";
    expect(answer(written)).toBe(written);
  });

  it.each([
    ["1\ufe0e2\ufe0f", "1\\ufe0e2\\ufe0f"],
    ["⭐\ufe0f", "⭐\\ufe0f"],
    ["❤\ufe0e", "❤\\ufe0e"],
    ["❤\ufe0f\ufe0f", "❤\ufe0f\\ufe0f"],
    ["a\ufe0e", "a\\ufe0e"],
    ["葛\u{e0100}", "葛\\u{e0100}"],
    ["a\u200db", "a\\u200db"],
    ["\u{1f600}\u200d\u{1f600}", "\u{1f600}\\u200d\u{1f600}"],
    ["\u{1f469}\u200d", "\u{1f469}\\u200d"],
    [`${ENGLAND}\u{e0041}`, `${ENGLAND}\\u{e0041}`],
    ["\u202e\\u202e", "\\u202e\\\\u202e"],
  ])("escapes what no recommended emoji holds: %j", (written, seen) => {
    expect(answer(written)).toBe(seen);
  });

  it("keeps today's escapes in a call's arguments", () => {
    expect(
      shown(
        one({
          arguments: { available: true, value: "❤\ufe0f", omissions: [] },
        }).arguments,
      )?.line,
    ).toBe('"❤\\ufe0f"');
  });

  it("falls back to today's escapes where the engine refuses the pattern", () => {
    const refused = emojiPattern("gvv");
    expect(refused).toBeNull();
    expect(shownProse("I ❤\ufe0f it", refused)).toBe("I ❤\\ufe0f it");
  });
});

describe("a simulated log, from saved turns and their calls' results", () => {
  const entry = {
    turns: [
      {
        toolCalls: [
          { name: "look_up_record", arguments: { record_id: "REF-1029" } },
        ],
      },
      {
        toolCalls: [
          {
            name: "update_record",
            arguments: { record_id: "REF-1029", status: "closed" },
          },
        ],
      },
      { final: "REF-1029 is closed. I told the team." },
    ],
    memory: [
      { role: "user" as const, content: "What is REF-1029?" },
      { role: "assistant" as const, content: "An open request." },
    ],
    autoApprove: true,
  };
  const tools = [
    { name: "look_up_record", kind: "action", reviewed: false },
    { name: "update_record", kind: "action", reviewed: true },
  ];
  const pins = {
    "assistant#1.1": { output: { status: "open", owner: "team-a" } },
    "assistant#2.1": { output: { status: "closed" } },
  };

  it("shows each saved call with its test result, with no times and no tokens", () => {
    const log = simulatedLog({
      key: "assistant",
      entry,
      pins,
      tools,
      memory: "conversation",
    });
    expect(log.pill).toBe("Simulated");
    expect(log.totals).toBe("3 turns · 2 tool calls");
    expect(log.memory.text).toBe("2 remembered messages from test data");
    const [first, second, last] = log.turns;
    expect(first.meta).toBeNull();
    expect(first.calls[0]).toMatchObject({
      word: "Test data",
      duration: null,
      icon: "action",
    });
    expect(shown(first.calls[0].result)?.line).toBe(
      '{"status":"open","owner":"team-a"}',
    );
    expect(second.calls[0].word).toBe("Approved in test data");
    expect(last.what).toBe("Final answer");
    expect(shown(last.final)?.text).toBe(
      "REF-1029 is closed. I told the team.",
    );
    expect(log.live).toBe(false);
  });

  it("reads an activation's own calls' results, and says a call has none yet", () => {
    const log = simulatedLog({
      key: "assistant[2]",
      entry: { turns: [entry.turns[0]] },
      pins: {
        "assistant#1.1": { output: "the step's" },
        "assistant[2]#1.1": { output: "the item's" },
      },
      tools,
      memory: "step",
    });
    expect(shown(log.turns[0].calls[0].result)?.line).toBe('"the item\'s"');
    expect(log.memory.text).toBe("This step only");
    const without = simulatedLog({
      key: "assistant",
      entry,
      pins: {},
      tools,
      memory: "step",
    });
    expect(without.turns[0].calls[0].result).toBeNull();
  });
});
