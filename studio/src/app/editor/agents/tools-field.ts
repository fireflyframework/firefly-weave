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
// An AI agent's Tools section in Parameters: the tool list, and one tool's
// details in its place once a row is pressed. The details are the form's own
// fields (the Tools field's children), so every rule, finding and undo works
// as in any other field; this component only chooses which tool shows. It
// loads in its own chunk with the agent's step details.
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  effect,
  inject,
  input,
  signal,
  untracked,
} from "@angular/core";
import { Icon } from "../../icon";
import type { FieldEntry } from "../ndv/params/form-model";
import type { FormSession } from "../ndv/params/form-session";
import { ParamField } from "../ndv/params/param-field";
import type { ParamSpec } from "../ndv/registry";
import { toolsOf } from "./agent-slots";
import { needsReview, setReview, toolEffect } from "./agent-tools";
import { NO_TOOLS, toolList, type ToolListRow } from "./tool-list";
import type { FormChange } from "../ndv/params/value-io";

const KIND_ICON: Record<string, string> = {
  action: "action",
  workflow: "callWorkflow",
  human: "humanTask",
};

@Component({
  selector: "weave-agent-tools",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [Icon, ParamField],
  template: `@let list = view();
    @let open = opened();
    @if (open === null) {
      <div class="agent-tools-head">
        <span class="agent-tools-count">{{ list.count }}</span>
        @if (list.reviewers) {
          <button
            type="button"
            class="link agent-tools-link"
            (click)="showReviewers()"
          >
            Reviews: {{ list.reviewers }}
          </button>
        }
        <button
          type="button"
          class="link agent-tools-link"
          data-focus-path="tools/add"
          [disabled]="!!readOnly() || list.full"
          [attr.title]="list.full ? 'This agent has 32 tools.' : null"
          (click)="addTool()"
        >
          Add a tool
        </button>
      </div>
      @if (!list.rows.length) {
        <p class="agent-tools-empty">{{ empty }}</p>
      } @else {
        <ul class="agent-tool-list" aria-label="Tools">
          @for (row of list.rows; track row.index) {
            <li class="agent-tool-row" [attr.data-tool]="row.index">
              <button
                type="button"
                class="agent-tool-open"
                [attr.data-focus-path]="'tools/' + row.index"
                [attr.aria-label]="rowLabel(row)"
                (click)="openTool(row.index)"
              >
                <span class="agent-tool-tile" aria-hidden="true">
                  <weave-icon [name]="iconOf(row)" [size]="16" />
                </span>
                <span class="agent-tool-text">
                  <span class="agent-tool-name">{{ row.name }}</span>
                  <span class="agent-tool-what">{{ row.what }}</span>
                  @if (row.problem) {
                    <span class="agent-tool-problem">
                      <weave-icon name="warning" [size]="16" />{{ row.problem }}
                    </span>
                  }
                </span>
                <span class="agent-tool-effect">{{ row.effect }}</span>
              </button>
              <button
                type="button"
                class="icon-button agent-tool-remove"
                [disabled]="!!readOnly()"
                [attr.aria-label]="'Remove ' + row.name"
                [attr.title]="'Remove ' + row.name"
                (click)="remove(row.index)"
              >
                <weave-icon name="trash" [size]="16" />
              </button>
            </li>
          }
        </ul>
      }
      @if (list.size) {
        <p class="agent-tools-size">{{ list.size }}</p>
      }
    } @else {
      @let row = list.rows[open];
      @if (row) {
        <div class="agent-tool-back" (keydown)="escape($event)">
          <button
            type="button"
            class="link agent-tool-back-button"
            (click)="closeTool()"
          >
            <weave-icon
              name="chevron"
              [size]="16"
              class="agent-tool-back-icon"
            />
            Tools
          </button>
          <span class="agent-tool-name">{{ row.name }}</span>
          <span class="agent-tool-what">{{ row.what }}</span>
          <button
            type="button"
            class="icon-button agent-tool-remove"
            [disabled]="!!readOnly()"
            [attr.aria-label]="'Remove ' + row.name"
            [attr.title]="'Remove ' + row.name"
            (click)="remove(open)"
          >
            <weave-icon name="trash" [size]="16" />
          </button>
        </div>
        <div
          class="agent-tool-details"
          role="group"
          [attr.aria-label]="row.name"
          (keydown)="escape($event)"
        >
          @for (entry of details(open); track session().fieldKey(entry)) {
            <weave-param-field
              [session]="session()"
              [spec]="entry.spec"
              [entry]="entry"
            />
          }
          @if (reviewChoice(open); as choice) {
            <button
              type="button"
              class="link agent-tool-review-choice"
              [disabled]="!!readOnly()"
              (click)="choice.run()"
            >
              {{ choice.label }}
            </button>
          }
        </div>
      }
    }`,
  styles: `
    :host {
      display: block;
    }
    .agent-tools-head {
      display: flex;
      align-items: center;
      gap: 12px;
      min-height: 24px;
      margin-bottom: 8px;
    }
    .agent-tools-count {
      color: var(--muted);
      font-size: 12px;
      margin-right: auto;
    }
    .agent-tools-link {
      min-height: 24px;
    }
    .agent-tools-empty,
    .agent-tools-size {
      color: var(--muted);
      font-size: 12px;
      margin: 8px 0 0;
    }
    .agent-tool-list {
      list-style: none;
      margin: 0;
      padding: 0;
      border: 1px solid var(--field-border);
      border-radius: var(--radius-sm);
    }
    .agent-tool-row {
      display: flex;
      align-items: center;
      gap: 4px;
      padding-right: 6px;
    }
    .agent-tool-row + .agent-tool-row {
      border-top: 1px solid var(--field-border);
    }
    .agent-tool-open {
      flex: 1;
      min-width: 0;
      min-height: 48px;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 6px 10px;
      background: none;
      border: 0;
      color: inherit;
      text-align: left;
      cursor: pointer;
      font: inherit;
    }
    .agent-tool-tile {
      flex: none;
      width: 28px;
      height: 28px;
      display: grid;
      place-items: center;
      border-radius: var(--radius-sm);
      background: var(--raised);
    }
    .agent-tool-text {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
    }
    .agent-tool-name {
      font-size: 13px;
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .agent-tool-what,
    .agent-tool-effect {
      font-size: 12px;
      font-weight: 500;
      color: var(--muted);
    }
    .agent-tool-effect {
      flex: none;
    }
    .agent-tool-problem {
      display: flex;
      gap: 4px;
      align-items: center;
      font-size: 12px;
      color: var(--danger);
    }
    .agent-tool-remove {
      flex: none;
      width: 36px;
      height: 36px;
    }
    .agent-tool-back {
      position: sticky;
      top: 0;
      z-index: 1;
      display: flex;
      align-items: center;
      gap: 10px;
      min-height: 36px;
      background: var(--surface);
      border-bottom: 1px solid var(--field-border);
      margin-bottom: 12px;
    }
    .agent-tool-back .agent-tool-what {
      margin-right: auto;
    }
    .agent-tool-back-icon {
      transform: rotate(180deg);
    }
    .agent-tool-details {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .agent-tool-review-choice {
      align-self: flex-start;
      min-height: 24px;
    }
    @media (pointer: coarse), (max-width: 767px) {
      .agent-tool-open {
        min-height: 56px;
      }
      .agent-tool-remove {
        width: 44px;
        height: 44px;
      }
      .agent-tools-link,
      .agent-tool-review-choice {
        min-height: 44px;
      }
      .agent-tool-back {
        min-height: 44px;
      }
    }
  `,
})
export class AgentToolsField {
  session = input.required<FormSession>();
  spec = input.required<ParamSpec>();
  readOnly = input<string | null>(null);

