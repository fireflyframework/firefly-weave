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
import { describe, it, expect } from "vitest";
import { ExpressionEditor, PropertyValue } from "../src/app/property-grid";
import { TaskForm } from "../src/app/task-form";
import { fieldsOf } from "../src/app/forms/core/resolve";
it("mapped expression unchanged key keeps its field", () => {
  const editor = new ExpressionEditor();
  editor.value = { object: { keep: { literal: 1 } } };
  editor.ngOnChanges();
  editor.rename("keep", "keep");
  expect(editor.current).toEqual({ object: { keep: { literal: 1 } } });
});

describe("guided expression sources", () => {
  it("keeps null as a valid alternative to a fixed value", () => {
    const editor = new ExpressionEditor();
    editor.expectedSchema = {
      anyOf: [{ const: "approved" }, { type: "null" }],
    };
    editor.value = { literal: null };
    editor.ngOnChanges();
    expect(editor.literalTypes).toEqual(["string", "null"]);
    expect(editor.sourceWarning).toBe("");
  });

  it("uses the value schema for typed maps without overriding named fields", () => {
    const editor = new ExpressionEditor();
    editor.expectedSchema = {
      type: "object",
      properties: { attempts: { type: "integer" } },
      additionalProperties: { type: "string" },
    };
    editor.value = { literal: { attempts: 1, city: "Austin" } };
    editor.ngOnChanges();
    expect(editor.childSchema("city")).toEqual({ type: "string" });
    expect(editor.childSchema("attempts")).toEqual({ type: "integer" });
  });

  it.each([
    ["number", 0],
    ["boolean", false],
    ["object", {}],
    ["array", []],
  ])("starts new %s list items with the expected type", (type, initial) => {
    for (const mode of ["literal", "array"]) {
      const editor = new ExpressionEditor();
      editor.expectedSchema = { type: "array", items: { type } };
      editor.value = {
        [mode]: mode === "literal" ? ["preserve"] : [{ literal: "preserve" }],
      };
      editor.ngOnChanges();
      editor.add();
      expect(editor.current).toEqual({
        [mode]:
          mode === "literal"
            ? ["preserve", initial]
            : [{ literal: "preserve" }, { literal: initial }],
      });
    }
  });

  it("passes nullable field metadata and nested references into a formula", () => {
    const root = {
      type: "object",
      $defs: { Name: { const: "approved" } },
      properties: {
        result: {
          anyOf: [
            { type: "object", properties: { name: { $ref: "#/$defs/Name" } } },
            { type: "null" },
          ],
        },
      },
    };
    const field = fieldsOf(root)[0];
    const editor = new ExpressionEditor();
    const inputs = TaskForm.prototype.formulaSchema(field);
    editor.expectedSchema = inputs.expectedSchema;
    editor.schemaRoot = inputs.schemaRoot;
    editor.value = { literal: null };
    editor.ngOnChanges();
    expect(editor.sourceWarning).toBe("");
    editor.value = { literal: { name: "approved" } };
    editor.ngOnChanges();
    const child = new ExpressionEditor();
    child.expectedSchema = editor.childSchema("name");
    child.schemaRoot = editor.schemaRoot;
    expect(child.literalTypes).toEqual(["string"]);
  });

  it("preserves nullable scalar choices and resolves nested schema references", () => {
    const editor = new ExpressionEditor();
    editor.expectedSchema = { type: ["string", "null"] };
    editor.value = { literal: null };
    editor.ngOnChanges();
    expect(editor.literalTypes).toEqual(["string", "null"]);
    expect(editor.sourceWarning).toBe("");
    editor.expectedSchema = {
      type: "object",
      $defs: { Name: { type: "string" } },
      properties: { name: { $ref: "#/$defs/Name" } },
    };
    editor.value = { literal: { name: "Kept" } };
    editor.ngOnChanges();
    const child = new ExpressionEditor();
    child.expectedSchema = editor.childSchema("name");
    child.schemaRoot = editor.expectedSchema;
    expect(child.literalTypes).toEqual(["string"]);
    child.expectedSchema = {
      anyOf: [{ $ref: "#/$defs/Name" }, { type: "null" }],
    };
    expect(child.literalTypes).toEqual(["string", "null"]);
    child.expectedSchema = {
      anyOf: [{ $ref: "#/$defs/Name" }, { $ref: "#/$defs/OtherName" }],
    };
    child.schemaRoot = {
      $defs: { Name: { type: "string" }, OtherName: { type: "string" } },
    };
    expect(child.literalTypes).toEqual(["string"]);
    editor.value = { op: { name: "and", args: [{ literal: true }] } };
    editor.ngOnChanges();
    expect(editor.childSchema("0")).toEqual({ type: "boolean" });
  });
  it("lets authors repair an imported scalar with the receiving field's type", () => {
    const value = new PropertyValue();
    value.value = 12;
    value.allowedTypes = ["string"];
    value.ngOnChanges();
    expect(value.typeOptions.map((item) => item.value)).toEqual([
      "string",
      "number",
    ]);
    const editor = new ExpressionEditor();
    editor.expectedSchema = { type: "string" };
    editor.value = { literal: 12 };
    editor.ngOnChanges();
    expect(editor.sourceWarning).toContain("Text");
    expect(editor.literalTypes).toEqual(["string"]);
  });
  it("offers only text-producing sources and formulas for a prompt", () => {
    const editor = new ExpressionEditor();
    editor.expectedSchema = { type: "string" };
    editor.value = { literal: "Summarize the request" };
    editor.ngOnChanges();
    expect(editor.modes.map((mode) => mode.value)).toEqual([
      "literal",
      "ref",
      "op",
    ]);
    expect(editor.formulaOptions.map((option) => option.value)).toEqual([
      "coalesce",
    ]);
    editor.setMode("array");
    expect(editor.current).toEqual(editor.value);
  });

  it("builds objects and lists without offering an unrelated scalar source", () => {
    const editor = new ExpressionEditor();
    editor.expectedSchema = { type: "object" };
    editor.value = { literal: {} };
    editor.ngOnChanges();
    expect(editor.modes.map((mode) => mode.value)).toEqual([
      "ref",
      "op",
      "object",
    ]);
    editor.expectedSchema = { type: "array", items: { type: "string" } };
    editor.value = { literal: [] };
    editor.ngOnChanges();
    expect(editor.modes.map((mode) => mode.value)).toEqual([
      "ref",
      "op",
      "array",
    ]);
    expect(editor.childSchema("0")).toEqual({ type: "string" });
  });

  it("preserves an imported incompatible expression and explains how to repair it", () => {
    const editor = new ExpressionEditor();
    editor.expectedSchema = { type: "string" };
    editor.value = { array: [{ literal: "keep me" }] };
    editor.ngOnChanges();
    expect(editor.current).toEqual(editor.value);
    expect(editor.modes.some((mode) => mode.value === "array")).toBe(true);
    expect(editor.sourceWarning).toContain("Text");
    editor.setMode("literal");
    expect(editor.modes.some((mode) => mode.value === "array")).toBe(false);
  });

  it("keeps all sources for untyped context and comparison formulas for conditions", () => {
    const editor = new ExpressionEditor();
    editor.value = { literal: "" };
    editor.ngOnChanges();
    expect(editor.modes).toHaveLength(5);
    editor.expectedSchema = { type: "boolean" };
    expect(editor.formulaOptions.map((option) => option.value)).toContain(
      "notContains",
    );
    expect(editor.modeHelp).toContain("same");
  });
});

