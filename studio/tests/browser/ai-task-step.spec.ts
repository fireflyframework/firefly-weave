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
// The AI task in step details: a model chosen connection first, a prompt,
// options behind Add option and the timeout on Settings. The platform is
// mocked; real model calls are covered by the AI journeys.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { parse } from "yaml";
import {
  openStepFixture,
  sizes,
  withLanguageFeatures,
  yamlFile,
} from "./step-details-po";
import {
  box,
  boxes,
  clippedText,
  contentEdges,
  density,
  expectAligned,
  showParameters,
  type Box,
} from "./step-geometry";
import { focusStop } from "./step-focus";
import { connected, expectHitTarget, sourceText } from "./support";
import { PRODUCTION, openConnected } from "./connections-po";
import { executeButton, executions } from "./execute-po";
import { OLLAMA_ENDPOINT, OPENAI_ENDPOINT } from "./ai-models-po";
import { localAuthoring } from "./local-authoring";
import {
  RUN_ID,
  accepted,
  executeIn,
  routeStepTests,
  sent,
  showOutput,
  succeeded,
  view,
} from "./step-tests-po";

const workflow = `apiVersion: weave/v1alpha1
kind: Workflow
metadata: {name: support-inbox, version: 1.0.0}
spec:
  inputSchema: {type: object, properties: {text: {type: string}}}
  outputSchema: {}
  steps:
    - id: summarize
      kind: llm
      uses: weave-agentic-generate@1.0.0
      profile: default
      connection: ai
      prompt: {literal: ""}
      context: {literal: {}}
  output: {ref: /steps/summarize/output/result}
`;
const ollama = {
  connection_id: "11111111-1111-4111-8111-111111111111",
  revision_id: "22222222-2222-4222-8222-222222222222",
  name: "ollama-local",
  connector: "weave-agentic-provider@1.0.0",
  label: "Ollama · ollama-local",
  enabled: true,
  provider: "openai-chat",
  endpoint_origin: "http://ollama:11434",
};

const servedModels: unknown[] = [
  {
    name: "qwen3:4b",
    approved: true,
    available: true,
    tools: "yes",
    context_tokens: 8192,
  },
  {
    name: "gemma3:270m",
    approved: false,
    available: true,
    tools: "no",
  },
];
/** The platform with one keyless Ollama connection serving two models. */
async function platform(
  page: Page,
  requests = { models: 0, endpoints: 0 },
  connections: unknown[] = [ollama],
  models: unknown[] = servedModels,
) {
  await connected(page);
  await page.route("**/environments/development/bindable-connections?*", (r) =>
    r.fulfill({ json: { items: connections, next_cursor: null } }),
  );
  // The approved endpoints name the provider: Ollama at Ollama's address.
  await page.route("**/environments/development/ai/endpoints", (r) => {
    requests.endpoints++;
    return r.fulfill({
      json: { policy: "loaded", endpoints: [OLLAMA_ENDPOINT, OPENAI_ENDPOINT] },
    });
  });
  await page.route("**/environments/development/ai/models?*", (r) => {
    requests.models++;
    return r.fulfill({
      json: {
        approval: "served",
        discovery: "ok",
        discovered_at: "2026-10-20T10:00:00Z",
        models,
      },
    });
  });
  return requests;
}

