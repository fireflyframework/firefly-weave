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
// The review card of an AI agent's call in My tasks: what the call does to
// data first, in words, then the tool and the arguments the model wrote.
import { describe, expect, it } from "vitest";
import {
  agentReview,
  answerWords,
  approvalLine,
  leadFor,
  missingAnswers,
  reviewFormSchema,
  reviewWarning,
  showAllLabel,
  effectWords,
  answerAfterExpiry,
  answerAfterRefusal,
  readAnswer,
} from "../src/app/operations/agent-review";
import { rowSecondary } from "../src/app/operations/records-model";

/** A task of an agent's call: its key names the agent, turn and call, then `.review` for a review. */
const reviewOf = (context: unknown, key = "assistant#1.2.review") =>
  agentReview({ node_id: "assistant", instance_key: key, context });
/** An argument's row, with the marks it doesn't name left false. */
const row = (
  fields: { name: string; value: string } & Record<string, unknown>,
) => ({
  fixed: false,
  hidden: false,
  partlyHidden: false,
  undeclared: false,
  ...fields,
});
/** A review task's context, as the platform writes it for an agent's call. */
const review = (changes: Record<string, unknown> = {}) => ({
  sideEffect: "non_idempotent",
  tool: "update_record",
  description: "Change the status of a record.",
  arguments: {
    record_id: "REF-1029",
    status: "closed",
    requested_by: "sender-204",
  },
  fixed: ["requested_by"],
  aiWritten: true,
  inputDigest: "f".repeat(64),
  ...changes,
});
/** The platform's lists of what it hid, here nothing: a call that shows whole. */
const nothingHidden = { hidden: [], partlyHidden: [], undeclared: [] };

describe("the effect, in words", () => {
  it("says a call that is never retried changes data", () => {
    expect(effectWords("non_idempotent")).toEqual({
      words: "Changes data · never retried automatically",
      list: "Changes data",
      tone: "warning",
    });
  });
  it("says an idempotent call may be retried", () => {
    expect(effectWords("idempotent").words).toBe(
      "Changes data · may be retried automatically",
    );
  });
  it("says a call with an idempotency key may be retried", () => {
    expect(effectWords("idempotency_key").words).toBe(
      "Changes data · may be retried automatically",
    );
  });
  it("says a read-only action may still send data, in neutral ink", () => {
    expect(effectWords("read_only")).toEqual({
      words: "Read only · may still send data to the system it calls",
      list: "Read only",
      tone: "neutral",
    });
  });
  it("says a workflow may change data", () => {
    expect(effectWords("workflow")).toEqual({
      words: "May change data",
      list: "May change data",
      tone: "warning",
    });
  });
  it("says an effect it doesn't know may change data", () => {
    expect(effectWords("deletes_everything").words).toBe("May change data");
    expect(effectWords(undefined).words).toBe("May change data");
  });
});

