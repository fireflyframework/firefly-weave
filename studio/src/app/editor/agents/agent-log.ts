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
// The agent log under Output: what an AI agent did, turn by turn, read top
// to bottom (totals, memory, turns). A simulation's log comes ready; a run's
// or a step test's is read from runs.agent_log, twenty activations a page,
// read again while the agent runs, and after a failure only once a wait of
// 5 s, doubling to 60 s, has passed. What it reads stays in this component's
// memory and goes when the run, the key, the account or the environment
// changes, or the component closes; an answer to an earlier read is dropped.
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from "@angular/core";
import { NgTemplateOutlet } from "@angular/common";
import {
  IterationPicker,
  type PickerLoop,
} from "../ndv/panes/iteration-picker";
import { Icon } from "../../icon";
import type { RunViewsApi } from "../../operate/run-contracts";
import {
  logFailure,
  readAgentLog,
  retryWait,
  type AgentLog,
  type UnfitActivation,
} from "./agent-log-api";
import {
  platformLog,
  shownText,
  simulatedLog,
  type LogSource,
  type LogView,
  type SimulatedTool,
} from "./agent-log-model";
import type { Step } from "../../model";
import type { KindContext } from "../ndv/registry";
import type { AiTurnsEntry } from "../state/test-data";
import { isRecord } from "../ndv/kinds/ai-task-setup";
import { reviewBasis, reviewedOn, toolReader, toolTarget } from "./agent-tools";

/** Where the log comes from: a simulation's saved turns, or the platform. */
export type AgentLogFeed =
  | {
      kind: "simulated";
      /** The agent step's ID, or the picked activation's instance key. */
      key: string;
      entry: AiTurnsEntry;
      /** Test data pins, among them each call's result (`assistant#1.1`). */
      pins: Readonly<Record<string, { output: unknown } | undefined>>;
      step: Step;
      ctx: Pick<
        KindContext,
        "actionContract" | "workflowContract" | "toolRead"
      >;
    }
  | {
      kind: "platform";
      api: RunViewsApi;
      runId: string;
      /** The agent step's ID, or one activation's instance key. */
      key: string;
      /** The account and environment it is read for. */
      scope: string;
      source: LogSource;
      /** The environment's name, for the sentence about permission. */
      environment: string;
      /** The run memory's name, when the agent shares one within the run. */
      memoryName: string | null;
    };

type Read =
  | { kind: "loading" }
  | { kind: "refused" }
  | { kind: "failed"; message: string }
  | { kind: "ready"; items: Listed[]; cursor: string | null };
type Listed = AgentLog | UnfitActivation;
const fitting = (item: Listed | undefined): item is AgentLog =>
  !!item && !("unfit" in item);

