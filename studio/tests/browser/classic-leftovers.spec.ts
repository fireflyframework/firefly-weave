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
// What a person made before Studio had one editor still opens and saves:
// layout files and local drafts with lane positions open on the canvas with
// every step, and Save to file writes the canvas file. When the code the
// editor needs can't load, the designer says so, and Try again reloads
// Studio once it answers, so the workflow opens.
import {
  expect,
  test,
  type Download,
  type Page,
  type Route,
} from "@playwright/test";
import { readFile } from "node:fs/promises";
import { stringify } from "yaml";
import { CanvasPage, openStoredWorkflow } from "./canvas-po";
import { executions } from "./execute-po";
import { hasPython, localAuthoring } from "./local-authoring";
import { command, offline } from "./support";

test.use({ viewport: { width: 1440, height: 900 } });

const STEPS = ["check-customer", "score", "notify"];
const workflow = stringify({
  apiVersion: "weave/v1alpha1",
  kind: "Workflow",
  metadata: { name: "order-intake", version: "1.0.0" },
  spec: {
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    steps: STEPS.map((id) => ({
      id,
      kind: "transform",
      value: { ref: "/input" },
    })),
    output: { literal: {} },
  },
});
/** A layout file the classic designer wrote, with keys that would reach a prototype if spread. */
const classicLayout = `{
  "draftId": "d-1",
  "draftRevision": 3,
  "schemaVersion": 1,
  "semanticDigest": "abc",
  "revision": 4,
  "positions": {
    "check-customer": { "x": 400, "y": 80 },
    "score": { "x": 400, "y": 240 },
    "notify": { "x": 400, "y": 400 }
  },
  "viewport": { "x": 12, "y": 34, "zoom": 0.8 },
  "__proto__": { "polluted": "yes" },
  "constructor": { "prototype": { "polluted": "yes" } }
}`;
const file = (name: string, content: string) => ({
  name,
  mimeType: name.endsWith(".json") ? "application/json" : "application/yaml",
  buffer: Buffer.from(content),
});
const polluted = (page: Page) =>
  page.evaluate(() => ({
    plain: ({} as Record<string, unknown>)["polluted"] ?? null,
    keys: Object.getOwnPropertyNames(Object.prototype).sort().join(","),
  }));
/** Save to file, then the files it wrote, by name. */
async function saved(page: Page, count: number) {
  const downloads: Download[] = [];
  const listener = (download: Download) => downloads.push(download);
  page.on("download", listener);
  await command(page, "Save to file");
  await expect.poll(() => downloads.length).toBe(count);
  page.off("download", listener);
  const files: Record<string, string> = {};
  for (const download of downloads)
    files[download.suggestedFilename()] = await readFile(
      (await download.path())!,
      "utf8",
    );
  return files;
}

test("a classic layout file opens every step on the canvas, touches no prototype, and saves as a canvas file", async ({
  page,
}) => {
  await offline(page);
  const before = await polluted(page);
  await page
    .getByLabel("Choose a workflow file")
    .setInputFiles([
      file("order-intake.layout.json", classicLayout),
      file("order-intake.yaml", workflow),
    ]);
  const canvas = new CanvasPage(page);
  await canvas.ready();
  for (const id of STEPS) await expect(canvas.tile(id)).toBeVisible();
  expect(await polluted(page)).toEqual(before);
  expect(before.plain).toBeNull();
  const files = await saved(page, 2);
  expect(Object.keys(files).sort()).toEqual([
    "order-intake.canvas.json",
    "order-intake.yaml",
  ]);
  // Only what the canvas file holds: no positions, draft or prototype keys.
  expect(
    Object.keys(JSON.parse(files["order-intake.canvas.json"])).sort(),
  ).toEqual(["kind", "schemaVersion", "semanticDigest", "viewport"]);
});

test("a local draft saved with lane positions opens every step on the canvas", async ({
  page,
}) => {
  const canvas = await openStoredWorkflow(page, {
    id: "classic-draft",
    source: workflow,
    layout: JSON.parse(classicLayout),
  });
  for (const id of STEPS) await expect(canvas.tile(id)).toBeVisible();
  expect((await polluted(page)).plain).toBeNull();
  const files = await saved(page, 2);
  expect(Object.keys(files).sort()).toEqual([
    "order-intake.canvas.json",
    "order-intake.yaml",
  ]);
});

/**
 * Refuses the test data tools' chunk, the one module exporting testDataOps,
 * while `failing` is set. `refused` counts the refusals.
 */
async function refuseEditorCode(page: Page) {
  const state = { failing: true, refused: 0 };
  await page.route(/\.m?js(\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    if (state.failing && /export\s*\{[^}]*\btestDataOps\b/.test(body)) {
      state.refused++;
      return route.fulfill({ status: 500, body: "" });
    }
    return route.fulfill({ response, body });
  });
  return state;
}
const LOAD_FAILED =
  "Studio couldn't load what the editor needs. Check that Weave Studio is still running, then try again. Try again";

/**
 * Counts the page's loads from now on: Try again reloads Studio, because a
 * browser that failed to load a module keeps that failure for the page's
 * life (WebKit, Firefox and older Chromium never fetch it again).
 */
function loads(page: Page) {
  const seen = { count: 0 };
  page.on("load", () => seen.count++);
  return seen;
}
/** After the reload Studio shows Workflows: the file opens again from Home. */
async function openAgain(page: Page) {
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: "Home", exact: true })
    .click();
  await page
    .getByLabel("Choose a workflow file")
    .setInputFiles([file("order-intake.yaml", workflow)]);
}

