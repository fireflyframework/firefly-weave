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
// The workflow editor: the editor bar, the canvas (or the source, outline
// and runs), step details and the diagnostics strip. Loaded lazily (@defer)
// when a workflow opens, so the initial bundle stays small; the shell passes
// itself as the host and keeps owning the workflow and every command.
import {
  ChangeDetectionStrategy,
  Component,
  type DoCheck,
  type OnDestroy,
  computed,
  inject,
  input,
  viewChild,
} from "@angular/core";
import { Icon } from "../icon";
import { StepDetailsMount } from "../editor/ndv/step-details-mount";
import { RowMenu, type RowMenuItem } from "../row-menu";
import { DiagnosticsList, type ChosenFix } from "./diagnostics-list";
import { PublishDialog } from "../editor/transactions/publish-dialog";
import { publishSummary } from "../editor/transactions/publish-summary";
import { runProblemFix } from "../editor/transactions/run-fix";
import { RunLogPanel } from "../editor/debugger/run-log-panel";
import { CanvasView } from "../editor/canvas/canvas-view";
import { AddStepFailed } from "../editor/add-step/add-step-failed";
import { AddStepPanel } from "../editor/add-step/add-step-panel";
import { handOverLinkedRun, parseRunsLink } from "../editor/runs-tab/run-links";
import { RunsView } from "../editor/runs-tab/runs-view";
import type { App } from "../app";
import { DialogService } from "../dialog";
import { workflowTestItem } from "../editor/activation/execute-in-environment";
import { connectionsPort } from "../editor/connections/connections-port";
import { readFailedNotice } from "../editor/state/session-only";

/** The narrowest window whose editor bar has room for Execute workflow's split. */
const SPLIT_MIN_WIDTH = 1024;
/** What a view's tab says, where it differs from the view's name in the shell. */
const VIEW_LABELS: Readonly<Record<string, string>> = { Designer: "Canvas" };
const viewLabel = (view: string) => VIEW_LABELS[view] ?? view;