@Component({
  selector: "weave-agent-log",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, NgTemplateOutlet, IterationPicker],
  template: `@let s = status();
    @let log = view();
    <section class="agent-log" aria-label="Agent log" tabindex="-1" #logRoot>
      @if (several(); as items) {
        <!-- Output's own picker, first: the totals below are the picked activation's. -->
        <div class="al-items">
          <weave-iteration-picker
            [compact]="true"
            [loops]="items.loops"
            (picked)="pick($event.index)"
          />
          @if (items.more) {
            <button
              type="button"
              class="tertiary sm"
              [attr.aria-disabled]="
                loadingMore() || moreIn.left() > 0 ? 'true' : null
              "
              (click)="more()"
            >
              {{
                moreIn.left() > 0
                  ? "Show more in " + moreIn.left() + " s"
                  : "Show more"
              }}
            </button>
          }
        </div>
      }
      @if (log && s === "log") {
        <div class="al-head">
          <span class="pill al-pill" [attr.data-tone]="pillTone()">{{
            log.pill
          }}</span>
          <span class="al-totals" [attr.title]="log.totals">{{
            log.totals
          }}</span>
          @if (log.turns.length > 1) {
            <button type="button" class="tertiary sm" (click)="toggleAll()">
              {{ allOpen() ? "Collapse all" : "Expand all" }}
            </button>
          }
        </div>
      }

      @switch (s) {
        @case ("loading") {
          <div class="al-empty" role="status">
            <weave-icon name="spinner" [size]="16" class="al-spin" />Loading the
            agent log…
          </div>
        }
        @case ("refused") {
          <div class="al-empty">
            <b>You need permission to read runs to see this run.</b>
            <span>Ask an administrator for it in {{ environment() }}.</span>
          </div>
        }
        @case ("failed") {
          <div class="al-failed" role="alert">
            <weave-icon name="failCircle" [size]="16" />
            <div>
              <b>Couldn't read the agent log.</b>
              <span>{{ failure() }}</span>
              <!-- It stays in place while it reads, so focus stays on it. -->
              <span class="al-again">
                <button
                  type="button"
                  class="sm"
                  [attr.aria-disabled]="
                    retrying() || retryIn.left() > 0 ? 'true' : null
                  "
                  (click)="retry()"
                >
                  {{
                    retryIn.left() > 0
                      ? "Try again in " + retryIn.left() + " s"
                      : "Try again"
                  }}
                </button>
                @if (retrying()) {
                  <span role="status">Loading the agent log…</span>
                }
              </span>
            </div>
          </div>
        }
        @case ("empty") {
          <div class="al-empty">
            <b>{{
              simulated()
                ? "The test answer has no turns."
                : "This run has no turns."
            }}</b>
          </div>
        }
        @case ("unfit") {
          <div class="al-empty">
            <b>Studio can't show this activation.</b>
            <span
              >The platform sent a record this version of Studio doesn't
              read.</span
            >
          </div>
        }
      }
      @if (log && s === "log") {
        @if (refreshFailed()) {
          <p class="al-refresh" role="status">
            {{
              refreshIn.left() > 0
                ? "Couldn't refresh. Trying again in " +
                  refreshIn.left() +
                  " s."
                : "Couldn't refresh. Trying again…"
            }}
          </p>
        }
        <div class="al-memory" [attr.title]="log.memory.title">
          <weave-icon name="memory" [size]="16" /><b>Memory</b
          ><span>{{ log.memory.text }}</span>
        </div>
        <ol class="al-turns">
          @for (turn of log.turns; track turn.turn) {
            @let open = isOpen(turn.turn);
            <li
              class="al-turn"
              [class.al-problem]="turn.problem"
              [attr.data-turn]="turn.turn"
            >
              <!-- Its name is what it shows, said in a sentence ("Turn 2, 2 tool
                   calls, 1 rejected, 961 tokens in, 88 tokens out, 2.2 s"):
                   every word shown is in it, in order, and no aria-label. -->
              <button
                type="button"
                class="al-turn-head"
                [attr.aria-expanded]="open"
                (click)="toggle(turn.turn)"
              >
                <span class="sr-only">{{ turn.name }}</span>
                @if (turn.answering) {
                  <weave-icon name="spinner" [size]="16" class="al-spin" />
                } @else {
                  <weave-icon
                    [name]="open ? 'chevronDown' : 'chevron'"
                    [size]="16"
                  />
                }
                <span class="al-turn-name" aria-hidden="true"
                  >Turn {{ turn.turn }}</span
                >
                <span class="al-what" aria-hidden="true">{{ turn.what }}</span>
                @if (turn.meta) {
                  <span class="al-meta" aria-hidden="true">{{
                    turn.meta
                  }}</span>
                }
              </button>
              @if (open && !turn.answering) {
                <div class="al-turn-body">
                  @if (turn.error; as error) {
                    <div class="al-call">
                      <div class="al-call-head">
                        <weave-icon
                          name="failCircle"
                          [size]="16"
                          class="al-danger"
                        />
                        <b class="al-call-name">{{ error.sentence }}</b>
                      </div>
                      <dl class="al-kv">
                        <dt>Code</dt>
                        <dd>
                          <code>{{ error.code }}</code>
                        </dd>
                      </dl>
                    </div>
                  }
                  @for (call of turn.calls; track call.id) {
                    <div class="al-call" [attr.data-call]="call.id">
                      <div class="al-call-head">
                        @if (call.icon) {
                          <weave-icon
                            [name]="call.icon"
                            [size]="16"
                            class="al-kind"
                          />
                        } @else {
                          <!-- A kind without an icon keeps its place, so names line up. -->
                          <span
                            class="al-kind al-no-icon"
                            aria-hidden="true"
                          ></span>
                        }
                        <b class="al-call-name" [attr.title]="call.name">{{
                          call.name
                        }}</b>
                        @if (call.reference) {
                          <span class="al-ref" [attr.title]="call.reference">{{
                            call.reference
                          }}</span>
                        }
                        <span class="al-status" [attr.data-tone]="call.tone">
                          <weave-icon
                            [name]="call.statusIcon"
                            [size]="16"
                            [class.al-spin]="call.statusIcon === 'spinner'"
                          />{{ call.word }}
                          @if (call.duration) {
                            <span class="al-took">· {{ call.duration }}</span>
                          }
                        </span>
                      </div>
                      <dl class="al-kv">
                        @if (call.arguments; as value) {
                          <dt>Arguments</dt>
                          <dd>
                            <ng-container
                              *ngTemplateOutlet="
                                valueTemplate;
                                context: { value, id: call.id + '/a' }
                              "
                            />
                          </dd>
                        }
                        @if (call.result; as value) {
                          <dt>Result</dt>
                          <dd>
                            <ng-container
                              *ngTemplateOutlet="
                                valueTemplate;
                                context: { value, id: call.id + '/r' }
                              "
                            />
                          </dd>
                        }
                        @for (note of call.notes; track $index) {
                          <dt>{{ note.label }}</dt>
                          <dd class="al-note">{{ note.text }}</dd>
                        }
                        @if (call.childRun; as run) {
                          <dt>Run</dt>
                          <dd>
                            <button
                              type="button"
                              class="text-link"
                              (click)="openRun.emit(run)"
                            >
                              Open run {{ short(run) }}
                            </button>
                          </dd>
                        }
                        @if (call.review) {
                          <dt>Review</dt>
                          <dd>
                            <button
                              type="button"
                              class="text-link"
                              (click)="openTasks.emit()"
                            >
                              Open in My tasks
                            </button>
                          </dd>
                        }
                      </dl>
                    </div>
                  }
                  @if (turn.dropped) {
                    <p class="al-dropped">
                      {{
                        turn.dropped === 1
                          ? "The model asked for 1 more call. A turn runs at most 16 calls, so it didn't run."
                          : "The model asked for " +
                            turn.dropped +
                            " more calls. A turn runs at most 16 calls, so they didn't run."
                      }}
                    </p>
                  }
                  @if (turn.final; as final) {
                    <div class="al-final">
                      @if (final.kind === "shown") {
                        <p class="al-final-text">
                          {{
                            whole(turn.turn + "/f") ? final.full : final.text
                          }}
                        </p>
                        @if (final.size && !whole(turn.turn + "/f")) {
                          <button
                            type="button"
                            class="text-link"
                            (click)="showAll(turn.turn + '/f')"
                          >
                            Show all {{ final.size }}
                          </button>
                        }
                      } @else {
                        <span class="al-left-out"
                          ><weave-icon name="lock" [size]="16" />{{
                            final.words
                          }}</span
                        >
                      }
                    </div>
                  }
                </div>
              }
            </li>
          }
        </ol>
      }
    </section>
    <ng-template #valueTemplate let-value="value" let-id="id">
      @if (value.kind === "shown") {
        <button
          type="button"
          class="al-value"
          [attr.aria-expanded]="opened(id)"
          [attr.title]="value.line"
          (click)="toggleValue(id)"
        >
          <code>{{ value.line }}</code>
        </button>
        @if (opened(id)) {
          <pre class="al-value-open">{{
            whole(id) ? value.full : value.text
          }}</pre>
          @if (value.size && !whole(id)) {
            <button type="button" class="text-link" (click)="showAll(id)">
              Show all {{ value.size }}
            </button>
          }
        }
      } @else {
        <span class="al-left-out"
          ><weave-icon name="lock" [size]="16" />{{ value.words }}</span
        >
      }
    </ng-template>`,
  styles: `
    :host {
      display: block;
      container-type: inline-size;
    }
    .agent-log {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
      min-width: 0;
    }
    /* Pill, totals, then Expand all on one row; in a log under 420 px the
       pill and the button share the first row and the totals take the
       next one whole. */
    .al-head {
      position: sticky;
      /* In the phone sheet, under step details' own sticky bars, as an
         agent's tool line sticks; elsewhere flush with the pane's top edge,
         over the pane body's top padding (--space-3), so no scrolled turn
         shows in a strip above it. */
      top: var(--sd-sticky-top, calc(-1 * var(--space-3)));
      z-index: 1;
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto;
      grid-template-areas: "pill totals toggle";
      align-items: center;
      gap: 2px var(--space-2);
      min-height: 44px;
      background: var(--surface);
      border-bottom: 1px solid var(--line);
      font: var(--type-caption);
      color: var(--muted);
    }
    .al-pill {
      grid-area: pill;
    }
    .al-totals {
      grid-area: totals;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .al-head button {
      grid-area: toggle;
      justify-self: end;
    }
    @container (max-width: 399px) {
      /* The totals take a second row: 24 px more to clear. (The list's
         class outweighs the plain .al-turn rule further down.) */
      .al-turns .al-turn {
        scroll-margin-top: calc(max(0px, var(--sd-sticky-top, 0px)) + 76px);
      }
      .al-head {
        grid-template-columns: auto minmax(0, 1fr);
        grid-template-areas:
          "pill toggle"
          "totals totals";
        padding-block: 6px;
      }
    }
    .al-items {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      /* Show more ends the row, under the picker's end when it wraps. */
      justify-content: flex-end;
      gap: var(--space-2);
    }
    .al-empty {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: var(--space-3) var(--space-4);
      border: 1px dashed var(--border);
      border-radius: var(--radius-md);
      font: var(--type-small);
      color: var(--muted);
    }
    .al-empty[role="status"] {
      flex-direction: row;
      align-items: center;
      gap: var(--space-2);
      color: var(--text);
    }
    .al-empty b {
      font: var(--type-label);
      color: var(--text);
    }
    .al-failed {
      display: flex;
      gap: var(--space-2);
      padding: var(--space-3) var(--space-4);
      border: 1px solid var(--danger-bd);
      border-radius: var(--radius-md);
      background: var(--danger-bg);
      font: var(--type-small);
    }
    .al-failed > weave-icon {
      flex: none;
      color: var(--danger-ink);
      margin-top: 2px;
    }
    .al-failed > div {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 4px;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .al-again {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--space-2);
      margin-top: var(--space-2);
      color: var(--muted);
    }
    .al-refresh {
      margin: 0;
      font: var(--type-small);
      color: var(--muted);
    }
    .al-memory {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      min-height: 36px;
      padding: 6px 12px;
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
      font: var(--type-small);
      color: var(--muted);
    }
    .al-memory > weave-icon {
      flex: none;
    }
    .al-memory b {
      font: var(--type-label);
      color: var(--text);
      flex: none;
    }
    .al-turns {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .al-turn {
      /* Below the sticky bars and the totals (44 px and 8 px of room) when
         it scrolls into view. */
      scroll-margin-top: calc(max(0px, var(--sd-sticky-top, 0px)) + 52px);
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
      overflow: hidden;
    }
    .al-turn.al-problem {
      border-color: var(--warning-bd);
    }
    .al-turn-head {
      width: 100%;
      flex-wrap: wrap;
      justify-content: flex-start;
      gap: 2px var(--space-2);
      min-height: 36px;
      padding: 6px 12px 6px 8px;
      border: 0;
      border-radius: 0;
      background: transparent;
      font: var(--type-label);
      text-align: left;
    }
    .al-turn-head > weave-icon {
      flex: none;
      color: var(--muted);
    }
    .al-turn-name {
      flex: none;
    }
    .al-what {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font: var(--type-small);
      color: var(--muted);
    }
    .al-meta {
      margin-left: auto;
      flex: none;
      font: var(--type-caption);
      color: var(--muted);
    }
    .al-turn-body {
      display: flex;
      flex-direction: column;
      border-top: 1px solid var(--line);
    }
    .al-call {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
      padding: 8px 12px 10px;
      border-bottom: 1px solid var(--line);
    }
    .al-call:last-child {
      border-bottom: 0;
    }
    .al-call-head {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      min-width: 0;
      font: var(--type-label);
    }
    .al-kind {
      flex: none;
      color: var(--muted);
    }
    .al-no-icon {
      width: 16px;
      height: 16px;
    }
    .al-call-name {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .al-ref {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font: var(--type-caption);
      color: var(--muted);
    }
    .al-status {
      margin-left: auto;
      flex: none;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font: var(--type-caption);
      color: var(--muted);
      white-space: nowrap;
    }
    .al-status[data-tone="success"] {
      color: var(--success-ink);
    }
    .al-status[data-tone="warning"] {
      color: var(--warning-ink);
    }
    .al-status[data-tone="danger"] {
      color: var(--danger-ink);
    }
    .al-status[data-tone="info"] {
      color: var(--info-ink);
    }
    .al-took {
      color: var(--muted);
    }
    .al-danger {
      flex: none;
      color: var(--danger-ink);
    }
    .al-kv {
      display: grid;
      grid-template-columns: 72px minmax(0, 1fr);
      gap: 0 8px;
      margin: 0;
      font: var(--type-caption);
      color: var(--muted);
    }
    .al-kv dt {
      line-height: 24px;
    }
    .al-kv dd {
      margin: 0;
      min-width: 0;
      line-height: 24px;
    }
    .al-kv code {
      font: var(--type-mono);
      color: var(--text);
    }
    .al-note {
      font: var(--type-small);
      color: var(--text);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .al-value {
      display: block;
      width: 100%;
      min-height: 24px;
      padding: 0;
      border: 0;
      border-radius: var(--radius-xs);
      background: transparent;
      text-align: left;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .al-value:hover {
      background: var(--hover);
    }
    .al-value code {
      white-space: nowrap;
    }
    .al-value-open {
      margin: 4px 0 0;
      padding: var(--space-2);
      max-height: 320px;
      overflow: auto;
      border-radius: var(--radius-sm);
      background: var(--sunken);
      font: var(--type-mono);
      color: var(--text);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .al-left-out {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font: var(--type-small);
      color: var(--muted);
    }
    .al-left-out weave-icon {
      flex: none;
    }
    .al-dropped {
      margin: 0;
      padding: 8px 12px;
      border-bottom: 1px solid var(--line);
      font: var(--type-small);
      color: var(--muted);
    }
    .al-final {
      padding: 10px 12px;
      font: var(--type-body);
    }
    .al-final-text {
      margin: 0;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .al-spin {
      animation: spin 1s linear infinite;
    }
    @container (max-width: 299px) {
      .al-turn-head {
        padding: 8px 10px;
      }
      .al-meta {
        flex-basis: 100%;
        margin-left: 24px;
      }
      .al-kv {
        grid-template-columns: minmax(0, 1fr);
      }
      .al-call-head {
        flex-wrap: wrap;
      }
      .al-status {
        flex-basis: 100%;
        margin-left: 24px;
      }
    }
    @media (max-width: 767px), (pointer: coarse) {
      .al-turn-head,
      .al-head button,
      .al-items button {
        min-height: 44px;
      }
      /* The picker's compact form keeps 24 px buttons for Output's Result
         panel; in the log they keep the 44 px touch size. The repeated class
         outweighs the picker's own encapsulated rule. */
      :host
        ::ng-deep
        weave-iteration-picker.compact
        .picker-group.picker-group.picker-group
        button {
        min-inline-size: 44px;
        min-block-size: 44px;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .al-spin {
        animation: none;
      }
    }
  `,
})
export class AgentLogPanel {
  readonly feed = input.required<AgentLogFeed>();
  /** A workflow tool's run: open it in Operate. */
  readonly openRun = output<string>();
  /** A call waits for a review: open My tasks. */
  readonly openTasks = output<void>();
  /** The platform refused: the run's data must go. */
  readonly refused = output<void>();
  /** A turn to open, bring into view and focus once the log shows it (a failure's Open turn N). */
  readonly openTurn = input<number | null>(null);
  /** The asked-for turn is open, in view and focused. */
  readonly turnOpened = output<void>();

