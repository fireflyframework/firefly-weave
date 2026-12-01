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
// An agent's open tool at four sizes: its sticky back line sits flush with
// the top of what scrolls, never covers a field that takes focus (label
// included), and keeps the tool's name in view; a tool's action line shows
// whole in the list and gives way first on the back line.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { stringify } from "yaml";
import { CanvasPage, openStoredWorkflow, useNewEditor } from "./canvas-po";
import { applySource } from "./owned-actions";
import { StepDetailsPage } from "./step-details-po";
import { connected, newWorkflow, showView, tokenColor } from "./support";
import {
  RECORDED,
  agentLog,
  call,
  page as logPage,
  turn,
} from "../agent-log-fixture";
import { json, openRunLog, openSimulatedLog } from "./agent-log-po";

const SIZES = [
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 768, height: 1024 },
  { width: 360, height: 640 },
];
const action = (name: string, sideEffect: string) => ({
  apiVersion: "weave/v1alpha1",
  kind: "Action",
  metadata: { name, version: "1.0.0" },
  spec: {
    implementation: { uses: "weave-http@2.0.0" },
    sideEffect,
    timeoutSeconds: 30,
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, reason: { type: "string" } },
    },
    outputSchema: { type: "object" },
    connection: { connector: "weave-http@2.0.0" },
  },
});
const LONG = "archive_records_of_the_northern_region";
const source = stringify({
  apiVersion: "weave/v1alpha1",
  kind: "Workflow",
  metadata: { name: "agent-geometry", version: "1.0.0" },
  spec: {
    inputSchema: {
      type: "object",
      properties: { message: { type: "string" } },
    },
    outputSchema: {},
    connections: {
      ai: { connector: "weave-agentic-provider@1.0.0", required: true },
      records: { connector: "weave-http@2.0.0", required: true },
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
        review: {
          assignment: "leads",
          expirySeconds: 86400,
          distinctReviewer: false,
        },
        tools: [
          {
            name: LONG,
            description: "Archives a record. ".repeat(30),
            action: "records.archive-in-the-northern-region@1.0.0",
            connection: "records",
            approval: "auto",
          },
          {
            name: "look_up",
            description: "Reads a record.",
            action: "records.get@1.0.0",
            connection: "records",
          },
        ],
        memory: { scope: "step", window: 24, contextTokens: 8192 },
        limits: {
          maxIterations: 6,
          maxToolCalls: 12,
          parallelToolCalls: 4,
          maxTotalTokens: 60000,
          timeoutSeconds: 900,
          onToolError: "return_to_model",
        },
      },
    ],
    output: { literal: null },
  },
});

async function openAgent(page: Page, size: (typeof SIZES)[number]) {
  await useNewEditor(page);
  await connected(page, {
    catalog: [
      {
        id: "act-archive",
        document: action(
          "records.archive-in-the-northern-region",
          "non_idempotent",
        ),
      },
      { id: "act-get", document: action("records.get", "read_only") },
    ] as never,
  });
  await newWorkflow(page);
  await applySource(page, source);
  await page.setViewportSize(size);
  const details = new StepDetailsPage(page);
  if (size.width < 768) {
    const outline = page.getByRole("tree", { name: "Workflow steps" });
    if (!(await outline.isVisible())) await showView(page, "Outline");
    await outline.getByRole("treeitem", { name: /assistant/ }).click();
    await page
      .locator("#inspector")
      .getByRole("button", { name: "Open step details", exact: true })
      .click();
  } else await details.open("assistant");
  return details.field("tools");
}

/** Opens the long-named tool once its action is read. */
async function openTool(tools: Locator) {
  await tools.getByRole("button", { name: new RegExp(`^${LONG}, `) }).click();
  const back = tools.locator(".agent-tool-back");
  await expect(back).toBeVisible();
  await expect(
    tools.getByRole("switch", { name: "Ask a person to review each call" }),
  ).toBeVisible();
  return back;
}

