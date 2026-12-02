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
// Call an action's Action field says why it has no published action to
// offer: the list still loading, a failed read with Try again, an account
// without catalog.read, or a project with none published.
import "@angular/compiler";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadKindRegistrations } from "../src/app/editor/ndv/kinds";
import type { ParamSpec } from "../src/app/editor/ndv/registry";
import { StepDetailsController } from "../src/app/editor/ndv/step-details-controller";
import type { StepDetailsHost } from "../src/app/editor/ndv/step-details-host";
import { StructuredCanvasAdapter } from "../src/app/model";

vi.hoisted(() =>
  vi.stubGlobal("document", {
    addEventListener: vi.fn(),
    // The formula editor reads this when step details load.
    documentElement: { style: {} },
  }),
);
afterAll(() => vi.unstubAllGlobals());
beforeAll(() => loadKindRegistrations());

type Catalog = {
  profile: unknown;
  identity: unknown;
  grants: string[];
  catalogState: "idle" | "loading" | "ready" | "error";
  catalogError: { message: string; code: string; status: number } | null;
  actionVersions: Record<string, unknown>[];
};
const ORDERS = { name: "orders.get", version: "1.0.0" };
const connectedReady: Catalog = {
  profile: { name: "local" },
  identity: { grants: [] },
  grants: ["catalog.read"],
  catalogState: "ready",
  catalogError: null,
  actionVersions: [ORDERS],
};
/** How the platform answers a list it can't give now (503 WV-UNAVAILABLE). */
const UNAVAILABLE = {
  message: "The platform is not available right now.",
  code: "WV-UNAVAILABLE",
  status: 503,
};

/** A new Call an action step, in step details of a Studio whose action catalog is `catalog`. */
function callAnAction(catalog: Catalog) {
  const model = new StructuredCanvasAdapter();
  model.insert("action", "root", undefined, { id: "call-action-1" });
  model.clearHistory();
  const reads: { append?: boolean; force?: boolean }[] = [];
  const host = {
    model,
    editingLocked: false,
    catalogContracts: new Map(),
    decisionContracts: new Map(),
    diagnostics: null,
    diagnosticsDefinition: null,
    label: (kind: string) => kind,
    notify: () => undefined,
    refreshView: () => undefined,
    perform: (edit: () => void) => edit(),
    api: { request: async () => ({ features: [] }) },
    ...catalog,
    can: (capability: string) =>
      !!catalog.identity && catalog.grants.includes(capability),
    // Reading again: the platform answers with the project's actions.
    loadActionCatalog: async (append?: boolean, force?: boolean) => {
      reads.push({ append, force });
      host.catalogState = "ready";
      host.catalogError = null;
      host.actionVersions = [ORDERS];
    },
  };
  const controller = new StepDetailsController(
    host as unknown as StepDetailsHost,
  );
  const action = controller
    .parameters("call-action-1")
    .fields.find((field) => field.id === "action") as ParamSpec;
  const state = () =>
    action.choicesState?.(controller.ndvContext("call-action-1")) ?? null;
  return { state, reads };
}

describe("the Action field's published actions", () => {
  it("says they are loading while the list is read", () => {
    const field = callAnAction({
      ...connectedReady,
      catalogState: "loading",
      actionVersions: [],
    });
    expect(field.state()).toMatchObject({
      kind: "hint",
      text: "Loading published actions…",
    });
  });

  it("says they are loading while the account's permissions are still checked", () => {
    const field = callAnAction({
      ...connectedReady,
      identity: null,
      catalogState: "idle",
      actionVersions: [],
    });
    expect(field.state()?.text).toBe("Loading published actions…");
  });

  it("says why a failed read failed, with its support code, and reads again on Try again", async () => {
    const field = callAnAction({
      ...connectedReady,
      catalogState: "error",
      catalogError: UNAVAILABLE,
      actionVersions: [],
    });
    const failed = field.state()!;
    expect(failed.kind).toBe("error");
    expect(failed.text).toBe(
      "Published actions could not be loaded. The platform is not available right now. Support code: WV-UNAVAILABLE",
    );
    expect(failed.fixLabel).toBe("Try again");
    failed.fix!();
    await Promise.resolve();
    expect(field.reads).toEqual([{ append: false, force: true }]);
    expect(field.state()).toBeNull();
  });

  it("leaves out the support code a failed read doesn't have", () => {
    const field = callAnAction({
      ...connectedReady,
      catalogState: "error",
      catalogError: { message: "Studio is offline.", code: "", status: 0 },
      actionVersions: [],
    });
    expect(field.state()?.text).toBe(
      "Published actions could not be loaded. Studio is offline.",
    );
  });

  for (const [why, catalog] of [
    ["without catalog.read", { ...connectedReady, grants: [] }],
    [
      "refused by the platform (403)",
      {
        ...connectedReady,
        catalogState: "error",
        catalogError: {
          message: "You can't read this.",
          code: "WV-FORBIDDEN",
          status: 403,
        },
        actionVersions: [],
      },
    ],
  ] as const)
    it(`says the account can't read them ${why}, and names the permission`, () => {
      const field = callAnAction(catalog as Catalog);
      const refused = field.state()!;
      expect(refused).toMatchObject({
        kind: "hint",
        text: "Your account cannot read the action catalog in this workspace. Ask an administrator for catalog access, or use By name.",
        detail: { text: "Needed permission: catalog.read", tone: "neutral" },
      });
      // Reading again can't succeed until someone gives the account access.
      expect(refused.fix).toBeUndefined();
    });

  it("says the project has none published yet", () => {
    const field = callAnAction({ ...connectedReady, actionVersions: [] });
    expect(field.state()).toMatchObject({
      kind: "hint",
      text: "This project has no published actions yet.",
    });
  });

  it("says nothing more once the list holds the project's actions", () => {
    expect(callAnAction(connectedReady).state()).toBeNull();
  });

  it("leaves the field's own words to a Studio that isn't connected", () => {
    const field = callAnAction({
      ...connectedReady,
      profile: null,
      catalogState: "idle",
      actionVersions: [],
    });
    expect(field.state()).toBeNull();
  });
});
