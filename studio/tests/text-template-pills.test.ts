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
// A later step's field draws an earlier step with the icon the canvas gives
// it: a reference to a Text template shows the text cursor, not braces.
import "@angular/compiler";
import {
  ElementRef,
  Injector,
  runInInjectionContext,
  signal,
} from "@angular/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ConditionEditor } from "../src/app/designer/condition-editor";
import { loadKindRegistrations } from "../src/app/editor/ndv/kinds";
import { ConditionsField } from "../src/app/editor/ndv/params/conditions-field";
import { FormSession } from "../src/app/editor/ndv/params/form-session";
import { FormulaField } from "../src/app/editor/ndv/params/formula-field";
import { UrlField } from "../src/app/editor/ndv/params/url-field";
import { referenceView } from "../src/app/forms/ui/reference-combobox";
import { StepDetailsController } from "../src/app/editor/ndv/step-details-controller";
import type { StepDetailsHost } from "../src/app/editor/ndv/step-details-host";
import { openRequest } from "../src/app/editor/ndv/step-details-service";
import { StructuredCanvasAdapter } from "../src/app/model";

vi.hoisted(() =>
  vi.stubGlobal("document", {
    addEventListener: vi.fn(),
    documentElement: { style: {} },
  }),
);
afterAll(() => vi.unstubAllGlobals());
beforeAll(() => loadKindRegistrations());

function setup() {
  const model = new StructuredCanvasAdapter();
  model.insert("transform", "root", undefined, {
    id: "greeting",
    value: {
      op: {
        name: "concat",
        args: [{ literal: "Hello " }, { ref: "/input/name" }],
      },
    },
  });
  model.insert("transform", "root", undefined, {
    id: "tally",
    value: { object: { count: { literal: 1 } } },
  });
  model.insert("llm", "root", undefined, {
    id: "summarize",
    profile: "assistant",
    prompt: { ref: "/steps/greeting/output" },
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
  const session = new FormSession(
    host,
    controller,
    openRequest("summarize"),
    { confirm: async () => true, announce: () => undefined },
    () => true,
  );
  return { session, controller };
}

/** A field component of `type` on the AI task's Prompt, inside an injector. */
function field<T extends { session: unknown; spec: unknown }>(
  type: new () => T,
  { session, controller }: ReturnType<typeof setup>,
) {
  const injector = Injector.create({
    providers: [
      {
        provide: ElementRef,
        useValue: { nativeElement: { querySelectorAll: () => [] } },
      },
    ],
  });
  const made = runInInjectionContext(injector, () => new type());
  const spec = controller
    .parameters("summarize")
    .fields.find((item) => item.id === "prompt")!;
  made.session = signal(session) as never;
  made.spec = signal(spec) as never;
  return { made, spec, injector };
}

describe("a reference to a Text template", () => {
  it("draws the text cursor on a later step's pills, and each other step's own icon", () => {
    const { session } = setup();
    expect(session.stepIcon("greeting", "transform")).toBe("textTemplate");
    expect(session.stepIcon("tally", "transform")).toBe("transform");
    expect(session.stepIcon("gone", "transform")).toBe("transform");
    expect(session.stepIcon(undefined, undefined)).toBe("action");
  });

  it("shows the text cursor on a formula field's pill", () => {
    const { made, injector } = field(FormulaField, setup());
    expect(made.iconOf("/steps/greeting/output")).toBe("textTemplate");
    expect(made.iconOf("/steps/tally/output")).toBe("transform");
    injector.destroy();
  });

  it("heads a Text template's group in the data picker with the text cursor, its kind as the detail", () => {
    const { made, injector } = field(FormulaField, setup());
    const groups = referenceView(made.pickerOptions(), "").groups.map(
      ({ label, kind, detail }) => [label, kind, detail],
    );
    expect(groups).toContainEqual(["greeting", "textTemplate", "Transform"]);
    expect(groups).toContainEqual(["tally", "transform", "Transform"]);
    injector.destroy();
  });

  it("shows the text cursor on a URL placeholder's pill", () => {
    const fixture = setup();
    const { made, spec, injector } = field(UrlField, fixture);
    const session = fixture.session;
    vi.spyOn(session, "urlParts").mockReturnValue([spec]);
    expect(made.iconOf("/steps/greeting/output")).toBe("textTemplate");
    expect(made.iconOf("/steps/tally/output")).toBe("transform");
    injector.destroy();
  });

  it("heads a Text template's group with the text cursor in a condition row's data picker too", () => {
    const fixture = setup();
    const { spec, injector } = field(FormulaField, fixture);
    const icons = (
      entries: readonly { stepId?: string; stepIcon?: string }[],
    ) =>
      Object.fromEntries(
        entries
          .filter((entry) => entry.stepId)
          .map((entry) => [entry.stepId, entry.stepIcon]),
      );
    expect(icons(fixture.session.pickerScope(spec))).toEqual({
      greeting: "textTemplate",
      tally: "transform",
    });
    // The rows' editor reads the field's references (its constructor needs a view).
    const rows = { session: signal(fixture.session), spec: signal(spec) };
    expect(
      icons(
        ConditionsField.prototype.references.call(
          rows as unknown as ConditionsField,
        ),
      ),
    ).toEqual({ greeting: "textTemplate", tally: "transform" });
    injector.destroy();
  });

  it("draws the text cursor on a condition row's pill", () => {
    const fixture = setup();
    const { spec, injector } = field(FormulaField, fixture);
    const editor = runInInjectionContext(injector, () => new ConditionEditor());
    editor.references = fixture.session.pickerScope(spec);
    expect(editor.pillFor("/steps/greeting/output")?.icon).toBe("textTemplate");
    expect(editor.pillFor("/steps/tally/output")?.icon).toBe("transform");
    injector.destroy();
  });
});
