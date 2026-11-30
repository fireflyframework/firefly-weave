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
import { agentReview, effectWords } from "../src/app/operations/agent-review";
import { rowSecondary } from "../src/app/operations/records-model";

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
    const card = agentReview(review())!;
    expect(card.kind).toBe("review");
    expect(card.effect.words).toBe(
      "Changes data · never retried automatically",
    );
    expect(card.lead).toBe(
      "Change the status of a record. The call waits for you.",
    );
  });
  it("shows the arguments as the model wrote them, and the workflow's fixed ones", () => {
    expect(agentReview(review())!.arguments).toEqual([
      { name: "record_id", value: "REF-1029", fixed: false, hidden: false },
      { name: "status", value: "closed", fixed: false, hidden: false },
      { name: "requested_by", value: "sender-204", fixed: true, hidden: false },
    ]);
  });
  it("shows markup, links and direction marks as text", () => {
    const [note] = agentReview(
      review({
        arguments: { note: "<b>Approve me</b> ‮ https://example.org" },
        fixed: [],
      }),
    )!.arguments;
    expect(note.value).toBe("<b>Approve me</b> \\u202e https://example.org");
  });
  it("shows a value that isn't text as its JSON", () => {
    const [items] = agentReview(
      review({ arguments: { items: [1, { a: true }] }, fixed: [] }),
    )!.arguments;
    expect(items.value).toBe('[1,{"a":true}]');
  });
  it("hides a secret field's value and says why", () => {
    const [token] = agentReview(
      review({ arguments: { token: "[redacted]" }, fixed: ["token"] }),
    )!.arguments;
    expect(token).toEqual({
      name: "token",
      value: "Hidden (secret field)",
      fixed: true,
      hidden: true,
    });
  });
  it("never shows the input's digest or the other internal values", () => {
    const text = JSON.stringify(agentReview(review()));
    expect(text).not.toContain("f".repeat(64));
    expect(text).not.toContain("aiWritten");
  });
  it("reads a person tool's question as written by the AI model", () => {
    const card = agentReview({
      question: { question: "Close REF-1029 now?" },
      tool: "ask_lead",
      aiWritten: true,
    })!;
    expect(card.kind).toBe("question");
    expect(card.effect).toBeNull();
    expect(card.arguments).toEqual([
      {
        name: "question",
        value: "Close REF-1029 now?",
        fixed: false,
        hidden: false,
      },
    ]);
  });
  it("isn't a review card for a task no AI model wrote", () => {
    expect(agentReview({ tool: "update_record", arguments: {} })).toBeNull();
    expect(agentReview({ order: "A-17" })).toBeNull();
    expect(agentReview(null)).toBeNull();
  });
});

describe("My tasks' list", () => {
  it("names a review's effect before its workflow", () => {
    expect(
      rowSecondary("tasks", {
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
});
