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
// The AI agent's kind: its descriptor, the four chips under its tile and the
// line under it after a run. The kind is built unregistered: these tests
// register it in a registry of their own.
import { describe, expect, it } from "vitest";
import { AGENT_SLOTS } from "../src/app/editor/agents/agent-chips";
import { agentRunLine } from "../src/app/editor/agents/agent-run-line";
import { newAgentStep } from "../src/app/editor/agents/agent-model";
import { chipDetail } from "../src/app/editor/canvas/layout-ltr";
import { chipMove } from "../src/app/editor/canvas/sub-node-row";
import { agentKind, register } from "../src/app/editor/ndv/kinds/agent";
import {
  ndvRegistry,
  type Json,
  type KindContext,
} from "../src/app/editor/ndv/registry";
import { freshWorkflow, type Step, type Workflow } from "../src/app/model";

const READ_ONLY = "records.look-up@1.0.0";
const CHANGES = "records.update@2.0.0";
const contracts: Record<string, Json> = {
  [READ_ONLY]: { spec: { sideEffect: "read_only" } },
  [CHANGES]: { spec: { sideEffect: "non_idempotent" } },
};
function context(workflow: Workflow): KindContext {
  return {
    workflow,
    features: ["ai.agent", "ai.memory"],
    actionContract: (uses) => contracts[uses] ?? null,
    tableContract: () => null,
    workflowContract: () => null,
  };
}
function agent(edit: (step: Step, workflow: Workflow) => void = () => {}) {
  const workflow = freshWorkflow();
  const step = newAgentStep("assistant", workflow);
  edit(step, workflow);
  workflow.spec.steps.push(step);
  return { workflow, step, ctx: context(workflow) };
}
const withModel = (step: Step, workflow: Workflow, outputSchema?: Json) => {
  workflow.spec["llmProfiles"] = {
    [String(step["profile"])]: {
      provider: "openai-chat",
      model: "qwen3:4b",
      ...(outputSchema ? { outputSchema } : {}),
    },
  };
};
/** Every chip under the tile, as the canvas reads them from the agent's slots. */
const agentChips = (step: Step, ctx: KindContext) =>
  AGENT_SLOTS.map((slot) => ({ slot: slot.id, ...slot.chip(step, ctx) }));
const chipTexts = (step: Step, ctx: KindContext) =>
  Object.fromEntries(
    agentChips(step, ctx).map((chip) => [chip.slot, [chip.text, chip.state]]),
  );

describe("the AI agent's kind", () => {
  it("is added as an AI step named assistant, gated by ai.agent", () => {
    expect(agentKind).toMatchObject({
      kind: "agent",
      feature: "ai.agent",
      label: "AI agent",
      description: "Reasons with a model, tools and memory",
      icon: "agent",
      role: "ai-agent",
      category: "ai",
      idPrefix: "assistant",
      pinnable: true,
      script: "ai-turns",
    });
  });
  it("creates the new agent the model writes, reading the trigger's message when the input has one", () => {
    const workflow = freshWorkflow();
    workflow.spec.inputSchema = {
      type: "object",
      properties: { message: { type: "string" } },
    };
    expect(agentKind.create("assistant")).toEqual(newAgentStep("assistant"));
    expect(agentKind.create("assistant", workflow)["prompt"]).toEqual({
      ref: "/input/message",
    });
  });
  it("names its model under the tile, or asks for one", () => {
    const fresh = agent();
    expect(agentKind.summary(fresh.step, fresh.ctx)).toBe("Choose a model");
    const chosen = agent((step, workflow) => withModel(step, workflow));
    expect(agentKind.summary(chosen.step, chosen.ctx)).toBe("qwen3:4b");
  });
  it("lists its texts as expression fields, and each tool's fixed fields", () => {
    const { step } = agent((step) => {
      step["context"] = { ref: "/input" };
      step["tools"] = [
        {
          name: "look_up",
          description: "Looks a record up.",
          action: READ_ONLY,
          fixed: { object: { tenant: { ref: "/input/tenant" } } },
        },
      ];
    });
    expect(agentKind.fields(step).map((field) => field.path)).toEqual([
      ["instructions"],
      ["prompt"],
      ["context"],
      ["tools", 0, "fixed"],
    ]);
  });
  it("registers itself with its four slots in one order: Model, Memory, Tools, Output", () => {
    register();
    expect(ndvRegistry.kind("agent")).toBe(agentKind);
    expect(
      ndvRegistry
        .subNodes("agent")
        .map(({ id, label, required, max }) => [id, label, required, max]),
    ).toEqual([
      ["model", "Model", true, 1],
      ["memory", "Memory", false, 1],
      ["tools", "Tools", false, 32],
      ["output", "Output", false, 1],
    ]);
    expect(AGENT_SLOTS.map((slot) => slot.id)).toEqual([
      "model",
      "memory",
      "tools",
      "output",
    ]);
  });
});

