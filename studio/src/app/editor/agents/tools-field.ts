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
import { FIXED_CHOICES, FixedChoices, type FixedChoice } from "./fixed-choice";
import type { FieldEntry } from "../ndv/params/form-model";
import type { FormSession } from "../ndv/params/form-session";
import { ParamField } from "../ndv/params/param-field";
import { Toggletip } from "../ndv/params/toggletip";
import type { ParamSpec } from "../ndv/registry";
import { toolsOf } from "./agent-slots";
import {
  reviewBasis,
  reviewedOn,
  setReview,
  toolReader,
  toolTarget,
  type ToolRead,
} from "./agent-tools";
import {
  NO_TOOLS,
  readView,
  toolList,
  type ReadView,
  type ToolListRow,
} from "./tool-list";
import type { FormChange } from "../ndv/params/value-io";

let retrySequence = 0;
const KIND_ICON: Record<string, string> = {
  action: "action",
  workflow: "callWorkflow",
  human: "humanTask",
};
/** A fixed field's type icon, as the data panes draw a field's type. */
const TYPE_ICON: Partial<Record<ParamSpec["type"], string>> = {
  text: "typeText",
  multiline: "typeText",
  select: "typeText",
  number: "typeNumber",
  boolean: "typeBoolean",
  dateTime: "typeDate",
  fields: "typeObject",
  keyValue: "typeObject",
  list: "typeList",
  fileRef: "typeFile",
};
const GROUP_TYPES: ReadonlySet<ParamSpec["type"]> = new Set([
  "fields",
  "keyValue",
  "list",
]);

