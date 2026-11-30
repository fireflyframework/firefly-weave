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
// A toast over the canvas while the canvas under it moves: Validate's
// problems grow the diagnostics strip, and another view takes the canvas
// away and brings it back. The toast keeps clear of the view tools, its Undo
// and dismiss take one click, and nothing of it stays in the canvas's way.
import { expect, test, type Page } from "@playwright/test";
import { CanvasPage } from "./canvas-po";
import { stopLocalAuthoring } from "./local-authoring";
import { openStepFixture } from "./step-details-po";
import { box } from "./step-geometry";
import { command, showView } from "./support";

// Desktop with a fine pointer, a tablet and phones: the sizes where these
// flows move the view tools under the toast (at 600x500 and 640x360 they
// don't, or not in every flow).
const sizes = [
  { tag: "1440x900", width: 1440, height: 900, touch: false },
  { tag: "1280x720", width: 1280, height: 720, touch: false },
  { tag: "768x1024", width: 768, height: 1024, touch: true },
  { tag: "360x640", width: 360, height: 640, touch: true },
  { tag: "360x740", width: 360, height: 740, touch: true },
];

/**
 * How far the toast's bottom edge stays above the canvas's view tools: the
 * toolbar, or below 768 px the one menu that stands in for it.
 */
async function clearance(page: Page): Promise<number> {
  const toast = await box(page.locator(".toast-region .toast"));
  const tools = await box(
    page
      .locator(".canvas-v2-tools:visible, .canvas-v2-tools-menu:visible")
      .first(),
  );
  return tools.y - toast.bottom;
}

/**
 * Validate finds one problem: the diagnostics strip grows to list it, which
 * moves the canvas and its view tools up under Validate's toast.
 */
async function validateWithProblem(page: Page) {
  await page.route("**/studio/local/validate", (route) =>
    route.fulfill({
      json: {
        validationOk: false,
        errorCount: 1,
        diagnostics: [
          {
            code: "WV-SCHEMA-REQUIRED",
            severity: "error",
            stage: "schema",
            path: "/spec/steps/0/with",
            message: "Customer ID is required.",
          },
        ],
        partial: true,
      },
    }),
  );
  await command(page, "Validate");
}

test.afterAll(() => stopLocalAuthoring());

for (const size of sizes)
  test.describe(`a toast over the canvas at ${size.tag}`, () => {
    test.use({
      viewport: { width: size.width, height: size.height },
      hasTouch: size.touch,
    });

    test("stays 16 px above the view tools as they move", async ({ page }) => {
      await openStepFixture(page);
      await validateWithProblem(page);
      const toast = page.locator(".toast-region .toast");
      await expect(
        toast.getByRole("button", { name: "Dismiss notification" }),
      ).toBeVisible();
      await expect
        .poll(() => clearance(page), { timeout: 2000 })
        .toBeGreaterThanOrEqual(16 - 0.5);
      // Source has no canvas; back in the designer its tools come back
      // under the toast.
      await showView(page, "Source");
      await showView(page, "Designer");
      await new CanvasPage(page).ready();
      await expect
        .poll(() => clearance(page), { timeout: 2000 })
        .toBeGreaterThanOrEqual(16 - 0.5);
    });

    test("its Undo takes one click after the view under it changes", async ({
      page,
    }) => {
      await openStepFixture(page);
      const canvas = new CanvasPage(page);
      await canvas.tileBody("summarize").focus();
      await page.keyboard.press("Delete");
      const deleted = page.locator(".toast-region .toast", {
        hasText: "Deleted summarize",
      });
      await expect(deleted).toBeVisible();
      await expect(canvas.tile("summarize")).toHaveCount(0);
      await showView(page, "Source");
      await showView(page, "Designer");
      await canvas.ready();
      await deleted.getByRole("button", { name: "Undo" }).click();
      await expect(canvas.tile("summarize")).toHaveCount(1);
      await expect(page.locator(".toast-region .toast")).toContainText(
        "Restored summarize.",
      );
    });

    test("its dismiss takes one click after the view tools moved, and the canvas takes the next", async ({
      page,
    }) => {
      const details = await openStepFixture(page);
      await validateWithProblem(page);
      const dismiss = page
        .locator(".toast-region .toast")
        .getByRole("button", { name: "Dismiss notification" });
      await expect(dismiss).toBeVisible();
      const text = await page.locator(".toast-region .toast-text").innerText();
      await dismiss.click();
      await expect(
        page.locator(".toast-region .toast", { hasText: text }),
      ).toHaveCount(0);
      // Nothing of the toast is left in the way of a double-click on a step.
      await details.open("score");
    });
  });
