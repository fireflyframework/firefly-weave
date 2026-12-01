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
// The Runs tab on a run whose AI agent failed: step details' Output says
// what happened, why (from what the run recorded: the version's limits, the
// agent log, the bound AI connection), the code, and one action that opens
// where it is fixed.
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { AgentLog } from "../../src/app/editor/agents/agent-log-api";
import {
  LOG_RUN,
  agentLog,
  call,
  page as logPage,
  turn,
} from "../agent-log-fixture";
import { WORKFLOW, agentRun, turnButton } from "./agent-log-po";
import { allCapabilities } from "./support";
import { openRunsTab, type RunFixture } from "./runs-po";
import { StepDetailsPage } from "./step-details-po";
import { outputPane } from "./test-data-po";

const REVISION = "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
const CONNECTION = "3e4f5a6b-7c8d-4e9f-8a0b-1c2d3e4f5a6b";

/** The agent's run, stopped at the agent with `code`; its activation bound `ai` to ollama-local. */
function failedRun(code: string): RunFixture {
  const base = agentRun();
  const view = base.view as {
    state: Record<string, unknown>;
    activation: { request: Record<string, unknown> };
  };
  const { output: _output, ...fact } = base.facts[0];
  return {
    ...base,
    summary: {
      ...base.summary,
      status: "failed",
      failed_step: { node_id: "assistant", instance_key: "", error_code: code },
    },
    view: {
      ...base.view,
      activation: {
        ...view.activation,
        request: {
          ...view.activation.request,
          connection_revision_ids: { ai: REVISION, records: REVISION },
        },
      },
      state: { ...view.state, status: "failed", steps: {} },
    },
    facts: [{ ...fact, status: "failed", error_code: code }],
  };
}

/**
 * The agent's run while a call of its holds a WV-TASK-AMBIGUOUS incident, as
 * the platform keeps it: the agent still in `active` (close_agent keeps its
 * key), the incident at the call's own key, and the run suspended.
 */
function heldRun(): RunFixture {
  const base = agentRun();
  const view = base.view as { state: Record<string, unknown> };
  const { output: _output, ...fact } = base.facts[0];
  return {
    ...base,
    summary: {
      ...base.summary,
      status: "suspended",
      ended_at: null,
      duration_ms: null,
      failed_step: null,
      active_incidents: 1,
    },
    view: {
      ...base.view,
      state: {
        ...view.state,
        status: "suspended",
        steps: {},
        active: ["assistant", "assistant#2.1"],
        incidents: {
          "assistant#2.1:0": {
            node_id: "assistant#2.1",
            generation: 0,
            code: "WV-TASK-AMBIGUOUS",
            origin_code: null,
          },
        },
      },
    },
    facts: [{ ...fact, status: "running", ended_at: null, duration_ms: null }],
  };
}

/** The Runs tab on the run, step details on the agent's Output. */
async function openFailure(
  page: Page,
  run: RunFixture,
  /** The agent log, or "refused": the platform refuses to read it. */
  log: AgentLog | "refused",
  capabilities: string[] = [...allCapabilities, "compile"],
  /** More routes, after the platform's own. */
  routes: () => Promise<void> = async () => undefined,
): Promise<{ pane: Locator; banner: Locator; details: StepDetailsPage }> {
  const { runs } = await openRunsTab(page, {
    runs: [run],
    workflow: WORKFLOW,
    unavailable: false,
    capabilities,
    before: async () => {
      await routes();
      await page.route("**/projects/*/workflows/*/export", (route) =>
        route.fulfill({ json: { id: base(), document: WORKFLOW } }),
      );
      await page.route("**/environments/*/runs/*/agents/**", (route) =>
        log === "refused"
          ? route.fulfill({
              status: 403,
              json: {
                status: 403,
                code: "WV-FORBIDDEN",
                message: "This account can't read this run.",
              },
            })
          : route.fulfill({ json: logPage([log]) }),
      );
      await page.route("**/environments/*/bindable-connections?*", (route) =>
        route.fulfill({
          json: {
            items: [
              {
                connection_id: CONNECTION,
                revision_id: REVISION,
                name: "ollama-local",
                connector: "weave-agentic-provider@1.0.0",
                enabled: true,
                endpoint_origin: "http://ollama.internal:11434",
              },
            ],
            next_cursor: null,
          },
        }),
      );
    },
  });
  await runs.row(LOG_RUN).click();
  await expect(
    runs.canvas.locator(".run-header").getByRole("heading"),
  ).toHaveText(`Run ${LOG_RUN.slice(0, 8)}`);
  const details = new StepDetailsPage(page);
  // Below 768 px, Enter on a tile of the Runs canvas doesn't open step details.
  if ((page.viewportSize()?.width ?? 0) < 768) await details.open("assistant");
  else await details.openWithKeyboard("assistant");
  const pane = await outputPane(details);
  return { pane, banner: pane.locator(".pane-agent-failure"), details };
}
const base = () => agentRun().versionId;

