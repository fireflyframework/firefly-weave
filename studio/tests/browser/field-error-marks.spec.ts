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
// A field in error marks its own controls only: each field sets
// aria-invalid on its own controls from its own error, and the red border
// follows that. A list's error marks none of its items' boxes, and an item
// with its own error stays marked inside a card that has none. Two-choice
// buttons, switches, the action picker and the connection and model pickers
// say their field's error the same way.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { parse, stringify } from "yaml";
import { OLLAMA_ENDPOINT } from "./ai-models-po";
import { useNewEditor } from "./canvas-po";
import { formulaBox, formulaText } from "./formula-po";
import { applySource } from "./owned-actions";
import {
  StepDetailsPage,
  stepFixture,
  withNewEditor,
  yamlFile,
} from "./step-details-po";
import { connected, lookupAction, newWorkflow, tokenColor } from "./support";

const ITEMS = "/spec/steps/0/with/object/items";
const note = (text: string) => ({
  op: { name: "concat", args: [{ literal: text }, { ref: "/input/email" }] },
});

/**
 * An action step on a published action whose input is `properties`, with
 * `values` as its input, and validation that reports `problems` (path and
 * message) as errors.
 */
async function openActionInError(
  page: Page,
  properties: Record<string, unknown>,
  values: Record<string, unknown>,
  problems: { path: string; message: string }[],
  required: string[] = [],
) {
  await withNewEditor(page);
  const action = structuredClone(lookupAction);
  action.spec.inputSchema = { type: "object", properties, required } as never;
  const recorded = await connected(page, {
    catalog: [{ id: "addresses", document: action }],
  });
  const diagnostics = problems.map((d) => ({
    code: "WV-COMP-SCHEMA",
    severity: "error",
    ...d,
  }));
  await page.route("**/studio/local/validate", (route) =>
    route.fulfill({
      json: {
        validationOk: false,
        errorCount: diagnostics.length,
        diagnostics,
        partial: true,
      },
    }),
  );
  const workflow = parse(readFileSync(stepFixture, "utf8"));
  workflow.spec.steps = [
    {
      id: "addresses",
      kind: "action",
      uses: "sql.lookup@1.0.0",
      connection: "ledger-db",
      with: { object: values },
    },
  ];
  await page
    .getByLabel("Choose a workflow file")
    .setInputFiles(yamlFile("addresses.yaml", stringify(workflow)));
  await expect.poll(() => recorded.exports).toContain("addresses");
  const show = page.getByRole("button", { name: "Show canvas", exact: true });
  if (await show.isVisible()) await show.click();
  const details = new StepDetailsPage(page);
  await details.open("addresses");
  return details;
}

/**
 * An action step whose Items list has two address cards, and validation that
 * reports a problem on the list, on the first card's City and on the second
 * card's Note.
 */
const openItemsInError = (page: Page) =>
  openActionInError(
    page,
    {
      items: {
        type: "array",
        title: "Items",
        items: {
          type: "object",
          title: "Address",
          properties: {
            city: { type: "string", title: "City" },
            note: { type: "string", title: "Note" },
          },
        },
      },
    },
    {
      items: {
        array: [
          { object: { city: { literal: "" }, note: note("First: ") } },
          { object: { city: { literal: "Lyon" }, note: note("Second: ") } },
        ],
      },
    },
    [
      { path: ITEMS, message: "Send at most one address." },
      { path: `${ITEMS}/array/0/object/city`, message: "Name a city." },
      {
        path: `${ITEMS}/array/1/object/note`,
        message: "Write a shorter note.",
      },
    ],
  );

const borderOf = (target: Locator) =>
  target.evaluate((element) => getComputedStyle(element).borderTopColor);
/** The innermost field in `scope` labelled `label`. */
const fieldIn = (scope: Locator, label: string) =>
  scope
    .locator("weave-param-field")
    .filter({
      has: scope.page().locator(".param-label", {
        hasText: new RegExp(`^${label}$`),
      }),
    })
    .last();

/** The list in error and its two cards. */
async function cardsInError(page: Page) {
  const details = await openItemsInError(page);
  const list = details.field("input.items");
  await expect(list.locator(":scope > .param > .param-line")).toHaveAttribute(
    "role",
    "alert",
  );
  const cards = list.locator(".param-row.is-card");
  await expect(cards).toHaveCount(2);
  return { list, first: cards.nth(0), second: cards.nth(1) };
}

test("an item's own error marks its own box, inside a card with none, in a list in error", async ({
  page,
}) => {
  const { first, second } = await cardsInError(page);
  const danger = await tokenColor(page, "--danger");
  const city = first.getByRole("textbox", { name: "City", exact: true });
  await expect(city).toHaveAttribute("aria-invalid", "true");
  expect(await borderOf(city)).toBe(danger);
  const note = fieldIn(second, "Note");
  await expect(formulaText(note)).toHaveAttribute("aria-invalid", "true");
  expect(await borderOf(formulaBox(note))).toBe(danger);
});

