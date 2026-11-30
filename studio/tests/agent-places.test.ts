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
// The places outside the agent's own files that treat AI tasks specially
// treat AI agents the same: copy and paste, stale pins, the run log, shared
// AI results, the setup the canvas asks for and connection slots.
import "@angular/compiler";
import { describe, expect, it } from "vitest";
import { newAgentStep } from "../src/app/editor/agents/agent-model";
import {
  renameSlotIn,
  slotRemovalMessage,
  usesSlot,
} from "../src/app/editor/agents/agent-slots";
import { takesTestOutput } from "../src/app/editor/debugger/run-log-panel";
import {
  aiTaskSetup,
  deferredToSetup,
} from "../src/app/editor/ndv/kinds/ai-task-setup";
import {
  copySteps,
  pastedAgentNotice,
  pasteToast,
  planPaste,
  readClipboard,
  type ClipboardContent,
  type PastePlan,
} from "../src/app/editor/state/clipboard";
import { contractOf } from "../src/app/editor/state/pins-stale";
import { availableAiResults } from "../src/app/integrations/ai-shared-context";
import { freshWorkflow, type Step, type Workflow } from "../src/app/model";

const settings = {
  provider: "openai-chat",
  model: "qwen3:4b",
  options: { max_tokens: 1024 },
};
/** An agent with a model on slot ai and one tool on slot records. */
function source(): Workflow {
  const workflow = freshWorkflow();
  const agent = newAgentStep("assistant", workflow);
  agent["tools"] = [
    {
      name: "look_up",
      description: "Reads a record.",
      action: "records.get@1.0.0",
      connection: "records",
    },
    { name: "ask", description: "Asks.", human: {} },
  ];
  workflow.spec.steps.push(agent);
  workflow.spec["llmProfiles"] = { assistant: settings };
  workflow.spec["connections"] = {
    ai: { connector: "weave-agentic-provider@1.0.0", required: true },
    records: { connector: "weave-http@2.0.0", required: true },
  };
  return workflow;
}
function copied(pins: Record<string, unknown> = {}): ClipboardContent {
  const reading = readClipboard(
    copySteps(source(), ["assistant"], pins as never).yaml,
  );
  if (!reading.ok) throw new Error(reading.reason);
  return reading.content;
}
function paste(target: Workflow, content = copied()): PastePlan {
  const planned = planPaste(
    target,
    content,
    { owner: "root", index: 0 },
    new Set(),
  );
  if ("reason" in planned) throw new Error(planned.reason);
  return planned;
}
const toolSlots = (plan: PastePlan) =>
  (plan.steps[0]["tools"] as Record<string, unknown>[]).map(
    (tool) => tool["connection"] ?? null,
  );

