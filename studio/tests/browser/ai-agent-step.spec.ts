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
// An AI agent from Add a step to its settings, with the platform mocked:
// the entry and its reason on a platform without agents, a new agent that
// asks for its model, the words its chips show for each slot, and the three
// kinds of memory with what each says about who can read it.
import { expect, test, type Page } from "@playwright/test";
import { stringify } from "yaml";
import { AddStepPanel } from "./add-step-po";
import { openStoredWorkflow, useNewEditor } from "./canvas-po";
import { applySource } from "./owned-actions";
import { StepDetailsPage, withLanguageFeatures } from "./step-details-po";
import {
  allCapabilities,
  connected,
  newWorkflow,
  type ConnectedOptions,
} from "./support";

const AGENT_FEATURES = ["ai.agent", "ai.memory", "text.concat"];
const LIMITS = {
  maxIterations: 6,
  maxToolCalls: 12,
  parallelToolCalls: 4,
  maxTotalTokens: 60000,
  timeoutSeconds: 900,
  onToolError: "return_to_model",
};
const tool = (name: string) => ({
  name,
  description: "Reads a record.",
  action: "records.get@1.0.0",
  connection: "records",
});
/** An Ask a person tool: Studio has nothing to read for it, so it has no problem offline. */
const person = (name: string) => ({
  name,
  description: "Asks a lead.",
  human: {
    questionSchema: {
      type: "object",
      properties: { question: { type: "string" } },
    },
    formSchema: { type: "object", properties: {} },
    assignment: "leads",
  },
});
const agent = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind: "agent",
  uses: "weave-agentic-turn@1.0.0",
  profile: id,
  connection: "ai",
  instructions: { literal: "Answer from the tools." },
  prompt: { ref: "/input/message" },
  tools: [],
  memory: { scope: "step", window: 24, contextTokens: 8192 },
  limits: LIMITS,
  ...extra,
});
const workflow = (
  name: string,
  steps: unknown[],
  more: Record<string, unknown> = {},
) =>
  stringify(
    {
      apiVersion: "weave/v1alpha1",
      kind: "Workflow",
      metadata: { name, version: "1.0.0" },
      spec: {
        inputSchema: {
          type: "object",
          properties: {
            message: { type: "string" },
            sender_id: { type: "string" },
          },
        },
        outputSchema: {},
        connections: {
          ai: { connector: "weave-agentic-provider@1.0.0", required: true },
          records: { connector: "weave-http@2.0.0", required: true },
        },
        steps,
        output: { literal: null },
        ...more,
      },
      // Two agents share LIMITS: anchors and aliases would make Studio refuse the source.
    },
    { aliasDuplicateObjects: false },
  );
const PREPARE = { id: "prepare", kind: "transform", value: { literal: 1 } };
const chip = (page: Page, step: string, slot: string) =>
  page.locator(
    `.sub-node-chip[data-chip-step="${step}"][data-chip-slot="${slot}"]`,
  );