for (const size of sizes)
  test.describe(`AI task at ${size.tag}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("a new AI task asks for a model, then writes its settings connection first", async ({
      page,
    }) => {
      const requests = { models: 0, endpoints: 0 };
      const details = await openStepFixture(
        page,
        yamlFile("support-inbox.yaml", workflow),
        (p) => platform(p, requests),
      );
      const tile = page.locator('.tile-node[data-tile="summarize"]');
      await expect(tile).toContainText("Choose a model");
      await expect(
        tile.getByRole("button", {
          name: "Show issues for summarize: Setup needed: choose a model",
        }),
      ).toBeVisible();
      // The setup list says the same as the card.
      const setupList = page.getByRole("list", { name: "Setup needed" });
      await expect(setupList.getByRole("button")).toHaveText([
        "summarize · Choose a model",
      ]);
      // The editor and the canvas never read the approved endpoints: the
      // Model field does, when an AI step opens.
      expect(requests.endpoints).toBe(0);
      await details.open("summarize");
      await expect(details.topFields()).toHaveCount(2);
      expect(
        await details
          .topFields()
          .evaluateAll((fields) =>
            fields.map((f) => f.getAttribute("data-param")),
          ),
      ).toEqual(["model", "prompt"]);
      const model = details.field("model");
      await model.getByRole("combobox", { name: "Model" }).click();
      const list = page.getByRole("listbox", { name: "Model options" });
      // Headed by the connection and its provider, as the field names them.
      await expect(list.locator(".choice-group")).toHaveText(
        "ollama-local · Ollama",
      );
      await expect(
        list.getByRole("option", { name: /^gemma3:270m/ }),
      ).toHaveAttribute("aria-disabled", "true");
      // The list says all a model can do; the field keeps what matters most.
      await expect(
        list.getByRole("option", { name: /^qwen3:4b/ }),
      ).toContainText("Calls tools · 8,192 tokens of context · Local");
      await list.getByRole("option", { name: /^qwen3:4b/ }).click();
      await expect(model.getByRole("combobox", { name: "Model" })).toHaveValue(
        "qwen3:4b",
      );
      await expect(model.locator(".choice-value-detail")).toHaveText(
        "on ollama-local · Ollama",
      );
      // Calls tools shows with a mouse from 768 px; on touch the list says it.
      const { touch } = await density(page);
      const tag = model.locator(".choice-value-tag");
      if (touch) await expect(tag).toBeHidden();
      else await expect(tag).toHaveText("Calls tools");
      await expect(model.locator(".param-model-facts")).toHaveCount(0);
      await details.tab("Settings").click();
      await expect(details.field("timeout")).toBeVisible();
      await details.tab("Parameters").click();
      await details.dialog.getByRole("button", { name: "Add option" }).click();
      await expect(
        details.dialog.getByRole("menuitem", { name: /^Structured result/ }),
      ).not.toHaveAttribute("aria-disabled", "true");
      await page.keyboard.press("Escape");
      await details.close();
      await expect(tile).toContainText("qwen3:4b");
      await expect(
        tile.getByRole("button", {
          name: /^Show issues for summarize: Setup needed/,
        }),
      ).toHaveCount(0);
      await expect(setupList.getByRole("button")).toHaveCount(0);
      const source = parse(await sourceText(page));
      expect(source.spec.llmProfiles).toEqual({
        summarize: {
          provider: "openai-chat",
          model: "qwen3:4b",
          options: { max_tokens: 1024 },
          outputSchema: { type: "string", maxLength: 20000 },
        },
      });
      expect(source.spec.connections).toEqual({
        ai: { connector: "weave-agentic-provider@1.0.0", required: true },
      });
      expect(source.spec.steps[0]).toMatchObject({
        profile: "summarize",
        connection: "ai",
        uses: "weave-agentic-generate@1.0.0",
      });
      // Read once for the account, like the models, though the field was
      // drawn again after the choice and after step details reopened.
      await details.open("summarize");
      await expect(
        details.field("model").locator(".choice-value-detail"),
      ).toHaveText("on ollama-local · Ollama");
      expect(requests.models).toBe(1);
      expect(requests.endpoints).toBe(1);
    });

    test("a model two AI connections serve stays chosen, with what it can do", async ({
      page,
    }) => {
      const second = {
        ...ollama,
        connection_id: "33333333-3333-4333-8333-333333333333",
        revision_id: "44444444-4444-4444-8444-444444444444",
        name: "ollama-gpu",
        label: "Ollama · ollama-gpu",
      };
      const details = await openStepFixture(
        page,
        yamlFile("support-inbox.yaml", workflow),
        (p) => platform(p, { models: 0, endpoints: 0 }, [ollama, second]),
      );
      await details.open("summarize");
      const model = details.field("model");
      const combobox = model.getByRole("combobox", { name: "Model" });
      await combobox.click();
      const list = page.getByRole("listbox", { name: "Model options" });
      await expect(list.getByText("ollama-gpu · Ollama")).toBeVisible();
      await list
        .getByRole("option", { name: /^qwen3:4b/ })
        .nth(1)
        .click();
      await expect(combobox).toHaveValue("qwen3:4b");
      await expect(combobox).toHaveAttribute(
        "data-value",
        /44444444-4444-4444-8444-444444444444/,
      );
      await expect(model.locator(".choice-value-detail")).toHaveText(
        "on ollama-gpu · Ollama",
      );
      await expect(model.locator(".param-model-notice")).toHaveCount(0);
    });

    test("Set up AI opens the AI connection sheet over step details", async ({
      page,
    }) => {
      const details = await openStepFixture(
        page,
        yamlFile("support-inbox.yaml", workflow),
        platform,
      );
      await details.open("summarize");
      await details
        .field("model")
        .getByRole("button", { name: "Set up AI" })
        .click();
      await expect(
        page.locator("weave-ai-connection-sheet").getByRole("dialog"),
      ).toBeVisible();
    });
  });

/** Layout is measured on a desktop, at the smallest editor and on a phone. */
const layoutSizes = [...sizes, { tag: "360x640", width: 360, height: 640 }];

/** A keyless server whose connection has a long name. */
const lab = {
  ...ollama,
  connection_id: "55555555-5555-4555-8555-555555555555",
  revision_id: "66666666-6666-4666-8666-666666666666",
  name: "lab-server-eu-west-1-inference-pool",
  label: "lab-server-eu-west-1-inference-pool",
  endpoint_origin: "http://lab-server:8000",
};
/** The AI task with the lab server's model, whose long name leaves its connection no room beside it, chosen. */
async function withLongNames(
  page: Page,
  name = "llama-3.3-70b-instruct-q4-k-m",
) {
  const details = await openStepFixture(
    page,
    yamlFile("support-inbox.yaml", workflow),
    (p) =>
      platform(
        p,
        { models: 0, endpoints: 0 },
        [lab],
        [
          {
            name,
            approved: true,
            available: true,
            tools: "yes",
          },
        ],
      ),
  );
  await details.open("summarize");
  await showParameters(page, details.dialog);
  const model = details.field("model");
  await model.getByRole("combobox", { name: "Model" }).click();
  await page
    .getByRole("listbox", { name: "Model options" })
    .getByRole("option", { name })
    .click();
  return { details, model };
}

/** Expects `inner` to lie within the left and right edges. */
function expectInside(
  inner: Box,
  edges: { left: number; right: number },
  what: string,
) {
  expect(inner.x, `${what} left`).toBeGreaterThanOrEqual(edges.left - 0.5);
  expect(inner.right, `${what} right`).toBeLessThanOrEqual(edges.right + 0.5);
}

for (const size of layoutSizes)
  test.describe(`AI task layout at ${size.tag}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("the Model field fills the form on one row, with Set up AI beside its label", async ({
      page,
    }) => {
      const details = await openStepFixture(
        page,
        yamlFile("support-inbox.yaml", workflow),
        platform,
      );
      await details.open("summarize");
      await showParameters(page, details.dialog);
      const sizes = await density(page);
      const edges = await contentEdges(
        details.dialog.locator(".sd-tabpanel:not([hidden])"),
      );
      const model = details.field("model");
      const prompt = details.field("prompt");
      const labelOf = (field: typeof model) =>
        box(field.locator(":scope > .param > .param-label-row"));
      const controlOf = (field: typeof model) =>
        box(field.locator(":scope > .param > .param-control"));
      // Labels and controls start on one edge; controls are one height.
      expectAligned(
        [(await labelOf(model)).x, (await labelOf(prompt)).x],
        "label left edges",
      );
      const promptControl = await controlOf(prompt);
      const select = await box(model.locator(".choice-field"));
      expectAligned([select.height, sizes.control], "Model control height");
      // One full-width select, edge to edge with Prompt.
      expectAligned([select.x, promptControl.x], "Model left edge");
      expectAligned([select.right, promptControl.right], "Model right edge");
      expectInside(select, edges, "Model control");
      // Set up AI sits right of the label, above the control, on its right side.
      const setUp = model.getByRole("button", { name: "Set up AI" });
      const action = await box(setUp);
      const label = await box(model.locator(".param-label"));
      expect(action.bottom).toBeLessThanOrEqual(select.y + 0.5);
      expect(action.x).toBeGreaterThan(select.x + select.width / 2);
      expect(action.right).toBeLessThanOrEqual(select.right + 0.5);
      expectAligned([action.middle, label.middle], "Set up AI and label");
      // A target at least as tall as the form's, inside a label row that
      // keeps its own height, as the row's other tools.
      expect(action.height).toBeGreaterThanOrEqual(sizes.target - 0.5);
      expectAligned(
        [(await labelOf(model)).height, sizes.labelRow],
        "Model label row height",
      );
      expectInside(action, edges, "Set up AI");
      await expectHitTarget(setUp);
      // From the keyboard, Set up AI and the list each show the focus ring.
      const combobox = model.getByRole("combobox", { name: "Model" });
      for (const control of [setUp, combobox]) {
        await control.focus();
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Tab");
        await expect(control).toBeFocused();
        expect((await focusStop(page))?.ring).toBe(true);
      }
      // The list: one row per model under its connection, inside the window.
      await combobox.click();
      const list = page.getByRole("listbox", { name: "Model options" });
      await expect(list.getByRole("option")).toHaveCount(2);
      const listBox = await box(list);
      const opened = await box(model.locator(".choice-field"));
      expectAligned([listBox.x, opened.x], "list and control left edges");
      expect(
        listBox.y >= opened.bottom - 0.5 || listBox.bottom <= opened.y + 0.5,
        "the list does not cover the control",
      ).toBe(true);
      expect(listBox.x).toBeGreaterThanOrEqual(-0.5);
      expect(listBox.right).toBeLessThanOrEqual(size.width + 0.5);
      expect(listBox.bottom).toBeLessThanOrEqual(size.height + 0.5);
      const rows = await boxes(list.getByRole("option"));
      for (const row of rows)
        expect(row.height).toBeGreaterThanOrEqual(sizes.row - 0.5);
      expectAligned(
        [
          (await box(list.locator(".choice-group"))).x,
          ...rows.map((row) => row.x),
        ],
        "group and option edges",
      );
      expect(await clippedText(list, "")).toEqual([]);
      await list.getByRole("option", { name: /^qwen3:4b/ }).click();
      // The form draws the field again after the choice: measure that one.
      await expect(model.locator(".choice-value-text")).toHaveText("qwen3:4b");
      // One row: the icon, the model, where its data goes, then Calls tools
      // with a mouse; the field keeps its height.
      const chosen = await box(model.locator(".choice-field"));
      expectAligned([chosen.height, sizes.control], "one-row height");
      const parts = [
        model.locator(".choice-lead"),
        model.locator(".choice-value-text"),
        model.locator(".choice-value-detail"),
        ...(sizes.touch ? [] : [model.locator(".choice-value-tag")]),
      ];
      const placed = await Promise.all(parts.map((part) => box(part)));
      for (const [index, part] of placed.entries()) {
        expectInside(
          part,
          { left: chosen.x, right: chosen.right },
          `part ${index + 1}`,
        );
        if (index)
          expect(part.x).toBeGreaterThanOrEqual(placed[index - 1].right - 0.5);
      }
      expectAligned(
        [chosen.middle, ...placed.map((part) => part.middle)],
        "one row's centers",
      );
      await expect(model.locator(".param-model-notice")).toHaveCount(0);
      expect(await clippedText(details.dialog)).toEqual([]);
      const panel = details.dialog.locator(".sd-tabpanel:not([hidden])");
      expect(
        await panel.evaluate((e) => e.scrollWidth - e.clientWidth),
      ).toBeLessThanOrEqual(0);
      if (size.width !== 1440) return;
      // The row fits again as the window narrows and widens: Calls tools
      // gives way on a phone and comes back on a desktop.
      const field = model.locator(".choice-field");
      await expect(field).toHaveAttribute("data-value-fit", "one");
      await page.setViewportSize({ width: 393, height: size.height });
      await expect(field).toHaveAttribute("data-value-fit", "no-tag");
      await expect(model.locator(".choice-value-detail")).toBeVisible();
      await page.setViewportSize({ width: size.width, height: size.height });
      await expect(field).toHaveAttribute("data-value-fit", "one");
      await expect(model.locator(".choice-value-tag")).toBeVisible();
    });

    test("a name too long for its connection puts the connection on a second line, never cut", async ({
      page,
    }) => {
      const { details, model } = await withLongNames(page);
      const detail = model.locator(".choice-value-detail");
      await expect(detail).toHaveText(
        "on lab-server-eu-west-1-inference-pool · OpenAI compatible",
      );
      const field = await box(model.locator(".choice-field"));
      const text = await box(model.locator(".choice-value-text"));
      const below = await box(detail);
      // The connection took a line of its own. From 768 px with a mouse,
      // Calls tools then fits at the end of the model's line; below that or
      // with touch the list says it.
      const tag = model.locator(".choice-value-tag");
      if (size.width >= 768 && !(await density(page)).touch) {
        const shown = await box(tag);
        expectAligned([shown.middle, text.middle], "Calls tools on line 1");
        expect(shown.x).toBeGreaterThanOrEqual(text.right + 8 - 0.5);
        expectAligned(
          [shown.right, (await box(model.locator(".choice-value"))).right],
          "Calls tools at the row's end",
        );
      } else await expect(tag).toBeHidden();
      // The connection's line is 12/16 and the field 52 px; where a phone is
      // too narrow for the connection's whole name, the line wraps and the
      // field grows by a line rather than cut it.
      const lines = Math.round(below.height / 16);
      if (size.width >= 600) expect(lines).toBe(1);
      expectAligned([field.height, 52 + 16 * (lines - 1)], "two-line height");
      expect(below.y).toBeGreaterThanOrEqual(text.bottom - 0.5);
      expectAligned([below.x, text.x], "the two lines' left edges");
      expect(await detail.evaluate((e) => getComputedStyle(e).fontSize)).toBe(
        "12px",
      );
      expect(await clippedText(details.dialog)).toEqual([]);
      if (size.width !== 1440) return;
      // The field fits again when its width changes: at the phone widths the
      // connection is never cut, and at full width again it shares no line
      // with the model it doesn't fit beside.
      for (const width of [570, 393, 1440]) {
        await page.setViewportSize({ width, height: size.height });
        await expect
          .poll(() =>
            detail.evaluate(
              (e) =>
                e.getClientRects().length > 0 && e.scrollWidth <= e.clientWidth,
            ),
          )
          .toBe(true);
        await expect(model.locator(".choice-field")).toHaveAttribute(
          "data-value-fit",
          /^two/,
        );
        await expect(tag).toBeVisible({ visible: width >= 768 });
        expect(await clippedText(details.dialog), `${width} px`).toEqual([]);
      }
    });

    test("without an AI connection the note under the field leads to Set up AI", async ({
      page,
    }) => {
      const details = await openStepFixture(
        page,
        yamlFile("support-inbox.yaml", workflow),
        (p) => platform(p, { models: 0, endpoints: 0 }, []),
      );
      await details.open("summarize");
      await showParameters(page, details.dialog);
      const model = details.field("model");
      const note = model.locator(".param-model-notice");
      await expect(note).toHaveText(
        "No AI connection yet. Set up AI to add one.",
      );
      await expect(model.locator(".choice-value-placeholder")).toHaveText(
        "Choose a model",
      );
      const setUp = model.getByRole("button", { name: "Set up AI" });
      await expect(setUp).toBeEnabled();
      const text = await box(note);
      const select = await box(model.locator(".choice-field"));
      const edges = await contentEdges(
        details.dialog.locator(".sd-tabpanel:not([hidden])"),
      );
      // The note starts on the field's edge, under it, after its info icon.
      expect(text.y).toBeGreaterThanOrEqual(select.bottom - 0.5);
      expectAligned([text.x, select.x], "note edge");
      await expect(note.locator("weave-icon")).toHaveCount(1);
      expect((await box(setUp)).bottom).toBeLessThanOrEqual(select.y + 0.5);
      expectInside(text, edges, "note");
      expect(await clippedText(details.dialog)).toEqual([]);
    });

    test("offline, the field and Set up AI are off and the note says why", async ({
      page,
    }) => {
      const details = await openStepFixture(
        page,
        yamlFile("support-inbox.yaml", workflow),
      );
      await details.open("summarize");
      await showParameters(page, details.dialog);
      const model = details.field("model");
      await expect(
        model.getByRole("combobox", { name: "Model" }),
      ).toBeDisabled();
      await expect(
        model.getByRole("button", { name: "Set up AI" }),
      ).toBeDisabled();
      await expect(model.locator(".param-model-notice")).toHaveText(
        "Connect to a platform to choose a model.",
      );
      // The off field still says what it takes, after the model icon.
      await expect(model.locator(".choice-value-placeholder")).toHaveText(
        "Choose a model",
      );
      await expect(model.locator(".choice-lead")).toBeVisible();
    });

    test("a choice without a detail keeps its plain field", async ({
      page,
    }) => {
      const details = await openStepFixture(
        page,
        yamlFile("support-inbox.yaml", chosen),
        platform,
      );
      await details.open("summarize");
      await showParameters(page, details.dialog);
      await details.dialog.getByRole("button", { name: "Add option" }).click();
      await details.dialog
        .getByRole("menuitem", { name: /^Reasoning pattern/ })
        .click();
      const pattern = details.dialog.getByRole("combobox", {
        name: "Reasoning pattern",
      });
      await expect(pattern).toBeVisible();
      const field = pattern.locator(
        "xpath=ancestor::div[contains(@class,'choice-field')][1]",
      );
      // No icon, detail or tag: the box is its input and its toggle, as
      // before the Select could draw them, closed and open.
      const plain = () =>
        field.evaluate((element) => {
          const input = element.querySelector("input")!;
          const style = getComputedStyle(input);
          return {
            classes: [...element.classList],
            attributes: element
              .getAttributeNames()
              .filter((name) => !name.startsWith("_ng")),
            children: [...element.children].map((child) => child.localName),
            input: {
              position: style.position,
              color: style.color,
              padding: style.padding,
              describedBy: input.getAttribute("aria-describedby"),
            },
          };
        });
      const closed = await plain();
      expect(closed).toMatchObject({
        classes: ["choice-field"],
        attributes: ["class"],
        children: ["input", "button"],
        input: { position: "static" },
      });
      expect(closed.input.color).not.toBe("rgba(0, 0, 0, 0)");
      // It describes itself only with what its field gives it.
      expect(closed.input.describedBy ?? "").not.toMatch(/-detail\b/);
      expect(await pattern.inputValue()).not.toBe("");
      expectAligned(
        [(await box(field)).height, (await density(page)).control],
        "plain field height",
      );
      await pattern.click();
      await expect(
        page.getByRole("listbox", { name: "Reasoning pattern options" }),
      ).toBeVisible();
      expect(await plain()).toEqual(closed);
    });
  });

