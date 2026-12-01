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
// What a field can read after an AI agent and inside one, offline, as the
// compiler's scope_at says it in the shared scope cases: the agent's result
// fields, usage, last text, turns, why it stopped and its model.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { locateDiagnostic } from "../src/app/designer/diagnostic-location";
import { referenceScope, stepOutputSchema } from "../src/app/forms/core/scope";

interface Entry {
  ref: string;
  source: string;
  stepId?: string;
  label: string;
  breadcrumb: string;
  schema: unknown;
  types: string[];
  typeLabel: string;
  optional: boolean;
}
const { cases } = JSON.parse(
  readFileSync(
    resolve(import.meta.dirname, "fixtures/language/scope.json"),
    "utf8",
  ),
) as {
  cases: {
    name: string;
    document: unknown;
    path: string;
    result: { found: boolean; evaluated: boolean; entries: Entry[] };
  }[];
};
const agents = cases.filter(({ document }) =>
  /"kind": ?"agent"/.test(JSON.stringify(document)),
);
const shown = ({
  ref,
  source,
  stepId,
  label,
  breadcrumb,
  types,
  typeLabel,
  optional,
}: Entry) => ({
  ref,
  source,
  stepId,
  label,
  breadcrumb,
  types,
  typeLabel,
  optional,
});

describe("the data an AI agent gives and reads, as the compiler offers it", () => {
  it("has the shared cases to compare", () => {
    expect(agents.map(({ name }) => name)).toEqual([
      "after an AI agent, its result fields, usage, text, turns, why it stopped and its model",
      "an AI agent without its model settings returns any value",
      "an AI agent's prompt in a loop sees the current item",
    ]);
  });
  for (const { name, document, path, result } of agents)
    it(name, () => {
      const at = locateDiagnostic(path, document);
      expect(at.exact).toBe(true);
      const scope = referenceScope(document, at.stepId, at.fieldPath);
      expect([scope.found, scope.evaluated]).toEqual([
        result.found,
        result.evaluated,
      ]);
      // Loops' items and positions come from the Studio host, not offline.
      expect(scope.entries.map((entry) => shown(entry as Entry))).toEqual(
        result.entries
          .filter(({ source }) => source !== "item" && source !== "index")
          .map(shown),
      );
    });
  it("infers the agent's output schema as the compiler does", () => {
    const [after] = agents;
    const output = after.result.entries.find(
      (entry) => entry.ref === "/steps/assistant/output",
    )!;
    expect(stepOutputSchema(after.document, "assistant")).toEqual(
      output.schema,
    );
  });
});