describe("copying and pasting an agent", () => {
  it("is read from the clipboard as the canvas reads it, now that its kind is registered", () => {
    const reading = readClipboard(copySteps(source(), ["assistant"], {}).yaml);
    expect(
      reading.ok && reading.content.steps.map((step) => step.kind),
    ).toEqual(["agent"]);
  });
  it("carries its settings and every tool's slot", () => {
    const content = copied();
    expect(content.llmProfiles).toEqual({ assistant: settings });
    expect(Object.keys(content.connections).sort()).toEqual(["ai", "records"]);
  });
  it("pastes a slot under its name into a draft without it", () => {
    const planned = paste(freshWorkflow());
    expect(planned.addConnections).toEqual({
      ai: { connector: "weave-agentic-provider@1.0.0", required: true },
      records: { connector: "weave-http@2.0.0", required: true },
    });
    expect(planned.renamedSlots).toEqual({});
    expect(toolSlots(planned)).toEqual(["records", null]);
  });
  it("uses the draft's required slot of that name when it has the same connector", () => {
    const target = freshWorkflow();
    target.spec["connections"] = {
      records: { connector: "weave-http@2.0.0", required: true, note: "x" },
    };
    const planned = paste(target);
    expect(planned.renamedSlots).toEqual({});
    expect(Object.keys(planned.addConnections)).toEqual(["ai"]);
    expect(toolSlots(planned)).toEqual(["records", null]);
  });
  it("gives a tool that needs a required slot a new one when the draft's slot of that name is optional", () => {
    const target = freshWorkflow();
    target.spec["connections"] = {
      records: { connector: "weave-http@2.0.0", required: false },
    };
    const planned = paste(target);
    expect(planned.renamedSlots).toEqual({ records: "records-2" });
    expect(planned.addConnections["records-2"]).toEqual({
      connector: "weave-http@2.0.0",
      required: true,
    });
    expect(toolSlots(planned)).toEqual(["records-2", null]);
  });
  it("reuses the draft's optional slot of that name for a tool whose slot is optional too", () => {
    const optional = source();
    optional.spec["connections"] = {
      ...(optional.spec["connections"] as object),
      records: { connector: "weave-http@2.0.0", required: false },
    };
    const reading = readClipboard(
      copySteps(optional, ["assistant"]).yaml,
      new Set(["agent"]),
    );
    if (!reading.ok) throw new Error(reading.reason);
    const target = freshWorkflow();
    target.spec["connections"] = {
      records: { connector: "weave-http@2.0.0", required: false },
    };
    const planned = paste(target, reading.content);
    expect(planned.renamedSlots).toEqual({});
    expect(Object.keys(planned.addConnections)).toEqual(["ai"]);
    expect(toolSlots(planned)).toEqual(["records", null]);
  });
  it("names the agents of each renamed slot, and opens the first agent named", () => {
    const workflow = source();
    const triage = structuredClone(workflow.spec.steps[0]);
    triage.id = "triage";
    triage["tools"] = [
      {
        name: "find",
        description: "Finds a customer.",
        action: "crm.find@1.0.0",
        connection: "crm",
      },
    ];
    workflow.spec.steps.push(triage);
    workflow.spec["connections"] = {
      ...(workflow.spec["connections"] as object),
      crm: { connector: "weave-http@2.0.0", required: true },
    };
    const reading = readClipboard(
      copySteps(workflow, ["assistant", "triage"]).yaml,
      new Set(["agent"]),
    );
    if (!reading.ok) throw new Error(reading.reason);
    const target = freshWorkflow();
    target.spec["connections"] = {
      records: { connector: "weave-postgresql@1.0.0", required: true },
      crm: { connector: "weave-postgresql@1.0.0", required: true },
    };
    const notice = pastedAgentNotice(paste(target, reading.content));
    expect(notice.notes).toEqual([
      "The pasted assistant uses a new slot, records-2, because records here is another kind of connection. Choose its connection.",
      "The pasted triage uses a new slot, crm-2, because crm here is another kind of connection. Choose its connection.",
    ]);
    expect(notice.open).toEqual({ step: "assistant", tool: 0 });
  });
  it("gives a slot a new name when the draft's slot of that name is another connector, and the tool points at it", () => {
    const target = freshWorkflow();
    target.spec["connections"] = {
      records: { connector: "weave-postgresql@1.0.0", required: true },
    };
    const planned = paste(target);
    expect(planned.renamedSlots).toEqual({ records: "records-2" });
    expect(planned.addConnections["records-2"]).toEqual({
      connector: "weave-http@2.0.0",
      required: true,
    });
    expect(toolSlots(planned)).toEqual(["records-2", null]);
    expect(pastedAgentNotice(planned)).toEqual({
      notes: [
        "The pasted assistant uses a new slot, records-2, because records here is another kind of connection. Choose its connection.",
      ],
      open: { step: "assistant", tool: 0 },
    });
  });
  it("names every pasted agent on a renamed slot, and opens the first at its first tool on it", () => {
    // Each agent but assistant asks a person first, then looks up on records.
    const several = (ids: string[]) => {
      const workflow = source();
      const [assistant] = workflow.spec.steps;
      workflow.spec.steps = ids.map((id) => {
        const agent = structuredClone(assistant);
        agent.id = id;
        if (id !== "assistant")
          agent["tools"] = [
            { name: "ask", description: "Asks.", human: {} },
            (assistant["tools"] as object[])[0],
          ];
        return agent;
      });
      const reading = readClipboard(
        copySteps(workflow, ids).yaml,
        new Set(["agent"]),
      );
      if (!reading.ok) throw new Error(reading.reason);
      const target = freshWorkflow();
      target.spec["connections"] = {
        records: { connector: "weave-postgresql@1.0.0", required: true },
      };
      return pastedAgentNotice(paste(target, reading.content));
    };
    expect(several(["assistant", "triage"]).notes).toEqual([
      "The pasted assistant and triage use a new slot, records-2, because records here is another kind of connection. Choose its connection.",
    ]);
    const three = several(["triage", "assistant", "intake"]);
    expect(three.notes).toEqual([
      "The pasted triage, assistant and intake use a new slot, records-2, because records here is another kind of connection. Choose its connection.",
    ]);
    expect(three.open).toEqual({ step: "triage", tool: 1 });
    expect(several(["assistant", "intake"]).open).toEqual({
      step: "assistant",
      tool: 0,
    });
  });
  it("opens the agent on its model when only the model's slot took a new name", () => {
    const target = freshWorkflow();
    target.spec["connections"] = {
      ai: { connector: "weave-http@2.0.0", required: true },
    };
    const notice = pastedAgentNotice(paste(target));
    expect(notice.notes).toEqual([
      "The pasted assistant uses a new slot, ai-2, because ai here is another kind of connection. Choose its connection.",
    ]);
    expect(notice.open).toEqual({ step: "assistant", tool: null });
  });
  it("puts the notice in the paste's toast, whose one action opens the agent", () => {
    const target = freshWorkflow();
    target.spec["connections"] = {
      records: { connector: "weave-postgresql@1.0.0", required: true },
    };
    target.spec.steps.push(newAgentStep("assistant", target));
    expect(
      pasteToast(
        planPaste(
          target,
          copied(),
          { owner: "root", index: 1 },
          new Set(["assistant"]),
        ) as PastePlan,
      ),
    ).toEqual({
      text: "Pasted assistant-1. 1 step got a new ID, because theirs were taken. The pasted assistant-1 uses a new slot, records-2, because records here is another kind of connection. Choose its connection.",
      action: { label: "Open assistant-1", step: "assistant-1", tool: 0 },
    });
    expect(pasteToast(paste(freshWorkflow()))).toEqual({
      text: "Pasted assistant.",
      action: null,
    });
  });
  it("says nothing when no agent's slot took a new name", () => {
    expect(pastedAgentNotice(paste(freshWorkflow()))).toEqual({
      notes: [],
      open: null,
    });
  });
  it("names the new slot of an agent pasted inside a loop", () => {
    const looped = source();
    looped.spec.steps = [
      {
        id: "loop",
        kind: "forEach",
        items: { literal: [] },
        body: { steps: looped.spec.steps, output: { literal: {} } },
      } as unknown as Step,
    ];
    const reading = readClipboard(
      copySteps(looped, ["loop"]).yaml,
      new Set(["agent", "forEach"]),
    );
    if (!reading.ok) throw new Error(reading.reason);
    const target = freshWorkflow();
    target.spec["connections"] = {
      records: { connector: "weave-postgresql@1.0.0", required: true },
    };
    const planned = paste(target, reading.content);
    expect(planned.renamedSlots).toEqual({ records: "records-2" });
    expect(pastedAgentNotice(planned).notes).toEqual([
      "The pasted assistant uses a new slot, records-2, because records here is another kind of connection. Choose its connection.",
    ]);
  });
  it("renames its settings when the draft's settings of that name differ", () => {
    const target = freshWorkflow();
    target.spec["llmProfiles"] = { assistant: { ...settings, model: "other" } };
    const planned = paste(target);
    expect(planned.renamedProfiles).toEqual({ assistant: "assistant-2" });
    expect(planned.steps[0]["profile"]).toBe("assistant-2");
  });
  it("carries the pins of its calls", () => {
    const pin = { value: { id: "r1" }, source: "manual" };
    expect(copied({ "assistant#1.1": pin }).pins).toEqual({
      "assistant#1.1": pin,
    });
  });
});