test("a list's error marks none of its items' boxes", async ({ page }) => {
  const { list, first, second } = await cardsInError(page);
  const danger = await tokenColor(page, "--danger");
  const note = fieldIn(first, "Note");
  await expect(formulaText(note)).not.toHaveAttribute("aria-invalid", "true");
  expect(await borderOf(formulaBox(note))).not.toBe(danger);
  const lyon = second.getByRole("textbox", { name: "City", exact: true });
  await expect(lyon).not.toHaveAttribute("aria-invalid", "true");
  expect(await borderOf(lyon)).not.toBe(danger);
  // No form nests a URL field in another field today; a URL box under a
  // field in error still follows only its own input.
  const urls = await list
    .locator(":scope > .param > .param-control")
    .evaluate((control) =>
      [false, true].map((invalid) => {
        const box = document.createElement("div");
        box.className = "param-url";
        const path = document.createElement("span");
        path.className = "param-url-path";
        const input = document.createElement("input");
        input.className = "param-input param-url-input";
        if (invalid) input.setAttribute("aria-invalid", "true");
        path.append(input);
        box.append(path);
        control.append(box);
        const color = getComputedStyle(box).borderTopColor;
        box.remove();
        return color;
      }),
    );
  expect(urls[0]).not.toBe(danger);
  expect(urls[1]).toBe(danger);
});

const ACTION_AT = "/spec/steps/0";
/** The color of a box's border, or of the box its ::before draws. */
const edgeOf = (target: Locator, pseudo: string | null = null) =>
  target.evaluate(
    (element, pseudo) => getComputedStyle(element, pseudo).borderTopColor,
    pseudo,
  );

/** The box a select or picker draws around its combobox. */
const boxOf = (combobox: Locator) => combobox.locator("xpath=..");

test("the action picker, a select, two choices and a switch say their own field's error", async ({
  page,
}) => {
  const tiers = ["bronze", "silver", "gold", "platinum", "diamond"];
  const details = await openActionInError(
    page,
    {
      mode: { type: "string", title: "Mode", enum: ["fast", "safe"] },
      tier: { type: "string", title: "Tier", enum: tiers },
      level: { type: "string", title: "Level", enum: tiers },
      notify: { type: "boolean", title: "Notify", default: false },
      other: { type: "boolean", title: "Other", default: false },
    },
    {
      mode: { literal: "fast" },
      tier: { literal: "gold" },
      level: { literal: "gold" },
      notify: { literal: false },
      other: { literal: false },
    },
    [
      { path: `${ACTION_AT}/uses`, message: "Choose a newer version." },
      { path: `${ACTION_AT}/with/object/mode`, message: "Choose safe." },
      { path: `${ACTION_AT}/with/object/tier`, message: "Choose silver." },
      { path: `${ACTION_AT}/with/object/notify`, message: "Turn it on." },
    ],
    // Required, so each shows without Add option.
    ["mode", "tier", "level", "notify", "other"],
  );
  const danger = await tokenColor(page, "--danger");
  const panel = details.dialog.locator(".sd-tabpanel:not([hidden])");
  // The action picker in list mode: its combobox, and the box around it.
  const picker = panel.getByRole("combobox", { name: "Action", exact: true });
  await expect(picker).toHaveAttribute("aria-invalid", "true");
  expect(await edgeOf(boxOf(picker))).toBe(danger);
  // A select of five choices: the same; a select without an error stays plain.
  const tier = panel.getByRole("combobox", { name: "Tier", exact: true });
  await expect(tier).toHaveAttribute("aria-invalid", "true");
  expect(await edgeOf(boxOf(tier))).toBe(danger);
  const level = panel.getByRole("combobox", { name: "Level", exact: true });
  await expect(level).not.toHaveAttribute("aria-invalid", "true");
  expect(await edgeOf(boxOf(level))).not.toBe(danger);
  // Focused, the box shows the focus ring; the message still says the error.
  await tier.focus();
  expect(await edgeOf(boxOf(tier))).toBe(await tokenColor(page, "--focus"));
  await tier.blur();
  // Two short choices: the group, and the box it draws.
  const mode = panel.getByRole("radiogroup", { name: "Mode", exact: true });
  await expect(mode).toHaveAttribute("aria-invalid", "true");
  expect(await edgeOf(mode, "::before")).toBe(danger);
  // A switch: the switch, and the edge of its track.
  const notify = panel.getByRole("switch", { name: "Notify", exact: true });
  await expect(notify).toHaveAttribute("aria-invalid", "true");
  expect(await edgeOf(notify.locator(".param-switch-track"))).toBe(danger);
  // A switch without an error stays plain.
  const other = panel.getByRole("switch", { name: "Other", exact: true });
  await expect(other).not.toHaveAttribute("aria-invalid", "true");
  expect(await edgeOf(other.locator(".param-switch-track"))).not.toBe(danger);
});

