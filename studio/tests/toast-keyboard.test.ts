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
// While a modal sheet is open, Tab reaches a toast's actions after the
// sheet's last control, as the page's own tab order does: the toast region
// comes last in the page.
import "@angular/compiler";
import { describe, expect, it } from "vitest";
import { wrapTab } from "../src/app/modal-sheet";

// Four controls in the sheet (0-3), then a toast's two buttons, Undo and its
// dismiss, at positions 4 and 5.
describe("modal sheet: Tab reaches a toast's actions", () => {
  it("goes from the last control to the toast, and from the toast back to the first", () => {
    expect(wrapTab(3, 4, false, 2)).toBe(4);
    expect(wrapTab(5, 4, false, 2)).toBe(0);
  });

  it("goes backwards from the first control to the toast, and from the toast to the last", () => {
    expect(wrapTab(0, 4, true, 2)).toBe(5);
    expect(wrapTab(4, 4, true, 2)).toBe(3);
  });

  it("lets the browser move between the toast's buttons", () => {
    expect(wrapTab(4, 4, false, 2)).toBeNull();
    expect(wrapTab(5, 4, true, 2)).toBeNull();
  });

  it("reaches the toast from a focused heading before or after the controls", () => {
    expect(wrapTab(3.5, 4, false, 2)).toBe(4);
    expect(wrapTab(-0.5, 4, true, 2)).toBe(5);
  });

  it("brings focus back from elsewhere into the sheet, not the toast", () => {
    expect(wrapTab(NaN, 4, false, 2)).toBe(0);
    expect(wrapTab(NaN, 4, true, 2)).toBe(3);
  });

  it("wraps inside the sheet as before while no toast offers an action", () => {
    expect(wrapTab(3, 4, false, 0)).toBe(0);
    expect(wrapTab(0, 4, true, 0)).toBe(3);
  });
});