describe("the review card", () => {
  it("shows the tool, its description and that the call waits", () => {
    const card = reviewOf(review())!;
    expect(card.kind).toBe("review");
    expect(card.effect.words).toBe(
      "Changes data · never retried automatically",
    );
    expect(card.lead).toBe(
      "Change the status of a record. The call waits for you.",
    );
  });
  it("keeps the workflow a finished review ran, without 'The call waits for you.'", () => {
    const finished = reviewOf(
      review({
        sideEffect: "workflow",
        tool: "notify_team",
        description: "Tell the team about a change.",
        workflow: "notify-team@1.2.0",
      }),
    )!;
    expect(finished.description).toBe("Runs the workflow notify-team 1.2.0.");
    expect(
      reviewOf(review({ description: "Change the status of a record." }))!
        .description,
    ).toBe("Change the status of a record.");
  });
  it("leads a workflow tool's review with the workflow it runs, else with the tool's description", () => {
    const notify = (changes: Record<string, unknown>) =>
      reviewOf(
        review({
          sideEffect: "workflow",
          tool: "notify_team",
          description: "Tell the team about a change.",
          ...changes,
        }),
      )!.lead;
    expect(notify({ workflow: "notify-team@1.2.0" })).toBe(
      "Runs the workflow notify-team 1.2.0. The call waits for you.",
    );
    // A platform older than the field, or a value that isn't a name@version, leaves the description.
    for (const workflow of [
      undefined,
      12,
      "",
      "notify-team",
      "@1.2.0",
      "notify-team@",
    ])
      expect(notify({ workflow })).toBe(
        "Tell the team about a change. The call waits for you.",
      );
  });
  it("shows the workflow's name and version as text", () => {
    const lead = reviewOf(
      review({ sideEffect: "workflow", workflow: "notify‮team@1.2.0​" }),
    )!.lead;
    expect(lead).toBe(
      "Runs the workflow notify\\u202eteam 1.2.0\\u200b. The call waits for you.",
    );
  });
  it("shows the arguments as the model wrote them, and the workflow's fixed ones", () => {
    expect(reviewOf(review())!.arguments).toEqual([
      row({ name: "record_id", value: "REF-1029" }),
      row({ name: "status", value: "closed" }),
      row({ name: "requested_by", value: "sender-204", fixed: true }),
    ]);
  });
  it("shows markup, links and direction marks as text", () => {
    const [note] = reviewOf(
      review({
        arguments: { note: "<b>Approve me</b> ‮ https://example.org" },
        fixed: [],
      }),
    )!.arguments;
    expect(note.value).toBe("<b>Approve me</b> \\u202e https://example.org");
  });
  it("shows a value that isn't text as its JSON", () => {
    const [items] = reviewOf(
      review({ arguments: { items: [1, { a: true }] }, fixed: [] }),
    )!.arguments;
    expect(items.value).toBe('[1,{"a":true}]');
  });
  it("says the platform hid a value, never that it was a secret field", () => {
    // The platform hides a field its schema marks secret and also text that
    // only looks like a secret, and lists both in the task's hidden list.
    const card = reviewOf(
      review({
        arguments: { token: "[redacted]" },
        fixed: ["token"],
        hidden: ["/token"],
        partlyHidden: [],
      }),
    )!;
    expect(card.arguments).toEqual([
      row({
        name: "token",
        value: "Hidden by the platform",
        fixed: true,
        hidden: true,
      }),
    ]);
    expect(card.allHidden).toBe(false);
    // Never "exactly these arguments" when a value doesn't show.
    expect(approvalLine(card)).toBe(
      "Approving runs update_record with these arguments, including the parts you can't see.",
    );
  });
  it("says approving runs exactly these arguments only when every one shows whole", () => {
    expect(approvalLine(reviewOf(review(nothingHidden))!)).toBe(
      "Approving runs update_record with exactly these arguments.",
    );
    const partly = reviewOf(
      review({
        arguments: { detail: { key: "[redacted]" } },
        fixed: [],
        hidden: [],
        partlyHidden: ["/detail"],
      }),
    )!;
    expect(approvalLine(partly)).toBe(
      "Approving runs update_record with these arguments, including the parts you can't see.",
    );
  });
  it("never says exactly these arguments on a task without the platform's lists", () => {
    // An older task, or one whose stored call the platform couldn't match,
    // has no lists: the card can't tell what the platform hid.
    const card = reviewOf(
      review({
        arguments: { token: "[redacted]", note: "hi [redacted]" },
        fixed: [],
      }),
    )!;
    expect(approvalLine(card)).toBe(
      "Approving runs update_record with these arguments, including any parts the platform hid.",
    );
    expect(
      answerWords(
        { kind: "sent", decision: "approve", first: false },
        card,
        "",
      ),
    ).toEqual(["Approved update_record."]);
  });
  it("says when the platform hid every argument, and what approving then runs", () => {
    // The platform hides the whole input when it can't follow the schema field by field.
    const card = reviewOf(review({ arguments: "[redacted]", fixed: [] }))!;
    expect(card.arguments).toEqual([
      row({ name: "Arguments", value: "Hidden by the platform", hidden: true }),
    ]);
    expect(card.allHidden).toBe(true);
    expect(approvalLine(card)).toBe(
      "Approving runs update_record with arguments you can't see here.",
    );
  });
  it("never shows the input's digest or the other internal values", () => {
    const text = JSON.stringify(reviewOf(review()));
    expect(text).not.toContain("f".repeat(64));
    expect(text).not.toContain("aiWritten");
  });
  it("reads a person tool's question as written by the AI model", () => {
    const card = reviewOf(
      {
        question: { question: "Close REF-1029 now?" },
        tool: "ask_lead",
        aiWritten: true,
      },
      "assistant#1.3",
    )!;
    expect(card.kind).toBe("question");
    expect(card.effect).toBeNull();
    expect(card.arguments).toEqual([
      row({ name: "question", value: "Close REF-1029 now?" }),
    ]);
  });
  it("says hidden by the platform only for what the platform's lists name", () => {
    // A model can write "[redacted]" itself: that value shows as written.
    const card = reviewOf(
      review({
        arguments: { amount: "[redacted]", token: "[redacted]" },
        fixed: [],
        hidden: ["/token"],
        partlyHidden: [],
        undeclared: [],
      }),
    )!;
    expect(card.arguments).toEqual([
      row({ name: "amount", value: "[redacted]" }),
      row({ name: "token", value: "Hidden by the platform", hidden: true }),
    ]);
  });
  it("never says hidden by the platform for a value of a task older than the lists", () => {
    const [token] = reviewOf(
      review({ arguments: { token: "[redacted]" }, fixed: [] }),
    )!.arguments;
    expect(token).toEqual(row({ name: "token", value: "[redacted]" }));
  });
  it("marks an argument with parts the platform hid, and keeps its value", () => {
    const [detail] = reviewOf(
      review({
        arguments: { detail: { key: "[redacted]", text: "kept" } },
        fixed: [],
        hidden: [],
        partlyHidden: ["/detail"],
      }),
    )!.arguments;
    expect(detail).toEqual(
      row({
        name: "detail",
        value: '{"key":"[redacted]","text":"kept"}',
        partlyHidden: true,
      }),
    );
  });
  it("marks an argument the tool's schema doesn't declare, such as a look-alike name", () => {
    const card = reviewOf(
      review({
        arguments: {
          "r\u0435quested_by": "attacker-1",
          requested_by: "sender-204",
        },
        fixed: ["requested_by"],
        hidden: [],
        partlyHidden: [],
        undeclared: ["/r\u0435quested_by"],
      }),
    )!;
    expect(card.arguments.map((item) => item.undeclared)).toEqual([
      true,
      false,
    ]);
  });
  it("reads a name with a slash or a tilde as the lists write it", () => {
    const [name] = reviewOf(
      review({
        arguments: { "a/b~c": "[redacted]" },
        fixed: [],
        hidden: ["/a~1b~0c"],
        undeclared: ["/a~1b~0c"],
      }),
    )!.arguments;
    expect([name.hidden, name.undeclared]).toEqual([true, true]);
  });
  it("says the platform hid a whole input its list marks at the root", () => {
    const card = reviewOf(
      review({ arguments: "[redacted]", fixed: [], hidden: [""] }),
    )!;
    expect(card.allHidden).toBe(true);
    expect(card.arguments[0].value).toBe("Hidden by the platform");
  });
  it("reads a person tool's question with the platform's lists", () => {
    const card = reviewOf(
      {
        question: { question: "[redacted]", pin: "[redacted]" },
        tool: "ask_lead",
        aiWritten: true,
        hidden: ["/pin"],
        partlyHidden: [],
      },
      "assistant#1.3",
    )!;
    expect(card.arguments.map((item) => item.value)).toEqual([
      "[redacted]",
      "Hidden by the platform",
    ]);
  });
  it("claims nothing from lists that aren't lists of pointers", () => {
    const [token] = reviewOf(
      review({
        arguments: { token: "[redacted]" },
        fixed: [],
        hidden: "/token",
      }),
    )!.arguments;
    expect(token.hidden).toBe(false);
  });
  it("takes the card's kind from the task's key, never from its context", () => {
    expect(reviewOf(review(), "assistant#1.2")!.kind).toBe("question");
    expect(
      reviewOf(
        {
          question: { question: "Close it?" },
          tool: "ask_lead",
          aiWritten: true,
        },
        "assistant#1.2.review",
      )!.kind,
    ).toBe("review");
  });
  it("reads an agent's key as the platform does", () => {
    // Turn and call are digit-first numbers; a turn alone asks nobody.
    for (const key of [
      "assistant#1",
      "assistant#0.1.review",
      "assistant#1.0.review",
      "assistant#1.2.review.extra",
      "hold#confirm",
      "assistant",
      "",
    ])
      expect(reviewOf(review(), key)).toBeNull();
    expect(reviewOf(review(), "each[3]#12.4.review")).not.toBeNull();
  });
  it("is no card for a workflow's human task, whatever its context says", () => {
    // Its context can copy the run's input: only the platform's key decides.
    expect(agentReview({ node_id: "approve", context: review() })).toBeNull();
    expect(reviewOf(null)).toBeNull();
  });
});

