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
// Validate on a workflow with an AI agent: its message counts what Problems
// lists, so a review finding Problems drops is not reported as a problem.
import { expect, test, type Page } from "@playwright/test";
import { stringify } from "yaml";
import { useNewEditor } from "./canvas-po";
import { applySource } from "./owned-actions";
import { connected, newWorkflow } from "./support";

const READ_ONLY_ACTION = {
  apiVersion: "weave/v1alpha1",
  kind: "Action",
  metadata: { name: "records.get", version: "1.0.0" },
  spec: {
    implementation: { uses: "weave-http@2.0.0" },
    sideEffect: "read_only",
    timeoutSeconds: 30,
    inputSchema: { type: "object", properties: { id: { type: "string" } } },
    outputSchema: { type: "object" },
    connection: { connector: "weave-http@2.0.0" },
  },
};
const SOURCE = stringify({
  apiVersion: "weave/v1alpha1",
  kind: "Workflow",
  metadata: { name: "agent-validate", version: "1.0.0" },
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
    llmProfiles: { assistant: { provider: "ollama", model: "qwen3:4b" } },
    steps: [
      {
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
            action: "records.get@1.0.0",
            connection: "records",
          },
        ],
        memory: { scope: "step", window: 24, contextTokens: 8192 },
        limits: {
          maxIterations: 6,
          maxToolCalls: 12,
          parallelToolCalls: 4,
          maxTotalTokens: 60000,
          timeoutSeconds: 900,
          onToolError: "return_to_model",
        },
      },
    ],
    output: { literal: null },
  },
});

/**
 * The local check, as the compiler runs it without the project's catalog: it
 * fails closed and asks who reviews every action tool, a read-only one too.
 */
async function failClosedChecks(page: Page) {
  await page.route("**/studio/local/validate", (route) =>
    route.fulfill({
      json: {
        validationOk: false,
        errorCount: 1,
        diagnostics: [
          {
            code: "WV-COMP-AGENT_REVIEW",
            severity: "error",
            path: "/spec/steps/0/tools/0",
            message: "Nobody reviews this tool's calls.",
          },
        ],
        partial: true,
      },
    }),
  );
}

test("Validate counts only what Problems lists when it drops a read-only tool's review", async ({
  page,
}) => {
  await useNewEditor(page);
  await connected(page, {
    catalog: [{ id: "act-get", document: READ_ONLY_ACTION }] as never,
  });
  let served = false;
  await page.route("**/actions/act-get/export", async (route) => {
    await route.fulfill({
      json: { id: "act-get", document: READ_ONLY_ACTION },
    });
    served = true;
  });
  await failClosedChecks(page);
  await newWorkflow(page);
  await applySource(page, SOURCE);
  const problems = page.getByRole("region", { name: "Compiler diagnostics" });
  await expect(
    problems.getByRole("button", { name: "Diagnostics" }),
  ).toBeVisible();
  await expect.poll(() => served).toBe(true);
  await expect(problems.locator(".diagnostic-text")).toHaveCount(0);

  await page.getByRole("button", { name: "Validate", exact: true }).click();

  // The check still fails closed, so Validate says why Publish can't go
  // ahead instead of counting a problem Problems doesn't list.
  await expect(page.locator(".toast")).toContainText(
    "Your account can't check workflows against the project catalog.",
  );
  await expect(page.locator(".toast")).not.toContainText("problem");
  await expect(problems.locator(".diagnostic-text")).toHaveCount(0);
});
