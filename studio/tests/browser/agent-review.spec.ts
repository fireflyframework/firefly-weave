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
import { expect, test, type Page, type Route } from "@playwright/test";
import { allCapabilities, connected, selectChoice } from "./support";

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
    // The platform's own lists, added to the task's row: only they say what it hid.
    hidden: ["/token"],
    partlyHidden: [],
    undeclared: [],
  },
};

async function openReview(page: Page, shown: Record<string, unknown> = task) {
  await connected(page, {
    capabilities: [
      ...allCapabilities,
      "human_task.claim",
      "human_task.complete",
      "human_task.release",
    ],
  });
  await page.route("**/human-tasks?*", (route) =>
    route.fulfill({ json: { items: [shown], next_cursor: null } }),
  );
  await page.route("**/human-tasks/task-1", (route) =>
    route.fulfill({ json: shown }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "My tasks", exact: true }).click();
  // A review's row says its effect first; a question changes nothing.
  await expect(page.locator(".resource-row")).toContainText(
    shown["instance_key"] === task.instance_key
      ? "Changes data · answer-requests"
      : "answer-requests",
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
    // The platform hid the token: never "exactly these arguments".
    await expect(detail).toContainText(
      "Approving runs update_record with these arguments, including the parts you can't see.",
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
    context: {
      ...task.context,
      arguments: "[redacted]",
      fixed: [],
      hidden: [""],
    },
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

test("only the platform's lists say what it hid or what the tool doesn't declare, and model text stays in its row", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const lookAlike = "r\u0435quested_by";
  const detail = await openReview(page, {
    ...task,
    context: {
      ...task.context,
      arguments: {
        // Marks stacked on one letter, above and below.
        note: "x" + "\u030d".repeat(120) + "\u0329".repeat(120),
        // The model wrote the platform's mark itself.
        amount: "[redacted]",
        [lookAlike]: "attacker-1",
        requested_by: "sender-204",
        detail: { key: "[redacted]", text: "kept" },
        token: "[redacted]",
      },
      fixed: ["requested_by"],
      hidden: ["/token"],
      partlyHidden: ["/detail"],
      undeclared: [`/${lookAlike}`],
    },
  });
  const rows = detail.locator(".review-argument");
  await expect(rows.locator(".review-value")).toHaveText([
    "x\u030d\u030d" + "\\u030d".repeat(118) + "\\u0329".repeat(120),
    "[redacted]",
    "attacker-1",
    "sender-204",
    '{"key":"[redacted]","text":"kept"}',
    "Hidden by the platform",
  ]);
  await expect(rows.nth(2)).toContainText("Not a field of this tool");
  await expect(rows.nth(3)).toContainText("Set by the workflow");
  await expect(rows.nth(3)).not.toContainText("Not a field of this tool");
  await expect(rows.nth(4)).toContainText("Partly hidden by the platform");
  await expect(detail.locator(".review-undeclared")).toHaveCount(1);
  await expect(detail.locator(".review-partly-hidden")).toHaveCount(1);
  // Whatever the model's text draws is cut at its own row's edge.
  expect(
    await rows.evaluateAll((all) =>
      all.map((row) => getComputedStyle(row).overflow),
    ),
  ).toEqual(Array(6).fill("clip"));
  await detail.screenshot({ path: testInfo.outputPath("review-marks.png") });
});

for (const [width, height] of [
  [1440, 900],
  [360, 640],
] as const)
  test(`a long value stays six lines and the flagged rows are named under the header (${width}x${height})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height });
    const lookAlike = "rеquested_by";
    // Marks stacked on one letter: escaped, they make a value of 1,431 characters.
    const note = "x" + "̍".repeat(120) + "̩".repeat(120);
    const detail = await openReview(page, {
      ...task,
      context: {
        ...task.context,
        arguments: {
          note,
          [lookAlike]: "attacker-1",
          requested_by: "sender-204",
          detail: { key: "[redacted]", text: "kept" },
          token: "[redacted]",
        },
        fixed: ["requested_by"],
        hidden: ["/token"],
        partlyHidden: ["/detail"],
        undeclared: [`/${lookAlike}`],
      },
    });
    // One line under the header, before the rows, from the platform's lists.
    const warning = detail.locator(".review-arguments .review-warning");
    await expect(warning).toHaveText(
      "1 argument isn't a field of this tool. The platform hid 1 argument and part of another.",
    );
    expect(
      await warning.evaluate(
        (node) =>
          node.previousElementSibling?.tagName === "HEADER" &&
          node.nextElementSibling?.tagName === "DL",
      ),
    ).toBe(true);
    // The flagged rows' notes are in the warning color, unlike a fixed value's.
    const ink = (selector: string) =>
      detail.locator(selector).evaluate((node) => getComputedStyle(node).color);
    const warningInk = await warning.evaluate(
      (node) => getComputedStyle(node).color,
    );
    expect(await ink(".review-undeclared")).toBe(warningInk);
    expect(await ink(".review-partly-hidden")).toBe(warningInk);
    expect(
      await ink(".review-fixed:not(.review-undeclared, .review-partly-hidden)"),
    ).not.toBe(warningInk);
    // The long value shows six lines, with one button that shows it all.
    const rows = detail.locator(".review-argument");
    const value = rows.nth(0).locator(".review-value");
    const lines = async () =>
      value.evaluate((node) => {
        const style = getComputedStyle(node);
        return node.clientHeight / parseFloat(style.lineHeight);
      });
    expect(await lines()).toBeCloseTo(6, 0);
    const showAll = detail.getByRole("button", { name: /^Show all/ });
    await expect(showAll).toHaveCount(1);
    await expect(showAll).toHaveText("Show all 1,431 characters");
    await expect(showAll).toHaveAttribute("aria-expanded", "false");
    await expect(showAll).toHaveAttribute(
      "aria-controls",
      (await value.getAttribute("id"))!,
    );
    // The row stays short, so Approve is a short scroll away.
    expect((await rows.nth(0).boundingBox())!.height).toBeLessThan(260);
    await detail.screenshot({
      path: testInfo.outputPath(`review-long-${width}.png`),
    });
    const approve = detail.getByRole("button", {
      name: "Approve",
      exact: true,
    });
    await approve.scrollIntoViewIfNeeded();
    await expect(approve).toBeInViewport();
    // From the keyboard, it expands in place and every character shows.
    await showAll.focus();
    await page.keyboard.press("Enter");
    const showLess = detail.getByRole("button", { name: "Show less" });
    await expect(showLess).toBeFocused();
    await expect(showLess).toHaveAttribute("aria-expanded", "true");
    expect(await lines()).toBeGreaterThan(6);
    expect(
      await value.evaluate((node) => node.scrollHeight - node.clientHeight),
    ).toBeLessThanOrEqual(1);
    await expect(value).toHaveText(
      "x̍̍" + "\\u030d".repeat(118) + "\\u0329".repeat(120),
    );
    await detail.screenshot({
      path: testInfo.outputPath(`review-long-open-${width}.png`),
    });
    await page.keyboard.press("Space");
    await expect(showAll).toHaveAttribute("aria-expanded", "false");
    expect(await lines()).toBeCloseTo(6, 0);
  });

/** A question the agent asks through a person tool: call 3 of turn 1. */
const question = {
  ...task,
  instance_key: "assistant#1.3",
  title: "Answer ask_lead for assistant",
  decisions: ["submit"],
  form_schema: {
    type: "object",
    required: ["decision"],
    properties: {
      decision: { type: "string", enum: ["close", "keep open"] },
      reason: { type: "string" },
    },
  },
  context: {
    question: { question: "Close REF-1029 now?" },
    tool: "ask_lead",
    aiWritten: true,
  },
};

/** The review, claimed by the signed-in person ("human"), and the platform's answers to it. */
async function answering(
  page: Page,
  complete: (route: Route) => Promise<void>,
  reads: (() => Record<string, unknown> | null)[],
) {
  const detail = await openReview(page);
  let read = 0;
  await page.route("**/human-tasks/task-1", (route) => {
    const next = reads[Math.min(read++, reads.length - 1)]();
    return next
      ? route.fulfill({ json: next })
      : route.fulfill({ status: 503, json: { code: "WV-UNAVAILABLE" } });
  });
  await page.route("**/human-tasks/task-1/complete", complete);
  return detail;
}
const decided = (decision: string) => ({
  ...task,
  status: "completed",
  revision: 4,
  decision_actor_id: "human",
  output: { decision, data: {} },
});

test("an answer that got no reply is read again, never sent again, and says the review still waits", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let sent = 0;
  const detail = await answering(
    page,
    (route) => {
      sent++;
      return route.abort("timedout");
    },
    [() => task],
  );
  const comment = detail.getByRole("textbox", { name: /Comment/ });
  await comment.fill("Check the amount first.");
  const reject = detail.getByRole("button", { name: "Reject", exact: true });
  await reject.click();
  const status = detail.locator(".review-answer");
  await expect(status).toContainText(
    "This review is still waiting for an answer.",
  );
  await expect(status).toContainText(
    "Your comment is kept. Approve or reject again.",
  );
  await expect(status).not.toContainText("Nothing changed");
  await expect(comment).toHaveValue("Check the amount first.");
  await expect(reject).toBeFocused();
  await expect(reject).not.toHaveAttribute("aria-disabled");
  expect(sent).toBe(1);
});

test("when the task can't be read either, the buttons wait and Read it again finds the first answer", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let sent = 0;
  const detail = await answering(
    page,
    (route) => {
      sent++;
      return route.abort("timedout");
    },
    [() => null, () => decided("approve")],
  );
  const reject = detail.getByRole("button", { name: "Reject", exact: true });
  await reject.click();
  const status = detail.locator(".review-answer");
  await expect(status).toContainText(
    "Studio doesn't know whether your answer arrived.",
  );
  await expect(status).toContainText("It couldn't read the task again either.");
  await expect(reject).toHaveAttribute("aria-disabled", "true");
  await expect(
    detail.getByRole("button", { name: "Approve", exact: true }),
  ).toHaveAttribute("aria-disabled", "true");
  // Releasing a task whose answer may have arrived would hand it on unknown.
  await expect(
    detail.getByRole("button", { name: "Release task" }),
  ).toBeDisabled();
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await status.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath(`answer-unread-${width}.png`),
    });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await detail.getByRole("button", { name: "Read it again" }).click();
  // The platform recorded the first answer, an approval, not the last button pressed.
  await expect(status).toContainText("Approved update_record.");
  await expect(status).toContainText("Your first answer was used.");
  // The pressed button went away with the form: focus is on what happened.
  await expect(status.locator(".notice")).toBeFocused();
  expect(sent).toBe(1);
});

test("a refusal from the platform says so in its own reason", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The platform's own refusal of a reviewer who started the run.
  const detail = await answering(
    page,
    (route) =>
      route.fulfill({
        status: 403,
        json: {
          code: "WV-REVIEW-DISTINCT",
          message:
            "Someone other than the person who started this run must review this.",
        },
      }),
    [() => task],
  );
  await detail.getByRole("button", { name: "Approve", exact: true }).click();
  const status = detail.locator(".review-answer");
  await expect(status).toContainText("Couldn't send your answer.");
  await expect(status).toContainText(
    "The platform refused it: someone other than the person who started this run must review this.",
  );
});

test("a first answer that lands late is the one shown, after the platform refuses the second (409)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // Approve gets no reply, the task still waits, Reject is pressed, then the
  // first Approve lands: the platform refuses Reject as the task is over.
  const sent: string[] = [];
  const detail = await answering(
    page,
    (route) => {
      sent.push(route.request().postDataJSON().decision);
      return sent.length === 1
        ? route.abort("timedout")
        : route.fulfill({
            status: 409,
            json: {
              code: "WV-HUMAN-TASK-TERMINAL",
              message: "Task or run is terminal",
            },
          });
    },
    [() => task, () => decided("approve")],
  );
  const status = detail.locator(".review-answer");
  await detail.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(status).toContainText(
    "This review is still waiting for an answer.",
  );
  await detail.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(status).toContainText("Approved update_record.");
  await expect(status).toContainText("Your first answer was used.");
  await expect(status).not.toContainText("Couldn't send your answer.");
  await expect(status.locator(".notice")).toBeFocused();
  expect(sent).toEqual(["approve", "reject"]);
});

test("a stale revision (409) is read again, and the next answer goes through", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The task changed meanwhile (its revision moved from 3 to 5); it is still yours.
  const revisions: number[] = [];
  const detail = await answering(
    page,
    (route) => {
      revisions.push(route.request().postDataJSON().expected_revision);
      return revisions.length === 1
        ? route.fulfill({
            status: 409,
            json: {
              code: "WV-HUMAN-TASK-REVISION",
              message: "Task revision changed",
            },
          })
        : route.fulfill({ json: { ...decided("approve"), revision: 6 } });
    },
    [() => ({ ...task, revision: 5 })],
  );
  const approve = detail.getByRole("button", { name: "Approve", exact: true });
  const status = detail.locator(".review-answer");
  await approve.click();
  await expect(status).toContainText("Couldn't send your answer.");
  await expect(status).toContainText(
    "The platform refused it: task revision changed.",
  );
  await approve.click();
  await expect(status).toContainText("Approved update_record.");
  expect(revisions).toEqual([3, 5]);
});

test("an approval that arrives says so, and never 'exactly these arguments' while the platform hid one", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const detail = await answering(
    page,
    (route) => route.fulfill({ json: decided("approve") }),
    [() => task],
  );
  await detail.getByRole("button", { name: "Approve", exact: true }).click();
  const status = detail.locator(".review-answer");
  await expect(status).toContainText("Approved update_record.");
  await expect(status).not.toContainText("exactly these arguments");
  await expect(status).not.toContainText("Your first answer was used.");
  await expect(status.locator(".notice")).toBeFocused();
});

test("an answer that arrives for one task never changes another task's state", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await connected(page, {
    capabilities: [...allCapabilities, "human_task.complete"],
  });
  const second = {
    ...task,
    id: "task-2",
    title: "Review notify_team for assistant",
    instance_key: "assistant#1.3.review",
  };
  await page.route("**/human-tasks?*", (route) =>
    route.fulfill({ json: { items: [task, second], next_cursor: null } }),
  );
  await page.route("**/human-tasks/task-1", (route) =>
    route.fulfill({ json: task }),
  );
  // The second task can't be read again after its answer got no reply.
  let secondReads = 0;
  await page.route("**/human-tasks/task-2", (route) =>
    secondReads++ === 0
      ? route.fulfill({ json: second })
      : route.fulfill({ status: 503, json: { code: "WV-UNAVAILABLE" } }),
  );
  let releaseFirst: () => Promise<void> = async () => {};
  await page.route("**/human-tasks/task-1/complete", (route) => {
    releaseFirst = () => route.fulfill({ json: decided("approve") });
  });
  await page.route("**/human-tasks/task-2/complete", (route) =>
    route.abort("timedout"),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "My tasks", exact: true }).click();
  const rows = page.locator(".resource-row");
  await rows.nth(0).click();
  const detail = page.locator(".record-detail");
  await detail.getByRole("button", { name: "Approve", exact: true }).click();
  // While the first answer is on its way, the second task is answered.
  await rows.nth(1).click();
  await expect(detail.getByRole("heading", { level: 2 })).toHaveText(
    "Review notify_team for assistant",
  );
  const approve = detail.getByRole("button", { name: "Approve", exact: true });
  await approve.click();
  const status = detail.locator(".review-answer");
  await expect(status).toContainText("It couldn't read the task again either.");
  await releaseFirst();
  // The first task's answer arrived: its row says so; the open task is unchanged.
  await expect(page.locator(".resource-row").nth(0)).not.toContainText(
    "Claimed by you",
  );
  await expect(status).toContainText("It couldn't read the task again either.");
  await expect(approve).toHaveAttribute("aria-disabled", "true");
});

test("a review's comment says the model reads it when you reject", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const detail = await openReview(page);
  // The label as the Product owner ruled it, and the hint under it.
  await expect(
    detail.getByRole("textbox", { name: "Comment (optional)" }),
  ).toHaveAccessibleDescription("The model reads it when you reject.");
});

test("a question's answer starts empty and asks to choose one before it is sent", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let sent = 0;
  await page.route("**/human-tasks/task-1/complete", (route) => {
    sent++;
    return route.fulfill({ json: question });
  });
  const detail = await openReview(page, question);
  await expect(detail.locator(".review-arguments")).toContainText(
    "ask_lead asks",
  );
  const choice = detail.getByRole("combobox", { name: "Decision" });
  await expect(choice).toHaveValue("Choose an answer");
  await detail.getByRole("button", { name: "Send answer" }).click();
  await expect(choice).toHaveAccessibleDescription("Choose an answer.");
  // Focus goes to the field that needs an answer, marked invalid, so a
  // screen reader says why nothing was sent.
  await expect(choice).toBeFocused();
  await expect(choice).toHaveAttribute("aria-invalid", "true");
  expect(sent).toBe(0);
});

test("an answer to a question that arrives says the agent reads it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const answered = (choice: string) => ({
    ...question,
    status: "completed",
    revision: 4,
    decision_actor_id: "human",
    output: { decision: "submit", data: { decision: choice } },
  });
  const detail = await openReview(page, question);
  await page.route("**/human-tasks/task-1/complete", (route) =>
    route.fulfill({ json: answered("close") }),
  );
  await selectChoice(detail.getByRole("combobox", { name: "Decision" }), {
    label: "close",
  });
  await detail.getByRole("button", { name: "Send answer" }).click();
  const status = detail.locator(".review-answer");
  await expect(status).toContainText("Answered ask_lead.");
  await expect(status).toContainText("The agent reads your answer.");
  await expect(status).not.toContainText("Your first answer was used.");
});

test("a question's first answer that lands late is the one shown", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const detail = await openReview(page, question);
  let sent = 0;
  let reads = 0;
  await page.route("**/human-tasks/task-1", (route) =>
    route.fulfill({
      json:
        reads++ === 0
          ? question
          : {
              ...question,
              status: "completed",
              revision: 4,
              decision_actor_id: "human",
              output: { decision: "submit", data: { decision: "close" } },
            },
    }),
  );
  await page.route("**/human-tasks/task-1/complete", (route) =>
    sent++ === 0
      ? route.abort("timedout")
      : route.fulfill({
          status: 409,
          json: {
            code: "WV-HUMAN-TASK-TERMINAL",
            message: "Task or run is terminal",
          },
        }),
  );
  const choice = detail.getByRole("combobox", { name: "Decision" });
  const send = detail.getByRole("button", { name: "Send answer" });
  const status = detail.locator(".review-answer");
  await selectChoice(choice, { label: "close" });
  await send.click();
  await expect(status).toContainText(
    "This question is still waiting for an answer.",
  );
  await selectChoice(choice, { label: "keep open" });
  await send.click();
  await expect(status).toContainText("Answered ask_lead.");
  await expect(status).toContainText("Your first answer was used.");
  expect(sent).toBe(2);
});

test("a review reassigned to someone else says so, and no answer is left to send", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The platform's reassign: claimed by another person, a new revision.
  const sent: number[] = [];
  const detail = await answering(
    page,
    (route) => {
      sent.push(route.request().postDataJSON().expected_revision);
      return route.fulfill({
        status: 409,
        json:
          sent.length === 1
            ? {
                code: "WV-HUMAN-TASK-REVISION",
                message: "Task revision changed",
              }
            : {
                code: "WV-HUMAN-TASK-OWNER",
                message: "Claim ownership is required",
              },
      });
    },
    [() => ({ ...task, revision: 5, claimant_id: "lead-2" })],
  );
  await detail.getByRole("button", { name: "Approve", exact: true }).click();
  const status = detail.locator(".review-answer");
  await expect(status).toContainText("Someone else has this review now.");
  await expect(status).toContainText("Your answer wasn't used.");
  await expect(status).not.toContainText("Couldn't send your answer.");
  await expect(
    detail.getByRole("button", { name: "Approve", exact: true }),
  ).toHaveCount(0);
  await expect(detail).toContainText("Claimed by someone else.");
  // Helper lines wrap without leaving a word alone on the last line.
  expect(
    await detail
      .getByText("Claimed by someone else.", { exact: false })
      .evaluate((line) => getComputedStyle(line).textWrapStyle),
  ).toBe("pretty");
  expect(sent).toEqual([3]);
});

test("a review whose time ran out says it expired, even before the platform closes it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The platform refuses at once and closes the task later: a read still shows it claimed.
  const detail = await answering(
    page,
    (route) =>
      route.fulfill({
        status: 409,
        json: {
          code: "WV-HUMAN-TASK-EXPIRED",
          message: "Task expiry has elapsed",
        },
      }),
    [() => task],
  );
  await detail.getByRole("button", { name: "Approve", exact: true }).click();
  const status = detail.locator(".review-answer");
  await expect(status).toContainText("This review expired.");
  await expect(status).toContainText(
    "The agent was told that nobody reviewed the call.",
  );
  await expect(status).not.toContainText("Couldn't send your answer.");
  // The review is still the person's own: nobody else has it.
  await expect(detail).not.toContainText("Claimed by someone else.");
  // Nothing waits any more, and the chip says what Studio now knows; the
  // task's row in the list says the same.
  await expect(detail).not.toContainText("The call waits for you.");
  await expect(detail.locator(".detail-status")).toHaveText("Expired");
  await expect(page.locator(".resource-row .cell-status")).toHaveText(
    "Expired",
  );
  await expect(
    detail.getByRole("button", { name: "Approve", exact: true }),
  ).toHaveCount(0);
});

test("a refusal whose task can't be read offers Read it again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const detail = await answering(
    page,
    (route) =>
      route.fulfill({
        status: 409,
        json: {
          code: "WV-HUMAN-TASK-TERMINAL",
          message: "Task or run is terminal",
        },
      }),
    [() => null, () => decided("approve")],
  );
  await detail.getByRole("button", { name: "Approve", exact: true }).click();
  const status = detail.locator(".review-answer");
  const again = detail.getByRole("button", { name: "Read it again" });
  await expect(again).toBeVisible();
  await again.click();
  await expect(status).toContainText("Approved update_record.");
});

test("Choose an answer. stays with its own question", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await connected(page, {
    capabilities: [...allCapabilities, "human_task.complete"],
  });
  const other = {
    ...question,
    id: "task-2",
    title: "Answer ask_desk for assistant",
    instance_key: "assistant#1.4",
  };
  await page.route("**/human-tasks?*", (route) =>
    route.fulfill({ json: { items: [question, other], next_cursor: null } }),
  );
  await page.route("**/human-tasks/task-1", (route) =>
    route.fulfill({ json: question }),
  );
  await page.route("**/human-tasks/task-2", (route) =>
    route.fulfill({ json: other }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "My tasks", exact: true }).click();
  const rows = page.locator(".resource-row");
  const detail = page.locator(".record-detail");
  await rows.nth(0).click();
  await detail.getByRole("button", { name: "Send answer" }).click();
  const choice = detail.getByRole("combobox", { name: "Decision" });
  await expect(choice).toHaveAccessibleDescription("Choose an answer.");
  await rows.nth(1).click();
  await expect(detail.getByRole("heading", { level: 2 })).toHaveText(
    "Answer ask_desk for assistant",
  );
  await expect(choice).not.toHaveAccessibleDescription("Choose an answer.");
  // Back on the first question, its own words are still there.
  await rows.nth(0).click();
  await expect(choice).toHaveAccessibleDescription("Choose an answer.");
});

// Every 409 the platform's human task service sends on an answer
// (src/firefly_weave/human_tasks/service.py and the idempotency guard), with
// what a read of the task then holds. Each must end in a real state with
// nothing left to send, or in a refusal whose way out (Approve again, Claim
// task, Read it again) is pressed here and leads to the recorded answer. A
// task someone else has comes back when they release it, as the page says:
// Refresh, Claim task and Approve lead on from there.
// No refusal may leave the person with nothing to do.
type WayOut = "approve" | "claim" | "read" | "released" | null;
const conflicts: {
  code: string;
  message: string;
  read: Record<string, unknown> | null;
  ends: string;
  way: WayOut;
}[] = [
  {
    code: "WV-HUMAN-TASK-TERMINAL",
    message: "Task or run is terminal",
    read: decided("approve"),
    ends: "Approved update_record.",
    way: null,
  },
  {
    code: "WV-HUMAN-TASK-TERMINAL",
    message: "Task or run is terminal",
    read: { ...task, status: "cancelled" },
    ends: "The run ended.",
    way: null,
  },
  {
    code: "WV-HUMAN-TASK-TERMINAL",
    message: "Task or run is terminal",
    read: null,
    ends: "It couldn't read the task again either.",
    way: "read",
  },
  {
    code: "WV-HUMAN-TASK-REVISION",
    message: "Task revision changed",
    read: { ...task, revision: 5 },
    ends: "The platform refused it: task revision changed.",
    way: "approve",
  },
  {
    code: "WV-HUMAN-TASK-REVISION",
    message: "Task revision changed",
    read: { ...task, revision: 5, claimant_id: "lead-2" },
    ends: "Someone else has this review now.",
    way: "released",
  },
  {
    code: "WV-HUMAN-TASK-EXPIRED",
    message: "Task expiry has elapsed",
    read: task,
    ends: "This review expired.",
    way: null,
  },
  {
    code: "WV-HUMAN-TASK-EXPIRED",
    message: "Task or workflow deadline has elapsed",
    read: task,
    ends: "This review expired.",
    way: null,
  },
  {
    code: "WV-HUMAN-TASK-EXPIRED",
    message: "Task or workflow deadline has elapsed",
    read: { ...task, status: "cancelled", revision: 4 },
    ends: "The run ended.",
    way: null,
  },
  {
    code: "WV-HUMAN-TASK-OWNER",
    message: "Claim ownership is required",
    read: { ...task, revision: 4, status: "ready", claimant_id: null },
    ends: "The platform refused it: claim ownership is required.",
    way: "claim",
  },
  {
    code: "WV-HUMAN-TASK-OWNER",
    message: "Claim ownership is required",
    read: { ...task, revision: 4, claimant_id: "lead-2" },
    ends: "Someone else has this review now.",
    way: "released",
  },
  {
    code: "WV-IDEMPOTENCY-CONFLICT",
    message: "Idempotency key was used for another request",
    read: task,
    ends: "The platform refused it: idempotency key was used for another request.",
    way: "approve",
  },
];
for (const { code, message, read, ends, way } of conflicts)
  test(`a 409 ${code} ("${message}") ends in "${ends}"${way ? `, and ${way} leads on` : " with nothing left to send"}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // The first answer is refused; any later one is recorded.
    const recorded = { ...decided("approve"), revision: 9 };
    let answers = 0;
    const detail = await answering(
      page,
      (route) =>
        answers++ === 0
          ? route.fulfill({ status: 409, json: { code, message } })
          : route.fulfill({ json: recorded }),
      [
        () => read,
        () =>
          way === "released"
            ? { ...task, revision: 6, status: "ready", claimant_id: null }
            : recorded,
      ],
    );
    await page.route("**/human-tasks/task-1/claim", (route) =>
      route.fulfill({
        json: { ...task, revision: 8, status: "claimed", claimant_id: "human" },
      }),
    );
    const approve = detail.getByRole("button", {
      name: "Approve",
      exact: true,
    });
    await approve.click();
    const status = detail.locator(".review-answer");
    await expect(status).toContainText(ends);
    if (way === null) {
      // A real end: nothing is left to send.
      await expect(approve).toHaveCount(0);
      return;
    }
    // The way out is there and works: it leads to the recorded answer.
    if (way === "read")
      await detail.getByRole("button", { name: "Read it again" }).click();
    else {
      // The other person released it: the page reads it again.
      if (way === "released")
        await detail.getByRole("button", { name: "Refresh" }).click();
      if (way === "claim" || way === "released")
        await detail.getByRole("button", { name: "Claim task" }).click();
      await expect(approve).not.toHaveAttribute("aria-disabled");
      await approve.click();
    }
    await expect(status).toContainText("Approved update_record.");
  });

test("a review that comes back after someone else had it can be answered again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // Reassigned to lead-2 (revision 5), who then releases it (revision 6).
  let current: Record<string, unknown> = {
    ...task,
    revision: 5,
    claimant_id: "lead-2",
  };
  let answers = 0;
  const detail = await answering(
    page,
    (route) =>
      answers++ === 0
        ? route.fulfill({
            status: 409,
            json: {
              code: "WV-HUMAN-TASK-REVISION",
              message: "Task revision changed",
            },
          })
        : route.fulfill({ json: { ...decided("approve"), revision: 8 } }),
    [() => current],
  );
  await page.route("**/human-tasks/task-1/claim", (route) => {
    current = { ...task, revision: 7, claimant_id: "human" };
    return route.fulfill({ json: current });
  });
  const status = detail.locator(".review-answer");
  await detail.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(status).toContainText("Someone else has this review now.");
  // lead-2 releases it; the page reads it again, and the person claims it.
  current = { ...task, revision: 6, status: "ready", claimant_id: null };
  await detail.getByRole("button", { name: "Refresh" }).click();
  await detail.getByRole("button", { name: "Claim task" }).click();
  const approve = detail.getByRole("button", { name: "Approve", exact: true });
  await expect(approve).toBeVisible();
  await expect(status).not.toContainText("Someone else has this review now.");
  await expect(detail).not.toContainText("Claimed by someone else.");
  await approve.click();
  await expect(status).toContainText("Approved update_record.");
});