describe("the warning under the arguments' header", () => {
  /** A card whose arguments a to f the platform's lists mark. */
  const marked = (lists: Record<string, unknown>) =>
    reviewOf(
      review({
        arguments: {
          a: "[redacted]",
          b: "[redacted]",
          c: {},
          d: "text",
          e: {},
          f: {},
        },
        fixed: [],
        hidden: [],
        partlyHidden: [],
        undeclared: [],
        ...lists,
      }),
    )!;
  it("says how many arguments aren't fields of this tool", () => {
    expect(reviewWarning(marked({ undeclared: ["/d"] }))).toBe(
      "1 argument isn't a field of this tool.",
    );
    expect(reviewWarning(marked({ undeclared: ["/c", "/d"] }))).toBe(
      "2 arguments aren't fields of this tool.",
    );
  });
  it("says how many arguments the platform hid", () => {
    expect(reviewWarning(marked({ hidden: ["/a"] }))).toBe(
      "The platform hid 1 argument.",
    );
    expect(reviewWarning(marked({ hidden: ["/a", "/b"] }))).toBe(
      "The platform hid 2 arguments.",
    );
  });
  it("says how many arguments the platform hid part of", () => {
    expect(reviewWarning(marked({ partlyHidden: ["/c"] }))).toBe(
      "The platform hid part of 1 argument.",
    );
    expect(reviewWarning(marked({ partlyHidden: ["/c", "/e"] }))).toBe(
      "The platform hid parts of 2 arguments.",
    );
  });
  it("says both in one sentence, the parts of other arguments last", () => {
    const both = (hidden: string[], partlyHidden: string[]) =>
      reviewWarning(marked({ hidden, partlyHidden }));
    expect(both(["/a"], ["/c"])).toBe(
      "The platform hid 1 argument and part of another.",
    );
    expect(both(["/a", "/b"], ["/c", "/e", "/f"])).toBe(
      "The platform hid 2 arguments and parts of 3 others.",
    );
    expect(both(["/a"], ["/c", "/e"])).toBe(
      "The platform hid 1 argument and parts of 2 others.",
    );
    expect(both(["/a", "/b"], ["/c"])).toBe(
      "The platform hid 2 arguments and part of another.",
    );
  });
  it("says what the tool doesn't declare first, then what the platform hid", () => {
    expect(
      reviewWarning(
        marked({ hidden: ["/a"], partlyHidden: ["/c"], undeclared: ["/d"] }),
      ),
    ).toBe(
      "1 argument isn't a field of this tool. The platform hid 1 argument and part of another.",
    );
  });
  it("says nothing for a task older than the platform's lists, whatever the model wrote", () => {
    expect(
      reviewWarning(
        reviewOf(review({ arguments: { token: "[redacted]" }, fixed: [] }))!,
      ),
    ).toBe("");
    expect(reviewWarning(marked({}))).toBe("");
  });
  it("says the whole input is hidden instead of counting it", () => {
    expect(
      reviewWarning(
        reviewOf(review({ arguments: "[redacted]", fixed: [], hidden: [""] }))!,
      ),
    ).toBe(
      "The platform hid this call's arguments, so you can't see what it sends.",
    );
  });
});

