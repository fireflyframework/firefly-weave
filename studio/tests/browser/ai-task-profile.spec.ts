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
// An AI task's model settings belong to the workflow: choosing its model
// writes the workflow's AI profile and connection slot, never Weave AI's own
// configuration. AI connections themselves are covered by ai-setup.spec.ts
// and the Model field by ai-task-step.spec.ts.
import { test, expect } from "@playwright/test";
import { parse } from "yaml";
import {
  allCapabilities,
  connected,
  insertStep,
  newWorkflow,
  sourceText,
} from "./support";
import { StepDetailsPage } from "./step-details-po";
import { mockAiPlatform, ollamaConnection } from "./ai-models-po";

for (const width of [1440, 600])
  test.describe(`AI setup at ${width}`, () => {
    test.use({ viewport: { width, height: 800 } });
    test("a new AI task's profile and connection slot stay separate from Weave AI", async ({
      page,
    }) => {
      await connected(page, {
        capabilities: [...allCapabilities, "lumi.use", "lumi.manage"],
      });
      const platform = await mockAiPlatform(page, {
        connections: [ollamaConnection],
      });
      await newWorkflow(page);
      await insertStep(page, "AI task");
      const details = new StepDetailsPage(page);
      await expect(details.dialog).toBeVisible();
      const model = details.field("model");
      await model.getByRole("combobox", { name: "Model" }).click();
      await page
        .getByRole("listbox", { name: "Model options" })
        .getByRole("option", { name: /^qwen3:4b/ })
        .click();
      await expect(model.getByRole("combobox", { name: "Model" })).toHaveValue(
        "qwen3:4b",
      );
      await details.close();
      const doc = parse(await sourceText(page));
      const step = doc.spec.steps[0];
      expect(step.connection).toBe("ai");
      expect(doc.spec.llmProfiles[step.profile]).toMatchObject({
        model: "qwen3:4b",
      });
      expect(doc.spec.connections.ai.connector).toBe(
        "weave-agentic-provider@1.0.0",
      );
      expect(platform.lumiWrites).toEqual([]);
    });
  });
