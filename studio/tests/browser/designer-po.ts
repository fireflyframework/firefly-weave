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
// Page object for the workflow editor's canvas. It drives the UI the way a
// person does (real clicks, double-clicks and keys, never `force`) and works
// at desktop and narrow layouts.
import { expect, Locator, Page } from "@playwright/test";
import { fitCanvas } from "./step-details-po";
import { foldsViews, insertStep, showView, viewSwitcher } from "./support";

export type StepKind =
  | "action"
  | "transform"
  | "switch"
  | "parallel"
  | "wait"
  | "signal"
  | "humanTask"
  | "fail";

/** Palette labels, as authors see them. */
export const stepLabels: Record<StepKind, string> = {
  action: "Call an action",
  transform: "Transform",
  switch: "Decision",
  parallel: "Parallel",
  wait: "Wait for time",
  signal: "Wait for signal",
  humanTask: "Human task",
  fail: "Fail",
};

export class DesignerPage {
  constructor(readonly page: Page) {}

  get canvas(): Locator {
    return this.page.getByLabel("Workflow canvas", { exact: true });
  }
  /** The open step's details. */
  get inspector(): Locator {
    return this.page.getByRole("dialog", { name: /^Step details: / });
  }
  get diagnostics(): Locator {
    return this.page.getByRole("region", { name: "Compiler diagnostics" });
  }
  /** A step's tile on the canvas. */
  node(stepId: string): Locator {
    return this.canvas.locator(`.tile-node[data-tile="${stepId}"]`);
  }
  /** The part of a step's tile that takes clicks, keys and focus. */
  body(stepId: string): Locator {
    return this.node(stepId).locator(".tile-body");
  }

  /** Opens the Designer view of the current workflow. */
  async open() {
    const control = foldsViews(this.page)
      ? viewSwitcher(this.page)
      : this.page.getByRole("tab", { name: "Designer", exact: true });
    if (await control.isVisible()) await showView(this.page, "Designer");
    // Phones open a workflow on its outline, with the canvas a click away.
    const show = this.page.getByRole("button", {
      name: "Show canvas",
      exact: true,
    });
    await expect(this.canvas.or(show).first()).toBeVisible();
    if (await show.isVisible()) await show.click();
    await expect(this.canvas).toBeVisible();
  }

  /** Ids of every step tile on the canvas (not the trigger or End). */
  stepIds(): Promise<string[]> {
    return this.canvas
      .locator(".tile-node[data-tile]")
      .evaluateAll((nodes) =>
        nodes
          .map((node) => node.getAttribute("data-tile") ?? "")
          .filter((id) => id && !id.startsWith("$")),
      );
  }

  /** Adds a step of this kind with the toolbar's Add a step. */
  async append(kind: StepKind) {
    await insertStep(this.page, stepLabels[kind]);
  }

  /** Shows the whole workflow: Fit view, or its item in the View menu. */
  async fit() {
    await fitCanvas(this.page);
    await this.settled();
  }

  /** Waits two frames: the canvas applies a pan or zoom on the next one. */
  private settled() {
    return this.page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
  }

  /** True when a real pointer at the element's center would reach it. */
  private async reachable(locator: Locator): Promise<boolean> {
    const box = await locator.boundingBox();
    const viewport = this.page.viewportSize();
    if (!box || !viewport) return false;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    if (x < 0 || y < 0 || x > viewport.width || y > viewport.height)
      return false;
    return locator.evaluate(
      (element, [px, py]) => {
        const hit = document.elementFromPoint(px, py);
        return !!hit && (hit === element || element.contains(hit));
      },
      [x, y] as const,
    );
  }

  /**
   * Opens a step's details with a double-click on its tile, fitting the
   * workflow first when the tile is off screen. A tile the pointer still
   * can't reach (a phone's canvas) opens from the keyboard: focus and Enter.
   */
  async selectStep(stepId: string) {
    await this.settled();
    const body = this.body(stepId);
    await expect(body).toBeAttached();
    if (!(await this.reachable(body))) await this.closeStep();
    if (!(await this.reachable(body))) await this.fit();
    if (await this.reachable(body)) await body.dblclick();
    else {
      await body.focus();
      await this.page.keyboard.press("Enter");
    }
    await expect(
      this.page.getByRole("dialog", {
        name: `Step details: ${stepId}`,
        exact: true,
      }),
    ).toBeVisible();
  }

  /** Closes the open step's details, if any. */
  async closeStep() {
    if (!(await this.inspector.isVisible())) return;
    await this.inspector
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await expect(this.inspector).toHaveCount(0);
  }

  /** Reads the workflow source from the Source tab and returns to the Designer. */
  async source(): Promise<string> {
    await showView(this.page, "Source");
    const text = await this.page
      .getByRole("textbox", { name: "Workflow source" })
      .inputValue();
    await this.open();
    return text;
  }

  /** Replaces the workflow source by typing it in the Source tab and applying it. */
  async setSource(text: string) {
    await showView(this.page, "Source");
    const box = this.page.getByRole("textbox", { name: "Workflow source" });
    await box.fill(text);
    await this.page
      .getByRole("button", { name: "Apply changes", exact: true })
      .click();
    await this.open();
  }

  /** A labelled field in the open step's details. */
  inspectorField(label: string): Locator {
    return this.inspector.getByLabel(label, { exact: true });
  }
}