it("mapped object rename preserves reserved Unicode-capable JSON keys", () => {
  const editor = new ExpressionEditor();
  editor.value = { object: { customer: { literal: 1 } } };
  editor.ngOnChanges();
  editor.rename("customer", "__proto__");
  const body = editor.current["object"] as Record<string, unknown>;
  expect(Object.hasOwn(body, "__proto__")).toBe(true);
  expect(JSON.stringify(editor.current)).toBe(
    '{"object":{"__proto__":{"literal":1}}}',
  );
});

it("a colliding mapped key stays invalid when a sibling changes", () => {
  const editor = new ExpressionEditor();
  editor.value = {
    object: { first: { literal: 1 }, second: { literal: 2 } },
  };
  editor.ngOnChanges();
  const validity: boolean[] = [];
  const emitted: unknown[] = [];
  editor.validityChange.subscribe((v) => validity.push(v));
  editor.valueChange.subscribe((v) => emitted.push(v));
  editor.rename("first", "second");
  expect(validity.at(-1)).toBe(false);
  editor.update("second", { literal: 3 });
  expect(validity.at(-1)).toBe(false);
  expect(emitted).toHaveLength(0);
  expect(editor.error).toBe("Use a unique nonempty key.");
  editor.rename("first", "third");
  expect(validity.at(-1)).toBe(true);
  expect(emitted.at(-1)).toEqual({
    object: { third: { literal: 1 }, second: { literal: 3 } },
  });
});

it("an echoed value keeps local validity; an external change resets it", () => {
  const editor = new ExpressionEditor();
  editor.value = { object: { a: { literal: 1 } } };
  editor.ngOnChanges();
  editor.childValidity("a", false);
  const generation = editor.generation;
  editor.value = structuredClone(editor.value);
  editor.ngOnChanges();
  expect(editor.invalid.has("a")).toBe(true);
  expect(editor.generation).toBe(generation);
  editor.value = { object: { b: { literal: 2 } } };
  editor.ngOnChanges();
  expect(editor.invalid.size).toBe(0);
  expect(editor.generation).toBe(generation + 1);
});

it("switching from Fields to a typed value and back from Data keeps that value", () => {
  const editor = new ExpressionEditor();
  editor.value = { literal: {} };
  editor.ngOnChanges();
  editor.setMode("literal");
  editor.replaceBody("kept text");
  editor.setMode("ref");
  editor.setMode("literal");
  expect(editor.current).toEqual({ literal: "kept text" });
});

it("editing a literal list keeps literals plain and encodes data as an expression", () => {
  const editor = new ExpressionEditor();
  editor.value = { literal: [{ amount: 7 }, "kept"] };
  editor.ngOnChanges();
  editor.update("0", { literal: { amount: 9 } });
  expect(editor.current).toEqual({ literal: [{ amount: 9 }, "kept"] });
  editor.update("0", { ref: "/input/amount" });
  expect(editor.current).toEqual({
    array: [{ ref: "/input/amount" }, { literal: "kept" }],
  });
});