test("when the code the editor needs can't load, the designer says so, and Try again reloads Studio to open it and execute", async ({
  page,
}) => {
  test.skip(!hasPython, "Create the Python development environment first.");
  const calls = await localAuthoring(page);
  const code = await refuseEditorCode(page);
  await offline(page);
  await page
    .getByLabel("Choose a workflow file")
    .setInputFiles([file("order-intake.yaml", workflow)]);
  const failed = page.locator(".designer-load-failed");
  await expect(failed).toHaveText(LOAD_FAILED, { useInnerText: true });
  expect(code.refused).toBeGreaterThan(0);
  // One place says it: no toast tells the person to reload instead.
  await expect(page.locator(".toast")).toHaveCount(0);
  code.failing = false;
  const reloads = loads(page);
  await failed.getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => reloads.count).toBe(1);
  await openAgain(page);
  const canvas = new CanvasPage(page);
  await canvas.ready();
  await page
    .getByRole("toolbar", { name: "Workflow commands" })
    .getByRole("button", { name: "Execute workflow", exact: true })
    .click();
  await expect.poll(() => executions(calls).length).toBe(1);
  await expect(
    page.getByRole("region", { name: "Run log" }).locator(".run-log-status"),
  ).toHaveText("Completed · 3 steps");
});

test("when Studio doesn't answer, Try again keeps the page and the notice comes back, and once it answers Try again reloads Studio to open it", async ({
  page,
}) => {
  const code = await refuseEditorCode(page);
  await offline(page);
  await page
    .getByLabel("Choose a workflow file")
    .setInputFiles([file("order-intake.yaml", workflow)]);
  const failed = page.locator(".designer-load-failed");
  await expect(failed).toHaveText(LOAD_FAILED, { useInnerText: true });
  // Studio stopped: Try again asks it, gets no answer, and says so again
  // without reloading into the browser's own error page.
  const asked = { count: 0 };
  const stopped = (route: Route) => {
    asked.count++;
    return route.abort("connectionrefused");
  };
  await page.route("**/studio/session", stopped);
  const reloads = loads(page);
  await failed.getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => asked.count).toBe(1);
  await expect(failed).toHaveText(LOAD_FAILED, { useInnerText: true });
  await expect(page.locator(".designer-loading[role=status]")).toHaveCount(0);
  await expect(page.locator(".toast")).toHaveCount(0);
  expect(reloads.count).toBe(0);
  // Studio answers again: Try again reloads it, and the workflow opens.
  await page.unroute("**/studio/session", stopped);
  code.failing = false;
  await failed.getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => reloads.count).toBe(1);
  await openAgain(page);
  await new CanvasPage(page).ready();
});

test("the shortcuts sheet lists only the canvas's keys, and Ctrl/Cmd+0 resets the canvas zoom", async ({
  page,
}) => {
  await offline(page);
  await page
    .getByLabel("Choose a workflow file")
    .setInputFiles([file("order-intake.yaml", workflow)]);
  const canvas = new CanvasPage(page);
  await canvas.ready();
  await canvas.tileBody("check-customer").click();
  await page.keyboard.press("?");
  const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText("Fit view");
  for (const classic of [
    "Edit the focused step in the inspector",
    "Stop moving a step, or close the inspector",
    "Zoom to 100%",
  ])
    await expect(sheet).not.toContainText(classic);
  await sheet.getByRole("button", { name: "Done" }).click();
  await canvas.tileBody("check-customer").click();
  await page.keyboard.press("+");
  await expect.poll(() => canvas.zoomPercent()).not.toBe(100);
  await page.keyboard.press("ControlOrMeta+0");
  await expect.poll(() => canvas.zoomPercent()).toBe(100);
});

test("a workflow output problem opens End's step details on its result", async ({
  page,
}) => {
  await offline(page);
  // Studio's own check reports a warning on the workflow's result.
  await page.route("**/studio/local/validate", (route) =>
    route.fulfill({
      json: {
        validationOk: true,
        errorCount: 0,
        partial: true,
        artifact: null,
        diagnostics: [
          {
            code: "WV-COMP-UNKNOWN_COMPATIBILITY",
            severity: "warning",
            path: "/spec/output",
            message: "Output compatibility is unknown.",
          },
        ],
      },
    }),
  );
  await page
    .getByLabel("Choose a workflow file")
    .setInputFiles([file("order-intake.yaml", workflow)]);
  await new CanvasPage(page).ready();
  const problems = page.getByRole("region", { name: "Compiler diagnostics" });
  const toggle = problems.getByRole("button", { name: "Diagnostics" });
  if ((await toggle.getAttribute("aria-expanded")) !== "true")
    await toggle.click();
  await problems
    .getByRole("button", { name: /Workflow settings · Workflow output/ })
    .click();
  const details = page.getByRole("dialog", { name: /^Step details: End/ });
  await expect(details).toBeVisible();
  await expect(
    page.getByRole("dialog", { name: "Workflow settings" }),
  ).toHaveCount(0);
  // Focus lands in the workflow's result, in End's parameters.
  await expect(
    details
      .getByRole("region", { name: "Parameters" })
      .getByRole("group", { name: "Result fields" })
      .locator(":focus"),
  ).toHaveCount(1);
});
