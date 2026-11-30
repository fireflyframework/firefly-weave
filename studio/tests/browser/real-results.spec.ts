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
// What a step's real result looks like in step details: where it came from,
// why the platform left an output out, how a failed run ended, files it
// returned, and that it stays in memory until Pin output keeps it as test data
// from that run.
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  PRODUCTION,
  bindable,
  connectionSelect,
  crmWorkflow,
  keptOnThisComputer,
  openConnected,
} from "./connections-po";
import {
  RUN_ID,
  accepted,
  executeIn,
  output,
  routeStepTests,
  sent,
  succeeded,
  view,
} from "./step-tests-po";
import { allCapabilities } from "./support";

test.use({ viewport: { width: 1440, height: 900 } });

async function executed(page: Page, last: unknown, capabilities?: string[]) {
  const console: string[] = [];
  page.on("console", (message) => console.push(message.text()));
  const { details } = await openConnected(
    page,
    {
      bindable: { [PRODUCTION]: [bindable(1)] },
      ...(capabilities ? { capabilities } : {}),
    },
    crmWorkflow(
      {},
      { with: { object: { customerId: { literal: "c-1042" } } } },
    ),
  );
  const steps = await routeStepTests(page, {
    starts: [{ status: 202, json: accepted }],
    views: [view(), last],
  });
  await details.open("crm-lookup");
  await connectionSelect(details).click();
  await page
    .getByRole("listbox", { name: "Connection options" })
    .getByRole("option")
    .filter({ hasText: /^acme-crm-1/ })
    .click();
  await (await executeIn(details, "Production")).click();
  await sent(steps, 1);
  return { details, steps, console };
}

test("a real result shows where it came from and can be pinned", async ({
  page,
}) => {
  const { details, steps } = await executed(
    page,
    succeeded({ name: "Ana", open: 2 }),
  );
  const pane = output(details);
  await expect(pane).toContainText(
    `From Production · run ${RUN_ID.slice(0, 8)}`,
  );
  await pane.getByRole("button", { name: "Pin output" }).click();
  await expect(pane).toContainText("Pinned");
  await expect
    .poll(
      () =>
        steps.documents.find((request) =>
          (request.postData() ?? "").includes('"test-call"'),
        ),
      { timeout: 15_000 },
    )
    .toBeTruthy();
  const saved = steps.documents.find((request) =>
    (request.postData() ?? "").includes('"test-call"'),
  )!;
  expect(saved.url()).toMatch(/\/studio\/test-data$/);
  const document = (
    saved.postDataJSON() as { document: { pins: Record<string, unknown> } }
  ).document;
  expect(document.pins["crm-lookup"]).toMatchObject({
    output: { name: "Ana", open: 2 },
    source: "test-call",
    runId: RUN_ID,
    runEnvironmentId: PRODUCTION,
  });
});

test("Edit output on a real result keeps its run, edited or not", async ({
  page,
}) => {
  const { details, steps } = await executed(
    page,
    succeeded({ name: "Ana", open: 2 }),
  );
  const pane = output(details);
  await expect(pane).toContainText(
    `From Production · run ${RUN_ID.slice(0, 8)}`,
  );
  await pane.getByRole("button", { name: "Edit output" }).click();
  const editor = pane.locator(".output-editor-field .cm-content");
  await expect(editor).toBeFocused();
  await expect(editor).toContainText('"Ana"');
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await page.keyboard.insertText('{"name": "Ana B.", "open": 2}');
  await pane.getByRole("button", { name: "Save" }).click();
  await expect(pane).toContainText("Pinned");
  const pinned = () =>
    steps.documents.find((request) =>
      (request.postData() ?? "").includes("Ana B."),
    );
  await expect.poll(pinned, { timeout: 15_000 }).toBeTruthy();
  const document = (
    pinned()!.postDataJSON() as { document: { pins: Record<string, unknown> } }
  ).document;
  expect(document.pins["crm-lookup"]).toMatchObject({
    output: { name: "Ana B.", open: 2 },
    source: "test-call",
    runId: RUN_ID,
    runEnvironmentId: PRODUCTION,
  });
});

test("Edit output on a pinned real result keeps its run", async ({ page }) => {
  const { details, steps } = await executed(
    page,
    succeeded({ name: "Ana", open: 2 }),
  );
  const pane = output(details);
  await expect(pane).toContainText(
    `From Production · run ${RUN_ID.slice(0, 8)}`,
  );
  await pane.getByRole("button", { name: "Pin output" }).click();
  await expect(pane).toContainText("Pinned");
  await pane.getByRole("button", { name: "Edit output" }).click();
  const editor = pane.locator(".output-editor-field .cm-content");
  await expect(editor).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await page.keyboard.insertText('{"name": "Ana C.", "open": 3}');
  await pane.getByRole("button", { name: "Save" }).click();
  const pinned = () =>
    steps.documents.find((request) =>
      (request.postData() ?? "").includes("Ana C."),
    );
  await expect.poll(pinned, { timeout: 15_000 }).toBeTruthy();
  const document = (
    pinned()!.postDataJSON() as { document: { pins: Record<string, unknown> } }
  ).document;
  expect(document.pins["crm-lookup"]).toMatchObject({
    output: { name: "Ana C.", open: 3 },
    source: "test-call",
    runId: RUN_ID,
    runEnvironmentId: PRODUCTION,
  });
});

