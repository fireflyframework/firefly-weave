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
import { parse } from "yaml";
import { StructuredCanvasAdapter } from "../src/app/model";
import {
  LumiConversation,
  passedWords,
  proposalProblems,
  unchangedDraft,
  withModelPlaceholders,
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
  const workflow = (steps: object[], spec: object = {}) =>
    JSON.stringify({
      apiVersion: "weave/v1alpha1",
      kind: "Workflow",
      metadata: { name: "support", version: "1.0.0" },
      spec: { steps, output: { literal: null }, ...spec },
    });
  /** A check's answer that lists every error it counted. */
  const checked = (diagnostics: ReturnType<typeof error>[]) => ({
    validationOk: !diagnostics.length,
    errorCount: diagnostics.length,
    diagnostics,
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

  it("checks a copy where each step without a model has a placeholder model and connection", () => {
    const placed = withModelPlaceholders(
      workflow([{ id: "wait", kind: "wait", durationSeconds: 60 }, agent()], {
        connections: { "model-to-choose": { connector: "x@1.0.0" } },
      }),
      "json",
    )!;
    const copy = JSON.parse(placed.source);
    const step = copy.spec.steps[1];
    // A name the proposal already uses gets another.
    expect(step.profile).toBe("model-to-choose-2");
    expect(step.connection).toBe("model-to-choose-2");
    expect(copy.spec.llmProfiles["model-to-choose-2"]).toMatchObject({
      provider: "openai-chat",
      outputSchema: {},
    });
    expect(copy.spec.connections["model-to-choose-2"]).toEqual({
      connector: "weave-agentic-provider@1.0.0",
      required: true,
    });
    expect(copy.spec.connections["model-to-choose"]).toEqual({
      connector: "x@1.0.0",
    });
    expect(placed.steps).toEqual(["assistant"]);
  });

  it("asks for a model, and blocks Apply on nothing more, when the copy has no other error", () => {
    const placed = withModelPlaceholders(
      workflow([agent({ profile: "gone" })]),
      "json",
    )!;
    expect(proposalProblems(checked([]), placed)).toEqual({
      errors: [],
      setup: ["assistant: Choose a model"],
      applicable: true,
    });
    // An error about the placeholder itself is the model the editor asks for.
    expect(
      proposalProblems(
        checked([
          error("/spec/steps/0/profile"),
          error("/spec/llmProfiles/model-to-choose"),
          error("/spec/connections/model-to-choose/connector"),
        ]),
        placed,
      ),
    ).toMatchObject({ errors: [], applicable: true });
  });

  it("blocks Apply when the check counted errors it didn't list, or failed without one", () => {
    const placed = withModelPlaceholders(workflow([agent()]), "json")!;
    const listed = [error("/spec/steps/0/profile")];
    expect(
      proposalProblems(
        { validationOk: false, errorCount: 2, diagnostics: listed },
        placed,
      ),
    ).toMatchObject({ errors: [], applicable: false });
    expect(
      proposalProblems(
        { validationOk: false, errorCount: 0, diagnostics: [] },
        placed,
      ).applicable,
    ).toBe(false);
  });

  it.each([
    [
      "a tool that changes data with nobody to review it",
      "/spec/steps/0/tools/0",
      "This tool's calls are reviewed.",
    ],
    [
      "an empty conversation key",
      "/spec/steps/0/memory/key",
      "A conversation's key must be text of 1 to 256 characters.",
    ],
    [
      "negative limits",
      "/spec/steps/0",
      "Value does not satisfy the declared contract.",
    ],
  ])(
    "keeps blocking Apply on %s in the step that has no model",
    (_, path, message) => {
      const placed = withModelPlaceholders(workflow([agent()]), "json")!;
      expect(proposalProblems(checked([error(path, message)]), placed)).toEqual(
        {
          errors: [message],
          setup: ["assistant: Choose a model"],
          applicable: false,
        },
      );
    },
  );

  it("has nothing to place in a proposal whose AI steps have a model, or that doesn't parse", () => {
    const profile = {
      provider: "openai-chat",
      model: "qwen3:4b",
      options: { max_tokens: 1024 },
      outputSchema: {},
    };
    expect(
      withModelPlaceholders(
        workflow([agent({ profile: "assistant" })], {
          llmProfiles: { assistant: profile },
        }),
        "json",
      ),
    ).toBeNull();
    expect(withModelPlaceholders("{not json", "json")).toBeNull();
    expect(withModelPlaceholders("spec: [1", "yaml")).toBeNull();
  });

  /** A YAML proposal with `step` lines in its agent and `before` lines ahead of spec, where an anchor comes before its alias. */
  const yamlProposal = (
    step: string,
    before = "",
  ) => `apiVersion: weave/v1alpha1
kind: Workflow
metadata: {name: support, version: 1.0.0}
${before}spec:
  steps:
    - id: assistant
      kind: agent
      uses: weave-agentic-turn@1.0.0
      instructions: {literal: Answer.}
${step}  output: {literal: null}
`;
  const refusedSources: [string, string, "yaml" | "json"][] = [
    [
      "a JSON duplicate key",
      '{"apiVersion":"weave/v1alpha1","kind":"Workflow","kind":"Workflow","metadata":{"name":"s","version":"1.0.0"},"spec":{"steps":[{"id":"assistant","kind":"agent","uses":"weave-agentic-turn@1.0.0"}],"output":{"literal":null}}}',
      "json",
    ],
    [
      "an alias at the step's profile",
      yamlProposal("      profile: *p\n", "x: &p kept\n"),
      "yaml",
    ],
    [
      "a custom tag at the step's profile",
      yamlProposal("      profile: !custom x\n"),
      "yaml",
    ],
    [
      "an alias in the result",
      yamlProposal("", "x: &p kept\n").replace("literal: null", "literal: *p"),
      "yaml",
    ],
    [
      "a custom tag in the result",
      yamlProposal("").replace("literal: null", "literal: !custom null"),
      "yaml",
    ],
    [
      "a step behind an alias",
      `apiVersion: weave/v1alpha1
kind: Workflow
metadata: {name: support, version: 1.0.0}
x: &step {id: assistant, kind: agent, uses: weave-agentic-turn@1.0.0}
spec:
  steps: [*step]
  output: {literal: null}
`,
      "yaml",
    ],
  ];

  it("checks a YAML proposal's copy as YAML", () => {
    const placed = withModelPlaceholders(yamlProposal(""), "yaml")!;
    expect(placed.format).toBe("yaml");
    const copy = parse(placed.source);
    expect(copy.spec.steps[0]).toMatchObject({
      profile: "model-to-choose",
      connection: "model-to-choose",
    });
    expect(copy.spec.llmProfiles["model-to-choose"].provider).toBe(
      "openai-chat",
    );
  });

  it.each(refusedSources)(
    "leaves a proposal with %s to the original's check",
    (_, source, format) => {
      expect(withModelPlaceholders(source, format)).toBeNull();
    },
  );

  it.each(refusedSources)(
    "makes no copy of a source that the editor's setSource refuses: %s",
    (_, source, format) => {
      const model = new StructuredCanvasAdapter();
      model.setSource(source, format);
      if (model.error) expect(withModelPlaceholders(source, format)).toBeNull();
      model.setSource(yamlProposal(""), "yaml");
      expect(model.error).toBe("");
      expect(withModelPlaceholders(yamlProposal(""), "yaml")).not.toBeNull();
    },
  );

  it.each([
    ["llmProfiles", []],
    ["llmProfiles", "oops"],
    ["connections", []],
    ["connections", null],
  ])(
    "leaves a proposal whose %s isn't a mapping (%j) to the original's check",
    (section, value) => {
      expect(
        withModelPlaceholders(
          workflow([agent()], { [section]: value }),
          "json",
        ),
      ).toBeNull();
    },
  );
});

describe("what a Weave AI proposal's review says once it passed", () => {
  it("says when to choose the models its steps still need", () => {
    expect(passedWords(0)).toBe("The proposal passed local validation.");
    expect(passedWords(1)).toBe(
      "The proposal passed local validation. Choose its model after you apply it.",
    );
    expect(passedWords(2)).toBe(
      "The proposal passed local validation. Choose its 2 models after you apply it.",
    );
  });
});
