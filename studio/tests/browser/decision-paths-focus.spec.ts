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
// A button that adds a field kept out of sight goes away as the field shows:
// focus moves into that field, never back to the page.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { drawn, insertStep, newWorkflow, offline } from "./support";

const details = (page: Page) =>
  page.getByRole("dialog", { name: "Step details: decision-1", exact: true });
const field = (page: Page, id: string) =>
  details(page)
    .locator(`.sd-tabpanel:not([hidden]) [data-param="${id}"]`)
    .first();

/** Focus is on a control for the value of `part`: not its label row or tools, not the page. */
const holdsFocus = (part: Locator) =>
  part.evaluate((element) => {
    const focused = document.activeElement;
    return (
      !!focused &&
      element.contains(focused) &&
      !focused.closest(".param-label-row, .param-tools")
    );
  });

/** Presses a key on `button` (focused first), then waits for what it drew. */
async function pressOn(page: Page, name: string, key: string) {
  const button = details(page).getByRole("button", { name, exact: true });
  await button.focus();
  await expect(button).toBeFocused();
  await page.keyboard.press(key);
  await drawn(page);
}

for (const size of [
  { tag: "1440x900", width: 1440, height: 900 },
  { tag: "600x500", width: 600, height: 500 },
])
  test.describe(`a new Decision at ${size.tag}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test.beforeEach(async ({ page }) => {
      await offline(page);
      await newWorkflow(page);
      await insertStep(page, "Decision");
      await expect(details(page)).toBeVisible();
      const parameters = details(page)
        .getByRole("tablist", { name: "Step details panes" })
        .getByRole("tab", { name: "Parameters" });
      if (await parameters.isVisible()) await parameters.click();
    });

    for (const key of ["Enter", " "])
      test(`moves focus into its first path when ${key === " " ? "Space" : key} adds it`, async ({
        page,
      }) => {
        await pressOn(page, "Paths", key);
        const path = field(page, "cases").getByRole("group", {
          name: "Path 1 of 1",
        });
        await expect(path).toBeVisible();
        await expect(
          details(page).getByRole("button", { name: "Paths", exact: true }),
        ).toHaveCount(0);
        // Focus lands on the new path's first condition, not on the page.
        const when = path.locator('[data-param="case.when"]').first();
        await expect.poll(() => holdsFocus(when)).toBe(true);
        await drawn(page);
        expect(await holdsFocus(when)).toBe(true);
      });

    test("moves focus into a path's result when Path result adds it", async ({
      page,
    }) => {
      await pressOn(page, "Paths", "Enter");
      await expect.poll(() => holdsFocus(field(page, "cases"))).toBe(true);
      await pressOn(page, "Path result", "Enter");
      const result = field(page, "case.output");
      await expect(result).toBeVisible();
      await expect.poll(() => holdsFocus(result)).toBe(true);
    });
  });
