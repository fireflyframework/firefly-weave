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
// The open workflow's test data belongs to the account it was set under:
// another account never sees it, and the same account signing in again after
// a sign-out gets its draft's test data back, also when the change happened
// away from the designer.
import { expect, test, type Page } from "@playwright/test";
import { CanvasPage, useNewEditor } from "./canvas-po";
import { setTestInput } from "./formula-po";
import {
  PlatformHost,
  acme,
  acmePlatform,
  signInWaiting,
} from "./platform-host";
import { StepDetailsPage } from "./step-details-po";
import { routeTestDataCheck } from "./support";

/** A workflow kept on this computer. */
const LOCAL = "6a1f8c52-1d2e-4f3a-9b8c-7d6e5f4a3b2d";
/** A draft the platform keeps, with its test data. */
const PLATFORM = "8d7c6b5a-4f3e-4d2c-9b1a-0f9e8d7c6b5b";
const workflow = {
  apiVersion: "weave/v1alpha1",
  kind: "Workflow",
  metadata: { name: "order-intake", version: "1.0.0" },
  spec: {
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: { name: { type: "string", title: "Name" } },
    },
    outputSchema: { type: "object" },
    steps: [
      { id: "check-customer", kind: "transform", value: { ref: "/input" } },
    ],
    output: { literal: {} },
  },
};
/** The platform's copy of the draft's test data: Ada as the test input. */
const keptTestData = {
  draft_id: PLATFORM,
  kind: "test-data",
  revision: 1,
  draft_revision: 1,
  document: {
    schemaVersion: 1,
    kind: "weave.studio/testData",
    updatedAt: "2026-11-30T09:00:00.000Z",
    input: { value: { name: "Ada" }, source: "manual" },
  },
  contains_run_data: false,
  source_environment_ids: [],
  updated_at: "2026-11-30T09:00:00Z",
  updated_by: "principal-jane",
};
const signIn = { timeout: 15_000 };

// An Angular error (NG0600: a signal written while a template draws) fails the test.
const angularErrors = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const found: string[] = [];
  angularErrors.set(page, found);
  page.on("console", (message) => {
    if (message.type() === "error" && /NG0\d{3}/.test(message.text()))
      found.push(message.text());
  });
});
test.afterEach(({ page }) => expect(angularErrors.get(page)).toEqual([]));

/**
 * Opens `draft` in the designer while Acme is the platform, signed in as
 * whoever `person` names when the platform is checked. The local workflow is
 * kept on this computer; the platform draft and its test data on Acme.
 */
async function openSignedIn(
  page: Page,
  draft: string,
  person: () => string = () => "jane",
): Promise<PlatformHost> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await useNewEditor(page);
  if (draft === LOCAL)
    await page.addInitScript(
      ([id, source]) => {
        const key = `local:weave.localDraft.${id}`;
        if (localStorage.getItem(key)) return;
        const savedAt = "2026-11-30T09:00:00.000Z";
        localStorage.setItem(
          "local:weave.localDrafts.v1",
          JSON.stringify([
            { id, name: "order-intake", version: "1.0.0", savedAt },
          ]),
        );
        localStorage.setItem(
          key,
          JSON.stringify({ source, format: "yaml", layout: null, savedAt }),
        );
      },
      [LOCAL, JSON.stringify(workflow)],
    );
  const host = new PlatformHost({
    platforms: [acmePlatform()],
    active: "Acme",
    test: (current) => ({
      json: {
        session: current.session(),
        identity: {
          ...current.identity(),
          principal_id: `principal-${person()}`,
        },
        workspaces: current.current?.workspaces ?? [],
        truncated: false,
        workspace_revoked: false,
      },
    }),
  });
  await page.route(
    (url) => url.pathname.startsWith("/studio/"),
    (route) => host.handle(route),
  );
  await page.route(`**/projects/${acme[0].project_id}/drafts/*`, (route) =>
    route.fulfill({ json: { id: PLATFORM, revision: 1, document: workflow } }),
  );
  await page.route("**/drafts/*/studio/*", (route) => {
    const request = route.request();
    if (request.method() !== "GET")
      return route.fulfill({
        json: { ...keptTestData, revision: 2, ...request.postDataJSON() },
      });
    return draft === PLATFORM && request.url().endsWith("/studio/test-data")
      ? route.fulfill({ json: keptTestData })
      : route.fulfill({
          status: 404,
          json: { status: 404, code: "WV-NOT-FOUND", message: "Not found" },
        });
  });
  await routeTestDataCheck(page);
  await page.goto(`/workflows/${draft}/designer`);
  await new CanvasPage(page).ready();
  return host;
}
/** The Name the trigger's Test event shows in step details; "" without one. */
async function nameInTestEvent(page: Page, details: StepDetailsPage) {
  await details.trigger().focus();
  await page.keyboard.press("Enter");
  const dialog = details.dialogFor("Manual form trigger");
  await expect(dialog).toBeVisible();
  const box = dialog.locator(".sd-input").getByLabel("Name", { exact: true });
  return () => box.count().then((found) => (found ? box.inputValue() : ""));
}
/** Back to the workflow from Home. */
async function continueEditing(page: Page) {
  await page.getByRole("button", { name: /^Continue editing/ }).click();
  await new CanvasPage(page).ready();
}

test("another account signed in away from the designer never sees the test data set before", async ({
  page,
}) => {
  let person = "jane";
  const host = await openSignedIn(page, LOCAL, () => person);
  const details = new StepDetailsPage(page);
  await setTestInput(page, details, { Name: "Ada" });
  await expect.poll(await nameInTestEvent(page, details)).toBe("Ada");
  await details.close();
  // John signs in on the same platform while Home shows.
  const finish = await signInWaiting(page, host, () =>
    page.getByRole("button", { name: "Home", exact: true }).click(),
  );
  person = "john";
  await finish();
  await continueEditing(page);
  await expect.poll(await nameInTestEvent(page, details)).toBe("");
  await details.close();
});

test("signing out, then in again as the same account, brings the draft's test data back", async ({
  page,
}) => {
  const host = await openSignedIn(page, PLATFORM);
  const details = new StepDetailsPage(page);
  await expect.poll(await nameInTestEvent(page, details)).toBe("Ada");
  await details.close();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Sign out of Acme" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Sign out" })
    .click();
  const again = page.getByRole("button", { name: "Sign in to Acme" });
  await again.click();
  await page.getByRole("button", { name: "Sign in with your browser" }).click();
  host.finish("authenticated");
  await page
    .getByRole("radio", { name: "Acme / Payments / Production" })
    .check(signIn);
  await page.getByRole("button", { name: "Start working" }).click();
  await continueEditing(page);
  await expect.poll(await nameInTestEvent(page, details)).toBe("Ada");
  await details.close();
});