const failedLog = (extra: Partial<AgentLog> = {}) =>
  agentLog({ status: "failed", stop: null, ...extra });

test.describe("an AI agent that failed in a run", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("a failed tool names the call and its code, and Open turn 2 shows that turn in the agent log", async ({
    page,
  }) => {
    const log = failedLog({
      error: { code: "WV-AGENT-TOOL-FAILED" },
      turns: [
        turn({ turn: 1, calls: [call()] }),
        turn({
          turn: 2,
          calls: [
            call({
              instance_key: "assistant#2.1",
              status: "failed",
              error: { code: "HTTP_DEADLINE" },
              output: null,
            }),
          ],
        }),
      ],
    });
    const { pane, banner } = await openFailure(
      page,
      failedRun("WV-AGENT-TOOL-FAILED"),
      log,
    );
    await expect(banner.locator(".pane-agent-failure-lines")).toHaveText([
      "A tool the agent called failed.",
      "look_up_record failed: HTTP_DEADLINE. The step fails when a tool fails.",
      "WV-AGENT-TOOL-FAILED",
    ]);
    // One banner: the run's plain failed line doesn't stand beside it.
    await expect(pane).not.toContainText("This step failed in run");
    await banner.getByRole("button", { name: "Open turn 2" }).click();
    const agentLogView = pane.locator("weave-agent-log");
    await expect(
      pane.getByRole("radio", { name: "Agent log" }),
    ).toHaveAttribute("aria-checked", "true");
    await expect(turnButton(agentLogView, 2)).toBeFocused();
    await expect(turnButton(agentLogView, 2)).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expect(turnButton(agentLogView, 2)).toBeInViewport();
  });

  test("the limit of turns says how many it made and Open Limits shows Turns of the version that ran", async ({
    page,
  }) => {
    const { banner, details } = await openFailure(
      page,
      failedRun("WV-AGENT-ITERATIONS"),
      failedLog({ error: { code: "WV-AGENT-ITERATIONS" } }),
    );
    await expect(banner.locator(".pane-agent-failure-lines")).toHaveText([
      "The agent reached its limit of turns.",
      "It made 6 turns without a final answer.",
      "WV-AGENT-ITERATIONS",
    ]);
    await banner.getByRole("button", { name: "Open Limits" }).click();
    // The version's limits are the defaults, so Limits shows only once asked for.
    const turns = details
      .dialogFor("assistant")
      .locator('[data-param="maxIterations"] input');
    await expect(turns).toBeFocused();
    await expect(turns).toHaveValue("6");
    await expect(turns).toBeInViewport();
  });

  test("a model the endpoint doesn't have names it and its connection, and Open Model shows Model", async ({
    page,
  }) => {
    const { banner, details } = await openFailure(
      page,
      failedRun("LLM_MODEL_NOT_FOUND"),
      failedLog({ error: { code: "LLM_MODEL_NOT_FOUND" } }),
    );
    await expect(banner.locator(".pane-agent-failure-lines")).toHaveText([
      "The model is not installed on the endpoint.",
      "qwen3:4b isn't on ollama-local.",
      "LLM_MODEL_NOT_FOUND",
    ]);
    await banner.getByRole("button", { name: "Open Model" }).click();
    // The run's version is read-only: Model shows, in the version that ran.
    const model = details
      .dialogFor("assistant")
      .locator('[data-param="model"]');
    await expect(model).toBeInViewport();
    await expect(model.getByRole("combobox", { name: "Model" })).toBeDisabled();
  });

  test("a prompt too long asks for fewer messages, and Open Memory shows Memory", async ({
    page,
  }) => {
    const { banner, details } = await openFailure(
      page,
      failedRun("LLM_CONTEXT_LIMIT"),
      failedLog({ error: { code: "LLM_CONTEXT_LIMIT" } }),
    );
    await expect(banner.locator(".pane-agent-failure-lines")).toHaveText([
      "The prompt is too long for the model's context.",
      "Keep fewer messages, or shorten the instructions.",
      "LLM_CONTEXT_LIMIT",
    ]);
    const memory = details
      .dialogFor("assistant")
      .locator('[data-param="memory.scope"]');
    // Memory starts below the fold of a 900 px window.
    await expect(memory).not.toBeInViewport({ ratio: 0.5 });
    await banner.getByRole("button", { name: "Open Memory" }).click();
    await expect(memory).toBeInViewport({ ratio: 0.5 });
  });

  test("a call that may have changed data names it while the agent still runs, and Open in Operate opens the run there", async ({
    page,
  }) => {
    // The agent hasn't failed: it waits on the call in doubt, beside one
    // that finished in the same turn.
    const log = agentLog({
      status: "running",
      stop: null,
      turns: [
        turn({
          turn: 2,
          calls: [
            call({
              instance_key: "assistant#2.1",
              name: "update_record",
              status: "running",
              output: null,
            }),
            call({ instance_key: "assistant#2.2", name: "look_up_record" }),
          ],
        }),
      ],
    });
    const { banner } = await openFailure(page, heldRun(), log);
    await expect(banner.locator(".pane-agent-failure-lines")).toHaveText([
      "update_record may have changed data.",
      "Nobody knows whether it finished. Someone must resolve it in Operate.",
      "WV-TASK-AMBIGUOUS",
    ]);
    await banner.getByRole("button", { name: "Open in Operate" }).click();
    await expect(page).toHaveURL(new RegExp(`/runs/${LOG_RUN}$`));
  });

  test("a call that may have changed data names the agent while its log can't be read, and Open in Operate opens the run there", async ({
    page,
  }) => {
    const { banner } = await openFailure(page, heldRun(), "refused");
    await expect(banner.locator(".pane-agent-failure-lines")).toHaveText([
      "One of assistant's tool calls may have changed data.",
      "Nobody knows whether it finished. Someone must resolve it in Operate.",
      "WV-TASK-AMBIGUOUS",
    ]);
    // Its way out is the same as when the log names the call.
    await banner.getByRole("button", { name: "Open in Operate" }).click();
    await expect(page).toHaveURL(new RegExp(`/runs/${LOG_RUN}$`));
  });

  test("an endpoint that didn't answer says what to check, and Open connection opens its page in Connections", async ({
    page,
  }) => {
    const ollama = {
      id: CONNECTION,
      name: "ollama-local",
      connector: "weave-agentic-provider@1.0.0",
      revision: 1,
      enabled: true,
    };
    const { banner } = await openFailure(
      page,
      failedRun("LLM_UNREACHABLE"),
      failedLog({ error: { code: "LLM_UNREACHABLE" } }),
      undefined,
      async () => {
        // Connections lists it, and opening it reads its details.
        await page.route("**/environments/*/connections?*", (route) =>
          route.fulfill({ json: { items: [ollama], next_cursor: null } }),
        );
        await page.route(
          `**/environments/*/connections/${CONNECTION}`,
          (route) => route.fulfill({ json: ollama }),
        );
      },
    );
    await expect(banner.locator(".pane-agent-failure-lines")).toHaveText([
      "Weave could not reach the endpoint.",
      "Check the address of ollama-local and that its server is running.",
      "LLM_UNREACHABLE",
    ]);
    await banner.getByRole("button", { name: "Open connection" }).click();
    await expect(page).toHaveURL(/\/connections$/);
    // Its page: the list with ollama-local chosen, and its details beside it.
    await expect(
      page.locator('.resource-table [aria-current="true"]'),
    ).toContainText("ollama-local");
    await expect(page.locator(".record-detail")).toContainText(
      "AI connections are set up and tested in Settings › AI models.",
    );
  });

  test("Open connection opens a connection past the first page of Connections", async ({
    page,
  }) => {
    const ollama = {
      id: CONNECTION,
      name: "ollama-local",
      connector: "weave-agentic-provider@1.0.0",
      revision: 1,
      enabled: true,
    };
    const { banner } = await openFailure(
      page,
      failedRun("LLM_UNREACHABLE"),
      failedLog({ error: { code: "LLM_UNREACHABLE" } }),
      undefined,
      async () => {
        // The list's first page holds another connection; ollama-local is further on.
        await page.route("**/environments/*/connections?*", (route) =>
          route.fulfill({
            json: {
              items: [
                {
                  ...ollama,
                  id: "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d",
                  name: "crm-api",
                  connector: "weave-http@1.0.0",
                },
              ],
              next_cursor: "next-page",
            },
          }),
        );
        await page.route(
          `**/environments/*/connections/${CONNECTION}`,
          (route) => route.fulfill({ json: ollama }),
        );
      },
    );
    await banner.getByRole("button", { name: "Open connection" }).click();
    await expect(page).toHaveURL(/\/connections$/);
    await expect(
      page.locator('.resource-table [aria-current="true"]'),
    ).toContainText("ollama-local");
    await expect(page.locator(".record-detail")).toContainText(
      "AI connections are set up and tested in Settings › AI models.",
    );
  });

  test("without permission to manage connections, the endpoint banner asks an administrator and has no button", async ({
    page,
  }) => {
    const { banner } = await openFailure(
      page,
      failedRun("LLM_UNREACHABLE"),
      failedLog({ error: { code: "LLM_UNREACHABLE" } }),
      [...allCapabilities, "compile"].filter(
        (capability) => capability !== "connection.manage",
      ),
    );
    await expect(banner.locator(".pane-agent-failure-lines")).toHaveText([
      "Weave could not reach the endpoint.",
      "Check the address of ollama-local and that its server is running. Ask an administrator to check it.",
      "LLM_UNREACHABLE",
    ]);
    await expect(banner.getByRole("button")).toHaveCount(0);
  });
});

