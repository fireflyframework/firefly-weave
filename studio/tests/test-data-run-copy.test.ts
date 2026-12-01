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
// This computer's copy of test data keeps no entry that came from a run or a
// test call: a platform draft's live in memory until the platform has them
// and come back from it, and a local draft's agent entries last the session.
import { describe, expect, it, vi } from "vitest";
import type { StoreBackend } from "../src/app/editor/state/browser-store";
import type {
  PinEntry,
  StudioDocument,
  StudioTestData,
} from "../src/app/editor/state/test-data";
import {
  TestDataService,
  type TestDataHost,
  type TestDataPlace,
} from "../src/app/editor/state/test-data-service";

const NOW = new Date("2026-10-20T10:00:00Z");
const ISO = NOW.toISOString();
const SCOPE = {
  profileName: "Acme",
  subject: "user-1",
  tenantId: "7b0c1c43-3f5a-4cde-9f0e-3c2d5a6b7c8d",
  projectId: "9b1c2d3e-4f50-4a61-8b72-c3d4e5f60718",
};
const PLATFORM: TestDataPlace = {
  kind: "connected",
  scope: SCOPE,
  draftId: "d-1",
};
const LOCAL: TestDataPlace = { kind: "local", draftId: "d-1" };
const RUN = {
  runId: "9d8c7b6a-1111-4222-8333-444455556666",
  runEnvironmentId: "3f2a9c1e-1111-4222-8333-444455556666",
};
const pin = (output: unknown, source: PinEntry["source"]): PinEntry => ({
  output: output as PinEntry["output"],
  source,
  pinnedAt: ISO,
  configHash: "fnv1a64:0000000000000001",
  contractHash: "fnv1a64:0000000000000002",
  upstreamHash: "fnv1a64:0000000000000003",
});
/** Every place an entry from a run can sit, each value marked RUN-…. */
const FROM_RUNS: StudioTestData = {
  schemaVersion: 1,
  kind: "weave.studio/testData",
  updatedAt: ISO,
  input: { value: { id: "RUN-INPUT" }, source: "run", ...RUN },
  pins: {
    lookup: { ...pin({ v: "RUN-ACTION-PIN" }, "run"), ...RUN },
    ask: { ...pin({ v: "RUN-AI-TASK-PIN" }, "test-call"), ...RUN },
    support: { ...pin({ v: "RUN-AGENT-PIN" }, "run"), ...RUN },
    "support#1.1": { ...pin({ v: "RUN-CALL-PIN" }, "run"), ...RUN },
    edited: { ...pin({ v: "RUN-EDITED-PIN" }, "manual"), ...RUN },
    typed: pin({ v: "TYPED-PIN" }, "manual"),
  },
  signals: { wait: { payload: { v: "RUN-SIGNAL" }, source: "run", ...RUN } },
  humans: {
    approve: {
      decision: "yes",
      data: { v: "RUN-HUMAN" },
      source: "test-call",
      ...RUN,
    },
  },
  aiTurns: {
    support: {
      turns: [{ final: { v: "RUN-TURNS" } }],
      source: "run",
      ...RUN,
    },
  },
  errors: { lookup: { code: "RUN-FAILURE", source: "run", ...RUN } },
  workflows: {
    "notify@1.0.0": {
      mocks: {
        send: { output: { v: "RUN-CALLEE-MOCK" }, source: "run", ...RUN },
      },
    },
  },
};

