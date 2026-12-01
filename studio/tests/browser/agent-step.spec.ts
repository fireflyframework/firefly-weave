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
import { connected, newWorkflow, showView, tokenColor } from "./support";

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
const ASK_REVIEW = "Ask a person to review each call";
const NOBODY = "Choose who reviews this tool's calls.";
/** No switch, check box or button in `scope` could set `approval: auto` again. */
async function noWayToAuto(scope: ReturnType<Page["locator"]>) {
  await expect(scope.getByRole("switch", { name: ASK_REVIEW })).toHaveCount(0);
  await expect(scope.getByRole("checkbox", { name: ASK_REVIEW })).toHaveCount(
    0,
  );
  await expect(
    scope.getByRole("button", { name: /without a review|approval|auto/i }),
  ).toHaveCount(0);
  await expect(
    scope.getByRole("switch", { name: /without a review|approval|auto/i }),
  ).toHaveCount(0);
}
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

  test("below 60% zoom its hidden chips leave the keyboard order, so Down moves to the step below", async ({
    page,
  }) => {
    await openStoredWorkflow(page, {
      id: "agent-chips-small",
      source: workflow(
        "agent-chips-small",
        [
          {
            id: "route",
            kind: "switch",
            cases: [{ when: { literal: true }, steps: [agent([LOOK_UP])] }],
            default: {
              steps: [
                { id: "other", kind: "transform", value: { literal: 1 } },
              ],
            },
          },
        ],
        { records: { connector: "weave-http@2.0.0", required: true } },
      ),
    });
    const tile = page.locator('.tile-node[data-tile="assistant"] .tile-body');
    const below = page.locator('.tile-node[data-tile="other"] .tile-body');
    await tile.focus();
    // At 100% Down goes to the agent's first chip.
    await page.keyboard.press("0");
    await page.keyboard.press("ArrowDown");
    await expect(chip(page, "model")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(tile).toBeFocused();
    for (let press = 0; press < 8; press++) await page.keyboard.press("-");
    await expect(chip(page, "model")).toBeHidden();
    await page.keyboard.press("ArrowDown");
    await expect(below).toBeFocused();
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
    // Line 1 starts with the warning icon in the text color; the cause under
    // it is muted.
    const said = tools.locator(".agent-tool-read-text > span");
    await expect(
      said.first().locator('weave-icon[name="warning"]'),
    ).toHaveCount(1);
    const colors = await said.evaluateAll((lines) =>
      lines.map((line) => getComputedStyle(line).color),
    );
    expect(colors[1]).not.toBe(colors[0]);
    // No control turns the review off: Require a different reviewer is the
    // only switch, under Who reviews.
    await expect(
      tools.getByRole("switch", { name: "Ask a person to review each call" }),
    ).toHaveCount(0);
    await expect(tools.getByRole("checkbox")).toHaveCount(0);

    // Try again with an answer: the action shows, focus on its first fixed field.
    held.clear();
    const retry = tools.getByRole("button", { name: "Try again", exact: true });
    await expect(retry).toHaveAccessibleDescription(
      "Read records.update 1.0.0 again",
    );
    // Only as Try again's description: browse mode doesn't read it again.
    expect(await tools.ariaSnapshot()).not.toContain(
      "Read records.update 1.0.0 again",
    );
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
    // The second line says how to fix it, set to auto too: reading again
    // gets the same answer.
    await expect(said.locator("> span")).toHaveText([
      "records.update@1.0.0 isn't in this project.",
      "Remove the tool and add it again from Add a tool.",
    ]);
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

  test("when Try again gets a 403, focus moves to the sentence that says the account can't read it", async ({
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
          code: status === 403 ? "WV-FORBIDDEN" : "WV-UNAVAILABLE",
          message: "No answer",
        },
      }),
    );
    await newWorkflow(page);
    await applySource(
      page,
      workflow("agent-forbidden-later", [agent([UPDATE])], {
        records: { connector: "weave-http@2.0.0", required: true },
      }),
    );
    const details = new StepDetailsPage(page);
    await details.open("assistant");
    const tools = details.field("tools");
    await tools.getByRole("button", { name: /^update_record, / }).click();
    await expect(tools).toContainText("Couldn't read this action.");
    status = 403;
    const retry = tools.getByRole("button", { name: "Try again", exact: true });
    await retry.focus();
    await retry.press("Enter");
    const said = tools.locator(".agent-tool-read-text");
    await expect(said).toHaveText("Your account can't read this action.");
    await expect(retry).toHaveCount(0);
    await expect(said).toBeFocused();
  });

  test("four pasted tools set to run without the review they need each say why, and turning the switch on locks the review", async ({
    page,
  }) => {
    await useNewEditor(page);
    await connected(page, {
      catalog: [
        { id: "act-update", document: actionDocument("records.update") },
        { id: "act-vague", document: actionDocument("records.vague", null) },
        { id: "act-archive", document: actionDocument("records.archive") },
        {
          id: "act-get",
          document: actionDocument("records.get", "read_only"),
        },
      ] as never,
    });
    await page.route("**/actions/act-archive/export", (route) =>
      route.fulfill({
        status: 500,
        json: { code: "WV-UNAVAILABLE", message: "No answer" },
      }),
    );
    await failClosedChecks(page);
    await newWorkflow(page);
    const tool = (name: string, target: Record<string, string>) => ({
      name,
      description: `${name} for the model.`,
      ...target,
      ...(target["action"] ? { connection: "records" } : {}),
      approval: "auto",
    });
    await applySource(
      page,
      workflow(
        "agent-auto",
        [
          {
            ...agent([
              tool("update_record", { action: "records.update@1.0.0" }),
              tool("notify_team", { workflow: "notify-team@1.2.0" }),
              tool("vague_record", { action: "records.vague@1.0.0" }),
              tool("archive_record", { action: "records.archive@1.0.0" }),
              tool("look_up_record", { action: "records.get@1.0.0" }),
            ]),
            ...LEADS,
          },
        ],
        { records: { connector: "weave-http@2.0.0", required: true } },
      ),
    );
    const details = new StepDetailsPage(page);
    await details.open("assistant");
    const tools = details.field("tools");
    const causes: [string, string, string][] = [
      [
        "update_record",
        "This tool changes data but is set to run without a review.",
        "Changes data: a person reviews each call.",
      ],
      [
        "notify_team",
        "This tool runs a workflow, which may change data, but is set to run without a review.",
        "Runs a workflow: a person reviews each call.",
      ],
      [
        "vague_record",
        "Studio can't tell whether this action changes data, but this tool is set to run without a review.",
        "Studio can't tell whether this action changes data, so a person reviews each call.",
      ],
      [
        "archive_record",
        "Studio couldn't read this action, but this tool is set to run without a review.",
        "This tool asks a person to review each call.",
      ],
    ];
    for (const [name, error] of causes)
      await expect(problems(page)).toContainText(error);
    for (const [index, [name, error, lock]] of causes.entries()) {
      await tools
        .getByRole("button", { name: new RegExp(`^${name}, `) })
        .click();
      const toggle = tools.getByRole("switch", { name: ASK_REVIEW });
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      // The switch's only sentence is its cause's error.
      const field = details.field(`tools.${index}.approval`);
      await expect(field).toContainText(error);
      await expect(field).not.toContainText(NOBODY);
      await expect(tools.getByText(error, { exact: true })).toHaveCount(1);
      await toggle.click();
      const line = tools.locator(".agent-tool-lock");
      await expect(line).toHaveText(lock);
      await expect(line).toBeFocused();
      await expect(line.locator("weave-icon")).toHaveCount(1);
      // The review can't be turned off again from the details.
      await noWayToAuto(tools);
      await expect(problems(page)).not.toContainText(error);
      await tools.getByRole("button", { name: "Tools", exact: true }).click();
    }
    // A read-only action set to run without a review needs none: no error,
    // and no row in Problems, though the after-edit check reports it.
    await tools.getByRole("button", { name: /^look_up_record, / }).click();
    await expect(tools.getByRole("switch", { name: ASK_REVIEW })).toHaveCount(
      1,
    );
    await expect(details.field("tools.4.approval")).not.toContainText(
      "set to run without a review",
    );
    await expect(
      details.field("tools.4.approval").getByRole("alert"),
    ).toHaveCount(0);
    await expect(problems(page)).not.toContainText(
      "set to run without a review",
    );
    await tools.getByRole("button", { name: "Tools", exact: true }).click();
    // The Tools header and the Reviewers option offer no control that sets
    // approval: auto again.
    await noWayToAuto(tools);
    await tools
      .getByRole("button", { name: "Reviews: leads", exact: true })
      .click();
    await noWayToAuto(details.field("review.assignment"));
    await noWayToAuto(details.dialogFor("assistant"));
    // Undo brings the last pasted approval back, error included.
    await page.keyboard.press("ControlOrMeta+z");
    await expect(problems(page)).toContainText(causes[3][1]);
  });

  test("a 403 on a tool's action says the account can't read it, with no Try again, and the review stays", async ({
    page,
  }) => {
    await useNewEditor(page);
    await connected(page, {
      catalog: [
        { id: "act-update", document: actionDocument("records.update") },
      ] as never,
    });
    await page.route("**/actions/act-update/export", (route) =>
      route.fulfill({
        status: 403,
        json: { code: "WV-FORBIDDEN", message: "Not allowed" },
      }),
    );
    await newWorkflow(page);
    await applySource(
      page,
      workflow("agent-forbidden", [agent([UPDATE])], {
        records: { connector: "weave-http@2.0.0", required: true },
      }),
    );
    const details = new StepDetailsPage(page);
    await details.open("assistant");
    const tools = details.field("tools");
    await tools.getByRole("button", { name: /^update_record, / }).click();
    await expect(tools.locator(".agent-tool-read-text")).toHaveText(
      "Your account can't read this action.",
    );
    await expect(
      tools.getByRole("button", { name: "Try again", exact: true }),
    ).toHaveCount(0);
    await expect(tools.locator(".agent-tool-lock")).toHaveText(
      "Until Studio can read the action, each call needs a review.",
    );
    await noWayToAuto(tools);
  });

  test("with the agent's Reviewers removed, Problems follows what Studio read of each action", async ({
    page,
  }) => {
    await useNewEditor(page);
    await connected(page, {
      catalog: [
        { id: "act-update", document: actionDocument("records.update") },
        {
          id: "act-get",
          document: actionDocument("records.get", "read_only"),
        },
      ] as never,
    });
    const held = new Map<string, (status: number) => void>();
    for (const [id, name, effect] of [
      ["act-update", "records.update", "non_idempotent"],
      ["act-get", "records.get", "read_only"],
    ])
      await page.route(`**/actions/${id}/export`, (route) => {
        held.set(id, (status) =>
          status === 200
            ? void route.fulfill({
                json: { id, document: actionDocument(name, effect) },
              })
            : void route.fulfill({
                status,
                json: { code: "WV-UNAVAILABLE", message: "No answer" },
              }),
        );
      });
    await failClosedChecks(page);
    await newWorkflow(page);
    await applySource(
      page,
      workflow(
        "agent-problems",
        [
          agent([
            UPDATE,
            {
              name: "look_up_record",
              description: "Reads a record.",
              action: "records.get@1.0.0",
              connection: "records",
            },
            {
              name: "notify_team",
              description: "Tells the team.",
              workflow: "notify-team@1.2.0",
            },
          ]),
        ],
        { records: { connector: "weave-http@2.0.0", required: true } },
      ),
    );
    const details = new StepDetailsPage(page);
    await details.open("assistant");
    const tools = details.field("tools");
    await expect.poll(() => held.size).toBe(2);
    // While Studio reads, only the workflow's review shows: every workflow
    // is reviewed.
    const rows = problems(page).getByText(NOBODY, { exact: true });
    await expect(rows).toHaveCount(1);
    await expect(
      tools.getByRole("button", { name: /^notify_team, / }),
    ).toContainText(NOBODY);
    await expect(problems(page)).not.toContainText("Studio couldn't read");
    held.get("act-get")!(200);
    held.get("act-update")!(500);
    const UNREAD =
      "Studio couldn't read this tool's action, so each call needs a review, and nobody reviews it.";
    await expect(problems(page).getByText(UNREAD, { exact: true })).toHaveCount(
      1,
    );
    const update = tools.getByRole("button", { name: /^update_record, / });
    await expect(update).toContainText("Couldn't read the action");
    await expect(update).toContainText(NOBODY);
    // The read-only action has no row, though the after-edit check reports it.
    await expect(rows).toHaveCount(1);
    await expect(problems(page)).not.toContainText("Studio can't tell");
    // Try again with an answer: the row asks who reviews.
    held.clear();
    await update.click();
    await tools.getByRole("button", { name: "Try again", exact: true }).click();
    await expect.poll(() => held.size).toBe(1);
    held.get("act-update")!(200);
    await expect(problems(page)).not.toContainText(UNREAD);
    await expect(rows).toHaveCount(2);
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
    // Opened, update_record shows its problem once, under its switch.
    await tools.getByRole("button", { name: "Tools", exact: true }).click();
    await tools.getByRole("button", { name: /^update_record, / }).click();
    await expect(tools.getByText(UNREVIEWED, { exact: true })).toHaveCount(1);
    await expect(details.field("tools.0.approval")).toContainText(UNREVIEWED);
  });

  test("the Tools field's own problem shows on its line and marks none of the open tool's fields", async ({
    page,
  }) => {
    await useNewEditor(page);
    await connected(page, {
      catalog: [
        { id: "act-update", document: actionDocument("records.update") },
        { id: "act-archive", document: actionDocument("records.archive") },
      ] as never,
    });
    // What the compiler says when all of a step's tool parameters are too
    // big: a problem of the Tools field itself.
    await page.route("**/studio/local/validate", (route) =>
      route.fulfill({
        json: {
          validationOk: false,
          errorCount: 1,
          diagnostics: [
            {
              code: "WV-COMP-AGENT_TOOL_SCHEMA",
              severity: "error",
              path: "/spec/steps/0/tools",
              message:
                "A tool's parameters are at most 16 KiB, and all of a step's at most 64 KiB.",
            },
          ],
          partial: true,
        },
      }),
    );
    await newWorkflow(page);
    await applySource(
      page,
      workflow(
        "agent-tools-line",
        [
          {
            ...agent([
              UPDATE,
              {
                name: "archive_record",
                description: "Archives a record.",
                action: "records.archive@1.0.0",
                connection: "records",
              },
            ]),
            ...LEADS,
          },
        ],
        { records: { connector: "weave-http@2.0.0", required: true } },
      ),
    );
    const details = new StepDetailsPage(page);
    await details.open("assistant");
    const tools = details.field("tools");
    const line = tools.locator(":scope > .param > .param-line");
    await expect(line).toHaveAttribute("role", "alert");
    await expect(line).toContainText("64 KiB");
    // With a tool open, the field's line still says it, and none of the
    // tool's fields reads as in error.
    await tools.getByRole("button", { name: /^archive_record, / }).click();
    const name = details.field("tools.1.name").locator("input");
    await expect(name).toBeVisible();
    await expect(line).toHaveAttribute("role", "alert");
    await expect(name).not.toHaveAttribute("aria-invalid", "true");
    expect(
      await name.evaluate((input) => getComputedStyle(input).borderTopColor),
    ).not.toBe(await tokenColor(page, "--danger"));
  });

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ])
    test(`at ${viewport.width} px the sticky Tools line stays in view and never covers a focused field`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await openStoredWorkflow(page, {
        id: "agent-sticky",
        source: workflow(
          "agent-sticky",
          [
            {
              ...agent([{ ...LOOK_UP, description: "x ".repeat(400) }]),
              ...LEADS,
            },
          ],
          { records: { connector: "weave-http@2.0.0", required: true } },
        ),
      });
      const details = new StepDetailsPage(page);
      if (viewport.width < 768) {
        const outline = page.getByRole("tree", { name: "Workflow steps" });
        if (!(await outline.isVisible())) await showView(page, "Outline");
        await outline.getByRole("treeitem", { name: /assistant/ }).click();
        await page
          .locator("#inspector")
          .getByRole("button", { name: "Open step details", exact: true })
          .click();
      } else await details.open("assistant");
      const tools = details.field("tools");
      await tools.getByRole("button", { name: /^look_up, / }).click();
      const name = details.field("tools.0.name").locator("input");
      const description = details
        .field("tools.0.description")
        .locator("textarea");
      // Scroll so Description starts at the top, Name above it, then
      // Shift+Tab to Name.
      await description.focus();
      await description.evaluate((field) => {
        let scroller = field.parentElement;
        while (
          scroller &&
          !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
        )
          scroller = scroller.parentElement;
        scroller!.scrollTop +=
          field.getBoundingClientRect().top -
          scroller!.getBoundingClientRect().top;
      });
      // Shift+Tab passes Description's field menu, then reaches Name.
      for (let press = 0; press < 4; press++) {
        await page.keyboard.press("Shift+Tab");
        if (await name.evaluate((input) => input === document.activeElement))
          break;
      }
      await expect(name).toBeFocused();
      const back = tools.locator(".agent-tool-back");
      const line = (await back.boundingBox())!;
      const field = (await name.boundingBox())!;
      // The focus ring is 2 px outside the box.
      expect(field.y - 2).toBeGreaterThanOrEqual(line.y + line.height + 8);
      // A field scrolled to the top (a jump from Problems) stops below it too.
      await name.evaluate((input) =>
        input.closest(".param")!.scrollIntoView({ block: "start" }),
      );
      const jumped = (await name.boundingBox())!;
      const bar = (await back.boundingBox())!;
      expect(jumped.y - 2).toBeGreaterThanOrEqual(bar.y + bar.height + 8);
      // At the end of the tool's details the line, with its name, is in view.
      await tools
        .locator(".agent-tool-details > :last-child")
        .evaluate((last) => last.scrollIntoView({ block: "end" }));
      await expect(back).toBeInViewport({ ratio: 1 });
      await expect(back).toContainText("look_up");
      const header = await page.evaluate(() => {
        const bars = [...document.querySelectorAll(".sd-segments, .sd-head")]
          .map((bar) => bar.getBoundingClientRect())
          .filter((box) => box.height && box.top < 200);
        return Math.max(0, ...bars.map((box) => box.bottom));
      });
      expect((await back.boundingBox())!.y).toBeGreaterThanOrEqual(
        viewport.width < 768 ? header - 1 : 0,
      );
    });

  test("the tile's issues badge says a finding in Problems' words", async ({
    page,
  }) => {
    await useNewEditor(page);
    await connected(page);
    await page.route("**/studio/local/validate", (route) =>
      route.fulfill({
        json: {
          validationOk: false,
          errorCount: 1,
          diagnostics: [
            {
              code: "WV-SCHEMA-INVALID_INSTANCE",
              severity: "error",
              path: "/spec/steps/0",
              message: "Value does not satisfy the declared contract.",
            },
          ],
          partial: true,
        },
      }),
    );
    await newWorkflow(page);
    // With a model, the canvas lists the agent's findings, not its setup.
    const source = parse(
      workflow(
        "agent-badge",
        [
          agent([
            {
              name: "ask_lead",
              description: "Asks a lead.",
              human: {
                questionSchema: { type: "object", properties: {} },
                formSchema: { type: "object", properties: {} },
                assignment: "",
              },
            },
          ]),
        ],
        {},
      ),
    );
    source.spec.llmProfiles = {
      assistant: { provider: "ollama", model: "qwen3:4b" },
    };
    await applySource(page, stringify(source));
    await expect(
      page.getByRole("button", {
        name: "Show issues for assistant: Choose who answers.",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.locator('.tile-node[data-tile="assistant"]'),
    ).not.toContainText("declared contract");
  });

  for (const [label, catalog, said] of [
    [
      "a read-only action",
      [{ id: "act-get", document: actionDocument("records.get", "read_only") }],
      null,
    ],
    [
      "a version the project doesn't have",
      [],
      "records.get@1.0.0 isn't in this project.",
    ],
  ] as const)
    test(`the tile's badge and Problems' header say what Problems lists for ${label}`, async ({
      page,
    }) => {
      await useNewEditor(page);
      await connected(page, { catalog: catalog as never });
      let served = false;
      await page.route("**/actions/act-get/export", async (route) => {
        await route.fulfill({
          json: {
            id: "act-get",
            document: actionDocument("records.get", "read_only"),
          },
        });
        served = true;
      });
      await failClosedChecks(page);
      await newWorkflow(page);
      const source = parse(
        workflow(
          "agent-tile",
          [
            agent([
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
      source.spec.llmProfiles = {
        assistant: { provider: "ollama", model: "qwen3:4b" },
      };
      await applySource(page, stringify(source));
      const badges = page.getByRole("button", {
        name: /^Show issues for assistant/,
      });
      const headline = problems(page).locator(".diagnostics-headline");
      if (said) {
        // Studio reads the list to its end: the tile waits for that answer.
        const row = problems(page).locator(".diagnostic-text");
        await expect(row).toHaveText([said]);
        await expect(badges).toHaveCount(1);
        await expect(badges).toHaveAccessibleName(
          `Show issues for assistant: ${said}`,
        );
        await expect(headline).toContainText("1 error");
      } else {
        // The platform never asks for a review of a read-only action.
        await expect(
          problems(page).getByRole("button", { name: "Diagnostics" }),
        ).toBeVisible();
        await expect.poll(() => served).toBe(true);
        await expect(problems(page).locator(".diagnostic-text")).toHaveCount(0);
        await expect(badges).toHaveCount(0);
        await expect(headline).toContainText("Checked locally");
        await expect(headline).not.toContainText("error");
      }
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
    const open = panel.getByRole("button", {
      name: "Open step details",
      exact: true,
    });
    // 12 px apart from Advanced JSON, under it.
    const json = (await panel
      .getByRole("button", { name: "Advanced JSON", exact: true })
      .boundingBox())!;
    const button = (await open.boundingBox())!;
    expect(json.y - (button.y + button.height)).toBeGreaterThanOrEqual(12);
    await open.click();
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
    // Leaving Who reviews with no change says nothing.
    await who.locator("input").press("Tab");
    await expect(live).toHaveText("");
    await who.locator("input").focus();
    await who.locator("input").fill("ops");
    await who.locator("input").press("Tab");
    await expect(live).toHaveText(
      "This changes 2 tools: update_record and notify_team. ask_lead still asks leads.",
    );
    // One undo brings back leads, and the sentence goes.
    await page.keyboard.press("ControlOrMeta+z");
    await expect(who.locator("input")).toHaveValue("leads");
    await expect(live).toHaveText("");
  });

  test("a tool's row is named in the order it shows: name, action line, problem, then status", async ({
    page,
  }) => {
    await useNewEditor(page);
    await connected(page, {
      catalog: [
        {
          id: "act-get",
          document: actionDocument("records.get", "read_only"),
        },
        { id: "act-update", document: actionDocument("records.update") },
      ] as never,
    });
    await newWorkflow(page);
    await applySource(
      page,
      workflow(
        "agent-row-name",
        [{ ...agent([LOOK_UP, { ...UPDATE, name: "look_up" }]), ...LEADS }],
        { records: { connector: "weave-http@2.0.0", required: true } },
      ),
    );
    const details = new StepDetailsPage(page);
    await details.open("assistant");
    const row = details
      .field("tools")
      .locator('[data-tool="1"] .agent-tool-open');
    await expect(row).toHaveAccessibleName(
      "look_up, Action · records.update 1.0.0, Another tool of this agent has this name., Reviewed by leads",
    );
    // Label in name (WCAG 2.5.3): the row's text keeps a space between its
    // parts, so a checker reading it finds the visible words in the name.
    await expect(row).toHaveText(
      "look_up Action · records.update 1.0.0 Another tool of this agent has this name. Reviewed by leads",
    );
    const [text, name] = await row.evaluate((button) => [
      button.textContent ?? "",
      button.getAttribute("aria-label") ?? "",
    ]);
    // As axe compares them: lower case, no punctuation, single spaces.
    const words = (value: string) =>
      value
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, "")
        .replace(/\s+/g, " ")
        .trim();
    expect(words(name)).toContain(words(text));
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