for (const size of SIZES)
  test.describe(`an agent's open tool at ${size.width} px`, () => {
    test("focus by Tab or Shift+Tab onto a field the back line half covers shows the whole field below it", async ({
      page,
    }) => {
      const tools = await openAgent(page, size);
      const back = await openTool(tools);
      const details = tools.locator(".agent-tool-details");
      // Each stop the keyboard makes in the tool's details, in order: the
      // fields' controls and the menus and choices in their label rows.
      const stops = await details.evaluate((root) => {
        const stops = [
          ...root.querySelectorAll<HTMLElement>(
            "input, textarea, select, button, [tabindex], .cm-content",
          ),
        ].filter(
          (el) =>
            el.tabIndex >= 0 &&
            !(el as HTMLButtonElement).disabled &&
            el.getClientRects().length > 0,
        );
        stops.forEach((el, i) => el.setAttribute("data-stop", String(i)));
        return stops.length;
      });
      expect(stops).toBeGreaterThan(8);
      let checked = 0;
      for (let i = 0; i < stops; i++)
        for (const key of ["Tab", "Shift+Tab"]) {
          // From the stop just before it (Tab) or just after it (Shift+Tab).
          const from = details.locator(
            `[data-stop="${key === "Tab" ? i - 1 : i + 1}"]`,
          );
          if (!(await from.count())) continue;
          const target = details.locator(`[data-stop="${i}"]`);
          // The control's middle at the line's bottom edge: half covered.
          const covered = await target.evaluate((el) => {
            const line = document
              .querySelector(".agent-tool-back")!
              .getBoundingClientRect();
            let scroller = el.parentElement;
            while (
              scroller &&
              !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
            )
              scroller = scroller.parentElement;
            const box = el.getBoundingClientRect();
            scroller!.scrollTop += box.top + box.height / 2 - line.bottom;
            const after = el.getBoundingClientRect();
            return after.top < line.bottom && after.bottom > line.bottom;
          });
          if (!covered) continue;
          await from.evaluate((el) => el.focus({ preventScroll: true }));
          await page.keyboard.press(key);
          if (!(await target.evaluate((el) => el === document.activeElement)))
            continue;
          const line = (await back.boundingBox())!;
          const bottom = line.y + line.height;
          // A field taller than the room below the line keeps the
          // browser's own scroll: a text box's caret stays in view, so only
          // its top part may stay under the line.
          const tall = await target.evaluate((el, bottom) => {
            let scroller = el.parentElement;
            while (
              scroller &&
              !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
            )
              scroller = scroller.parentElement;
            const view = Math.min(
              scroller!.getBoundingClientRect().top + scroller!.clientHeight,
              innerHeight,
            );
            const field = el.closest(".param")!.getBoundingClientRect();
            return field.height > view - (bottom + 8);
          }, bottom);
          if (tall) {
            const box = (await target.boundingBox())!;
            expect(box.y + box.height).toBeGreaterThan(bottom + 8);
            continue;
          }
          const [fieldTop, field] = await target.evaluate((el) => {
            const param = el.closest(".param")!;
            const label = param.querySelector(".param-label")?.textContent;
            return [
              param.getBoundingClientRect().top,
              `${label?.trim()} (${el.tagName.toLowerCase()} ${el.getAttribute("role") ?? ""} top ${Math.round(el.getBoundingClientRect().top)})`,
            ] as const;
          });
          expect(
            fieldTop,
            `${key} onto ${field}: its field starts 8 below the back line`,
          ).toBeGreaterThanOrEqual(bottom + 8 - 0.5);
          checked++;
        }
      expect(checked).toBeGreaterThan(stops);
    });

    test("the back line sticks flush with the top of what scrolls and keeps the tool's name in view", async ({
      page,
    }) => {
      const tools = await openAgent(page, size);
      const back = await openTool(tools);
      // At the end of the tool's details the line, with its name, is in view.
      await tools
        .locator(".agent-tool-details > :last-child")
        .evaluate((last) => last.scrollIntoView({ block: "end" }));
      await expect(back).toBeInViewport({ ratio: 1 });
      await expect(back.locator(".agent-tool-name")).toHaveText(LONG);
      // Scrolled 24 px past where it starts to stick, nothing shows between
      // the line and the top of what scrolls, or the bars stuck there.
      const gap = await back.evaluate((line) => {
        let scroller = line.parentElement;
        while (
          scroller &&
          !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
        )
          scroller = scroller.parentElement;
        const covered = () =>
          Math.max(
            scroller!.getBoundingClientRect().top,
            ...[...document.querySelectorAll(".sd-segments, .sd-head")]
              .map((bar) => bar.getBoundingClientRect())
              .filter(
                (bar) =>
                  bar.height &&
                  bar.bottom <= line.getBoundingClientRect().top + 1,
              )
              .map((bar) => bar.bottom),
          );
        scroller!.scrollTop = 0;
        scroller!.scrollTop +=
          line.getBoundingClientRect().top - covered() + 24;
        return line.getBoundingClientRect().top - covered();
      });
      expect(Math.abs(gap)).toBeLessThanOrEqual(1);
    });
  });

for (const size of SIZES)
  test(`at ${size.width} px a tool's action line shows whole in the list, its status on its own line below a 900 px form, and gives way first on the back line`, async ({
    page,
  }) => {
    const tools = await openAgent(page, size);
    const lines = (scope: Locator) =>
      scope.locator(".agent-tool-what").evaluateAll((spans) =>
        spans.map((span) => {
          const box = span.getBoundingClientRect();
          const row = span.closest(".agent-tool-open, .agent-tool-back")!;
          const status = row.querySelector(".agent-tool-effect");
          const name = row.querySelector(".agent-tool-name")!;
          const shown = status?.textContent?.trim()
            ? status.getBoundingClientRect()
            : null;
          return {
            title: span.getAttribute("title"),
            text: span.textContent!.trim(),
            height: box.height,
            lineHeight: parseFloat(getComputedStyle(span).lineHeight),
            // Cut by an ellipsis or a clamp.
            cut:
              span.scrollWidth > span.clientWidth + 0.5 ||
              span.scrollHeight > span.clientHeight + 0.5,
            // Room to the row's status, when it has one beside the line.
            gap: shown ? shown.left - box.right : null,
            // The status on its own line: under the action line, at its
            // start.
            statusUnder: shown
              ? shown.top >= box.bottom - 0.5 &&
                Math.abs(shown.left - box.left) <= 1
              : null,
            // The name has all the room it needs before the action line
            // gets any: cut only where it can't fit on its own.
            nameRoom:
              name.clientWidth + 1 >=
              Math.min(name.scrollWidth, name.parentElement!.clientWidth),
            under: box.top >= name.getBoundingClientRect().bottom - 1,
          };
        }),
      );
    const form = await tools.evaluate(
      (field) => field.closest(".sd-pane")!.getBoundingClientRect().width,
    );
    // In the list, the whole action line shows: the version tells tools of
    // one action apart, and touch has no tooltip. Below a 900 px form the
    // row's status takes its own line under it; from 900 px it sits beside
    // the one-line action line, 12 px from it.
    await expect(tools.locator(".agent-tool-row")).toHaveCount(2);
    // A row's problem wraps inside the row, clear of its Remove button.
    await expect(tools.locator(".agent-tool-problem")).not.toHaveCount(0);
    const spill = await tools
      .locator(".agent-tool-problem")
      .evaluateAll((problems) =>
        problems.map((problem) => {
          const row = problem.closest(".agent-tool-open")!;
          return (
            problem.scrollWidth -
            problem.clientWidth +
            Math.max(
              0,
              problem.getBoundingClientRect().right -
                row.getBoundingClientRect().right,
            )
          );
        }),
      );
    for (const over of spill) expect(over).toBeLessThanOrEqual(0.5);
    const rows = await lines(tools.locator(".agent-tool-list"));
    expect(rows).toHaveLength(2);
    expect(rows.some((row) => row.statusUnder !== null)).toBe(true);
    for (const row of rows) {
      expect(row.title).toBe(row.text);
      if (form < 900) {
        expect(row.cut, `${row.text} at a ${form} px form`).toBe(false);
        if (row.statusUnder !== null) expect(row.statusUnder).toBe(true);
      } else {
        expect(row.height).toBeLessThanOrEqual(row.lineHeight + 1);
        if (row.gap !== null) expect(row.gap).toBeGreaterThanOrEqual(12 - 0.5);
      }
    }
    // On the back line the tool's whole name shows: the action line gives
    // way, beside it from a 480 px form, under it below.
    await openTool(tools);
    const [line] = await lines(tools.locator(".agent-tool-back"));
    expect(line.title).toBe(line.text);
    expect(line.height).toBeLessThanOrEqual(line.lineHeight + 1);
    expect(line.nameRoom).toBe(true);
    expect(line.under).toBe(form < 480);
  });

