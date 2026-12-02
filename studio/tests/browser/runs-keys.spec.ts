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
// The Runs tab by keyboard, as on every platform the visual tour runs on:
// the list's keys, Escape back from the canvas and from step details, the
// keyboard sheet's Runs section, and editing keys that change nothing.
import { expect, test, type Page } from "@playwright/test";
import { listedKinds, openRunsTab, RUN_IDS } from "./runs-po";
import { StepDetailsPage } from "./step-details-po";
import { showView } from "./support";

test.use({ viewport: { width: 1440, height: 900 } });

/** Waits two frames: a step the canvas opens once a run shows is open by then. */
const settled = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );

test("the list, the canvas and step details work by keyboard", async ({
  page,
}) => {
  const { runs } = await openRunsTab(page);
  await expect(runs.rows).toHaveCount(listedKinds.length + 1);
  // Up, Down, Home and End choose; Enter shows the chosen run.
  await runs.rows.first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(runs.rows.nth(1)).toBeFocused();
  await page.keyboard.press("End");
  await expect(runs.rows.last()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(runs.canvas.locator(".run-header h2")).toHaveText(
    "Run 1c0d7f8a",
  );
  const chosen = runs.row(RUN_IDS.failed);
  await expect(chosen).toHaveAttribute("aria-selected", "true");

  // Enter on a tile opens step details at Output; Escape returns to the tile.
  const details = new StepDetailsPage(page);
  await details.openWithKeyboard("send");
  await page.keyboard.press("Escape");
  await expect(details.dialog).toHaveCount(0);
  await expect(details.node("send")).toBeFocused();
  // The Runs canvas keeps no selection of its own: one Escape on it returns
  // to the chosen row.
  await page.keyboard.press("Escape");
  await expect(chosen).toBeFocused();
  // So too after a double-click and step details closed with Close.
  await details.open("send");
  await details.close();
  await expect(details.node("send")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(chosen).toBeFocused();

  // Editing keys change nothing on the Runs tab, and ask nothing.
  await details.node("send").focus();
  for (const key of ["Delete", "ControlOrMeta+z", "d", "v"])
    await page.keyboard.press(key);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(details.node("send")).toBeVisible();

  // The keyboard sheet lists the Runs keys.
  await chosen.focus();
  await page.keyboard.press("?");
  const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(sheet.getByRole("heading", { name: "Runs" })).toBeVisible();
  await expect(sheet).toContainText("Show the run on the canvas");
});

// While another chosen run is read, the canvas still draws the draft: Enter
// on a tile waits for the run and opens its step, never the draft's.
test("Enter on a tile while another run loads opens that run's step once it shows, and one Escape closes it", async ({
  page,
}) => {
  const { runs, platform } = await openRunsTab(page);
  await runs.row(RUN_IDS.failed).click();
  const header = runs.canvas.locator(".run-header h2");
  await expect(header).toHaveText("Run 1c0d7f8a");
  const release = platform.holdRead();
  await runs.row(RUN_IDS.retry).click();
  await expect(runs.row(RUN_IDS.retry)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const details = new StepDetailsPage(page);
  const waiting = page.locator(".canvas-wait-status");
  await details.node("send").focus();
  await page.keyboard.press("Enter");
  // Nothing opens on the draft while the run is read; the wait is said.
  await expect(waiting).toHaveText(
    "Step details open once run 3e2f9bac loads.",
  );
  await expect(details.dialog).toHaveCount(0);
  release();
  await expect(header).toHaveText("Run 3e2f9bac");
  await expect(details.dialogFor("send")).toBeVisible();
  await expect(waiting).toHaveText("");
  const note = details.dialog.locator(".sd-run-note");
  // The run's step, read-only: not the draft's values.
  await expect(note).toContainText("You're looking at run 3e2f9bac.");
  await expect(note).not.toContainText("draft's values");
  await page.keyboard.press("Escape");
  await expect(details.dialog).toHaveCount(0);
  await expect(details.node("send")).toBeFocused();
});

test("a tile pressed while a run loads opens nothing once another run is chosen, or the read is refused", async ({
  page,
}) => {
  const { runs, platform } = await openRunsTab(page);
  const details = new StepDetailsPage(page);
  const header = runs.canvas.locator(".run-header h2");
  const choose = async (id: string) => {
    await runs.row(id).click();
    await expect(runs.row(id)).toHaveAttribute("aria-selected", "true");
  };
  await choose(RUN_IDS.failed);
  await expect(header).toHaveText("Run 1c0d7f8a");
  // Another run chosen while the first is read: the press goes with it.
  let release = platform.holdRead();
  await choose(RUN_IDS.retry);
  await details.node("send").focus();
  await page.keyboard.press("Enter");
  await expect(details.dialog).toHaveCount(0);
  await choose(RUN_IDS.waiting);
  release();
  await expect(header).toHaveText("Run 6b5c2edf");
  await expect(details.dialog).toHaveCount(0);
  // The chosen run shows: Enter opens its step at once.
  await details.openWithKeyboard("send");
  await page.keyboard.press("Escape");
  await expect(details.dialog).toHaveCount(0);
  // A refused read: nothing opens, and the panel says why.
  release = platform.holdRead();
  platform.readFailure = {
    status: 403,
    code: "WV-FORBIDDEN",
    message: "Not allowed.",
  };
  await choose(RUN_IDS.retry);
  await details.node("send").focus();
  await page.keyboard.press("Enter");
  await expect(details.dialog).toHaveCount(0);
  release();
  await expect(runs.panel).toContainText("You need run.read in development.");
  await expect(details.dialog).toHaveCount(0);
});

// A person who pressed Enter while the run loads and then presses Escape has
// gone back to the run's row: the run showing later opens nothing.
test("Escape on the canvas while a tile waits for its run opens nothing once the run shows", async ({
  page,
}) => {
  const { runs, platform } = await openRunsTab(page);
  const details = new StepDetailsPage(page);
  const header = runs.canvas.locator(".run-header h2");
  await runs.row(RUN_IDS.failed).click();
  await expect(header).toHaveText("Run 1c0d7f8a");
  // Step details opened once already: a late open would show within frames.
  await details.openWithKeyboard("send");
  await page.keyboard.press("Escape");
  await expect(details.dialog).toHaveCount(0);
  const release = platform.holdRead();
  const chosen = runs.row(RUN_IDS.retry);
  await chosen.click();
  await expect(chosen).toHaveAttribute("aria-selected", "true");
  const waiting = page.locator(".canvas-wait-status");
  await details.node("send").focus();
  await page.keyboard.press("Enter");
  await expect(waiting).toHaveText(
    "Step details open once run 3e2f9bac loads.",
  );
  // One Escape ends the wait and, as ever, goes back to the run's row.
  await page.keyboard.press("Escape");
  await expect(chosen).toBeFocused();
  await expect(waiting).toHaveText("");
  release();
  await expect(header).toHaveText("Run 3e2f9bac");
  await settled(page);
  await expect(details.dialog).toHaveCount(0);
  await expect(chosen).toBeFocused();
});

// Moving on to another tile, by keyboard or with the pointer, ends the wait;
// the pointer resting on the pressed tile keeps it.
test("focus or the pointer on another tile while a tile waits for its run opens nothing once the run shows", async ({
  page,
}) => {
  const { runs, platform } = await openRunsTab(page);
  const details = new StepDetailsPage(page);
  const header = runs.canvas.locator(".run-header h2");
  const waiting = page.locator(".canvas-wait-status");
  const choose = async (id: string) => {
    await runs.row(id).click();
    await expect(runs.row(id)).toHaveAttribute("aria-selected", "true");
  };
  await choose(RUN_IDS.failed);
  await expect(header).toHaveText("Run 1c0d7f8a");
  await details.openWithKeyboard("send");
  await page.keyboard.press("Escape");
  await expect(details.dialog).toHaveCount(0);

  // Focus moves to the step before: nothing opens, focus stays there.
  let release = platform.holdRead();
  await choose(RUN_IDS.retry);
  await details.node("send").focus();
  await page.keyboard.press("Enter");
  await expect(waiting).toHaveText(
    "Step details open once run 3e2f9bac loads.",
  );
  await page.keyboard.press("ArrowLeft");
  await expect(details.node("wait-for-reply")).toBeFocused();
  await expect(waiting).toHaveText("");
  release();
  await expect(header).toHaveText("Run 3e2f9bac");
  await settled(page);
  await expect(details.dialog).toHaveCount(0);
  await expect(details.node("wait-for-reply")).toBeFocused();

  // The pointer on the pressed tile keeps the wait; on another tile it ends it.
  release = platform.holdRead();
  await choose(RUN_IDS.waiting);
  await details.node("send").focus();
  await page.keyboard.press("Enter");
  await details.node("send").hover();
  await settled(page);
  await expect(waiting).toHaveText(
    "Step details open once run 6b5c2edf loads.",
  );
  await details.node("check").hover();
  await expect(waiting).toHaveText("");
  release();
  await expect(header).toHaveText("Run 6b5c2edf");
  await settled(page);
  await expect(details.dialog).toHaveCount(0);
  await expect(details.node("send")).toBeFocused();
});

// Leaving the Runs tab while a tile waits takes the wait with it: neither the
// editor nor the run chosen again on return opens step details.
test("leaving the Runs tab while a tile waits for its run opens nothing there or on return", async ({
  page,
}) => {
  const { runs, platform } = await openRunsTab(page);
  const details = new StepDetailsPage(page);
  const header = runs.canvas.locator(".run-header h2");
  const choose = async (id: string) => {
    await runs.row(id).click();
    await expect(runs.row(id)).toHaveAttribute("aria-selected", "true");
  };
  await choose(RUN_IDS.failed);
  await expect(header).toHaveText("Run 1c0d7f8a");
  await details.openWithKeyboard("send");
  await page.keyboard.press("Escape");
  await expect(details.dialog).toHaveCount(0);
  const release = platform.holdRead();
  await choose(RUN_IDS.retry);
  await details.node("send").focus();
  await page.keyboard.press("Enter");
  await showView(page, "Designer");
  await expect(details.node("send")).toBeVisible();
  release();
  await settled(page);
  await expect(details.dialog).toHaveCount(0);
  await showView(page, "Runs");
  await choose(RUN_IDS.retry);
  await expect(header).toHaveText("Run 3e2f9bac");
  await settled(page);
  await expect(details.dialog).toHaveCount(0);
});

// Enter and Space open a tile's step details as on the editor canvas, on a
// phone as on a desktop. Below 768 px the chosen run replaces the list, so
// its tiles take focus only once the run shows.
for (const viewport of [
  { width: 360, height: 640 },
  { width: 1440, height: 900 },
])
  test.describe(`${viewport.width} px wide`, () => {
    test.use({ viewport });

    test("Enter and Space on a Runs tile open step details, and Escape returns to the tile", async ({
      page,
    }) => {
      const { runs } = await openRunsTab(page);
      await runs.row(RUN_IDS.failed).click();
      await expect(runs.canvas.locator(".run-header h2")).toHaveText(
        "Run 1c0d7f8a",
      );
      const details = new StepDetailsPage(page);
      for (const key of ["Enter", "Space"]) {
        await details.node("send").focus();
        await expect(details.node("send")).toBeFocused();
        await page.keyboard.press(key);
        await expect(details.dialogFor("send")).toBeVisible();
        // Focus moves into step details.
        await expect
          .poll(() =>
            details.dialog.evaluate((dialog) =>
              dialog.contains(document.activeElement),
            ),
          )
          .toBe(true);
        await page.keyboard.press("Escape");
        await expect(details.dialog).toHaveCount(0);
        await expect(details.node("send")).toBeFocused();
      }
    });
  });

test("keys and a box on the Runs canvas select nothing Escape or Enter would act on", async ({
  page,
}) => {
  const { runs } = await openRunsTab(page);
  const chosen = runs.row(RUN_IDS.failed);
  await chosen.click();
  await expect(chosen).toHaveAttribute("aria-selected", "true");
  const details = new StepDetailsPage(page);
  const canvas = runs.canvas.getByRole("group", { name: "Workflow canvas" });

  // An arrow key moves to the next step; one Escape still returns to the row.
  await details.node("check").focus();
  await page.keyboard.press("ArrowRight");
  await expect(details.node("approve")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(chosen).toBeFocused();

  // Shift+arrow moves too, and adds nothing to Escape's work.
  await details.node("check").focus();
  await page.keyboard.press("Shift+ArrowRight");
  await expect(details.node("approve")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(chosen).toBeFocused();

  // Select all on the canvas selects nothing: Enter then opens no step, and
  // one Escape returns to the row.
  await canvas.focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(chosen).toBeFocused();
  await expect(details.dialog).toHaveCount(0);

  // A box drawn over two steps selects nothing either.
  const from = (await details.node("check").boundingBox())!;
  const to = (await details.node("approve").boundingBox())!;
  await page.mouse.move(from.x - 16, from.y - 24);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width - 8, to.y + to.height / 2, {
    steps: 12,
  });
  await expect(runs.canvas.locator(".f-selection-area")).toBeVisible();
  await page.mouse.up();
  await canvas.focus();
  await page.keyboard.press("Escape");
  await expect(chosen).toBeFocused();
});
