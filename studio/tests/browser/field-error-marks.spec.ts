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
// A field in error marks its own controls only: each field sets
// aria-invalid on its own controls from its own error, and the red border
// follows that. A list's error marks none of its items' boxes, and an item
// with its own error stays marked inside a card that has none. Two-choice
// buttons, switches and the action picker say their field's error the same
// way.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { parse, stringify } from "yaml";
import { formulaBox, formulaText } from "./formula-po";
import {
  StepDetailsPage,
  stepFixture,
  withNewEditor,
  yamlFile,
} from "./step-details-po";
import { connected, lookupAction, tokenColor } from "./support";

const ITEMS = "/spec/steps/0/with/object/items";
const note = (text: string) => ({
  op: { name: "concat", args: [{ literal: text }, { ref: "/input/email" }] },
});

/**
 * An action step on a published action whose input is `properties`, with
 * `values` as its input, and validation that reports `problems` (path and
 * message) as errors.
 */
async function openActionInError(
  page: Page,
  properties: Record<string, unknown>,
  values: Record<string, unknown>,
  problems: { path: string; message: string }[],
  required: string[] = [],
) {
  await withNewEditor(page);
  const action = structuredClone(lookupAction);
  action.spec.inputSchema = { type: "object", properties, required } as never;
  const recorded = await connected(page, {
    catalog: [{ id: "addresses", document: action }],
  });
  const diagnostics = problems.map((d) => ({
    code: "WV-COMP-SCHEMA",
    severity: "error",
    ...d,
  }));
  await page.route("**/studio/local/validate", (route) =>
    route.fulfill({
      json: {
        validationOk: false,
        errorCount: diagnostics.length,
        diagnostics,
        partial: true,
      },
    }),
  );
  const workflow = parse(readFileSync(stepFixture, "utf8"));
  workflow.spec.steps = [
    {
      id: "addresses",
      kind: "action",
      uses: "sql.lookup@1.0.0",
      connection: "ledger-db",
      with: { object: values },
    },
  ];
  await page
    .getByLabel("Choose a workflow file")
    .setInputFiles(yamlFile("addresses.yaml", stringify(workflow)));
  await expect.poll(() => recorded.exports).toContain("addresses");
  const show = page.getByRole("button", { name: "Show canvas", exact: true });
  if (await show.isVisible()) await show.click();
  const details = new StepDetailsPage(page);
  await details.open("addresses");
  return details;
}

/**
 * An action step whose Items list has two address cards, and validation that
 * reports a problem on the list, on the first card's City and on the second
 * card's Note.
 */
const openItemsInError = (page: Page) =>
  openActionInError(
    page,
    {
      items: {
        type: "array",
        title: "Items",
        items: {
          type: "object",
          title: "Address",
          properties: {
            city: { type: "string", title: "City" },
            note: { type: "string", title: "Note" },
          },
        },
      },
    },
    {
      items: {
        array: [
          { object: { city: { literal: "" }, note: note("First: ") } },
          { object: { city: { literal: "Lyon" }, note: note("Second: ") } },
        ],
      },
    },
    [
      { path: ITEMS, message: "Send at most one address." },
      { path: `${ITEMS}/array/0/object/city`, message: "Name a city." },
      {
        path: `${ITEMS}/array/1/object/note`,
        message: "Write a shorter note.",
      },
    ],
  );

const borderOf = (target: Locator) =>
  target.evaluate((element) => getComputedStyle(element).borderTopColor);
/** The innermost field in `scope` labelled `label`. */
const fieldIn = (scope: Locator, label: string) =>
  scope
    .locator("weave-param-field")
    .filter({
      has: scope.page().locator(".param-label", {
        hasText: new RegExp(`^${label}$`),
      }),
    })
    .last();

/** The list in error and its two cards. */
async function cardsInError(page: Page) {
  const details = await openItemsInError(page);
  const list = details.field("input.items");
  await expect(list.locator(":scope > .param > .param-line")).toHaveAttribute(
    "role",
    "alert",
  );
  const cards = list.locator(".param-row.is-card");
  await expect(cards).toHaveCount(2);
  return { list, first: cards.nth(0), second: cards.nth(1) };
}

