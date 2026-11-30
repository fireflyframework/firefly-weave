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
// Test data that lasts this session only says so where it shows, and counts
// as unsaved work: a run's data the platform couldn't check, and changes made
// after the platform's copy couldn't be read. A reload loses them, so the
// browser asks first and the desktop app doesn't re-pair by reloading.
import { expect, test, type Page } from "@playwright/test";
import { StepDetailsPage } from "./step-details-po";
import { setTestInput } from "./formula-po";
import { routeTestDataCheck } from "./support";
import {
  PIN,
  definition,
  fresh,
  openDraft,
  testData,
  type Platform,
} from "./connected-test-data-po";

const RUN = {
  runId: "9d8c7b6a-1111-4222-8333-444455556666",
  runEnvironmentId: "3f2a9c1e-1111-4222-8333-444455556666",
};
/** Whether the browser would ask before leaving: Studio cancels beforeunload. */
const guarded = (page: Page) =>
  page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
/** The platform refuses the next save of test data: it can't check `paths` yet. */
const unclassified = (state: Platform, paths: string[]) =>
  state.refuse.push({
    status: 422,
    json: {
      status: 422,
      code: "WV-STUDIO-DOCUMENT-UNCLASSIFIED",
      message: "Unclassified",
      result: { paths },
    },
  });
const testDataSaves = (state: Platform) =>
  state.saves.filter((save) => save.kind === "test-data").length;
/** The draft's workflow with a Name field in its input. */
const named = {
  ...definition,
  spec: {
    ...definition.spec,
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: { name: { type: "string", title: "Name" } },
    },
  },
};

test("a pinned output from a run the platform couldn't check says it lasts until Studio closes or reloads", async ({
  page,
}) => {
  const state = fresh();
  state.document = named;
  state.documents.set("test-data", {
    revision: 1,
    document: testData(
      { name: "Grace" },
      { pins: { "check-customer": { ...PIN, source: "run", ...RUN } } },
    ),
  });
  unclassified(state, ["/pins/check-customer"]);
  await openDraft(page, state);
  await routeTestDataCheck(page);
  const details = new StepDetailsPage(page);
  await details.open("check-customer");
  const notice = details.dialog.locator(
    '[data-region="output"] .session-only-notice',
  );
  // Saved on the platform: nothing to say, and nothing for a reload to lose.
  await expect(details.dialog.locator(".pinned-banner")).toBeVisible();
  await expect(notice).toHaveCount(0);
  expect(await guarded(page)).toBe(false);
  await details.close();
  // A test input of their own saves the test data: the platform can't
  // check the pin yet, and takes the rest.
  await setTestInput(page, details, { Name: "Ada" });
  await expect.poll(() => testDataSaves(state), { timeout: 6000 }).toBe(2);
  await details.open("check-customer");
  await expect(notice.locator("strong")).toHaveText(
    "This output stays only until you close or reload Studio.",
  );
  await expect(notice).toContainText(
    "The platform couldn't check it, and data from a run isn't kept on this computer.",
  );
  await expect(notice.locator("weave-icon")).toHaveAttribute("name", "warning");
  expect(await guarded(page)).toBe(true);
});

test("run input the platform couldn't check says so in the Test event", async ({
  page,
}) => {
  const state = fresh();
  state.document = named;
  state.documents.set("test-data", {
    revision: 1,
    document: {
      ...testData({ name: "Ada" }, { pins: { "check-customer": PIN } }),
      input: { value: { name: "Ada" }, source: "run", ...RUN },
    },
  });
  unclassified(state, ["/input"]);
  await openDraft(page, state);
  await routeTestDataCheck(page);
  const details = new StepDetailsPage(page);
  // Unpinning a sample saves the test data: the platform can't check the
  // run's input yet.
  await details.open("check-customer");
  await details.dialog
    .locator(".pinned-banner")
    .getByRole("button", { name: "Unpin" })
    .click();
  await details.close();
  await expect.poll(() => testDataSaves(state), { timeout: 6000 }).toBe(2);
  await details.trigger().focus();
  await page.keyboard.press("Enter");
  const dialog = details.dialogFor("Manual form trigger");
  const notice = dialog.locator(".session-only-notice");
  await expect(notice.locator("strong")).toHaveText(
    "This input stays only until you close or reload Studio.",
  );
  await expect(notice).toContainText(
    "The platform couldn't check it, and data from a run isn't kept on this computer.",
  );
  expect(await guarded(page)).toBe(true);
});

test("a failed read of the platform's test data says changes last this session, and Try again reads it", async ({
  page,
}) => {
  const state = fresh();
  state.document = named;
  state.refuseRead = {
    status: 503,
    json: { status: 503, code: "WV-UNAVAILABLE", message: "Unavailable" },
  };
  await openDraft(page, state);
  const notice = page.locator(".test-data-unread");
  await expect(notice.locator("strong")).toHaveText(
    "Studio couldn't read this draft's test data from the platform.",
  );
  await expect(notice).toContainText(
    "Changes to test data stay only until you close or reload Studio.",
  );
  expect(await guarded(page)).toBe(false);
  // A test input of their own: kept only in this window.
  await routeTestDataCheck(page);
  await setTestInput(page, new StepDetailsPage(page), { Name: "Ada" });
  expect(await guarded(page)).toBe(true);
  // From the first change on, it says Try again replaces them.
  await expect(notice).toContainText(
    "Your changes to test data stay only until you close or reload Studio, and Try again replaces them with the platform's copy.",
  );
  // The platform answers again: its copy is read, and saving starts.
  state.refuseRead = undefined;
  await notice.getByRole("button", { name: "Try again" }).click();
  await expect(notice).toHaveCount(0);
  expect(await guarded(page)).toBe(false);
});

test("the desktop app doesn't reload to pair again while test data lasts this session only", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>)["__TAURI_INTERNALS__"] = {};
  });
  const state = fresh();
  state.document = named;
  state.refuseRead = {
    status: 503,
    json: { status: 503, code: "WV-UNAVAILABLE", message: "Unavailable" },
  };
  await openDraft(page, state);
  await routeTestDataCheck(page);
  await setTestInput(page, new StepDetailsPage(page), { Name: "Ada" });
  let loads = 0;
  page.on("load", () => loads++);
  // The session ends: the next request says so.
  state.refuseRead = {
    status: 401,
    json: { status: 401, code: "WV-STUDIO-SESSION", message: "Pair again" },
  };
  await page
    .locator(".test-data-unread")
    .getByRole("button", { name: "Try again" })
    .click();
  await expect(
    page.getByText(
      "Your Studio session ended. Export your workflow to keep your edits, then quit and reopen Firefly Weave Studio.",
    ),
  ).toBeVisible();
  expect(loads).toBe(0);
});
