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
// The unit chosen beside a duration's amount stays chosen once the box is
// left, even when the amount typed doesn't apply: the next amount is read in
// that unit, never in the unit a stored value of zero would split into.
import "@angular/compiler";
import {
  ElementRef,
  Injector,
  runInInjectionContext,
  signal,
} from "@angular/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadKindRegistrations } from "../src/app/editor/ndv/kinds";
import { FormSession } from "../src/app/editor/ndv/params/form-session";
import { ParamField } from "../src/app/editor/ndv/params/param-field";
import type { ParamSpec } from "../src/app/editor/ndv/registry";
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

function waitStep() {
  const model = new StructuredCanvasAdapter();
  model.insert("wait", "root", undefined, {
    id: "pause",
    durationSeconds: 60,
  });
  model.clearHistory();
  const host = {
    model,
    editingLocked: false,
    profile: null,
    stepDataScope: "account-a",
    catalogContracts: new Map(),
    decisionContracts: new Map(),
    actionVersions: [],
    diagnostics: null,
    diagnosticsDefinition: null,
    contractIssues: [],
    label: (kind: string) => kind,
    can: () => true,
    notify: () => undefined,
    refreshView: () => undefined,
    perform: (edit: () => void) => edit(),
    api: { request: async () => ({ features: [] }) },
  } as unknown as StepDetailsHost;
  let clock = 1000;
  const controller = new StepDetailsController(host, () => (clock += 700));
  const open = () =>
    new FormSession(host, controller, openRequest("pause", {}), {
      confirm: async () => true,
      announce: () => undefined,
    });
  const stored = () =>
    (
      model.nodes()[0].step as {
        durationSeconds?: unknown;
      }
    ).durationSeconds;
  return { open, stored };
}

/** The Wait for field of a fresh field component on a session. */
function waitField(session: FormSession): ParamField {
  const injector = Injector.create({
    providers: [{ provide: ElementRef, useValue: new ElementRef({}) }],
  });
  const field = runInInjectionContext(injector, () => new ParamField());
  const spec = session.placedSpecs().find((p) => p.spec.id === "duration")!
    .spec as ParamSpec;
  field.session = signal(session) as never;
  field.spec = signal(spec) as never;
  field.entry = signal({
    spec,
    option: false,
    readOnly: null,
    disabled: null,
  }) as never;
  return field;
}

/** What the person does: an amount typed with the unit shown beside it, then the box left. */
function typeAndLeave(field: ParamField, amount: string) {
  field.duration(amount, field.durationParts().unit);
  field.left();
}

describe("the unit chosen beside a duration", () => {
  it("stays chosen after an amount below the minimum, so 90 is stored as 90 seconds", () => {
    const step = waitStep();
    const field = waitField(step.open());
    expect(field.durationParts()).toEqual({ amount: "1", unit: "minutes" });
    // Seconds chosen beside the 1 the box shows.
    field.duration("1", "seconds");
    typeAndLeave(field, "0");
    expect(field.durationParts().unit).toBe("seconds");
    typeAndLeave(field, "90");
    expect(step.stored()).toBe(90);
  });
  it("stays chosen when step details draw the field again", () => {
    const step = waitStep();
    const session = step.open();
    const first = waitField(session);
    first.duration("1", "seconds");
    typeAndLeave(first, "0");
    const again = waitField(session);
    expect(again.durationParts()).toEqual({ amount: "0", unit: "seconds" });
    typeAndLeave(again, "90");
    expect(step.stored()).toBe(90);
  });
});
