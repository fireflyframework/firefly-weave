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
// Copy to editor of a run with an AI agent, end to end with the Studio host's
// own check: the agent's output, its turns and its tools' results become
// test data on the platform; a result, an argument and an answer that hold a
// bearer token or an sk- key are left out and named; the conversation's
// messages are never copied; and no browser storage of any kind holds the
// run's input, another step's output or the agent's data.
import { expect, test, type Page } from "@playwright/test";
import {
  hasPython,
  hostChecksTestData,
  localAuthoring,
} from "./local-authoring";
import {
  keepDrafts,
  openRunsTab,
  runFixture,
  RUNS_ACCOUNT,
  VERSIONS,
  WORKER_CATALOG,
  type RunFixture,
} from "./runs-po";
import type {
  AgentCall,
  AgentTurn,
} from "../../src/app/editor/agents/agent-log-api";
import { agentLog, call, turn } from "../agent-log-fixture";
import { StepDetailsPage } from "./step-details-po";
import { outputPane } from "./test-data-po";

test.skip(
  !hasPython,
  "The test data check runs on the Studio host's Python, not found here.",
);
test.use({ viewport: { width: 1440, height: 900 } });

const RUN = "3e5d7a91-2b4c-4d6e-8f10-a2b3c4d5e6f7";
const BEARER = "Bearer q8Zt1mW4xP0aLk7r";
// Made up, and built so no scanner mistakes it for a real key.
const SK_KEY = `sk-live${"R4nd0mK3yV4lu3s9".repeat(2)}`;
/** What the run read and wrote, each findable on its own. */
const CANARY = {
  input: "canary-input-41ac",
  fetch: "canary-fetch-77b2",
  answer: "canary-answer-9d3e",
  argument: "canary-argument-5c1f",
  result: "canary-result-8e40",
} as const;
const PROFILE = {
  provider: "openai-chat",
  model: "qwen3:4b",
  options: { max_tokens: 1024 },
  outputSchema: { type: "string", minLength: 1 },
};
const fetchStep = {
  id: "fetch",
  kind: "action",
  uses: "sql.lookup@1.0.0",
  with: {
    object: { parameters: { object: { customerId: { literal: "c-1" } } } },
  },
};
const assistant = {
  id: "assistant",
  kind: "agent",
  uses: "weave-agentic-turn@1.0.0",
  profile: "assistant",
  connection: "ai",
  instructions: { literal: "Answer from the tools." },
  prompt: { ref: "/input/message" },
  tools: [
    {
      name: "look_up_record",
      description: "Reads a record.",
      action: "sql.lookup@1.0.0",
      connection: "db",
    },
  ],
  memory: {
    scope: "conversation",
    key: { ref: "/input/message" },
    window: 24,
    contextTokens: 8192,
  },
};
const WORKFLOW = {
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
      db: { connector: "weave-postgresql@1.0.0", required: true },
    },
    llmProfiles: { assistant: PROFILE },
    steps: [fetchStep, assistant],
    output: { literal: null },
  },
};
const OUTPUT = {
  text: CANARY.answer,
  result: CANARY.answer,
  turns: 4,
  stopReason: "final",
  provider: PROFILE.provider,
  model: PROFILE.model,
  usage: { requests: 4, inputTokens: 2000, outputTokens: 120, toolCalls: 3 },
};
const lookUp = (key: string, customerId: string, output: unknown): AgentCall =>
  call({
    instance_key: key,
    target: { kind: "action", reference: "sql.lookup@1.0.0" },
    arguments: {
      available: true,
      value: { parameters: { customerId } },
      omissions: [],
    },
    output: { available: true, value: output, omissions: [] },
  });
/** Turn 1 is plain; turn 2's result holds a bearer token; turn 3's argument an sk- key. */
const TURNS: AgentTurn[] = [
  turn({
    calls: [
      lookUp("assistant#1.1", CANARY.argument, {
        rows: [{ name: CANARY.result }],
      }),
    ],
  }),
  turn({
    turn: 2,
    calls: [lookUp("assistant#2.1", "c-2", { rows: [{ token: BEARER }] })],
  }),
  turn({
    turn: 3,
    calls: [lookUp("assistant#3.1", SK_KEY, { rows: [] })],
  }),
  turn({
    turn: 4,
    final: { available: true, value: CANARY.answer, omissions: [] },
  }),
];