test.describe("an AI agent from Add a step", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("AI lists AI agent first with its line, and Enter adds an agent open on its Model", async ({
    page,
  }) => {
    await withLanguageFeatures(page, AGENT_FEATURES);
    const canvas = await openStoredWorkflow(page, {
      id: "agent-add",
      source: workflow("agent-add", [PREPARE]),
    });
    await canvas.tileBody("prepare").focus();
    await page.keyboard.press("n");
    const panel = new AddStepPanel(page);
    await expect.poll(() => panel.activeLabel()).toBe("AI");
    await page.keyboard.press("ArrowRight");
    const entry = panel.list.getByRole("option").first();
    await expect(entry.locator(".entry-label")).toHaveText("AI agent");
    await expect(entry).toContainText("Reasons with a model, tools and memory");
    await expect(entry).not.toHaveAttribute("aria-disabled", "true");
    await expect.poll(() => panel.activeLabel()).toBe("AI agent");
    await page.keyboard.press("Enter");

    const details = new StepDetailsPage(page);
    await expect(details.dialogFor("assistant-1")).toBeVisible();
    // It opens on Model, the one thing a new agent still needs.
    await expect(details.field("model")).toBeInViewport();
    await expect(details.field("model")).toContainText("Model");
    await expect(details.field("tools")).toContainText(
      "No tools. The agent answers from its instructions and prompt.",
    );
    await details.close();
    await expect(canvas.tile("assistant-1")).toContainText("Choose a model");
    await expect(chip(page, "assistant-1", "model")).toHaveAccessibleName(
      "Model, required, not set",
    );
    await expect(chip(page, "assistant-1", "model")).toContainText("Not set");
    await expect(chip(page, "assistant-1", "memory")).toContainText(
      "This step",
    );
    await expect(chip(page, "assistant-1", "tools")).toContainText("None");
    expect(await canvas.rootSteps()).toEqual(["prepare", "assistant-1"]);
  });

  test("on a platform without AI agents the entry stays, off, and says what it needs", async ({
    page,
  }) => {
    await withLanguageFeatures(page, ["text.concat"]);
    const canvas = await openStoredWorkflow(page, {
      id: "agent-add-off",
      source: workflow("agent-add-off", [PREPARE]),
    });
    await canvas.tileBody("prepare").focus();
    await page.keyboard.press("n");
    const panel = new AddStepPanel(page);
    await expect.poll(() => panel.activeLabel()).toBe("AI");
    await page.keyboard.press("ArrowRight");
    const entry = panel.option("AI agent");
    await expect(entry).toHaveAttribute("aria-disabled", "true");
    await expect(entry).toContainText(
      "Needs a platform with AI agents (ai.agent)",
    );
    await expect.poll(() => panel.activeLabel()).toBe("AI agent");
    await page.keyboard.press("Enter");
    // Nothing is added: the panel stays open on the entry.
    await expect(panel.root).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel.root).toHaveCount(0);
    expect(await canvas.rootSteps()).toEqual(["prepare"]);
  });
});

/** The first agent's model and its three output fields. */
const PROFILES = {
  llmProfiles: {
    triage: {
      provider: "openai-chat",
      model: "qwen3:4b",
      options: { max_tokens: 1024 },
      outputSchema: {
        type: "object",
        properties: {
          orderId: { type: "string" },
          status: { type: "string" },
          note: { type: "string" },
        },
      },
    },
  },
};

test.describe("an AI agent's chips", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("say what each slot holds, and their names say it to a screen reader", async ({
    page,
  }) => {
    await withLanguageFeatures(page, AGENT_FEATURES);
    const canvas = await openStoredWorkflow(page, {
      id: "agent-chip-values",
      source: workflow(
        "agent-chip-values",
        [
          agent("triage", {
            tools: ["one", "two", "three", "four"].map(person),
            memory: {
              scope: "conversation",
              key: { ref: "/input/sender_id" },
              window: 24,
              contextTokens: 8192,
            },
          }),
          agent("intake", {
            tools: [person("ask_lead")],
            memory: { scope: "run", key: "request", window: 24 },
          }),
          // Offline, Studio can't read an action: the tool has a problem.
          agent("lookup", { tools: [tool("look_up")] }),
        ],
        PROFILES,
      ),
    });
    // Three agents fit below 60%, where chips hide: their words show from 85%.
    await canvas.tileBody("triage").focus();
    await page.keyboard.press("0");
    await expect(chip(page, "triage", "model")).toBeVisible();
    const values = {
      triage: {
        model: "qwen3:4b",
        memory: "Across runs",
        tools: "4 tools",
        output: "3 fields",
      },
      intake: {
        model: "Not set",
        memory: "Run: request",
        tools: "1 tool",
        output: "Text",
      },
      lookup: {
        model: "Not set",
        memory: "This step",
        tools: "1 problem",
        output: "Text",
      },
    };
    for (const [step, slots] of Object.entries(values))
      for (const [slot, value] of Object.entries(slots)) {
        await expect(
          chip(page, step, slot).locator(".chip-value"),
          `${step} ${slot}`,
        ).toHaveText(value);
        const label = slot[0]!.toUpperCase() + slot.slice(1);
        await expect(chip(page, step, slot)).toHaveAccessibleName(
          slot === "model"
            ? `Model, required, ${value === "Not set" ? "not set" : value}`
            : `${label}, ${value}`,
        );
        // The tooltip is the slot and its whole value; a problem's is its sentence.
        if (value === "1 problem")
          await expect(chip(page, step, slot)).toHaveAttribute(
            "title",
            /^(?!Tools: ).+\.$/,
          );
        else if (value !== "Not set")
          await expect(chip(page, step, slot)).toHaveAttribute(
            "title",
            `${label}: ${value}`,
          );
      }
  });
});

