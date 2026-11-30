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
// On a platform without text templates, a field that takes them says why
// `{{` stays text and why a saved template shows no result, with a link to
// update the platform. It says so only when it matters.
import "@angular/compiler";
import { Injector, runInInjectionContext, signal } from "@angular/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { formulaPreviews } from "../src/app/editor/formula/preview";
import { canonicalJson } from "../src/app/forms/core/json";
import { UPDATE_URL } from "../src/app/editor/ndv/issues";
import { loadKindRegistrations } from "../src/app/editor/ndv/kinds";
import { FormSession } from "../src/app/editor/ndv/params/form-session";
import { FormulaField } from "../src/app/editor/ndv/params/formula-field";
import { codeParts } from "../src/app/editor/ndv/params/param-field";
import { StepDetailsController } from "../src/app/editor/ndv/step-details-controller";
import type { StepDetailsHost } from "../src/app/editor/ndv/step-details-host";
import { openRequest } from "../src/app/editor/ndv/step-details-service";
import { StructuredCanvasAdapter } from "../src/app/model";

const opened: string[] = [];
vi.hoisted(() =>
  vi.stubGlobal("document", {
    addEventListener: vi.fn(),
    documentElement: { style: {} },
  }),
);
afterAll(() => vi.unstubAllGlobals());
beforeAll(() => {
  vi.stubGlobal("window", { open: (url: string) => opened.push(url) });
  return loadKindRegistrations();
});

const BRACES_REASON =
  "Text templates need a platform that supports them (text.concat). Runs use this text as typed, braces included.";
const CONCAT_REASON =
  "`concat` needs a platform that supports text templates (text.concat).";
const JOIN_REASON =
  "`join` needs a platform that supports joining lists (text.join).";
const op = (name: string, args: unknown[]) => ({ op: { name, args } });
const template = op("concat", [{ literal: "Hello " }, { ref: "/input/name" }]);
const literalTemplate = op("concat", [
  { literal: "Hello " },
  { literal: "Ada" },
]);

/** A human task whose Title holds `value`, on a platform listing `features` once loaded. */
function setup(
  value: unknown,
  step: {
    kind: string;
    id: string;
    key: string;
    field: string;
    /** A loop over the input's tags the step runs in. */
    loop?: string;
  } = {
    kind: "humanTask",
    id: "review",
    key: "title",
    field: "title",
  },
) {
  const model = new StructuredCanvasAdapter();
  if (step.loop)
    model.insert("forEach", "root", undefined, {
      id: step.loop,
      items: { ref: "/input/tags" },
    });
  model.insert(
    step.kind as never,
    step.loop ? `${step.loop}/body` : "root",
    undefined,
    { id: step.id, [step.key]: value },
  );
  model.clearHistory();
  const announced: string[] = [];
  let features: string[] = [];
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
    api: { request: async () => ({ features }) },
  } as unknown as {
    -readonly [K in keyof StepDetailsHost]: StepDetailsHost[K];
  };
  // The formula previews step details use in the app.
  const controller: StepDetailsController = new StepDetailsController(
    host,
    () => Date.now(),
    formulaPreviews(() => controller.previewData()),
  );
  const session = new FormSession(
    host,
    controller,
    openRequest(step.id),
    {
      confirm: async () => true,
      announce: (text) => announced.push(text),
    },
    () => true,
  );
  return {
    host,
    model,
    session,
    /** The field as the form shows it now: its spec follows the platform's features. */
    get spec() {
      return controller
        .parameters(step.id)
        .fields.find((field) => field.id === step.field)!;
    },
    announced,
    platform: async (listed: string[]) => {
      features = listed;
      await controller.loadFeatures();
    },
  };
}
/** The field's formula editor, as step details draw it, outside a view. */
function formulaField(f: ReturnType<typeof setup>) {
  const injector = Injector.create({ providers: [] });
  const made = runInInjectionContext(injector, () => new FormulaField());
  made.session = signal(f.session) as never;
  made.spec = signal(f.spec) as never;
  return { made, injector };
}
const reasonFor = async (value: unknown, features: string[]) => {
  const f = setup(value);
  await f.platform(features);
  return f.session.templateReason(f.spec);
};

