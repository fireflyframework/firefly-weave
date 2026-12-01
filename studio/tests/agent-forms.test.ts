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
// An AI agent's Parameters and Settings, as step details draws them.
import { describe, expect, it } from "vitest";
import { newAgentStep } from "../src/app/editor/agents/agent-model";
import { agentKind } from "../src/app/editor/ndv/kinds/agent";
import {
  agentForm,
  agentSettings,
} from "../src/app/editor/ndv/kinds/forms/agent-forms";
import type { KindContext, ParamSpec } from "../src/app/editor/ndv/registry";
import { freshWorkflow, type Workflow } from "../src/app/model";

describe("an agent's Parameters", () => {
  const ctxOf = (workflow: Workflow): KindContext => ({
    workflow,
    features: ["ai.agent"],
    actionContract: () => null,
    tableContract: () => null,
    workflowContract: () => null,
  });
  function fresh() {
    const workflow = freshWorkflow();
    const step = newAgentStep("assistant", workflow);
    workflow.spec.steps.push(step);
    return { workflow, step, ctx: ctxOf(workflow) };
  }
  const byId = (specs: ParamSpec[], id: string) =>
    specs.find((spec) => spec.id === id)!;

  it("shows Model, Instructions, Prompt, Tools, Memory and Output in the order of work, the model in the agent's own settings", () => {
    const { step, ctx } = fresh();
    const form = agentForm(step, ctx);
    expect(form.fields.map((spec) => spec.id)).toEqual([
      "model",
      "instructions",
      "prompt",
      "tools",
      "memory",
      "output",
    ]);
    expect(byId(form.fields, "model")).toMatchObject({
      type: "model",
      scope: "workflow",
      path: ["spec", "llmProfiles", "assistant", "model"],
      required: true,
    });
    expect(byId(form.fields, "prompt")).toMatchObject({
      required: true,
      mapping: "both",
      templateCapable: true,
      hint: "Sent to the model and kept with the run.",
    });
    expect(byId(form.fields, "instructions")).toMatchObject({
      required: true,
      mapping: "both",
      templateCapable: true,
    });
  });
  it("keeps the output and the options that tune the model until a model is chosen", () => {
    const { workflow, step, ctx } = fresh();
    const output = byId(agentForm(step, ctx).fields, "output");
    expect(output.showWhen!(step, ctx)).toBe(false);
    expect(output.hiddenReason!(step, ctx)).toBe("Choose a model first.");
    workflow.spec["llmProfiles"] = {
      assistant: { provider: "openai-chat", model: "qwen3:4b" },
    };
    expect(output.showWhen!(step, ctx)).toBe(true);
  });
  it("offers Context, Limits, Reviewers, Answer tokens per turn and Temperature, with the platform's bounds", () => {
    const { step, ctx } = fresh();
    const options = agentForm(step, ctx).options!;
    expect(options.map((spec) => spec.id)).toEqual([
      "context",
      "limits",
      "review",
      "maxTokens",
      "temperature",
    ]);
    const limits = byId(options, "limits");
    expect(limits).toMatchObject({ whenRemoved: "default" });
    expect(
      limits.children!(step, ctx).map((spec) => [
        spec.label,
        spec.path,
        spec.min,
        spec.max,
        spec.default,
      ]),
    ).toEqual([
      ["Turns", ["limits", "maxIterations"], 1, 32, 6],
      ["Tool calls", ["limits", "maxToolCalls"], 0, 64, 12],
      ["Calls at once", ["limits", "parallelToolCalls"], 1, 8, 4],
      ["Tokens in all", ["limits", "maxTotalTokens"], 1, 2_000_000, 60_000],
      ["Timeout", ["limits", "timeoutSeconds"], 1, 604_800, 900],
      [
        "When a tool fails",
        ["limits", "onToolError"],
        undefined,
        undefined,
        "return_to_model",
      ],
    ]);
    expect(byId(limits.children!(step, ctx), "onToolError").choices).toEqual([
      {
        value: "return_to_model",
        label: "The agent reads the error",
        description: "The model reads it and decides what to do next.",
      },
      {
        value: "incident",
        label: "The step fails",
        description: "The step stops with the tool's error.",
      },
    ]);
    // Context is there exactly when the step has one.
    expect(byId(options, "context").whenRemoved).toBeUndefined();
  });
  it("is the form and the settings of the agent's kind", () => {
    expect(agentKind.form).toBe(agentForm);
    expect(agentKind.settings).toBe(agentSettings);
  });
  it("has no Retry setting: the platform retries a turn itself", () => {
    const { step, ctx } = fresh();
    expect(agentSettings(step, ctx).fields).toEqual([]);
  });
});