/** An AI task with its model chosen, a prompt and a context: ready to execute. */
const chosen = `apiVersion: weave/v1alpha1
kind: Workflow
metadata: {name: support-inbox, version: 1.0.0}
spec:
  inputSchema: {type: object, properties: {text: {type: string}}}
  outputSchema: {}
  connections:
    ai: {connector: weave-agentic-provider@1.0.0, required: true}
  llmProfiles:
    summarize:
      provider: openai-chat
      model: "qwen3:4b"
      options: {max_tokens: 1024}
      outputSchema: {type: string, maxLength: 20000}
  steps:
    - id: summarize
      kind: llm
      uses: weave-agentic-generate@1.0.0
      profile: summarize
      connection: ai
      prompt: {literal: "Summarize the ticket in two sentences."}
      context: {literal: {ticket: "T-1"}}
  output: {ref: /steps/summarize/output/result}
`;
const cloud = {
  ...ollama,
  connection_id: "77777777-7777-4777-8777-777777777777",
  revision_id: "88888888-8888-4888-8888-888888888888",
  name: "openai-prod",
  label: "OpenAI · openai-prod",
  endpoint_origin: "https://api.openai.com",
};
const usage = "1 request · 812 in · 64 out tokens";
const replayed = "No model call · replayed the saved answer";
const sampleAnswer = "Sample answer from summarize.";
const keptTitle = "Kept as test data. Execute step replays this answer.";
const answer = {
  result: "The customer can't sign in. Support reset the password.",
  usage: { requests: 1, inputTokens: 812, outputTokens: 64 },
  provider: "openai-chat",
  model: "qwen3:4b",
};
/** The Output pane's button that keeps the answer shown as test data. */
const keep = (pane: Locator) =>
  pane.getByRole("button", { name: "Keep as test data" });