test.describe("an AI agent's memory", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  async function openMemory(
    page: Page,
    id: string,
    memory: Record<string, unknown>,
    features = AGENT_FEATURES,
  ) {
    await withLanguageFeatures(page, features);
    await openStoredWorkflow(page, {
      id,
      source: workflow(id, [
        PREPARE,
        agent("assistant", { memory: { window: 24, ...memory } }),
      ]),
    });
    await chip(page, "assistant", "memory").click();
    const details = new StepDetailsPage(page);
    await expect(details.dialogFor("assistant")).toBeVisible();
    return details;
  }
  const option = (details: StepDetailsPage, name: string) =>
    details.field("memory.scope").getByRole("radio", { name });

  test("offers three kinds, each saying what the agent keeps", async ({
    page,
  }) => {
    const details = await openMemory(page, "agent-memory-kinds", {
      scope: "step",
    });
    const scope = details.field("memory.scope");
    // Each card's line is part of its name, so a screen reader hears it too.
    for (const line of [
      "This step only The agent forgets when the step ends.",
      "Share within this run Agents of this run that use the same name share their messages.",
      "Remember across runs The agent reads what earlier runs with the same key said.",
    ])
      await expect(scope.getByRole("radio", { name: line })).toHaveCount(1);
    await expect(option(details, "This step only")).toBeChecked();
  });

  test("across runs, an empty key asks for one, and the note says who can read the conversation", async ({
    page,
  }) => {
    const details = await openMemory(page, "agent-memory-empty", {
      scope: "conversation",
      key: null,
    });
    await expect(details.field("memory.key")).toContainText(
      "Choose what identifies the conversation, such as a sender's ID.",
    );
    await expect(details.field("memory.note")).toContainText(
      "Weave keeps the prompt and the final answer for this key in this environment until they expire. People who can read runs can read them. The conversation has no owner: anyone who can start this workflow with a key gets its memory. Take the key from an identity the trigger verified.",
    );
    await expect(chip(page, "assistant", "memory")).toContainText(
      "Across runs",
    );
  });

  test("a key read from the run's input warns that whoever sends it chooses the conversation", async ({
    page,
  }) => {
    const details = await openMemory(page, "agent-memory-input", {
      scope: "conversation",
      key: { ref: "/input/sender_id" },
    });
    await expect(details.field("memory.key")).toContainText(
      "Whoever sends this field chooses whose conversation the agent reads and adds to. Use it only when the trigger verifies the sender, such as a signed webhook, and that sender checked this value.",
    );
  });

  test("a fixed key opens unchanged and says every run shares one conversation", async ({
    page,
  }) => {
    const details = await openMemory(page, "agent-memory-fixed", {
      scope: "conversation",
      key: { literal: "everyone" },
    });
    await expect(details.field("memory.key")).toContainText(
      "This key is fixed text, so every run shares one conversation. Choose a field instead.",
    );
  });

  test("on a platform that can't remember conversations, Remember across runs is off and says why", async ({
    page,
  }) => {
    const details = await openMemory(
      page,
      "agent-memory-off",
      { scope: "step" },
      ["ai.agent", "text.concat"],
    );
    // The reason takes the place of the card's line, in its name too.
    const across = option(
      details,
      "Remember across runs This environment's platform can't remember conversations.",
    );
    await expect(across).toBeDisabled();
    await expect(option(details, "This step only")).toBeChecked();
  });
});

