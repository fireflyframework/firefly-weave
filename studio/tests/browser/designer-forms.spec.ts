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
// Forms send exactly what the platform accepts (required yes/no answers,
// never a secret), a human task's form is designed field by field, and a
// rich schema form fits a phone. Step details' own field editors are covered
// in step-forms.spec.ts and step-mapping.spec.ts.
import { test, expect } from "@playwright/test";
import { parse } from "yaml";
import {
  allCapabilities,
  connected,
  selectChoice,
  sourceText,
} from "./support";
import { openNewWorkflow } from "./canvas-po";
import { StepDetailsPage } from "./step-details-po";

const workflow = (steps: unknown[], inputSchema: object = { type: "object" }) =>
  JSON.stringify({
    apiVersion: "weave/v1alpha1",
    kind: "Workflow",
    metadata: { name: "forms", version: "1.0.0" },
    spec: {
      inputSchema,
      outputSchema: { type: "object" },
      steps,
      output: { literal: {} },
    },
  });

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 600, height: 500 },
])
  test.describe(`${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test("a human task sends false for an untouched required yes/no and no secret", async ({
      page,
    }) => {
      await connected(page, {
        capabilities: [...allCapabilities, "human_task.complete"],
      });
      const task = {
        id: "task-1",
        run_id: "run",
        node_id: "review",
        revision: 1,
        status: "claimed",
        claimant_id: "human",
        title: "Review the order",
        decisions: ["approve"],
        form_schema: {
          type: "object",
          required: ["confirmed"],
          properties: {
            confirmed: { type: "boolean", title: "Confirmed" },
            notify: { type: "boolean", title: "Notify the customer" },
            pin: { type: "string", title: "PIN", writeOnly: true },
          },
        },
      };
      await page.route("**/human-tasks?*", (r) =>
        r.fulfill({ json: { items: [task], next_cursor: null } }),
      );
      await page.route("**/human-tasks/task-1", (r) =>
        r.fulfill({ json: task }),
      );
      const sent: Record<string, unknown>[] = [];
      await page.route("**/human-tasks/task-1/complete", (r) => {
        sent.push(r.request().postDataJSON());
        return r.fulfill({ json: { ...task, status: "completed" } });
      });
      await page.getByRole("button", { name: "My tasks", exact: true }).click();
      await page.locator(".resource-row").click();
      const confirmed = page.getByRole("checkbox", { name: /^Confirmed/ });
      await expect(confirmed).not.toBeChecked();
      // An optional yes/no answer can stay unset (absent is not "No").
      await expect(
        page.getByLabel(/^Notify the customer(\s*\(optional\))?$/),
      ).toHaveAttribute("data-value", "");
      await expect(page.locator(".human-decision-form")).toContainText(
        "Secret: Studio never enters, sends or stores this value.",
      );
      await expect(page.getByRole("textbox", { name: "PIN" })).toHaveCount(0);
      await page.getByRole("button", { name: "Approve", exact: true }).click();
      // Deciding asks once, inline.
      await page
        .locator(".decision-confirm")
        .getByRole("button", { name: "Approve", exact: true })
        .click();
      await expect.poll(() => sent.length).toBe(1);
      expect(sent[0]["data"]).toEqual({ confirmed: false });
    });

    test("a human task's form is designed field by field", async ({ page }) => {
      const canvas = await openNewWorkflow(page);
      // The new step's details open on insert.
      await canvas.addFirstStep("Custom form");
      const details = new StepDetailsPage(page);
      // The form's fields are an option of the human task.
      await details.dialog.getByRole("button", { name: "Add option" }).click();
      await details.dialog
        .getByRole("menu", { name: "Add option" })
        .getByRole("menuitem", { name: /^Form fields/ })
        .click();
      const form = details.field("form");
      await form.getByRole("button", { name: "Add field" }).click();
      await form.getByLabel("Field name").last().fill("comment");
      await details.close();
      const step = parse(await sourceText(page)).spec.steps[0];
      expect(step.formSchema.properties.comment).toEqual({ type: "string" });
    });
  });

test.describe("360x640", () => {
  test.use({ viewport: { width: 360, height: 640 } });

  test("a rich schema form fits a phone-width dialog without sideways scrolling", async ({
    page,
  }) => {
    await connected(page);
    const versionId = "55555555-5555-4555-8555-555555555555";
    const environment =
      "**/studio/api/api/v1/tenants/tenant/projects/project/environments/development";
    await page.route(`${environment}/activations?*`, (r) =>
      r.fulfill({
        json: {
          items: [
            {
              id: "act-1",
              name: "orders",
              revision: 1,
              request: { version_id: versionId },
            },
          ],
          next_cursor: null,
        },
      }),
    );
    await page.route(`**/projects/project/workflows/${versionId}/export`, (r) =>
      r.fulfill({
        json: {
          document: JSON.parse(
            workflow([], {
              type: "object",
              required: ["customerId", "urgent"],
              properties: {
                customerId: { type: "string", format: "uuid" },
                urgent: { type: "boolean" },
                deliverAt: { type: "string", format: "date-time" },
                labels: {
                  type: "object",
                  additionalProperties: { type: "string" },
                },
                lines: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      sku: { type: "string" },
                      quantity: { type: "integer" },
                    },
                  },
                },
                note: { type: ["string", "null"] },
              },
            }),
          ),
        },
      }),
    );
    await page.getByRole("button", { name: "Runs", exact: true }).click();
    await page.getByRole("button", { name: "Start run", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Start a run" });
    await selectChoice(
      dialog.getByLabel("Version to run", { exact: true }),
      "act-1",
    );
    await expect(dialog.getByLabel(/^Customer ID/)).toBeVisible();
    await dialog.getByRole("button", { name: "Add Labels entry" }).click();
    await dialog.getByRole("button", { name: "Add Lines item" }).click();
    await expect(dialog.getByLabel(/^Quantity/)).toBeVisible();
    const overflow = await dialog.evaluate((element) => {
      const panel = element.closest(".modal-panel") ?? element;
      return [...panel.querySelectorAll<HTMLElement>("*")]
        .filter((node) => node.getBoundingClientRect().right > 360 + 0.5)
        .map((node) => `${node.tagName}.${node.className}`)
        .slice(0, 5);
    });
    expect(overflow).toEqual([]);
  });
});
