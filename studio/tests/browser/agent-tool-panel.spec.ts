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
// Add a tool from an AI agent's step details: the tool panel opens over step
// details with focus in its search, takes presses and taps at every width,
// keeps focus inside while it is open, and closes with Escape, Close or a
// press on the dimmed step details with focus back on Add a tool.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { stringify } from "yaml";
import { openStoredWorkflow, useNewEditor } from "./canvas-po";
import { applySource } from "./owned-actions";
import { StepDetailsPage } from "./step-details-po";
import { connected, newWorkflow, showView } from "./support";

const source = (name: string) =>
  stringify({
    apiVersion: "weave/v1alpha1",
    kind: "Workflow",
    metadata: { name, version: "1.0.0" },
    spec: {
      inputSchema: {
        type: "object",
        properties: { message: { type: "string" } },
      },
      outputSchema: {},
      connections: {
        ai: { connector: "weave-agentic-provider@1.0.0", required: true },
      },
      steps: [
        {
          id: "assistant",
          kind: "agent",
          uses: "weave-agentic-turn@1.0.0",
          profile: "assistant",
          connection: "ai",
          instructions: { literal: "Answer from the tools." },
          prompt: { ref: "/input/message" },
          tools: [],
          memory: { scope: "step", window: 24, contextTokens: 8192 },
        },
      ],
      output: { literal: null },
    },
  });

/** A published HTTP action that only reads, as the project's catalog holds it. */
const lookUp = {
  apiVersion: "weave/v1alpha1",
  kind: "Action",
  metadata: { name: "records.get", version: "1.0.0" },
  spec: {
    implementation: { uses: "weave-http@2.0.0" },
    sideEffect: "read_only",
    timeoutSeconds: 30,
    inputSchema: { type: "object", properties: { id: { type: "string" } } },
    outputSchema: { type: "object" },
    connection: { connector: "weave-http@2.0.0" },
  },
};

/** Step details on the agent: a double click on its tile, or the outline's panel below 768 px. */
async function openAgent(page: Page): Promise<StepDetailsPage> {
  const details = new StepDetailsPage(page);
  if ((page.viewportSize()?.width ?? 0) < 768) {
    const outline = page.getByRole("tree", { name: "Workflow steps" });
    if (!(await outline.isVisible())) await showView(page, "Outline");
    await outline.getByRole("treeitem", { name: /assistant/ }).click();
    await page
      .locator("#inspector")
      .getByRole("button", { name: "Open step details", exact: true })
      .click();
    await expect(details.dialogFor("assistant")).toBeVisible();
  } else await details.open("assistant");
  return details;
}

async function openOffline(page: Page) {
  await openStoredWorkflow(page, {
    id: "agent-tool-panel",
    source: source("agent-tool-panel"),
  });
  return openAgent(page);
}

const addATool = (details: StepDetailsPage) =>
  details
    .field("tools")
    .getByRole("button", { name: "Add a tool", exact: true });
const toolPanel = (page: Page) =>
  page.getByRole("dialog", { name: "Add a tool", exact: true });
const search = (panel: Locator) =>
  panel.getByRole("combobox", { name: "Search actions and workflows" });

/** What a press at the middle of the panel's search lands on is the panel itself, not step details. */
const pressLandsOnPanel = (panel: Locator) =>
  panel.evaluate((element) => {
    const box = element
      .querySelector(".add-step-search input")!
      .getBoundingClientRect();
    const hit = document.elementFromPoint(
      box.x + box.width / 2,
      box.y + box.height / 2,
    );
    return !!hit && element.contains(hit);
  });
const focusInside = (panel: Locator) =>
  panel.evaluate((element) => element.contains(document.activeElement));
/**
 * Step details sit in an inert subtree: no press, key or screen reader
 * reaches them (a role locator would skip them while they are inert).
 */
const outOfReach = (page: Page) =>
  page
    .locator(".step-details")
    .evaluate((element) => !!element.closest("[inert]"));
/**
 * How high step details, the scrim and the panel stack; all three sit in the
 * page's own stacking context, so a higher one is drawn over a lower one.
 */
