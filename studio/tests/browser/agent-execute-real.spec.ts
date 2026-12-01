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
// Execute in an environment for an AI agent, against a mocked platform: the
// question before it runs (what it calls, each tool with its connection,
// where the model may send data, who can read the run, its limits), the
// request it sends (the AI effect, no tool mocks), the result, keeping its
// turns, what keeps it from running and the platform's refusals, each with
// its way out; and no browser storage of any kind ever holds what the run
// returned.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { stringify } from "yaml";
import type { AgentLog } from "../../src/app/editor/agents/agent-log-api";
import { agentLog, call, turn } from "../agent-log-fixture";
import {
  HTTP,
  PRODUCTION,
  bindable,
  crmLookup,
  openConnected,
} from "./connections-po";
import { executeButton, executeWorkflowIn } from "./execute-po";
import { CanvasPage } from "./canvas-po";
import { hasPython, localAuthoring } from "./local-authoring";
import { signInWaiting } from "./platform-host";
import { yamlFile, type StepDetailsPage } from "./step-details-po";
import { allCapabilities, command, draftDocumentNotFound } from "./support";
import { showParameters } from "./step-geometry";
import {
  RUN_ID,
  accepted,
  executeIn,
  refusal,
  routeStepTests,
  sent,
  showOutput,
  succeeded,
  view,
  type StepTestScript,
} from "./step-tests-po";

/** What the run returned, each findable on its own in any storage. */
const CANARY = {
  answer: "canary-real-answer-6f1d",
  result: "canary-tool-result-2b9e",
} as const;
const AI = {
  connection_id: "11111111-1111-4111-8111-111111111111",
  revision_id: "22222222-2222-4222-8222-222222222222",
  name: "openai-dev",
  connector: "weave-agentic-provider@1.0.0",
  label: "OpenAI · openai-dev",
  enabled: true,
  provider: "openai-chat",
  endpoint_origin: "https://api.openai.com",
};
const RECORDS = bindable(1, { name: "records-dev", label: "records-dev" });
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
  description: "Reads a customer.",
  action: "acme.crm-lookup@1.0.0",
  connection: "records",
});
function agentWorkflow(tools = [tool("look_up_record")]) {
  return yamlFile(
    "support-agent.yaml",
    stringify({
      apiVersion: "weave/v1alpha1",
      kind: "Workflow",
      metadata: { name: "support-agent", version: "1.0.0" },
      spec: {
        inputSchema: {
          type: "object",
          properties: { message: { type: "string" } },
        },
        outputSchema: {},
        connections: {
          ai: { connector: AI.connector, required: true },
          records: { connector: HTTP, required: true },
        },
        llmProfiles: {
          assistant: {
            provider: "openai-chat",
            model: "large-1",
            outputSchema: { type: "string" },
          },
        },
        steps: [
          {
            id: "assistant",
            kind: "agent",
            uses: "weave-agentic-turn@1.0.0",
            profile: "assistant",
            connection: "ai",
            instructions: { literal: "Answer from the tools." },
            prompt: { literal: "What is the status of REF-1029?" },
            tools,
            memory: { scope: "step", window: 24, contextTokens: 8192 },
            limits: LIMITS,
          },
        ],
        output: { ref: "/steps/assistant/output/result" },
      },
    }),
  );
}
const OUTPUT = {
  result: CANARY.answer,
  text: CANARY.answer,
  turns: 2,
  stopReason: "final",
  provider: "openai-chat",
  model: "large-1",
  usage: { requests: 2, inputTokens: 1073, outputTokens: 81, toolCalls: 1 },
};
const LOG = agentLog({
  node_id: "assistant",
  instance_key: "",
  turns: [
    turn({
      calls: [
        call({
          name: "look_up_record",
          target: { kind: "action", reference: "acme.crm-lookup@1.0.0" },
          arguments: {
            available: true,
            value: { customerId: "c-1042" },
            omissions: [],
          },
          output: {
            available: true,
            value: { name: CANARY.result, open: 1 },
            omissions: [],
          },
        }),
      ],
    }),
    turn({
      turn: 2,
      final: { available: true, value: CANARY.answer, omissions: [] },
    }),
  ],
});

interface Options {
  tools?: ReturnType<typeof tool>[];
  /** The agent log the run's read answers with; LOG by default. */
  log?: AgentLog;
  sideEffect?: string;
  capabilities?: string[];
  script?: Partial<StepTestScript>;
  /** Who the platform says is signed in, at each check. */
  person?: () => string;
}
/**
 * Studio connected to Production with the agent open, its model and its
 * tool's connection chosen here, the step tests and the agent log answered.
 */
async function openAgent(page: Page, options: Options = {}) {
  const { details, host } = await openConnected(
    page,
    {
      bindable: { [PRODUCTION]: [AI, RECORDS] },
      ...(options.person ? { person: options.person } : {}),
      ...(options.sideEffect ? { sideEffect: options.sideEffect } : {}),
      ...(options.capabilities
        ? { capabilities: options.capabilities }
        : { capabilities: [...allCapabilities, "compile", "step.test"] }),
    },
    agentWorkflow(options.tools),
  );
  await page.route("**/environments/*/ai/models?*", (r) =>
    r.fulfill({
      json: {
        approval: "served",
        discovery: "ok",
        discovered_at: "2026-11-30T10:00:00Z",
        models: [
          {
            name: "large-1",
            approved: true,
            available: true,
            tools: "yes",
            context_tokens: 128000,
          },
        ],
      },
    }),
  );
  const logReads: string[] = [];
  await page.route(`**/environments/*/runs/${RUN_ID}/agents/**`, (route) => {
    logReads.push(new URL(route.request().url()).pathname);
    return route.fulfill({
      json: { items: [options.log ?? LOG], next_cursor: null },
    });
  });
  const steps = await routeStepTests(page, {
    starts: [
      { status: 202, json: { ...accepted, side_effect: "non_idempotent" } },
    ],
    views: [
      succeeded(OUTPUT, { side_effect: "non_idempotent", duration_ms: 4100 }),
    ],
    ...options.script,
  });
  await details.open("assistant");
  await showParameters(page, details.dialog);
  await details.field("model").getByRole("combobox", { name: "Model" }).click();
  await page
    .getByRole("listbox", { name: "Model options" })
    .getByRole("option", { name: /^large-1/ })
    .click();
  for (const [index] of (options.tools ?? [tool("look_up_record")]).entries())
    await chooseToolConnection(page, details, index);
  return { details, steps, logReads, host };
}

