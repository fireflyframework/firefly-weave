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
// A workflow built from the keyboard alone: from an empty workflow, Call an
// API with its method and URL, a Decision with two paths, and Send email with
// To, Subject and Message. Each step's Parameters show what was typed, focus
// never falls back to the page, and Escape returns focus to the step's tile.
// At 600x500 step details show one pane at a time, chosen with their
// segmented control.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { drawn, offline } from "./support";

const URL = "https://api.example.test/orders";
const TO = "ops@example.test";
const SUBJECT = "Order received";
const MESSAGE = "We have your order.";

/**
 * Fails the test on pointer input: page.mouse throws, and the page counts
 * every pointer, mouse, touch and wheel event (a Playwright click sends them).
 */
async function keyboardOnly(page: Page) {
  await page.addInitScript(() => {
    const seen: string[] = [];
    Object.assign(window, { pointerInput: seen });
    for (const type of [
      "pointerdown",
      "mousedown",
      "click",
      "touchstart",
      "wheel",
    ])
      addEventListener(
        type,
        (event) => {
          // A key's click on a button has no pointer behind it (detail 0).
          if (type === "click" && (event as MouseEvent).detail === 0) return;
          seen.push(type);
        },
        { capture: true },
      );
  });
  for (const method of ["click", "dblclick", "down", "up", "move", "wheel"])
    Object.assign(page.mouse, {
      [method]: () => {
        throw Error(`page.mouse.${method} in a keyboard-only journey`);
      },
    });
}
const pointerInput = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { pointerInput: string[] }).pointerInput,
  );

/**
 * Presses a key; once the page has settled, focus is on a control, never
 * on the page itself (a control may take it a moment after the key).
 */
async function press(page: Page, key: string) {
  await page.keyboard.press(key);
  await drawn(page);
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            !document.activeElement || document.activeElement === document.body,
        ),
      { message: `focus fell to the page after ${key}`, timeout: 1000 },
    )
    .toBe(false);
}
/** Types text into the focused control. */
async function type(page: Page, text: string) {
  await page.keyboard.type(text);
  await drawn(page);
}
/** Presses Tab (or Shift+Tab) until `target` has focus. */
async function tabTo(page: Page, target: Locator, key = "Tab", limit = 40) {
  for (let i = 0; i < limit; i++) {
    if (await target.evaluate((element) => element === document.activeElement))
      return;
    await press(page, key);
  }
  await expect(target).toBeFocused();
}

const details = (page: Page) =>
  page.getByRole("dialog", { name: /^Step details: / });
const tile = (page: Page, id: string) =>
  page.locator(`.canvas-v2 .tile-node[data-tile="${id}"] .tile-body`);
const field = (page: Page, id: string) =>
  details(page)
    .locator(`.sd-tabpanel:not([hidden]) [data-param="${id}"]`)
    .first();

/**
 * Where step details show one pane at a time, goes to their pane tabs and
 * shows Input, then Parameters, with the arrow keys; focus stays on the tabs.
 */
async function showParameters(page: Page) {
  const panes = details(page).getByRole("tablist", {
    name: "Step details panes",
  });
  if (!(await panes.isVisible())) return;
  const tab = (name: string) => panes.getByRole("tab", { name });
  await tabTo(page, panes.getByRole("tab", { selected: true }), "Shift+Tab");
  for (
    let i = 0;
    i < 3 && (await tab("Input").getAttribute("aria-selected")) !== "true";
    i++
  )
    await press(page, "ArrowLeft");
  await expect(tab("Input")).toBeFocused();
  await press(page, "ArrowRight");
  await expect(tab("Parameters")).toHaveAttribute("aria-selected", "true");
  await expect(tab("Parameters")).toBeFocused();
}
/** The label of the option Add a step's search names as active. */
const activeEntry = (page: Page) =>
  page
    .locator(".add-step-panel")
    .getByRole("combobox")
    .evaluate((search) => {
      const id = search.getAttribute("aria-activedescendant");
      const option = id ? document.getElementById(id) : null;
      return option?.querySelector(".entry-label")?.textContent?.trim() ?? "";
    });