const layers = (page: Page) =>
  page.evaluate(() =>
    [".step-details", ".sheet-scrim", ".add-step-panel"].map((selector) =>
      Number(getComputedStyle(document.querySelector(selector)!).zIndex),
    ),
  );

test.describe("Add a tool at 1440 × 900", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("offline, the panel opens over step details with focus in its search, and a click adds Ask a person", async ({
    page,
  }) => {
    const details = await openOffline(page);
    await addATool(details).click();
    const panel = toolPanel(page);
    await expect(panel).toBeVisible();
    await expect(search(panel)).toBeFocused();
    // 384 wide on the right edge, once its slide-in has ended.
    await panel.evaluate((element) =>
      Promise.all(element.getAnimations().map((motion) => motion.finished)),
    );
    const box = (await panel.boundingBox())!;
    expect(box.width).toBe(384);
    expect(box.x + box.width).toBe(1440);
    expect(await pressLandsOnPanel(panel)).toBe(true);
    // Step details are dimmed and out of reach: the scrim is drawn over them,
    // under the panel, and nothing in them takes a press or focus.
    const [stepDetails, scrim, over] = await layers(page);
    expect(scrim).toBeGreaterThan(stepDetails);
    expect(over).toBeGreaterThan(scrim);
    expect(await outOfReach(page)).toBe(true);
    await panel
      .getByRole("option", { name: "Ask a person", exact: true })
      .click({ timeout: 5000 });
    await expect(panel).toHaveCount(0);
    // The new tool opens in step details, which take focus back.
    await expect(details.field("tools.0.name").locator("input")).toHaveValue(
      "ask_person",
    );
    expect(await outOfReach(page)).toBe(false);
    await expect
      .poll(() =>
        page.evaluate(() => !!document.activeElement?.closest(".step-details")),
      )
      .toBe(true);
  });

  test("Tab stays in the panel; Escape closes it and focus goes back to Add a tool", async ({
    page,
  }) => {
    const details = await openOffline(page);
    await addATool(details).click();
    const panel = toolPanel(page);
    await expect(search(panel)).toBeFocused();
    for (const key of ["Tab", "Tab", "Tab", "Shift+Tab", "Shift+Tab"]) {
      await page.keyboard.press(key);
      expect(await focusInside(panel), key).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(addATool(details)).toBeFocused();
    // Escape closed only the panel.
    await expect(details.dialogFor("assistant")).toBeVisible();
  });

  test("a press on the dimmed step details closes the panel and focus goes back to Add a tool", async ({
    page,
  }) => {
    const details = await openOffline(page);
    await addATool(details).click();
    const panel = toolPanel(page);
    await expect(search(panel)).toBeFocused();
    await page.mouse.click(200, 450);
    await expect(panel).toHaveCount(0);
    await expect(addATool(details)).toBeFocused();
    await expect(details.dialogFor("assistant")).toBeVisible();
  });

  test("connected, a click on a published action adds it as a tool", async ({
    page,
  }) => {
    await useNewEditor(page);
    await connected(page, {
      catalog: [{ id: "act-get", document: lookUp }] as never,
    });
    await newWorkflow(page);
    await applySource(page, source("agent-tool-panel-connected"));
    const details = await openAgent(page);
    await addATool(details).click();
    const panel = toolPanel(page);
    await expect(search(panel)).toBeFocused();
    expect(await pressLandsOnPanel(panel)).toBe(true);
    await panel
      .getByRole("option", { name: "records.get", exact: true })
      .click({ timeout: 5000 });
    await expect(panel).toHaveCount(0);
    await expect(details.field("tools.0.name").locator("input")).toHaveValue(
      "records_get",
    );
  });

  test("connected, a platform that refuses the action list gets the no-permission state, and opening the panel once allowed lists the actions", async ({
    page,
  }) => {
    await useNewEditor(page);
    await connected(page, {
      catalog: [{ id: "act-get", document: lookUp }] as never,
    });
    // The platform refuses this account the project's action list, as its
    // API answers a request it doesn't authorize.
    let refused = true;
    await page.route("**/projects/*/actions?*", (route) =>
      refused
        ? route.fulfill({
            status: 403,
            json: { code: "WV-FORBIDDEN", message: "Access denied" },
          })
        : route.fallback(),
    );
    await newWorkflow(page);
    await applySource(page, source("agent-tool-panel-refused"));
    const details = await openAgent(page);
    await addATool(details).click();
    const panel = toolPanel(page);
    await expect(search(panel)).toBeFocused();
    await expect(panel).toContainText(
      "Your account can't read this project's actions and workflows. Ask a person works without them.",
    );
    // Reading again can't succeed until someone gives the account access.
    await expect(panel.getByRole("option", { name: /^Try again/ })).toHaveCount(
      0,
    );
    await expect(panel).not.toContainText("Couldn't read");
    await expect(
      panel.getByRole("option", { name: "Ask a person", exact: true }),
    ).not.toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    // Once the account may read them, opening the panel reads them again.
    refused = false;
    await addATool(details).click();
    await expect(
      panel.getByRole("option", { name: "records.get", exact: true }),
    ).toBeVisible();
    await expect(panel).not.toContainText("Your account can't read");
  });
});

