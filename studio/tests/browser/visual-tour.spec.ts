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
// A visual tour of every important Studio screen and state at phone, desktop
// minimum, tablet, laptop, desktop and wide sizes, plus a 1280x720 window at
// 200% zoom (a 640x360 CSS viewport at twice the pixel density). Each state is
// saved as a screenshot under test-results/visual-tour/<size>/ (and copied to
// STUDIO_VISUAL_TOUR_COPY when it names a folder) and checked: no sideways
// page scroll, no control cut off by the viewport or its container, no
// control covered by another element, text contrast of at least 4.5:1 (3:1
// for large text) measured against the page's own dark ground, a visible focus
// indicator on Tab whose outline reaches 3:1, Manrope rendering the text, and
// no icon name without a drawing.
// The platform and the local host are mocked; the local authoring endpoints
// and the simulation artifact use the repository's real Python code.
import { selectChoice, withClassicDesigner } from "./support";
import { test, expect, Locator, Page, Request, Route } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import {
  allCapabilities,
  closeSheet,
  command,
  connected,
  hostScope,
  newWorkflow,
  offline,
  runSummaries,
  showView,
  workerAction,
  type CatalogEntry,
} from "./support";
import type { OperationsSummary } from "../../src/app/operate/overview/overview-model";
import type {
  ExecutionLogEntry,
  RunLogEntry,
} from "../../src/app/operate/run-contracts";
import {
  HostOptions,
  PlatformHost,
  acmeDiscovery,
  acmeOption,
  acmePlatform,
  globexPlatform,
} from "./platform-host";
import { DesignerPage, StepKind, stepLabels } from "./designer-po";
import { administrator, alertsPlatform } from "./alerts-po";
import {
  ids as transactionIncidents,
  runs as transactionRuns,
} from "../transaction-incidents-fixture";
import { reconciler, transactionsPlatform } from "./operate-transactions-po";
import {
  openCallRun,
  openCallRunLog,
  openCalledBy,
  openCallStep,
  workflowOptions,
} from "./calls-po";
import { publishDialog, withOwnedSteps } from "./owned-actions";
import {
  addCommonStep,
  fitCanvas,
  openStepFixture,
  StepDetailsPage,
  settingsGear,
  stepFixture,
  withLanguageFeatures,
  yamlFile,
} from "./step-details-po";
import {
  formulaText,
  formulasFixture,
  replaceFormula,
  setTestInput,
  suggestions,
} from "./formula-po";
import { showParameters } from "./step-geometry";
import {
  RECORDED,
  agentLog,
  call as agentLogCall,
  page as agentLogPage,
  turn as agentLogTurn,
} from "../agent-log-fixture";
import {
  json as agentLogJson,
  openRunLog,
  openSimulatedLog,
  problem as agentLogProblem,
  type LogPlatform,
} from "./agent-log-po";
import {
  banner,
  openTestDataFixture,
  outputPane,
  tileBadge,
} from "./test-data-po";
import {
  edit as editDraft,
  fresh as freshDraft,
  openDraft,
  testData as draftTestData,
} from "./connected-test-data-po";
import { applySource } from "./owned-actions";
import {
  AI_CAPABILITIES,
  GEMMA,
  OLLAMA_ENDPOINT,
  OPENAI_ENDPOINT,
  QWEN,
  mockAiPlatform,
  ollamaConnection,
  openaiConnection,
  openAiModels,
  readiness,
  sheet,
} from "./ai-models-po";
import {
  CanvasPage,
  openStoredWorkflow,
  openWorkflow,
  useNewEditor,
} from "./canvas-po";
import { AddStepPanel, languageFeatures } from "./add-step-po";
import {
  debugSession,
  later,
  simulatedSource,
  simulationArtifact,
} from "./simulation-artifact";
import {
  chooseAction,
  openPaletteIntegrations,
  openYaml,
} from "./integrations-po";
import {
  hasPython,
  localAuthoring,
  python,
  routeBuiltinActions,
  stopLocalAuthoring,
} from "./local-authoring";
import {
  DecisionGridPage,
  draftOrdersWorkflow,
  keepTableDraft,
  openPaymentGrid,
  ordersWorkflow,
  paymentPolicy,
  routeTables,
  TablePanes,
  tablePlatform,
  twelveRules,
  withoutOtherwise,
  type TableDocumentFixture,
} from "./decision-grid-po";
import { crossingOf } from "./woven-crossing";
import {
  activate as activateEvents,
  activationDialog,
  eventRows,
  openConnected as openEventTriggers,
  openForActivation,
  showStarts,
  STORED as EVENT_STORED,
  WIDER as EVENT_WIDER,
} from "./event-activation-po";
import {
  FORM as EVENT_FORM,
  openEventTrigger,
  openNotifyTeam,
} from "./event-trigger-po";
import { requested as requestedStart, startedRuns } from "../event-platform";
import {
  activationsOf,
  platform as activationPlatform,
  revision as activationRevision,
  versionId as activationVersion,
} from "./activation-po";
import {
  PRODUCTION,
  bindable as connectionBindable,
  connectionSelect,
  crmWorkflow,
  openConnected,
  revisionId as connectionRevision,
  routeConnectionForm,
  type ConnectionsState,
} from "./connections-po";
import {
  accepted as stepTestAccepted,
  executeIn as executeStepIn,
  routeStepTests,
  showOutput,
  succeeded as stepTestSucceeded,
  view as stepTestView,
  type StepTestScript,
} from "./step-tests-po";
import {
  keepDrafts,
  listedKinds,
  openRunsTab,
  RUN_IDS,
  RUNS_ACCOUNT,
  runFixture,
  runsWorkflow,
  WORKER_CATALOG,
  type RunFixture,
  type RunsPage,
} from "./runs-po";
import {
  ADD_STEP as MOVE_ADD,
  executeWorkflow as executeMove,
  HOLD_STEP as MOVE_HOLD,
  moveWorkflow,
  NOTIFY_STEP as MOVE_NOTIFY,
  openConnectedMove,
  openInside,
  openMoveToExecute,
  step as moveStep,
  SUBMIT_STEP as MOVE_SUBMIT,
} from "./transaction-po";
import {
  chooseRun as chooseTransactionRun,
  frameState as recordedFrame,
  IDS as TRANSACTION_RUNS,
  openTransactionRuns,
} from "./transaction-runs-po";
import {
  EXECUTE_ASKING,
  EXECUTE_CHAIN,
  EXECUTE_ROUTED,
  EXECUTE_ROWS,
  executeWorkflowIn,
  moreWays,
  openExecuteFixture,
  openExecuteWorkflow,
  pinSample as pinAndClose,
  shownExecute,
  validateWith,
} from "./execute-po";

interface Size {
  tag: string;
  width: number;
  height: number;
  scale?: number;
}
const sizes: Size[] = [
  { tag: "360x740", width: 360, height: 740 },
  { tag: "600x500", width: 600, height: 500 },
  { tag: "768x1024", width: 768, height: 1024 },
  { tag: "1280x720", width: 1280, height: 720 },
  { tag: "1440x900", width: 1440, height: 900 },
  { tag: "1920x1080", width: 1920, height: 1080 },
  // A 1280x720 window at 200% browser zoom.
  { tag: "1280x720-zoom200", width: 640, height: 360, scale: 2 },
];
const folder = resolve("test-results/visual-tour");
const copies = process.env["STUDIO_VISUAL_TOUR_COPY"]?.trim();
const repository = resolve("..");
const project = "**/studio/api/api/v1/tenants/tenant/projects/project";
const environment = `${project}/environments/development`;
const digest =
  "eddfa829184f8505fd0e1bc7a84b490fc57b555a39495b9724b2728b277133d8";
const connectorVersion = "7a8cbeef-7d5c-483a-b926-4157ad4286d0";
const httpRelease = "3f2a9b1c-0000-4000-8000-000000000001";
const workerRelease = "3f2a9b1c-0000-4000-8000-000000000002";
const revisionId = "0f8fad5b-d9cb-469f-a165-70867728950e";
const versionId = "11111111-1111-4111-8111-111111111111";

/** Floating surfaces that cover the page on purpose while they are open. */
const overlays =
  '[aria-modal="true"], .modal-backdrop, [role="dialog"], [role="menu"], [role="listbox"], .choice-list, .platform-menu, .inspector, .record-detail, .palette.popover-visible, .sim-panel, .toast, .canvas-v2 f-minimap, .canvas-v2 .selection-toolbar, .canvas-v2 .tile-toolbar, .add-step-panel, .formula-suggestions, .run-log';

/** A workflow whose decision table step fills the table's inputs field by field. */
const decisionFormWorkflow = yamlFile(
  "orders.yaml",
  `apiVersion: weave/v1alpha1
kind: Workflow
metadata: { name: orders, version: 1.0.0 }
spec:
  inputSchema:
    type: object
    required: [amount]
    properties:
      amount: { type: number }
      tier: { type: string }
  outputSchema: { type: object }
  steps:
    - id: score
      kind: decisionTable
      uses: payment-policy@1.2.0
      with:
        object:
          amount: { ref: /input/amount }
  output: { literal: {} }
`,
);
const draftWorkflow = draftOrdersWorkflow;
/** payment-policy 1.2.1, kept as a draft on this computer before Studio opens. */
async function keepPaymentDraft(page: Page) {
  await page.addInitScript(
    (value) =>
      localStorage.setItem("local:weave.tableDraft.payment-policy", value),
    JSON.stringify({
      kind: "draft",
      name: "payment-policy",
      version: "1.2.1",
      base: "1.2.0",
      document: paymentPolicy("1.2.1"),
      savedAt: "2026-10-27T08:00:00.000Z",
    }),
  );
}

/** The draft grid, with the step's test data from the trigger in Input. */
async function openTriedDraft(page: Page, values: Record<string, string>) {
  await keepPaymentDraft(page);
  const details = await openStepFixture(page, draftWorkflow);
  await localAuthoring(page);
  await setTestInput(page, details, values);
  await details.open("score");
  const grid = new DecisionGridPage(page);
  await grid.open();
  const panes = new TablePanes(page);
  await panes.show("Output");
  await expect(panes.checked).toBeVisible();
  return { details, grid, panes };
}
/** A draft grid with no test data, offline, with the Studio host's check. */
async function openTableDraft(page: Page, document?: TableDocumentFixture) {
  await keepTableDraft(page, document);
  const details = await openStepFixture(page, draftWorkflow);
  await localAuthoring(page);
  await details.open("score");
  const grid = new DecisionGridPage(page);
  await grid.open();
  return { details, grid, panes: new TablePanes(page) };
}
/** move-between-systems' transaction: hold reserves, add reverses, submit can't be undone. */
const TRANSACTION_STEPS =
  MOVE_HOLD() + MOVE_ADD + MOVE_SUBMIT + MOVE_NOTIFY + "  irreversible: true\n";
/** submit failed, and changed nothing. */
const REFUSED_SUBMIT = {
  code: "REQUEST_REFUSED",
  outcome: "failed",
  effect: "none",
};
/** Scenes the direction asks for at some sizes only. */
const only = (size: { tag: string }, ...tags: string[]) =>
  test.skip(!tags.includes(size.tag), `Shown at ${tags.join(" and ")}.`);

/** payment-policy with a fourth rule for silver amounts from 1000 to 5000. */
function withSilverRule(table: TableDocumentFixture): TableDocumentFixture {
  const spec = table.spec as { rules: unknown[] };
  const ref = (name: string) => ({ ref: `/input/${name}` });
  return {
    ...table,
    spec: {
      ...table.spec,
      rules: [
        ...spec.rules,
        {
          id: "silver-mid",
          // A range cell, [1000..5000], then the tier.
          when: {
            op: {
              name: "and",
              args: [
                {
                  op: {
                    name: "and",
                    args: [
                      {
                        op: {
                          name: "gte",
                          args: [ref("amount"), { literal: 1000 }],
                        },
                      },
                      {
                        op: {
                          name: "lte",
                          args: [ref("amount"), { literal: 5000 }],
                        },
                      },
                    ],
                  },
                },
                {
                  op: {
                    name: "eq",
                    args: [ref("tier"), { literal: "silver" }],
                  },
                },
              ],
            },
          },
          output: { literal: { approve: true, limit: 2500 } },
        },
      ],
    },
  };
}

test.describe.configure({ mode: "parallel" });
test.afterAll(() => stopLocalAuthoring());

// ---------------------------------------------------------------- checks

/** What the in-page audit found; `truncated` is informational only. */
interface Audit {
  scrollWidth: number;
  width: number;
  /** How far the document itself scrolls down inside the app shell. */
  scrollDown: number;
  /** What sticks out below the window when the document scrolls. */
  below: string[];
  scrollers: string[];
  offscreen: string[];
  clipped: string[];
  covered: string[];
  truncated: string[];
}

/**
 * Runs in the page. Checks the page and each visible control: no sideways page
 * scroll, no control partly outside the viewport or cut by a clipping
 * container, and a real pointer at each control's center reaches it (scrolling
 * it into view first). An open modal limits the check to the modal; controls
 * under an open popover, menu, drawer or overlay inspector are skipped.
 */
function auditPage(overlays: string): Audit {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const label = (e: Element) =>
    (
      e.getAttribute("aria-label") ||
      (e as HTMLElement).innerText ||
      e.getAttribute("placeholder") ||
      e.getAttribute("title") ||
      (e as HTMLInputElement).value ||
      ""
    )
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 48);
  const describe = (e: Element | null) => {
    if (!e) return "nothing";
    const classes =
      typeof e.className === "string"
        ? e.className.trim().split(/\s+/).filter(Boolean).slice(0, 2)
        : [];
    const head = [e.tagName.toLowerCase(), ...classes].join(".");
    const text =
      label(e) ||
      (e.getAttribute("aria-labelledby") &&
        document.getElementById(e.getAttribute("aria-labelledby")!)
          ?.textContent) ||
      `in ${e.parentElement?.className || e.parentElement?.tagName}`;
    return `${head} "${String(text).trim().slice(0, 48)}"`;
  };
  const style = (e: Element) => getComputedStyle(e);
  const hidden = (e: Element) => {
    // Closed <details> content and content-visibility subtrees are not shown.
    if (
      !e.checkVisibility({
        contentVisibilityAuto: true,
        opacityProperty: true,
        visibilityProperty: true,
      })
    )
      return true;
    for (let n: Element | null = e; n; n = n.parentElement) {
      const s = style(n);
      if (s.display === "none" || s.visibility === "hidden") return true;
      if (Number(s.opacity) === 0) return true;
      if (s.clip !== "auto" && s.clip !== "") return true;
      if (/inset\(50%|circle\(0/.test(s.clipPath)) return true;
    }
    const box = e.getBoundingClientRect();
    return box.width <= 1 || box.height <= 1;
  };
  const scrollWidth = document.scrollingElement!.scrollWidth;
  // The app shell fits the window; only its panes scroll.
  const scrollDown = document.querySelector(".shell")
    ? document.scrollingElement!.scrollHeight - height
    : 0;
  // Elements below the window that no pane clips: in normal flow outside
  // every clipping pane, or absolutely positioned against the document
  // itself (no positioned ancestor), which the panes don't clip either.
  const below = !scrollDown
    ? []
    : [...document.querySelectorAll<HTMLElement>("body *")]
        .filter((e) => {
          if (e.getBoundingClientRect().bottom <= height + 1) return false;
          const absolute = style(e).position === "absolute";
          for (
            let a = e.parentElement;
            a && a !== document.body;
            a = a.parentElement
          ) {
            const s = style(a);
            if (absolute && (s.position !== "static" || s.transform !== "none"))
              return false;
            if (!absolute && s.overflowY !== "visible") return false;
          }
          return true;
        })
        .slice(0, 5)
        .map(
          (e) =>
            `${describe(e)} bottom ${Math.round(e.getBoundingClientRect().bottom)} ${style(e).position}`,
        );
  // Scrolling controls into view must not change the next capture.
  const offsets = [...document.querySelectorAll<HTMLElement>("*")]
    .filter(
      (e) => e.scrollHeight > e.clientHeight || e.scrollWidth > e.clientWidth,
    )
    .map((e) => [e, e.scrollTop, e.scrollLeft] as const);
  // Containers that scroll sideways by design.
  const sideways =
    ".table-scroll, pre, code, textarea, .canvas, f-flow, f-canvas, .run-graph, .source-editor, .hb-yaml, .hb-preview, .dg-scroll";
  const scrollers = [...document.querySelectorAll<HTMLElement>("body *")]
    .filter((e) => {
      const s = style(e);
      if (!/(auto|scroll)/.test(s.overflowX)) return false;
      if (e.scrollWidth <= e.clientWidth + 1) return false;
      if (e.closest(sideways)) return false;
      return !hidden(e);
    })
    .map(describe);

  // A native <dialog> opened with showModal() is modal without aria-modal.
  const modals = [
    ...document.querySelectorAll<HTMLElement>(
      '[aria-modal="true"], dialog:modal',
    ),
  ].filter((e) => !hidden(e));
  const scope: Element = modals.at(-1) ?? document.body;
  const graph = ".canvas, .run-graph";
  const controls = [
    ...scope.querySelectorAll<HTMLElement>(
      'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="combobox"], [role="menuitem"], [role="option"]',
    ),
    // Inert controls wait on purpose (the palette while simulating).
  ].filter((e) => !hidden(e) && !e.closest("[inert]"));

  const offscreen: string[] = [];
  const clipped: string[] = [];
  const covered: string[] = [];
  /** The control's box as far as clipping and scrolling ancestors show it. */
  const visibleBox = (e: HTMLElement) => {
    const box = e.getBoundingClientRect();
    let [left, top, right, bottom] = [box.left, box.top, box.right, box.bottom];
    let fixed = style(e).position === "fixed";
    for (let a = e.parentElement; a && !fixed; a = a.parentElement) {
      const s = style(a);
      const r = a.getBoundingClientRect();
      if (s.overflowX !== "visible") {
        left = Math.max(left, r.left);
        right = Math.min(right, r.right);
      }
      if (s.overflowY !== "visible") {
        top = Math.max(top, r.top);
        bottom = Math.min(bottom, r.bottom);
      }
      if (s.position === "fixed") fixed = true;
    }
    return {
      left: Math.max(left, 0),
      top: Math.max(top, 0),
      right: Math.min(right, width),
      bottom: Math.min(bottom, height),
    };
  };
  const centerShown = (e: HTMLElement) => {
    const box = e.getBoundingClientRect();
    const view = visibleBox(e);
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    return (
      x >= view.left && x <= view.right && y >= view.top && y <= view.bottom
    );
  };
  for (const control of controls) {
    const inGraph = !!control.closest(graph);
    if (!inGraph && !centerShown(control))
      control.scrollIntoView({
        block: "center",
        inline: "nearest",
        behavior: "instant",
      });
    const box = control.getBoundingClientRect();
    // Partly outside the viewport sideways (fully outside is off-canvas UI).
    // The graph pans like a map, and focus pans its controls into view.
    if (
      !inGraph &&
      ((box.left < -1 && box.right > 0) ||
        (box.right > width + 1 && box.left < width))
    )
      offscreen.push(describe(control));
    // Cut by a container that clips instead of scrolling. A scrolling
    // container in between can reveal the rest, so each axis stops there.
    if (!inGraph) {
      let fixed = style(control).position === "fixed";
      let [checkX, checkY] = [true, true];
      for (
        let a = control.parentElement;
        a && !fixed && (checkX || checkY);
        a = a.parentElement
      ) {
        const s = style(a);
        const r = a.getBoundingClientRect();
        const cutX =
          checkX &&
          /(hidden|clip)/.test(s.overflowX) &&
          ((box.left < r.left - 1 && box.right > r.left) ||
            (box.right > r.right + 1 && box.left < r.right));
        const cutY =
          checkY &&
          /(hidden|clip)/.test(s.overflowY) &&
          ((box.top < r.top - 1 && box.bottom > r.top) ||
            (box.bottom > r.bottom + 1 && box.top < r.bottom));
        if (cutX || cutY) {
          clipped.push(`${describe(control)} cut by ${describe(a)}`);
          break;
        }
        if (/(auto|scroll)/.test(s.overflowX)) checkX = false;
        if (/(auto|scroll)/.test(s.overflowY)) checkY = false;
        if (s.position === "fixed") fixed = true;
      }
    }
    if (!centerShown(control)) continue;
    /** What a pointer at the control's center reaches, if not the control. */
    const blocker = () => {
      const now = control.getBoundingClientRect();
      const x = now.left + now.width / 2;
      const y = now.top + now.height / 2;
      if (x < 0 || y < 0 || x > width || y > height) return null;
      const hit = document.elementFromPoint(x, y);
      if (!hit || hit === control || control.contains(hit)) return null;
      const labels = [...((control as HTMLInputElement).labels ?? [])];
      if (labels.some((l) => l === hit || l.contains(hit))) return null;
      const layer = hit.closest(overlays);
      if (layer && !layer.contains(control)) return null;
      return { hit, at: `@${Math.round(x)},${Math.round(y)}` };
    };
    let found = blocker();
    // Content may scroll under a sticky header or footer: centered in its
    // scroller, the control must be free.
    if (found) {
      control.scrollIntoView({
        block: "center",
        inline: "nearest",
        behavior: "instant",
      });
      found = blocker();
    }
    if (found)
      covered.push(
        `${describe(control)} ${found.at} covered by ${describe(found.hit)}`,
      );
  }
  const truncated = [...document.querySelectorAll<HTMLElement>("body *")]
    .filter((e) => {
      if (e.children.length && !e.innerText) return false;
      const s = style(e);
      return (
        s.textOverflow === "ellipsis" &&
        e.scrollWidth > e.clientWidth + 1 &&
        !hidden(e)
      );
    })
    .map(describe);
  for (const [e, top, left] of offsets) {
    e.scrollTop = top;
    e.scrollLeft = left;
  }
  return {
    scrollWidth,
    width,
    scrollDown,
    below,
    scrollers,
    offscreen,
    clipped,
    covered,
    truncated,
  };
}

/**
 * Remembers how each focusable element looks before it is focused: itself,
 * its parent and grandparent (rings drawn with :focus-within) and its first
 * label (a visually hidden input shows focus on its label).
 */
function rememberFocusStyles() {
  const signature = (e: Element | null | undefined) => {
    if (!e) return "";
    const s = getComputedStyle(e);
    // A ring drawn by ::after (a row-sized hit area) shows focus too.
    const after = getComputedStyle(e, "::after");
    return [
      s.outlineStyle,
      s.outlineWidth,
      s.outlineColor,
      s.boxShadow,
      s.borderTopColor,
      s.borderBottomColor,
      s.backgroundColor,
      s.color,
      s.textDecorationLine,
      after.outlineStyle,
      after.outlineColor,
    ].join("|");
  };
  const parts = (e: Element) => [
    e,
    e.parentElement,
    e.parentElement?.parentElement ?? null,
    (e as HTMLInputElement).labels?.[0] ?? null,
  ];
  const store = new WeakMap<Element, string[]>();
  for (const e of document.querySelectorAll(
    'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])',
  ))
    store.set(e, parts(e).map(signature));
  (window as unknown as { __tourFocus: unknown }).__tourFocus = {
    store,
    signature,
    parts,
  };
}

/**
 * The focused element: whether anything about it (or what shows its focus)
 * looks different, whether that is on screen, and what covers it.
 */
function focusedLooksFocused(overlays: string) {
  const { store, signature, parts } = (
    window as unknown as {
      __tourFocus: {
        store: WeakMap<Element, string[]>;
        signature: (e: Element | null) => string;
        parts: (e: Element) => (Element | null)[];
      };
    }
  ).__tourFocus;
  const active = document.activeElement as HTMLElement | null;
  if (!active || active === document.body) return null;
  const text = (
    active.getAttribute("aria-label") ||
    active.innerText ||
    active.getAttribute("placeholder") ||
    active.getAttribute("type") ||
    ""
  )
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 40);
  const name = `${active.tagName.toLowerCase()}${typeof active.className === "string" && active.className ? "." + active.className.trim().split(/\s+/)[0] : ""} "${text}"`;
  const s = getComputedStyle(active);
  const box = active.getBoundingClientRect();
  // A visually hidden control (1 px, clipped) must show focus elsewhere.
  const concealed =
    (box.width <= 1 && box.height <= 1) ||
    (s.clip !== "auto" && s.clip !== "") ||
    /inset\(50%/.test(s.clipPath);
  const before = store.get(active);
  const now = parts(active).map(signature);
  const changed = before
    ? before.some((value, i) =>
        concealed && i === 0 ? false : value !== now[i],
      )
    : false;
  const ring =
    !concealed &&
    s.outlineStyle !== "none" &&
    parseFloat(s.outlineWidth) >= 1 &&
    !/rgba\(\d+, \d+, \d+, 0\)|transparent/.test(s.outlineColor);
  // An outline ring reaches 3:1 against what is painted behind it (1.4.11).
  let ringContrast: number | null = null;
  if (ring) {
    type Rgba = [number, number, number, number];
    const parse = (value: string): Rgba | null => {
      const m = value.match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const p = m[1]
        .split(/[ ,/]+/)
        .filter(Boolean)
        .map(Number);
      return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
    };
    const over = (top: Rgba, below: Rgba): Rgba => {
      const a = top[3] + below[3] * (1 - top[3]);
      const mix = (i: number) =>
        a ? (top[i] * top[3] + below[i] * below[3] * (1 - top[3])) / a : 0;
      return [mix(0), mix(1), mix(2), a];
    };
    const luminance = (c: Rgba) => {
      const [r, g, b] = c.slice(0, 3).map((v) => {
        const k = v / 255;
        return k <= 0.04045 ? k / 12.92 : ((k + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    // The ring is drawn outside the box, over the parent's painted layers.
    const layers: Rgba[] = [];
    for (let e = active.parentElement; e; e = e.parentElement) {
      const color = parse(getComputedStyle(e).backgroundColor);
      if (color && color[3] > 0) {
        layers.push(color);
        if (color[3] >= 1) break;
      }
    }
    let back: Rgba = [0, 0, 0, 0];
    for (const layer of layers.reverse()) back = over(layer, back);
    const ink = parse(s.outlineColor);
    if (ink && back[3] > 0) {
      const [l1, l2] = [luminance(over(ink, back)), luminance(back)].sort(
        (x, y) => y - x,
      );
      ringContrast = (l1 + 0.05) / (l2 + 0.05);
    }
  }
  const shown =
    concealed && (active as HTMLInputElement).labels?.[0]
      ? (active as HTMLInputElement).labels![0].getBoundingClientRect()
      : box;
  const onScreen =
    shown.bottom > 0 &&
    shown.right > 0 &&
    shown.top < window.innerHeight &&
    shown.left < window.innerWidth;
  // Nothing the page drew may hide the focused control, and focus never goes
  // behind an open overlay (a drawer, a sheet); the two are told apart.
  let obscured = "";
  let behindOverlay = "";
  if (onScreen && !concealed) {
    // A text area shows its caret on the first line: that must be free.
    const probe =
      active.tagName === "TEXTAREA"
        ? Math.min(box.top + 16, box.top + box.height / 2)
        : box.top + box.height / 2;
    const x = Math.min(Math.max(box.left + box.width / 2, 0), innerWidth - 1);
    const y = Math.min(Math.max(probe, 0), innerHeight - 1);
    const hit = document.elementFromPoint(x, y);
    if (hit && hit !== active && !active.contains(hit)) {
      const label = [...((active as HTMLInputElement).labels ?? [])].some((l) =>
        l.contains(hit),
      );
      const layer = hit.closest(overlays);
      const what = `${hit.tagName.toLowerCase()}.${typeof hit.className === "string" ? hit.className.split(" ")[0] : ""} "${(hit as HTMLElement).innerText?.trim().replace(/\s+/g, " ").slice(0, 30) ?? ""}"`;
      if (label || (layer && layer.contains(active))) {
        // Covered by part of its own surface: fine.
      } else if (layer) behindOverlay = what;
      else obscured = what;
    }
  }
  return {
    name,
    visible: changed || ring,
    onScreen,
    obscured,
    behindOverlay,
    ringContrast,
  };
}

/**
 * Text contrast (WCAG 1.4.3) of every visible text run against the colors
 * painted behind it in the DOM: 4.5:1, or 3:1 for large text. Disabled and
 * inert controls are exempt, as WCAG allows; text over an image or a
 * gradient other than the canvas dot grid is skipped.
 */
function contrastProblems(): string[] {
  type Rgba = [number, number, number, number];
  const parse = (value: string): Rgba | null => {
    const m = value.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1]
      .split(/[ ,/]+/)
      .filter(Boolean)
      .map(Number);
    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
  };
  const over = (top: Rgba, below: Rgba): Rgba => {
    const a = top[3] + below[3] * (1 - top[3]);
    if (!a) return [0, 0, 0, 0];
    const mix = (i: number) =>
      (top[i] * top[3] + below[i] * below[3] * (1 - top[3])) / a;
    return [mix(0), mix(1), mix(2), a];
  };
  const luminance = (c: Rgba) => {
    const [r, g, b] = c.slice(0, 3).map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: Rgba, b: Rgba) => {
    const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (l1 + 0.05) / (l2 + 0.05);
  };
  // The page's own ground: html's background, then body's. Dark pages are
  // never measured against an assumed white.
  const problems: string[] = [];
  const ground = [document.documentElement, document.body]
    .map((e) => parse(getComputedStyle(e).backgroundColor))
    .find((c): c is Rgba => !!c && c[3] >= 1);
  const probe = document.createElement("i");
  probe.style.color = "var(--bg)";
  document.body.append(probe);
  const token = parse(getComputedStyle(probe).color);
  probe.remove();
  if (!ground) problems.push("the page background (html, body) is not opaque");
  else if (!token || ground.some((v, i) => i < 3 && v !== token[i]))
    problems.push(
      `the page background rgb(${ground.slice(0, 3).join(", ")}) is not --bg`,
    );
  /** The color painted behind an element, or null when it's an image. */
  const backdrop = (start: Element): Rgba | null => {
    const layers: Rgba[] = [];
    for (let e: Element | null = start; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      const image = s.backgroundImage;
      const color = parse(s.backgroundColor);
      if (image !== "none" && !/radial-gradient/.test(image)) return null;
      if (color && color[3] > 0) {
        layers.push(color);
        if (color[3] >= 1) break;
      }
    }
    let result: Rgba = ground ?? [0, 0, 0, 1];
    for (const layer of layers.reverse()) result = over(layer, result);
    return result;
  };
  const exempt =
    'button:disabled, input:disabled, select:disabled, textarea:disabled, fieldset:disabled, [aria-disabled="true"], [inert], [aria-hidden="true"], .is-unreached, .sr-only, option';
  const found = new Map<string, string>();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent?.trim();
    const parent = node.parentElement;
    if (!text || !parent || parent.closest(exempt)) continue;
    if (parent.closest("svg, script, style, textarea")) continue;
    const s = getComputedStyle(parent);
    if (s.visibility !== "visible") continue;
    const rects = [...parent.getClientRects()];
    if (!rects.some((r) => r.width > 1 && r.height > 1)) continue;
    const box = parent.getBoundingClientRect();
    if (box.bottom < 0 || box.top > innerHeight) continue;
    let opacity = 1;
    for (let e: Element | null = parent; e; e = e.parentElement)
      opacity *= Number(getComputedStyle(e).opacity);
    if (opacity < 0.1) continue;
    const ink = parse(s.color);
    const back = backdrop(parent);
    if (!ink || !back) continue;
    const shown = over([ink[0], ink[1], ink[2], ink[3] * opacity], back);
    const size = parseFloat(s.fontSize);
    const bold = Number(s.fontWeight) >= 700;
    const large = size >= 24 || (bold && size >= 18.66);
    const value = ratio(shown, back);
    if (value + 0.005 >= (large ? 3 : 4.5)) continue;
    const key = `"${text.slice(0, 32)}" ${value.toFixed(2)}:1 (${s.color} on rgb(${back
      .slice(0, 3)
      .map(Math.round)
      .join(", ")}), ${size}px)`;
    found.set(key, key);
  }
  return [...problems, ...found.values()];
}

class Tour {
  readonly problems: string[] = [];
  /** Findings that are reported but don't fail the tour. */
  readonly notes: string[] = [];
  private readonly report: Record<string, unknown> = {};
  constructor(
    readonly page: Page,
    readonly size: Size,
    readonly scene: string,
  ) {}

  /**
   * Lets fonts, transitions and deferred blocks settle before a capture.
   * Resolves false when Studio's own Manrope is not what renders the text.
   */
  async settle(): Promise<boolean> {
    return this.page.evaluate(async () => {
      await document.fonts.ready;
      const manrope =
        document.fonts.check("14px Manrope") &&
        [...document.fonts].some(
          (face) =>
            face.family.replace(/["']/g, "") === "Manrope" &&
            face.status === "loaded",
        );
      const finite = document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined));
      await Promise.race([
        Promise.all(finite),
        new Promise((done) => setTimeout(done, 1000)),
      ]);
      await new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      );
      // The designer fits a new graph a few frames after it renders: wait
      // until the canvas stops moving.
      const graph = () =>
        [...document.querySelectorAll(".canvas, .run-graph")]
          .map((canvas) => {
            const first = canvas.querySelector("[fNode], .graph-node");
            const box = first?.getBoundingClientRect();
            return `${box?.left}:${box?.top}:${box?.width}`;
          })
          .join("|");
      for (let i = 0, last = graph(); i < 20; i++) {
        await new Promise((done) => setTimeout(done, 120));
        const now = graph();
        if (now === last) break;
        last = now;
      }
      return manrope;
    });
  }

  private async capture(name: string) {
    const file = join(folder, this.size.tag, `${name}.png`);
    mkdirSync(dirname(file), { recursive: true });
    await this.page.screenshot({ path: file, fullPage: true });
    if (copies) {
      const copy = join(copies, this.size.tag, `${name}.png`);
      mkdirSync(dirname(copy), { recursive: true });
      copyFileSync(file, copy);
    }
  }

  /**
   * Captures the state and checks its layout and focus. `end` also captures
   * the main scroller scrolled to its end when the page is taller than the
   * window; `tabs` is how many Tab presses check the focus indicator.
   */
  shot = async (
    name: string,
    options: { end?: string; tabs?: number } = {},
  ) => {
    const page = this.page;
    const where = `${this.size.tag} ${name}`;
    // Park the pointer on the window's edge so no hover state is captured.
    await page.mouse.move(this.size.width - 1, this.size.height - 1);
    if (!(await this.settle()))
      this.problems.push(`${where}: Manrope did not render the text`);
    await this.capture(name);
    if (options.end) {
      // Page through the main scroller so every part of a long state is seen.
      for (let part = 2; part <= 8; part++) {
        const scrolled = await page.evaluate((selector) => {
          const tall = (e: HTMLElement) =>
            e.scrollHeight > e.clientHeight + 4 &&
            /(auto|scroll)/.test(getComputedStyle(e).overflowY) &&
            !e.closest("textarea, .canvas, .run-graph");
          const area = (e: HTMLElement) => e.clientWidth * e.clientHeight;
          // The named scroller, or else the largest one in the open modal or
          // on the page.
          const modal = [
            ...document.querySelectorAll<HTMLElement>(
              '[aria-modal="true"], dialog:modal',
            ),
          ].at(-1);
          const scroller =
            [...document.querySelectorAll<HTMLElement>(selector)].find(tall) ??
            [
              ...(modal ? [modal] : []),
              ...(modal ?? document.body).querySelectorAll<HTMLElement>("*"),
            ]
              .filter(tall)
              .sort((a, b) => area(b) - area(a))[0];
          if (!scroller) return false;
          const before = scroller.scrollTop;
          scroller.scrollTop =
            before + Math.round(scroller.clientHeight * 0.85);
          return scroller.scrollTop > before + 1;
        }, options.end);
        if (!scrolled) break;
        await this.settle();
        await this.capture(`${name}-${part}`);
      }
    }
    const audit = await page.evaluate(auditPage, overlays);
    if (audit.scrollDown > 1)
      this.problems.push(
        `${where}: the app shell scrolls down by ${audit.scrollDown}px (${audit.below.join("; ")})`,
      );
    if (audit.scrollWidth > audit.width + 1)
      this.problems.push(
        `${where}: page scrolls sideways (${audit.scrollWidth} > ${audit.width})`,
      );
    for (const s of audit.scrollers)
      this.problems.push(`${where}: sideways scroller ${s}`);
    for (const s of audit.offscreen)
      this.problems.push(`${where}: partly off-screen ${s}`);
    for (const s of audit.clipped) this.problems.push(`${where}: clipped ${s}`);
    for (const s of audit.covered) this.problems.push(`${where}: ${s}`);
    for (const s of await page.evaluate(contrastProblems))
      this.problems.push(`${where}: low text contrast ${s}`);
    // An icon name without a drawing falls back to "workflows" silently.
    for (const s of await page
      .locator("weave-icon[data-icon-missing]")
      .evaluateAll((icons) => icons.map((i) => i.getAttribute("data-icon"))))
      this.problems.push(`${where}: no icon named "${s}"`);
    this.report[name] = { truncated: audit.truncated };
    await this.focus(where, options.tabs ?? 3);
  };

  /** Each Tab press lands on an on-screen element that looks focused. */
  private async focus(where: string, presses: number) {
    const page = this.page;
    // Focus returns to where the scene left it, so the scene can go on.
    const before = await page.evaluateHandle(() => document.activeElement);
    for (let i = 0; i < presses; i++) {
      await page.evaluate(rememberFocusStyles);
      await page.keyboard.press("Tab");
      // The canvas pans a focused step or "+" into view on the next frame.
      await page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done)),
          ),
      );
      const focused = await page.evaluate(focusedLooksFocused, overlays);
      if (!focused) continue;
      if (!focused.visible)
        this.problems.push(`${where}: no visible focus on ${focused.name}`);
      if (!focused.onScreen)
        this.problems.push(`${where}: focus off-screen on ${focused.name}`);
      if (focused.obscured)
        this.problems.push(
          `${where}: focus on ${focused.name} hidden by ${focused.obscured}`,
        );
      // A panel over the page is a modal sheet: Tab never reaches what it
      // covers.
      if (focused.behindOverlay)
        this.problems.push(
          `${where}: focus on ${focused.name} behind ${focused.behindOverlay}`,
        );
      if (focused.ringContrast !== null && focused.ringContrast < 3)
        this.problems.push(
          `${where}: focus ring on ${focused.name} is ${focused.ringContrast.toFixed(2)}:1, under 3:1`,
        );
    }
    await before.evaluate((element) => {
      if (element instanceof HTMLElement && element !== document.body)
        element.focus({ preventScroll: true });
      else (document.activeElement as HTMLElement | null)?.blur();
    });
    await before.dispose();
  }

  /** Writes the informational report and fails on any layout problem. */
  finish() {
    const file = join(folder, "report", `${this.size.tag}-${this.scene}.json`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify(
        { problems: this.problems, notes: this.notes, screens: this.report },
        null,
        2,
      ),
    );
    expect(this.problems, `layout problems in ${this.scene}`).toEqual([]);
  }
}

