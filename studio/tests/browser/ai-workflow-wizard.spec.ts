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
// An AI task's prompt in step details keeps what the person typed, line
// breaks included. The AI task's model and settings are covered by
// ai-task-step.spec.ts.
import { test, expect } from "@playwright/test";
import { parse } from "yaml";
import { sourceText } from "./support";
import { openStepFixture, yamlFile } from "./step-details-po";

const source = `apiVersion: weave/v1alpha1
kind: Workflow
metadata: {name: ai-review, version: 1.0.0}
spec:
  inputSchema: {type: object}
  outputSchema: {}
  connections:
    ai: {connector: weave-agentic-provider@1.0.0, required: true}
  llmProfiles:
    default:
      provider: azure-responses
      model: original-deployment
      options: {max_tokens: 512}
      outputSchema: {type: object, properties: {summary: {type: string}}}
  steps:
    - {id: earlier, kind: llm, uses: weave-agentic-generate@1.0.0, profile: default, connection: ai, prompt: {literal: First}, context: {ref: /input}}
    - {id: review, kind: llm, uses: weave-agentic-generate@1.0.0, profile: default, connection: ai, prompt: {literal: Review}, context: {literal: {note: Keep this context}}}
    - {id: later, kind: llm, uses: weave-agentic-generate@1.0.0, profile: default, connection: ai, prompt: {literal: Later}, context: {ref: /input}}
  output: {ref: /steps/review/output/result}
`;

for (const width of [1440, 600])
  test.describe(`An AI task's prompt at ${width}`, () => {
    test.use({ viewport: { width, height: 900 } });
    test("keeps several lines through closing step details and Source", async ({
      page,
    }) => {
      const details = await openStepFixture(
        page,
        yamlFile("ai-review.yaml", source),
      );
      await details.open("review");
      await details
        .field("prompt")
        .getByRole("textbox", { name: "Prompt" })
        .fill("Summarize the request.\nReturn the decision on a new line.");
      await details.close();
      const document = parse(await sourceText(page));
      expect(document.spec.steps[1].prompt).toEqual({
        literal: "Summarize the request.\nReturn the decision on a new line.",
      });
      expect(document.spec.steps[0].prompt).toEqual({ literal: "First" });
    });
  });
