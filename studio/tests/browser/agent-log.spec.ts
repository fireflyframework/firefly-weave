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
// Output › Agent log of an AI agent: a run's log read from runs.agent_log
// (loading, no permission, a failed read and its wait, no turns, the log),
// a simulation's log from its saved turns, text a model or a tool wrote shown
// as text, a 1 MB value opened shortened, and the turns by keyboard.
import { expect, test, type Page } from "@playwright/test";
import type { AgentLog } from "../../src/app/editor/agents/agent-log-api";
import {
  LOG_RUN,
  RECORDED,
  agentLog,
  call,
  page as logPage,
  turn,
} from "../agent-log-fixture";
import {
  WORKFLOW,
  callRow,
  json,
  openRunLog,
  problem,
  turnButton,
} from "./agent-log-po";
import { openStoredWorkflow } from "./canvas-po";
import { StepDetailsPage } from "./step-details-po";
import { outputPane } from "./test-data-po";

test.describe("the agent log of a run", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("reads the run's agent and shows its totals, memory, turns and calls in words", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("console", (message) => {
      // The mocked platform doesn't answer Studio's connection test.
      if (
        message.type() === "error" &&
        !message.location().url.endsWith("/studio/connection/test")
      )
        errors.push(`${message.text()} ${message.location().url}`);
    });
    const { log, platform, pane } = await openRunLog(
      page,
      json(logPage([RECORDED])),
    );
    // An agent's Output offers four views: icons, the chosen one with its word.
    await expect(
      pane.getByRole("radio", { name: "Agent log" }),
    ).toHaveAttribute("aria-checked", "true");
    await expect(pane.getByRole("radio", { name: "Schema" })).toHaveText("");
    await expect(log.locator(".al-pill")).toHaveText("Run 9b1c4e2a");
    await expect(log.locator(".al-totals")).toHaveText(
      "3 turns · 4 tool calls · 2,858 tokens",
    );
    await expect(log.locator(".al-memory")).toHaveText(
      "MemoryLoaded 2 messages from earlier runs",
    );
    await expect(log.locator(".al-memory")).toHaveAttribute(
      "title",
      "Conversation version 3",
    );
    await expect(turnButton(log, 2)).toHaveAccessibleName(
      "Turn 2, 2 tool calls, 1 rejected, 1 expired, 961 tokens in",
    );
    await expect(turnButton(log, 1)).toContainText("512 in · 48 out · 1.9 s");
    await expect(callRow(log, "assistant#1.1")).toContainText("Refused");
    await expect(callRow(log, "assistant#1.1")).toContainText(
      "No tool has this name.",
    );
    await expect(callRow(log, "assistant#1.2")).toContainText(
      "The platform left this out (secret field).",
    );
    await expect(callRow(log, "assistant#2.1")).toContainText(
      "Ask the sender to confirm first.",
    );
    await expect(callRow(log, "assistant#2.2")).toContainText(
      "Nobody reviewed it in time.",
    );
    await expect(log.locator('[data-turn="3"]')).toContainText(
      "Final answer · forced last turn",
    );
    expect(platform.reads.map((url) => url.pathname + url.search)).toEqual([
      expect.stringMatching(
        new RegExp(`/runs/${LOG_RUN}/agents/assistant/log\\?limit=20$`),
      ),
    ]);
    expect(errors).toEqual([]);
  });

  test("says it is loading, then that the run has no turns", async ({
    page,
  }) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const { log } = await openRunLog(page, async (route) => {
      await held;
      await route.fulfill({ json: logPage([agentLog()]) });
    });
    await expect(log.getByRole("status")).toHaveText("Loading the agent log…");
    release();
    await expect(log).toContainText("This run has no turns.");
  });

  test("forgets the run when the platform refuses to read its agent log", async ({
    page,
  }) => {
    const { log } = await openRunLog(page, problem(403, "WV-FORBIDDEN"));
    // A refusal counts for the whole run, as for its step logs.
    await expect(page.locator(".runs-list")).toContainText(
      "You need run.read in development.",
    );
    await expect(page.locator(".runs-canvas .run-header")).toHaveCount(0);
    await expect(log).not.toContainText("Run 9b1c4e2a");
  });

  test("after a failed read, Try again waits 5 s, then 10 s, and reads again when pressed", async ({
    page,
  }) => {
    const { log, platform } = await openRunLog(
      page,
      problem(503, "WV-UNAVAILABLE"),
    );
    const again = log.getByRole("button", { name: /^Try again/ });
    await expect(log.getByRole("alert")).toContainText(
      "Couldn't read the agent log.",
    );
    await expect(again).toHaveText("Try again in 5 s");
    await expect(again).toBeDisabled();
    await page.clock.fastForward(5_000);
    await expect(again).toHaveText("Try again");
    await again.click();
    // A second failure waits twice as long; nothing reads on its own.
    await expect(again).toHaveText("Try again in 10 s");
    expect(platform.reads).toHaveLength(2);
    await page.clock.fastForward(10_000);
    platform.answer = json(logPage([RECORDED]));
    await again.click();
    await expect(log.locator(".al-totals")).toHaveText(
      "3 turns · 4 tool calls · 2,858 tokens",
    );
    expect(platform.reads).toHaveLength(3);
  });

  test("shows text a model, a tool or a person wrote as text, its direction and control characters escaped", async ({
    page,
  }) => {
    const markup =
      '<img src=x onerror="document.title=1"><a href="https://evil.example">Approve</a>';
    const bidi = "pay‮tnuocca";
    const log = agentLog({
      turns: [
        turn({
          calls: [
            call({
              name: `look_up${bidi}`,
              output: {
                available: true,
                value: { note: markup },
                omissions: [],
              },
            }),
            call({
              instance_key: "assistant#1.2",
              status: "rejected",
              output: null,
              review: { decision: "reject", comment: markup },
            }),
            call({
              instance_key: "assistant#1.3",
              status: "failed",
              output: null,
              error: { code: markup },
            }),
          ],
        }),
        turn({
          turn: 2,
          final: { available: true, value: markup, omissions: [] },
        }),
      ],
    });
    const opened = await openRunLog(page, json(logPage([log])));
    const shown = opened.log;
    await expect(shown.locator(".al-final-text")).toHaveText(markup);
    await expect(callRow(shown, "assistant#1.2")).toContainText(markup);
    await expect(callRow(shown, "assistant#1.3")).toContainText(markup);
    await expect(
      callRow(shown, "assistant#1.1").locator(".al-call-name"),
    ).toHaveText("look_uppay\\u202etnuocca");
    // Nothing the agent wrote became an element: no image, no link.
    await expect(shown.locator("img, a, script, iframe")).toHaveCount(0);
    expect(await page.title()).not.toBe("1");
  });

  test("opens a 1 MB result shortened to its first 16 KiB, then whole with Show all", async ({
    page,
  }) => {
    const big = "x".repeat(1024 * 1024);
    const { log } = await openRunLog(
      page,
      json(
        logPage([
          agentLog({
            turns: [
              turn({
                calls: [
                  call({
                    output: { available: true, value: big, omissions: [] },
                  }),
                ],
              }),
            ],
          }),
        ]),
      ),
    );
    const row = callRow(log, "assistant#1.1");
    const result = row.locator(".al-value").nth(1);
    await expect(result).toHaveAttribute("aria-expanded", "false");
    await result.click();
    await expect(result).toHaveAttribute("aria-expanded", "true");
    const open = row.locator(".al-value-open");
    expect((await open.textContent())?.length).toBe(16 * 1024);
    await row.getByRole("button", { name: "Show all 1.0 MB" }).click();
    await expect(row.getByRole("button", { name: /^Show all/ })).toHaveCount(0);
    expect((await open.textContent())?.length).toBe(big.length + 2);
  });

  test("opens and closes turns by keyboard, and Expand all moves nothing", async ({
    page,
  }) => {
    const turns = Array.from({ length: 8 }, (_, index) =>
      turn({
        turn: index + 1,
        calls: [call({ instance_key: `assistant#${index + 1}.1` })],
      }),
    );
    const { log } = await openRunLog(
      page,
      json(logPage([agentLog({ turns })])),
    );
    // A long log opens only its last turn here: none has a problem.
    await expect(turnButton(log, 1)).toHaveAttribute("aria-expanded", "false");
    await expect(turnButton(log, 8)).toHaveAttribute("aria-expanded", "true");
    await turnButton(log, 1).focus();
    await page.keyboard.press("Enter");
    await expect(turnButton(log, 1)).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Space");
    await expect(turnButton(log, 1)).toHaveAttribute("aria-expanded", "false");
    const expand = log.getByRole("button", { name: "Expand all" });
    await expand.focus();
    await page.keyboard.press("Enter");
    await expect(
      log.getByRole("button", { name: "Collapse all" }),
    ).toBeFocused();
    for (const n of [1, 4, 8])
      await expect(turnButton(log, n)).toHaveAttribute("aria-expanded", "true");
  });

  test("reads a running agent again after 5 s, then 10 s, and a new turn moves nothing", async ({
    page,
  }) => {
    const running = (turns: ReturnType<typeof turn>[]) =>
      logPage([
        agentLog({ status: "running", stop: null, ended_at: null, turns }),
      ]);
    const first = turn({ calls: [call()] });
    const answering = turn({
      turn: 2,
      ended_at: null,
      input_tokens: null,
      output_tokens: null,
    });
    const { log, platform } = await openRunLog(
      page,
      json(running([first, answering])),
    );
    await expect(log.locator('[data-turn="2"]')).toContainText(
      "The model is answering",
    );
    await turnButton(log, 1).focus();
    platform.answer = json(
      running([
        first,
        turn({
          turn: 2,
          final: { available: true, value: "Done.", omissions: [] },
        }),
      ]),
    );
    expect(platform.reads).toHaveLength(1);
    await page.clock.fastForward(5_000);
    await expect(log.locator(".al-final-text")).toHaveText("Done.");
    expect(platform.reads).toHaveLength(2);
    await expect(turnButton(log, 1)).toBeFocused();
    // Still running: the next read waits twice as long.
    await page.clock.fastForward(5_000);
    expect(platform.reads).toHaveLength(2);
    await page.clock.fastForward(5_000);
    await expect.poll(() => platform.reads.length).toBe(3);
  });

  test("pages through an agent's activations twenty at a time", async ({
    page,
  }) => {
    const activation = (n: number): AgentLog =>
      agentLog({
        instance_key: `assistant[${n}]`,
        turns: [
          turn({
            final: { available: true, value: `Answer ${n}`, omissions: [] },
          }),
        ],
      });
    const first = Array.from({ length: 20 }, (_, n) => activation(n));
    const { log, platform } = await openRunLog(page, (route) =>
      new URL(route.request().url()).searchParams.get("cursor")
        ? route.fulfill({ json: logPage([activation(20)]) })
        : route.fulfill({ json: logPage(first, "page-2") }),
    );
    const items = log.getByRole("group", { name: "Activations" });
    await expect(items).toContainText("Item 1 of 20");
    await expect(log.locator(".al-final-text")).toHaveText("Answer 0");
    await items.getByRole("button", { name: "Next item" }).click();
    await expect(log.locator(".al-final-text")).toHaveText("Answer 1");
    await items.getByRole("button", { name: "Show more" }).click();
    await expect(items).toContainText("Item 2 of 21");
    await expect(items.getByRole("button", { name: "Show more" })).toHaveCount(
      0,
    );
    expect(platform.reads.at(-1)?.searchParams.get("cursor")).toBe("page-2");
  });
});

