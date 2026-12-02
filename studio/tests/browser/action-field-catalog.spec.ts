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
// offer, and each state has a way on: the list once it loads, Try again after
// a failed read, By name without catalog access.
import { expect, test, type Page } from "@playwright/test";
import { allCapabilities, connected, insertStep, newWorkflow } from "./support";
import { StepDetailsPage } from "./step-details-po";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

/** Adds Call an action through Add a step; its step details open on it. */
async function callAnAction(page: Page) {
  await insertStep(page, "Call an action");
  const details = new StepDetailsPage(page);
  await expect(details.dialogFor("call-action-1")).toBeVisible();
  return details;
}
const actionList = (details: StepDetailsPage) =>
  details.dialog.getByRole("combobox", { name: "Action", exact: true });
const options = (page: Page) =>
  page.getByRole("listbox", { name: "Action options" }).getByRole("option");

test("says the list is loading, then offers the published actions", async ({
  page,
}) => {
  await connected(page, { catalogDelays: [1500] });
  await newWorkflow(page);
  const details = await callAnAction(page);
  const field = details.field("action");
  await expect(field).toContainText("Loading published actions…");
  await expect(field).not.toContainText("Loading published actions…");
  await expect(field).not.toContainText("Nothing to choose from yet");
  await actionList(details).click();
  await expect(options(page)).toHaveText([
    "sql.lookup@1.0.0",
    "crm.lookup@2.0.0",
  ]);
});

test("says the project has no published actions yet", async ({ page }) => {
  await connected(page, { catalog: [] });
  await newWorkflow(page);
  const details = await callAnAction(page);
  const field = details.field("action");
  await expect(field).toContainText(
    "This project has no published actions yet.",
  );
  await expect(field).not.toContainText("Nothing to choose from yet");
  await actionList(details).click();
  await expect(
    page
      .locator(".choice-list-note")
      .filter({ hasText: "This project has no published actions yet." }),
  ).toBeVisible();
});

test("names the permission an account without catalog access needs, and By name still takes a version", async ({
  page,
}) => {
  const recorder = await connected(page, {
    capabilities: allCapabilities.filter((c) => c !== "catalog.read"),
  });
  await newWorkflow(page);
  const details = await callAnAction(page);
  const field = details.field("action");
  await expect(field).toContainText(
    "Your account cannot read the action catalog in this workspace.",
  );
  await expect(field).toContainText("Needed permission: catalog.read");
  await expect(field.getByRole("button", { name: "Try again" })).toHaveCount(0);
  expect(recorder.catalogPages).toBe(0);
  // The way on: the action's version, typed by name.
  await field.getByRole("radio", { name: "By name" }).click();
  const name = field.getByRole("textbox", { name: "Action", exact: true });
  await name.fill("sql.lookup@1.0.0");
  await name.press("Tab");
  await expect(name).toHaveValue("sql.lookup@1.0.0");
  await expect(field).not.toContainText("cannot read the action catalog");
});

test("explains a failed read with its support code, and Try again lists the actions", async ({
  page,
}) => {
  const recorder = await connected(page);
  // The catalog fails until this test says otherwise: Studio reads it again
  // whenever a step needs it after a failure, so a count of failed reads
  // would run out on a slower machine before the field says so.
  const catalog = { failing: true };
  await page.route(/\/projects\/[^/]+\/actions\?/, (route) =>
    catalog.failing
      ? route.fulfill({
          status: 503,
          json: { code: "WV-UNAVAILABLE", message: "Catalog unavailable" },
        })
      : route.fallback(),
  );
  await newWorkflow(page);
  const details = await callAnAction(page);
  const field = details.field("action");
  await expect(field).toContainText("Published actions could not be loaded.");
  await expect(field).toContainText(
    "Published actions could not be loaded. Catalog unavailable. Support code: WV-UNAVAILABLE",
  );
  // The support code stays on one line, and the read failed, not the field.
  await expect(field.locator(".param-line code")).toHaveText("WV-UNAVAILABLE");
  expect(
    await field
      .locator(".param-line code")
      .evaluate((code) => getComputedStyle(code).whiteSpace),
  ).toBe("nowrap");
  await expect(actionList(details)).not.toHaveAttribute("aria-invalid", "true");
  await expect(field).not.toContainText("{");
  await expect(field.getByRole("alert")).toBeVisible();
  const read = recorder.catalogPages;
  catalog.failing = false;
  await field.getByRole("button", { name: "Try again" }).click();
  await expect(field).not.toContainText("could not be loaded");
  expect(recorder.catalogPages).toBeGreaterThan(read);
  await actionList(details).click();
  await expect(options(page)).toHaveText([
    "sql.lookup@1.0.0",
    "crm.lookup@2.0.0",
  ]);
});
