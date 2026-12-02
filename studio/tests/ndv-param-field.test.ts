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
import "@angular/compiler";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import {
  ElementRef,
  Injector,
  runInInjectionContext,
  signal,
} from "@angular/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ParamField } from "../src/app/editor/ndv/params/param-field";
import { FormSession } from "../src/app/editor/ndv/params/form-session";
import { loadKindRegistrations } from "../src/app/editor/ndv/kinds";
import { StepDetailsController } from "../src/app/editor/ndv/step-details-controller";
import { openRequest } from "../src/app/editor/ndv/step-details-service";
import type { StepDetailsHost } from "../src/app/editor/ndv/step-details-host";
import { StructuredCanvasAdapter, type Workflow } from "../src/app/model";

vi.hoisted(() =>
  vi.stubGlobal("document", {
    addEventListener: vi.fn(),
    // The formula editor reads this when step details load.
    documentElement: { style: {} },
  }),
);
afterAll(() => vi.unstubAllGlobals());
beforeAll(() => loadKindRegistrations());

describe("a parameter field outside a rendered view", () => {
  it("builds without a change detection scheduler", () => {
    const injector = Injector.create({
      providers: [{ provide: ElementRef, useValue: new ElementRef({}) }],
    });
    try {
      expect(() =>
        runInInjectionContext(injector, () => new ParamField()),
      ).not.toThrow();
    } finally {
      injector.destroy();
    }
  });
});

/** The Error code field of a fail step whose stored code is `code`. */
function errorCodeField(code: string) {
  const model = new StructuredCanvasAdapter();
  model.replace(
    parse(
      readFileSync(
        new URL("./fixtures/step-details.yaml", import.meta.url),
        "utf8",
      ),
    ) as Workflow,
  );
  const host = {
    model,
    perform: (edit: () => void) => edit(),
    notify: () => undefined,
    catalogContracts: new Map(),
    decisionContracts: new Map(),
    actionVersions: [],
    label: (kind: string) => kind,
    editingLocked: false,
    profile: null,
    api: {} as never,
    diagnostics: null,
    diagnosticsDefinition: null,
    can: () => true,
    refreshView: () => undefined,
  } as unknown as StepDetailsHost;
  const controller = new StepDetailsController(host);
  model.update(
    "reject-order",
    JSON.stringify({ ...controller.step("reject-order"), code }),
  );
  const session = new FormSession(
    host,
    controller,
    openRequest("reject-order"),
    { confirm: async () => true, announce: () => undefined },
  );
  const entry = session
    .state("parameters")
    .fields.find((field) => field.spec.id === "code")!;
  const injector = Injector.create({
    providers: [{ provide: ElementRef, useValue: new ElementRef({}) }],
  });
  const field = runInInjectionContext(injector, () => new ParamField());
  field.session = signal(session) as never;
  field.spec = signal(entry.spec) as never;
  field.entry = signal(entry) as never;
  // The box as the browser holds it: what is shown, then what is typed.
  const box = { value: code };
  const stored = () =>
    (controller.step("reject-order") as { code?: unknown }).code;
  return { field, box, stored, injector };
}

describe("an identifier field", () => {
  it("leaves a stored code that isn't an ID as it is when the box is left untouched", () => {
    const f = errorCodeField("not valid!");
    f.field.identifierLeft({ target: f.box } as unknown as Event);
    expect(f.stored()).toBe("not valid!");
    expect(f.box.value).toBe("not valid!");
    f.injector.destroy();
  });

  it("stores typed text as an ID when the box is left", () => {
    const f = errorCodeField("order-rejected");
    f.box.value = "Order Not Found!";
    f.field.text({ target: f.box } as unknown as Event);
    f.field.identifierLeft({ target: f.box } as unknown as Event);
    expect(f.stored()).toBe("order-not-found");
    expect(f.box.value).toBe("order-not-found");
    f.injector.destroy();
  });

  it("leaves the stored code when the text typed ends as it was", () => {
    const f = errorCodeField("not valid!");
    f.box.value = "not valid!!";
    f.field.text({ target: f.box } as unknown as Event);
    f.box.value = "not valid!";
    f.field.text({ target: f.box } as unknown as Event);
    f.field.identifierLeft({ target: f.box } as unknown as Event);
    expect(f.stored()).toBe("not valid!");
    f.injector.destroy();
  });
});
