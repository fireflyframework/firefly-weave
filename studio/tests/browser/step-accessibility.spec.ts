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
// Step details for keyboard and assistive technology: every control has a
// name, a visible focus ring and a 24 px target; a segmented choice rings
// its face; toggles, Add option and rows are named; drops are announced.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { openStepFixture, sizes } from "./step-details-po";
import { walkFocus } from "./step-focus";
import { expectAligned, formScroller, visibleArea } from "./step-geometry";
import { tokenColor } from "./support";

/**
 * A focused radio of a segmented choice draws its ring around its face: an
 * outline in the focus color on ::after, whose box is the face's box
 * (::before), so the ring hugs the face inside the larger target.
 */
async function expectRingOnFace(page: Page, radio: Locator) {
  const focus = await tokenColor(page, "--focus");
  const parts = await radio.evaluate((element) => {
    const edges = (part: string) => {
      const style = getComputedStyle(element, part);
      return {
        top: parseFloat(style.top),
        right: parseFloat(style.right),
        bottom: parseFloat(style.bottom),
        left: parseFloat(style.left),
        outline: style.outlineStyle,
        width: parseFloat(style.outlineWidth),
        color: style.outlineColor,
      };
    };
    return { face: edges("::before"), ring: edges("::after") };
  });
  for (const edge of ["top", "right", "bottom", "left"] as const)
    expectAligned([parts.ring[edge], parts.face[edge]], `ring ${edge} edge`);
  expect(parts.ring.outline).toBe("solid");
  expect(parts.ring.width).toBe(2);
  expect(parts.ring.color).toBe(focus);
}

for (const size of sizes)
  test.describe(`step details accessibility at ${size.tag}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });
    const sheet = size.width < 768;

    test("every control in step details has a name, a visible focus ring and a 24 px target", async ({
      page,
    }) => {
      const details = await openStepFixture(page);
      await details.open("summarize");
      expect(await walkFocus(page, details.dialog)).toBeGreaterThan(10);
    });

    test("toggles, Add option and rows have their names, and drops are announced", async ({
      page,
    }) => {
      const details = await openStepFixture(page);
      await details.open("summarize");
      const mode = details
        .field("prompt")
        .getByRole("radiogroup", { name: "Value mode for Prompt" });
      await expect(mode.getByRole("radio", { name: "Fixed" })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect(mode.getByRole("radio", { name: "Mapped" })).toHaveAttribute(
        "aria-checked",
        "false",
      );
      const add = details.dialog.getByRole("button", { name: "Add option" });
      await expect(add).toHaveAttribute("aria-haspopup", "menu");
      await expect(add).toHaveAttribute("aria-expanded", "false");
      await add.click();
      await expect(add).toHaveAttribute("aria-expanded", "true");
      await expect(
        page.getByRole("menu", { name: "Add option" }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await details.close();
      await details.openWithKeyboard("check-customer");
      await expect(
        details.field("value").getByRole("group", { name: "Row 1 of 2" }),
      ).toBeVisible();
      if (sheet)
        await details.dialog
          .getByRole("tablist", { name: "Step details panes" })
          .getByRole("tab", { name: "Input" })
          .click();
      await details.dialog
        .locator(".sd-input")
        .getByRole("listitem", { name: /^email, / })
        .focus();
      await page.keyboard.press("Enter");
      await page
        .getByRole("menu", { name: "Map email to" })
        .getByRole("menuitem", { name: "Fields", exact: true })
        .click();
      await expect(details.dialog.locator("[aria-live=polite]")).toHaveText(
        "Mapped Input › email to Fields",
      );
    });

    test("a focused segmented choice rings its face with an outline", async ({
      page,
    }) => {
      const details = await openStepFixture(page);
      await details.open("route-by-value");
      // Fixed | Mapped in a condition's value, and the Input pane's views.
      const value = details
        .field("cases")
        .getByLabel("Condition 1 value", { exact: true });
      await value.first().focus();
      await page.keyboard.press("Tab");
      const fixed = details.field("cases").getByRole("radio", {
        name: "Fixed",
      });
      await expect(fixed.first()).toBeFocused();
      await expectRingOnFace(page, fixed.first());
      if (sheet)
        await details.dialog
          .getByRole("tablist", { name: "Step details panes" })
          .getByRole("tab", { name: "Input" })
          .click();
      await details.dialog
        .locator(".sd-input")
        .getByRole("button", { name: "Search fields" })
        .focus();
      await page.keyboard.press("Shift+Tab");
      const schema = details.dialog
        .getByRole("radiogroup", { name: "Input view" })
        .getByRole("radio", { name: "Schema" });
      await expect(schema).toBeFocused();
      await expectRingOnFace(page, schema);
    });
  });

// The header sticks under the pane tabs on small screens; a control reached
// with Shift+Tab must scroll into view below both, never under them.
for (const size of [
  { tag: "360x640", width: 360, height: 640 },
  { tag: "640x360", width: 640, height: 360 },
])
  test.describe(`focus below the sticky header at ${size.tag}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });
    for (const [step, tab] of [
      ["route-by-value", "Parameters"],
      ["notify-sales", "Settings"],
    ] as const)
      test(`Shift+Tab keeps the focused control in view in ${step}'s ${tab}`, async ({
        page,
      }) => {
        const details = await openStepFixture(page);
        await details.openWithKeyboard(step);
        if (tab === "Settings") await details.tab("Settings").click();
        const scroller = formScroller(page, details.dialog);
        // Start from the tab's last control, then walk back up.
        await details.dialog
          .locator(".sd-tabpanel:not([hidden])")
          .evaluate((panel) => {
            const controls = [
              ...panel.querySelectorAll<HTMLElement>(
                'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex="0"]',
              ),
            ].filter((element) => element.getClientRects().length > 0);
            controls.at(-1)?.focus();
          });
        let checked = 0;
        for (let i = 0; i < 40; i++) {
          await page.keyboard.press("Shift+Tab");
          await page.evaluate(
            () =>
              new Promise((done) =>
                requestAnimationFrame(() => requestAnimationFrame(done)),
              ),
          );
          const focused = await page.evaluate(() => {
            const element = document.activeElement as HTMLElement | null;
            if (!element) return null;
            const r = element.getBoundingClientRect();
            return {
              key: element.outerHTML.slice(0, 120),
              top: r.top,
              bottom: r.bottom,
              scrolls: !!element.closest(".sd-panes"),
              sticky: !!element.closest(".sd-head, .sd-segments"),
            };
          });
          if (!focused?.scrolls || focused.sticky) continue;
          const view = await visibleArea(scroller);
          expect(focused.top, focused.key).toBeGreaterThanOrEqual(view.y - 0.5);
          expect(focused.bottom, focused.key).toBeLessThanOrEqual(
            view.bottom + 0.5,
          );
          checked++;
        }
        expect(checked).toBeGreaterThan(4);
      });
  });

