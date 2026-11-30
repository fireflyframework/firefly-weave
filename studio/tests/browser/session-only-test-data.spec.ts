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
import { command, showView } from "./support";
import { routeTestDataCheck } from "./support";
import {
  PIN,
  definition,
  draftId,
  edit,
  fresh,
  project,
  openDraft,
  testData,
  type Platform,
} from "./connected-test-data-po";

// The platform's refusals log failed requests here; an Angular error (NG0600:
// a signal written while a template draws) never is one of them.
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
      {},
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
  // Only test data is at stake: the banner says to export, then reload.
  await expect(
    page.getByText(
      "Your Studio session ended. Export your workflow to keep your test data, then reload and pair again.",
    ),
  ).toBeVisible();
  expect(loads).toBe(0);
});

test("after the desktop session ends, export still writes the test data and asks first about a run's data", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>)["__TAURI_INTERNALS__"] = {};
  });
  const state = fresh();
  state.document = named;
  state.documents.set("test-data", {
    revision: 1,
    document: testData(
      {},
      { pins: { "check-customer": { ...PIN, source: "run", ...RUN } } },
    ),
  });
  unclassified(state, ["/pins/check-customer"]);
  await openDraft(page, state);
  await routeTestDataCheck(page);
  // The platform can't check the run's pin: it lasts this session only.
  await setTestInput(page, new StepDetailsPage(page), { Name: "Ada" });
  await expect.poll(() => testDataSaves(state), { timeout: 6000 }).toBe(2);
  // The session ends: the next save of the draft says so.
  await page.route(`**/projects/${project}/drafts/*`, (route) =>
    route.request().method() === "PUT"
      ? route.fulfill({
          status: 401,
          json: {
            status: 401,
            code: "WV-STUDIO-SESSION",
            message: "Pair again",
          },
        })
      : route.fallback(),
  );
  await edit(page);
  // Save now, rather than when the draft's own timer saves it.
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      new URL(response.url()).pathname.endsWith(`/drafts/${draftId}`),
  );
  await page.keyboard.press("ControlOrMeta+s");
  await saved;
  await expect(
    page.getByText(
      "Your Studio session ended. Export your workflow to keep your edits and test data, then quit and reopen Firefly Weave Studio.",
    ),
  ).toBeVisible();
  const files = new Map<string, string>();
  page.on("download", async (download) => {
    const path = await download.path();
    const { readFile } = await import("node:fs/promises");
    files.set(download.suggestedFilename(), await readFile(path, "utf8"));
  });
  await command(page, "Save to file");
  const ask = page.getByRole("dialog", {
    name: "Save data recorded from runs?",
  });
  await expect(ask).toBeVisible();
  await ask.getByRole("button", { name: "Save anyway" }).click();
  await expect
    .poll(() => [...files.keys()].sort())
    .toEqual([
      "order-intake.canvas.json",
      "order-intake.testdata.json",
      "order-intake.yaml",
    ]);
  const kept = JSON.parse(files.get("order-intake.testdata.json")!);
  expect(kept.pins["check-customer"]).toMatchObject({
    source: "run",
    runId: RUN.runId,
  });
  // The test input typed in this window goes with it.
  expect(kept.input).toMatchObject({
    value: { name: "Ada" },
    source: "manual",
  });
});

test("a platform answer that isn't test data is a failed read, never none", async ({
  page,
}) => {
  const state = fresh();
  state.refuseRead = {
    status: 200,
    json: { kind: "test-data", revision: "3", document: [] },
  };
  await openDraft(page, state);
  await expect(page.locator(".test-data-unread strong")).toHaveText(
    "Studio couldn't read this draft's test data from the platform.",
  );
  // Nothing is saved over the platform's copy.
  await edit(page);
  await expect
    .poll(() => state.saves.map((save) => save.kind), { timeout: 6000 })
    .toContain("draft");
  expect(testDataSaves(state)).toBe(0);
});