function host(
  agents: readonly string[] = [],
  calleeIsAgent?: TestDataHost["calleeIsAgent"],
) {
  const values = new Map<string, string>();
  const backend: StoreBackend = {
    keys: async (prefix) =>
      [...values.keys()].filter((key) => key.startsWith(prefix)),
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => (values.set(key, value), true),
    remove: async (key) => values.delete(key),
  };
  const value: TestDataHost = {
    api: {
      request: async <T>() => ({ entries: [] }) as T,
    },
    backend,
    now: () => NOW,
    inputs: () => ({
      source: "{}",
      definitions: [],
      schemaOf: () => ({ type: "object" }) as never,
    }),
    isAgent: (stepId) => agents.includes(stepId),
    ...(calleeIsAgent ? { calleeIsAgent } : {}),
  };
  /** Everything kept on this computer, as one text. */
  const stored = () => [...values.values()].join("\n");
  return { value, values, stored };
}
const platformDocument = (document: object): StudioDocument =>
  ({
    draft_id: "d-1",
    kind: "test-data",
    revision: 3,
    draft_revision: 2,
    document,
    contains_run_data: true,
    source_environment_ids: [RUN.runEnvironmentId],
    updated_at: ISO,
    updated_by: "someone",
  }) as StudioDocument;
const markers = (text: string) => text.match(/RUN-[A-Z-]+/g) ?? [];

describe("this computer's copy of a platform draft's test data", () => {
  it("leaves out every entry from a run or a test call, which stays in memory and goes to the platform", async () => {
    const { value, stored } = host();
    const service = new TestDataService(value);
    await service.open(PLATFORM);
    expect((await service.change(FROM_RUNS, [])).ok).toBe(true);
    await service.flush();
    expect(markers(stored())).toEqual([]);
    expect(stored()).toContain("TYPED-PIN");
    expect(service.data()).toEqual(FROM_RUNS);
    expect(service.toPlatform().document).toEqual(FROM_RUNS);
  });

  it("removes them from a copy an earlier Studio kept, when the draft opens", async () => {
    const { value, values, stored } = host();
    const key = await new TestDataService(value).keyOf(PLATFORM);
    values.set(key!, JSON.stringify(FROM_RUNS));
    const service = new TestDataService(value);
    await service.open(PLATFORM);
    expect(markers(JSON.stringify(service.data()))).toEqual([]);
    expect(service.data().pins?.["typed"]?.output).toEqual({ v: "TYPED-PIN" });
    await service.flush();
    expect(markers(stored())).toEqual([]);
    expect(stored()).toContain("TYPED-PIN");
  });

  it("saves nothing to the platform until the platform's copy is back, so none of them is removed by omission", async () => {
    const { value } = host();
    const service = new TestDataService(value);
    await service.open(PLATFORM);
    expect(service.platformSaveAllowed()).toBe(false);
    service.syncFrom(platformDocument(FROM_RUNS));
    expect(service.platformSaveAllowed()).toBe(true);
    expect(service.data()).toEqual(FROM_RUNS);
    // A draft the platform holds no test data for yet.
    await service.open(PLATFORM);
    expect(service.platformSaveAllowed()).toBe(false);
    service.syncFrom(null);
    expect(service.platformSaveAllowed()).toBe(true);
  });

  it("saves nothing over a platform copy Studio couldn't read, so its run entries stay", async () => {
    const { value } = host();
    const service = new TestDataService(value);
    await service.open(PLATFORM);
    service.syncFrom(platformDocument({ kind: "not test data" }));
    expect(service.notice()).toBe(
      "Studio couldn't read the test data kept for this workflow, so it starts empty.",
    );
    expect(service.platformSaveAllowed()).toBe(false);
  });

  it("keeps one the platform can't keep yet for this session only", async () => {
    const { value, stored } = host();
    const service = new TestDataService(value);
    await service.open(PLATFORM);
    service.syncFrom(null);
    await service.change(FROM_RUNS, []);
    service.markLocalOnly(["/pins/lookup", "/pins/typed"]);
    expect([...service.localOnly()].sort()).toEqual([
      "/pins/lookup",
      "/pins/typed",
    ]);
    await service.flush();
    expect(markers(stored())).toEqual([]);
    expect(stored()).not.toContain('"/pins/lookup"');
    expect(stored()).toContain('"/pins/typed"');
    // Opened again: the platform never had it, and this computer didn't keep it.
    const reopened = new TestDataService(value);
    await reopened.open(PLATFORM);
    reopened.syncFrom(platformDocument({ ...FROM_RUNS, pins: {} }));
    expect(reopened.data().pins).toEqual({ typed: FROM_RUNS.pins!["typed"] });
  });
});

