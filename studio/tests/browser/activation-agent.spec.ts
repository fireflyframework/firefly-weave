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
// Activating a version whose AI agent has tools that a person reviews or
// asks: one People row per name the compiled tools use, nobody chosen for
// it, and Activate waits until someone is.
import { expect, test, type Page } from "@playwright/test";
import { selectChoice } from "./support";
import {
  binding,
  connectorVersion,
  httpRelease,
  openActivation,
  platform,
  source,
} from "./activation-po";

const leadsBinding = "3f2a9b1c-0000-4000-8000-000000000004";
const helpersBinding = "3f2a9b1c-0000-4000-8000-000000000005";
const tool = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  description: `${name} tool`,
  parametersRef: "6".repeat(64),
  target: "action",
  approval: "auto",
  ...extra,
});
/** The compiled agent: a reviewed tool and two questions, one to another team. */
const agent = {
  kind: "agent",
  id: "assistant",
  connection: "pets",
  tools: [
    tool("look_up_record"),
    tool("update_record", {
      approval: "required",
      review: { assignment: "leads" },
    }),
    tool("ask_lead", {
      target: "human",
      human: { assignment: "leads", questionSchema: {}, formSchema: {} },
    }),
    tool("ask_helper", {
      target: "human",
      human: { assignment: "helpers", questionSchema: {}, formSchema: {} },
    }),
  ],
};

/** The version's export holds the agent; every name has exactly one binding. */
async function withAgent(page: Page) {
  const captured = await platform(page, { nodes: [agent] });
  await page.route("**/environments/development/human-assignments", (r) =>
    r.fulfill({
      json: {
        items: [
          ["reviewers", binding],
          ["leads", leadsBinding],
          ["helpers", helpersBinding],
        ].map(([name, id]) => ({
          binding_id: id,
          name,
          enabled: true,
          revision: 1,
          principal_ids: ["8c1f1c55-0000-4000-8000-000000000001"],
          group_ids: [],
        })),
      },
    }),
  );
  return captured;
}

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`nobody is chosen for an agent's reviews, and Activate waits until someone is (${width}x${height})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height });
    // The fixtures answer some reads with 404 on purpose (the connector's
    // descriptor, the host's probe); any other console error fails the test.
    const errors: string[] = [];
    page.on("console", (message) => {
      if (
        message.type() === "error" &&
        !message.text().startsWith("Failed to load resource")
      )
        errors.push(`${message.text()} ${message.location().url}`);
    });
    const captured = await withAgent(page);
    const dialog = await openActivation(page, captured.contracts);
    // A human task's only binding is still chosen; the agent's names never are.
    await expect(dialog.getByLabel(/^reviewers/)).toHaveValue(binding);
    const leads = dialog.getByLabel(/^leads/);
    await expect(leads).toHaveValue("");
    await expect(dialog.getByLabel(/^helpers/)).toHaveValue("");
    await expect(dialog.locator("label", { hasText: /^leads/ })).toContainText(
      "Reviews update_record; answers ask_lead",
    );
    await expect(leads).toHaveAccessibleDescription(
      "Choose who receives the leads reviews.",
    );
    await expect(dialog.getByLabel(/^helpers/)).toHaveAccessibleDescription(
      "Choose who answers ask_helper.",
    );
    await selectChoice(dialog.getByLabel(/^weave-http@2\.0\.0/), httpRelease);
    await leads.scrollIntoViewIfNeeded();
    for (const scheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.screenshot({
        path: testInfo.outputPath(`activation-${width}-${scheme}.png`),
      });
    }
    // Activate waits for the first row that needs a choice and says why;
    // pressing it moves focus there and sends nothing.
    const helpers = dialog.getByLabel(/^helpers/);
    const submit = dialog.getByRole("button", { name: "Activate version" });
    await expect(submit).toHaveAttribute("aria-disabled", "true");
    await expect(submit).toHaveAccessibleDescription(
      "Choose who answers ask_helper.",
    );
    // It stays focusable (aria-disabled): pressed from the keyboard, focus moves.
    await submit.focus();
    await page.keyboard.press("Enter");
    await expect(helpers).toBeFocused();
    expect(captured.body).toBeNull();
    await selectChoice(helpers, helpersBinding);
    await expect(submit).toHaveAccessibleDescription(
      "Choose who receives the leads reviews.",
    );
    await submit.focus();
    await page.keyboard.press("Enter");
    await expect(leads).toBeFocused();
    expect(captured.body).toBeNull();
    await selectChoice(leads, leadsBinding);
    await expect(submit).not.toHaveAttribute("aria-disabled");
    await submit.click();
    await expect(dialog).toHaveCount(0);
    expect(captured.body).toMatchObject({
      connector_release_ids: { [connectorVersion]: httpRelease },
      assignment_binding_ids: {
        reviewers: binding,
        leads: leadsBinding,
        helpers: helpersBinding,
      },
    });
    expect(errors).toEqual([]);
  });

test("without the version's export, the dialog says it can't list who reviews an agent's calls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const captured = await platform(page, { exportStatus: 404 });
  const withAgentStep = source.replace(
    "  output:\n",
    `    - id: assistant
      kind: agent
      uses: weave-agentic-turn@1.0.0
      profile: assistant
      connection: pets
      instructions:
        literal: Answer the request.
      prompt:
        literal: Hello
      tools:
        - name: update_record
          description: Change a record.
          action: get-pet@1.0.0
          connection: pets
      review:
        assignment: leads
  output:
`,
  );
  const dialog = await openActivation(
    page,
    captured.contracts,
    true,
    withAgentStep,
  );
  await expect(dialog).toContainText(
    "Studio couldn't read this version's tools, so it doesn't list who reviews their calls. Activating says what is missing.",
  );
  // No row is guessed from the draft's review.
  await expect(dialog.getByLabel(/^leads/)).toHaveCount(0);
});

test("an agent's model and tools name the connection rows they need", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // From the editor's slots: the export is refused here.
  const captured = await platform(page, { exportStatus: 404 });
  const withAgentStep = source
    .replace(
      "  connections:\n",
      `  connections:
    ai:
      connector: weave-agentic-provider@1.0.0
    records:
      connector: weave-http@2.0.0
  llmProfiles:
    assistant:
      provider: openai-chat
      model: qwen3:4b
`,
    )
    .replace(
      "  output:\n",
      `    - id: assistant
      kind: agent
      uses: weave-agentic-turn@1.0.0
      profile: assistant
      connection: ai
      instructions:
        literal: Answer the request.
      prompt:
        literal: Hello
      tools:
        - name: look_up_record
          description: Read a record.
          action: get-pet@1.0.0
          connection: records
        - name: update_record
          description: Change a record.
          action: get-pet@1.0.0
          connection: records
  output:
`,
    );
  const dialog = await openActivation(
    page,
    captured.contracts,
    true,
    withAgentStep,
  );
  // The workflow's own slot was chosen for the person and stays folded.
  const needs = dialog.locator(".slot-need");
  await expect(needs.locator("strong")).toHaveText([
    "AI model of assistant",
    "Tools look_up_record and update_record",
  ]);
  await expect(needs.locator(".slot-detail")).toHaveText([
    "qwen3:4b · slot ai",
    "Used by assistant · slot records",
  ]);
  await expect(dialog.getByLabel(/^AI model of assistant/)).toBeVisible();
});
