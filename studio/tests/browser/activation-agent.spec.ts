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
import { allCapabilities, command, profile, selectChoice } from "./support";
import {
  activationsOf,
  binding,
  connectorVersion,
  httpRelease,
  openActivation,
  platform,
  source,
  versionId,
  type Platform,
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

/** A draft whose agent runs its model on `ai` and its tools on `records`. */
const agentSource = source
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

/** The version's export holds the agent; every name has exactly one binding. */
async function withAgent(page: Page, options: Platform = {}) {
  const captured = await platform(page, { nodes: [agent], ...options });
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
    // Activate waits while rows need a choice and names every one of them;
    // pressing it moves focus to the first and sends nothing.
    const helpers = dialog.getByLabel(/^helpers/);
    const submit = dialog.getByRole("button", { name: "Activate version" });
    await expect(submit).toHaveAttribute("aria-disabled", "true");
    await expect(submit).toHaveAccessibleDescription(
      "Choose who answers ask_helper and who receives the leads reviews.",
    );
    // The reason sits beside the button: in the footer, start-aligned against
    // Cancel from 768 px, above the buttons below that.
    const reason = dialog.locator(".dialog-footer #activation-missing");
    await expect(reason).toBeVisible();
    const box = (await reason.boundingBox())!;
    const cancel = (await dialog
      .getByRole("button", { name: "Cancel" })
      .boundingBox())!;
    if (width >= 768) {
      expect(box.x + box.width).toBeLessThanOrEqual(cancel.x);
      expect(box.y).toBeLessThan(cancel.y + cancel.height);
      expect(box.y + box.height).toBeGreaterThan(cancel.y);
    } else expect(box.y + box.height).toBeLessThanOrEqual(cancel.y);
    // Before Activate is pressed, the rows say what they need quietly.
    await expect(helpers).not.toHaveAttribute("aria-invalid", "true");
    await expect(dialog.locator(".binding-row .field-error")).toHaveCount(0);
    // It stays focusable (aria-disabled): pressed from the keyboard, focus moves.
    await submit.focus();
    await page.keyboard.press("Enter");
    await expect(helpers).toBeFocused();
    // Then the rows that need a choice take the error look.
    await expect(helpers).toHaveAttribute("aria-invalid", "true");
    await expect(dialog.locator(".binding-row .field-error")).toHaveCount(2);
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
  // It stands where the People rows would, under their heading.
  expect(
    await dialog
      .locator(".tools-unread")
      .evaluate((note) => note.previousElementSibling?.textContent?.trim()),
  ).toBe("People and teams");
  // No row is guessed from the draft's review.
  await expect(dialog.getByLabel(/^leads/)).toHaveCount(0);
});

test("without the version's export, a human task's name an agent also uses is left to the person", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const captured = await platform(page, { exportStatus: 404 });
  // The draft's agent is reviewed by the same people as its human task.
  const shared = agentSource.replace(
    "      tools:\n",
    "      review:\n        assignment: reviewers\n      tools:\n",
  );
  const dialog = await openActivation(page, captured.contracts, true, shared);
  await expect(dialog.getByLabel(/^reviewers/)).toHaveValue("");
});

