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
// A run's data that the Studio host's check finds shaped like a key or a
// token (WV-STUDIO-TESTDATA-PATTERN) never becomes test data: a result, a
// turn's arguments and an agent's answer are left out, a plain value is
// kept; and when the host can't answer, nothing from a run is kept unchecked.
import { describe, expect, it } from "vitest";
import type { CheckTestDataEntry } from "../src/app/editor/state/execution";
import {
  CHECK_WORDS,
  checkEntries,
} from "../src/app/editor/state/test-data-check";
import {
  TestDataService,
  type TestDataHost,
} from "../src/app/editor/state/test-data-service";
import type { StoreBackend } from "../src/app/editor/state/browser-store";
import { emptyTestData } from "../src/app/editor/state/test-data-ops";
import type {
  PinEntry,
  StudioTestData,
} from "../src/app/editor/state/test-data";

const NOW = new Date("2026-10-20T10:00:00Z");
const ISO = NOW.toISOString();
const PATTERN = "WV-STUDIO-TESTDATA-PATTERN";
const FROM_RUN = {
  source: "run",
  runId: "1c0d7f8a-4d66-4e7c-8b62-5a2c1d3e8f12",
  runEnvironmentId: "4a1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
} as const;
const pin = (output: unknown): PinEntry => ({
  output: output as PinEntry["output"],
  pinnedAt: ISO,
  configHash: "fnv1a64:0000000000000001",
  contractHash: "fnv1a64:0000000000000002",
  upstreamHash: "fnv1a64:0000000000000003",
  ...FROM_RUN,
});
const call = (id: string) => ({
  name: "look_up_record",
  arguments: { record_id: id },
});
/** A run's copy: a plain action output, and an agent's two turns of calls with their results and its answer. */
const fromRun = (): StudioTestData => ({
  ...emptyTestData(ISO),
  pins: {
    check: pin({ eligible: true }),
    assistant: pin({ result: "REF-1029 is open." }),
    "assistant#1.1": pin({ status: "open" }),
    "assistant#2.1": pin({ status: "Bearer q8Zt1mW4xP0aLk7r" }),
  },
  aiTurns: {
    assistant: {
      turns: [
        { toolCalls: [call("sk-liveR4nd0mK3yV4lu3s9")] },
        { toolCalls: [call("REF-1029")] },
        { final: "REF-1029 is open." },
      ],
      ...FROM_RUN,
    },
  },
});
const POINTERS = [
  "/pins/check",
  "/pins/assistant",
  "/pins/assistant#1.1",
  "/pins/assistant#2.1",
  "/aiTurns/assistant",
];

function host(answers: CheckTestDataEntry[] | "down"): TestDataHost {
  const values = new Map<string, string>();
  const backend: StoreBackend = {
    keys: async (prefix) =>
      [...values.keys()].filter((key) => key.startsWith(prefix)),
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => (values.set(key, value), true),
    remove: async (key) => values.delete(key),
  };
  return {
    api: {
      request: async <T>(): Promise<T> => {
        if (answers === "down")
          throw Object.assign(new Error("offline"), { status: 0 });
        const named = new Set(answers.map((entry) => entry.path));
        return {
          entries: [
            ...answers,
            ...POINTERS.filter((path) => !named.has(path)).map((path) => ({
              path,
              ok: true,
            })),
          ],
        } as T;
      },
    },
    backend,
    now: () => NOW,
    inputs: () => ({
      source: "{}",
      definitions: [],
      schemaOf: () => ({ type: "object" }) as never,
    }),
  };
}
describe("a run's data shaped like a key or a token", () => {
  it("leaves out a result, then hands the agent's turns the host named to the caller, and keeps the plain values", async () => {
    const service = new TestDataService(
      host([
        { path: "/pins/assistant#2.1", ok: false, code: PATTERN },
        { path: "/aiTurns/assistant", ok: false, code: PATTERN, turns: [0] },
      ]),
    );
    await service.open({ kind: "local", draftId: "d-1" });
    const handed: { agent: string; turns: unknown; pins: string[] }[] = [];
    const outcome = await service.keepFromRun(
      fromRun(),
      POINTERS,
      () => true,
      (data, agent, turns) => {
        handed.push({ agent, turns, pins: Object.keys(data.pins ?? {}) });
        return { ...data, aiTurns: {} };
      },
    );
    expect(outcome).toMatchObject({
      ok: true,
      refused: [
        { pointer: "/pins/assistant#2.1", code: PATTERN },
        { pointer: "/aiTurns/assistant", code: PATTERN, turns: [0] },
      ],
    });
    // The result went first: dropping a turn renumbers the calls' pins.
    expect(handed).toEqual([
      {
        agent: "assistant",
        turns: [0],
        pins: ["check", "assistant", "assistant#1.1"],
      },
    ]);
    expect(service.data().aiTurns).toEqual({});
    expect(Object.keys(service.data().pins ?? {})).toEqual([
      "check",
      "assistant",
      "assistant#1.1",
    ]);
    expect(JSON.stringify(service.data())).not.toContain("Bearer");
  });

  it("removes an agent's turns the check refuses for any other reason", async () => {
    const service = new TestDataService(
      host([
        {
          path: "/aiTurns/assistant",
          ok: false,
          code: "WV-SCHEMA-CLASSIFICATION",
        },
      ]),
    );
    await service.open({ kind: "local", draftId: "d-1" });
    await service.keepFromRun(fromRun(), POINTERS);
    expect(service.data().aiTurns ?? {}).toEqual({});
  });

  it("says why it isn't kept, and keeps the turns the host named", async () => {
    const verdicts = await checkEntries(
      host([
        { path: "/aiTurns/assistant", ok: false, code: PATTERN, turns: [1] },
      ]).api,
      fromRun(),
      ["/aiTurns/assistant", "/pins/check"],
      { source: "{}", definitions: [], schemaOf: () => undefined },
    );
    expect(verdicts.get("/aiTurns/assistant")).toEqual({
      ok: false,
      code: PATTERN,
      message: CHECK_WORDS[PATTERN],
      turns: [1],
    });
    expect(CHECK_WORDS[PATTERN]).toBe(
      "This value holds text that looks like a key or a token, so test data can't keep it.",
    );
  });

  it("keeps nothing from a run unchecked when the host can't answer, and a typed value as before", async () => {
    const typed: StudioTestData = {
      ...fromRun(),
      input: { value: { total: 1 }, source: "manual" },
    };
    const verdicts = await checkEntries(
      host("down").api,
      typed,
      ["/input", "/pins/check", "/aiTurns/assistant"],
      {
        source: "{}",
        definitions: [],
        schemaOf: () => ({ type: "object" }) as never,
      },
    );
    expect(verdicts.get("/input")).toEqual({ ok: true });
    // Only the host knows the patterns: unchecked, it is unresolved.
    for (const pointer of ["/pins/check", "/aiTurns/assistant"])
      expect(verdicts.get(pointer)).toMatchObject({
        ok: false,
        code: "WV-STUDIO-TESTDATA-UNRESOLVED",
      });
  });
});

