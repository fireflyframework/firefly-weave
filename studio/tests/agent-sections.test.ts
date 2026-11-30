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
// An AI agent's Tools, Memory and Reviewers sections of Parameters: which
// fields each tool's details show, what each says, and what each choice
// writes as one undo step.
import { execFileSync } from "node:child_process";
import { delimiter, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { newAgentStep } from "../src/app/editor/agents/agent-model";
import {
  toolReader,
  toolRow,
  type ToolRead,
} from "../src/app/editor/agents/agent-tools";
import { readView, toolList } from "../src/app/editor/agents/tool-list";
import { agentKind } from "../src/app/editor/ndv/kinds/agent";
import { agentForm } from "../src/app/editor/ndv/kinds/forms/agent-forms";
import { stepSubject } from "../src/app/editor/ndv/params/form-env";
import { fieldRules } from "../src/app/editor/ndv/params/field-rules";
import {
  ABSENT,
  FormWriteError,
  applyChange,
  readParam,
  type FormChange,
} from "../src/app/editor/ndv/params/value-io";
import { python, pythonAvailable, repository } from "./python-path";
import type {
  Json,
  KindContext,
  ParamSpec,
} from "../src/app/editor/ndv/registry";
import { freshWorkflow, type Step, type Workflow } from "../src/app/model";

const action = (sideEffect: string, extra: Record<string, unknown> = {}) => ({
  kind: "Action",
  spec: {
    sideEffect,
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" }, note: { type: "string" } },
    },
    connection: { connector: "records", required: true },
    ...extra,
  },
});
const DOCS: Record<string, Json> = {
  "records.get@1.0.0": action("read_only"),
  "records.move@1.0.0": {
    kind: "Action",
    spec: {
      sideEffect: "read_only",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string" },
          address: {
            type: "object",
            properties: { city: { type: "string" } },
          },
        },
      },
      connection: { connector: "records", required: true },
    },
  },
  "records.update@2.0.0": action("non_idempotent"),
};

function agent(
  tools: Record<string, unknown>[],
  extra: Record<string, unknown> = {},
  features = ["ai.agent", "ai.memory"],
) {
  const workflow: Workflow = freshWorkflow();
  const step = { ...newAgentStep("assistant", workflow), tools, ...extra };
  workflow.spec.steps.push(step);
  const ctx: KindContext = {
    workflow,
    features,
    actionContract: (uses) => DOCS[uses] ?? null,
    tableContract: () => null,
    workflowContract: () => null,
  };
  return { workflow, step: step as Step, ctx };
}
const all = (specs: ParamSpec[], step: Step, ctx: KindContext): ParamSpec[] =>
  specs.flatMap((spec) => [
    spec,
    ...all(spec.children?.(step, ctx) ?? [], step, ctx),
  ]);
const field = (step: Step, ctx: KindContext, id: string): ParamSpec => {
  const form = agentForm(step, ctx);
  const found = all([...form.fields, ...(form.options ?? [])], step, ctx).find(
    (spec) => spec.id === id,
  );
  if (!found) throw new Error(`no field ${id}`);
  return found;
};
const ids = (step: Step, ctx: KindContext, prefix: string) => {
  const form = agentForm(step, ctx);
  return all([...form.fields, ...(form.options ?? [])], step, ctx)
    .filter((spec) => spec.id.startsWith(prefix))
    .map((spec) => spec.id);
};
const fixed = (value: Json) => ({ mode: "fixed" as const, value });
const valueOf = (changes: FormChange[]) =>
  changes.length === 1 ? changes[0] : changes;

const READ = {
  name: "look_up",
  description: "Reads a record.",
  action: "records.get@1.0.0",
  connection: "records",
};
const CHANGE = {
  name: "update",
  description: "Updates a record.",
  action: "records.update@2.0.0",
  connection: "records",
};
const FLOW = {
  name: "notify",
  description: "Tells the team.",
  workflow: "notify-team@1.2.0",
};
const PERSON = {
  name: "ask_lead",
  description: "Asks a lead.",
  human: {
    questionSchema: { type: "object", properties: {} },
    formSchema: { type: "object", properties: {} },
  },
};

describe("an agent's Parameters, in the order of work", () => {
  it("shows Model, Instructions, Prompt, Tools, Memory and Output", () => {
    const { step, ctx } = agent([]);
    expect(agentForm(step, ctx).fields.map((spec) => spec.id)).toEqual([
      "model",
      "instructions",
      "prompt",
      "tools",
      "memory",
      "output",
    ]);
    expect(field(step, ctx, "tools")).toMatchObject({
      type: "custom",
      component: "tools",
      path: ["tools"],
    });
  });
});