// From 768 to 1099 px step details cover the page, so a press on them lands
// on the panel's dimming layer, which must take it.
for (const { width, touch } of [
  { width: 800, touch: false },
  { width: 1024, touch: true },
])
  test.describe(`Add a tool at ${width} px${touch ? " with touch" : ""}`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: touch });

    test("a press on the dimmed step details lands on the scrim, closes the panel and puts focus back on Add a tool", async ({
      page,
    }) => {
      const details = await openOffline(page);
      if (touch) await addATool(details).tap();
      else await addATool(details).click();
      const panel = toolPanel(page);
      await expect(search(panel)).toBeFocused();
      const at = { x: 200, y: 450 };
      // An inert layer takes no press, so the browser hits what is under it.
      expect(
        await page.evaluate(
          ({ x, y }) =>
            !!document.elementFromPoint(x, y)?.matches(".sheet-scrim"),
          at,
        ),
      ).toBe(true);
      if (touch) await page.touchscreen.tap(at.x, at.y);
      else await page.mouse.click(at.x, at.y);
      await expect(panel).toHaveCount(0);
      await expect(addATool(details)).toBeFocused();
      await expect(details.dialogFor("assistant")).toBeVisible();
    });
  });

for (const size of [
  { width: 600, height: 900 },
  { width: 360, height: 640 },
])
  test.describe(`Add a tool on a ${size.width} px touchscreen`, () => {
    test.use({ viewport: size, hasTouch: true });

    test("the panel fills the screen over step details, and a tap adds Ask a person", async ({
      page,
    }) => {
      const details = await openOffline(page);
      await addATool(details).tap();
      const panel = toolPanel(page);
      await expect(search(panel)).toBeFocused();
      // Where the panel lands once its slide-in has ended.
      await panel.evaluate((element) =>
        Promise.all(element.getAnimations().map((motion) => motion.finished)),
      );
      const box = (await panel.boundingBox())!;
      expect(box.x).toBe(0);
      expect(box.width).toBe(size.width);
      expect(await pressLandsOnPanel(panel)).toBe(true);
      await panel
        .getByRole("option", { name: "Ask a person", exact: true })
        .tap({ timeout: 5000 });
      await expect(panel).toHaveCount(0);
      await expect(details.field("tools.0.name").locator("input")).toHaveValue(
        "ask_person",
      );
    });

    test("Close is a 44 px target, and a tap on it puts focus back on Add a tool", async ({
      page,
    }) => {
      const details = await openOffline(page);
      await addATool(details).tap();
      const panel = toolPanel(page);
      await expect(search(panel)).toBeFocused();
      const close = panel.getByRole("button", { name: "Close", exact: true });
      const box = (await close.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      await close.tap({ timeout: 5000 });
      await expect(panel).toHaveCount(0);
      await expect(addATool(details)).toBeFocused();
      await expect(details.dialogFor("assistant")).toBeVisible();
    });
  });
