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
// An AI agent on the canvas and in step details: its chips are buttons that
// move with the arrow keys and open their section, its tool list opens one
// tool's details, and an agent pasted where its tool's slot is another kind
// of connection gets a new slot and opens on that tool.
import { expect, test, type Page } from "@playwright/test";
import { parse, stringify } from "yaml";
import { openStoredWorkflow, useNewEditor } from "./canvas-po";
import { applySource } from "./owned-actions";
import { StepDetailsPage } from "./step-details-po";
import { connected, newWorkflow, showView } from "./support";

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

const LIMITS = {
  maxIterations: 6,
  maxToolCalls: 12,
  parallelToolCalls: 4,
  maxTotalTokens: 60000,
  timeoutSeconds: 900,
  onToolError: "return_to_model",
};
const agent = (tools: unknown[] = []) => ({
  id: "assistant",
  kind: "agent",
  uses: "weave-agentic-turn@1.0.0",
  profile: "assistant",
  connection: "ai",
  instructions: { literal: "Answer from the tools." },
  prompt: { ref: "/input/message" },
  tools,
  memory: { scope: "step", window: 24, contextTokens: 8192 },
  limits: LIMITS,
});
const LOOK_UP = {
  name: "look_up",
  description: "Reads a record.",
  action: "records.get@1.0.0",
  connection: "records",
};
const workflow = (
  name: string,
  steps: unknown[],
  connections: Record<string, unknown>,
) =>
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
        ...connections,
      },
      steps,
      output: { literal: null },
    },
  });
/** A published HTTP action that changes data, as the project's catalog holds it. */
const actionDocument = (
  name: string,
  sideEffect: string | null = "non_idempotent",
) => ({
  apiVersion: "weave/v1alpha1",
  kind: "Action",
  metadata: { name, version: "1.0.0" },
  spec: {
    implementation: { uses: "weave-http@2.0.0" },
    ...(sideEffect ? { sideEffect } : {}),
    timeoutSeconds: 30,
    inputSchema: { type: "object", properties: { id: { type: "string" } } },
    outputSchema: { type: "object" },
    connection: { connector: "weave-http@2.0.0" },
  },
});
const UPDATE = {
  name: "update_record",
  description: "Updates a record.",
  action: "records.update@1.0.0",
  connection: "records",
};
/**
 * The check after each edit, as the compiler runs it without the project's
 * catalog: it fails closed for every action tool, so each action or workflow
 * tool without reviewers gets AGENT_REVIEW, and each one set to
 * `approval: auto` gets AGENT_UNREVIEWED_EFFECT, a read-only action included.
 */
async function failClosedChecks(page: Page) {
  await page.route("**/studio/local/validate", (route) => {
    const definition = parse(String(route.request().postDataJSON().source));
    const diagnostics: Record<string, unknown>[] = [];
    const steps = (definition?.spec?.steps ?? []) as Record<string, unknown>[];
    steps.forEach((step, s) =>
      ((step["tools"] ?? []) as Record<string, unknown>[]).forEach(
        (tool, t) => {
          if (!tool["action"] && !tool["workflow"]) return;
          const at = `/spec/steps/${s}/tools/${t}`;
          if (tool["approval"] === "auto")
            diagnostics.push({
              code: "WV-COMP-AGENT_UNREVIEWED_EFFECT",
              severity: "error",
              path: `${at}/approval`,
              message: "This tool may change data but runs without a review.",
            });
          else if (!tool["review"] && !step["review"])
            diagnostics.push({
              code: "WV-COMP-AGENT_REVIEW",
              severity: "error",
              path: at,
              message: "Nobody reviews this tool's calls.",
            });
        },
      ),
    );
    return route.fulfill({
      json: {
        validationOk: !diagnostics.length,
        errorCount: diagnostics.length,
        diagnostics,
        partial: true,
      },
    });
  });
}
const problems = (page: Page) =>
  page.getByRole("region", { name: "Compiler diagnostics" });
const LEADS = {
  review: {
    assignment: "leads",
    expirySeconds: 86400,
    distinctReviewer: false,
  },
};
const toast = (page: Page, text: string) =>
  page.locator(".toast").filter({ hasText: text });
const chip = (page: Page, slot: string) =>
  page.locator(
    `.sub-node-chip[data-chip-step="assistant"][data-chip-slot="${slot}"]`,
  );