/** The compiler's schema findings for a workflow, with no actions in its catalog. */
function schemaFindings(workflow: Workflow): { code: string; path: string }[] {
  const script = `
import json, sys
from firefly_weave.compiler.api import compile_source
from firefly_weave.compiler.catalog import CatalogSnapshot
result = compile_source(json.load(sys.stdin), format="object", catalog=CatalogSnapshot.empty())
print(json.dumps([{"code": d.code, "path": d.path} for d in result.diagnostics]))
`;
  const found = JSON.parse(
    execFileSync(python, ["-c", script], {
      cwd: repository,
      encoding: "utf8",
      timeout: 180_000,
      input: JSON.stringify(workflow),
      env: {
        ...process.env,
        PYTHONPATH: [resolve(repository, "src"), process.env["PYTHONPATH"]]
          .filter(Boolean)
          .join(delimiter),
      },
    }),
  ) as { code: string; path: string }[];
  return found.filter(({ code }) => code.startsWith("WV-SCHEMA"));
}

describe.skipIf(!pythonAvailable())("a nested fixed field", () => {
  it("is written inside its top-level field's object, so the compiler accepts the step", () => {
    const tool = {
      name: "move",
      description: "Moves a record.",
      action: "records.move@1.0.0",
      connection: "records",
    };
    const { workflow, step, ctx } = agent([tool]);
    // The subject step details write through: the agent's expression roots.
    let subject = stepSubject(agentKind, step, ctx, null) as any;
    const write = (id: string, value: string) => {
      for (const change of field(subject.step, ctx, id).write!(
        subject.step,
        fixed(value),
        ctx,
      ))
        subject = applyChange(subject, change);
    };
    write("tools.0.fixed.id", "r-1");
    write("tools.0.fixed.address.city", "Oslo");
    expect(subject.step.tools[0].fixed).toEqual({
      object: {
        id: { literal: "r-1" },
        address: { object: { city: { literal: "Oslo" } } },
      },
    });
    // The field reads back what was written.
    expect(
      readParam(
        subject,
        field(subject.step, ctx, "tools.0.fixed.address.city"),
      ),
    ).toEqual(fixed("Oslo"));
    const written = structuredClone(workflow) as Workflow;
    written.spec.steps[0] = subject.step;
    expect(schemaFindings(written)).toEqual([]);
    // Clearing the last nested value removes its object, then the tool's fixed fields.
    const clear = (id: string) => {
      for (const change of field(subject.step, ctx, id).write!(
        subject.step,
        ABSENT,
        ctx,
      ))
        subject = applyChange(subject, change);
    };
    clear("tools.0.fixed.address.city");
    expect(subject.step.tools[0].fixed).toEqual({
      object: { id: { literal: "r-1" } },
    });
    clear("tools.0.fixed.id");
    expect("fixed" in subject.step.tools[0]).toBe(false);
  });
});