describe("this computer's copy of a local draft's test data", () => {
  it("leaves out an agent's entries from a run, and keeps other steps' as before", async () => {
    const { value, stored } = host(["support"], () => false);
    const service = new TestDataService(value);
    await service.open(LOCAL);
    await service.change(FROM_RUNS, []);
    await service.flush();
    expect(markers(stored()).sort()).toEqual([
      "RUN-ACTION-PIN",
      "RUN-AI-TASK-PIN",
      "RUN-CALLEE-MOCK",
      "RUN-EDITED-PIN",
      "RUN-FAILURE",
      "RUN-HUMAN",
      "RUN-INPUT",
      "RUN-SIGNAL",
    ]);
    expect(service.data()).toEqual(FROM_RUNS);
    // An earlier Studio's copy loses them when the draft opens.
    const reopened = new TestDataService(value);
    const key = await reopened.keyOf(LOCAL);
    value.backend.set(key!, JSON.stringify(FROM_RUNS));
    await reopened.open(LOCAL);
    expect(markers(JSON.stringify(reopened.data()))).not.toContain(
      "RUN-AGENT-PIN",
    );
    await reopened.flush();
    expect(markers(stored())).not.toContain("RUN-TURNS");
  });

  /** Test output from runs for steps inside three called workflows, and one typed by hand. */
  const CALLED: StudioTestData = {
    schemaVersion: 1,
    kind: "weave.studio/testData",
    updatedAt: ISO,
    workflows: {
      "assist@1.0.0": {
        mocks: {
          helper: { output: { v: "RUN-CALLED-AGENT" }, source: "run", ...RUN },
          "helper[1]": {
            output: { v: "RUN-CALLED-AGENT-ITEM" },
            source: "run",
            ...RUN,
          },
          lookup: { output: { v: "RUN-CALLED-ACTION" }, source: "run", ...RUN },
          typed: { output: { v: "TYPED-CALLED" }, source: "manual" },
        },
      },
      "unread@2.0.0": {
        mocks: {
          step: { output: { v: "RUN-CALLED-UNKNOWN" }, source: "run", ...RUN },
        },
      },
    },
  };
  /** `assist@1.0.0` is known, and its `helper` is an AI agent; Studio can't read `unread@2.0.0`. */
  const known = (reference: string, stepId: string) =>
    reference === "assist@1.0.0" ? stepId === "helper" : undefined;

  it("leaves out a called workflow's agent's test output from a run, and one of a workflow Studio can't read", async () => {
    const { value, stored } = host([], known);
    const service = new TestDataService(value);
    await service.open(LOCAL);
    await service.change(CALLED, []);
    await service.flush();
    expect(markers(stored())).toEqual(["RUN-CALLED-ACTION"]);
    expect(stored()).toContain("TYPED-CALLED");
    // In memory for this session, and said to last only that long.
    expect(service.data()).toEqual(CALLED);
    expect(service.sessionOnly("/workflows/assist@1.0.0/mocks/helper")).toBe(
      "local",
    );
    expect(service.sessionOnly("/workflows/assist@1.0.0/mocks/helper[1]")).toBe(
      "local",
    );
    expect(service.sessionOnly("/workflows/unread@2.0.0/mocks/step")).toBe(
      "local",
    );
    expect(
      service.sessionOnly("/workflows/assist@1.0.0/mocks/lookup"),
    ).toBeNull();
    expect(service.sessionOnlyWork()).toBe(true);
    // An earlier Studio's copy loses them when the draft opens.
    const reopened = new TestDataService(value);
    const key = await reopened.keyOf(LOCAL);
    await value.backend.set(key!, JSON.stringify(CALLED));
    await reopened.open(LOCAL);
    await reopened.flush();
    expect(markers(stored())).toEqual(["RUN-CALLED-ACTION"]);
  });

  it("keeps a called workflow's test output from a run off this computer when the shell can't say what its steps are", async () => {
    const { value, stored } = host();
    const service = new TestDataService(value);
    await service.open(LOCAL);
    await service.change(CALLED, []);
    await service.flush();
    expect(markers(stored())).toEqual([]);
    expect(stored()).toContain("TYPED-CALLED");
  });

  /** Test output kept from a run for a step of the published `billing@2.0.0`, which is no agent. */
  const BILLED: StudioTestData = {
    schemaVersion: 1,
    kind: "weave.studio/testData",
    updatedAt: ISO,
    workflows: {
      "billing@2.0.0": {
        mocks: {
          charge: { output: { v: "RUN-BILLED" }, source: "run", ...RUN },
        },
      },
    },
  };
  /**
   * A shell that can tell what `billing@2.0.0`'s steps are only once it has
   * read the project's published workflows, which `publish()` answers.
   */
  function publishedLater() {
    let read = false;
    let publish: () => void = () => {};
    const answer = new Promise<void>((done) => (publish = done)).then(() => {
      read = true;
    });
    const made = host([], (reference) =>
      read && reference === "billing@2.0.0" ? false : undefined,
    );
    made.value.calleesRead = () => answer;
    return { ...made, publish };
  }

  it("waits for the published workflows before it decides what an opened copy keeps", async () => {
    const { value, stored, publish } = publishedLater();
    const service = new TestDataService(value);
    const key = await service.keyOf(LOCAL);
    await value.backend.set(key!, JSON.stringify(BILLED));
    // The answer comes after everything else opening does.
    setTimeout(publish, 20);
    await service.open(LOCAL);
    await service.flush();
    expect(service.data()).toEqual(BILLED);
    expect(service.sessionOnly("/workflows/billing@2.0.0/mocks/charge")).toBe(
      null,
    );
    expect(markers(stored())).toEqual(["RUN-BILLED"]);
  });

  it("keeps in memory what it can't tell yet after 3 seconds, and writes it once it can", async () => {
    const { value, stored, publish } = publishedLater();
    const service = new TestDataService(value);
    const key = await service.keyOf(LOCAL);
    await value.backend.set(key!, JSON.stringify(BILLED));
    vi.useFakeTimers();
    let opened = false;
    try {
      const opening = service.open(LOCAL).then(() => (opened = true));
      await vi.advanceTimersByTimeAsync(2_900);
      expect(opened).toBe(false);
      await vi.advanceTimersByTimeAsync(100);
      await opening;
    } finally {
      vi.useRealTimers();
    }
    await service.flush();
    // Not on this computer while Studio can't tell, but not lost: it lasts
    // the session, and closing Studio says so.
    expect(service.data()).toEqual(BILLED);
    expect(service.sessionOnly("/workflows/billing@2.0.0/mocks/charge")).toBe(
      "local",
    );
    expect(service.sessionOnlyWork()).toBe(true);
    expect(markers(stored())).toEqual([]);
    publish();
    await vi.waitFor(() => expect(markers(stored())).toEqual(["RUN-BILLED"]));
    expect(service.sessionOnlyWork()).toBe(false);
  });
});

