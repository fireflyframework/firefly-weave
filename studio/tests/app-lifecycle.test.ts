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
// The bar's chip and primary command follow the open workflow: once an edit
// of a published or active version is saved as a draft, the bar says it is
// a draft and offers Publish…, not the version it was before the edit.
import "@angular/compiler";
import { signal } from "@angular/core";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
vi.hoisted(() =>
  vi.stubGlobal("document", {
    addEventListener: vi.fn(),
    documentElement: { style: {} },
  }),
);
import { StudioApi } from "../src/app/api";
import { App } from "../src/app/app";
import { Autosave } from "../src/app/editor/state/autosave";
import { StructuredCanvasAdapter } from "../src/app/model";
afterAll(() => vi.unstubAllGlobals());
afterEach(() => vi.useRealTimers());

const PROFILE = {
  name: "Test platform",
  baseUrl: "https://weave.invalid",
  tenantId: "t",
  projectId: "p",
  environmentId: "development",
};
const ASK = {
  bindings: {
    connection_revision_ids: {},
    connector_release_ids: {},
    worker_release_ids: {},
    assignment_binding_ids: {},
  },
  replaces: undefined,
};

/** Studio connected, with a saved draft of notify-team 1.0.0 open and a platform that accepts every command. */
function connected() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
  const app = Object.create(App.prototype) as App;
  const model = new StructuredCanvasAdapter();
  model.insert("wait");
  model.selected = null;
  const api = new StudioApi();
  api.adopt({
    paired: true,
    csrfToken: "x",
    version: "1",
    mode: "connected",
    profile: PROFILE,
  } as Parameters<StudioApi["adopt"]>[0]);
  api.mutate = (async (path: string, _method: string, _body, revision) => {
    if (path.endsWith("/workflows"))
      return { id: "v-1", digest: "d", name: "notify-team", version: "1.0.0" };
    if (path.endsWith("/activations")) return { id: "a-1" };
    return { id: "A", revision: (revision ?? 0) + 1 };
  }) as StudioApi["mutate"];
  Object.assign(app, {
    api,
    model,
    sourceBuffer: model.source,
    cdr: { markForCheck() {} },
    tick: signal(0),
    touched: {},
    stepDetails: { isOpen: () => false },
    dirty: false,
    draftId: "A",
    draftRevision: 3,
    pendingMutation: null,
    busy: "",
    conflict: null,
    saveForced: false,
    published: null,
    activation: null,
    notify() {},
    ensureApplied: async () => true,
    keepDraftCanvas() {},
    keepRecovery() {},
    checkLater() {},
    forgetRecovery() {},
    flushDraftCanvas: async () => "platform",
    flushPlatformDocuments: async () => true,
  });
  const autosave = new Autosave((generation) =>
    (
      app as unknown as { autosaveDraft(g: number): Promise<boolean> }
    ).autosaveDraft(generation),
  );
  Object.assign(app, { autosave });
  const publish = () =>
    (app as unknown as { sendPublish(): Promise<void> }).sendPublish();
  return { app, model, publish };
}

describe("the bar after an edit of a published version is saved", () => {
  it.each([
    ["published", "Published 1.0.0", false],
    ["active", "Active in this environment", true],
  ])(
    "an edit autosaved after the version became %s says Saved and offers Publish…",
    async (_state, before, activate) => {
      const { app, model, publish } = connected();
      await publish();
      if (activate) {
        await app.activate();
        await app.confirmActivation(ASK);
      }
      expect(app.statusChip?.text).toBe(before);
      // An edit, then the autosave 2 s later.
      app.perform(() => model.insert("wait"));
      expect(app.primaryLabel).toBe("Save draft");
      await vi.advanceTimersByTimeAsync(2000);
      expect(app.dirty).toBe(false);
      expect(app.statusChip).toEqual({
        text: expect.stringMatching(/^Saved \d/),
        tone: "",
      });
      expect(app.primaryCommand).toBe("publish");
      expect(app.primaryLabel).toBe("Publish…");
    },
  );
});

describe("Activate and Start run follow the workflow, not the save", () => {
  it("stay open while the triggers kept after an activation wait for the autosave, and close on an edit", async () => {
    const { app, model, publish } = connected();
    Object.assign(app, {
      view: "designer",
      identity: {
        workspaces: [],
        grants: [
          { capabilities: ["release.activate", "run.start"], resources: [] },
        ],
      },
    });
    await publish();
    await app.activate();
    await app.confirmActivation(ASK);
    // The dialog keeps the trigger it created in the canvas, as after every
    // activation; the autosave sends it 2 s later.
    app.activationTriggers({
      intents: [
        {
          id: "trigger-5f6a7b8c",
          kind: "event",
          resources: { development: "t-1" },
        },
      ],
      attention: null,
      first: true,
    });
    expect(app.dirty).toBe(true);
    expect(app.blocker("activate")).toBe("");
    expect(app.blocker("run")).toBe("");
    // An edit of the workflow is no longer the version activated.
    app.perform(() => model.insert("wait"));
    expect(app.blocker("activate")).toBe(
      "Publish this version before activating it.",
    );
    expect(app.blocker("run")).toBe("Activate this version to start runs.");
  });
});