  private readonly read = signal<Read>({ kind: "loading" });
  readonly picked = signal(0);
  readonly loadingMore = signal(false);
  /** Try again is reading: the failed block stays, so focus stays on its button. */
  readonly retrying = signal(false);
  private readonly root = viewChild<ElementRef<HTMLElement>>("logRoot");
  private readonly injector = inject(Injector);
  /** The waits after a failed read: Try again, Show more and a re-read each have their own. */
  readonly retryIn = new Countdown();
  readonly moreIn = new Countdown();
  readonly refreshIn = new Countdown();
  /** The last re-read of the picked activation failed; the next one waits. */
  readonly refreshFailed = signal(false);
  private readonly toggled = signal<ReadonlyMap<number, boolean>>(new Map());
  private readonly openedValues = signal<ReadonlySet<string>>(new Set());
  private readonly wholeValues = signal<ReadonlySet<string>>(new Set());
  /** Every read made since the feed last changed; an older answer is dropped. */
  private generation = 0;
  private failures = 0;
  private moreFailures = 0;
  /** Re-reads of the picked activation since it was picked: each waits twice as long. */
  private refreshes = 0;
  private liveTimer: ReturnType<typeof setTimeout> | null = null;

  /** What identifies one log: another run, key, account or environment starts over. */
  private readonly identity = computed(() => {
    const feed = this.feed();
    return feed.kind === "platform"
      ? `${feed.runId}|${feed.key}|${feed.scope}`
      : null;
  });
  /**
   * The picked activation's view, or `unfit` when its answer doesn't fit
   * the contract or its view can't be built: one bad activation never takes
   * the picker or the rest of Output with it.
   */
  private readonly shown = computed<LogView | "unfit" | null>(() => {
    const feed = this.feed();
    if (feed.kind === "simulated")
      return simulatedLog({
        key: feed.key,
        entry: feed.entry,
        pins: feed.pins,
        tools: simulatedTools(feed.step, feed.ctx),
        memory: memoryScope(feed.step),
      });
    const read = this.read();
    if (read.kind !== "ready") return null;
    const log = read.items[this.picked()];
    if (!log) return null;
    if (!fitting(log)) return "unfit";
    try {
      return platformLog(log, {
        source: feed.source,
        memoryName: feed.memoryName,
      });
    } catch {
      return "unfit";
    }
  });
  readonly view = computed(() => {
    const shown = this.shown();
    return shown === "unfit" ? null : shown;
  });
  readonly status = computed(() => {
    const feed = this.feed();
    const read = this.read();
    if (feed.kind === "platform" && read.kind !== "ready") return read.kind;
    if (this.shown() === "unfit") return "unfit";
    const log = this.view();
    return log && log.turns.length ? "log" : "empty";
  });
  readonly failure = computed(() => {
    const read = this.read();
    return read.kind === "failed" ? shownText(read.message) : "";
  });
  readonly simulated = computed(() => this.feed().kind === "simulated");
  readonly environment = computed(() => {
    const feed = this.feed();
    return feed.kind === "platform" ? shownText(feed.environment) : "";
  });
  readonly several = computed(() => {
    const read = this.read();
    if (read.kind !== "ready") return null;
    if (!(read.items.length > 1 || (read.items.length && read.cursor)))
      return null;
    const feed = this.feed();
    const loops: PickerLoop[] = [
      {
        loopId: feed.kind === "platform" ? feed.key : "",
        role: "Loop",
        index: this.picked(),
        count: read.items.length,
        known: true,
        limit: Number.MAX_SAFE_INTEGER,
        more: !!read.cursor,
      },
    ];
    return { loops, more: !!read.cursor };
  });
  /** A step test's source is news; a run's and a simulation's are neutral. */
  readonly pillTone = computed(() => {
    const feed = this.feed();
    return feed.kind === "platform" && feed.source.kind === "test"
      ? "info"
      : null;
  });
  readonly allOpen = computed(() => {
    const log = this.view();
    return !!log && log.turns.every((turn) => this.isOpen(turn.turn));
  });