  private readonly injector = inject(Injector);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly empty = NO_TOOLS;
  /** The tool whose details show; null shows the list. */
  readonly opened = signal<number | null>(null);

  constructor() {
    // Step details asked for a place inside one tool: open that tool.
    effect(() => {
      const path = this.session().revealed();
      if (path?.[0] === "tools" && typeof path[1] === "number")
        untracked(() => this.opened.set(path[1] as number));
    });
  }

  view() {
    const env = this.session().controller.env(this.session().target);
    const list = toolList(env.step, env.kind);
    // A tool removed while it was open: back to the list.
    const open = this.opened();
    if (open !== null && !list.rows[open])
      queueMicrotask(() => this.opened.set(null));
    return list;
  }
  iconOf(row: ToolListRow): string {
    return KIND_ICON[row.kind ?? ""] ?? "tools";
  }
  rowLabel(row: ToolListRow): string {
    return [row.name, row.what, row.effect, row.problem]
      .filter(Boolean)
      .join(", ");
  }
  /** The open tool's fields, as the form shows them. */
  details(index: number): FieldEntry[] {
    const prefix = `tools.${index}.`;
    return this.session()
      .children(this.spec())
      .shown.filter((entry) => entry.spec.id.startsWith(prefix));
  }
  /** Who reviews the open tool: its own reviewers or the agent's, one button to switch. */
  reviewChoice(index: number): { label: string; run(): void } | null {
    const session = this.session();
    const { step, kind } = session.controller.env(session.target);
    const tool = toolsOf(step)[index];
    if (!tool) return null;
    if (
      !needsReview(
        tool,
        toolEffect(tool, (uses) => kind.actionContract(uses)),
      )
    )
      return null;
    const agents = step["review"];
    const agentReviewers =
      agents && typeof agents === "object" && !Array.isArray(agents)
        ? (agents as Record<string, unknown>)["assignment"]
        : undefined;
    if (tool["review"])
      return typeof agentReviewers === "string"
        ? {
            label: `Use ${agentReviewers}`,
            run: () => this.commit(setReview(step, index, null), "review"),
          }
        : null;
    return {
      label: "Choose reviewers for this tool only",
      run: () =>
        this.commit(
          setReview(step, index, {
            assignment:
              typeof agentReviewers === "string" ? agentReviewers : "reviewers",
          }),
          "review",
        ),
    };
  }
  /**
   * Opens a tool's details on its first field that needs something, else on
   * Description, so the keyboard keeps its place when the list goes.
   */
  openTool(index: number): void {
    this.opened.set(index);
    afterNextRender(
      () => {
        if (this.opened() !== index) return;
        const session = this.session();
        const entries = this.details(index);
        const needs = entries.find((entry) =>
          ["error", "warning"].includes(session.line(entry.spec, entry).kind),
        );
        const target =
          needs ??
          entries.find(
            (entry) => entry.spec.id === `tools.${index}.description`,
          );
        if (target) session.focusPath(target.spec.path);
      },
      { injector: this.injector },
    );
  }
  /** Back to the list, with focus on the tool's row. */
  closeTool(): void {
    const index = this.opened();
    this.opened.set(null);
    this.session().revealed.set(null);
    if (index !== null) this.focusRow(index);
  }
  /** Esc in a tool's details goes back to the list, unless a field used it (a list it closed). */
  escape(event: KeyboardEvent): void {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    this.closeTool();
  }
  private focusRow(index: number): void {
    afterNextRender(
      () =>
        this.element.nativeElement
          .querySelector<HTMLElement>(`[data-focus-path="tools/${index}"]`)
          ?.focus(),
      { injector: this.injector },
    );
  }
  addTool(): void {
    const session = this.session();
    session.controller
      .ndvContext(session.target)
      .openAddStep({ slot: "tools" });
  }
  /** The agent's reviewers, under Add option's Reviewers. */
  showReviewers(): void {
    const session = this.session();
    session.addOption("review");
    afterNextRender(() => session.focusPath(["review", "assignment"]), {
      injector: this.injector,
    });
  }
  remove(index: number): void {
    const session = this.session();
    const { step } = session.controller.env(session.target);
    const tools = toolsOf(step);
    const tool = tools[index];
    if (!tool) return;
    const kept = tools.filter((_, at) => at !== index);
    if (
      this.commit(
        [{ scope: "step", path: ["tools"], value: kept as never }],
        `tools:remove:${index}`,
      )
    ) {
      this.opened.set(null);
      session.revealed.set(null);
      session.host.notify(`Removed ${String(tool["name"])}.`, {
        label: "Undo",
        run: () => session.host.undo(),
      });
    }
  }
  private commit(changes: FormChange[], field: string): boolean {
    if (this.readOnly()) return false;
    return this.session().commit(changes, `tools:${field}`);
  }
}