async function chooseToolConnection(
  page: Page,
  details: StepDetailsPage,
  index: number,
) {
  await details.dialog.locator(".agent-tool-open").nth(index).click();
  await details
    .field(`tools.${index}.connection`)
    .getByRole("combobox", { name: "Connection" })
    .click();
  await page
    .getByRole("listbox", { name: "Connection options" })
    .getByRole("option")
    .filter({ hasText: /^records-dev/ })
    .click();
  await details.dialog
    .getByRole("button", { name: "Tools", exact: true })
    .first()
    .click();
}

/** Every key and value of every browser storage this page can reach, whole. */
const everything = (page: Page) =>
  page.evaluate(async () => {
    const found: string[] = [document.cookie];
    for (const store of [localStorage, sessionStorage])
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i)!;
        found.push(key, store.getItem(key) ?? "");
      }
    for (const info of await indexedDB.databases()) {
      if (!info.name) continue;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open(info.name!);
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      for (const name of db.objectStoreNames) {
        const all = await new Promise<unknown[]>((resolve) => {
          const read = db
            .transaction(name, "readonly")
            .objectStore(name)
            .getAll();
          read.onsuccess = () => resolve(read.result);
          read.onerror = () => resolve([]);
        });
        found.push(JSON.stringify(all));
      }
      db.close();
    }
    if ("caches" in self)
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) {
          const answer = await cache.match(request);
          found.push(request.url, answer ? await answer.text() : "");
        }
      }
    return found.join("\n");
  });
/**
 * When this computer's copies of test data were last changed, by key; test
 * data reaches browser storage about 800 ms after a change.
 */
const testDataStamps = (page: Page) =>
  page.evaluate(() =>
    JSON.stringify(
      Object.keys(localStorage)
        .filter((key) => /testData\./.test(key))
        .sort()
        .map((key) => {
          try {
            return [key, JSON.parse(localStorage.getItem(key)!)?.updatedAt];
          } catch {
            return [key, null];
          }
        }),
    ),
  );
async function holdsNoCanary(page: Page, when: string) {
  const stored = await everything(page);
  for (const canary of Object.values(CANARY))
    expect(stored, `${canary} ${when}`).not.toContain(canary);
}

