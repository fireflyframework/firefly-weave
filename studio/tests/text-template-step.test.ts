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
// A Transform whose value is text (plain text, a template or a joined list)
// is a Text template: its tile, step details' header and the run log name it
// so and show the text cursor icon, and its form edits the value as Text.
import "@angular/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import { RunLogPanel } from "../src/app/editor/debugger/run-log-panel";
import { groupRows } from "../src/app/editor/transactions/group-dialog";
import { isIconName } from "../src/app/icon";
import { headerSubtitle } from "../src/app/editor/ndv/header";
import { loadKindRegistrations } from "../src/app/editor/ndv/kinds";
import { transformForm } from "../src/app/editor/ndv/kinds/forms/data-forms";
import { inputSources } from "../src/app/editor/ndv/panes/views";
import { referenceScope } from "../src/app/forms/core/scope";
import {
  NdvRegistry,
  ndvRegistry,
  type KindContext,
  type StepKindDescriptor,
} from "../src/app/editor/ndv/registry";
import { createStep, freshWorkflow, type Step } from "../src/app/model";

const ctx: KindContext = {
  workflow: freshWorkflow(),
  features: ["text.concat", "text.join"],
  actionContract: () => null,
  tableContract: () => null,
  workflowContract: () => null,
  ownedAction: () => null,
};
const op = (name: string, args: unknown[]) => ({ op: { name, args } });
const name = { ref: "/input/name" };
const transform = (value: unknown): Step => ({
  ...createStep("transform", "greeting"),
  value,
});

/** Values that make text, with what they are. */
const TEXT: [string, unknown][] = [
  ["plain text", { literal: "Hi" }],
  ["a template", op("concat", [{ literal: "Hello " }, name])],
  ["an empty template", op("concat", [{ literal: "" }])],
  ["a joined list", op("join", [{ ref: "/input/tags" }, { literal: ", " }])],
];
/** Values that don't, with the subtitle the Transform keeps for them. */
const OTHER: [string, unknown, string][] = [
  ["a group of fields as a literal", { literal: {} }, "Fixed value"],
  ["a number", { literal: 42 }, "Fixed value"],
  [
    "fields",
    { object: { a: { literal: 1 }, b: op("concat", [name]) } },
    "Builds 2 fields",
  ],
  ["a reference to text", name, "Copies /input/name"],
  ["a comparison", op("eq", [name, { literal: "Ada" }]), "Computes a value"],
  ["a fallback", op("coalesce", [name, { literal: "" }]), "Computes a value"],
  [
    "a template with another key beside it",
    { ...op("concat", [name]), x: 1 },
    "Computes a value",
  ],
  [
    "a template without arguments",
    { op: { name: "concat" } },
    "Computes a value",
  ],
];

let transformKind: StepKindDescriptor;
beforeAll(async () => {
  await loadKindRegistrations();
  transformKind = ndvRegistry.kind("transform")!;
});

describe("a Text template", () => {
  it("is subtitled Text template on the canvas only when its value is text", () => {
    const subtitles = [...TEXT, ...OTHER].map(([what, value]) => [
      what,
      transformKind.summary(transform(value), ctx),
    ]);
    expect(subtitles).toEqual([
      ...TEXT.map(([what]) => [what, "Text template"]),
      ...OTHER.map(([what, , subtitle]) => [what, subtitle]),
    ]);
  });

  it("shows the text cursor icon when its value is text, the Transform's otherwise", () => {
    expect(isIconName("textTemplate")).toBe(true);
    const icons = [...TEXT, ...OTHER].map(([what, value]) => [
      what,
      ndvRegistry.stepIcon(transform(value)),
    ]);
    expect(icons).toEqual([
      ...TEXT.map(([what]) => [what, "textTemplate"]),
      ...OTHER.map(([what]) => [what, "transform"]),
    ]);
  });

  it("gives every other kind its own icon, and no icon for a kind Studio doesn't know", () => {
    expect(ndvRegistry.stepIcon(createStep("switch", "route"))).toBe(
      ndvRegistry.kind("switch")!.icon,
    );
    const registry = new NdvRegistry();
    expect(registry.stepIcon(createStep("transform", "greeting"))).toBeNull();
  });

  it("reads Transform · Text template in step details' header", () => {
    const template = transform(TEXT[1]![1]);
    expect(headerSubtitle(template, ctx, "Transform")).toBe(
      "Transform · Text template",
    );
    expect(headerSubtitle(transform(OTHER[4]![1]), ctx, "Transform")).toBe(
      "Transform · Computes a value",
    );
  });

  it("edits a joined list in the Text field", () => {
    const field = transformForm(transform(TEXT[3]![1])).fields[0]!;
    expect(field).toMatchObject({
      id: "value-text",
      label: "Text",
      type: "multiline",
      templateCapable: true,
    });
  });

  it("shows the text cursor icon among the next step's Input sources", () => {
    const steps: Step[] = [
      transform(TEXT[1]![1]),
      {
        ...createStep("transform", "check"),
        value: op("eq", [name, { literal: "Ada" }]),
      },
      {
        ...createStep("transform", "notify-team"),
        value: { ref: "/steps/greeting/output" },
      },
    ];
    const workflow = {
      ...freshWorkflow(),
      spec: { ...freshWorkflow().spec, steps },
    };
    const scope = referenceScope(workflow, "notify-team", "/value");
    const sources = inputSources(scope, (id) =>
      steps.find((step) => step.id === id),
    );
    expect(sources.map(({ id, icon }) => [id, icon])).toEqual([
      ["step:check", "transform"],
      ["step:greeting", "textTemplate"],
      ["input", "source"],
    ]);
  });
});

describe("a Text template in the run log and the group dialog", () => {
  const steps: Step[] = [
    transform(TEXT[1]![1]),
    {
      ...createStep("transform", "tally"),
      value: { object: { count: { literal: 1 } } },
    },
    {
      ...createStep("transform", "notify-team"),
      value: { ref: "/steps/greeting/output" },
    },
  ];
  const workflow = {
    ...freshWorkflow(),
    spec: { ...freshWorkflow().spec, steps },
  };

  it("draws the text cursor on a Text template's run log row, and each other step's own icon", () => {
    const panel = Object.assign(Object.create(RunLogPanel.prototype), {
      host: () => ({ model: { definition: workflow } }),
    }) as RunLogPanel;
    expect(panel.iconOf("greeting")).toBe("textTemplate");
    expect(panel.iconOf("tally")).toBe("transform");
    expect(panel.iconOf("gone")).toBe("action");
  });

  it("draws the text cursor beside the reads of a Text template in the group dialog", () => {
    const rows = groupRows(workflow, [
      { path: [], ref: "/steps/greeting/output", holder: "notify-team" },
      { path: [], ref: "/steps/tally/output/count", holder: "" },
    ]);
    expect(
      rows.map(({ icon, name, readIcon, read }) => [
        icon,
        name,
        readIcon,
        read,
      ]),
    ).toEqual([
      ["transform", "notify-team", "textTemplate", "greeting"],
      ["output", "Workflow result", "transform", "tally › count"],
    ]);
  });
});
