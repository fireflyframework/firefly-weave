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
// What a step can read after a text template or a joined list, offline, as
// the compiler's scope_at says it in the shared scope cases: their output is
// text, so the data picker shows Text and text functions accept it.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { checkFormula } from "../src/app/editor/formula/check";
import { parseFormula } from "../src/app/editor/formula/grammar";
import {
  referenceScope,
  stepOutputSchema,
  type ScopeEntry,
} from "../src/app/forms/core/scope";

const { cases } = JSON.parse(
  readFileSync(
    resolve(import.meta.dirname, "fixtures/language/scope.json"),
    "utf8",
  ),
) as {
  cases: {
    name: string;
    document: { spec: { inputSchema: Record<string, unknown> } };
    path: string;
    result: { found: boolean; entries: ScopeEntry[] };
  }[];
};
const text = cases.find(
  ({ name }) => name === "a text template's output is text",
)!;
const document = text.document;
const shown = (entry: ScopeEntry) => ({
  ref: entry.ref,
  source: entry.source,
  stepId: entry.stepId,
  stepKind: entry.stepKind,
  path: entry.path,
  label: entry.label,
  breadcrumb: entry.breadcrumb,
  schema: entry.schema,
  types: entry.types,
  typeLabel: entry.typeLabel,
  optional: entry.optional,
});
/** The same workflow with its first step's value replaced. */
const withValue = (value: unknown) => {
  const changed = structuredClone(document) as {
    spec: { steps: { value: unknown }[] };
  };
  changed.spec.steps[0]!.value = value;
  return changed;
};

describe("the output of text operators, as the compiler types it", () => {
  it("lists a text template and a joined list as Text in the data picker", () => {
    const scope = referenceScope(document, "notify-team", "/value");
    expect(scope.found).toBe(true);
    const steps = (entries: ScopeEntry[]) =>
      entries.filter((entry) => entry.source === "step").map(shown);
    expect(steps(scope.entries)).toEqual(steps(text.result.entries));
    expect(steps(scope.entries).map(({ typeLabel }) => typeLabel)).toEqual([
      "Text",
      "Text",
    ]);
  });

  it("types each operator's output: text operators as text, coalesce as any value, the rest as Yes/No", () => {
    const outputOf = (name: string, args: unknown[]) =>
      stepOutputSchema(withValue({ op: { name, args } }), "greeting");
    expect(
      outputOf("concat", [{ literal: "Hi " }, { ref: "/input/name" }]),
    ).toEqual({
      type: "string",
    });
    expect(
      outputOf("join", [{ ref: "/input/tags" }, { literal: ", " }]),
    ).toEqual({
      type: "string",
    });
    expect(
      outputOf("coalesce", [{ ref: "/input/name" }, { literal: "" }]),
    ).toEqual({});
    expect(outputOf("and", [{ literal: true }, { literal: false }])).toEqual({
      type: "boolean",
    });
  });

  it("lets a text function read a text template's output without a type warning", () => {
    const parsed = parseFormula('startsWith(steps.greeting.output, "Hi")', {
      features: ["text.concat", "text.join"],
      loops: [],
    });
    if (parsed.kind !== "ok") throw new Error("the formula should parse");
    const warnings = checkFormula(parsed.expression, {
      scope: referenceScope(document, "notify-team", "/value"),
      stepIds: new Set(["greeting", "tags-line", "notify-team"]),
      inputSchema: document.spec.inputSchema,
    });
    expect(warnings).toEqual([]);
  });
});