test("an item's own error marks its own box, inside a card with none, in a list in error", async ({
  page,
}) => {
  const { first, second } = await cardsInError(page);
  const danger = await tokenColor(page, "--danger");
  const city = first.getByRole("textbox", { name: "City", exact: true });
  await expect(city).toHaveAttribute("aria-invalid", "true");
  expect(await borderOf(city)).toBe(danger);
  const note = fieldIn(second, "Note");
  await expect(formulaText(note)).toHaveAttribute("aria-invalid", "true");
  expect(await borderOf(formulaBox(note))).toBe(danger);
});

test("a list's error marks none of its items' boxes", async ({ page }) => {
  const { list, first, second } = await cardsInError(page);
  const danger = await tokenColor(page, "--danger");
  const note = fieldIn(first, "Note");
  await expect(formulaText(note)).not.toHaveAttribute("aria-invalid", "true");
  expect(await borderOf(formulaBox(note))).not.toBe(danger);
  const lyon = second.getByRole("textbox", { name: "City", exact: true });
  await expect(lyon).not.toHaveAttribute("aria-invalid", "true");
  expect(await borderOf(lyon)).not.toBe(danger);
  // No form nests a URL field in another field today; a URL box under a
  // field in error still follows only its own input.
  const urls = await list
    .locator(":scope > .param > .param-control")
    .evaluate((control) =>
      [false, true].map((invalid) => {
        const box = document.createElement("div");
        box.className = "param-url";
        const path = document.createElement("span");
        path.className = "param-url-path";
        const input = document.createElement("input");
        input.className = "param-input param-url-input";
        if (invalid) input.setAttribute("aria-invalid", "true");
        path.append(input);
        box.append(path);
        control.append(box);
        const color = getComputedStyle(box).borderTopColor;
        box.remove();
        return color;
      }),
    );
  expect(urls[0]).not.toBe(danger);
  expect(urls[1]).toBe(danger);
});

const ACTION_AT = "/spec/steps/0";
/** The color of a box's border, or of the box its ::before draws. */
const edgeOf = (target: Locator, pseudo: string | null = null) =>
  target.evaluate(
    (element, pseudo) => getComputedStyle(element, pseudo).borderTopColor,
    pseudo,
  );

test("the action picker, two choices and a switch say their own field's error", async ({
  page,
}) => {
  const details = await openActionInError(
    page,
    {
      mode: { type: "string", title: "Mode", enum: ["fast", "safe"] },
      notify: { type: "boolean", title: "Notify", default: false },
      other: { type: "boolean", title: "Other", default: false },
    },
    {
      mode: { literal: "fast" },
      notify: { literal: false },
      other: { literal: false },
    },
    [
      { path: `${ACTION_AT}/uses`, message: "Choose a newer version." },
      { path: `${ACTION_AT}/with/object/mode`, message: "Choose safe." },
      { path: `${ACTION_AT}/with/object/notify`, message: "Turn it on." },
    ],
    // Required, so each shows without Add option.
    ["mode", "notify", "other"],
  );
  const danger = await tokenColor(page, "--danger");
  const panel = details.dialog.locator(".sd-tabpanel:not([hidden])");
  // The action picker in list mode: its combobox.
  const picker = panel.getByRole("combobox", { name: "Action", exact: true });
  await expect(picker).toHaveAttribute("aria-invalid", "true");
  // Two short choices: the group, and the box it draws.
  const mode = panel.getByRole("radiogroup", { name: "Mode", exact: true });
  await expect(mode).toHaveAttribute("aria-invalid", "true");
  expect(await edgeOf(mode, "::before")).toBe(danger);
  // A switch: the switch, and the edge of its track.
  const notify = panel.getByRole("switch", { name: "Notify", exact: true });
  await expect(notify).toHaveAttribute("aria-invalid", "true");
  expect(await edgeOf(notify.locator(".param-switch-track"))).toBe(danger);
  // A switch without an error stays plain.
  const other = panel.getByRole("switch", { name: "Other", exact: true });
  await expect(other).not.toHaveAttribute("aria-invalid", "true");
  expect(await edgeOf(other.locator(".param-switch-track"))).not.toBe(danger);
});