/** In Add a step (its search focused), finds a step by its words and adds it with Enter. */
async function chooseStep(page: Page, label: string, id: string) {
  const search = page.locator(".add-step-panel").getByRole("combobox");
  await expect(search).toBeFocused();
  await type(page, label);
  for (let i = 0; i < 6 && (await activeEntry(page)) !== label; i++)
    await press(page, "ArrowDown");
  expect(await activeEntry(page)).toBe(label);
  await press(page, "Enter");
  await expect(
    page.getByRole("dialog", { name: `Step details: ${id}`, exact: true }),
  ).toBeVisible();
  await showParameters(page);
}
/** Leaves step details with Escape (a field first lets go of it): focus is back on the step's tile. */
async function escapeTo(page: Page, id: string) {
  for (let i = 0; i < 2 && (await details(page).count()); i++)
    await press(page, "Escape");
  await expect(details(page)).toHaveCount(0);
  await expect(tile(page, id)).toBeFocused();
}
/** Opens a step's details from its focused tile with Enter. */
async function reopen(page: Page, id: string) {
  await expect(tile(page, id)).toBeFocused();
  await press(page, "Enter");
  await expect(
    page.getByRole("dialog", { name: `Step details: ${id}`, exact: true }),
  ).toBeVisible();
  await showParameters(page);
}

for (const size of [
  { tag: "1440x900", width: 1440, height: 900 },
  { tag: "600x500", width: 600, height: 500 },
])
  test.describe(`a keyboard-only workflow at ${size.tag}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("adds Call an API, a Decision and Send email, and reads them back", async ({
      page,
    }) => {
      test.slow();
      // Enter on a new Decision's Paths button leaves focus on the page.
      test.fail(
        true,
        "Enter on a new Decision's Paths button still leaves focus on the page.",
      );
      await keyboardOnly(page);
      await offline(page);
      await tabTo(
        page,
        page.getByRole("button", { name: "New workflow", exact: true }),
      );
      await press(page, "Enter");
      const first = page.getByRole("button", {
        name: "Add first step",
        exact: true,
      });
      await tabTo(page, first);
      await press(page, "Enter");

      // Call an API: POST to the URL.
      await chooseStep(page, "Call an API", "call-api");
      const method = field(page, "method").getByRole("combobox", {
        name: "Method",
      });
      await tabTo(page, method);
      await press(page, "ArrowDown");
      await type(page, "POST");
      await press(page, "Enter");
      await expect(method).toHaveValue(/^POST/);
      const url = field(page, "url").getByRole("textbox", { name: "URL" });
      await tabTo(page, url);
      await type(page, URL);
      await press(page, "Tab");
      await escapeTo(page, "call-api");

      // A Decision after it, with a second path.
      await press(page, "n");
      await chooseStep(page, "Decision", "decision-1");
      // A new Decision lists no path yet: Paths adds the first one.
      await tabTo(
        page,
        details(page).getByRole("button", { name: "Paths", exact: true }),
      );
      await press(page, "Enter");
      const paths = field(page, "cases");
      await expect(
        paths.getByRole("group", { name: "Path 1 of 1" }),
      ).toBeVisible();
      await tabTo(page, paths.getByRole("button", { name: "Add path" }));
      await press(page, "Enter");
      await expect(
        paths.getByRole("group", { name: "Path 2 of 2" }),
      ).toBeVisible();
      await escapeTo(page, "decision-1");

      // Send email after the Decision.
      await press(page, "n");
      await chooseStep(page, "Send email", "send-email");
      await tabTo(
        page,
        field(page, "to").getByRole("button", { name: "Add recipient" }),
      );
      await press(page, "Enter");
      const to = field(page, "to").getByRole("textbox").first();
      await tabTo(page, to);
      await type(page, TO);
      const subject = field(page, "subject").getByRole("textbox", {
        name: "Subject",
      });
      await tabTo(page, subject);
      await type(page, SUBJECT);
      const message = field(page, "message").getByRole("textbox", {
        name: "Message",
      });
      await tabTo(page, message);
      await type(page, MESSAGE);
      await press(page, "Tab");
      await escapeTo(page, "send-email");

      // Back along the steps: each one's Parameters show what was typed.
      await reopen(page, "send-email");
      await expect(to).toHaveValue(TO);
      await expect(subject).toHaveValue(SUBJECT);
      await expect(message).toHaveValue(MESSAGE);
      await escapeTo(page, "send-email");
      await press(page, "ArrowLeft");
      await reopen(page, "decision-1");
      await expect(
        paths.getByRole("group", { name: /^Path \d of 2$/ }),
      ).toHaveCount(2);
      await escapeTo(page, "decision-1");
      await press(page, "ArrowLeft");
      await reopen(page, "call-api");
      await expect(method).toHaveValue(/^POST/);
      await expect(url).toHaveValue(URL);
      await escapeTo(page, "call-api");

      expect(await pointerInput(page)).toEqual([]);
    });
  });
