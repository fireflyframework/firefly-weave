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
// An AI agent's slots under its card: a diamond on the card's bottom edge,
// a dashed connector and a chip per slot. Chips are the step's fields, not
// steps: a press opens the slot's section in step details, the arrow keys
// move between the chips of one agent, and they take no selection.
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  input,
  output,
  signal,
} from "@angular/core";
import { Icon } from "../../icon";
import type { LtrChip } from "./layout-ltr";

export interface ChipView extends LtrChip {
  icon: string;
  state: "ok" | "missing" | "error";
  /** A required slot with nothing in it. */
  warn: boolean;
  /** "Model, required, not set". */
  name: string;
  /** What the chip says under its label: "qwen3:4b", "Not set", "4 tools". */
  value: string;
  /** The tooltip: the slot and its whole value, or the first problem's sentence. */
  tip: string;
}
export interface SubNodeView {
  step: string;
  chips: readonly ChipView[];
}

const icons: Record<string, string> = {
  model: "model",
  memory: "memory",
  tools: "tools",
  output: "output",
};
export const chipIcon = (slot: string): string => icons[slot] ?? "agent";

/** Where an arrow key, Home or End moves focus in a row of `count` chips; null for any other key. */
export function chipMove(
  key: string,
  index: number,
  count: number,
): number | null {
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return Math.min(index + 1, count - 1);
    case "ArrowLeft":
    case "ArrowUp":
      return Math.max(index - 1, 0);
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

@Component({
  selector: "weave-sub-node-row",
  standalone: true,
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<svg class="sub-node-links" aria-hidden="true">
      @for (chip of row().chips; track chip.id) {
        <line
          class="sub-node-link"
          [attr.x1]="chip.handle.x"
          [attr.y1]="chip.handle.y + 6"
          [attr.x2]="chip.x + 40"
          [attr.y2]="chip.y"
        />
      }
    </svg>
    @for (chip of row().chips; track chip.id; let i = $index) {
      <span
        class="sub-node-handle"
        [class.needs-setup]="chip.warn"
        [style.left.px]="chip.handle.x - 6"
        [style.top.px]="chip.handle.y - 6"
        aria-hidden="true"
      ></span>
      <button
        type="button"
        class="sub-node-chip f-drag-blocker"
        [class.needs-setup]="chip.warn"
        [attr.data-state]="chip.state"
        [attr.data-chip-slot]="chip.id"
        [attr.data-chip-step]="row().step"
        [style.left.px]="chip.x"
        [style.top.px]="chip.y"
        [attr.tabindex]="i === current() ? 0 : -1"
        [attr.aria-label]="chip.name"
        [attr.title]="chip.tip"
        (click)="opened.emit(chip.id)"
        (focus)="current.set(i)"
        (keydown)="key($event, i)"
      >
        <span class="chip-label" aria-hidden="true"
          ><weave-icon class="chip-icon" [name]="chip.icon" [size]="16" />
          @if (chip.state !== "ok") {
            <weave-icon
              class="chip-alert"
              [name]="chip.state === 'error' ? 'failCircle' : 'warning'"
              [size]="16"
            />
          }
          {{ chip.label }}</span
        ><span class="chip-value" aria-hidden="true">{{ chip.value }}</span>
      </button>
    }`,
})
export class SubNodeRow {
  private readonly element = inject(ElementRef<HTMLElement>);
  row = input.required<SubNodeView>();
  /** A chip was pressed: its slot's ID. */
  readonly opened = output<string>();
  /** The chip Tab reaches: the last one focused. */
  protected readonly current = signal(0);

  key(event: KeyboardEvent, index: number): void {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const chips = this.row().chips;
    const next = chipMove(event.key, index, chips.length);
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    const step = CSS.escape(this.row().step);
    const slot = CSS.escape(chips[next].id);
    (this.element.nativeElement as HTMLElement)
      .querySelector<HTMLElement>(
        `[data-chip-step="${step}"][data-chip-slot="${slot}"]`,
      )
      ?.focus();
  }
}