test.describe("on a touchscreen", () => {
  test.use({ hasTouch: true });
  test("a tap on Name or Description, half under the back line, leaves the scroll where it is", async ({
    page,
  }) => {
    const tools = await openAgent(page, SIZES[3]);
    await tools.getByRole("button", { name: /^look_up, / }).click();
    await expect(tools.locator(".agent-tool-back")).toBeVisible();
    const details = tools.locator(".agent-tool-details");
    const scrollOf = (target: Locator) =>
      target.evaluate(async (el) => {
        // Two frames, so a scroll the tap starts has landed.
        for (let i = 0; i < 2; i++)
          await new Promise((done) => requestAnimationFrame(done));
        let scroller = el.parentElement;
        while (
          scroller &&
          !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
        )
          scroller = scroller.parentElement;
        return scroller!.scrollTop;
      });
    for (const [label, selector] of [
      ["Name", '[data-param="tools.1.name"] input'],
      ["Description", '[data-param="tools.1.description"] textarea'],
    ] as const) {
      const target = details.locator(selector);
      // The control's middle at the line's bottom edge; the tap lands on
      // the middle of the half that shows.
      const point = await target.evaluate((el) => {
        const line = document
          .querySelector(".agent-tool-back")!
          .getBoundingClientRect();
        let scroller = el.parentElement;
        while (
          scroller &&
          !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
        )
          scroller = scroller.parentElement;
        const box = el.getBoundingClientRect();
        scroller!.scrollTop += box.top + box.height / 2 - line.bottom;
        const after = el.getBoundingClientRect();
        return {
          x: after.left + after.width / 2,
          y: (line.bottom + after.bottom) / 2,
        };
      });
      const before = await scrollOf(target);
      await page.touchscreen.tap(point.x, point.y);
      await expect(target).toBeFocused();
      expect(await scrollOf(target), `a tap on ${label}`).toBe(before);
    }
  });
});

for (const size of SIZES)
  test(`at ${size.width} px Tab and Shift+Tab onto Name or Description, above the back line or half under it, show the whole field 8 px below it`, async ({
    page,
  }) => {
    const tools = await openAgent(page, size);
    await tools.getByRole("button", { name: /^look_up, / }).click();
    const back = tools.locator(".agent-tool-back");
    await expect(back).toBeVisible();
    const details = tools.locator(".agent-tool-details");
    const stops = await details.evaluate((root) => {
      const stops = [
        ...root.querySelectorAll<HTMLElement>(
          "input, textarea, select, button, [tabindex], .cm-content",
        ),
      ].filter(
        (el) =>
          el.tabIndex >= 0 &&
          !(el as HTMLButtonElement).disabled &&
          el.getClientRects().length > 0,
      );
      stops.forEach((el, i) => el.setAttribute("data-stop", String(i)));
      return stops.length;
    });
    for (const [label, selector] of [
      ["Name", '[data-param="tools.1.name"] input'],
      ["Description", '[data-param="tools.1.description"] textarea'],
    ] as const) {
      const target = details.locator(selector);
      const at = Number(await target.getAttribute("data-stop"));
      for (const key of ["Tab", "Shift+Tab"])
        for (const start of ["above", "half"] as const) {
          const from = details.locator(
            `[data-stop="${key === "Tab" ? at - 1 : at + 1}"]`,
          );
          expect(at + (key === "Tab" ? -1 : 1)).toBeLessThan(stops);
          // The field wholly above the line, or its control's middle at the
          // line's bottom edge.
          await target.evaluate((el, start) => {
            const line = document
              .querySelector(".agent-tool-back")!
              .getBoundingClientRect();
            let scroller = el.parentElement;
            while (
              scroller &&
              !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
            )
              scroller = scroller.parentElement;
            const field = el.closest(".param")!.getBoundingClientRect();
            const box = el.getBoundingClientRect();
            scroller!.scrollTop +=
              start === "above"
                ? field.bottom - line.top + 4
                : box.top + box.height / 2 - line.bottom;
          }, start);
          await from.evaluate((el) => el.focus({ preventScroll: true }));
          await page.keyboard.press(key);
          await expect(target).toBeFocused();
          const line = (await back.boundingBox())!;
          const bottom = line.y + line.height;
          const field = await target.evaluate(
            (el) => el.closest(".param")!.getBoundingClientRect().top,
          );
          expect(
            field,
            `${key} onto ${label} from ${start} the line: its field starts 8 below it`,
          ).toBeGreaterThanOrEqual(bottom + 8 - 0.5);
        }
    }
  });