describe("a tool's details", () => {
  it("show a read-only action's name, description, connection, fixed fields and review box", () => {
    const { step, ctx } = agent([READ]);
    expect(ids(step, ctx, "tools.0.")).toEqual([
      "tools.0.name",
      "tools.0.description",
      "tools.0.connection",
      "tools.0.fixed",
      "tools.0.fixed.id",
      "tools.0.fixed.note",
      "tools.0.approval",
    ]);
    expect(field(step, ctx, "tools.0.name").hint).toBe(
      "The model calls the tool by this name.",
    );
    expect(field(step, ctx, "tools.0.description").hint).toBe(
      "The model reads this to decide when to call the tool.",
    );
    // A fixed field is one the model never sets, so none is required.
    expect(field(step, ctx, "tools.0.fixed.id")).toMatchObject({
      path: ["tools", 0, "fixed", "id"],
      required: false,
      mapping: "both",
    });
    expect(field(step, ctx, "tools.0.fixed").hint).toBe(
      "The model can't see or change a fixed field.",
    );
    expect(field(step, ctx, "tools.0.connection").connector!(step, ctx)).toBe(
      "records",
    );
  });
  it("write a field mapped from the run's data into the tool's fixed object", () => {
    const { step, ctx } = agent([READ]);
    const id = field(step, ctx, "tools.0.fixed.id");
    const written = (
      valueOf(
        id.write!(
          step,
          { mode: "mapped", expression: { ref: "/input/id" } } as never,
          ctx,
        ),
      ) as FormChange
    ).value as Record<string, unknown>;
    expect(written["fixed"]).toEqual({ object: { id: { ref: "/input/id" } } });
  });
  it("rename a tool as the platform checks names", () => {
    const { step, ctx } = agent([READ, CHANGE]);
    const name = field(step, ctx, "tools.0.name");
    expect(valueOf(name.write!(step, fixed("find"), ctx))).toEqual({
      scope: "step",
      path: ["tools", 0, "name"],
      value: "find",
    });
    expect(() => name.write!(step, fixed("update"), ctx)).toThrow(
      new FormWriteError("Another tool of this agent has this name."),
    );
    expect(() => name.write!(step, fixed("final_result"), ctx)).toThrow(
      FormWriteError,
    );
  });
  it("ask a person to review a read-only action's calls, and stop asking", () => {
    const { step, ctx } = agent([READ], {
      review: {
        assignment: "leads",
        expirySeconds: 86400,
        distinctReviewer: false,
      },
    });
    const box = field(step, ctx, "tools.0.approval");
    expect(box).toMatchObject({
      type: "boolean",
      label: "Ask a person to review each call",
      hint: "Reads data, so its calls run without a review unless you ask for one.",
    });
    const on = box.write!(step, fixed(true), ctx);
    expect((valueOf(on) as FormChange).value).toMatchObject({
      approval: "required",
    });
    const reviewed = agent([{ ...READ, approval: "required" }], {
      review: {
        assignment: "leads",
        expirySeconds: 86400,
        distinctReviewer: false,
      },
    });
    expect(field(reviewed.step, reviewed.ctx, "tools.0.approval").hint).toBe(
      "Reads data. Each call waits for leads.",
    );
    const off = field(reviewed.step, reviewed.ctx, "tools.0.approval").write!(
      reviewed.step,
      fixed(false),
      reviewed.ctx,
    );
    expect((valueOf(off) as FormChange).value).not.toHaveProperty("approval");
  });
  it("say in words that a tool that changes data, a workflow or an unknown action is reviewed, with no switch", () => {
    const cases: [Record<string, unknown>, string][] = [
      [CHANGE, "Changes data: a person reviews each call."],
      [FLOW, "Runs a workflow: a person reviews each call."],
      [
        { ...READ, action: "records.unknown@1.0.0" },
        "Studio can't tell whether this action changes data, so a person reviews each call.",
      ],
    ];
    for (const [tool, words] of cases) {
      const { step, ctx } = agent([tool]);
      expect(field(step, ctx, "tools.0.reviewed")).toMatchObject({
        type: "notice",
        hint: words,
      });
      expect(ids(step, ctx, "tools.0.approval")).toEqual([]);
    }
  });
  it("offer the review box unchecked, with its cause's error, on each reviewed tool set to run without one; checked, the lock takes its place for good", () => {
    const cases: [Record<string, unknown>, string, string][] = [
      [
        CHANGE,
        "This tool changes data but is set to run without a review.",
        "Changes data: a person reviews each call.",
      ],
      [
        FLOW,
        "This tool runs a workflow, which may change data, but is set to run without a review.",
        "Runs a workflow: a person reviews each call.",
      ],
      [
        { ...READ, action: "records.unknown@1.0.0" },
        "Studio can't tell whether this action changes data, but this tool is set to run without a review.",
        "Studio can't tell whether this action changes data, so a person reviews each call.",
      ],
    ];
    for (const [tool, error, lock] of cases) {
      const { step, ctx } = agent([{ ...tool, approval: "auto" }]);
      const box = field(step, ctx, "tools.0.approval");
      expect(box.type, error).toBe("boolean");
      expect(box.note!(step, ctx), error).toEqual({
        kind: "error",
        text: error,
      });
      const changes = box.write!(step, fixed(true), ctx);
      const written = (valueOf(changes) as FormChange).value;
      expect(written, error).toEqual({ ...tool, approval: "required" });
      const after = agent([written as Record<string, unknown>]);
      // The lock has no control: nothing turns the review off again.
      expect(ids(after.step, after.ctx, "tools.0.approval"), error).toEqual([]);
      expect(field(after.step, after.ctx, "tools.0.reviewed").hint, error).toBe(
        lock,
      );
      expect(() => box.write!(step, fixed(false), ctx)).toThrow(FormWriteError);
    }
  });
  it("ask who reviews a reviewed tool in its own Who reviews when the agent has no reviewers, writing no name until one is typed", () => {
    const { step, ctx } = agent([CHANGE]);
    const who = field(step, ctx, "tools.0.review.assignment");
    expect(who).toMatchObject({
      required: true,
      requiredText: "Choose who reviews this tool's calls.",
      hint: "For this tool only.",
    });
    // Nothing is written yet: the tool has no review of its own.
    expect(step["tools"]).toEqual([CHANGE]);
    expect(
      (valueOf(who.write!(step, fixed("ops"), ctx)) as FormChange).value,
    ).toMatchObject({ review: { assignment: "ops" } });
  });
  it("edit a tool's own reviewers with the platform's defaults", () => {
    const { step, ctx } = agent([
      {
        ...CHANGE,
        review: {
          assignment: "leads",
          expirySeconds: 86400,
          distinctReviewer: false,
        },
      },
    ]);
    expect(ids(step, ctx, "tools.0.review.")).toEqual([
      "tools.0.review.assignment",
      "tools.0.review.expirySeconds",
      "tools.0.review.distinctReviewer",
    ]);
    const expiry = field(step, ctx, "tools.0.review.expirySeconds");
    expect(expiry).toMatchObject({
      label: "Expires after",
      min: 1,
      max: 604_800,
    });
    expect(
      fieldRules(expiry, fixed(700_000), { kind: "absent" })[0].message,
    ).toBe("Choose 1 second to 7 days.");
    const who = field(step, ctx, "tools.0.review.assignment");
    expect(
      (valueOf(who.write!(step, fixed("approvers"), ctx)) as FormChange).value,
    ).toMatchObject({
      review: {
        assignment: "approvers",
        expirySeconds: 86400,
        distinctReviewer: false,
      },
    });
    expect(field(step, ctx, "tools.0.review.distinctReviewer").hint).toBe(
      "The person who started the run can't review it.",
    );
  });
  it("ask a person: what the model asks, what the person answers and who answers", () => {
    const { step, ctx } = agent([PERSON]);
    expect(ids(step, ctx, "tools.0.")).toEqual([
      "tools.0.name",
      "tools.0.description",
      "tools.0.question",
      "tools.0.answer",
      "tools.0.assignment",
    ]);
    expect(field(step, ctx, "tools.0.question")).toMatchObject({
      type: "schema",
      label: "What the model asks",
      path: ["tools", 0, "human", "questionSchema"],
    });
    expect(field(step, ctx, "tools.0.answer").label).toBe(
      "What the person answers",
    );
    expect(field(step, ctx, "tools.0.assignment")).toMatchObject({
      label: "Who answers",
      required: true,
      placeholder: "Choose who answers",
      requiredText: "Choose who answers.",
      hint: "The task says the AI model wrote the question. The answer needs no review.",
    });
  });
});

