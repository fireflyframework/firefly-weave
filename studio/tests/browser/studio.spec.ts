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
import { insertStep, sourceText, tokenColor } from "./support";
import { test, expect } from "@playwright/test";
import { settingsGear, StepDetailsPage } from "./step-details-po";

async function offline(page: any) {
  await page.route("**/studio/session", async (route: any) =>
    route.fulfill({
      json: {
        paired: true,
        csrfToken: "test-session",
        version: "1",
        mode: "offline",
        profile: null,
      },
    }),
  );
  await page.route("**/studio/local/validate", async (route: any) =>
    route.fulfill({
      json: {
        validationOk: true,
        errorCount: 0,
        diagnostics: [],
        partial: true,
        artifact: null,
      },
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "New workflow", exact: true }).click();
}
for (const width of [1600, 1440, 1280, 1024, 768, 390])
  test(`layout stays inside viewport at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await offline(page);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({ path: `test-results/designer-${width}.png` });
    await page.getByRole("button", { name: "My tasks", exact: true }).click();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  });

test("Wait for time's duration writes the seconds and refuses zero", async ({
  page,
}) => {
  await offline(page);
  await insertStep(page, "Wait for time");
  const details = new StepDetailsPage(page);
  const wait = details.field("duration");
  const amount = wait.getByRole("textbox", { name: "Wait for" });
  await wait
    .getByRole("combobox", { name: "Wait for unit" })
    .selectOption("seconds");
  await amount.fill("90");
  await amount.press("Tab");
  await expect(wait).not.toContainText("Enter a whole number");
  await details.close();
  expect(await sourceText(page)).toMatch(/durationSeconds: 90\n/);
  await details.open("wait-1");
  await amount.fill("0");
  await amount.press("Tab");
  await expect(wait).toContainText("Enter a whole number greater than 0.");
});

// A formula's exists() writes the exists operator: formula-editor.spec.ts.
test("workflow settings write the workflow's name and its time limit in seconds", async ({
  page,
}) => {
  await offline(page);
  await settingsGear(page).click();
  const dialog = page.getByRole("dialog", { name: "Workflow settings" });
  await dialog
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("configured");
  await dialog.getByRole("button", { name: "Add option" }).click();
  await page.getByRole("menuitem", { name: /^Stop runs after/ }).click();
  await dialog
    .getByRole("textbox", { name: "Stop runs after", exact: true })
    .fill("2");
  await dialog
    .getByRole("combobox", { name: "Stop runs after unit" })
    .selectOption("minutes");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const source = await sourceText(page);
  expect(source).toContain("name: configured");
  expect(source).toContain("timeoutSeconds: 120");
});

test("a parallel step's branches can be added, renamed and removed", async ({
  page,
}) => {
  await offline(page);
  await insertStep(page, "Parallel");
  const details = new StepDetailsPage(page);
  const branches = details.field("branches");
  await branches.getByRole("button", { name: "Add branch" }).click();
  const added = branches.getByRole("textbox", {
    name: "Name of Branch 3 of 3",
  });
  await added.fill("audit");
  await added.press("Tab");
  await expect(added).toHaveValue("audit");
  await branches.getByRole("button", { name: "Remove audit" }).click();
  await expect(
    branches.getByRole("textbox", { name: /^Name of / }),
  ).toHaveCount(2);
  await details.close();
  expect(await sourceText(page)).not.toMatch(/audit:/);
});

test("Home disconnected badge stays visible with expanded and collapsed navigation", async ({
  page,
}) => {
  await offline(page);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Home", exact: true }).click();
  for (const width of [1454, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    const badge = page.locator(".dashboard-status");
    await expect(badge).toHaveText("Local authoring");
    await expect(badge).toBeVisible();
    // The neutral status pill (--neutral-bg) with its tone border.
    await expect(badge).toHaveCSS(
      "background-color",
      await tokenColor(page, "--neutral-bg"),
    );
    await expect(badge).toHaveCSS(
      "border-top-color",
      await tokenColor(page, "--neutral-bd"),
    );
    await expect(badge).not.toHaveCSS("min-height", "64px");
    await page.screenshot({
      path: `test-results/home-${width}.png`,
      fullPage: true,
    });
  }
  await page.setViewportSize({ width: 1454, height: 1000 });
  const toggle = page.getByRole("button", {
    name: /Collapse navigation|Expand navigation/,
  });
  await toggle.click();
  await expect(page.locator(".dashboard-status")).toBeVisible();
});
