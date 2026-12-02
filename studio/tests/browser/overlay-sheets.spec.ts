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
// Side panels that cover the page are modal side sheets: focus moves in when
// they open, Tab stays inside, Escape or a click beside them closes them and
// returns focus to the control that opened them, and what they cover is
// inert. Where a panel sits beside the content it stays non-modal. Covers a
// list's detail panel; step details and Add a step have their own specs.
import { test, expect, Locator, Page } from "@playwright/test";
import { connected, runSummaries } from "./support";

interface Size {
  tag: string;
  width: number;
  height: number;
  scale?: number;
  /** Whether a run's detail covers the list here. */
  covers: boolean;
}
const sizes: Size[] = [
  { tag: "360x740", width: 360, height: 740, covers: true },
  { tag: "600x500", width: 600, height: 500, covers: true },
  // A 1280x720 window at 200% browser zoom.
  { tag: "1280x720-zoom200", width: 640, height: 360, scale: 2, covers: true },
  { tag: "1440x900", width: 1440, height: 900, covers: false },
];

/** What has focus: inside the element, or a description of where it is. */
const focusInside = (sheet: Locator) =>
  sheet.evaluate((element) => element.contains(document.activeElement));
/** Presses Tab (or Shift+Tab) and records whether focus stayed inside. */
async function tabStaysInside(page: Page, sheet: Locator, presses: number) {
  const outside: string[] = [];
  for (const key of ["Tab", "Shift+Tab"])
    for (let i = 0; i < presses; i++) {
      await page.keyboard.press(key);
      if (!(await focusInside(sheet)))
        outside.push(
          await page.evaluate(
            () =>
              `${document.activeElement?.tagName}.${document.activeElement?.className}`,
          ),
        );
    }
  return outside;
}
/** The elements outside the sheet that are not inert and can take focus. */
const reachableOutside = (sheet: Locator) =>
  sheet.evaluate((element) =>
    [
      ...document.querySelectorAll<HTMLElement>(
        "button, a[href], input, select, textarea, [tabindex]",
      ),
    ]
      .filter(
        (e) =>
          !element.contains(e) &&
          !e.closest("[inert]") &&
          e.tabIndex >= 0 &&
          e.getClientRects().length > 0 &&
          // Live regions and dialogs stay usable on purpose.
          !e.closest('[role="status"], [role="alert"], weave-modal'),
      )
      .map(
        (e) =>
          e.getAttribute("aria-label") || e.textContent?.trim() || e.tagName,
      ),
  );

for (const size of sizes)
  test.describe(size.tag, () => {
    test.use({
      viewport: { width: size.width, height: size.height },
      deviceScaleFactor: size.scale ?? 1,
    });

    test("a run's detail is a modal sheet where it floats over the list", async ({
      page,
    }) => {
      const runs = ["104", "105"].map((n) => ({
        id: `00000000-0000-4000-8000-000000000${n}`,
        business_key: `expense-2026-${n}`,
        state: { status: "waiting", active: [] },
      }));
      await connected(page);
      await page.route("**/environments/development/runs?*", (r) =>
        r.fulfill({ json: { items: runs, next_cursor: null } }),
      );
      await runSummaries(page, runs);
      for (const run of runs)
        await page.route(`**/environments/development/runs/${run.id}`, (r) =>
          r.fulfill({ json: run }),
        );
      await page.route("**/runs/*/lifecycle", (r) =>
        r.fulfill({ json: { archived: false, purged: false, revision: 1 } }),
      );
      await page.route("**/runs/*/history?*", (r) =>
        r.fulfill({ json: { events: [], next_cursor: null } }),
      );
      await page.getByRole("button", { name: "Runs", exact: true }).click();
      // A row opens with its one button; focus returns to that button.
      const row = page.locator(".resource-row .row-open").first();
      await row.click();
      const heading = page.locator("#record-detail-title");
      await expect(heading).toBeVisible();
      const detail = page.locator(".record-detail");
      if (size.covers) {
        await expect(detail).toHaveAttribute("role", "dialog");
        await expect(detail).toHaveAttribute("aria-modal", "true");
        await expect(heading).toBeFocused();
        await expect(page.locator(".runs-list")).toHaveAttribute("inert", "");
        expect(await reachableOutside(detail)).toEqual([]);
        expect(await tabStaysInside(page, detail, 10)).toEqual([]);
        await page.keyboard.press("Escape");
        await expect(detail).toHaveCount(0);
        await expect(row).toBeFocused();
        await expect(page.locator("[inert]")).toHaveCount(0);
        // The close button returns focus the same way.
        await row.click();
        await page.getByRole("button", { name: "Close detail" }).click();
        await expect(detail).toHaveCount(0);
        await expect(row).toBeFocused();
      } else {
        // Beside the list: no dialog, the list stays usable.
        await expect(detail).not.toHaveAttribute("role", "dialog");
        await expect(row).toBeFocused();
        await expect(page.locator("[inert]")).toHaveCount(0);
        await page.locator(".resource-row").nth(1).click();
        await expect(heading).toContainText("expense-2026-105");
      }
    });
  });
