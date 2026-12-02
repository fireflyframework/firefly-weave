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
// A human task's title takes data in step details and stays a typed
// reference; reset, it is the plain title again.
import { expect, test } from "@playwright/test";
import { parse } from "yaml";
import { openStepFixture, yamlFile } from "./step-details-po";
import { sourceText } from "./support";

const reviewInvoice = yamlFile(
  "review-invoice.yaml",
  `apiVersion: weave/v1alpha1
kind: Workflow
metadata: {name: review-invoice, version: 1.0.0}
spec:
  inputSchema:
    type: object
    properties:
      summary: {type: string, title: Summary}
      amount: {type: number, title: Amount}
  outputSchema: {type: object}
  steps:
    - id: approval
      kind: humanTask
      assignment: reviewers
      title: {literal: Review request}
      context: {literal: {}}
      decisions: [approve, reject]
      formSchema: {type: object, properties: {}}
  output: {literal: {}}
`,
);

test.use({ viewport: { width: 1440, height: 900 } });

test("a human task's title data stays a typed reference, and reset brings the plain title back", async ({
  page,
}) => {
  const details = await openStepFixture(page, reviewInvoice);
  await details.open("approval");
  const title = details.field("title");
  await title.getByRole("button", { name: "Field menu for Title" }).click();
  await page.getByRole("menuitem", { name: /Use data…/ }).click();
  const data = title.getByRole("combobox", { name: "Title" });
  await expect(data).toBeFocused();
  await data.press("ArrowDown");
  await page
    .getByRole("option", { name: /Summary/ })
    .first()
    .click();
  await expect(
    title.getByRole("button", { name: /reference Input Summary/ }),
  ).toBeVisible();
  await details.close();
  expect(parse(await sourceText(page)).spec.steps[0].title).toEqual({
    ref: "/input/summary",
  });
  await details.open("approval");
  await details
    .field("title")
    .getByRole("button", { name: "Field menu for Title" })
    .click();
  await page.getByRole("menuitem", { name: /Reset to default/ }).click();
  await details.close();
  expect(parse(await sourceText(page)).spec.steps[0].title).toEqual({
    literal: "Review request",
  });
});
