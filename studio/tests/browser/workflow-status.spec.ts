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
// The editor bar's status: readable at every width, and "Unsaved" only once
// something was edited.
import { test, expect } from "@playwright/test";
import { CanvasPage, openNewWorkflow, openWorkflow } from "./canvas-po";
import { StepDetailsPage } from "./step-details-po";

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 600, height: 500 },
])
  test(`the local status stays readable at ${viewport.width}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const canvas = await openNewWorkflow(page);
    await canvas.addFirstStep("Wait for time");
    await canvas.closeInspector();
    const status = page.locator(".status-chip");
    await expect(status).toContainText("Saved");
    expect(
      await status.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await expect(
      page
        .getByRole("list", { name: "Workflow progress" })
        .locator('[aria-current="step"]'),
    ).toHaveText("Draft");
  });

test("an opened workflow isn't marked unsaved until it's edited", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.install();
  const canvas: CanvasPage = await openWorkflow(page);
  const identity = page.locator(".editor-identity");
  // Nothing was edited: no change waits to be kept, neither now nor once
  // the 800 ms autosave delay has passed.
  expect(await identity.textContent()).not.toContain("Unsaved");
  await page.clock.runFor(1000);
  await expect(identity).not.toContainText("Unsaved");
  // The same with a step's details open.
  const details = new StepDetailsPage(page);
  await canvas.tileBody("approval").dblclick();
  await expect(details.dialogFor("approval")).toBeVisible();
  const title = details.dialog.getByRole("textbox", {
    name: "Title",
    exact: true,
  });
  await expect(title).toHaveValue("Approve vendor payment");
  expect(await identity.textContent()).not.toContain("Unsaved");
  await page.clock.runFor(1000);
  await expect(identity).not.toContainText("Unsaved");
  // An edit is kept on this computer and says so once the autosave ran.
  await title.fill("Approve the vendor payment");
  await title.press("Tab");
  await page.clock.runFor(1200);
  await expect(identity.locator(".status-chip")).toContainText(
    /^Saved \d{2}:\d{2}$/,
  );
});
