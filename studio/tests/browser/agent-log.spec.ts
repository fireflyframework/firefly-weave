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
import { useNewEditor } from "./canvas-po";
import { DesignerPage } from "./designer-po";
import { acmePlatform, platformHost } from "./platform-host";
import { NOW, VERSIONS, routeRuns, runsPage } from "./runs-po";
import { StepDetailsPage } from "./step-details-po";
import { allCapabilities, draftDocumentNotFound, newWorkflow } from "./support";
import { outputPane } from "./test-data-po";
import type { AgentLog } from "../../src/app/editor/agents/agent-log-api";
import {
  LOG_RUN,
  RECORDED,
  agentLog,
  at,
  call,
  page as logPage,
  turn,
} from "../agent-log-fixture";
import {
  WORKFLOW,
  agentRun,
  callRow,
  json,
  openRunLog,
  openSimulatedLog,
  problem,
  turnButton,
} from "./agent-log-po";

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
        !message.location().url.endsWith("/studio/connection/test") &&
        !draftDocumentNotFound(message)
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
    // A run's log has nothing to pin, edit or simulate: no actions row above it.
    // The row is in the page and hidden, so a renamed row can't pass unseen.
    await expect(pane.locator(".pane-output-sub")).toHaveCount(1);
    await expect(pane.locator(".pane-output-sub")).toBeHidden();
    await expect(
      pane.getByRole("group", { name: "Output actions" }),
    ).toHaveCount(0);
    // The totals keep one line: in a narrow log they take a row of their own.
    const lines = await log.locator(".al-totals").evaluate((totals) => {
      const range = document.createRange();
      range.selectNodeContents(totals);
      return new Set([...range.getClientRects()].map((box) => box.top)).size;
    });
    expect(lines).toBe(1);
    await expect(log.locator(".al-memory")).toHaveText(
      "MemoryLoaded 2 messages from earlier runs",
    );
    await expect(log.locator(".al-memory")).toHaveAttribute(
      "title",
      "Conversation version 3",
    );
    await expect(turnButton(log, 2)).toHaveAccessibleName(
      "Turn 2, 2 tool calls, 1 rejected, 1 expired, 961 tokens in, 88 tokens out, 2.2 seconds",
    );
    await expect(turnButton(log, 2)).not.toHaveAttribute("aria-label");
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
    // What the log read stays in memory: no browser storage holds any of it.
    const kept = await page.evaluate(async () => {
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
    for (const canary of [
      "a lead asked for a confirmation",
      "Ask the sender to confirm first.",
      "REF-1029 needs a look",
    ])
      expect(kept).not.toContain(canary);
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

  test("keeps focus on Try again and Show more while they read", async ({
    page,
  }) => {
    let release = () => {};
    let held: Promise<void> | null = null;
    let fail = true;
    const activation = (n: number): AgentLog =>
      agentLog({ instance_key: `assistant[${n}]`, turns: [turn()] });
    const { log } = await openRunLog(page, async (route) => {
      if (held) await held;
      if (fail) return problem(503, "WV-UNAVAILABLE")(route);
      const cursor = new URL(route.request().url()).searchParams.get("cursor");
      return route.fulfill({
        json: cursor
          ? logPage([activation(2)])
          : logPage([activation(0), activation(1)], "next"),
      });
    });
    const again = log.getByRole("button", { name: /^Try again/ });
    await expect(again).toHaveAttribute("aria-disabled", "true");
    await page.clock.fastForward(5_000);
    await expect(again).not.toHaveAttribute("aria-disabled", "true");
    held = new Promise<void>((resolve) => (release = resolve));
    fail = false;
    await again.focus();
    await page.keyboard.press("Enter");
    // It stays where it was, focused, while the log is read again.
    await expect(log.getByRole("status")).toHaveText("Loading the agent log…");
    await expect(again).toBeFocused();
    await expect(again).toHaveAttribute("aria-disabled", "true");
    held = null;
    release();
    await expect(log.getByRole("region", { name: "Agent log" })).toBeFocused();
    const more = log.getByRole("button", { name: /^Show more/ });
    held = new Promise<void>((resolve) => (release = resolve));
    await more.focus();
    await page.keyboard.press("Enter");
    await expect(more).toHaveAttribute("aria-disabled", "true");
    await expect(more).toBeFocused();
    held = null;
    release();
    await expect(
      log.getByRole("group", { name: "Items of assistant" }),
    ).toContainText("Item 1 of 3");
  });

  test("escapes the platform's words when it couldn't read the log", async ({
    page,
  }) => {
    const { log } = await openRunLog(page, (route) =>
      route.fulfill({
        status: 503,
        contentType: "application/problem+json",
        body: JSON.stringify({
          code: "WV-UNAVAILABLE",
          message: "Down for now.\u202e.tnuocca",
        }),
      }),
    );
    await expect(log.getByRole("alert")).toContainText(
      "Down for now.\\u202e.tnuocca",
    );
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

  // The first read, or a running agent's re-read, is out when the log closes.
  for (const answer of ["a running agent", "a failed re-read"] as const)
    test(`reads nothing more once it closes while a read is out, answered with ${answer}`, async ({
      page,
    }) => {
      const running = agentLog({
        status: "running",
        stop: null,
        ended_at: null,
        turns: [turn({ calls: [call()] })],
      });
      const heldRead = answer === "a running agent" ? 1 : 2;
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      let reads = 0;
      const { pane, platform } = await openRunLog(page, async (route) => {
        reads += 1;
        if (reads !== heldRead)
          return route.fulfill({ json: logPage([running]) });
        await held;
        await (answer === "a failed re-read"
          ? problem(503, "WV-UNAVAILABLE")(route)
          : route.fulfill({ json: logPage([running]) }));
      });
      if (heldRead === 2) {
        await expect(pane.locator(".al-totals")).toBeVisible();
        await page.clock.fastForward(5_000);
      }
      await expect.poll(() => platform.reads.length).toBe(heldRead);
      await pane.getByRole("radio", { name: "JSON" }).click();
      await expect(pane.locator("weave-agent-log")).toHaveCount(0);
      release();
      // Six minutes: past every wait the log would use.
      for (let minute = 0; minute < 6; minute++)
        await page.clock.fastForward(60_000);
      await page.evaluate(() => new Promise((done) => setTimeout(done, 50)));
      expect(platform.reads).toHaveLength(heldRead);
    });

  test("reads the picked running activation again by its key, on any page, and stops for a finished one", async ({
    page,
  }) => {
    const done = agentLog({
      instance_key: "assistant[0]",
      turns: [
        turn({ final: { available: true, value: "Done 0", omissions: [] } }),
      ],
    });
    const running = (final: string | null) =>
      agentLog({
        instance_key: "assistant[1]",
        status: final ? "succeeded" : "running",
        stop: final ? "final" : null,
        ended_at: null,
        turns: [
          turn({
            ...(final
              ? { final: { available: true, value: final, omissions: [] } }
              : { ended_at: null, input_tokens: null, output_tokens: null }),
          }),
        ],
      });
    let answered: string | null = null;
    const { log, platform } = await openRunLog(page, (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/agents/assistant%5B1%5D/log"))
        return route.fulfill({ json: logPage([running(answered)]) });
      return url.searchParams.get("cursor")
        ? route.fulfill({ json: logPage([running(null)]) })
        : route.fulfill({ json: logPage([done], "page-2") });
    });
    const items = log.getByRole("group", { name: "Items of assistant" });
    await log.getByRole("button", { name: "Show more" }).click();
    await expect(items).toContainText("Item 1 of 2");
    await items.getByRole("button", { name: "Next item" }).click();
    await expect(log.locator('[data-turn="1"]')).toContainText(
      "The model is answering",
    );
    answered = "Done 1";
    await page.clock.fastForward(5_000);
    await expect(log.locator(".al-final-text")).toHaveText("Done 1");
    const keys = platform.reads.map((url) => url.pathname.split("/").at(-2));
    expect(keys).toEqual(["assistant", "assistant", "assistant%5B1%5D"]);
    // Finished now: nothing more is read, whatever is picked.
    await items.getByRole("button", { name: "Previous item" }).click();
    for (let minute = 0; minute < 3; minute++)
      await page.clock.fastForward(60_000);
    await page.evaluate(() => new Promise((done) => setTimeout(done, 50)));
    expect(platform.reads).toHaveLength(3);
  });

  test("says quietly when a re-read failed and leaves Show more alone", async ({
    page,
  }) => {
    const running = agentLog({
      instance_key: "assistant[0]",
      status: "running",
      stop: null,
      ended_at: null,
      turns: [turn({ calls: [call()] })],
    });
    let refreshFails = true;
    const { log } = await openRunLog(page, (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/agents/assistant%5B0%5D/log"))
        return refreshFails
          ? problem(503, "WV-UNAVAILABLE")(route)
          : route.fulfill({ json: logPage([running]) });
      return route.fulfill({ json: logPage([running], "page-2") });
    });
    const more = log.getByRole("button", { name: /^Show more/ });
    await expect(more).toHaveText("Show more");
    await page.clock.fastForward(5_000);
    const quiet = log.getByRole("status").filter({ hasText: "refresh" });
    await expect(quiet).toHaveText("Couldn't refresh. Trying again in 10 s.");
    await expect(more).toHaveText("Show more");
    await expect(more).not.toHaveAttribute("aria-disabled", "true");
    await expect(log.locator(".al-totals")).toBeVisible();
    refreshFails = false;
    await page.clock.fastForward(10_000);
    await expect(quiet).toHaveCount(0);
  });

  test("adds only activations it hasn't listed, and stops at a page that adds none", async ({
    page,
  }) => {
    const activation = (n: number): AgentLog =>
      agentLog({ instance_key: `assistant[${n}]`, turns: [turn()] });
    // The platform answers the same page and cursor again.
    const { log } = await openRunLog(
      page,
      json(logPage([activation(0), activation(1)], "same")),
    );
    const items = log.getByRole("group", { name: "Items of assistant" });
    await expect(items).toContainText("Item 1 of the first 2");
    await log.getByRole("button", { name: "Show more" }).click();
    await expect(log.getByRole("button", { name: /^Show more/ })).toHaveCount(
      0,
    );
    await expect(items).toContainText("Item 1 of 2");
  });

  test("shows no picker for an empty page, whatever its cursor", async ({
    page,
  }) => {
    const { log } = await openRunLog(page, json(logPage([], "next")));
    await expect(log).toContainText("This run has no turns.");
    await expect(
      log.getByRole("group", { name: "Items of assistant" }),
    ).toHaveCount(0);
  });

  test("says it can't show an activation that doesn't fit, and the rest keeps working", async ({
    page,
  }) => {
    const good = agentLog({
      instance_key: "assistant[0]",
      turns: [
        turn({ final: { available: true, value: "Answer 0", omissions: [] } }),
      ],
    });
    // A left-out value without its reasons: another version, or a proxy.
    const broken = agentLog({
      instance_key: "assistant[1]",
      turns: [
        turn({
          calls: [call({ output: { available: false, value: null } as never })],
        }),
      ],
    });
    const { log, pane } = await openRunLog(page, json(logPage([good, broken])));
    const items = log.getByRole("group", { name: "Items of assistant" });
    await items.getByRole("button", { name: "Next item" }).click();
    await expect(log).toContainText("Studio can't show this activation.");
    await expect(log).toContainText(
      "The platform sent a record this version of Studio doesn't read.",
    );
    await items.getByRole("button", { name: "Previous item" }).click();
    await expect(log.locator(".al-final-text")).toHaveText("Answer 0");
    await pane.getByRole("radio", { name: "Table" }).click();
    await expect(pane.getByRole("radio", { name: "Table" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  for (const outcome of ["answers", "fails"] as const)
    test(`leaves a newly picked activation alone when the last one's re-read ${outcome}`, async ({
      page,
    }) => {
      const live = (key: string) =>
        agentLog({
          instance_key: key,
          status: "running",
          stop: null,
          ended_at: null,
          turns: [turn({ calls: [call({ instance_key: `${key}#1.1` })] })],
        });
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      let heldOnce = false;
      const { log, platform } = await openRunLog(page, async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname.endsWith("/assistant%5B0%5D/log") && !heldOnce) {
          heldOnce = true;
          await held;
          if (outcome === "fails") return problem(503, "WV-UNAVAILABLE")(route);
        }
        return route.fulfill({
          json: logPage([live("assistant[0]"), live("assistant[1]")]),
        });
      });
      const items = log.getByRole("group", { name: "Items of assistant" });
      await expect(items).toContainText("Item 1 of 2");
      await page.clock.fastForward(5_000);
      await expect.poll(() => platform.reads.length).toBe(2);
      await items.getByRole("button", { name: "Next item" }).click();
      release();
      await page.evaluate(() => new Promise((done) => setTimeout(done, 50)));
      await expect(log.locator(".al-refresh")).toHaveCount(0);
      // The picked activation is read 5 s after it was picked, not later.
      await page.clock.fastForward(5_000);
      await expect
        .poll(
          () =>
            platform.reads.filter((url) =>
              url.pathname.endsWith("/assistant%5B1%5D/log"),
            ).length,
        )
        .toBe(1);
    });

  test("says how many calls a turn didn't run past its 16", async ({
    page,
  }) => {
    const { log } = await openRunLog(
      page,
      json(
        logPage([
          agentLog({
            turns: [
              turn({ calls: [call()], dropped_tool_calls: 4 }),
              turn({
                turn: 2,
                calls: [call({ instance_key: "assistant#2.1" })],
                dropped_tool_calls: 1,
              }),
            ],
          }),
        ]),
      ),
    );
    await expect(log.locator('[data-turn="1"]')).toContainText(
      "The model asked for 4 more calls. A turn runs at most 16 calls, so they didn't run.",
    );
    await expect(log.locator('[data-turn="2"]')).toContainText(
      "The model asked for 1 more call. A turn runs at most 16 calls, so it didn't run.",
    );
  });

  test("lines up call names with or without an icon, and steps value rows 24 px", async ({
    page,
  }) => {
    const { log } = await openRunLog(
      page,
      json(
        logPage([
          agentLog({
            turns: [
              turn({
                calls: [
                  call({ name: "find_record", target: null }),
                  call({ instance_key: "assistant#1.2" }),
                ],
              }),
            ],
          }),
        ]),
      ),
    );
    const box = async (selector: string) =>
      (await log.locator(selector).boundingBox())!;
    const unknown = await box('[data-call="assistant#1.1"] .al-call-name');
    const known = await box('[data-call="assistant#1.2"] .al-call-name');
    expect(unknown.x).toBe(known.x);
    const [args, result] = await log
      .locator('[data-call="assistant#1.2"] .al-value')
      .all();
    expect(
      (await result.boundingBox())!.y - (await args.boundingBox())!.y,
    ).toBe(24);
  });

  test("brings a long log's first problem turn into view below its totals, and leaves focus where it was", async ({
    page,
  }) => {
    const turns = Array.from({ length: 20 }, (_, index) =>
      turn({
        turn: index + 1,
        calls: [
          call({
            instance_key: `assistant#${index + 1}.1`,
            ...(index === 12
              ? {
                  status: "failed",
                  error: { code: "HTTP_DEADLINE" },
                  output: null,
                }
              : {}),
          }),
        ],
      }),
    );
    const { log, pane } = await openRunLog(
      page,
      json(logPage([agentLog({ turns })])),
    );
    const failed = log.locator('[data-turn="13"]');
    await expect(failed.locator(".al-call")).toBeVisible();
    await expect(failed.locator(".al-call")).toBeInViewport();
    const head = (await log.locator(".al-head").boundingBox())!;
    expect((await failed.boundingBox())!.y).toBeGreaterThanOrEqual(
      head.y + head.height,
    );
    // The totals stick flush with the pane's top edge: no turn shows above them.
    const body = (await pane.locator(".sd-pane-body").boundingBox())!;
    expect(Math.round(head.y)).toBe(Math.round(body.y));
    await expect(pane.getByRole("radio", { name: "Agent log" })).toBeFocused();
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
    const items = log.getByRole("group", { name: "Items of assistant" });
    await expect(items).toContainText("Item 1 of the first 20");
    await expect(log.locator(".al-final-text")).toHaveText("Answer 0");
    await items.getByRole("button", { name: "Next item" }).click();
    await expect(log.locator(".al-final-text")).toHaveText("Answer 1");
    await log.getByRole("button", { name: "Show more" }).click();
    await expect(items).toContainText("Item 2 of 21");
    await expect(log.getByRole("button", { name: "Show more" })).toHaveCount(0);
    expect(platform.reads.at(-1)?.searchParams.get("cursor")).toBe("page-2");
  });

  test("after Show more fails, it waits 5 s with its count before it reads again", async ({
    page,
  }) => {
    const activation = (n: number): AgentLog =>
      agentLog({ instance_key: `assistant[${n}]`, turns: [turn()] });
    const first = Array.from({ length: 20 }, (_, n) => activation(n));
    let more = problem(503, "WV-UNAVAILABLE");
    const { log } = await openRunLog(page, (route) =>
      new URL(route.request().url()).searchParams.get("cursor")
        ? more(route)
        : route.fulfill({ json: logPage(first, "page-2") }),
    );
    const items = log.getByRole("group", { name: "Items of assistant" });
    await log.getByRole("button", { name: "Show more" }).click();
    const button = log.getByRole("button", { name: /^Show more/ });
    await expect(button).toHaveText("Show more in 5 s");
    await expect(button).toBeDisabled();
    // The activations already read stay.
    await expect(items).toContainText("Item 1 of the first 20");
    await page.clock.fastForward(5_000);
    await expect(button).toHaveText("Show more");
    more = json(logPage([activation(20)]));
    await button.click();
    await expect(items).toContainText("Item 1 of 21");
  });
});

test.describe("the agent log's words for each call and memory", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  const refused = (key: string, code: string) =>
    call({
      instance_key: key,
      status: "refused",
      started_at: null,
      ended_at: null,
      output: null,
      error: { code },
    });
  const leftOut = (
    key: string,
    reason: "resource_limit" | "classification_unavailable",
  ) =>
    call({
      instance_key: key,
      output: {
        available: false,
        value: null,
        omissions: [{ path: "", reason }],
      },
    });

  test("says why each refused or unrun call didn't run, what failed, and why a value was left out", async ({
    page,
  }) => {
    const { log } = await openRunLog(
      page,
      json(
        logPage([
          agentLog({
            stop: "final",
            turns: [
              turn({
                calls: [
                  refused("assistant#1.1", "INVALID_ARGUMENTS"),
                  refused("assistant#1.2", "REPEATED_CALL"),
                  refused("assistant#1.3", "TOOL_BUDGET_EXHAUSTED"),
                  call({
                    instance_key: "assistant#1.4",
                    status: "not_run",
                    started_at: null,
                    ended_at: null,
                    output: null,
                  }),
                  leftOut("assistant#1.5", "resource_limit"),
                  leftOut("assistant#1.6", "classification_unavailable"),
                ],
              }),
              turn({
                turn: 2,
                started_at: at(2_000),
                ended_at: at(3_000),
                calls: [
                  call({
                    instance_key: "assistant#2.1",
                    status: "failed",
                    output: null,
                    error: { code: "HTTP_DEADLINE" },
                  }),
                ],
              }),
              turn({
                turn: 3,
                started_at: at(4_000),
                ended_at: at(5_000),
                final: { available: true, value: "Done.", omissions: [] },
              }),
            ],
          }),
        ]),
      ),
    );
    for (const [key, words] of [
      ["assistant#1.1", "The arguments don't fit its fields."],
      ["assistant#1.2", "It repeats an earlier call."],
      ["assistant#1.3", "The agent used all its tool calls."],
      ["assistant#1.4", "The agent stopped first."],
      ["assistant#1.5", "The platform left this out (too large)."],
      ["assistant#1.6", "The platform left this out (no reason given)."],
      ["assistant#2.1", "HTTP_DEADLINE"],
    ])
      await expect(callRow(log, key), key).toContainText(words);
    await expect(callRow(log, "assistant#1.4")).toContainText("Not run");
    await expect(callRow(log, "assistant#2.1")).toContainText("Failed");
    // A turn's line counts what went wrong in it.
    await expect(turnButton(log, 2)).toContainText("1 tool call · 1 failed");
    await expect(log.locator(".al-memory")).toHaveText("MemoryThis step only");
  });

  for (const [what, memory, words] of [
    [
      "a conversation that had expired",
      {
        scope: "conversation",
        loaded: 0,
        conversation: { key_hash: "b".repeat(64), version: 4, expired: true },
      },
      "The conversation had expired, so the agent started empty.",
    ],
    [
      "a conversation with nothing earlier",
      {
        scope: "conversation",
        loaded: 0,
        conversation: { key_hash: "c".repeat(64), version: 1, expired: false },
      },
      "Loaded no messages from earlier runs.",
    ],
  ] as const)
    test(`says so in its memory row for ${what}`, async ({ page }) => {
      const { log } = await openRunLog(
        page,
        json(
          logPage([
            agentLog({
              memory: memory as never,
              turns: [
                turn({
                  final: { available: true, value: "Done.", omissions: [] },
                }),
              ],
            }),
          ]),
        ),
      );
      await expect(log.locator(".al-memory")).toHaveText(`Memory${words}`);
    });
});

test.describe("the agent log of a simulation without saved turns", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("says the test answer has no turns", async ({ page }) => {
    const log = await openSimulatedLog(page, { turns: false });
    await expect(log).toContainText("The test answer has no turns.");
    await expect(log).not.toContainText("This run has no turns.");
  });
});

test.describe("the agent log when the workspace changes", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("drops a read still out when the environment changes, and reads nothing more of the old run", async ({
    page,
  }) => {
    await page.clock.install({ time: new Date(NOW) });
    await useNewEditor(page);
    await platformHost(page, {
      platforms: [acmePlatform()],
      active: "Acme",
      test: (host) => ({
        json: {
          session: host.session(),
          identity: {
            ...host.identity(),
            grants: host.identity().grants.map((grant) => ({
              ...grant,
              capabilities: [...allCapabilities, "compile"],
            })),
          },
          workspaces: host.current?.workspaces ?? [],
          truncated: false,
          workspace_revoked: false,
        },
      }),
    });
    await routeRuns(page, [agentRun()], { unavailable: false });
    await page.route("**/projects/*/workflows/*/export", (route) =>
      route.fulfill({ json: { id: VERSIONS.current, document: WORKFLOW } }),
    );
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const reads: string[] = [];
    await page.route("**/environments/*/runs/*/agents/**", async (route) => {
      reads.push(route.request().url());
      await held;
      // A running agent: an answer kept after the switch would read again.
      await route
        .fulfill({
          json: logPage([
            { ...RECORDED, status: "running", stop: null, ended_at: null },
          ]),
        })
        .catch(() => undefined);
    });
    await newWorkflow(page);
    await new DesignerPage(page).setSource(JSON.stringify(WORKFLOW, null, 2));
    const runs = runsPage(page);
    await runs.tabs.getByRole("tab", { name: "Runs" }).click();
    await runs.row(LOG_RUN).click();
    await expect(
      runs.canvas.locator(".run-header").getByRole("heading"),
    ).toHaveText(`Run ${LOG_RUN.slice(0, 8)}`);
    const details = new StepDetailsPage(page);
    await details.openWithKeyboard("assistant");
    const pane = await outputPane(details);
    await pane.getByRole("radio", { name: "Agent log" }).click();
    await expect.poll(() => reads.length).toBe(1);
    // Step details covers the workspace switch: it closes first.
    await page.keyboard.press("Escape");
    await page.locator(".platform-indicator").click();
    await page.getByRole("button", { name: "Switch workspace" }).click();
    await page
      .getByRole("radio", { name: "Acme / Payments / Staging" })
      .check();
    await page.getByRole("button", { name: "Start working" }).click();
    await expect(runs.canvas.locator(".run-header")).toHaveCount(0);
    // Staging's Runs tab has settled before the old answer arrives.
    await expect(runs.panel).toContainText("in Staging");
    release();
    for (let minute = 0; minute < 6; minute++)
      await page.clock.fastForward(60_000);
    await page.evaluate(() => new Promise((done) => setTimeout(done, 50)));
    // The old run's answer showed nowhere, and nothing read it again.
    expect(reads).toHaveLength(1);
    await expect(page.locator("body")).not.toContainText(
      "a lead asked for a confirmation",
    );
  });
});

test.describe("the agent log of a simulation", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("shows the saved turns with each call's test result, with no times and no tokens", async ({
    page,
  }) => {
    const log = await openSimulatedLog(page);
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
