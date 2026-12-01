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
// An action input whose type is a nullable $ref keeps its formula when the
// action's contract loads after step details open: no error, no rewrite.
import { test, expect } from "@playwright/test";
import { parse } from "yaml";
import { openStepFixture, yamlFile } from "./step-details-po";
import { connected, sourceText, workerAction } from "./support";

const nullableInput = yamlFile(
  "nullable-input.yaml",
  `apiVersion: weave/v1alpha1
kind: Workflow
metadata: {name: nullable-input, version: 1.0.0}
spec:
  inputSchema: {type: object}
  outputSchema: {}
  steps:
    - id: lookup
      kind: action
      uses: crm.lookup@2.0.0
      with:
        object:
          customer: {op: {name: coalesce, args: [{literal: null}, {literal: fallback}]}}
  output: {literal: {}}
`,
);

for (const width of [1440, 600]) {
  test(`nullable action formulas retain their field type through lazy loading at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    let exported = 0;
    const details = await openStepFixture(page, nullableInput, async (p) => {
      const result = await connected(p);
      await p.route("**/actions/a2/export", (route) => {
        exported++;
        return route.fulfill({
          json: {
            id: "a2",
            document: {
              ...workerAction,
              spec: {
                ...workerAction.spec,
                inputSchema: {
                  type: "object",
                  $defs: { Customer: { type: ["string", "null"] } },
                  properties: {
                    customer: { $ref: "#/$defs/Customer", title: "Customer" },
                  },
                },
              },
            },
          },
        });
      });
      return result;
    });
    const before = parse(await sourceText(page)).spec.steps[0].with;
    await details.open("lookup");
    await expect.poll(() => exported).toBeGreaterThan(0);
    const customer = details
      .topFields()
      .filter({ hasText: "Customer" })
      .first();
    await expect(customer).toBeVisible();
    await expect(customer.locator('[aria-invalid="true"]')).toHaveCount(0);
    await expect(customer.getByRole("alert")).toHaveCount(0);
    await details.close();
    expect(parse(await sourceText(page)).spec.steps[0].with).toEqual(before);
    expect(before.object.customer.op.args).toEqual([
      { literal: null },
      { literal: "fallback" },
    ]);
  });
}