describe("AI agents where AI tasks were special", () => {
  const agent = (): Step => newAgentStep("assistant");
  it("asks for a model on the canvas until the agent's settings exist", () => {
    const workflow = freshWorkflow();
    workflow.spec.steps.push(agent());
    expect(aiTaskSetup(workflow, workflow.spec.steps[0])).toBe(
      "Choose a model",
    );
    expect(deferredToSetup(workflow, "assistant")).toBe(true);
    workflow.spec["llmProfiles"] = { assistant: settings };
    expect(deferredToSetup(workflow, "assistant")).toBe(false);
  });
  it("marks the agent's pin stale when its settings change", () => {
    const sources = (model: string) => ({
      owned: () => null,
      profiles: { assistant: { ...settings, model } },
    });
    expect(contractOf(agent(), sources("a") as never)).not.toBe(
      contractOf(agent(), sources("b") as never),
    );
  });
  it("takes test output in the run log, as a model call does", () => {
    expect(takesTestOutput({ kind: "agent", needsData: false } as never)).toBe(
      true,
    );
  });
  it("offers an agent's result to an AI step's shared results", () => {
    const ref = {
      stepId: "assistant",
      stepKind: "agent",
      optional: false,
      path: ["result"],
    };
    expect(availableAiResults([ref] as never)).toEqual([ref]);
  });
});