/** The host's check finds text shaped like a key in turn 1's arguments. */
async function keyShapedTurnOne(page: Page) {
  await page.route("**/studio/local/testdata/check", async (route) => {
    const data = (
      route.request().postDataJSON() as {
        testData: Record<string, Record<string, unknown> | undefined>;
      }
    ).testData;
    const escape = (key: string) =>
      key.replace(/~/g, "~0").replace(/\//g, "~1");
    const entries = [
      ...Object.keys(data["aiTurns"] ?? {}).map((key) =>
        key === "assistant"
          ? {
              path: `/aiTurns/${escape(key)}`,
              ok: false,
              code: "WV-STUDIO-TESTDATA-PATTERN",
              turns: [0],
            }
          : { path: `/aiTurns/${escape(key)}`, ok: true },
      ),
      ...Object.keys(data["pins"] ?? {}).map((key) => ({
        path: `/pins/${escape(key)}`,
        ok: true,
      })),
    ];
    await route.fulfill({ json: { entries } });
  });
}
/** Every capability but permission to read runs. */
const NO_RUN_READ = [
  ...allCapabilities.filter((capability) => capability !== "run.read"),
  "compile",
  "step.test",
];
/** The notice for a person who can't read runs in Production, leading into Keep the answer only. */
const NO_READ_OFFER =
  "You need permission to read runs in Production to keep this test's 2 turns. Without it, you can keep the answer only until you close or reload Studio.";
const question = (page: Page) =>
  page.getByRole("alertdialog", { name: "Execute assistant in Production?" });
/** Whether the whole of `locator` is inside the window. */
async function inView(page: Page, locator: Locator) {
  const box = (await locator.boundingBox())!;
  const size = page.viewportSize()!;
  return (
    box.y >= 0 &&
    box.x >= 0 &&
    box.y + box.height <= size.height + 0.5 &&
    box.x + box.width <= size.width + 0.5
  );
}

test.use({ viewport: { width: 1440, height: 900 } });

test("asks first, sends the AI effect and no tool mocks, keeps the turns, and no browser storage holds the run", async ({
  page,
}) => {
  test.skip(
    !hasPython,
    "Execute workflow replays on the Studio host's Python, not found here.",
  );
  // It goes through a real test, a replay, and three changes of where Studio works.
  test.setTimeout(90_000);
  const { details, steps, logReads } = await openAgent(page);
  // Cancel and Esc send nothing.
  await (await executeIn(details, "Production")).click();
  const asked = question(page);
  await expect(asked).toBeVisible();
  await expect(asked.getByRole("button", { name: "Cancel" })).toBeFocused();
  await asked.getByRole("button", { name: "Cancel" }).click();
  // Cancel and Esc give focus back to what opened the question.
  const more = details.dialog.getByRole("button", {
    name: "More ways to execute",
  });
  await expect(more).toBeFocused();
  await (await executeIn(details, "Production")).click();
  await expect(asked.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(asked).toHaveCount(0);
  await expect(more).toBeFocused();
  await expect(details.dialog).toBeVisible();
  expect(steps.posts).toHaveLength(0);

  await (await executeIn(details, "Production")).click();
  await expect(asked).toContainText(
    "This calls large-1 on OpenAI (openai-dev) and may incur cost.",
  );
  const tools = asked.getByRole("list", { name: "Tools the model may call" });
  await expect(tools.getByRole("listitem")).toHaveText([
    /look_up_record\s*records-dev/,
  ]);
  for (const sentence of [
    "The model decides what to send. Read-only actions may still send data to the systems they call.",
    "People who can read runs in Production can open this test run, its prompt and context, and its agent log.",
    "The agent gets 6 turns and a final answer, at most 12 tool calls, and stops at about 60,000 tokens.",
    "A test starts with an empty conversation and remembers nothing.",
  ])
    await expect(asked).toContainText(sentence);
  // Described by every sentence, read in order.
  const described = await asked.evaluate((element) =>
    (element.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
      .join(" | "),
  );
  expect(described).toMatch(
    /^This calls large-1.*\| The model may call 1 tool: look_up_record\. \| The model decides.*\| People who can read.*\| The agent gets 6 turns.*\| A test starts/,
  );
  // A second press sends once.
  const run = asked.getByRole("button", { name: "Execute in Production" });
  await run.dblclick();
  await sent(steps, 1);
  const body = steps.posts[0].postDataJSON() as Record<string, unknown>;
  expect(body).toMatchObject({
    kind: "agent",
    step_id: "assistant",
    uses: "weave-agentic-turn@1.0.0",
    profile: "assistant",
    input: {
      instructions: "Answer from the tools.",
      prompt: "What is the status of REF-1029?",
    },
    connections: { ai: AI.revision_id, records: RECORDS["revision_id"] },
    timeout_seconds: 900,
    acknowledged_side_effect: "non_idempotent",
  });
  expect(body).not.toHaveProperty("tool_mocks");
  expect(body).not.toHaveProperty("real_tools");
  expect(steps.posts).toHaveLength(1);

  // The result: the run it came from, how far it went, the answer.
  const pane = await showOutput(details);
  const pill = pane.getByRole("button", {
    name: `From Production · run ${RUN_ID.slice(0, 8)}`,
    exact: true,
  });
  await expect(pill).toHaveText(`From Production · run ${RUN_ID.slice(0, 8)}`);
  await expect(pill).toHaveAccessibleDescription("Opens this run in Operate.");
  await expect(pane.locator(".pane-usage")).toHaveText(
    "2 turns · 1 tool call · 1,073 in · 81 out tokens · 4.1 s",
  );
  await expect(pane.locator(".pane-answer-text")).toHaveText(CANARY.answer);
  await holdsNoCanary(page, "after a real test");

  // Keep as test data: the answer and both turns, from the agent log.
  const beforeKeep = await testDataStamps(page);
  await pane.getByRole("button", { name: "Keep as test data" }).click();
  const kept = page
    .locator(".toast")
    .filter({ hasText: "Kept the answer and 2 turns as test data." });
  await expect(kept).toBeVisible();
  await expect(kept.getByRole("button", { name: "Undo" })).toBeVisible();
  expect(logReads).toEqual([
    expect.stringMatching(new RegExp(`/runs/${RUN_ID}/agents/assistant/log$`)),
  ]);
  // Checked once the kept turns have reached browser storage.
  await expect.poll(() => testDataStamps(page)).not.toBe(beforeKeep);
  await holdsNoCanary(page, "after keeping the turns");

  // Execute workflow replays the kept turns on the Studio host.
  {
    const calls = await localAuthoring(page);
    await details.close();
    await executeWorkflowIn(page);
    await expect
      .poll(() => calls.filter((c) => c.path.endsWith("/execute")).length)
      .toBeGreaterThan(0);
    // It replays the kept turns, marked as the test run's, and no tool mocks.
    const sentBody = calls.find((c) => c.path.endsWith("/execute"))!.body;
    expect(
      (sentBody["scripts"] as { aiTurns: Record<string, unknown> }).aiTurns[
        "assistant"
      ],
    ).toMatchObject({
      turns: [
        { toolCalls: [{ name: "look_up_record" }] },
        { final: CANARY.answer },
      ],
      source: "test-call",
      runId: RUN_ID,
    });
    expect(JSON.stringify(sentBody)).not.toMatch(/tool_mocks|real_tools/);
    await expect(page.locator(".editor-bar")).not.toContainText("Executing");
    await holdsNoCanary(page, "after Execute workflow replayed it");
  }

  // Another environment.
  if (await details.dialog.isVisible()) await details.close();
  await page.locator(".platform-indicator").click();
  await page.getByRole("button", { name: "Switch workspace" }).click();
  await page.getByRole("radio", { name: "Acme / Payments / Staging" }).check();
  await page.getByRole("button", { name: "Start working" }).click();
  await holdsNoCanary(page, "after an environment change");

  // Another draft.
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await page
    .getByLabel("Choose a workflow file")
    .setInputFiles(agentWorkflow([tool("find_customer")]));
  await expect(page.locator(".editor-bar")).toBeVisible();
  await holdsNoCanary(page, "after a draft change");

  // Sign-out.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Sign out of Acme" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Sign out" })
    .click();
  await holdsNoCanary(page, "after signing out");
});

test("while it runs, the agent says so with Cancel, which cancels the test", async ({
  page,
}, testInfo) => {
  let release!: () => void;
  const holdReads = new Promise<void>((resolve) => (release = resolve));
  const { details, steps } = await openAgent(page, {
    script: {
      views: [view({ side_effect: "non_idempotent" })],
      holdReads,
    },
  });
  await (await executeIn(details, "Production")).click();
  await question(page)
    .getByRole("button", { name: "Execute in Production" })
    .click();
  await sent(steps, 1);
  const pane = await showOutput(details);
  const running = pane.locator(".pane-agent-running");
  await expect(running).toContainText(/Running the agent · \d+ s/);
  await expect(running).toContainText(
    "Its turns show in the agent log when it ends.",
  );
  // The seconds never speak: nothing here is a live region.
  await expect(running.locator("[role=status], [aria-live]")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("running-1440.png") });
  await running.getByRole("button", { name: "Cancel" }).click();
  await expect.poll(() => steps.cancels).toBe(1);
  release();
  await expect(pane).toContainText("Canceled.");
  await page.screenshot({ path: testInfo.outputPath("canceled-1440.png") });
  // Its way out: the agent log of how far it got.
  await pane.getByRole("button", { name: "Open agent log" }).click();
  await expect(pane.getByRole("radio", { name: "Agent log" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
});

test("Test answer's empty state offers Execute in Production, which asks the same question and shows the result in Output", async ({
  page,
}) => {
  const { details, steps } = await openAgent(page);
  let pane = await showOutput(details);
  const pencil = pane.getByRole("button", { name: "Edit test answer" });
  await pencil.click();
  const answer = details.dialog.locator("weave-agent-answer-editor");
  await expect(answer).toContainText(
    "Say what the model does, turn by turn, or run it once for real.",
  );
  // After Add a turn and Generate a sample.
  await expect(
    answer.locator(".answer-empty .pane-empty-actions > button"),
  ).toHaveText(["Add a turn", "Generate a sample", "Execute in Production"]);
  await answer.getByRole("button", { name: "Execute in Production" }).click();
  // The same question, over Output; Cancel sends nothing and leaves focus on Output.
  const asked = question(page);
  await expect(asked).toBeVisible();
  await expect(answer).toHaveCount(0);
  await asked.getByRole("button", { name: "Cancel" }).click();
  await expect(asked).toHaveCount(0);
  expect(steps.posts).toHaveLength(0);
  pane = await showOutput(details);
  await expect(
    pane.getByRole("button", { name: "Edit test answer" }),
  ).toBeFocused();
  // Asked again from there, Execute runs it and Output shows the result.
  await pane.getByRole("button", { name: "Edit test answer" }).click();
  await answer.getByRole("button", { name: "Execute in Production" }).click();
  await asked.getByRole("button", { name: "Execute in Production" }).click();
  await sent(steps, 1);
  pane = await showOutput(details);
  await expect(pane.locator(".pane-answer-text")).toHaveText(CANARY.answer);
});

test("Test answer's empty state offers no Execute in Production while a tool keeps it off", async ({
  page,
}) => {
  const { details } = await openAgent(page, { sideEffect: "non_idempotent" });
  const pane = await showOutput(details);
  await pane.getByRole("button", { name: "Edit test answer" }).click();
  const answer = details.dialog.locator("weave-agent-answer-editor");
  await expect(answer).toContainText("Say what the model does, turn by turn.");
  await expect(answer).not.toContainText("run it once for real");
  await expect(
    answer.getByRole("button", { name: "Execute in Production" }),
  ).toHaveCount(0);
});

test("a tool that changes data keeps Execute in Production off and says why", async ({
  page,
}, testInfo) => {
  const { details, steps } = await openAgent(page, {
    sideEffect: "non_idempotent",
  });
  const item = await executeIn(details, "Production");
  await expect(item).toBeDisabled();
  await expect(item).toContainText(
    "look_up_record changes data, so Studio doesn't run it from a step test. Simulate it, or use Execute workflow in Production, where reviews are real.",
  );
  await page.screenshot({ path: testInfo.outputPath("blocked-1440.png") });
  // The way out stays: Execute step simulates it.
  await page.keyboard.press("Escape");
  await expect(executeButton(details.dialog)).toBeEnabled();
  expect(steps.posts).toHaveLength(0);
});

test("the platform's refusal of a changed tool offers Refresh tools, which reads it again", async ({
  page,
}, testInfo) => {
  let exports = 0;
  const { details, steps } = await openAgent(page, {
    script: {
      starts: [
        refusal(422, "WV-STEPTEST-AGENT-TOOL", {
          tools: { look_up_record: "changes_data" },
        }),
      ],
    },
  });
  // The project published a version that changes data since Studio read it.
  await page.route("**/projects/*/actions/h1/export", (route) => {
    exports++;
    return route.fulfill({
      json: {
        id: "h1",
        name: "acme.crm-lookup",
        version: "1.0.0",
        document: {
          ...crmLookup,
          spec: { ...crmLookup.spec, sideEffect: "non_idempotent" },
        },
      },
    });
  });
  await (await executeIn(details, "Production")).click();
  await question(page)
    .getByRole("button", { name: "Execute in Production" })
    .click();
  await sent(steps, 1);
  const pane = await showOutput(details);
  await expect(pane).toContainText(
    "The platform didn't run this test: look_up_record changes data there. Its published version changed since Studio read it.",
  );
  await page.screenshot({ path: testInfo.outputPath("refused-1440.png") });
  await pane.getByRole("button", { name: "Refresh tools" }).click();
  await expect.poll(() => exports).toBeGreaterThan(0);
  await expect(pane).not.toContainText("The platform didn't run this test");
  // Studio now knows: the menu says why before anything is sent.
  const item = await executeIn(details, "Production");
  await expect(item).toBeDisabled();
  await expect(item).toContainText("look_up_record changes data");
  expect(steps.posts).toHaveLength(1);
});

test("an older platform's refusal shows as it is, and a later Execute replaces it", async ({
  page,
}) => {
  const { details, steps } = await openAgent(page, {
    script: {
      starts: [
        {
          status: 422,
          json: {
            code: "WV-STEPTEST-KIND",
            message: "Steps of this kind can't run for real",
          },
        },
        { status: 202, json: { ...accepted, side_effect: "non_idempotent" } },
      ],
    },
  });
  for (let n = 1; n <= 2; n++) {
    await (await executeIn(details, "Production")).click();
    await question(page)
      .getByRole("button", { name: "Execute in Production" })
      .click();
    await sent(steps, n);
    const pane = await showOutput(details);
    if (n === 1)
      await expect(pane).toContainText("Steps of this kind can't run for real");
    else {
      await expect(pane).not.toContainText("can't run for real");
      await expect(pane.locator(".pane-answer-text")).toHaveText(CANARY.answer);
    }
  }
});

/** Runs the agent once in Production, answering the question, and shows Output. */
async function runOnce(page: Page, details: StepDetailsPage) {
  await (await executeIn(details, "Production")).click();
  await question(page)
    .getByRole("button", { name: "Execute in Production" })
    .click();
  return showOutput(details);
}

test("the platform's refusal of a draft it couldn't check shows its sentence, and a later Execute replaces it", async ({
  page,
}) => {
  // The platform's own sentence (step_tests/inputs.py), with paths and codes only.
  const unchecked =
    "What this step's texts read can't be checked as saved; finish the texts, the steps they read and the blocks around the step, publish the actions those steps use, then try again";
  const { details, steps } = await openAgent(page, {
    script: {
      starts: [
        {
          status: 422,
          json: {
            code: "WV-STEPTEST-DRAFT",
            message: unchecked,
            result: {
              diagnostics: [
                { path: "/spec/steps/0", code: "AGENT_TOOL_TARGET" },
              ],
            },
          },
        },
        { status: 202, json: { ...accepted, side_effect: "non_idempotent" } },
      ],
    },
  });
  let pane = await runOnce(page, details);
  await sent(steps, 1);
  await expect(pane).toContainText(unchecked);
  pane = await runOnce(page, details);
  await sent(steps, 2);
  await expect(pane).not.toContainText(unchecked);
  await expect(pane.locator(".pane-answer-text")).toHaveText(CANARY.answer);
});

test("Keep as test data says nothing was kept when the agent log can't be read, and keeping again keeps the turns", async ({
  page,
}) => {
  const { details } = await openAgent(page);
  let down = true;
  await page.route(`**/environments/*/runs/${RUN_ID}/agents/**`, (route) =>
    down
      ? route.fulfill({
          status: 503,
          json: {
            status: 503,
            code: "WV-UNAVAILABLE",
            message: "The service is unavailable.",
          },
        })
      : route.fallback(),
  );
  const pane = await runOnce(page, details);
  await pane.getByRole("button", { name: "Keep as test data" }).click();
  await expect(pane).toContainText(
    "Couldn't read the agent log, so nothing was kept.",
  );
  // Its way out: once the log answers, Keep as test data keeps the turns.
  down = false;
  await pane.getByRole("button", { name: "Keep as test data" }).click();
  await expect(
    page
      .locator(".toast")
      .filter({ hasText: "Kept the answer and 2 turns as test data." }),
  ).toBeVisible();
  await expect(pane).not.toContainText("Couldn't read the agent log");
});

test("when the agent log refuses a person who may read runs, Keep the answer only keeps the answer", async ({
  page,
}) => {
  const { details } = await openAgent(page);
  await page.route(`**/environments/*/runs/${RUN_ID}/agents/**`, (route) =>
    route.fulfill({
      status: 403,
      json: {
        status: 403,
        code: "WV-FORBIDDEN",
        message: "This account can't read this run.",
      },
    }),
  );
  const pane = await runOnce(page, details);
  await pane.getByRole("button", { name: "Keep as test data" }).click();
  await expect(pane).toContainText(
    "You need permission to read runs in Production to keep this test's 2 turns.",
  );
  await pane.getByRole("button", { name: "Keep the answer only" }).click();
  await expect(
    page.locator(".toast").filter({
      hasText: "Kept the answer until you close or reload Studio.",
    }),
  ).toBeVisible();
  await expect(pane).not.toContainText("You need permission to read runs");
});

test("a test that didn't finish in time says so with Open agent log, and a later Execute replaces it", async ({
  page,
}) => {
  const { details, steps } = await openAgent(page, {
    script: {
      views: [
        view({
          status: "timed_out",
          side_effect: "non_idempotent",
          ended_at: "2026-11-17T10:15:00Z",
        }),
        succeeded(OUTPUT, { side_effect: "non_idempotent", duration_ms: 4100 }),
      ],
    },
  });
  let pane = await runOnce(page, details);
  await sent(steps, 1);
  const late = /assistant didn't finish in Production within \d+ s\./;
  await expect(pane).toContainText(late);
  // Its way out: the agent log of how far it got.
  await pane.getByRole("button", { name: "Open agent log" }).click();
  await expect(pane.getByRole("radio", { name: "Agent log" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  pane = await runOnce(page, details);
  await sent(steps, 2);
  await expect(pane).not.toContainText(late);
});

test("without permission to read runs, the run can't be opened and Keep the answer only keeps the answer", async ({
  page,
}, testInfo) => {
  const { details, logReads } = await openAgent(page, {
    capabilities: [
      ...allCapabilities.filter((capability) => capability !== "run.read"),
      "compile",
      "step.test",
    ],
  });
  await (await executeIn(details, "Production")).click();
  await question(page)
    .getByRole("button", { name: "Execute in Production" })
    .click();
  const pane = await showOutput(details);
  // The pill is plain text.
  await expect(pane.locator(".pane-real-tag")).toHaveText(
    `From Production · run ${RUN_ID.slice(0, 8)}`,
  );
  await expect(
    pane.getByRole("button", { name: /^From Production/ }),
  ).toHaveCount(0);
  await expect(pane).toContainText(
    "You need permission to read runs in Production to keep this test's 2 turns.",
  );
  // The output pin is still offered, and so is the answer alone.
  await expect(
    pane.getByRole("button", { name: "Keep as test data" }),
  ).toBeVisible();
  await expect(pane.locator(".pane-no-read")).toContainText(NO_READ_OFFER);
  await page.screenshot({ path: testInfo.outputPath("no-read-1440.png") });
  const beforeKeep = await testDataStamps(page);
  await pane.getByRole("button", { name: "Keep the answer only" }).click();
  const kept = page
    .locator(".toast")
    .filter({ hasText: "Kept the answer until you close or reload Studio." });
  await expect(kept).toBeVisible();
  await expect(kept.getByRole("button", { name: "Undo" })).toBeVisible();
  await expect(pane).not.toContainText("You need permission to read runs");
  expect(logReads).toEqual([]);
  await expect.poll(() => testDataStamps(page)).not.toBe(beforeKeep);
  await holdsNoCanary(page, "after keeping the answer only");
});

test("without permission to read runs, the answer kept only lasts this session, and the draft still saves where the platform refuses run data", async ({
  page,
}, testInfo) => {
  const { details, steps } = await openAgent(page, {
    capabilities: NO_RUN_READ,
  });
  // The platform saves data from a run only for people who may read that
  // run: a save of test data holding one answers 403, as WV-FORBIDDEN.
  const refused: string[] = [];
  await page.route("**/projects/*/drafts/*/studio/test-data", (route) => {
    const request = route.request();
    const body = request.postData() ?? "";
    if (request.method() !== "PUT" || !body.includes('"test-call"'))
      return route.fallback();
    refused.push(body);
    return route.fulfill({
      status: 403,
      json: { code: "WV-FORBIDDEN", message: "Access denied" },
    });
  });
  // Opened again from the platform, the draft reads its test data there,
  // so a change to test data saves there too.
  await expect.poll(() => steps.drafts.length).toBeGreaterThan(0);
  await details.close();
  await page.reload();
  await new CanvasPage(page).ready();
  await details.open("assistant");
  const pane = await runOnce(page, details);
  await expect(pane.locator(".pane-no-read")).toContainText(NO_READ_OFFER);
  await pane.getByRole("button", { name: "Keep the answer only" }).click();
  const kept = page.locator(".toast").filter({
    hasText: "Kept the answer until you close or reload Studio.",
  });
  await expect(kept.getByRole("button", { name: "Undo" })).toBeVisible();
  // The pane says it lasts this session only, and why.
  const notice = pane.locator(".session-only-notice");
  await expect(notice).toContainText(
    "This answer stays only until you close or reload Studio.",
  );
  await expect(notice).toContainText(
    "Without permission to read runs in Production, Studio can't save it as test data.",
  );
  await page.screenshot({
    path: testInfo.outputPath("no-read-kept-1440.png"),
  });
  // Its way out: the draft saves, without the answer, and nothing is refused.
  await details.close();
  await command(page, "Save draft");
  await expect(page.locator(".toast-region")).toContainText("Draft saved.");
  await expect(page.locator(".editor-identity .status-chip")).toHaveText(
    /^Saved \d{2}:\d{2}$/,
  );
  expect(refused).toEqual([]);
  for (const request of steps.documents)
    expect(request.postData() ?? "").not.toContain(CANARY.answer);
  await holdsNoCanary(page, "after saving the draft");
  // The answer is still kept for this session.
  await details.open("assistant");
  const after = await showOutput(details);
  await expect(after.locator(".session-only-notice")).toContainText(
    "This answer stays only until you close or reload Studio.",
  );
});

test("when Keep leaves out a turn whose arguments look like a key, its toast's Add turn 1 opens Test answer with a turn there", async ({
  page,
}) => {
  const { details } = await openAgent(page);
  await keyShapedTurnOne(page);
  const pane = await runOnce(page, details);
  await pane.getByRole("button", { name: "Keep as test data" }).click();
  const kept = page.locator(".toast").filter({
    hasText: "Kept the answer and 1 of 2 turns as test data.",
  });
  await expect(kept).toContainText(
    "look_up_record, turn 1 · Left out: these arguments hold text that looks like a key or a token.",
  );
  // Add turn 1 comes before Undo.
  await expect(
    kept.getByRole("button", { name: /^(Add turn 1|Undo)$/ }),
  ).toHaveText(["Add turn 1", "Undo"]);
  await kept.getByRole("button", { name: "Add turn 1" }).click();
  // Test answer opens with turn 1 added before the answer kept, to fill in.
  const answer = details.dialog.locator("weave-agent-answer-editor");
  await expect(answer.locator(".sd-pane-title")).toHaveText("Test answer");
  const turns = answer.getByRole("region", { name: /^Turn \d+$/ });
  await expect(turns).toHaveCount(2);
  await expect(turns.nth(0)).toContainText("look_up_record");
  await expect(turns.nth(1)).toContainText("Final answer");
  await expect(answer.locator(":focus")).toHaveCount(1);
  expect(
    await turns
      .nth(0)
      .evaluate((turn) => turn.contains(document.activeElement)),
  ).toBe(true);
  // Nothing is kept until Save test answer: closing asks first, and Discard
  // leaves the turns as Keep kept them.
  await details.dialog
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await page
    .getByRole("alertdialog", {
      name: "Save the output changes before closing?",
    })
    .getByRole("button", { name: "Discard" })
    .click();
  await expect(details.dialog).toHaveCount(0);
  await details.open("assistant");
  await (await showOutput(details))
    .getByRole("button", { name: "Edit test answer" })
    .click();
  await expect(turns).toHaveCount(1);
  await expect(turns.nth(0)).toContainText("Final answer");
});

test("Add turn 1 puts the turn Keep left out before the turn it kept, not after it", async ({
  page,
}) => {
  // Three turns: turn 1 is left out, turn 2 is kept, turn 3 answers.
  const log = agentLog({
    node_id: "assistant",
    instance_key: "",
    turns: [
      turn({ calls: [call({ name: "look_up_record" })] }),
      turn({ turn: 2, calls: [call({ name: "find_records" })] }),
      turn({
        turn: 3,
        final: { available: true, value: CANARY.answer, omissions: [] },
      }),
    ],
  });
  const { details } = await openAgent(page, {
    tools: [tool("look_up_record"), tool("find_records")],
    log,
    script: {
      views: [
        succeeded(
          { ...OUTPUT, turns: 3 },
          { side_effect: "non_idempotent", duration_ms: 4100 },
        ),
      ],
    },
  });
  await keyShapedTurnOne(page);
  const pane = await runOnce(page, details);
  await pane.getByRole("button", { name: "Keep as test data" }).click();
  const kept = page.locator(".toast").filter({
    hasText: "Kept the answer and 2 of 3 turns as test data.",
  });
  await kept.getByRole("button", { name: "Add turn 1" }).click();
  const answer = details.dialog.locator("weave-agent-answer-editor");
  const turns = answer.getByRole("region", { name: /^Turn \d+$/ });
  await expect(turns).toHaveCount(3);
  // The added turn comes first, focused to fill in; the kept turn follows it.
  await expect(turns.nth(0)).toContainText("look_up_record");
  await expect(turns.nth(1)).toContainText("find_records");
  await expect(turns.nth(2)).toContainText("Final answer");
  expect(
    await turns
      .nth(0)
      .evaluate((turn) => turn.contains(document.activeElement)),
  ).toBe(true);
});

/** The line Keep's toast and Test answer give turn 1, whose arguments look like a key. */
const TURN_ONE_LEFT_OUT =
  "look_up_record, turn 1 · Left out: these arguments hold text that looks like a key or a token.";

/** Keep as test data with turn 1 left out, its toast dismissed, then Test answer opened from Output. */
async function keptThenTestAnswer(page: Page) {
  const { details } = await openAgent(page);
  await keyShapedTurnOne(page);
  const pane = await runOnce(page, details);
  await pane.getByRole("button", { name: "Keep as test data" }).click();
  const kept = page.locator(".toast").filter({
    hasText: "Kept the answer and 1 of 2 turns as test data.",
  });
  await kept.getByRole("button", { name: "Dismiss notification" }).click();
  await expect(kept).toHaveCount(0);
  await pane.getByRole("button", { name: "Edit test answer" }).click();
  const answer = details.dialog.locator("weave-agent-answer-editor");
  await expect(answer.locator(".sd-pane-title")).toHaveText("Test answer");
  return {
    details,
    answer,
    notice: answer.getByRole("region", {
      name: `Left out when kept from run ${RUN_ID.slice(0, 8)}`,
    }),
    turns: answer.getByRole("region", { name: /^Turn \d+$/ }),
  };
}

for (const size of [
  { width: 1440, height: 900 },
  { width: 360, height: 640 },
])
  test(`at ${size.width} px, after Keep's toast, Test answer names the turn Keep left out, and its Add turn 1 puts a turn there`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(size);
    // The platform answers 404 for a draft's Studio document until one is
    // saved, and the browser logs that answer; any other failed request and
    // every error of the page's code fail the test.
    const errors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error" && !draftDocumentNotFound(message))
        errors.push(`${message.text()} ${message.location().url}`);
    });
    const { answer, notice, turns } = await keptThenTestAnswer(page);
    await expect(notice.locator("li")).toHaveText([TURN_ONE_LEFT_OUT]);
    const add = notice.getByRole("button", { name: "Add turn 1" });
    const dismiss = notice.getByRole("button", { name: "Dismiss" });
    await expect(turns).toHaveCount(1);
    for (const part of [notice, add, dismiss])
      expect(await inView(page, part)).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBeLessThanOrEqual(0);
    for (const scheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.screenshot({
        path: testInfo.outputPath(`keep-left-out-${size.width}-${scheme}.png`),
      });
    }
    // By keyboard: Add turn 1 puts a calls turn before the answer kept,
    // focused to fill in; spent, it goes, and the line stays.
    await add.focus();
    await page.keyboard.press("Enter");
    await expect(turns).toHaveCount(2);
    await expect(turns.nth(0)).toContainText("look_up_record");
    await expect(turns.nth(1)).toContainText("Final answer");
    expect(
      await turns
        .nth(0)
        .evaluate((turn) => turn.contains(document.activeElement)),
    ).toBe(true);
    await expect(add).toHaveCount(0);
    await expect(notice.locator("li")).toHaveText([TURN_ONE_LEFT_OUT]);
    await expect(answer.locator(":focus")).toHaveCount(1);
    for (const scheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.screenshot({
        path: testInfo.outputPath(
          `keep-left-out-added-${size.width}-${scheme}.png`,
        ),
      });
    }
    expect(errors).toEqual([]);
  });

for (const size of [
  { width: 360, height: 640 },
  { width: 768, height: 1024 },
])
  test(`at ${size.width} px, Test answer that names what Keep left out of the same run closes Keep's toast`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const { details } = await openAgent(page);
    await keyShapedTurnOne(page);
    const pane = await runOnce(page, details);
    await pane.getByRole("button", { name: "Keep as test data" }).click();
    const kept = page.locator(".toast").filter({
      hasText: "Kept the answer and 1 of 2 turns as test data.",
    });
    await expect(kept).toBeVisible();
    await pane.getByRole("button", { name: "Edit test answer" }).click();
    const answer = details.dialog.locator("weave-agent-answer-editor");
    const notice = answer.getByRole("region", {
      name: `Left out when kept from run ${RUN_ID.slice(0, 8)}`,
    });
    await expect(notice.locator("li")).toHaveText([TURN_ONE_LEFT_OUT]);
    // The notice says what the toast said, with Add turn 1: the toast goes
    // at once, long before its reading time, and covers nothing.
    await expect(kept).toHaveCount(0, { timeout: 2000 });
    for (const part of [
      notice.locator("h4"),
      notice.getByRole("button", { name: "Dismiss" }),
      answer.getByRole("button", { name: "Save test answer" }),
    ])
      expect(await inView(page, part)).toBe(true);
  });

test("Dismiss on what Keep left out moves focus to the first turn's toggle", async ({
  page,
}) => {
  const { answer, notice, turns } = await keptThenTestAnswer(page);
  await expect(turns).toHaveCount(1);
  // By keyboard: focus goes on to the first turn, not to the page.
  await notice.getByRole("button", { name: "Dismiss" }).focus();
  await page.keyboard.press("Enter");
  await expect(notice).toHaveCount(0);
  await expect(answer.locator(".answer-turn-toggle").first()).toBeFocused();
});

test("Dismiss on what Keep left out moves focus to Test answer's heading when there is no turn", async ({
  page,
}) => {
  const { answer, notice, turns } = await keptThenTestAnswer(page);
  await answer.getByRole("button", { name: "More actions for turn 1" }).click();
  await page.getByRole("menuitem", { name: "Remove turn" }).click();
  await expect(turns).toHaveCount(0);
  await notice.getByRole("button", { name: "Dismiss" }).focus();
  await page.keyboard.press("Enter");
  await expect(notice).toHaveCount(0);
  await expect(
    answer.getByRole("heading", { name: "Test answer", exact: true }),
  ).toBeFocused();
});

test("once the turn Add turn 1 put back is saved, Test answer keeps the line and no longer offers the turn", async ({
  page,
}) => {
  const { details, answer, notice, turns } = await keptThenTestAnswer(page);
  // The arguments typed anew hold no key: the host's check finds nothing.
  await page.route("**/studio/local/testdata/check", async (route) => {
    const data = (
      route.request().postDataJSON() as {
        testData: Record<string, Record<string, unknown> | undefined>;
      }
    ).testData;
    const entries = (["aiTurns", "pins"] as const).flatMap((section) =>
      Object.keys(data[section] ?? {}).map((key) => ({
        path: `/${section}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`,
        ok: true,
      })),
    );
    await route.fulfill({ json: { entries } });
  });
  await notice.getByRole("button", { name: "Add turn 1" }).click();
  await expect(turns).toHaveCount(2);
  await answer.getByLabel("Arguments").fill('{ "customerId": "C-1029" }');
  await answer.getByLabel("Result").fill('{ "status": "open" }');
  await answer.getByRole("button", { name: "Save test answer" }).click();
  await expect(answer).toHaveCount(0);
  await (await showOutput(details))
    .getByRole("button", { name: "Edit test answer" })
    .click();
  await expect(turns).toHaveCount(2);
  await expect(notice.locator("li")).toHaveText([TURN_ONE_LEFT_OUT]);
  await expect(notice.getByRole("button", { name: /^Add turn/ })).toHaveCount(
    0,
  );
  // Dismiss takes the line away for good.
  await notice.getByRole("button", { name: "Dismiss" }).click();
  await expect(notice).toHaveCount(0);
});

test("another account signing in forgets the real result, and no browser storage holds it", async ({
  page,
}) => {
  let person = "jane";
  const { details, host } = await openAgent(page, { person: () => person });
  await (await executeIn(details, "Production")).click();
  await question(page)
    .getByRole("button", { name: "Execute in Production" })
    .click();
  const pane = await showOutput(details);
  await expect(pane.locator(".pane-answer-text")).toHaveText(CANARY.answer);
  await details.close();
  // John signs in on the same platform while Home shows.
  const finish = await signInWaiting(page, host, () =>
    page.getByRole("button", { name: "Home", exact: true }).click(),
  );
  person = "john";
  await finish();
  await holdsNoCanary(page, "after another account signed in");
  await page.getByRole("button", { name: /^Continue editing/ }).click();
  await new CanvasPage(page).ready();
  await details.open("assistant");
  const after = await showOutput(details);
  await expect(after.locator(".pane-real-tag")).toHaveCount(0);
  await expect(after).not.toContainText(CANARY.answer);
});

for (const size of [
  { width: 1440, height: 900, rows: 40 },
  { width: 360, height: 640, rows: 44 },
])
  test(`at ${size.width}×${size.height} the question with nine tools shows every sentence and both answers`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    const names = [
      "look_up_record",
      "find_records",
      "list_owners",
      "read_history",
      "read_notes",
      "read_calendar",
      "read_orders",
      "read_invoices",
      "read_contacts",
    ];
    const { details } = await openAgent(page, { tools: names.map(tool) });
    await (await executeIn(details, "Production")).click();
    const asked = question(page);
    await expect(asked).toBeVisible();
    // The list scrolls by itself, a named tab stop.
    const list = asked.getByRole("region", {
      name: "Tools the model may call, 9 tools",
    });
    await expect(list).toBeVisible();
    await expect(asked).toContainText("9 tools");
    // The description reads three tools by name, then how many more.
    await expect(asked).toHaveAccessibleDescription(
      / The model may call 9 tools: look_up_record, find_records, list_owners and 6 more\. /,
    );
    expect(
      await list.evaluate((e) => e.scrollHeight > e.clientHeight + 1),
    ).toBe(true);
    const row = await list.getByRole("listitem").first().boundingBox();
    expect(Math.round(row!.height)).toBeGreaterThanOrEqual(size.rows);
    for (const part of [
      asked.locator("h2"),
      asked.getByText("This calls large-1", { exact: false }),
      asked.getByText("The model decides what to send", { exact: false }),
      asked.getByText("People who can read runs", { exact: false }),
      asked.getByText("The agent gets 6 turns", { exact: false }),
      asked.getByText("A test starts with an empty conversation", {
        exact: false,
      }),
      asked.getByRole("button", { name: "Cancel" }),
      asked.getByRole("button", { name: "Execute in Production" }),
    ])
      expect(await inView(page, part), await part.textContent()).toBe(true);
    // Nothing hides under the sticky title: the question itself never scrolls.
    expect(
      await asked.evaluate((e) => e.scrollHeight - e.clientHeight),
    ).toBeLessThanOrEqual(1);
    await page.screenshot({
      path: testInfo.outputPath(`nine-tools-${size.width}.png`),
    });
    // ↓ scrolls the list once it has focus.
    await list.focus();
    await page.keyboard.press("ArrowDown");
    await expect
      .poll(() => list.evaluate((e) => e.scrollTop))
      .toBeGreaterThan(0);
    if (size.width < 600) {
      // On a phone, Execute over Cancel, at full width.
      const execute = (await asked
        .getByRole("button", { name: "Execute in Production" })
        .boundingBox())!;
      const cancel = (await asked
        .getByRole("button", { name: "Cancel" })
        .boundingBox())!;
      expect(execute.y).toBeLessThan(cancel.y);
      expect(Math.round(execute.height)).toBeGreaterThanOrEqual(44);
      expect(Math.round(execute.width)).toBe(Math.round(cancel.width));
    }
  });

for (const size of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
])
  test(`at ${size.width} px the question and the result fit the window`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(size);
    const { details } = await openAgent(page);
    /** No sideways scroll; a picture for the design review (Studio has one theme). */
    const look = async (name: string) => {
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
      ).toBeLessThanOrEqual(0);
      await page.screenshot({
        path: testInfo.outputPath(`${name}-${size.width}.png`),
      });
    };
    await (await executeIn(details, "Production")).click();
    const asked = question(page);
    await expect(asked.getByRole("button", { name: "Cancel" })).toBeFocused();
    expect(
      await inView(
        page,
        asked.getByRole("button", { name: "Execute in Production" }),
      ),
    ).toBe(true);
    await look("question");
    await asked.getByRole("button", { name: "Execute in Production" }).click();
    const pane = await showOutput(details);
    await expect(pane.locator(".pane-usage")).toBeVisible();
    await look("result");
  });

