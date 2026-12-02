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
// J4: an AI agent in Studio on the real platform, after the platform steps of
// J4 (tests/acceptance/test_agent_journeys.py) enabled AI with the gated model
// on ollama-local and published the orders actions. The builder builds, by
// clicks, the workflow's input fields and an agent with a tool, memory keyed
// by the customer and a structured output (J4.3); runs it once for real from
// step details and reads its tokens in Operate's Logs, reached from the
// result's run link (J4.4);
// then publishes, activates and runs it twice for one customer, and the second
// run answers from what the first one said (J4.5).
import type { Locator, Page } from "@playwright/test";
import { expect, journey, openSidebar, useJourneys } from "./harness";

useJourneys();

const MODEL = "qwen3:4b-instruct-2507-q4_K_M";
const CONNECTION = "ollama-local";
const ACTION = "orders-lookup";
const ORDERS_CONNECTION = "orders-local";
/**
 * The workflow J4 builds at one screen size, and the customer whose
 * conversation it keeps. Nightly and release record J4 at two sizes on one
 * platform: each size builds its own workflow and talks for its own customer,
 * so the second size neither publishes over the first one's version nor
 * reads its conversation.
 */
const workflowName = (viewport: string) => `agent-orders-${viewport}`;
const customerFor = (viewport: string) => `C-${viewport}`;
/** The workflow's name; its input fields are added on the Manual form trigger. */
const skeleton = (name: string) => `apiVersion: weave/v1alpha1
kind: Workflow
metadata: {name: ${name}, version: 1.0.0}
spec:
  inputSchema: {type: object}
  outputSchema: {}
  steps: []
  output: {literal: null}
`;
// A turn on a CPU-only Ollama takes up to a minute; a real test waits up to 900 s.
const AGENT_SECONDS = 900_000;

const stepDetails = (page: Page): Locator =>
  page.getByRole("dialog", { name: /^Step details: assistant/ });
const field = (page: Page, id: string): Locator =>
  stepDetails(page)
    .locator(`.sd-tabpanel:not([hidden]) [data-param="${id}"]`)
    .first();
/** The agent's tile on the canvas in view; its name is drawn beside it, not inside it. */
const agentTile = (page: Page, canvas = ".canvas-v2"): Locator =>
  page
    .locator(`${canvas} .tile-node[data-tile="assistant"] .tile-body`)
    .filter({ visible: true });
const chip = (page: Page, slot: string): Locator =>
  page.locator(`.sub-node-chip[data-chip-slot="${slot}"]`).first();
/** The designer's primary lifecycle command: Save draft, Publish…, Activate…, Start run…. */
const primary = (page: Page): Locator =>
  page.getByRole("group", { name: "Save and run" }).locator("button.primary");

/** The Output pane of step details, brought into view where it is a tab of its own (narrow windows). */
async function showOutput(details: Locator): Promise<Locator> {
  const tab = details.getByRole("tab", { name: "Output", exact: true });
  if (await tab.isVisible()) await tab.click();
  return details.locator("weave-output-pane");
}

/** Opens the agent's step details from its tile. */
async function openAgent(page: Page): Promise<void> {
  if (await stepDetails(page).isVisible()) return;
  await agentTile(page).dblclick();
  await expect(stepDetails(page)).toBeVisible();
}

/** The editor's Add a step, and one entry chosen by its exact label. */
async function addStep(page: Page, label: string): Promise<void> {
  await page
    .getByRole("toolbar", { name: "Workflow commands" })
    .getByRole("button", { name: "Add a step", exact: true })
    .click();
  const panel = page.locator(".add-step-panel");
  await expect(panel.getByRole("combobox")).toBeFocused();
  await panel.getByRole("combobox").fill(label);
  await panel.getByRole("option", { name: label, exact: true }).first().click();
  await expect(panel).toHaveCount(0);
}

/** Adds text fields with a schema designer's Add field, each named as it is added. */
async function addFields(
  scope: Locator,
  names: readonly string[],
  required: boolean,
): Promise<void> {
  for (const name of names) {
    await scope.getByRole("button", { name: "Add field", exact: true }).click();
    // Add field focuses the new field's name.
    const input = scope.getByRole("textbox", { name: "Field name" }).last();
    await expect(input).toBeFocused();
    await input.fill(name);
    if (required)
      await scope
        .getByRole("checkbox", { name: `Required: “${name}”`, exact: true })
        .check();
  }
}

/** Starts a run of the active version for the customer, and opens it. */
async function startRun(
  page: Page,
  message: string,
  customer: string,
): Promise<void> {
  await expect(primary(page)).toHaveText(/Start run/);
  await primary(page).click();
  const dialog = page.getByRole("dialog", { name: /Start/ });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("checkbox", { name: "Edit as JSON" }).check();
  await dialog
    .getByRole("textbox", { name: "Run input (JSON)" })
    .fill(JSON.stringify({ message, customerId: customer }));
  await dialog.getByRole("button", { name: "Start run", exact: true }).click();
  const started = page.locator(".toast").filter({ hasText: /^Started run / });
  await expect(started).toBeVisible({ timeout: 60_000 });
  await started.getByRole("button", { name: "View" }).click();
  const header = page.locator(".runs-canvas .run-header");
  await expect(header).toContainText("Succeeded", { timeout: AGENT_SECONDS });
}