test("an agent's model and tools name the connection rows they need", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // From the editor's slots: the export is refused here.
  const captured = await platform(page, { exportStatus: 404 });
  const dialog = await openActivation(
    page,
    captured.contracts,
    true,
    agentSource,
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

const ollamaRevision = "0f8fad5b-d9cb-469f-a165-700000000001";
const openaiRevision = "0f8fad5b-d9cb-469f-a165-700000000002";
/** Two AI connections here: Ollama on this computer, OpenAI in the cloud. */
async function aiConnections(page: Page, modelsStatus = 200) {
  const ai = [
    ["ollama-local", ollamaRevision, "openai-chat", "http://127.0.0.1:11434"],
    [
      "openai-dev",
      openaiRevision,
      "openai-responses",
      "https://api.openai.com",
    ],
  ].map(([name, revisionId, provider, origin]) => ({
    // The platform's connection IDs are UUIDs; the revision's is unique enough.
    connection_id: revisionId.replace("0f8fad5b", "1f8fad5b"),
    revision_id: revisionId,
    name,
    connector: "weave-agentic-provider@1.0.0",
    label: name,
    enabled: true,
    provider,
    endpoint_origin: origin,
  }));
  await page.route(
    "**/environments/development/bindable-connections?*",
    (route) =>
      new URL(route.request().url()).searchParams
        .get("connector")
        ?.startsWith("weave-agentic-provider")
        ? route.fulfill({ json: { items: ai, next_cursor: null } })
        : route.fallback(),
  );
  await page.route("**/environments/development/ai/endpoints", (route) =>
    route.fulfill({
      json: {
        policy: "loaded",
        endpoints: [
          {
            id: "ollama",
            label: "Ollama",
            url: "http://127.0.0.1:11434",
            providers: ["openai-chat"],
            compat: "ollama",
            credential: "none",
            models: "served",
            context_tokens: null,
            development_only: true,
          },
        ],
      },
    }),
  );
  await page.route("**/environments/development/ai/models?*", (route) =>
    modelsStatus !== 200
      ? route.fulfill({ status: modelsStatus, json: { code: "WV-INTERNAL" } })
      : route.fulfill({
          json: {
            approval: "served",
            discovery: "served",
            discovered_at: null,
            models: [
              {
                name: "qwen3:4b",
                approved: false,
                available: true,
                tools: "yes",
              },
            ],
          },
        }),
  );
}

test("an AI step's connection says what activation would refuse, as advice", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const captured = await platform(page, { exportStatus: 404 });
  await aiConnections(page);
  const dialog = await openActivation(
    page,
    captured.contracts,
    true,
    agentSource,
  );
  const model = dialog.getByLabel(/^AI model of assistant/);
  const submit = dialog.getByRole("button", { name: "Activate version" });
  await selectChoice(model, openaiRevision);
  const provider =
    "assistant needs an Ollama connection. openai-dev is an OpenAI connection.";
  await expect(model).toHaveAccessibleDescription(provider);
  // Advice, not a blocking error: the warning tone, as the effect line in My tasks.
  expect(
    await dialog.locator("#slot-problem-ai").evaluate((element) => {
      const probe = document.createElement("span");
      probe.style.color = "var(--warning)";
      element.append(probe);
      const warning = getComputedStyle(probe).color;
      probe.remove();
      return getComputedStyle(element).color === warning;
    }),
  ).toBe(true);
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await model.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath(`activation-provider-${width}.png`),
    });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  // Advice only: the platform decides, so Activate never waits for it.
  await expect(submit).not.toHaveAttribute("aria-disabled");
  await expect(model).toHaveValue(openaiRevision);
  await selectChoice(model, ollamaRevision);
  // The environment by its name; these fixtures name only the workspace.
  await expect(model).toHaveAccessibleDescription(
    /^qwen3:4b isn't approved for ollama-local in (.* )?development\. Ask an administrator to approve it\.$/,
  );
  await submit.click();
  await expect.poll(() => captured.body).not.toBeNull();
  expect(captured.body).toMatchObject({
    connection_revision_ids: { ai: ollamaRevision },
  });
});

const teamVersion = "44444444-4444-4444-8444-444444444444";
/** The published version's agent calls notify-team 1.2.0 through its tool notify_team. */
const callsTeam = {
  id: "assistant",
  kind: "agent",
  uses: "weave-agentic-turn@1.0.0",
  profile: "assistant",
  connection: "pets",
  instructions: { literal: "Answer the request." },
  prompt: { literal: "Hello" },
  tools: [
    {
      name: "notify_team",
      description: "Tell the team.",
      workflow: "notify-team@1.2.0",
    },
  ],
};
/** The published versions here: notify-team 1.2.0 and this workflow's. */
async function teamPublished(page: Page) {
  await page.route("**/projects/project/workflows?*", (r) =>
    r.fulfill({
      json: {
        items: [
          {
            id: teamVersion,
            name: "notify-team",
            version: "1.2.0",
            digest: "c".repeat(64),
          },
          {
            id: versionId,
            name: "pets",
            version: "1.0.0",
            digest: "e".repeat(64),
          },
        ],
        next_cursor: null,
      },
    }),
  );
}
const teamActivation = {
  id: "act-team",
  name: "notify-team",
  revision: 2,
  retired: false,
  request: { version_id: teamVersion },
};

