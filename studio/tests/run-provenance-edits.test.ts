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
// Editing test data that Debug in editor copied from a run (a pin, a
// signal, a person's answer) keeps the run's source, run and environment,
// so the platform's run.read gate still applies to the edited value.
import "@angular/compiler";
import { signal } from "@angular/core";
import { beforeAll, describe, expect, it } from "vitest";
import { loadKindRegistrations } from "../src/app/editor/ndv/kinds";
import {
  StepDetailsController,
  type ControllerHost,
} from "../src/app/editor/ndv/step-details-controller";
import {
  MADE_FROM_RUN,
  TestDataService,
} from "../src/app/editor/state/test-data-service";
import type { LastResults } from "../src/app/editor/state/last-results";
import { withPin, emptyTestData } from "../src/app/editor/state/test-data-ops";
import type { StoreBackend } from "../src/app/editor/state/browser-store";
import { StructuredCanvasAdapter } from "../src/app/model";

beforeAll(() => loadKindRegistrations());

const CONTRACT = {
  apiVersion: "weave/v1alpha1",
  kind: "Action",
  metadata: { name: "crm.lookup", version: "1.0.0" },
  spec: {
    outputSchema: {
      type: "object",
      properties: { customerId: { type: "string" } },
    },
  },
};

/** Two lookups, a signal and a person's task, with test data in memory that the host accepts whole. */
function setup() {
  const model = new StructuredCanvasAdapter();
  for (const id of ["lookup", "later"])
    model.insert("action", "root", undefined, {
      id,
      uses: "crm.lookup@1.0.0",
      with: { literal: {} },
    });
  model.clearHistory();
  const values = new Map<string, string>();
  const backend: StoreBackend = {
    keys: async () => [...values.keys()],
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => (values.set(key, value), true),
    remove: async (key) => values.delete(key),
  };
  const escape = (key: string) => key.replace(/~/g, "~0").replace(/\//g, "~1");
  const api = {
    request: async <T>(path: string, _method?: string, body?: unknown) => {
      if (path !== "/studio/local/testdata/check") return { features: [] } as T;
      const data = (body as { testData: Record<string, object | undefined> })
        .testData;
      const entries = [
        ...(data["input"] ? [{ path: "/input", ok: true }] : []),
        ...["pins", "signals", "humans"].flatMap((section) =>
          Object.keys(data[section] ?? {}).map((key) => ({
            path: `/${section}/${escape(key)}`,
            ok: true,
          })),
        ),
      ];
      return { entries } as T;
    },
  };
  const testData = new TestDataService({
    api,
    backend,
    now: () => new Date("2026-10-20T10:00:00Z"),
    inputs: () => ({
      source: "{}",
      definitions: [],
      schemaOf: () => ({}) as never,
    }),
  });
  const host: { -readonly [K in keyof ControllerHost]: ControllerHost[K] } = {
    model,
    perform: (edit) => edit(),
    notify: () => undefined,
    undo: () => model.undo(),
    undoIfUnchanged: async () => "undone" as const,
    catalogContracts: new Map([["crm.lookup@1.0.0", CONTRACT]]),
    decisionContracts: new Map(),
    actionVersions: [],
    label: (kind) => kind,
    editingLocked: false,
    profile: null,
    api: api as never,
    diagnostics: null,
    diagnosticsDefinition: null,
    cacheDecisionContract: () => undefined,
    can: () => true,
    testData,
  };
  const controller = new StepDetailsController(host, () => 1000);
  return { model, host, controller, testData };
}

describe("edits of test data copied from a run", () => {
  const AT = "2026-10-20T10:00:00Z";
  const FROM_RUN = {
    source: "run",
    runId: "1c0d7f8a-4d66-4e7c-8b62-5a2c1d3e8f12",
    runEnvironmentId: "4a1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
  } as const;
  function copied() {
    const made = setup();
    made.model.insert("signal", "root", undefined, {
      id: "paid",
      name: "order-paid",
      timeoutSeconds: 600,
      payloadSchema: { type: "object" },
    });
    made.model.insert("humanTask", "root", undefined, {
      id: "approve",
      assignment: "reviewers",
      title: { literal: "Approve" },
      context: { literal: {} },
      formSchema: { type: "object", properties: {} },
      decisions: ["approve", "reject"],
    });
    return made;
  }
  async function seed(testData: TestDataService) {
    const pin = {
      output: { customerId: "c-1" },
      pinnedAt: AT,
      configHash: "fnv1a64:0000000000000001" as const,
      contractHash: "fnv1a64:0000000000000002" as const,
      upstreamHash: "fnv1a64:0000000000000003" as const,
      ...FROM_RUN,
    };
    await testData.change(
      {
        ...withPin(emptyTestData(AT), "lookup", pin, AT),
        input: { value: { message: "from the run" }, ...FROM_RUN },
        errors: { later: { code: "TIMEOUT", attempts: 1, ...FROM_RUN } },
        signals: { paid: { payload: { paid: true }, ...FROM_RUN } },
        humans: {
          approve: { decision: "approve", data: { note: "ok" }, ...FROM_RUN },
        },
      },
      [
        "/input",
        "/pins/lookup",
        "/signals/paid",
        "/humans/approve",
        "/errors/later",
      ],
    );
  }

  it("an edited pin stays the run's, so reading it still needs run.read there", async () => {
    const { controller, testData } = copied();
    await seed(testData);
    expect(
      await controller.pin("lookup", { customerId: "c-2" }, "manual"),
    ).toBeNull();
    expect(testData.data().pins?.["lookup"]).toMatchObject({
      output: { customerId: "c-2" },
      ...FROM_RUN,
    });
    // Where nothing came from a run, a typed value stays the builder's.
    expect(
      await controller.pin("later", { customerId: "c-3" }, "manual"),
    ).toBeNull();
    expect(testData.data().pins?.["later"]?.source).toBe("manual");
    expect(testData.data().pins?.["later"]).not.toHaveProperty("runId");
  });

  it("an edited signal and an edited person's answer stay the run's", async () => {
    const { controller, testData } = copied();
    await seed(testData);
    expect(
      await controller
        .ndvContext("paid")
        .sample.setScript({ payload: { paid: false } }),
    ).toEqual({ ok: true });
    expect(
      await controller
        .ndvContext("approve")
        .sample.setScript({ decision: "reject", data: { note: "no" } }),
    ).toEqual({ ok: true });
    expect(testData.data().signals?.["paid"]).toEqual({
      payload: { paid: false },
      ...FROM_RUN,
    });
    expect(testData.data().humans?.["approve"]).toEqual({
      decision: "reject",
      data: { note: "no" },
      ...FROM_RUN,
    });
  });

  it("an edited run input stays the run's", async () => {
    const { controller, testData } = copied();
    await seed(testData);
    expect(await controller.setTestEvent({ message: "edited" })).toBeNull();
    expect(testData.data().input).toEqual({
      value: { message: "edited" },
      ...FROM_RUN,
    });
  });

  it("an edited simulated failure from a run stays the run's", async () => {
    const { controller, testData } = copied();
    await seed(testData);
    expect(
      await controller.setFailure("later", { code: "REFUSED", attempts: 2 }),
    ).toEqual({ ok: true });
    expect(testData.data().errors?.["later"]).toEqual({
      code: "REFUSED",
      attempts: 2,
      ...FROM_RUN,
    });
  });
});

describe("edits of an output Execute made from a run's data", () => {
  const AT = "2026-10-20T10:00:00Z";
  /** The last execution's result for `later`; `fromRun` when that execution carried a run's data. */
  const executed = (fromRun: boolean): LastResults => ({
    schemaVersion: 1,
    at: AT,
    status: "completed",
    steps: {
      later: {
        status: "completed",
        execution: "fnv1a64:00000000000000aa",
        output: { customerId: "c-9" },
        ...(fromRun ? { fromRun: true as const } : {}),
      },
    },
  });
  function withResults(fromRun: boolean) {
    const made = setup();
    const results = signal<LastResults | null>(executed(fromRun));
    made.host.execution = { results } as never;
    return { ...made, results };
  }

  it("is refused, and nothing is pinned, when the output came from an execution that carried a run's data", async () => {
    const { controller, testData, results } = withResults(true);
    // Edit output reads where the output came from when it opens.
    const opened = controller.shownRun("later");
    expect(
      await controller.pinByHand("later", { customerId: "c-10" }, opened),
    ).toBe(MADE_FROM_RUN);
    expect(
      await controller
        .ndvContext("later")
        .sample.setPin({ customerId: "c-11" }),
    ).toEqual({ ok: false, message: MADE_FROM_RUN });
    expect(testData.data().pins).toBeUndefined();
    // An execution without run data meanwhile doesn't make the edit the builder's.
    results.set(executed(false));
    expect(
      await controller.pinByHand("later", { customerId: "c-12" }, opened),
    ).toBe(MADE_FROM_RUN);
    expect(testData.data().pins).toBeUndefined();
    // Edit output opened again on that output pins what is typed, as the builder's.
    expect(
      await controller.pinByHand(
        "later",
        { customerId: "c-13" },
        controller.shownRun("later"),
      ),
    ).toBeNull();
    expect(testData.data().pins?.["later"]).toMatchObject({
      output: { customerId: "c-13" },
      source: "manual",
    });
    expect(testData.data().pins?.["later"]).not.toHaveProperty("runId");
  });

  it("refuses an edit through the step's data port of the output it showed, after an execution without run data", async () => {
    const { controller, testData, results } = withResults(true);
    const sample = controller.ndvContext("later").sample;
    expect(sample.output()).toMatchObject({ value: { customerId: "c-9" } });
    // An execution without run data finishes while the edit is open.
    results.set(executed(false));
    expect(await sample.setPin({ customerId: "c-10" })).toEqual({
      ok: false,
      message: MADE_FROM_RUN,
    });
    expect(testData.data().pins).toBeUndefined();
  });

  it("pins an edit of an output Execute made without a run's data as the builder's", async () => {
    const { controller, testData } = withResults(false);
    expect(controller.shownRun("later")).toBeNull();
    expect(
      await controller
        .ndvContext("later")
        .sample.setPin({ customerId: "c-10" }),
    ).toEqual({ ok: true });
    expect(testData.data().pins?.["later"]?.source).toBe("manual");
  });
});