// ---------------------------------------------------------------- helpers

/** The fake local host with extra routes registered before Studio opens. */
async function hosted(
  page: Page,
  options: HostOptions,
  extra?: (host: PlatformHost) => Promise<void>,
): Promise<PlatformHost> {
  const host = new PlatformHost(options);
  await page.route(
    (url) => url.pathname.startsWith("/studio/"),
    (route) => host.handle(route),
  );
  await extra?.(host);
  await page.goto("/");
  return host;
}

const wizardHeading = (page: Page) => page.locator("#wizard-heading");

/** Closes an inspector overlay that covers the toolbar on narrow layouts. */
async function closeInspector(page: Page) {
  const close = page.getByRole("button", { name: "Close inspector" });
  if (await close.isVisible()) await close.click();
}

/**
 * Appends a palette step, opening the narrow-layout palette when needed.
 */
async function addStep(page: Page, kind: StepKind) {
  const toggle = page.getByRole("button", { name: "Insert step", exact: true });
  const popup = await toggle.isVisible();
  const item = page
    .locator(".palette")
    .getByRole("button", { name: stepLabels[kind], exact: true });
  if (!(await item.isVisible())) await toggle.click();
  await item.click();
  if (popup) await expect(item).toBeHidden();
}

/** Opens a main view from the navigation. */
async function open(page: Page, name: string) {
  await page.getByRole("button", { name, exact: true }).click();
}

const runs = [
  {
    id: "00000000-0000-4000-8000-000000000104",
    business_key: "expense-2026-104",
    correlation_key: "batch-7",
    artifact_digest: "sha256:0123456789abcdef0123456789abcdef",
    activation: {
      name: "expense-review",
      revision: 1,
      request: { version_id: versionId },
    },
    created_at: "2026-10-01T09:12:00Z",
    state: {
      status: "waiting",
      active: ["review"],
      current_nodes: ["review"],
    },
  },
  {
    id: "00000000-0000-4000-8000-000000000105",
    business_key: "expense-2026-105",
    correlation_key: "batch-7",
    artifact_digest: "sha256:0123456789abcdef0123456789abcdef",
    created_at: "2026-10-01T09:20:00Z",
    state: { status: "succeeded", active: [] },
  },
  {
    id: "00000000-0000-4000-8000-000000000106",
    business_key:
      "expense-2026-106-with-a-much-longer-business-key-for-wrapping",
    correlation_key: "batch-8",
    artifact_digest: "sha256:0123456789abcdef0123456789abcdef",
    created_at: "2026-10-01T10:02:00Z",
    state: { status: "failed", active: [] },
  },
];
const tasks = [
  {
    id: "task-1",
    run_id: runs[0].id,
    node_id: "review",
    revision: 1,
    status: "ready",
    title: "Review expense 104",
    context: { amount: 125, currency: "EUR", submittedBy: "jane@acme.example" },
    form_schema: {
      type: "object",
      required: ["note"],
      properties: {
        note: { type: "string", title: "Review note" },
        approvedAmount: { type: "number", title: "Approved amount" },
      },
    },
    decisions: ["approve", "reject"],
    claimant_id: null,
    due_at: "2026-10-03T17:00:00Z",
  },
  {
    id: "task-2",
    run_id: runs[1].id,
    node_id: "review",
    revision: 1,
    status: "ready",
    title: "Confirm the supplier's bank details before the first payment",
    context: { supplier: "Globex" },
    form_schema: { type: "object" },
    decisions: ["approve", "reject"],
    claimant_id: null,
  },
];
const reviewWorkflow = {
  apiVersion: "weave/v1alpha1",
  kind: "Workflow",
  metadata: { name: "expense-review", version: "1.0.0" },
  spec: {
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    steps: [
      { id: "check", kind: "transform", value: { literal: true } },
      {
        id: "review",
        kind: "humanTask",
        assignment: "reviewers",
        title: { literal: "Review" },
        context: { literal: {} },
        formSchema: { type: "object" },
        decisions: ["approve", "reject"],
      },
    ],
    output: { literal: {} },
  },
};

/** Run list, detail, lifecycle, history and the pinned workflow version. */
async function runRoutes(page: Page) {
  // Published versions: a run's title reads "expense-review 1.0.0".
  await page.route("**/projects/*/workflows?*", (r) =>
    r.fulfill({
      json: {
        items: [
          {
            id: versionId,
            kind: "Workflow",
            name: "expense-review",
            version: "1.0.0",
          },
        ],
        next_cursor: null,
      },
    }),
  );
  await page.route("**/environments/*/runs?*", (r) =>
    r.fulfill({ json: { items: runs, next_cursor: null } }),
  );
  // Operate › Runs lists run summaries; the open run reads its step facts.
  await runSummaries(
    page,
    runs.map((run) => ({
      ...run,
      workflow_name: "expense-review",
      started_at: new Date(Date.now() - 45 * 60_000).toISOString(),
    })),
  );
  const at = (seconds: number) =>
    new Date(Date.now() - 45 * 60_000 + seconds * 1000).toISOString();
  await page.route("**/runs/*/steps?*", (r) =>
    r.fulfill({
      json: {
        items: [
          {
            node_id: "check",
            instance_key: "",
            iteration: [],
            kind: "transform",
            status: "succeeded",
            scheduled_at: at(0),
            started_at: at(1),
            ended_at: at(2),
            duration_ms: 1000,
            queue_wait_ms: 1000,
            attempts: 1,
            worker_id: null,
            error_code: null,
            child_run_id: null,
            log_entries: 0,
          },
          {
            node_id: "review",
            instance_key: "",
            iteration: [],
            kind: "humanTask",
            status: "waiting",
            scheduled_at: at(2),
            started_at: at(2),
            ended_at: null,
            duration_ms: null,
            queue_wait_ms: 0,
            attempts: 1,
            worker_id: null,
            error_code: null,
            child_run_id: null,
            log_entries: 0,
          },
        ],
        next_cursor: null,
        complete: true,
      },
    }),
  );
  for (const run of runs) {
    await page.route(`**/environments/*/runs/${run.id}`, (r) =>
      r.fulfill({ json: run }),
    );
    await page.route(`**/runs/${run.id}/lifecycle`, (r) =>
      r.fulfill({ json: { archived: false, purged: false, revision: 1 } }),
    );
    await page.route(`**/runs/${run.id}/history?*`, (r) =>
      r.fulfill({
        json: {
          events: [
            { sequence: 1, type: "run.started", at: "2026-10-01T09:12:00Z" },
            {
              sequence: 2,
              type: "step.completed",
              node: "check",
              at: "2026-10-01T09:12:01Z",
            },
            {
              sequence: 3,
              type: "human_task.created",
              node: "review",
              at: "2026-10-01T09:12:02Z",
            },
          ],
          next_cursor: null,
        },
      }),
    );
  }
  await page.route(`**/projects/*/workflows/${versionId}/export`, (r) =>
    r.fulfill({ json: { id: versionId, document: reviewWorkflow } }),
  );
}

/** The Studio host's local check answers with these problems. */
async function localProblems(page: Page) {
  await page.route("**/studio/local/validate", (r) =>
    r.fulfill({
      json: {
        validationOk: false,
        errorCount: 2,
        partial: true,
        diagnostics: [
          {
            code: "WV-COMP-UNAVAILABLE_REFERENCE",
            severity: "error",
            stage: "semantic",
            path: "/spec/steps/1/value/ref",
            message:
              "Referenced step does not dominate this expression in its lexical scope.",
          },
          {
            code: "WV-COMP-SCHEMA",
            severity: "error",
            stage: "schema",
            path: "/spec/steps/2/durationSeconds",
            message: "durationSeconds must be greater than or equal to 1.",
          },
          {
            code: "WV-COMP-UNUSED",
            severity: "warning",
            stage: "semantic",
            path: "/spec/steps/0",
            message: "The output of this step is never read.",
          },
        ],
      },
    }),
  );
}

// ---------------------------------------------------- platform for builders

const petstore = `openapi: 3.1.0
info:
  title: Pet Store
  version: 1.0.0
servers:
  - url: https://api.petstore.test
paths:
  /pets/{petId}:
    get:
      operationId: getPet
      summary: Read one pet
      parameters:
        - name: petId
          in: path
          required: true
          schema:
            type: string
            maxLength: 64
      responses:
        "200":
          description: The pet
          content:
            application/json:
              schema:
                type: object
                properties:
                  id:
                    type: string
                    maxLength: 64
                  name:
                    type: string
                    maxLength: 200
  /pets:
    post:
      operationId: createPet
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              properties:
                name:
                  type: string
                  maxLength: 200
      responses:
        "201":
          description: Created
          content:
            application/json:
              schema:
                type: object
                properties:
                  id:
                    type: string
                    maxLength: 64
`;

/** A platform where weave-http@2.0.0 is installed, published and released. */
async function httpPlatform(
  page: Page,
  options: { capabilities?: string[]; connections?: unknown[] } = {},
) {
  const actions = new Map<string, Record<string, unknown>>();
  const connections: Request[] = [];
  await connected(page, {
    capabilities: options.capabilities ?? [...allCapabilities, "compile"],
    catalog: [],
  });
  await page.route(`${project}/actions?*`, (r) =>
    r.fulfill({
      json: {
        items: [...actions].map(([id, document]) => ({
          id,
          name: (document["metadata"] as Record<string, string>)["name"],
          version: (document["metadata"] as Record<string, string>)["version"],
        })),
        next_cursor: null,
      },
    }),
  );
  await page.route(`${project}/actions/*/export`, (r) => {
    const id = r.request().url().split("/").at(-2)!;
    return r.fulfill({ json: { id, document: actions.get(id) } });
  });
  await page.route(`${project}/actions`, (r) => {
    const body = r.request().postDataJSON() as { source: string };
    const document = parse(body.source) as Record<string, unknown>;
    const id = `h${actions.size + 1}`;
    actions.set(id, document);
    const metadata = document["metadata"] as Record<string, string>;
    return r.fulfill({
      status: 201,
      json: { id, kind: "Action", ...metadata },
    });
  });
  await page.route(`${project}/compiler/compile`, (r) =>
    r.fulfill({
      json: {
        ok: true,
        validationOk: true,
        errorCount: 0,
        partial: false,
        diagnostics: [],
        artifact: {},
      },
    }),
  );
  await page.route(`${project}/capabilities`, (r) =>
    r.fulfill({ json: { connectors: ["weave-http-v2", "weave-postgresql"] } }),
  );
  await page.route(`${project}/connector-descriptors/weave-http-v2`, (r) =>
    r.fulfill({
      json: {
        adapter: "weave-http-v2",
        reference: "weave-http@2.0.0",
        digest,
        manifest: {},
        source: "{}",
        implementation_version: "2.0.0",
        capabilities: [],
        bindings: [],
        actions: [],
        connection: { config_schema: {}, auth_schema: {} },
        published_version_id: connectorVersion,
      },
    }),
  );
  await page.route(`${project}/connectors?*`, (r) =>
    r.fulfill({
      json: {
        items: [
          {
            id: connectorVersion,
            kind: "Connector",
            name: "weave-http",
            version: "2.0.0",
            digest: "a".repeat(64),
            definition_digest: digest,
          },
        ],
        next_cursor: null,
      },
    }),
  );
  await page.route(`${environment}/worker-releases?*`, (r) =>
    r.fulfill({
      json: {
        items: [
          {
            id: httpRelease,
            image_digest: "sha256:" + "b".repeat(64),
            capabilities: [
              { taskType: "weave-connector-http-read", taskVersion: "2.0.0" },
            ],
            connector_bindings: [
              {
                connector_digest: digest,
                action: "read",
                adapter: "weave-http-v2",
                implementation_version: "2.0.0",
                task_reference: "weave-connector-http-read@2.0.0",
              },
            ],
          },
        ],
        next_cursor: null,
      },
    }),
  );
  const created = () => [
    ...(options.connections ?? []),
    ...connections.map((request) => ({
      ...(request.postDataJSON() as Record<string, unknown>),
      id: revisionId,
      revision: 1,
      connector: "weave-http@2.0.0",
      connector_digest: digest,
      adapter: "weave-http-v2",
    })),
  ];
  await page.route(`${environment}/connections?*`, (r) =>
    r.fulfill({ json: { items: created(), next_cursor: null } }),
  );
  await page.route(`${environment}/connections`, (r) => {
    connections.push(r.request());
    return r.fulfill({ status: 201, json: created().at(-1) });
  });
  await page.route(`${environment}/connections/*/test`, (r) =>
    r.fulfill({ json: { ok: true, code: "ok" } }),
  );
  return { actions, connections };
}

const builder = (page: Page) =>
  page.getByRole("dialog", { name: "New API action" });

/**
 * Three AI tasks for the Model field: summarize and classify share qwen3:4b
 * on ollama-local; draft-reply uses a model whose name leaves no room beside
 * the long name of its lab server. A new AI task (summarize in `aiTaskNew`)
 * has no model yet.
 */
const aiTask = (id: string, profile: string, slot: string, prompt: string) =>
  `    - id: ${id}
      kind: llm
      uses: weave-agentic-generate@1.0.0
      profile: ${profile}
      connection: ${slot}
      prompt: {literal: "${prompt}"}
      context: {literal: {}}
`;
const aiProfile = (model: string) =>
  `      provider: openai-chat
      model: "${model}"
      options: {max_tokens: 1024}
      outputSchema: {type: string, maxLength: 20000}
`;
const aiTasks = `apiVersion: weave/v1alpha1
kind: Workflow
metadata: {name: support-inbox, version: 1.0.0}
spec:
  inputSchema: {type: object, properties: {text: {type: string}}}
  outputSchema: {}
  connections:
    ai: {connector: weave-agentic-provider@1.0.0, required: true}
    lab: {connector: weave-agentic-provider@1.0.0, required: true}
  llmProfiles:
    triage:
${aiProfile("qwen3:4b")}    reply:
${aiProfile("llama-3.3-70b-instruct-q4-k-m")}  steps:
${aiTask("summarize", "triage", "ai", "Summarize the ticket in two sentences.")}${aiTask("classify", "triage", "ai", "Name the ticket's topic in one word.")}${aiTask("draft-reply", "reply", "lab", "Draft a short, friendly reply.")}  output: {ref: /steps/draft-reply/output/result}
`;
const aiTaskNew = `apiVersion: weave/v1alpha1
kind: Workflow
metadata: {name: support-inbox, version: 1.0.0}
spec:
  inputSchema: {type: object, properties: {text: {type: string}}}
  outputSchema: {}
  steps:
${aiTask("summarize", "default", "ai", "")}  output: {ref: /steps/summarize/output/result}
`;
const aiConnection = (
  ids: { connection: string; revision: string },
  name: string,
  label: string,
  origin: string,
) => ({
  connection_id: ids.connection,
  revision_id: ids.revision,
  name,
  connector: "weave-agentic-provider@1.0.0",
  label,
  enabled: true,
  provider: "openai-chat",
  endpoint_origin: origin,
});
const tourOllama = aiConnection(
  {
    connection: "11111111-1111-4111-8111-111111111111",
    revision: "22222222-2222-4222-8222-222222222222",
  },
  "ollama-local",
  "Ollama · ollama-local",
  "http://ollama:11434",
);
const tourLab = aiConnection(
  {
    connection: "55555555-5555-4555-8555-555555555555",
    revision: "66666666-6666-4666-8666-666666666666",
  },
  "lab-server-eu-west-1-inference-pool",
  "lab-server-eu-west-1-inference-pool",
  "http://lab-server:8000",
);
/**
 * The platform with the AI connections Settings › AI models approved:
 * ollama-local serves qwen3:4b (and a model nobody approved), the lab
 * server serves one model with a long name.
 */
async function aiModelsPlatform(
  page: Page,
  connections: unknown[] = [tourOllama, tourLab],
) {
  await connected(page);
  await page.route("**/environments/development/bindable-connections?*", (r) =>
    r.fulfill({ json: { items: connections, next_cursor: null } }),
  );
  await page.route("**/environments/development/ai/endpoints", (r) =>
    r.fulfill({
      json: { policy: "loaded", endpoints: [OLLAMA_ENDPOINT, OPENAI_ENDPOINT] },
    }),
  );
  await page.route("**/environments/development/ai/models?*", (r) => {
    const lab =
      new URL(r.request().url()).searchParams.get("connection") ===
      tourLab.revision_id;
    return r.fulfill({
      json: {
        approval: "served",
        discovery: "ok",
        discovered_at: "2026-10-20T10:00:00Z",
        models: lab
          ? [
              {
                name: "llama-3.3-70b-instruct-q4-k-m",
                approved: true,
                available: true,
                tools: "yes",
              },
            ]
          : [QWEN, { ...GEMMA, approved: false }],
      },
    });
  });
}

// --------------------------------------------------------------- scenes

/** Every role, a setup gap, a long step ID and a two-part condition. */
const everyRole = `apiVersion: weave/v1alpha1
kind: Workflow
metadata: {name: every-role, version: 1.0.0}
spec:
  inputSchema:
    type: object
    properties:
      amount: {type: number, title: Amount}
      email: {type: string, title: Email}
  outputSchema: {type: object}
  steps:
    - {id: shape-request, kind: transform, value: {ref: /input}}
    - id: summarize-request
      kind: llm
      uses: weave-agentic-generate@1.0.0
      profile: default
      connection: ai
      prompt: {literal: Summarize the request}
      context: {literal: {}}
    - {id: cool-down, kind: wait, durationSeconds: 300}
    - {id: look-up-customer, kind: action, uses: "", with: {literal: {}}}
    - {id: score, kind: decisionTable, uses: payment-policy@1.0.0, with: {ref: /input}}
    - id: route
      kind: switch
      cases:
        - when: {op: {name: and, args: [{op: {name: gt, args: [{ref: /input/amount}, {literal: 1000}]}}, {op: {name: exists, args: [{ref: /input/email}]}}]}}
          steps:
            - {id: verify-customer-identity-against-sanctions-and-kyc-records, kind: humanTask, assignment: reviewers, title: {literal: Review}, context: {literal: {}}, formSchema: {type: object}, decisions: [approve, reject]}
          output: {literal: {}}
      default:
        steps:
          - id: notify-and-audit
            kind: parallel
            concurrency: 2
            branches:
              notify:
                steps:
                  - {id: wait-for-reply, kind: signal, name: reply, timeoutSeconds: 3600, payloadSchema: {type: object}}
                output: {literal: {}}
              audit: {steps: [], output: {literal: {}}}
        output: {literal: {}}
    - {id: stop-here, kind: fail, code: demo-ends, message: The demo ends here.}
  output: {literal: {}}
`;

/**
 * Offline Studio whose host builds Call an API's action with the
 * repository's Python, as `weave studio` does. Without that environment
 * (the Linux font check), the action can't be built and its URL says so.
 */
async function apiAuthoring(page: Page) {
  if (hasPython)
    await Promise.all([localAuthoring(page), routeBuiltinActions(page)]);
  await offline(page);
}

/**
 * Text templates: a Transform of fields, a Text template, a human task Title
 * of plain text and one holding a template, for the text template scenes.
 */
const TEXT_TEMPLATES = yamlFile(
  "greet-team.yaml",
  `apiVersion: weave/v1alpha1
kind: Workflow
metadata: {name: greet-team, version: 1.0.0}
spec:
  inputSchema:
    type: object
    required: [name, email]
    properties:
      name: {type: string, title: Name}
      email: {type: string, title: Email}
      tags: {type: array, title: Tags, items: {type: string}}
  outputSchema: {}
  steps:
    - id: transform-1
      kind: transform
      value: {object: {name: {ref: /input/name}}}
    - id: text-template
      kind: transform
      value: {op: {name: concat, args: [{literal: "Hello "}, {ref: /input/name}]}}
    - id: review
      kind: humanTask
      assignment: reviewers
      title: {literal: Review request}
      formSchema: {type: object, properties: {}}
      decisions: [approve, reject]
    - id: notify-team
      kind: humanTask
      assignment: reviewers
      title: {op: {name: concat, args: [{literal: "Hello "}, {ref: /input/name}]}}
      formSchema: {type: object, properties: {}}
      decisions: [approve, reject]
  output: {literal: {}}
`,
);
/** An empty workflow and two steps, kept on this computer, for the Add a step and notes scenes. */
const tourEmpty = `apiVersion: weave/v1alpha1
kind: Workflow
metadata: {name: tour-empty, version: 1.0.0}
spec:
  inputSchema: {type: object}
  outputSchema: {type: object}
  steps: []
  output: {literal: {}}
`;
const tourSteps = `apiVersion: weave/v1alpha1
kind: Workflow
metadata: {name: tour-steps, version: 1.0.0}
spec:
  inputSchema: {type: object}
  outputSchema: {type: object}
  steps:
    - {id: check, kind: transform, value: {literal: {}}}
    - {id: record, kind: transform, value: {literal: {}}}
  output: {literal: {}}
`;
const tourNote = (
  n: number,
  color: string,
  text: string,
  at: { x: number; y: number },
  anchor?: { stepId: string; dx: number; dy: number },
) => ({
  id: `note-0000000${n}`,
  text,
  color,
  ...at,
  width: 240,
  height: 120,
  ...(anchor ? { anchor } : {}),
});
/** Six notes, one per color, clear of the steps; the first follows check. */
const tourNotes = {
  schemaVersion: 2,
  kind: "weave.studio/canvas",
  notes: [
    tourNote(
      1,
      "yellow",
      "## Reviewed with **ops**\nCheck the totals before record runs.",
      { x: 344, y: 264 },
      {
        stepId: "check",
        dx: 0,
        dy: 168,
      },
    ),
    tourNote(
      2,
      "blue",
      "Ask finance about [the limits](https://weave.example/limits).",
      { x: 96, y: 420 },
    ),
    tourNote(3, "green", "- First item\n- Second item with `code`", {
      x: 352,
      y: 420,
    }),
    tourNote(4, "pink", "_Waiting_ on the vendor", { x: 608, y: 420 }),
    tourNote(5, "purple", "```\nretry: 3\n```", { x: 96, y: 570 }),
    tourNote(6, "gray", `https://weave.example/${"a".repeat(80)}`, {
      x: 352,
      y: 570,
    }),
  ],
};
/** Opens two stored steps and Add a step after the last one. */
async function tourPanel(page: Page, id: string) {
  await useNewEditor(page);
  const canvas = await openStoredWorkflow(page, { id, source: tourSteps });
  await canvas.insertTarget("Add a step after record").click();
  const panel = new AddStepPanel(page);
  await expect(panel.title).toHaveText("What happens next?");
  return panel;
}