/** A published HTTP action that reads data. */
const readAction = (name: string) => ({
  apiVersion: "weave/v1alpha1",
  kind: "Action",
  metadata: { name, version: "1.0.0" },
  spec: {
    implementation: { uses: "weave-http@2.0.0" },
    sideEffect: "read_only",
    timeoutSeconds: 30,
    inputSchema: { type: "object", properties: { id: { type: "string" } } },
    outputSchema: { type: "object" },
    connection: { connector: "weave-http@2.0.0" },
  },
});

test("the model and connection pickers say their own field's error", async ({
  page,
}) => {
  await useNewEditor(page);
  await connected(page, {
    catalog: [
      { id: "act-get", document: readAction("records.get") },
      { id: "act-find", document: readAction("records.find") },
    ] as never,
  });
  // One AI connection serving one model, so the Model field has a choice to
  // ask for.
  await page.route("**/environments/development/bindable-connections?*", (r) =>
    r.fulfill({
      json: {
        items: r.request().url().includes("connector=weave-agentic-provider")
          ? [
              {
                connection_id: "11111111-1111-4111-8111-111111111111",
                revision_id: "22222222-2222-4222-8222-222222222222",
                name: "ollama-local",
                connector: "weave-agentic-provider@1.0.0",
                label: "Ollama · ollama-local",
                enabled: true,
                provider: "openai-chat",
                endpoint_origin: "http://ollama:11434",
              },
            ]
          : [],
        next_cursor: null,
      },
    }),
  );
  await page.route("**/environments/development/ai/endpoints", (r) =>
    r.fulfill({ json: { policy: "loaded", endpoints: [OLLAMA_ENDPOINT] } }),
  );
  await page.route("**/environments/development/ai/models?*", (r) =>
    r.fulfill({
      json: {
        approval: "served",
        discovery: "ok",
        discovered_at: "2026-10-20T10:00:00Z",
        models: [
          {
            name: "qwen3:4b",
            approved: true,
            available: true,
            tools: "yes",
            context_tokens: 8192,
          },
        ],
      },
    }),
  );
  await newWorkflow(page);
  const tool = (name: string, action: string, connection?: string) => ({
    name,
    description: "Reads a record.",
    action,
    ...(connection ? { connection } : {}),
  });
  // An agent with no model yet, and a tool with no connection: each field's
  // own rule is in error once the person leaves it.
  await applySource(
    page,
    stringify({
      apiVersion: "weave/v1alpha1",
      kind: "Workflow",
      metadata: { name: "agent-pickers", version: "1.0.0" },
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
            tools: [
              tool("look_up", "records.get@1.0.0"),
              tool("find", "records.find@1.0.0", "records"),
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
    }),
  );
  const details = new StepDetailsPage(page);
  await details.open("assistant");
  const model = details.field("model");
  const picker = model.getByRole("combobox", { name: "Model", exact: true });
  // Left without a model, the field's own rule is in error.
  await picker.focus();
  await page.keyboard.press("Tab");
  await expect(model.locator(":scope > .param > .param-line")).toHaveAttribute(
    "role",
    "alert",
  );
  await expect(picker).toHaveAttribute("aria-invalid", "true");
  const danger = await tokenColor(page, "--danger");
  expect(await edgeOf(boxOf(picker))).toBe(danger);
  // A tool's connection left empty is in error; another tool's, chosen,
  // isn't.
  const tools = details.field("tools");
  await tools.getByRole("button", { name: /^look_up, / }).click();
  const connection = details.field("tools.0.connection");
  const choice = connection.getByRole("combobox", {
    name: "Connection",
    exact: true,
  });
  await choice.focus();
  await page.keyboard.press("Tab");
  await expect(
    connection.locator(":scope > .param > .param-line"),
  ).toHaveAttribute("role", "alert");
  await expect(choice).toHaveAttribute("aria-invalid", "true");
  expect(await edgeOf(boxOf(choice))).toBe(danger);
  await tools.getByRole("button", { name: "Tools", exact: true }).click();
  await tools.getByRole("button", { name: /^find, / }).click();
  const plain = details
    .field("tools.1.connection")
    .getByRole("combobox", { name: "Connection", exact: true });
  await expect(plain).toBeVisible();
  await expect(plain).not.toHaveAttribute("aria-invalid", "true");
  expect(await edgeOf(boxOf(plain))).not.toBe(danger);
});