test("a refusal for a passed deadline says the run ended when it did", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The refusal itself is a 409 resource load and the host's connection
  // probe isn't part of these fixtures; any other console error fails the test.
  const errors: string[] = [];
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      !message.text().startsWith("Failed to load resource") &&
      !message.location().url.endsWith("/studio/connection/test")
    )
      errors.push(`${message.text()} ${message.location().url}`);
  });
  const detail = await answering(
    page,
    (route) =>
      route.fulfill({
        status: 409,
        json: {
          code: "WV-HUMAN-TASK-EXPIRED",
          message: "Task or workflow deadline has elapsed",
        },
      }),
    [() => ({ ...task, status: "cancelled", revision: 4 })],
  );
  await detail.getByRole("button", { name: "Approve", exact: true }).click();
  const status = detail.locator(".review-answer");
  await expect(status).toContainText("The run ended.");
  await expect(status).toContainText("There is nothing left to review.");
  await expect(status).not.toContainText("This review expired.");
  await expect(detail).not.toContainText("The call waits for you.");
  await expect(detail.locator(".detail-status")).toHaveText("Run ended");
  await expect(page.locator(".resource-row .cell-status")).toHaveText(
    "Run ended",
  );
  expect(errors).toEqual([]);
});

test("a Refresh while an answer is on its way keeps the buttons waiting", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let answers = 0;
  let release: () => Promise<void> = async () => {};
  const detail = await answering(
    page,
    (route) => {
      answers++;
      // Held: the answer is on its way until released below.
      release = () => route.fulfill({ json: decided("approve") });
      return Promise.resolve();
    },
    [() => task],
  );
  // Meanwhile the task moved on: a newer revision, and a due date the page
  // shows once its read has landed.
  await page.route("**/human-tasks/task-1", (route) =>
    route.fulfill({
      json: { ...task, revision: 6, due_at: "2026-12-01T09:00:00Z" },
    }),
  );
  const approve = detail.getByRole("button", { name: "Approve", exact: true });
  await approve.click();
  await expect(approve).toHaveAttribute("aria-disabled", "true");
  await expect(detail).toContainText("No due date");
  await detail.getByRole("button", { name: "Refresh" }).click();
  await expect(detail).not.toContainText("No due date");
  // The newer revision is on the page; the answer is still on its way.
  await expect(approve).toHaveAttribute("aria-disabled", "true");
  await approve.focus();
  await page.keyboard.press("Enter");
  await release();
  await expect(detail.locator(".review-answer")).toContainText(
    "Approved update_record.",
  );
  // Pressed while it waited, Approve sent nothing more.
  expect(answers).toBe(1);
});