  constructor() {
    // Closed: an answer still out belongs to an older generation, so it
    // starts no timer and keeps nothing.
    inject(DestroyRef).onDestroy(() => {
      this.generation += 1;
      this.stop();
    });
    effect(() => {
      const identity = this.identity();
      untracked(() => this.restart(identity));
    });
    effect(() => {
      const turn = this.openTurn();
      if (turn === null || !this.view()?.turns.some((t) => t.turn === turn))
        return;
      untracked(() => this.showTurn(turn));
    });
  }
  /** Opens `turn`, then brings its head into view and focuses it. */
  private showTurn(turn: number): void {
    this.toggled.set(new Map(this.toggled()).set(turn, true));
    afterNextRender(
      () => {
        const head = this.root()?.nativeElement.querySelector<HTMLElement>(
          `[data-turn="${turn}"] .al-turn-head`,
        );
        head?.scrollIntoView({ block: "nearest", behavior: "instant" });
        head?.focus();
        this.turnOpened.emit();
      },
      { injector: this.injector },
    );
  }

  isOpen(turn: number): boolean {
    const chosen = this.toggled().get(turn);
    return chosen ?? !!this.view()?.opened.includes(turn);
  }
  toggle(turn: number): void {
    const next = new Map(this.toggled());
    next.set(turn, !this.isOpen(turn));
    this.toggled.set(next);
  }
  /** Opens or closes every turn; focus and scroll stay where they are. */
  toggleAll(): void {
    const log = this.view();
    if (!log) return;
    const open = !this.allOpen();
    this.toggled.set(new Map(log.turns.map((turn) => [turn.turn, open])));
  }
  opened(id: string): boolean {
    return this.openedValues().has(id);
  }
  whole(id: string): boolean {
    return this.wholeValues().has(id);
  }
  toggleValue(id: string): void {
    const next = new Set(this.openedValues());
    if (!next.delete(id)) next.add(id);
    this.openedValues.set(next);
  }
  showAll(id: string): void {
    this.wholeValues.set(new Set(this.wholeValues()).add(id));
  }
  pick(index: number): void {
    this.picked.set(index);
    this.toggled.set(new Map());
    this.openedValues.set(new Set());
    this.wholeValues.set(new Set());
    this.refreshes = 0;
    this.refreshFailed.set(false);
    this.refreshIn.clear();
    this.followPicked();
  }
  short(id: string): string {
    return id.slice(0, 8);
  }
  retry(): void {
    if (this.retrying() || this.retryIn.left() > 0) return;
    void this.load();
  }
  more(): void {
    const read = this.read();
    if (
      read.kind !== "ready" ||
      !read.cursor ||
      this.loadingMore() ||
      this.moreIn.left() > 0
    )
      return;
    void this.load(read.cursor);
  }

