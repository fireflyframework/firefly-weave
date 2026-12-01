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
// The list pages (Workflows, My tasks, Email, Connections): heading,
// filters, a table with per-view columns and the detail panel. The shell
// (App) owns the state and the commands; this view renders them and loads
// lazily (@defer), outside the initial bundle. Runs has its own page under
// Operate.
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  afterRenderEffect,
  inject,
  input,
  linkedSignal,
  signal,
  viewChild,
} from "@angular/core";
import { NgTemplateOutlet } from "@angular/common";
import type { App, View } from "../app";
import { Icon } from "../icon";
import { ModalSheet, sheetWhen } from "../modal-sheet";
import { TaskForm } from "../task-form";
import { FilePicker } from "../forms/ui/file-picker";
import { filesIn } from "../forms/core/file-reference";
import type { Schema } from "../task-schema";
import { ConnectionDetail } from "../integrations/connection-detail";
import { aiConnector } from "../integrations/ai-provider-connection";
import { NewMenu } from "../templates/new-menu";
import { localKeepLabel, type LocalDraftEntry } from "../local-drafts";
import { isDesktopShell } from "../export-file";
import {
  dateWithRelative,
  isoTime,
  relativeTime,
  absoluteTime,
  shortId,
} from "../format";
import {
  statusLabel,
  statusTone,
  toneAttribute,
  type Tone,
} from "../status-labels";
import {
  columns,
  contextFacts,
  countLabel,
  rowSecondary,
  rowStatus,
  rowTitle,
  when,
  type ListView,
  type Pill,
  type RowContext,
} from "./records-model";
import {
  agentReview,
  answerAfterExpiry,
  answerAfterRefusal,
  answerSettled,
  answerWords,
  approvalLine,
  leadFor,
  missingAnswers,
  reviewFormSchema,
  reviewWarning,
  readAnswer,
  showAllLabel,
  type AnswerState,
} from "./agent-review";
import { ApiError } from "../api";
import { describeError } from "../errors";

type Json = Record<string, unknown>;
/** The lists this view shows; Runs has its own Operate page. */
type ShownView = Exclude<ListView, "runs">;

/** The page's title and one-line purpose. */
const pages: Record<ShownView, [string, string]> = {
  workflows: ["Workflows", "Design, publish, and activate your workflows."],
  tasks: ["My tasks", "Tasks waiting for a decision from you or your team."],
  email: [
    "Email",
    "Email threads from your workflows. Reply when a run is waiting for an answer.",
  ],
  connections: ["Connections", ""],
};
/** Local mode: what each operations page needs a platform for. */
const needPlatform: Partial<Record<ShownView, [string, string]>> = {
  tasks: [
    "Your tasks appear here once you connect",
    "People get tasks when a run reaches a human task step.",
  ],
  email: [
    "Email threads appear here once you connect",
    "Workflows send and receive email through a platform.",
  ],
  connections: [
    "Connections live on a platform",
    "Connect to add the APIs and systems your workflows use.",
  ],
};
const icons: Record<ShownView, string> = {
  workflows: "workflows",
  tasks: "humanTask",
  email: "email",
  connections: "connections",
};

/** One object for "no errors", so the form's input doesn't change on every check. */
const NO_ERRORS: Record<string, string> = {};

let reviewValues = 0;

/**
 * One argument's value on an agent's review card: the text the model wrote,
 * cut at six lines so a long value never pushes the rows after it, or the
 * Approve button, screens away. "Show all N characters" shows the rest in
 * place; it appears only when the text is cut, as measured at the card's
 * current width.
 */