test("an output the platform left out says why", async ({ page }) => {
  const { details } = await executed(
    page,
    succeeded(null, { omitted: "classified_secret" }),
  );
  const pane = output(details);
  await expect(pane).toContainText("This output is classified as secret.");
  await expect(
    pane.getByRole("button", { name: "Pin output" }),
  ).toHaveAttribute("aria-disabled", "true");
});

/**
 * A real run that ended without output: the notice says why, no "No output
 * yet" contradicts it, and one row offers Execute step and Set test output.
 */
async function endedWithoutOutput(pane: Locator, failed: boolean) {
  const notice = pane.locator(".pane-real-notice");
  if (failed)
    await expect(notice).toContainText("A failed step returns no output.");
  else
    await expect(notice).not.toContainText("A failed step returns no output.");
  await expect(pane).not.toContainText("No output yet");
  await expect(pane).not.toContainText("Execute this step to see its output.");
  await expect(
    pane.getByRole("button", { name: "Generate sample" }),
  ).toHaveCount(0);
  const execute = pane.getByRole("button", { name: "Execute step" });
  const set = pane.getByRole("button", { name: "Set test output" });
  await expect(execute).toBeVisible();
  await expect(set).toBeVisible();
  const [a, b] = [(await execute.boundingBox())!, (await set.boundingBox())!];
  expect(Math.abs(a.y - b.y)).toBeLessThan(2);
}

test("a failed test says so", async ({ page }) => {
  const { details } = await executed(
    page,
    view({
      status: "failed",
      // As the platform reports a failed step: WV-STEP-<code> and its generic message.
      error: {
        code: "WV-STEP-HTTP_STATUS",
        message: "The step failed: HTTP_STATUS.",
      },
      ended_at: "2026-11-17T10:00:02Z",
    }),
  );
  await expect(output(details)).toContainText(
    "crm-lookup failed in Production: HTTP_STATUS.",
  );
  await expect(output(details)).not.toContainText(
    "The step failed: HTTP_STATUS.",
  );
  await endedWithoutOutput(output(details), true);
});

test("a timed-out test says so", async ({ page }) => {
  const { details } = await executed(
    page,
    view({ status: "timed_out", ended_at: "2026-11-17T10:00:30Z" }),
  );
  await expect(output(details)).toContainText(
    "crm-lookup didn't finish in Production within 30 s.",
  );
  await endedWithoutOutput(output(details), true);
});

test("a canceled test says so, with no empty output under it", async ({
  page,
}) => {
  const { details } = await executed(
    page,
    view({ status: "cancelled", ended_at: "2026-11-17T10:00:04Z" }),
  );
  await expect(output(details)).toContainText("Canceled.");
  await endedWithoutOutput(output(details), false);
});

test("a real result isn't kept anywhere until pinned", async ({ page }) => {
  const { details, console } = await executed(
    page,
    succeeded({ name: "REAL-RESULT-5d1", open: 1 }),
  );
  await expect(output(details)).toContainText("REAL-RESULT-5d1");
  await details.close();
  await expect
    .poll(async () => keptOnThisComputer(page))
    .not.toContain("REAL-RESULT-5d1");
  const databases = await page.evaluate(async () => {
    const names = (await indexedDB.databases?.()) ?? [];
    return names.map((db) => db.name ?? "");
  });
  expect(databases.join(" ")).not.toContain("REAL-RESULT-5d1");
  expect(page.url()).not.toContain("REAL-RESULT-5d1");
  expect(console.join("\n")).not.toContain("REAL-RESULT-5d1");
  await page.reload();
  expect(await keptOnThisComputer(page)).not.toContain("REAL-RESULT-5d1");
});

test("a file in a real result can be downloaded", async ({ page }) => {
  const invoice = {
    kind: "weave/file",
    id: "8e1f0c4a-1111-4222-8333-444455556666",
    filename: "invoice.pdf",
    contentType: "application/pdf",
    sizeBytes: 122_880,
    sha256: "ab".repeat(32),
  };
  const { details } = await executed(page, succeeded({ attachment: invoice }), [
    ...allCapabilities,
    "compile",
    "step.test",
    "file.read",
  ]);
  const pane = output(details);
  await expect(pane).toContainText(
    "attachment · invoice.pdf · 120 KiB · application/pdf",
  );
  await expect(
    pane.getByRole("button", { name: "Download invoice.pdf" }),
  ).toBeVisible();
});