describe("why a field can't fill text templates", () => {
  it("speaks only for a field that takes templates, never for a URL path", async () => {
    const f = setup({ literal: "Hi {{ name }}" });
    await f.platform([]);
    expect(f.session.templateReason(f.spec)).toBe(BRACES_REASON);
    expect(
      f.session.templateReason({ ...f.spec, templateCapable: false }),
    ).toBeNull();
    expect(
      f.session.templateReason({ ...f.spec, type: "urlTemplate" }),
    ).toBeNull();
  });

  it("says nothing until the platform's manifest has loaded", () => {
    const f = setup({ literal: "Hi {{ name }}" });
    expect(f.session.templateReason(f.spec)).toBeNull();
    expect(f.session.line(f.spec, null).text).not.toBe(BRACES_REASON);
  });

  it("says the braces stay as typed for {{ in a Fixed field, only without text.concat", async () => {
    expect(await reasonFor({ literal: "Hi {{ name }}" }, [])).toBe(
      BRACES_REASON,
    );
    expect(await reasonFor({ literal: "Hi {{ name }}" }, ["text.concat"])).toBe(
      null,
    );
    expect(await reasonFor({ literal: "Hi { name }" }, [])).toBeNull();
  });

  it("names the operator a saved formula needs, wherever it sits", async () => {
    expect(await reasonFor(template, [])).toBe(CONCAT_REASON);
    expect(
      await reasonFor(op("coalesce", [template, { literal: "" }]), []),
    ).toBe(CONCAT_REASON);
    expect(await reasonFor({ ref: "/input/name" }, [])).toBeNull();
    expect(
      await reasonFor(op("join", [{ ref: "/input/tags" }, { literal: ", " }]), [
        "text.concat",
      ]),
    ).toBe(JOIN_REASON);
    expect(await reasonFor(template, ["text.concat"])).toBeNull();
  });

  it("reads a saved formula inside a loop with the loop's own data", async () => {
    const item = { ref: "/loops/batch/item" };
    const f = setup(
      op("coalesce", [item, op("concat", [{ literal: "Hi " }, item])]),
      {
        kind: "humanTask",
        id: "review",
        key: "title",
        field: "title",
        loop: "batch",
      },
    );
    await f.platform([]);
    expect(f.session.templateReason(f.spec)).toBe(CONCAT_REASON);
  });

  it("leaves other problems of a saved formula to the formula's own messages", async () => {
    // A loop's data read outside the loop fails first, with its own message.
    expect(
      await reasonFor(
        op("coalesce", [{ ref: "/loops/batch/item" }, template]),
        [],
      ),
    ).toBeNull();
  });
});