describe("entries that last this session only", () => {
  it("names a platform draft's run entry the platform couldn't check, and only that one", async () => {
    const { value } = host();
    const service = new TestDataService(value);
    await service.open(PLATFORM);
    service.syncFrom(null);
    await service.change(FROM_RUNS, []);
    expect(service.sessionOnly("/pins/lookup")).toBeNull();
    expect(service.sessionOnlyWork()).toBe(false);
    service.markLocalOnly(["/pins/lookup", "/pins/typed", "/input"]);
    expect(service.sessionOnly("/pins/lookup")).toBe("unchecked");
    expect(service.sessionOnly("/input")).toBe("unchecked");
    // Typed by hand: kept on this computer until the platform can check it.
    expect(service.sessionOnly("/pins/typed")).toBeNull();
    expect(service.sessionOnly("/pins/ask")).toBeNull();
    expect(service.sessionOnlyWork()).toBe(true);
    expect(service.sessionOnlyRunData()).toBe(true);
    service.releaseLocalOnly();
    expect(service.sessionOnlyWork()).toBe(false);
  });

  it("names a local draft's agent entries from a run, and no other step's", async () => {
    const { value } = host(["support"]);
    const service = new TestDataService(value);
    await service.open(LOCAL);
    expect(service.sessionOnlyWork()).toBe(false);
    await service.change(FROM_RUNS, []);
    expect(service.sessionOnly("/aiTurns/support")).toBe("local");
    expect(service.sessionOnly("/pins/support")).toBe("local");
    expect(service.sessionOnly("/pins/support#1.1")).toBe("local");
    expect(service.sessionOnly("/pins/lookup")).toBeNull();
    expect(service.sessionOnly("/input")).toBeNull();
    expect(service.sessionOnlyWork()).toBe(true);
  });
});

