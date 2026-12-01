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
// Step details templates read the test data while Angular draws them, where
// writing a signal throws NG0600: those reads must change no state.
import "@angular/compiler";
import { computed, signal } from "@angular/core";
import { describe, expect, it } from "vitest";
import {
  StepDetailsController,
  type ControllerHost,
} from "../src/app/editor/ndv/step-details-controller";
import type { StoreBackend } from "../src/app/editor/state/browser-store";
import { TestDataService } from "../src/app/editor/state/test-data-service";
import { StructuredCanvasAdapter } from "../src/app/model";

function setup() {
  const model = new StructuredCanvasAdapter();
  const values = new Map<string, string>();
  const backend: StoreBackend = {
    keys: async () => [...values.keys()],
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => (values.set(key, value), true),
    remove: async (key) => values.delete(key),
  };
  // The check accepts the test input as it is.
  const api = {
    request: async <T>() =>
      ({ entries: [{ path: "/input", ok: true }], features: [] }) as T,
  };
  const testData = new TestDataService({
    api,
    backend,
    now: () => new Date("2026-11-30T10:00:00Z"),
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
    api: api as never,
    diagnostics: null,
    diagnosticsDefinition: null,
    cacheDecisionContract: () => undefined,
    can: () => true,
    testData,
    stepDataScope: "0:person",
  };
  return { host, controller: new StepDetailsController(host, () => 1000) };
}

describe("step details read test data while a template draws", () => {
  it("still shows the test input after the account goes, and opens nothing", async () => {
    const { host, controller } = setup();
    expect(await controller.setTestEvent({ amount: 1 })).toBeNull();
    // The shell's opening first forgets the last execution, as App.openTestData
    // does once the account it opened for has gone.
    const lastRun = signal<string | null>("run-1");
    let openedFor = host.stepDataScope;
    Object.assign(host, {
      openTestData: () => {
        if (host.stepDataScope === openedFor) return false;
        openedFor = host.stepDataScope;
        lastRun.set(null);
        return true;
      },
    });
    // A template's read runs in a reactive context, like this computed.
    const drawn = () => computed(() => controller.testEvent())();
    expect(drawn()).toEqual({ amount: 1 });
    // The Studio session ends while step details show: the account is forgotten.
    host.stepDataScope = "1:";
    expect(drawn()).toEqual({ amount: 1 });
  });
});