/** The run `id` on the Runs tab, from the list (on a narrow window it comes to the front). */
async function chooseRun(page: Page, runs: RunsPage, id: string) {
  const back = page.getByRole("button", { name: "Back to runs" });
  if (await back.isVisible()) await back.click();
  await runs.row(id).click();
  await expect(runs.canvas.locator(".run-header h2")).toHaveText(
    `Run ${id.slice(0, 8)}`,
  );
  await expect(runs.canvas.locator(".run-header .run-caption")).toBeVisible();
}
/** Shows a pane of step details where they show one at a time. */
async function showRunPane(details: StepDetailsPage, name: string) {
  const tab = details.dialog.getByRole("tab", { name, exact: true });
  if (await tab.isVisible()) await tab.click();
}
/** The runs' workflow as a platform draft Studio keeps test data for, on its Runs tab. */
async function openDebugRuns(page: Page) {
  const { runs } = await openRunsTab(page, {
    account: RUNS_ACCOUNT,
    catalog: WORKER_CATALOG,
  });
  const id = /\/workflows\/([^/]+)\/designer/.exec(
    new URL(page.url()).pathname,
  )![1];
  await keepDrafts(page, [{ id, document: runsWorkflow }]);
  await localAuthoring(page);
  await page.goto(`/workflows/${id}/designer?tab=runs`);
  await expect(runs.rows).toHaveCount(listedKinds.length + 1);
  return runs;
}

type Scene = (tour: Tour) => Promise<void>;
/** A workflow whose triggers are chosen on the canvas: one step, any input. */
const TRIGGER_WORKFLOW = `apiVersion: weave/v1alpha1
kind: Workflow
metadata:
  name: pets
  version: 1.0.0
spec:
  inputSchema:
    type: object
  outputSchema:
    type: object
  steps:
    - id: check
      kind: transform
      value:
        ref: /input
  output:
    literal: {}
`;
/** Generates and pins a step's sample output, then closes step details. */
async function pinSample(details: StepDetailsPage, id: string) {
  await details.open(id);
  const pane = await outputPane(details);
  await pane.getByRole("button", { name: "Generate sample" }).click();
  await expect(banner(pane)).toBeVisible();
  await details.close();
}
/** score reads another field of lookup: notify's pin goes out of date. */
async function changeScoreMapping(page: Page) {
  await closeSheet(page);
  await showView(page, "Source");
  const box = page.getByRole("textbox", { name: "Workflow source" });
  const source = await box.inputValue();
  await showView(page, "Designer");
  await applySource(
    page,
    source.replace(
      "/steps/lookup/output/tier",
      "/steps/lookup/output/customerId",
    ),
  );
}

/** A run's log entry for the tour; each call gives the next ID. */
let tourLogs = 0;
function tourLog(facts: Partial<RunLogEntry>): RunLogEntry {
  return {
    id: `cc000000-0000-4000-8000-${String(++tourLogs).padStart(12, "0")}`,
    at: "2026-10-07T10:00:00.000Z",
    source: "engine",
    level: "info",
    code: null,
    message: "",
    node_id: null,
    instance_key: "",
    attempt: null,
    worker_id: null,
    fields: {},
    redactions: 0,
    truncated: false,
    ...facts,
  };
}
const tourWorker = "0f1e2d3c-4b5a-4968-8776-655443322110";
/** The failed run's entries, oldest first: every level, a hidden value and a code. */
const tourRunLogs = (): RunLogEntry[] => [
  tourLog({
    at: "2026-10-07T10:00:00.204Z",
    code: "RUN.STARTED",
    message: "Run started",
  }),
  tourLog({
    at: "2026-10-07T10:00:00.611Z",
    source: "worker",
    code: "CUSTOMER.LOOKED_UP",
    message: "Looked up 1 customer in billing-db",
    node_id: "fetch",
    attempt: 1,
    worker_id: tourWorker,
    fields: { customers: 1 },
    redactions: 1,
  }),
  tourLog({
    at: "2026-10-07T10:00:04.720Z",
    code: "STEP.SUCCEEDED",
    message: "fetch finished",
    node_id: "fetch",
  }),
  tourLog({
    at: "2026-10-07T10:01:01.702Z",
    source: "connector",
    level: "warning",
    code: "HTTP.RESPONSE",
    message: "POST smtp-relay.acme.example answered 550 in 312 ms",
    node_id: "send",
    attempt: 3,
    worker_id: tourWorker,
  }),
  tourLog({
    at: "2026-10-07T10:01:03.918Z",
    level: "error",
    code: "SMTP_REJECTED",
    message: "send failed: SMTP_REJECTED",
    node_id: "send",
  }),
];
/** Entries across runs, newest first: hidden values, a shortened entry and a withheld run. */
function tourAcrossLogs(): (ExecutionLogEntry | Record<string, unknown>)[] {
  const across = (
    facts: Partial<RunLogEntry>,
    run: string,
  ): ExecutionLogEntry => ({
    ...tourLog({
      source: "worker",
      level: "warning",
      node_id: "fetch",
      attempt: 1,
      worker_id: tourWorker,
      ...facts,
    }),
    run_id: run,
    workflow_name: "invoice-approval",
    workflow_version: "1.3.0",
    test: false,
  });
  const running = "8d2c6a1f-1b2c-4d3e-8f40-5a6b7c8d9e0f";
  const failed = "1c0d7f8a-4d66-4e7c-8b62-5a2c1d3e8f12";
  const now = Date.now();
  const at = (seconds: number) => new Date(now - seconds * 1000).toISOString();
  return [
    across(
      {
        at: at(8),
        code: "CUSTOMER.SKIPPED",
        message:
          "The customer lookup skipped 2 records with an unexpected status",
        fields: { skipped: 2 },
        redactions: 2,
      },
      running,
    ),
    across(
      {
        at: at(12),
        message:
          "Query plan for the customer lookup: Seq Scan on customers (cost=0.00..18334.00 rows=1000000 width=244) " +
          "Filter: ((region)::text = 'EU'::text) Rows Removed by Filter: 982211 Planning Time: 0.114 ms " +
          "Execution Time: 412.880 ms; consider an index on customers(region) so the lookup stays under the step's 2 s budget",
        truncated: true,
      },
      running,
    ),
    {
      id: "7b9e3d21-2e4f-4c60-9bac-1d2e3f4a5b6c",
      unavailable: true,
      omissions: [{ path: "", reason: "classification_unavailable" }],
    },
    across(
      {
        at: at(729),
        source: "engine",
        level: "error",
        code: "SMTP_REJECTED",
        message: "send failed: SMTP_REJECTED",
        node_id: "send",
        attempt: null,
        worker_id: null,
      },
      failed,
    ),
    across(
      {
        at: at(730),
        source: "connector",
        code: "HTTP.RESPONSE",
        message: "POST smtp-relay.acme.example answered 550 in 312 ms",
        node_id: "send",
      },
      failed,
    ),
  ];
}

/** orders goes through three orders four at a time: check, then send, for each. */
const LOOP_SOURCE = `apiVersion: weave/v1alpha1
kind: Workflow
metadata: {name: order-notify, version: 1.0.0}
spec:
  inputSchema:
    type: object
    properties:
      orders:
        type: array
        items:
          type: object
          properties: {name: {type: string}, email: {type: string}}
        default:
          - {name: Ada, email: ada@example.test}
          - {name: Bo, email: bo@example.test}
          - {name: Cy, email: cy@example.test}
  outputSchema: {}
  steps:
    - id: orders
      kind: forEach
      items: {ref: /input/orders}
      concurrency: 4
      maxItems: 1000
      collect: all
      body:
        steps:
          - {id: check, kind: transform, value: {ref: /item}}
          - {id: send, kind: transform, value: {object: {to: {ref: /item/email}}}}
        output: {ref: /item}
    - {id: summarize, kind: transform, value: {literal: done}}
  output: {literal: null}
`;
const LOOP_WORKFLOW = yamlFile("order-notify.yaml", LOOP_SOURCE);
/** review continues with error output into an empty path; submit's path holds notify-team. */
const ERROR_SOURCE = `apiVersion: weave/v1alpha1
kind: Workflow
metadata: {name: request-intake, version: 1.3.0}
spec:
  inputSchema: {type: object}
  outputSchema: {}
  steps:
    - id: review
      kind: transform
      value: {object: {checked: {literal: true}}}
      onError: errorOutput
      errorPath:
        steps: []
        output: {literal: null}
    - id: submit
      kind: transform
      value: {object: {sent: {literal: true}}}
      onError: errorOutput
      errorPath:
        steps:
          - id: notify-team
            kind: transform
            value: {object: {code: {ref: /steps/submit/error/code}}}
        output: {ref: /steps/notify-team/output}
    - id: summarize
      kind: transform
      value: {literal: done}
  output: {literal: null}
`;
const ERROR_WORKFLOW = yamlFile("request-intake.yaml", ERROR_SOURCE);
/** The language manifest the Studio host serves, as the repository's Python writes it. */
const LANGUAGE_MANIFEST = JSON.parse(
  readFileSync(
    join(repository, "studio/tests/fixtures/language/manifest.json"),
    "utf8",
  ),
).manifest as { features: string[] };
/** Opens the error path workflow on a platform that continues after errors. */
async function openErrorWorkflow(page: Page) {
  await page.route(
    /\/studio\/(?:contracts\/language|api\/api\/v1\/tenants\/[^/]+\/projects\/[^/]+\/language)$/,
    (route) => route.fulfill({ json: LANGUAGE_MANIFEST }),
  );
  return openWorkflow(page, ERROR_WORKFLOW);
}
/** Simulates a failure of a step from its Output pane, with this code. */
async function simulateFailure(
  page: Page,
  details: StepDetailsPage,
  code: string,
) {
  const pane = await outputPane(details);
  await pane.getByRole("button", { name: "More output actions" }).click();
  await page.getByRole("menuitem", { name: "Simulate a failure…" }).click();
  const dialog = page.getByRole("dialog", { name: /^Simulate a failure of / });
  await dialog.getByLabel("Code").fill(code);
  return { pane, dialog };
}