// The agent log in step details: where its lines stack, how wide Output
// opens for it, and what its activation picker counts.
test.describe("the agent log's geometry", () => {
  for (const size of [
    { width: 1440, height: 900 },
    { width: 768, height: 1024 },
    { width: 360, height: 640 },
  ])
    test(`at ${size.width} px a call's labels sit beside its values from a 300 px log, above them below it`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      const { log } = await openRunLog(page, json(logPage([RECORDED])));
      await expect(log.locator(".al-turns")).toBeVisible();
      const width = (await log.boundingBox())!.width;
      const label = (await log.locator(".al-kv dt").first().boundingBox())!;
      const value = (await log.locator(".al-kv dd").first().boundingBox())!;
      const beside = Math.abs(label.y - value.y) < 2;
      expect({ width: Math.round(width), beside }).toEqual({
        width: Math.round(width),
        beside: width >= 300,
      });
      // A 360 px phone's log is 328 wide: it keeps labels beside values.
      if (size.width === 360) expect(beside).toBe(true);
    });

  test("at 1440 px Output opens at 440 px for Agent log, with its header on one row, and goes back for Schema", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const { log, pane } = await openRunLog(page, json(logPage([RECORDED])));
    await expect(log.locator(".al-turns")).toBeVisible();
    const output = page.locator('[data-region="output"]');
    expect(
      Math.round((await output.boundingBox())!.width),
    ).toBeGreaterThanOrEqual(440);
    const top = async (selector: string) =>
      Math.round((await log.locator(selector).boundingBox())!.y);
    const pill = await top(".al-pill");
    expect(await top(".al-totals")).toBeLessThanOrEqual(pill + 4);
    expect(await top(".al-head button")).toBeLessThanOrEqual(pill + 4);
    await pane.getByRole("radio", { name: "Schema" }).click();
    await expect
      .poll(async () => Math.round((await output.boundingBox())!.width))
      .toBeLessThan(440);
  });

  for (const touch of [false, true])
    for (const size of [
      { width: 768, height: 1024 },
      { width: 360, height: 640 },
    ])
      test(`at ${size.width} px${touch ? " on a touchscreen" : ""} an agent's Output keeps its views and search on one row, its title only for screen readers`, async ({
        browser,
      }) => {
        const context = await browser.newContext({
          viewport: size,
          hasTouch: touch,
        });
        const page = await context.newPage();
        const { pane } = await openRunLog(page, json(logPage([RECORDED])));
        const top = async (locator: Locator) =>
          Math.round((await locator.boundingBox())!.y);
        const views = pane.getByRole("radiogroup", { name: "Output view" });
        const search = pane.getByRole("button", { name: "Search output" });
        if (touch && size.width === 768) {
          // Three 44 px icons, the chosen word and the search don't fit the
          // data pane's row on a touch tablet: the search takes the next
          // row, inside the pane.
          const box = (await pane.boundingBox())!;
          const found = (await search.boundingBox())!;
          expect(found.x + found.width).toBeLessThanOrEqual(box.x + box.width);
          // At the end of its row, under the views' end.
          const head = (await pane.locator(".sd-pane-head").boundingBox())!;
          expect(found.x + found.width).toBeGreaterThanOrEqual(
            head.x + head.width - 24,
          );
        } else
          expect(
            Math.abs((await top(search)) - (await top(views))),
          ).toBeLessThan(8);
        // The pane switch names the pane: the title stays for screen readers.
        await expect(pane.getByRole("heading", { name: "Output" })).toHaveCount(
          1,
        );
        expect(
          (await pane.locator(".sd-pane-title").boundingBox())!.width,
        ).toBeLessThanOrEqual(1);
        if (touch)
          for (const view of ["Schema", "Table", "JSON"])
            expect(
              (await pane.getByRole("radio", { name: view }).boundingBox())!
                .width,
            ).toBeGreaterThanOrEqual(44);
        await context.close();
      });

  test("in run mode the read-only Model field draws one string, 'Choose a model' in the warning ink", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openRunLog(page, json(logPage([RECORDED])));
    const field = page.locator("weave-model-field .choice-field").first();
    const input = field.locator("input");
    // The input's own text and placeholder stay unpainted: the shown value is the field's only string.
    for (const part of [null, "::placeholder"])
      expect(
        await input.evaluate(
          (element, pseudo) =>
            getComputedStyle(element, pseudo).webkitTextFillColor,
          part,
        ),
      ).toBe("rgba(0, 0, 0, 0)");
    const shown = field.locator(".choice-value-placeholder");
    await expect(shown).toHaveText("Choose a model");
    const warning = await tokenColor(page, "--warning-ink");
    await expect(shown).toHaveCSS("color", warning);
    // What paints the text, past run mode's text fill for its fields.
    await expect(shown).toHaveCSS("-webkit-text-fill-color", warning);
  });

  for (const input of ["as it opens", "at its widest"] as const)
    test(`at 1100 px Output opens for Agent log inside step details with Input ${input}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1100, height: 800 });
      const { log, pane } = await openRunLog(page, json(logPage([RECORDED])));
      await expect(log.locator(".al-turns")).toBeVisible();
      const dialog = page.getByRole("dialog", { name: /^Step details: / });
      if (input === "at its widest") {
        await pane.getByRole("radio", { name: "Schema" }).click();
        await dialog.getByRole("separator", { name: "Resize Input" }).focus();
        await page.keyboard.press("End");
        await pane.getByRole("radio", { name: "Agent log" }).click();
        await expect(log.locator(".al-turns")).toBeVisible();
      }
      const box = async (selector: string) =>
        (await dialog.locator(selector).boundingBox())!;
      const output = await box('[data-region="output"]');
      const parameters = await box('[data-region="parameters"]');
      const panes = (await dialog.boundingBox())!;
      expect(output.x + output.width).toBeLessThanOrEqual(
        panes.x + panes.width + 1,
      );
      expect(parameters.width).toBeGreaterThanOrEqual(368);
      expect(Math.round(output.width)).toBeGreaterThanOrEqual(400);
    });

  // Every view that opens Output wider keeps each pane inside the window
  // through any resize, while it shows and after another view. Studio renders
  // after a click returns: each check waits for the view it names, and reads
  // the edges until they settle.
  const wider: Record<
    string,
    {
      open: (page: Page) => Promise<Locator>;
      show: (pane: Locator) => Promise<void>;
      leave: (pane: Locator) => Promise<void>;
    }
  > = {
    "Agent log": {
      open: async (page) =>
        (await openRunLog(page, json(logPage([RECORDED])))).pane,
      show: async (pane) => {
        await pane.getByRole("radio", { name: "Agent log" }).click();
        await expect(pane.locator("weave-agent-log .al-turns")).toBeVisible();
      },
      leave: async (pane) => {
        await pane.getByRole("radio", { name: "Schema" }).click();
      },
    },
    // The Test answer takes the Output pane's place; Cancel brings Schema back.
    "Test answer": {
      open: async (page) => {
        await openSimulatedLog(page);
        const region = page.locator('[data-region="output"]');
        await region.getByRole("radio", { name: "Schema" }).click();
        return region;
      },
      show: async (region) => {
        await region.getByRole("button", { name: "Edit test answer" }).click();
        await expect(
          region.locator("weave-agent-answer-editor .sd-pane-title"),
        ).toHaveText("Test answer");
      },
      leave: async (region) => {
        await region
          .locator("weave-agent-answer-editor")
          .getByRole("button", { name: "Cancel" })
          .click();
        await expect(region.locator("weave-agent-answer-editor")).toHaveCount(
          0,
        );
      },
    },
  };
  for (const [view, how] of Object.entries(wider))
    test(`at 1100 px resizing either pane while ${view} shows keeps every pane inside the window`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1100, height: 800 });
      const pane = await how.open(page);
      await how.show(pane);
      const dialog = page.getByRole("dialog", { name: /^Step details: / });
      const inside = async (when: string) => {
        // Two frames: the render a resize or a view asked for has run.
        await page.evaluate(
          () =>
            new Promise<void>((done) =>
              requestAnimationFrame(() => requestAnimationFrame(() => done())),
            ),
        );
        for (const region of ["input", "parameters", "output"])
          await expect
            .poll(
              async () => {
                const box = (await dialog
                  .locator(`[data-region="${region}"]`)
                  .boundingBox())!;
                return Math.round(box.x + box.width);
              },
              { message: `${region}'s right edge ${when}` },
            )
            .toBeLessThanOrEqual(1100);
      };
      // A 3 px drag each way, and the keys: some move a pane, some can't.
      const drags: Record<string, number> = {
        "drag left": -3,
        "drag right": 3,
      };
      for (const side of ["Output", "Input"])
        for (const action of [
          "drag left",
          "drag right",
          "End",
          "ArrowLeft",
          "ArrowRight",
        ]) {
          const separator = dialog.getByRole("separator", {
            name: `Resize ${side}`,
          });
          if (action in drags) {
            const box = (await separator.boundingBox())!;
            await page.mouse.move(
              box.x + box.width / 2,
              box.y + box.height / 2,
            );
            await page.mouse.down();
            await page.mouse.move(
              box.x + box.width / 2 + drags[action]!,
              box.y + box.height / 2,
            );
            await page.mouse.up();
          } else {
            await separator.focus();
            await page.keyboard.press(action);
          }
          const when = `after ${action} on ${side}`;
          await inside(`${when}, ${view} shown`);
          await how.leave(pane);
          // Schema drawn: Output no longer keeps the view's least width.
          await expect(
            dialog.getByRole("separator", { name: "Resize Output" }),
          ).toHaveAttribute("aria-valuemin", "240");
          await inside(`${when}, then Schema`);
          await how.show(pane);
        }
    });

  test("at 1100 px a resize that moves nothing while the log shows keeps the person's widths for Schema", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 800 });
    const { log, pane } = await openRunLog(page, json(logPage([RECORDED])));
    await expect(log.locator(".al-turns")).toBeVisible();
    const dialog = page.getByRole("dialog", { name: /^Step details: / });
    const separator = dialog.getByRole("separator", { name: "Resize Output" });
    const widths = async () => {
      const width = async (region: string) =>
        Math.round(
          (await dialog.locator(`[data-region="${region}"]`).boundingBox())!
            .width,
        );
      return { input: await width("input"), output: await width("output") };
    };
    const schema = async () => {
      await pane.getByRole("radio", { name: "Schema" }).click();
      await expect(separator).toHaveAttribute("aria-valuemin", "240");
    };
    const agentLog = async () => {
      await pane.getByRole("radio", { name: "Agent log" }).click();
      await expect(log.locator(".al-turns")).toBeVisible();
      await expect(separator).not.toHaveAttribute("aria-valuemin", "240");
    };
    // The person's widths, as Schema draws them.
    await schema();
    const own = await widths();
    await agentLog();
    const drawn = await widths();
    // Output is as wide as the log can draw it: End and ArrowLeft move nothing.
    await separator.focus();
    for (const key of ["End", "ArrowLeft"]) {
      await page.keyboard.press(key);
      await expect(separator).toHaveAttribute(
        "aria-valuenow",
        String(drawn.output),
      );
    }
    // A drag that ends where it started.
    const box = (await separator.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 40, y);
    await page.mouse.move(x, y);
    await page.mouse.up();
    await expect(separator).toHaveAttribute(
      "aria-valuenow",
      String(drawn.output),
    );
    await schema();
    await expect.poll(widths).toEqual(own);
  });

  test("Resize Output says the width drawn, and the log's width as its least while the log shows", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const { log, pane } = await openRunLog(page, json(logPage([RECORDED])));
    await expect(log.locator(".al-turns")).toBeVisible();
    const separator = page
      .getByRole("dialog", { name: /^Step details: / })
      .getByRole("separator", { name: "Resize Output" });
    const output = page.locator('[data-region="output"]');
    const drawn = async () =>
      String(Math.round((await output.boundingBox())!.width));
    await expect(separator).toHaveAttribute("aria-valuenow", await drawn());
    await expect(separator).toHaveAttribute("aria-valuemin", "440");
    await pane.getByRole("radio", { name: "Schema" }).click();
    await expect(separator).toHaveAttribute("aria-valuemin", "240");
    await expect(separator).toHaveAttribute("aria-valuenow", await drawn());
  });

  test("in a log under 400 px a turn scrolled into view clears totals on two rows", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    const { log } = await openRunLog(page, json(logPage([RECORDED])));
    await expect(log.locator(".al-turns")).toBeVisible();
    expect((await log.boundingBox())!.width).toBeLessThan(400);
    // 52 px for one row of totals and 8 px of room, 24 more for the second row.
    await expect(log.locator(".al-turn").first()).toHaveCSS(
      "scroll-margin-top",
      "76px",
    );
  });

  test("at 360 px the log's totals stick below the pane tabs as the sheet scrolls", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    const turns = Array.from({ length: 8 }, (_, index) =>
      turn({
        turn: index + 1,
        calls: [call({ instance_key: `assistant#${index + 1}.1` })],
      }),
    );
    const { log } = await openRunLog(
      page,
      json(logPage([agentLog({ turns })])),
    );
    await log.getByRole("button", { name: "Expand all" }).click();
    const head = log.locator(".al-head");
    // Scroll whatever scrolls the log by 600 px.
    await head.evaluate((element) => {
      let scroller = element.parentElement;
      while (
        scroller &&
        !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
      )
        scroller = scroller.parentElement;
      scroller?.scrollBy(0, 600);
    });
    const tabs = (await page
      .getByRole("tablist", { name: "Step details panes" })
      .boundingBox())!;
    const box = (await head.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(tabs.y + tabs.height - 1);
    const covered = await head.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(
        rect.x + rect.width / 2,
        rect.y + rect.height / 2,
      );
      return !hit || !element.contains(hit);
    });
    expect(covered).toBe(false);
  });

  test("on a 768 px touchscreen the activation picker's buttons are 44 px", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 768, height: 1024 },
      hasTouch: true,
    });
    const page = await context.newPage();
    const activation = (n: number) =>
      agentLog({ instance_key: `assistant[${n}]`, turns: [turn()] });
    const { log } = await openRunLog(
      page,
      json(logPage([activation(0), activation(1)])),
    );
    const items = log.getByRole("group", { name: "Items of assistant" });
    for (const name of ["Previous item", "Next item"]) {
      const box = (await items.getByRole("button", { name }).boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
    await context.close();
  });

  for (const size of [
    { width: 1440, height: 900 },
    { width: 360, height: 640 },
  ])
    test(`at ${size.width} px the activation picker comes first and counts the first activations while more exist`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      const activation = (n: number) =>
        agentLog({ instance_key: `assistant[${n}]`, turns: [turn()] });
      const { log } = await openRunLog(page, (route) =>
        new URL(route.request().url()).searchParams.get("cursor")
          ? route.fulfill({ json: logPage([activation(20)]) })
          : route.fulfill({
              json: logPage(
                Array.from({ length: 20 }, (_, n) => activation(n)),
                "next",
              ),
            }),
      );
      const items = log.getByRole("group", { name: "Items of assistant" });
      await expect(items).toContainText("Item 1 of the first 20");
      const picker = (await items.boundingBox())!;
      const head = (await log.locator(".al-head").boundingBox())!;
      expect(picker.y).toBeLessThan(head.y);
      // Show more sits at the picker row's end.
      const row = (await log.locator(".al-items").boundingBox())!;
      const more = (await log
        .getByRole("button", { name: "Show more" })
        .boundingBox())!;
      expect(more.x + more.width).toBeGreaterThanOrEqual(row.x + row.width - 1);
      await log.getByRole("button", { name: "Show more" }).click();
      await expect(items).toContainText("Item 1 of 21");
    });
});