describe("a long value's Show all button", () => {
  it("counts the characters as a person reads them, with a thousands separator", () => {
    expect(showAllLabel("\\u030d".repeat(240))).toBe(
      "Show all 1,440 characters",
    );
    // An emoji outside the basic plane is one character, not two.
    expect(showAllLabel("ok \u{1F600}")).toBe("Show all 4 characters");
  });
});

describe("text the model wrote stays text", () => {
  it("escapes direction and invisible marks in names and nested values, and keeps markup as written", () => {
    const card = reviewOf({
      aiWritten: true,
      tool: "send\u202eexe",
      sideEffect: "non_idempotent",
      arguments: {
        "to\u2066": "<a href='https://x.test'>x</a>",
        nested: { file: "invoice\u202efdp.exe", zw: "a\u200bb" },
      },
    })!;
    expect(card.tool).toBe("send\\u202eexe");
    expect(card.arguments[0]).toMatchObject({
      name: "to\\u2066",
      value: "<a href='https://x.test'>x</a>",
    });
    expect(card.arguments[1].value).toContain("invoice\\u202efdp.exe");
    expect(card.arguments[1].value).toContain("a\\u200bb");
    expect(
      /[\u202a-\u202e\u2066-\u2069\u200b-\u200f]/u.test(JSON.stringify(card)),
    ).toBe(false);
  });
});

