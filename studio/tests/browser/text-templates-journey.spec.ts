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
// Text templates from start to end: a builder adds a Text template from Add a
// step, writes text with data from the workflow's input, a dropped field and
// a joined list, and the next step reads its output as text. On a platform
// without text templates, Studio says why `{{` stays text and why a saved
// template shows no result. The platform's language manifest is mocked;
// Studio's own host (the repository's Python) answers the rest.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { parse } from "yaml";
import { AddStepPanel, languageFeatures } from "./add-step-po";
import { openWorkflow, type CanvasPage } from "./canvas-po";
import {
  caretToEnd,
  fieldLine,
  formulaBox,
  formulaText,
  replaceFormula,
  setTestInput,
  suggestions,
} from "./formula-po";
import { sizes, StepDetailsPage, yamlFile } from "./step-details-po";
import { sourceText } from "./support";

const BRACES_REASON =
  "Text templates need a platform that supports them (text.concat). Runs use this text as typed, braces included.";
const CONCAT_REASON =
  "concat needs a platform that supports text templates (text.concat).";
const JOIN_REASON =
  "join needs a platform that supports joining lists (text.join).";
const TEXT_HINT = "Type the text. Type {{ to insert data from earlier steps.";

/** A workflow with the input the templates read, and no steps yet. */
const team = yamlFile(
  "greet-team.yaml",
  `apiVersion: weave/v1alpha1
kind: Workflow
metadata: {name: greet-team, version: 1.0.0}
spec:
  inputSchema:
    type: object
    required: [name, email, tags]
    properties:
      name: {type: string, title: Name}
      email: {type: string, title: Email}
      tags: {type: array, title: Tags, items: {type: string}}
  outputSchema: {}
  steps: []
  output: {literal: {}}
`,
);

/** A human task Title of plain text, one holding a template, a joined list and an empty Text template. */
const saved = yamlFile(
  "notify-team.yaml",
  `apiVersion: weave/v1alpha1
kind: Workflow
metadata: {name: notify-team, version: 1.0.0}
spec:
  inputSchema:
    type: object
    required: [name]
    properties:
      name: {type: string, title: Name}
      tags: {type: array, title: Tags, items: {type: string}}
  outputSchema: {}
  steps:
    - id: review
      kind: humanTask
      assignment: reviewers
      title: {literal: Review request}
      formSchema: {type: object, properties: {}}
      decisions: [approve, reject]
    - id: notify-team
      kind: humanTask
      assignment: reviewers
      title: {op: {name: concat, args: [{literal: "Hello "}, {ref: /input/name}]}}
      formSchema: {type: object, properties: {}}
      decisions: [approve, reject]
    - id: tags-line
      kind: transform
      value: {op: {name: join, args: [{ref: /input/tags}, {literal: ", "}]}}
    - id: greeting
      kind: transform
      value: {op: {name: concat, args: [{literal: ""}]}}
  output: {literal: {}}
`,
);

const narrow = (page: Page) => (page.viewportSize()?.width ?? 1440) < 768;

/** Starts the workflow with a manual form, typing its test input when asked. */
async function startWithManualForm(
  page: Page,
  canvas: CanvasPage,
  testInput = true,
) {
  await canvas.insertTarget("Add first step").click();
  await new AddStepPanel(page).option("Manual form").click();
  const details = new StepDetailsPage(page);
  const dialog = details.dialogFor("Manual form trigger");
  await expect(dialog).toBeVisible();
  if (testInput) {
    if (narrow(page))
      await dialog
        .getByRole("tablist", { name: "Step details panes" })
        .getByRole("tab", { name: "Test event" })
        .click();
    const input = dialog.locator(".sd-input");
    await input.getByLabel("Name", { exact: true }).fill("Ada");
    await input.getByLabel("Email", { exact: true }).fill("ada@example.test");
    for (const [index, tag] of ["gold", "vip"].entries()) {
      await input.getByRole("button", { name: "Add Tags item" }).click();
      await input
        .getByLabel(`Tags item ${index + 1}`, { exact: true })
        .fill(tag);
    }
  }
  await details.close();
}