function agentRun(): RunFixture {
  const base = runFixture("succeeded");
  const summary = { ...base.summary, id: RUN };
  const view = base.view as { state: Record<string, unknown> };
  const fact = (node: string, kind: string, output: unknown) => ({
    node_id: node,
    instance_key: "",
    iteration: [],
    kind,
    status: "succeeded",
    scheduled_at: null,
    started_at: summary.started_at,
    ended_at: summary.ended_at,
    duration_ms: 900,
    queue_wait_ms: null,
    attempts: 1,
    worker_id: null,
    error_code: null,
    child_run_id: null,
    log_entries: 0,
    output,
  });
  const fetched = { rows: [{ name: CANARY.fetch }] };
  return {
    summary,
    view: {
      ...base.view,
      id: RUN,
      state: {
        ...view.state,
        input: { message: CANARY.input },
        steps: {
          fetch: { output: fetched },
          assistant: { output: OUTPUT },
        },
      },
    },
    facts: [
      fact("fetch", "action", fetched),
      fact("assistant", "agent", OUTPUT),
    ] as RunFixture["facts"],
    versionId: VERSIONS.current,
  };
}

/** What the copy leaves out of the agent, in the order Studio lists it. */
const LEFT_OUT = [
  "Messages from earlier conversations aren't copied.",
  "look_up_record, turn 2 · Left out: this result holds text that looks like a key or a token.",
  "look_up_record, turn 3 · Left out: these arguments hold text that looks like a key or a token.",
];

/** Every key and value this page keeps in localStorage, sessionStorage and IndexedDB. */
const storage = (page: Page) =>
  page.evaluate(async () => {
    const found: string[] = [];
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
    return found.join("\n");
  });

/**
 * Opens the agent's run in its draft's Runs tab and presses Copy to editor:
 * the agent log reads it made, and the test data the platform kept.
 */
async function copyAgentRun(page: Page, turns: AgentTurn[] = TURNS) {
  const logReads: string[] = [];
  const { runs } = await openRunsTab(page, {
    runs: [agentRun()],
    workflow: WORKFLOW,
    account: RUNS_ACCOUNT,
    catalog: WORKER_CATALOG,
    unavailable: false,
    before: async () => {
      await page.route("**/projects/*/workflows/*/export", (route) =>
        route.fulfill({ json: { id: VERSIONS.current, document: WORKFLOW } }),
      );
      await page.route("**/environments/*/runs/*/agents/**", (route) => {
        logReads.push(new URL(route.request().url()).pathname);
        return route.fulfill({
          json: {
            items: [
              agentLog({
                memory: {
                  scope: "conversation",
                  loaded: 2,
                  conversation: {
                    key_hash: "a".repeat(64),
                    version: 3,
                    expired: false,
                  },
                },
                turns,
              }),
            ],
            next_cursor: null,
          },
        });
      });
    },
  });
  await expect(runs.rows).toHaveCount(1);
  const id = /\/workflows\/([^/]+)\/designer/.exec(
    new URL(page.url()).pathname,
  )![1]!;
  const kept = await keepDrafts(page, [{ id, document: WORKFLOW }]);
  await page.goto(`/workflows/${id}/designer?tab=runs`);
  await expect(runs.rows).toHaveCount(1);
  await localAuthoring(page);
  await hostChecksTestData(page);
  await runs.row(RUN).click();
  await expect(runs.canvas.locator(".run-header h2")).toHaveText(
    `Run ${RUN.slice(0, 8)}`,
  );
  await runs.canvas.getByRole("button", { name: "Copy to editor" }).click();
  await expect(page.locator(".toast")).toContainText(
    "Test data now holds run 3e5d7a91's data.",
  );
  return { logReads, kept };
}