  private restart(identity: string | null): void {
    this.stop();
    this.generation += 1;
    this.failures = 0;
    this.moreFailures = 0;
    for (const wait of [this.retryIn, this.moreIn, this.refreshIn])
      wait.clear();
    this.loadingMore.set(false);
    this.retrying.set(false);
    this.read.set({ kind: "loading" });
    this.pick(0);
    if (identity !== null) void this.load();
  }
  private stop(): void {
    if (this.liveTimer) clearTimeout(this.liveTimer);
    this.liveTimer = null;
    for (const wait of [this.retryIn, this.moreIn, this.refreshIn]) wait.stop();
  }
  /** The platform refused: the log says so, reads no more, and the run's data must go. */
  private refuse(): void {
    this.stop();
    this.read.set({ kind: "refused" });
    this.refused.emit();
  }

  /** Reads the first page, or the page after `cursor`, for the feed as it is now. */
  private async load(cursor?: string): Promise<void> {
    const feed = this.feed();
    if (feed.kind !== "platform") return;
    const generation = this.generation;
    if (cursor) this.loadingMore.set(true);
    else if (this.read().kind === "failed") this.retrying.set(true);
    else this.read.set({ kind: "loading" });
    try {
      const page = await readAgentLog(feed.api, feed.runId, feed.key, cursor);
      if (generation !== this.generation) return;
      if (cursor) this.moreFailures = 0;
      else this.failures = 0;
      const current = this.read();
      // Try again had focus: the log takes it when it arrives.
      const focusLog =
        this.retrying() &&
        !!document.activeElement?.closest(".al-again") &&
        this.root()?.nativeElement.contains(document.activeElement);
      this.retrying.set(false);
      const listed =
        cursor && current.kind === "ready" ? current.items : ([] as Listed[]);
      const known = new Set(listed.map((item) => item.instance_key));
      const added = page.items.filter((item) => {
        if (known.has(item.instance_key)) return false;
        known.add(item.instance_key);
        return true;
      });
      this.read.set({
        kind: "ready",
        items: [...listed, ...added],
        // A page that adds nothing ends the paging, whatever its cursor says.
        cursor: added.length ? page.next_cursor : null,
      });
      this.loadingMore.set(false);
      if (focusLog)
        afterNextRender(() => this.root()?.nativeElement.focus(), {
          injector: this.injector,
        });
      // The log's first look shows its first open problem turn; re-reads,
      // Expand all and Show more never scroll.
      if (!cursor)
        afterNextRender(() => this.showFirstProblem(), {
          injector: this.injector,
        });
    } catch (error) {
      if (generation !== this.generation) return;
      this.loadingMore.set(false);
      this.retrying.set(false);
      const failure = logFailure(error);
      if (failure.kind === "refused") return this.refuse();
      if (cursor) {
        this.moreFailures += 1;
        this.moreIn.start(retryWait(this.moreFailures));
      } else {
        this.failures += 1;
        this.read.set({ kind: "failed", message: failure.message });
        this.retryIn.start(retryWait(this.failures));
      }
      return;
    }
    if (!cursor) this.followPicked();
  }