/** `ctx` reading each target as `reads` says; the rest as read. */
const reading = (
  ctx: KindContext,
  reads: Record<string, ToolRead>,
): KindContext => ({
  ...ctx,
  toolRead: (kind, uses) =>
    reads[uses] ?? {
      state: "read",
      document:
        kind === "action"
          ? ctx.actionContract(uses)
          : ctx.workflowContract(uses),
    },
});
const REVIEWERS = {
  review: {
    assignment: "leads",
    expirySeconds: 86400,
    distinctReviewer: false,
  },
};

describe("a saved tool while Studio reads its action or workflow", () => {
  it("shows no fixed fields, effect, lock or switch, and its row says what Studio reads", () => {
    const base = agent([READ, CHANGE, FLOW]);
    const ctx = reading(base.ctx, {
      "records.get@1.0.0": { state: "reading" },
      "records.update@2.0.0": { state: "reading" },
      "notify-team@1.2.0": { state: "reading" },
    });
    for (const index of [0, 1, 2])
      expect(ids(base.step, ctx, `tools.${index}.`)).not.toEqual(
        expect.arrayContaining([
          expect.stringMatching(/\.(fixed|approval|reviewed)$/),
        ]),
      );
    const list = toolList(base.step, ctx);
    expect(list.rows.map((row) => [row.effect, row.problem])).toEqual([
      ["Reading the action…", null],
      // The action may only read data: who reviews it waits for the read.
      ["Reading the action…", null],
      // Every workflow is reviewed, so that problem shows at once.
      ["Reading the workflow…", "Choose who reviews this tool's calls."],
    ]);
  });
  it("shows the effect and the review once the read arrives", () => {
    const { step, ctx } = agent([READ, CHANGE]);
    const read = reading(ctx, {});
    expect(field(step, read, "tools.0.approval").type).toBe("boolean");
    expect(field(step, read, "tools.1.reviewed").hint).toBe(
      "Changes data: a person reviews each call.",
    );
  });
});

