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
// The canvas zooms in small steps around the pointer, Fit view goes back to
// the opening zoom and 0 to 100%. The canvas keyboard, its levels of detail
// and Delete with Undo are in the canvas-v2 specs.
import { test, expect, type Locator } from "@playwright/test";
import { openWorkflow } from "./canvas-po";
import { fitCanvas } from "./step-details-po";

/** The center of an element on screen. */
async function center(locator: Locator) {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test.use({ viewport: { width: 1440, height: 900 } });

test("the wheel zooms in small steps around the pointer; Fit view and 0 are one press", async ({
  page,
}) => {
  const canvas = await openWorkflow(page);
  const fitted = await canvas.zoomPercent();
  const tile = canvas.tileBody("approval");
  const { x, y } = await center(tile);
  await page.mouse.move(x, y);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, 100);
  await page.keyboard.up("Control");
  await expect.poll(() => canvas.zoomPercent()).not.toBe(fitted);
  const zoomed = await canvas.zoomPercent();
  // One notch is a small step.
  expect(Math.abs(zoomed - fitted) / fitted).toBeLessThan(0.2);
  // The step under the pointer stays under it.
  await expect
    .poll(async () => {
      const now = await center(tile);
      return Math.hypot(now.x - x, now.y - y);
    })
    .toBeLessThanOrEqual(2);
  // Fit view goes back to the zoom the workflow opened at.
  await fitCanvas(page);
  await expect.poll(() => canvas.zoomPercent()).toBe(fitted);
  // Zoomed out, 0 goes back to 100%.
  await tile.focus();
  await page.keyboard.press("-");
  await expect.poll(() => canvas.zoomPercent()).toBeLessThan(fitted);
  expect(await canvas.zoomPercent()).toBeLessThan(100);
  await page.keyboard.press("0");
  await expect.poll(() => canvas.zoomPercent()).toBe(100);
});
