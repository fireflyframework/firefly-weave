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
// An AI agent in the editor: each agent of the definition set opens and
// saves unchanged, and each choice in its step details is one undo step,
// through the form session that step details uses.
import "@angular/compiler";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { stringify } from "yaml";
import { loadKindRegistrations } from "../src/app/editor/ndv/kinds";
import { FixedChoices } from "../src/app/editor/agents/fixed-choice";
import { FormSession } from "../src/app/editor/ndv/params/form-session";
import type { ParamSpec } from "../src/app/editor/ndv/registry";
import { ndvRegistry } from "../src/app/editor/ndv/registry";
import { StepDetailsController } from "../src/app/editor/ndv/step-details-controller";
import type { StepDetailsHost } from "../src/app/editor/ndv/step-details-host";
import { openRequest } from "../src/app/editor/ndv/step-details-service";
import { StructuredCanvasAdapter, type Workflow } from "../src/app/model";
import { AGENT_DEFINITIONS, workflowWith } from "./agent-definitions";

vi.hoisted(() =>
  vi.stubGlobal("document", {
    addEventListener: vi.fn(),
    documentElement: { style: {} },
  }),
);
beforeAll(() => loadKindRegistrations());
afterAll(() => vi.unstubAllGlobals());

const READ_ONLY_ACTION = {
  kind: "Action",
  spec: {
    sideEffect: "read_only",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
        note: { type: "string", default: "none" },
        // A form never writes a secret, so it shows no field for it.
        token: { type: "string", "x-secret": true },
      },
    },
    connection: { connector: "weave-http@2.0.0", required: true },
  },
};

function open(workflow: Workflow, target: string) {
  const model = new StructuredCanvasAdapter();
  model.replace(workflow);
  const notes: string[] = [];
  const host = {
    model,
    error: "",
    perform(edit: () => void) {
      try {
        edit();
      } catch (error) {
        host.error = (error as Error).message;
      }
    },
    notify: (text: string) => notes.push(text),
    undo: () => model.undo(),
    catalogContracts: new Map([["records.get@1.0.0", READ_ONLY_ACTION]]),
    decisionContracts: new Map(),
    actionVersions: [{ uses: "records.get@1.0.0", document: READ_ONLY_ACTION }],
    label: (kind: string) => kind,
    editingLocked: false,
    profile: null,
    api: {} as never,
    diagnostics: null,
    diagnosticsDefinition: null,
    inferSchema: null,
    cacheDecisionContract: () => undefined,
    can: () => true,
    refreshView: () => undefined,
  } as unknown as StepDetailsHost;
  const controller = new StepDetailsController(host);
  const form = new FormSession(host, controller, openRequest(target), {
    confirm: async () => true,
    announce: () => undefined,
  });
  /** Every field of the form, children included, as step details places them. */
  const spec = (id: string): ParamSpec => {
    const placed = form.placedSpecs().find((p) => p.spec.id === id);
    if (!placed) throw new Error(`no field ${id}`);
    return placed.spec;
  };
  const step = () =>
    model.definition.spec.steps.find((s) => s.id === target) as Record<
      string,
      unknown
    >;
  return { model, form, notes, spec, step };
}

