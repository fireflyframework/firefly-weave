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
// An AI agent's Test answer: Execute step stops where the agent needs an
// answer, says so in one sentence, and its one action opens Test answer on
// the row that gives it; Save test answer keeps the turns and every call's
// result, and the next Execute goes on. Executions and the check of test
// data use the repository's real Python code. With STUDIO_ANSWER_SCENES set
// to a folder, it also captures each state at the critique's four sizes.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { openStoredWorkflow } from "./canvas-po";
import {
  fresh,
  openDraft,
  testData as platformTestData,
} from "./connected-test-data-po";
import { routeTestDataCheck } from "./support";
import { executeButton, executions } from "./execute-po";
import {
  hasPython,
  hostChecksTestData,
  localAuthoring,
  type LocalCalls,
} from "./local-authoring";
import { StepDetailsPage } from "./step-details-po";
import { showParameters } from "./step-geometry";
import { showOutput } from "./step-tests-po";

test.skip(!hasPython, "needs the repository's Python environment");

const LIMITS = {
  maxIterations: 6,
  maxToolCalls: 12,
  parallelToolCalls: 4,
  maxTotalTokens: 60000,
  timeoutSeconds: 900,
  onToolError: "return_to_model",
};
const ASK_LEAD = {
  name: "ask_lead",
  description: "Asks a lead a question and waits for the answer.",
  human: {
    questionSchema: {
      type: "object",
      properties: { question: { type: "string", maxLength: 1000 } },
      required: ["question"],
      additionalProperties: false,
    },
    formSchema: {
      type: "object",
      properties: { answer: { type: "string", maxLength: 1000 } },
      required: ["answer"],
      additionalProperties: false,
    },
    assignment: "leads",
  },
};
const agent = (
  tools: unknown[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> => ({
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
  ...extra,
});
const workflow = (step: Record<string, unknown>) =>
  stringify({
    apiVersion: "weave/v1alpha1",
    kind: "Workflow",
    metadata: { name: "answers", version: "1.0.0" },
    spec: {
      inputSchema: {
        type: "object",
        properties: { message: { type: "string" } },
      },
      outputSchema: {},
      connections: {
        ai: { connector: "weave-agentic-provider@1.0.0", required: true },
      },
      llmProfiles: {
        assistant: {
          provider: "openai-chat",
          model: "qwen3:4b",
          options: { max_tokens: 1024 },
          outputSchema: { type: "string", maxLength: 20000 },
        },
      },
      steps: [step],
      output: { literal: null },
    },
  });
/** A reviewed ask_lead: each call waits for leads before the question goes out. */
const REVIEWED = agent([{ ...ASK_LEAD, approval: "required" }], {
  review: {
    assignment: "leads",
    expirySeconds: 86400,
    distinctReviewer: false,
  },
});

const editor = (details: StepDetailsPage): Locator =>
  details.dialog.locator("weave-agent-answer-editor");
const said = (details: StepDetailsPage): Locator =>
  details.dialog.locator('p.sr-only[aria-live="polite"]').first();

async function opened(
  page: Page,
  step: Record<string, unknown>,
  testData: Record<string, unknown> | null = null,
  source = workflow(step),
): Promise<{ details: StepDetailsPage; calls: LocalCalls[] }> {
  const id = `answers-${test.info().testId}`;
  if (testData)
    await page.addInitScript(
      ({ key, value }) => {
        if (!localStorage.getItem(key)) localStorage.setItem(key, value);
      },
      {
        key: `local:weave.localDraft.${id}.testData`,
        value: JSON.stringify({
          schemaVersion: 1,
          kind: "weave.studio/testData",
          updatedAt: "2026-11-30T10:00:00Z",
          ...testData,
        }),
      },
    );
  await openStoredWorkflow(page, { id, source });
  const calls = await localAuthoring(page);
  await hostChecksTestData(page);
  const details = new StepDetailsPage(page);
  await details.open(String(step.id));
  return { details, calls };
}
/** Presses Execute step (on Parameters, where a phone shows one pane) and waits for the simulator's answer. */
async function execute(page: Page, details: StepDetailsPage, status = 200) {
  await expect(editor(details)).toHaveCount(0);
  const run = executeButton(details.dialog);
  if (!(await run.isVisible())) await showParameters(page, details.dialog);
  const answered = page.waitForResponse("**/studio/local/debug/execute");
  await run.click();
  expect((await answered).status()).toBe(status);
}
/**
 * Whether the element shows whole: inside the window, with nothing (a sticky
 * bar) painted over its top or bottom edge.
 */
const wholeOnScreen = (target: Locator) =>
  target.evaluate((element) => {
    const box = element.getBoundingClientRect();
    if (box.top < 0 || box.bottom > innerHeight) return false;
    const x = box.left + box.width / 2;
    return [box.top + 1, box.bottom - 1].every((y) => {
      const hit = document.elementFromPoint(x, y);
      return !!hit && element.contains(hit);
    });
  });
const lastScripts = (calls: LocalCalls[]) =>
  (executions(calls).at(-1)!.body as { scripts: Record<string, unknown> })
    .scripts;
/**
 * Holds the host's check of test data until `release`, counting the checks
 * that ask about the agent's turns; a released check goes on to the real one.
 */
async function holdCheck(page: Page) {
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  const asked: string[] = [];
  await page.route("**/studio/local/testdata/check", async (route) => {
    const body = route.request().postData() ?? "";
    if (body.includes("aiTurns")) asked.push(body);
    await held;
    await route.fallback();
  });
  return { release, asked };
}

test.describe("an AI agent's Test answer", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test("with no turns, Execute says so, and Generate a sample fills Test answer, which Save keeps for the next Execute", async ({
    page,
  }) => {
    const { details, calls } = await opened(page, agent([ASK_LEAD]));
    await execute(page, details);
    const pane = await showOutput(details);
    await expect(pane.locator(".pane-agent-stop")).toContainText(
      "assistant has no test answer.",
    );
    await expect(pane.locator(".pane-agent-stop")).toContainText(
      "Say what the model does, turn by turn.",
    );
    await pane.getByRole("button", { name: "Generate a sample" }).click();

    // One turn calls the tool with its required fields; the last answers.
    const answer = editor(details);
    await expect(answer.locator(".sd-pane-title")).toHaveText("Test answer");
    const turns = answer.getByRole("region", { name: /^Turn \d+$/ });
    await expect(turns).toHaveCount(2);
    await expect(turns.nth(0)).toContainText("ask_lead");
    await expect(answer.getByLabel("Arguments")).toHaveValue(
      '{ "question": "Sample question" }',
    );
    await expect(answer.getByLabel("The person's answer")).toHaveValue(
      '{ "answer": "Sample answer" }',
    );
    await expect(turns.nth(1)).toContainText("Final answer");

    await answer.getByRole("button", { name: "Save test answer" }).click();
    await expect(answer).toHaveCount(0);
    await expect(executeButton(details.dialog)).toBeFocused();
    await expect(said(details)).toHaveText("Test answer saved.");

    // The next Execute sends the turns and the call's result, and finishes.
    await execute(page, details);
    const scripts = lastScripts(calls);
    expect(scripts["aiTurns"]).toEqual({
      assistant: {
        turns: [
          {
            toolCalls: [
              {
                name: "ask_lead",
                arguments: { question: "Sample question" },
              },
            ],
          },
          { final: "Sample answer." },
        ],
        source: "manual",
      },
    });
    await expect(pane.locator(".pane-agent-stop")).toHaveCount(0);
    await expect(pane.locator(".pane-notice")).toHaveCount(0);
  });

  test("a question with no answer opens Test answer on the person's answer of that call", async ({
    page,
  }) => {
    // Turns kept elsewhere that call ask_lead and answer, without the person's answer.
    const { details } = await opened(page, agent([ASK_LEAD]), {
      aiTurns: {
        assistant: {
          turns: [
            {
              toolCalls: [
                { name: "ask_lead", arguments: { question: "Close it?" } },
              ],
            },
            { final: "Done." },
          ],
        },
      },
    });
    await execute(page, details);
    const pane = await showOutput(details);
    const stop = pane.locator(".pane-agent-stop");
    await expect(stop).toContainText("ask_lead waits for an answer.");
    await expect(stop).toContainText("In a real run, leads would answer it.");
    await stop.getByRole("button", { name: "Answer ask_lead" }).click();
    const answer = editor(details);
    const person = answer.getByLabel("The person's answer");
    await expect(person).toBeFocused();
    await expect(answer).toContainText(
      "ask_lead needs a result for this call.",
    );
    await person.fill('{ "answer": "yes" }');
    await answer.getByRole("button", { name: "Save test answer" }).click();
    await expect(answer).toHaveCount(0);

    await execute(page, details);
    await expect(stop).toHaveCount(0);
    await expect(pane.locator(".pane-notice")).toHaveCount(0);
  });

  test("a turn added after a stop opened Test answer shows no problem until Save, while the stop's row keeps its own", async ({
    page,
  }) => {
    const { details } = await opened(page, agent([ASK_LEAD]), {
      aiTurns: {
        assistant: {
          turns: [
            {
              toolCalls: [
                { name: "ask_lead", arguments: { question: "Close it?" } },
              ],
            },
            { final: "Done." },
          ],
        },
      },
    });
    await execute(page, details);
    await (await showOutput(details))
      .locator(".pane-agent-stop")
      .getByRole("button", { name: "Answer ask_lead" })
      .click();
    const answer = editor(details);
    await answer.getByRole("button", { name: "Add a turn" }).click();
    const turns = answer.getByRole("region", { name: /^Turn \d+$/ });
    await expect(turns).toHaveCount(3);
    await expect(turns.nth(0)).toContainText(
      "ask_lead needs a result for this call.",
    );
    await expect(turns.nth(1).locator(".answer-problem")).toHaveCount(0);
    await answer.getByRole("button", { name: "Save test answer" }).click();
    await expect(turns.nth(1)).toContainText(
      "ask_lead needs a result for this call.",
    );
  });

  test("turns that end too soon open Test answer on a new final answer, and Add a turn starts from the tool's required fields", async ({
    page,
  }) => {
    const { details } = await opened(page, agent([ASK_LEAD]), {
      aiTurns: {
        assistant: {
          turns: [
            {
              toolCalls: [
                { name: "ask_lead", arguments: { question: "Close it?" } },
              ],
            },
          ],
        },
      },
      pins: {
        "assistant#1.1": {
          output: { answer: "yes" },
          source: "manual",
          pinnedAt: "2026-11-30T10:00:00Z",
          configHash: "fnv1a64:0000000000000001",
          contractHash: "fnv1a64:0000000000000002",
          upstreamHash: "fnv1a64:0000000000000003",
        },
      },
    });
    await execute(page, details);
    const pane = await showOutput(details);
    const stop = pane.locator(".pane-agent-stop");
    await expect(stop).toContainText(
      "The saved turns end before the agent answers.",
    );
    await stop.getByRole("button", { name: "Add turn 2" }).click();
    const answer = editor(details);
    const final = answer.getByLabel("Final answer");
    await expect(final).toBeFocused();
    await final.fill("Closed.");

    await answer.getByRole("button", { name: "Add a turn" }).click();
    await expect(said(details)).toHaveText("Turn 2 added.");
    // A new call goes before the final answer, with the tool's required fields empty.
    const turns = answer.getByRole("region", { name: /^Turn \d+$/ });
    await expect(turns).toHaveCount(3);
    await expect(turns.nth(2)).toContainText("Final answer");
    await expect(turns.nth(1).getByLabel("Arguments")).toHaveValue(
      '{ "question": "" }',
    );
  });

  test("a review waiting opens Test answer with Approve reviews ticked and in focus, and Save lets Execute go on", async ({
    page,
  }) => {
    const { details, calls } = await opened(page, REVIEWED);
    const pane = await showOutput(details);
    await pane.getByRole("button", { name: "Edit test answer" }).click();
    let answer = editor(details);
    await expect(
      answer.getByRole("checkbox", {
        name: "Approve reviews in simulated runs",
      }),
    ).not.toBeChecked();
    await answer.getByRole("button", { name: "Generate a sample" }).click();
    await answer.getByRole("button", { name: "Save test answer" }).click();
    await expect(answer).toHaveCount(0);

    await execute(page, details);
    const stop = pane.locator(".pane-agent-stop");
    await expect(stop).toContainText("ask_lead waits for a review.");
    await expect(stop).toContainText("In a real run, leads would review it.");
    await stop.getByRole("button", { name: "Approve reviews" }).click();
    answer = editor(details);
    const approve = answer.getByRole("checkbox", {
      name: "Approve reviews in simulated runs",
    });
    await expect(approve).toBeChecked();
    await expect(approve).toBeFocused();
    await answer.getByRole("button", { name: "Save test answer" }).click();
    await expect(answer).toHaveCount(0);

    await execute(page, details);
    expect(lastScripts(calls)["aiTurns"]).toMatchObject({
      assistant: { autoApprove: true },
    });
    await expect(stop).toHaveCount(0);
  });

  for (const size of [
    { width: 1440, height: 900, touch: false },
    { width: 360, height: 640, touch: false },
    { width: 768, height: 1024, touch: true },
    { width: 360, height: 640, touch: true },
  ])
    test(`with the default limits, Open Limits adds Limits and goes to Turns at ${size.width}${size.touch ? " on a touchscreen" : ""}`, async ({
      browser,
    }) => {
      const context = await browser.newContext({
        viewport: { width: size.width, height: size.height },
        hasTouch: size.touch,
      });
      const page = await context.newPage();
      const ask = {
        toolCalls: [{ name: "ask_lead", arguments: { question: "Next?" } }],
      };
      // Six turns call tools, as the default limit allows, and a seventh would.
      const pins = Object.fromEntries(
        Array.from({ length: 6 }, (_, n) => [
          `assistant#${n + 1}.1`,
          {
            output: { answer: "yes" },
            source: "manual",
            pinnedAt: "2026-11-30T10:00:00Z",
            configHash: "fnv1a64:0000000000000001",
            contractHash: "fnv1a64:0000000000000002",
            upstreamHash: "fnv1a64:0000000000000003",
          },
        ]),
      );
      const { details } = await opened(page, agent([ASK_LEAD]), {
        aiTurns: {
          assistant: {
            turns: [
              ...Array.from({ length: 7 }, () => ask),
              { final: "Done." },
            ],
          },
        },
        pins,
      });
      await expect(
        details.dialog.getByLabel("Turns", { exact: true }),
      ).toHaveCount(0);
      await execute(page, details);
      const stop = (await showOutput(details)).locator(".pane-agent-stop");
      await expect(stop).toContainText(
        "It made 6 turns without a final answer.",
      );
      await stop.getByRole("button", { name: "Open Limits" }).click();
      const turns = details.dialog.getByLabel("Turns", { exact: true });
      await expect(turns).toBeFocused();
      await expect(turns).toHaveValue("6");
      // The group's heading shows above Turns, clear of what covers the
      // form's top: the Parameters and Settings bar, and on a phone the pane
      // tabs and the sticky step header. Touch rows hold 44 px buttons.
      const heading = details.dialog
        .locator('[data-param="limits"]')
        .first()
        .getByText("Limits", { exact: true })
        .first();
      await expect(heading).toBeInViewport({ ratio: 1 });
      const top = await heading.evaluate(
        (element) => element.getBoundingClientRect().top,
      );
      const covered = await details.dialog.evaluate((dialog) =>
        Math.max(
          ...[".sd-tabs", ".sd-segments", ".sd-head"].map(
            (selector) =>
              dialog.querySelector(selector)?.getBoundingClientRect().bottom ??
              0,
          ),
        ),
      );
      expect(top).toBeGreaterThanOrEqual(covered);
      await context.close();
    });

  test("after Turns is raised, the limit stop says so and Execute step tries the new limit", async ({
    page,
  }) => {
    const ask = {
      toolCalls: [{ name: "ask_lead", arguments: { question: "Next?" } }],
    };
    const pins = Object.fromEntries(
      [1, 2, 3].map((n) => [
        `assistant#${n}.1`,
        {
          output: { answer: "yes" },
          source: "manual",
          pinnedAt: "2026-11-30T10:00:00Z",
          configHash: "fnv1a64:0000000000000001",
          contractHash: "fnv1a64:0000000000000002",
          upstreamHash: "fnv1a64:0000000000000003",
        },
      ]),
    );
    const { details } = await opened(
      page,
      agent([ASK_LEAD], { limits: { ...LIMITS, maxIterations: 2 } }),
      {
        aiTurns: {
          assistant: { turns: [ask, ask, ask, { final: "Done." }] },
        },
        pins,
      },
    );
    await execute(page, details, 422);
    const stop = (await showOutput(details)).locator(".pane-agent-stop");
    await stop.getByRole("button", { name: "Open Limits" }).click();
    const turns = details.dialog.getByLabel("Turns", { exact: true });
    // Typed as a person does, with Turns in focus.
    await expect(turns).toBeFocused();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("3");
    await page.keyboard.press("Tab");
    // The stop still explains that Execute, and says what changed since.
    await expect(stop).toContainText("The agent reached its limit of turns.");
    await expect(stop).toContainText("It made 2 turns without a final answer.");
    await expect(stop).toContainText(
      "You changed Turns to 3. Execute step to try the new limit.",
    );
    const answered = page.waitForResponse("**/studio/local/debug/execute");
    await stop.getByRole("button", { name: "Execute step" }).click();
    expect((await answered).status()).toBe(200);
    await expect(stop).toHaveCount(0);
  });

  // The run fails at the limit; a result kept for a call past it is refused.
  for (const [how, kept, status] of [
    ["fail", 2, 200],
    ["are refused with a result past it", 3, 422],
  ] as const)
    test(`turns past the limit that ${how} say the agent reached it, and Open Limits goes to Turns`, async ({
      page,
    }) => {
      const ask = {
        toolCalls: [{ name: "ask_lead", arguments: { question: "Next?" } }],
      };
      const pins = Object.fromEntries(
        Array.from({ length: kept }, (_, n) => [
          `assistant#${n + 1}.1`,
          {
            output: { answer: "yes" },
            source: "manual",
            pinnedAt: "2026-11-30T10:00:00Z",
            configHash: "fnv1a64:0000000000000001",
            contractHash: "fnv1a64:0000000000000002",
            upstreamHash: "fnv1a64:0000000000000003",
          },
        ]),
      );
      const { details } = await opened(
        page,
        agent([ASK_LEAD], { limits: { ...LIMITS, maxIterations: 2 } }),
        {
          aiTurns: {
            assistant: { turns: [ask, ask, ask, { final: "Done." }] },
          },
          pins,
        },
      );
      await execute(page, details, status);
      const pane = await showOutput(details);
      const stop = pane.locator(".pane-agent-stop");
      await expect(stop).toContainText("The agent reached its limit of turns.");
      await expect(stop).toContainText(
        "It made 2 turns without a final answer.",
      );
      // A screen reader hears the stop's words once, from step details, and
      // no raw refusal beside them: the stop isn't a live region of its own.
      await expect(stop).not.toHaveAttribute("role", "status");
      await expect(said(details)).toHaveText(
        "The agent reached its limit of turns. It made 2 turns without a final answer.",
      );
      await expect(
        page.getByText("The simulation couldn't use this test data"),
      ).toHaveCount(0);
      await stop.getByRole("button", { name: "Open Limits" }).click();
      await expect(
        details.dialog.getByLabel("Turns", { exact: true }),
      ).toBeFocused();
    });

  // With Agent log chosen, the stop takes its own row above the log, whose
  // totals stay sticky below it, and Edit test answer stays reachable.
  for (const size of [
    { width: 1440, height: 900 },
    { width: 360, height: 640 },
  ])
    test(`at ${size.width} px with Agent log chosen, the limit stop sits above the log with its action, its changed-limit line and Edit test answer`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      const ask = {
        toolCalls: [{ name: "ask_lead", arguments: { question: "Next?" } }],
      };
      const pins = Object.fromEntries(
        [1, 2, 3].map((n) => [
          `assistant#${n}.1`,
          {
            output: { answer: "yes" },
            source: "manual",
            pinnedAt: "2026-11-30T10:00:00Z",
            configHash: "fnv1a64:0000000000000001",
            contractHash: "fnv1a64:0000000000000002",
            upstreamHash: "fnv1a64:0000000000000003",
          },
        ]),
      );
      const { details } = await opened(
        page,
        agent([ASK_LEAD], { limits: { ...LIMITS, maxIterations: 2 } }),
        {
          aiTurns: {
            assistant: { turns: [ask, ask, ask, { final: "Done." }] },
          },
          pins,
        },
      );
      await execute(page, details, 422);
      const pane = await showOutput(details);
      await pane.getByRole("radio", { name: "Agent log" }).click();
      const log = pane.locator("weave-agent-log");
      const head = log.locator(".al-head");
      await expect(log.locator(".al-turns")).toBeVisible();
      const stop = pane.locator(".pane-agent-stop");
      await expect(stop).toBeVisible();
      await expect(stop).toContainText("The agent reached its limit of turns.");
      // Its own row, above the log's totals.
      const box = (await stop.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(
        (await head.boundingBox())!.y,
      );
      const pencil = pane.getByRole("button", { name: "Edit test answer" });
      await expect(pencil).toBeVisible();

      // The turns, open, scroll past: the totals stick, and nothing covers them.
      await expect(
        log.getByRole("button", { name: "Collapse all" }),
      ).toBeVisible();
      await head.evaluate((element) => {
        let scroller = element.parentElement;
        while (
          scroller &&
          !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
        )
          scroller = scroller.parentElement;
        scroller?.scrollBy(0, 2000);
      });
      const stuck = (await head.boundingBox())!;
      expect((await stop.boundingBox())!.y + box.height).toBeLessThanOrEqual(
        stuck.y + 1,
      );
      const covered = await head.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const hit = document.elementFromPoint(
          rect.x + rect.width / 2,
          rect.y + rect.height / 2,
        );
        return !hit || !element.contains(hit);
      });
      expect(covered).toBe(false);

      // Its action works from the log, and its changed-limit line shows there.
      await stop.getByRole("button", { name: "Open Limits" }).click();
      await expect(
        details.dialog.getByLabel("Turns", { exact: true }),
      ).toBeFocused();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("3");
      await page.keyboard.press("Tab");
      await showOutput(details);
      await expect(log.locator(".al-turns")).toBeVisible();
      await expect(stop).toContainText(
        "You changed Turns to 3. Execute step to try the new limit.",
      );
      await expect(
        stop.getByRole("button", { name: "Execute step" }),
      ).toBeVisible();

      // Edit test answer opens Test answer; Cancel brings focus back to it.
      await pencil.click();
      const answer = editor(details);
      await expect(answer.locator(".sd-pane-title")).toHaveText("Test answer");
      await answer.getByRole("button", { name: "Cancel" }).click();
      await expect(answer).toHaveCount(0);
      await expect(log.locator(".al-turns")).toBeVisible();
      await expect(pencil).toBeFocused();
    });

  // A phone shows one pane at a time and keeps where each was scrolled: back
  // on Output after Open Limits and a new Turns, the stop shows where it was
  // left, its changed-limit line and Execute step whole.
  test.describe("on a 360 px touchscreen", () => {
    test.use({ hasTouch: true });
    test("Output opens where it was left after Open Limits, with the stop's changed-limit line and Execute step in view, in the data view and the agent log", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 360, height: 640 });
      const ask = {
        toolCalls: [{ name: "ask_lead", arguments: { question: "Next?" } }],
      };
      const pins = Object.fromEntries(
        [1, 2, 3].map((n) => [
          `assistant#${n}.1`,
          {
            output: { answer: "yes" },
            source: "manual",
            pinnedAt: "2026-11-30T10:00:00Z",
            configHash: "fnv1a64:0000000000000001",
            contractHash: "fnv1a64:0000000000000002",
            upstreamHash: "fnv1a64:0000000000000003",
          },
        ]),
      );
      const { details } = await opened(
        page,
        agent([ASK_LEAD], { limits: { ...LIMITS, maxIterations: 2 } }),
        {
          aiTurns: {
            assistant: { turns: [ask, ask, ask, { final: "Done." }] },
          },
          pins,
        },
      );
      await execute(page, details, 422);
      const pane = await showOutput(details);
      // The views and the search share one row on a phone.
      const top = async (locator: Locator) => (await locator.boundingBox())!.y;
      expect(
        Math.abs(
          (await top(pane.getByRole("button", { name: "Search output" }))) -
            (await top(pane.getByRole("radiogroup", { name: "Output view" }))),
        ),
      ).toBeLessThan(8);
      const stop = pane.locator(".pane-agent-stop");
      const turns = details.dialog.getByLabel("Turns", { exact: true });
      // A finger taps where the tab is: Playwright's own tap would first
      // scroll the sticky tab "into view" and move the pane being left.
      const tap = async (name: string) => {
        const box = (await details.dialog
          .getByRole("tablist", { name: "Step details panes" })
          .getByRole("tab", { name, exact: true })
          .boundingBox())!;
        await page.touchscreen.tap(
          box.x + box.width / 2,
          box.y + box.height / 2,
        );
      };
      const changedTo = async (value: string) => {
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.type(value);
        await page.keyboard.press("Tab");
        await tap("Output");
        const line = stop.getByText(
          `You changed Turns to ${value}. Execute step to try the new limit.`,
        );
        await expect(line).toBeVisible();
        await expect.poll(() => wholeOnScreen(line)).toBe(true);
        await expect
          .poll(() =>
            wholeOnScreen(stop.getByRole("button", { name: "Execute step" })),
          )
          .toBe(true);
      };
      // The data view: Open Limits scrolls Parameters to Turns.
      await stop.getByRole("button", { name: "Open Limits" }).click();
      await expect(turns).toBeFocused();
      await changedTo("3");
      // The agent log: Parameters shows again at Turns, where it was left.
      await pane.getByRole("radio", { name: "Agent log" }).click();
      await tap("Parameters");
      await expect(turns).toBeInViewport({ ratio: 1 });
      await turns.tap();
      await changedTo("4");
    });

    test("a rename and its Undo keep where Output was left", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 360, height: 640 });
      const { details } = await opened(page, agent([ASK_LEAD]));
      const sheet = details.dialog.locator(".sd-panes");
      const offset = () => sheet.evaluate((element) => element.scrollTop);
      // A finger taps the tab where it is, so nothing scrolls the pane left.
      const tap = async (name: string) => {
        const tab = details.dialog
          .getByRole("tablist", { name: "Step details panes" })
          .getByRole("tab", { name, exact: true });
        const box = (await tab.boundingBox())!;
        await page.touchscreen.tap(
          box.x + box.width / 2,
          box.y + box.height / 2,
        );
        await expect(tab).toHaveAttribute("aria-selected", "true");
      };
      await tap("Output");
      await sheet.evaluate((element) => element.scrollTo(0, 240));
      await expect.poll(offset).toBe(240);
      await tap("Parameters");
      await details.dialog
        .getByRole("button", { name: "Rename assistant" })
        .click();
      await details.dialog
        .getByRole("textbox", { name: "Step name" })
        .fill("helper");
      await page.keyboard.press("Enter");
      await expect(details.dialogFor("helper")).toBeVisible();
      await tap("Output");
      await expect.poll(offset).toBe(240);
      await tap("Parameters");
      await page.keyboard.press("ControlOrMeta+z");
      await expect(details.dialogFor("assistant")).toBeVisible();
      await tap("Output");
      await expect.poll(offset).toBe(240);
    });

    test("a step renamed to the name the first step gave up keeps its Output offset to itself", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 360, height: 640 });
      const first = agent([ASK_LEAD]);
      const source = parse(workflow(first));
      source.spec.steps.push({ ...first, id: "reviewer" });
      const { details } = await opened(page, first, null, stringify(source));
      const sheet = details.dialog.locator(".sd-panes");
      const offset = () => sheet.evaluate((element) => element.scrollTop);
      // A finger taps the tab where it is, so nothing scrolls the pane left.
      const tap = async (name: string) => {
        const tab = details.dialog
          .getByRole("tablist", { name: "Step details panes" })
          .getByRole("tab", { name, exact: true });
        const box = (await tab.boundingBox())!;
        await page.touchscreen.tap(
          box.x + box.width / 2,
          box.y + box.height / 2,
        );
        await expect(tab).toHaveAttribute("aria-selected", "true");
      };
      const rename = async (from: string, to: string) => {
        await tap("Parameters");
        await details.dialog
          .getByRole("button", { name: `Rename ${from}` })
          .click();
        await details.dialog
          .getByRole("textbox", { name: "Step name" })
          .fill(to);
        await page.keyboard.press("Enter");
        await expect(details.dialogFor(to)).toBeVisible();
      };
      const go = async (name: "Previous step" | "Next step", to: string) => {
        await details.dialog.getByRole("button", { name, exact: true }).click();
        await expect(details.dialogFor(to)).toBeVisible();
      };
      await rename("assistant", "helper");
      await go("Next step", "reviewer");
      await tap("Output");
      await sheet.evaluate((element) => element.scrollTo(0, 240));
      await expect.poll(offset).toBe(240);
      // The second step takes the name the first one gave up.
      await rename("reviewer", "assistant");
      await tap("Output");
      await expect.poll(offset).toBe(240);
      await tap("Parameters");
      // Back on the first step, its Output opens at its top. The offset is
      // set in the render that selects the tab, so one read is enough.
      await go("Previous step", "helper");
      await tap("Output");
      expect(await offset()).toBe(0);
    });
  });

  // A touch tablet's data pane can't fit an agent's four views and the
  // search on one row: the search ends the row of Pin, Edit test answer and
  // More under the views, in every view, and nothing takes a row of its own.
  test.describe("on a 768 px touchscreen", () => {
    test.use({ hasTouch: true });
    test("an agent's Output puts its search after its actions, on the row under its views", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 768, height: 1024 });
      const { details } = await opened(page, agent([ASK_LEAD]));
      const pane = await showOutput(details);
      const box = async (locator: Locator) => (await locator.boundingBox())!;
      for (const view of ["Schema", "Agent log"]) {
        await pane.getByRole("radio", { name: view }).click();
        const views = await box(
          pane.getByRole("radiogroup", { name: "Output view" }),
        );
        const search = await box(
          pane.getByRole("button", { name: "Search output" }),
        );
        const more = await box(
          pane.getByRole("button", { name: "More output actions" }),
        );
        const edit = await box(
          pane.getByRole("button", { name: "Edit test answer" }),
        );
        expect(search.y).toBeGreaterThanOrEqual(views.y + views.height - 1);
        expect(Math.abs(search.y - more.y)).toBeLessThan(2);
        expect(Math.abs(search.y - edit.y)).toBeLessThan(2);
        expect(search.x - (more.x + more.width)).toBeCloseTo(8, 0);
        expect(search.width).toBeGreaterThanOrEqual(44);
        if (view === "Agent log") {
          // The log starts right under that row: no row of actions between.
          const log = await box(pane.locator("weave-agent-log"));
          expect(log.y - (search.y + search.height)).toBeLessThan(44);
        }
      }
    });

    // Items that fit by less than a pixel share the row: the room is
    // measured with its fractions, as the items are (browser zoom).
    test("an agent's Output keeps its views and search on one row when they fit by a fraction of a pixel", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 768, height: 1024 });
      const { details } = await opened(page, agent([ASK_LEAD]));
      const pane = await showOutput(details);
      const head = pane.locator(".sd-pane-head");
      // Before: the four views and the search don't fit, so the actions
      // joined the search on the row under the views.
      await expect(
        head.getByRole("group", { name: "Output actions" }),
      ).toBeVisible();
      // The views narrow to a quarter-pixel width, and the header's content
      // is exactly as wide as the views, the gap and the search.
      const rounded = await head.evaluate((element) => {
        const style = getComputedStyle(element);
        const gap = parseFloat(style.columnGap);
        const search = element
          .querySelector(".pane-search-toggle")!
          .getBoundingClientRect().width;
        const views = 200.25;
        const css = document.createElement("style");
        css.textContent = `
          .step-details .sd-pane-head:has(> .pane-views.compact) {
            box-sizing: content-box;
            width: ${views + gap + search}px;
          }
          .step-details .pane-views.compact { width: ${views}px; }`;
        document.head.append(css);
        const room =
          element.clientWidth -
          parseFloat(style.paddingInlineStart) -
          parseFloat(style.paddingInlineEnd);
        return room < views + gap + search;
      });
      // Whole pixels would have lost the quarter and wrapped them.
      expect(rounded).toBe(true);
      await expect(
        head.getByRole("group", { name: "Output actions" }),
      ).toHaveCount(0);
      const top = async (locator: Locator) => (await locator.boundingBox())!.y;
      expect(
        Math.abs(
          (await top(pane.getByRole("button", { name: "Search output" }))) -
            (await top(pane.getByRole("radiogroup", { name: "Output view" }))),
        ),
      ).toBeLessThan(8);
    });

    // A step that isn't an agent keeps its title and three labeled views,
    // which share a tablet's row with the search until the text grows.
    const CHECK = {
      id: "check-customer",
      kind: "transform",
      value: { ref: "/input" },
    };
    const transform = stringify({
      apiVersion: "weave/v1alpha1",
      kind: "Workflow",
      metadata: { name: "answers", version: "1.0.0" },
      spec: {
        inputSchema: {
          type: "object",
          properties: { message: { type: "string" } },
        },
        outputSchema: {},
        steps: [CHECK],
        output: { literal: null },
      },
    });
    const ORDER = {
      input: { value: { message: "Where is order 1042?" }, source: "manual" },
    };
    // WCAG 1.4.12's text spacing: a person's own style for the page.
    const SPACING =
      "* { letter-spacing: 0.12em !important; word-spacing: 0.16em !important; line-height: 1.5 !important; }";
    const outputRow = async (pane: Locator) => {
      const box = async (locator: Locator) => (await locator.boundingBox())!;
      return {
        views: await box(pane.getByRole("radiogroup", { name: "Output view" })),
        search: await box(pane.getByRole("button", { name: "Search output" })),
        more: await box(
          pane.getByRole("button", { name: "More output actions" }),
        ),
      };
    };

    test("a transform's Output, wrapped by larger text spacing, ends the row under its views with More, then search 8 px after it", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 768, height: 1024 });
      await page.addInitScript((css) => {
        const add = () =>
          document.head.append(
            Object.assign(document.createElement("style"), {
              textContent: css,
            }),
          );
        if (document.head) add();
        else document.addEventListener("DOMContentLoaded", add);
      }, SPACING);
      const { details } = await opened(page, CHECK, ORDER, transform);
      await execute(page, details);
      const pane = await showOutput(details);
      await expect(
        pane.locator(".sd-pane-head").getByRole("group", {
          name: "Output actions",
        }),
      ).toBeVisible();
      const { views, search, more } = await outputRow(pane);
      expect(search.y).toBeGreaterThanOrEqual(views.y + views.height - 1);
      expect(Math.abs(search.y - more.y)).toBeLessThan(2);
      expect(search.x - (more.x + more.width)).toBeCloseTo(8, 0);
    });

    test("a transform's Output measures its row again when its views narrow after it shows, as a late web font makes them", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 768, height: 1024 });
      // Wider words in the header only, as in a fallback font.
      await page.addInitScript(() => {
        const add = () =>
          document.head.append(
            Object.assign(document.createElement("style"), {
              id: "fallback-font",
              textContent:
                "weave-output-pane .sd-pane-head * { letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }",
            }),
          );
        if (document.head) add();
        else document.addEventListener("DOMContentLoaded", add);
      });
      const { details } = await opened(page, CHECK, ORDER, transform);
      await execute(page, details);
      const pane = await showOutput(details);
      const head = pane.locator(".sd-pane-head");
      // Before: the views and the search don't fit, so the actions joined
      // the search on the row under the views.
      await expect(
        head.getByRole("group", { name: "Output actions" }),
      ).toBeVisible();
      // The web font swaps in: the views narrow, and the header keeps its
      // two rows, so nothing else draws the pane again.
      await page.evaluate(() =>
        document.getElementById("fallback-font")!.remove(),
      );
      await expect(
        head.getByRole("group", { name: "Output actions" }),
      ).toHaveCount(0);
      const top = async (locator: Locator) => (await locator.boundingBox())!.y;
      expect(
        Math.abs(
          (await top(pane.getByRole("button", { name: "Search output" }))) -
            (await top(pane.getByRole("radiogroup", { name: "Output view" }))),
        ),
      ).toBeLessThan(8);
    });
  });

  test("with Agent log chosen, what Keep as test data can't do yet shows above the log", async ({
    page,
  }) => {
    const { details } = await opened(page, agent([ASK_LEAD]));
    const pane = await showOutput(details);
    await pane.getByRole("radio", { name: "Agent log" }).click();
    const log = pane.locator("weave-agent-log");
    await expect(log).toContainText("The test answer has no turns.");
    // Not ready yet (aria-disabled), it still answers a press with why.
    const keep = pane.getByRole("button", { name: "Keep as test data" });
    await expect(keep).toHaveAttribute("aria-disabled", "true");
    await keep.focus();
    await page.keyboard.press("Enter");
    const said = pane.locator(".pane-problem");
    await expect(said).toHaveAttribute("role", "alert");
    await expect(said).toHaveText(
      "Set test output or generate a sample to pin it.",
    );
    const box = (await said.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(
      (await log.boundingBox())!.y,
    );
  });

  test("when Save names a problem, its field takes focus and the sentence under it is in view", async ({
    page,
  }) => {
    // On a phone the sheet scrolls and the footer, with Approve reviews over
    // its buttons, sticks over its end.
    await page.setViewportSize({ width: 360, height: 640 });
    const { details } = await opened(page, REVIEWED);
    await (await showOutput(details))
      .getByRole("button", { name: "Edit test answer" })
      .click();
    const answer = editor(details);
    await answer.getByRole("button", { name: "Add a turn" }).click();
    await answer.getByRole("button", { name: "Save test answer" }).click();
    await expect(answer.getByLabel("The person's answer")).toBeFocused();
    const line = answer.getByText("ask_lead needs a result for this call.");
    await expect(line).toBeInViewport({ ratio: 1 });
    const bottom = await line.evaluate(
      (element) => element.getBoundingClientRect().bottom,
    );
    const footer = await answer
      .locator(".answer-foot")
      .evaluate((element) => element.getBoundingClientRect().top);
    expect(bottom).toBeLessThanOrEqual(footer);
  });

  test("on a phone, a new turn's choice of what the model does keeps each word on one line", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    const { details } = await opened(page, agent([ASK_LEAD]));
    await (await showOutput(details))
      .getByRole("button", { name: "Edit test answer" })
      .click();
    const answer = editor(details);
    await answer.getByRole("button", { name: "Add a turn" }).click();
    for (const name of ["Calls tools", "Final answer"]) {
      const lines = await answer
        .getByRole("radio", { name })
        .evaluate((button) => {
          const range = document.createRange();
          range.selectNodeContents(button);
          return new Set(
            [...range.getClientRects()].map((rect) => Math.round(rect.top)),
          ).size;
        });
      expect(lines, name).toBe(1);
    }
  });

  test("one line of JSON sits in the middle of its field", async ({ page }) => {
    const { details } = await opened(page, agent([ASK_LEAD]));
    await (await showOutput(details))
      .getByRole("button", { name: "Edit test answer" })
      .click();
    const answer = editor(details);
    await answer.getByRole("button", { name: "Generate a sample" }).click();
    for (const label of ["Arguments", "The person's answer", "Final answer"]) {
      const [top, bottom, height, line] = await answer
        .getByLabel(label)
        .evaluate((field) => {
          const style = getComputedStyle(field);
          return [
            parseFloat(style.paddingTop),
            parseFloat(style.paddingBottom),
            field.getBoundingClientRect().height,
            parseFloat(style.lineHeight),
          ];
        });
      expect(Math.abs(top! - bottom!), label).toBeLessThanOrEqual(1);
      expect(height, label).toBeLessThanOrEqual(37);
      expect(
        Math.abs(height! - line! - top! - bottom! - 2),
        label,
      ).toBeLessThanOrEqual(1);
    }
  });

  test("while Save is checked, the fields can't change and Cancel waits, so what is kept is what was saved", async ({
    page,
  }) => {
    const { details } = await opened(page, agent([ASK_LEAD]));
    await (await showOutput(details))
      .getByRole("button", { name: "Edit test answer" })
      .click();
    const answer = editor(details);
    await answer.getByRole("button", { name: "Generate a sample" }).click();
    const check = await holdCheck(page);
    await answer.getByRole("button", { name: "Save test answer" }).click();
    await expect.poll(() => check.asked.length).toBe(1);
    await expect(answer.getByLabel("Final answer")).not.toBeEditable();
    // Pressed while it is marked busy, as a person can: nothing closes.
    const cancel = answer.getByRole("button", { name: "Cancel" });
    await expect(cancel).toHaveAttribute("aria-disabled", "true");
    await cancel.click({ force: true });
    await expect(answer).toHaveCount(1);
    check.release();
    await expect(answer).toHaveCount(0);
    await expect(said(details)).toHaveText("Test answer saved.");
    // Opened again, it holds what Save sent.
    await (await showOutput(details))
      .getByRole("button", { name: "Edit test answer" })
      .click();
    await expect(editor(details).getByLabel("Final answer")).toHaveValue(
      "Sample answer.",
    );
  });

  test("on a phone, leaving Output while Save is checked doesn't drop the save, even after Discard", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    const { details } = await opened(page, agent([ASK_LEAD]));
    await (await showOutput(details))
      .getByRole("button", { name: "Edit test answer" })
      .click();
    const answer = editor(details);
    await answer.getByRole("button", { name: "Generate a sample" }).click();
    const check = await holdCheck(page);
    await answer.getByRole("button", { name: "Save test answer" }).click();
    await expect.poll(() => check.asked.length).toBe(1);
    // Parameters, from the panes' tabs: the unsaved edit asks first.
    await details.dialog
      .getByRole("tablist", { name: "Step details panes" })
      .getByRole("tab", { name: "Parameters" })
      .click();
    const question = page.getByRole("alertdialog", {
      name: "Save the output changes before closing?",
    });
    await question.getByRole("button", { name: "Discard" }).click();
    check.release();
    // The save that was under way lands, and says so.
    await expect(said(details)).toHaveText("Test answer saved.");
  });

  test("Save pressed twice while the first is checked sends the answer once", async ({
    page,
  }) => {
    const { details } = await opened(page, agent([ASK_LEAD]));
    await (await showOutput(details))
      .getByRole("button", { name: "Edit test answer" })
      .click();
    const answer = editor(details);
    await answer.getByRole("button", { name: "Generate a sample" }).click();
    const check = await holdCheck(page);
    const save = answer.getByRole("button", { name: "Save test answer" });
    await save.click();
    await expect.poll(() => check.asked.length).toBe(1);
    await expect(save).toHaveAttribute("aria-disabled", "true");
    await save.click({ force: true });
    check.release();
    await expect(answer).toHaveCount(0);
    await expect(said(details)).toHaveText("Test answer saved.");
    expect(check.asked).toHaveLength(1);
  });

  test("turns from a run the platform couldn't check say they last until Studio closes or reloads", async ({
    page,
  }) => {
    const run = {
      source: "run",
      runId: "9d8c7b6a-1111-4222-8333-444455556666",
      runEnvironmentId: "3f2a9c1e-1111-4222-8333-444455556666",
    };
    const state = fresh();
    state.document = parse(workflow(agent([ASK_LEAD])));
    state.documents.set("test-data", {
      revision: 1,
      document: platformTestData(
        { message: "Hi" },
        {
          aiTurns: {
            assistant: { turns: [{ final: "From the run." }], ...run },
          },
        },
      ),
    });
    // The platform can't check the turns yet, and refuses the next save.
    state.refuse.push({
      status: 422,
      json: {
        status: 422,
        code: "WV-STUDIO-DOCUMENT-UNCLASSIFIED",
        message: "Unclassified",
        result: { paths: ["/aiTurns/assistant"] },
      },
    });
    await openDraft(page, state);
    await routeTestDataCheck(page);
    const details = new StepDetailsPage(page);
    await details.open("assistant");
    await (await showOutput(details))
      .getByRole("button", { name: "Edit test answer" })
      .click();
    let answer = editor(details);
    const notice = answer.locator(".session-only-notice");
    // Kept on the platform: nothing to say.
    await expect(answer.getByLabel("Final answer")).toHaveValue(
      "From the run.",
    );
    await expect(notice).toHaveCount(0);
    await answer.getByLabel("Final answer").fill("From the run, edited.");
    await answer.getByRole("button", { name: "Save test answer" }).click();
    await expect(answer).toHaveCount(0);
    // The platform refused the save of the turns it can't check yet.
    await expect.poll(() => state.refuse.length).toBe(0);
    await (await showOutput(details))
      .getByRole("button", { name: "Edit test answer" })
      .click();
    answer = editor(details);
    await expect(notice.locator("strong")).toHaveText(
      "These turns stay only until you close or reload Studio.",
    );
    await expect(notice).toContainText(
      "The platform couldn't check them, and data from a run isn't kept on this computer.",
    );
    await expect(notice.locator("weave-icon")).toHaveAttribute(
      "name",
      "warning",
    );
  });

  test("closing step details with an unsaved test answer asks first, and Save there keeps it", async ({
    page,
  }) => {
    const { details } = await opened(page, agent([ASK_LEAD]));
    await (await showOutput(details))
      .getByRole("button", { name: "Edit test answer" })
      .click();
    await editor(details)
      .getByRole("button", { name: "Generate a sample" })
      .click();
    await details.dialog
      .getByRole("button", { name: "Close", exact: true })
      .click();
    const question = page.getByRole("alertdialog", {
      name: "Save the output changes before closing?",
    });
    await expect(question).toBeVisible();
    await question.getByRole("button", { name: "Save" }).click();
    await expect(details.dialog).toHaveCount(0);
    // Opened again, step details show Output, and Test answer the kept turns.
    await details.open("assistant");
    await expect(editor(details)).toHaveCount(0);
    await (await showOutput(details))
      .getByRole("button", { name: "Edit test answer" })
      .click();
    await expect(
      editor(details).getByRole("region", { name: /^Turn \d+$/ }),
    ).toHaveCount(2);
  });

  test("turns that call a tool the agent doesn't have are refused, and Open turn 1 opens that call", async ({
    page,
  }) => {
    const { details } = await opened(page, agent([ASK_LEAD]), {
      aiTurns: {
        assistant: {
          turns: [
            { toolCalls: [{ name: "find_record", arguments: {} }] },
            { final: "Done." },
          ],
        },
      },
    });
    // The simulator refuses the request, pointing at the agent's saved turns.
    await execute(page, details, 422);
    const pane = await showOutput(details);
    const stop = pane.locator(".pane-agent-stop");
    await expect(stop).toContainText("The saved turns don't fit this agent.");
    await expect(stop).toContainText(
      "Turn 1 calls find_record, which isn't one of its tools.",
    );
    await stop.getByRole("button", { name: "Open turn 1" }).click();
    const answer = editor(details);
    await expect(answer.locator('[id$="-t0-c0-tool"]')).toBeFocused();
    await expect(answer).toContainText(
      "find_record isn't one of this agent's tools.",
    );
  });

  test("with Remember across runs, the remembered messages are kept and sent as the conversation the agent loads", async ({
    page,
  }) => {
    const { details, calls } = await opened(
      page,
      agent([], {
        memory: {
          scope: "conversation",
          key: { ref: "/input/message" },
          window: 24,
          ttlSeconds: 86400,
          contextTokens: 4096,
        },
      }),
    );
    await (await showOutput(details))
      .getByRole("button", { name: "Edit test answer" })
      .click();
    const answer = editor(details);
    // No tools: a turn is the final answer.
    await answer.getByRole("button", { name: "Add a turn" }).click();
    await answer.getByLabel("Final answer").fill("It is closed now.");
    await answer
      .getByRole("button", { name: "Add a remembered message" })
      .click();
    const prompt = answer.getByLabel("Earlier prompt", { exact: true });
    await expect(prompt).toBeFocused();
    await prompt.fill("What is REF-1029 about?");
    await answer
      .getByLabel("Earlier answer", { exact: true })
      .fill("An open request.");
    await answer.getByRole("button", { name: "Save test answer" }).click();
    await expect(answer).toHaveCount(0);

    await execute(page, details);
    expect(lastScripts(calls)["aiTurns"]).toEqual({
      assistant: {
        turns: [{ final: "It is closed now." }],
        memory: [
          { role: "user", content: "What is REF-1029 about?" },
          { role: "assistant", content: "An open request." },
        ],
        source: "manual",
      },
    });
  });

  test("arguments that aren't JSON are named on their row, and nothing is kept until they are fixed", async ({
    page,
  }) => {
    const { details } = await opened(page, agent([ASK_LEAD]));
    await (await showOutput(details))
      .getByRole("button", { name: "Edit test answer" })
      .click();
    const answer = editor(details);
    await answer.getByRole("button", { name: "Generate a sample" }).click();
    await answer.getByLabel("Arguments").fill('{ "question": "Close it?" ');
    await answer.getByLabel("Arguments").blur();
    await expect(answer).toContainText(
      "This isn't JSON yet. Check the brackets and quotes.",
    );
    await answer.getByRole("button", { name: "Save test answer" }).click();
    await expect(answer.getByLabel("Arguments")).toBeFocused();
    await expect(answer).toHaveCount(1);
  });
});