test.describe("an AI agent's tool panel", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  /** A connected agent with no tools, its panel open from Add a tool. */
  async function openPanel(page: Page, options: ConnectedOptions = {}) {
    await useNewEditor(page);
    await withLanguageFeatures(page, AGENT_FEATURES);
    await connected(page, options);
    await newWorkflow(page);
    await applySource(page, workflow("agent-tool-panel", [agent("assistant")]));
    const details = new StepDetailsPage(page);
    await details.open("assistant");
    const add = details
      .field("tools")
      .getByRole("button", { name: "Add a tool", exact: true });
    await add.focus();
    await page.keyboard.press("Enter");
    const panel = new AddStepPanel(page);
    await expect(panel.root).toBeVisible();
    await expect(panel.list.getByRole("option").first()).toBeVisible();
    return { details, panel };
  }

  test("lists published actions with what each does to data, and Ask a person", async ({
    page,
  }) => {
    const { panel } = await openPanel(page);
    await expect(panel.option("sql.lookup").first()).toContainText(
      "Reads data",
    );
    await expect(panel.option("crm.lookup").first()).toContainText(
      "Changes data",
    );
    await expect(panel.option("Ask a person")).toContainText(
      "The agent asks and a person answers in My tasks",
    );
    // What each entry does to data is said in words, never by color alone.
    await expect(panel.option("Ask a person")).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  test("opens over step details with focus in its search", async ({ page }) => {
    // Known bug B-ih6sziwqp8b9: the panel opens behind step details and leaves
    // focus on Add a tool. This check turns red once it is fixed, so the
    // marker comes off with the fix.
    test.fail();
    const { panel } = await openPanel(page);
    const box = (await panel.search.boundingBox())!;
    const onTop = await page.evaluate(
      ({ x, y }) =>
        !!document.elementFromPoint(x, y)?.closest(".add-step-panel"),
      { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    );
    expect(onTop, "a press on the search lands on the panel").toBe(true);
    await expect(panel.search).toBeFocused({ timeout: 2000 });
  });

  test("when the platform didn't answer, Try again reads the actions and they show", async ({
    page,
  }) => {
    // Every read fails until the platform answers again.
    const { panel } = await openPanel(page, { catalogStatus: 503 });
    await expect(panel.root).toContainText(
      "Couldn't read this project's actions and workflows. The platform didn't answer.",
    );
    await expect(panel.option("sql.lookup")).toHaveCount(0);
    const again = panel.list.getByRole("option", { name: /^Try again/ });
    await expect(again).toContainText("Read actions and workflows again");
    // Ask a person needs no catalog, so it stays.
    await expect(panel.option("Ask a person")).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await page.route("**/projects/*/actions?*", (route) =>
      route.fulfill({
        json: {
          items: [{ id: "a1", name: "sql.lookup", version: "1.0.0" }],
          next_cursor: null,
        },
      }),
    );
    // Try again is the first entry and the active one: Enter in the search
    // chooses it.
    await expect(again).toHaveAttribute("aria-selected", "true");
    await panel.search.focus();
    await page.keyboard.press("Enter");
    await expect(panel.option("sql.lookup").first()).toContainText(
      "Reads data",
    );
    await expect(
      panel.root.getByText("Couldn't read this project's actions"),
    ).toHaveCount(0);
  });

  test("an account that can't read the catalog is told so, with Ask a person and no Try again", async ({
    page,
  }) => {
    const { panel } = await openPanel(page, {
      capabilities: allCapabilities.filter((name) => name !== "catalog.read"),
    });
    await expect(panel.root).toContainText(
      "Your account can't read this project's actions and workflows. Ask a person works without them.",
    );
    await expect(
      panel.list.getByRole("option", { name: /^Try again/ }),
    ).toHaveCount(0);
    // Ask a person stays in the list in every state.
    await expect(panel.option("Ask a person")).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await expect(panel.option("sql.lookup")).toHaveCount(0);
  });
});
