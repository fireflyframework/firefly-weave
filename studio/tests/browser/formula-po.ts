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
// Helpers for formulas in step details: the fixture, test input typed in
// the trigger's Test event, and the line under a field.
import { expect, type Locator, type Page } from "@playwright/test";
import { resolve } from "node:path";
import type { StepDetailsPage } from "./step-details-po";

export const formulasFixture = resolve("tests/fixtures/formulas.yaml");

/**
 * Types test input in the trigger's Test event, then closes it. A list's
 * items go in its item boxes in order, adding the boxes the sample lacks.
 */
export async function setTestInput(
  page: Page,
  details: StepDetailsPage,
  values: Record<string, string | readonly string[]>,
) {
  // By keyboard: on a small window the canvas may have panned it out of view.
  await details.trigger().focus();
  await page.keyboard.press("Enter");
  const dialog = details.dialogFor("Manual form trigger");
  await expect(dialog).toBeVisible();
  if ((page.viewportSize()?.width ?? 1440) < 768)
    await dialog
      .getByRole("tablist", { name: "Step details panes" })
      .getByRole("tab", { name: "Test event" })
      .click();
  await dialog.getByRole("button", { name: "Generate sample" }).click();
  const input = dialog.locator(".sd-input");
  const box = (label: string) => input.getByLabel(label, { exact: true });
  /** Each box's label and the text it gets: a list's items as "Tags item 1"… */
  const boxes = ([label, value]: [string, string | readonly string[]]) =>
    typeof value === "string"
      ? [{ label, text: value }]
      : value.map((text, index) => ({
          label: `${label} item ${index + 1}`,
          text,
        }));
  // The sample replaces the form: wait for it before typing over it.
  await expect(box(Object.keys(values)[0])).not.toHaveValue("");
  for (const [label, value] of Object.entries(values)) {
    for (const item of boxes([label, value])) {
      if (typeof value !== "string" && !(await box(item.label).count()))
        await input.getByRole("button", { name: `Add ${label} item` }).click();
      await box(item.label).fill(item.text);
    }
    // A list holds these items only, none of the sample's after them.
    if (typeof value !== "string")
      await expect(box(`${label} item ${value.length + 1}`)).toHaveCount(0);
  }
  for (const item of Object.entries(values).flatMap(boxes))
    await expect(box(item.label)).toHaveValue(item.text);
  await details.close();
}

/** The one line under a field: its message, its "= value", or its hint. */
export const fieldLine = (details: StepDetailsPage, id: string): Locator =>
  details.field(id).locator(".param-line").first();

/** A field's formula editor: its host carries the text in `data-text`. */
export const formulaBox = (field: Locator): Locator =>
  field.locator("weave-formula-editor");
/** The formula editor's textbox. */
export const formulaText = (field: Locator): Locator =>
  field.locator("weave-formula-editor .cm-content");
/** The open completion list. */
export const suggestions = (page: Page): Locator =>
  page.getByRole("listbox", { name: "Suggestions" });
/**
 * Replaces a formula's text: clears it, then inserts the new text in one
 * input event, as a paste does. (Chrome reports a replacement as only the
 * part that differs, so "input." over "input.amount" would arrive as a
 * deletion.)
 */
export async function replaceFormula(page: Page, field: Locator, text: string) {
  await formulaText(field).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  if (text) await page.keyboard.insertText(text);
}

/**
 * Where the caret is in a field's formula text: types a marker there, reads
 * the text, then takes the marker back out.
 */
export async function caretAt(page: Page, field: Locator): Promise<number> {
  const box = formulaBox(field);
  await page.keyboard.type("¤");
  await expect(box).toHaveAttribute("data-text", /¤/);
  const at = (await box.getAttribute("data-text"))!.indexOf("¤");
  await page.keyboard.press("Backspace");
  await expect(box).not.toHaveAttribute("data-text", /¤/);
  return at;
}

/** Puts the caret at the end of the focused editor's text (End stops at a wrapped line's end). */
export async function caretToEnd(page: Page) {
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ArrowRight");
}

/** The open list's keyboard row is what the pointer hits at its center: nothing covers it. */
export async function expectActiveRowOnTop(page: Page) {
  const active = suggestions(page).locator('[aria-selected="true"]');
  await expect(active).toHaveCount(1);
  await expect
    .poll(() =>
      active.evaluate((row) => {
        const box = row.getBoundingClientRect();
        return !!document
          .elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
          ?.closest('[role="option"][aria-selected="true"]');
      }),
    )
    .toBe(true);
}
