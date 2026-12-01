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
// A tool's Fixed fields: each field chooses The model decides or Fixed. An
// empty field is the model's; Fixed shows its value, and The model decides
// clears it, so the workflow holds a fixed value only while one is set. The
// choice works from the keyboard as a radio group, and keeps its size at
// 1440, 768 and 360 px.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { parse, stringify } from "yaml";
import { LOG_RUN } from "../agent-log-fixture";
import { agentRun, WORKFLOW } from "./agent-log-po";
import { useNewEditor } from "./canvas-po";
import { applySource } from "./owned-actions";
import { openRunsTab, VERSIONS } from "./runs-po";
import { StepDetailsPage } from "./step-details-po";
import { connected, newWorkflow, showView, sourceText } from "./support";

const UPDATE = {
  apiVersion: "weave/v1alpha1",
  kind: "Action",
  metadata: { name: "records.update", version: "1.0.0" },
  spec: {
    implementation: { uses: "weave-http@2.0.0" },
    sideEffect: "non_idempotent",
    timeoutSeconds: 30,
    inputSchema: {
      type: "object",
      required: ["record_id", "status"],
      properties: {
        record_id: {
          type: "string",
          description: "The record to update, as the CRM names it.",
        },
        status: { type: "string", enum: ["open", "closed"] },
        include_history: { type: "boolean", default: false },
        requested_by: { type: "string" },
      },
    },
    outputSchema: { type: "object" },
    connection: { connector: "weave-http@2.0.0" },
  },
};
const FIXED = { object: { requested_by: { literal: "assistant" } } };
const sourceWith = (fixed: unknown) =>
  stringify({
    apiVersion: "weave/v1alpha1",
    kind: "Workflow",
    metadata: { name: "agent-fixed", version: "1.0.0" },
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
              name: "update_record",
              description: "Updates a record.",
              action: "records.update@1.0.0",
              connection: "records",
              fixed,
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

/** Step details on the agent, with the tool list showing. */
async function openStep(
  page: Page,
  size = { width: 1440, height: 900 },
  fixed: unknown = FIXED,
  /** After the platform's routes, so its own answers win (the after-edit check). */
  before?: () => Promise<unknown>,
) {
  await useNewEditor(page);
  await connected(page, {
    catalog: [{ id: "act-update", document: UPDATE }] as never,
  });
  await before?.();
  await newWorkflow(page);
  await applySource(page, sourceWith(fixed));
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
  return details;
}

async function openTool(
  page: Page,
  size = { width: 1440, height: 900 },
  fixed: unknown = FIXED,
) {
  const tools = (await openStep(page, size, fixed)).field("tools");
  await tools.getByRole("button", { name: /^update_record, / }).click();
  await expect(
    tools.getByRole("radiogroup", { name: "record_id", exact: true }),
  ).toBeVisible();
  return tools;
}

/** The tool's fixed object, as the workflow's source holds it, once step details close. */
async function fixedOf(page: Page): Promise<unknown> {
  await new StepDetailsPage(page).close();
  const definition = parse(await sourceText(page));
  return definition.spec.steps[0].tools[0].fixed;
}

const DESCRIPTION = "The record to update, as the CRM names it.";
const DOESNT_FIT =
  "This fixed value doesn't fit the tool: its field is gone, or the value has another type.";
const choice = (tools: Locator, field: string) =>
  tools.getByRole("radiogroup", { name: field, exact: true });
const option = (tools: Locator, field: string, name: string) =>
  choice(tools, field).getByRole("radio", { name, exact: true });

test.describe("a tool's fixed fields", () => {
  test("an empty field is the model's; Fixed sets a value and The model decides clears it", async ({
    page,
  }) => {
    const tools = await openTool(page);
    const fields = tools.locator(".agent-fixed");
    await expect(fields).toContainText("Fixed fields");
    await expect(fields).toContainText(
      "The model can't see or change a fixed field.",
    );
    // Each field of the action, by the name the model knows, with its type.
    await expect(fields.locator(".agent-fixed-name")).toHaveText([
      "record_id",
      "status",
      "include_history",
      "requested_by",
    ]);
    await expect(fields.locator(".agent-fixed-type")).toHaveText([
      "Text · Required",
      "Choice · Required",
      "Yes/No",
      "Text",
    ]);
    // Empty fields show The model decides and no value; a fixed one, its value.
    for (const field of ["record_id", "status", "include_history"]) {
      await expect(option(tools, field, "The model decides")).toBeChecked();
      await expect(option(tools, field, "Fixed")).not.toBeChecked();
    }
    await expect(tools.getByRole("textbox", { name: "record_id" })).toHaveCount(
      0,
    );
    await expect(option(tools, "requested_by", "Fixed")).toBeChecked();
    await expect(
      tools.getByRole("textbox", { name: "requested_by" }),
    ).toHaveValue("assistant");

    // Fixed moves focus to the value; what is typed is the fixed value.
    await option(tools, "record_id", "Fixed").click();
    const recordId = tools.getByRole("textbox", { name: "record_id" });
    await expect(recordId).toBeFocused();
    await recordId.fill("r-1");
    // Fixed alone writes nothing: the model still decides an empty field.
    await option(tools, "status", "Fixed").click();
    // The model decides clears the value.
    await option(tools, "requested_by", "The model decides").click();
    await expect(
      tools.getByRole("textbox", { name: "requested_by" }),
    ).toHaveCount(0);
    await expect(option(tools, "requested_by", "Fixed")).not.toBeChecked();

    expect(await fixedOf(page)).toEqual({
      object: { record_id: { literal: "r-1" } },
    });
  });

  test("choosing The model decides on the last fixed value leaves the tool as it was before any", async ({
    page,
  }) => {
    const tools = await openTool(page);
    await option(tools, "requested_by", "The model decides").click();
    await expect(option(tools, "requested_by", "Fixed")).not.toBeChecked();
    expect(await fixedOf(page)).toBeUndefined();
  });

  test("the choice is a radio group: one tab stop, arrows check, Space on Fixed moves to its value", async ({
    page,
  }) => {
    const tools = await openTool(page);
    const modelDecides = option(tools, "record_id", "The model decides");
    const fixed = option(tools, "record_id", "Fixed");
    // The checked radio is the group's one tab stop.
    await modelDecides.focus();
    await expect(modelDecides).toHaveAttribute("tabindex", "0");
    await expect(fixed).toHaveAttribute("tabindex", "-1");
    // An arrow checks the next choice and keeps focus in the group.
    await page.keyboard.press("ArrowRight");
    await expect(fixed).toBeChecked();
    await expect(fixed).toBeFocused();
    await expect(fixed).toHaveAttribute("tabindex", "0");
    const value = tools.getByRole("textbox", { name: "record_id" });
    await expect(value).toBeVisible();
    // Tab goes on to the value it shows.
    await page.keyboard.press("Tab");
    await expect(value).toBeFocused();
    await page.keyboard.type("r-7");
    // Back on the group, the arrow wraps to The model decides and clears it.
    await page.keyboard.press("Shift+Tab");
    await expect(fixed).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(modelDecides).toBeChecked();
    await expect(modelDecides).toBeFocused();
    await expect(value).toHaveCount(0);
    // Space on Fixed checks it and moves focus to its value.
    await page.keyboard.press("ArrowLeft");
    await expect(fixed).toBeChecked();
    await page.keyboard.press("Space");
    await expect(value).toBeFocused();
    await expect(value).toHaveValue("");
    // The source holds the fixed value it held before.
    expect(await fixedOf(page)).toEqual({
      object: { requested_by: { literal: "assistant" } },
    });
  });

  test("a field's help is there whether the model decides it or it is fixed", async ({
    page,
  }) => {
    const tools = await openTool(page);
    const help = tools.getByRole("button", {
      name: "record_id: help",
      exact: true,
    });
    // The model decides: the help that tells the two apart is one press away.
    await expect(option(tools, "record_id", "The model decides")).toBeChecked();
    await help.click();
    await expect(help).toHaveAttribute("aria-expanded", "true");
    await expect(tools.getByText(DESCRIPTION)).toBeVisible();
    // The choice is described by it too, as the value is once it is fixed.
    await expect(choice(tools, "record_id")).toHaveAccessibleDescription(
      DESCRIPTION,
    );
    // Fixed: the same help, in the same place, once.
    await option(tools, "record_id", "Fixed").click();
    await expect(
      tools.getByRole("textbox", { name: "record_id" }),
    ).toBeFocused();
    await expect(help).toHaveCount(1);
    await expect(
      tools.getByRole("textbox", { name: "record_id" }),
    ).toHaveAccessibleDescription(DESCRIPTION);
    // A field the action doesn't describe has no help.
    await expect(
      tools.getByRole("button", { name: "requested_by: help", exact: true }),
    ).toHaveCount(0);
  });

  test("a compiler finding on a fixed value shows under its field, and the step's issues go to it", async ({
    page,
  }) => {
    const finding = () =>
      page.route("**/studio/local/validate", (route) =>
        route.fulfill({
          json: {
            validationOk: false,
            errorCount: 1,
            diagnostics: [
              {
                code: "WV-COMP-AGENT_TOOL_FIXED",
                severity: "error",
                path: "/spec/steps/0/tools/0/fixed/object/requested_by",
                message:
                  "A fixed value must name one of the tool's input fields and fit that field.",
              },
            ],
          },
        }),
      );
    const details = await openStep(page, undefined, FIXED, finding);
    // From the tool list, the issue names the field, and Go to opens the
    // tool with focus on its value.
    await page.getByRole("button", { name: /\d+ issues?/ }).click();
    const entry = page
      .getByRole("menuitem")
      .filter({ hasText: DOESNT_FIT })
      .filter({ hasText: "requested_by" });
    await expect(entry).toHaveCount(1);
    await entry.click();
    const tools = details.field("tools");
    const value = tools.getByRole("textbox", { name: "requested_by" });
    await expect(value).toBeFocused();
    // In sight with its name: the tool's sticky back line covers neither
    // the value nor the row that names it (WCAG 2.4.11).
    const line = (await tools.locator(".agent-tool-back").boundingBox())!;
    const row = tools
      .locator(".agent-fixed-row")
      .filter({ has: page.getByRole("radiogroup", { name: "requested_by" }) });
    const name = (await row.locator(".agent-fixed-name").boundingBox())!;
    const box = (await value.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(line.y + line.height);
    expect(name.y).toBeGreaterThanOrEqual(line.y + line.height);
    await expect(value).toHaveAttribute("aria-invalid", "true");
    await expect(
      tools.locator(".agent-fixed-row").filter({ hasText: "requested_by" }),
    ).toContainText(DOESNT_FIT);
  });

  test("a fixed value for a field the action no longer has shows as its own row, and The model decides removes it", async ({
    page,
  }) => {
    const tools = await openTool(page, undefined, {
      object: {
        requested_by: { literal: "assistant" },
        legacy_id: { literal: "L-1" },
      },
    });
    const rows = tools.locator(".agent-fixed-row");
    await expect(rows.locator(".agent-fixed-name")).toHaveText([
      "record_id",
      "status",
      "include_history",
      "requested_by",
      "legacy_id",
    ]);
    const gone = rows.filter({
      has: page.getByRole("radiogroup", { name: "legacy_id", exact: true }),
    });
    // Fixed, with the value it holds and why it doesn't fit.
    await expect(option(tools, "legacy_id", "Fixed")).toBeChecked();
    await expect(gone.getByRole("textbox", { name: "legacy_id" })).toHaveValue(
      /L-1/,
    );
    await expect(gone).toContainText(DOESNT_FIT);
    // From the keyboard, The model decides drops it; focus stays in the list.
    await option(tools, "legacy_id", "Fixed").focus();
    await page.keyboard.press("ArrowLeft");
    await expect(choice(tools, "legacy_id")).toHaveCount(0);
    await expect(option(tools, "requested_by", "Fixed")).toBeFocused();
    await expect(rows).toHaveCount(4);
    expect(await fixedOf(page)).toEqual(FIXED);
  });

  test("in a run the choice can be read from the keyboard, and pressing it changes nothing", async ({
    page,
  }) => {
    // The run's version holds a fixed value; the run can't change it.
    const workflow = structuredClone(WORKFLOW) as typeof WORKFLOW;
    const agent = workflow.spec.steps[0] as {
      tools: Record<string, unknown>[];
    };
    agent.tools[1]["fixed"] = FIXED;
    const { runs } = await openRunsTab(page, {
      runs: [agentRun()],
      workflow,
      unavailable: false,
      catalog: [{ id: "act-update", document: UPDATE }] as never,
      before: () =>
        page.route("**/projects/*/workflows/*/export", (route) =>
          route.fulfill({
            json: { id: VERSIONS.current, document: workflow },
          }),
        ),
    });
    await runs.row(LOG_RUN).click();
    await expect(
      runs.canvas.locator(".run-header").getByRole("heading"),
    ).toHaveText(`Run ${LOG_RUN.slice(0, 8)}`);
    const details = new StepDetailsPage(page);
    await details.openWithKeyboard("assistant");
    const tools = details.field("tools");
    await tools.getByRole("button", { name: /^update_record, / }).click();
    const fixed = option(tools, "requested_by", "Fixed");
    const decides = option(tools, "requested_by", "The model decides");
    await expect(fixed).toBeChecked();
    // Unavailable, yet still its group's tab stop.
    await expect(fixed).toHaveAttribute("aria-disabled", "true");
    await expect(fixed).toHaveAttribute("tabindex", "0");
    await fixed.focus();
    await expect(fixed).toBeFocused();
    // Neither an arrow nor a press changes it.
    await page.keyboard.press("ArrowLeft");
    await expect(fixed).toBeChecked();
    await expect(fixed).toBeFocused();
    // A press goes through to the page: Playwright won't press what reads as unavailable.
    await decides.click({ force: true });
    await expect(fixed).toBeChecked();
    await expect(
      tools.getByRole("textbox", { name: "requested_by" }),
    ).toHaveValue("assistant");
  });
});

const SIZES = [
  { width: 1440, height: 900 },
  { width: 768, height: 1024 },
  { width: 360, height: 640 },
];
for (const size of SIZES)
  test(`at ${size.width} px each fixed field's choice keeps its size and place, and the page doesn't scroll sideways`, async ({
    page,
  }) => {
    const tools = await openTool(page, size);
    const rows = tools.locator(".agent-fixed-row");
    await expect(rows).toHaveCount(4);
    const formWidth = await tools.evaluate(
      (element) => element.getBoundingClientRect().width,
    );
    const narrow = formWidth < 480;
    // 44 px targets on a phone; the choice is 34 tall on a desktop.
    const control = size.width < 768 ? 44 : 34;
    for (const field of ["record_id", "requested_by"]) {
      const row = rows.filter({
        has: page.getByRole("radiogroup", { name: field, exact: true }),
      });
      await row.scrollIntoViewIfNeeded();
      const name = await row.locator(".agent-fixed-name").boundingBox();
      const group = await choice(tools, field).boundingBox();
      // Each choice's box and the face drawn inside it.
      const radios = await choice(tools, field)
        .getByRole("radio")
        .evaluateAll((items) =>
          items.map((item) => {
            const face = getComputedStyle(item, "::before");
            return {
              ...item.getBoundingClientRect().toJSON(),
              face:
                item.getBoundingClientRect().height -
                parseFloat(face.top) -
                parseFloat(face.bottom),
            };
          }),
        );
      const head = await row.locator(".agent-fixed-head").boundingBox();
      const list = await tools.locator(".agent-fixed-list").boundingBox();
      expect(name && group && head && list).toBeTruthy();
      expect(Math.round(group!.height)).toBe(control);
      for (const radio of radios) {
        expect(Math.round(radio.height)).toBe(control);
        expect(Math.round(radio.face)).toBe(control - 6);
      }
      if (narrow) {
        // The choice takes the row's width under the name, in equal parts.
        expect(group!.y).toBeGreaterThanOrEqual(name!.y + name!.height);
        expect(group!.width).toBeGreaterThan(list!.width - 24);
        expect(Math.abs(radios[0].width - radios[1].width)).toBeLessThan(1);
      } else {
        // Beside the name in a 48 px row: the choice 28 inside a 34 control.
        expect(Math.round(head!.height)).toBe(48);
        expect(
          Math.abs(group!.y + group!.height / 2 - (name!.y + name!.height / 2)),
        ).toBeLessThan(2);
        expect(group!.x).toBeGreaterThan(name!.x + name!.width);
      }
    }
    // The fixed value sits under its row's head, inside the row.
    const fixedRow = rows.filter({
      has: page.getByRole("radiogroup", { name: "requested_by", exact: true }),
    });
    const head = await fixedRow.locator(".agent-fixed-head").boundingBox();
    const value = await tools
      .getByRole("textbox", { name: "requested_by" })
      .boundingBox();
    expect(value!.y).toBeGreaterThanOrEqual(head!.y + head!.height);
    // A field's help opens inside the list, whatever the width.
    await tools
      .getByRole("button", { name: "record_id: help", exact: true })
      .click();
    await expect(tools.getByText(DESCRIPTION)).toBeVisible();
    const help = await tools.getByText(DESCRIPTION).boundingBox();
    const list = await tools.locator(".agent-fixed-list").boundingBox();
    expect(help!.x).toBeGreaterThanOrEqual(list!.x);
    expect(help!.x + help!.width).toBeLessThanOrEqual(list!.x + list!.width);
    const scroll = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    }));
    expect(scroll.width).toBeLessThanOrEqual(scroll.viewport);
  });
