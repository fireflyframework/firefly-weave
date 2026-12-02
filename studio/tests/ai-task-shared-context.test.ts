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
// An AI task whose Context shares earlier AI results keeps that sharing when
// step details edit another of its fields.
import "@angular/compiler";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadKindRegistrations } from "../src/app/editor/ndv/kinds";
import { FormSession } from "../src/app/editor/ndv/params/form-session";
import { StepDetailsController } from "../src/app/editor/ndv/step-details-controller";
import { openRequest } from "../src/app/editor/ndv/step-details-service";
import type { StepDetailsHost } from "../src/app/editor/ndv/step-details-host";
import { sharedAiResults } from "../src/app/integrations/ai-shared-context";
import { StructuredCanvasAdapter } from "../src/app/model";

vi.hoisted(() =>
  vi.stubGlobal("document", {
    addEventListener: vi.fn(),
    // The formula editor reads this when step details load.
    documentElement: { style: {} },
  }),
);
afterAll(() => vi.unstubAllGlobals());
beforeAll(() => loadKindRegistrations());

/** What the shared-context choice writes: the step's data, and the earlier results it shares. */
const sharedContext = {
  object: {
    data: { ref: "/input/ticket" },
    sharedAiResults: {
      object: { research: { ref: "/steps/research/output/result" } },
    },
  },
};

/** Step details on `write`, an AI task after `research` whose Context shares research's result. */
function writeTask() {
  const model = new StructuredCanvasAdapter();
  model.insert("llm", "root", undefined, {
    id: "research",
    profile: "assistant",
    prompt: "Find the facts.",
  });
  model.insert("llm", "root", undefined, {
    id: "write",
    profile: "assistant",
    prompt: "Write the answer.",
    context: sharedContext,
  });
  model.clearHistory();
  const host = {
    model,
    editingLocked: false,
    profile: null,
    catalogContracts: new Map(),
    decisionContracts: new Map(),
    actionVersions: [],
    diagnostics: null,
    diagnosticsDefinition: null,
    label: (kind: string) => kind,
    can: () => true,
    notify: () => undefined,
    refreshView: () => undefined,
    perform: (edit: () => void) => edit(),
    api: { request: async () => ({ features: [] }) },
  } as unknown as StepDetailsHost;
  const controller = new StepDetailsController(host);
  const session = new FormSession(host, controller, openRequest("write"), {
    confirm: async () => true,
    announce: () => undefined,
  });
  const field = (id: string) => {
    const state = session.state("parameters");
    const spec = [...state.fields, ...state.addable].find(
      (entry) => entry.spec.id === id,
    )?.spec;
    if (!spec) throw Error(`No ${id} field in the AI task's parameters.`);
    return spec;
  };
  const context = () =>
    (controller.step("write") as { context?: unknown }).context;
  return { session, field, context, controller };
}

describe("an AI task that shares earlier AI results", () => {
  it("keeps its shared context when its prompt is edited", () => {
    const task = writeTask();
    expect(task.session.typeText(task.field("prompt"), "Write it short.")).toBe(
      false,
    );
    expect(
      (task.controller.step("write") as { prompt?: unknown }).prompt,
    ).toEqual({ literal: "Write it short." });
    expect(task.context()).toEqual(sharedContext);
    expect(sharedAiResults(task.context())).toEqual(["research"]);
  });

  it("keeps the shared results when a row of its Context is edited", () => {
    const task = writeTask();
    const context = task.field("context");
    expect(
      task.session.setKeyed(context, (entries) =>
        entries.map(([key, value]) =>
          key === "data"
            ? [key, { mode: "mapped", expression: { ref: "/input/body" } }]
            : [key, value],
        ),
      ),
    ).toBe(true);
    expect(task.context()).toEqual({
      object: {
        data: { ref: "/input/body" },
        sharedAiResults: sharedContext.object.sharedAiResults,
      },
    });
    expect(sharedAiResults(task.context())).toEqual(["research"]);
  });
});