test("a workflow an agent's tool calls names the tool, keeps its version and is active here", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const captured = await platform(page, { steps: [callsTeam] });
  await teamPublished(page);
  activationsOf(page).items.push(teamActivation);
  const dialog = await openActivation(page, captured.contracts);
  const row = dialog
    .getByRole("list", { name: "Called workflows" })
    .getByRole("listitem");
  await expect(row).toHaveCount(1);
  await expect(row.locator("strong")).toHaveText("notify-team 1.2.0");
  await expect(row.locator("small")).toHaveText(
    "Called by assistant's tool notify_team. This version keeps calling 1.2.0.",
  );
  await expect(row.locator(".status-pill")).toHaveText("Active here");
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await row.scrollIntoViewIfNeeded();
    for (const scheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.screenshot({
        path: testInfo.outputPath(`activation-workflow-${width}-${scheme}.png`),
      });
    }
  }
  await dialog.getByRole("button", { name: "Activate version" }).click();
  await expect.poll(() => captured.body).not.toBeNull();
  expect(captured.body!["workflow_activation_ids"]).toEqual({
    "notify-team@1.2.0": "act-team",
  });
});

test("a workflow an agent's tool calls that isn't active here holds Activate until it is", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const captured = await platform(page, {
    steps: [callsTeam],
    environmentName: "development",
  });
  await teamPublished(page);
  // Its newest activation here is retired.
  activationsOf(page).items.push({ ...teamActivation, retired: true });
  const dialog = await openActivation(page, captured.contracts);
  const row = dialog
    .getByRole("list", { name: "Called workflows" })
    .getByRole("listitem");
  const problem = row.locator(".callee-problem");
  // The environment by its name, never the workspace line.
  await expect(problem).toHaveText(
    "notify-team 1.2.0 isn't active in development. Activate it first.",
  );
  await expect(row.locator("small")).toHaveText(
    "Called by assistant's tool notify_team. This version keeps calling 1.2.0.",
  );
  await expect(row.locator(".status-pill")).toHaveCount(0);
  const submit = dialog.getByRole("button", { name: "Activate version" });
  await expect(submit).toBeDisabled();
  await page.setViewportSize({ width: 390, height: 844 });
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: testInfo.outputPath("activation-workflow-missing-390.png"),
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  // The way out: once notify-team 1.2.0 is activated here, activating again pins it.
  activationsOf(page).items.push({
    ...teamActivation,
    id: "act-team-3",
    revision: 3,
  });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await command(page, "Activate…");
  await expect(row.locator(".status-pill")).toHaveText("Active here");
  await expect(problem).toHaveCount(0);
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect.poll(() => captured.body).not.toBeNull();
  expect(captured.body!["workflow_activation_ids"]).toEqual({
    "notify-team@1.2.0": "act-team-3",
  });
});

const you = "8c1f1c55-0000-4000-8000-0000000000a1";
const someone = "8c1f1c55-0000-4000-8000-0000000000a2";
/**
 * Signs in as `principal`, with every capability, as the shared fixture does.
 * The fixture already loaded Studio as its own person, so Studio loads again
 * and reads who is signed in under this route.
 */
async function signedInAs(page: Page, principal: string) {
  await page.route("**/studio/api/api/v1/identity", (r) =>
    r.fulfill({
      json: {
        principal_id: principal,
        kind: "human",
        grants: [
          {
            role: "test",
            scope: {
              tenant_id: profile.tenantId,
              project_id: profile.projectId,
              environment_id: profile.environmentId,
            },
            resources: [],
            capabilities: allCapabilities,
          },
        ],
        workspaces: [],
        truncated: false,
      },
    }),
  );
  // The reload can drop the body of an identity response the earlier load
  // still had in flight; that one reads as empty, and the wait goes on.
  const signedIn = page.waitForResponse(
    async (response) =>
      response.url().endsWith("/studio/api/api/v1/identity") &&
      (await response.text().catch(() => "")).includes(principal),
  );
  await page.reload();
  await signedIn;
}