const scenes: Record<string, Scene> = {
  async lumi({ page, shot }) {
    await connected(page, {
      capabilities: [...allCapabilities, "lumi.use", "lumi.manage"],
    });
    const schema = JSON.parse(
      execFileSync(
        python,
        [
          "-c",
          "import json; from firefly_weave.contracts.lumi import LumiConfigurationRequest; print(json.dumps(LumiConfigurationRequest.model_json_schema(by_alias=True)))",
        ],
        { cwd: repository, encoding: "utf8" },
      ),
    );
    await page.route("**/studio/contracts/lumi-configuration", (r) =>
      r.fulfill({ json: schema }),
    );
    await page.route("**/lumi/configuration", (r) =>
      r.fulfill({ status: 404, json: { message: "Not configured" } }),
    );
    await page.route("**/lumi/status", (r) =>
      r.fulfill({
        json: { configured: true, provider: "openai", model: "team-assistant" },
      }),
    );
    await page.route("**/lumi/ask", (r) =>
      r.fulfill({
        json: {
          answer:
            "The workflow can wait for a reviewer before continuing. Review the suggested draft and validate it before applying changes.",
          proposals: [
            {
              title: "Review workflow draft",
              kind: "workflow",
              format: "yaml",
              source:
                "apiVersion: weave/v1alpha1\nkind: Workflow\nmetadata: {name: reviewed-draft, version: 1.0.0}\nspec: {steps: []}",
            },
          ],
          followUps: ["Explain the reviewer deadline"],
        },
      }),
    );
    await newWorkflow(page);
    await page
      .getByRole("button", { name: "Ask Weave AI", exact: true })
      .click();
    const panel = page.getByRole("dialog", {
      name: "Ask Weave AI",
      exact: true,
    });
    await panel
      .getByLabel("Message to Weave AI")
      .fill("Help me add a review step.");
    await panel.getByLabel("Include current source", { exact: true }).check();
    await expect(
      panel.getByRole("button", { name: "Set up Weave AI", exact: true }),
    ).toBeVisible();
    await shot("lumi-context", { end: ".modal-panel" });
    await panel
      .getByRole("button", { name: "Send message", exact: true })
      .click();
    await expect(panel).toContainText("The workflow can wait");
    await shot("lumi-conversation", { end: ".modal-panel" });
    await panel
      .getByRole("button", { name: "Review workflow draft", exact: true })
      .click();
    await shot("lumi-review", { end: ".modal-panel" });
  },
  // ------------------------------------------------------- step details
  async "step-details-api"({ page, shot, size }) {
    const details = await openStepFixture(page, stepFixture, apiAuthoring);
    await addCommonStep(page, "Call an API");
    await details
      .field("connection")
      .getByRole("combobox", { name: "Connection" })
      .click();
    await page.getByRole("option", { name: /^New slot/ }).click();
    await details
      .field("method")
      .getByRole("combobox", { name: "Method" })
      .click();
    await page.getByRole("option", { name: /^POST/ }).click();
    await details
      .field("url")
      .getByRole("textbox", { name: "URL" })
      .fill("/customers/");
    // Map customerId into the path, so the URL shows its pill and Input its check mark.
    if (size.width < 768)
      await details.dialog
        .getByRole("tablist", { name: "Step details panes" })
        .getByRole("tab", { name: "Input" })
        .click();
    await details.dialog
      .locator(".sd-input")
      .getByRole("listitem", { name: /^customerId, / })
      .focus();
    await page.keyboard.press("Enter");
    await page
      .getByRole("menu", { name: "Map customerId to" })
      .getByRole("menuitem", { name: "URL", exact: true })
      .click();
    await showParameters(page, details.dialog);
    await details.dialog.getByRole("button", { name: "Add option" }).click();
    await page.getByRole("menuitem", { name: /^Query parameters/ }).click();
    await shot("90-step-details-api", {
      end: ".sd-tabpanel:not([hidden])",
      tabs: 4,
    });
    await details.dialog.getByRole("button", { name: "Add option" }).click();
    await expect(page.getByRole("menu", { name: "Add option" })).toBeVisible();
    await shot("91-step-details-add-option", { tabs: 0 });
  },
  // The formula editor with its suggestions open.
  async "formula-suggestions"({ page, shot }) {
    await withLanguageFeatures(page);
    const details = await openStepFixture(page, formulasFixture);
    await details.openWithKeyboard("flag");
    await showParameters(page, details.dialog);
    await replaceFormula(page, details.field("value"), "input.");
    await expect(suggestions(page)).toBeVisible();
    await shot("140-formula-suggestions", { tabs: 0 });
  },
  // A formula that doesn't parse yet: Not applied, the reason, the underline.
  async "formula-error"({ page, shot }) {
    await withLanguageFeatures(page);
    const details = await openStepFixture(page, formulasFixture);
    await details.openWithKeyboard("flag");
    await showParameters(page, details.dialog);
    await replaceFormula(page, details.field("value"), "input.amount >");
    await expect(details.field("value").locator(".param-line")).toContainText(
      "Not applied",
    );
    await shot("141-formula-error", { tabs: 0 });
  },
  // The Result panel under a focused template, from the test input.
  async "formula-result"({ page, shot }) {
    await withLanguageFeatures(page);
    const details = await openStepFixture(page, formulasFixture);
    await setTestInput(page, details, {
      "Customer ID": "c-1042",
      Amount: "1500",
    });
    await details.openWithKeyboard("review");
    await showParameters(page, details.dialog);
    await formulaText(details.field("title")).click();
    await expect(
      details.field("title").getByRole("region", { name: "Result of Title" }),
    ).toContainText("1500");
    await shot("142-formula-result", { tabs: 0 });
  },
  async "formula-edit-dialog"({ page, shot }) {
    await withLanguageFeatures(page);
    const details = await openStepFixture(page, formulasFixture);
    await setTestInput(page, details, {
      "Customer ID": "c-1042",
      Amount: "1500",
    });
    await details.openWithKeyboard("flag");
    await showParameters(page, details.dialog);
    await details
      .field("value")
      .getByRole("button", { name: "Edit formula" })
      .click();
    await expect(
      page.getByRole("dialog", { name: "Edit formula: Fields" }),
    ).toBeVisible();
    await shot("143-formula-edit-dialog", { end: ".modal-panel", tabs: 0 });
  },
  // `{{` typed in a Fixed prompt: Mapped, braces closed, suggestions open.
  async "formula-template"({ page, shot }) {
    await withLanguageFeatures(page);
    const details = await openStepFixture(page);
    await details.openWithKeyboard("summarize");
    await showParameters(page, details.dialog);
    const text = details
      .field("prompt")
      .getByRole("textbox", { name: "Prompt" });
    await text.focus();
    await page.keyboard.press("End");
    await page.keyboard.type(" for {{");
    await expect(suggestions(page)).toBeVisible();
    await shot("144-formula-template", { tabs: 0 });
  },
  // Call an API with the full address under its URL.
  async "formula-url-address"({ page, shot }) {
    // Placeholders in the URL are built into the action by the Studio host.
    test.skip(!hasPython, "Needs the repository's Python environment.");
    const details = await openStepFixture(page, stepFixture, apiAuthoring);
    await addCommonStep(page, "Call an API");
    await showParameters(page, details.dialog);
    await details
      .field("url")
      .getByRole("textbox", { name: "URL" })
      .fill("/customers/{id}/orders");
    const id = details.dialog
      .locator('[data-param="url.path.id"]')
      .getByRole("textbox")
      .first();
    await id.fill("c-1042");
    await id.press("Tab");
    await expect(
      details.field("url").locator(":scope > .param > .param-line"),
    ).toContainText("Connection address/customers/c-1042/orders");
    await shot("145-formula-url-address", {
      end: ".sd-tabpanel:not([hidden])",
      tabs: 0,
    });
  },
  // Test data: pinned output, out of date, the editor, the question before
  // closing, values in the Input pane, canvas badges and a conflict.
  async "test-data-pinned"({ page, shot }) {
    const details = await openTestDataFixture(page);
    await details.open("lookup");
    const pane = await outputPane(details);
    await pane.getByRole("button", { name: "Generate sample" }).click();
    await expect(banner(pane)).toBeVisible();
    await pane.getByRole("radio", { name: "JSON" }).click();
    await expect(pane.locator(".pane-json")).toContainText("customerId");
    await shot("146-test-data-pinned", { tabs: 0 });
  },
  async "test-data-stale"({ page, shot }) {
    const details = await openTestDataFixture(page);
    await pinSample(details, "notify");
    await changeScoreMapping(page);
    await details.open("notify");
    const pane = await outputPane(details);
    await expect(banner(pane)).toContainText(
      "Pinned output may be out of date",
    );
    await shot("147-test-data-stale", { tabs: 0 });
  },
  async "test-data-editor"({ page, shot }) {
    const details = await openTestDataFixture(page);
    await details.open("lookup");
    const pane = await outputPane(details);
    await pane.getByRole("button", { name: "Edit output" }).click();
    const editor = pane.getByRole("textbox", { name: "Output of lookup" });
    await editor.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await page.keyboard.insertText('{\n  "customerId": "c-1042",\n  "tier": }');
    await pane.getByRole("button", { name: "Save" }).click();
    await expect(pane.getByRole("alert")).toContainText("not valid JSON");
    await shot("148-test-data-editor", { tabs: 0 });
  },
  async "test-data-guard"({ page, shot }) {
    const details = await openTestDataFixture(page);
    await details.open("lookup");
    const pane = await outputPane(details);
    await pane.getByRole("button", { name: "Edit output" }).click();
    await pane.getByRole("textbox", { name: "Output of lookup" }).click();
    await page.keyboard.insertText(" ");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("alertdialog", {
        name: "Save the output changes before closing?",
      }),
    ).toBeVisible();
    await shot("149-test-data-guard", { tabs: 0 });
  },
  async "test-data-input"({ page, shot }) {
    const details = await openTestDataFixture(page);
    await setTestInput(page, details, {
      "Customer ID": "c-1042",
      Amount: "1500",
    });
    await details.open("lookup");
    if (page.viewportSize()!.width < 768)
      await details.dialog
        .getByRole("tablist", { name: "Step details panes" })
        .getByRole("tab", { name: "Input" })
        .click();
    const input = details.dialog.locator("weave-input-pane");
    await expect(input.locator(".pane-source-tag")).toHaveText("Test input");
    await expect(input.locator(".data-sample").first()).toBeVisible();
    await shot("150-test-data-input", { tabs: 0 });
  },
  async "test-data-canvas-badges"({ page, shot }) {
    const details = await openTestDataFixture(page);
    await pinSample(details, "lookup");
    await pinSample(details, "notify");
    await changeScoreMapping(page);
    await fitCanvas(page);
    await expect(tileBadge(page, "notify")).toHaveAttribute(
      "data-badge",
      "pinned-stale",
    );
    await shot("151-test-data-canvas-badges", { tabs: 0 });
  },
  async "test-data-conflict"({ page, shot }) {
    const state = freshDraft();
    await openDraft(page, state, draftTestData({ customerId: "mine" }));
    state.refuse.push({
      status: 412,
      json: { status: 412, code: "WV-ETAG", message: "Changed" },
    });
    state.documents.set("test-data", {
      revision: 4,
      document: draftTestData({ customerId: "theirs" }),
    });
    await editDraft(page);
    await expect(
      page.getByRole("dialog", { name: "Someone else changed the test data" }),
    ).toBeVisible({ timeout: 15000 });
    await shot("152-test-data-conflict", { tabs: 0 });
  },
  async "execute-canvas"({ page, shot }) {
    await openExecuteWorkflow(page, EXECUTE_CHAIN);
    await executeWorkflowIn(page);
    await expect(
      page.locator('[data-step="third"] .tile-badge[data-badge="done"]'),
    ).toBeVisible();
    // The canvas keeps the steps that ran in sight by itself.
    await shot("153-execute-canvas", { tabs: 0 });
  },
  async "execute-run-log-paused"({ page, shot }) {
    const { details } = await openExecuteWorkflow(page, EXECUTE_CHAIN);
    await details.open("third");
    await shownExecute(details);
    await moreWays(details.dialog).click();
    await page
      .getByRole("menuitem", { name: /Execute previous steps/ })
      .click();
    await expect(page.locator(".run-log-status")).toHaveText(
      "Paused before third",
    );
    await details.close();
    await shot("154-execute-run-log-paused", { tabs: 0 });
  },
  async "execute-run-log-signal"({ page, shot }) {
    await openExecuteWorkflow(page, EXECUTE_ASKING);
    await executeWorkflowIn(page);
    await expect(page.locator(".run-log-status")).toHaveText(
      "Waiting for order-paid",
    );
    await shot("155-execute-run-log-signal", { tabs: 0 });
  },
  async "execute-output-table"({ page, shot }) {
    const { details } = await openExecuteWorkflow(page, EXECUTE_ROWS);
    await details.open("rows");
    await (await shownExecute(details)).click();
    const pane = await outputPane(details);
    await expect(
      pane.getByRole("table", { name: "Output data" }),
    ).toBeVisible();
    await shot("156-execute-output-table", { tabs: 0 });
  },
  async "execute-decision-paths"({ page, shot }) {
    const { details } = await openExecuteWorkflow(page, EXECUTE_ROUTED);
    await details.open("route");
    await (await shownExecute(details)).click();
    const pane = await outputPane(details);
    await expect(pane.locator(".pane-count")).toHaveText("Took path 1");
    await shot("157-execute-decision-paths", { tabs: 0 });
  },
  async "execute-fix-first"({ page, shot }) {
    const { details } = await openExecuteFixture(page);
    await validateWith(page, [
      {
        code: "WV-SCHEMA-REQUIRED",
        severity: "error",
        stage: "schema",
        path: "/spec/steps/0/with",
        message: "Customer ID is required.",
      },
    ]);
    await details.open("score");
    await (await shownExecute(details)).click();
    await expect(
      page.locator('.execute-dialog[role="alertdialog"]'),
    ).toContainText("Fix 1 issue first");
    await shot("158-execute-fix-first", { tabs: 0 });
  },
  async "execute-unpin"({ page, shot }) {
    const { details } = await openExecuteFixture(page);
    await pinAndClose(details, "lookup");
    await details.open("lookup");
    await (await shownExecute(details)).click();
    await expect(
      page.locator('.execute-dialog[role="alertdialog"]'),
    ).toContainText("Unpin and execute?");
    await shot("159-execute-unpin", { tabs: 0 });
  },
  async "execute-input-empty"({ page, shot }) {
    const { details } = await openExecuteFixture(page);
    await details.open("score");
    const tabs = details.dialog
      .getByRole("tablist", { name: /^(Step details panes|Data)$/ })
      .getByRole("tab", { name: "Input" });
    if (await tabs.count()) await tabs.first().click();
    const input = details.dialog.locator("weave-input-pane");
    await input.getByLabel("Input source").selectOption({ index: 1 });
    await expect(input).toContainText("No input data yet");
    await shot("160-execute-input-empty", { tabs: 0 });
  },
  async "decision-table-form"({ page, shot }) {
    const details = await openStepFixture(
      page,
      decisionFormWorkflow,
      async (p) => {
        const result = await connected(p);
        await withLanguageFeatures(p);
        return result;
      },
    );
    await routeTables(page, [paymentPolicy("1.2.0")]);
    await details.open("score");
    await expect(
      details.field("table").getByRole("button", { name: "Edit table" }),
    ).not.toHaveAttribute("aria-disabled");
    await expect(details.field("input.amount")).toBeVisible();
    await shot("161-decision-table-form", { tabs: 0, end: ".sd-panes" });
  },
  async "decision-grid"({ page, shot }) {
    // A published table with a fourth rule; rule 3, a formula, matches and
    // Output shows the result as JSON.
    const details = await openStepFixture(page, ordersWorkflow, async (p) => {
      const result = await connected(p);
      await withLanguageFeatures(p);
      return result;
    });
    await localAuthoring(page);
    await routeTables(page, [withSilverRule(paymentPolicy("1.2.0"))]);
    await details.open("score");
    const grid = new DecisionGridPage(page);
    await grid.open();
    await expect(grid.cell(4, 0)).toBeVisible();
    const panes = new TablePanes(page);
    await panes.show("Input");
    await panes.type({ amount: "6000", tier: "silver" });
    await panes.show("Output");
    await panes.output.getByRole("radio", { name: "JSON" }).click();
    await expect(panes.checked).toBeVisible();
    await panes.show("Parameters");
    await grid.cell(3, 2).click();
    await shot("162-decision-grid", { tabs: 0, end: ".sd-panes" });
  },
  async "decision-grid-cell-edit"({ page, shot }) {
    const { grid } = await openPaymentGrid(page);
    await grid.cell(1, 1).click();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("<= 900");
    await expect(grid.root.locator(".dg-cell-input")).toBeFocused();
    await shot("163-decision-grid-cell-edit", { tabs: 0, end: ".sd-panes" });
  },
  async "decision-grid-try-input"({ page, shot }) {
    // A draft, the step's test data in Input, rule 1 matched in Output, and
    // the cursor on rule 2's amount.
    const { grid, panes } = await openTriedDraft(page, {
      Amount: "2000",
      "Tier (optional)": "gold",
    });
    await expect(panes.cards.first()).toContainText("Rule 1 · big-gold");
    await panes.show("Parameters");
    await grid.cell(1, 1).click();
    await shot("164-decision-grid-try-input", { tabs: 0, end: ".sd-panes" });
  },
  async "decision-grid-publish"({ page, shot }) {
    await tablePlatform(page);
    const details = await openStepFixture(page, ordersWorkflow, async () => {
      // Connected by the platform above.
    });
    await details.open("score");
    const grid = new DecisionGridPage(page);
    await grid.open();
    await grid.edit(1, 1, "<= 900");
    const publish = grid.root.getByRole("button", { name: "Publish table" });
    await expect(publish).toBeVisible();
    // On a phone the sheet has scrolled to the cell: show the command.
    await publish.scrollIntoViewIfNeeded();
    await shot("165-decision-grid-publish", { tabs: 0, end: ".sd-panes" });
    await grid.back();
    await details.close();
    await command(page, "Publish…");
    await expect(
      page
        .getByText(
          "Publish payment-policy@1.2.1 before publishing this workflow.",
        )
        .first(),
    ).toBeVisible();
    await shot("166-decision-publish-blocked", { tabs: 0 });
  },
  async "decision-grid-problems"({ page, shot }) {
    const { grid } = await openTriedDraft(page, {
      Amount: "2000",
      "Tier (optional)": "gold",
    });
    await new TablePanes(page).show("Parameters");
    await grid.edit(0, 1, ">> 1000");
    await grid.edit(1, 0, "big-gold");
    await expect(grid.root.locator(".dg-problems")).toContainText(
      ">> isn't a test",
    );
    await shot("167-decision-grid-problems", { tabs: 0, end: ".sd-panes" });
  },
  async "decision-grid-column-dialog"({ page, shot }) {
    const { grid } = await openPaymentGrid(page);
    await grid.root.getByRole("button", { name: "Add input column" }).click();
    const dialog = page.getByRole("dialog", { name: "Add input column" });
    await dialog.getByLabel("Name").fill("region");
    await dialog.getByRole("radio", { name: "Text", exact: true }).check();
    await expect(
      dialog.getByRole("button", { name: "Add column" }),
    ).toBeEnabled();
    await shot("168-decision-grid-column-dialog", { tabs: 2 });
  },
  async "decision-grid-exactly-one"({ page, shot }) {
    const { grid, panes } = await openTriedDraft(page, {
      Amount: "6000",
      "Tier (optional)": "gold",
    });
    await panes.show("Parameters");
    await grid.policy("Exactly one");
    await panes.show("Output");
    await expect(panes.output.locator(".dg-callout")).toContainText(
      "Two rules matched but the policy allows exactly one (rules 1 and 3).",
    );
    await expect(panes.checked).toBeVisible();
    await panes.show("Parameters");
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await shot("169-decision-grid-exactly-one", { tabs: 0, end: ".sd-panes" });
  },
  async "decision-grid-input-edited"({ page, shot, size }) {
    only(size, "1440x900");
    const { panes } = await openTriedDraft(page, {
      Amount: "2000",
      "Tier (optional)": "gold",
    });
    await panes.show("Input");
    await panes.type({ amount: "2500" });
    await expect(panes.input.locator(".pill")).toHaveText("Edited");
    await expect(
      panes.input.getByRole("button", { name: "Use the step's test data" }),
    ).toBeVisible();
    await expect(panes.checked).toBeVisible();
    await shot("172-decision-grid-input-edited", { tabs: 0 });
  },
  async "decision-grid-otherwise"({ page, shot, size }) {
    only(size, "1440x900");
    const { grid, panes } = await openTriedDraft(page, {
      Amount: "3000",
      "Tier (optional)": "silver",
    });
    await expect(panes.cards.first()).toContainText("Otherwise");
    await expect(panes.count).toHaveText("No rule matched");
    await expect(grid.root.locator(".dg-otherwise .dg-mark")).toHaveAttribute(
      "data-mark",
      "match",
    );
    await shot("173-decision-grid-otherwise", { tabs: 0 });
  },
  async "decision-grid-no-otherwise"({ page, shot, size }) {
    only(size, "1440x900");
    const { grid, panes } = await openTableDraft(
      page,
      withoutOtherwise("1.2.1"),
    );
    await panes.type({ amount: "3000", tier: "silver" });
    await expect(panes.output.locator(".dg-callout")).toContainText(
      "No rule matched and there's no Otherwise result.",
    );
    await expect(grid.cell(3, 3)).toHaveText("No result");
    await expect(panes.checked).toBeVisible();
    await shot("174-decision-grid-no-otherwise", { tabs: 0 });
  },
  async "decision-grid-input-unfit"({ page, shot, size }) {
    only(size, "1440x900");
    const { grid, panes } = await openTableDraft(page);
    await panes.type({ tier: "gold" });
    await expect(panes.output.locator(".dg-callout")).toContainText(
      "The input doesn't fit the table's input fields.",
    );
    await expect(panes.input.locator("p.error")).toHaveText([
      "Enter a number.",
    ]);
    await expect(panes.checked).toBeVisible();
    await expect(grid.root.locator(".dg-mark")).toHaveCount(0);
    await shot("175-decision-grid-input-unfit", { tabs: 0 });
  },
  async "decision-grid-checking"({ page, shot, size }) {
    only(size, "1440x900");
    const { panes } = await openTableDraft(page);
    // Weave's check is held while the shot is taken.
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    await page.route("**/studio/local/decision/evaluate", async (route) => {
      await held;
      await route.fallback();
    });
    await panes.type({ amount: "2000", tier: "gold" });
    await expect(
      panes.output.locator(".pill", { hasText: "Checking with Weave…" }),
    ).toBeVisible();
    await expect(panes.count).toHaveText("Rule 1 matched");
    await shot("176-decision-grid-checking", { tabs: 0 });
    release();
  },
  async "decision-grid-publishing"({ page, shot, size }) {
    only(size, "1440x900");
    await tablePlatform(page);
    // The platform holds the table's publish while the first shot is taken.
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    await page.route("**/decision-tables", async (route) => {
      if (route.request().method() === "POST") await held;
      await route.fallback();
    });
    const details = await openStepFixture(page, ordersWorkflow, async () => {
      // Connected by the platform above.
    });
    await details.open("score");
    const grid = new DecisionGridPage(page);
    await grid.open();
    await grid.edit(1, 1, "<= 900");
    await grid.root.getByRole("button", { name: "Publish table" }).click();
    await expect(
      grid.root.getByRole("button", { name: "Publishing…" }),
    ).toBeVisible();
    await shot("177-decision-grid-publishing", { tabs: 0 });
    release();
    await expect(
      page.getByText("Published payment-policy 1.2.1", { exact: true }).first(),
    ).toBeVisible();
    await expect(grid.root.locator(".dg-bar .pill")).toHaveText("Published");
    await shot("178-decision-grid-published", { tabs: 0 });
  },
  async "decision-grid-full"({ page, shot, size }) {
    only(size, "1440x900", "768x1024");
    const { grid } = await openTableDraft(page, twelveRules("1.2.1"));
    const scroller = grid.root.locator(".dg-scroll");
    await scroller.evaluate((e) => {
      e.scrollTop = e.scrollHeight;
      e.scrollLeft = e.scrollWidth;
    });
    await shot("180-decision-grid-full", { tabs: 0 });
  },
  async "decision-grid-input-tab"({ page, shot, size }) {
    only(size, "768x1024");
    const { panes } = await openTriedDraft(page, {
      Amount: "2000",
      "Tier (optional)": "gold",
    });
    await panes.show("Input");
    await expect(panes.field("amount")).toHaveValue("2000");
    await shot("182-decision-grid-input-tab", { tabs: 0 });
  },
  async "decision-grid-many-problems"({ page, shot, size }) {
    only(size, "1440x900", "768x1024");
    const { grid } = await openTableDraft(page, twelveRules("1.2.1"));
    for (const row of [0, 1, 2, 3]) await grid.edit(row, 2, ">> x");
    await expect(grid.problems().locator("li")).toHaveCount(4);
    await shot("183-decision-grid-many-problems", { tabs: 0 });
  },
  async "action-change-in-new-version"({ page, shot }) {
    const details = await openStepFixture(page, stepFixture, async (p) => {
      const result = await connected(p, {
        capabilities: [...allCapabilities, "compile"],
      });
      await withLanguageFeatures(p);
      return result;
    });
    await details.open("lookup");
    await details.tab("Settings").click();
    const retry = details.field("retry");
    await expect(retry).toContainText("Set by sql.lookup@1.0.0.");
    const panel = { tabs: 0, end: ".sd-tabpanel:not([hidden])" };
    await shot("170-action-settings-published", panel);
    await retry
      .getByRole("button", { name: "Change in a new version" })
      .click();
    await expect(retry).toContainText(
      "Saved in sql.lookup 1.0.1 on this computer. Publish it before publishing this workflow.",
    );
    await expect(
      details
        .field("retry.maxAttempts")
        .getByRole("textbox", { name: "Max tries" }),
    ).toBeEditable();
    await shot("171-action-change-in-new-version", panel);
  },
  async "step-details-decision"({ page, shot }) {
    const details = await openStepFixture(page);
    await details.open("route-by-value");
    await expect(details.field("cases")).toBeVisible();
    await shot("92-step-details-decision", {
      end: ".sd-tabpanel:not([hidden])",
      tabs: 3,
    });
  },
  async "step-details-settings"({ page, shot }) {
    const details = await openStepFixture(page);
    await details.open("lookup");
    await details.tab("Settings").click();
    await details
      .field("notes")
      .getByRole("textbox", { name: "Notes" })
      .fill(
        "Uses the ledger replica.\nAsk the finance team before changing it.",
      );
    await details
      .field("notes")
      .getByRole("switch", { name: "Show on canvas" })
      .click();
    await shot("93-step-details-settings", {
      end: ".sd-tabpanel:not([hidden])",
      tabs: 3,
    });
  },
  async "step-details-mapping"({ page, shot, size }) {
    const details = await openStepFixture(page);
    await details.open("check-customer");
    if (size.width < 768)
      await details.dialog
        .getByRole("tablist", { name: "Step details panes" })
        .getByRole("tab", { name: "Input" })
        .click();
    await details.dialog
      .locator(".sd-input")
      .getByRole("listitem", { name: /^email, / })
      .focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("menu", { name: "Map email to" }),
    ).toBeVisible();
    await shot("94-step-details-map-to", { tabs: 0 });
  },
  async "step-details-issues"({ page, shot }) {
    const details = await openStepFixture(page);
    await addCommonStep(page, "Call an API");
    // Execute step's shortcut asks to fix the issues first, and every
    // message shows once focus leaves Connection.
    await expect(
      details.dialog.getByRole("combobox", { name: "Connection" }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("ControlOrMeta+Enter");
    const gate = page.locator('.execute-dialog[role="alertdialog"]');
    await expect(gate).toContainText("Fix 2 issues first");
    await gate.getByRole("button", { name: "Close", exact: true }).click();
    await expect(gate).toBeHidden();
    await details.dialog.getByRole("button", { name: /^\d+ issues?$/ }).click();
    await expect(page.getByRole("menu", { name: /issues?$/ })).toBeVisible();
    await shot("95-step-details-issues", { tabs: 0 });
  },
  async "step-details-trigger"({ page, shot, size }) {
    const details = await openStepFixture(page);
    await details.trigger().dblclick();
    if (size.width < 768)
      await details.dialog
        .getByRole("tablist", { name: "Step details panes" })
        .getByRole("tab", { name: "Test event" })
        .click();
    await details.dialog
      .getByRole("button", { name: "Generate sample" })
      .click();
    await shot("96-step-details-trigger", {
      end: ".sd-input .sd-pane-body",
      tabs: 3,
    });
  },
  async "step-details-narrow"({ page, shot }) {
    const long = "route-every-incoming-order-by-amount-and-customer-tier-check";
    const paths = Array.from(
      { length: 7 },
      (
        _,
        i,
      ) => `        - when: {op: {name: gt, args: [{ref: /input/amount}, {literal: ${i}}]}}
          steps: [{id: path-${i + 1}, kind: wait, durationSeconds: 60}]
          output: {literal: {}}`,
    ).join("\n");
    const details = await openStepFixture(
      page,
      yamlFile(
        "many-paths.yaml",
        `apiVersion: weave/v1alpha1
kind: Workflow
metadata: {name: many-paths, version: 1.0.0}
spec:
  inputSchema: {type: object, properties: {amount: {type: number}}}
  outputSchema: {type: object}
  steps:
    - {id: start-here, kind: wait, durationSeconds: 60}
    - id: ${long}
      kind: switch
      cases:
${paths}
      default: {steps: [], output: {literal: {}}}
  output: {literal: {}}
`,
      ),
    );
    await details.open(long);
    await shot("97-step-details-narrow", { tabs: 2 });
  },
  async "step-details-workflow-settings"({ page, shot }) {
    await openStepFixture(page);
    await settingsGear(page).click();
    await expect(
      page.getByRole("dialog", { name: "Workflow settings" }),
    ).toBeVisible();
    await shot("98-workflow-settings", { end: ".modal-panel", tabs: 3 });
  },
  // The AI task's Model field on one row: the model, where its data goes and
  // Calls tools, with the sharing note under it; its list; and a model whose
  // name leaves its connection no room beside it.
  async "ai-task-model"({ page, shot }) {
    const details = await openStepFixture(
      page,
      yamlFile("support-inbox.yaml", aiTasks),
      aiModelsPlatform,
    );
    await details.open("summarize");
    await showParameters(page, details.dialog);
    const model = details.field("model");
    await expect(model.locator(".choice-value-detail")).toHaveText(
      "on ollama-local · Ollama",
    );
    await expect(model.locator(".param-model-notice")).toHaveText(
      "Shared with 1 other AI step. A new model changes theirs too.",
    );
    await shot("110-ai-task-model", { tabs: 2 });
    await model.getByRole("combobox", { name: "Model" }).click();
    const list = page.getByRole("listbox", { name: "Model options" });
    await expect(list.getByRole("option")).toHaveCount(3);
    await shot("111-ai-task-model-list", { tabs: 0 });
    await page.keyboard.press("Escape");
    await details.close();
    await details.open("draft-reply");
    await showParameters(page, details.dialog);
    await expect(
      details.field("model").locator(".choice-value-detail"),
    ).toHaveText("on lab-server-eu-west-1-inference-pool · OpenAI compatible");
    await shot("112-ai-task-model-long-name", { tabs: 0 });
  },
  // A new AI task's Model field with no AI connection to choose from.
  async "ai-task-model-none"({ page, shot }) {
    const details = await openStepFixture(
      page,
      yamlFile("support-inbox.yaml", aiTaskNew),
      (p) => aiModelsPlatform(p, []),
    );
    await details.open("summarize");
    await showParameters(page, details.dialog);
    await expect(
      details.field("model").locator(".param-model-notice"),
    ).toHaveText("No AI connection yet. Set up AI to add one.");
    await shot("113-ai-task-model-none", { tabs: 2 });
  },
  // Offline, the field and Set up AI are off and the note says why.
  async "ai-task-model-offline"({ page, shot }) {
    const details = await openStepFixture(
      page,
      yamlFile("support-inbox.yaml", aiTaskNew),
    );
    await details.open("summarize");
    await showParameters(page, details.dialog);
    await expect(
      details.field("model").locator(".param-model-notice"),
    ).toHaveText("Connect to a platform to choose a model.");
    await shot("114-ai-task-model-offline", { tabs: 0 });
  },
  async "step-details-owned-publish"({ page, shot }) {
    test.skip(!hasPython, "Needs the repository's Python environment.");
    await withOwnedSteps(page);
    await command(page, "Publish…");
    const dialog = publishDialog(page);
    await expect(dialog.locator(".owned-state")).toHaveText(["Ready", "Ready"]);
    await shot("99-owned-publish", { end: ".modal-panel", tabs: 3 });
  },
  async "source-unapplied"({ page, shot }) {
    await openStepFixture(page);
    await showView(page, "Source");
    const source = page.getByRole("textbox", { name: "Workflow source" });
    await source.fill(
      (await source.inputValue()).replace("version: 1.0.0", "version: 1.0.1"),
    );
    await showView(page, "Designer");
    await expect(
      page.getByRole("dialog", { name: "Apply the changes typed in Source?" }),
    ).toBeVisible();
    await shot("100-source-unapplied", { tabs: 3 });
  },
  async "toast-layout"({ page, shot }) {
    const details = await openStepFixture(page);
    await addCommonStep(page, "Call an API");
    const method = details
      .field("method")
      .getByRole("combobox", { name: "Method" });
    await method.click();
    await page.getByRole("option", { name: /^POST/ }).click();
    const row = details
      .field("body")
      .getByRole("textbox", { name: "Name of row 1" });
    await row.fill("note");
    await row.press("Tab");
    await method.click();
    await page.getByRole("option", { name: /^GET/ }).click();
    await expect(page.locator(".toast-region .toast")).toContainText(
      "Removed Body. Only for POST, PUT and PATCH.",
    );
    await shot("101-toast", { tabs: 2 });
  },
  async "step-details-from-canvas"({ page, shot }) {
    const details = await openStepFixture(page);
    const canvas = new CanvasPage(page);
    await canvas.ready();
    await canvas.closeInspector();
    // One click selects the step; its second click opens step details.
    await canvas.tileBody("lookup").click();
    await expect(canvas.tileBody("lookup")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(details.dialog).toHaveCount(0);
    await shot("102-canvas-step-selected", { tabs: 0 });
    await canvas.tileBody("lookup").dblclick();
    await expect(details.dialogFor("lookup")).toBeVisible();
    await shot("103-canvas-step-details", { tabs: 2 });
  },
  // Add a step on an empty workflow: the triggers first, the search focused.
  async "add-step-triggers"({ page, shot }) {
    await useNewEditor(page);
    const canvas = await openStoredWorkflow(page, {
      id: "tour-empty",
      source: tourEmpty,
    });
    await canvas.insertTarget("Add first step").click();
    const panel = new AddStepPanel(page);
    await expect(panel.title).toHaveText("What triggers this workflow?");
    await expect(panel.search).toBeFocused();
    await shot("130-add-step-triggers", { tabs: 0 });
  },
  async "add-step-next"({ page, shot }) {
    const panel = await tourPanel(page, "tour-next");
    await expect(panel.option("Add another trigger")).toBeVisible();
    await shot("131-add-step-next", { tabs: 0 });
  },
  async "add-step-search"({ page, shot }) {
    const panel = await tourPanel(page, "tour-search");
    await panel.search.fill("mail");
    await expect(panel.option("Send email")).toBeVisible();
    await shot("132-add-step-search", { tabs: 0 });
    await panel.search.fill("zzzz");
    await expect(panel.list).toContainText("Make a custom API call");
    await shot("133-add-step-no-match", { tabs: 0 });
  },
  async "add-step-app"({ page, shot }) {
    const panel = await tourPanel(page, "tour-app");
    await panel.option("Action in an app").click();
    await panel.option("Email").click();
    await expect
      .poll(() => panel.headings())
      .toEqual(["Actions (2)", "Triggers (1)"]);
    await shot("134-add-step-app", { tabs: 0 });
  },
  async "canvas-notes"({ page, shot }) {
    await useNewEditor(page);
    const canvas = await openStoredWorkflow(page, {
      id: "tour-notes",
      source: tourSteps,
      canvas: tourNotes,
    });
    await expect(canvas.root.locator(".sticky-note")).toHaveCount(6);
    await shot("135-canvas-notes", { tabs: 0 });
    await canvas.root
      .getByRole("group", { name: "Note: Reviewed with ops" })
      .dblclick();
    await expect(
      canvas.root.getByRole("textbox", { name: "Note text" }),
    ).toBeFocused();
    await shot("136-canvas-note-editing", { tabs: 0 });
  },
  async "canvas-triggers-copy"({ page, size, shot }) {
    await useNewEditor(page);
    const canvas = await openStoredWorkflow(page, {
      id: "tour-triggers",
      source: tourSteps,
      canvas: {
        schemaVersion: 2,
        kind: "weave.studio/canvas",
        triggers: [
          { id: "trigger-0000000a", kind: "webhook" },
          { id: "trigger-0000000b", kind: "schedule" },
        ],
      },
    });
    await canvas.tileBody("check").click();
    await canvas.tileBody("record").click({ modifiers: ["Shift"] });
    // Below 480 px, Copy and Duplicate are under the toolbar's More.
    await expect(
      canvas.root
        .getByRole("toolbar", { name: "Selected steps" })
        .getByRole("button", {
          name:
            size.width < 480 ? "More commands for the selected steps" : "Copy",
          exact: true,
        }),
    ).toBeVisible();
    await expect(canvas.root.locator("[data-trigger]")).toHaveCount(2);
    await shot("137-canvas-triggers-copy", { tabs: 0 });
  },
  async pairing({ page, shot }) {
    await page.route("**/studio/session", (r) =>
      r.fulfill({
        json: { paired: false, version: "1", mode: "offline", profile: null },
      }),
    );
    await page.goto("/");
    await expect(page.locator(".pair-card")).toBeVisible();
    await shot("00-pairing");
  },
  async "brand-header"({ page, size, problems, shot }) {
    await hosted(page, {});
    await expect(page.locator("weave-home-dashboard")).toBeVisible();
    const where = `${size.tag} brand-header`;
    const home = page.getByRole("link", { name: "Firefly Weave Studio home" });
    const lockup = home.locator("img.brand-lockup");
    const mark = home.locator("img.brand-mark");
    if (size.width > 1280) {
      // The expanded sidebar: the lockup at 192 x 35, inside the sidebar, its
      // woven w's crossing open at this size's pixel density.
      await expect(lockup).toBeVisible();
      await expect(mark).toBeHidden();
      await lockup.evaluate((e: HTMLImageElement) => e.decode());
      const box = (await lockup.boundingBox())!;
      const sidebar = (await page.locator(".sidebar").boundingBox())!;
      if (Math.round(box.width) !== 192 || Math.round(box.height) !== 35)
        problems.push(
          `${where}: the lockup is ${box.width} x ${box.height}, not 192 x 35`,
        );
      if (box.x < sidebar.x || box.x + box.width > sidebar.x + sidebar.width)
        problems.push(`${where}: the sidebar cuts the lockup`);
      const crossing = await crossingOf(lockup);
      const limit = (size.scale ?? 1) > 1 ? 0.05 : 0.4;
      if (
        crossing.missing.length ||
        crossing.measured < 4 ||
        crossing.depth > limit
      )
        problems.push(
          `${where}: the woven w's crossing is not open ${JSON.stringify(crossing)}`,
        );
    } else {
      // The narrow sidebar shows the Firefly mark, whole, inside the window.
      await expect(lockup).toBeHidden();
      await expect(mark).toBeVisible();
      const box = (await mark.boundingBox())!;
      if (box.x < 0 || box.y < 0 || box.x + box.width > size.width)
        problems.push(`${where}: the window cuts the Firefly mark`);
    }
    await shot("00-brand-header", { tabs: 0 });
  },

  async "home-local"({ page, shot }) {
    await hosted(page, {});
    await expect(page.locator("weave-home-dashboard")).toBeVisible();
    await expect(page.locator("weave-template-gallery")).toBeVisible();
    await shot("01-home-local", { end: ".home-view" });
    await open(page, "Workflows");
    await page.getByRole("button", { name: "More ways to start" }).click();
    await expect(
      page.getByRole("menu", { name: "More ways to start" }),
    ).toBeVisible();
    await shot("01-workflows-new-menu", { tabs: 0 });
  },

  async "workflows-local"({ page, shot }) {
    // A scene of the classic designer, which the new editor replaces.
    await withClassicDesigner(page);
    await hosted(page, {});
    await newWorkflow(page);
    await addStep(page, "transform");
    await addStep(page, "humanTask");
    await closeInspector(page);
    await open(page, "Workflows");
    await page
      .getByRole("dialog", { name: "Leave untitled-workflow?" })
      .getByRole("button", { name: "Leave", exact: true })
      .click();
    await expect(page.locator(".resource-row")).toHaveCount(1);
    await shot("03-workflows-local");
    await open(page, "Home");
    await expect(
      page.getByRole("button", { name: /^Continue editing/ }),
    ).toBeVisible();
    await shot("03-home-continue", { end: ".home-view" });
  },

  async "home-connected"({ page, shot }) {
    await hosted(
      page,
      {
        platforms: [acmePlatform(), globexPlatform()],
        active: "Acme",
      },
      async () => {
        await runRoutes(page);
        await page.route("**/environments/*/human-tasks?*", (r) => {
          const status = new URL(r.request().url()).searchParams.get("status");
          const items = tasks.filter((t) => !status || t.status === status);
          return r.fulfill({ json: { items, next_cursor: null } });
        });
      },
    );
    await expect(page.locator("weave-home-dashboard")).toBeVisible();
    await expect(page.locator(".needs-you")).toContainText("Review expense");
    await shot("02-home-connected", { end: ".home-view" });
    await page.locator(".platform-indicator").click();
    await expect(page.locator("#platform-menu")).toBeVisible();
    await shot("02-platform-menu", { tabs: 0 });
  },

  async wizard({ page, shot }) {
    const host = await hosted(page, {
      firstRun: true,
      discover: {
        "weave.acme.example": { json: acmeDiscovery },
        "down.example": {
          status: 502,
          json: { status: 502, code: "WV-CONNECT-UNREACHABLE", message: "x" },
        },
      },
    });
    const heading = wizardHeading(page);
    await expect(heading).toHaveText("How do you want to work?");
    await shot("10-wizard-choice");
    await page.getByRole("button", { name: "Connect to a platform" }).click();
    await expect(heading).toHaveText("Connect to a platform");
    await shot("11-wizard-server");
    await page.getByLabel("Server address").fill("down.example");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.locator("#wizard-server-problem")).toBeVisible();
    await shot("12-wizard-server-error");
    await page.getByLabel("Server address").fill("weave.acme.example");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(heading).toHaveText("Review and trust");
    await page.getByText("Advanced", { exact: true }).click();
    await shot("13-wizard-review", { end: ".wizard-body, .wizard-card" });
    await page.getByLabel("I trust this server and identity provider").check();
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(heading).toHaveText("Sign in to Acme Weave");
    await shot("14-wizard-sign-in");
    await page
      .getByRole("button", { name: "Sign in with your browser" })
      .click();
    await expect(
      page.getByRole("textbox", { name: "Sign-in address" }),
    ).toBeVisible({ timeout: 15_000 });
    await shot("15-wizard-sign-in-waiting", { tabs: 0 });
    await page.getByRole("button", { name: "Cancel sign-in" }).click();
    await expect(page.locator("#wizard-sign-in-problem")).toContainText(
      "Sign-in canceled.",
    );
    await shot("16-wizard-sign-in-cancelled");
    await page.getByRole("button", { name: "Back" }).click();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Use a code instead" }).click();
    await expect(
      page.getByRole("status", { name: "Sign-in code" }),
    ).toBeVisible({ timeout: 15_000 });
    await shot("17-wizard-sign-in-code", { tabs: 0 });
    host.finish("authenticated");
    await expect(heading).toHaveText("Choose a workspace", { timeout: 15_000 });
    await page
      .getByRole("radio", { name: "Acme / Billing / Production" })
      .check();
    await shot("18-wizard-workspace");
  },

  async "wizard-no-access"({ page, shot }) {
    await hosted(page, {
      platforms: [acmePlatform({ workspace: null, workspaces: [] })],
      active: "Acme",
    });
    await page.locator(".platform-indicator").click();
    await page.getByRole("button", { name: "Switch workspace" }).click();
    await expect(
      page.getByRole("heading", {
        name: "Your account doesn't have access to a workspace yet",
      }),
    ).toBeVisible();
    await shot("19-wizard-no-access");
  },

  async "wizard-not-linked"({ page, shot }) {
    await hosted(page, {
      platforms: [acmePlatform()],
      active: "Acme",
      test: () => ({
        status: 401,
        json: {
          status: 401,
          code: "WV-AUTH-NOT-LINKED",
          message:
            "You signed in, but this platform does not know your account yet.",
          account: {
            provider_id: "acme",
            issuer: acmeOption.issuer,
            subject: "00u9-new",
            display_name: "new.person@acme.example",
          },
        },
      }),
    });
    const banner = page.locator(".platform-banner");
    await expect(banner).toContainText("doesn't recognize your account yet");
    await shot("20-home-not-linked");
    await banner.getByRole("button", { name: "See details" }).click();
    await expect(
      page.getByRole("heading", {
        name: "You signed in, but this platform doesn't recognize your account yet",
      }),
    ).toBeVisible();
    await shot("21-wizard-not-linked");
  },

  async "settings-local"({ page, shot }) {
    await hosted(page, {});
    await open(page, "Settings");
    await expect(
      page.getByRole("button", { name: "Connect to a platform" }),
    ).toBeVisible();
    await shot("30-settings-local", { end: ".page-content" });
  },

  async "settings-platforms"({ page, shot }) {
    await hosted(page, {
      platforms: [
        acmePlatform(),
        globexPlatform({ signedIn: false }),
        acmePlatform({
          name: "Acme staging with a long saved platform name",
          server: "https://weave-staging.eu-west.internal.acme.example",
          workspace: null,
        }),
      ],
      active: "Acme",
    });
    await open(page, "Settings");
    await expect(
      page.getByRole("heading", { name: "Platforms" }),
    ).toBeVisible();
    await shot("31-settings-platforms", { end: ".page-content" });
  },

  async "settings-people"({ page, shot }) {
    const tenant = acmePlatform().workspace!.tenant_id;
    // An administrator: platform directory and tenant role bindings.
    const administrator = (host: PlatformHost) => ({
      ...host.identity(),
      grants: [
        {
          role: "platform_admin",
          scope: null,
          resources: [],
          capabilities: ["grant.admin"],
        },
        {
          role: "tenant_admin",
          scope: { tenant_id: tenant },
          resources: [],
          capabilities: ["grant.manage", ...allCapabilities],
        },
      ],
    });
    await hosted(
      page,
      {
        platforms: [acmePlatform()],
        active: "Acme",
        test: (host) => ({
          json: {
            session: host.session(),
            identity: administrator(host),
            workspaces: host.current?.workspaces ?? [],
            truncated: false,
            workspace_revoked: false,
          },
        }),
      },
      async (host) => {
        await page.route("**/studio/api/api/v1/identity", (r) =>
          r.fulfill({ json: administrator(host) }),
        );
        await page.route("**/studio/api/api/v1/admin/principals?*", (r) =>
          r.fulfill({
            json: {
              items: [
                {
                  id: "00000000-0000-4000-8000-000000000005",
                  kind: "human",
                  active: true,
                },
                {
                  id: "00000000-0000-4000-8000-000000000006",
                  kind: "application",
                  active: false,
                },
              ],
              next_cursor: null,
            },
          }),
        );
        await page.route("**/members?*", (r) =>
          r.fulfill({
            json: {
              items: [
                {
                  id: "00000000-0000-4000-8000-000000000007",
                  principal_id: "00000000-0000-4000-8000-000000000005",
                  kind: "human",
                  active: true,
                  role: "developer",
                  scope: { tenant_id: tenant },
                  resources: [],
                },
              ],
              next_cursor: null,
            },
          }),
        );
      },
    );
    await open(page, "Settings");
    await page.getByRole("tab", { name: "People and access" }).click();
    const section = page.locator(".settings-card.administration");
    await expect(section).toBeVisible();
    await section.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(section).toContainText("Account 00000000");
    // A state reads as a status pill, not as a monospace tag.
    await expect(
      section.locator(".pill", { hasText: "Deactivated" }),
    ).toBeVisible();
    await shot("32-settings-people", { end: ".page-content" });
    await section
      .getByRole("button", { name: /^Actions for Account/ })
      .first()
      .click();
    await page.getByRole("menuitem", { name: "Assign role" }).click();
    await expect(
      page.getByRole("heading", { name: /^Assign a role to Account/ }),
    ).toBeVisible();
    await shot("33-settings-assign-role", { end: ".page-content" });
  },

  async "settings-ai"({ page, shot }) {
    await connected(page, { capabilities: AI_CAPABILITIES });
    await mockAiPlatform(page, {
      connections: [ollamaConnection, openaiConnection],
    });
    await openAiModels(page);
    await expect(page.locator(".readiness-row")).toHaveCount(8);
    await expect(page.locator("weave-ai-card")).toContainText(
      "Save Weave AI settings",
    );
    await shot("35-settings-ai-ready", { end: ".page-content" });
  },

  async "settings-ai-read-only"({ page, shot }) {
    await connected(page, {
      capabilities: [
        "catalog.read",
        "status.read",
        "connection.bind",
        "lumi.use",
      ],
    });
    await mockAiPlatform(page, {
      connections: [ollamaConnection],
      readiness: readiness({
        key_available: { status: "unknown", detail: "requires_tenant_admin" },
        connection_authorized: {
          status: "unknown",
          detail: "requires_tenant_admin",
        },
        model_responds: { status: "unknown", detail: "requires_tenant_admin" },
      }),
    });
    await openAiModels(page);
    await expect(
      page.getByRole("button", { name: "View ollama-local" }),
    ).toBeVisible();
    await shot("35-settings-ai-read-only", { end: ".page-content" });
  },

  async "settings-ai-setup"({ page, shot }) {
    await connected(page, { capabilities: AI_CAPABILITIES });
    await mockAiPlatform(page, {
      connections: [openaiConnection],
      readiness: readiness({
        worker_installed: {
          status: "action",
          detail: "worker_missing",
          fix: {
            kind: "command",
            label: "Ask an operator to enable AI",
            command: "weave platform ai enable --ollama auto",
          },
        },
        actions_published: {
          status: "action",
          detail: "actions_missing",
          fix: {
            kind: "operation",
            label: "Publish",
            operation: "ai_setup.publish",
          },
        },
        worker_online: {
          status: "action",
          detail: "worker_offline",
          fix: {
            kind: "navigate",
            label: "Open workers",
            route: "operate/workers",
          },
        },
        key_available: { status: "done", detail: "key_grant_available" },
        connection_authorized: {
          status: "action",
          detail: "authorization_missing",
          fix: {
            kind: "operation",
            label: "Authorize",
            operation: "ai_setup.grant",
          },
        },
        model_responds: {
          status: "action",
          detail: "test_required",
          fix: {
            kind: "operation",
            label: "Test connection",
            operation: "ai_connections.test",
          },
        },
      }),
    });
    await openAiModels(page);
    await expect(
      page.getByRole("button", { name: "Publish", exact: true }),
    ).toBeVisible();
    await shot("36-settings-ai-setup", { end: ".page-content" });
  },

  async "ai-connection-sheet"({ page, shot }) {
    await connected(page, { capabilities: AI_CAPABILITIES });
    const platform = await mockAiPlatform(page);
    await openAiModels(page);
    await page.getByRole("button", { name: "Connect Ollama" }).click();
    const form = sheet(page);
    await expect(
      form.getByRole("button", { name: "Save connection" }),
    ).toBeEnabled();
    await shot("37-ai-connection-sheet", { end: ".modal-panel" });
    await form.getByRole("button", { name: "Save connection" }).click();
    await form.getByRole("button", { name: "Test connection" }).click();
    await expect(form.locator(".test-status")).toContainText("can call tools");
    await shot("37-ai-connection-tested", { end: ".modal-panel" });
    platform.testAnswer = {
      ok: false,
      code: "LLM_UNREACHABLE",
      latency_ms: 12,
      model: "qwen3:4b",
      tool_calling: "unknown",
    };
    await form.getByRole("button", { name: "Test connection" }).click();
    await expect(form.locator(".test-status")).toContainText(
      "could not reach the model endpoint",
    );
    await form.getByText("Show details").click();
    await shot("37-ai-connection-failed", { end: ".modal-panel" });
  },
  async "designer-lanes"({ page, shot }) {
    // A scene of the classic designer, which the new editor replaces.
    await withClassicDesigner(page);
    await offline(page);
    await page
      .getByLabel("Choose a workflow file")
      .setInputFiles(resolve("tests/fixtures/vendor-payment-approval.yaml"));
    await expect(page.locator(".editor-bar")).toBeVisible();
    const canvas = page.getByRole("button", { name: "Show canvas" });
    if (await canvas.isVisible()) await canvas.click();
    await expect(page.locator('[data-step="record-result"]')).toBeAttached();
    await closeInspector(page);
    await page.getByRole("button", { name: "Fit all", exact: true }).click();
    await expect(
      page.locator('.lane-header[data-owner="pay-and-notify/ledger"]'),
    ).toBeVisible();
    await expect(
      page.locator('.lane-header[data-owner="pay-and-notify/email"]'),
    ).toBeVisible();
    await expect(page.locator('[data-terminal="rejected"]')).toBeVisible();
    await expect(page.locator('.edge[data-from="rejected"]')).toHaveCount(0);
    await shot("38-designer-lanes");
  },

  async "inspector-fields"({ page, shot }) {
    // A scene of the classic designer, which the new editor replaces.
    await withClassicDesigner(page);
    await offline(page);
    await newWorkflow(page);
    const designer = new DesignerPage(page);
    await designer.append("transform");
    await designer.selectStep("transform-1");
    const fields = designer.inspector.locator('[data-field="value"]');
    const name = fields.getByRole("textbox", {
      name: "Field name",
      exact: true,
    });
    await name.fill("customer");
    await name.press("Tab");
    await fields
      .getByLabel("Property value", { exact: true })
      .fill("Northwind");
    await fields
      .getByRole("button", { name: "+ Add field", exact: true })
      .click();
    await expect(name.nth(1)).toBeFocused();
    await shot("39-inspector-fields", { end: ".inspector-body" });
  },

  async "inspector-paths-settings"({ page, shot }) {
    // A scene of the classic designer, which the new editor replaces.
    await withClassicDesigner(page);
    await offline(page);
    await page
      .getByLabel("Choose a workflow file")
      .setInputFiles(resolve("tests/fixtures/vendor-payment-approval.yaml"));
    await expect(page.locator(".editor-bar")).toBeVisible();
    const showCanvas = page.getByRole("button", {
      name: "Show canvas",
      exact: true,
    });
    if (await showCanvas.isVisible()) await showCanvas.click();
    await closeInspector(page);
    await page.getByRole("button", { name: "Fit all", exact: true }).click();
    const designer = new DesignerPage(page);
    await designer.selectStep("route");
    await expect(designer.inspector.locator(".decision-path")).toHaveCount(3);
    await shot("39-path-cards", { end: ".inspector-body" });
    await designer.inspector
      .getByRole("button", { name: "Workflow settings", exact: true })
      .click();
    await expect(
      designer.inspector.getByRole("heading", { name: "Inputs", exact: true }),
    ).toBeVisible();
    const rows = designer.inspector.locator(
      '[data-field="spec/inputSchema"] .sd-summary',
    );
    await expect(rows.first()).toBeVisible();
    await shot("39-workflow-settings", { end: ".inspector-body" });
  },

  async "condition-operators"({ page, shot }) {
    // A scene of the classic designer, which the new editor replaces.
    await withClassicDesigner(page);
    await offline(page);
    await newWorkflow(page);
    const designer = new DesignerPage(page);
    await designer.setSource(`apiVersion: weave/v1alpha1
kind: Workflow
metadata: {name: region-rules, version: 1.0.0}
spec:
  inputSchema:
    type: object
    properties:
      region: {type: string, title: Region, enum: [Europe, North America, Asia]}
  outputSchema: {type: object}
  steps:
    - id: route
      kind: switch
      cases:
        - when: {op: {name: in, args: [{ref: /input/region}, {literal: [Europe, North America]}]}}
          steps: []
          output: {literal: {}}
      default: {steps: [], output: {literal: {}}}
  output: {literal: {}}
`);
    await designer.selectStep("route");
    const field = designer.inspector.locator('[data-field="cases/0/when"]');
    await field.getByRole("button", { name: "Add item", exact: true }).click();
    await expect(
      field.getByLabel("Condition 1 item 3", { exact: true }),
    ).toBeFocused();
    await selectChoice(
      field.getByLabel("Condition 1 item 3", { exact: true }),
      '"Asia"',
    );
    await shot("39-condition-operators", { end: ".inspector-body" });
  },

  async "designer-canvas"({ page, shot }) {
    // A scene of the classic designer, which the new editor replaces.
    await withClassicDesigner(page);
    await offline(page);
    await newWorkflow(page);
    const designer = new DesignerPage(page);
    await expect(designer.canvas).toBeVisible();
    await shot("40-designer-empty");
    await closeInspector(page);
    await addStep(page, "switch");
    await addStep(page, "parallel");
    await closeInspector(page);
    await designer.fit();
    await expect(
      page.locator('.lane-header[data-owner="decision-1/case 1"]'),
    ).toBeVisible();
    await shot("41-designer-branches");
    const kinds: StepKind[] = [
      "action",
      "transform",
      "wait",
      "signal",
      "humanTask",
      "fail",
    ];
    for (const kind of kinds) await addStep(page, kind);
    await closeInspector(page);
    await designer.fit();
    await shot("42-designer-steps");
    await page.locator('[data-step="decision-1"] .node-body').focus();
    await page.keyboard.press("/");
    await expect(
      page.getByRole("combobox", { name: "Search steps and actions" }),
    ).toBeFocused();
    await shot("43-designer-step-picker", { tabs: 0 });
    await page.keyboard.press("Escape");
    // Default names say what a step does (decision-1, call-action-1).
    for (const [id, kind] of [
      ["decision-1", "switch"],
      ["parallel-1", "parallel"],
      ["call-action-1", "action"],
      ["transform-1", "transform"],
      ["wait-1", "wait"],
      ["signal-1", "signal"],
      ["fail-1", "fail"],
    ]) {
      await designer.selectStep(id);
      await shot(`44-inspector-${kind}`, {
        end: ".inspector-body",
      });
    }
    await designer.selectStep("approval-1");
    const form = designer.inspector.locator('[data-field="formSchema"]');
    await form.getByRole("button", { name: "Add field" }).click();
    await form.getByLabel("Field name").fill("comment");
    await expect(form.locator(".sd-preview")).toContainText("Comment");
    await shot("44-inspector-humanTask", { end: ".inspector-body" });
  },

  async "human-task-files"({ page, shot }) {
    await connected(page, {
      capabilities: [...allCapabilities, "human_task.complete"],
    });
    const file = {
      kind: "weave/file",
      id: "11111111-1111-4111-8111-111111111111",
      filename: "vendor-payment-invoice-october.pdf",
      contentType: "application/pdf",
      sizeBytes: 1250,
      sha256: "0".repeat(64),
    };
    const task = {
      id: "task-1",
      run_id: "run",
      node_id: "review",
      revision: 1,
      status: "claimed",
      claimant_id: "human",
      title: "Review invoice attachments",
      decisions: ["approve", "reject"],
      context: { invoice: file },
      form_schema: {
        type: "object",
        properties: {
          receipt: {
            type: "object",
            properties: {
              kind: { const: "weave/file" },
              id: { type: "string" },
            },
          },
        },
      },
    };
    await page.route("**/human-tasks?*", (route) =>
      route.fulfill({ json: { items: [task], next_cursor: null } }),
    );
    await page.route("**/human-tasks/task-1", (route) =>
      route.fulfill({ json: task }),
    );
    await page.getByRole("button", { name: "My tasks", exact: true }).click();
    await page.locator(".resource-row").click();
    await expect(
      page.getByLabel("Upload Receipt", { exact: true }),
    ).toBeVisible();
    await shot("human-task-files", { end: ".record-detail, .page-content" });
  },

  async "human-task-inspector"({ page, shot }) {
    // A scene of the classic designer, which the new editor replaces.
    await withClassicDesigner(page);
    await offline(page);
    await newWorkflow(page);
    const designer = new DesignerPage(page);
    await designer.append("humanTask");
    await designer.selectStep("approval-1");
    await expect(designer.inspector.locator(".human-section > h3")).toHaveText([
      "Who",
      "What they see",
      "How they answer",
    ]);
    const deadlines = designer.inspector.locator(".human-deadlines");
    await expect(deadlines.locator(":scope > summary")).toHaveText(
      "Deadlines Optional",
    );
    await expect(deadlines).not.toHaveAttribute("open", "");
    await shot("human-task-who", { end: ".inspector-body" });
    const answers = designer.inspector.getByRole("heading", {
      name: "How they answer",
      exact: true,
    });
    await answers.scrollIntoViewIfNeeded();
    await shot("human-task-answers", { end: ".inspector-body" });
  },

  async "designer-schema"({ page, shot }) {
    // A scene of the classic designer, which the new editor replaces.
    await withClassicDesigner(page);
    await offline(page);
    await newWorkflow(page);
    const designer = new DesignerPage(page);
    await closeInspector(page);
    await designer.fit();
    await page
      .getByRole("button", { name: "Start — workflow settings" })
      .click();
    const input = designer.inspector.locator('[data-field="spec/inputSchema"]');
    await input.getByRole("button", { name: "Add field" }).click();
    await input.getByLabel("Field name").fill("customerId");
    await input
      .getByRole("checkbox", { name: /^Required: .customerId.$/ })
      .check();
    await input.getByRole("button", { name: "Add field" }).click();
    await input.getByLabel("Field name").nth(1).fill("amount");
    await expect(input).toContainText("What people starting a run will see");
    await input.scrollIntoViewIfNeeded();
    await shot("45-schema-designer", { end: ".inspector-body" });
  },

  async "designer-diagnostics"({ page, shot }) {
    // A scene of the classic designer, which the new editor replaces.
    await withClassicDesigner(page);
    await offline(page);
    await localProblems(page);
    await newWorkflow(page);
    const designer = new DesignerPage(page);
    await closeInspector(page);
    await addStep(page, "transform");
    await addStep(page, "transform");
    await addStep(page, "wait");
    await closeInspector(page);
    await expect(designer.diagnostics).toContainText("2 errors");
    await designer.fit();
    await shot("46-diagnostics-errors");
    await showView(page, "Source");
    await expect(
      page.getByRole("textbox", { name: "Workflow source" }),
    ).toBeVisible();
    await shot("47-source-with-errors");
  },

  async "designer-action"({ page, shot }) {
    // A scene of the classic designer, which the new editor replaces.
    await withClassicDesigner(page);
    await connected(page);
    await newWorkflow(page);
    const designer = new DesignerPage(page);
    await designer.setSource(`apiVersion: weave/v1alpha1
kind: Workflow
metadata:
  name: customer-lookup
  version: 1.0.0
spec:
  inputSchema:
    type: object
    properties:
      customerId: { type: string, title: Customer ID }
  outputSchema:
    type: object
  connections:
    db:
      connector: weave-postgresql@1.0.0
  steps:
    - id: action-1
      kind: action
      uses: your-action@1.0.0
      with:
        literal: {}
  output:
    literal: {}
`);
    await designer.selectStep("action-1");
    await chooseAction(page, "sql.lookup@1.0.0");
    await page.locator(".action-details > summary").click();
    await expect(page.locator(".integration-requirements")).toBeVisible();
    await shot("48-inspector-action-contract", { end: ".inspector-body" });
  },

  async "designer-simulation"({ page, shot }) {
    // A scene of the classic designer, which the new editor replaces.
    await withClassicDesigner(page);
    const artifact = simulationArtifact();
    test.skip(!artifact, "Needs the repository's Python environment.");
    await connected(page, { capabilities: [...allCapabilities, "compile"] });
    const replies = [
      debugSession(2, "waiting", ["approval"], ["action-1", "wait-1"], {
        approval: later(3600),
      }),
      debugSession(
        3,
        "waiting",
        ["review"],
        ["action-1", "wait-1", "approval"],
      ),
    ];
    let commands = 0;
    await page.route(`${project}/compiler/compile`, (r) =>
      r.fulfill({
        json: {
          ok: true,
          validationOk: true,
          partial: false,
          errorCount: 0,
          diagnostics: [],
          artifact,
        },
      }),
    );
    await page.route(`${project}/debug/sessions`, (r: Route) =>
      r.fulfill({
        status: 201,
        json: debugSession(1, "waiting", ["wait-1"], ["action-1"], {
          "wait-1": later(60),
        }),
      }),
    );
    await page.route(`${project}/debug/sessions/*/commands`, (r: Route) =>
      r.fulfill({ json: replies[commands++] }),
    );
    await newWorkflow(page);
    const designer = new DesignerPage(page);
    await designer.setSource(simulatedSource);
    await closeInspector(page);
    await command(page, "Simulate");
    const setup = page.getByRole("dialog", { name: "Simulate this workflow" });
    await setup.getByLabel(/customer ?id/i).fill("c-104");
    await shot("50-simulation-setup");
    await setup.getByRole("tab", { name: /Action results/ }).click();
    await setup
      .locator('[data-node="action-1"]')
      .getByLabel(/eligible/i)
      .check();
    await shot("50-simulation-setup-results");
    await setup.getByRole("button", { name: "Start simulation" }).click();
    // A region beside the canvas, or a modal sheet where it covers it.
    const simulation = page
      .getByRole("region", { name: "Simulation", exact: true })
      .or(page.getByRole("dialog", { name: "Simulation", exact: true }));
    await expect(simulation).toContainText("Waiting");
    await expect(page.locator('[data-step="wait-1"]')).toHaveClass(
      /\bis-live\b/,
    );
    await shot("51-simulation-wait");
    await simulation
      .getByRole("button", { name: "Finish the wait at wait-1 (1 min)" })
      .click();
    await expect(page.locator('[data-step="approval"]')).toHaveClass(
      /\bis-live\b/,
    );
    await shot("52-simulation-signal");
    await simulation
      .getByRole("button", { name: "Send customer-approved" })
      .click();
    await expect(
      simulation.getByRole("radio", { name: "approve" }),
    ).toBeVisible();
    await shot("53-simulation-human-task");
  },

  async "designer-activation"({ page, shot }) {
    // A scene of the classic designer, which the new editor replaces.
    await withClassicDesigner(page);
    const getPet = {
      apiVersion: "weave/v1alpha1",
      kind: "Action",
      metadata: { name: "get-pet", version: "1.0.0" },
      spec: {
        implementation: {
          kind: "connector",
          uses: "weave-http@2.0.0",
          action: "read",
        },
        connection: { connector: "weave-http@2.0.0" },
        sideEffect: "read_only",
        timeoutSeconds: 30,
        inputSchema: { type: "object" },
        outputSchema: { type: "object" },
      },
    };
    const catalog = [
      { id: "h1", document: getPet },
      { id: "a2", document: workerAction },
    ] as unknown as CatalogEntry[];
    const recorder = await connected(page, { catalog });
    await page.route(`${environment}/connections?*`, (r) =>
      r.fulfill({
        json: {
          items: [
            {
              id: revisionId,
              name: "pets",
              revision: 1,
              connector: "weave-http@2.0.0",
              adapter: "weave-http-v2",
            },
          ],
          next_cursor: null,
        },
      }),
    );
    await page.route(`${project}/connectors?*`, (r) =>
      r.fulfill({
        json: {
          items: [
            {
              id: connectorVersion,
              kind: "Connector",
              name: "weave-http",
              version: "2.0.0",
              digest: "a".repeat(64),
              definition_digest: digest,
            },
          ],
          next_cursor: null,
        },
      }),
    );
    await page.route(`${project}/connector-descriptors/*`, (r) =>
      r.fulfill({ status: 404, json: { code: "WV-NOT-FOUND" } }),
    );
    await page.route(`${environment}/worker-releases?*`, (r) =>
      r.fulfill({
        json: {
          items: [
            {
              id: httpRelease,
              image_digest: "sha256:" + "b".repeat(64),
              capabilities: [
                { taskType: "weave-connector-http-read", taskVersion: "2.0.0" },
              ],
              connector_bindings: [
                {
                  connector_digest: digest,
                  action: "read",
                  adapter: "weave-http-v2",
                  implementation_version: "2.0.0",
                  task_reference: "weave-connector-http-read@2.0.0",
                },
              ],
            },
            {
              id: workerRelease,
              image_digest: "sha256:" + "d".repeat(64),
              capabilities: [{ taskType: "crm-lookup", taskVersion: "1.0.0" }],
            },
          ],
          next_cursor: null,
        },
      }),
    );
    await page.route(`${environment}/human-assignments`, (r) =>
      r.fulfill({
        json: {
          items: [
            {
              binding_id: "3f2a9b1c-0000-4000-8000-000000000003",
              name: "reviewers",
              enabled: true,
              revision: 2,
              principal_ids: ["8c1f1c55-0000-4000-8000-000000000001"],
              group_ids: [],
            },
          ],
        },
      }),
    );
    await page.route(`${project}/workflows`, (r) =>
      r.fulfill({
        status: 201,
        json: {
          id: versionId,
          name: "pets",
          version: "1.0.0",
          digest: "e".repeat(64),
        },
      }),
    );
    await page.route(`${project}/workflows/${versionId}/export`, (r) =>
      r.fulfill({
        json: {
          id: versionId,
          document: {
            spec: { connections: { pets: { connector: "weave-http@2.0.0" } } },
          },
          artifact: {
            executable: {
              connections: {
                pets: { connector: "weave-http@2.0.0", required: true },
              },
              dependencies: [
                {
                  kind: "Action",
                  reference: "get-pet@1.0.0",
                  digest: "2".repeat(64),
                  document: getPet,
                },
                {
                  kind: "Action",
                  reference: "crm.lookup@2.0.0",
                  digest: "3".repeat(64),
                  document: workerAction,
                },
                {
                  kind: "Connector",
                  reference: "weave-http@2.0.0",
                  digest,
                  document: { spec: { adapter: "weave-http-v2" } },
                },
              ],
              graph: {
                nodes: [
                  { kind: "humanTask", id: "review", assignment: "reviewers" },
                ],
              },
            },
          },
        },
      }),
    );
    await newWorkflow(page);
    const designer = new DesignerPage(page);
    await designer.setSource(`apiVersion: weave/v1alpha1
kind: Workflow
metadata:
  name: pets
  version: 1.0.0
spec:
  inputSchema:
    type: object
  outputSchema:
    type: object
  connections:
    pets:
      connector: weave-http@2.0.0
  steps:
    - id: fetch
      kind: action
      uses: get-pet@1.0.0
      connection: pets
      with:
        literal: {}
    - id: crm
      kind: action
      uses: crm.lookup@2.0.0
      with:
        literal:
          customer: c-1
    - id: review
      kind: humanTask
      assignment: reviewers
      title:
        literal: Review
      context:
        literal: {}
      formSchema:
        type: object
      decisions: [approve, reject]
  output:
    literal: {}
`);
    await designer.selectStep("crm");
    await expect.poll(() => recorder.exports).toContain("a2");
    await closeInspector(page);
    await command(page, "Publish…");
    const publish = page.getByRole("dialog");
    await expect(
      publish.getByRole("button", { name: "Publish version" }),
    ).toBeVisible();
    await shot("54-publish-dialog");
    await publish.getByRole("button", { name: "Publish version" }).click();
    await command(page, "Activate…");
    const activate = page.getByRole("dialog");
    await expect(activate).toContainText(/Activate \S+ \d+\.\d+\.\d+/);
    await expect(activate.getByRole("status")).toHaveCount(0);
    await shot("55-activation-dialog", { end: ".modal-panel" });
  },

  async "start-run"({ page, shot }) {
    await connected(page);
    const activation = {
      id: "act-1",
      name: "onboarding",
      revision: 1,
      request: { version_id: versionId },
    };
    await page.route(`${environment}/activations?*`, (r) =>
      r.fulfill({ json: { items: [activation], next_cursor: null } }),
    );
    await page.route(`${project}/workflows/${versionId}/export`, (r) =>
      r.fulfill({
        json: {
          document: {
            apiVersion: "weave/v1alpha1",
            kind: "Workflow",
            metadata: { name: "onboarding", version: "1.0.0" },
            spec: {
              inputSchema: {
                type: "object",
                required: ["customerId"],
                properties: {
                  customerId: { type: "string", title: "Customer ID" },
                  priority: { type: "integer", title: "Priority" },
                  apiKey: { type: "string", title: "API key", writeOnly: true },
                },
              },
              outputSchema: { type: "object" },
              steps: [],
              output: { literal: {} },
            },
          },
        },
      }),
    );
    await open(page, "Runs");
    await page.getByRole("button", { name: "Start run", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Start a run" });
    await selectChoice(
      dialog.getByLabel("Version to run", { exact: true }),
      "act-1",
    );
    await expect(dialog.getByLabel("Customer ID")).toBeVisible();
    await dialog.getByRole("button", { name: "Start run" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("Fill in Customer ID.");
    await shot("56-start-run-dialog", { end: ".modal-panel" });
  },

  async "api-builder"({ page, shot }) {
    // A scene of the classic designer, which the new editor replaces.
    await withClassicDesigner(page);
    test.skip(!hasPython, "Needs the repository's Python environment.");
    await httpPlatform(page);
    await localAuthoring(page);
    await newWorkflow(page);
    const palette = await openPaletteIntegrations(page);
    await palette.getByRole("button", { name: "New API action" }).click();
    await expect(
      builder(page).getByLabel("Name", { exact: true }),
    ).toBeFocused();
    await expect(builder(page).locator(".readiness-line")).toContainText(
      "Platform ready for API actions",
    );
    await shot("60-api-builder", { end: ".modal-panel" });
    await builder(page).getByLabel("Name", { exact: true }).fill("get-record");
    await builder(page)
      .getByLabel("API address")
      .fill("https://api.records.test");
    await builder(page)
      .getByLabel("Path", { exact: true })
      .fill("/v1/records/{id}");
    await selectChoice(
      builder(page).getByLabel("How the API checks who is calling"),
      "api-key",
    );
    await builder(page)
      .getByLabel("Header that carries the key")
      .fill("X-API-Key");
    await builder(page)
      .getByLabel("Example response")
      .fill('{"id": "r-7", "status": "open"}');
    await openYaml(page);
    const preview = page.getByRole("region", { name: /Action YAML for/ });
    await expect(preview).toContainText("sideEffect: read_only");
    await shot("61-api-builder-describe");
    await preview.scrollIntoViewIfNeeded();
    await shot("62-api-builder-preview");
    await builder(page).getByRole("button", { name: "Publish action" }).click();
    const confirm = page.getByRole("dialog", {
      name: "Publish get-record 1.0.0?",
    });
    await expect(confirm).toBeVisible();
    await shot("63-api-builder-publish-confirm");
    await confirm.getByRole("button", { name: "Publish action" }).click();
    await expect(builder(page)).toContainText("Published get-record@1.0.0.");
    await builder(page)
      .getByRole("button", { name: "Insert into workflow" })
      .scrollIntoViewIfNeeded();
    await shot("64-api-builder-published");
  },

  async "openapi-import"({ page, shot }) {
    // A scene of the classic designer, which the new editor replaces.
    await withClassicDesigner(page);
    test.skip(!hasPython, "Needs the repository's Python environment.");
    await httpPlatform(page);
    await localAuthoring(page);
    await newWorkflow(page);
    const palette = await openPaletteIntegrations(page);
    await palette.getByRole("button", { name: "New API action" }).click();
    await builder(page).getByRole("tab", { name: "Import OpenAPI" }).click();
    const panel = page.getByRole("tabpanel", { name: "Import OpenAPI" });
    await shot("65-openapi-import");
    await panel.getByLabel("Or paste it here").fill(petstore);
    await panel.getByRole("button", { name: "List operations" }).click();
    const operation = panel
      .locator(".hb-op")
      .filter({ hasText: "/pets/{petId}" });
    await expect(operation).toContainText("Ready");
    await operation.scrollIntoViewIfNeeded();
    await shot("66-openapi-listed");
    await operation.getByRole("checkbox").check();
    await panel.getByRole("button", { name: "Create 1 action" }).click();
    await expect(
      panel.getByRole("heading", { name: "1 action created" }),
    ).toBeVisible();
    await shot("67-openapi-created");
  },

  async "connection-form"({ page, shot }) {
    await httpPlatform(page);
    await open(page, "Connections");
    await page.getByRole("button", { name: "New connection" }).click();
    const dialog = page.getByRole("dialog", { name: "New API connection" });
    await expect(
      dialog.getByLabel("Connection name", { exact: true }),
    ).toBeVisible();
    await expect(dialog).toContainText("Looks ready.");
    await shot("70-connection-form", { end: ".modal-panel" });
    await dialog.getByLabel("Connection name", { exact: true }).fill("pets");
    await dialog
      .getByLabel("API address", { exact: true })
      .fill("https://api.pets.example");
    await selectChoice(
      dialog.getByLabel("How the API checks who is calling", { exact: true }),
      "machine-token",
    );
    await dialog.getByLabel("Client ID", { exact: true }).fill("studio-client");
    await dialog
      .getByLabel("Token endpoint", { exact: true })
      .fill("https://login.pets.example/oauth2/token");
    await dialog
      .getByLabel("Scopes (optional)", { exact: true })
      .fill("pets.read");
    const secret = dialog.getByLabel("Client secret handle", { exact: true });
    await secret.fill("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    await dialog.getByRole("button", { name: "Create connection" }).click();
    await expect(dialog).toContainText("This looks like a secret value.");
    await shot("71-connection-form-error");
    await secret.fill("pets-client-secret");
    await dialog.getByRole("button", { name: "Create connection" }).click();
    await expect(dialog).toContainText("Created pets (revision 1).");
    await dialog.getByRole("button", { name: "Test connection" }).click();
    await expect(dialog).toContainText("Connected: api.pets.example answered.");
    await shot("72-connection-created", { end: ".modal-panel" });
  },

  async connections({ page, shot }) {
    await httpPlatform(page, {
      connections: [
        {
          id: "33333333-3333-4333-8333-333333333333",
          name: "pets",
          connector: "weave-http@2.0.0",
          connector_digest: "d".repeat(64),
          adapter: "weave-http-v2",
          revision: 2,
          config: {
            baseUrl: "https://api.pets.example",
            auth: { kind: "api-key", header: "X-API-Key" },
          },
          secretRef: { api_key: "pets-api-key" },
          allowed_destinations: ["https://api.pets.example"],
        },
        {
          id: "0f8fad5b-d9cb-469f-a165-70867728950f",
          name: "orders-db",
          revision: 3,
          connector: "weave-postgresql@1.0.0",
          adapter: "postgresql",
          allowed_destinations: ["db.internal:5432"],
        },
        { id: "44444444-4444-4444-8444-444444444444", unavailable: true },
      ],
    });
    await page.route(
      `${environment}/connections/33333333-3333-4333-8333-333333333333`,
      (r) =>
        r.fulfill({
          json: {
            id: "33333333-3333-4333-8333-333333333333",
            name: "pets",
            connector: "weave-http@2.0.0",
            connector_digest: "d".repeat(64),
            adapter: "weave-http-v2",
            revision: 2,
            config: {
              baseUrl: "https://api.pets.example",
              auth: { kind: "api-key", header: "X-API-Key" },
            },
            secretRef: { api_key: "pets-api-key" },
            allowed_destinations: ["https://api.pets.example"],
          },
        }),
    );
    await open(page, "Connections");
    await expect(page.locator(".resource-row")).toHaveCount(3);
    await shot("73-connections-list");
    await page.locator(".resource-row").filter({ hasText: "pets" }).click();
    const detail = page.locator(".record-detail");
    await expect(detail).toContainText("https://api.pets.example");
    await detail.getByRole("button", { name: "Test connection" }).click();
    await expect(detail).toContainText("Connected: api.pets.example answered.");
    await shot("74-connections-detail", { end: ".record-detail" });
  },

  async runs({ page, shot }) {
    await connected(page, {
      capabilities: [
        ...allCapabilities,
        "run.archive",
        "run.purge",
        "run.pause",
        "run.resume",
        "run.cancel",
        "run.signal",
      ],
    });
    await runRoutes(page);
    await open(page, "Runs");
    await expect(page.locator(".resource-row")).toHaveCount(3);
    await shot("80-runs-list");
    await page.locator(".resource-row").first().click();
    await expect(page.locator(".record-detail")).toContainText(
      "Workflow expense-review 1.0.0",
    );
    await expect(
      page.getByRole("list", { name: "Step timeline" }).locator(".step-row"),
    ).toHaveCount(2);
    await expect(
      page.getByRole("button", { name: "Cancel run", exact: true }),
    ).toBeVisible();
    await shot("81-runs-detail", { end: ".record-detail, .page-content" });
    await page.getByRole("button", { name: "Cancel run", exact: true }).click();
    await expect(
      page.getByRole("dialog", { name: "Cancel this run?" }),
    ).toBeVisible();
    await shot("94-runs-cancel");
  },

  async overview({ page, shot }) {
    await connected(page, {
      capabilities: [
        ...allCapabilities,
        "status.read",
        "incident.read",
        "deployment.read",
        "deployment.approve",
      ],
    });
    const now = Date.now();
    const ago = (seconds: number) =>
      new Date(now - seconds * 1000).toISOString();
    const id = (n: number) =>
      `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const loop = (seconds: number) => ({
      state: "ok" as const,
      last_started_at: ago(seconds),
      last_ok_at: ago(seconds),
      consecutive_failures: 0,
      recent_failures: 0,
    });
    const summary: OperationsSummary = {
      observed_at: ago(0),
      api: {
        version: "0.1.0a15",
        build: null,
        instance: id(1),
        uptime_seconds: 26_400,
        compatibility: { mode: "ready", findings: 0 },
      },
      health: [
        { component: "database", state: "ok", latency_ms: 3.8 },
        { component: "recovery_loop", ...loop(2) },
        { component: "schedules", ...loop(2) },
        {
          component: "outbox_loop",
          state: "degraded",
          last_started_at: ago(1),
          last_ok_at: ago(75),
          consecutive_failures: 4,
          recent_failures: 4,
        },
        { component: "provider_loop", ...loop(1) },
        {
          component: "kafka_loop",
          state: "disabled",
          consecutive_failures: 0,
          recent_failures: 0,
        },
        { component: "operations_loop", ...loop(20) },
        {
          component: "alert_evaluator",
          state: "disabled",
          consecutive_failures: 0,
          recent_failures: 0,
        },
        { component: "native_executors", state: "ok" },
        { component: "telemetry", state: "ok" },
      ],
      load: {
        runs_active: 1_204,
        tasks_ready: 14,
        tasks_leased: 9,
        oldest_ready_seconds: 41,
        waits_active: 37,
        waits_overdue: 2,
        oldest_overdue_seconds: 95,
        outbox_pending: 6,
        outbox_oldest_seconds: 12,
        provider_pending: 0,
        sources_enabled: 4,
      },
      workers: {
        online: 3,
        offline: 1,
        draining: 1,
        capacity: 12,
        active_leases: 9,
      },
      targets: {
        total: 2,
        runner_online: 1,
        busy: 1,
        reconciliation_required: 1,
        awaiting_approval: 1,
      },
      incidents: { active: 2, opened_24h: 5 },
      attention: [
        {
          kind: "job",
          id: id(2),
          title: "Deployment job on payments-cluster needs reconciliation",
        },
        {
          kind: "approval",
          id: id(3),
          title: "Approve the plan to update on payments-cluster",
          expires_at: new Date(now + 9 * 60_000).toISOString(),
        },
        {
          kind: "worker",
          id: id(4),
          title: "Offline worker still holds 2 active leases",
        },
        {
          kind: "incident",
          id: id(5),
          title: "Active incident in expense-review",
        },
        { kind: "run", id: id(6), title: "A run of expense-review failed" },
      ],
    };
    await page.route(`${environment}/operations/summary`, (r) =>
      r.fulfill({ json: summary }),
    );
    await open(page, "Overview");
    await expect(page.locator("li.health-tile")).toHaveCount(6);
    await shot("77-overview", { end: ".page-content" });
    await page
      .getByRole("button", { name: "Outbox details", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "Outbox details" }),
    ).toBeVisible();
    await shot("78-overview-details");
    await page.keyboard.press("Escape");
    // Sections the person may not read, and one the platform could not compute.
    await page.unroute(`${environment}/operations/summary`);
    await page.route(`${environment}/operations/summary`, (r) =>
      r.fulfill({
        json: {
          ...summary,
          targets: { state: "forbidden" },
          incidents: { state: "forbidden" },
          load: { state: "unavailable" },
        },
      }),
    );
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(
      page.getByText("This section could not be loaded.", { exact: true }),
    ).toBeVisible();
    await shot("79-overview-sections", { end: ".page-content" });
    // A platform that keeps run statistics: the hour's lines and the Last 24 h band.
    const hours = (count: number, step: number, start: number) =>
      Array.from({ length: count }, (_, index) =>
        new Date(start + index * step).toISOString().replace(".000", ""),
      );
    await page.route(`${environment}/run-statistics/series?*`, (r) => {
      const query = new URL(r.request().url()).searchParams;
      const hourly = query.get("granularity") === "1h";
      const times = hourly
        ? hours(24, 3_600_000, now - 24 * 3_600_000)
        : hours(12, 300_000, now - 3_600_000);
      return r.fulfill({
        json: {
          from: query.get("from"),
          to: query.get("to"),
          granularity: hourly ? "1h" : "5m",
          complete_until: ago(300),
          series: query.getAll("signals").map((signal, offset) => ({
            signal,
            labels: {},
            unit: signal === "failure_rate" ? "ratio" : "count",
            points: times.map((at, index) => [
              at,
              signal === "failure_rate"
                ? index % 6 === 0
                  ? 0.12
                  : 0
                : signal === "runs_failed"
                  ? index % 6 === 0
                    ? 1
                    : 0
                  : signal === "runs_cancelled"
                    ? 0
                    : 4 + ((index * 7 + offset) % 5),
            ]),
          })),
        },
      });
    });
    await page.unroute(`${environment}/operations/summary`);
    await page.route(`${environment}/operations/summary`, (r) =>
      r.fulfill({
        json: {
          ...summary,
          runs_24h: {
            started: 151,
            succeeded: 145,
            failed: 4,
            failure_rate: 0.0268,
          },
        },
      }),
    );
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    // The first statistics read waits a few seconds after the summary.
    await expect(page.locator("svg.chart-frame")).toHaveCount(2, {
      timeout: 15_000,
    });
    await shot("155-overview-statistics", { end: ".page-content" });
  },

  async metrics({ page, shot }) {
    await connected(page, {
      capabilities: [...allCapabilities, "status.read"],
    });
    const hours = Array.from({ length: 24 }, (_, index) =>
      new Date(Date.parse("2026-10-25T15:00:00Z") + index * 3_600_000)
        .toISOString()
        .replace(".000", ""),
    );
    const range = {
      from: "2026-10-25T14:32:10Z",
      to: "2026-10-26T14:32:10Z",
      granularity: "1h",
      complete_until: "2026-10-26T14:30:00Z",
    };
    const figures: Record<string, (index: number) => number> = {
      runs_started: (index) => 6 + ((index * 7) % 5),
      runs_succeeded: (index) => 5 + ((index * 7) % 5),
      runs_failed: (index) => (index % 6 === 0 ? 1 : 0),
      runs_cancelled: (index) => (index === 9 ? 1 : 0),
      failure_rate: (index) => (index % 6 === 0 ? 0.14 : 0),
      duration_p50: (index) => 420 + ((index * 37) % 120),
      duration_p95: (index) => 2_400 + ((index * 53) % 900),
      tasks_ready: (index) => (index * 3) % 7,
      oldest_ready_seconds: (index) => 5 + ((index * 11) % 40),
      outbox_pending: (index) => (index * 5) % 4,
      worker_utilization: (index) => 0.35 + ((index * 13) % 30) / 100,
    };
    const units: Record<string, string> = {
      failure_rate: "ratio",
      worker_utilization: "ratio",
      duration_p50: "ms",
      duration_p95: "ms",
      oldest_ready_seconds: "seconds",
    };
    await page.route(`${environment}/run-statistics/series?*`, (r) => {
      const query = new URL(r.request().url()).searchParams;
      const labels =
        query.get("group_by") === "task_type"
          ? [{ task_type: "email" }, { task_type: "file" }]
          : query.get("group_by") === "workflow"
            ? [{ workflow: "expense-review" }, { workflow: "invoice-intake" }]
            : [{}];
      return r.fulfill({
        json: {
          ...range,
          series: query.getAll("signals").flatMap((signal) =>
            labels.map((label, offset) => ({
              signal,
              labels: label,
              unit: units[signal] ?? "count",
              points: hours.map((at, index) => [
                at,
                (figures[signal] ?? (() => 0))(index + offset * 3),
              ]),
            })),
          ),
        },
      });
    });
    await page.route(`${environment}/run-statistics/workflows?*`, (r) =>
      r.fulfill({
        json: {
          ...range,
          workflows: [
            {
              workflow: "expense-review",
              versions: ["1.4.0", "1.3.2"],
              runs: 142,
              succeeded: 135,
              failed: 5,
              cancelled: 2,
              failure_rate: 0.0352,
              duration_p50_ms: 460,
              duration_p95_ms: 2_900,
              last_run_at: "2026-10-26T14:31:00Z",
            },
            {
              workflow: "invoice-intake",
              versions: ["2.0.1"],
              runs: 58,
              succeeded: 57,
              failed: 1,
              cancelled: 0,
              failure_rate: 0.0172,
              duration_p50_ms: 1_250,
              duration_p95_ms: 8_400,
              last_run_at: "2026-10-26T13:58:00Z",
            },
          ],
          totals: {
            runs: 200,
            succeeded: 192,
            failed: 6,
            cancelled: 2,
            failure_rate: 0.03,
            duration_p50_ms: 520,
            duration_p95_ms: 4_100,
          },
        },
      }),
    );
    await open(page, "Metrics");
    await expect(page.locator("svg.chart-frame")).toHaveCount(6);
    await shot("153-metrics", { end: ".page-content" });
    await page
      .locator(".metrics-table-band")
      .scrollIntoViewIfNeeded()
      .catch(() => undefined);
    await shot("154-metrics-workflows");
  },

  async "canvas-v2-empty"({ page, shot, size }) {
    await useNewEditor(page);
    await offline(page);
    await newWorkflow(page);
    const canvas = new CanvasPage(page);
    await canvas.ready();
    await hideStepDetails(page, size.width);
    await expect(canvas.insertTarget("Add first step")).toBeVisible();
    await shot("100-canvas-empty");
  },

  async "canvas-v2-roles"({ page, shot, size }) {
    await useNewEditor(page);
    await offline(page);
    await localProblems(page);
    await newWorkflow(page);
    await new DesignerPage(page).setSource(everyRole);
    const canvas = new CanvasPage(page);
    await canvas.ready();
    await hideStepDetails(page, size.width);
    // The keys reach the canvas from the canvas: Fit view, then zoom out. Focus
    // leaves it before each capture so no ring surrounds the whole canvas.
    await canvas.root.focus();
    await page.keyboard.press("1");
    await expect(
      canvas
        .tile("look-up-customer")
        .locator('.tile-badge[data-badge="setup"]'),
    ).toBeAttached();
    await expect(
      canvas.tile("cool-down").locator('.tile-badge[data-badge="error"]'),
    ).toBeAttached();
    await leaveCanvas(page);
    await shot("101-canvas-roles");
    await showTopOfDiagnostics(page);
    await canvas.root.focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press("-");
    await leaveCanvas(page);
    await shot("102-canvas-overview");
    await showTopOfDiagnostics(page);
    // The long step ID and the two-part condition, at the size they open at.
    await canvas.root.focus();
    await page.keyboard.press("1");
    await expect.poll(() => canvas.zoomPercent()).toBeGreaterThanOrEqual(50);
    await leaveCanvas(page);
    await panIntoView(
      page,
      canvas,
      canvas.branchLabel("route/case 1"),
      canvas
        .tile("verify-customer-identity-against-sanctions-and-kyc-records")
        .locator(".tile-label"),
    );
    await shot("106-canvas-long-names");
  },

  // A larger workflow opens at no less than 50%, with its names readable.
  async "canvas-v2-large"({ page, shot, size }) {
    const canvas = await openWorkflow(page);
    await hideStepDetails(page, size.width);
    await expect.poll(() => canvas.zoomPercent()).toBeGreaterThanOrEqual(50);
    await shot("105-canvas-large");
  },

  async "canvas-v2-selection"({ page, shot, size }) {
    const canvas = await openWorkflow(page);
    await canvas.tileBody("prepare-request").click();
    await hideStepDetails(page, size.width);
    await canvas.tileBody("approval").click({ modifiers: ["Shift"] });
    await expect(
      canvas.root.getByRole("toolbar", { name: "Selected steps" }),
    ).toBeVisible();
    // Below 768 px the minimap is hidden and the canvas tools are one menu.
    if (size.width >= 768) {
      const toggle = canvas.root.getByRole("button", {
        name: "Show minimap",
        exact: true,
      });
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      await expect(canvas.root.locator("f-minimap")).toHaveCSS("opacity", "1");
    }
    await shot("103-canvas-selection");
  },

  async "canvas-v2-run"({ page, shot }) {
    // Execute workflow on the Studio host: the decision's path that ran.
    await openExecuteWorkflow(page, EXECUTE_ROUTED);
    await executeWorkflowIn(page);
    await expect(
      page.locator('[data-step="route"] .tile-badge[data-badge="done"]'),
    ).toBeVisible();
    // The canvas keeps the steps that ran in sight by itself.
    await shot("104-canvas-run", { tabs: 0 });
  },

  async "settings-preferences"({ page, shot }) {
    await offline(page);
    await open(page, "Settings");
    await page.getByRole("tab", { name: "Preferences" }).click();
    await expect(
      page.getByRole("switch", { name: "Use the new editor" }),
    ).toBeVisible();
    await shot("34-settings-preferences", { end: ".page-content" });
  },

  async tasks({ page, shot }) {
    await connected(page, {
      capabilities: [
        ...allCapabilities,
        "human_task.claim",
        "human_task.release",
        "human_task.complete",
      ],
    });
    let task: Record<string, unknown> = { ...tasks[0] };
    await page.route("**/human-tasks?*", (r) =>
      r.fulfill({ json: { items: [task, tasks[1]], next_cursor: null } }),
    );
    await page.route("**/human-tasks/task-1", (r) => r.fulfill({ json: task }));
    await page.route("**/human-tasks/task-1/claim", (r) => {
      task = { ...task, status: "claimed", claimant_id: "human", revision: 2 };
      return r.fulfill({ json: task });
    });
    await open(page, "My tasks");
    await expect(page.locator(".resource-row")).toHaveCount(2);
    await shot("82-tasks-list");
    await page.locator(".resource-row").first().click();
    await page.getByRole("button", { name: "Claim task", exact: true }).click();
    await expect(page.getByLabel("Review note")).toBeVisible();
    await shot("83-tasks-detail", { end: ".record-detail, .page-content" });
  },

  async email({ page, shot }) {
    await connected(page, {
      capabilities: [...allCapabilities, "email.read", "email.send"],
    });
    const conversation = {
      id: "thread",
      connection_revision_id: "connection",
      subject: "Expense receipt for the October offsite in Lisbon",
      created_at: "2026-10-01",
    };
    await page.route("**/email/conversations?*", (r) =>
      r.fulfill({ json: { items: [conversation], next_cursor: null } }),
    );
    await page.route("**/email/conversations/thread", (r) =>
      r.fulfill({
        json: {
          conversation,
          messages: [
            {
              id: "message",
              direction: "inbound",
              state: "received",
              accepted_at: "2026-10-01",
              mail: {
                sender: "person@example.test",
                to: ["review@example.test"],
                subject: "Receipt attached",
                text: "Please review my expense. The receipt is attached.",
              },
            },
            {
              id: "reply",
              direction: "outbound",
              state: "accepted",
              accepted_at: "2026-10-01",
              mail: {
                sender: "review@example.test",
                to: ["person@example.test"],
                subject: "Re: Receipt attached",
                text: "Thanks, reviewing now.",
              },
            },
          ],
        },
      }),
    );
    await open(page, "Email");
    await expect(page.locator(".resource-row")).toHaveCount(1);
    await shot("84-email-list");
    await page.locator(".resource-row").click();
    await expect(
      page.getByRole("textbox", { name: "Email reply" }),
    ).toBeVisible();
    await shot("85-email-detail", { end: ".record-detail, .page-content" });
  },

  async workers({ page, shot }) {
    await connected(page, {
      capabilities: [...allCapabilities, "status.read", "worker.drain"],
    });
    const seen = (seconds: number) =>
      new Date(Date.now() + seconds * 1000).toISOString();
    const workers = [
      {
        id: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
        release_id: "11111111-1111-4111-8111-111111111111",
        task_types: ["crm-lookup", "weave-connector-http-read"],
        capacity: 4,
        principal_id: "22222222-2222-4222-8222-222222222222",
        revoked: false,
        revision: 3,
        draining: false,
        presence: "recent",
        last_seen_at: seen(-4),
        presence_expires_at: seen(56),
        observed_at: seen(0),
        active_leases: 3,
        available_capacity: 1,
        registered_at: seen(-86_400),
        identity: {
          host: "billing-workers-7f9c4d8b6-x2p4q",
          runtime: "container",
          sdk_version: "0.1.0a15",
          language_version: "3.12.4",
          os: "Linux",
          arch: "x86_64",
          platform_hint: "kubernetes",
          namespace: "weave",
          node: "node-a",
        },
        placement: {
          target_id: "55555555-5555-4555-8555-555555555555",
          target_name: "eu-west",
          deployment_id: "66666666-6666-4666-8666-666666666666",
          component: "billing-workers",
        },
      },
      {
        id: "7c9e6679-7425-40de-944b-e07fc1f90ae8",
        release_id: "11111111-1111-4111-8111-111111111112",
        task_types: ["email-send"],
        capacity: 1,
        principal_id: "22222222-2222-4222-8222-222222222223",
        revoked: false,
        revision: 7,
        draining: true,
        presence: "stale",
        last_seen_at: seen(-3600),
        presence_expires_at: seen(-3540),
        observed_at: seen(0),
        active_leases: 0,
        available_capacity: null,
      },
    ];
    await page.route(`${environment}/workers?*`, (r) =>
      r.fulfill({ json: { items: workers, next_cursor: null } }),
    );
    await page.route(`**/workers/${workers[0].id}`, (r) =>
      r.fulfill({ json: workers[0] }),
    );
    await open(page, "Workers");
    await expect(page.locator(".resource-row")).toHaveCount(2);
    await shot("86-workers-list");
    await page.locator(".resource-row").first().click();
    await expect(page.locator(".record-detail")).toContainText("crm-lookup");
    await shot("87-workers-detail");
  },

  // Workers › Releases: the admitted releases, the CLI command that admits
  // one, and a release's workers and the deployments that run it.
  async "workers-releases"({ page, shot }) {
    await connected(page, {
      capabilities: [...allCapabilities, "status.read", "catalog.read"],
    });
    const release = (id: string, digit: string, types: string[]) => ({
      id,
      image_digest: "sha256:" + digit.repeat(64),
      capabilities: types.map((type) => {
        const [taskType, taskVersion] = type.split("@");
        return { taskType, taskVersion };
      }),
      credential_capabilities: [],
    });
    const releases = [
      release("11111111-1111-4111-8111-111111111111", "3f", [
        "crm-lookup@1.0.0",
        "weave-connector-http-read@2.0.0",
      ]),
      release("11111111-1111-4111-8111-111111111112", "9c", [
        "email-send@1.0.0",
      ]),
    ];
    await page.route(`${environment}/worker-releases?*`, (r) =>
      r.fulfill({ json: { items: releases, next_cursor: null } }),
    );
    await page.route(`${environment}/worker-releases/${releases[0].id}`, (r) =>
      r.fulfill({ json: releases[0] }),
    );
    await page.route(`${environment}/worker-releases/*/usage?*`, (r) =>
      r.fulfill({
        json: {
          workers: { online: 3, offline: 1, draining: 1, revoked: 2 },
          deployments: ["eu-west", "us-east"].map((target, i) => ({
            target_id: `55555555-5555-4555-8555-55555555555${i}`,
            target_name: target,
            deployment_id: `66666666-6666-4666-8666-66666666666${i}`,
            deployment_name: "billing",
            component: "billing-workers",
            replicas: 2,
          })),
          activations: 4,
        },
      }),
    );
    await open(page, "Workers");
    await page.getByRole("tab", { name: "Releases" }).click();
    await expect(
      page.getByRole("table", { name: "Releases" }).locator(".resource-row"),
    ).toHaveCount(2);
    await shot("107-workers-releases");
    await page
      .getByRole("table", { name: "Releases" })
      .locator(".row-open")
      .first()
      .click();
    await expect(page.locator("weave-release-detail")).toContainText("Used by");
    await shot("108-workers-release-detail", {
      end: ".record-detail, .page-content",
    });
  },

  // The editor's navigation: nothing chosen (full at 1440 px and wider, the
  // rail below), and collapsed by the person. A step is selected, and shown
  // on the right where there is room for it.
  async "editor-nav-expanded"({ page, shot, size }) {
    const canvas = await openWorkflow(page);
    await selectStep(page, canvas, size.width);
    await shot("88-editor-nav-expanded");
  },

  async "editor-nav-collapsed"({ page, shot, size }) {
    const canvas = await openWorkflow(page);
    const toggle = page.getByRole("button", {
      name: /^(Collapse|Expand) navigation$/,
    });
    // The person collapses it: from the rail, they expand it first. Below
    // 900 px the editor has no button; the rail is all there is.
    if (await toggle.count()) {
      if ((await toggle.getAttribute("aria-expanded")) === "false")
        await toggle.click();
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
    }
    await selectStep(page, canvas, size.width);
    await shot("89-editor-nav-collapsed");
  },
  async incidents({ page, shot }) {
    await connected(page, {
      capabilities: ["incident.read", "incident.resolve", "run.read"],
    });
    const run = "5e6f7a8b-0000-4000-8000-000000000001";
    const incidents = [
      ["91111111-1111-4111-8111-111111111111", "charge-customer-card", 3],
      ["92222222-2222-4222-8222-222222222222", "notify-warehouse", 1],
    ].map(([id, step, generation]) => ({
      id,
      run_id: run,
      incident_key: `${step}:${generation}`,
      node_id: step,
      generation,
      origin_code: "WV-TASK-AMBIGUOUS",
      code:
        step === "notify-warehouse"
          ? "WV-TASK-RETRIES-EXHAUSTED"
          : "WV-TASK-AMBIGUOUS",
      status: "active",
      revision: 2,
      external_effects_may_continue: false,
      instance_key: `${step}#${generation}`,
      opened_at: new Date(Date.now() - 3_600_000).toISOString(),
      ...(step === "notify-warehouse" ? { opened_at_estimated: true } : {}),
      workflow: { name: "order-fulfillment", version: "2.4.0" },
      run_status: "blocked",
    }));
    // None of them is a transaction in doubt: the High priority read is empty.
    await page.route(`${environment}/incidents?*`, (r) =>
      r.fulfill({
        json: {
          items: r.request().url().includes("priority=high") ? [] : incidents,
          next_cursor: null,
        },
      }),
    );
    await page.route(`${environment}/runs/${run}/history?*`, (r) =>
      r.fulfill({
        json: {
          run_id: run,
          events: [
            "run_started",
            "task_scheduled",
            "task_claimed",
            "task_failed",
            "incident_opened",
          ].map((type, index) => ({
            id: `e${index}`,
            type,
            sequence: index + 1,
            timestamp: new Date().toISOString(),
          })),
          next_cursor: null,
          high_water_sequence: 5,
        },
      }),
    );
    await open(page, "Incidents");
    await expect(
      page.getByRole("table", { name: "Incidents" }).locator(".resource-row"),
    ).toHaveCount(2);
    await shot("91-incidents-list");
    await page
      .getByRole("button", {
        name: "Open incident WV-TASK-AMBIGUOUS at charge-customer-card",
      })
      .click();
    await expect(
      page.locator("weave-incident-drawer .event-lines li"),
    ).toHaveCount(5);
    await shot("92-incidents-drawer", { end: ".record-detail, .page-content" });
    await page
      .getByRole("button", { name: "Resolve incident", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Resolve incident" });
    await dialog.getByLabel(/Accept a verified result/).check();
    await expect(dialog.getByLabel("Verified result (JSON)")).toBeVisible();
    await shot("93-incidents-resolve");
  },

  async clusters({ page, shot }) {
    await connected(page, {
      capabilities: ["deployment.read", "target.manage", "deployment.approve"],
    });
    const scope = {
      tenant_id: "tenant",
      project_id: "project",
      environment_id: "development",
    };
    const later = (seconds: number) =>
      new Date(Date.now() + seconds * 1000).toISOString();
    const targets = [
      [
        "11111111-1111-4111-8111-111111111111",
        "local-docker",
        "docker-compose",
      ],
      [
        "22222222-2222-4222-8222-222222222222",
        "kind-weave-test.weave-workers-production-eu",
        "kubernetes",
      ],
    ].map(([id, name, adapter]) => ({
      id,
      name,
      adapter,
      external_identity: `${name}-identity`,
      boundary: `${name}-workers`,
      runner_principal_id: "44444444-4444-4444-8444-444444444444",
      capabilities: ["observe", "update", "scale_workers"],
      scope,
      revision: 1,
      disabled: false,
      created_at: "2026-10-03T10:00:00Z",
    }));
    const runners = targets.map((target, index) => ({
      id: `7${index}111111-7777-4777-8777-777777777777`,
      principal_id: "55555555-5555-4555-8555-555555555555",
      target_id: target.id,
      adapter: target.adapter,
      adapter_version: "1",
      capabilities: ["observe", "update", "scale_workers"],
      last_seen: later(index ? -240 : -10),
      expires_at: later(index ? -150 : 80),
      revoked: false,
    }));
    await page.route(`${environment}/deployment-targets?*`, (r) =>
      r.fulfill({ json: { items: targets, next_cursor: null } }),
    );
    await page.route(`${environment}/deployment-runners?*`, (r) =>
      r.fulfill({ json: { items: runners, next_cursor: null } }),
    );
    await open(page, "Clusters");
    await expect(page.locator(".resource-cards li").first()).toContainText(
      "Runner online",
    );
    await shot("88-clusters-targets");
    await page
      .getByRole("button", { name: "local-docker", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "local-docker", exact: true }),
    ).toBeVisible();
    await shot("95-clusters-target", { end: ".page-content" });
    await page.getByRole("button", { name: "Back to Clusters" }).click();
    await page.getByRole("tab", { name: "Runners" }).click();
    await expect(
      page.getByRole("table", { name: "Runners" }).locator(".resource-row"),
    ).toHaveCount(2);
    await shot("89-clusters-runners");
    await page.route(`${environment}/deployment-plans?*`, (r) =>
      r.fulfill({
        json: {
          items: [
            ["66666666-6666-4666-8666-666666666661", 95, "scale_workers"],
            ["66666666-6666-4666-8666-666666666662", 540, "update"],
          ].map(([id, seconds, intent]) => ({
            id,
            scope,
            target_id: targets[0].id,
            target_revision: 1,
            deployment_id: "33333333-3333-4333-8333-333333333333",
            deployment_revision: 3,
            adapter: "docker-compose",
            adapter_version: "1",
            intent,
            observation_id: "55555555-5555-4555-8555-555555555555",
            observation_digest: "b".repeat(64),
            steps: [],
            risks: ["worker_drain", "service_interruption"],
            created_at: later(-60),
            expires_at: later(seconds as number),
            digest: "c".repeat(64),
          })),
          next_cursor: null,
        },
      }),
    );
    await page.route(`${environment}/deployment-plans/*/approval`, (r) =>
      r.fulfill({ json: null }),
    );
    // A long deployment name: the change wraps inside its row.
    const deployment = "weave-workers-production-eu-west-reporting";
    await page.route(`${environment}/deployments?*`, (r) =>
      r.fulfill({
        json: {
          items: [
            {
              id: "33333333-3333-4333-8333-333333333333",
              target_id: targets[0].id,
              name: deployment,
              ownership: "managed",
              components: [],
              scope,
              revision: 3,
              created_at: "2026-10-03T10:00:00Z",
            },
          ],
          next_cursor: null,
        },
      }),
    );
    await page.getByRole("tab", { name: /^Approvals/ }).click();
    await expect(
      page
        .getByRole("table", { name: "Plans waiting for an approval" })
        .locator(".resource-row"),
    ).toHaveCount(2);
    await expect(page.getByText(`Scale workers · ${deployment}`)).toBeVisible();
    await shot("90-clusters-approvals");
  },
  // Clusters › Add target › Kubernetes: the chooser, the connect wizard as it
  // waits, once the cluster has connected, with an invalid name, and the
  // whole form on a phone.
  async "206-210-kubernetes-connect"({ page, shot, size }) {
    await connected(page, {
      capabilities: ["deployment.read", "deployment.plan", "target.manage"],
    });
    const scope = {
      tenant_id: "tenant",
      project_id: "project",
      environment_id: "development",
    };
    const target = {
      id: "11111111-1111-4111-8111-111111111111",
      name: "kind-weave-test",
      adapter: "kubernetes",
      external_identity: "6f1c7e1a-4b55-4a8e-9a7e-0d6c1f0a2b3c",
      boundary: "weave-workers",
      runner_principal_id: "44444444-4444-4444-8444-444444444444",
      capabilities: ["observe", "update", "scale_workers", "restart_workers"],
      approval_policy: { distinct_approver: false },
      scope,
      revision: 1,
      disabled: false,
      created_at: "2026-11-19T11:59:00Z",
    };
    const later = (seconds: number) =>
      new Date(Date.now() + seconds * 1000).toISOString();
    // The cluster connects once the wizard has looked for it.
    let joined = false;
    await page.route(`${environment}/deployment-targets?*`, (r) =>
      r.fulfill({ json: { items: joined ? [target] : [], next_cursor: null } }),
    );
    await page.route(`${environment}/deployment-runners?*`, (r) =>
      r.fulfill({
        json: {
          items: joined
            ? [
                {
                  id: "71111111-7777-4777-8777-777777777777",
                  principal_id: "55555555-5555-4555-8555-555555555555",
                  target_id: target.id,
                  adapter: "kubernetes",
                  adapter_version: "2",
                  capabilities: target.capabilities,
                  last_seen: later(-5),
                  expires_at: later(3600),
                  revoked: false,
                },
              ]
            : [],
          next_cursor: null,
        },
      }),
    );
    await page.route(`${environment}/deployment-observations?*`, (r) =>
      r.fulfill({
        json: {
          items: joined
            ? [
                {
                  id: "91111111-9999-4999-8999-999999999999",
                  target_id: target.id,
                  target_revision: 1,
                  observed_at: later(-12),
                  expires_at: later(3600),
                  digest: "sha256:0",
                  resources: [],
                  complete: true,
                  settled: true,
                },
              ]
            : [],
          next_cursor: null,
        },
      }),
    );
    await open(page, "Clusters");
    await page.getByRole("button", { name: "Add target" }).click();
    await expect(
      page.getByRole("button", { name: "Connect a cluster" }),
    ).toBeVisible();
    await shot("206-kubernetes-chooser");
    const looked = page.waitForResponse((r) =>
      r.url().includes("/deployment-targets?"),
    );
    await page.getByRole("button", { name: "Connect a cluster" }).click();
    await looked;
    const status = page.getByRole("complementary", {
      name: "What Studio sees",
    });
    await expect(status.getByRole("status")).toContainText(
      "Waiting for the cluster",
    );
    await shot("207-kubernetes-connect-waiting");
    if (size.tag === "360x740")
      await shot("210-kubernetes-connect-360", { end: ".page-content" });
    joined = true;
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect(status.getByRole("status")).toContainText("Cluster connected");
    await shot("208-kubernetes-connect-connected");
    await page
      .getByRole("textbox", { name: "Cluster name" })
      .fill("Weave_Test");
    await expect(status.getByRole("status")).toContainText("Not looking yet");
    await shot("209-kubernetes-connect-invalid");
  },
  async connections({ page, shot }) {
    const state: ConnectionsState = {
      bindable: {
        [PRODUCTION]: [
          connectionBindable(1),
          connectionBindable(2, { endpoint_origin: "http://legacy.acme.test" }),
        ],
      },
      tests: {
        [connectionRevision(2)]: {
          ok: false,
          code: "failed",
          reason: "unauthorized",
        },
      },
      sideEffect: "non_idempotent",
    };
    await page.clock.install();
    const { details } = await openConnected(
      page,
      state,
      crmWorkflow(
        {},
        { with: { object: { customerId: { literal: "c-1042" } } } },
      ),
    );
    const created: { id: string; body: Record<string, unknown> }[] = [];
    await routeConnectionForm(page, state, created);
    await routeStepTests(page, {
      starts: [{ status: 202, json: stepTestAccepted }],
      views: [stepTestView(), stepTestSucceeded({ name: "Ana", open: 2 })],
    });
    const options = page
      .getByRole("listbox", { name: "Connection options" })
      .getByRole("option");
    await details.open("crm-lookup");
    await connectionSelect(details).click();
    await expect(
      options.filter({ hasText: "Create connection" }),
    ).toBeVisible();
    await shot("192-connection-choices");
    // The shot parks the pointer, which closes the list: open it again.
    if (!(await options.first().isVisible()))
      await connectionSelect(details).click();
    await options.filter({ hasText: /^acme-crm-1/ }).click();
    await expect(details.field("connection")).toContainText("Tested just now");
    await page.clock.fastForward("02:00");
    await expect(details.field("connection")).toContainText("Tested 2 min ago");
    await shot("193-connection-tested");
    await connectionSelect(details).click();
    await options.filter({ hasText: /^acme-crm-2/ }).click();
    await expect(details.field("connection")).toContainText("Test failed");
    await shot("194-connection-test-failed");
    await connectionSelect(details).click();
    await options.filter({ hasText: "Create connection" }).click();
    const form = page.getByRole("dialog", {
      name: "New API connection",
      exact: true,
    });
    await expect(form.getByLabel("API address", { exact: true })).toBeVisible();
    await shot("195-connection-sheet", { tabs: 2 });
    await page.keyboard.press("Escape");
    await expect(form).toHaveCount(0);
    await connectionSelect(details).click();
    await options.filter({ hasText: /^acme-crm-1/ }).click();
    await expect(details.field("connection")).toContainText("Tested");
    const item = await executeStepIn(details, "Production");
    await expect(item).toBeVisible();
    await shot("196-execute-in-environment");
    // The shot closes the menu: open it again.
    if (!(await item.isVisible()))
      await (await executeStepIn(details, "Production")).click();
    else await item.click();
    const question = page.getByRole("alertdialog", {
      name: "Execute crm-lookup in Production?",
    });
    await expect(question).toBeVisible();
    await shot("197-execute-confirmation", { tabs: 2 });
    await question.getByRole("button", { name: "Run it" }).click();
    const output = await showOutput(details);
    await expect(output).toContainText("From Production · run");
    await shot("198-real-result");
  },
  async "activation-triggers"({ page, shot }) {
    // The dialog's Triggers step: a new webhook, a new Kafka trigger on its
    // connection, an earlier version's webhook left behind; then, after
    // Activate, the rows that failed with Retry.
    await activationPlatform(page);
    const failed = (r: Route) =>
      r.fulfill({
        status: 500,
        json: {
          code: "WV-INTERNAL",
          message: "The platform couldn't store it.",
        },
      });
    await page.route("**/environments/development/triggers?*", (r) =>
      r.fulfill({
        json: {
          items: [
            {
              id: "w-old",
              name: "orders-old",
              kind: "run",
              activation_id: "activation-old",
              secret_ref: "orders-signing",
              payload_schema: { type: "object" },
              max_body_bytes: 1048576,
              tolerance_seconds: 300,
              principal_id: "p-1",
              disabled: false,
              revision: 3,
            },
          ],
          next_cursor: null,
        },
      }),
    );
    await page.route("**/environments/development/triggers", failed);
    await page.route("**/environments/development/broker-triggers", failed);
    for (const list of ["broker-triggers", "schedules", "provider-sources"])
      await page.route(`**/environments/development/${list}?*`, (r) =>
        r.fulfill({ json: { items: [], next_cursor: null } }),
      );
    await page.route(
      "**/environments/development/bindable-connections?*",
      (r) =>
        r.fulfill({
          json: {
            items: [
              {
                connection_id: "33333333-3333-4333-8333-333333333333",
                revision_id: activationRevision,
                name: "pets",
                connector: "weave-http@2.0.0",
                enabled: true,
              },
              {
                connection_id: "66666666-6666-4666-8666-666666666666",
                revision_id: "55555555-5555-4555-8555-555555555555",
                name: "orders-kafka",
                connector: "weave-kafka@1.0.0",
                enabled: true,
              },
            ],
            next_cursor: null,
          },
        }),
    );
    activationsOf(page).items.push({
      id: "activation-old",
      name: "pets",
      revision: 1,
      retired: false,
      request: { version_id: "22222222-2222-4222-8222-222222222222" },
    });
    await page.route("**/projects/project/workflows?*", (r) =>
      r.fulfill({
        json: {
          items: [
            { id: activationVersion, name: "pets", version: "1.0.0" },
            {
              id: "22222222-2222-4222-8222-222222222222",
              name: "pets",
              version: "0.9.0",
            },
          ],
          next_cursor: null,
        },
      }),
    );
    await useNewEditor(page);
    await page.reload();
    await page.getByLabel("Choose a workflow file").setInputFiles([
      {
        name: "pets.yaml",
        mimeType: "application/yaml",
        buffer: Buffer.from(TRIGGER_WORKFLOW),
      },
      {
        name: "pets.canvas.json",
        mimeType: "application/json",
        buffer: Buffer.from(
          JSON.stringify({
            schemaVersion: 2,
            kind: "weave.studio/canvas",
            triggers: [
              {
                id: "trigger-1b2c3d4e",
                kind: "webhook",
                name: "orders-in",
                secretRef: "orders-signing",
              },
              {
                id: "trigger-3d4e5f6a",
                kind: "broker",
                name: "orders",
                clusterId: "orders-cluster",
                topic: "orders",
                deadLetterPolicy: "receipt",
              },
            ],
          }),
        ),
      },
    ]);
    await expect(page.locator(".editor-bar")).toBeVisible();
    await command(page, "Publish…");
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Publish version" })
      .click();
    await command(page, "Activate…");
    const dialog = page.getByRole("dialog");
    const rows = dialog.getByRole("list", { name: "Triggers" });
    await expect(rows.getByRole("listitem")).toHaveCount(3);
    await shot("220-activation-triggers", { end: ".modal-panel" });
    await dialog
      .getByRole("button", { name: "Activate version", exact: true })
      .click();
    await expect(rows.getByRole("button", { name: "Retry" })).toHaveCount(2);
    await shot("221-activation-triggers-retry", { end: ".modal-panel" });
  },
  async "webhook-listening"({ page, shot }) {
    // A webhook's step details, connected with test calls on: Listen for test
    // event, then the test URL with its signed cURL while the tile pulses.
    await openConnected(page, {
      bindable: { [PRODUCTION]: [] },
      capabilities: [
        ...allCapabilities,
        "compile",
        "step.test",
        "trigger.manage",
      ],
    });
    await routeStepTests(page, { starts: [], views: [] });
    await page.route("**/environments/*/test-activations", (r) =>
      r.fulfill({
        status: 201,
        json: {
          id: "ta-1",
          activation_id: "a7a7a7a7-1111-4222-8333-444455556666",
          artifact_digest: "a".repeat(64),
          side_effect: "read_only",
          expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
        },
      }),
    );
    await page.route("**/environments/*/test-activations/*/listen", (r) =>
      r.fulfill({
        json: {
          test_url: "https://platform.test/hooks/test/7c1d",
          expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
        },
      }),
    );
    await page.route("**/environments/*/run-summaries**", (r) =>
      new URL(r.request().url()).searchParams.get("activation_id")
        ? r.fulfill({ json: { items: [], next_cursor: null } })
        : r.fallback(),
    );
    await page.getByLabel("Choose a workflow file").setInputFiles([
      crmWorkflow(),
      {
        name: "order-intake.canvas.json",
        mimeType: "application/json",
        buffer: Buffer.from(
          JSON.stringify({
            schemaVersion: 2,
            kind: "weave.studio/canvas",
            triggers: [
              {
                id: "trigger-1b2c3d4e",
                kind: "webhook",
                name: "orders-in",
                secretRef: "orders-signing",
                testSecretRef: "orders-test",
              },
            ],
          }),
        ),
      },
    ]);
    await expect(page.locator(".editor-bar")).toBeVisible();
    const show = page.getByRole("button", { name: "Show canvas", exact: true });
    if (await show.isVisible()) await show.click();
    await page
      .locator('.tile-node[data-tile="$trigger:trigger-1b2c3d4e"] .tile-body')
      .dblclick();
    const details = page.getByRole("dialog", {
      name: "Step details: Webhook trigger",
      exact: true,
    });
    await expect(details).toBeVisible();
    await shot("222-webhook-step-details");
    await details
      .locator(".sd-actions")
      .getByRole("button", { name: "Listen for test event", exact: true })
      .click();
    await expect(
      details.getByRole("textbox", { name: "Make a POST request to:" }),
    ).toBeVisible();
    await shot("223-webhook-listening");
  },
  async "connections-policy-off"({ page, shot }) {
    const { details } = await openConnected(
      page,
      {
        bindable: { [PRODUCTION]: [connectionBindable(1)] },
        policy: { [PRODUCTION]: "disabled" },
      },
      crmWorkflow(
        {},
        { with: { object: { customerId: { literal: "c-1042" } } } },
      ),
    );
    await details.open("crm-lookup");
    const item = await executeStepIn(details, "Production");
    await expect(item).toContainText("Test calls are off in Production.");
    await shot("199-execute-policy-off");
  },
  async "execute-release-running"({ page, shot }) {
    await page.clock.install();
    const details = await connectedCrm(page, {
      starts: [
        {
          status: 422,
          json: {
            code: "WV-STEPTEST-RELEASE",
            message: "WV-STEPTEST-RELEASE.",
            result: {
              choices: {
                "weave-http@2.0.0": [
                  { id: "r-old", label: "weave-http 2.0.0 (image a1b2)" },
                  { id: "r-new", label: "weave-http 2.0.0 (image c3d4)" },
                ],
              },
            },
          },
        },
        { status: 202, json: stepTestAccepted },
      ],
      // The step test keeps running.
      views: [stepTestView()],
    });
    await (await executeStepIn(details, "Production")).click();
    const question = page.getByRole("alertdialog", {
      name: "Choose a release",
    });
    await expect(question).toBeVisible();
    await shot("200-execute-release-choice", { tabs: 2 });
    await question.getByRole("button", { name: "Run it" }).click();
    const output = await showOutput(details);
    await page.clock.runFor("00:12");
    // The clock keeps running during the shots: at least 12 s by now.
    await expect(output).toContainText(
      /Executing crm-lookup in Production · (1[2-9]|[2-9]\d) s/,
    );
    await shot("201-execute-running");
    await details.close();
    await expect(
      page.locator('.tile-node[data-tile="crm-lookup"] .tile-shape'),
    ).toHaveClass(/\blive\b/);
    await shot("202-execute-running-canvas");
  },
  async "execute-failed"({ page, shot }) {
    const details = await connectedCrm(page, {
      starts: [{ status: 202, json: stepTestAccepted }],
      views: [
        stepTestView({
          status: "failed",
          error: {
            code: "WV-STEP-HTTP_STATUS",
            message: "The step failed: HTTP_STATUS.",
          },
          ended_at: "2026-11-17T10:00:02Z",
        }),
      ],
    });
    await (await executeStepIn(details, "Production")).click();
    const output = await showOutput(details);
    await expect(output).toContainText(
      "crm-lookup failed in Production: HTTP_STATUS.",
    );
    await shot("203-execute-failed");
  },
  async "execute-timed-out"({ page, shot }) {
    const details = await connectedCrm(page, {
      starts: [{ status: 202, json: stepTestAccepted }],
      views: [
        stepTestView({
          status: "timed_out",
          ended_at: "2026-11-17T10:00:30Z",
        }),
      ],
    });
    await (await executeStepIn(details, "Production")).click();
    const output = await showOutput(details);
    await expect(output).toContainText(
      "crm-lookup didn't finish in Production within 30 s.",
    );
    await shot("204-execute-timed-out");
  },
  async "execute-canceled"({ page, shot }) {
    const details = await connectedCrm(page, {
      starts: [{ status: 202, json: stepTestAccepted }],
      views: [
        stepTestView({
          status: "cancelled",
          ended_at: "2026-11-17T10:00:04Z",
        }),
      ],
    });
    await (await executeStepIn(details, "Production")).click();
    const output = await showOutput(details);
    await expect(output).toContainText("Canceled.");
    await shot("205-execute-canceled");
  },
  async "runs-tab"({ page, shot }) {
    const { runs } = await openRunsTab(page);
    await chooseRun(page, runs, RUN_IDS.failed);
    await shot("184-runs-failed");
    await chooseRun(page, runs, RUN_IDS.older);
    await expect(runs.canvas.locator(".run-banner")).toBeVisible();
    await shot("185-runs-older-banner");
    await chooseRun(page, runs, RUN_IDS.failed);
    const details = new StepDetailsPage(page);
    await details.openWithKeyboard("fetch");
    await showRunPane(details, "Output");
    await shot("186-runs-step-output", { tabs: 0 });
    await details.dialog
      .locator('[data-region="output"]')
      .getByRole("button", { name: "Step logs" })
      .click();
    await expect(details.dialog).toContainText(
      "Logs aren't available from this platform yet.",
    );
    await shot("188-runs-step-logs", { tabs: 0 });
    await details.close();
    await details.openWithKeyboard("send");
    await showRunPane(details, "Input");
    await expect(
      details.dialog.locator('[data-region="input"] .pane-received'),
    ).toBeVisible();
    await shot("187-runs-step-received", { tabs: 0 });
  },
  async "runs-debug"({ page, shot }) {
    test.skip(!hasPython, "Execute runs on the Studio host's Python.");
    const runs = await openDebugRuns(page);
    await chooseRun(page, runs, RUN_IDS.failed);
    await runs.canvas.getByRole("button", { name: "Debug in editor" }).click();
    const details = new StepDetailsPage(page);
    await expect(details.dialogFor("send")).toBeVisible();
    await showRunPane(details, "Output");
    await expect(details.dialog.locator(".pane-run-stopped")).toBeVisible();
    await shot("190-runs-debug-stopped", { tabs: 0 });
    await page.locator(".toast-dismiss").click();
    await details.close();
    await showView(page, "Runs");
    await chooseRun(page, runs, RUN_IDS.failed);
    await runs.canvas.getByRole("button", { name: "Debug in editor" }).click();
    await expect(
      page.getByRole("dialog", {
        name: "Use run 1c0d7f8a's data as test data?",
      }),
    ).toBeVisible();
    await shot("189-runs-merge-question", { tabs: 2 });
  },
  async "operate-debug"({ page, shot }) {
    await openRunsTab(page);
    await page.goto(`/operate/runs/${RUN_IDS.failed}`);
    const detail = page.locator(".record-detail");
    await expect(
      detail.getByRole("button", { name: "Debug in editor" }),
    ).toBeVisible();
    await shot("191-operate-debug-button");
  },
  // Operate › Logs: entries across runs from the last hour, Warning and up;
  // on a narrow screen the filters fold behind their summary.
  async "operate-logs"({ page, shot, size }) {
    await connected(page, {
      capabilities: [...allCapabilities, "status.read"],
      environmentName: "local",
    });
    await page.route(`${environment}/execution-logs?*`, (r) =>
      r.fulfill({ json: { items: tourAcrossLogs(), next_cursor: "older" } }),
    );
    await open(page, "Logs");
    await expect(
      page
        .getByRole("table", { name: "Log entries" })
        .locator(".entry:not(.head)"),
    ).toHaveCount(5);
    await shot("192-logs-page", { end: ".page-content" });
    if (size.width < 768) {
      await page.getByRole("button", { name: "Change filters" }).click();
      await expect(page.getByLabel("Time", { exact: true })).toBeFocused();
      await shot("193-logs-filters", { end: ".page-content" });
    }
  },
  // Operate › Alerts: two alerts firing, one of them critical, then the rule
  // editor with Preview's answer beside the fields or below them.
  async alerts({ page, shot }) {
    await alertsPlatform(page);
    await expect(
      page.getByRole("table", { name: "Firing alerts" }),
    ).toBeVisible();
    await shot("240-alerts-firing", { end: ".page-content" });
    await page.getByRole("tab", { name: /^Rules/ }).click();
    await page
      .getByRole("button", { name: "Edit Run failure rate above 10 %" })
      .click();
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(page.locator(".preview-result")).toContainText("No data");
    await shot("241-alerts-rule-editor", { end: ".page-content" });
  },
  // A channel's sheet before any outside domain is allowed.
  async "alerts-channel"({ page, shot }) {
    await alertsPlatform(page, {
      path: "/operate/alerts?tab=channels",
      answers: {
        settings: {
          recipient_domains: [],
          approval_channel_ids: [],
          revision: 0,
        },
      },
    });
    await page.getByRole("button", { name: "Edit Platform team" }).click();
    await expect(page.getByRole("dialog")).toContainText(
      "Outside addresses can't be used in local yet.",
    );
    await shot("242-alerts-channel-no-domain", { end: ".modal-panel" });
  },
  // Settings › Administration, every section with its access.
  async administration({ page, shot }) {
    await alertsPlatform(page, {
      capabilities: administrator,
      path: "/settings/administration",
    });
    await expect(
      page.getByRole("region", { name: "Platform", exact: true }),
    ).toContainText("0.1.0a17");
    await shot("243-administration", { end: ".page-content" });
  },
  // Operate › Logs › Container logs: a snapshot of what the worker containers
  // printed; then a member that restarted beside one the runner couldn't read.
  async "container-logs"({ page, shot }) {
    await page.clock.install({ time: new Date("2026-11-19T10:54:05Z") });
    await connected(page, {
      capabilities: [
        ...allCapabilities,
        "deployment.read",
        "deployment_log.read",
      ],
      environmentName: "local",
    });
    const target = "5e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a4b";
    const [first, second] = [
      "weave-worker-7c9f-x2k4",
      "weave-worker-7c9f-p8sd",
    ];
    const line = (at: string, stream: string, text: string) => ({
      at: `2026-11-19T${at}Z`,
      stream,
      text,
    });
    const lines = {
      [first]: [
        line("10:41:52", "stdout", `Worker ${first} ready: 4 slots`),
        line("10:41:58", "stdout", "Claimed task fetch for run 1c0d7f8a"),
        line("10:42:01", "stderr", "WARN smtp-relay answered 550"),
        line("10:42:01", "stdout", "Reported failure SMTP_REJECTED"),
      ],
      [second]: [
        line("10:40:11", "stdout", `Worker ${second} ready: 4 slots`),
        line("10:53:48", "stdout", "Claimed task fetch for run 8d2c6a1f"),
      ],
    };
    const snapshot = (members: Record<string, unknown>[]) => ({
      id: "3f4a5b6c-7d8e-4f90-a1b2-c3d4e5f6a7b8",
      target_id: target,
      component: "weave-worker",
      requested_members: [first, second],
      since_seconds: 900,
      tail_lines: 200,
      state: "ready",
      created_at: "2026-11-19T10:54:04Z",
      expires_at: "2026-11-19T11:54:04Z",
      read_at: "2026-11-19T10:54:05Z",
      members,
      truncated: members.length < 2,
      failure: null,
    });
    let created = snapshot([
      { member: first, lines: lines[first], restarts: 0, previous_lines: 0 },
      { member: second, lines: lines[second], restarts: 0, previous_lines: 0 },
    ]);
    await page.route(`${environment}/deployment-targets?*`, (r) =>
      r.fulfill({
        json: {
          items: [
            {
              id: target,
              name: "local-docker",
              capabilities: ["observe", "read_logs"],
              disabled: false,
            },
          ],
          next_cursor: null,
        },
      }),
    );
    await page.route(`${environment}/deployment-runners?*`, (r) =>
      r.fulfill({
        json: {
          items: [
            {
              target_id: target,
              capabilities: ["observe", "read_logs"],
              last_seen: "2026-11-19T10:54:00Z",
              expires_at: "2026-11-19T10:55:30Z",
              revoked: false,
            },
          ],
          next_cursor: null,
        },
      }),
    );
    await page.route(`${environment}/deployment-observations?*`, (r) =>
      r.fulfill({
        json: {
          items: [
            {
              target_id: target,
              observed_at: "2026-11-19T10:50:00Z",
              complete: true,
              resources: [
                {
                  name: "weave-worker",
                  kind: "worker",
                  members: [{ host: first }, { host: second }],
                },
              ],
            },
          ],
          next_cursor: null,
        },
      }),
    );
    await page.route(`${environment}/deployment-log-requests`, (r) =>
      r.fulfill({ status: 201, json: created }),
    );
    await open(page, "Logs");
    await page.getByRole("tab", { name: "Container logs" }).click();
    await page
      .locator(".fetchbar")
      .getByRole("button", { name: "Fetch logs" })
      .click();
    await expect(
      page.getByRole("region", { name: second }).locator(".line"),
    ).toHaveCount(2);
    await shot("260-container-logs-snapshot", { end: ".page-content" });
    created = snapshot([
      {
        member: first,
        lines: lines[first],
        restarts: 3,
        previous_lines: 1,
      },
    ]);
    await page
      .locator(".fetchbar")
      .getByRole("button", { name: "Fetch logs" })
      .click();
    await expect(
      page.getByRole("region", { name: first }).locator(".restart"),
    ).toBeVisible();
    await expect(page.getByRole("region", { name: second })).toContainText(
      "Weave couldn't read this member's logs.",
    );
    await shot("261-container-logs-restarted-and-unread", {
      end: ".page-content",
    });
  },
  // Transactions in Operate: the runs that need attention, what a run's
  // transactions did, the inbox's band with a case, a transaction in doubt with
  // its decisions, one of them filled in, and the Overview's counts.
  async "operate-transactions"({ page, shot }) {
    await transactionsPlatform(page, { capabilities: reconciler });
    await page.goto("/operate/runs?transaction_state=in_doubt");
    await expect(
      page.getByRole("table", { name: "Runs" }).locator(".run-row"),
    ).toHaveCount(4);
    await shot("270-runs-needs-attention", { end: ".page-content" });
    await page.goto(`/operate/runs/${transactionRuns.loop}`);
    const section = page.getByRole("region", { name: "Transactions" });
    await expect(section.locator(".txn-summary")).toBeVisible();
    await section.scrollIntoViewIfNeeded();
    await shot("271-run-transactions", {
      end: ".record-detail, .page-content",
    });
    await page.goto("/operate/incidents");
    await expect(
      page.getByRole("region", { name: "High priority" }).locator(".case-head"),
    ).toBeVisible();
    await shot("272-incidents-in-doubt", { end: ".page-content" });
    await page.goto(
      `/operate/incidents?incident=${transactionIncidents.called}`,
    );
    const offers = page.getByRole("region", { name: "Resolve this incident" });
    await expect(offers.getByRole("button")).toHaveCount(3);
    await shot("273-incident-in-doubt", {
      end: ".record-detail, .page-content",
    });
    await offers.getByRole("button", { name: "Mark as reconciled" }).click();
    const dialog = page.getByRole("dialog", { name: "Mark as reconciled" });
    await dialog.getByRole("radio", { name: /^Undone/ }).check();
    await dialog.getByRole("checkbox").first().check();
    await shot("274-mark-as-reconciled", { end: ".modal-panel" });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await page.goto("/operate/overview");
    const panel = page.getByRole("article", { name: "Transactions" });
    await expect(panel.locator("dd")).toHaveText(["4", "1"]);
    await panel.scrollIntoViewIfNeeded();
    await shot("275-overview-transactions", { end: ".page-content" });
  },
  // A run's Logs section, after its Steps: every level, newest at the bottom.
  async "run-logs"({ page, shot }) {
    await openRunsTab(page, {
      logs: tourRunLogs(),
      // The run detail's own reads, which the Runs tab's platform leaves out.
      before: async () => {
        await page.route("**/environments/*/runs/*/lifecycle", (r) =>
          r.fulfill({ json: { archived: false, purged: false, revision: 1 } }),
        );
        await page.route("**/environments/*/runs/*/history?*", (r) =>
          r.fulfill({ json: { events: [], next_cursor: null } }),
        );
      },
    });
    await page.goto(`/operate/runs/${RUN_IDS.failed}`);
    const logs = page.getByRole("region", { name: "Logs", exact: true });
    await expect(logs.locator(".entry:not(.head)")).toHaveCount(5);
    await logs.scrollIntoViewIfNeeded();
    await shot("194-run-logs", { end: ".record-detail, .page-content" });
  },
  async "loop-frame"({ page, shot }) {
    await openWorkflow(page, LOOP_WORKFLOW);
    await expect(
      page.locator('.canvas-v2 .loop-frame[data-frame="orders"]'),
    ).toBeVisible();
    await shot("230-loop-frame");
  },
  async "loop-input"({ page, shot }) {
    await hostScope(page);
    await openWorkflow(page, LOOP_WORKFLOW);
    const details = new StepDetailsPage(page);
    await details.openWithKeyboard("send");
    const tabs = details.dialog
      .getByRole("tablist", { name: "Step details panes" })
      .getByRole("tab", { name: "Input" });
    if (await tabs.count()) await tabs.click();
    const pane = details.dialog.locator("weave-input-pane");
    await expect(pane.getByLabel("Input source")).toHaveValue("item");
    await shot("231-loop-input", { tabs: 0 });
  },
  async "loop-run"({ page, shot }) {
    test.skip(!hasPython, "Execute runs on the Studio host's Python.");
    await openExecuteWorkflow(page, LOOP_WORKFLOW, async (p) => {
      await withLanguageFeatures(p, [
        "text.concat",
        "text.join",
        "flow.forEach",
      ]);
    });
    await page
      .locator(".editor-bar")
      .getByRole("button", { name: "Execute workflow" })
      .click();
    await expect(
      page.locator('.canvas-v2 .frame-run[data-tone="done"]'),
    ).toHaveText("· 3 of 3");
    // The run frames the loop: on a phone the trigger, the first Tab stop, is off-screen.
    await shot("232-loop-run", { tabs: 0 });
  },
  async "loop-recorded"({ page, shot }) {
    // The recorded loop: three items, the second failed at send.
    const base = runFixture("loop");
    const state = base.view["state"] as Record<string, unknown>;
    const run = {
      ...base,
      view: {
        ...base.view,
        state: { ...state, loops: { orders: { owner: "orders", count: 3 } } },
      },
    };
    // The runs belong to invoice-approval 1.3.0: the loop is that version here.
    const workflow = {
      ...parse(LOOP_SOURCE),
      metadata: { name: "invoice-approval", version: "1.3.0" },
    };
    const opened = await openRunsTab(page, {
      runs: [run],
      workflow,
      before: async () => {
        await page.route("**/projects/*/workflows/*/export", (route) =>
          route.fulfill({ json: { id: run.versionId, document: workflow } }),
        );
      },
    });
    await opened.runs.row(RUN_IDS.loop).click();
    await expect(
      page
        .locator('.item-chip-spot[data-chip="orders"]')
        .getByRole("button", { name: /Choose an item$/ }),
    ).toHaveAccessibleName("Item 2 of 3, Failed. Choose an item");
    await shot("233-loop-recorded");
  },
  // Settings › On error on a step that continues with error output, with
  // Result on error under it.
  async "error-settings"({ page, shot }) {
    await openErrorWorkflow(page);
    const details = new StepDetailsPage(page);
    await details.openWithKeyboard("submit");
    await showParameters(page, details.dialog);
    await details.tab("Settings").click();
    const field = details.field("onError");
    await expect(field.getByRole("combobox", { name: "On error" })).toHaveValue(
      "Continue with error output",
    );
    await field.scrollIntoViewIfNeeded();
    await shot("234-error-settings", { tabs: 0 });
  },
  // The canvas: review's empty error path with its slot, submit's with a step.
  async "error-lane"({ page, shot }) {
    const canvas = await openErrorWorkflow(page);
    await expect(
      canvas.insertTarget("Add a step to the error path of review"),
    ).toBeAttached();
    await expect(canvas.tile("notify-team")).toBeAttached();
    await leaveCanvas(page);
    await shot("235-error-lane", { tabs: 0 });
  },
  // Simulate a failure, then the Output pane's banner for it.
  async "error-dialog"({ page, shot }) {
    await openErrorWorkflow(page);
    const details = new StepDetailsPage(page);
    await details.openWithKeyboard("submit");
    const { pane, dialog } = await simulateFailure(
      page,
      details,
      "REQUEST_REFUSED",
    );
    await shot("236-simulate-failure", { tabs: 2 });
    await dialog.getByRole("button", { name: "Simulate failure" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(pane.locator("weave-failure-banner")).toBeVisible();
    await shot("237-failure-banner", { tabs: 0 });
  },
  // Execute workflow with that failure: submit failed and continued, its
  // error path ran, and the run log says so.
  async "error-run"({ page, shot, size }) {
    test.skip(!hasPython, "Execute runs on the Studio host's Python.");
    // At 500 px of height or less the run log leaves the canvas a strip
    // under its View menu, whatever the workflow (an open point).
    only(size, "360x740", "768x1024", "1280x720", "1440x900", "1920x1080");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openErrorWorkflow(page);
    await localAuthoring(page);
    const details = new StepDetailsPage(page);
    await details.openWithKeyboard("submit");
    const { dialog } = await simulateFailure(page, details, "REQUEST_REFUSED");
    await dialog.getByRole("button", { name: "Simulate failure" }).click();
    await details.close();
    await page
      .locator(".editor-bar")
      .getByRole("button", { name: "Execute workflow" })
      .click();
    const log = page.getByRole("region", { name: "Run log" });
    await expect(log.locator(".run-log-status")).toHaveText(
      /^Succeeded with errors/,
    );
    await expect(
      new CanvasPage(page).tile("submit").locator(".tile-badge"),
    ).toHaveAttribute("data-badge", "handled");
    await shot("238-error-run", { tabs: 0 });
  },
  // The Runs tab: a run that handled submit's failure, on its canvas.
  async "error-recorded"({ page, shot }) {
    const workflow = {
      ...parse(ERROR_SOURCE),
      metadata: { name: "invoice-approval", version: "1.3.0" },
    };
    const base = runFixture("succeeded");
    const state = base.view["state"] as Record<string, unknown>;
    const id = "4e2a91c7-5b7d-4e8f-9a0b-1c2d3e4f5a6b";
    const fact = (node_id: string, status: string, extra = {}) => ({
      ...base.facts[0],
      node_id,
      instance_key: "",
      iteration: [],
      kind: "transform",
      status,
      attempts: 1,
      error_code: null,
      ...extra,
    });
    const run = {
      summary: { ...base.summary, id, handled_errors: 1 },
      view: {
        ...base.view,
        id,
        state: {
          ...state,
          steps: {
            review: { output: { checked: true } },
            submit: {
              output: { code: "REQUEST_REFUSED" },
              error: {
                code: "REQUEST_REFUSED",
                message: "The service refused the request.",
                outcome: "failed",
                attempts: 1,
                instanceKey: "submit",
              },
            },
            "notify-team": { output: { code: "REQUEST_REFUSED" } },
            summarize: { output: "done" },
          },
        },
      },
      facts: [
        fact("review", "succeeded", { output: { checked: true } }),
        fact("submit", "failed", {
          error_code: "REQUEST_REFUSED",
          handled: "errorOutput",
          output: { code: "REQUEST_REFUSED" },
        }),
        fact("notify-team", "succeeded", {
          output: { code: "REQUEST_REFUSED" },
        }),
        fact("summarize", "succeeded", { output: "done" }),
      ],
      versionId: base.versionId,
    } as RunFixture;
    const opened = await openRunsTab(page, {
      runs: [run, runFixture("failed")],
      workflow,
      before: async () => {
        await page.route("**/projects/*/workflows/*/export", (route) =>
          route.fulfill({ json: { id: "version", document: workflow } }),
        );
      },
    });
    await opened.runs.row(id).click();
    await expect(
      new CanvasPage(page).tile("submit").locator(".tile-badge"),
    ).toHaveAttribute("data-badge", "handled");
    await shot("239-error-recorded", { tabs: 0 });
  },
  // Add a step › Flow on a platform with transactions: Transaction is listed.
  async "transaction-add"({ page, shot }) {
    await openConnectedMove(page, moveWorkflow(TRANSACTION_STEPS));
    const canvas = new CanvasPage(page);
    await canvas.insertTarget("Add a step after move").click();
    const panel = new AddStepPanel(page);
    await panel.option("Flow").click();
    await expect(panel.option("Transaction")).toContainText(
      "Run steps together; if one fails, undo what's done",
    );
    await shot("290-transaction-add", { tabs: 0 });
  },
  // The frame: how each step is undone, and the point of no return.
  async "transaction-frame"({ page, shot }) {
    await openConnectedMove(page, moveWorkflow(TRANSACTION_STEPS));
    const canvas = new CanvasPage(page);
    await expect(canvas.tile("hold").locator(".tile-undo")).toHaveText(
      "Reserved",
    );
    await expect(
      canvas.root.getByRole("img", {
        name: "Point of no return, after submit",
      }),
    ).toBeVisible();
    await leaveCanvas(page);
    await shot("291-transaction-frame", { tabs: 0 });
  },
  // Settings › How it's undone on a step that reserves.
  async "transaction-undo"({ page, shot }) {
    const details = await openConnectedMove(
      page,
      moveWorkflow(TRANSACTION_STEPS),
    );
    await openInside(details, "hold");
    await showParameters(page, details.dialog);
    await details.tab("Settings").click();
    const field = details.field("undo");
    await expect(
      field.getByRole("combobox", { name: "How it's undone" }),
    ).toHaveValue("Reserve, then confirm");
    await field.scrollIntoViewIfNeeded();
    await shot("292-transaction-undo", { tabs: 0 });
  },
  // Publishing a transaction that isn't safe: its problems with their fixes.
  async "transaction-publish"({ page, shot }) {
    await openConnectedMove(
      page,
      moveWorkflow(
        MOVE_HOLD() +
          moveStep("adjust", "target-system.add-quantity@1.0.0") +
          MOVE_SUBMIT +
          MOVE_ADD,
      ),
    );
    await command(page, "Publish…");
    const dialog = page.getByRole("dialog", {
      name: "Publish move-between-systems 1.0.0",
    });
    await expect(dialog).toContainText(
      "This transaction isn't safe to publish: 3 problems",
    );
    await shot("293-transaction-publish", { tabs: 2 });
  },
  // Execute workflow after submit failed: what was done is undone, in order.
  async "transaction-rollback"({ page, shot, size }) {
    test.skip(!hasPython, "Execute runs on the Studio host's Python.");
    // At 500 px of height or less the run log leaves the canvas a strip
    // under its View menu, whatever the workflow.
    only(size, "360x740", "768x1024", "1280x720", "1440x900", "1920x1080");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openMoveToExecute(page, moveWorkflow(TRANSACTION_STEPS), {
      errors: { submit: REFUSED_SUBMIT },
    });
    await executeMove(page);
    const canvas = new CanvasPage(page);
    await expect(canvas.tileBody("move").locator(".frame-state")).toHaveText(
      "Undone",
      { timeout: 30_000 },
    );
    await shot("294-transaction-rollback", { tabs: 0 });
  },
  // An undo that keeps failing: the transaction is in doubt.
  async "transaction-doubt"({ page, shot, size }) {
    test.skip(!hasPython, "Execute runs on the Studio host's Python.");
    only(size, "360x740", "768x1024", "1280x720", "1440x900", "1920x1080");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openMoveToExecute(page, moveWorkflow(TRANSACTION_STEPS), {
      errors: {
        submit: REFUSED_SUBMIT,
        "add#undo": { code: "UNAVAILABLE", outcome: "failed", attempts: 10 },
      },
    });
    await executeMove(page);
    const canvas = new CanvasPage(page);
    await expect(canvas.tileBody("move").locator(".frame-state")).toHaveText(
      "In doubt · action needed",
      { timeout: 30_000 },
    );
    await shot("295-transaction-doubt", { tabs: 0 });
  },
  // The Runs tab: a recorded run whose transaction is in doubt.
  async "transaction-runs"({ page, shot }) {
    const { runs } = await openTransactionRuns(page);
    const canvas = await chooseTransactionRun(
      page,
      runs,
      TRANSACTION_RUNS.doubt,
    );
    await expect(recordedFrame(canvas)).toHaveText("In doubt · action needed");
    await shot("296-transaction-runs", { tabs: 0 });
  },
  // A Text template beside a Transform: the text cursor and "Text template".
  async "text-template-canvas"({ page, shot, size }) {
    await withLanguageFeatures(page);
    await openStepFixture(page, TEXT_TEMPLATES);
    await fitCanvas(page);
    const canvas = new CanvasPage(page);
    // Below 768 px the whole workflow doesn't fit at a readable size: the
    // canvas pans to the Text template as the keyboard moves to it.
    if (size.width < 768) {
      await canvas.tileBody("transform-1").focus();
      await page.keyboard.press("ArrowRight");
      await expect(canvas.tileBody("text-template")).toBeFocused();
    }
    await expect(
      canvas.tile("text-template").locator(".tile-icon"),
    ).toHaveAttribute("data-icon", "textTemplate");
    await shot("297-text-template-canvas", { tabs: 0 });
  },
  // The Text template beside a Transform at 60 % (labels whole) and at 30 %
  // (labels hidden, the two icons tell the steps apart).
  async "text-template-zoom"({ page, shot, size }) {
    only(size, "1440x900", "1920x1080");
    await withLanguageFeatures(page);
    await openStepFixture(page, TEXT_TEMPLATES);
    const canvas = new CanvasPage(page);
    const zoomTo = async (percent: number) => {
      await canvas.root
        .getByRole("button", { name: /^Reset zoom to 100%/ })
        .click();
      while ((await canvas.zoomPercent()) > percent)
        await canvas.root.getByRole("button", { name: "Zoom out" }).click();
    };
    await zoomTo(60);
    await canvas.tileBody("text-template").focus();
    await expect(
      canvas.tile("text-template").locator(".tile-label span").first(),
    ).toHaveText("Text template");
    await shot("305-text-template-zoom-60", { tabs: 0 });
    await zoomTo(30);
    await shot("306-text-template-zoom-30", { tabs: 0 });
  },
  // Its step details: the template with a pill, "= Hello Ada" under it.
  async "text-template-details"({ page, shot }) {
    await withLanguageFeatures(page);
    const details = await openStepFixture(page, TEXT_TEMPLATES);
    await setTestInput(page, details, {
      Name: "Ada",
      Email: "ada@example.test",
    });
    await details.openWithKeyboard("text-template");
    await showParameters(page, details.dialog);
    await expect(
      details.field("value-text").locator(".param-line").first(),
    ).toHaveText("= Hello Ada");
    await shot("298-text-template-details", { tabs: 0 });
  },
  // The Text field while it is edited (Result panel), then at rest with a
  // dropped field and a joined list.
  async "text-template-joined"({ page, shot }) {
    await withLanguageFeatures(page);
    const details = await openStepFixture(page, TEXT_TEMPLATES);
    await setTestInput(page, details, {
      Name: "Ada",
      Email: "ada@example.test",
      Tags: ["gold", "vip"],
    });
    await details.openWithKeyboard("text-template");
    await showParameters(page, details.dialog);
    const field = details.field("value-text");
    await replaceFormula(
      page,
      field,
      'Hello {{ input.name }} {{ input.email }} {{ join(input.tags, ", ") }}',
    );
    await expect(
      field.getByRole("region", { name: "Result of Text" }),
    ).toContainText("Hello Ada ada@example.test gold, vip");
    await shot("303-text-template-editing", { tabs: 0 });
    await page.keyboard.press("Tab");
    await expect(field.locator(".param-line").first()).toHaveText(
      "= Hello Ada ada@example.test gold, vip",
    );
    await shot("304-text-template-joined", { tabs: 0 });
  },
  // A later step's data picker heads the Text template's group with its icon.
  async "text-template-picker"({ page, shot }) {
    await withLanguageFeatures(page);
    const details = await openStepFixture(page, TEXT_TEMPLATES);
    await details.openWithKeyboard("review");
    await showParameters(page, details.dialog);
    const title = details.field("title");
    await title.getByRole("button", { name: "Field menu for Title" }).click();
    await page.getByRole("menuitem", { name: "Use data…" }).click();
    await title.getByRole("combobox", { name: "Title" }).focus();
    await page.keyboard.press("ArrowDown");
    await expect(
      page
        .getByRole("listbox", { name: "Title suggestions" })
        .getByRole("group", { name: /^text-template/ })
        .locator(".ref-combo-group weave-icon"),
    ).toHaveAttribute("data-icon", "textTemplate");
    await shot("299-text-template-picker", { tabs: 0 });
  },
  // A URL placeholder that reads a Text template: its pill draws the text cursor.
  async "text-template-url-pill"({ page, shot, size }) {
    // Placeholders in the URL are built into the action by the Studio host.
    test.skip(!hasPython, "Needs the repository's Python environment.");
    // Below 600 px the path value's row is narrower than a long step ID's
    // pill, so its editor scrolls sideways whatever the pill's icon.
    only(size, "600x500", "768x1024", "1280x720", "1440x900", "1920x1080");
    await withLanguageFeatures(page);
    const details = await openStepFixture(page, TEXT_TEMPLATES, apiAuthoring);
    await addCommonStep(page, "Call an API", "Add a step after notify-team");
    await showParameters(page, details.dialog);
    const url = details.field("url");
    await url.getByRole("textbox", { name: "URL" }).fill("/greetings/{text}");
    const row = details.dialog.locator('[data-param="url.path.text"]');
    await row.getByRole("textbox").first().press("=");
    await expect(formulaText(row)).toBeFocused();
    await page.keyboard.insertText("steps.text-template.output");
    await page.keyboard.press("Tab");
    await expect(
      url.locator(
        '.param-url-view weave-ref-pill weave-icon[data-icon="textTemplate"]',
      ),
    ).toHaveCount(1);
    await shot("302-text-template-url-pill", { tabs: 0 });
  },
  // An older platform: {{ typed in a Title stays text, and the line says why.
  async "text-template-older-braces"({ page, shot }) {
    await withLanguageFeatures(page, []);
    const details = await openStepFixture(page, TEXT_TEMPLATES);
    await details.openWithKeyboard("review");
    await showParameters(page, details.dialog);
    const title = details.field("title");
    await title.getByRole("textbox", { name: "Title" }).focus();
    await page.keyboard.press("End");
    await page.keyboard.type(" {{ name");
    await expect(title.locator(".param-line").first()).toContainText(
      "Runs use this text as typed, braces included.",
    );
    await shot("300-text-template-older-braces", { tabs: 0 });
  },
  // An older platform: a saved template shows its formula and why there is
  // no result, on the line and in Result while it is edited.
  async "text-template-older-saved"({ page, shot }) {
    await withLanguageFeatures(page, []);
    const details = await openStepFixture(page, TEXT_TEMPLATES);
    await details.openWithKeyboard("notify-team");
    await showParameters(page, details.dialog);
    const title = details.field("title");
    await formulaText(title).click();
    await expect(title.locator(".formula-result-message code")).toHaveText(
      "concat",
    );
    await shot("301-text-template-older-saved", { tabs: 0 });
  },
  async "call-step"({ page, shot }) {
    const details = await openCallStep(page);
    await shot("224-call-step", { tabs: 0 });
    await workflowOptions(page, details);
    await shot("225-call-picker", { tabs: 0 });
  },
  async "called-by"({ page, shot }) {
    await openCalledBy(page);
    await shot("226-called-by", { tabs: 0 });
  },
  async "call-run-log"({ page, shot }) {
    test.skip(!hasPython, "Execute runs on the Studio host's Python.");
    await openCallRunLog(page, true);
    await shot("227-call-run-log");
  },
  async "call-run"({ page, shot }) {
    // The call continues with the result status when it fails: its run finished, the run it started failed.
    await openCallRun(page);
    await shot("228-call-child-run", { tabs: 0 });
  },
  async "call-limit"({ page, shot }) {
    // Each call reaches its own workflow: one more than a test runs.
    const steps = Array.from({ length: 51 }, (_, at) => ({
      id: `call-${at + 1}`,
      kind: "callWorkflow",
      uses: `workflow-${at + 1}@1.0.0`,
      mode: "wait",
      with: { literal: {} },
    }));
    const details = await openStepFixture(
      page,
      yamlFile(
        "many-calls.yaml",
        stringify({
          apiVersion: "weave/v1alpha1",
          kind: "Workflow",
          metadata: { name: "many-calls", version: "1.0.0" },
          spec: {
            inputSchema: { type: "object" },
            outputSchema: { type: "object" },
            steps,
            output: { literal: {} },
          },
        }),
      ),
      async (p) => {
        // The first one it calls is kept on this computer, with the input it takes.
        await p.addInitScript(
          (source) => {
            if (localStorage.getItem("local:weave.localDrafts.v1")) return;
            const savedAt = "2026-11-18T10:00:00Z";
            localStorage.setItem(
              "local:weave.localDrafts.v1",
              JSON.stringify([
                { id: "d-w1", name: "workflow-1", version: "1.0.0", savedAt },
              ]),
            );
            localStorage.setItem(
              "local:weave.localDraft.d-w1",
              JSON.stringify({ source, format: "yaml", layout: null, savedAt }),
            );
          },
          stringify({
            apiVersion: "weave/v1alpha1",
            kind: "Workflow",
            metadata: { name: "workflow-1", version: "1.0.0" },
            spec: {
              inputSchema: {
                type: "object",
                properties: { customerId: { type: "string" } },
              },
              outputSchema: { type: "object" },
              callable: {},
              steps: [],
              output: { literal: {} },
            },
          }),
        );
        await offline(p);
        await withLanguageFeatures(p, ["flow.callWorkflow"]);
      },
    );
    await details.openWithKeyboard("call-1");
    await expect(details.field("input")).toContainText(
      "From workflow-1's input",
    );
    await details.dialog
      .locator(".sd-actions")
      .getByRole("button", { name: "Execute workflow", exact: true })
      .click();
    await expect(details.dialog).toContainText(
      "This test would run 51 called workflows. Studio can run at most 50 in one test.",
    );
    await shot("229-call-limit", { tabs: 0 });
    // From the editor bar, the run log says it.
    await details.close();
    await page
      .locator(".editor-bar")
      .getByRole("button", { name: "Execute workflow" })
      .click();
    await expect(
      page.getByRole("region", { name: "Run log" }).locator(".run-log-refusal"),
    ).toContainText("This test would run 51 called workflows.");
    await shot("230-call-limit-run-log");
  },
  // Add a step's Platform event entry, then the question about the input it
  // asks of a workflow that has a form.
  async "event-add"({ page, shot }) {
    await languageFeatures(page, ["flow.eventTrigger"], []);
    await openStoredWorkflow(page, {
      id: "event-tour",
      source: JSON.stringify({
        apiVersion: "weave/v1alpha1",
        kind: "Workflow",
        metadata: { name: "notify-team", version: "1.2.0" },
        spec: {
          inputSchema: EVENT_FORM,
          outputSchema: { type: "object" },
          steps: [{ id: "send", kind: "transform", value: { ref: "/input" } }],
          output: { literal: {} },
        },
      }),
    });
    await fitCanvas(page);
    await page
      .getByRole("button", { name: "Add a step after send", exact: true })
      .filter({ visible: true })
      .first()
      .click();
    const panel = new AddStepPanel(page);
    await panel.search.fill("platform event");
    await expect(panel.option("Platform event")).toBeVisible();
    await shot("280-event-add-step", { tabs: 0 });
    await panel.option("Platform event").click();
    await expect(
      page.getByRole("dialog", { name: "Replace this workflow's input?" }),
    ).toBeVisible();
    await shot("281-event-input-question", { tabs: 2 });
  },
  // Parameters with the workflows it reacts to, its own among them, and the
  // suggestions while one is typed.
  async "event-parameters"({ page, shot }) {
    test.skip(!hasPython, "The event's fields are the Studio host's Python.");
    const details = await openNotifyTeam(page, {
      spec: {
        eventTrigger: {
          events: ["transaction.compensated", "transaction.in_doubt"],
          from: ["move-between-systems", "notify-team"],
        },
      },
      drafts: ["move-archive"],
    });
    const dialog = await openEventTrigger(page, details);
    await showParameters(page, dialog);
    await expect(
      dialog.getByText("Reactions stop after 3 in a row.", { exact: false }),
    ).toBeAttached();
    await shot("282-event-parameters", { tabs: 0 });
    await dialog.getByRole("combobox", { name: "Add a workflow" }).fill("mo");
    await expect(
      page.getByRole("listbox", { name: "Workflow suggestions" }),
    ).toBeVisible();
    await shot("283-event-suggestions", { tabs: 0 });
  },
  // A generated sample in Test event and Output, then a later step that reads
  // the event's fields.
  async "event-sample"({ page, shot }) {
    test.skip(!hasPython, "The event's fields are the Studio host's Python.");
    const details = await openNotifyTeam(page, {
      spec: {
        steps: [
          {
            id: "send",
            kind: "transform",
            value: {
              object: { key: { ref: "/input/transaction/business_key" } },
            },
          },
        ],
      },
    });
    const dialog = await openEventTrigger(page, details);
    const fold = dialog
      .getByRole("tablist", { name: "Step details panes" })
      .getByRole("tab", { name: "Test event", exact: true });
    if (await fold.count()) await fold.click();
    const pane = dialog.getByRole("region", { name: "Input data" });
    await pane.getByRole("button", { name: "Generate sample" }).click();
    await expect(
      pane.getByText("Sample ready. Execute workflow starts from it."),
    ).toBeVisible();
    await shot("284-event-sample", { tabs: 0 });
    await details.close();
    await details.openWithKeyboard("send");
    const input = details.dialog
      .getByRole("tablist", { name: "Step details panes" })
      .getByRole("tab", { name: "Input", exact: true });
    if (await input.count()) await input.click();
    await expect(
      details.dialog.locator('[data-ref="/input/transaction/business_key"]'),
    ).toBeAttached();
    await shot("285-event-fields", { tabs: 0 });
  },
  // The activation dialog's Triggers rows: a replace that widens who reacts
  // and keeps the right to resolve, and a trigger left behind; then the
  // question before a stop that would skip waiting events.
  async "event-activation"({ page, shot }) {
    test.skip(!hasPython, "The event's fields are the Studio host's Python.");
    const { platform } = await openForActivation(page, {
      declaration: EVENT_WIDER,
      seeds: [
        { ...EVENT_STORED, mayReconcile: true },
        {
          id: "t-cli",
          name: "notify-old",
          activation: "a-older",
          events: ["transaction.completed"],
          sources: ["sync-records"],
        },
      ],
    });
    platform.capabilities.add("transaction.reconcile");
    platform.starts.set("t-1", [
      requestedStart("s-1"),
      requestedStart("s-2"),
      requestedStart("s-3"),
    ]);
    const dialog = await activationDialog(page);
    await expect(eventRows(dialog)).toHaveCount(2);
    await shot("286-event-activation-rows", { end: ".modal-panel" });
    await activateEvents(dialog);
    await expect(
      dialog.getByRole("button", { name: "Keep it for now" }),
    ).toBeFocused();
    await shot("287-event-activation-waiting", { tabs: 2 });
  },
  // Starts: a stop still owed, then each kind of start.
  async "event-starts"({ page, shot }) {
    test.skip(!hasPython, "The event's fields are the Studio host's Python.");
    const opened = await openEventTriggers(page, {
      declaration: EVENT_WIDER,
      seeds: [
        {
          id: "t-2",
          name: "notify-team-2",
          activation: "a-old",
          revision: 1,
          events: EVENT_WIDER.events,
          sources: undefined,
        },
        {
          id: "t-1",
          name: "notify-team",
          activation: "a-older",
          revision: 3,
        },
      ],
      stored: "t-2",
      pendingStops: [
        { triggerId: "t-1", revision: 3, activationId: "a-older" },
      ],
    });
    const start = (id: string, fields: Record<string, unknown>) => ({
      ...requestedStart(id),
      source_run_id: "3fa2c1d0-6b5e-4d7c-9a8f-2e1d0c9b8a7f",
      ...fields,
    });
    opened.platform.starts.set("t-2", [
      start("s-1", {
        status: "started",
        run_id: "9b1c4e2a-1d2e-4f3a-8b4c-5d6e7f8a9b0c",
      }),
      start("s-2", { event_type: "transaction.compensated" }),
      start("s-3", { status: "skipped", code: "WV-TRIGGER-EVENT-DEPTH" }),
      start("s-4", {
        status: "rejected",
        code: "WV-TRIGGER-START",
        cause: "WV-FORBIDDEN",
      }),
      ...startedRuns(25),
    ]);
    const { panel } = await showStarts(page);
    await expect(
      panel.getByRole("list", { name: "Starts" }).getByRole("listitem"),
    ).toHaveCount(20);
    await shot("288-event-starts", { tabs: 0 });
  },
  // Output › Agent log of an AI agent in run mode: the recorded run (a
  // refused call, a value left out, a rejected and an expired review, the
  // forced last turn), a long log with its problem turn open, a running
  // agent, several activations, a failed read with its wait, and no turns.
  async "agent-log"({ page, shot }) {
    const opened = await openRunLog(
      page,
      agentLogJson(agentLogPage([RECORDED])),
    );
    const { log, platform } = opened;
    await expect(log.locator(".al-totals")).toBeVisible();
    await shot("297-agent-log-recorded", { tabs: 0 });
    const schema = opened.pane.getByRole("radio", { name: "Schema" });
    const again = async (answer: LogPlatform["answer"]) => {
      platform.answer = answer;
      await schema.click();
      await opened.pane.getByRole("radio", { name: "Agent log" }).click();
    };
    const turns = Array.from({ length: 20 }, (_, index) =>
      agentLogTurn({
        turn: index + 1,
        calls: [
          agentLogCall({
            instance_key: `assistant#${index + 1}.1`,
            ...(index === 12
              ? {
                  status: "failed",
                  error: { code: "HTTP_DEADLINE" },
                  output: null,
                }
              : {}),
          }),
        ],
      }),
    );
    await again(agentLogJson(agentLogPage([agentLog({ turns })])));
    await expect(log.locator('[data-turn="13"] .al-call')).toBeVisible();
    await shot("298-agent-log-long", { tabs: 0 });
    await again(
      agentLogJson(
        agentLogPage([
          agentLog({
            status: "running",
            stop: null,
            ended_at: null,
            turns: [
              agentLogTurn({
                calls: [
                  agentLogCall({
                    status: "review",
                    output: null,
                    ended_at: null,
                  }),
                ],
              }),
              agentLogTurn({
                turn: 2,
                ended_at: null,
                input_tokens: null,
                output_tokens: null,
              }),
            ],
          }),
        ]),
      ),
    );
    await expect(log.locator('[data-turn="2"]')).toContainText(
      "The model is answering",
    );
    await shot("299-agent-log-running", { tabs: 0 });
    const items = Array.from({ length: 20 }, (_, n) =>
      agentLog({
        instance_key: `assistant[${n}]`,
        turns: [
          agentLogTurn({
            final: { available: true, value: `Answer ${n + 1}`, omissions: [] },
          }),
        ],
      }),
    );
    await again(agentLogJson(agentLogPage(items, "page-2")));
    await expect(
      log.getByRole("group", { name: "Items of assistant" }),
    ).toBeVisible();
    await shot("300-agent-log-activations", { tabs: 0 });
    await again(agentLogProblem(503, "WV-UNAVAILABLE"));
    await expect(log.getByRole("alert")).toBeVisible();
    await shot("301-agent-log-failed", { tabs: 0 });
    await again(agentLogJson(agentLogPage([agentLog()])));
    await expect(log).toContainText("This run has no turns.");
    await shot("302-agent-log-empty", { tabs: 0 });
  },
  // Output › Agent log after Execute step: the saved turns, simulated.
  async "agent-log-simulated"({ page, shot }) {
    const log = await openSimulatedLog(page);
    await expect(log.locator(".al-pill")).toHaveText("Simulated");
    await shot("303-agent-log-simulated", { tabs: 0 });
  },
};