/** The critique's sizes: laptop, desktop, tablet and phone. */
const SIZES = [
  { tag: "1440", width: 1440, height: 900 },
  { tag: "1920", width: 1920, height: 1080 },
  { tag: "768", width: 768, height: 1024 },
  { tag: "360", width: 360, height: 640 },
];
const scenes = process.env["STUDIO_ANSWER_SCENES"]?.trim();

test.describe("Test answer scenes", () => {
  test.skip(!scenes, "set STUDIO_ANSWER_SCENES to a folder to capture them");
  for (const size of SIZES)
    test(`each state at ${size.tag}`, async ({ page }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      const shot = async (name: string) => {
        const folder = join(scenes!, size.tag);
        mkdirSync(folder, { recursive: true });
        await page.mouse.move(size.width - 1, size.height - 1);
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: join(folder, `${name}.png`) });
      };
      const { details } = await opened(page, REVIEWED);
      await execute(page, details);
      const pane = await showOutput(details);
      await expect(pane.locator(".pane-agent-stop")).toBeVisible();
      await shot("01-stop-no-turns");
      await pane.getByRole("button", { name: "Add a turn" }).click();
      const answer = editor(details);
      await expect(answer.locator(".answer-empty")).toBeVisible();
      await shot("02-empty");
      await answer.getByRole("button", { name: "Add a turn" }).click();
      await shot("03-turn-added");
      await answer.getByRole("button", { name: "Save test answer" }).click();
      await shot("04-problems");
      await answer.getByRole("button", { name: "Cancel" }).click();
      await (await showOutput(details))
        .getByRole("button", { name: "Edit test answer" })
        .click();
      await editor(details)
        .getByRole("button", { name: "Generate a sample" })
        .click();
      await shot("05-sample");
      await editor(details)
        .getByRole("button", { name: "Save test answer" })
        .click();
      await execute(page, details);
      await expect(
        (await showOutput(details)).locator(".pane-agent-stop"),
      ).toContainText("waits for a review");
      await shot("06-stop-review");
      await (await showOutput(details))
        .getByRole("button", { name: "Approve reviews" })
        .click();
      await shot("07-approve-reviews");
    });
});