/** Opens Add a step at a "+" and goes into Data transformation. */
async function dataTransformation(
  page: Page,
  canvas: CanvasPage,
  plus: string,
) {
  await canvas.insertTarget(plus).click();
  const panel = new AddStepPanel(page);
  await expect(panel.title).toHaveText("What happens next?");
  await panel.option("Data transformation").click();
  await expect(panel.title).toHaveText("Data transformation");
  return panel;
}

/**
 * Puts Email at the end of the text: dragged from the Input pane where it
 * sits beside the form, else by its keyboard path, the `{{` suggestions.
 */
async function addEmail(page: Page, details: StepDetailsPage, text: Locator) {
  if (narrow(page)) {
    await text.click();
    await caretToEnd(page);
    await page.keyboard.type("{{ input.em", { delay: 20 });
    await expect(suggestions(page)).toBeVisible();
    await page.keyboard.press("Enter");
    await page.keyboard.type(" }}", { delay: 20 });
    return;
  }
  const input = details.dialog.locator(".sd-input");
  await input
    .getByRole("combobox", { name: "Input source" })
    .selectOption("input");
  const area = (await text.boundingBox())!;
  await input
    .getByRole("listitem", { name: /^email, / })
    .first()
    .dragTo(text, {
      targetPosition: { x: Math.max(4, area.width - 48), y: area.height / 2 },
    });
}