describe("a saved tool whose action Studio couldn't read", () => {
  const failed: ToolRead = { state: "failed", cause: "unavailable" };
  it("needs a review, said by a line with no control, and keeps its fixed values hidden", () => {
    const { step, ctx } = agent([
      { ...CHANGE, fixed: { object: { id: { literal: "x" } } } },
    ]);
    const read = reading(ctx, { "records.update@2.0.0": failed });
    expect(ids(step, read, "tools.0.")).toEqual([
      "tools.0.name",
      "tools.0.description",
      "tools.0.connection",
      "tools.0.reviewed",
      // Under the line, Who reviews: a reviewer can be chosen without the read.
      "tools.0.review.assignment",
      "tools.0.review.expirySeconds",
      "tools.0.review.distinctReviewer",
    ]);
    expect(field(step, read, "tools.0.reviewed").hint).toBe(
      "Until Studio can read the action, each call needs a review.",
    );
    const asked = agent([{ ...CHANGE, approval: "required" }]);
    expect(
      field(
        asked.step,
        reading(asked.ctx, { "records.update@2.0.0": failed }),
        "tools.0.reviewed",
      ).hint,
    ).toBe("This tool asks a person to review each call.");
  });
  it("set to run without a review, offers the switch off with its own error; on, it writes required and the line takes its place", () => {
    const { step, ctx } = agent([{ ...READ, approval: "auto" }]);
    const read = reading(ctx, { "records.get@1.0.0": failed });
    const box = field(step, read, "tools.0.approval");
    expect(box.note!(step, read)).toEqual({
      kind: "error",
      text: "Studio couldn't read this action, but this tool is set to run without a review.",
    });
    const written = (valueOf(box.write!(step, fixed(true), read)) as FormChange)
      .value as Record<string, unknown>;
    expect(written["approval"]).toBe("required");
    const after = agent([written]);
    const afterRead = reading(after.ctx, { "records.get@1.0.0": failed });
    expect(ids(after.step, afterRead, "tools.0.approval")).toEqual([]);
    expect(field(after.step, afterRead, "tools.0.reviewed").hint).toBe(
      "This tool asks a person to review each call.",
    );
  });
  it("says on its row that Studio couldn't read it, and asks who reviews when nobody does", () => {
    const { step, ctx } = agent([READ, FLOW]);
    const read = reading(ctx, {
      "records.get@1.0.0": failed,
      "notify-team@1.2.0": { state: "failed", cause: "forbidden" },
    });
    expect(
      toolList(step, read).rows.map((row) => [row.effect, row.problem]),
    ).toEqual([
      ["Couldn't read the action", "Choose who reviews this tool's calls."],
      ["Couldn't read the workflow", "Choose who reviews this tool's calls."],
    ]);
    // A workflow keeps its lock: its review never depends on the read.
    expect(field(step, read, "tools.1.reviewed").hint).toBe(
      "Runs a workflow: a person reviews each call.",
    );
    const reviewed = agent([READ], REVIEWERS);
    expect(
      toolList(
        reviewed.step,
        reading(reviewed.ctx, { "records.get@1.0.0": failed }),
      ).rows[0],
    ).toMatchObject({ effect: "Couldn't read the action", problem: null });
  });
  it("says a version the project doesn't have needs a review until the tool uses one it has", () => {
    const { step, ctx } = agent([
      { ...CHANGE, action: "records.look-up@1.2.0" },
    ]);
    const read = reading(ctx, {
      "records.look-up@1.2.0": { state: "missing" },
    });
    expect(field(step, read, "tools.0.reviewed").hint).toBe(
      "Until this tool uses a version the project has, each call needs a review.",
    );
    const auto = agent([
      { ...CHANGE, action: "records.look-up@1.2.0", approval: "auto" },
    ]);
    const autoRead = reading(auto.ctx, {
      "records.look-up@1.2.0": { state: "missing" },
    });
    const box = field(auto.step, autoRead, "tools.0.approval");
    expect(box.note!(auto.step, autoRead)).toEqual({
      kind: "error",
      text: "This tool uses a version the project doesn't have, but it is set to run without a review.",
    });
  });
  it("says on its row that Studio couldn't find a version past the list it reads", () => {
    const { step, ctx } = agent([{ ...READ, action: "records.far@1.0.0" }]);
    const read = reading(ctx, { "records.far@1.0.0": { state: "unfound" } });
    expect(toolList(step, read).rows[0]).toMatchObject({
      effect: "Couldn't read the action",
      problem: "Studio couldn't find records.far@1.0.0 in this project.",
    });
    expect(field(step, read, "tools.0.reviewed").hint).toBe(
      "Until Studio can read the action, each call needs a review.",
    );
  });
  it("says on its row that its version isn't in this project", () => {
    const { step, ctx } = agent([{ ...READ, action: "records.look-up@1.2.0" }]);
    const read = reading(ctx, {
      "records.look-up@1.2.0": { state: "missing" },
    });
    expect(toolList(step, read).rows[0].problem).toBe(
      "records.look-up@1.2.0 isn't in this project.",
    );
  });
});

describe("what an open tool says in its target's place after a read", () => {
  const lines = (read: ToolRead) => {
    const view = readView("action", "records.far@1.0.0", read);
    return view && [view.lines, view.again];
  };
  it("says the platform's answer had no definition, with Try again", () => {
    expect(lines({ state: "failed", cause: "no-definition" })).toEqual([
      [
        "Couldn't read this action.",
        "The platform's answer had no definition.",
      ],
      "Read records.far 1.0.0 again",
    ]);
  });
  it("says a version the project doesn't have and how to replace the tool, with no Try again", () => {
    expect(lines({ state: "missing" })).toEqual([
      [
        "records.far@1.0.0 isn't in this project.",
        "Remove the tool and add it again from Add a tool.",
      ],
      null,
    ]);
  });
  it("says Studio couldn't find a version past the list it reads, with no Try again", () => {
    expect(lines({ state: "unfound" })).toEqual([
      [
        "Studio couldn't find records.far@1.0.0 in this project.",
        "Validate checks it against the whole project.",
      ],
      null,
    ]);
  });
});

describe("a tool's row", () => {
  it("names what it is and what it does to data", () => {
    const { step, ctx } = agent(
      [
        READ,
        CHANGE,
        FLOW,
        { ...PERSON, human: { ...PERSON.human, assignment: "leads" } },
      ],
      {
        review: {
          assignment: "leads",
          expirySeconds: 86400,
          distinctReviewer: false,
        },
      },
    );
    expect([0, 1, 2, 3].map((i) => toolRow(step, i, toolReader(ctx)))).toEqual([
      {
        kind: "action",
        what: "Action · records.get 1.0.0",
        effect: "Reads data",
      },
      {
        kind: "action",
        what: "Action · records.update 2.0.0",
        effect: "Reviewed by leads",
      },
      {
        kind: "workflow",
        what: "Workflow · notify-team 1.2.0",
        effect: "Reviewed by leads",
      },
      { kind: "human", what: "Ask a person", effect: "Asks leads" },
    ]);
  });
});