test("the desktop app offers to reload and pair again, saying what is lost", async ({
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
  state.refuseRead = {
    status: 401,
    json: { status: 401, code: "WV-STUDIO-SESSION", message: "Pair again" },
  };
  await page
    .locator(".test-data-unread")
    .getByRole("button", { name: "Try again" })
    .click();
  const banner = page.locator(".error-banner");
  await expect(banner).toContainText("Your Studio session ended.");
  let loads = 0;
  page.on("load", () => loads++);
  await banner.getByRole("button", { name: "Reload and pair again" }).click();
  const ask = page.getByRole("dialog", { name: "Reload and pair again?" });
  await expect(ask).toContainText(
    "Reloading loses your changes to test data since Studio couldn't read the platform's copy. To keep them, cancel and export your workflow first.",
  );
  // Cancel keeps the window as it is.
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toHaveCount(0);
  expect(loads).toBe(0);
  await banner.getByRole("button", { name: "Reload and pair again" }).click();
  // The platform answers again after the reload: it pairs once, no more.
  state.refuseRead = undefined;
  const read = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname.endsWith("/studio/test-data"),
  );
  await ask.getByRole("button", { name: "Reload and pair again" }).click();
  // One question only: the reload guard doesn't ask again. The reloaded
  // window reads its test data, and stays.
  await read;
  await expect(page.locator(".test-data-unread")).toHaveCount(0);
  expect(loads).toBe(1);
});

test("the desktop app doesn't offer to reload while text typed in Source isn't applied", async ({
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
  state.refuseRead = {
    status: 401,
    json: { status: 401, code: "WV-STUDIO-SESSION", message: "Pair again" },
  };
  await page
    .locator(".test-data-unread")
    .getByRole("button", { name: "Try again" })
    .click();
  const banner = page.locator(".error-banner");
  await expect(
    banner.getByRole("button", { name: "Reload and pair again" }),
  ).toBeVisible();
  // Text typed in Source, not applied: a reload would lose it.
  await showView(page, "Source");
  const box = page.getByRole("textbox", { name: "Workflow source" });
  await box.fill((await box.inputValue()) + "\n# typed, not applied\n");
  await expect(
    banner.getByRole("button", { name: "Reload and pair again" }),
  ).toHaveCount(0);
  expect(await guarded(page)).toBe(true);
});

test("after a failed read the Test event says the test input lasts this session only", async ({
  page,
}) => {
  const state = fresh();
  state.document = named;
  state.refuseRead = {
    status: 503,
    json: { status: 503, code: "WV-UNAVAILABLE", message: "Unavailable" },
  };
  await openDraft(page, state);
  const details = new StepDetailsPage(page);
  await details.trigger().focus();
  await page.keyboard.press("Enter");
  const kept = details
    .dialogFor("Manual form trigger")
    .locator('[data-region="input"] .pane-sub .pane-count');
  await expect(kept).toHaveText(
    "Test input stays only until you close or reload Studio, because Studio couldn't read the platform's copy.",
  );
  await expect(kept.locator('weave-icon[name="warning"]')).toHaveCount(1);
});

test("the reload dialog names a run's data and how to keep it, also after an export", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>)["__TAURI_INTERNALS__"] = {};
  });
  const state = fresh();
  state.document = named;
  state.documents.set("test-data", {
    revision: 1,
    document: testData(
      {},
      { pins: { "check-customer": { ...PIN, source: "run", ...RUN } } },
    ),
  });
  // The platform can't check the run's pin, and the session ends on the
  // save without it.
  unclassified(state, ["/pins/check-customer"]);
  state.refuse.push({
    status: 401,
    json: { status: 401, code: "WV-STUDIO-SESSION", message: "Pair again" },
  });
  await openDraft(page, state);
  await routeTestDataCheck(page);
  await setTestInput(page, new StepDetailsPage(page), { Name: "Ada" });
  const banner = page.locator(".error-banner");
  const reload = banner.getByRole("button", { name: "Reload and pair again" });
  await expect(reload).toBeVisible({ timeout: 10_000 });
  // Only test data is at stake: the banner says to export, then reload.
  await expect(banner).toContainText(
    "Your Studio session ended. Export your workflow to keep your test data, then reload and pair again.",
  );
  const ask = page.getByRole("dialog", { name: "Reload and pair again?" });
  const runsOnly =
    "Reloading loses the test data from runs in this window. To keep it, cancel, export your workflow and choose Save anyway when the export asks about data recorded from runs.";
  await reload.click();
  await expect(ask).toContainText(runsOnly);
  await ask.getByRole("button", { name: "Cancel" }).click();
  // The export with Save anyway keeps the run's data in a file.
  const names: string[] = [];
  page.on("download", (download) => names.push(download.suggestedFilename()));
  await command(page, "Save to file");
  await page
    .getByRole("dialog", { name: "Save data recorded from runs?" })
    .getByRole("button", { name: "Save anyway" })
    .click();
  await expect.poll(() => names).toContain("order-intake.testdata.json");
  // The window still holds it only in memory: the dialog still says so.
  await reload.click();
  await expect(ask).toContainText(runsOnly);
});