describe("a read of the platform's test data that failed", () => {
  it("says so for anything but a 403, and counts changes made since as unsaved", async () => {
    const { value } = host();
    const service = new TestDataService(value);
    await service.open(PLATFORM);
    service.refuseRead(503);
    expect(service.readFailed()).toBe(true);
    expect(service.platformSaveAllowed()).toBe(false);
    expect(service.sessionOnlyWork()).toBe(false);
    expect(service.changedAfterFailedRead()).toBe(false);
    await service.change(
      { ...FROM_RUNS, pins: { typed: FROM_RUNS.pins!["typed"] } },
      [],
    );
    expect(service.sessionOnlyWork()).toBe(true);
    expect(service.changedAfterFailedRead()).toBe(true);
    // Changes only: no run data lasts this session only.
    expect(service.sessionOnlyRunData()).toBe(false);
    // Read again, and read: saving starts, and nothing is session-only.
    service.syncFrom(null);
    expect(service.readFailed()).toBe(false);
    expect(service.changedAfterFailedRead()).toBe(false);
    expect(service.platformSaveAllowed()).toBe(true);
    expect(service.sessionOnlyWork()).toBe(false);
  });

  it("keeps counting changes made since when Try again fails again", async () => {
    const { value } = host();
    const service = new TestDataService(value);
    await service.open(PLATFORM);
    service.refuseRead(503);
    await service.change(
      { ...FROM_RUNS, pins: { typed: FROM_RUNS.pins!["typed"] } },
      [],
    );
    service.refuseRead(0);
    expect(service.readFailed()).toBe(true);
    expect(service.changedAfterFailedRead()).toBe(true);
    expect(service.sessionOnlyWork()).toBe(true);
  });

  it("shows one notice when Try again reads a copy Studio can't read", async () => {
    const { value } = host();
    const service = new TestDataService(value);
    await service.open(PLATFORM);
    service.refuseRead(503);
    service.syncFrom(platformDocument({ kind: "not test data" }));
    expect(service.readFailed()).toBe(false);
    expect(service.notice()).toBe(
      "Studio couldn't read the test data kept for this workflow, so it starts empty.",
    );
    expect(service.platformSaveAllowed()).toBe(false);
  });

  it("keeps the 403's own notice apart", async () => {
    const { value } = host();
    const service = new TestDataService(value);
    await service.open(PLATFORM);
    service.refuseRead(403);
    expect(service.readFailed()).toBe(false);
    expect(service.notice()).toBe(
      "This workflow's test data includes data from runs you can't read, so Studio didn't load it.",
    );
  });
});
