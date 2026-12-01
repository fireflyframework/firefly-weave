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
// What Execute asks before it runs anything: "Fix 1 issue first", listing
// the errors in the steps the execution runs, each with Fix; or, for a
// pinned step, "Unpin and execute?". The primary answer starts focused, and
// Escape closes the question before step details.
import {
  type AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  input,
  output,
} from "@angular/core";
import { Icon } from "../../icon";
import type { ExecuteGate } from "../state/execute-gate";
import type { Path, RealQuestion } from "./registry";

/** An error that keeps an execution from running, and where to fix it. */
export interface ExecuteIssue {
  stepId: string;
  severity: "error" | "warning";
  message: string;
  /** The field that holds it, when step details can focus one. */
  at?: Path;
  /** A step issue of the open step (its key), fixed in place. */
  key?: string;
}
export type ExecuteQuestion =
  | { kind: "fix"; title: string; issues: ExecuteIssue[] }
  | Extract<ExecuteGate, { kind: "unpin" }>
  | {
      /** Execute in an environment, for a step that changes data there: asked every time. */
      kind: "real";
      title: string;
      stepId: string;
      environment: string;
      /** A sentence of the step kind's own, such as a cost notice. */
      extra?: string;
    }
  | {
      /**
       * Execute in an environment for an AI agent, asked every time: what it
       * calls, each tool with its connection, where the model may send
       * data, who can read the run, its limits and its memory.
       */
      kind: "agent";
      title: string;
      stepId: string;
      environment: string;
      question: RealQuestion;
    }
  | {
      /** Several releases can run a dependency of the step here: which one. */
      kind: "release";
      title: string;
      stepId: string;
      environment: string;
      choices: Record<string, { id: string; label: string }[]>;
    };
let sequence = 0;

/**
 * The tools the model may call, in one line for the question's description:
 * three by name, then how many more; null without tools, as with the list.
 */
