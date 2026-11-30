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
// An agent's tools at four sizes: a tool's action line takes one line and
// gives way first, in the list and on the open tool's back line.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { stringify } from "yaml";
import { useNewEditor } from "./canvas-po";
import { applySource } from "./owned-actions";
import { StepDetailsPage } from "./step-details-po";
import { connected, newWorkflow, showView } from "./support";

const SIZES = [
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 768, height: 1024 },
  { width: 360, height: 640 },
];
const action = (name: string, sideEffect: string) => ({
  apiVersion: "weave/v1alpha1",
  kind: "Action",
  metadata: { name, version: "1.0.0" },
  spec: {
    implementation: { uses: "weave-http@2.0.0" },
    sideEffect,
    timeoutSeconds: 30,
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, reason: { type: "string" } },
    },
    outputSchema: { type: "object" },
    connection: { connector: "weave-http@2.0.0" },
  },
});
const LONG = "archive_records_of_the_northern_region";
const source = stringify({
  apiVersion: "weave/v1alpha1",
  kind: "Workflow",
  metadata: { name: "agent-geometry", version: "1.0.0" },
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
        review: {
          assignment: "leads",
          expirySeconds: 86400,
          distinctReviewer: false,
        },
        tools: [
          {
            name: LONG,
            description: "Archives a record. ".repeat(30),
            action: "records.archive-in-the-northern-region@1.0.0",
            connection: "records",
            approval: "auto",
          },
          {
            name: "look_up",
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

async function openAgent(page: Page, size: (typeof SIZES)[number]) {
  await useNewEditor(page);
  await connected(page, {
    catalog: [
      {
        id: "act-archive",
        document: action(
          "records.archive-in-the-northern-region",
          "non_idempotent",
        ),
      },
      { id: "act-get", document: action("records.get", "read_only") },
    ] as never,
  });
  await newWorkflow(page);
  await applySource(page, source);
  await page.setViewportSize(size);
  const details = new StepDetailsPage(page);
  if (size.width < 768) {
    const outline = page.getByRole("tree", { name: "Workflow steps" });
    if (!(await outline.isVisible())) await showView(page, "Outline");
    await outline.getByRole("treeitem", { name: /assistant/ }).click();
    await page
      .locator("#inspector")
      .getByRole("button", { name: "Open step details", exact: true })
      .click();
  } else await details.open("assistant");
  return details.field("tools");
}

/** Opens the long-named tool once its action is read. */
async function openTool(tools: Locator) {
  await tools.getByRole("button", { name: new RegExp(`^${LONG}, `) }).click();
  const back = tools.locator(".agent-tool-back");
  await expect(back).toBeVisible();
  await expect(
    tools.getByRole("switch", { name: "Ask a person to review each call" }),
  ).toBeVisible();
  return back;
}

for (const size of SIZES)
  test(`at ${size.width} px a tool's action line takes one line and gives way first, its whole text in its title`, async ({
    page,
  }) => {
    const tools = await openAgent(page, size);
    const lines = (scope: Locator) =>
      scope.locator(".agent-tool-what").evaluateAll((spans) =>
        spans.map((span) => {
          const box = span.getBoundingClientRect();
          const row = span.closest(".agent-tool-open, .agent-tool-back")!;
          const status = row.querySelector(".agent-tool-effect");
          const name = row.querySelector(".agent-tool-name")!;
          return {
            title: span.getAttribute("title"),
            text: span.textContent!.trim(),
            height: box.height,
            lineHeight: parseFloat(getComputedStyle(span).lineHeight),
            // Room to the row's status, when it has one.
            gap: status?.textContent?.trim()
              ? status.getBoundingClientRect().left - box.right
              : null,
            // The name has all the room it needs before the action line
            // gets any: cut only where it can't fit on its own.
            nameRoom:
              name.clientWidth + 1 >=
              Math.min(name.scrollWidth, name.parentElement!.clientWidth),
            under: box.top >= name.getBoundingClientRect().bottom - 1,
          };
        }),
      );
    // In the list: one line each, 12 px from the row's status.
    await expect(tools.locator(".agent-tool-row")).toHaveCount(2);
    const rows = await lines(tools.locator(".agent-tool-list"));
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.title).toBe(row.text);
      expect(row.height).toBeLessThanOrEqual(row.lineHeight + 1);
      if (row.gap !== null) expect(row.gap).toBeGreaterThanOrEqual(12 - 0.5);
    }
    // On the back line the tool's whole name shows: the action line gives
    // way, beside it from a 480 px form, under it below.
    await openTool(tools);
    const [line] = await lines(tools.locator(".agent-tool-back"));
    expect(line.title).toBe(line.text);
    expect(line.height).toBeLessThanOrEqual(line.lineHeight + 1);
    expect(line.nameRoom).toBe(true);
    const form = await tools.evaluate(
      (field) => field.closest(".sd-pane")!.getBoundingClientRect().width,
    );
    expect(line.under).toBe(form < 480);
  });
