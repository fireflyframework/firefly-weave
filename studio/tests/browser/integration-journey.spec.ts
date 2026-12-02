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
// The "Call an action" journey: the Action field's catalog states, a later
// step reading the action's output, and the activation's connection bindings.
import { test, expect, Page } from "@playwright/test";
import {
  allCapabilities,
  command,
  connected,
  insertStep,
  newWorkflow,
} from "./support";
import { DesignerPage } from "./designer-po";
import { StepDetailsPage } from "./step-details-po";
import { Activations } from "./platform-activations";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

/** A workflow whose action step reads from a PostgreSQL slot. */
const lookupWorkflow = `apiVersion: weave/v1alpha1
kind: Workflow
metadata:
  name: untitled-workflow
  version: 1.0.0
spec:
  inputSchema:
    type: object
  outputSchema:
    type: object
  connections:
    weave-postgresql:
      connector: weave-postgresql@1.0.0
      required: true
  steps:
    - id: call-action-1
      kind: action
      uses: sql.lookup@1.0.0
      connection: weave-postgresql
      with:
        literal:
          parameters:
            customerId: customer-104
  output:
    literal: {}
`;
/** A workflow whose action, unknown to the catalog, needs a crm slot. */
const crmWorkflow = lookupWorkflow
  .replace(
    "weave-postgresql:\n      connector: weave-postgresql@1.0.0",
    "crm:\n      connector: crm@1.0.0",
  )
  .replace("uses: sql.lookup@1.0.0", "uses: custom.lookup@1.0.0")
  .replace("connection: weave-postgresql", "connection: crm");

/** Adds Call an action through Add a step; its step details open on it. */
async function callAnAction(page: Page) {
  await insertStep(page, "Call an action");
  const details = new StepDetailsPage(page);
  await expect(details.dialogFor("call-action-1")).toBeVisible();
  return details;
}
const actionField = (details: StepDetailsPage) =>
  details.dialog.getByRole("combobox", { name: "Action", exact: true });
/** Step details don't yet say why published actions are missing: each state reads "Nothing to choose from yet". */
const CATALOG_STATES_UNSAID =
  "The Action field doesn't yet say why it has nothing to choose from.";

test("catalog states: loading, then the published actions", async ({
  page,
}) => {
  test.fail(true, CATALOG_STATES_UNSAID);
  await connected(page, { catalogDelays: [800] });
  await newWorkflow(page);
  const details = await callAnAction(page);
  await expect(details.field("action")).toContainText(
    "Loading published actions",
  );
  await actionField(details).click();
  await expect(
    page.getByRole("listbox", { name: "Action options" }).getByRole("option"),
  ).toHaveText(["sql.lookup@1.0.0", "crm.lookup@2.0.0"]);
});

test("catalog states: empty catalog", async ({ page }) => {
  test.fail(true, CATALOG_STATES_UNSAID);
  await connected(page, { catalog: [] });
  await newWorkflow(page);
  const details = await callAnAction(page);
  await expect(details.field("action")).toContainText(
    "This project has no published actions yet.",
  );
});

test("catalog states: missing catalog permission", async ({ page }) => {
  test.fail(true, CATALOG_STATES_UNSAID);
  const recorder = await connected(page, {
    capabilities: allCapabilities.filter((c) => c !== "catalog.read"),
  });
  await newWorkflow(page);
  const details = await callAnAction(page);
  expect(recorder.catalogPages).toBe(0);
  await expect(details.field("action")).toContainText("catalog.read");
});

test("catalog states: a failed query explains and retries", async ({
  page,
}) => {
  test.fail(true, CATALOG_STATES_UNSAID);
  const recorder = await connected(page, {
    catalogStatus: 503,
    catalogFailures: 2,
  });
  await newWorkflow(page);
  const details = await callAnAction(page);
  const field = details.field("action");
  await expect(field).toContainText("could not be loaded");
  await expect(field).toContainText("Support code: WV-UNAVAILABLE");
  await expect(field).not.toContainText("{");
  await field.getByRole("button", { name: "Try again" }).click();
  await actionField(details).click();
  await expect(
    page.getByRole("listbox", { name: "Action options" }).getByRole("option"),
  ).toHaveText(["sql.lookup@1.0.0", "crm.lookup@2.0.0"]);
  expect(recorder.catalogPages).toBe(3);
});

test("a later step can read the action step's output", async ({ page }) => {
  await connected(page);
  await newWorkflow(page);
  await insertStep(page, "sql.lookup");
  const details = new StepDetailsPage(page);
  await details.close();
  await insertStep(page, "Transform");
  await expect(details.dialogFor("transform-1")).toBeVisible();
  const source = details.dialog.getByRole("combobox", {
    name: "Input source",
  });
  // The step right before comes first, then the workflow's input.
  await expect(source.getByRole("option")).toContainText([
    "call-action-1 · 1 step back",
    "Workflow input",
  ]);
});

