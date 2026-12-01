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
// A test event typed while an earlier one is still being checked waits its
// turn. When the account signs out meanwhile, the waiting one belongs to the
// person who typed it: it never lands in the next person's test data.
import "@angular/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import { loadKindRegistrations } from "../src/app/editor/ndv/kinds";
import {
  StepDetailsController,
  type ControllerHost,
} from "../src/app/editor/ndv/step-details-controller";
import { TestDataService } from "../src/app/editor/state/test-data-service";
import { StructuredCanvasAdapter } from "../src/app/model";

beforeAll(() => loadKindRegistrations());

/** A real platform event: Studio puts sample IDs in place of its IDs. */
const EVENT = {
  version: "weave/platform-event-v1",
  event_id: "a3d0c1b2-1111-4222-8333-000000000001",
  type: "transaction.in_doubt",
};

/** Step details over the shell's test data, whose first check answers when `release` is called. */
function setup() {
  const model = new StructuredCanvasAdapter();
  model.insert("wait", "root", undefined, { id: "pause" });
  model.clearHistory();
  const accepted = { entries: [{ path: "/input", ok: true }] };
  let held: (() => void) | null = null;
  let checks = 0;
  const testData = new TestDataService({
    api: {
      request: async <T>() => {
        if (++checks > 1) return accepted as T;
        await new Promise<void>((answer) => (held = answer));
        return accepted as T;
      },
    },
    backend: {
      keys: async () => [],
      get: async () => null,
      set: async () => true,
      remove: async () => true,
    },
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
    catalogContracts: new Map(),
    decisionContracts: new Map(),
    actionVersions: [],
    label: (kind) => kind,
    editingLocked: false,
    profile: null,
    api: { request: async () => ({ features: [] }) } as never,
    diagnostics: null,
    diagnosticsDefinition: null,
    cacheDecisionContract: () => undefined,
    can: () => true,
    testData,
  };
  const controller = new StepDetailsController(host, () => 1000);
  /** Types a first test event and waits until its check is out: the next one typed waits its turn. */
  const checking = async (value: object) => {
    const first = controller.setTestEvent(value);
    await expect.poll(() => checks).toBe(1);
    // Wrapped: an async function would wait for the write itself.
    return { first };
  };
  const release = () => held!();
  return { controller, testData, checking, release };
}

describe("a test event waiting its turn", () => {
  it("is dropped, with its real IDs, when the account signs out before its turn", async () => {
    const { controller, testData, checking, release } = setup();
    const { first } = await checking({ label: "typed first" });
    const waiting = controller.setTestEvent(EVENT);
    // The account signs out while the first is being checked.
    testData.forget();
    release();
    expect(await first).toBe("The test data changed meanwhile. Try again.");
    expect(await waiting).toBe("The test data changed meanwhile. Try again.");
    expect(testData.data().input).toBeUndefined();
    expect(testData.sampleIds.size).toBe(0);
    // Try again, in the test data open now, keeps it.
    expect(await controller.setTestEvent({ label: "typed again" })).toBeNull();
    expect(testData.data().input?.value).toEqual({ label: "typed again" });
  });

  it("lands when nothing changed while it waited", async () => {
    const { controller, testData, checking, release } = setup();
    const { first } = await checking({ label: "typed first" });
    const waiting = controller.setTestEvent(EVENT);
    release();
    expect(await first).toBeNull();
    expect(await waiting).toBeNull();
    expect(testData.sampleIds.size).toBe(1);
    expect(testData.data().input?.value).toMatchObject({
      type: "transaction.in_doubt",
    });
    expect(
      (testData.data().input?.value as { event_id: string }).event_id,
    ).not.toBe(EVENT.event_id);
  });
});
