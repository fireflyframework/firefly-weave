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
import { test, expect, type Page } from "@playwright/test";
import { parse } from "yaml";
import { offline, newWorkflow, sourceText, expectHitTarget } from "./support";
import { DesignerPage } from "./designer-po";
import { StepDetailsPage } from "./step-details-po";
import { expectInViewport } from "./ux-assertions";

/** An offline workflow whose one step uses the first of `count` connection slots; its Connection field in step details. */
async function slotChoice(page: Page, count: number) {
  await offline(page);
  await newWorkflow(page);
  const connections = Object.fromEntries(
    Array.from({ length: count }, (_, i) => [
      `connection-${String(i + 1).padStart(2, "0")}`,
      { connector: "example@1.0.0", required: false },
    ]),
  );
  const workflow = {
    apiVersion: "weave/v1alpha1",
    kind: "Workflow",
    metadata: { name: "choices", version: "1.0.0" },
    spec: {
      inputSchema: { type: "object" },
      outputSchema: {},
      connections,
      steps: [
        {
          id: "call",
          kind: "action",
          uses: "example.run@1.0.0",
          connection: "connection-01",
          with: { literal: {} },
        },
      ],
      output: { literal: {} },
    },
  };
  const designer = new DesignerPage(page);
  await designer.setSource(JSON.stringify(workflow));
  await designer.selectStep("call");
  const field = new StepDetailsPage(page).dialog.getByRole("combobox", {
    name: "Connection",
    exact: true,
  });
  await field.scrollIntoViewIfNeeded();
  return field;
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 600, height: 500 },
]) {
  test.describe(`Themed choices at ${viewport.width}`, () => {
    test.use({ viewport });
    test("connection choice searches, pages, stays visible and writes the slot name", async ({
      page,
    }) => {
      const field = await slotChoice(page, 16);
      await field.click();
      const list = page.getByRole("listbox", {
        name: "Connection options",
        exact: true,
      });
      await expectInViewport(list, 8);
      await field.press("Home");
      const first = await field.getAttribute("aria-activedescendant");
      await field.press("PageDown");
      await expect(field).not.toHaveAttribute("aria-activedescendant", first!);
      const middle = await field.getAttribute("aria-activedescendant");
      expect(middle).not.toMatch(/option-16$/);
      await field.fill("connection-12");
      await expect(list.getByRole("option")).toHaveCount(1);
      await expectHitTarget(list.getByRole("option"));
      await field.press("Enter");
      await expect(list).toBeHidden();
      await expect(field).toHaveValue("connection-12");
      await new StepDetailsPage(page).close();
      expect(parse(await sourceText(page)).spec.steps[0].connection).toBe(
        "connection-12",
      );
    });
  });
}

test.describe("Themed choices in forced colors", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  // Forced colors drop the accent fill that marks the active option, so a
  // keyboard user needs a mark the system colors keep.
  test("the option Enter would choose has an outline the others don't", async ({
    page,
  }) => {
    await page.emulateMedia({ forcedColors: "active" });
    const field = await slotChoice(page, 3);
    await field.click();
    // The list opens on the chosen slot; ArrowDown moves to the next one.
    await expect(field).toHaveAttribute("aria-activedescendant", /option/);
    const chosen = (await field.getAttribute("aria-activedescendant"))!;
    await field.press("ArrowDown");
    await expect(field).not.toHaveAttribute("aria-activedescendant", chosen);
    const active = (await field.getAttribute("aria-activedescendant"))!;
    const outline = (id: string) =>
      page
        .locator(`[id="${id}"]`)
        .evaluate((option) => getComputedStyle(option).outlineStyle);
    expect(await outline(active)).toBe("solid");
    expect(await outline(chosen)).toBe("none");
  });
});