describe("an AI agent in the editor", () => {
  it("is registered with its kind, its slots and its tool list", () => {
    expect(ndvRegistry.kind("agent")?.label).toBe("AI agent");
    expect(ndvRegistry.subNodes("agent").map((slot) => slot.id)).toEqual([
      "model",
      "memory",
      "tools",
      "output",
    ]);
    expect(ndvRegistry.parameters("agent", "tools")).toBeDefined();
  });
  it("opens and saves each agent of the definition set unchanged", () => {
    for (const [name, step] of Object.entries(AGENT_DEFINITIONS)) {
      const workflow = workflowWith(step);
      const model = new StructuredCanvasAdapter();
      // Opened from its source, as a stored draft or a file opens.
      model.setSource(stringify(workflow), "yaml");
      expect(model.error, name).toBe("");
      expect(model.readonly, name).toBe(false);
      expect(stringify(model.definition), name).toBe(stringify(workflow));
    }
  });
  it("makes each choice one undo step: memory, its key, a tool's name, review and fixed field", () => {
    const tool = {
      name: "look_up",
      description: "Reads a record.",
      action: "records.get@1.0.0",
      connection: "records",
    };
    const base = workflowWith({
      ...AGENT_DEFINITIONS[Object.keys(AGENT_DEFINITIONS)[0]],
      tools: [tool],
    });
    const id = String(base.spec.steps[0].id);
    const f = open(base, id);
    const choices: [string, () => boolean][] = [
      [
        "memory.scope",
        () =>
          f.form.write(f.spec("memory.scope"), {
            mode: "fixed",
            value: "conversation",
          }),
      ],
      [
        "memory.key",
        () =>
          f.form.write(f.spec("memory.key"), {
            mode: "mapped",
            expression: { ref: "/input/message" },
          }),
      ],
      [
        "tools.0.name",
        () =>
          f.form.write(f.spec("tools.0.name"), {
            mode: "fixed",
            value: "find_record",
          }),
      ],
      [
        "tools.0.approval",
        () =>
          f.form.write(f.spec("tools.0.approval"), {
            mode: "fixed",
            value: true,
          }),
      ],
      [
        "tools.0.fixed.note",
        () =>
          f.form.write(f.spec("tools.0.fixed.note"), {
            mode: "fixed",
            value: "Asked by the assistant",
          }),
      ],
    ];
    for (const [field, choose] of choices) {
      const before = stringify(f.model.definition);
      expect(choose(), `${field}: ${f.notes.join(" | ")}`).toBe(true);
      expect(stringify(f.model.definition), field).not.toBe(before);
      f.model.undo();
      expect(stringify(f.model.definition), field).toBe(before);
      // Done again, it stays for the next choice.
      expect(choose(), field).toBe(true);
    }
    expect(f.step()["memory"]).toEqual({
      scope: "conversation",
      key: { ref: "/input/message" },
      window: 24,
      contextTokens: 8192,
    });
    expect((f.step()["tools"] as object[])[0]).toMatchObject({
      name: "find_record",
      approval: "required",
      fixed: { object: { note: { literal: "Asked by the assistant" } } },
    });
    // Letting the model decide it again leaves no fixed fields behind.
    f.form.clear(f.spec("tools.0.fixed.note"));
    expect((f.step()["tools"] as object[])[0]).not.toHaveProperty("fixed");
  });
  it("refuses a tool name the platform refuses, and says why", () => {
    const base = workflowWith({
      ...AGENT_DEFINITIONS[Object.keys(AGENT_DEFINITIONS)[0]],
      tools: [
        {
          name: "look_up",
          description: "Reads a record.",
          action: "records.get@1.0.0",
          connection: "records",
        },
      ],
    });
    const f = open(base, String(base.spec.steps[0].id));
    const before = stringify(f.model.definition);
    expect(
      f.form.write(f.spec("tools.0.name"), {
        mode: "fixed",
        value: "final_result",
      }),
    ).toBe(false);
    expect(f.notes).toEqual([
      "final_result is the agent's own answer. Choose another name.",
    ]);
    expect(stringify(f.model.definition)).toBe(before);
  });
  it("warns under the key when it reads the run's input", () => {
    const base = workflowWith({
      ...AGENT_DEFINITIONS[Object.keys(AGENT_DEFINITIONS)[0]],
      memory: {
        scope: "conversation",
        key: { ref: "/input/sender" },
        window: 24,
        contextTokens: 8192,
      },
    });
    const f = open(base, String(base.spec.steps[0].id));
    expect(f.form.line(f.spec("memory.key"), null)).toEqual({
      kind: "warning",
      text: "Whoever sends this field chooses whose conversation the agent reads and adds to. Use it only when the trigger verifies the sender, such as a signed webhook, and that sender checked this value.",
    });
  });
  it("says under an unchecked review box why the tool must be reviewed", () => {
    const base = workflowWith({
      ...AGENT_DEFINITIONS[Object.keys(AGENT_DEFINITIONS)[0]],
      tools: [
        {
          name: "update",
          description: "Updates a record.",
          action: "records.update@9.0.0",
          approval: "auto",
        },
      ],
    });
    const f = open(base, String(base.spec.steps[0].id));
    // Not connected, Studio couldn't read records.update@9.0.0: it fails
    // closed, never the words of an action that declares no effect.
    expect(f.form.line(f.spec("tools.0.approval"), null)).toEqual({
      kind: "error",
      text: "Studio couldn't read this action, but this tool is set to run without a review.",
    });
  });
  it("says the conversation key's note under the key", () => {
    const base = workflowWith({
      ...AGENT_DEFINITIONS[Object.keys(AGENT_DEFINITIONS)[0]],
      memory: { scope: "conversation", window: 24, contextTokens: 8192 },
    });
    const f = open(base, String(base.spec.steps[0].id));
    expect(f.form.line(f.spec("memory.key"), null)).toEqual({
      kind: "error",
      text: "Choose what identifies the conversation, such as a sender's ID.",
    });
  });
});