test("activation binds each connection slot to an environment connection", async ({
  page,
}) => {
  await connected(page);
  const connections = {
    items: [
      // As bindable_connections.list answers: what this person may bind.
      {
        connection_id: "5d1f0c8e-9b7a-4c3e-8f2d-1a6b4c9e7d30",
        revision_id: "0f8fad5b-d9cb-469f-a165-70867728950e",
        name: "orders-db",
        connector: "weave-postgresql@1.0.0",
        label: "orders-db",
        enabled: true,
      },
      {
        connection_id: "6e2a1d9f-0c8b-4d4f-9a3e-2b7c5d0f8e41",
        revision_id: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
        name: "crm-prod",
        connector: "crm@1.0.0",
        label: "crm-prod",
        enabled: true,
      },
    ],
    next_cursor: null,
  };
  let connectionRequests = 0;
  await page.route(
    "**/environments/development/bindable-connections?*",
    (r) => {
      connectionRequests++;
      return connectionRequests === 1
        ? r.fulfill({ status: 500, json: { code: "WV-INTERNAL" } })
        : r.fulfill({ json: connections });
    },
  );
  await page.route("**/projects/project/workflows", (r) =>
    r.fulfill({
      status: 201,
      json: {
        id: "11111111-1111-4111-8111-111111111111",
        name: "untitled-workflow",
        version: "1.0.0",
        digest: "sha256:abc",
      },
    }),
  );
  let activation: any = null;
  const activations = new Activations();
  await page.route("**/environments/development/activations", (r) => {
    activation = r.request().postDataJSON();
    return r.fulfill(
      activations.create(r.request(), "untitled-workflow", "activation"),
    );
  });
  await newWorkflow(page);
  await new DesignerPage(page).setSource(lookupWorkflow);
  await command(page, "Publish…");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Publish version" })
    .click();
  await command(page, "Activate…");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(/Activate \S+ \d+\.\d+\.\d+/);
  await expect(dialog).toContainText("could not complete this request");
  await expect(dialog).toContainText("Support code: WV-INTERNAL");
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect(dialog).toContainText("chosen for you");
  await dialog.getByRole("button", { name: "Review", exact: true }).click();
  await expect(dialog).toContainText("orders-db");
  await dialog.getByRole("button", { name: "Activate version" }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => activation).not.toBeNull();
  expect(activation).toMatchObject({
    connection_revision_ids: {
      "weave-postgresql": "0f8fad5b-d9cb-469f-a165-70867728950e",
    },
    worker_release_ids: {},
    assignment_binding_ids: {},
    version_id: "11111111-1111-4111-8111-111111111111",
    artifact_digest: "sha256:abc",
  });
});

test("activation without connection permission accepts revision IDs", async ({
  page,
}) => {
  await connected(page, {
    capabilities: allCapabilities.filter(
      (capability) => capability !== "catalog.read",
    ),
  });
  await page.route("**/environments/development/bindable-connections?*", (r) =>
    r.fulfill({
      status: 403,
      json: { code: "WV-FORBIDDEN", message: "Access denied" },
    }),
  );
  await page.route("**/projects/project/workflows", (r) =>
    r.fulfill({
      status: 201,
      json: {
        id: "11111111-1111-4111-8111-111111111111",
        digest: "sha256:abc",
      },
    }),
  );
  await newWorkflow(page);
  await new DesignerPage(page).setSource(crmWorkflow);
  await command(page, "Publish…");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Publish version" })
    .click();
  await command(page, "Activate…");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("You can't bind connections in");
  await dialog.getByLabel(/^crm/).fill("not-a-uuid");
  await dialog.getByRole("button", { name: "Activate version" }).click();
  await expect(dialog).toContainText("must be a revision ID");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("activation keeps its dialog open while it runs and shows failures inline", async ({
  page,
}) => {
  await connected(page, {
    capabilities: allCapabilities.filter(
      (capability) => capability !== "catalog.read",
    ),
  });
  await page.route("**/environments/development/bindable-connections?*", (r) =>
    r.fulfill({
      status: 403,
      json: { code: "WV-FORBIDDEN", message: "Access denied" },
    }),
  );
  await page.route("**/projects/project/workflows", (r) =>
    r.fulfill({
      status: 201,
      json: {
        id: "11111111-1111-4111-8111-111111111111",
        digest: "sha256:abc",
      },
    }),
  );
  let calls = 0;
  let release = () => {};
  const activations = new Activations();
  await page.route("**/environments/development/activations", async (r) => {
    const call = ++calls;
    await new Promise<void>((resolve) => (release = resolve));
    return r.fulfill(
      call === 1
        ? {
            status: 409,
            json: { status: 409, code: "WV-CONNECTION", message: "x" },
          }
        : activations.create(r.request(), "untitled-workflow", "activation"),
    );
  });
  await newWorkflow(page);
  await new DesignerPage(page).setSource(crmWorkflow);
  await command(page, "Publish…");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Publish version" })
    .click();
  await command(page, "Activate…");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(/^crm/).fill("7c9e6679-7425-40de-944b-e07fc1f90ae7");
  const submit = dialog.getByRole("button", { name: "Activate version" });
  await submit.click();
  // The request runs with the dialog open; nothing can close it meanwhile.
  await expect(dialog.getByRole("status")).toContainText("Activating…");
  await expect(submit).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
  // Focus stays in the dialog instead of falling back to the page behind it.
  await expect(dialog).toBeFocused();
  await dialog.getByLabel(/^crm/).focus();
  await page.keyboard.press("Escape");
  const close = dialog.getByRole("button", { name: "Close dialog" });
  await expect(close).toBeDisabled();
  // It only looks off, so a person can still press it.
  await close.click({ force: true });
  await expect(dialog).toBeVisible();
  await expect.poll(() => calls).toBe(1);
  release();
  // A failure stays in the dialog, in plain language with its support code.
  const problem = dialog.locator(".activation-problem");
  await expect(problem).toContainText(
    "The connection bindings do not match what this workflow needs.",
  );
  await expect(problem).toContainText("Support code: WV-CONNECTION");
  await expect(page.locator(".error-banner")).toHaveCount(0);
  // The failure takes focus, so it is read out and Tab stays in the dialog.
  await expect(problem).toBeFocused();
  await page.keyboard.press("Tab");
  expect(
    await dialog.evaluate((panel) => panel.contains(document.activeElement)),
  ).toBe(true);
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(problem).toHaveCount(0);
  await expect.poll(() => calls).toBe(2);
  await expect(dialog).toBeVisible();
  release();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".error-banner")).toHaveCount(0);
});