test.describe("an AI agent", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test("its chips are named buttons that the arrow keys move between, and each opens its section", async ({
    page,
  }) => {
    await openStoredWorkflow(page, {
      id: "agent-chips",
      source: workflow("agent-chips", [agent([LOOK_UP])], {
        records: { connector: "weave-http@2.0.0", required: true },
      }),
    });
    await expect(chip(page, "model")).toHaveAccessibleName(
      "Model, required, not set",
    );
    await expect(chip(page, "tools")).toHaveAccessibleName(/^Tools, /);
    // The tile is the row's one tab stop: Down goes to its first chip.
    for (const slot of ["model", "memory", "tools", "output"])
      await expect(chip(page, slot)).toHaveAttribute("tabindex", "-1");
    const tile = page.locator('.tile-node[data-tile="assistant"] .tile-body');
    await tile.focus();
    await page.keyboard.press("ArrowDown");
    await expect(chip(page, "model")).toBeFocused();
    // Up, and Esc, go back to the tile.
    await page.keyboard.press("ArrowUp");
    await expect(tile).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    await expect(tile).toBeFocused();
    await chip(page, "model").focus();
    await page.keyboard.press("ArrowRight");
    await expect(chip(page, "memory")).toBeFocused();
    await page.keyboard.press("End");
    await expect(chip(page, "output")).toBeFocused();
    await page.keyboard.press("Home");
    await expect(chip(page, "model")).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(chip(page, "tools")).toBeFocused();
    await page.keyboard.press("Enter");

    const details = new StepDetailsPage(page);
    await expect(details.dialogFor("assistant")).toBeVisible();
    const tools = details.field("tools");
    await expect(tools).toContainText("1 of 32");
    await expect(
      tools.getByRole("button", { name: /^look_up, / }),
    ).toBeVisible();
  });

  test("a click on each chip opens its section", async ({ page }) => {
    await openStoredWorkflow(page, {
      id: "agent-chip-clicks",
      source: workflow("agent-chip-clicks", [agent([LOOK_UP])], {
        records: { connector: "weave-http@2.0.0", required: true },
      }),
    });
    const details = new StepDetailsPage(page);
    for (const slot of ["model", "tools", "memory", "output"]) {
      // A real pointer press at the chip's center, as a person makes it.
      await chip(page, slot).click();
      await expect(details.dialogFor("assistant")).toBeVisible();
      // Output shows once a model is chosen; this agent has none yet.
      if (slot !== "output") await expect(details.field(slot)).toBeInViewport();
      await details.close();
    }
  });

  test("opens a tool's details from its row, and goes back to the list", async ({
    page,
  }) => {
    await openStoredWorkflow(page, {
      id: "agent-tools",
      source: workflow("agent-tools", [agent([LOOK_UP])], {
        records: { connector: "weave-http@2.0.0", required: true },
      }),
    });
    const details = new StepDetailsPage(page);
    await details.open("assistant");
    const tools = details.field("tools");
    await tools.getByRole("button", { name: /^look_up, / }).click();
    await expect(details.field("tools.0.name").locator("input")).toHaveValue(
      "look_up",
    );
    await expect(details.field("tools.0.description")).toContainText(
      "The model reads this to decide when to call the tool.",
    );
    await tools.getByRole("button", { name: "Tools", exact: true }).click();
    await expect(
      tools.getByRole("button", { name: /^look_up, / }),
    ).toBeVisible();
  });

  test("from the keyboard a tool opens on the field that needs something, and Back or Esc returns to its row", async ({
    page,
  }) => {
    const unnamed = { ...LOOK_UP, name: "" };
    // Offline, Studio can't read the action, so the tool is reviewed: the
    // agent's reviewers leave the first tool complete.
    const reviewed = {
      ...agent([LOOK_UP, unnamed]),
      review: {
        assignment: "leads",
        expirySeconds: 86400,
        distinctReviewer: false,
      },
    };
    await openStoredWorkflow(page, {
      id: "agent-tool-focus",
      source: workflow("agent-tool-focus", [reviewed], {
        records: { connector: "weave-http@2.0.0", required: true },
      }),
    });
    const details = new StepDetailsPage(page);
    await details.open("assistant");
    const tools = details.field("tools");
    const row = (index: number) =>
      tools.locator(`[data-focus-path="tools/${index}"]`);
    // A complete tool opens on its Description.
    await row(0).focus();
    await page.keyboard.press("Enter");
    await expect(
      details.field("tools.0.description").locator("textarea"),
    ).toBeFocused();
    // Esc goes back to the list, on the tool's row, and step details stay.
    await page.keyboard.press("Escape");
    await expect(row(0)).toBeFocused();
    await expect(details.dialogFor("assistant")).toBeVisible();
    // A tool without a name opens on Name; Back returns to its row.
    await row(1).focus();
    await page.keyboard.press("Enter");
    await expect(details.field("tools.1.name").locator("input")).toBeFocused();
    await tools.getByRole("button", { name: "Tools", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(row(1)).toBeFocused();
  });

  test("pasted where its tool's slot is another kind of connection, it gets a new slot and opens on that tool", async ({
    page,
  }) => {
    const a = await openStoredWorkflow(page, {
      id: "agent-paste-a",
      source: workflow("agent-paste-a", [agent([LOOK_UP])], {
        records: { connector: "weave-http@2.0.0", required: true },
      }),
    });
    await a.tileBody("assistant").focus();
    await page.keyboard.press("ControlOrMeta+c");
    await expect(toast(page, "Copied assistant.")).toBeVisible();

    // Here `records` is another kind of connection.
    const b = await openStoredWorkflow(page, {
      id: "agent-paste-b",
      source: workflow(
        "agent-paste-b",
        [{ id: "note", kind: "transform", value: { literal: {} } }],
        { records: { connector: "weave-sql@1.0.0", required: true } },
      ),
    });
    await b.tileBody("note").focus();
    await page.keyboard.press("ControlOrMeta+v");
    // The new slot is added with the paste.
    const add = page.getByRole("dialog", {
      name: "Add what the pasted steps use?",
    });
    await expect(add).toContainText(
      "The steps use the connection slot records-2 (weave-http@2.0.0)",
    );
    await add
      .getByRole("button", { name: "Paste and add", exact: true })
      .click();
    const pasted = toast(
      page,
      "The pasted assistant uses a new slot, records-2, because records here is another kind of connection. Choose its connection.",
    );
    await expect(pasted).toBeVisible();
    await pasted
      .getByRole("button", { name: "Open assistant", exact: true })
      .click();
    const details = new StepDetailsPage(page);
    await expect(details.dialogFor("assistant")).toBeVisible();
    // It opens on that tool's details, with the new slot in its Connection,
    // which still needs a real connection.
    await expect(details.field("tools.0.name").locator("input")).toHaveValue(
      "look_up",
    );
    const connection = details.field("tools.0.connection");
    await expect(connection).toBeVisible();
    await expect(connection).toContainText(
      "Choose the real connection when you activate",
    );
  });

  test("a saved tool reads while Studio reads its action, and fails closed when the read fails", async ({
    page,
  }) => {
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
          properties: { id: { type: "string" } },
        },
        outputSchema: { type: "object" },
        connection: { connector: "weave-http@2.0.0" },
      },
    });
    await useNewEditor(page);
    await connected(page, {
      catalog: [
        {
          id: "act-update",
          document: action("records.update", "non_idempotent"),
        },
        { id: "act-get", document: action("records.get", "read_only") },
      ] as never,
    });
    // The exports wait until the test answers them.
    const held = new Map<string, (status: number) => void>();
    for (const [id, name] of [
      ["act-update", "records.update"],
      ["act-get", "records.get"],
    ])
      await page.route(`**/actions/${id}/export`, (route) => {
        held.set(id, (status) =>
          status === 200
            ? void route.fulfill({
                json: {
                  id,
                  document: action(
                    name,
                    id === "act-get" ? "read_only" : "non_idempotent",
                  ),
                },
              })
            : void route.fulfill({
                status,
                json: { code: "WV-UNAVAILABLE", message: "No answer" },
              }),
        );
      });
    await newWorkflow(page);
    await applySource(
      page,
      workflow(
        "agent-reads",
        [
          agent([
            {
              name: "update_record",
              description: "Updates a record.",
              action: "records.update@1.0.0",
              connection: "records",
            },
            {
              name: "look_up_record",
              description: "Reads a record.",
              action: "records.get@1.0.0",
              connection: "records",
            },
          ]),
        ],
        { records: { connector: "weave-http@2.0.0", required: true } },
      ),
    );
    const details = new StepDetailsPage(page);
    await details.open("assistant");
    const tools = details.field("tools");
    // Opening step details asks for both actions; their rows say so.
    await expect.poll(() => held.size).toBe(2);
    await expect(
      tools.getByRole("button", { name: /^update_record, / }),
    ).toContainText("Reading the action…");
    await tools.getByRole("button", { name: /^update_record, / }).click();
    await expect(tools.getByRole("status")).toHaveText("Reading the action…");
    await expect(tools).not.toContainText("Studio can't tell");
    await expect(tools).not.toContainText("Changes data");
    await expect(tools.getByRole("switch")).toHaveCount(0);

    // The read fails: the review fails closed, with no control to turn it off.
    held.get("act-update")!(500);
    await expect(tools).toContainText("Couldn't read this action.");
    await expect(tools).toContainText("The platform didn't answer.");
    await expect(tools).toContainText(
      "Until Studio can read the action, each call needs a review.",
    );
    // No control turns the review off: Require a different reviewer is the
    // only switch, under Who reviews.
    await expect(
      tools.getByRole("switch", { name: "Ask a person to review each call" }),
    ).toHaveCount(0);
    await expect(tools.getByRole("checkbox")).toHaveCount(0);

    // Try again with an answer: the action shows, focus on its first fixed field.
    held.clear();
    const retry = tools.getByRole("button", { name: "Try again", exact: true });
    await retry.click();
    await expect(retry).toHaveAttribute("aria-disabled", "true");
    await expect.poll(() => held.size).toBe(1);
    held.get("act-update")!(200);
    await expect(tools).toContainText(
      "Changes data: a person reviews each call.",
    );
    await expect(
      tools.locator('[role="radio"][aria-checked="true"]').first(),
    ).toBeFocused();
  });

  test("when Try again finds the version isn't in this project, focus moves to that sentence", async ({
    page,
  }) => {
    await useNewEditor(page);
    await connected(page, {
      catalog: [
        { id: "act-update", document: actionDocument("records.update") },
      ] as never,
    });
    let status = 500;
    await page.route("**/actions/act-update/export", (route) =>
      route.fulfill({
        status,
        json: {
          code: status === 404 ? "WV-NOT-FOUND" : "WV-UNAVAILABLE",
          message: "No answer",
        },
      }),
    );
    await newWorkflow(page);
    await applySource(
      page,
      workflow("agent-gone", [agent([{ ...UPDATE, approval: "auto" }])], {
        records: { connector: "weave-http@2.0.0", required: true },
      }),
    );
    const details = new StepDetailsPage(page);
    await details.open("assistant");
    const tools = details.field("tools");
    await tools.getByRole("button", { name: /^update_record, / }).click();
    await expect(tools).toContainText("Couldn't read this action.");
    status = 404;
    const retry = tools.getByRole("button", { name: "Try again", exact: true });
    await retry.focus();
    await retry.press("Enter");
    const said = tools.locator(".agent-tool-read-text");
    await expect(said).toHaveText(
      "records.update@1.0.0 isn't in this project.",
    );
    await expect(retry).toHaveCount(0);
    await expect(said).toBeFocused();
    // The review fails closed in words that claim no failed read.
    await expect(
      tools.getByRole("switch", { name: "Ask a person to review each call" }),
    ).toBeVisible();
    await expect(tools).toContainText(
      "This tool uses a version the project doesn't have, but it is set to run without a review.",
    );
  });

  test("another tool's problem shows on its row and its own field, never in the open tool or the Tools field's line", async ({
    page,
  }) => {
    await useNewEditor(page);
    await connected(page, {
      catalog: [
        { id: "act-update", document: actionDocument("records.update") },
        { id: "act-archive", document: actionDocument("records.archive") },
      ] as never,
    });
    await failClosedChecks(page);
    await newWorkflow(page);
    await applySource(
      page,
      workflow(
        "agent-own-lines",
        [
          {
            ...agent([
              { ...UPDATE, approval: "auto" },
              {
                name: "archive_record",
                description: "Archives a record.",
                action: "records.archive@1.0.0",
                connection: "records",
                approval: "required",
              },
            ]),
            ...LEADS,
          },
        ],
        { records: { connector: "weave-http@2.0.0", required: true } },
      ),
    );
    const UNREVIEWED =
      "This tool changes data but is set to run without a review.";
    await expect(problems(page)).toContainText(UNREVIEWED);
    const details = new StepDetailsPage(page);
    await details.open("assistant");
    const tools = details.field("tools");
    // The problem is on update_record's row.
    await expect(
      tools.getByRole("button", { name: /^update_record, / }),
    ).toContainText(UNREVIEWED);
    await tools.getByRole("button", { name: /^archive_record, / }).click();
    await expect(details.field("tools.1.name")).toBeVisible();
    // Nothing of update_record's problem in archive_record's details, and no
    // field of them, nor the Tools field, reads as in error.
    await expect(tools).not.toContainText(UNREVIEWED);
    await expect(tools.locator(".param.has-error")).toHaveCount(0);
    await expect(
      tools.locator(":scope > .param > .param-line"),
    ).not.toHaveAttribute("role", "alert");
    // A problem of the Tools field itself marks its own control only, not
    // every field of the open tool.
    await tools
      .locator(":scope > .param")
      .evaluate((field) => field.classList.add("has-error"));
    const name = details.field("tools.1.name").locator("input");
    const border = await name.evaluate(
      (input) => getComputedStyle(input).borderTopColor,
    );
    const danger = await name.evaluate((input) => {
      const probe = document.createElement("span");
      probe.style.color = "var(--danger)";
      input.parentElement!.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    });
    expect(border).not.toBe(danger);
    // Opened, update_record shows its problem once, under its switch.
    await tools.getByRole("button", { name: "Tools", exact: true }).click();
    await tools.getByRole("button", { name: /^update_record, / }).click();
    await expect(tools.getByText(UNREVIEWED, { exact: true })).toHaveCount(1);
    await expect(details.field("tools.0.approval")).toContainText(UNREVIEWED);
  });

  test("on a phone, the outline's panel names the agent and opens its step details", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openStoredWorkflow(page, {
      id: "agent-phone",
      source: workflow("agent-phone", [agent([LOOK_UP])], {
        records: { connector: "weave-http@2.0.0", required: true },
      }),
    });
    const outline = page.getByRole("tree", { name: "Workflow steps" });
    if (!(await outline.isVisible())) await showView(page, "Outline");
    await outline.getByRole("treeitem", { name: /assistant/ }).click();
    // Below 768 px the inspector is a sheet, a dialog named Inspector.
    const panel = page.locator("#inspector");
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText(
      "AI agent",
    );
    await expect(panel).not.toContainText("Additional properties preserved");
    await panel
      .getByRole("button", { name: "Open step details", exact: true })
      .click();
    const details = new StepDetailsPage(page);
    await expect(details.dialogFor("assistant")).toBeVisible();
    await expect(details.field("tools")).toBeVisible();
  });

  test("Reviews: leads goes to Who reviews, and a new value names the tools it changes", async ({
    page,
  }) => {
    const reviewed = {
      ...agent([
        { ...LOOK_UP, name: "update_record" },
        {
          name: "notify_team",
          description: "Tells the team.",
          workflow: "notify-team@1.2.0",
        },
        {
          name: "ask_lead",
          description: "Asks a lead.",
          human: {
            questionSchema: { type: "object", properties: {} },
            formSchema: { type: "object", properties: {} },
            assignment: "leads",
          },
        },
      ]),
      review: {
        assignment: "leads",
        expirySeconds: 86400,
        distinctReviewer: false,
      },
    };
    await openStoredWorkflow(page, {
      id: "agent-reviewers",
      source: workflow("agent-reviewers", [reviewed], {
        records: { connector: "weave-http@2.0.0", required: true },
      }),
    });
    const details = new StepDetailsPage(page);
    await details.open("assistant");
    await details
      .field("tools")
      .getByRole("button", { name: "Reviews: leads", exact: true })
      .click();
    const who = details.field("review.assignment");
    await expect(who.locator("input")).toBeFocused();
    const live = who.getByRole("status");
    await expect(live).toHaveText("");
    await who.locator("input").fill("ops");
    await who.locator("input").press("Tab");
    await expect(live).toHaveText(
      "This changes 2 tools: update_record and notify_team. ask_lead still asks leads.",
    );
    // One undo brings back leads.
    await page.keyboard.press("ControlOrMeta+z");
    await expect(who.locator("input")).toHaveValue("leads");
  });

  test("after Remove, focus goes to the next tool's row, else to Add a tool", async ({
    page,
  }) => {
    await openStoredWorkflow(page, {
      id: "agent-tool-remove",
      source: workflow(
        "agent-tool-remove",
        [agent([LOOK_UP, { ...LOOK_UP, name: "look_again" }])],
        { records: { connector: "weave-http@2.0.0", required: true } },
      ),
    });
    const details = new StepDetailsPage(page);
    await details.open("assistant");
    const tools = details.field("tools");
    await tools
      .getByRole("button", { name: "Remove look_up", exact: true })
      .click();
    // The next tool is now first.
    await expect(tools.locator('[data-focus-path="tools/0"]')).toBeFocused();
    await expect(tools.locator('[data-focus-path="tools/0"]')).toContainText(
      "look_again",
    );
    await tools
      .getByRole("button", { name: "Remove look_again", exact: true })
      .click();
    await expect(
      tools.getByRole("button", { name: "Add a tool", exact: true }),
    ).toBeFocused();
  });
});
