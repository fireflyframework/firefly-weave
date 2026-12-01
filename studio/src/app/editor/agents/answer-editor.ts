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
// An AI agent's Test answer, in place of its Output pane: what the model
// does turn by turn when Execute step simulates it. Each turn calls tools
// (each call with its arguments and its result) or gives the final answer;
// with Remember across runs, the earlier messages the agent loads; and,
// when a tool's calls are reviewed, whether simulated runs approve them.
// Nothing is kept until Save test answer, which keeps the turns and every
// call's result in one change. Loaded on first use.
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
} from "@angular/core";
import { Icon } from "../../icon";
import { shortId } from "../../format";
import { RowMenu, type RowMenuItem } from "../../row-menu";
import { Select, type SelectOption } from "../../forms/ui/select";
import { formatPointer } from "../../forms/core/json";
import { SessionOnlyNotice } from "../ndv/panes/session-only-notice";
import { sessionOnlyNotice } from "../state/session-only";
import type { FormSession } from "../ndv/params/form-session";
import { resultSchemaOf } from "../ndv/kinds/ai-task-model";
import { instanceStep } from "../state/instance-keys";
import {
  ENDS_EARLY,
  addTurn,
  answerDraft,
  answerEntry,
  answerProblems,
  answersInText,
  sampleAnswer,
  toolFields,
  type AnswerDraft,
  type AnswerOpening,
  type AnswerPlace,
  type CallDraft,
  type TurnDraft,
} from "./agent-answers";
import { answerNotices } from "./agent-from-run";
import { toolsOf } from "./agent-slots";
import { reviewBasis, reviewedOn, toolReader, toolTarget } from "./agent-tools";

let sequence = 0;
type Field = AnswerPlace["field"];