describe("an agent's connection slots", () => {
  const agent = () => source().spec.steps[0];
  it("counts the model's slot and each tool's", () => {
    expect(usesSlot(agent(), "ai")).toBe(true);
    expect(usesSlot(agent(), "records")).toBe(true);
    expect(usesSlot(agent(), "crm")).toBe(false);
  });
  it("follows a renamed slot, and loses a removed one", () => {
    const renamed = renameSlotIn(agent(), "records", "records-main");
    expect(
      (renamed["tools"] as Record<string, unknown>[])[0]["connection"],
    ).toBe("records-main");
    const removed = renameSlotIn(agent(), "records", null);
    expect(
      "connection" in (removed["tools"] as Record<string, unknown>[])[0],
    ).toBe(false);
    expect(renameSlotIn(agent(), "ai", null)["connection"]).toBeUndefined();
  });
  const then =
    " Removing it clears those assignments. Steps that require a connection will need another slot.";
  it("counts the steps when no agent uses a slot being removed", () => {
    expect(slotRemovalMessage("records", 1, [])).toBe(
      `records is used by 1 step.${then}`,
    );
    expect(slotRemovalMessage("records", 2, [])).toBe(
      `records is used by 2 steps.${then}`,
    );
  });
  it("names the agents, and counts no step, when only agents use it", () => {
    expect(slotRemovalMessage("records", 1, ["assistant"])).toBe(
      `records is used by the AI agent assistant.${then}`,
    );
    expect(slotRemovalMessage("records", 2, ["assistant", "triage"])).toBe(
      `records is used by the AI agents assistant and triage.${then}`,
    );
    expect(
      slotRemovalMessage("records", 3, ["assistant", "triage", "intake"]),
    ).toBe(
      `records is used by the AI agents assistant, triage and intake.${then}`,
    );
  });
  it("counts the steps, including the agents named once, when other steps use it too", () => {
    expect(slotRemovalMessage("records", 3, ["assistant"])).toBe(
      `records is used by 3 steps, including the AI agent assistant.${then}`,
    );
    expect(slotRemovalMessage("records", 4, ["assistant", "triage"])).toBe(
      `records is used by 4 steps, including the AI agents assistant and triage.${then}`,
    );
  });
  it("names two agents and counts the rest when more than three use it", () => {
    const four = ["assistant", "triage", "intake", "billing"];
    expect(slotRemovalMessage("records", 6, four)).toBe(
      `records is used by 6 steps, including the AI agents assistant, triage and 2 more.${then}`,
    );
    expect(slotRemovalMessage("records", 4, four)).toBe(
      `records is used by the AI agents assistant, triage and 2 more.${then}`,
    );
  });
});