// A toast moves to the top while the bottom place would cover the focused
// control. On small screens the bottom place is 16 px from the window's
// edge, under the diagnostics strip, wherever the strip is.
for (const size of [
  { tag: "600x500", width: 600, height: 500 },
  { tag: "360x640", width: 360, height: 640 },
  { tag: "640x360", width: 640, height: 360 },
])
  test.describe(`toasts beside the focused control at ${size.tag}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });
    test("a toast never covers the control focused at the bottom of the screen", async ({
      page,
    }) => {
      const details = await openStepFixture(page);
      await expect(page.locator(".diagnostics")).toBeVisible();
      await details.openWithKeyboard("summarize");
      // P without a pin explains, in a toast, how to pin.
      await details.dialog
        .getByRole("button", { name: /^Execute step/ })
        .focus();
      await page.keyboard.press("p");
      const toast = page.locator(".toast-region .toast");
      await expect(toast).toBeVisible();
      // The tab's last control, scrolled to the bottom of the screen.
      await details.dialog
        .locator(".sd-tabpanel:not([hidden])")
        .evaluate((panel) => {
          const controls = [
            ...panel.querySelectorAll<HTMLElement>(
              'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex="0"]',
            ),
          ].filter((element) => element.getClientRects().length > 0);
          controls.at(-1)?.focus();
        });
      await page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done)),
          ),
      );
      const focused = await page.evaluate(() => {
        const r = document.activeElement!.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
      });
      expect(focused.bottom).toBeGreaterThan(size.height - 120);
      const covered = await toast.evaluate((element, f) => {
        const r = element.getBoundingClientRect();
        return (
          Math.min(r.bottom, f.bottom) - Math.max(r.top, f.top) > 0.5 &&
          Math.min(r.right, f.right) - Math.max(r.left, f.left) > 0.5
        );
      }, focused);
      expect(covered, "the toast covers the focused control").toBe(false);
    });
  });

test.describe("the shortcuts sheet in step details", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test("? in step details lists the step details keys, P among them", async ({
    page,
  }) => {
    const details = await openStepFixture(page);
    await details.open("lookup");
    await details.dialog.focus();
    await page.keyboard.press("?");
    const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText("In step details.");
    await expect(sheet).toContainText("Pin output or unpin");
    await sheet.getByRole("button", { name: "Done", exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await expect(details.dialog).toBeVisible();
  });
  test("the sheet lists Execute step and the run log keys", async ({
    page,
  }) => {
    const details = await openStepFixture(page);
    await details.open("lookup");
    await details.dialog.focus();
    await page.keyboard.press("?");
    const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(sheet).toContainText("Execute step");
    await expect(sheet).toContainText("Run log");
    await expect(sheet).toContainText("Show or hide the run log");
    await expect(sheet).toContainText("Show the entry's output");
  });
  test("? typed in a field stays text", async ({ page }) => {
    const details = await openStepFixture(page);
    await details.open("lookup");
    const pane = details.dialog.locator("weave-output-pane");
    const tabs = details.dialog
      .getByRole("tablist", { name: /^(Step details panes|Data)$/ })
      .getByRole("tab", { name: "Output" });
    if (await tabs.count()) await tabs.first().click();
    await pane.getByRole("button", { name: "Search output" }).click();
    await expect(
      pane.getByRole("textbox", { name: "Search output" }),
    ).toBeFocused();
    await page.keyboard.type("a?");
    await expect(
      pane.getByRole("textbox", { name: "Search output" }),
    ).toHaveValue("a?");
    await expect(
      page.getByRole("dialog", { name: "Keyboard shortcuts" }),
    ).toHaveCount(0);
  });
});

// Forced colors draw every border in the system's text color, a transparent
// one too, so an underline alone can't tell the selected tab: it is filled.
test.describe("step details tabs in forced colors", () => {
  for (const size of sizes)
    test(`the selected tab differs from the others by more than an underline at ${size.tag}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await page.emulateMedia({ forcedColors: "active" });
      const details = await openStepFixture(page);
      await details.open("summarize");
      const lists = [
        details.dialog.getByRole("tablist", {
          name: "Step details sections",
        }),
      ];
      if (size.width < 768)
        lists.push(
          details.dialog.getByRole("tablist", { name: "Step details panes" }),
        );
      for (const list of lists) {
        const selected = list.locator('[role="tab"][aria-selected="true"]');
        const other = list
          .locator('[role="tab"][aria-selected="false"]')
          .first();
        await expect(selected).toBeVisible();
        await expect(other).toBeVisible();
        const look = (tab: Locator) =>
          tab.evaluate((element) => {
            const style = getComputedStyle(element);
            return {
              background: style.backgroundColor,
              color: style.color,
              underline:
                style.borderBottomStyle === "none" ||
                parseFloat(style.borderBottomWidth) === 0
                  ? null
                  : style.borderBottomColor,
            };
          });
        const [on, off] = [await look(selected), await look(other)];
        expect(on.background, "the selected tab's fill").not.toBe(
          off.background,
        );
        expect(on.color, "the selected tab's text").not.toBe(off.color);
        // An unselected tab's underline, if drawn, can't be told from its fill.
        if (off.underline) expect(off.underline).toBe(off.background);
      }
    });
});

// A touch screen shows a field's menu once focus is in its field; the menu's
// items take taps like any button.
test.describe("a field menu on a touch screen", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("an item of a field's menu takes a tap", async ({ page }) => {
    const details = await openStepFixture(page);
    await details.open("reject-order");
    const code = details
      .field("code")
      .getByRole("textbox", { name: "Error code" });
    await expect(code).toHaveValue("order-rejected");
    await code.tap();
    await details
      .field("code")
      .getByRole("button", {
        name: "Field menu for Error code",
      })
      .tap();
    const menu = page.getByRole("menu", { name: "Field menu for Error code" });
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "Reset to default" }).tap();
    await expect(menu).toHaveCount(0);
    await expect(code).toHaveValue("business-error");
  });
});