test("the only reviewer of reviews that need someone else is warned, and Activate still sends", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // update_record's reviews need someone other than the person who starts the run.
  const captured = await platform(page, {
    nodes: [
      {
        ...agent,
        tools: [
          tool("update_record", {
            approval: "required",
            review: { assignment: "leads", distinctReviewer: true },
          }),
        ],
      },
    ],
  });
  await signedInAs(page, you);
  let leadsPeople = [you];
  await page.route("**/environments/development/human-assignments", (r) =>
    r.fulfill({
      json: {
        items: (
          [
            ["reviewers", binding, [someone]],
            ["leads", leadsBinding, leadsPeople],
          ] as [string, string, string[]][]
        ).map(([name, id, people]) => ({
          binding_id: id,
          name,
          enabled: true,
          revision: people.length,
          principal_ids: people,
          group_ids: [],
        })),
      },
    }),
  );
  const dialog = await openActivation(page, captured.contracts);
  const warning =
    "You are the only reviewer, so nobody can review the runs you start. Add another person.";
  const leads = dialog.getByLabel(/^leads/);
  // Nobody is chosen for an agent's reviews, so nothing is said yet.
  await expect(dialog.getByText(warning)).toHaveCount(0);
  await selectChoice(leads, leadsBinding);
  await expect(leads).toHaveAccessibleDescription(warning);
  // A warning, not an error: the warning tone, as a connection's advice.
  expect(
    await dialog.locator(".only-reviewer").evaluate((element) => {
      const probe = document.createElement("span");
      probe.style.color = "var(--warning)";
      element.append(probe);
      const tone = getComputedStyle(probe).color;
      probe.remove();
      return getComputedStyle(element).color === tone;
    }),
  ).toBe(true);
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await leads.scrollIntoViewIfNeeded();
    for (const scheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.screenshot({
        path: testInfo.outputPath(`activation-only-you-${width}-${scheme}.png`),
      });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const submit = dialog.getByRole("button", { name: "Activate version" });
  // Advice only: Activate never waits for it.
  await expect(submit).not.toHaveAttribute("aria-disabled");
  // The way out: someone adds another person to leads; read again, the warning is gone.
  leadsPeople = [you, someone];
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await command(page, "Activate…");
  await selectChoice(leads, leadsBinding);
  await expect(dialog.getByText(warning)).toHaveCount(0);
  await expect(leads).toHaveAccessibleDescription("");
  await submit.click();
  await expect.poll(() => captured.body).not.toBeNull();
  expect(captured.body).toMatchObject({
    assignment_binding_ids: { reviewers: binding, leads: leadsBinding },
  });
});

test("without permission to list assignment bindings, the People rows say so and Activate waits", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const captured = await withAgent(page, { environmentName: "development" });
  let allowed = false;
  await page.route("**/environments/development/human-assignments", (r) =>
    allowed
      ? r.fallback()
      : r.fulfill({
          status: 403,
          json: { code: "WV-FORBIDDEN", message: "Access denied" },
        }),
  );
  const dialog = await openActivation(page, captured.contracts);
  // The environment by its name, never the workspace line. A human task's row
  // still takes a binding ID, so the notice names only the agent's rows.
  const sentence =
    "You can't assign people to helpers and leads in development. Ask an administrator.";
  const notice = dialog.locator(".cant-assign");
  await expect(notice).toHaveText(sentence);
  // An agent's People rows still name who is needed, with nothing to type into.
  await expect(dialog.locator(".binding-need")).toHaveText([
    "helpers Answers ask_helper",
    "leads Reviews update_record; answers ask_lead",
  ]);
  // A human task's row still takes the binding ID a task manager gives.
  await expect(dialog.getByPlaceholder("Assignment binding ID")).toHaveCount(1);
  await expect(dialog.getByLabel(/^reviewers/)).toHaveAccessibleDescription(
    "Your account can't list assignment bindings. Enter the binding ID a task manager gives you.",
  );
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await notice.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath(`activation-cant-assign-${width}.png`),
    });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  // Activate waits, saying why; pressed, focus goes to the reason and nothing is sent.
  const submit = dialog.getByRole("button", { name: "Activate version" });
  await expect(submit).toHaveAttribute("aria-disabled", "true");
  await expect(submit).toHaveAccessibleDescription(sentence);
  await submit.focus();
  await page.keyboard.press("Enter");
  await expect(notice).toBeFocused();
  expect(captured.body).toBeNull();
  // The way out: once an administrator gives access, activating again lists the people.
  allowed = true;
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await command(page, "Activate…");
  await expect(dialog.getByLabel(/^leads/)).toBeVisible();
  await expect(notice).toHaveCount(0);
  await expect(submit).toHaveAccessibleDescription(
    "Choose who answers ask_helper and who receives the leads reviews.",
  );
});

test("a model list Studio couldn't read says so and never holds Activate", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const captured = await platform(page, { exportStatus: 404 });
  await aiConnections(page, 500);
  const dialog = await openActivation(
    page,
    captured.contracts,
    true,
    agentSource,
  );
  await selectChoice(
    dialog.getByLabel(/^AI model of assistant/),
    ollamaRevision,
  );
  await expect(dialog).toContainText(
    "Studio couldn't list this connection's models.",
  );
  const submit = dialog.getByRole("button", { name: "Activate version" });
  await expect(submit).not.toHaveAttribute("aria-disabled");
  await submit.click();
  await expect.poll(() => captured.body).not.toBeNull();
  expect(captured.body).toMatchObject({
    connection_revision_ids: { ai: ollamaRevision },
  });
});