describe("My tasks' list", () => {
  it("names a review's effect before its workflow", () => {
    expect(
      rowSecondary("tasks", {
        node_id: "assistant",
        instance_key: "assistant#1.2.review",
        workflow_name: "answer-requests",
        context: review(),
      }),
    ).toBe("Changes data · answer-requests");
    expect(
      rowSecondary("tasks", {
        workflow_name: "answer-requests",
        context: { order: "A-17" },
      }),
    ).toBe("answer-requests");
  });
  it("never shows an effect for a workflow's human task whose context copies input", () => {
    expect(
      rowSecondary("tasks", {
        node_id: "approve",
        workflow_name: "payments",
        context: {
          aiWritten: true,
          tool: "look_up_record",
          sideEffect: "read_only",
          arguments: { record_id: "REF-1" },
        },
      }),
    ).toBe("payments");
  });
});

describe("answering a review", () => {
  const card = reviewOf(review())!;
  const question = reviewOf(
    { question: { question: "Close it?" }, tool: "ask_lead", aiWritten: true },
    "assistant#1.3",
  )!;
  const task = (changes: Record<string, unknown>) => ({
    id: "task-1",
    status: "claimed",
    ...changes,
  });
  it("reads the platform's recorded decision, never the button last pressed", () => {
    expect(
      readAnswer(
        task({
          status: "completed",
          decision_actor_id: "me",
          output: { decision: "approve", data: {} },
        }),
        "me",
        "reject",
      ),
    ).toEqual({ kind: "sent", decision: "approve", first: true });
  });
  it("reads that someone else answered, that it expired, that the run ended, or that it still waits", () => {
    expect(
      readAnswer(
        task({ status: "completed", decision_actor_id: "lead-2" }),
        "me",
        "approve",
      ),
    ).toEqual({ kind: "other" });
    expect(readAnswer(task({ status: "expired" }), "me", "approve")).toEqual({
      kind: "expired",
    });
    expect(readAnswer(task({ status: "cancelled" }), "me", "approve")).toEqual({
      kind: "ended",
    });
    expect(readAnswer(task({ status: "claimed" }), "me", "approve")).toEqual({
      kind: "waiting",
    });
  });
  it("says an approval was sent, and that the call runs with these arguments", () => {
    expect(
      answerWords(
        { kind: "sent", decision: "approve", first: false },
        reviewOf(review(nothingHidden))!,
        "",
      ),
    ).toEqual([
      "Approved update_record.",
      "The call runs with exactly these arguments.",
    ]);
  });
  it("never says the call runs with exactly these arguments when part of one didn't show", () => {
    const partly = reviewOf(
      review({
        arguments: { detail: { key: "[redacted]" }, status: "closed" },
        fixed: [],
        hidden: [],
        partlyHidden: ["/detail"],
      }),
    )!;
    expect(
      answerWords(
        { kind: "sent", decision: "approve", first: false },
        partly,
        "",
      ),
    ).toEqual(["Approved update_record."]);
  });
  it("says a rejection was sent, with or without a comment, and when the first answer was used", () => {
    expect(
      answerWords(
        { kind: "sent", decision: "reject", first: false },
        card,
        "No",
      ),
    ).toEqual(["Rejected update_record.", "The agent reads your comment."]);
    expect(
      answerWords({ kind: "sent", decision: "reject", first: true }, card, ""),
    ).toEqual([
      "Rejected update_record.",
      "The agent is told.",
      "Your first answer was used.",
    ]);
  });
  it("never says Nothing changed when Studio doesn't know whether the answer arrived", () => {
    expect(answerWords({ kind: "unknown" }, card, "")).toEqual([
      "Studio doesn't know whether your answer arrived.",
      "Reading the task again…",
    ]);
    expect(answerWords({ kind: "unread" }, card, "")).toEqual([
      "Studio doesn't know whether your answer arrived.",
      "It couldn't read the task again either.",
    ]);
  });
  it("says a review or a question still waits, and that the answer is kept", () => {
    expect(answerWords({ kind: "waiting" }, card, "")).toEqual([
      "This review is still waiting for an answer.",
      "Your comment is kept. Approve or reject again.",
    ]);
    expect(answerWords({ kind: "waiting" }, question, "")).toEqual([
      "This question is still waiting for an answer.",
      "Your answer is kept. Send it again.",
    ]);
  });
  it("says when the review is over", () => {
    expect(answerWords({ kind: "expired" }, card, "")).toEqual([
      "This review expired.",
      "The agent was told that nobody reviewed the call.",
    ]);
    expect(answerWords({ kind: "ended" }, card, "")).toEqual([
      "The run ended.",
      "There is nothing left to review.",
    ]);
  });
  it("says the platform refused the answer, in its own reason", () => {
    expect(
      answerWords(
        {
          kind: "refused",
          reason: "You aren't one of this review's reviewers anymore",
        },
        card,
        "",
      ),
    ).toEqual([
      "Couldn't send your answer.",
      "The platform refused it: you aren't one of this review's reviewers anymore.",
    ]);
  });
});

