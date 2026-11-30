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
import { ElementRef, Injector, runInInjectionContext } from "@angular/core";
import { afterAll, describe, expect, it, vi } from "vitest";
import { ParamField } from "../src/app/editor/ndv/params/param-field";

vi.hoisted(() =>
  vi.stubGlobal("document", {
    addEventListener: vi.fn(),
    // The formula editor reads this when step details load.
    documentElement: { style: {} },
  }),
);
afterAll(() => vi.unstubAllGlobals());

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