/** Moves focus off the canvas, so a capture shows no focus ring around it. */
async function leaveCanvas(page: Page) {
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
}

/**
 * The focus check in each capture tabs through the controls below the canvas,
 * which scrolls the open diagnostics: the next capture starts from their top.
 */
async function showTopOfDiagnostics(page: Page) {
  await page
    .locator(".diagnostics.open")
    .evaluate((strip) => (strip.scrollTop = 0));
}

/** The box of an element once it is on screen and has stopped moving. */
async function settledBox(target: Locator) {
  await expect(target).toBeVisible();
  let previous = "";
  await expect
    .poll(
      async () => {
        const now = JSON.stringify(await target.boundingBox());
        const still = now === previous;
        previous = now;
        return still;
      },
      { intervals: [100] },
    )
    .toBe(true);
  return (await target.boundingBox())!;
}

/**
 * Pans the canvas with the wheel, as a person does, until the targets are in
 * view: centered together when they fit, else the last one alone.
 */
async function panIntoView(
  page: Page,
  canvas: CanvasPage,
  ...targets: Locator[]
) {
  const area = (await canvas.root.boundingBox())!;
  const boxes = [];
  for (const target of targets) boxes.push(await settledBox(target));
  const left = Math.min(...boxes.map((b) => b.x));
  const right = Math.max(...boxes.map((b) => b.x + b.width));
  const last = boxes.at(-1)!;
  const middle =
    right - left <= area.width - 32
      ? (left + right) / 2
      : last.x + last.width / 2;
  const by = Math.round(middle - (area.x + area.width / 2));
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
  // A wheel delta is in device pixels: at 200% zoom it pans half as far.
  const density = await page.evaluate(() => window.devicePixelRatio);
  await page.mouse.wheel(by * density, 0);
  await expect
    .poll(async () => {
      const now = (await targets.at(-1)!.boundingBox())!;
      return Math.abs(now.x - (last.x - by));
    })
    .toBeLessThan(3);
}

