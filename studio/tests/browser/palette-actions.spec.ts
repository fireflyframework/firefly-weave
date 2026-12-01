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
// Add a step offers the API action builder among the actions: working on
// this computer, choosing it opens the builder. Published actions and the
// way to reach them are in add-step-apps.spec.ts.
import { test, expect } from "@playwright/test";
import { openNewWorkflow } from "./canvas-po";
import { AddStepPanel } from "./add-step-po";

for (const width of [1440, 390]) {
  test.describe(`Add a step's API actions at ${width}`, () => {
    test.use({ viewport: { width, height: 800 } });
    test("working locally, New API action says what it makes and opens the builder", async ({
      page,
    }) => {
      const canvas = await openNewWorkflow(page);
      await canvas.insertTarget("Add first step").click();
      const panel = new AddStepPanel(page);
      await expect(panel.search).toBeFocused();
      await panel.search.fill("New API action");
      const entry = panel.option("New API action");
      await expect(entry).toContainText(
        "Describe a request or import OpenAPI, to reuse it in other workflows",
      );
      await expect(entry).not.toHaveAttribute("aria-disabled", "true");
      await entry.click();
      await expect(panel.root).toHaveCount(0);
      await expect(
        page.getByRole("dialog", { name: "New API action" }),
      ).toBeVisible();
    });
  });
}