@Component({
  selector: "dd[weaveReviewValue]",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<!-- Text only, kept whole: no markup, link or extra space. -->
    <div
      #box
      class="review-value"
      [id]="id"
      [class.review-hidden]="hiddenValue()"
      [class.review-cut]="!expanded()"
      [textContent]="text()"
    ></div>
    @if (cut() || expanded()) {
      <button
        type="button"
        class="tertiary review-show-all"
        [attr.aria-expanded]="expanded()"
        [attr.aria-controls]="id"
        (click)="expanded.set(!expanded())"
      >
        {{ expanded() ? "Show less" : label() }}
      </button>
    }`,
  styles: `
    .review-value {
      white-space: pre-wrap;
    }
    .review-hidden {
      color: var(--muted);
    }
    /* Six lines of the value, then the button. */
    .review-cut {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 6;
      line-clamp: 6;
      overflow: hidden;
    }
    /* The button's text lines up with the value's. */
    .review-show-all {
      margin: var(--space-1) 0 0 -10px;
    }
  `,
})
export class ReviewValue {
  /** The value as the card shows it: already plain, escaped text. */
  readonly text = input.required<string>();
  /** The platform hid the value: its words show in the muted ink. */
  readonly hiddenValue = input(false);
  readonly id = `review-value-${++reviewValues}`;
  /** Shown whole; back to six lines when another task's value arrives. */
  readonly expanded = linkedSignal(() => {
    this.text();
    return false;
  });
  /** The six lines leave part of the text out. */
  readonly cut = signal(false);
  private readonly box = viewChild.required<ElementRef<HTMLElement>>("box");

  constructor() {
    afterRenderEffect(() => {
      this.text();
      this.expanded();
      this.measure();
    });
    // The card's width decides where the text is cut.
    if (typeof ResizeObserver === "undefined") return;
    const resizes = new ResizeObserver(() => this.measure());
    afterNextRender(() => resizes.observe(this.box().nativeElement));
    inject(DestroyRef).onDestroy(() => resizes.disconnect());
  }
  label() {
    return showAllLabel(this.text());
  }
  private measure() {
    if (this.expanded()) return;
    const box = this.box().nativeElement;
    this.cut.set(box.scrollHeight - box.clientHeight > 1);
  }
}

@Component({
  selector: "weave-records-view",
  // A view of the shell's state: checked whenever the shell renders.
  changeDetection: ChangeDetectionStrategy.Eager,
  standalone: true,
  imports: [
    FilePicker,
    Icon,
    ModalSheet,
    TaskForm,
    ConnectionDetail,
    NewMenu,
    NgTemplateOutlet,
    ReviewValue,
  ],
  styleUrl: "./records-view.css",
  template: `@let h = host();
    @let v = listView();
    <div class="page-heading">
      <div>
        <h1>{{ page()[0] }}</h1>
        <p class="subtitle">{{ subtitle() }}</p>
      </div>
      <div class="tool-group heading-actions">
        @if (v === "workflows") {
          <!-- A real button: a label around a hidden input can't be reached
               from the keyboard. -->
          <button type="button" (click)="workflowFile.click()">
            <weave-icon name="upload" [size]="16" />Import workflow
          </button>
          <input
            #workflowFile
            type="file"
            accept=".yaml,.yml,.json"
            aria-label="Workflow definition file"
            (change)="h.import($event)"
            hidden
          /><span class="split-button"
            ><button class="primary" (click)="h.newWorkflow()">
              <weave-icon name="plus" [size]="16" />New workflow
            </button>
            <weave-new-menu
              label="More ways to start"
              [offerApi]="h.canCreateIntegration()"
              (choose)="h.newChoice($event)"
          /></span>
        } @else if (h.profile) {
          @if (v === "connections") {
            <button class="primary" (click)="h.openConnectionDialog()">
              <weave-icon name="plus" [size]="16" />New connection
            </button>
            @if (h.can("connection.manage")) {
              <button type="button" (click)="h.openAiConnectionDialog()">
                New AI connection
              </button>
            }
          }
          <button
            type="button"
            class="tertiary"
            (click)="h.refresh()"
            [attr.aria-disabled]="h.loading ? 'true' : null"
          >
            <weave-icon name="refresh" [size]="16" />Refresh
          </button>
        }
      </div>
    </div>
    @if (!h.profile && v !== "workflows") {
      <div class="empty-state connect-state">
        <h2>{{ platformCopy()[0] }}</h2>
        <p>{{ platformCopy()[1] }}</p>
        <button class="primary" (click)="h.openWizard('server')">
          <weave-icon name="cloud" [size]="16" />Connect to a platform
        </button>
      </div>
    } @else {
      @if (signedOut()) {
        <div class="records-banner" role="status">
          <weave-icon name="user" [size]="16" /><span
            >You're signed out of {{ h.profile!.name }}. Sign in to see runs and
            tasks.</span
          ><button
            type="button"
            (click)="h.signInPlatform(h.profile!.name, false)"
          >
            Sign in
          </button>
        </div>
      }
      @if (v === "workflows") {
        <div
          class="segmented library-toggle"
          role="group"
          aria-label="Workflows"
        >
          @for (tab of libraryTabs; track tab[0]) {
            <button
              type="button"
              [class.selected]="h.libraryCollection === tab[0]"
              [attr.aria-pressed]="h.libraryCollection === tab[0]"
              (click)="chooseLibrary(tab[0])"
            >
              {{ tab[1] }}
            </button>
          }
        </div>
      }
      <div class="list-toolbar">
        <label class="search-field"
          ><weave-icon name="search" [size]="16" /><input
            [attr.aria-label]="'Search ' + noun()"
            [placeholder]="'Search ' + noun()"
            [disabled]="h.signInToRead"
            [value]="h.search"
            (input)="h.search = h.value($event)"
        /></label>
        @if (v === "tasks") {
          <select
            aria-label="Task status filter"
            [disabled]="h.signInToRead"
            (change)="h.applyTaskFilter($event)"
          >
            <option value="" [selected]="!h.taskFilter">All tasks</option>
            @for (option of taskStatuses; track option[0]) {
              <option
                [value]="option[0]"
                [selected]="h.taskFilter === option[0]"
              >
                {{ option[1] }}
              </option>
            }
          </select>
        }
        <span class="count" role="status">{{
          h.loading && !rowCount() ? "" : countLabel(v, rowCount())
        }}</span>
        @if (h.profile && h.workspaceText) {
          <span class="scope-label">{{ h.environmentLabel }}</span>
        }
      </div>
      @if (v === "tasks" && h.taskRunFilter) {
        <p class="filter-chip" role="status">
          Showing tasks for run {{ shortId(h.taskRunFilter) }}
          <button
            type="button"
            class="tertiary sm"
            (click)="h.taskRunFilter = ''"
          >
            Show all tasks
          </button>
        </p>
      }
      <!-- A reload keeps the rows it has: the table (and focus in it) stays. -->
      @if (h.loading && !localTab() && !rowCount()) {
        <div class="empty-state" role="status">
          <span class="loading-spinner"></span>
          <h2>Loading {{ noun() }}…</h2>
        </div>
      } @else if (!h.profile && v === "workflows" && !localTab()) {
        <div class="empty-state">
          <h2>
            {{
              h.libraryCollection === "drafts"
                ? "Shared drafts live on a platform"
                : "Published workflows live on a platform"
            }}
          </h2>
          <p>
            Connect to a platform to publish workflows and see your team's
            drafts. Your own work is under On this computer.
          </p>
          <button class="primary" (click)="h.openWizard('server')">
            <weave-icon name="cloud" [size]="16" />Connect to a platform
          </button>
        </div>
      } @else if (!rowCount() && h.signInToRead && !localTab()) {
        @if (h.platformNotice?.kind === "not-linked") {
          <div class="empty-state">
            <h2>Your account isn't linked yet</h2>
            <p>
              {{ h.profile!.name }} doesn't recognize your account yet. Ask your
              administrator to link it; you can keep working locally.
            </p>
          </div>
        } @else {
          <div class="empty-state">
            <h2>Sign in to see {{ noun() }}</h2>
            <p>Studio shows them as soon as you're signed in again.</p>
          </div>
        }
      } @else if (!rowCount()) {
        <div class="empty-state">
          <h2>{{ emptyHeading() }}</h2>
          <p>{{ emptyText() }}</p>
          @if (v === "workflows" && !h.search) {
            <button class="primary" (click)="h.newWorkflow()">
              <weave-icon name="plus" [size]="16" />New workflow
            </button>
          }
        </div>
      } @else {
        <div
          class="resource-layout"
          [class.has-detail]="!!h.selectedRecord && v !== 'workflows'"
        >
          <div
            class="resource-table"
            role="table"
            [attr.aria-label]="page()[0]"
            [attr.data-view]="v"
          >
            <div role="rowgroup">
              <div class="table-head" role="row">
                @for (column of columnsFor(v); track column) {
                  <span role="columnheader">{{ column }}</span>
                }
                @if (localTab()) {
                  <span role="columnheader"
                    ><span class="sr-only">Actions</span></span
                  >
                }
              </div>
            </div>
            <div role="rowgroup">
              @if (localTab()) {
                @for (draft of localRows(); track draft.id) {
                  <div class="resource-row" role="row">
                    <span class="cell-main" role="cell"
                      ><span class="resource-icon" aria-hidden="true"
                        ><weave-icon name="workflows" [size]="16" /></span
                      ><span class="row-text"
                        ><button
                          type="button"
                          class="row-open"
                          (click)="h.openLocalDraft(draft.id)"
                        >
                          {{ draft.name }}</button
                        ><small>{{ keepLabel }}</small></span
                      ></span
                    ><span role="cell"
                      ><span class="tag">{{ draft.version || "—" }}</span></span
                    ><span role="cell" class="cell-status"
                      ><span class="status-pill">Local draft</span></span
                    ><span role="cell"
                      ><time
                        [attr.datetime]="iso(draft.savedAt)"
                        [attr.title]="absolute(draft.savedAt)"
                        >Edited {{ relative(draft.savedAt) }}</time
                      ></span
                    ><span role="cell" class="cell-actions"
                      ><button
                        type="button"
                        class="tertiary danger sm"
                        [attr.aria-label]="
                          'Delete ' + draft.name + ' from this computer'
                        "
                        (click)="h.deleteLocalDraft(draft)"
                      >
                        <weave-icon name="trash" [size]="16" />Delete
                      </button></span
                    >
                  </div>
                }
              } @else {
                @for (record of h.visibleRecords; track record["id"]) {
                  @let selected = h.selectedRecord?.["id"] === record["id"];
                  @let status = shownPill(v, record);
                  <div
                    class="resource-row"
                    role="row"
                    [class.selected]="selected"
                  >
                    <span class="cell-main" role="cell"
                      ><span class="resource-icon" aria-hidden="true"
                        ><weave-icon [name]="icon(v)" [size]="16" /></span
                      ><span class="row-text"
                        ><button
                          type="button"
                          class="row-open"
                          [attr.aria-current]="selected ? 'true' : null"
                          (click)="h.open(record)"
                        >
                          {{ rowTitle(v, record, context()) }}
                        </button>
                        @if (rowSecondary(v, record, context()); as second) {
                          <small>{{ second }}</small>
                        }
                      </span></span
                    >
                    @switch (v) {
                      @case ("workflows") {
                        <span role="cell"
                          ><span class="tag">{{
                            text(record["version"]) || docVersion(record) || "—"
                          }}</span></span
                        ><span role="cell" class="cell-status">
                          <ng-container
                            *ngTemplateOutlet="
                              pillTemplate;
                              context: { $implicit: status }
                            " /></span
                        ><span role="cell">{{
                          when(record["updated_at"] ?? record["created_at"])
                        }}</span>
                      }
                      @case ("tasks") {
                        <span role="cell" class="cell-status">
                          <ng-container
                            *ngTemplateOutlet="
                              pillTemplate;
                              context: { $implicit: status }
                            " /></span
                        ><span role="cell">
                          @if (record["due_at"]) {
                            <time
                              [attr.datetime]="iso(record['due_at'])"
                              [attr.title]="absolute(record['due_at'])"
                              >{{ when(record["due_at"]) }}</time
                            >
                          } @else {
                            —
                          }
                        </span>
                      }
                      @case ("connections") {
                        <span role="cell">{{
                          text(record["connector"]) ? connector(record) : "—"
                        }}</span
                        ><span role="cell">{{
                          record["revision"]
                            ? "Revision " + record["revision"]
                            : "—"
                        }}</span>
                      }
                      @case ("email") {
                        <span role="cell"
                          ><time
                            [attr.datetime]="iso(lastMessage(record))"
                            [attr.title]="absolute(lastMessage(record))"
                            >{{ when(lastMessage(record)) }}</time
                          ></span
                        ><span role="cell" class="cell-status">
                          <ng-container
                            *ngTemplateOutlet="
                              pillTemplate;
                              context: { $implicit: status }
                            "
                        /></span>
                      }
                    }
                  </div>
                }
              }
            </div>
          </div>
          @if (h.nextCursor && !localTab()) {
            <button class="load-more" (click)="h.refresh(true)">
              Load more {{ noun() }}
            </button>
          }
          @if (h.selectedRecord && v !== "workflows") {
            @let record = h.selectedRecord;
            <section
              class="record-detail"
              role="complementary"
              aria-labelledby="record-detail-title"
              [attr.data-view]="v"
              [weaveModalSheet]="true"
              [sheetWhen]="sheetWhen.detail"
              sheetInitialFocus="#record-detail-title"
              (sheetDismiss)="h.closeRecord()"
            >
              @if (v === "tasks" && agentCard()?.effect; as effect) {
                <!-- What the call does to data comes first, in words. -->
                <p
                  class="notice review-effect"
                  id="review-effect"
                  [attr.data-tone]="
                    effect.tone === 'neutral' ? 'neutral' : null
                  "
                >
                  <weave-icon
                    [name]="effect.tone === 'neutral' ? 'info' : 'warning'"
                    [size]="16"
                  /><span>{{ effect.words }}</span>
                </p>
              }
              <header class="detail-header">
                <h2
                  id="record-detail-title"
                  tabindex="-1"
                  [attr.aria-describedby]="
                    v === 'tasks' && agentCard()?.effect
                      ? 'review-effect'
                      : null
                  "
                >
                  {{ rowTitle(v, record, context()) }}
                </h2>
                <button
                  class="icon-button"
                  aria-label="Close detail"
                  (click)="h.closeRecord()"
                >
                  <weave-icon name="close" />
                </button>
              </header>
              @if (shownPill(v, record); as status) {
                <p class="detail-status">
                  <span
                    class="status-pill"
                    [attr.data-tone]="tone(status.tone)"
                    >{{ status.label }}</span
                  >
                </p>
              }
              @switch (v) {
                @case ("tasks") {
                  <ng-container *ngTemplateOutlet="taskDetail" />
                }
                @case ("email") {
                  <ng-container *ngTemplateOutlet="emailDetail" />
                }
                @case ("connections") {
                  @if (record["unavailable"]) {
                    <p class="notice">
                      Studio can't show this connection. Its connector may have
                      been retired, or it was created by an older platform
                      version.
                    </p>
                  } @else {
                    @if (record["connector"] === aiConnector) {
                      <p class="notice" data-tone="info">
                        AI connections are set up and tested in Settings › AI
                        models.
                        <button
                          type="button"
                          class="tertiary"
                          (click)="h.openAiModels()"
                        >
                          Manage in Settings › AI models
                        </button>
                      </p>
                    }
                    <weave-connection-detail
                      [api]="h.api"
                      [connection]="record"
                      [canCheck]="
                        h.can('connection.manage', text(record['id']))
                      "
                    />
                  }
                }
              }
              @if (!record["unavailable"]) {
                <div class="action-row detail-refresh">
                  <button
                    type="button"
                    class="tertiary"
                    (click)="h.readDetail()"
                  >
                    <weave-icon name="refresh" [size]="16" />Refresh
                  </button>
                </div>
              }
            </section>
          }
        </div>
      }
    }
    <ng-template #pillTemplate let-status>
      @if (status) {
        <span class="status-pill" [attr.data-tone]="tone(status.tone)">{{
          status.label
        }}</span>
      } @else {
        <span class="muted">—</span>
      }
    </ng-template>
    <ng-template #taskDetail>
      @let record = h.selectedRecord!;
      @let facts = taskFacts();
      @let card = agentCard();
      @if (card) {
        <!-- An AI model wrote this task: everything it wrote is plain text. -->
        @if (leadFor(card, answerState()); as lead) {
          <p class="review-lead">{{ lead }}</p>
        }
        <section class="review-arguments" aria-labelledby="review-arguments">
          <header>
            <h3 id="review-arguments">
              {{ card.kind === "question" ? card.tool + " asks" : "Arguments" }}
            </h3>
            <span class="review-source"
              ><weave-icon name="agent" [size]="16" />Written by the AI
              model</span
            >
          </header>
          <!-- What the platform's lists flag, before any long value. -->
          @if (reviewWarning(card); as warning) {
            <p class="review-warning">
              <weave-icon name="warning" [size]="16" /><span>{{
                warning
              }}</span>
            </p>
          }
          <dl>
            @for (argument of card.arguments; track $index) {
              <div class="review-argument">
                <dt>{{ argument.name }}</dt>
                <dd
                  weaveReviewValue
                  [text]="argument.value"
                  [hiddenValue]="argument.hidden"
                ></dd>
                @if (argument.fixed) {
                  <dd class="review-source review-fixed">
                    <weave-icon name="lock" [size]="16" />Set by the workflow
                  </dd>
                }
                <!-- Only the platform's lists set these marks, never the value's text. -->
                @if (argument.partlyHidden) {
                  <dd class="review-source review-fixed review-partly-hidden">
                    <weave-icon name="lock" [size]="16" />Partly hidden by the
                    platform
                  </dd>
                }
                @if (argument.undeclared) {
                  <dd class="review-source review-fixed review-undeclared">
                    <weave-icon name="warning" [size]="16" />Not a field of this
                    tool
                  </dd>
                }
              </div>
            }
          </dl>
        </section>
        <!-- Where the answer stands: read once when it changes; once the answer
             settles, focus moves to it. -->
        <div class="review-answer" role="status">
          @if (answerLines(); as lines) {
            @if (lines.length) {
              <div class="notice" tabindex="-1" [attr.data-tone]="answerTone()">
                <p>
                  <strong>{{ lines[0] }}</strong>
                </p>
                @for (line of lines.slice(1); track $index) {
                  <p>{{ line }}</p>
                }
                @if (answerState()?.kind === "unread") {
                  <button type="button" (click)="readAgain(undefined, true)">
                    Read it again
                  </button>
                }
              </div>
            }
          }
        </div>
      }
      <dl class="task-metadata">
        @for (fact of card ? [] : facts.facts; track fact.label) {
          <dt>{{ fact.label }}</dt>
          <dd>{{ fact.value }}</dd>
        }
        <dt>Due</dt>
        <dd>
          @if (record["due_at"]) {
            <time [attr.datetime]="iso(record['due_at'])">{{
              dateWithRelative(record["due_at"])
            }}</time>
          } @else {
            No due date
          }
        </dd>
        @if (record["expires_at"]) {
          <dt>Expires</dt>
          <dd>
            <time [attr.datetime]="iso(record['expires_at'])">{{
              dateWithRelative(record["expires_at"])
            }}</time>
          </dd>
        }
        @if (record["decision_actor_id"]) {
          <dt>Decided by</dt>
          <dd>
            {{
              record["decision_actor_id"] === h.identity?.principal_id
                ? "You"
                : "Someone else"
            }}
          </dd>
        }
      </dl>
      @for (
        attachment of taskFiles();
        track attachment.label + attachment.file.id
      ) {
        @defer (on immediate) {
          <weave-file-picker
            [value]="attachment.file"
            [access]="h.taskFileAccess"
            [label]="attachment.label"
            [readOnly]="true"
          />
        }
      }
      @if (!card && hasKeys(facts.nested)) {
        <details class="disclosure">
          <summary>Technical details</summary>
          <pre>{{ h.pretty(facts.nested) }}</pre>
        </details>
      }
      @if (
        record["status"] === "ready" &&
        h.can("human_task.claim", text(record["id"]))
      ) {
        <div class="action-row">
          <button
            class="primary"
            [disabled]="h.busy !== '' || h.unknownCommand || h.taskConflict"
            (click)="h.taskCommand('claim')"
          >
            Claim task
          </button>
        </div>
      }
      @if (record["status"] === "claimed" && h.taskOwned() && !answerOver()) {
        <form class="human-decision-form" (submit)="$event.preventDefault()">
          <h3>Your decision</h3>
          <fieldset [disabled]="h.taskConflict">
            @for (taskId of [text(record["id"])]; track taskId) {
              <weave-task-form
                [fileAccess]="h.taskFileAccess"
                [schema]="taskSchema()"
                [choicePrompt]="
                  card?.kind === 'question'
                    ? 'Choose an answer'
                    : 'Choose a value'
                "
                [extraErrors]="answerErrorsOf()"
                (dataChange)="h.taskData = $event; clearAnswerErrors()"
                (validityChange)="h.taskFormValid = $event"
              />
            }
          </fieldset>
          @if (h.taskConfirm; as decision) {
            <div
              class="decision-confirm"
              role="group"
              aria-labelledby="decision-confirm-text"
            >
              <p id="decision-confirm-text">
                {{ verb(decision) }} {{ record["title"] || "this task" }}? You
                can't change this later.
              </p>
              <div class="action-row">
                <button
                  type="button"
                  data-initial-focus
                  [class.primary]="decision !== 'reject'"
                  [class.danger]="decision === 'reject'"
                  [class.solid]="decision === 'reject'"
                  [disabled]="h.busy !== '' || h.unknownCommand"
                  (click)="h.taskCommand('complete', decision)"
                >
                  {{ verb(decision) }}
                </button>
                <button type="button" (click)="h.cancelDecision()">Back</button>
              </div>
            </div>
          } @else {
            <div class="decision-bar">
              @for (decision of h.taskDecisions(); track decision) {
                @if (h.can("human_task.complete", text(record["id"]))) {
                  <button
                    type="button"
                    [attr.data-decision]="decision"
                    [class.primary]="decision !== 'reject'"
                    [class.danger]="decision === 'reject'"
                    [disabled]="
                      h.busy !== '' ||
                      h.unknownCommand ||
                      h.taskConflict ||
                      !h.taskFormValid
                    "
                    [attr.aria-disabled]="(card && answering()) || null"
                    [attr.aria-describedby]="
                      h.taskFormValid ? null : 'task-form-invalid'
                    "
                    (click)="
                      card ? answerTask(decision) : h.askDecision(decision)
                    "
                  >
                    {{
                      card?.kind === "question" ? "Send answer" : verb(decision)
                    }}
                  </button>
                }
              }
            </div>
            @if (card?.kind === "review") {
              <p class="hint">{{ approvalLine(card!) }}</p>
            }
            @if (!h.taskFormValid) {
              <p class="field-error" id="task-form-invalid">
                Correct the fields marked with an error.
              </p>
            }
          }
        </form>
        @if (h.can("human_task.release", text(record["id"]))) {
          <div class="action-row">
            <!-- Not while Studio doesn't know whether an answer arrived. -->
            <button
              [disabled]="
                h.busy !== '' ||
                h.unknownCommand ||
                h.taskConflict ||
                answering()
              "
              (click)="h.taskCommand('release')"
            >
              Release task
            </button>
          </div>
        }
      } @else if (record["status"] === "completed") {
        <h3>Recorded outcome</h3>
        @let output = outputFacts();
        <dl class="task-metadata">
          @if (output.decision) {
            <dt>Decision</dt>
            <dd>{{ verb(output.decision) }}</dd>
          }
          @for (fact of output.facts; track fact.label) {
            <dt>{{ fact.label }}</dt>
            <dd>{{ fact.value }}</dd>
          }
        </dl>
      } @else if (record["status"] === "claimed" && !h.taskOwned()) {
        <p class="hint">
          Claimed by someone else. It comes back to My tasks if they release it.
        </p>
      }
    </ng-template>
    <ng-template #emailDetail>
      @let record = h.selectedRecord!;
      <div class="email-thread">
        @for (message of h.messages(); track message["id"]) {
          <article
            class="mail-message"
            [class.outbound]="message['direction'] === 'outbound'"
          >
            <header>
              <strong>{{ h.mail(message)["sender"] }}</strong
              ><span
                class="status-pill"
                [attr.data-tone]="emailTone(message['state'])"
                >{{ emailLabel(message["state"]) }}</span
              >
            </header>
            <p class="mail-meta">
              To: {{ recipients(message) }} ·
              <time [attr.datetime]="iso(message['accepted_at'])">{{
                absolute(message["accepted_at"]) || text(message["accepted_at"])
              }}</time>
            </p>
            <h3>{{ h.mail(message)["subject"] }}</h3>
            <p class="mail-body">{{ h.mail(message)["text"] }}</p>
          </article>
        }
      </div>
      <p class="hint">Mail servers don't confirm delivery or reading.</p>
      @if (h.emailSubmission; as submission) {
        <div class="submission-status" role="status">
          @switch (submission["state"]) {
            @case ("unknown") {
              <div class="notice">
                <p>
                  We couldn't confirm it was sent. Check the status before
                  sending again.
                </p>
                <button type="button" (click)="h.reconcileEmail()">
                  Check status
                </button>
              </div>
            }
            @case ("queued") {
              <p>
                <span class="status-pill" data-tone="warning"
                  >Waiting to send</span
                >
              </p>
              @if (h.can("email.send")) {
                <button
                  type="button"
                  [disabled]="h.busy !== '' || h.unknownCommand"
                  (click)="h.executeEmail()"
                >
                  Send now
                </button>
              }
            }
            @default {
              <p>
                <span
                  class="status-pill"
                  [attr.data-tone]="emailTone(submission['state'])"
                  >{{ emailLabel(submission["state"]) }}</span
                >
              </p>
            }
          }
        </div>
      }
      @if (h.can("email.send", text(record["id"]))) {
        <div class="field reply-field">
          <label for="email-reply">Reply</label>
          <textarea
            id="email-reply"
            class="reply-editor"
            [value]="h.reply"
            (input)="h.reply = h.value($event)"
            placeholder="Write a plain-text reply"
            aria-label="Email reply"
          ></textarea>
        </div>
        <div class="action-row">
          <button
            class="primary"
            [disabled]="!h.reply.trim() || h.busy !== '' || h.unknownCommand"
            (click)="h.sendReply()"
          >
            Send reply
          </button>
        </div>
      }
    </ng-template>`,
})
export class RecordsView {
  /** The editor shell, which owns every list and command. */
  host = input.required<App>();
  readonly sheetWhen = sheetWhen;
  readonly aiConnector = aiConnector;
  readonly taskStatuses: [string, string][] = [
    ["ready", "Ready to claim"],
    ["claimed", "Claimed"],
    ["completed", "Completed"],
    ["expired", "Expired"],
    ["cancelled", "Canceled"],
  ];
  readonly libraryTabs: ["workflows" | "drafts" | "local", string][] = [
    ["workflows", "Published"],
    ["drafts", "Drafts"],
    ["local", "On this computer"],
  ];
  readonly countLabel = countLabel;
  readonly rowTitle = rowTitle;
  readonly rowSecondary = rowSecondary;
  readonly rowStatus = rowStatus;
  /** One object per label and tone, so template bindings stay stable. */
  private pills = new Map<string, Pill | null>();
  pill(view: ListView, record: Json): Pill | null {
    return this.stable(rowStatus(view, record, this.context()));
  }
  private stable(status: Pill | null): Pill | null {
    const key = status ? `${status.label}|${status.tone}` : "";
    if (!this.pills.has(key)) this.pills.set(key, status);
    return this.pills.get(key)!;
  }
  readonly when = (value: unknown) => when(value);
  readonly shortId = shortId;
  readonly dateWithRelative = (value: unknown) => dateWithRelative(value);
  private contextCache: { key: unknown[]; value: RowContext } = {
    key: [],
    value: {},
  };

  listView(): ShownView {
    const view = this.host().view as View;
    return (["workflows", "tasks", "email", "connections"] as const).includes(
      view as ShownView,
    )
      ? (view as ShownView)
      : "workflows";
  }
  page() {
    return pages[this.listView()];
  }
  subtitle() {
    const h = this.host();
    if (this.listView() !== "connections") return this.page()[1];
    return `The APIs and systems your workflows use${
      h.workspaceText ? ` in ${h.workspaceText}` : ""
    }. You choose one for each connection slot when you activate a version.`;
  }
  platformCopy() {
    return needPlatform[this.listView()] ?? ["", ""];
  }
  noun() {
    return countLabel(this.listView(), 2).replace(/^2 /, "");
  }
  columnsFor(view: ShownView) {
    return columns[view];
  }
  icon(view: ShownView) {
    return icons[view];
  }
  /** The person is signed out (not expired): a calm banner offers Sign in. */
  signedOut() {
    const h = this.host();
    return h.platformSignedOut && !h.platformNotice;
  }
  /** The desktop app's window keeps no browser data after it quits. */
  readonly desktop = isDesktopShell();
  readonly keepLabel = localKeepLabel(this.desktop);
  localTab() {
    return (
      this.listView() === "workflows" &&
      this.host().libraryCollection === "local"
    );
  }
  localRows(): LocalDraftEntry[] {
    const query = this.host().search.toLowerCase();
    return this.host().localList.filter(
      (draft) => !query || draft.name.toLowerCase().includes(query),
    );
  }
  rowCount() {
    return this.localTab()
      ? this.localRows().length
      : this.host().visibleRecords.length;
  }
  chooseLibrary(tab: "workflows" | "drafts" | "local") {
    const h = this.host();
    if (h.libraryCollection === tab) return;
    h.libraryCollection = tab;
    h.records = [];
    h.nextCursor = null;
    void h.refresh();
  }
  emptyHeading() {
    const h = this.host();
    if (h.search) return "No matching results";
    if (this.localTab()) return "Nothing on this computer yet";
    return {
      workflows: "No workflows yet",
      tasks: "No tasks for you right now",
      email: "No email threads yet",
      connections: "No connections yet",
    }[this.listView()];
  }
  emptyText() {
    const h = this.host();
    if (h.search) return "Try a different search.";
    if (this.localTab())
      return this.desktop
        ? "Workflows you create here are kept on this computer until you publish them."
        : "Workflows you create here are kept in this browser until you publish them.";
    return {
      workflows: "Start from a blank canvas or a template.",
      tasks:
        "People get tasks when a run reaches a human task step. They appear here when they're ready to claim.",
      email: "Threads appear when a workflow sends or receives email.",
      connections:
        "Add a connection for each API or system your workflows call.",
    }[this.listView()];
  }
  /** The row context, rebuilt only when what it depends on changes. */
  context(): RowContext {
    const h = this.host();
    const key = [
      h.identity,
      // Every change to the published versions replaces the map, so its identity is the key.
      h.workflowVersions,
      h.activationsByVersion,
      h.workspaceNames?.environment,
      h.libraryCollection,
      h.knownRuns.size,
    ];
    if (key.some((part, i) => part !== this.contextCache.key[i]))
      this.contextCache = {
        key,
        value: {
          principal: h.identity?.principal_id ?? null,
          versions: h.workflowVersions,
          activations: h.activationsByVersion,
          environment: h.workspaceNames?.environment ?? "",
          library: h.libraryCollection,
          runs: h.knownRuns,
        },
      };
    return this.contextCache.value;
  }
  tone(tone: Tone) {
    return toneAttribute(tone);
  }
  text(value: unknown) {
    return typeof value === "string" ? value : "";
  }
  docVersion(record: Json) {
    const document = record["document"] as
      | { metadata?: { version?: string } }
      | undefined;
    return document?.metadata?.version ?? "";
  }
  connector(record: Json) {
    return rowSecondary("connections", record);
  }
  lastMessage(record: Json) {
    return (
      record["last_message_at"] ?? record["updated_at"] ?? record["created_at"]
    );
  }
  iso(value: unknown) {
    return isoTime(value) || null;
  }
  absolute(value: unknown) {
    return absoluteTime(value);
  }
  relative(value: unknown) {
    return relativeTime(value) || "recently";
  }
  hasKeys(value: Json) {
    return Object.keys(value).length > 0;
  }
  /** The task's form; a review's comment says the model reads it when you reject. */
  taskSchema() {
    const form = (this.host().selectedRecord?.["form_schema"] ?? {}) as Schema;
    const card = this.agentCard();
    if (!card) return form;
    // One object per form and card kind: a new one would reset what was typed.
    if (this.formCache?.form !== form || this.formCache.kind !== card.kind)
      this.formCache = {
        form,
        kind: card.kind,
        shown: reviewFormSchema(card, form),
      };
    return this.formCache.shown;
  }
  private formCache: {
    form: Schema;
    kind: string;
    shown: Schema;
  } | null = null;
  /** A question's required fields left empty when Send answer was pressed. */
  private readonly answerErrors = signal<
    ReadonlyMap<string, Record<string, string>>
  >(new Map());
  /** The open question's own errors: another question's never show on it. */
  answerErrorsOf(): Record<string, string> {
    return this.answerErrors().get(this.selectedId()) ?? NO_ERRORS;
  }
  clearAnswerErrors() {
    const id = this.selectedId();
    if (!this.answerErrors().has(id)) return;
    this.answerErrors.update((all) => {
      const next = new Map(all);
      next.delete(id);
      return next;
    });
  }
  taskFacts() {
    return contextFacts(this.host().selectedRecord?.["context"]);
  }
  readonly approvalLine = approvalLine;
  readonly reviewWarning = reviewWarning;
  private cdr = inject(ChangeDetectorRef);
  private injector = inject(Injector);
  /**
   * Where each answer to an agent's task stands, by task ID, with the button
   * last pressed (the platform's recorded decision may differ). A reply for
   * one task never changes another's.
   */
  private readonly answers = signal<
    ReadonlyMap<
      string,
      {
        state: AnswerState;
        pressed: string;
        sent?: unknown;
        /** The task's revision the state was read at: a newer one means the platform moved on. */
        revision: number;
      }
    >
  >(new Map());
  /** The revision Studio has for a task: the open record's, else its row's. */
  private revisionOf(id: string): number {
    const h = this.host();
    const record =
      h.selectedRecord?.["id"] === id
        ? h.selectedRecord
        : h.records.find((item) => item["id"] === id);
    return Number(record?.["revision"]) || 0;
  }
  private selectedId(): string {
    return this.text(this.host().selectedRecord?.["id"]);
  }
  answerState(): AnswerState | null {
    return this.answerStateOf(this.selectedId());
  }
  /** Where a task's answer stands, while that still says where the task stands. */
  private answerStateOf(id: string): AnswerState | null {
    const answer = this.answers().get(id);
    if (!answer) return null;
    // An answer on its way, or one Studio doesn't know arrived, holds the
    // buttons whatever the task's revision: a Refresh never frees them.
    const pending = ["sending", "unknown", "unread"].includes(
      answer.state.kind,
    );
    // A settled state ends when the task changed since (released, claimed
    // back, reassigned back): it no longer says where the task stands.
    return pending || this.revisionOf(id) <= answer.revision
      ? answer.state
      : null;
  }
  private pressedFor(id: string): string {
    return this.answers().get(id)?.pressed ?? "";
  }
  /** A question's last answer sent, to tell when the platform recorded an earlier one. */
  private sentFor(id: string): unknown {
    return this.answers().get(id)?.sent;
  }
  /** The answer reached an end the platform won't change: no decision is left to send. */
  answerOver(): boolean {
    return answerSettled(this.answerState());
  }
  readonly leadFor = leadFor;
  /**
   * A record's chip, in its row and in its detail alike: an agent's task
   * whose answer Studio knows expired, or whose run ended, says so before the
   * platform's record catches up.
   */
  shownPill(view: ListView, record: Json): Pill | null {
    const kind =
      view === "tasks"
        ? this.answerStateOf(this.text(record["id"]))?.kind
        : undefined;
    if (kind === "expired")
      return this.pill(view, { ...record, status: "expired" });
    if (kind === "ended") {
      const ended = this.pill(view, { ...record, status: "cancelled" });
      return ended && this.stable({ ...ended, label: "Run ended" });
    }
    return this.pill(view, record);
  }
  /** Approve, Reject and Send answer wait while Studio doesn't know whether an answer arrived. */
  answering(): boolean {
    const kind = this.answerState()?.kind;
    return kind === "sending" || kind === "unknown" || kind === "unread";
  }
  answerLines(): string[] {
    const card = this.agentCard();
    const state = this.answerState();
    if (!card || !state) return [];
    const comment = this.host().taskData["comment"];
    return answerWords(state, card, typeof comment === "string" ? comment : "");
  }
  answerTone(): string {
    switch (this.answerState()?.kind) {
      case "sent":
        return "success";
      case "refused":
        return "danger";
      case "unknown":
      case "unread":
        return "";
      default:
        return "neutral";
    }
  }
  private setAnswer(
    task: string,
    state: AnswerState,
    pressed?: string,
    /** The control that had focus is gone (Read it again): focus goes to what happened. */
    focus = false,
  ) {
    this.answers.update((answers) =>
      new Map(answers).set(task, {
        state,
        pressed: pressed ?? answers.get(task)?.pressed ?? "",
        sent: answers.get(task)?.sent,
        revision: this.revisionOf(task),
      }),
    );
    this.cdr.markForCheck();
    // A final state removes the decision form and its focused button.
    const final = ["sent", "other", "taken", "expired", "ended"].includes(
      state.kind,
    );
    if ((final || focus) && task === this.selectedId())
      afterNextRender(
        () =>
          document
            .querySelector<HTMLElement>(".review-answer .notice")
            ?.focus(),
        { injector: this.injector },
      );
  }
  /**
   * The task as the platform now has it, in the detail and the list. A task
   * that still waits keeps its form, and the comment or answer in it: only
   * its revision moves, for the next answer.
   */
  private keep(task: Record<string, unknown>) {
    const h = this.host();
    const id = task["id"];
    const shown = h.selectedRecord?.["id"] === id ? h.selectedRecord : null;
    const listed = h.records.find((item) => item["id"] === id);
    // The same task, still in the same hands: only its revision moves.
    const known = shown ?? listed;
    if (
      known?.["status"] === task["status"] &&
      known?.["claimant_id"] === task["claimant_id"]
    ) {
      for (const item of [shown, listed])
        if (item) item["revision"] = task["revision"];
      return;
    }
    if (shown) h.selectedRecord = task;
    h.records = h.records.map((item) => (item["id"] === id ? task : item));
  }
  /**
   * Sends an answer to an agent's review or question. When no answer comes
   * back, Studio says it doesn't know whether it arrived and reads the task
   * again; it never sends the answer a second time by itself.
   */
  async answerTask(decision: string) {
    const h = this.host();
    const task = h.selectedRecord;
    if (!task || this.answering()) return;
    const id = this.text(task["id"]);
    const form = document.querySelector<HTMLFormElement>(
      ".human-decision-form",
    );
    if (form && !form.reportValidity()) return;
    const card = this.agentCard();
    const missing = card
      ? missingAnswers(card, this.taskSchema(), h.taskData)
      : {};
    if (Object.keys(missing).length) {
      this.answerErrors.update((all) => new Map(all).set(id, missing));
      this.cdr.markForCheck();
      // Focus the first field that needs an answer: its description and
      // invalid mark say why nothing was sent.
      afterNextRender(
        () =>
          document
            .querySelector<HTMLElement>(
              '.human-decision-form [aria-invalid="true"]',
            )
            ?.focus(),
        { injector: this.injector },
      );
      return;
    }
    // A question's answer is its form: kept to compare with what the platform records.
    this.answers.update((answers) =>
      new Map(answers).set(id, {
        state: { kind: "sending" },
        pressed: decision,
        sent:
          card?.kind === "question" ? structuredClone(h.taskData) : undefined,
        revision: this.revisionOf(id),
      }),
    );
    this.cdr.markForCheck();
    try {
      const result = await h.api.mutate<Record<string, unknown>>(
        `${h.api.environment}/human-tasks/${encodeURIComponent(id)}/complete`,
        "POST",
        { expected_revision: task["revision"], decision, data: h.taskData },
      );
      this.keep(result);
      this.setAnswer(
        id,
        readAnswer(
          result,
          h.identity?.principal_id,
          decision,
          this.sentFor(id),
        ),
      );
    } catch (e) {
      // A 409 changed nothing: the task is over or moved on, so read it and
      // say what it holds (the first answer may have landed meanwhile).
      // The platform refuses an expired task at once and closes it later. A
      // passed workflow deadline reads the same, so the task says which.
      if (e instanceof ApiError && e.code === "WV-HUMAN-TASK-EXPIRED")
        await this.readAfterExpiry(id, describeError(e).message);
      else if (e instanceof ApiError && e.status === 409)
        await this.readAfterRefusal(id, describeError(e).message);
      // Only an answer from the platform is a refusal; anything else may have arrived.
      else if (e instanceof ApiError && e.status < 500 && e.status !== 408)
        this.setAnswer(id, {
          kind: "refused",
          reason: describeError(e).message,
        });
      else await this.readAgain(id);
    }
  }
  /**
   * After a 409 expiry: "Task or workflow deadline has elapsed" also comes
   * when the run ended, so it reads the task; the task's own expiry needs no
   * read. A read Studio can't make leaves it expired, as the platform said.
   */
  private async readAfterExpiry(id: string, reason: string) {
    if (!/deadline/i.test(reason)) {
      this.setAnswer(id, { kind: "expired" });
      return;
    }
    const h = this.host();
    try {
      const task = await h.api.request<Record<string, unknown>>(
        `${h.api.environment}/human-tasks/${encodeURIComponent(id)}`,
      );
      this.keep(task);
      this.setAnswer(
        id,
        answerAfterExpiry(
          task,
          h.identity?.principal_id,
          this.pressedFor(id),
          this.sentFor(id),
        ),
      );
    } catch {
      this.setAnswer(id, { kind: "expired" });
    }
  }
  /** Reads the task after a 409, taking its new revision; the refusal shows only while it still waits. */
  private async readAfterRefusal(id: string, reason: string) {
    const h = this.host();
    try {
      const task = await h.api.request<Record<string, unknown>>(
        `${h.api.environment}/human-tasks/${encodeURIComponent(id)}`,
      );
      this.keep(task);
      this.setAnswer(
        id,
        answerAfterRefusal(
          task,
          h.identity?.principal_id,
          this.pressedFor(id),
          reason,
          this.sentFor(id),
        ),
      );
    } catch {
      // Studio can't tell what the task holds now: Read it again is the way out.
      this.setAnswer(id, { kind: "unread" });
    }
  }
  /** Reads the task again; never sends the answer again. */
  async readAgain(id = this.selectedId(), focus = false) {
    const h = this.host();
    if (!id) return;
    this.setAnswer(id, { kind: "unknown" });
    try {
      const task = await h.api.request<Record<string, unknown>>(
        `${h.api.environment}/human-tasks/${encodeURIComponent(id)}`,
      );
      this.keep(task);
      this.setAnswer(
        id,
        readAnswer(
          task,
          h.identity?.principal_id,
          this.pressedFor(id),
          this.sentFor(id),
        ),
        undefined,
        focus,
      );
    } catch {
      this.setAnswer(id, { kind: "unread" }, undefined, focus);
    }
  }
  /** The review card of a task an AI model wrote, or null. */
  agentCard() {
    return agentReview(this.host().selectedRecord);
  }
  taskFiles() {
    const record = this.host().selectedRecord;
    return [
      ...filesIn(record?.["context"], "Context"),
      ...filesIn(record?.["output"], "Answer"),
    ];
  }
  outputFacts() {
    const output = (this.host().selectedRecord?.["output"] ?? {}) as Json;
    return {
      decision: this.text(output["decision"]),
      facts: contextFacts(output["data"] ?? {}).facts,
    };
  }
  /** "approve" reads "Approve". */
  verb(decision: string) {
    return decision.charAt(0).toUpperCase() + decision.slice(1);
  }
  emailLabel(state: unknown) {
    return statusLabel("email", state);
  }
  emailTone(state: unknown) {
    return toneAttribute(statusTone("email", state));
  }
  recipients(message: Json) {
    const to = this.host().mail(message)["to"];
    return Array.isArray(to) ? to.join(", ") : this.text(to);
  }
}
