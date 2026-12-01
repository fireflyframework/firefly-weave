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
// The browser's Back and Forward leave a workflow with step details open and
// come back to it with what was typed there.
import { test, expect } from "@playwright/test";
import { openNewWorkflow } from "./canvas-po";
import { StepDetailsPage } from "./step-details-po";

test.use({ viewport: { width: 1440, height: 900 } });

for (const direction of ["back", "forward"] as const) {
  test(`browser ${direction} leaves step details and comes back to what was typed`, async ({
    page,
  }) => {
    const canvas = await openNewWorkflow(page);
    const workflowUrl = page.url();
    if (direction === "forward") {
      await page.getByRole("button", { name: "Home", exact: true }).click();
      await expect(page).toHaveURL(/\/home$/);
      await page.goBack();
      await expect(page).toHaveURL(workflowUrl);
      await canvas.ready();
    }
    await canvas.addFirstStep("Stop with error");
    const details = new StepDetailsPage(page);
    const code = details
      .dialogFor("fail-1")
      .getByRole("textbox", { name: "Error code" });
    await code.fill("not valid!");
    await code.press("Tab");
    const typed = await code.inputValue();
    await page.evaluate((direction) => history[direction](), direction);
    await expect(page).toHaveURL(/\/home$/);
    await expect(page.locator(".editor-bar")).not.toBeVisible();
    await expect(details.dialog).toHaveCount(0);
    await page.evaluate(
      (direction) => history[direction === "back" ? "forward" : "back"](),
      direction,
    );
    await expect(page).toHaveURL(workflowUrl);
    await canvas.ready();
    await details.open("fail-1");
    await expect(
      details.dialogFor("fail-1").getByRole("textbox", { name: "Error code" }),
    ).toHaveValue(typed);
  });
}