describe("the tool list", () => {
  it("counts the tools, names the agent's reviewers and shows each tool's first problem on its row", () => {
    const { step, ctx } = agent([READ, { ...CHANGE, name: "look_up" }], {
      review: {
        assignment: "leads",
        expirySeconds: 86400,
        distinctReviewer: false,
      },
    });
    const list = toolList(step, ctx);
    expect(list).toMatchObject({
      count: "2 of 32",
      reviewers: "leads",
      size: null,
      full: false,
    });
    expect(list.rows.map((row) => [row.name, row.effect, row.problem])).toEqual(
      [
        ["look_up", "Reads data", null],
        [
          "look_up",
          "Reviewed by leads",
          "Another tool of this agent has this name.",
        ],
      ],
    );
  });
  it("asks nothing of an optional connection, asks who answers a person, and says no effect for a changing tool set to run without a review", () => {
    const optional = agent([
      { ...READ, action: "records.optional@1.0.0", connection: undefined },
    ]);
    const ctx: KindContext = {
      ...optional.ctx,
      actionContract: (uses) =>
        uses === "records.optional@1.0.0"
          ? action("read_only", {
              connection: { connector: "records", required: false },
            })
          : null,
    };
    expect(toolList(optional.step, ctx).rows[0].problem).toBeNull();
    const asked = agent([PERSON]);
    expect(toolList(asked.step, asked.ctx).rows[0].problem).toBe(
      "Choose who answers.",
    );
    const auto = agent([{ ...CHANGE, approval: "auto" }]);
    expect(toolList(auto.step, auto.ctx).rows[0]).toMatchObject({
      effect: "",
      problem: "This tool changes data but is set to run without a review.",
    });
  });
  it("says a reviewed tool needs someone to review it when the agent has nobody", () => {
    const { step, ctx } = agent([CHANGE]);
    expect(toolList(step, ctx).rows[0]).toMatchObject({
      effect: "",
      problem: "Choose who reviews this tool's calls.",
    });
  });
});