describe("what a copy from a run left out, after its toast", () => {
  const NOTES = [
    {
      agent: "assistant",
      turn: null,
      text: "Messages from earlier conversations aren't copied.",
    },
  ];
  it("stays with the draft's test data until it is dismissed", async () => {
    const service = new TestDataService(host([]));
    await service.open({ kind: "local", draftId: "d-1" });
    expect(service.copyNotes()).toEqual({});
    service.keepCopyNotes("9b1c4e2a-3f4a-4b5c-8d6e-7f8a9b0c1d2e", NOTES);
    expect(service.copyNotes()).toEqual({
      assistant: {
        runId: "9b1c4e2a-3f4a-4b5c-8d6e-7f8a9b0c1d2e",
        notes: NOTES,
      },
    });
    service.dismissCopyNotes();
    expect(service.copyNotes()).toEqual({});
  });

  it("is dismissed agent by agent", async () => {
    const service = new TestDataService(host([]));
    await service.open({ kind: "local", draftId: "d-1" });
    const triage = { agent: "triage", turn: 2, text: "Left out." };
    service.keepCopyNotes("run-1", [...NOTES, triage]);
    service.dismissCopyNotes(["assistant"]);
    expect(service.copyNotes()).toEqual({
      triage: { runId: "run-1", notes: [triage] },
    });
  });

  it("goes when another draft opens, and when a copy with nothing left out replaces it", async () => {
    const service = new TestDataService(host([]));
    await service.open({ kind: "local", draftId: "d-1" });
    service.keepCopyNotes("run-1", NOTES);
    service.keepCopyNotes("run-2", []);
    expect(service.copyNotes()).toEqual({});
    service.keepCopyNotes("run-1", NOTES);
    await service.open({ kind: "local", draftId: "d-2" });
    expect(service.copyNotes()).toEqual({});
  });
});

describe("what a copy from a run left out, on sign-out", () => {
  it("goes when the account signs out", async () => {
    const service = new TestDataService(host([]));
    await service.open({ kind: "local", draftId: "d-1" });
    service.keepCopyNotes("run-1", [
      { agent: "assistant", turn: null, text: "Left out." },
    ]);
    service.forget();
    expect(service.copyNotes()).toEqual({});
  });
});

describe("what a copy from a run left out, on another Undo", () => {
  it("stays when an Undo of anything else puts the test data back", async () => {
    const service = new TestDataService(host([]));
    await service.open({ kind: "local", draftId: "d-1" });
    service.keepCopyNotes("run-1", [
      { agent: "assistant", turn: null, text: "Left out." },
    ]);
    const changed = await service.change(
      { ...emptyTestData(ISO), input: { value: { a: 1 }, source: "manual" } },
      [],
    );
    if (!changed.ok) throw new Error(changed.message);
    expect(service.restore(changed.previous, service.version())).toBe(true);
    expect(service.copyNotes()["assistant"]?.runId).toBe("run-1");
  });
});