/**
 * Hides the inspector beside the canvas. Up to 1280 px it isn't there: a
 * click on a step on the new canvas only selects it.
 */
async function hideStepDetails(page: Page, width: number) {
  const details = new DesignerPage(page).inspector;
  if (width <= 1280) return expect(details).toBeHidden();
  await expect(details).toBeVisible();
  await page
    .getByRole("button", { name: "Hide inspector", exact: true })
    .click();
  await expect(details).toBeHidden();
}

/**
 * Selects a step on the new canvas: a click only selects it. Wider than
 * 1280 px the inspector beside the canvas shows it; opening it (Enter)
 * would cover the window, the navigation too, with its step details.
 */
async function selectStep(page: Page, canvas: CanvasPage, width: number) {
  const tile = canvas.tileBody("prepare-request");
  await tile.click();
  await expect(tile).toHaveAttribute("aria-pressed", "true");
  const details = new DesignerPage(page).inspector;
  if (width <= 1280) await expect(details).toBeHidden();
  else await expect(details).toBeVisible();
}

/** Step details on crm-lookup, connected to Production with acme-crm-1 chosen and tested. */
async function connectedCrm(page: Page, script: StepTestScript) {
  const { details } = await openConnected(
    page,
    { bindable: { [PRODUCTION]: [connectionBindable(1)] } },
    crmWorkflow(
      {},
      { with: { object: { customerId: { literal: "c-1042" } } } },
    ),
  );
  await routeStepTests(page, script);
  await details.open("crm-lookup");
  await connectionSelect(details).click();
  await page
    .getByRole("listbox", { name: "Connection options" })
    .getByRole("option")
    .filter({ hasText: /^acme-crm-1/ })
    .click();
  await expect(details.field("connection")).toContainText("Tested");
  return details;
}

for (const size of sizes)
  test.describe(size.tag, () => {
    test.use({
      viewport: { width: size.width, height: size.height },
      deviceScaleFactor: size.scale ?? 1,
    });
    for (const [name, scene] of Object.entries(scenes))
      test(name, async ({ page }) => {
        test.setTimeout(120_000);
        const tour = new Tour(page, size, name);
        await scene(tour);
        tour.finish();
      });
  });