describe("an agent's Memory", () => {
  it("offers three options, across runs only where the platform remembers conversations", () => {
    const { step, ctx } = agent([], {}, ["ai.agent"]);
    const scope = field(step, ctx, "memory.scope");
    // Studio's radio cards, each with its helper line.
    expect(scope.display).toBe("cards");
    expect(scope.choices).toEqual([
      {
        value: "step",
        label: "This step only",
        description: "The agent forgets when the step ends.",
      },
      {
        value: "run",
        label: "Share within this run",
        description:
          "Agents of this run that use the same name share their messages.",
      },
      {
        value: "conversation",
        label: "Remember across runs",
        description:
          "The agent reads what earlier runs with the same key said.",
        disabled: "This environment's platform can't remember conversations.",
      },
    ]);
    const able = agent([]);
    expect(
      (
        field(able.step, able.ctx, "memory.scope").choices as {
          disabled?: string;
        }[]
      )[2].disabled,
    ).toBeUndefined();
  });
  it("writes the memory of a chosen option in the platform's order", () => {
    const { step, ctx } = agent([]);
    const scope = field(step, ctx, "memory.scope");
    expect(valueOf(scope.write!(step, fixed("run"), ctx))).toEqual({
      scope: "step",
      path: ["memory"],
      value: {
        scope: "run",
        key: "assistant",
        window: 24,
        contextTokens: 8192,
      },
    });
    expect(valueOf(scope.write!(step, fixed("conversation"), ctx))).toEqual({
      scope: "step",
      path: ["memory"],
      value: { scope: "conversation", window: 24, contextTokens: 8192 },
    });
  });
  it("keeps each option's name, key and time to forget until step details close, so a wrong click loses nothing", () => {
    const { step: start, ctx: base } = agent([], {
      memory: {
        scope: "conversation",
        key: { ref: "/input/sender" },
        window: 24,
        ttlSeconds: 7200,
        contextTokens: 8192,
      },
    });
    const kept = new Map<string, unknown>();
    const ctx: KindContext = { ...base, kept: () => kept };
    const choose = (step: Step, option: string): Step => {
      const change = valueOf(
        field(step, ctx, "memory.scope").write!(step, fixed(option), ctx),
      ) as FormChange;
      return { ...step, memory: change.value } as Step;
    };
    const run = choose(start, "run");
    const named = {
      ...run,
      memory: { ...(run["memory"] as object), key: "triage" },
    } as Step;
    const step = choose(named, "step");
    const back = choose(step, "conversation");
    expect(back["memory"]).toMatchObject({
      scope: "conversation",
      key: { ref: "/input/sender" },
      ttlSeconds: 7200,
    });
    expect(choose(back, "run")["memory"]).toMatchObject({
      scope: "run",
      key: "triage",
    });
    // The option already chosen, chosen again, keeps its key as it is.
    expect(choose(back, "conversation")["memory"]).toMatchObject({
      scope: "conversation",
      key: { ref: "/input/sender" },
      ttlSeconds: 7200,
    });
    expect(choose(named, "run")["memory"]).toMatchObject({ key: "triage" });
  });
  it("shows the name for a run and the key, time to forget and note across runs", () => {
    const run = agent([], {
      memory: { scope: "run", key: "shared", window: 24, contextTokens: 8192 },
    });
    expect(ids(run.step, run.ctx, "memory.")).toEqual([
      "memory.scope",
      "memory.name",
      "memory.window",
    ]);
    const across = agent([], {
      memory: {
        scope: "conversation",
        key: { ref: "/input/sender" },
        window: 24,
        contextTokens: 8192,
      },
    });
    expect(ids(across.step, across.ctx, "memory.")).toEqual([
      "memory.scope",
      "memory.key",
      "memory.note",
      "memory.ttlSeconds",
      "memory.window",
    ]);
    expect(field(across.step, across.ctx, "memory.key")).toMatchObject({
      path: ["memory", "key"],
      mapping: "mapped",
    });
    expect(field(across.step, across.ctx, "memory.note").hint).toBe(
      "Weave keeps the prompt and the final answer for this key in this environment until they expire. People who can read runs can read them. The conversation has no owner: anyone who can start this workflow with a key gets its memory. Take the key from an identity the trigger verified.",
    );
  });
  it("says under the key what the key note says: blocked when empty, a warning when it reads the input", () => {
    const empty = agent([], {
      memory: { scope: "conversation", window: 24, contextTokens: 8192 },
    });
    expect(
      field(empty.step, empty.ctx, "memory.key").note!(empty.step, empty.ctx),
    ).toEqual({
      kind: "error",
      text: "Choose what identifies the conversation, such as a sender's ID.",
    });
    const input = agent([], {
      memory: {
        scope: "conversation",
        key: { ref: "/input/sender" },
        window: 24,
        contextTokens: 8192,
      },
    });
    expect(
      field(input.step, input.ctx, "memory.key").note!(input.step, input.ctx),
    ).toMatchObject({
      kind: "warning",
    });
  });
  it("keeps the key when the time to forget or the messages to keep change, and says the bounds", () => {
    const key = { ref: "/input/sender" };
    const { step, ctx } = agent([], {
      memory: { scope: "conversation", key, window: 24, contextTokens: 8192 },
    });
    const ttl = field(step, ctx, "memory.ttlSeconds");
    expect(valueOf(ttl.write!(step, fixed(7200), ctx))).toEqual({
      scope: "step",
      path: ["memory"],
      value: {
        scope: "conversation",
        key,
        window: 24,
        ttlSeconds: 7200,
        contextTokens: 8192,
      },
    });
    expect(fieldRules(ttl, fixed(60), { kind: "absent" })[0].message).toBe(
      "Choose 1 hour to 365 days.",
    );
    const window = field(step, ctx, "memory.window");
    expect(fieldRules(window, fixed(1), { kind: "absent" })[0].message).toBe(
      "Choose 2 to 200 messages.",
    );
    expect(
      (valueOf(window.write!(step, fixed(40), ctx)) as FormChange).value,
    ).toEqual({ scope: "conversation", key, window: 40, contextTokens: 8192 });
  });
});

describe("the sentence under the agent's Who reviews", () => {
  const status = (
    tools: Record<string, unknown>[],
    assignment: string | null,
  ) => {
    const { step, ctx } = agent(
      tools,
      assignment
        ? {
            review: {
              assignment,
              expirySeconds: 86400,
              distinctReviewer: false,
            },
          }
        : {},
    );
    return field(step, ctx, "review.assignment").status!(step, ctx);
  };
  const ASK = {
    ...PERSON,
    human: { ...PERSON.human, assignment: "leads" },
  };
  it("names the tools the agent's reviewers now review, and the ones that keep their own", () => {
    expect(
      status(
        [
          { ...CHANGE, name: "update_record" },
          { ...FLOW, name: "notify_team" },
          ASK,
          { ...READ, name: "look_up" },
        ],
        "ops",
      ),
    ).toBe(
      "This changes 2 tools: update_record and notify_team. ask_lead still asks leads.",
    );
  });
  it("names one tool, and more than three by count", () => {
    expect(status([{ ...CHANGE, name: "update_record" }], "ops")).toBe(
      "This changes 1 tool: update_record.",
    );
    const many = ["a", "b", "c", "d", "e"].map((name) => ({ ...CHANGE, name }));
    expect(status(many, "ops")).toBe(
      "This changes 5 tools: a, b, c and 2 more.",
    );
  });
  it("says a tool with its own reviewers is still reviewed by them, three at most", () => {
    const own = (name: string) => ({
      ...CHANGE,
      name,
      review: {
        assignment: "ops",
        expirySeconds: 86400,
        distinctReviewer: false,
      },
    });
    expect(
      status([own("a"), own("b"), own("c"), own("d"), own("e")], "leads"),
    ).toBe(
      "No tool needs a review now, so this changes none. Tools you add later use it. a is still reviewed by ops. b is still reviewed by ops. c is still reviewed by ops. 2 more tools keep their own.",
    );
  });
  it("says no tool needs a review with only read-only tools, and nothing once emptied", () => {
    expect(status([READ], "ops")).toBe(
      "No tool needs a review now, so this changes none. Tools you add later use it.",
    );
    expect(status([CHANGE], null)).toBeNull();
  });
});

