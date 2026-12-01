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
// Weave AI proposes an AI agent: the platform held it to the draft's
// safeguards and said so in its answer, which the conversation and the
// proposal's review both show; validated by the repository's own check, an
// agent without a model is applied as the editor adds one, and its card
// asks for the model.
import { expect, test } from "@playwright/test";
import { stringify } from "yaml";
import { useNewEditor } from "./canvas-po";
import { hasPython, routeValidate } from "./local-authoring";
import { allCapabilities, connected, newWorkflow, sourceText } from "./support";

test.skip(
  !hasPython,
  "Validation runs on the Studio host's Python, not found here.",
);
test.use({ viewport: { width: 1440, height: 900 } });

const KEPT =
  "Kept the draft's limits.maxToolCalls of agent assistant: only the editor can loosen a safeguard.";
const ANSWER = `Here is an agent that answers from the tools.\n\n${KEPT}`;
/** An agent the platform held to the draft's limit of 4 tool calls; it names no model. */
const PROPOSAL = JSON.stringify(
  {
    apiVersion: "weave/v1alpha1",
    kind: "Workflow",
    metadata: { name: "support-desk", version: "1.0.0" },
    spec: {
      inputSchema: {
        type: "object",
        properties: { message: { type: "string" } },
      },
      outputSchema: {},
      steps: [
        {
          id: "assistant",
          kind: "agent",
          uses: "weave-agentic-turn@1.0.0",
          instructions: { literal: "Answer from the tools." },
          prompt: { ref: "/input/message" },
          memory: { scope: "step", window: 24, contextTokens: 8192 },
          limits: { maxToolCalls: 4 },
        },
      ],
      output: { literal: null },
    },
  },
  null,
  2,
);