/** Two AI tasks that share summarize's AI settings. */
const shared = chosen.replace(
  "  output: {ref: /steps/summarize/output/result}",
  `    - id: classify
      kind: llm
      uses: weave-agentic-generate@1.0.0
      profile: summarize
      connection: ai
      prompt: {literal: "Name the ticket's topic in one word."}
      context: {literal: {}}
  output: {ref: /steps/summarize/output/result}`,
);
const HINT =
  "Models are grouped by AI connection. The connection becomes the slot the step uses.";
/** The line under a field: its message, hint or reason. */
const lineOf = (field: Locator) =>
  field.locator(":scope > .param > .param-line");

/** The Model field's row where a window size or a system setting changes how it draws. */
test.describe("the Model field's row", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("in forced colors the chosen model is drawn once", async ({ page }) => {
    await page.emulateMedia({ forcedColors: "active" });
    const details = await openStepFixture(
      page,
      yamlFile("support-inbox.yaml", chosen),
      platform,
    );
    await details.open("summarize");
    await showParameters(page, details.dialog);
    const model = details.field("model");
    await expect(model.locator(".choice-value-text")).toHaveText("qwen3:4b");
    // The row draws the model; the input under it keeps the value for
    // assistive technology and stays unseen, though forced colors repaint text.
    const combobox = model.getByRole("combobox", { name: "Model" });
    await expect(combobox).toHaveValue("qwen3:4b");
    expect(await combobox.evaluate((e) => getComputedStyle(e).color)).toBe(
      "rgba(0, 0, 0, 0)",
    );
  });

  test("at 768 px the connection's line breaks only between the connection and its provider", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    const { details, model } = await withLongNames(page);
    const detail = model.locator(".choice-value-detail");
    await expect(detail).toHaveText(
      "on lab-server-eu-west-1-inference-pool · OpenAI compatible",
    );
    /** How many lines `part` of the connection's line takes. */
    const linesOf = (part: string) =>
      detail.evaluate((element, part) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        const nodes: Text[] = [];
        for (let node = walker.nextNode(); node; node = walker.nextNode())
          nodes.push(node as Text);
        // Where the part starts and ends among the text nodes, in order.
        const all = nodes.map((node) => node.data).join("");
        const start = all.replace(/\u00a0/g, " ").indexOf(part);
        const at = (offset: number) => {
          for (const node of nodes) {
            if (offset <= node.data.length) return { node, offset };
            offset -= node.data.length;
          }
          throw Error(`"${part}" isn't in "${all}"`);
        };
        if (start < 0) throw Error(`"${part}" isn't in "${all}"`);
        const range = document.createRange();
        const from = at(start);
        const to = at(start + part.length);
        range.setStart(from.node, from.offset);
        range.setEnd(to.node, to.offset);
        const tops = [...range.getClientRects()]
          .filter((rect) => rect.width > 0)
          .map((rect) => Math.round(rect.top));
        return new Set(tops).size;
      }, part);
    // The provider and "on" with its connection each keep a line; the field
    // grows by the line the provider takes.
    expect(await linesOf("OpenAI compatible")).toBe(1);
    expect(await linesOf("on lab-server-eu-west-1-inference-pool")).toBe(1);
    const lines = Math.round((await box(detail)).height / 16);
    expectAligned(
      [
        (await box(model.locator(".choice-field"))).height,
        52 + 16 * (lines - 1),
      ],
      "field height",
    );
    expect(await clippedText(details.dialog)).toEqual([]);
  });

  test("a screen reader hears where the data goes once, as the field's description", async ({
    page,
  }) => {
    const details = await openStepFixture(
      page,
      yamlFile("support-inbox.yaml", chosen),
      platform,
    );
    await details.open("summarize");
    await showParameters(page, details.dialog);
    const model = details.field("model");
    await expect(
      model.getByRole("combobox", { name: "Model" }),
    ).toHaveAccessibleDescription(/^on ollama-local · Ollama, Calls tools/);
    // Not a second time as text after the field.
    expect(await model.locator(".choice-field").ariaSnapshot()).not.toContain(
      "ollama-local",
    );
  });

  test("the whole value shows on hover only when the model's name is cut", async ({
    page,
  }) => {
    const details = await openStepFixture(
      page,
      yamlFile("support-inbox.yaml", chosen),
      platform,
    );
    await details.open("summarize");
    await showParameters(page, details.dialog);
    const field = details.field("model").locator(".choice-field");
    await expect(field).toHaveAttribute("data-value-fit", "one");
    await expect(field).not.toHaveAttribute("title");
  });

  test("a note under the field takes the hint's place, for the eye and for a screen reader", async ({
    page,
  }) => {
    // Errors of the page's code, such as a value changed while it was drawn;
    // requests this mock platform doesn't answer are not the field's.
    const errors: string[] = [];
    page.on("console", (message) => {
      if (
        message.type() === "error" &&
        !message.text().startsWith("Failed to load resource")
      )
        errors.push(message.text());
    });
    const details = await openStepFixture(
      page,
      yamlFile("support-inbox.yaml", shared),
      platform,
    );
    await details.open("summarize");
    await showParameters(page, details.dialog);
    const model = details.field("model");
    const note = model.locator(".param-model-notice");
    await expect(note).toHaveText(
      "Shared with 1 other AI step. A new model changes theirs too.",
    );
    await expect(lineOf(model)).toBeHidden();
    const combobox = model.getByRole("combobox", { name: "Model" });
    const described = (await combobox.getAttribute("aria-describedby")) ?? "";
    expect(described.split(" ")).toContain(await note.getAttribute("id"));
    await expect(combobox).toHaveAccessibleDescription(
      /Shared with 1 other AI step\. A new model changes theirs too\./,
    );
    await expect(combobox).not.toHaveAccessibleDescription(
      /grouped by AI connection/,
    );
    expect(errors).toEqual([]);
  });

  test("without a note the hint shows under the field and describes it", async ({
    page,
  }) => {
    const details = await openStepFixture(
      page,
      yamlFile("support-inbox.yaml", chosen),
      platform,
    );
    await details.open("summarize");
    await showParameters(page, details.dialog);
    const model = details.field("model");
    await expect(model.locator(".param-model-notice")).toHaveCount(0);
    await expect(lineOf(model)).toHaveText(HINT);
    await expect(
      model.getByRole("combobox", { name: "Model" }),
    ).toHaveAccessibleDescription(new RegExp(HINT.replace(/\./g, "\\.")));
  });

  for (const [state, note, connect] of [
    [
      "without an AI connection",
      "No AI connection yet. Set up AI to add one.",
      (p: Page) => platform(p, { models: 0, endpoints: 0 }, []),
    ],
    ["offline", "Connect to a platform to choose a model.", undefined],
  ] as const)
    test(`${state}, the note says why the list is empty and the field asks for nothing, while the step's issues still list it`, async ({
      page,
    }) => {
      const details = await openStepFixture(
        page,
        yamlFile("support-inbox.yaml", workflow),
        connect,
      );
      await details.open("summarize");
      await showParameters(page, details.dialog);
      const model = details.field("model");
      await expect(model.locator(".param-model-notice")).toHaveText(note);
      // No red "Choose one." under a list with nothing to choose.
      await expect(lineOf(model)).toBeHidden();
      await expect(model.locator(":scope > .param")).not.toHaveClass(
        /has-error/,
      );
      await expect(
        model.getByRole("combobox", { name: "Model" }),
      ).not.toHaveAttribute("aria-invalid");
      // The step's issues still count and name it.
      const issues = details.dialog.getByRole("button", {
        name: /^\d+ issues?$/,
      });
      await issues.click();
      await expect(
        page
          .getByRole("menu")
          .getByRole("menuitem")
          .filter({ hasText: "Model" }),
      ).toContainText("Choose one.");
    });

  test("a model's name too long for the field shows whole on hover", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 393, height: 852 });
    const name =
      "llama-3.3-70b-instruct-q4-k-m-imatrix-eu-west-1-preview-build";
    const { model } = await withLongNames(page, name);
    const text = model.locator(".choice-value-text");
    await expect(text).toHaveText(name);
    expect(await text.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(
      true,
    );
    // The tag follows the connection after a comma, as a screen reader hears it.
    await expect(model.locator(".choice-field")).toHaveAttribute(
      "title",
      `${name} on lab-server-eu-west-1-inference-pool · OpenAI compatible, Calls tools`,
    );
  });
});