for (const size of sizes)
  test.describe(`text templates at ${size.tag}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("a Text template builds text from data, and the next step reads it as text", async ({
      page,
    }) => {
      // The whole journey, from an empty workflow to the next step's formula.
      test.setTimeout(120_000);
      await languageFeatures(page, ["text.concat", "text.join"]);
      const canvas = await openWorkflow(page, team);
      await startWithManualForm(page, canvas);
      const panel = await dataTransformation(
        page,
        canvas,
        "Add a step at the start",
      );
      await panel.option("Text template").click();
      const details = new StepDetailsPage(page);
      await expect(details.dialogFor("text-template")).toBeVisible();
      await expect(details.dialog.locator(".sd-subtitle")).toHaveText(
        "Transform · Text template",
      );
      await expect(
        details.dialog.locator(".sd-kind weave-icon"),
      ).toHaveAttribute("data-icon", "textTemplate");

      const field = details.field("value-text");
      const text = formulaText(field);
      await expect(fieldLine(details, "value-text")).toHaveText(
        "Type the text. Type {{ to insert data from earlier steps.",
      );
      await text.click();
      await page.keyboard.type("Hello {{ input.na", { delay: 20 });
      await expect(suggestions(page)).toBeVisible();
      await page.keyboard.press("Enter");
      await page.keyboard.type(" }} ", { delay: 20 });
      await expect(formulaBox(field)).toHaveAttribute(
        "data-text",
        "Hello {{ input.name }} ",
      );
      await page.keyboard.press("Tab");
      await expect(fieldLine(details, "value-text")).toHaveText("= Hello Ada");

      await addEmail(page, details, text);
      await expect(formulaBox(field)).toHaveAttribute(
        "data-text",
        "Hello {{ input.name }} {{ input.email }}",
      );
      await text.click();
      await caretToEnd(page);
      await page.keyboard.type(' {{ join(input.tags, ", ") }}', {
        delay: 15,
      });
      await expect(
        field.getByRole("region", { name: "Result of Text" }),
      ).toContainText("Hello Ada ada@example.test gold, vip");
      await page.keyboard.press("Tab");
      await expect(fieldLine(details, "value-text")).toHaveText(
        "= Hello Ada ada@example.test gold, vip",
      );
      await details.close();

      // The canvas names the step by what it makes.
      const tile = canvas.tile("text-template");
      await expect(tile.locator(".tile-icon")).toHaveAttribute(
        "data-icon",
        "textTemplate",
      );
      await expect(tile.locator(".tile-label span").first()).toHaveText(
        "Text template",
      );
      await expect(
        page.getByRole("button", {
          name: "text-template, Transform, Text template, step 1 of 1 in Main sequence",
          exact: true,
        }),
      ).toHaveCount(1);
      const steps = parse(await sourceText(page)).spec.steps;
      expect(steps).toEqual([
        {
          id: "text-template",
          kind: "transform",
          value: {
            op: {
              name: "concat",
              args: [
                { literal: "Hello " },
                { ref: "/input/name" },
                { literal: " " },
                { ref: "/input/email" },
                { literal: " " },
                {
                  op: {
                    name: "join",
                    args: [{ ref: "/input/tags" }, { literal: ", " }],
                  },
                },
              ],
            },
          },
        },
      ]);

      // The next step reads the text as text, and formulas list concat and join.
      await canvas.ready();
      const next = await dataTransformation(
        page,
        canvas,
        "Add a step after text-template",
      );
      await next.option("Transform").click();
      await expect(details.dialogFor("transform-1")).toBeVisible();
      const fields = details.field("value");
      await fields.getByRole("radio", { name: "Mapped", exact: true }).click();
      await fields
        .getByRole("button", { name: "Field menu for Fields" })
        .click();
      await page.getByRole("menuitem", { name: "Use data…" }).click();
      const picker = fields.getByRole("combobox", { name: "Fields" });
      await picker.focus();
      await page.keyboard.press("ArrowDown");
      const list = page.getByRole("listbox", { name: "Fields suggestions" });
      await expect(
        list
          .locator('.ref-combo-option[data-ref="/steps/text-template/output"]')
          .locator(".ref-combo-type"),
      ).toHaveText("Text");
      await expect(
        list
          .getByRole("group", { name: /^text-template/ })
          .locator(".ref-combo-group weave-icon"),
      ).toHaveAttribute("data-icon", "textTemplate");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await expect(list).toHaveCount(0);
      await replaceFormula(page, fields, "sum(1)");
      await expect(fields.locator(".param-line")).toContainText("Not applied");
      await expect(fields.locator(".param-line")).toContainText(
        "Formulas support exists, coalesce, contains, notContains, in, notIn, startsWith, endsWith, concat and join.",
      );
    });

    test("the Text field's hint shows at rest, never under the field while it is edited", async ({
      page,
    }) => {
      await languageFeatures(page, ["text.concat", "text.join"]);
      await openWorkflow(page, saved);
      const details = new StepDetailsPage(page);
      await setTestInput(page, details, { Name: "Ada" });
      await details.openWithKeyboard("greeting");
      const field = details.field("value-text");
      const line = fieldLine(details, "value-text");
      await expect(line).toHaveText(TEXT_HINT);
      // Edited, the Result panel speaks: no hint under the empty field, and
      // left as it was, the hint is back.
      await formulaText(field).click();
      await expect(line).toHaveAttribute("data-kind", "none");
      await page.keyboard.press("Tab");
      await expect(line).toHaveText(TEXT_HINT);
      // A whole template typed over the text: the Result panel shows what it
      // makes, and the line under the field says nothing until it is left.
      await replaceFormula(page, field, "Hi {{ input.name }}!");
      await expect(
        field.getByRole("region", { name: "Result of Text" }),
      ).toContainText("Hi Ada!");
      await expect(line).toHaveAttribute("data-kind", "none");
      await expect(line).toHaveText("");
      await page.keyboard.press("Tab");
      await expect(line).toHaveText("= Hi Ada!");
    });

    test("without text templates, Add a step says what the platform needs", async ({
      page,
    }) => {
      await languageFeatures(page, []);
      const canvas = await openWorkflow(page, team);
      await startWithManualForm(page, canvas, false);
      const panel = await dataTransformation(
        page,
        canvas,
        "Add a step at the start",
      );
      await expect(panel.option("Text template")).toHaveAttribute(
        "aria-disabled",
        "true",
      );
      await expect(panel.option("Text template")).toContainText(
        "Needs a platform with text templates (text.concat)",
      );
    });

    test("without text templates, {{ in a Title stays text and the field says why", async ({
      page,
    }) => {
      await languageFeatures(page, []);
      await openWorkflow(page, saved);
      const details = new StepDetailsPage(page);
      await details.openWithKeyboard("review");
      const field = details.field("title");
      const title = field.getByRole("textbox", { name: "Title" });
      await title.focus();
      await page.keyboard.press("End");
      await page.keyboard.type(" {{ name", { delay: 20 });
      await expect(title).toBeFocused();
      await expect(title).toHaveValue("Review request {{ name");
      await expect(
        field.getByRole("radio", { name: "Fixed", exact: true }),
      ).toBeChecked();
      await expect(suggestions(page)).toHaveCount(0);
      const line = fieldLine(details, "title");
      await expect(line).toHaveAttribute("data-kind", "warning");
      await expect(line).toContainText(BRACES_REASON);
      // On a short window too, the reason comes into view as it appears.
      await expect(line).toBeInViewport({ ratio: 1 });
      await expect(
        line.getByRole("button", { name: "Update the platform" }),
      ).toBeVisible();
      await expect(line).not.toHaveAttribute("role", "alert");
      await expect(title).not.toHaveAttribute("aria-invalid", "true");
      await expect(
        details.dialog.locator('.sr-only[aria-live="polite"]').first(),
      ).toHaveText(BRACES_REASON);
      // At rest the line stays, and the workflow keeps the braces as typed.
      await page.keyboard.press("Tab");
      await expect(line).toContainText(BRACES_REASON);
      await details.close();
      const review = parse(await sourceText(page)).spec.steps.find(
        (step: { id: string }) => step.id === "review",
      );
      expect(review.title).toEqual({ literal: "Review request {{ name" });
    });

    test("without text templates, a saved template shows its formula and the reason, never a result", async ({
      page,
    }) => {
      await languageFeatures(page, []);
      await openWorkflow(page, saved);
      const details = new StepDetailsPage(page);
      await setTestInput(page, details, { Name: "Ada" });
      await details.openWithKeyboard("notify-team");
      const field = details.field("title");
      await expect(formulaBox(field)).toHaveAttribute(
        "data-text",
        'concat("Hello ", input.name)',
      );
      const line = fieldLine(details, "title");
      await expect(line).toHaveAttribute("data-kind", "warning");
      await expect(line).toContainText(CONCAT_REASON);
      await expect(line.locator("code")).toHaveText("concat");
      await expect(line).not.toContainText("`");
      await expect(line).not.toContainText("=");
      await expect(
        line.getByRole("button", { name: "Update the platform" }),
      ).toBeVisible();
      // While it is edited, the Result panel says the same, never a value.
      await formulaText(field).click();
      const result = field.getByRole("region", { name: "Result of Title" });
      const message = result.locator(".formula-result-message");
      await expect(message).toHaveText(CONCAT_REASON);
      await expect(message).toHaveAttribute("data-tone", "warning");
      await expect(message.locator("code")).toHaveText("concat");
      await expect(result).not.toContainText("Hello Ada");
      // A backtick template typed here doesn't apply, and says why.
      await replaceFormula(page, field, "`Hi {{ input.name }}`");
      await expect(field.locator(".param-line")).toContainText("Not applied");
      await expect(field.locator(".param-line")).toContainText(
        "Text templates need a platform that supports them (text.concat).",
      );
    });

    test("with text templates but no joined lists, a saved join says what the platform needs", async ({
      page,
    }) => {
      await languageFeatures(page, ["text.concat"]);
      await openWorkflow(page, saved);
      const details = new StepDetailsPage(page);
      await details.openWithKeyboard("tags-line");
      const field = details.field("value-text");
      await expect(formulaBox(field)).toHaveAttribute(
        "data-text",
        'join(input.tags, ", ")',
      );
      const line = fieldLine(details, "value-text");
      await expect(line).toHaveAttribute("data-kind", "warning");
      await expect(line).toContainText(JOIN_REASON);
      await expect(line).not.toContainText("=");
    });
  });