describe("the chips under an agent", () => {
  it("say what a new agent has: no model, this step's memory, no tools, a text answer", () => {
    const { step, ctx } = agent();
    expect(chipTexts(step, ctx)).toEqual({
      model: ["Not set", "missing"],
      memory: ["This step", "ok"],
      tools: ["None", "ok"],
      output: ["Text", "ok"],
    });
  });
  it("name the model, the run's memory and the output fields", () => {
    const { step, ctx } = agent((step, workflow) => {
      withModel(step, workflow, {
        type: "object",
        properties: {
          answer: { type: "string" },
          order: { type: "string" },
          refund: { type: "boolean" },
        },
      });
      step["memory"] = {
        scope: "run",
        key: "support",
        window: 24,
        contextTokens: 8192,
      };
    });
    expect(chipTexts(step, ctx)).toMatchObject({
      model: ["qwen3:4b", "ok"],
      memory: ["Run: support", "ok"],
      output: ["3 fields", "ok"],
    });
  });
  it("say Across runs, and 1 field for one output field", () => {
    const { step, ctx } = agent((step, workflow) => {
      withModel(step, workflow, {
        type: "object",
        properties: { answer: { type: "string" } },
      });
      step["memory"] = {
        scope: "conversation",
        key: { ref: "/input/sender" },
        window: 24,
        contextTokens: 8192,
      };
    });
    expect(chipTexts(step, ctx)).toMatchObject({
      memory: ["Across runs", "ok"],
      output: ["1 field", "ok"],
    });
  });
  it("count the tools, one and many", () => {
    const tool = (name: string) => ({
      name,
      description: "Looks a record up.",
      action: READ_ONLY,
      connection: "records",
    });
    const one = agent((step) => (step["tools"] = [tool("look_up")]));
    expect(chipTexts(one.step, one.ctx)["tools"]).toEqual(["1 tool", "ok"]);
    const four = agent(
      (step) => (step["tools"] = ["a", "b", "c", "d"].map(tool)),
    );
    expect(chipTexts(four.step, four.ctx)["tools"]).toEqual(["4 tools", "ok"]);
  });
  it("count the tools with a problem instead: a changing tool nobody reviews, a duplicate name", () => {
    const { step, ctx } = agent((step) => {
      step["tools"] = [
        {
          name: "update",
          description: "Updates.",
          action: CHANGES,
          connection: "records",
        },
        {
          name: "look_up",
          description: "Looks.",
          action: READ_ONLY,
          connection: "records",
        },
        {
          name: "look_up",
          description: "Looks.",
          action: READ_ONLY,
          connection: "records",
        },
      ];
    });
    expect(chipTexts(step, ctx)["tools"]).toEqual(["2 problems", "error"]);
  });
  it("take a changing tool's problem away once the agent or the tool names its reviewers", () => {
    const changing = {
      name: "update",
      description: "Updates.",
      action: CHANGES,
      connection: "records",
    };
    const byAgent = agent((step) => {
      step["tools"] = [changing];
      step["review"] = {
        assignment: "leads",
        expirySeconds: 86400,
        distinctReviewer: false,
      };
    });
    expect(chipTexts(byAgent.step, byAgent.ctx)["tools"]).toEqual([
      "1 tool",
      "ok",
    ]);
    const unset = agent((step) => (step["tools"] = [changing]));
    const [tools] = agentChips(unset.step, unset.ctx).filter(
      (chip) => chip.slot === "tools",
    );
    expect(tools).toMatchObject({
      text: "1 problem",
      state: "error",
      problem: "Choose who reviews this tool's calls.",
    });
  });
});