  /**
   * While the picked activation runs or waits, read it again by its own
   * key, wherever its page was: 5 s, doubling to 60 s. Picking another
   * activation starts over, or stops for one that has ended.
   */
  private followPicked(): void {
    if (this.liveTimer) clearTimeout(this.liveTimer);
    this.liveTimer = null;
    const read = this.read();
    const log = read.kind === "ready" ? read.items[this.picked()] : undefined;
    if (
      !fitting(log) ||
      (log.status !== "running" && log.status !== "waiting")
    ) {
      this.refreshes = 0;
      this.refreshFailed.set(false);
      this.refreshIn.clear();
      return;
    }
    this.refreshes += 1;
    const generation = this.generation;
    const key = log.instance_key;
    const seconds = retryWait(this.refreshes);
    if (this.refreshFailed()) this.refreshIn.start(seconds);
    this.liveTimer = setTimeout(() => {
      this.liveTimer = null;
      if (generation === this.generation) void this.refresh(key);
    }, seconds * 1000);
  }

  /** Reads one activation again and puts it in its place; a failure tries again after the next wait. */
  private async refresh(key: string): Promise<void> {
    const feed = this.feed();
    if (feed.kind !== "platform") return;
    const generation = this.generation;
    let fresh: Listed | undefined;
    let failed = false;
    try {
      const page = await readAgentLog(feed.api, feed.runId, key);
      if (generation !== this.generation) return;
      // Only the activation asked for, never another key in its place.
      fresh = page.items.find((item) => item.instance_key === key);
    } catch (error) {
      if (generation !== this.generation) return;
      if (logFailure(error).kind === "refused") return this.refuse();
      failed = true;
    }
    const current = this.read();
    if (fresh && current.kind === "ready")
      this.read.set({
        ...current,
        items: current.items.map((item) =>
          item.instance_key === key ? fresh : item,
        ),
      });
    // Another activation was picked meanwhile: its own re-reads already run,
    // and this answer neither marks nor delays them.
    if (this.pickedKey() !== key) return;
    this.refreshFailed.set(failed);
    if (!failed) this.refreshIn.clear();
    this.followPicked();
  }
  /** Scrolls the first open turn with a problem into view; focus stays where it is. */
  private showFirstProblem(): void {
    const turn = this.root()?.nativeElement.querySelector(
      ".al-turn.al-problem:has(> .al-turn-body)",
    );
    turn?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }
  private pickedKey(): string | null {
    const read = this.read();
    const item = read.kind === "ready" ? read.items[this.picked()] : undefined;
    return item ? item.instance_key : null;
  }
}