for (const size of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`at ${size.width} px Keep's toast with Add turn 1 fits the window, and Add turn 1 is reached by keyboard`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(size);
    const { details } = await openAgent(page);
    await keyShapedTurnOne(page);
    const pane = await runOnce(page, details);
    await pane.getByRole("button", { name: "Keep as test data" }).click();
    const kept = page.locator(".toast").filter({
      hasText: "Kept the answer and 1 of 2 turns as test data.",
    });
    const add = kept.getByRole("button", { name: "Add turn 1" });
    const undo = kept.getByRole("button", { name: "Undo" });
    await expect(add).toBeVisible();
    for (const part of [kept, add, undo])
      expect(await inView(page, part)).toBe(true);
    // Side by side or stacked, the two never overlap.
    const [a, u] = [(await add.boundingBox())!, (await undo.boundingBox())!];
    expect(
      a.x + a.width <= u.x + 0.5 ||
        u.x + u.width <= a.x + 0.5 ||
        a.y + a.height <= u.y + 0.5 ||
        u.y + u.height <= a.y + 0.5,
    ).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBeLessThanOrEqual(0);
    await page.screenshot({
      path: testInfo.outputPath(`keep-add-turn-${size.width}.png`),
    });
    // Tab from where Keep left focus goes through step details to the
    // toast's buttons after its last control; Enter presses Add turn 1.
    for (
      let presses = 0;
      presses < 200 &&
      !(await add.evaluate((button) => button === document.activeElement));
      presses++
    )
      await page.keyboard.press("Tab");
    await expect(add).toBeFocused();
    await page.keyboard.press("Enter");
    const answer = details.dialog.locator("weave-agent-answer-editor");
    await expect(
      answer.getByRole("region", { name: /^Turn \d+$/ }),
    ).toHaveCount(2);
    await page.screenshot({
      path: testInfo.outputPath(`add-turn-opened-${size.width}.png`),
    });
  });

  test(`at ${size.width} px the notice without permission to read runs and the answer kept for the session fit the window`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(size);
    const { details } = await openAgent(page, { capabilities: NO_RUN_READ });
    const pane = await runOnce(page, details);
    const notice = pane.locator(".pane-no-read");
    const offer = notice.getByText(NO_READ_OFFER);
    await offer.scrollIntoViewIfNeeded();
    for (const part of [offer, notice.getByRole("button")])
      expect(await inView(page, part)).toBe(true);
    expect(
      await notice.evaluate((e) => e.scrollWidth - e.clientWidth),
    ).toBeLessThanOrEqual(0);
    await page.screenshot({
      path: testInfo.outputPath(`no-read-offer-${size.width}.png`),
    });
    await notice.getByRole("button", { name: "Keep the answer only" }).click();
    const lines = pane.locator(".session-only-notice");
    await expect(lines).toContainText(
      "Without permission to read runs in Production, Studio can't save it as test data.",
    );
    await lines.scrollIntoViewIfNeeded();
    expect(await inView(page, lines)).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`no-read-kept-${size.width}.png`),
    });
  });
}
