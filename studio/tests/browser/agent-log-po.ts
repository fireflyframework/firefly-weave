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
// An AI agent's run and its agent log as the platform answers them, for the
// agent log's spec and its tour scenes: the Runs tab on the run, step details
// open on the agent, Output on Agent log.
import { expect, type Locator, type Page, type Route } from "@playwright/test";
import { LOG_RUN } from "../agent-log-fixture";
import { openStoredWorkflow } from "./canvas-po";
import { openRunsTab, runFixture, VERSIONS, type RunFixture } from "./runs-po";
import { StepDetailsPage } from "./step-details-po";
import { outputPane } from "./test-data-po";

const LIMITS = {
  maxIterations: 6,
  maxToolCalls: 12,
  parallelToolCalls: 4,
  maxTotalTokens: 60000,
  timeoutSeconds: 900,
  onToolError: "return_to_model",
};
export const TOOLS = [
  {
    name: "look_up_record",
    description: "Reads a record.",
    action: "records.get@1.0.0",
    connection: "records",
    approval: "auto",
  },
  {
    name: "update_record",
    description: "Updates a record.",
    action: "records.update@1.0.0",
    connection: "records",
    approval: "required",
    review: {
      assignment: "leads",
      expirySeconds: 86400,
      distinctReviewer: false,
    },
  },
];
/** invoice-approval with one AI agent, as the run's version and the draft. */
export const WORKFLOW = {
  apiVersion: "weave/v1alpha1",
  kind: "Workflow",
  metadata: { name: "invoice-approval", version: "1.3.0" },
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
        tools: TOOLS,
        memory: {
          scope: "conversation",
          key: { ref: "/input/message" },
          window: 24,
          contextTokens: 8192,
        },
        limits: LIMITS,
      },
    ],
    output: { literal: null },
  },
};
const OUTPUT = {
  text: "I can't close REF-1029 yet.",
  result: "I can't close REF-1029 yet.",
  turns: 3,
  stopReason: "forced_final",
  provider: "ollama",
  model: "qwen3:4b",
  usage: { inputTokens: 2677, outputTokens: 181, toolCalls: 4 },
};
/** One succeeded run of the agent, as every run view answers it. */
export function agentRun(): RunFixture {
  const base = runFixture("succeeded");
  const summary = { ...base.summary, id: LOG_RUN };
  const view = base.view as { state: Record<string, unknown> };
  return {
    summary,
    view: {
      ...base.view,
      id: LOG_RUN,
      state: { ...view.state, steps: { assistant: { output: OUTPUT } } },
    },
    facts: [
      {
        node_id: "assistant",
        instance_key: "",
        iteration: [],
        kind: "agent",
        status: "succeeded",
        scheduled_at: null,
        started_at: summary.started_at,
        ended_at: summary.ended_at,
        duration_ms: 9000,
        queue_wait_ms: null,
        attempts: 1,
        worker_id: null,
        error_code: null,
        child_run_id: null,
        log_entries: 0,
        output: OUTPUT,
      },
    ],
    versionId: VERSIONS.current,
  };
}

/** How each read of the agent log is answered; a spec changes it as it goes. */
export interface LogPlatform {
  answer: (route: Route) => Promise<void>;
  reads: URL[];
}
export const json = (body: unknown) => (route: Route) =>
  route.fulfill({ json: body });
export const problem = (status: number, code: string) => (route: Route) =>
  route.fulfill({
    status,
    contentType: "application/problem+json",
    body: JSON.stringify({ code, message: "The platform didn't answer." }),
  });

/** The Runs tab on the agent's run, step details open on it, Output on Agent log. */
export async function openRunLog(
  page: Page,
  answer: LogPlatform["answer"],
): Promise<{ log: Locator; platform: LogPlatform; pane: Locator }> {
  const platform: LogPlatform = { answer, reads: [] };
  const { runs } = await openRunsTab(page, {
    runs: [agentRun()],
    workflow: WORKFLOW,
    unavailable: false,
    before: async () => {
      await page.route("**/projects/*/workflows/*/export", (route) =>
        route.fulfill({
          json: { id: VERSIONS.current, document: WORKFLOW },
        }),
      );
      await page.route("**/environments/*/runs/*/agents/**", (route) => {
        platform.reads.push(new URL(route.request().url()));
        return platform.answer(route);
      });
    },
  });
  await expect(runs.rows.first()).toBeVisible();
  await runs.row(LOG_RUN).click();
  await expect(
    runs.canvas.locator(".run-header").getByRole("heading"),
  ).toHaveText(`Run ${LOG_RUN.slice(0, 8)}`);
  const details = new StepDetailsPage(page);
  await details.openWithKeyboard("assistant");
  const pane = await outputPane(details);
  await pane.getByRole("radio", { name: "Agent log" }).click();
  return { log: pane.locator("weave-agent-log"), platform, pane };
}
export const turnButton = (log: Locator, n: number) =>
  log.locator(`[data-turn="${n}"] .al-turn-head`);
export const callRow = (log: Locator, key: string) =>
  log.locator(`[data-call="${key}"]`);

/**
 * The agent's workflow kept on this computer with saved turns (three turns,
 * two calls, two remembered messages, Approve reviews on) and the first
 * call's result; step details open on the agent, Output on Agent log.
 */
export async function openSimulatedLog(
  page: Page,
  options: { turns?: boolean } = {},
): Promise<Locator> {
  const id = "agent-log-simulated";
  const turns = options.turns ?? true;
  await page.addInitScript(
    ({ draft, turns }) => {
      if (!turns) return;
      localStorage.setItem(
        `local:weave.localDraft.${draft}.testData`,
        JSON.stringify({
          schemaVersion: 1,
          kind: "weave.studio/testData",
          updatedAt: "2026-10-13T09:00:00.000Z",
          aiTurns: {
            assistant: {
              turns: [
                {
                  toolCalls: [
                    {
                      name: "look_up_record",
                      arguments: { record_id: "REF-1029" },
                    },
                  ],
                },
                {
                  toolCalls: [
                    {
                      name: "update_record",
                      arguments: { record_id: "REF-1029", status: "closed" },
                    },
                  ],
                },
                { final: "REF-1029 is closed. <b>I told the team.</b>" },
              ],
              memory: [
                { role: "user", content: "What is REF-1029?" },
                { role: "assistant", content: "An open request." },
              ],
              autoApprove: true,
            },
          },
          pins: {
            "assistant#1.1": {
              output: { status: "open", owner: "team-a" },
              source: "manual",
              pinnedAt: "2026-10-13T09:00:00.000Z",
              configHash: "fnv1a64:0000000000000000",
              contractHash: "fnv1a64:0000000000000000",
              upstreamHash: "fnv1a64:0000000000000000",
            },
          },
        }),
      );
    },
    { draft: id, turns },
  );
  await openStoredWorkflow(page, { id, source: JSON.stringify(WORKFLOW) });
  const details = new StepDetailsPage(page);
  await details.open("assistant");
  const pane = await outputPane(details);
  await pane.getByRole("radio", { name: "Agent log" }).click();
  return pane.locator("weave-agent-log");
}
