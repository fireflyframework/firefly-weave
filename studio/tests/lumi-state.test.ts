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
import { describe, it, expect } from "vitest";
import {
  LumiConversation,
  proposalProblems,
  unchangedDraft,
} from "../src/app/lumi/lumi-state";
describe("Lumi local conversation", () => {
  it("clears history and invalidates pending replies on identity or workspace change", () => {
    const state = new LumiConversation();
    state.sync("alice:development");
    state.turns.push({ role: "user", content: "private" });
    const generation = state.generation;
    expect(state.sync("alice:development")).toBe(false);
    expect(state.history()).toHaveLength(1);
    expect(state.sync("bob:development")).toBe(true);
    expect(state.history()).toEqual([]);
    expect(state.generation).toBeGreaterThan(generation);
    state.turns.push({ role: "assistant", content: "answer" });
    state.sync("bob:production");
    expect(state.history()).toEqual([]);
  });
  it("requires the exact captured source including unapplied source-editor edits", () => {
    const base = {
      opened: 1,
      revision: 4,
      source: "original",
      buffer: "original",
    };
    expect(unchangedDraft(base, { ...base })).toBe(true);
    for (const key of ["opened", "revision", "source", "buffer"] as const) {
      expect(
        unchangedDraft(base, {
          ...base,
          [key]: typeof base[key] === "number" ? 99 : "changed",
        }),
      ).toBe(false);
    }
  });
  it("bounds outgoing history to sixteen text-only messages", () => {
    const state = new LumiConversation();
    for (let i = 0; i < 20; i++)
      state.turns.push({
        role: "user",
        content: String(i),
        followUps: ["not sent"],
      });
    expect(state.history()).toHaveLength(16);
    expect(state.history()[0]).toEqual({ role: "user", content: "4" });
  });
});

describe("a Weave AI proposal with an AI step that has no model", () => {
  const agent = (extra: object = {}) => ({
    id: "assistant",
    kind: "agent",
    uses: "weave-agentic-turn@1.0.0",
    instructions: { literal: "Answer." },
    ...extra,
  });
  const workflow = (steps: object[], profiles: object = {}) =>
    JSON.stringify({
      apiVersion: "weave/v1alpha1",
      kind: "Workflow",
      metadata: { name: "support", version: "1.0.0" },
      spec: { llmProfiles: profiles, steps, output: { literal: null } },
    });
  const error = (
    path: string,
    message = "Value does not satisfy the declared contract.",
  ) =>
    ({
      severity: "error",
      code: "WV-SCHEMA-INVALID_INSTANCE",
      path,
      message,
    }) as const;

  it("asks for a model instead of the step's errors, and may be applied", () => {
    const checked = proposalProblems(
      workflow([{ id: "wait", kind: "wait", durationSeconds: 60 }, agent()]),
      "json",
      [error("/spec/steps/1"), error("/spec/steps/1/prompt")],
    );
    expect(checked).toEqual({
      errors: [],
      setup: ["assistant: Choose a model"],
    });
  });

  it("asks for a model when the agent names settings the proposal doesn't have", () => {
    expect(
      proposalProblems(workflow([agent({ profile: "gone" })]), "json", [
        error("/spec/steps/0"),
      ]),
    ).toEqual({ errors: [], setup: ["assistant: Choose a model"] });
  });

  it("keeps every other error, and an agent's own once it has a model", () => {
    const profile = { provider: "openai-chat", model: "qwen3:4b" };
    expect(
      proposalProblems(
        workflow([agent({ profile: "assistant" })], { assistant: profile }),
        "json",
        [
          error("/spec/steps/0", "Tools need names."),
          error("/spec/llmProfiles/assistant"),
        ],
      ),
    ).toEqual({
      errors: [
        "Tools need names.",
        "Value does not satisfy the declared contract.",
      ],
      setup: [],
    });
    expect(
      proposalProblems(workflow([agent()]), "json", [
        error("/spec/steps/0"),
        error("/spec/inputSchema", "The input schema is invalid."),
      ]),
    ).toEqual({
      errors: ["The input schema is invalid."],
      setup: ["assistant: Choose a model"],
    });
  });

  it("reads a proposal that doesn't parse as having only errors", () => {
    expect(
      proposalProblems("{not json", "json", [error("/spec/steps/0", "Bad.")]),
    ).toEqual({ errors: ["Bad."], setup: [] });
  });
});