describe("a tool's fixed field", () => {
  const openTool = (fixed?: Record<string, unknown>) => {
    const base = workflowWith({
      ...AGENT_DEFINITIONS[Object.keys(AGENT_DEFINITIONS)[0]],
      tools: [
        {
          name: "look_up",
          description: "Reads a record.",
          action: "records.get@1.0.0",
          connection: "records",
          ...(fixed ? { fixed } : {}),
        },
      ],
    });
    const f = open(base, String(base.spec.steps[0].id));
    return { ...f, choices: new FixedChoices(f.form) };
  };
  const toolOf = (f: ReturnType<typeof openTool>) =>
    (f.step()["tools"] as Record<string, unknown>[])[0];

  it("is named as the model knows it, with its type, and has no default or Fixed | Mapped switch", () => {
    const f = openTool();
    expect(f.spec("tools.0.fixed.id")).toMatchObject({
      label: "id",
      typeTag: "Text · Required",
      required: false,
      noModeSwitch: true,
    });
    expect(f.spec("tools.0.fixed.note").typeTag).toBe("Text");
    // The action's default is the model's to use: an empty field shows none.
    expect("default" in f.spec("tools.0.fixed.note")).toBe(false);
  });
  it("is the model's while empty, and Fixed alone leaves the workflow as it is", () => {
    const f = openTool();
    const id = f.spec("tools.0.fixed.id");
    expect(f.choices.choice(id)).toBe("model");
    const before = stringify(f.model.definition);
    expect(f.choices.choose(id, "fixed")).toBe(true);
    expect(f.choices.choice(id)).toBe("fixed");
    expect(stringify(f.model.definition)).toBe(before);
    // Another field stays the model's.
    expect(f.choices.choice(f.spec("tools.0.fixed.note"))).toBe("model");
    // A value typed in its box is the fixed value.
    expect(f.form.write(id, { mode: "fixed", value: "r-1" })).toBe(true);
    expect(toolOf(f)["fixed"]).toEqual({
      object: { id: { literal: "r-1" } },
    });
  });
  it("shows Fixed for a value the workflow holds, literal or mapped", () => {
    const f = openTool({
      object: {
        id: { literal: "r-1" },
        note: { ref: "/input/message" },
      },
    });
    expect(f.choices.choice(f.spec("tools.0.fixed.id"))).toBe("fixed");
    expect(f.choices.choice(f.spec("tools.0.fixed.note"))).toBe("fixed");
  });
  it("The model decides clears the value as one undo step and leaves the tool as it was before", () => {
    const f = openTool();
    const original = stringify(f.model.definition);
    const id = f.spec("tools.0.fixed.id");
    f.choices.choose(id, "fixed");
    f.form.write(id, { mode: "fixed", value: "r-1" });
    const withValue = stringify(f.model.definition);
    expect(f.choices.choose(id, "model")).toBe(true);
    expect(f.choices.choice(id)).toBe("model");
    expect(toolOf(f)).not.toHaveProperty("fixed");
    expect(stringify(f.model.definition)).toBe(original);
    // One undo brings the value back, and Fixed with it.
    f.model.undo();
    expect(stringify(f.model.definition)).toBe(withValue);
    expect(f.choices.choice(id)).toBe("fixed");
  });
  it("The model decides on an empty Fixed box changes nothing in the workflow", () => {
    const f = openTool({ object: { note: { literal: "kept" } } });
    const before = stringify(f.model.definition);
    const id = f.spec("tools.0.fixed.id");
    f.choices.choose(id, "fixed");
    expect(f.choices.choose(id, "model")).toBe(true);
    expect(f.choices.choice(id)).toBe("model");
    expect(stringify(f.model.definition)).toBe(before);
  });
  /** The compiler's findings at these pointers of the agent's step. */
  const findings = (
    f: ReturnType<typeof openTool>,
    ...at: { code: string; path: string }[]
  ) => {
    const host = f.form.host as unknown as Record<string, unknown>;
    host["diagnosticsDefinition"] = f.model.definition;
    host["diagnostics"] = {
      diagnostics: at.map(({ code, path }) => ({
        code,
        severity: "error",
        path: `/spec/steps/0${path}`,
        message: "A fixed value must name one of the tool's input fields.",
      })),
    };
  };
  const DOESNT_FIT =
    "This fixed value doesn't fit the tool: its field is gone, or the value has another type.";

  it("shows the compiler's finding on a fixed value under that field, and lists it there", () => {
    const f = openTool({ object: { id: { literal: 7 } } });
    findings(f, {
      code: "WV-COMP-AGENT_TOOL_FIXED",
      path: "/tools/0/fixed/object/id",
    });
    const id = f.spec("tools.0.fixed.id");
    expect(f.form.line(id, null)).toMatchObject({
      kind: "error",
      text: DOESNT_FIT,
    });
    // The step's issues name the field, so Go to opens the tool on it.
    const issue = f.form.issues().find((item) => item.message === DOESNT_FIT);
    expect(issue?.field?.spec).toMatchObject({ id: id.id, path: id.path });
    expect(f.form.line(f.spec("tools.0.fixed.note"), null).text).not.toBe(
      DOESNT_FIT,
    );
  });
  it("shows a fixed value for a field the action no longer has as its own row, and says why", () => {
    const f = openTool({
      object: {
        id: { literal: "r-1" },
        legacy_id: { literal: "L-1" },
        token: { literal: "t" },
      },
    });
    const gone = f.spec("tools.0.fixed.legacy_id");
    // A field the form doesn't show (a secret) is still the action's: no row.
    expect(() => f.spec("tools.0.fixed.token")).toThrow();
    // Named as the model knew it, Fixed, with the value it holds.
    expect(gone).toMatchObject({ label: "legacy_id", noModeSwitch: true });
    expect(f.choices.choice(gone)).toBe("fixed");
    expect(f.form.read(gone)).toMatchObject({ mode: "fixed", value: "L-1" });
    expect(f.form.line(gone, null)).toEqual({
      kind: "error",
      text: DOESNT_FIT,
    });
    // A field the action has says nothing of the kind.
    expect(f.form.line(f.spec("tools.0.fixed.id"), null).text).not.toBe(
      DOESNT_FIT,
    );
    // The compiler's finding on it is that row's, once, in the same words.
    findings(f, {
      code: "WV-COMP-AGENT_TOOL_FIXED",
      path: "/tools/0/fixed/object/legacy_id",
    });
    const listed = f.form
      .issues()
      .filter((item) => item.message === DOESNT_FIT);
    expect(listed.map((item) => item.field?.spec.id)).toEqual([
      "tools.0.fixed.legacy_id",
    ]);
  });
  it("The model decides on a field the action no longer has drops it from the fixed values, as one undo step", () => {
    const f = openTool({
      object: { id: { literal: "r-1" }, legacy_id: { literal: "L-1" } },
    });
    const before = stringify(f.model.definition);
    expect(f.choices.choose(f.spec("tools.0.fixed.legacy_id"), "model")).toBe(
      true,
    );
    expect(toolOf(f)["fixed"]).toEqual({
      object: { id: { literal: "r-1" } },
    });
    // Its row goes with it.
    expect(() => f.spec("tools.0.fixed.legacy_id")).toThrow();
    f.model.undo();
    expect(stringify(f.model.definition)).toBe(before);
    expect(f.choices.choice(f.spec("tools.0.fixed.legacy_id"))).toBe("fixed");
  });
  it("drops the tool's fixed values when the one left was for a field the action no longer has", () => {
    const f = openTool({ object: { legacy_id: { literal: "L-1" } } });
    f.choices.choose(f.spec("tools.0.fixed.legacy_id"), "model");
    expect(toolOf(f)).not.toHaveProperty("fixed");
  });
  it("keeps an empty Fixed choice with its own tool when an earlier tool is removed", () => {
    const tool = (name: string) => ({
      name,
      description: "Reads a record.",
      action: "records.get@1.0.0",
      connection: "records",
    });
    const base = workflowWith({
      ...AGENT_DEFINITIONS[Object.keys(AGENT_DEFINITIONS)[0]],
      tools: [tool("look_up"), tool("look_up_again")],
    });
    const f = open(base, String(base.spec.steps[0].id));
    const choices = new FixedChoices(f.form);
    expect(choices.choose(f.spec("tools.0.fixed.id"), "fixed")).toBe(true);
    // look_up goes: look_up_again takes its place, and its field is the model's.
    f.form.commit(
      [{ scope: "step", path: ["tools"], value: [tool("look_up_again")] }],
      "tools:remove:0",
    );
    expect(choices.choice(f.spec("tools.0.fixed.id"))).toBe("model");
    // Undo brings look_up back, with the choice it had.
    f.model.undo();
    expect(choices.choice(f.spec("tools.0.fixed.id"))).toBe("fixed");
    expect(choices.choice(f.spec("tools.1.fixed.id"))).toBe("model");
  });
  it("changes nothing while the step can't be edited", () => {
    const f = openTool({ object: { id: { literal: "r-1" } } });
    (f.form.host as { editingLocked: boolean }).editingLocked = true;
    const before = stringify(f.model.definition);
    const id = f.spec("tools.0.fixed.id");
    expect(f.choices.choose(id, "model")).toBe(false);
    expect(f.choices.choice(id)).toBe("fixed");
    expect(f.choices.choose(f.spec("tools.0.fixed.note"), "fixed")).toBe(false);
    expect(f.choices.choice(f.spec("tools.0.fixed.note"))).toBe("model");
    expect(stringify(f.model.definition)).toBe(before);
  });
});
