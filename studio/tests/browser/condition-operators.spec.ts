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
// A decision's condition in step details offers the tests that fit its data
// and writes the operator and a typed value: text tests for text, a list of
// numbers for membership, an item of a list's own type, and choices or
// yes/no for data that has them.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { parse } from "yaml";
import {
  openStepFixture,
  sizes,
  yamlFile,
  type StepDetailsPage,
} from "./step-details-po";
import { selectChoice, sourceText } from "./support";

const fixture = yamlFile(
  "operators.yaml",
  `apiVersion: weave/v1alpha1
kind: Workflow
metadata: {name: operators, version: 1.0.0}
spec:
  inputSchema:
    type: object
    properties:
      name: {type: string, title: Name}
      amount: {type: number, title: Amount}
      region: {type: string, title: Region, enum: [eu, us]}
      enabled: {type: boolean, title: Enabled}
      scores: {type: array, title: Scores, items: {type: integer}}
  outputSchema: {type: object}
  steps:
    - id: route
      kind: switch
      cases:
        - when: {op: {name: eq, args: [{ref: /input/name}, {literal: ""}]}}
          steps: []
          output: {literal: {}}
      default: {steps: [], output: {literal: {}}}
  output: {literal: {}}
`,
);

/** Opens the decision's step details on its first path's condition. */
async function firstCondition(details: StepDetailsPage): Promise<Locator> {
  await details.open("route");
  return details
    .field("cases")
    .getByRole("group", { name: /^Path 1 of / })
    .locator('[data-param="case.when"]');
}
/** Maps the condition's first row to the data at `ref`. */
async function compare(when: Locator, ref: string) {
  const data = when.getByRole("combobox", {
    name: "Condition 1 data",
    exact: true,
  });
  await data.fill(ref);
  await data.press("Enter");
}
const testOf = (when: Locator) =>
  when.getByLabel("Condition 1 test", { exact: true });
/** Opens the condition's tests and returns their list. */
async function offered(choice: Locator): Promise<Locator> {
  await choice.click();
  const id = await choice.getAttribute("aria-controls");
  const list = choice.page().locator(`[id=${JSON.stringify(id)}]`);
  await expect(list).toBeVisible();
  return list;
}
const option = (list: Locator, value: string) =>
  list.locator(`[role="option"][data-value="${value}"]`);
/** The first path's condition as the workflow holds it. */
const written = async (page: Page) =>
  parse(await sourceText(page)).spec.steps[0].cases[0].when;

for (const size of sizes)
  test.describe(`a decision's condition at ${size.tag}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("text comparisons write real operators and exclude numeric tests", async ({
      page,
    }) => {
      const details = await openStepFixture(page, fixture);
      let when = await firstCondition(details);
      await compare(when, "/input/name");
      const tests = await offered(testOf(when));
      await expect(option(tests, "contains")).toHaveCount(1);
      await expect(option(tests, "gt")).toHaveCount(0);
      await testOf(when).press("Escape");
      await expect(tests).toBeHidden();
      for (const name of [
        "contains",
        "notContains",
        "startsWith",
        "endsWith",
      ]) {
        await selectChoice(testOf(when), name);
        await when.getByLabel("Condition 1 value", { exact: true }).fill("Ann");
        await details.close();
        expect(await written(page)).toEqual({
          op: { name, args: [{ ref: "/input/name" }, { literal: "Ann" }] },
        });
        when = await firstCondition(details);
      }
    });

    test("membership builds a numeric list and reopens without rewriting it", async ({
      page,
    }) => {
      const details = await openStepFixture(page, fixture);
      let when = await firstCondition(details);
      await compare(when, "/input/amount");
      const tests = await offered(testOf(when));
      await expect(option(tests, "in")).toHaveCount(1);
      await testOf(when).press("Escape");
      await selectChoice(testOf(when), "in");
      const first = when.getByLabel("Condition 1 item 1", { exact: true });
      await expect(first).toHaveAttribute("type", "number");
      await first.fill("1");
      await when.getByRole("button", { name: "Add item", exact: true }).click();
      const second = when.getByLabel("Condition 1 item 2", { exact: true });
      await expect(second).toBeFocused();
      await second.fill("2.5");
      await details.close();
      const source = await sourceText(page);
      expect(parse(source).spec.steps[0].cases[0].when).toEqual({
        op: {
          name: "in",
          args: [{ ref: "/input/amount" }, { literal: [1, 2.5] }],
        },
      });
      // Opened again, the list shows as written, and closing changes nothing.
      when = await firstCondition(details);
      await expect(
        when.getByLabel("Condition 1 item 2", { exact: true }),
      ).toHaveValue("2.5");
      await details.close();
      expect(await sourceText(page)).toBe(source);
      when = await firstCondition(details);
      await selectChoice(testOf(when), "notIn");
      await when
        .getByRole("button", { name: "Remove item 1", exact: true })
        .click();
      await details.close();
      expect(await written(page)).toEqual({
        op: {
          name: "notIn",
          args: [{ ref: "/input/amount" }, { literal: [2.5] }],
        },
      });
    });

    test("a list contains a typed item, not serialized text", async ({
      page,
    }) => {
      const details = await openStepFixture(page, fixture);
      const when = await firstCondition(details);
      await compare(when, "/input/scores");
      const tests = await offered(testOf(when));
      await expect(option(tests, "contains")).toHaveCount(1);
      await testOf(when).press("Escape");
      await selectChoice(testOf(when), "contains");
      const value = when.getByLabel("Condition 1 value", { exact: true });
      await expect(value).toHaveAttribute("type", "number");
      await value.fill("7");
      await details.close();
      expect(await written(page)).toEqual({
        op: {
          name: "contains",
          args: [{ ref: "/input/scores" }, { literal: 7 }],
        },
      });
    });

    test("membership uses choices and yes/no controls without JSON entry", async ({
      page,
    }) => {
      const details = await openStepFixture(page, fixture);
      for (const [ref, choice, literal] of [
        ["/input/region", '"eu"', "eu"],
        ["/input/enabled", "false", false],
      ] as const) {
        const when = await firstCondition(details);
        await compare(when, ref);
        await selectChoice(testOf(when), "in");
        await selectChoice(
          when.getByRole("combobox", {
            name: "Condition 1 item 1",
            exact: true,
          }),
          choice,
        );
        await details.close();
        expect(await written(page)).toEqual({
          op: { name: "in", args: [{ ref }, { literal: [literal] }] },
        });
      }
    });
  });