/** Seconds left of a wait, counted down each second; nothing reads when it ends. */
class Countdown {
  readonly left = signal(0);
  private ticker: ReturnType<typeof setInterval> | null = null;
  start(seconds: number): void {
    this.stop();
    const until = Date.now() + seconds * 1000;
    this.left.set(seconds);
    this.ticker = setInterval(() => {
      const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      this.left.set(left);
      if (!left) this.stop();
    }, 1000);
  }
  /** Stops counting; what is left stays. */
  stop(): void {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
  }
  clear(): void {
    this.stop();
    this.left.set(0);
  }
}

/** The agent's tools as a simulation reads them: kind, and whether a person reviews each call. */
function simulatedTools(
  step: Step,
  ctx: Pick<KindContext, "actionContract" | "workflowContract" | "toolRead">,
): SimulatedTool[] {
  const read = toolReader(ctx);
  const tools = Array.isArray(step["tools"]) ? step["tools"] : [];
  return tools.filter(isRecord).map((tool) => ({
    name: typeof tool["name"] === "string" ? tool["name"] : "",
    kind: toolTarget(tool) ?? "",
    reviewed: reviewedOn(tool, reviewBasis(tool, read(tool))),
  }));
}
function memoryScope(step: Step): "step" | "run" | "conversation" {
  const memory = step["memory"];
  const scope = isRecord(memory) ? memory["scope"] : null;
  return scope === "run" || scope === "conversation" ? scope : "step";
}