@Component({
  selector: "weave-designer",
  // A view of the shell's state: checked whenever the shell renders.
  changeDetection: ChangeDetectionStrategy.Eager,
  standalone: true,
  imports: [
    Icon,
    StepDetailsMount,
    RowMenu,
    DiagnosticsList,
    PublishDialog,
    RunLogPanel,
    CanvasView,
    AddStepFailed,
    AddStepPanel,
    RunsView,
  ],
  // No box of its own: the bar, the grid and the strip lay out in the
  // shell's main column.
  styles: [
    `
      :host {
        display: contents;
      }
      /* Apart from Advanced JSON under it, so neither is pressed for the other. */
      .agent-open-details {
        display: block;
        margin-bottom: 12px;
      }
      /* Execute workflow and its menu read as one control, as in step details;
         both stay children of the toolbar group, whose rules size them. */
      .execute-workflow.has-ways {
        border-top-right-radius: 0;
        border-bottom-right-radius: 0;
      }
      .execute-more {
        margin-inline-start: -6px;
      }
      .execute-more ::ng-deep .row-menu-toggle {
        width: var(--control-md);
        min-width: var(--control-md);
        padding: 0;
        border-top-left-radius: 0;
        border-bottom-left-radius: 0;
        background: var(--accent);
        border-color: var(--accent);
        border-left-color: var(--accent-press);
        color: var(--on-accent);
      }
      /* The bar hides its menus' icons on a phone; this one is only its chevron. */
      .execute-more ::ng-deep .row-menu-toggle weave-icon {
        display: inline-flex;
      }
      .editor-views button weave-icon {
        margin-right: 6px;
      }
      .test-data-notice {
        margin: var(--space-2) var(--space-4) 0;
        align-items: center;
        color: var(--text);
      }
      .test-data-notice weave-icon {
        flex: none;
        color: var(--warning-ink);
      }
      /* Two lines and Try again: the icon on the first line, the button at
         the end; in a narrow editor column, the button on a row of its own
         under the text. The column's width changes with the inspector, so
         the notice measures itself. */
      .test-data-unread {
        container: unread / inline-size;
        flex-wrap: wrap;
        align-items: flex-start;
        column-gap: var(--space-3);
        row-gap: var(--space-2);
      }
      .test-data-unread weave-icon {
        margin-top: 2px;
      }
      .test-data-unread p {
        flex: 1 1 0;
        min-width: 0;
        max-inline-size: 60ch;
        margin: 0;
      }
      .test-data-unread button {
        flex: none;
      }
      @container unread (max-width: 767px) {
        /* The text takes the row; the button starts under it, at its width. */
        .test-data-unread p {
          flex-basis: calc(100% - 16px - var(--space-3));
        }
        .test-data-unread button {
          width: auto;
          margin-left: calc(16px + var(--space-3));
        }
      }
      /* The Runs tab: the list and the run edge to edge, nothing to edit
         beside them. */
      .editor-grid.runs-mode {
        grid-template-columns: minmax(0, 1fr);
        gap: 0;
        padding: 0;
      }
      .editor-grid.runs-mode .canvas-panel {
        border: 0;
        border-radius: 0;
      }
      /* Four views: 44 px tabs on touch. At 767 px and below they fold into
         one menu button on the name's line, on every view: the name keeps
         its room, the settings gear its 44 px target, and the bar its
         height. */
      @media (max-width: 767px), (pointer: coarse) {
        .editor-views button {
          min-height: var(--control-touch);
        }
      }
      .editor-view-switcher {
        display: none;
      }
      @media (max-width: 767px) {
        .editor-views {
          display: none;
        }
        /* At the top of the name's row, not centered on the two-line
           heading: one center line with the name, the gear and the status,
           and no move when the view changes. */
        .editor-view-switcher {
          display: inline-flex;
          align-self: start;
        }
      }
    `,
  ],
  template: `@let h = host();
    <!-- Identity and views above an aligned command row. -->
    <div class="editor-bar">
      <div class="editor-heading">
        <div class="editor-identity">
          <button
            type="button"
            class="back-link"
            (click)="h.navigate('workflows')"
          >
            Workflows /
          </button>
          <h1 [attr.title]="h.model.definition.metadata.name">
            {{ h.model.definition.metadata.name }}
          </h1>
          <span class="tag version-badge">{{
            h.model.definition.metadata.version
          }}</span>
          <!-- Workflow settings edit: the Runs tab doesn't offer them. -->
          @if (h.tab !== "Runs") {
            <button
              type="button"
              class="icon-button workflow-settings-button"
              aria-label="Open workflow settings"
              title="Open workflow settings"
              (click)="h.openSettingsDialog()"
            >
              <weave-icon name="settings" [size]="16" />
            </button>
          }
          @if (h.statusChip; as chip) {
            @if (chip.retry) {
              <button
                type="button"
                class="pill status-chip status-retry"
                [attr.data-tone]="chip.tone || null"
                [attr.title]="chip.text"
                (click)="h.retrySave()"
              >
                <span class="status-text">{{ chip.text }}</span>
              </button>
            } @else {
              <span
                class="pill status-chip"
                [attr.data-tone]="chip.tone || null"
                [attr.title]="chip.text"
                ><span class="status-text">{{ chip.text }}</span></span
              >
            }
          }
        </div>
        <ol class="workflow-progress" aria-label="Workflow progress">
          <li
            [attr.aria-current]="
              h.lifecycle !== 'published' && h.lifecycle !== 'active'
                ? 'step'
                : null
            "
          >
            Draft
          </li>
          <li [attr.aria-current]="h.lifecycle === 'published' ? 'step' : null">
            Published
          </li>
          <li [attr.aria-current]="h.lifecycle === 'active' ? 'step' : null">
            Active
          </li>
        </ol>
      </div>
      <div
        class="editor-views"
        role="tablist"
        aria-label="Workflow views"
        (keydown)="h.viewKey($event)"
      >
        @for (t of h.editorViews; track t) {
          <button
            type="button"
            role="tab"
            [id]="'view-tab-' + t.toLowerCase()"
            aria-controls="editor-view"
            [attr.aria-selected]="h.tab === t"
            [attr.tabindex]="h.tab === t ? 0 : -1"
            (click)="h.selectTab(t)"
          >
            @if (t === "Runs") {
              <weave-icon name="runHistory" [size]="16" />
            }
            {{ viewLabel(t) }}
          </button>
        }
      </div>
      <!-- At 767 px and below: the tabs above, folded into one menu button
           that names the view shown. -->
      <weave-row-menu
        class="editor-view-switcher"
        icon="chevronDown"
        [iconSize]="16"
        [text]="viewLabel(h.tab)"
        [label]="'Workflow view: ' + viewLabel(h.tab)"
        [items]="viewItems()"
      />
      <!-- Every command edits, checks or executes the draft: the Runs tab,
           which reads runs that happened, draws none of them. -->
      @if (h.tab !== "Runs") {
        <div
          class="editor-toolbar"
          role="toolbar"
          aria-label="Workflow commands"
        >
          <div class="toolbar-group" role="group" aria-label="Edit workflow">
            <button
              type="button"
              class="insert-popover-button add-step-button"
              aria-label="Add a step"
              aria-haspopup="dialog"
              [attr.aria-expanded]="!!h.addStep"
              [attr.aria-disabled]="h.editingLocked || h.model.readonly || null"
              (click)="h.openAddStepFromToolbar($event)"
            >
              <weave-icon name="plus" /><span class="insert-label"
                >Add a step</span
              >
            </button>
            <button
              type="button"
              class="icon-button wide-only"
              aria-label="Undo"
              title="Undo (⌘/Ctrl Z)"
              [disabled]="!h.model.canUndo || h.editingLocked"
              (click)="h.undo()"
            >
              <weave-icon name="undo" /></button
            ><button
              type="button"
              class="icon-button wide-only"
              aria-label="Redo"
              title="Redo (⌘/Ctrl Shift Z)"
              [disabled]="!h.model.canRedo || h.editingLocked"
              (click)="h.redo()"
            >
              <weave-icon name="redo" />
            </button>
          </div>
          <div class="toolbar-group" role="group" aria-label="Check workflow">
            <button
              type="button"
              [attr.aria-disabled]="h.busy !== '' || null"
              [attr.aria-label]="
                h.busy === 'validate' ? 'Validating…' : 'Validate'
              "
              title="Validate"
              (click)="h.runCommand('validate')"
            >
              <weave-icon name="check" /><span class="validate-label">{{
                h.busy === "validate" ? "Validating…" : "Validate"
              }}</span>
            </button>
            @let ways = executeWays();
            <button
              type="button"
              class="primary execute-workflow"
              [class.has-ways]="ways.length > 0"
              aria-label="Execute workflow"
              title="Execute workflow (Ctrl/Cmd+Enter)"
              (click)="h.executeWorkflow()"
            >
              <weave-icon name="execute" /><span class="execute-label"
                >Execute<span class="execute-label-rest"> workflow</span></span
              >
            </button>
            @if (ways.length) {
              <weave-row-menu
                class="execute-more"
                label="More ways to execute"
                icon="chevronDown"
                [items]="ways"
              />
            }
          </div>
          @if (!h.profile) {
            <details
              #localHelp
              class="toolbar-help"
              (keydown.escape)="closeHelp(localHelp, $event)"
            >
              <summary
                aria-label="About local authoring"
                title="About local authoring"
              >
                i
              </summary>
              <div class="toolbar-help-content">
                <p>
                  Your draft is kept on this computer. Save to file downloads a
                  copy. Connect to a platform to publish, activate and run it.
                </p>
                <button
                  type="button"
                  class="text-link"
                  (click)="h.menuChoice('connect')"
                >
                  Connect to a platform
                </button>
              </div>
            </details>
          }
          <div
            class="toolbar-group toolbar-lifecycle"
            role="group"
            aria-label="Save and run"
          >
            @if (h.profile) {
              <button
                type="button"
                class="primary"
                [attr.aria-disabled]="h.primaryBlocker ? true : null"
                [attr.aria-describedby]="
                  h.primaryBlocker ? 'primary-blocked' : null
                "
                (click)="h.runCommand(h.primaryCommand)"
              >
                {{ h.primaryLabel }}
              </button>
            } @else {
              <button
                type="button"
                class="primary"
                title="Save to file (⌘/Ctrl S)"
                aria-label="Save to file"
                (click)="h.runCommand('export')"
              >
                <weave-icon name="download" /><span class="save-label"
                  >Save to file</span
                ><span class="compact-save-label">Save</span>
              </button>
            }
            @let more = moreMenu();
            @if (more.length) {
              <weave-row-menu label="More" text="More" [items]="more" />
            }
          </div>
        </div>
      }
    </div>

    <!-- Why a command the person pressed can't run. -->
    <span class="sr-only" id="primary-blocked">{{ h.primaryBlocker }}</span>
    <p class="command-note" role="status">{{ h.commandNote }}</p>
    <!-- Why the workflow's test data is empty: unreadable, or holding data
         from runs this account can't read. -->
    @if (h.testData?.notice(); as said) {
      <div class="notice test-data-notice" data-tone="warning" role="status">
        <weave-icon name="lock" [size]="16" /><span>{{ said }}</span>
      </div>
    }
    <!-- Reading the platform's test data failed: changes last this session only. -->
    @if (h.testData?.readFailed()) {
      <div class="notice test-data-notice test-data-unread" data-tone="warning">
        <weave-icon name="warning" [size]="16" />
        <!-- Once the session ended, Try again isn't offered: the line
             doesn't name it. -->
        @let unread =
          readFailedNotice(
            !!h.testData.changedAfterFailedRead() && !h.sessionLost
          );
        <p role="status">
          <strong>{{ unread[0] }}</strong
          ><br />{{ unread[1] }}
        </p>
        <!-- After the session ended, a read can only fail again. -->
        @if (!h.sessionLost) {
          <button type="button" class="sm" (click)="h.retryTestDataRead()">
            Try again
          </button>
        }
      </div>
    }
    @if (h.recoveryOffer) {
      <div class="recovery-note" role="status">
        <weave-icon name="info" [size]="16" />
        <span class="recovery-text"
          >This computer has changes to this draft that weren't saved. Restore
          them?</span
        >
        <span class="recovery-actions">
          <button
            type="button"
            class="sm primary"
            (click)="h.restoreRecovery()"
          >
            Restore
          </button>
          <button type="button" class="sm" (click)="h.discardRecovery()">
            Discard
          </button>
        </span>
      </div>
    }
    <div
      class="editor-grid no-palette"
      [class.source-mode]="h.tab === 'Source'"
      [class.runs-mode]="h.tab === 'Runs'"
    >
      <section
        class="canvas-panel"
        [class.with-run-log]="
          h.tab !== 'Runs' && h.runLogOpen() && !!h.execution
        "
        id="editor-view"
        role="tabpanel"
        [attr.aria-labelledby]="'view-tab-' + h.tab.toLowerCase()"
      >
        @if (h.tab === "Source") {
          <div class="source-heading">
            <div>
              <h2>Workflow source</h2>
              <p>
                {{
                  h.model.readonly
                    ? "Read-only until the source is fixed. The last valid graph is kept."
                    : "YAML and graph share one workflow definition."
                }}
              </p>
            </div>
            <select
              aria-label="Source format"
              [value]="h.model.format"
              (change)="h.changeFormat($event)"
            >
              <option value="yaml">YAML</option>
              <option value="json">JSON</option></select
            ><button
              class="primary"
              [attr.aria-disabled]="h.editingLocked || null"
              (click)="!h.editingLocked && h.updateSource()"
            >
              Apply changes
            </button>
          </div>
          <textarea
            class="source-editor"
            spellcheck="false"
            wrap="off"
            aria-label="Workflow source"
            [readOnly]="h.editingLocked"
            [value]="h.sourceBuffer"
            (input)="h.sourceInput($event)"
          ></textarea>
          @if (h.model.error) {
            <div class="source-error" role="alert">{{ h.model.error }}</div>
          }
        } @else if (h.tab === "Outline") {
          <div class="outline-heading">
            <h2>Outline</h2>
            <p>
              Arrow keys move through the steps. Press Enter to open a step's
              details.
            </p>
          </div>
          @if (h.outlineNotice) {
            <div class="notice outline-notice" data-tone="info">
              <p>Editing on the canvas works best on a wider screen.</p>
              <button
                type="button"
                class="sm"
                (click)="h.selectTab('Designer')"
              >
                Show canvas
              </button>
            </div>
          }
          <div class="outline" role="tree" aria-label="Workflow steps">
            @for (node of h.nodes; track node.step.id) {
              <button
                role="treeitem"
                [attr.data-outline]="node.step.id"
                [attr.aria-level]="node.depth + 1"
                [attr.aria-selected]="h.model.selected === node.step.id"
                [attr.tabindex]="h.outlineStop(node.step.id, $index)"
                [style.margin-left.px]="node.depth * 24"
                (click)="h.select(node)"
                (keydown)="h.outlineKey($event, $index)"
              >
                <weave-icon [name]="node.step.kind" /><strong>{{
                  node.step.id
                }}</strong
                ><span>{{ h.outlineOwner(node) }}</span>
              </button>
            }
            @if (!h.nodes.length) {
              <p>No steps yet. Add a step on the canvas.</p>
            }
          </div>
        } @else if (h.tab === "Runs") {
          <!-- The workflow's runs: the list, and the chosen run on a read-only canvas. -->
          <!-- The canvas is the designer's own, so step details find it. -->
          @defer (on immediate) {
            <weave-runs-view [host]="h">
              <weave-canvas-view [host]="h" />
            </weave-runs-view>
          } @placeholder {
            <p class="connecting-status designer-loading" role="status">
              <span class="loading-spinner small"></span>Opening the runs…
            </p>
          }
        } @else {
          @defer (on immediate) {
            <weave-canvas-view [host]="h" [listening]="listeningTrigger()" />
          } @placeholder {
            <p class="connecting-status designer-loading" role="status">
              <span class="loading-spinner small"></span>Opening the canvas…
            </p>
          }
          @if (h.runLogOpen() && h.execution) {
            @defer (on immediate) {
              <weave-run-log [host]="h" />
            }
          }
        }
      </section>
      @if (h.addStep && !h.addStep.tools && h.tab !== "Source") {
        @defer (on immediate) {
          <weave-add-step-panel [host]="h" />
        } @error {
          <weave-add-step-failed [host]="h" />
        }
      }
    </div>
    <section
      class="diagnostics"
      aria-label="Compiler diagnostics"
      [hidden]="h.tab === 'Runs'"
      [class.open]="
        h.diagnosticsOpen &&
        (!!h.diagnostics?.diagnostics?.length || !!h.contractIssues.length)
      "
    >
      <div class="diagnostics-title">
        @if (h.diagnosticsIcon; as icon) {
          <weave-icon
            class="diagnostics-icon"
            [attr.data-tone]="h.validationView.tone"
            [name]="icon"
            [size]="16"
          />
        }
        @if (h.diagnostics?.diagnostics?.length || h.contractIssues.length) {
          <button
            type="button"
            class="diagnostics-toggle"
            aria-controls="diagnostic-rows"
            [attr.aria-expanded]="h.diagnosticsOpen"
            (click)="h.diagnosticsOpen = !h.diagnosticsOpen"
          >
            <weave-icon
              name="chevron"
              [size]="16"
              [class.turned]="h.diagnosticsOpen"
            />Diagnostics
          </button>
        } @else {
          <strong>Diagnostics</strong>
        }
        <span
          class="diagnostics-headline"
          [attr.data-tone]="h.validationView.tone"
          >{{ h.statusLine }}</span
        >
      </div>
      @if (h.contractIssues.length && h.diagnosticsOpen) {
        <ul class="contract-gap-list" aria-label="Setup needed">
          @for (
            issue of h.contractIssues;
            track issue.stepId + ":" + issue.label
          ) {
            <li>
              <button
                type="button"
                class="text-link"
                (click)="h.openContractIssue(issue)"
              >
                {{ issue.stepId }} · {{ issue.label }}
              </button>
            </li>
          }
        </ul>
      }
      @if (h.diagnostics?.diagnostics?.length && h.diagnosticsOpen) {
        <div id="diagnostic-rows">
          @defer (on immediate) {
            <weave-diagnostics-list
              [diagnostics]="h.diagnostics!.diagnostics"
              [definition]="h.diagnosticsDefinition"
              [readonly]="h.model.readonly"
              [stepDetails]="true"
              [editor]="h"
              (locate)="h.openDiagnostic($event)"
              (apply)="h.applySuggestion($event)"
              (fixed)="fix($event)"
            />
          }
        </div>
      }
    </section>
    <weave-step-details-mount [host]="h" [canvas]="canvas()" />
    <!-- Add a tool opens over step details: beside them, not in the editor
         grid they make inert while open. -->
    @if (h.addStep?.tools && h.tab !== "Source") {
      @defer (on immediate) {
        <weave-add-step-panel [host]="h" />
      } @error {
        <weave-add-step-failed [host]="h" />
      }
    }
    <!-- Publish… stopped at a transaction: its problems, each with its fix. -->
    @if (unsafe()(); as summary) {
      @defer (on immediate) {
        <weave-publish-dialog
          [summary]="summary"
          (closed)="unsafe().set(null); $event && fix($event)"
        />
      }
    }`,
})
export class DesignerView implements DoCheck, OnDestroy {
  /** Leaving the editor retires its test activation, and listening stops. */
  ngOnDestroy(): void {
    connectionsPort(this.host())?.editorClosed();
  }
  /** The editor shell. */
  host = input.required<App>();
  protected readonly readFailedNotice = readFailedNotice;
  /** What stopped Publish… on the workflow's transactions, or null. */
  readonly unsafe = computed(() => publishSummary(this.host()));
  /** Runs the fix of a transaction's problem, from its row or before publishing. */
  fix({ fix, location }: ChosenFix) {
    void runProblemFix(this.host(), fix, location);
  }
  /**
   * A link to the workflow's Runs tab (?tab=runs, from a reload, a link or
   * Back) is taken once the workflow is open: the tab shows, and it reads
   * its run from the address.
   */
  ngDoCheck(): void {
    const h = this.host();
    // A test activation of another draft or revision is retired as the draft changes.
    connectionsPort(h)?.draftNow(() => ({
      draftId: h.draftId ?? "",
      draftRevision: h.draftRevision,
    }));
    if (!h.designerLink) return;
    const link = parseRunsLink(h.designerLink);
    h.designerLink = "";
    if (!link) return;
    handOverLinkedRun(h.draftId, link.run);
    if (h.tab !== "Runs") void h.selectTab("Runs");
  }
  readonly canvas = viewChild(CanvasView);
  private readonly dialogs = inject(DialogService);
  /** The webhook listening for its test event, whose tile pulses; null when none listens. */
  listeningTrigger(): string | null {
    return connectionsPort(this.host())?.listeningTo() ?? null;
  }
  /** Execute workflow's other ways: Execute workflow in the environment Studio is connected to. */
  executeWays(): RowMenuItem[] {
    // Below 1024 px the bar has no room for the split: More offers it instead.
    if (this.host().windowWidth < SPLIT_MIN_WIDTH) return [];
    const item = workflowTestItem(this.host(), this.dialogs);
    return item ? [item] : [];
  }
  /**
   * More: the shell's commands and, when the bar has no room for the split,
   * Execute workflow in the environment, after Execute workflow (a phone's
   * More holds it) or first.
   */
  /** The tab's words for a view: the canvas view's tab says Canvas. */
  protected readonly viewLabel = viewLabel;
  moreMenu(): RowMenuItem[] {
    const h = this.host();
    const items = h.moreItems;
    if (h.windowWidth >= SPLIT_MIN_WIDTH) return items;
    const real = workflowTestItem(h, this.dialogs);
    if (!real) return items;
    const at = items.findIndex((item) => item.label === "Execute workflow");
    return [...items.slice(0, at + 1), real, ...items.slice(at + 1)];
  }
  private viewMenu: { key: string; items: RowMenuItem[] } | null = null;
  /**
   * The view switcher's menu: the views, the one shown checked. Built again
   * only when the view or the list of views changes. Picking the view shown
   * only closes the menu.
   */
  viewItems(): RowMenuItem[] {
    const h = this.host();
    const views = h.editorViews;
    const key = `${h.tab}|${views.join()}`;
    if (this.viewMenu?.key !== key)
      this.viewMenu = {
        key,
        items: views.map((view) => ({
          label: viewLabel(view),
          checked: view === h.tab,
          run: () => {
            if (view !== h.tab) void h.selectTab(view);
          },
        })),
      };
    return this.viewMenu.items;
  }
  closeHelp(details: HTMLDetailsElement, event: Event) {
    details.open = false;
    details.querySelector("summary")?.focus();
    event.stopPropagation();
  }
}