/** Studio connected to Production with one AI connection, the step's model chosen there. */
async function inProduction(
  page: Page,
  connection: typeof ollama,
  output: typeof answer = answer,
  /** False: the model is chosen elsewhere, so this computer has no binding for its slot. */
  choose = true,
) {
  const opened = await openConnected(
    page,
    { bindable: { [PRODUCTION]: [connection] } },
    yamlFile("support-inbox.yaml", chosen),
  );
  await page.route("**/environments/*/ai/models?*", (r) =>
    r.fulfill({
      json: {
        approval: "served",
        discovery: "ok",
        discovered_at: "2026-11-19T10:00:00Z",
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
  const steps = await routeStepTests(page, {
    starts: [
      { status: 202, json: { ...accepted, side_effect: "non_idempotent" } },
    ],
    views: [
      view({ side_effect: "non_idempotent" }),
      succeeded(output, { side_effect: "non_idempotent" }),
    ],
  });
  const { details } = opened;
  await details.open("summarize");
  if (!choose) return { details, steps };
  await showParameters(page, details.dialog);
  const model = details.field("model");
  await model.getByRole("combobox", { name: "Model" }).click();
  await page
    .getByRole("listbox", { name: "Model options" })
    .getByRole("option", { name: /^qwen3:4b/ })
    .click();
  return { details, steps };
}

for (const size of sizes)
  test.describe(`AI task executed at ${size.tag}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("Generate sample saves an answer that Execute step replays without a model", async ({
      page,
    }) => {
      const details = await openStepFixture(
        page,
        yamlFile("support-inbox.yaml", chosen),
        async (p) => {
          await platform(p);
          await withLanguageFeatures(p);
        },
      );
      const calls = await localAuthoring(page);
      await details.open("summarize");
      const pane = await showOutput(details);
      await pane.getByRole("button", { name: "Generate sample" }).click();
      // Said aloud as an answer kept, not a pinned output.
      await expect(
        details.dialog.locator('p.sr-only[aria-live="polite"]').first(),
      ).toHaveText("Kept a sample answer as test data for summarize.");
      // The sample shows at once as what Execute step returns: no model call.
      await expect(pane.locator(".pane-usage")).toHaveText(replayed);
      await expect(pane.locator(".pane-answer-text")).toHaveText(sampleAnswer);
      await expect(pane.locator(".pinned-banner")).toHaveCount(0);
      // It is the answer kept as test data.
      await expect(keep(pane)).toHaveAttribute("aria-pressed", "true");
      await expect(keep(pane)).toHaveAttribute("title", keptTitle);
      const answered = page.waitForResponse("**/studio/local/debug/execute");
      const run = executeButton(details.dialog);
      if (!(await run.isVisible())) await showParameters(page, details.dialog);
      await run.click();
      expect((await answered).status()).toBe(200);
      const sentTurns = executions(calls).at(-1)!.body as {
        scripts: { aiTurns: Record<string, unknown> };
      };
      expect(sentTurns.scripts.aiTurns).toEqual({
        summarize: { turns: [{ final: sampleAnswer }], source: "simulated" },
      });
      const shown = await showOutput(details);
      await expect(shown.locator(".pane-source-tag")).toHaveText("Simulated");
      await expect(shown.locator(".pane-usage")).toHaveText(replayed);
      await expect(shown.locator(".pane-answer-text")).toHaveText(sampleAnswer);
    });

    test("Execute in Production calls a local model at once and keeps its answer as test data", async ({
      page,
    }) => {
      const { details, steps } = await inProduction(page, ollama);
      await (await executeIn(details, "Production")).click();
      await sent(steps, 1);
      expect(steps.posts[0].postDataJSON()).toMatchObject({
        kind: "llm",
        step_id: "summarize",
        uses: "weave-agentic-generate@1.0.0",
        profile: "summarize",
        input: {
          prompt: "Summarize the ticket in two sentences.",
          context: { ticket: "T-1" },
        },
        connections: { ai: ollama.revision_id },
        timeout_seconds: 120,
        acknowledged_side_effect: "non_idempotent",
      });
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      const pane = await showOutput(details);
      await expect(pane).toContainText(
        `From Production · run ${RUN_ID.slice(0, 8)}`,
      );
      await expect(pane.locator(".pane-usage")).toHaveText(usage);
      // The answer reads in full, wrapped, above its fields.
      await expect(pane.locator(".pane-answer-text")).toHaveText(answer.result);
      await expect(pane.getByRole("button", { name: "Show all" })).toHaveCount(
        0,
      );
      // The usage takes a row of its own: the run's source keeps its words,
      // and the keep, Edit output and More output actions buttons end the
      // source's row inside the pane. The count may take the line under it.
      const source = pane.locator(".pane-real-text");
      expect(
        await source.evaluate((e) => e.scrollWidth - e.clientWidth),
      ).toBeLessThanOrEqual(1);
      const edges = await box(pane);
      const tag = await box(pane.locator(".pane-real-tag"));
      for (const name of [
        "Keep as test data",
        "Edit output",
        "More output actions",
      ]) {
        const control = await box(pane.getByRole("button", { name }));
        expect(control.right, name).toBeLessThanOrEqual(edges.right + 0.5);
        expect(
          Math.abs(control.y + control.height / 2 - (tag.y + tag.height / 2)),
          name,
        ).toBeLessThan(1);
      }
      const count = await box(pane.locator(".pane-count"));
      expect(count.right).toBeLessThanOrEqual(edges.right + 0.5);
      // Keeping the real answer makes it the turn Execute step replays, and
      // the button says so for as long as it holds.
      await expect(keep(pane)).toHaveAttribute("aria-pressed", "false");
      await keep(pane).click();
      await expect(
        page.getByText(
          "Kept this answer as test data for summarize. Execute step replays it.",
        ),
      ).toBeVisible();
      await expect(keep(pane)).toHaveAttribute("aria-pressed", "true");
      await expect(keep(pane)).toHaveAttribute("title", keptTitle);
      // Execute step now replays it, with the run it came from.
      const calls = await localAuthoring(page);
      const run = executeButton(details.dialog);
      if (!(await run.isVisible())) await showParameters(page, details.dialog);
      await run.click();
      await expect.poll(() => executions(calls).length).toBe(1);
      const kept = executions(calls)[0].body as {
        scripts: { aiTurns: Record<string, unknown> };
      };
      expect(kept.scripts.aiTurns).toEqual({
        summarize: {
          turns: [{ final: answer.result }],
          source: "test-call",
          runId: RUN_ID,
          runEnvironmentId: PRODUCTION,
        },
      });
      // A second click removes it, with Undo.
      const after = await showOutput(details);
      await expect(keep(after)).toHaveAttribute("aria-pressed", "true");
      await keep(after).click();
      const removed = page
        .locator(".toast")
        .filter({ hasText: "Removed the kept answer for summarize." });
      await expect(removed).toBeVisible();
      await expect(removed.getByRole("button", { name: "Undo" })).toBeVisible();
      await expect(keep(after)).toHaveAttribute("aria-pressed", "false");
    });

    test("without the AI connection chosen here, Fix opens the Model field", async ({
      page,
    }) => {
      const { details, steps } = await inProduction(
        page,
        ollama,
        answer,
        false,
      );
      await (await executeIn(details, "Production")).click();
      const pane = await showOutput(details);
      await expect(pane).toContainText(
        "Choose a connection for slot ai to execute summarize in Production.",
      );
      expect(steps.posts).toHaveLength(0);
      await pane.getByRole("button", { name: "Fix" }).click();
      await expect(
        page.getByRole("listbox", { name: "Model options" }),
      ).toBeVisible();
    });

    test("a long answer shows eight lines, then all of it on Show all", async ({
      page,
    }) => {
      const long = Array.from(
        { length: 30 },
        (_, n) => `Line ${n + 1} of the answer.`,
      ).join("\n");
      const { details } = await inProduction(page, ollama, {
        ...answer,
        result: long,
      });
      await (await executeIn(details, "Production")).click();
      const pane = await showOutput(details);
      const text = pane.locator(".pane-answer-text");
      await expect(text).toContainText("Line 1 of the answer.");
      const lines = async () =>
        text.evaluate((e) =>
          Math.round(
            e.clientHeight / parseFloat(getComputedStyle(e).lineHeight),
          ),
        );
      expect(await lines()).toBe(8);
      const all = pane.getByRole("button", { name: "Show all" });
      await expect(all).toHaveAttribute("aria-expanded", "false");
      await all.click();
      await expect(
        pane.getByRole("button", { name: "Show less" }),
      ).toHaveAttribute("aria-expanded", "true");
      expect(await lines()).toBeGreaterThanOrEqual(30);
    });

    test("a connection that may bill asks first, naming the model and the cost", async ({
      page,
    }) => {
      const { details, steps } = await inProduction(page, cloud);
      await (await executeIn(details, "Production")).click();
      const question = page.getByRole("alertdialog", {
        name: "Execute summarize in Production?",
      });
      await expect(question).toContainText(
        "This calls qwen3:4b on OpenAI (openai-prod) and may incur cost.",
      );
      await expect(question).not.toContainText("changes data");
      expect(steps.posts).toHaveLength(0);
      await question.getByRole("button", { name: "Run it" }).click();
      await sent(steps, 1);
      expect(steps.posts[0].postDataJSON()).toMatchObject({
        connections: { ai: cloud.revision_id },
        acknowledged_side_effect: "non_idempotent",
      });
      const pane = await showOutput(details);
      await expect(pane.locator(".pane-usage")).toHaveText(usage);
    });
  });

test.describe("the cost question on a phone", () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test("keeps the connection's name on one line", async ({ page }) => {
    const { details } = await inProduction(page, cloud);
    await (await executeIn(details, "Production")).click();
    const question = page.getByRole("alertdialog", {
      name: "Execute summarize in Production?",
    });
    await expect(question).toContainText(
      "This calls qwen3:4b on OpenAI (openai-prod) and may incur cost.",
    );
    // "(openai-prod)" is one line box: it never breaks at its hyphen.
    const name = question.getByText("(openai-prod)", { exact: true });
    expect(await name.evaluate((e) => e.getClientRects().length)).toBe(1);
  });
});