describe("an agent's reviewers", () => {
  it("is an option that writes who reviews with the platform's defaults", () => {
    const { step, ctx } = agent([]);
    const options = agentForm(step, ctx).options!.map((spec) => spec.id);
    expect(options).toContain("review");
    const who = field(step, ctx, "review.assignment");
    expect(valueOf(who.write!(step, fixed("leads"), ctx))).toEqual({
      scope: "step",
      path: ["review"],
      value: {
        assignment: "leads",
        expirySeconds: 86400,
        distinctReviewer: false,
      },
    });
    expect(valueOf(who.write!(step, ABSENT, ctx))).toEqual({
      scope: "step",
      path: ["review"],
      value: undefined,
    });
  });
});

describe("an agent's limits out of range", () => {
  it("say each limit's own bounds", () => {
    const { step, ctx } = agent([]);
    const message = (id: string, value: number) =>
      fieldRules(field(step, ctx, id), fixed(value), { kind: "absent" })[0]
        ?.message;
    expect(message("maxIterations", 33)).toBe("Choose 1 to 32 turns.");
    expect(message("maxToolCalls", 65)).toBe("Choose 0 to 64 tool calls.");
    expect(message("parallelToolCalls", 0)).toBe(
      "Choose 1 to 8 calls at once.",
    );
    expect(message("maxTotalTokens", 0)).toBe("Choose 1 to 2,000,000 tokens.");
    expect(message("timeoutSeconds", 700_000)).toBe(
      "Choose 1 second to 7 days.",
    );
  });
});

describe("a secret value an agent would read", () => {
  const SECRET =
    "This value is marked secret, so it can't reach the model. Choose another field.";
  function secretInput(extra: Record<string, unknown>) {
    const made = agent([], extra);
    made.workflow.spec.inputSchema = {
      type: "object",
      properties: {
        message: { type: "string" },
        token: { type: "string", "x-secret": true },
      },
    };
    return made;
  }
  it("is refused under the prompt and the instructions, before the compiler says it", () => {
    const { step, ctx } = secretInput({ prompt: { ref: "/input/token" } });
    expect(field(step, ctx, "prompt").note!(step, ctx)).toEqual({
      kind: "error",
      text: SECRET,
    });
    expect(field(step, ctx, "instructions").note!(step, ctx)).toBeNull();
    const templated = secretInput({
      instructions: {
        op: {
          name: "text.concat",
          args: [{ literal: "Use " }, { ref: "/input/token" }],
        },
      },
    });
    expect(
      field(templated.step, templated.ctx, "instructions").note!(
        templated.step,
        templated.ctx,
      ),
    ).toEqual({ kind: "error", text: SECRET });
  });
  it("is refused when it reads an earlier step's output field marked secret", () => {
    const made = agent([], { prompt: { ref: "/steps/fetch/output/token" } });
    made.workflow.spec.steps.unshift({
      id: "fetch",
      kind: "action",
      uses: "vault.read@1.0.0",
      with: { literal: {} },
    } as never);
    const ctx: KindContext = {
      ...made.ctx,
      actionContract: (uses) =>
        uses === "vault.read@1.0.0"
          ? {
              kind: "Action",
              spec: {
                outputSchema: {
                  type: "object",
                  properties: { token: { type: "string", "x-secret": true } },
                },
              },
            }
          : null,
    };
    expect(field(made.step, ctx, "prompt").note!(made.step, ctx)).toEqual({
      kind: "error",
      text: SECRET,
    });
  });
  it("can't be the conversation key", () => {
    const { step, ctx } = secretInput({
      memory: {
        scope: "conversation",
        key: { ref: "/input/token" },
        window: 24,
        contextTokens: 8192,
      },
    });
    expect(field(step, ctx, "memory.key").note!(step, ctx)).toEqual({
      kind: "error",
      text: "This value is marked secret, so it can't be the key. Choose another field.",
    });
  });
  it("says nothing of a field that isn't secret", () => {
    const { step, ctx } = secretInput({ prompt: { ref: "/input/message" } });
    expect(field(step, ctx, "prompt").note!(step, ctx)).toBeNull();
  });
});
