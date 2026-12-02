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
// Wait for time keeps the unit the person chose beside the amount: an
// amount below the minimum never sends the unit back to minutes, so the next
// amount is stored in the unit on screen. Real clicks and keys at 1440x900.
import { expect, test } from "@playwright/test";
import { insertStep, newWorkflow, offline, sourceText } from "./support";
import { StepDetailsPage } from "./step-details-po";

test.use({ viewport: { width: 1440, height: 900 } });

test("Wait for time keeps seconds after zero, and 90 is stored as 90 seconds", async ({
  page,
}) => {
  await offline(page);
  await newWorkflow(page);
  await insertStep(page, "Wait for time");
  const details = new StepDetailsPage(page);
  const wait = details.field("duration");
  const amount = wait.getByRole("textbox", { name: "Wait for" });
  const unit = wait.getByRole("combobox", { name: "Wait for unit" });
  await unit.selectOption("seconds");
  await amount.fill("0");
  await amount.press("Tab");
  await expect(wait).toContainText("Enter a whole number greater than 0.");
  await expect(unit).toHaveValue("seconds");
  await amount.fill("90");
  await amount.press("Tab");
  await expect(wait).not.toContainText("Enter a whole number");
  await expect(unit).toHaveValue("seconds");
  await details.close();
  expect(await sourceText(page)).toMatch(/durationSeconds: 90\n/);
});