/** Two agents side by side in a decision's paths, and a step after them. */
const chipsSource = stringify(
  {
    apiVersion: "weave/v1alpha1",
    kind: "Workflow",
    metadata: { name: "agent-chips", version: "1.0.0" },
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
          id: "route",
          kind: "switch",
          cases: [
            {
              when: { literal: true },
              steps: [{ ...chipAgent("assistant") }],
            },
          ],
          default: { steps: [{ ...chipAgent("triage") }] },
        },
        { id: "reply", kind: "transform", value: { literal: 1 } },
      ],
      output: { literal: null },
    },
  },
  { aliasDuplicateObjects: false },
);
function chipAgent(id: string) {
  return {
    id,
    kind: "agent",
    uses: "weave-agentic-turn@1.0.0",
    profile: id,
    connection: "ai",
    instructions: { literal: "Answer." },
    prompt: { ref: "/input/message" },
    tools: [],
    memory: { scope: "step", window: 24, contextTokens: 8192 },
    limits: {
      maxIterations: 6,
      maxToolCalls: 12,
      parallelToolCalls: 4,
      maxTotalTokens: 60000,
      timeoutSeconds: 900,
      onToolError: "return_to_model",
    },
  };
}

/**
 * Two agents in a row after the Manual form trigger, then a step: the
 * neighbors whose gaps 2.1 sets.
 */