/** `target` holds focus with its ring, whole in the window, and nothing in step details covers it. */
async function expectFocusShown(target: Locator) {
  await expect(target).toBeFocused();
  // Reached from the keyboard, so the focus ring shows (WCAG 2.4.7).
  await expect(target).toHaveCSS("outline-style", "solid");
  await expect(target).toBeInViewport({ ratio: 1 });
  await expect
    .poll(() =>
      target.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(
          box.left + box.width / 2,
          box.top + box.height / 2,
        );
        return !!hit && element.contains(hit);
      }),
    )
    .toBe(true);
}

test.describe("an AI agent that failed in a run, on a phone", () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test("Open Memory shows Memory in Parameters and moves focus to it", async ({
    page,
  }) => {
    const { banner, details } = await openFailure(
      page,
      failedRun("LLM_CONTEXT_LIMIT"),
      failedLog({ error: { code: "LLM_CONTEXT_LIMIT" } }),
    );
    await banner.getByRole("button", { name: "Open Memory" }).focus();
    await page.keyboard.press("Enter");
    // Memory's card header names the field, so its label is for assistive
    // technology only: the read-only field itself takes focus, named by it.
    const memory = details
      .dialogFor("assistant")
      .locator('[data-param="memory.scope"]');
    await expectFocusShown(memory);
    await expect(memory).toHaveAccessibleName("What the agent remembers");
  });

  test("Open Model shows Model in Parameters and moves focus to its label", async ({
    page,
  }) => {
    const { banner, details } = await openFailure(
      page,
      failedRun("LLM_MODEL_NOT_FOUND"),
      failedLog({ error: { code: "LLM_MODEL_NOT_FOUND" } }),
    );
    await banner.getByRole("button", { name: "Open Model" }).focus();
    await page.keyboard.press("Enter");
    const model = details
      .dialogFor("assistant")
      .locator('[data-param="model"]');
    await expect(model).toBeInViewport({ ratio: 0.5 });
    await expectFocusShown(model.locator(".param-label").first());
    await expect(model.locator(".param-label").first()).toHaveText("Model");
  });
});
