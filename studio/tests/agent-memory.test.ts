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
// What an AI agent's conversation key says under its field.
import { describe, expect, it } from "vitest";
import { memoryKeyNote } from "../src/app/editor/agents/agent-memory";
import { newAgentStep } from "../src/app/editor/agents/agent-model";
import {
  createStep,
  freshWorkflow,
  type Step,
  type Workflow,
} from "../src/app/model";

/** A workflow whose input has a sender, with an agent keyed by `key`, after a `before` step. */
function keyed(
  key: unknown,
  before: Step[] = [],
): { workflow: Workflow; step: Step } {
  const workflow = freshWorkflow();
  workflow.spec.inputSchema = {
    type: "object",
    properties: { sender: { type: "string" }, items: { type: "array" } },
  };
  const step = newAgentStep("assistant", workflow);
  step["memory"] = {
    scope: "conversation",
    ...(key === undefined ? {} : { key }),
    window: 24,
    contextTokens: 8192,
  };
  workflow.spec.steps.push(...before, step);
  return { workflow, step };
}
const WARNING =
  "Whoever sends this field chooses whose conversation the agent reads and adds to. Use it only when the trigger verifies the sender, such as a signed webhook, and that sender checked this value.";
const MODEL_WROTE =
  "An AI model wrote this value, so it proves no one's identity, and the text the model read can steer it to any conversation. Choose a field the trigger verified instead.";
const EMPTY = "Choose what identifies the conversation, such as a sender's ID.";

