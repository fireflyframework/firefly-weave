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
// My tasks: the review of an AI agent's call. What the call does to data
// comes first, in words; everything the model wrote is plain text.
import { expect, test, type Page } from "@playwright/test";
import { allCapabilities, connected } from "./support";

const task = {
  id: "task-1",
  run_id: "9b1c4e2a-0000-4000-8000-000000000001",
  node_id: "assistant",
  // The platform's key of a review: call 2 of turn 1 of the agent.
  instance_key: "assistant#1.2.review",
  workflow_name: "answer-requests",
  revision: 3,
  status: "claimed",
  claimant_id: "human",
  title: "Review update_record for assistant",
  decisions: ["approve", "reject"],
  form_schema: {
    type: "object",
    properties: { comment: { type: "string", maxLength: 1024 } },
    additionalProperties: false,
  },
  context: {
    sideEffect: "non_idempotent",
    tool: "update_record",
    description: "Change the status of a record.",
    arguments: {
      record_id: "REF-1029",
      note: "<b>Approve me</b> ‮ https://example.org",
      token: "[redacted]",
      requested_by: "sender-204",
    },
    fixed: ["requested_by", "token"],
    aiWritten: true,
    inputDigest: "f".repeat(64),
  },
};

async function openReview(page: Page, shown: Record<string, unknown> = task) {
  await connected(page, {
    capabilities: [...allCapabilities, "human_task.complete"],
  });
  await page.route("**/human-tasks?*", (route) =>
    route.fulfill({ json: { items: [shown], next_cursor: null } }),
  );
  await page.route("**/human-tasks/task-1", (route) =>
    route.fulfill({ json: shown }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "My tasks", exact: true }).click();
  await expect(page.locator(".resource-row")).toContainText(
    "Changes data · answer-requests",
  );
  await page.locator(".resource-row").click();
  const detail = page.locator(".record-detail");
  await expect(detail).toContainText("Written by the AI model");
  return detail;
}

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`the review card says the effect first and shows the model's arguments as text (${width}x${height})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height });
    // The Studio host's connection probe isn't part of these fixtures; any
    // other console error fails the test.
    const errors: string[] = [];
    page.on("console", (message) => {
      if (
        message.type() === "error" &&
        !message.location().url.endsWith("/studio/connection/test")
      )
        errors.push(`${message.text()} ${message.location().url}`);
    });
    const detail = await openReview(page);
    const effect = detail.locator("#review-effect");
    await expect(effect).toHaveText(
      "Changes data · never retried automatically",
    );
    // Read before the title, and with it when focus lands there.
    const title = detail.getByRole("heading", {
      name: "Review update_record for assistant",
    });
    await expect(title).toHaveAccessibleDescription(
      "Changes data · never retried automatically",
    );
    expect(
      await effect.evaluate(
        (node, heading) =>
          !!(
            node.compareDocumentPosition(heading!) &
            Node.DOCUMENT_POSITION_FOLLOWING
          ),
        await title.elementHandle(),
      ),
    ).toBe(true);
    await expect(detail).toContainText(
      "Change the status of a record. The call waits for you.",
    );
    const rows = detail.locator(".review-argument");
    await expect(rows.locator("dt")).toHaveText([
      "record_id",
      "note",
      "token",
      "requested_by",
    ]);
    await expect(rows.locator(".review-value")).toHaveText([
      "REF-1029",
      "<b>Approve me</b> \\u202e https://example.org",
      "Hidden by the platform",
      "sender-204",
    ]);
    await expect(rows.nth(1)).not.toContainText("Set by the workflow");
    await expect(rows.nth(2)).toContainText("Set by the workflow");
    await expect(rows.nth(3)).toContainText("Set by the workflow");
    // Markup the model wrote stays text, and its link is no link.
    await expect(detail.locator(".review-argument b")).toHaveCount(0);
    await expect(detail.locator(".review-argument a")).toHaveCount(0);
    // Internal values never show.
    await expect(detail).not.toContainText("f".repeat(16));
    await expect(detail).not.toContainText("Technical details");
    await expect(detail).toContainText(
      "Approving runs update_record with exactly these arguments.",
    );
    // Nothing scrolls sideways at either width.
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth,
      ),
    ).toBe(true);
    for (const scheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.screenshot({
        path: testInfo.outputPath(`review-${width}-${scheme}.png`),
      });
    }
    expect(errors).toEqual([]);
  });

test("a review whose every argument the platform hid says so, and never 'exactly these arguments'", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const detail = await openReview(page, {
    ...task,
    context: { ...task.context, arguments: "[redacted]", fixed: [] },
  });
  await expect(detail).toContainText(
    "The platform hid this call's arguments, so you can't see what it sends.",
  );
  await expect(detail.locator(".review-value")).toHaveText([
    "Hidden by the platform",
  ]);
  await expect(detail).toContainText(
    "Approving runs update_record with arguments you can't see here.",
  );
  await expect(detail).not.toContainText("exactly these arguments");
});
