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
// The open workflow's test data follows the account: the shell opens the
// account's own when it changes, and never shows another account's.
import "@angular/compiler";
import { signal } from "@angular/core";
import { afterAll, describe, expect, it, vi } from "vitest";
vi.hoisted(() =>
  vi.stubGlobal("document", {
    addEventListener: vi.fn(),
    // The formula editor reads this when step details load.
    documentElement: { style: {} },
  }),
);
import { App } from "../src/app/app";
import { StudioApi } from "../src/app/api";
import { StructuredCanvasAdapter } from "../src/app/model";
import { StepDetailsController } from "../src/app/editor/ndv/step-details-controller";
import type { StoreBackend } from "../src/app/editor/state/browser-store";
import { TestDataService } from "../src/app/editor/state/test-data-service";
import {
  emptyTestData,
  withInput,
} from "../src/app/editor/state/test-data-ops";
afterAll(() => vi.unstubAllGlobals());

const AT = "2026-11-30T10:00:00Z";
const DRAFT = "draft-1";
const PROFILE = {
  name: "Acme",
  baseUrl: "https://weave.example",
  tenantId: "3f2a9c1e-1111-4222-8333-444455556666",
  projectId: "9d8c7b6a-1111-4222-8333-444455556666",
  environmentId: "dev",
};
const person = (principal: string) => ({
  principal_id: principal,
  kind: "human",
  grants: [],
  workspaces: [],
  truncated: false,
});

/** A shell with a platform draft open in the designer, signed in as `principal`. */
async function fixture(principal = "ann") {
  const values = new Map<string, string>();
  const backend: StoreBackend = {
    keys: async () => [...values.keys()],
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => (values.set(key, value), true),
    remove: async (key) => values.delete(key),
  };
  const api = new StudioApi();
  api.session.profile = { ...PROFILE };
  // The platform keeps no test data for the draft, and checks every entry.
  api.request = (async (path: string) => {
    if (path.endsWith("/testdata/check"))
      return { entries: [{ path: "/input", ok: true }] };
    throw Object.assign(new Error("Not found"), { status: 404 });
  }) as StudioApi["request"];
  const service = new TestDataService({
    api,
    backend,
    now: () => new Date(AT),
    inputs: () => ({
      source: "{}",
      definitions: [],
      schemaOf: () => ({}) as never,
    }),
  });
  /** What `principal` kept for the draft on this computer. */
  const keep = async (principal: string, value: unknown) => {
    const key = await service.keyOf({
      kind: "connected",
      scope: {
        profileName: PROFILE.name,
        subject: principal,
        tenantId: PROFILE.tenantId,
        projectId: PROFILE.projectId,
      },
      draftId: DRAFT,
    });
    values.set(
      key!,
      JSON.stringify(
        withInput(emptyTestData(AT), value as never, "manual", AT),
      ),
    );
  };
  const app = Object.create(App.prototype) as App;
  app.api = api;
  app.model = new StructuredCanvasAdapter();
  app.identity = person(principal);
  Object.assign(app, {
    view: "designer",
    draftId: DRAFT,
    testData: service,
    execution: null,
    executionPlace: null,
    testDataKey: "",
    testDataAccount: null,
    testDataOpening: Promise.resolve(),
    testDataBefore: signal(null),
    testDataTicket: 0,
    runSession: signal(null),
    playback: signal(null),
    executeRefusal: signal(null),
    foreignPins: new Set(),
    foreignVersion: 0,
    platformDocs: { draftId: "", testData: null, canvas: null },
    draftCanvasPending: null,
    recoveryPending: null,
    platformBusy: "",
    platformNotice: null,
    stepDataGeneration: 0,
    platformGeneration: 0,
    importGeneration: 0,
    listSequence: 0,
    adminGeneration: 0,
    catalogGeneration: 0,
    contractGeneration: 0,
    contractRevision: 0,
    knownRuns: new Map(),
    workflowVersions: new Map(),
    workflowVersionsChanged: signal(0),
    aiTests: new Map(),
    aiSetupGeneration: 0,
    contractCache: new Map(),
    cdr: { markForCheck() {} },
    // Asked whether to keep what was set meanwhile, the person keeps it.
    dialogs: { confirm: async () => true, choose: async () => "confirm" },
    connection: {
      logout: async () => ({ session: { ...api.session } }),
    },
    draftCanvases: { forgetPlatform: async () => undefined },
    loginWatcher: { stop() {} },
    notify() {},
    refresh: async () => undefined,
    closeRecord() {},
    catalogAfterIdentity() {},
    renewedStatus() {},
    refreshConnectionStatus: async () => undefined,
    paired: true,
    sessionLost: false,
    identityFailure: null,
    connectionStatus: null,
    stepDataPrincipal: "",
    // What navigating into the designer touches besides the test data.
    router: { navigateByUrl: async () => true },
    requireTestData: async () => service,
    releaseWizard() {},
    scheduleFit() {},
    stepDetails: {},
    records: [],
    // No run is open in the Runs tab.
    runView: signal(null),
  });
  return { app, service, keep };
}
/** Waits for the test data the shell is opening. */
const opened = (app: App) =>
  (app as unknown as { testDataOpening: Promise<unknown> }).testDataOpening;