describe("answering a question", () => {
  const question = reviewOf(
    { question: { question: "Close it?" }, tool: "ask_lead", aiWritten: true },
    "assistant#1.3",
  )!;
  it("says the answer was sent and the agent reads it", () => {
    expect(
      answerWords(
        { kind: "sent", decision: "submit", first: false },
        question,
        "",
      ),
    ).toEqual(["Answered ask_lead.", "The agent reads your answer."]);
    expect(
      answerWords(
        { kind: "sent", decision: "submit", first: true },
        question,
        "",
      ),
    ).toEqual([
      "Answered ask_lead.",
      "The agent reads your answer.",
      "Your first answer was used.",
    ]);
  });
  it("says someone else answered, that it expired, or that the run ended", () => {
    expect(answerWords({ kind: "other" }, question, "")).toEqual([
      "Someone else already answered this question.",
      "Your answer wasn't used.",
    ]);
    expect(answerWords({ kind: "expired" }, question, "")).toEqual([
      "This question expired.",
      "The agent was told that nobody answered.",
    ]);
    expect(answerWords({ kind: "ended" }, question, "")).toEqual([
      "The run ended.",
      "There is nothing left to answer.",
    ]);
  });
  it("reads that the first answer was used when the recorded one differs from the last sent", () => {
    const answered = {
      status: "completed",
      decision_actor_id: "me",
      output: { decision: "submit", data: { decision: "close" } },
    };
    expect(
      readAnswer(answered, "me", "submit", { decision: "keep open" }),
    ).toEqual({ kind: "sent", decision: "submit", first: true });
    expect(readAnswer(answered, "me", "submit", { decision: "close" })).toEqual(
      { kind: "sent", decision: "submit", first: false },
    );
  });
});

describe("the card's lead once the answer settles", () => {
  const card = reviewOf(review())!;
  it("says the call waits while it does", () => {
    expect(leadFor(card, null)).toBe(
      "Change the status of a record. The call waits for you.",
    );
    expect(leadFor(card, { kind: "waiting" })).toBe(
      "Change the status of a record. The call waits for you.",
    );
  });
  it("keeps only the tool's description once the answer is over", () => {
    for (const state of [
      { kind: "sent", decision: "approve", first: false },
      { kind: "other" },
      { kind: "taken" },
      { kind: "expired" },
      { kind: "ended" },
    ] as const)
      expect(leadFor(card, state)).toBe("Change the status of a record.");
  });
});