test.describe("the agent log of a simulation", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("shows the saved turns with each call's test result, with no times and no tokens", async ({
    page,
  }) => {
    const id = "agent-log-simulated";
    await page.addInitScript((draft) => {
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
    }, id);
    await openStoredWorkflow(page, { id, source: JSON.stringify(WORKFLOW) });
    const details = new StepDetailsPage(page);
    await details.open("assistant");
    const pane = await outputPane(details);
    await pane.getByRole("radio", { name: "Agent log" }).click();
    const log = pane.locator("weave-agent-log");
    await expect(log.locator(".al-pill")).toHaveText("Simulated");
    await expect(log.locator(".al-totals")).toHaveText(
      "3 turns · 2 tool calls",
    );
    await expect(log.locator(".al-memory")).toContainText(
      "2 remembered messages from test data",
    );
    await expect(callRow(log, "assistant#1.1")).toContainText("Test data");
    await expect(callRow(log, "assistant#1.1")).toContainText(
      '{"status":"open","owner":"team-a"}',
    );
    await expect(callRow(log, "assistant#2.1")).toContainText(
      "Approved in test data",
    );
    await expect(log.locator(".al-meta")).toHaveCount(0);
    await expect(log.locator(".al-final-text")).toHaveText(
      "REF-1029 is closed. <b>I told the team.</b>",
    );
    await expect(log.locator("b", { hasText: "I told the team." })).toHaveCount(
      0,
    );
  });
});
