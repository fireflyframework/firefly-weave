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
// A toast's actions by keyboard while step details are open, beside the
// canvas or as a sheet that fills a phone: Tab reaches them after the
// dialog's last control and Shift+Tab before its first, as the page's own
// tab order would; from the toast, Tab goes on into the dialog. Escape in the
// toast closes the toast alone, and when the toast closes, focus goes back to
// the control it came from, unless focus had left the toast for nothing (a
// press on an empty part of the page).
import { expect, test, type Locator, type Page } from "@playwright/test";
import { addCommonStep, openStepFixture } from "./step-details-po";

const sizes = [
  { tag: "1440x900", width: 1440, height: 900 },
  { tag: "390x844", width: 390, height: 844 },
];

/** Waits until the toast has slid in and no longer moves. */
async function settled(toast: Locator) {
  await expect
    .poll(() => toast.evaluate((element) => element.getAnimations().length))
    .toBe(0);
}

/**
 * Step details for a new Call an API step, with the Undo toast GET shows on
 * removing the Body typed for POST.
 */
async function removedBodyToast(page: Page) {
  const details = await openStepFixture(page);
  await addCommonStep(page, "Call an API");
  await expect(details.dialogFor("call-api")).toBeVisible();
  const method = details
    .field("method")
    .getByRole("combobox", { name: "Method" });
  await method.click();
  await page.getByRole("option", { name: /^POST/ }).click();
  const row = details
    .field("body")
    .getByRole("textbox", { name: "Name of row 1" });
  await row.fill("note");
  await row.press("Tab");
  await method.click();
  await page.getByRole("option", { name: /^GET/ }).click();
  const toast = page.locator(".toast-region .toast");
  await expect(toast).toContainText("Removed Body.");
  await settled(toast);
  return {
    details,
    toast,
    undo: toast.getByRole("button", { name: "Undo" }),
    dismiss: toast.getByRole("button", { name: "Dismiss notification" }),
  };
}

/** Marks the focused element, so a later check can find it again. */
async function markFocused(page: Page, name: string) {
  await page.evaluate(
    (mark) => document.activeElement?.setAttribute("data-focus-mark", mark),
    name,
  );
}

/** True while focus is on a control inside the dialog, not the dialog itself. */
const focusInside = (dialog: Locator) =>
  dialog.evaluate(
    (element) =>
      element !== document.activeElement &&
      element.contains(document.activeElement),
  );

for (const size of sizes)
  test.describe(`a toast's actions by keyboard over step details at ${size.tag}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("Tab and Shift+Tab reach Undo and the dismiss, and go on into step details", async ({
      page,
    }) => {
      const { details, undo, dismiss } = await removedBodyToast(page);
      // Before the dialog's first control: the toast's last button.
      await details.dialog.focus();
      await page.keyboard.press("Shift+Tab");
      await expect(dismiss).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(undo).toBeFocused();
      // Before the toast: the dialog's last control.
      await page.keyboard.press("Shift+Tab");
      expect(await focusInside(details.dialog)).toBe(true);
      await markFocused(page, "last");
      // Forward: the toast's buttons, then the dialog's first control.
      await page.keyboard.press("Tab");
      await expect(undo).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(dismiss).toBeFocused();
      await page.keyboard.press("Tab");
      expect(await focusInside(details.dialog)).toBe(true);
      await markFocused(page, "first");
      await page.keyboard.press("Shift+Tab");
      await expect(dismiss).toBeFocused();
    });

    test("Escape in the toast closes it, leaves step details open, and puts focus back where it was", async ({
      page,
    }) => {
      const { details, toast, undo } = await removedBodyToast(page);
      await details.dialog.focus();
      for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+Tab");
      await markFocused(page, "last");
      await page.keyboard.press("Tab");
      await expect(undo).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(toast).toHaveCount(0);
      await expect(details.dialog).toBeVisible();
      await expect(
        details.dialog.locator('[data-focus-mark="last"]'),
      ).toBeFocused();
    });

    test("Enter on Undo puts the Body back, and focus stays in step details", async ({
      page,
    }) => {
      const { details, toast, undo } = await removedBodyToast(page);
      await details.dialog.focus();
      for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await expect(undo).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(toast).toHaveCount(0);
      await expect(
        details.field("body").getByRole("textbox", { name: "Name of row 1" }),
      ).toHaveValue("note");
      expect(await focusInside(details.dialog)).toBe(true);
    });
  });

test.describe("a toast that focus left for nothing", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("gives no focus back when it closes on its own", async ({ page }) => {
    await page.clock.install();
    const { details, toast, undo } = await removedBodyToast(page);
    await details.dialog.focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+Tab");
    await markFocused(page, "last");
    await page.keyboard.press("Tab");
    await expect(undo).toBeFocused();
    // A press on the toast's words: nothing there takes focus.
    await toast.locator(".toast-text").click();
    expect(
      await page.evaluate(() => document.activeElement === document.body),
    ).toBe(true);
    // The pointer leaves, so nothing holds the toast; it closes in time.
    await page.mouse.move(1, 1);
    await page.clock.runFor(20_000);
    await expect(toast).toHaveCount(0);
    await expect(
      details.dialog.locator('[data-focus-mark="last"]'),
    ).not.toBeFocused();
    expect(
      await page.evaluate(() => document.activeElement === document.body),
    ).toBe(true);
  });
});