const neighborsSource = stringify(
  {
    apiVersion: "weave/v1alpha1",
    kind: "Workflow",
    metadata: { name: "agent-neighbors", version: "1.0.0" },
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
        chipAgent("assistant"),
        chipAgent("triage"),
        { id: "reply", kind: "transform", value: { literal: 1 } },
      ],
      output: { literal: null },
    },
  },
  { aliasDuplicateObjects: false },
);
/** An agent alone in a loop's body. */
const loopSource = stringify(
  {
    apiVersion: "weave/v1alpha1",
    kind: "Workflow",
    metadata: { name: "agent-loop", version: "1.0.0" },
    spec: {
      inputSchema: {
        type: "object",
        properties: {
          message: { type: "string" },
          orders: { type: "array", items: { type: "string" } },
        },
      },
      outputSchema: {},
      connections: {
        ai: { connector: "weave-agentic-provider@1.0.0", required: true },
      },
      steps: [
        {
          id: "each",
          kind: "forEach",
          items: { ref: "/input/orders" },
          concurrency: 1,
          maxItems: 100,
          collect: "all",
          body: { steps: [chipAgent("assistant")], output: { ref: "/item" } },
        },
      ],
      output: { literal: null },
    },
  },
  { aliasDuplicateObjects: false },
);

/** The canvas's zoom as drawn, not the rounded percent the toolbar shows. */
const drawnZoom = (page: Page): Promise<number> =>
  page
    .locator(".canvas-v2 weave-sub-node-row")
    .first()
    .evaluate((row: HTMLElement) =>
      Number(row.style.getPropertyValue("--zoom")),
    );