describe("an agent's conversation key", () => {
  it("is blocked while it has no expression, or literal empty or blank text", () => {
    // Trimming keeps a zero-width space and the Braille blank, yet the
    // platform refuses a key of only those at every run.
    for (const key of [
      undefined,
      { literal: "" },
      { literal: "   " },
      { literal: "\u200b" },
      { literal: "\u2800" },
      { literal: "\t\u3000\ufe0f" },
    ]) {
      const { workflow, step } = keyed(key);
      expect(memoryKeyNote(workflow, step), JSON.stringify(key)).toEqual({
        blocked: EMPTY,
      });
    }
  });
  it("warns when it reads a field of the run's input directly", () => {
    const { workflow, step } = keyed({ ref: "/input/sender" });
    expect(memoryKeyNote(workflow, step)).toEqual({ warning: WARNING });
  });
  it("warns when it reads the input through a transform", () => {
    const shape = {
      ...createStep("transform", "shape"),
      value: { object: { who: { ref: "/input/sender" } } },
    } as Step;
    const { workflow, step } = keyed({ ref: "/steps/shape/output/who" }, [
      shape,
    ]);
    expect(memoryKeyNote(workflow, step)).toEqual({ warning: WARNING });
  });
  it("warns through a chain of transforms", () => {
    const a = {
      ...createStep("transform", "a"),
      value: { object: { who: { ref: "/input/sender" } } },
    } as Step;
    const b = {
      ...createStep("transform", "b"),
      value: { object: { w: { ref: "/steps/a/output/who" } } },
    } as Step;
    const { workflow, step } = keyed({ ref: "/steps/b/output/w" }, [a, b]);
    expect(memoryKeyNote(workflow, step)).toEqual({ warning: WARNING });
  });
  it("follows a chain of five thousand transforms without running out of stack", () => {
    const chain: Step[] = [];
    for (let i = 0; i < 5000; i++)
      chain.push({
        ...createStep("transform", `t${i}`),
        value: i
          ? { object: { w: { ref: `/steps/t${i - 1}/output/w` } } }
          : { object: { w: { ref: "/input/sender" } } },
      } as Step);
    const { workflow, step } = keyed({ ref: "/steps/t4999/output/w" }, chain);
    expect(memoryKeyNote(workflow, step)).toEqual({ warning: WARNING });
  });
  it("reads an object's field named literal as a field, not as data", () => {
    const shape = {
      ...createStep("transform", "shape"),
      value: { object: { literal: { ref: "/input/sender" } } },
    } as Step;
    for (const key of [
      { ref: "/steps/shape/output/literal" },
      { object: { literal: { ref: "/input/sender" } } },
    ]) {
      const { workflow, step } = keyed(key, [shape]);
      expect(memoryKeyNote(workflow, step), JSON.stringify(key)).toEqual({
        warning: WARNING,
      });
    }
  });
  it("warns through an operation's arguments and an array", () => {
    for (const key of [
      { op: { name: "text.concat", args: [{ ref: "/input/sender" }] } },
      { array: [{ literal: "a" }, { ref: "/input/sender" }] },
    ]) {
      const { workflow, step } = keyed(key);
      expect(memoryKeyNote(workflow, step), JSON.stringify(key)).toEqual({
        warning: WARNING,
      });
    }
  });
  it("warns through the output of each block a step has", () => {
    const cases: [Step, string][] = [
      [
        {
          ...createStep("switch", "decide"),
          cases: [
            { when: { literal: true }, steps: [], output: { literal: "x" } },
          ],
          default: { steps: [], output: { ref: "/input/sender" } },
        } as unknown as Step,
        "/steps/decide/output",
      ],
      [
        {
          ...createStep("parallel", "both"),
          branches: {
            first: { steps: [], output: { ref: "/input/sender" } },
            second: { steps: [], output: { literal: {} } },
          },
        } as unknown as Step,
        "/steps/both/output/first",
      ],
      [
        {
          ...createStep("forEach", "each"),
          items: { ref: "/input/items" },
          body: { steps: [], output: { ref: "/item" } },
        } as unknown as Step,
        "/steps/each/output/0",
      ],
      [
        {
          ...createStep("action", "look"),
          errorPath: { steps: [], output: { ref: "/input/sender" } },
        } as unknown as Step,
        "/steps/look/output",
      ],
    ];
    for (const [before, ref] of cases) {
      const { workflow, step } = keyed({ ref }, [before]);
      expect(memoryKeyNote(workflow, step), before.kind).toEqual({
        warning: WARNING,
      });
    }
  });
  it("warns that a model wrote a key read through an AI step's answer", () => {
    const ask = {
      ...createStep("llm", "ask"),
      prompt: { literal: "Who is it?" },
    } as unknown as Step;
    const both = {
      ...createStep("transform", "both"),
      value: {
        object: {
          sender: { ref: "/input/sender" },
          guess: { ref: "/steps/ask/output/text" },
        },
      },
    } as Step;
    for (const key of [
      { ref: "/steps/ask/output/text" },
      // Read with the input, only the model's sentence shows.
      { ref: "/steps/both/output" },
      {
        op: {
          name: "text.concat",
          args: [{ ref: "/input/sender" }, { ref: "/steps/ask/output/text" }],
        },
      },
    ]) {
      const { workflow, step } = keyed(key, [ask, both]);
      expect(memoryKeyNote(workflow, step), JSON.stringify(key)).toEqual({
        warning: MODEL_WROTE,
      });
    }
  });
  it("stays silent for an action's answer, a called workflow's and a transform of literal data", () => {
    const act = {
      ...createStep("action", "look"),
      with: { ref: "/input" },
    } as unknown as Step;
    const call = {
      id: "notify",
      kind: "callWorkflow",
      uses: "notify@1.0.0",
      with: { ref: "/input" },
    } as unknown as Step;
    const data = {
      ...createStep("transform", "data"),
      value: { literal: { ref: "/input/sender" } },
    } as Step;
    for (const ref of [
      "/steps/look/output/id",
      "/steps/notify/output/id",
      "/steps/data/output/ref",
    ]) {
      const { workflow, step } = keyed({ ref }, [act, call, data]);
      expect(memoryKeyNote(workflow, step), ref).toEqual({});
    }
  });
  it("warns when it reads a loop's item of the run's input", () => {
    const workflow = freshWorkflow();
    workflow.spec.inputSchema = {
      type: "object",
      properties: { items: { type: "array" } },
    };
    const step = newAgentStep("assistant", workflow);
    step["memory"] = {
      scope: "conversation",
      key: { ref: "/item/sender" },
      window: 24,
      contextTokens: 8192,
    };
    workflow.spec.steps.push({
      id: "each",
      kind: "forEach",
      items: { ref: "/input/items" },
      body: { steps: [step], output: { literal: null } },
    } as unknown as Step);
    expect(memoryKeyNote(workflow, step)).toEqual({ warning: WARNING });
  });
  it("warns when it reads what a signal's sender sent, as for the run's input", () => {
    const reply = {
      id: "reply",
      kind: "signal",
      name: "reply",
      timeoutSeconds: 3600,
      payloadSchema: {
        type: "object",
        properties: { sender: { type: "string" } },
      },
    } as unknown as Step;
    const shape = {
      ...createStep("transform", "shape"),
      value: { object: { who: { ref: "/steps/reply/output/sender" } } },
    } as Step;
    for (const ref of [
      "/steps/reply/output/sender",
      "/steps/shape/output/who",
    ]) {
      const { workflow, step } = keyed({ ref }, [reply, shape]);
      expect(memoryKeyNote(workflow, step), ref).toEqual({ warning: WARNING });
    }
  });
  it("says nothing of a key another step's output gives", () => {
    const look = {
      id: "look-up",
      kind: "action",
      uses: "customers.find@1.0.0",
      with: { object: {} },
    } as unknown as Step;
    const { workflow, step } = keyed({ ref: "/steps/look-up/output/id" }, [
      look,
    ]);
    expect(memoryKeyNote(workflow, step)).toEqual({});
  });
  it("warns that fixed text shares one conversation with every run", () => {
    const { workflow, step } = keyed({ literal: "everyone" });
    expect(memoryKeyNote(workflow, step)).toEqual({
      warning:
        "This key is fixed text, so every run shares one conversation. Choose a field instead.",
    });
  });
  it("says nothing for memory that isn't kept across runs", () => {
    const workflow = freshWorkflow();
    const step = newAgentStep("assistant", workflow);
    workflow.spec.steps.push(step);
    expect(memoryKeyNote(workflow, step)).toEqual({});
  });
});