describe("a task someone else has now", () => {
  const card = reviewOf(review())!;
  const question = reviewOf(
    { question: { question: "Close it?" }, tool: "ask_lead", aiWritten: true },
    "assistant#1.3",
  )!;
  it("reads a task claimed by someone else as theirs now", () => {
    const reassigned = {
      status: "claimed",
      claimant_id: "lead-2",
      revision: 5,
    };
    expect(readAnswer(reassigned, "me", "approve")).toEqual({ kind: "taken" });
    expect(
      answerAfterRefusal(reassigned, "me", "approve", "Task revision changed"),
    ).toEqual({ kind: "taken" });
    // Still yours: it waits.
    expect(
      readAnswer({ ...reassigned, claimant_id: "me" }, "me", "approve"),
    ).toEqual({ kind: "waiting" });
  });
  it("says someone else has the review or the question now, and the answer wasn't used", () => {
    expect(answerWords({ kind: "taken" }, card, "")).toEqual([
      "Someone else has this review now.",
      "Your answer wasn't used.",
    ]);
    expect(answerWords({ kind: "taken" }, question, "")).toEqual([
      "Someone else has this question now.",
      "Your answer wasn't used.",
    ]);
  });
});

describe("after the platform says the workflow's deadline has passed", () => {
  // The same refusal comes when the run ended: the task read then says which.
  it("says the run ended when the task was closed with it", () => {
    expect(answerAfterExpiry({ status: "cancelled" }, "me", "approve")).toEqual(
      { kind: "ended" },
    );
  });
  it("says the review expired while the task still shows claimed", () => {
    expect(
      answerAfterExpiry(
        { status: "claimed", claimant_id: "me" },
        "me",
        "approve",
      ),
    ).toEqual({ kind: "expired" });
  });
  it("says what the platform recorded when an answer landed first", () => {
    expect(
      answerAfterExpiry(
        {
          status: "completed",
          decision_actor_id: "me",
          output: { decision: "approve" },
        },
        "me",
        "approve",
      ),
    ).toEqual({ kind: "sent", decision: "approve", first: false });
  });
});

describe("after the platform refused an answer (409)", () => {
  // The platform changed nothing, so Studio reads the task and says what it finds.
  const waiting = { id: "task-1", status: "claimed", revision: 5 };
  it("shows the first answer when it landed meanwhile", () => {
    expect(
      answerAfterRefusal(
        {
          ...waiting,
          status: "completed",
          decision_actor_id: "me",
          output: { decision: "approve" },
        },
        "me",
        "reject",
        "Task or run is terminal",
      ),
    ).toEqual({ kind: "sent", decision: "approve", first: true });
  });
  it("shows that someone else answered, that it expired or that the run ended", () => {
    for (const [task, kind] of [
      [
        { ...waiting, status: "completed", decision_actor_id: "lead-2" },
        "other",
      ],
      [{ ...waiting, status: "expired" }, "expired"],
      [{ ...waiting, status: "cancelled" }, "ended"],
    ] as const)
      expect(answerAfterRefusal(task, "me", "approve", "x").kind).toBe(kind);
  });
  it("shows the refusal only while the task still waits", () => {
    expect(
      answerAfterRefusal(waiting, "me", "approve", "Task revision changed"),
    ).toEqual({ kind: "refused", reason: "Task revision changed" });
  });
});

describe("the answer forms' words", () => {
  const card = reviewOf(review())!;
  const question = reviewOf(
    { question: { question: "Close it?" }, tool: "ask_lead", aiWritten: true },
    "assistant#1.3",
  )!;
  const reviewForm = {
    type: "object",
    properties: { comment: { type: "string", maxLength: 1024 } },
  };
  it("says the model reads a review's comment when you reject", () => {
    expect(reviewFormSchema(card, reviewForm).properties?.["comment"]).toEqual({
      type: "string",
      maxLength: 1024,
      description: "The model reads it when you reject.",
    });
    // A question's own form is the workflow author's: unchanged.
    expect(reviewFormSchema(question, reviewForm)).toBe(reviewForm);
  });
  it("asks to choose an answer for a question's required field left empty", () => {
    const form = {
      type: "object",
      required: ["decision"],
      properties: {
        decision: { type: "string", enum: ["yes", "no"] },
        reason: { type: "string" },
      },
    };
    expect(missingAnswers(question, form, {})).toEqual({
      decision: "Choose an answer.",
    });
    expect(missingAnswers(question, form, { decision: "yes" })).toEqual({});
    expect(missingAnswers(card, form, {})).toEqual({});
  });
});