/** Zooms with Ctrl and the wheel to `zoom` within 0.0005, so a switch point can be crossed by 0.002. */
async function zoomExactly(page: Page, canvas: CanvasPage, zoom: number) {
  const area = (await canvas.root.boundingBox())!;
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
  const now = await drawnZoom(page);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -Math.log(zoom / now) / 0.0015);
  await page.keyboard.up("Control");
  await expect.poll(() => drawnZoom(page)).toBeCloseTo(zoom, 3);
}

/** Screen boxes of one agent's chips, left to right. */
const chipBoxes = (page: Page, step: string) =>
  page
    .locator(`.sub-node-chip[data-chip-step="${step}"]`)
    .evaluateAll((elements) =>
      elements.map((element) => {
        const box = element.getBoundingClientRect();
        return { left: box.left, right: box.right };
      }),
    );

/** Zooms with Ctrl and the wheel over the canvas, as a person does. */
async function zoomTo(page: Page, canvas: CanvasPage, percent: number) {
  const area = (await canvas.root.boundingBox())!;
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
  const now = await canvas.zoomPercent();
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -Math.log(percent / now) / 0.0015);
  await page.keyboard.up("Control");
  await expect
    .poll(async () => Math.abs((await canvas.zoomPercent()) - percent))
    .toBeLessThanOrEqual(1);
}

/** Every pair of boxes among the chips, tiles and labels that overlap. */
async function overlaps(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const named = [
      ...document.querySelectorAll<HTMLElement>(
        ".canvas-v2 .sub-node-chip, .canvas-v2 .tile-body, .canvas-v2 .tile-label",
      ),
    ]
      .filter((element) => element.getClientRects().length > 0)
      .map((element) => ({
        name:
          element.dataset["chipSlot"] !== undefined
            ? `${element.dataset["chipStep"]}:${element.dataset["chipSlot"]}`
            : `${element.className.split(" ")[0]}:${element.closest<HTMLElement>(".tile-node")?.dataset["tile"]}`,
        box: element.getBoundingClientRect(),
        element,
      }));
    const found: string[] = [];
    for (let i = 0; i < named.length; i++)
      for (let j = i + 1; j < named.length; j++) {
        const a = named[i]!;
        const b = named[j]!;
        if (a.element.contains(b.element) || b.element.contains(a.element))
          continue;
        const x =
          Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
        const y =
          Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
        if (x > 0.5 && y > 0.5) found.push(`${a.name} × ${b.name}`);
      }
    return found;
  });
}

