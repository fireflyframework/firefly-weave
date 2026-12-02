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
// File fields: a human task's form field of type File writes the host's own
// file reference schema, and a person answering a claimed task uploads the
// file in chunks and submits only its reference.
import { expect, test } from "@playwright/test";
import { parse } from "yaml";
import { openNewWorkflow } from "./canvas-po";
import { StepDetailsPage } from "./step-details-po";
import {
  allCapabilities,
  connected,
  selectChoice,
  sourceText,
} from "./support";

const fileSchema = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "id", "filename", "contentType", "sizeBytes", "sha256"],
  properties: {
    kind: { const: "weave/file", type: "string" },
    id: { type: "string", format: "uuid" },
    filename: { type: "string", minLength: 1, maxLength: 255 },
    contentType: { type: "string" },
    sizeBytes: { type: "integer", minimum: 0, maximum: 26214400 },
    sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
  },
};
for (const viewport of [
  { width: 1440, height: 900 },
  { width: 600, height: 500 },
]) {
  test.describe(`${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });
    test("a File form field uses the canonical host schema and offers no upload while designing", async ({
      page,
    }) => {
      await page.route("**/studio/contracts/file-reference", (route) =>
        route.fulfill({ json: fileSchema }),
      );
      const canvas = await openNewWorkflow(page);
      await canvas.addFirstStep("Custom form");
      const details = new StepDetailsPage(page);
      await details.dialog.getByRole("button", { name: "Add option" }).click();
      await details.dialog
        .getByRole("menu", { name: "Add option" })
        .getByRole("menuitem", { name: /^Form fields/ })
        .click();
      const form = details.field("form");
      await form.getByRole("button", { name: "Add field" }).click();
      await form.getByLabel("Field name").last().fill("invoice");
      await selectChoice(
        form.getByLabel("Type of “invoice”", { exact: true }),
        "file",
      );
      await expect(form.locator("input[type=file]")).toHaveCount(0);
      await details.close();
      const schema = parse(await sourceText(page)).spec.steps[0].formSchema
        .properties.invoice;
      expect(schema).toEqual(fileSchema);
    });
  });
}

test("a claimed human task uploads without environment file grants and submits only a reference", async ({
  page,
}) => {
  await connected(page, {
    capabilities: [...allCapabilities, "human_task.complete"],
  });
  const task = {
    id: "task-1",
    run_id: "run",
    node_id: "review",
    revision: 7,
    status: "claimed",
    claimant_id: "human",
    title: "Review receipt",
    decisions: ["approve"],
    form_schema: {
      type: "object",
      required: ["receipt"],
      properties: { receipt: fileSchema },
    },
  };
  await page.route("**/human-tasks?*", (route) =>
    route.fulfill({ json: { items: [task], next_cursor: null } }),
  );
  await page.route("**/human-tasks/task-1", (route) =>
    route.fulfill({ json: task }),
  );
  const calls: any[] = [];
  let file: any;
  await page.route("**/human-tasks/task-1/files/*", async (route) => {
    const body = route.request().postDataJSON();
    calls.push({ path: route.request().url(), body });
    if (route.request().url().endsWith("/create"))
      file = {
        ...body.file,
        id: "11111111-1111-4111-8111-111111111111",
        kind: "weave/file",
      };
    await route.fulfill({
      json: {
        file,
        state: route.request().url().endsWith("/finish")
          ? "ready"
          : "uploading",
        received_chunks: [],
        chunk_bytes: 262144,
      },
    });
  });
  let submitted: any;
  await page.route("**/human-tasks/task-1/complete", async (route) => {
    submitted = route.request().postDataJSON();
    await route.fulfill({
      json: { ...task, status: "completed", revision: 8 },
    });
  });
  await page.getByRole("button", { name: "My tasks", exact: true }).click();
  await page.locator(".resource-row").click();
  await page.getByLabel("Upload Receipt", { exact: true }).setInputFiles({
    name: "receipt.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("receipt"),
  });
  await expect(page.locator(".file-selected")).toContainText("receipt.txt");
  expect(calls.map((call) => call.path.split("/").at(-1))).toEqual([
    "create",
    "chunk",
    "finish",
  ]);
  expect(calls.every((call) => call.body.expected_revision === 7)).toBe(true);
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await page
    .locator(".decision-confirm")
    .getByRole("button", { name: "Approve", exact: true })
    .click();
  await expect.poll(() => submitted).toBeTruthy();
  expect(submitted.data.receipt).toEqual(file);
  expect(JSON.stringify(submitted)).not.toContain("contentBase64");
});