describe("the Tools chip with the compiler's findings", () => {
  const tool = (name: string) => ({
    name,
    description: "Looks.",
    action: READ_ONLY,
    connection: "records",
  });
  it("counts each tool with a finding once, and the tool list's own findings, first sentence first", () => {
    const { step, ctx } = agent((step) => {
      step["tools"] = [tool("a"), tool("b"), tool("a")];
    });
    const findings = [
      {
        at: "/tools/0/fixed/object/id",
        text: "This fixed value doesn't fit the tool.",
      },
      {
        at: "/tools/0/description",
        text: "A second finding of the first tool.",
      },
      { at: "/tools", text: "The tools' fields use more than 64 KiB." },
    ];
    const [chip] = agentChips(step, {
      ...ctx,
      findings: () => findings,
    }).filter((c) => c.slot === "tools");
    // Tool 0 by its finding, tool 2 by its row (a duplicate name), the list.
    expect(chip).toMatchObject({
      text: "3 problems",
      state: "error",
      problem: "This fixed value doesn't fit the tool.",
    });
  });
  it("says the tools as usual when the compiler finds nothing under them", () => {
    const { step, ctx } = agent((step) => {
      step["tools"] = [tool("a"), tool("b"), tool("c")];
    });
    expect(
      chipTexts(step, {
        ...ctx,
        findings: () => [{ at: "/memory/key", text: "Elsewhere." }],
      })["tools"],
    ).toEqual(["3 tools", "ok"]);
  });
});

describe("the line under an agent after a run", () => {
  const output = (
    turns: number,
    toolCalls: number,
    input: number,
    out: number,
  ) => ({
    result: "Done.",
    usage: {
      requests: turns,
      inputTokens: input,
      outputTokens: out,
      toolCalls,
    },
    turns,
    stopReason: "final",
    provider: "openai-chat",
    model: "qwen3:4b",
  });
  it("counts turns, tool calls and tokens", () => {
    expect(agentRunLine(output(3, 2, 1500, 340))).toBe(
      "3 turns · 2 tool calls · 1,840 tokens",
    );
  });
  it("says one turn and one tool call in the singular", () => {
    expect(agentRunLine(output(1, 1, 0, 0))).toBe("1 turn · 1 tool call");
  });
  it("shortens tokens from 10,000 and from a million", () => {
    expect(agentRunLine(output(4, 3, 30000, 8400))).toBe(
      "4 turns · 3 tool calls · 38.4k tokens",
    );
    expect(agentRunLine(output(9, 12, 1_150_000, 50_000))).toBe(
      "9 turns · 12 tool calls · 1.2M tokens",
    );
    // At each boundary: whole below it, shortened from it.
    expect(agentRunLine(output(1, 0, 9_999, 0))).toBe(
      "1 turn · 0 tool calls · 9,999 tokens",
    );
    expect(agentRunLine(output(1, 0, 10_000, 0))).toBe(
      "1 turn · 0 tool calls · 10.0k tokens",
    );
    // 999,949 still reads in thousands; 999,950 would round to 1000.0k.
    expect(agentRunLine(output(1, 0, 999_949, 0))).toBe(
      "1 turn · 0 tool calls · 999.9k tokens",
    );
    expect(agentRunLine(output(1, 0, 999_950, 0))).toBe(
      "1 turn · 0 tool calls · 1.0M tokens",
    );
  });
  it("leaves the tokens out of a simulated run, which counts none", () => {
    expect(agentRunLine(output(3, 2, 0, 0))).toBe("3 turns · 2 tool calls");
  });
  it("says nothing for an output that isn't an agent's", () => {
    expect(agentRunLine({ answer: "yes" })).toBeNull();
    expect(agentRunLine("text")).toBeNull();
  });
});

describe("the chips on the canvas", () => {
  it("move focus with the arrow keys within one agent, stopping at either end, and go back to the tile with Up or Esc", () => {
    expect(chipMove("ArrowRight", 0, 4)).toBe(1);
    expect(chipMove("ArrowRight", 3, 4)).toBe(3);
    expect(chipMove("ArrowLeft", 1, 4)).toBe(0);
    expect(chipMove("ArrowLeft", 0, 4)).toBe(0);
    // Up and Esc leave the chips for their tile; Down stays where it is.
    expect(chipMove("ArrowUp", 2, 4)).toBe("tile");
    expect(chipMove("Escape", 2, 4)).toBe("tile");
    expect(chipMove("ArrowDown", 2, 4)).toBe(2);
    expect(chipMove("Home", 2, 4)).toBe(0);
    expect(chipMove("End", 0, 4)).toBe(3);
    // Delete, Enter and Space are not moves: Enter and Space press the chip.
    expect(chipMove("Delete", 1, 4)).toBeNull();
    expect(chipMove("Enter", 1, 4)).toBeNull();
  });
  it("show both lines from 85%, the icon alone from 60%, and nothing below", () => {
    expect(chipDetail(1)).toBe("full");
    expect(chipDetail(0.85)).toBe("full");
    expect(chipDetail(0.84)).toBe("icon");
    expect(chipDetail(0.6)).toBe("icon");
    expect(chipDetail(0.59)).toBe("none");
  });
});