@Component({
  selector: "weave-agent-answer-editor",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [Icon, RowMenu, Select, SessionOnlyNotice],
  template: `@let turns = draft().turns;
    <header class="sd-pane-head answer-head">
      <h3 class="sd-pane-title" [id]="ids + '-title'" tabindex="-1">
        Test answer
      </h3>
      <span class="answer-of">of {{ stepId() }}</span>
      <span class="answer-scope">{{ scope() }}</span>
    </header>
    <!-- While Save is checked nothing here changes: what is kept is what was sent. -->
    <div
      class="sd-pane-body answer-body"
      role="group"
      [attr.aria-labelledby]="ids + '-title'"
      [attr.inert]="saving() ? '' : null"
    >
      @if (sessionOnly(); as lines) {
        <!-- Kept turns that closing or reloading Studio loses, above them. -->
        <weave-session-only-notice [lines]="lines" />
      }
      @for (left of copied(); track left.heading; let c = $index) {
        <!-- What the latest copy from a run left out of this agent, after its toast; a notice a copy. -->
        <section
          class="notice answer-copied"
          data-tone="neutral"
          [attr.aria-labelledby]="ids + '-copied' + c"
        >
          <div class="answer-copied-head">
            <h4 [id]="ids + '-copied' + c">{{ left.heading }}</h4>
            <button
              type="button"
              class="tertiary sm"
              (click)="dismissCopied(left.agents)"
            >
              Dismiss
            </button>
          </div>
          <ul>
            @for (line of left.lines; track $index) {
              <li>{{ line }}</li>
            }
          </ul>
          @if (left.add; as add) {
            <!-- The turn left out for its arguments goes back at its place, typed anew. -->
            <div class="answer-copied-actions">
              <button type="button" class="sm" (click)="addBack(add.place)">
                {{ add.label }}
              </button>
            </div>
          }
        </section>
      }
      @if (!turns.length) {
        <div class="pane-empty answer-empty">
          <span class="pane-empty-icon" aria-hidden="true"
            ><weave-icon name="agent" [size]="16"
          /></span>
          @let real = offerReal();
          <h4>No test answer yet</h4>
          <p>
            {{
              real
                ? "Say what the model does, turn by turn, or run it once for real."
                : "Say what the model does, turn by turn."
            }}
          </p>
          <div class="pane-empty-actions">
            <button type="button" class="sm answer-add-first" (click)="add()">
              <weave-icon name="plus" [size]="16" />Add a turn
            </button>
            <button type="button" class="sm" (click)="generate()">
              <weave-icon name="refresh" [size]="16" />Generate a sample
            </button>
            @if (real) {
              <!-- The same question as the Execute menu's entry asks. -->
              <button type="button" class="sm" (click)="executeReal.emit()">
                <weave-icon name="execute" [size]="16" />{{ real }}
              </button>
            }
          </div>
        </div>
      }
      @for (turn of turns; track $index; let t = $index) {
        @let open = isOpen(turn);
        <section
          class="answer-turn"
          [class.is-invalid]="turnInvalid(t)"
          [attr.aria-label]="'Turn ' + (t + 1)"
        >
          <div class="answer-turn-head">
            <button
              type="button"
              class="answer-turn-toggle"
              [attr.aria-expanded]="open"
              [attr.aria-controls]="ids + '-t' + t"
              (click)="toggle(turn)"
            >
              <weave-icon
                [name]="open ? 'chevronDown' : 'chevron'"
                [size]="16"
              />
              <span class="answer-turn-name">Turn {{ t + 1 }}</span>
              <span class="answer-turn-what">{{ summary(turn) }}</span>
            </button>
            <weave-row-menu
              [label]="'More actions for turn ' + (t + 1)"
              [items]="turnMenu(t)"
              [iconSize]="16"
            />
          </div>
          @if (open) {
            <div class="answer-turn-body" [id]="ids + '-t' + t">
              @if (isFresh(turn)) {
                <span class="answer-label" [id]="ids + '-t' + t + '-kind'"
                  >What the model does</span
                >
                <div
                  class="param-segments answer-kind"
                  role="radiogroup"
                  [attr.aria-labelledby]="ids + '-t' + t + '-kind'"
                >
                  <button
                    type="button"
                    role="radio"
                    [attr.aria-checked]="turn.kind === 'calls'"
                    [disabled]="!tools().length"
                    (click)="setKind(t, 'calls')"
                  >
                    Calls tools
                  </button>
                  <button
                    type="button"
                    role="radio"
                    [attr.aria-checked]="turn.kind === 'final'"
                    (click)="setKind(t, 'final')"
                  >
                    Final answer
                  </button>
                </div>
              }
              @if (turn.kind === "calls") {
                @for (call of turn.calls; track $index; let c = $index) {
                  @let id = fieldId(t, c);
                  @let person = asksPerson(call.tool);
                  <div class="answer-call">
                    <div class="answer-call-head">
                      <span class="answer-label" [id]="id + '-tool-label'"
                        ><weave-icon
                          [name]="person ? 'user' : 'tools'"
                          [size]="16"
                        />{{ person ? "Asks" : "Calls" }}</span
                      >
                      @if (turn.calls.length > 1) {
                        <button
                          type="button"
                          class="text-link answer-remove-call"
                          (click)="removeCall(t, c)"
                        >
                          Remove call
                        </button>
                      }
                    </div>
                    @let toolProblem = problemAt(t, c, "tool");
                    <weave-select
                      class="answer-tool"
                      icon="chevronDown"
                      [label]="'Tool of turn ' + (t + 1)"
                      [hideLabel]="true"
                      [controlId]="id + '-tool'"
                      [options]="toolOptions(call.tool)"
                      [value]="call.tool"
                      [invalid]="!!toolProblem"
                      [describedBy]="toolProblem ? id + '-tool-problem' : null"
                      (choose)="setTool(t, c, $event)"
                    />
                    @if (toolProblem) {
                      <p class="answer-problem" [id]="id + '-tool-problem'">
                        <weave-icon name="failCircle" [size]="16" />{{
                          toolProblem
                        }}
                      </p>
                    }
                    <div class="answer-pair">
                      <div class="answer-field">
                        @let argsProblem = problemAt(t, c, "args");
                        <label class="answer-label" [for]="id + '-args'"
                          >Arguments</label
                        >
                        <textarea
                          class="param-input answer-json"
                          rows="1"
                          [readOnly]="saving()"
                          spellcheck="false"
                          [id]="id + '-args'"
                          [value]="call.args"
                          [attr.aria-invalid]="!!argsProblem || null"
                          [attr.aria-describedby]="
                            argsProblem ? id + '-args-problem' : null
                          "
                          (input)="setCall(t, c, 'args', $event)"
                          (blur)="touch(id + '-args')"
                        ></textarea>
                        @if (argsProblem) {
                          <p class="answer-problem" [id]="id + '-args-problem'">
                            <weave-icon name="failCircle" [size]="16" />{{
                              argsProblem
                            }}
                          </p>
                        }
                      </div>
                      <div class="answer-field">
                        @let resultProblem = problemAt(t, c, "result");
                        <label class="answer-label" [for]="id + '-result'">{{
                          person ? "The person's answer" : "Result"
                        }}</label>
                        <textarea
                          class="param-input answer-json"
                          rows="1"
                          [readOnly]="saving()"
                          spellcheck="false"
                          [id]="id + '-result'"
                          [value]="call.result"
                          [attr.aria-invalid]="!!resultProblem || null"
                          [attr.aria-describedby]="
                            resultProblem ? id + '-result-problem' : null
                          "
                          (input)="setCall(t, c, 'result', $event)"
                          (blur)="touch(id + '-result')"
                        ></textarea>
                        @if (resultProblem) {
                          <p
                            class="answer-problem"
                            [id]="id + '-result-problem'"
                          >
                            <weave-icon name="failCircle" [size]="16" />{{
                              resultProblem
                            }}
                          </p>
                        }
                      </div>
                    </div>
                  </div>
                }
              } @else {
                @let id = fieldId(t, null);
                @let finalProblem = problemAt(t, null, "final");
                <label class="answer-label" [for]="id + '-final'"
                  ><weave-icon name="output" [size]="16" />Final answer</label
                >
                <textarea
                  class="param-input"
                  rows="1"
                  [readOnly]="saving()"
                  [class.answer-json]="!inText()"
                  [attr.spellcheck]="inText() ? null : 'false'"
                  [id]="id + '-final'"
                  [value]="turn.final"
                  [attr.aria-invalid]="!!finalProblem || null"
                  [attr.aria-describedby]="
                    finalProblem ? id + '-final-problem' : null
                  "
                  (input)="setFinal(t, $event)"
                  (blur)="touch(id + '-final')"
                ></textarea>
                @if (finalProblem) {
                  <p class="answer-problem" [id]="id + '-final-problem'">
                    <weave-icon name="failCircle" [size]="16" />{{
                      finalProblem
                    }}
                  </p>
                }
              }
            </div>
          }
        </section>
      }
      @if (endsEarly(); as next) {
        <div class="notice answer-ends" data-tone="warning" role="status">
          <weave-icon name="warning" [size]="16" />
          <div>
            <p>{{ endsEarlyText }}</p>
            <button
              type="button"
              class="sm answer-add-final"
              (click)="addFinal()"
            >
              Add turn {{ next }}
            </button>
          </div>
        </div>
      }
      @if (turns.length) {
        <button type="button" class="sm answer-add" (click)="add()">
          <weave-icon name="plus" [size]="16" />Add a turn
        </button>
      }
      @if (remembers()) {
        <section class="answer-memory" [attr.aria-labelledby]="ids + '-memory'">
          <div class="answer-memory-head">
            <weave-icon name="memory" [size]="16" />
            <h4 [id]="ids + '-memory'">Remembered messages</h4>
            <span class="answer-memory-count">{{ draft().memory.length }}</span>
            <button
              type="button"
              class="icon-button"
              aria-label="Add a remembered message"
              title="Add a remembered message"
              (click)="addMessage()"
            >
              <weave-icon name="plus" [size]="16" />
            </button>
          </div>
          <!-- In their order: a prompt in the first column, an answer in the
               second, so a prompt and its answer share a row. -->
          <div class="answer-messages">
            @for (message of draft().memory; track $index; let m = $index) {
              @let prompt = message.role === "user";
              @let id = ids + "-m" + m;
              @let problem = messageProblem(m);
              <div
                class="answer-field answer-message"
                [class.is-answer]="!prompt"
              >
                <div class="answer-message-head">
                  <label class="answer-label" [for]="id">{{
                    prompt ? "Earlier prompt" : "Earlier answer"
                  }}</label>
                  <button
                    type="button"
                    class="icon-button answer-message-remove"
                    [attr.aria-label]="
                      'Remove ' +
                      (prompt ? 'earlier prompt ' : 'earlier answer ') +
                      (m + 1)
                    "
                    [title]="prompt ? 'Remove prompt' : 'Remove answer'"
                    (click)="removeMessage(m)"
                  >
                    <weave-icon name="trash" [size]="16" />
                  </button>
                </div>
                <textarea
                  class="param-input"
                  rows="1"
                  [readOnly]="saving()"
                  [class.answer-json]="!prompt && !inText()"
                  [id]="id"
                  [value]="message.content"
                  [attr.aria-invalid]="!!problem || null"
                  [attr.aria-describedby]="problem ? id + '-problem' : null"
                  (input)="setMessage(m, $event)"
                  (blur)="touch(id)"
                ></textarea>
                @if (problem) {
                  <p class="answer-problem" [id]="id + '-problem'">
                    <weave-icon name="failCircle" [size]="16" />{{ problem }}
                  </p>
                }
              </div>
            }
          </div>
        </section>
      }
    </div>
    @if (refused()) {
      <div class="notice answer-refused" data-tone="danger" role="alert">
        <weave-icon name="failCircle" [size]="16" />
        <p>{{ refused() }}</p>
      </div>
    }
    <footer class="answer-foot">
      @if (reviewed()) {
        <label class="checkbox-field answer-approve">
          <input
            type="checkbox"
            [id]="ids + '-approve'"
            [checked]="draft().autoApprove"
            (change)="setApprove($event)"
          />Approve reviews in simulated runs
        </label>
      }
      <div class="answer-buttons">
        <button
          type="button"
          class="primary answer-save"
          [attr.aria-disabled]="saving() || null"
          (click)="save()"
        >
          Save test answer
        </button>
        <button
          type="button"
          class="answer-cancel"
          [attr.aria-disabled]="saving() || null"
          (click)="cancel()"
        >
          Cancel
        </button>
      </div>
    </footer>`,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-width: 0;
      min-height: 0;
      container-type: inline-size;
    }
    .answer-of {
      font: var(--type-small);
      color: var(--text);
    }
    .answer-scope {
      margin-left: auto;
      color: var(--muted);
      font: var(--type-small);
      white-space: nowrap;
    }
    .answer-copied-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--space-2);
    }
    .answer-copied h4 {
      margin: 0;
      font: var(--type-small);
      font-weight: 600;
      /* On a phone the run id keeps its words, not a line of its own. */
      text-wrap: balance;
    }
    .answer-copied ul {
      margin: var(--space-1) 0 0;
      padding-inline-start: var(--space-4);
    }
    .answer-copied-actions {
      display: flex;
      justify-content: flex-start;
      margin-top: var(--space-2);
    }
    .answer-body {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
      scroll-padding-block-end: 8px;
    }
    .answer-turn {
      border: 1px solid var(--line);
      border-radius: var(--radius-sm);
      background: var(--surface);
    }
    .answer-turn.is-invalid {
      border-color: var(--danger);
    }
    .answer-turn-head {
      display: flex;
      align-items: center;
      gap: var(--space-1);
      padding-right: var(--space-2);
    }
    .answer-turn-toggle {
      flex: 1;
      min-width: 0;
      min-height: var(--sd-control, 36px);
      display: flex;
      align-items: center;
      gap: var(--space-2);
      padding: 0 var(--space-2) 0 var(--space-3);
      border: 0;
      background: none;
      color: inherit;
      font: inherit;
      text-align: left;
      cursor: pointer;
    }
    .answer-turn-name {
      font-weight: 600;
    }
    .answer-turn-what {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      text-align: right;
      color: var(--muted);
      font: var(--type-small);
    }
    .answer-turn-body {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
      padding: var(--space-3);
      border-top: 1px solid var(--line);
    }
    .answer-call {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
    }
    .answer-call + .answer-call {
      padding-top: var(--space-3);
      border-top: 1px dashed var(--line);
    }
    .answer-call-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .answer-label {
      display: inline-flex;
      align-items: center;
      gap: var(--space-1);
      color: var(--muted);
      font: var(--type-small);
    }
    .answer-kind {
      align-self: flex-start;
    }
    /* Each choice reads on one line and takes its own width, also where
       narrow forms share a segment's width out evenly (params.css). */
    .param-segments.answer-kind button[role="radio"] {
      flex: 0 0 auto;
      white-space: nowrap;
    }
    .answer-pair {
      display: grid;
      gap: var(--space-2);
    }
    .answer-field {
      display: flex;
      flex-direction: column;
      gap: var(--space-1);
      min-width: 0;
    }
    /* Each field grows with what it holds; without field-sizing it keeps
       three lines and the person can resize it. */
    textarea.param-input {
      width: 100%;
      min-block-size: 3lh;
      max-block-size: 240px;
      resize: vertical;
      /* One line sits in the middle of the control's height (44 px on
         touch), and more lines grow from there. */
      padding-block: calc((var(--sd-control, 36px) - 1lh - 2px) / 2);
    }
    @supports (field-sizing: content) {
      textarea.param-input {
        field-sizing: content;
        min-block-size: var(--sd-control, 36px);
        resize: none;
      }
    }
    .answer-json {
      font-family: var(--font-mono);
    }
    .answer-problem {
      display: flex;
      align-items: flex-start;
      gap: var(--space-1);
      margin: 0;
      color: var(--danger-ink);
      font: var(--type-small);
    }
    .answer-problem weave-icon {
      flex: none;
      margin-top: 1px;
    }
    .answer-ends p {
      margin: 0 0 var(--space-2);
    }
    .answer-add {
      align-self: flex-start;
    }
    .answer-memory {
      border: 1px solid var(--line);
      border-radius: var(--radius-sm);
      padding: 0 var(--space-3) var(--space-3);
    }
    .answer-memory-head {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      min-height: var(--sd-control, 36px);
    }
    .answer-memory-head h4 {
      margin: 0;
      font: inherit;
      font-weight: 600;
    }
    .answer-memory-count {
      margin-left: auto;
      color: var(--muted);
      font: var(--type-small);
    }
    .answer-messages {
      display: grid;
      gap: var(--space-2);
    }
    .answer-message-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .answer-refused {
      margin: 0 var(--space-4) var(--space-2);
    }
    .answer-refused p {
      margin: 0;
    }
    /* Always in view: on a phone the whole sheet scrolls, so it sticks. */
    .answer-foot {
      position: sticky;
      bottom: 0;
      z-index: 1;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--space-2) var(--space-3);
      padding: var(--space-3) var(--space-4);
      border-top: 1px solid var(--line);
      background: var(--surface);
    }
    .answer-approve {
      margin-right: auto;
      min-height: var(--sd-control, 36px);
    }
    .answer-buttons {
      display: flex;
      gap: var(--space-2);
      margin-left: auto;
    }
    @container (min-width: 600px) {
      .answer-pair,
      .answer-messages {
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      }
      /* Prompts in the first column, answers in the second: a prompt and
         its answer share a row, and two prompts in a row stack. */
      .answer-message {
        grid-column: 1;
      }
      .answer-message.is-answer {
        grid-column: 2;
      }
    }
    @media (max-width: 767px), (pointer: coarse) {
      .answer-turn-toggle {
        min-height: var(--control-touch, 44px);
      }
      .answer-buttons {
        width: 100%;
      }
      .answer-buttons button {
        flex: 1;
        min-height: var(--control-touch, 44px);
      }
    }
  `,
})
export class AgentAnswerEditor {
  readonly session = input.required<FormSession>();
  readonly opening = input.required<AnswerOpening>();
  /** "Execute in development" while the agent can run once for real; null otherwise. */
  readonly realLabel = input<string | null>(null);
  /** The editor closed: true after Save test answer kept the answer. */
  readonly closed = output<boolean>();
  /** Execute in the environment, chosen from the empty state: step details close the editor and ask. */
  readonly executeReal = output<void>();

  readonly ids = `agent-answer-${++sequence}`;
  readonly endsEarlyText = ENDS_EARLY;
  private readonly element = inject(ElementRef<HTMLElement>);

  private readonly step = computed(() => {
    const { controller, target } = this.session();
    controller.testData.version();
    return controller.step(instanceStep(target));
  });
  private readonly context = computed(() =>
    this.session().controller.kindContext(),
  );
  /** The agent's output: its fields, or text. */
  private readonly result = computed(() => {
    const step = this.step();
    return step
      ? resultSchemaOf(this.session().host.model.definition, step)
      : null;
  });
  readonly inText = computed(() => answersInText(this.result()));
  /** Where the answer is kept: the item's own turns, else the step's; a new one at the item picked. */
  private readonly key = computed(() => {
    const { controller, target } = this.session();
    const picked = controller.pinKey(target);
    return answerEntry(controller.testData.data(), picked)?.key ?? picked;
  });
  readonly tools = computed(() => {
    const step = this.step();
    return step ? toolsOf(step) : [];
  });

  readonly draft = signal<AnswerDraft>({
    turns: [],
    memory: [],
    autoApprove: false,
  });
  private initial = "";
  /** Turns folded by the person. */
  private readonly folded = signal(new WeakSet<TurnDraft>());
  /** Turns added here, which still choose what the model does. */
  private fresh = new WeakSet<TurnDraft>();
  /** Fields left once, whose problem shows from then on. */
  private readonly touched = signal(new Set<string>());
  /**
   * Whose problems show at once: every turn's after a Save; the turns a
   * stop opened the editor on, but not those added since; else none.
   */
  private readonly checked = signal<WeakSet<TurnDraft> | "all" | null>(null);
  readonly refused = signal("");
  /** Save test answer is being checked and kept. */
  readonly saving = signal(false);

  readonly problems = computed(() => {
    const step = this.step();
    return step
      ? answerProblems(this.draft(), step, this.context(), this.result())
      : [];
  });

  constructor() {
    afterNextRender(() => this.load());
  }

  private load() {
    const { controller } = this.session();
    const opening = this.opening();
    const draft = answerDraft(
      controller.testData.data(),
      this.key(),
      this.result(),
    );
    this.draft.set(draft);
    this.initial = JSON.stringify(draft);
    // The notice says what Keep's toast said for the same run: it closes.
    for (const notice of this.copied())
      if (notice.kept) controller.keptNoticeShown(notice.runId);
    const at = opening.at;
    if (at?.field === "sample") return this.generate();
    if (at?.field === "insert") return this.insertAt(at.turn);
    if (at) {
      if (at.field === "approve")
        this.draft.update((current) => ({ ...current, autoApprove: true }));
      if (at.field === "final" && at.turn >= draft.turns.length)
        this.draft.set(addTurn(draft, this.step()!, this.context(), "final"));
      this.checked.set(new WeakSet(this.draft().turns));
    }
    setTimeout(() => this.focusAt(at));
  }

  // ------------------------------------------------------------ reading

  stepId(): string {
    return instanceStep(this.session().target);
  }
  scope(): string {
    const { controller, target } = this.session();
    const key = this.key();
    const items = [...key.matchAll(/\[(\d+)\]/g)].map((match) =>
      (Number(match[1]) + 1).toLocaleString("en-US"),
    );
    if (items.length) return `Item ${items.join(", ")}`;
    return controller.pinKey(target) !== target
      ? "Every item"
      : "Execute step replays it";
  }
  isOpen(turn: TurnDraft): boolean {
    return !this.folded().has(turn);
  }
  isFresh(turn: TurnDraft): boolean {
    return this.fresh.has(turn);
  }
  private tool(name: string) {
    return this.tools().find((tool) => tool["name"] === name);
  }
  asksPerson(name: string): boolean {
    const tool = this.tool(name);
    return !!tool && toolTarget(tool) === "human";
  }
  private reviews(name: string): boolean {
    const tool = this.tool(name);
    if (!tool) return false;
    const read = toolReader(this.context())(tool);
    return reviewedOn(tool, reviewBasis(tool, read));
  }
  /** Approve reviews shows when a tool's calls are reviewed. */
  readonly reviewed = computed(() =>
    this.tools().some((tool) => this.reviews(String(tool["name"] ?? ""))),
  );
  /**
   * What the latest copies from runs (Debug in editor, Copy to editor, Keep
   * as test data) left out of this answer's agent, a notice a copy, with Add
   * turn N for the first turn its own copy left out for its arguments until
   * a turn went back there here or the turns were saved again.
   */
  readonly copied = computed(() =>
    answerNotices(
      this.session().controller.testData.copyNotes(),
      this.stepId(),
      this.key(),
    ).map((notice) => ({
      ...notice,
      heading: `Left out when ${notice.kept ? "kept" : "copied"} from run ${shortId(notice.runId)}`,
      add:
        notice.place === null || this.addedBack()
          ? null
          : {
              place: notice.place,
              label: `Add turn ${(notice.place + 1).toLocaleString("en-US")}`,
            },
    })),
  );
  /** Whether a turn left out went back in this opening (Add turn N here or in Keep's toast). */
  private readonly addedBack = signal(false);
  /** The notice's Add turn N: a calls turn at its place, focused to fill in. */
  addBack(place: number): void {
    this.insertAt(place);
  }
  /** The notice goes; focus moves on to the first turn, or to the heading when there's none. */
  dismissCopied(agents: readonly string[]): void {
    this.session().controller.testData.dismissCopyNotes(agents);
    if (this.draft().turns.length) return this.focusTurn(0, true);
    (this.element.nativeElement as HTMLElement)
      .querySelector<HTMLElement>(".answer-head .sd-pane-title")
      ?.focus();
  }
  /** The kept turns' notice when closing or reloading Studio loses them (one place for these words). */
  sessionOnly(): readonly [string, string] | null {
    const { controller, target } = this.session();
    const data = controller.testData;
    const found = answerEntry(data.data(), this.key());
    const reason = found
      ? data.sessionOnly(formatPointer(["aiTurns", found.key]))
      : null;
    if (!found || !reason) return null;
    // Kept without permission to read runs, the entry holds the answer alone.
    return sessionOnlyNotice(
      reason === "no-read" ? "answer" : "turns",
      reason,
      controller.entryEnvironmentName(target, found.entry),
    );
  }
  readonly remembers = computed(() => {
    const memory = this.step()?.["memory"];
    return (
      !!memory &&
      typeof memory === "object" &&
      (memory as Record<string, unknown>)["scope"] === "conversation"
    );
  });
  summary(turn: TurnDraft): string {
    if (turn.kind === "final") return "Final answer";
    const names = turn.calls.map((call) => call.tool).join(", ");
    return turn.calls.some((call) => this.reviews(call.tool))
      ? `${names} · reviewed`
      : names;
  }
  toolOptions(current: string): SelectOption[] {
    const options: SelectOption[] = this.tools().map((tool) => {
      const name = String(tool["name"] ?? "");
      return { value: name, label: name };
    });
    if (current && !options.some((option) => option.value === current))
      options.unshift({ value: current, label: current });
    return options;
  }
  fieldId(turn: number, call: number | null): string {
    return `${this.ids}-t${turn}${call === null ? "" : `-c${call}`}`;
  }
  /** The problem a row shows: a tool's at once, the others once the field was left, after a Save, or from a stop. */
  problemAt(turn: number, call: number | null, field: Field): string | null {
    const found = this.problems().find(
      (problem) =>
        problem.turn === turn &&
        (problem.call ?? null) === call &&
        problem.field === field,
    );
    if (!found) return null;
    const id = `${this.fieldId(turn, call)}-${field}`;
    const checked = this.checked();
    const shown =
      checked === "all" ||
      (!!checked && checked.has(this.draft().turns[turn]!));
    return field === "tool" || shown || this.touched().has(id)
      ? found.text
      : null;
  }
  turnInvalid(turn: number): boolean {
    const draft = this.draft().turns[turn];
    if (!draft) return false;
    const calls =
      draft.kind === "calls" ? draft.calls.map((_, c) => c) : [null];
    return calls.some((call) =>
      (["tool", "args", "result", "final"] as const).some(
        (field) => !!this.problemAt(turn, call, field),
      ),
    );
  }
  /** The empty state's Execute in the environment; null while unsaved changes would go with the editor. */
  offerReal(): string | null {
    return this.editDirty() ? null : this.realLabel();
  }
  /** "Add turn 3" when the turns end without a final answer; null when they don't. */
  endsEarly(): number | null {
    const turns = this.draft().turns;
    return turns.length && turns[turns.length - 1]!.kind !== "final"
      ? turns.length + 1
      : null;
  }
  turnMenu(turn: number): RowMenuItem[] {
    const turns = this.draft().turns;
    const current = turns[turn];
    const items: RowMenuItem[] = [];
    if (current?.kind === "calls" && this.tools().length)
      items.push({ label: "Add a call", run: () => this.addCall(turn) });
    if (turn > 0)
      items.push({ label: "Move up", run: () => this.moveTurn(turn, -1) });
    if (turn < turns.length - 1)
      items.push({ label: "Move down", run: () => this.moveTurn(turn, 1) });
    items.push({
      label: "Remove turn",
      danger: true,
      run: () => this.removeTurn(turn),
    });
    return items;
  }

  // ------------------------------------------------------------ editing

  touch(id: string) {
    this.touched.update((set) => new Set(set).add(id));
  }
  toggle(turn: TurnDraft) {
    this.folded.update((set) => {
      const next = new WeakSet<TurnDraft>();
      for (const item of this.draft().turns)
        if (item !== turn ? set.has(item) : !set.has(item)) next.add(item);
      return next;
    });
  }
  private setTurns(turns: TurnDraft[]) {
    this.refused.set("");
    this.draft.update((current) => ({ ...current, turns }));
  }
  private replaceTurn(index: number, turn: TurnDraft) {
    const before = this.draft().turns[index];
    if (before && this.fresh.has(before)) this.fresh.add(turn);
    // An edited turn a stop opened on still shows its problems.
    const checked = this.checked();
    if (before && checked instanceof WeakSet && checked.has(before))
      checked.add(turn);
    this.setTurns(
      this.draft().turns.map((item, at) => (at === index ? turn : item)),
    );
  }
  private updateCall(turn: number, call: number, change: Partial<CallDraft>) {
    const current = this.draft().turns[turn];
    if (current?.kind !== "calls") return;
    this.replaceTurn(turn, {
      kind: "calls",
      calls: current.calls.map((item, at) =>
        at === call ? { ...item, ...change } : item,
      ),
    });
  }
  setCall(turn: number, call: number, field: "args" | "result", event: Event) {
    this.updateCall(turn, call, {
      [field]: (event.target as HTMLTextAreaElement).value,
    });
  }
  setTool(turn: number, call: number, name: string) {
    const current = this.draft().turns[turn];
    if (current?.kind !== "calls" || current.calls[call]?.tool === name) return;
    const tool = this.tool(name);
    // A new tool starts from its own required fields; what was typed for
    // the previous one doesn't fit it.
    const started = tool
      ? addTurn(
          { turns: [], memory: [], autoApprove: false },
          { ...this.step()!, tools: [tool] } as never,
          this.context(),
        ).turns[0]
      : null;
    const fresh = started?.kind === "calls" ? started.calls[0] : null;
    this.updateCall(turn, call, {
      tool: name,
      args: fresh?.args ?? "{}",
      result: "",
    });
  }
  setFinal(turn: number, event: Event) {
    this.replaceTurn(turn, {
      kind: "final",
      final: (event.target as HTMLTextAreaElement).value,
    });
  }
  setKind(turn: number, kind: "calls" | "final") {
    const current = this.draft().turns[turn];
    if (!current || current.kind === kind) return;
    const made =
      kind === "final"
        ? ({ kind: "final", final: "" } as TurnDraft)
        : addTurn(
            { turns: [], memory: [], autoApprove: false },
            this.step()!,
            this.context(),
          ).turns[0]!;
    this.replaceTurn(turn, made);
  }
  setApprove(event: Event) {
    const checked = (event.target as HTMLInputElement).checked;
    this.draft.update((current) => ({ ...current, autoApprove: checked }));
  }
  add() {
    const before = this.draft().turns;
    const next = addTurn(this.draft(), this.step()!, this.context());
    const added = next.turns.find((turn) => !before.includes(turn));
    if (!added) return;
    this.fresh.add(added);
    this.setTurns(next.turns);
    const index = next.turns.indexOf(added);
    this.session().announce(`Turn ${index + 1} added.`);
    setTimeout(() => this.focusTurn(index));
  }
  /**
   * Opened to add a turn back at `place` (Keep's Add turn N, for a turn it
   * left out): a calls turn there, to fill in; nothing is kept until Save
   * test answer, and closing asks first.
   */
  private insertAt(place: number) {
    this.addedBack.set(true);
    const draft = this.draft();
    const next = addTurn(draft, this.step()!, this.context(), "calls", place);
    const added = next.turns.find((turn) => !draft.turns.includes(turn));
    if (!added) return void setTimeout(() => this.focusAt(null));
    this.fresh.add(added);
    this.draft.set(next);
    const index = next.turns.indexOf(added);
    this.session().announce(`Turn ${index + 1} added.`);
    setTimeout(() => this.focusTurn(index));
  }
  addFinal() {
    const next = addTurn(this.draft(), this.step()!, this.context(), "final");
    this.setTurns(next.turns);
    const index = next.turns.length - 1;
    this.session().announce(`Turn ${index + 1} added.`);
    setTimeout(() => this.focusAt({ turn: index, field: "final" }));
  }
  generate() {
    const step = this.step();
    if (!step) return;
    const sample = sampleAnswer(step, this.context(), this.result());
    this.draft.update((current) => ({ ...current, turns: sample.turns }));
    this.session().announce(
      `Generated ${sample.turns.length} turns. Save test answer keeps them.`,
    );
    setTimeout(() => this.focusTurn(0));
  }
  private addCall(turn: number) {
    const current = this.draft().turns[turn];
    if (current?.kind !== "calls") return;
    const made = addTurn(
      { turns: [], memory: [], autoApprove: false },
      this.step()!,
      this.context(),
    ).turns[0];
    if (made?.kind !== "calls") return;
    this.replaceTurn(turn, {
      kind: "calls",
      calls: [...current.calls, made.calls[0]!],
    });
    const call = current.calls.length;
    setTimeout(() => this.focusField(`${this.fieldId(turn, call)}-tool`));
  }
  removeCall(turn: number, call: number) {
    const current = this.draft().turns[turn];
    if (current?.kind !== "calls") return;
    this.replaceTurn(turn, {
      kind: "calls",
      calls: current.calls.filter((_, at) => at !== call),
    });
    setTimeout(() => this.focusField(`${this.fieldId(turn, 0)}-tool`));
  }
  private moveTurn(turn: number, by: -1 | 1) {
    const turns = [...this.draft().turns];
    const [moved] = turns.splice(turn, 1);
    turns.splice(turn + by, 0, moved!);
    this.setTurns(turns);
    this.session().announce(`Turn ${turn + 1} is now turn ${turn + by + 1}.`);
    setTimeout(() => this.focusTurn(turn + by, true));
  }
  private removeTurn(turn: number) {
    const turns = this.draft().turns.filter((_, at) => at !== turn);
    this.setTurns(turns);
    this.session().announce(`Removed turn ${turn + 1}.`);
    setTimeout(() =>
      turns.length
        ? this.focusTurn(Math.min(turn, turns.length - 1), true)
        : this.focusField(null, ".answer-add-first"),
    );
  }
  /** Adds an earlier prompt and its answer, and focuses the prompt. */
  addMessage() {
    const index = this.draft().memory.length;
    this.draft.update((current) => ({
      ...current,
      memory: [
        ...current.memory,
        { role: "user", content: "" },
        { role: "assistant", content: "" },
      ],
    }));
    setTimeout(() => this.focusField(`${this.ids}-m${index}`));
  }
  removeMessage(index: number) {
    this.draft.update((current) => ({
      ...current,
      memory: current.memory.filter((_, at) => at !== index),
    }));
  }
  setMessage(index: number, event: Event) {
    const content = (event.target as HTMLTextAreaElement).value;
    this.draft.update((current) => ({
      ...current,
      memory: current.memory.map((message, at) =>
        at === index ? { ...message, content } : message,
      ),
    }));
  }
  /** An earlier answer's problem, once it was left or Save was pressed. */
  messageProblem(index: number): string | null {
    const found = this.problems().find(
      (problem) => problem.field === "memory" && problem.message === index,
    );
    return found &&
      (this.checked() === "all" || this.touched().has(`${this.ids}-m${index}`))
      ? found.text
      : null;
  }

  // ------------------------------------------------------------ focus

  private focusField(id: string | null, selector?: string) {
    const root = this.element.nativeElement as HTMLElement;
    const element = id
      ? root.querySelector<HTMLElement>(`[id="${id}"]`)
      : root.querySelector<HTMLElement>(selector ?? "");
    if (!element) return;
    element.focus({ preventScroll: true });
    // After the field's problem line renders: the field and that line in
    // view, clear of the footer, which sticks over the sheet on a phone.
    setTimeout(() => this.reveal(element));
  }
  private reveal(element: HTMLElement) {
    const root = this.element.nativeElement as HTMLElement;
    const line = element
      .getAttribute("aria-describedby")
      ?.split(" ")
      .map((id) => root.querySelector<HTMLElement>(`[id="${id}"]`))
      .find((found) => !!found);
    element.scrollIntoView?.({ block: "nearest" });
    const last = line ?? element;
    last.scrollIntoView?.({ block: "nearest" });
    const foot = root.querySelector<HTMLElement>(".answer-foot");
    if (!foot) return;
    const over =
      last.getBoundingClientRect().bottom +
      8 -
      foot.getBoundingClientRect().top;
    if (over <= 0) return;
    for (let node = last.parentElement; node; node = node.parentElement)
      if (
        node.scrollHeight > node.clientHeight &&
        /auto|scroll/.test(getComputedStyle(node).overflowY)
      )
        return node.scrollBy({ top: over });
  }
  /** A turn's first control (its toggle with `head`). */
  private focusTurn(turn: number, head = false) {
    const root = this.element.nativeElement as HTMLElement;
    const section = root.querySelectorAll<HTMLElement>(".answer-turn")[turn];
    const control = head
      ? section?.querySelector<HTMLElement>(".answer-turn-toggle")
      : section?.querySelector<HTMLElement>(
          ".answer-turn-body button:not([disabled]), .answer-turn-body input, .answer-turn-body textarea",
        );
    control?.focus();
    control?.scrollIntoView?.({ block: "nearest" });
  }
  /** The control that fixes what a stop asks for, else the first turn's first control. */
  private focusAt(at: AnswerPlace | null) {
    const turns = this.draft().turns;
    if (!at || at.field === "add" || !turns.length) {
      if (turns.length && at?.field !== "add") return this.focusTurn(0);
      return this.focusField(null, ".answer-add-first, .answer-add");
    }
    if (at.field === "approve") return this.focusField(`${this.ids}-approve`);
    if (at.field === "end") return this.focusField(null, ".answer-add-final");
    if (at.field === "memory")
      return this.focusField(`${this.ids}-m${at.message ?? 0}`);
    const turn = turns[at.turn];
    if (turn && this.folded().has(turn)) this.toggle(turn);
    const field =
      at.field === "final" || at.field === "tool"
        ? at.field
        : at.field === "args"
          ? "args"
          : "result";
    setTimeout(() =>
      this.focusField(`${this.fieldId(at.turn, at.call ?? null)}-${field}`),
    );
  }

  // ------------------------------------------------------------ closing

  editDirty(): boolean {
    return JSON.stringify(this.draft()) !== this.initial;
  }
  /** Keeps the answer; false while it is refused (the words say why). */
  async saveEdit(): Promise<boolean> {
    // A second press while the first is checked sends nothing.
    if (this.saving()) return false;
    this.checked.set("all");
    const session = this.session();
    // What is sent is what Studio keeps and the editor compares with.
    const sent = this.draft();
    this.saving.set(true);
    const outcome = await session.controller
      .keepAnswer(this.key(), sent)
      .finally(() => this.saving.set(false));
    if (this.session() !== session) return false;
    if (outcome.ok) {
      this.initial = JSON.stringify(sent);
      // The places a copy's lines name may have moved with the saved turns.
      session.controller.testData.turnsSavedAgain(this.key());
      return true;
    }
    if (outcome.at) {
      this.refused.set("");
      this.focusAt(outcome.at);
    } else this.refused.set(outcome.message);
    return false;
  }
  async save() {
    if (await this.saveEdit()) this.closed.emit(true);
  }
  /** Closes without keeping; while a Save is checked it waits, as the save may still land. */
  cancel() {
    if (this.saving()) return;
    this.closed.emit(false);
  }
  focusEditor() {
    this.focusAt(null);
  }
  /** Discard from the close question: as Cancel, it waits while a Save is checked. */
  closeEditor() {
    if (this.saving()) return;
    this.closed.emit(false);
  }
}