test("a proposed agent shows the safeguards Weave AI kept, and opens in the editor asking for a model", async ({
  page,
}) => {
  await useNewEditor(page);
  await connected(page, { capabilities: [...allCapabilities, "lumi.use"] });
  await page.route("**/lumi/status", (route) =>
    route.fulfill({
      json: {
        configured: true,
        provider: "openai",
        model: "test-model",
        revision: 1,
      },
    }),
  );
  await page.route("**/lumi/ask", (route) =>
    route.fulfill({
      json: {
        answer: ANSWER,
        proposals: [
          {
            title: "Support agent",
            kind: "workflow",
            format: "json",
            source: PROPOSAL,
            diagnostics: 1,
          },
        ],
        followUps: [],
      },
    }),
  );
  await routeValidate(page);
  await newWorkflow(page);
  await page.getByRole("button", { name: "Ask Weave AI", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Ask Weave AI", exact: true });
  await panel
    .getByLabel("Message to Weave AI", { exact: true })
    .fill("Add an agent that answers from the tools.");
  await panel.getByLabel("Include current source", { exact: true }).check();
  await panel
    .getByRole("button", { name: "Send message", exact: true })
    .click();
  // The conversation shows the safeguard the platform kept, on its own line.
  const said = panel.locator(".lumi-answer .lumi-text");
  await expect(said).toHaveText(ANSWER);
  expect(await said.evaluate((node) => getComputedStyle(node).whiteSpace)).toBe(
    "pre-wrap",
  );

  await panel.getByRole("button", { name: /^Support agent/ }).click();
  const review = panel.locator(".lumi-review");
  // The review shows it too, beside the source it applies.
  await expect(review.locator(".lumi-text")).toHaveText(ANSWER);
  const apply = panel.getByRole("button", {
    name: "Apply to local draft",
    exact: true,
  });
  await expect(apply).toBeDisabled();
  // By keyboard: focus stays on the button while it validates and after.
  const validate = panel.getByRole("button", { name: /^Validat/ });
  await validate.focus();
  await page.keyboard.press("Enter");
  await expect(review.getByRole("status")).toBeVisible();
  await expect(validate).toBeFocused();
  // The agent's only problem is its missing model: Studio asks for it, and Apply goes ahead.
  await expect(review.getByRole("note")).toHaveText(
    "assistant: Choose a model",
  );
  // One step: no list marker, and the text keeps the notice's own padding.
  const setup = await review.getByRole("note").evaluate((list) => {
    const style = getComputedStyle(list);
    const item = list.querySelector("li")!.getBoundingClientRect();
    return {
      marker: style.listStyleType,
      text: Math.round(item.left - list.getBoundingClientRect().left),
      inset: Math.round(
        parseFloat(style.borderLeftWidth) + parseFloat(style.paddingRight),
      ),
    };
  });
  expect(setup.marker).toBe("none");
  expect(setup.text).toBe(setup.inset);
  await expect(review.getByRole("alert")).toHaveCount(0);
  await expect(apply).toBeEnabled();
  await expect(review.getByRole("status")).toHaveText(
    "The proposal passed local validation. Choose its model after you apply it.",
  );
  await apply.click();

  const tile = page.locator('.tile-node[data-tile="assistant"]');
  await expect(tile).toContainText("Choose a model");
  // Applied as proposed: the limit the platform kept stays.
  const source = await sourceText(page);
  expect(source).toContain("maxToolCalls");
  expect(JSON.stringify(source)).toMatch(/maxToolCalls\D+4/);
});

/** Changes to the proposal that a model doesn't explain: each still blocks Apply. */
/** As YAML: the proposal with an anchor on its input schema and an alias to it as its result. */
const withAlias = (d: any) => {
  const text = stringify(d);
  return text
    .replace("inputSchema:", "inputSchema: &kept")
    .replace("literal: null", "literal: *kept");
};
const OTHER_ERRORS: [string, (document: any) => void | string][] = [
  [
    "an input schema that isn't one",
    (d) => (d.spec.inputSchema = { type: "nothing" }),
  ],
  [
    "a tool that may change data with nobody to review it",
    (d) =>
      (d.spec.steps[0].tools = [
        {
          name: "cancel_order",
          description: "Cancel an order.",
          action: "orders-cancel@1.0.0",
          connection: "orders",
        },
      ]),
  ],
  [
    "an empty conversation key",
    (d) =>
      (d.spec.steps[0].memory = {
        scope: "conversation",
        key: { literal: "" },
        window: 24,
        contextTokens: 8192,
      }),
  ],
  ["negative limits", (d) => (d.spec.steps[0].limits = { maxToolCalls: -5 })],
  ["connections that are a list", (d) => (d.spec.connections = [])],
  ["a YAML alias, which Weave refuses", withAlias],
];
for (const [what, change] of OTHER_ERRORS)
  test(`a proposed agent without a model and with ${what} isn't applied, and says the error`, async ({
    page,
  }) => {
    await useNewEditor(page);
    await connected(page, { capabilities: [...allCapabilities, "lumi.use"] });
    await page.route("**/lumi/status", (route) =>
      route.fulfill({
        json: { configured: true, provider: "openai", model: "m", revision: 1 },
      }),
    );
    const broken = JSON.parse(PROPOSAL);
    const yaml = change(broken);
    await page.route("**/lumi/ask", (route) =>
      route.fulfill({
        json: {
          answer: "Here it is.",
          proposals: [
            {
              title: "Support agent",
              kind: "workflow",
              format: typeof yaml === "string" ? "yaml" : "json",
              source:
                typeof yaml === "string"
                  ? yaml
                  : JSON.stringify(broken, null, 2),
            },
          ],
          followUps: [],
        },
      }),
    );
    await routeValidate(page);
    await newWorkflow(page);
    await page
      .getByRole("button", { name: "Ask Weave AI", exact: true })
      .click();
    const panel = page.getByRole("dialog", {
      name: "Ask Weave AI",
      exact: true,
    });
    await panel
      .getByLabel("Message to Weave AI", { exact: true })
      .fill("Add an agent.");
    await panel
      .getByRole("button", { name: "Send message", exact: true })
      .click();
    await panel.getByRole("button", { name: /^Support agent/ }).click();
    await panel
      .getByRole("button", { name: "Validate proposal", exact: true })
      .click();
    await expect(
      panel.locator(".lumi-review ul.field-error li"),
    ).not.toHaveCount(0);
    await expect(panel.locator(".lumi-review").getByRole("note")).toHaveCount(
      0,
    );
    await expect(
      panel.getByRole("button", { name: "Apply to local draft", exact: true }),
    ).toBeDisabled();
  });