export function toolsLine(tools: readonly { name: string }[]): string | null {
  if (!tools.length) return null;
  const names = tools.map((tool) => tool.name);
  const listed =
    names.length > 3
      ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`
      : names.length > 1
        ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
        : names[0];
  const count = tools.length.toLocaleString("en-US");
  return `The model may call ${count} ${tools.length === 1 ? "tool" : "tools"}: ${listed}.`;
}

@Component({
  selector: "weave-execute-dialog",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [Icon],
  host: {
    class: "modal-backdrop",
    "[class.agent-backdrop]": "question().kind === 'agent'",
    "(mousedown)": "hold($event)",
  },
  styles: `
    /* One row per issue: the step and its message, Fix on the row's center. */
    .execute-issues {
      display: grid;
      gap: var(--space-2);
      margin: var(--space-3) 0 0;
      padding: 0;
      list-style: none;
    }
    .execute-issue {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: center;
      gap: var(--space-3);
      padding: var(--space-2) var(--space-3);
      border: 1px solid var(--line);
      border-radius: var(--radius-sm);
      background: var(--sunken);
    }
    .execute-issue-text {
      display: grid;
      gap: 2px;
      min-width: 0;
    }
    .execute-issue-step {
      font: var(--type-label);
      overflow-wrap: anywhere;
    }
    .execute-releases {
      display: grid;
      gap: var(--space-3);
      margin: var(--space-3) 0 0;
    }
    .execute-release {
      display: grid;
      gap: var(--space-1);
    }
    .execute-release select {
      min-height: var(--control-md);
    }
    @media (max-width: 767px), (pointer: coarse) {
      .execute-release select {
        min-height: var(--control-touch);
      }
    }
    .execute-issue-message {
      font: var(--type-small);
      color: var(--muted);
      overflow-wrap: anywhere;
    }
    /* A name in parentheses ("(openai-prod)") never breaks at its hyphen. */
    .execute-keep {
      white-space: nowrap;
    }
    /* An AI agent's question: every sentence and both answers stay in view;
       only a long tool list scrolls, by itself. */
    .agent-question {
      width: min(560px, 100%);
    }
    .agent-question .dialog-message {
      margin: 0;
      color: var(--text);
      font: var(--type-body);
    }
    .agent-tools-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: var(--space-2);
      margin: var(--space-4) 0 var(--space-2);
    }
    .agent-tools-head h3 {
      margin: 0;
      font: var(--type-label);
    }
    .agent-tools-count {
      font: var(--type-small);
      color: var(--muted);
    }
    .agent-tools {
      border: 1px solid var(--line);
      border-radius: var(--radius-sm);
      overflow: auto;
      overscroll-behavior: contain;
    }
    /* From six tools, 5½ rows show, so the cut row says there is more. */
    .agent-tools.scrolls {
      max-height: 222px;
    }
    .agent-tools:focus-visible {
      outline: 2px solid var(--focus);
      outline-offset: 2px;
    }
    .agent-tools ul {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .agent-tools li {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto;
      align-items: center;
      gap: var(--space-2);
      min-height: 40px;
      padding: var(--space-1) var(--space-3);
    }
    .agent-tools li + li {
      border-top: 1px solid var(--line);
    }
    .agent-tools weave-icon {
      color: var(--muted);
    }
    .agent-tool-name {
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .agent-tool-connection {
      display: inline-flex;
      align-items: center;
      gap: var(--space-1);
      color: var(--muted);
      font: var(--type-small);
      overflow-wrap: anywhere;
      text-align: right;
    }
    .agent-sending,
    .agent-facts {
      font: var(--type-body);
      overflow-wrap: anywhere;
    }
    .agent-sending {
      display: flex;
      gap: var(--space-2);
      margin: var(--space-4) 0 0;
      padding: var(--space-3);
      border: 1px solid var(--warning-bd);
      border-radius: var(--radius-sm);
      background: var(--warning-bg);
      color: var(--text);
    }
    .agent-sending weave-icon {
      flex: none;
      color: var(--warning);
    }
    .agent-facts {
      display: grid;
      gap: var(--space-2);
      margin: var(--space-4) 0 0;
      padding: 0;
      list-style: none;
    }
    .agent-facts li {
      display: flex;
      gap: var(--space-2);
    }
    .agent-facts weave-icon {
      flex: none;
      margin-top: 2px;
      color: var(--muted);
    }
    .agent-facts p,
    .agent-sending p {
      margin: 0;
      text-wrap: pretty;
    }
    /* On a phone the question is a sheet from the bottom edge, its rows and
       answers touch-sized, Execute over Cancel at full width. */
    @media (max-width: 599px) {
      :host(.agent-backdrop) {
        align-items: flex-end;
        padding: 24px 0 0;
      }
      .agent-question {
        width: 100%;
        border-radius: var(--radius-lg) var(--radius-lg) 0 0;
        padding: 10px 16px 8px;
      }
      .agent-question .modal-header {
        top: -10px;
        margin: -10px -16px 2px;
        padding: 10px 16px 0;
      }
      /* Nine tools at 360 × 640 keep every sentence and both answers in
         view: the sentences set tighter, the gaps smaller. */
      .agent-question .dialog-message,
      .agent-sending,
      .agent-facts {
        line-height: 18px;
      }
      .agent-tools li {
        min-height: 44px;
      }
      .agent-tools.scrolls {
        max-height: 112px;
      }
      .agent-tools-head {
        margin: 6px 0 var(--space-1);
      }
      .agent-sending,
      .agent-facts {
        margin-top: var(--space-1);
      }
      .agent-sending {
        padding: 6px var(--space-3);
      }
      .agent-facts {
        gap: 2px;
      }
      .agent-question .dialog-actions {
        flex-direction: column-reverse;
        align-items: stretch;
        gap: var(--space-2);
        bottom: -8px;
        margin: var(--space-2) -16px -8px;
        padding: var(--space-2) 16px;
      }
      .agent-question .dialog-actions > button {
        min-height: 44px;
      }
    }
  `,
  template: `@let asked = question();
    <section
      class="modal-panel execute-dialog"
      [class.agent-question]="asked.kind === 'agent'"
      role="alertdialog"
      aria-modal="true"
      tabindex="-1"
      [attr.aria-labelledby]="titleId"
      [attr.aria-describedby]="describedBy(asked)"
      (keydown)="key($event)"
    >
      <header class="modal-header">
        <h2 [id]="titleId">{{ asked.title }}</h2>
      </header>
      @if (asked.kind === "fix") {
        <p class="dialog-message" [id]="messageId">
          Executing runs
          {{
            asked.issues.length === 1 ? "a step that has" : "steps that have"
          }}
          errors. Fix {{ asked.issues.length === 1 ? "it" : "them" }}, then
          execute again.
        </p>
        <ul class="execute-issues" aria-label="Issues to fix">
          @for (issue of asked.issues; track $index) {
            <li class="execute-issue">
              <span class="execute-issue-text">
                <strong class="execute-issue-step">{{ issue.stepId }}</strong>
                <span class="execute-issue-message">{{ issue.message }}</span>
              </span>
              <button
                type="button"
                [attr.data-execute-primary]="$first ? '' : null"
                [attr.aria-label]="'Fix ' + issue.stepId + ': ' + issue.message"
                (click)="fix.emit(issue)"
              >
                Fix
              </button>
            </li>
          }
        </ul>
        <div class="dialog-actions">
          <button type="button" (click)="cancel.emit()">Close</button>
        </div>
      } @else if (asked.kind === "real") {
        <!-- A step's own sentence (an AI task's cost) says what running it does. -->
        <p class="dialog-message" [id]="messageId">
          @if (asked.extra) {
            @for (part of phrases(asked.extra); track $index) {
              <span
                [class.execute-keep]="part.keep"
                [textContent]="part.text"
              ></span>
            }
          } @else {
            {{ asked.stepId }} changes data in {{ asked.environment }}.
            Repeating it repeats the change.
          }
        </p>
        <div class="dialog-actions">
          <!-- Focus starts on Cancel: a held or repeated Enter mustn't run a change. -->
          <button type="button" data-execute-primary (click)="cancel.emit()">
            Cancel
          </button>
          <button type="button" class="primary" (click)="confirm.emit()">
            Run it
          </button>
        </div>
      } @else if (asked.kind === "agent") {
        @let ask = asked.question;
        @let many = ask.tools.length >= 6;
        <p class="dialog-message" [id]="messageId">
          @for (part of phrases(ask.calls); track $index) {
            <span
              [class.execute-keep]="part.keep"
              [textContent]="part.text"
            ></span>
          }
        </p>
        @if (ask.tools.length) {
          <!-- The description reads the tools in one line, here in reading order. -->
          <p
            class="sr-only"
            [id]="messageId + '-tools'"
            [textContent]="toolsLine(ask.tools)"
          ></p>
          <div class="agent-tools-head">
            <h3 [id]="toolsId">Tools the model may call</h3>
            @if (many) {
              <span class="agent-tools-count"
                >{{ ask.tools.length }} tools</span
              >
            }
          </div>
          <!-- A long list scrolls by itself, a tab stop that ↑ and ↓ scroll. -->
          <div
            class="agent-tools"
            [class.scrolls]="many"
            [attr.role]="many ? 'region' : null"
            [attr.tabindex]="many ? 0 : null"
            [attr.aria-label]="
              many
                ? 'Tools the model may call, ' + ask.tools.length + ' tools'
                : null
            "
          >
            <ul [attr.aria-labelledby]="toolsId">
              @for (tool of ask.tools; track $index) {
                <li>
                  <weave-icon name="action" [size]="16" />
                  <span
                    class="agent-tool-name"
                    [textContent]="tool.name"
                  ></span>
                  <span class="agent-tool-connection">
                    @if (tool.connection) {
                      <weave-icon name="connections" [size]="16" />
                      <span [textContent]="tool.connection"></span>
                    } @else {
                      Uses no connection
                    }
                  </span>
                </li>
              }
            </ul>
          </div>
          <div class="agent-sending" [id]="messageId + '-sending'">
            <weave-icon name="warning" [size]="16" aria-hidden="true" />
            <p>
              The model decides what to send. Read-only actions may still send
              data to the systems they call.
            </p>
          </div>
        }
        <ul class="agent-facts">
          <li>
            <weave-icon name="user" [size]="16" aria-hidden="true" />
            <p [id]="messageId + '-readers'">
              People who can read runs in {{ asked.environment }} can open this
              test run, its prompt and context, and its agent log.
            </p>
          </li>
          <li>
            <weave-icon name="schedule" [size]="16" aria-hidden="true" />
            <p [id]="messageId + '-limits'">{{ ask.limits.join(" ") }}</p>
          </li>
          <li>
            <weave-icon name="memory" [size]="16" aria-hidden="true" />
            <p [id]="messageId + '-memory'">
              A test starts with an empty conversation and remembers nothing.
            </p>
          </li>
        </ul>
        <div class="dialog-actions">
          <!-- Focus starts on Cancel: a held Enter never runs a test. -->
          <button type="button" data-execute-primary (click)="cancel.emit()">
            Cancel
          </button>
          <button type="button" class="primary" (click)="confirmOnce()">
            Execute in {{ asked.environment }}
          </button>
        </div>
      } @else if (asked.kind === "release") {
        <p class="dialog-message" [id]="messageId">
          Choose which release runs {{ asked.stepId }} in
          {{ asked.environment }}.
        </p>
        <div class="execute-releases">
          @for (dependency of dependencies(asked); track dependency) {
            <label class="execute-release">
              <span class="execute-issue-step">{{ dependency }}</span>
              <select
                [attr.data-execute-primary]="$first ? '' : null"
                (change)="pick(dependency, $event)"
              >
                @for (choice of asked.choices[dependency]; track choice.id) {
                  <option [value]="choice.id">{{ choice.label }}</option>
                }
              </select>
            </label>
          }
        </div>
        <div class="dialog-actions">
          <button type="button" (click)="cancel.emit()">Cancel</button>
          <button type="button" class="primary" (click)="chooseReleases(asked)">
            Run it
          </button>
        </div>
      } @else {
        <p class="dialog-message" [id]="messageId">
          {{ asked.stepId }} uses its pinned output. Executing it unpins the
          output first; Undo brings the pin back.
        </p>
        <div class="dialog-actions">
          <button type="button" (click)="cancel.emit()">Cancel</button>
          <button
            type="button"
            class="primary"
            data-execute-primary
            (click)="confirm.emit()"
          >
            Unpin and execute
          </button>
        </div>
      }
    </section>`,
})
export class ExecuteDialog implements AfterViewInit {
  readonly question = input.required<ExecuteQuestion>();
  readonly fix = output<ExecuteIssue>();
  readonly confirm = output<void>();
  readonly cancel = output<void>();
  /** A step's own sentence in pieces: each name in parentheses kept on one line. */
  phrases(text: string): { text: string; keep: boolean }[] {
    return text
      .split(/(\([^()]*\))/)
      .filter((part) => part !== "")
      .map((part) => ({ text: part, keep: /^\(.*\)$/.test(part) }));
  }
  /** The release question's answer: a release ID per dependency. */
  readonly released = output<Record<string, string>>();
  private readonly picked: Record<string, string> = {};
  dependencies(asked: { choices: Record<string, unknown[]> }): string[] {
    return Object.keys(asked.choices).sort();
  }
  pick(dependency: string, event: Event) {
    this.picked[dependency] = (event.target as HTMLSelectElement).value;
  }
  chooseReleases(asked: {
    choices: Record<string, { id: string; label: string }[]>;
  }) {
    const chosen: Record<string, string> = {};
    for (const dependency of this.dependencies(asked)) {
      const id = this.picked[dependency] ?? asked.choices[dependency][0]?.id;
      if (id) chosen[dependency] = id;
    }
    this.released.emit(chosen);
  }
  readonly titleId = `execute-dialog-title-${++sequence}`;
  readonly messageId = `execute-dialog-message-${sequence}`;
  readonly toolsId = `execute-dialog-tools-${sequence}`;
  readonly toolsLine = toolsLine;
  /** Every sentence of an agent's question, read in order; the message elsewhere. */
  describedBy(asked: ExecuteQuestion): string {
    if (asked.kind !== "agent") return this.messageId;
    const id = this.messageId;
    return [
      id,
      ...(asked.question.tools.length ? [`${id}-tools`, `${id}-sending`] : []),
      `${id}-readers`,
      `${id}-limits`,
      `${id}-memory`,
    ].join(" ");
  }
  /** Execute in an environment, sent once: a second press does nothing. */
  private confirmed = false;
  confirmOnce() {
    if (this.confirmed) return;
    this.confirmed = true;
    this.confirm.emit();
  }
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);

  ngAfterViewInit() {
    // After step details settle their own focus for the key that asked.
    setTimeout(() =>
      this.element.nativeElement
        .querySelector<HTMLElement>("[data-execute-primary]")
        ?.focus(),
    );
  }
  /** A click on the backdrop keeps focus in the question. */
  hold(event: MouseEvent) {
    if (event.target === event.currentTarget) event.preventDefault();
  }
  key(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.cancel.emit();
      return;
    }
    if (event.key !== "Tab") return;
    // Its answers, and a tool list that scrolls, which is a tab stop.
    const buttons = [
      ...this.element.nativeElement.querySelectorAll<HTMLElement>(
        'button, [tabindex="0"]',
      ),
    ];
    const at = buttons.indexOf(document.activeElement as HTMLElement);
    const next = event.shiftKey
      ? at <= 0
        ? buttons.length - 1
        : at - 1
      : at === buttons.length - 1
        ? 0
        : at + 1;
    event.preventDefault();
    buttons[next]?.focus();
  }
}