/** Each switch point of 2.1's chip text, crossed by 0.2% each way. */
const SWITCH_POINTS = [
  { zoom: 1, show: "words" },
  { zoom: 0.852, show: "words" },
  { zoom: 0.848, show: "icon" },
  { zoom: 0.602, show: "icon" },
  { zoom: 0.598, show: "diamonds" },
  { zoom: 0.302, show: "diamonds" },
  { zoom: 0.298, show: "tile" },
] as const;
const CHIP_SIZES = [
  { width: 1440, height: 900, touch: false },
  { width: 600, height: 500, touch: false },
  { width: 360, height: 640, touch: false },
  { width: 360, height: 640, touch: true },
];
for (const size of CHIP_SIZES)
  test.describe(`an agent's chips at ${size.width} px${size.touch ? " on a touchscreen" : ""}`, () => {
    test.use({
      viewport: { width: size.width, height: size.height },
      hasTouch: size.touch,
    });

    test("keep their size and spacing at each zoom, overlap nothing and widen no page", async ({
      page,
    }) => {
      const canvas = await openStoredWorkflow(page, {
        id: "agent-chips-geometry",
        source: chipsSource,
      });
      const chips = page.locator('.sub-node-chip[data-chip-step="assistant"]');
      const tile = canvas.tileBody("assistant");
      await zoomTo(page, canvas, 100);
      const row = page
        .locator("weave-sub-node-row")
        .filter({ has: chips.first() });
      // Words from 85%, the icon alone from 60% to 84%, the diamonds only
      // below 60% and the tile alone below 30%: each switch point crossed.
      for (const { zoom, show } of SWITCH_POINTS) {
        await zoomExactly(page, canvas, zoom);
        const where = `${(zoom * 100).toFixed(1)}%`;
        if (show === "diamonds" || show === "tile") {
          for (const chip of await chips.all())
            await expect(chip, `${where} chip`).toBeHidden();
          await expect(row.locator(".sub-node-links"), where).toBeHidden();
          const diamonds = row.locator(".sub-node-handle");
          await expect(diamonds, where).toHaveCount(4);
          for (const diamond of await diamonds.all())
            await expect(diamond, `${where} diamond`).toBeVisible({
              visible: show === "diamonds",
            });
          await expect(tile, `${where} tile`).toBeVisible();
        } else {
          const boxes = await chips.evaluateAll((elements) =>
            elements.map((element) => {
              const box = element.getBoundingClientRect();
              const value = element.querySelector<HTMLElement>(".chip-value")!;
              const icons = [
                ...element.querySelectorAll<HTMLElement>(
                  ".chip-icon, .chip-alert",
                ),
              ].filter((icon) => icon.getClientRects().length > 0);
              const icon = icons[0]
                ?.querySelector("svg")
                ?.getBoundingClientRect();
              return {
                x: box.x,
                y: box.y,
                width: box.width,
                height: box.height,
                // A cut value ends with an ellipsis; never clipped bare.
                clipped:
                  value.getClientRects().length > 0 &&
                  value.scrollWidth > value.clientWidth + 0.5 &&
                  getComputedStyle(value).textOverflow !== "ellipsis",
                words: value.getClientRects().length > 0,
                needs: element.dataset["state"] !== "ok",
                icons: icons.length,
                alert: icons[0]?.classList.contains("chip-alert") ?? false,
                icon: icon ? { width: icon.width, height: icon.height } : null,
              };
            }),
          );
          expect(boxes, where).toHaveLength(4);
          const body = (await tile.boundingBox())!;
          for (const [index, box] of boxes.entries()) {
            if (show === "icon") {
              // One icon, never under 14 px on screen; a slot
              // that needs something shows its warning in the icon's place.
              const what = `${where} chip ${index} icon`;
              expect(box.icons, what).toBe(1);
              expect(box.alert, `${what} is the warning`).toBe(box.needs);
              expect(box.icon!.width, what).toBeGreaterThanOrEqual(14 - 0.25);
              expect(box.icon!.height, what).toBeGreaterThanOrEqual(14 - 0.25);
            }
            expect(box.width, `${where} chip ${index} width`).toBeCloseTo(
              80 * zoom,
              0,
            );
            // Below 768 px a chip is its own 44 px target.
            expect(box.height, `${where} chip ${index} height`).toBeCloseTo(
              (size.width < 768 ? 44 : 40) * zoom,
              0,
            );
            expect(box.clipped, `${where} chip ${index} clipped`).toBe(false);
            expect(box.words, `${where} chip ${index} words`).toBe(
              show === "words",
            );
            expect(
              box.y - (body.y + body.height),
              `${where} chip ${index} top`,
            ).toBeCloseTo(24 * zoom, 0);
            if (index)
              expect(
                box.x - boxes[index - 1]!.x,
                `${where} chips ${index - 1} and ${index} apart`,
              ).toBeCloseTo(84 * zoom, 0);
          }
          if (size.touch) {
            // With touch a chip's target is 44 px tall at 100%.
            const target = await chips.first().evaluate((element) => {
              const after = getComputedStyle(element, "::after");
              const height = element.getBoundingClientRect().height;
              return after.content === "none"
                ? height
                : height - parseFloat(after.top) - parseFloat(after.bottom);
            });
            expect(target, `${where} touch target`).toBeGreaterThanOrEqual(
              44 * zoom - 0.5,
            );
          }
        }
        expect(await overlaps(page), where).toEqual([]);
        const sideways = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        expect(sideways, `${where} sideways scroll`).toBeLessThanOrEqual(0);
      }
    });

    test("draw the icon alone centered on its chip from 60% to 84%", async ({
      page,
    }) => {
      // Fails today: in icon mode the label keeps its 4 px gap after the
      // icon, so the icon sits about 2 px left of the chip's center.
      test.fail();
      const canvas = await openStoredWorkflow(page, {
        id: "agent-chips-centered",
        source: chipsSource,
      });
      const chips = page.locator('.sub-node-chip[data-chip-step="assistant"]');
      await zoomTo(page, canvas, 100);
      for (const zoom of [0.848, 0.602]) {
        await zoomExactly(page, canvas, zoom);
        const offsets = await chips.evaluateAll((elements) =>
          elements.map((element) => {
            const box = element.getBoundingClientRect();
            const icon = [
              ...element.querySelectorAll<HTMLElement>(
                ".chip-icon, .chip-alert",
              ),
            ]
              .find((each) => each.getClientRects().length > 0)!
              .querySelector("svg")!
              .getBoundingClientRect();
            return Math.abs(icon.x + icon.width / 2 - (box.x + box.width / 2));
          }),
        );
        expect(
          offsets,
          `${(zoom * 100).toFixed(1)}% icon offsets`,
        ).toHaveLength(4);
        for (const [index, offset] of offsets.entries())
          expect(
            offset,
            `${(zoom * 100).toFixed(1)}% chip ${index} icon centered`,
          ).toBeLessThanOrEqual(1);
      }
    });

    test("keep 28 to the next agent, 22 to the next step's label and 16 to the trigger's at each zoom that shows them", async ({
      page,
    }) => {
      const canvas = await openStoredWorkflow(page, {
        id: "agent-chips-neighbors",
        source: neighborsSource,
      });
      const label = async (tile: string) =>
        (await page
          .locator(`.tile-node[data-tile="${tile}"] .tile-label`)
          .boundingBox())!;
      await zoomTo(page, canvas, 100);
      for (const zoom of [1, 0.852, 0.602]) {
        await zoomExactly(page, canvas, zoom);
        const where = `${(zoom * 100).toFixed(1)}%`;
        const first = await chipBoxes(page, "assistant");
        const second = await chipBoxes(page, "triage");
        const trigger = await label("$trigger:manual");
        const next = await label("reply");
        // Gaps in canvas units: one unit is one CSS pixel at 100%.
        const gaps = {
          trigger: (first[0]!.left - (trigger.x + trigger.width)) / zoom,
          agents: (second[0]!.left - first[3]!.right) / zoom,
          label: (next.x - second[3]!.right) / zoom,
        };
        expect(gaps.agents, `${where} between two agents`).toBeCloseTo(28, 0);
        expect(
          gaps.label,
          `${where} to the next step's label`,
        ).toBeGreaterThanOrEqual(22 - 0.5);
        // Below 100% the label block is 232 wide: 22 is all there is.
        if (zoom < 1)
          expect(gaps.label, `${where} to the next step's label`).toBeCloseTo(
            22,
            0,
          );
        expect(
          gaps.trigger,
          `${where} to the trigger's label`,
        ).toBeGreaterThanOrEqual(16 - 0.5);
        expect(await overlaps(page), where).toEqual([]);
      }
    });

    test("keep 18 to the frame of a loop whose body is one agent", async ({
      page,
    }) => {
      // Fails today: a loop's frame keeps its 64-unit sides around an agent,
      // so its chips sit 2 units from the border instead of 18.
      test.fail();
      const canvas = await openStoredWorkflow(page, {
        id: "agent-chips-loop",
        source: loopSource,
      });
      const frame = page.locator('.canvas-v2 .loop-frame[data-frame="each"]');
      await zoomTo(page, canvas, 100);
      for (const zoom of [1, 0.852, 0.602]) {
        await zoomExactly(page, canvas, zoom);
        const where = `${(zoom * 100).toFixed(1)}%`;
        const chips = await chipBoxes(page, "assistant");
        const box = (await frame.boundingBox())!;
        expect(
          (chips[0]!.left - box.x) / zoom,
          `${where} to the frame's left side`,
        ).toBeCloseTo(18, 0);
        expect(
          (box.x + box.width - chips[3]!.right) / zoom,
          `${where} to the frame's right side`,
        ).toBeCloseTo(18, 0);
        expect(await overlaps(page), where).toEqual([]);
      }
    });
  });
