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
// Renaming a step in step details rewrites the references to it, leaves a
// literal that only looks like one alone, and keeps the file's comments.
import { test, expect } from "@playwright/test";
import { CanvasPage } from "./canvas-po";
import { openStepFixture, sizes, yamlFile } from "./step-details-po";
import { sourceText } from "./support";

const onboarding = yamlFile(
  "onboarding.yaml",
  `# Customer onboarding
apiVersion: weave/v1alpha1
kind: Workflow
metadata:
  name: onboarding
  version: 1.0.0
spec:
  inputSchema: { type: object }
  outputSchema: { type: object }
  steps:
    - id: action-1 # looks up the customer
      kind: action
      uses: crm.lookup@1.0.0
      with: { literal: {} }
    - id: summarize
      kind: transform
      value:
        object:
          customer: { ref: /steps/action-1/output }
          note: { literal: /steps/action-1/output }
  output: { ref: /steps/summarize/output }
`,
);

for (const size of sizes)
  test.describe(size.tag, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("renaming a step rewrites its references and keeps comments", async ({
      page,
    }) => {
      const details = await openStepFixture(page, onboarding);
      const canvas = new CanvasPage(page);
      await details.open("action-1");
      await details.dialog
        .getByRole("button", { name: "Rename action-1" })
        .click();
      const name = details.dialog.getByRole("textbox", { name: "Step name" });
      // Another step's name is never taken from it.
      await name.fill("summarize");
      await expect(details.dialog).toContainText("Saved as summarize-2");
      await name.fill("lookup");
      await page.keyboard.press("Enter");
      await expect(details.dialogFor("lookup")).toBeVisible();
      await details.close();
      await expect(canvas.tile("lookup")).toBeVisible();
      await expect(canvas.tile("action-1")).toHaveCount(0);
      await expect(canvas.tileBody("lookup")).toBeFocused();
      const text = await sourceText(page);
      expect(text).toContain("# Customer onboarding");
      expect(text).toContain("- id: lookup # looks up the customer");
      expect(text).toContain("customer: { ref: /steps/lookup/output }");
      expect(text).toContain("note: { literal: /steps/action-1/output }");
    });
  });