describe("the line under a field that takes text templates", () => {
  it("shows function names in code, never the backticks", () => {
    expect(codeParts(CONCAT_REASON)).toEqual([
      "",
      "concat",
      " needs a platform that supports text templates (text.concat).",
    ]);
    expect(codeParts(BRACES_REASON)).toEqual([BRACES_REASON]);
  });

  it("shows a saved template's reason with Update the platform in place of its result, only on an older platform", async () => {
    const older = setup(literalTemplate);
    await older.platform([]);
    const line = older.session.line(older.spec, null);
    expect(line).toMatchObject({
      kind: "warning",
      text: CONCAT_REASON,
      fixLabel: "Update the platform",
    });
    line.fix!();
    expect(opened.at(-1)).toBe(UPDATE_URL);
    const current = setup(literalTemplate);
    await current.platform(["text.concat", "text.join"]);
    expect(current.session.line(current.spec, null)).toMatchObject({
      kind: "preview",
      text: "= Hello Ada",
    });
  });

  it("lets a compiler message placed on the field speak first", async () => {
    const f = setup(literalTemplate);
    f.host.diagnostics = {
      validationOk: false,
      errorCount: 1,
      partial: true,
      diagnostics: [
        {
          code: "WV-COMP-TYPE_MISMATCH",
          severity: "error",
          message: "title is a string",
          path: "/spec/steps/0/title",
        },
      ],
    } as never;
    f.host.diagnosticsDefinition = f.model.definition;
    await f.platform([]);
    expect(f.session.templateReason(f.spec)).toBe(CONCAT_REASON);
    const line = f.session.line(f.spec, null);
    expect(line.kind).toBe("error");
    expect(line.text).toBe(
      "This value's type doesn't match what the field expects.",
    );
  });

  it("hints how to add data under an empty Text template, only on a platform with text templates", async () => {
    const empty = op("concat", [{ literal: "" }]);
    const textTemplate = {
      kind: "transform",
      id: "text-template",
      key: "value",
      field: "value-text",
    };
    const current = setup(empty, textTemplate);
    await current.platform(["text.concat", "text.join"]);
    expect(current.session.line(current.spec, null)).toEqual({
      kind: "hint",
      text: "Type the text. Type {{ to insert data from earlier steps.",
    });
    const older = setup(empty, textTemplate);
    await older.platform([]);
    expect(older.session.line(older.spec, null)).toMatchObject({
      kind: "warning",
      text: CONCAT_REASON,
    });
  });

  it("keeps the hint to an empty Text field: filled text and a template without test data show none", async () => {
    const textTemplate = {
      kind: "transform",
      id: "text-template",
      key: "value",
      field: "value-text",
    };
    for (const value of [
      { literal: "Hi" },
      template,
      op("concat", [{ literal: "Hi " }, { literal: "" }]),
      // Empty text before data is still text to show.
      op("concat", [{ literal: "" }, { ref: "/input/name" }]),
    ]) {
      const filled = setup(value, textTemplate);
      await filled.platform(["text.concat", "text.join"]);
      expect(filled.session.line(filled.spec, null).text).not.toBe(
        "Type the text. Type {{ to insert data from earlier steps.",
      );
    }
    const older = setup(op("concat", [{ literal: "" }]), textTemplate);
    await older.platform([]);
    expect(older.spec.hint).toBeUndefined();
    const plain = setup(op("concat", [{ literal: "" }]), textTemplate);
    await plain.platform(["text.concat"]);
    expect(plain.session.line(plain.spec, null)).toEqual({
      kind: "hint",
      text: "Type the text. Type {{ to insert data from earlier steps.",
    });
  });

  it("hints under the empty Text field without changing the field once text is typed, so typing goes on", async () => {
    const textTemplate = {
      kind: "transform",
      id: "text-template",
      key: "value",
      field: "value-text",
    };
    const empty = setup(op("concat", [{ literal: "" }]), textTemplate);
    await empty.platform(["text.concat", "text.join"]);
    expect(empty.session.line(empty.spec, null).text).toBe(
      "Type the text. Type {{ to insert data from earlier steps.",
    );
    const typed = setup(template, textTemplate);
    await typed.platform(["text.concat", "text.join"]);
    expect(canonicalJson(typed.spec)).toBe(canonicalJson(empty.spec));
  });

  it("keeps the Text field's line empty while the field is edited, and gives the hint back at rest", async () => {
    const textTemplate = {
      kind: "transform",
      id: "text-template",
      key: "value",
      field: "value-text",
    };
    const none = { kind: "none", text: "" };
    // Emptied by select-all and Backspace: the Result panel speaks, not the hint.
    const empty = setup(op("concat", [{ literal: "" }]), textTemplate);
    await empty.platform(["text.concat", "text.join"]);
    empty.session.focusFormula(empty.spec);
    expect(empty.session.line(empty.spec, null)).toEqual(none);
    empty.session.leaveFormula(empty.spec);
    expect(empty.session.line(empty.spec, null)).toEqual({
      kind: "hint",
      text: "Type the text. Type {{ to insert data from earlier steps.",
    });
    // Holding a whole template: its result shows in the Result panel only.
    const filled = setup(literalTemplate, textTemplate);
    await filled.platform(["text.concat", "text.join"]);
    filled.session.focusFormula(filled.spec);
    expect(filled.session.line(filled.spec, null)).toEqual(none);
    filled.session.leaveFormula(filled.spec);
    expect(filled.session.line(filled.spec, null)).toMatchObject({
      kind: "preview",
      text: "= Hello Ada",
    });
  });

  it("is announced once each time it appears while the person types, and says when it appeared", async () => {
    const f = setup({ literal: "" });
    await f.platform([]);
    const appeared = ["Hi {", "Hi {{", "Hi {{ name", "Hi ", "Hi {{"].map(
      (text) => f.session.typeText(f.spec, text),
    );
    // The field scrolls its line into view each time the reason appears.
    expect(appeared).toEqual([false, true, false, false, true]);
    expect(f.announced).toEqual([BRACES_REASON, BRACES_REASON]);
    expect(f.session.read(f.spec)).toEqual({ mode: "fixed", value: "Hi {{" });
    expect(f.session.line(f.spec, null)).toMatchObject({
      kind: "warning",
      text: BRACES_REASON,
      fixLabel: "Update the platform",
    });
  });
});

describe("the Result panel while a saved template is edited", () => {
  it("says on an older platform why there is no result, as the line does, never a value", async () => {
    const older = setup(literalTemplate);
    await older.platform([]);
    const concat = formulaField(older);
    expect(concat.made.resultPreview()).toEqual({
      ok: false,
      error: { code: "WV-FORMULA-TEMPLATE", message: CONCAT_REASON },
    });
    concat.injector.destroy();
    const joined = setup(
      op("join", [{ ref: "/input/tags" }, { literal: ", " }]),
    );
    await joined.platform(["text.concat"]);
    const join = formulaField(joined);
    expect(join.made.resultPreview()).toEqual({
      ok: false,
      error: { code: "WV-FORMULA-TEMPLATE", message: JOIN_REASON },
    });
    join.injector.destroy();
    const current = setup(literalTemplate);
    await current.platform(["text.concat", "text.join"]);
    const shown = formulaField(current);
    expect(shown.made.resultPreview()).toMatchObject({
      ok: true,
      value: "Hello Ada",
    });
    shown.injector.destroy();
  });

  it("leaves the reason to the Not applied line once the person types, so it shows once", async () => {
    const older = setup(literalTemplate);
    await older.platform([]);
    const { made, injector } = formulaField(older);
    expect(made.resultPreview()?.error?.message).toBe(CONCAT_REASON);
    made.typed('concat("Hi ", "Ada")');
    expect(made.heldText()?.message).toBe(CONCAT_REASON);
    expect(made.resultPreview()?.error?.message).toBe(
      "No result until the formula applies.",
    );
    injector.destroy();
  });
});