/** Test answer's list of what the copy left out, opened from the agent's Output. */
async function leftOutInTestAnswer(page: Page) {
  const details = new StepDetailsPage(page);
  await details.openWithKeyboard("assistant");
  const pane = await outputPane(details);
  await pane.getByRole("button", { name: "Edit test answer" }).click();
  return details.dialog
    .locator("weave-agent-answer-editor")
    .getByRole("region", {
      name: `Left out when copied from run ${RUN.slice(0, 8)}`,
    });
}

test("Copy to editor keeps an agent's turns and results, leaves out what looks like a key or a token, and stores none of the run", async ({
  page,
}) => {
  const { logReads, kept } = await copyAgentRun(page);
  // One line each: what holds for the whole run, then by turn.
  await expect(page.locator(".toast .toast-items li")).toHaveText(LEFT_OUT);
  // One read of the agent's log, by its step: a page holds its activations.
  expect(logReads).toEqual([
    expect.stringMatching(new RegExp(`/runs/${RUN}/agents/assistant/log$`)),
  ]);

  // The platform keeps the copy: the input, fetch's output, and the agent's
  // output, turns and plain result; never the token or the key.
  await page.clock.runFor(11_000);
  await expect.poll(() => kept.saved.length).toBeGreaterThan(0);
  const saved = JSON.stringify(kept.saved.at(-1));
  for (const canary of Object.values(CANARY)) expect(saved).toContain(canary);
  expect(saved).not.toContain("q8Zt1mW4xP0aLk7r");
  expect(saved).not.toContain(SK_KEY);
  const document = kept.saved.at(-1) as {
    aiTurns: Record<string, { turns: unknown[] }>;
    pins: Record<string, unknown>;
  };
  // Turn 3 left out, turn 1 kept with its result, turn 2 without its result, the answer.
  expect(document.aiTurns["assistant"]!.turns).toHaveLength(3);
  expect(Object.keys(document.pins).sort()).toEqual([
    "assistant",
    "assistant#1.1",
    "fetch",
  ]);

  // No browser storage holds any of the run.
  const stored = await storage(page);
  for (const canary of Object.values(CANARY))
    expect(stored).not.toContain(canary);
  expect(stored).not.toContain("q8Zt1mW4xP0aLk7r");

  // After the toast, Test answer keeps the whole list above the agent's turns.
  await page
    .locator(".toast")
    .getByRole("button", { name: "Dismiss notification" })
    .click();
  const leftOut = await leftOutInTestAnswer(page);
  await expect(leftOut.locator("li")).toHaveText(LEFT_OUT);
  // By keyboard, Dismiss hands focus on to the first turn's toggle.
  await leftOut.getByRole("button", { name: "Dismiss" }).focus();
  await page.keyboard.press("Enter");
  await expect(leftOut).toHaveCount(0);
  await expect(
    page.locator("weave-agent-answer-editor .answer-turn-toggle").first(),
  ).toBeFocused();
});

test("from 600 px up, the copy's toast names three left-out lines and where the others are", async ({
  page,
}) => {
  // A fourth line: turn 4's call failed in the run.
  const failed = turn({
    turn: 4,
    calls: [
      { ...lookUp("assistant#4.1", "c-4", { rows: [] }), status: "failed" },
    ],
  });
  await copyAgentRun(page, [
    ...TURNS.slice(0, 3),
    failed,
    { ...TURNS[3]!, turn: 5 },
  ]);
  await expect(page.locator(".toast .toast-items li")).toHaveText([
    ...LEFT_OUT,
    "and 1 more in Test answer",
  ]);
});

test("on a phone, the copy's toast names one left-out line and where the others are", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await copyAgentRun(page);
  const toast = page.locator(".toast");
  await expect(toast.locator(".toast-items li")).toHaveText([
    LEFT_OUT[0]!,
    "and 2 more in Test answer",
  ]);
  // A short toast: the list once covered half the screen.
  expect((await toast.boundingBox())!.height).toBeLessThan(640 / 3);
  // Test answer holds every line.
  await toast.getByRole("button", { name: "Dismiss notification" }).click();
  const leftOut = await leftOutInTestAnswer(page);
  await expect(leftOut.locator("li")).toHaveText(LEFT_OUT);
});
