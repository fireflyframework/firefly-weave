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
// A group's "+ <label>" button goes away once its field shows: focus moves
// into that field, so a keyboard user doesn't start again from the page.
import "@angular/compiler";
import {
  ElementRef,
  Injector,
  runInInjectionContext,
  signal,
} from "@angular/core";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { loadKindRegistrations } from "../src/app/editor/ndv/kinds";
import { FieldsField } from "../src/app/editor/ndv/params/fields-field";
import { FormSession } from "../src/app/editor/ndv/params/form-session";
import { StepDetailsController } from "../src/app/editor/ndv/step-details-controller";
import { openRequest } from "../src/app/editor/ndv/step-details-service";
import type { StepDetailsHost } from "../src/app/editor/ndv/step-details-host";
import { StructuredCanvasAdapter } from "../src/app/model";

const page = vi.hoisted(() => {
  const page = { activeElement: null as unknown };
  vi.stubGlobal("document", {
    addEventListener: vi.fn(),
    // The formula editor reads this when step details load.
    documentElement: { style: {} },
    get activeElement() {
      return page.activeElement;
    },
  });
  vi.stubGlobal("getComputedStyle", () => ({ visibility: "visible" }));
  vi.stubGlobal("HTMLInputElement", class {});
  // As the browser escapes: every character outside an identifier.
  vi.stubGlobal("CSS", {
    escape: (text: string) => text.replace(/[^\w-]/g, "\\$&"),
  });
  return page;
});
afterAll(() => vi.unstubAllGlobals());
beforeAll(() => loadKindRegistrations());
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/**
 * A control as the browser draws it: shown, enabled, and focusable; `inside`
 * names the part of a field it sits in (its label row, its tools).
 */
function control(name: string, inside = "") {
  const element = {
    name,
    matches: () => false,
    closest: (selector: string) =>
      inside && selector.split(",").some((part) => part.trim() === inside)
        ? {}
        : null,
    getClientRects: () => [{}],
    focus: () => {
      page.activeElement = element;
    },
  };
  return element;
}

/** Step details on a new Decision, its Paths group drawn by a FieldsField. */
function newDecision() {
  const model = new StructuredCanvasAdapter();
  model.insert("switch", "root", undefined, { id: "decision-1" });
  model.clearHistory();
  const announced: string[] = [];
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
  const session = new FormSession(host, controller, openRequest("decision-1"), {
    confirm: async () => true,
    announce: (text) => announced.push(text),
  });
  const paths = session
    .state("parameters")
    .fields.find((entry) => entry.spec.id === "paths")!.spec;
  // What the group draws once a field shows: each field's controls by the
  // field's data-param and data-param-path.
  const drawn = new Map<string, ReturnType<typeof control>[]>();
  const selectors: string[] = [];
  const root = {
    isConnected: true,
    querySelector: (selector: string) => {
      selectors.push(selector);
      const match =
        /^\[data-param="([^"]+)"\]\[data-param-path="(.+)"\] \.param-control$/.exec(
          selector,
        );
      const controls = match
        ? drawn.get(
            `${match[1].replace(/\\(.)/g, "$1")} ${match[2].replace(/\\(.)/g, "$1")}`,
          )
        : undefined;
      return controls ? { querySelectorAll: () => controls } : null;
    },
  };
  const injector = Injector.create({
    providers: [{ provide: ElementRef, useValue: new ElementRef(root) }],
  });
  const group = runInInjectionContext(injector, () => new FieldsField());
  group.session = signal(session) as never;
  group.spec = signal(paths) as never;
  return { session, paths, group, drawn, selectors, announced, injector };
}

describe("a group's add button", () => {
  it("moves focus into the paths it adds to a new Decision", () => {
    const d = newDecision();
    const cases = d.session
      .children(d.paths)
      .collapsed.find((child) => child.id === "cases")!;
    expect(cases.label).toBe("Paths");
    // The Paths button had focus; pressing it removes it from the page.
    page.activeElement = null;
    // The first path's own menu comes first in the page; then its condition.
    const condition = control("first condition");
    d.drawn.set(`cases ${JSON.stringify(cases.path)}`, [
      control("Field menu for Path", ".param-tools"),
      control("Path", ".param-label-row"),
      condition,
    ]);
    d.group.expand(cases);
    expect(
      d.session.children(d.paths).shown.map((entry) => entry.spec.id),
    ).toContain("cases");
    vi.runAllTimers();
    expect(page.activeElement).toBe(condition);
    expect(d.announced).toEqual(["Added Paths."]);
    d.injector.destroy();
  });

  it("leaves focus where the person moved it before the field showed", () => {
    const d = newDecision();
    const cases = d.session
      .children(d.paths)
      .collapsed.find((child) => child.id === "cases")!;
    const button = { isConnected: true };
    page.activeElement = button;
    d.drawn.set(`cases ${JSON.stringify(cases.path)}`, [control("condition")]);
    d.group.expand(cases);
    const elsewhere = control("another field");
    page.activeElement = elsewhere;
    vi.runAllTimers();
    expect(page.activeElement).toBe(elsewhere);
    d.injector.destroy();
  });
});
