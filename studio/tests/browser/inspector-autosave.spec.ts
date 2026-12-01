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
// Choosing the action of a Call an action step in step details applies at
// once, before its required inputs are filled, and one Undo takes back the
// choice: the step is again as it was inserted.
import { test, expect, type Page } from "@playwright/test";
import { parse } from "yaml";
import { CanvasPage, useNewEditor } from "./canvas-po";
import { StepDetailsPage } from "./step-details-po";
import {
  command,
  connected,
  lookupAction,
  newWorkflow,
  showView,
  sourceText,
} from "./support";

/** A new workflow with one Call an action step, its details open. */
async function newActionStep(page: Page) {
  await newWorkflow(page);
  const canvas = new CanvasPage(page);
  await canvas.ready();
  await canvas.addFirstStep("Call an action");
  const details = new StepDetailsPage(page);
  const name = await details.dialog.getAttribute("aria-label");
  const id = /^Step details: (.+)$/.exec(name ?? "")![1];
  return { canvas, details, id };
}
/** Chooses sql.lookup@1.0.0 in the step's Action field. */
async function chooseLookup(details: StepDetailsPage) {
  await details.dialog
    .getByRole("combobox", { name: "Action", exact: true })
    .click();
  await details.page
    .getByRole("option", { name: /sql\.lookup/ })
    .first()
    .click();
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 600, height: 500 },
]) {
  test.describe(`${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });
    test.beforeEach(async ({ page }) => {
      await useNewEditor(page);
    });

    test("choosing an action updates the graph before filling its required inputs", async ({
      page,
    }) => {
      await connected(page);
      const { canvas, details, id } = await newActionStep(page);
      await chooseLookup(details);
      await details.close();
      await expect(canvas.tile(id)).toContainText("sql.lookup");
      await expect(canvas.tile(id)).not.toContainText("Choose an action");
      expect(parse(await sourceText(page)).spec.steps[0].uses).toBe(
        "sql.lookup@1.0.0",
      );
      await showView(page, "Source");
      await expect(
        page.getByRole("button", { name: "Apply changes", exact: true }),
      ).toBeVisible();
    });

    test("one Undo restores an action choice", async ({ page }) => {
      const action = structuredClone(lookupAction);
      action.spec.inputSchema.required = ["dryRun"];
      await connected(page, { catalog: [{ id: "a1", document: action }] });
      const { canvas, details, id } = await newActionStep(page);
      await details.close();
      const inserted = parse(await sourceText(page)).spec.steps[0];
      await details.open(id);
      await chooseLookup(details);
      await expect(details.dialog.getByLabel(/^Dry run/)).not.toBeChecked();
      await details.close();
      expect(parse(await sourceText(page)).spec.steps[0].uses).toBe(
        "sql.lookup@1.0.0",
      );
      await command(page, "Undo");
      await expect(canvas.tile(id)).toContainText("Choose an action");
      expect(parse(await sourceText(page)).spec.steps[0]).toEqual(inserted);
    });
  });
}