@Component({
  selector: "weave-agent-tools",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [Icon, ParamField, Toggletip],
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
                <!-- A space between the parts, which lay out as flex items, keeps
                     the row's words apart for a check of label in name. -->
                <span class="agent-tool-text">
                  <span class="agent-tool-name">{{ row.name }}</span
                  >&ngsp;<span
                    class="agent-tool-what"
                    [attr.title]="row.what"
                    >{{ row.what }}</span
                  >
                  @if (row.problem) {
                    &ngsp;<span class="agent-tool-problem">
                      <weave-icon name="warning" [size]="16" />{{ row.problem }}
                    </span>
                  }
                </span>
                &ngsp;<span class="agent-tool-effect">{{ row.effect }}</span>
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
          <span class="agent-tool-back-text">
            <span class="agent-tool-name">{{ row.name }}</span
            >&ngsp;<span class="agent-tool-what" [attr.title]="row.what">{{
              row.what
            }}</span>
          </span>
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
          @let parts = details(open);
          @for (entry of parts.before; track session().fieldKey(entry)) {
            @if (entry.spec.id === "tools." + open + ".fixed") {
              @let line = session().line(entry.spec, entry);
              @let problem = line.kind === "error" || line.kind === "warning";
              <div
                class="agent-fixed"
                role="group"
                [attr.aria-labelledby]="'agent-fixed-' + open"
                [attr.data-param]="entry.spec.id"
                [attr.data-param-path]="pathKey(entry.spec)"
              >
                <p class="agent-fixed-intro">
                  <span
                    class="agent-fixed-title"
                    [id]="'agent-fixed-' + open"
                    >{{ entry.spec.label }}</span
                  >
                  @if (!problem) {
                    <span class="agent-fixed-hint">{{ entry.spec.hint }}</span>
                  }
                </p>
                <ul class="agent-fixed-list">
                  @for (
                    field of session().children(entry.spec).shown;
                    track session().fieldKey(field)
                  ) {
                    @let picked = choiceOf(field.spec);
                    @let locked = !!readOnly() || !!session().readOnly(field);
                    @let help =
                      field.spec.description ? helpId(field.spec) : null;
                    <li
                      class="agent-fixed-row"
                      [attr.data-fixed-path]="pathKey(field.spec)"
                    >
                      <div class="agent-fixed-head">
                        <span class="agent-fixed-field">
                          <span class="agent-fixed-tile" aria-hidden="true">
                            <weave-icon [name]="typeIcon(field.spec)" />
                          </span>
                          <span class="agent-fixed-name">{{
                            field.spec.label
                          }}</span>
                          @if (field.spec.typeTag) {
                            <span class="agent-fixed-type">{{
                              field.spec.typeTag
                            }}</span>
                          }
                          @if (help) {
                            <weave-toggletip
                              [label]="field.spec.label"
                              [text]="field.spec.description!"
                              [textId]="help"
                            />
                          }
                        </span>
                        <div
                          class="agent-fixed-choice"
                          role="radiogroup"
                          [attr.aria-label]="field.spec.label"
                          [attr.aria-describedby]="help"
                          (keydown)="choiceKey($event, field.spec, locked)"
                        >
                          @for (option of fixedChoices; track option.value) {
                            <button
                              type="button"
                              role="radio"
                              [attr.aria-checked]="picked === option.value"
                              [attr.tabindex]="picked === option.value ? 0 : -1"
                              [attr.aria-disabled]="locked || null"
                              (click)="
                                choose(field.spec, option.value, $event, locked)
                              "
                            >
                              {{ option.label }}
                            </button>
                          }
                        </div>
                      </div>
                      @if (picked === "fixed") {
                        <weave-param-field
                          class="agent-fixed-value"
                          [class.param-row-value]="!groupType(field.spec)"
                          [session]="session()"
                          [spec]="field.spec"
                          [entry]="field"
                          [row]="true"
                          [helpId]="help"
                        />
                      }
                    </li>
                  }
                </ul>
                @if (problem) {
                  <p
                    class="param-line"
                    [attr.role]="line.kind === 'error' ? 'alert' : null"
                    [attr.data-kind]="line.kind"
                  >
                    <weave-icon name="warning" [size]="16" /><span
                      class="param-line-text"
                      >{{ line.text }}</span
                    >
                  </p>
                }
              </div>
            } @else {
              <weave-param-field
                [session]="session()"
                [spec]="entry.spec"
                [entry]="entry"
              />
            }
          }
          @if (readOf(open); as read) {
            @switch (read.view) {
              @case ("reading") {
                <p class="agent-tool-read" role="status">{{ read.reading }}</p>
              }
              @case ("failed") {
                <div class="agent-tool-read">
                  @for (attempt of [read.attempt]; track attempt) {
                    <p class="agent-tool-read-text" role="alert" tabindex="-1">
                      @for (line of read.lines; track $index) {
                        @if ($first) {
                          <span class="agent-tool-read-lead"
                            ><weave-icon name="warning" [size]="16" />{{
                              line
                            }}</span
                          >
                        } @else {
                          <span class="agent-tool-read-cause">{{ line }}</span>
                        }
                      }
                    </p>
                  }
                  @if (read.again) {
                    <div class="agent-tool-read-again">
                      <button
                        type="button"
                        class="link agent-tool-retry"
                        data-focus-path="tools/retry"
                        [attr.aria-disabled]="read.retrying || null"
                        [attr.aria-describedby]="retryHintId"
                        (click)="retry(open)"
                      >
                        Try again
                      </button>
                      <span hidden [id]="retryHintId">{{ read.again }}</span>
                      @if (read.retrying) {
                        <span class="agent-tool-read-note">{{
                          read.reading
                        }}</span>
                      }
                    </div>
                  }
                </div>
              }
            }
          }
          @for (entry of parts.after; track session().fieldKey(entry)) {
            @if (entry.spec.type === "notice") {
              <p
                class="agent-tool-lock"
                tabindex="-1"
                [attr.data-focus-path]="'tools/' + open + '/lock'"
              >
                <weave-icon name="lock" [size]="16" />{{ entry.spec.hint }}
              </p>
            } @else {
              <weave-param-field
                [session]="session()"
                [spec]="entry.spec"
                [entry]="entry"
              />
            }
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
    /* One line that gives way first: an ellipsis, the whole text in its
       title. */
    .agent-tool-what {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    /* 12 px from the action line beside it (the row's gap is 10). */
    .agent-tool-effect {
      flex: none;
      margin-inline-start: 2px;
    }
    /* It wraps inside the row: the row is a button, and buttons keep their
       text on one line. */
    .agent-tool-problem {
      display: flex;
      gap: 4px;
      align-items: flex-start;
      font-size: 12px;
      color: var(--danger);
      white-space: normal;
      overflow-wrap: anywhere;
    }
    .agent-tool-problem weave-icon {
      flex: none;
    }
    .agent-tool-remove {
      flex: none;
      width: 36px;
      height: 36px;
    }
    /* Below a 900 px form the row's status takes its own line under the
       action line, which then shows whole, over two lines at most: its
       version tells tools of one action apart, and touch has no tooltip. */
    @container (max-width: 899px) {
      .agent-tool-open {
        display: grid;
        grid-template-columns: 28px minmax(0, 1fr);
        column-gap: 10px;
        align-items: center;
      }
      .agent-tool-open .agent-tool-tile {
        grid-row: 1 / span 2;
      }
      .agent-tool-open .agent-tool-effect {
        grid-column: 2;
        margin-inline-start: 0;
      }
      .agent-tool-open .agent-tool-effect:empty {
        display: none;
      }
      .agent-tool-open .agent-tool-what {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        white-space: normal;
        overflow-wrap: anywhere;
      }
    }
    .agent-tool-back {
      position: sticky;
      /* Under step details' own sticky bars in the sheet; 0 elsewhere. */
      top: var(--sd-sticky-top, 0);
      z-index: 1;
      display: flex;
      align-items: center;
      gap: 10px;
      min-height: 36px;
      background: var(--surface);
      border-bottom: 1px solid var(--field-border);
      margin-bottom: 12px;
    }
    /* The tool's name keeps its room: the action line beside it shortens
       first, and below a 480 px form it goes under the name. */
    .agent-tool-back-text {
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: baseline;
      gap: 10px;
    }
    .agent-tool-back .agent-tool-name {
      flex: 0 1 auto;
    }
    .agent-tool-back .agent-tool-what {
      flex: 0 1000 auto;
    }
    @container (max-width: 479px) {
      .agent-tool-back-text {
        flex-direction: column;
        align-items: stretch;
        gap: 0;
      }
      /* Two lines in the line's 36 px. */
      .agent-tool-back .agent-tool-name {
        line-height: 18px;
      }
      .agent-tool-back .agent-tool-what {
        line-height: 16px;
      }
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
    .agent-tool-read,
    .agent-tool-read-text {
      display: flex;
      flex-direction: column;
      gap: 4px;
      margin: 0;
      font-size: 13px;
    }
    /* Line 1 says what happened, in the text color: Try again is the only
       thing to do, so no red. The cause under it is muted. */
    .agent-tool-read-lead {
      display: flex;
      gap: 6px;
      align-items: flex-start;
    }
    .agent-tool-read-lead weave-icon {
      flex: none;
    }
    .agent-tool-read-cause {
      color: var(--muted);
      padding-left: 22px;
    }
    .agent-tool-read-again {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .agent-tool-retry {
      min-height: 24px;
    }
    .agent-tool-retry[aria-disabled="true"] {
      color: var(--muted);
      cursor: default;
    }
    .agent-tool-read-note {
      color: var(--muted);
      font-size: 12px;
    }
    .agent-tool-lock {
      display: flex;
      gap: 6px;
      align-items: flex-start;
      margin: 0;
      font-size: 13px;
    }
    .agent-tool-lock weave-icon {
      flex: none;
      color: var(--muted);
    }
    /* Fixed fields: one bordered list; each row names the field and its
       type, with its choice at the right (28 inside a 34 control), and the
       value under them while it is Fixed. */
    .agent-fixed {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .agent-fixed-intro {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 2px 8px;
      margin: 0;
    }
    .agent-fixed-title {
      font: var(--type-label);
    }
    .agent-fixed-hint {
      font-size: 12px;
      color: var(--muted);
    }
    .agent-fixed-list {
      list-style: none;
      margin: 0;
      padding: 0;
      border: 1px solid var(--field-border);
      border-radius: var(--radius-sm);
    }
    .agent-fixed-row {
      padding: 0 10px;
    }
    .agent-fixed-row + .agent-fixed-row {
      border-top: 1px solid var(--field-border);
    }
    .agent-fixed-head {
      position: relative;
      display: flex;
      align-items: center;
      gap: 12px;
      min-height: 48px;
    }
    /* A field's help opens under its row's head, from the row's start and
       no wider than it, so it never runs past a phone's edge. */
    .agent-fixed-field weave-toggletip {
      position: static;
    }
    :host ::ng-deep .agent-fixed-field .toggletip-text {
      max-width: 100%;
    }
    .agent-fixed-field {
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 8px;
      line-height: 20px;
    }
    .agent-fixed-tile {
      flex: none;
      width: 20px;
      height: 20px;
      display: grid;
      place-items: center;
      border: 1px solid var(--field-border);
      border-radius: var(--radius-xs);
      color: var(--muted);
    }
    .agent-fixed-tile weave-icon {
      width: 14px;
      height: 14px;
    }
    .agent-fixed-name {
      min-width: 0;
      font-size: 13px;
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .agent-fixed-type {
      flex: none;
      font-size: 12px;
      font-weight: 500;
      color: var(--muted);
    }
    .agent-fixed-choice {
      flex: none;
      position: relative;
      isolation: isolate;
      display: inline-flex;
      padding: 0 3px;
    }
    .agent-fixed-choice::before {
      content: "";
      position: absolute;
      inset: 0;
      z-index: -1;
      border: 1px solid var(--field-border);
      border-radius: var(--radius-sm);
      background: var(--sunken);
    }
    /* Focus brings the whole row into view, 8 below the sticky back line:
       the choice sits 8 below the row's top, its 1 px border and
       (48 - 34) / 2. */
    .agent-fixed-choice button {
      scroll-margin-top: 8px;
      position: relative;
      z-index: 0;
      min-height: 34px;
      padding: 0 10px;
      border: 0;
      background: transparent;
      color: var(--muted);
      font: var(--type-caption);
      cursor: pointer;
    }
    /* ::before is the 28 px face; ::after, the same box, the focus ring. */
    .agent-fixed-choice button::before,
    .agent-fixed-choice button::after {
      content: "";
      position: absolute;
      inset: 3px 0;
      z-index: -1;
      border-radius: var(--radius-xs);
    }
    .agent-fixed-choice
      button:is(:hover:not([aria-disabled="true"]), [aria-checked="true"]) {
      color: var(--text);
    }
    .agent-fixed-choice button[aria-checked="true"]::before {
      background: var(--hover);
      box-shadow: inset 0 0 0 1px var(--border-hover);
    }
    /* Can't change (a run, a locked draft): still a tab stop to read. */
    .agent-fixed-choice button[aria-disabled="true"] {
      color: var(--disabled-ink);
      cursor: default;
    }
    .agent-fixed-choice button[aria-disabled="true"][aria-checked="true"] {
      color: var(--muted);
    }
    .agent-fixed-choice button:focus-visible {
      outline: none;
    }
    .agent-fixed-choice button:focus-visible::after {
      outline: 2px solid var(--focus);
    }
    .agent-fixed-value {
      display: block;
      padding-bottom: 10px;
    }
    /* Below a 480 px form the choice takes the row's width under the name,
       in equal parts. */
    @container (max-width: 479px) {
      .agent-fixed-head {
        flex-direction: column;
        align-items: stretch;
        gap: 8px;
        padding: 10px 0;
      }
      .agent-fixed-choice {
        display: flex;
      }
      /* Under the name: the row's border, 10 of padding, the 20 px name
         line and 8. */
      .agent-fixed-choice button {
        flex: 1 1 0;
        min-width: 0;
        scroll-margin-top: 39px;
      }
    }
    @media (pointer: coarse), (max-width: 767px) {
      .agent-fixed-choice button {
        min-height: 44px;
      }
      .agent-tool-open {
        min-height: 56px;
      }
      .agent-tool-remove {
        width: 44px;
        height: 44px;
      }
      .agent-tools-link,
      .agent-tool-review-choice,
      .agent-tool-retry {
        min-height: 44px;
      }
      .agent-tool-back {
        min-height: 44px;
      }
    }
  `,
})
export class AgentToolsField {
  /** Try again's description: what it reads. */
  readonly retryHintId = `agent-tools-retry-${++retrySequence}`;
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
  readonly fixedChoices = FIXED_CHOICES;
  private choices: FixedChoices | null = null;
  /** Who sets each fixed field, for this form: The model decides or Fixed. */
  private fixedOf(): FixedChoices {
    const session = this.session();
    if (this.choices?.session !== session)
      this.choices = new FixedChoices(session);
    return this.choices;
  }
  choiceOf(spec: ParamSpec): FixedChoice {
    return this.fixedOf().choice(spec);
  }
  /**
   * A click, Space or Enter on a choice (`event`), or an arrow key (null).
   * Fixed pressed moves focus to its value once it shows, unless focus has
   * moved on meanwhile.
   */
  choose(
    spec: ParamSpec,
    choice: FixedChoice,
    event: Event | null,
    locked = false,
  ): void {
    if (locked || this.readOnly()) return;
    const at = this.rowIndex(spec);
    if (!this.fixedOf().choose(spec, choice)) return;
    if (choice === "model") return this.keepFocusInList(spec, at);
    if (!event) return;
    const group = (event.currentTarget as HTMLElement).closest(
      '[role="radiogroup"]',
    );
    const document = this.element.nativeElement.ownerDocument;
    afterNextRender(
      () => {
        const active = document.activeElement;
        if (active && active !== document.body && !group?.contains(active))
          return;
        this.element.nativeElement
          .querySelector<HTMLElement>(
            `.agent-fixed-value[data-param-path="${CSS.escape(this.pathKey(spec))}"]`,
          )
          ?.querySelector<HTMLElement>(
            ".param-control :is(input, textarea, select, button, [contenteditable='true'], [role='textbox'], [role='combobox'])",
          )
          ?.focus();
      },
      { injector: this.injector },
    );
  }
  /**
   * ← ↑ and → ↓ move through a field's two choices and check the one
   * reached; focus moves with them at once, as both are always there.
   */
  choiceKey(event: KeyboardEvent, spec: ParamSpec, locked = false): void {
    const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[
      event.key
    ];
    if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    // Can't change: the choice stays readable, and arrows change nothing.
    if (locked) return;
    const at = FIXED_CHOICES.findIndex(
      (option) => option.value === this.choiceOf(spec),
    );
    const next = (at + step + FIXED_CHOICES.length) % FIXED_CHOICES.length;
    this.choose(spec, FIXED_CHOICES[next].value, null);
    (event.currentTarget as HTMLElement)
      .querySelectorAll<HTMLElement>('[role="radio"]')
      [next]?.focus();
  }
  /** The rows of the open tool's Fixed fields, as drawn now. */
  private fixedRows(): HTMLElement[] {
    return [
      ...this.element.nativeElement.querySelectorAll<HTMLElement>(
        ".agent-fixed-list > .agent-fixed-row",
      ),
    ];
  }
  private rowIndex(spec: ParamSpec): number {
    const key = this.pathKey(spec);
    return this.fixedRows().findIndex(
      (row) => row.getAttribute("data-fixed-path") === key,
    );
  }
  /**
   * The model decides on a value for a field the action no longer has takes
   * its row away: focus that was in it goes to the choice of the row now in
   * its place, else of the row above, else to Description.
   */
  private keepFocusInList(spec: ParamSpec, at: number): void {
    if (at < 0) return;
    const document = this.element.nativeElement.ownerDocument;
    afterNextRender(
      () => {
        if (this.rowIndex(spec) >= 0) return;
        const active = document.activeElement;
        if (active && active !== document.body) return;
        const rows = this.fixedRows();
        const row = rows[Math.min(at, rows.length - 1)];
        const radio = row?.querySelector<HTMLElement>(
          '[role="radio"][tabindex="0"]',
        );
        if (radio) return radio.focus();
        const index = this.opened();
        if (index !== null)
          this.session().focusPath(["tools", index, "description"]);
      },
      { injector: this.injector },
    );
  }
  /** The ID of a fixed field's help, which describes its choice and its value. */
  helpId(spec: ParamSpec): string {
    return `agent-fixed-help-${spec.id.replace(/[^A-Za-z0-9_-]/g, "-")}`;
  }
  typeIcon(spec: ParamSpec): string {
    return TYPE_ICON[spec.type] ?? "typeAny";
  }
  groupType(spec: ParamSpec): boolean {
    return GROUP_TYPES.has(spec.type);
  }
  pathKey(spec: ParamSpec): string {
    return JSON.stringify(spec.path);
  }
  /** What the row says, in the order it shows it. */
  rowLabel(row: ToolListRow): string {
    return [row.name, row.what, row.problem, row.effect]
      .filter(Boolean)
      .join(", ");
  }
  /**
   * The open tool's fields, as the form shows them: those before the place
   * of what Studio reads of its target, then the review's.
   */
  details(index: number): { before: FieldEntry[]; after: FieldEntry[] } {
    const prefix = `tools.${index}.`;
    const entries = this.session()
      .children(this.spec())
      .shown.filter((entry) => entry.spec.id.startsWith(prefix));
    const review = new RegExp(
      `^tools\\.${index}\\.(approval|reviewed|review\\.)`,
    );
    const at = entries.findIndex((entry) => review.test(entry.spec.id));
    const split = at < 0 ? entries.length : at;
    this.followLock(index, entries);
    return { before: entries.slice(0, split), after: entries.slice(split) };
  }
  /** What the open tool's details say of its action or workflow while Studio reads it, or after it couldn't. */
  readOf(index: number): ReadView | null {
    const session = this.session();
    const { step, kind } = session.controller.env(session.target);
    const tool = toolsOf(step)[index];
    if (!tool) return null;
    const target = toolTarget(tool);
    if (target !== "action" && target !== "workflow") return null;
    const uses = String(tool[target]);
    const read = toolReader(kind)(tool);
    this.followRead(index, read, !!readView(target, uses, read)?.again);
    return readView(target, uses, read, this.attempts);
  }
  /** Try again on the open tool's read; focus stays on it while it reads. */
  retry(index: number): void {
    const session = this.session();
    const { step, kind } = session.controller.env(session.target);
    const tool = toolsOf(step)[index];
    const target = tool ? toolTarget(tool) : null;
    if (!tool || (target !== "action" && target !== "workflow")) return;
    const read = toolReader(kind)(tool);
    if (read.state === "failed" && read.retrying) return;
    this.retrying = index;
    kind.retryToolRead?.(target, String(tool[target]));
  }
  private attempts = 0;
  private retrying: number | null = null;
  /**
   * After Try again: once the target arrives, focus goes to the first
   * control in its place, else Description; when it fails again, focus
   * stays and the failure is read once more. When the answer offers no
   * Try again (a version the project doesn't have, one Studio didn't find,
   * an account that can't read it, or no platform), focus that was on it
   * moves to the answer's first sentence.
   */
  private followRead(index: number, read: ToolRead, again: boolean): void {
    if (this.retrying !== index) return;
    if (read.state === "failed" && read.retrying) return;
    this.retrying = null;
    if (read.state === "failed") this.attempts++;
    if (read.state === "failed" && again) return;
    if (
      read.state === "failed" ||
      read.state === "missing" ||
      read.state === "unfound"
    ) {
      const root = this.element.nativeElement;
      if (!root.querySelector(".agent-tool-retry:focus")) return;
      afterNextRender(
        () => root.querySelector<HTMLElement>(".agent-tool-read-text")?.focus(),
        { injector: this.injector },
      );
      return;
    }
    afterNextRender(
      () => {
        if (this.opened() !== index) return;
        const root = this.element.nativeElement;
        const first =
          root.querySelector<HTMLElement>(
            '.agent-tool-details [role="radio"][aria-checked="true"], .agent-tool-details input[type="radio"]:checked',
          ) ??
          root.querySelector<HTMLElement>(
            `.agent-tool-details [role="switch"], .agent-tool-details input[type="checkbox"]`,
          );
        if (first) first.focus();
        else this.session().focusPath(["tools", index, "description"]);
      },
      { injector: this.injector },
    );
  }
  private hadSwitch: { index: number; on: boolean } | null = null;
  /**
   * Turning on a switch that a lock or a review line replaces moves focus
   * to that line, which has no control.
   */
  private followLock(index: number, entries: FieldEntry[]): void {
    const switched = entries.some(
      (entry) => entry.spec.id === `tools.${index}.approval`,
    );
    const locked = entries.some(
      (entry) => entry.spec.id === `tools.${index}.reviewed`,
    );
    const before = this.hadSwitch;
    this.hadSwitch = { index, on: switched };
    if (!before || before.index !== index || !before.on || switched || !locked)
      return;
    const root = this.element.nativeElement;
    if (!root.contains(root.ownerDocument.activeElement)) return;
    afterNextRender(
      () =>
        root
          .querySelector<HTMLElement>(`[data-focus-path="tools/${index}/lock"]`)
          ?.focus(),
      { injector: this.injector },
    );
  }
  /** Who reviews the open tool: its own reviewers or the agent's, one button to switch. */
  reviewChoice(index: number): { label: string; run(): void } | null {
    const session = this.session();
    const { step, kind } = session.controller.env(session.target);
    const tool = toolsOf(step)[index];
    if (!tool) return null;
    const basis = reviewBasis(tool, toolReader(kind)(tool));
    if (basis === "reading" || !reviewedOn(tool, basis)) return null;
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
    // Without the agent's reviewers, the tool's own Who reviews already shows.
    if (typeof agentReviewers !== "string") return null;
    return {
      label: "Choose reviewers for this tool only",
      run: () =>
        this.commit(
          setReview(step, index, { assignment: agentReviewers }),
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
        const { before, after } = this.details(index);
        const entries = [...before, ...after];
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
      // Focus goes to the tool now in its place, else to Add a tool.
      afterNextRender(
        () =>
          this.element.nativeElement
            .querySelector<HTMLElement>(
              index < kept.length
                ? `[data-focus-path="tools/${index}"]`
                : '[data-focus-path="tools/add"]',
            )
            ?.focus(),
        { injector: this.injector },
      );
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