/** Sets the test input in the test data open now; null once it is kept. */
async function enter(service: TestDataService, value: unknown) {
  const outcome = await service.change(
    withInput(service.data(), value as never, "manual", AT),
    ["/input"],
  );
  return outcome.ok ? null : outcome.message;
}
/** Ann's sign-in expired with the workflow open: what she sets now is kept in memory. */
async function expiredWithEntry(principal: "ann" = "ann") {
  const made = await fixture(principal);
  made.app.openTestData();
  await opened(made.app);
  made.app.wizardAccountProblem("expired");
  await opened(made.app);
  expect(await enter(made.service, { name: "typed while expired" })).toBeNull();
  return made;
}

describe("the open workflow's test data follows the account", () => {
  it("signing out, then in again as the same account, brings its test data back", async () => {
    const { app, service, keep } = await fixture("ann");
    await keep("ann", { name: "Ada" });
    app.openTestData();
    await opened(app);
    expect(service.data().input?.value).toEqual({ name: "Ada" });
    await app.signOutPlatform(PROFILE.name);
    expect(service.data().input).toBeUndefined();
    app.wizardVerified({
      session: { ...app.api.session },
      identity: person("ann"),
    } as never);
    await opened(app);
    expect(service.data().input?.value).toEqual({ name: "Ada" });
  });
  it("an account whose sign-in expires stops showing its test data", async () => {
    const { app, service, keep } = await fixture("ann");
    await keep("ann", { name: "Ada" });
    app.openTestData();
    await opened(app);
    app.wizardAccountProblem("expired");
    await opened(app);
    expect(service.data().input).toBeUndefined();
  });
  it("another platform shows none of the account's test data", async () => {
    const { app, service, keep } = await fixture("ann");
    await keep("ann", { name: "Ada" });
    app.openTestData();
    await opened(app);
    app.applyConnection({
      session: { ...app.api.session, profile: { ...PROFILE, name: "Globex" } },
    } as never);
    await opened(app);
    expect(service.data().input).toBeUndefined();
  });
  it("an account known while the designer was away opens its test data on the way back", async () => {
    const { app, service, keep } = await fixture("ann");
    await keep("ann", { name: "Ada" });
    // Opened before the account was known: in memory.
    app.identity = null;
    app.openTestData();
    await opened(app);
    Object.assign(app, { view: "connect" });
    app.wizardVerified({
      session: { ...app.api.session },
      identity: person("ann"),
    } as never);
    await app.navigate("designer");
    await opened(app);
    expect(service.data().input?.value).toEqual({ name: "Ada" });
  });
  it("while another account's test data opens, step details show none of the previous one's", async () => {
    const { app, keep } = await fixture("ann");
    await keep("ann", { name: "Ada" });
    await keep("bob", { name: "Bo" });
    app.openTestData();
    await opened(app);
    const details = new StepDetailsController(app);
    expect(details.testEvent()).toEqual({ name: "Ada" });
    app.wizardVerified({
      session: { ...app.api.session },
      identity: person("bob"),
    } as never);
    expect(details.testEvent()).toBeUndefined();
    await opened(app);
    expect(details.testEvent()).toEqual({ name: "Bo" });
  });
});

describe("what was set while no account could own it", () => {
  // The shell starts with no account known (null); a shell built without
  // that field (undefined) means the same.
  it.each([
    ["none known", null],
    ["never set", undefined],
  ])(
    "set before any account was known (%s), it goes into the copy of the first account to sign in",
    async (_, known) => {
      const { app, service } = await fixture("bob");
      app.identity = null;
      Object.assign(app, { testDataAccount: known });
      app.openTestData();
      await opened(app);
      expect(
        await enter(service, { name: "typed before signing in" }),
      ).toBeNull();
      app.wizardVerified({
        session: { ...app.api.session },
        identity: person("bob"),
      } as never);
      await opened(app);
      expect(service.data().input?.value).toEqual({
        name: "typed before signing in",
      });
    },
  );
  it("set while ann's sign-in expired, it stays out of bob's copy", async () => {
    const { app, service, keep } = await expiredWithEntry();
    await keep("bob", { name: "Bo" });
    app.wizardVerified({
      session: { ...app.api.session },
      identity: person("bob"),
    } as never);
    await opened(app);
    expect(service.data().input?.value).toEqual({ name: "Bo" });
  });
  it("set while ann's sign-in expired, it stays out of another workspace's copy", async () => {
    const { app, service } = await expiredWithEntry();
    // Ann signs in again in the wizard and picks another project.
    Object.assign(app, { view: "connect" });
    app.wizardVerified({
      session: { ...app.api.session },
      identity: person("ann"),
    } as never);
    app.wizardWorkspace({
      session: {
        ...app.api.session,
        profile: {
          ...PROFILE,
          projectId: "11111111-1111-4222-8333-444455556666",
        },
      },
      identity: person("ann"),
    } as never);
    await app.navigate("designer");
    await opened(app);
    expect(service.data().input).toBeUndefined();
  });
  it("set while ann's sign-in expired, it goes into her copy when she signs in again", async () => {
    const { app, service } = await expiredWithEntry();
    app.wizardVerified({
      session: { ...app.api.session },
      identity: person("ann"),
    } as never);
    await opened(app);
    expect(service.data().input?.value).toEqual({
      name: "typed while expired",
    });
  });
  it("set after ann signed out, it stays out of bob's copy", async () => {
    const { app, service, keep } = await fixture("ann");
    await keep("bob", { name: "Bo" });
    app.openTestData();
    await opened(app);
    await app.signOutPlatform(PROFILE.name);
    await opened(app);
    expect(await enter(service, { name: "typed while signed out" })).toBeNull();
    app.wizardVerified({
      session: { ...app.api.session },
      identity: person("bob"),
    } as never);
    await opened(app);
    expect(service.data().input?.value).toEqual({ name: "Bo" });
  });
});
