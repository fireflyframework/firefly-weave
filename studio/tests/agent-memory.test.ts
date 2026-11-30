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
import { freshWorkflow, type Step, type Workflow } from "../src/app/model";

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
const EMPTY = "Choose what identifies the conversation, such as a sender's ID.";

describe("an agent's conversation key", () => {
  it("is blocked while it has no expression, or literal empty or blank text", () => {
    for (const key of [undefined, { literal: "" }, { literal: "   " }]) {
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
      id: "shape",
      kind: "transform",
      expression: { object: { who: { ref: "/input/sender" } } },
    } as unknown as Step;
    const { workflow, step } = keyed({ ref: "/steps/shape/output/who" }, [
      shape,
    ]);
    expect(memoryKeyNote(workflow, step)).toEqual({ warning: WARNING });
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
