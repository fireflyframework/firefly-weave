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
// Studio has one editor. A choice an older Studio stored, or an ?editor= in
// a link, opens the canvas like any other visit: the stored choice is
// removed, and the query is ignored. Settings shows Preferences only when it
// has something to set.
import { expect, test, type Page } from "@playwright/test";
import { RUN_IDS, openRunsTab, runsWorkflow } from "./runs-po";
import { allCapabilities, connected, newWorkflow, offline } from "./support";

test.use({ viewport: { width: 1440, height: 900 } });
const STORED_CHOICE = "ui:weave.editorNext";
const choice = (page: Page) =>
  page.evaluate((key) => localStorage.getItem(key), STORED_CHOICE);

test("a stored classic choice opens the canvas and is removed", async ({
  page,
}) => {
  await offline(page);
  await page.evaluate(
    (key) => localStorage.setItem(key, "false"),
    STORED_CHOICE,
  );
  await page.reload();
  await expect.poll(() => choice(page)).toBeNull();
  await newWorkflow(page);
  await expect(page.locator(".canvas-v2")).toBeVisible();
  await expect(page.locator(".palette-step")).toHaveCount(0);
});

for (const asked of ["classic", "next", "garbage"])
  test(`?editor=${asked} opens the canvas and keeps nothing`, async ({
    page,
  }) => {
    await offline(page);
    await page.goto(`/?editor=${asked}`);
    await newWorkflow(page);
    await expect(page.locator(".canvas-v2")).toBeVisible();
    await expect(page.locator(".palette-step")).toHaveCount(0);
    expect(await choice(page)).toBeNull();
  });

test("a run link with ?editor=classic still opens the run", async ({
  page,
}) => {
  const { runs } = await openRunsTab(page);
  const id = /\/workflows\/([^/]+)\/designer/.exec(
    new URL(page.url()).pathname,
  )![1];
  await page.route(`**/projects/*/drafts/${id}`, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({
          json: { id, revision: 1, document: runsWorkflow },
        })
      : route.fallback(),
  );
  await page.goto(
    `/workflows/${id}/designer?editor=classic&tab=runs&run=${RUN_IDS.failed}`,
  );
  await expect(runs.tabs.getByRole("tab", { name: "Runs" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(runs.canvas.locator(".run-header h2")).toHaveText(
    "Run 1c0d7f8a",
  );
});

test("working locally, Settings has no Preferences and its address opens Platforms", async ({
  page,
}) => {
  await offline(page);
  await page.goto("/settings/preferences");
  await expect(page.getByRole("tab", { name: "Platforms" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.getByRole("tab", { name: "Preferences" })).toHaveCount(0);
  await expect(page.getByRole("tabpanel", { name: "Platforms" })).toBeVisible();
  await expect(
    page.getByRole("heading", { level: 1, name: "Settings" }),
  ).toBeFocused();
  await expect(page.getByRole("switch")).toHaveCount(0);
});

test("signed in, Preferences holds the alert address and no editor switch", async ({
  page,
}) => {
  await connected(page, { capabilities: allCapabilities });
  await page.goto("/settings/preferences");
  await expect(page.getByRole("tab", { name: "Preferences" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const panel = page.getByRole("tabpanel", { name: "Preferences" });
  await expect(
    panel.getByRole("region", { name: "My alert address" }),
  ).toBeVisible();
  await expect(panel.getByRole("heading", { name: "Editor" })).toHaveCount(0);
  await expect(page.getByRole("switch")).toHaveCount(0);
});
