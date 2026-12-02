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
// A step's result becomes the workflow's result from End's step details, in
// one click, and one Undo puts the result back as it was.
import { test, expect } from "@playwright/test";
import { parse } from "yaml";
import { CanvasPage } from "./canvas-po";
import { openStepFixture, sizes, yamlFile } from "./step-details-po";
import { command, sourceText } from "./support";

const lookup = yamlFile(
  "lookup-result.yaml",
  `apiVersion: weave/v1alpha1
kind: Workflow
metadata: {name: lookup-result, version: 1.0.0}
spec:
  inputSchema:
    type: object
    properties:
      customerId: {type: string, title: Customer ID}
  outputSchema: {type: object}
  steps:
    - id: lookup
      kind: transform
      value: {object: {customer: {ref: /input/customerId}}}
  output: {literal: {}}
`,
);

for (const size of sizes)
  test.describe(`a workflow's result at ${size.tag}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("End's result fields take a step's result, and one Undo restores the result", async ({
      page,
    }) => {
      const details = await openStepFixture(page, lookup);
      await new CanvasPage(page).tileBody("$end").dblclick();
      const end = details.dialogFor("End");
      await expect(end).toBeVisible();
      await details
        .field("result")
        .getByRole("button", { name: "Add all fields" })
        .click();
      await expect(
        details
          .field("result")
          .getByRole("textbox", { name: "Name of row 1", exact: true }),
      ).toHaveValue("customer");
      await details.close();
      const output = parse(await sourceText(page)).spec.output;
      expect(JSON.stringify(output)).toContain('"/steps/lookup/output');
      await command(page, "Undo");
      expect(parse(await sourceText(page)).spec.output).toEqual({
        literal: {},
      });
    });
  });
