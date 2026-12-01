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
// A configured integration step survives YAML and JSON export, re-import and
// a draft save without losing or reshaping any value, and step details show
// every value again after each import.
import { readFile } from "node:fs/promises";
import { test, expect, type Page, type Download } from "@playwright/test";
import { parse, stringify } from "yaml";
import { CanvasPage } from "./canvas-po";
import {
  openConnectedFixture,
  StepDetailsPage,
  yamlFile,
} from "./step-details-po";
import { command, selectChoice, showView, sourceText } from "./support";

const definition = {
  apiVersion: "weave/v1alpha1",
  kind: "Workflow",
  metadata: { name: "integration-round-trip", version: "1.0.0" },
  spec: {
    inputSchema: { type: "object" },
    outputSchema: {},
    connections: {
      orders: { connector: "weave-postgresql@1.0.0", required: true },
    },
    steps: [
      {
        id: "lookup",
        kind: "action",
        uses: "sql.lookup@1.0.0",
        with: {
          literal: {
            parameters: { customerId: "customer-104", region: "us" },
            limit: 25,
            mode: "safe",
            label: "Quarterly review",
            tags: ["priority"],
            dryRun: true,
            options: { retries: 2 },
          },
        },
        connection: "orders",
      },
    ],
    output: { literal: {} },
  },
};

async function exported(page: Page, trigger: () => Promise<void>) {
  const downloads: Download[] = [];
  const listener = (download: Download) => downloads.push(download);
  page.on("download", listener);
  await trigger();
  await expect.poll(() => downloads.length).toBe(2);
  page.off("download", listener);
  const files: Record<string, string> = {};
  for (const download of downloads)
    files[download.suggestedFilename()] = await readFile(
      (await download.path())!,
      "utf8",
    );
  return files;
}
async function reimport(page: Page, name: string, content: string) {
  // A platform draft saves itself on the way out, so leaving asks nothing.
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.locator("weave-home-dashboard input[type=file]").setInputFiles({
    name,
    mimeType: name.endsWith(".json") ? "application/json" : "text/yaml",
    buffer: Buffer.from(content),
  });
  await new CanvasPage(page).ready();
}
/** Step details show each configured value, with nothing left to apply. */
async function expectConfigured(page: Page) {
  const details = new StepDetailsPage(page);
  await details.open("lookup");
  const dialog = details.dialogFor("lookup");
  await expect(
    dialog.getByRole("combobox", { name: "Action", exact: true }),
  ).toHaveValue(/sql\.lookup/);
  await expect(
    dialog.getByRole("textbox", { name: /^Customer ID/ }),
  ).toHaveValue("customer-104");
  await expect(
    dialog
      .getByRole("combobox", { name: "Dry run", exact: true })
      .locator("option:checked"),
  ).toHaveText("Yes");
  // What the panel shows, in its text and in its boxes.
  const shown = await dialog
    .locator(".sd-tabpanel:not([hidden])")
    .evaluate((panel: HTMLElement) =>
      [
        panel.innerText,
        ...[...panel.querySelectorAll("input, textarea")].map(
          (box) => (box as HTMLInputElement).value,
        ),
      ].join("\n"),
    );
  for (const value of [
    "us",
    "25",
    "safe",
    "Quarterly review",
    "priority",
    "retries",
  ])
    expect(shown).toContain(value);
  await expect(dialog.getByText("Not applied")).toHaveCount(0);
  await details.close();
}

test("integration configuration survives YAML and JSON export, import and draft save", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openConnectedFixture(
    page,
    yamlFile("integration-round-trip.yaml", stringify(definition)),
  );
  await expectConfigured(page);

  const yamlFiles = await exported(page, () => command(page, "Save to file"));
  const yamlSource = yamlFiles["integration-round-trip.yaml"];
  expect(yamlSource).toContain("customerId: customer-104");
  expect(Object.keys(yamlFiles)).toContain(
    "integration-round-trip.canvas.json",
  );
  expect(parse(yamlSource)).toEqual(definition);

  await showView(page, "Source");
  await selectChoice(page.getByLabel("Source format", { exact: true }), "json");
  await showView(page, "Designer");
  const jsonFiles = await exported(page, () => command(page, "Save to file"));
  const jsonSource = jsonFiles["integration-round-trip.json"];
  expect(JSON.parse(jsonSource)).toEqual(definition);

  await reimport(page, "integration-round-trip.yaml", yamlSource);
  await expectConfigured(page);
  expect(parse(await sourceText(page))).toEqual(definition);

  await reimport(page, "integration-round-trip.json", jsonSource);
  await expectConfigured(page);
  expect(JSON.parse(await sourceText(page))).toEqual(definition);

  let saved: { document: unknown } | null = null;
  await page.route("**/projects/project/drafts/*", (r) => {
    saved = r.request().postDataJSON();
    return r.fulfill({
      json: { id: "draft", revision: 1, document: saved!.document },
    });
  });
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect.poll(() => saved).not.toBeNull();
  expect(saved!.document).toEqual(definition);
  await expect(page.locator(".editor-identity .status-chip")).toHaveText(
    /^Saved \d{2}:\d{2}$/,
  );
});