for (const width of [1440, 360])
  test(`the failed-read notice keeps its text readable at ${width} px`, async ({
    page,
  }) => {
    const state = fresh();
    state.refuseRead = {
      status: 503,
      json: { status: 503, code: "WV-UNAVAILABLE", message: "Unavailable" },
    };
    await openDraft(page, state);
    await page.setViewportSize({ width, height: 800 });
    const notice = page.locator(".test-data-unread");
    const place = async () => {
      const text = (await notice.locator("p").boundingBox())!;
      const button = (await notice
        .getByRole("button", { name: "Try again" })
        .boundingBox())!;
      return { text, button };
    };
    if (width < 768) {
      // Try again gets its own row, lined up with the text (once the
      // notice has laid out at the new width).
      await expect
        .poll(async () => {
          const { text, button } = await place();
          return (
            button.y >= text.y + text.height - 1 &&
            Math.abs(button.x - text.x) <= 1
          );
        })
        .toBe(true);
    } else {
      const { text, button } = await place();
      // Beside the text, which stays at a readable line length.
      expect(button!.y).toBeLessThan(text!.y + text!.height);
      // At most 60 characters of the text's own font a line ("0" is 1ch).
      const fits = await notice.locator("p").evaluate((p) => {
        const ruler = document.createElement("span");
        ruler.style.cssText = "position:absolute;white-space:nowrap";
        ruler.textContent = "0".repeat(60);
        p.append(ruler);
        const limit = ruler.getBoundingClientRect().width;
        ruler.remove();
        return p.getBoundingClientRect().width <= limit + 1;
      });
      expect(fits).toBe(true);
    }
  });

test("after the desktop session ends, the failed-read notice doesn't offer Try again", async ({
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
  state.refuseRead = {
    status: 401,
    json: { status: 401, code: "WV-STUDIO-SESSION", message: "Pair again" },
  };
  const notice = page.locator(".test-data-unread");
  await notice.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator(".error-banner")).toContainText(
    "Your Studio session ended.",
  );
  await expect(notice).toBeVisible();
  await expect(notice.getByRole("button", { name: "Try again" })).toHaveCount(
    0,
  );
  // Nor does its text name Try again.
  await expect(notice.locator("p")).toHaveText(
    "Studio couldn't read this draft's test data from the platform.Changes to test data stay only until you close or reload Studio.",
  );
});

test("on a phone the session-ended banner keeps its words wide, the button under them", async ({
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
  state.refuseRead = {
    status: 401,
    json: { status: 401, code: "WV-STUDIO-SESSION", message: "Pair again" },
  };
  await page
    .locator(".test-data-unread")
    .getByRole("button", { name: "Try again" })
    .click();
  const banner = page.locator(".error-banner");
  await expect(
    banner.getByRole("button", { name: "Reload and pair again" }),
  ).toBeVisible();
  await page.setViewportSize({ width: 360, height: 640 });
  // The words keep a readable width: never squeezed beside the button.
  await expect
    .poll(async () => (await banner.locator("> span").boundingBox())!.width)
    .toBeGreaterThanOrEqual(200);
});

test("once nothing lasts this session only, Reload and pair again reloads without asking", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>)["__TAURI_INTERNALS__"] = {};
  });
  const state = fresh();
  state.document = named;
  state.documents.set("test-data", {
    revision: 1,
    document: testData(
      {},
      { pins: { "check-customer": { ...PIN, source: "run", ...RUN } } },
    ),
  });
  unclassified(state, ["/pins/check-customer"]);
  state.refuse.push({
    status: 401,
    json: { status: 401, code: "WV-STUDIO-SESSION", message: "Pair again" },
  });
  await openDraft(page, state);
  await routeTestDataCheck(page);
  const details = new StepDetailsPage(page);
  await setTestInput(page, details, { Name: "Ada" });
  const banner = page.locator(".error-banner");
  const reload = banner.getByRole("button", { name: "Reload and pair again" });
  await expect(reload).toBeVisible({ timeout: 10_000 });
  // The run's pin goes: nothing lasts this session only any more.
  await details.open("check-customer");
  await details.dialog
    .locator(".pinned-banner")
    .getByRole("button", { name: "Unpin" })
    .click();
  await details.close();
  await expect(banner).toContainText(
    "Your Studio session ended. Reload and pair again to keep working. Nothing in this window is lost.",
  );
  const loaded = page.waitForEvent("load");
  await reload.click();
  await loaded;
  await expect(
    page.getByRole("dialog", { name: "Reload and pair again?" }),
  ).toHaveCount(0);
});