journey("J4", "an AI agent in Studio on Ollama", async (j) => {
  const page = await j.signIn("builder");

  await j.step("J4.3", async () => {
    await openSidebar(page, "Workflows");
    await page
      .getByRole("button", { name: "New workflow", exact: true })
      .click();
    await expect(page.locator(".editor-bar")).toBeVisible({ timeout: 30_000 });
    // The workflow's name comes from Source; the rest is built by clicks.
    await page.getByRole("tab", { name: "Source" }).click();
    await page
      .getByRole("textbox", { name: "Workflow source" })
      .fill(skeleton(workflowName(j.viewport)));
    await page
      .getByRole("button", { name: "Apply changes", exact: true })
      .click();
    await page.getByRole("tab", { name: "Canvas", exact: true }).click();

    // Add a step › Manual form: what the person asks, and who asks it.
    await addStep(page, "Manual form");
    const trigger = page.getByRole("dialog", {
      name: "Step details: Manual form trigger",
    });
    await expect(trigger).toBeVisible();
    await addFields(trigger, ["message", "customerId"], true);
    await trigger.getByRole("button", { name: "Close", exact: true }).click();
    await expect(trigger).toHaveCount(0);

    // Add a step › AI agent.
    await addStep(page, "AI agent");
    await expect(stepDetails(page)).toBeVisible();

    // Model: the connection's approved model.
    await field(page, "model").getByRole("combobox", { name: "Model" }).click();
    const models = page.getByRole("listbox", { name: "Model options" });
    await expect(models).toContainText(CONNECTION);
    await models
      .getByRole("option", {
        name: new RegExp(`^${MODEL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
      })
      .click();
    await expect(
      field(page, "model").getByRole("combobox", { name: "Model" }),
    ).toHaveValue(MODEL);

    // Tools: the published read-only action that looks up an order.
    await field(page, "tools")
      .getByRole("button", { name: "Add a tool", exact: true })
      .click();
    const tools = page.locator(".add-step-panel");
    await expect(tools.getByRole("combobox")).toBeFocused();
    await tools.getByRole("combobox").fill(ACTION);
    await expect(
      tools.getByRole("option", { name: new RegExp(`^${ACTION}`) }).first(),
    ).toContainText("Reads data");
    await tools
      .getByRole("option", { name: new RegExp(`^${ACTION}`) })
      .first()
      .click();
    await expect(tools).toHaveCount(0);
    await expect(field(page, "tools")).toContainText("1 of 32");
    // The tool's connection in local: without it, Execute in local (J4.4)
    // says "Choose the connection … uses in local." and stays blocked.
    await stepDetails(page).locator(".agent-tool-open").first().click();
    const toolConnection = field(page, "tools.0.connection").getByRole(
      "combobox",
      { name: "Connection" },
    );
    await toolConnection.click();
    await page
      .getByRole("listbox", { name: "Connection options" })
      .getByRole("option")
      .filter({ hasText: new RegExp(`^${ORDERS_CONNECTION}`) })
      .click();
    await expect(toolConnection).toHaveValue(new RegExp(ORDERS_CONNECTION));
    await stepDetails(page)
      .getByRole("button", { name: "Tools", exact: true })
      .first()
      .click();
    await expect(field(page, "tools")).toContainText("1 of 32");

    // Memory: remembered across runs, keyed by the customer.
    await field(page, "memory.scope")
      .getByRole("radio", { name: /Remember across runs/ })
      .click();
    const key = field(page, "memory.key");
    await key.locator("weave-formula-editor .cm-content").click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("{{ input.customerId }}");
    await page.keyboard.press("Tab");
    await expect(key).toContainText(
      "Whoever sends this field chooses whose conversation the agent reads and adds to.",
    );

    // The prompt asks about the customer's order, mapped from the input.
    const prompt = field(page, "prompt");
    await expect(
      prompt.getByRole("radio", { name: "Mapped", exact: true }),
    ).toBeChecked();

    // Output: the order the agent read and its status, as two fields.
    await addFields(field(page, "output"), ["orderId", "status"], false);

    await stepDetails(page)
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await expect(stepDetails(page)).toHaveCount(0);
    // At 600x500 the canvas fits the workflow below 60%, where chips hide:
    // 0 on the agent draws the canvas at 100%.
    await agentTile(page).focus();
    await page.keyboard.press("0");
    await expect(chip(page, "model")).toBeVisible();
    await expect(chip(page, "model")).toHaveAccessibleName(
      `Model, required, ${MODEL}`,
    );
    await expect(chip(page, "memory")).toHaveAccessibleName(
      "Memory, Across runs",
    );
    await expect(chip(page, "tools")).toHaveAccessibleName("Tools, 1 tool");
    await expect(chip(page, "output")).toHaveAccessibleName("Output, 2 fields");

    // Save, then Validate against the project: no problem.
    await primary(page).click();
    await expect(primary(page)).toHaveText(/Publish/, { timeout: 60_000 });
    await page
      .getByRole("group", { name: "Check workflow" })
      .getByRole("button", { name: "Validate", exact: true })
      .click();
    // The whole headline once the project check finishes clean: never an
    // out-of-date result or an unfinished catalog check.
    const headline = page
      .getByRole("region", { name: "Compiler diagnostics" })
      .locator(".diagnostics-headline");
    await expect(headline).toHaveText("No problems found.", {
      timeout: 60_000,
    });
    await expect(headline).toHaveAttribute("data-tone", "passed");
    await j.shot(page, "agent-built");
  });

  await j.step("J4.4", async () => {
    await openAgent(page);
    await stepDetails(page)
      .getByRole("button", { name: "More ways to execute" })
      .click();
    await page.getByRole("menuitem", { name: /^Execute in local/ }).click();
    // The question names what the test calls and who can read it.
    const question = page.getByRole("alertdialog", {
      name: /^Execute assistant.* in local\?/,
    });
    await expect(question).toContainText(`This calls ${MODEL}`);
    await expect(question).toContainText("Tools the model may call");
    await expect(question).toContainText(ORDERS_CONNECTION);
    await expect(question).toContainText(
      "The model decides what to send. Read-only actions may still send data to the systems they call.",
    );
    await expect(question).toContainText(
      "A test starts with an empty conversation and remembers nothing.",
    );
    await question.getByRole("button", { name: "Execute in local" }).click();
    const output = await showOutput(stepDetails(page));
    // The result's pill names the run it came from and opens it.
    const pill = output.getByRole("button", { name: /^From local · run / });
    await expect(pill).toBeVisible({ timeout: AGENT_SECONDS });
    await expect(pill).toHaveText(/^From local · run /);
    await expect(output).toContainText("shipped");
    // The agent log shows the tool call.
    await output.getByRole("radio", { name: "Agent log" }).click();
    const log = output.locator("weave-agent-log");
    await expect(
      log.locator("[data-call]").filter({ hasText: "lookup" }).first(),
    ).toContainText("Succeeded");
    // Operate › the test run › Logs: the model's token counts. The pill is
    // in the output's header, which the agent log view replaces.
    await output.getByRole("radio", { name: "Schema", exact: true }).click();
    await pill.click();
    const usage = page
      .getByRole("region", { name: "Logs", exact: true })
      .getByRole("row")
      .filter({ hasText: "AI.USAGE" });
    await expect(usage.first()).toBeVisible({ timeout: 60_000 });
    await expect(usage.first()).toContainText(/input_tokens/);
    await expect(usage.first()).toContainText(/output_tokens/);
    await j.shot(page, "agent-usage-logs");
    await page.goBack();
  });

  await j.step("J4.5", async () => {
    // Publish, then activate with the AI connection and the orders connection.
    await expect(primary(page)).toHaveText(/Publish/, { timeout: 60_000 });
    await primary(page).click();
    await page
      .getByRole("button", { name: "Publish version", exact: true })
      .click();
    await expect(primary(page)).toHaveText(/Activate/, { timeout: 120_000 });
    await primary(page).click();
    const activation = page.getByRole("dialog", { name: /Activate/ });
    await expect(activation).toBeVisible();
    for (const [slot, connection] of [
      ["ai", CONNECTION],
      ["weave-http", ORDERS_CONNECTION],
    ] as const) {
      const row = activation
        .locator(".activation-row")
        .filter({ hasText: slot });
      const select = row.getByRole("combobox");
      if (
        (await select.count()) &&
        !(await select.inputValue()).includes(connection)
      ) {
        await select.click();
        await page
          .getByRole("option", { name: new RegExp(connection) })
          .first()
          .click();
      }
    }
    await activation
      .getByRole("button", { name: "Activate version", exact: true })
      .click();
    await expect(primary(page)).toHaveText(/Start run/, { timeout: 120_000 });

    const customer = customerFor(j.viewport);
    await startRun(page, "What is the status of my order A-17?", customer);
    await page.getByRole("tab", { name: "Canvas", exact: true }).click();
    await startRun(
      page,
      "Which order did I ask about before? Answer with its ID.",
      customer,
    );
    // The second run's agent loaded the first run's conversation and names the order.
    const details = page.getByRole("dialog", {
      name: /^Step details: assistant/,
    });
    await agentTile(page, ".runs-canvas").dblclick();
    await expect(details).toBeVisible();
    const output = await showOutput(details);
    await expect(output).toContainText("A-17");
    await output.getByRole("radio", { name: "Agent log" }).click();
    await expect(output.locator("weave-agent-log .al-memory")).toContainText(
      /Loaded [1-9][0-9]* messages? from earlier runs/,
    );
    await j.shot(page, "agent-remembers");
  });
});
