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
// The left-to-right canvas. One pure layout (layout-ltr.ts) places every
// tile, handle and edge; @foblex/flow pans and zooms it. The editor that
// hosts the canvas owns the workflow and every command: the canvas keeps
// its own view (zoom, pan, what the pointer is on) and asks the host to act.
import { activatedAsIs } from "../triggers/trigger-activated";
import { triggerChoiceTarget } from "../triggers/trigger-target";
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  ViewEncapsulation,
  afterNextRender,
  computed,
  effect,
  untracked,
  inject,
  input,
  signal,
  viewChild,
  type DoCheck,
  type OnInit,
} from "@angular/core";
import {
  FControlSchemeController,
  FFlowComponent,
  FFlowModule,
  F_SCROLL_PAN_CONTROL_SCHEME,
  isOnFlowBackground,
  primaryButtonEventTrigger,
  provideFFlow,
  withControlScheme,
  type FCanvasChangeEvent,
  type FDragStartedEvent,
  type FSelectionChangeEvent,
  type FTriggerEvent,
} from "@foblex/flow";
import {
  reveal,
  wheelFactor,
  zoomAt,
  type View,
} from "../../designer/viewport";
import { Modal } from "../../dialog";
import { durationText, shortId } from "../../format";
import { Icon } from "../../icon";
import { RowMenu, type RowMenuItem } from "../../row-menu";
import {
  nextFreeId,
  type Step,
  type StructuredCanvasAdapter,
  type Workflow,
} from "../../model";
import { loadKindRegistrations } from "../ndv/kinds";
import { memo } from "../memo";
import { moveRefusal } from "../transactions/points";
import { ndvRegistry, type KindContext } from "../ndv/registry";
import {
  canvasCommand,
  canvasSheet,
  keyPlatform,
  noteCommand,
  typingIn,
} from "../state/canvas-commands";
import { minimapPinned, setMinimapPinned } from "../state/canvas-preferences";
import {
  CANVAS_TOO_BIG,
  NOTE_SIZES,
  addNote,
  canvasBytes,
  removeNote,
  stepNoteLine,
  triggerInputs,
  updateNote,
  type CanvasSidecar,
  type NotePatch,
  type StickyNote,
  type TriggerIntent,
} from "../state/canvas-sidecar";
import { CHOICE_NOT_KEPT } from "../state/editor-flag";
import { formatCombo, type KeymapCommand } from "../state/keymap";
import {
  NO_SELECTION,
  blockedReason,
  contiguity,
  covered,
  extended,
  moveAllowed,
  only,
  selectionOf,
  toggledCovering,
  topLevel,
  type Selection,
  type StepPlace,
} from "../state/selection";
import type { CanvasHost } from "./canvas-host";
import { CanvasTools } from "./canvas-tools";
import { EdgeLayer, type EdgeView, type InsertView } from "./edge-layer";
import { DROP_REFUSED, dropOutcome, touchTap } from "./handles";
import {
  LTR,
  edgePath,
  labelScale,
  layoutLtr,
  chipDetail,
  levelOfDetail,
  midpoint,
  openView,
  pathLabelScale,
  tilePaintMargin,
  type Insertion,
  type LtrBounds,
  type LtrFrame,
  type LtrHandle,
  type LtrLayout,
  type LtrTile,
  type Point,
  runOutline,
} from "./layout-ltr";
import {
  drawnSelected,
  endsAtFrame,
  frameBadge,
  frameHeaderHeight,
  loopFacts,
  loopHeaderParts,
  loopResultText,
  loopRunText,
} from "./loop-frame";
import { neighbor, placesOf, type Direction } from "./navigation";
import { toolbarSpot } from "./toolbar-spot";
import {
  TRANSACTION_PROMISE,
  pointOfNoReturnText,
  showsPointLabel,
  stateIcon,
  stateText,
  stepsInTransactions,
  transactionFacts,
  undoBadge,
  undoText,
} from "./transaction-frame";
import {
  frameState,
  stepState,
  type FrameState,
  type StepState,
} from "../transactions/rollback";
import type { Tone } from "../transactions/transaction-words";
import { NodeTile, type FrameView, type TileView } from "./node-tile";
import {
  edgeRun,
  groupsEntered,
  pulses,
  runEnded,
  tileRun,
  type CanvasRun,
  type HandledFailure,
  type TileRun,
  frameRun,
  frameExecuted,
  framedStep,
  isRecordedRun,
  loopProgress,
  type LoopRun,
  type RecordedLoop,
  type RecordedRun,
} from "./run-state";
import { ItemChip } from "./item-chip";
import { SelectionToolbar } from "./selection-toolbar";
import { SubNodeRow, chipIcon, type SubNodeView } from "./sub-node-row";
import { eventTileFacts } from "../triggers/event-trigger";
import { TRIGGER_LABELS, triggerNoteKey, triggerTile } from "./trigger-tiles";
import { noteTitle } from "./note-markdown";
import { NotesLayer, type NoteEdit, type NoteView } from "./notes-layer";
import {
  freeSpot,
  noteObstacles,
  tidyNotes,
  tileBoxes,
  type Box,
} from "./tidy";
import { CANVAS_MAX_BYTES } from "../state/test-data";
import {
  applyGroup,
  groupInTransaction,
  nestedReason,
  type GroupRun,
  type GroupedSteps,
} from "../transactions/group";
import { GroupDialog } from "../transactions/group-dialog";
import { ownedActionsOf } from "../ndv/owned/owned-store";
import {
  CLIPBOARD_WEB_FORMAT,
  copySteps,
  readClipboard,
  stillUnreadable,
  unreadableMessage,
  type Copied,
  type Unreadable,
} from "../state/clipboard";
import {
  runText,
  tileBadge,
  runFact,
  handledStatus,
  tileBorders,
  tileName,
  type StepFacts,
  type TileBorders,
  type TileFacts,
} from "./tile-facts";
import { stepBadge, transactionTileRun } from "./transaction-tile";
import { failureText } from "./error-lane";
import { editorToolRead, editorToolReads } from "../agents/tool-reads";
import { describeDiagnostic } from "../../designer/diagnostic-copy";
import { locateDiagnostic } from "../../designer/diagnostic-location";

const NO_FACTS: StepFacts = { errors: [], warnings: [], setup: [] };
const NO_STEP_FACTS: ReadonlyMap<string, StepFacts> = new Map();
const NONE: ReadonlySet<string> = new Set();
const NO_PINS: ReadonlyMap<string, { stale: string | null }> = new Map();
const NO_BORDERS: TileBorders = {
  selected: false,
  live: false,
  error: false,
};
/** The trigger choice when an activation took the settings it has now: its tile shows a summary. */
const activatedIntent = (intent: TriggerIntent | null) =>
  intent && activatedAsIs(intent) ? intent : undefined;
/** A webhook listening for its test event wears the live border. */
const LISTENING_BORDERS: TileBorders = { ...NO_BORDERS, live: true };
const LISTENING = "Listening for test event";

/** What a frame draws around its steps, from its layout. */
function frameView(
  step: Step,
  frame: LtrFrame,
  run: FrameView["run"],
  state: FrameState | null | undefined,
): FrameView {
  if (frame.transaction)
    return {
      height: frame.height,
      promise: TRANSACTION_PROMISE,
      items: "",
      pending: false,
      suffix: "",
      // An open one has no words: its live border shows it runs.
      state: state?.text
        ? {
            text: state.text + state.item,
            tone: state.tone,
            icon: stateIcon(state.facts.state),
          }
        : null,
    };
  const { items, suffix } = loopHeaderParts(step);
  return {
    height: frame.height,
    items: items ?? "…",
    pending: !items,
    suffix,
    run,
  };
}
/** The review findings a tool's row says itself, by Studio's read of the tool's action. */
const ROW_REVIEW_CODES = new Set([
  "WV-COMP-AGENT_REVIEW",
  "WV-COMP-AGENT_UNREVIEWED_EFFECT",
]);
/**
 * The compiler's errors and warnings by step, at their pointer relative to
 * the step, in Problems' words. The review findings of an agent's tools are
 * left to the tools' rows, which follow what Studio read of each action.
 */
function stepFindings(
  diagnostics: readonly Record<string, unknown>[],
  definition: unknown,
): Map<string, { at: string; text: string }[]> {
  const found = new Map<string, { at: string; text: string }[]>();
  for (const diagnostic of diagnostics) {
    if (typeof diagnostic["path"] !== "string") continue;
    if (diagnostic["severity"] === "info") continue;
    if (ROW_REVIEW_CODES.has(String(diagnostic["code"]))) continue;
    const where = locateDiagnostic(diagnostic["path"], definition);
    const list = found.get(where.stepId) ?? [];
    list.push({
      at: where.fieldPath,
      text: describeDiagnostic(diagnostic).text,
    });
    found.set(where.stepId, list);
  }
  return found;
}
/** A frame's facts for the badge on its header. */
function frameFacts(
  tile: LtrTile,
  frame: LtrFrame | undefined,
  facts: StepFacts,
): StepFacts {
  if (!tile.step || !frame) return facts;
  return frame.transaction
    ? transactionFacts(tile.step, facts)
    : loopFacts(tile.step, facts);
}
/** A loop's run, as its header says it: its words, its tone and how far it is. */
function frameRunOf(loop: LoopRun): NonNullable<FrameView["run"]> {
  return {
    text: loopRunText(loop),
    // A loop the run ended inside reads quietly: it isn't done.
    tone:
      loop.status === "running"
        ? "live"
        : loop.status === "failed"
          ? "failed"
          : loop.status === "paused"
            ? "stopped"
            : loop.handled
              ? "handled"
              : "done",
    progress: loop.count ? Math.min(1, loop.finished / loop.count) : null,
  };
}
/** A loop's tile follows its items: live while they run, failed once one failed. */
const LOOP_TILE_RUN: Readonly<Record<LoopRun["status"], TileRun>> = {
  running: "live",
  failed: "failed",
  done: "done",
  paused: null,
};

/** The ink of the line that says what a transaction made of a step; "Done" reads as any result does. */
const STEP_INK: Readonly<Record<Tone, TileView["outputTone"]>> = {
  live: "info",
  success: "success",
  warning: "warning",
  danger: "danger",
  muted: null,
};
/** That line: "Undone", "Still reserved", "Confirmed". */
const transactionFact = ({ status, text, tone }: StepState) =>
  text
    ? {
        text,
        tone: status === "done" && tone === "success" ? null : STEP_INK[tone],
      }
    : null;

const modified = (event: KeyboardEvent) =>
  event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;

/** "Insert a step between a and b" becomes "Move x between a and b". */
const moveName = (name: string, id: string) =>
  name.replace(/^(Insert|Add) a step/, `Move ${id}`);
/** A loop's item chip on the Runs tab, at its frame's top right. */
interface ChipView {
  id: string;
  /** The frame's top right corner, in canvas units, less the chip's 6 px gap. */
  x: number;
  y: number;
  /** Drawn at screen size whatever the zoom. */
  scale: number;
  loop: RecordedLoop;
  index: number;
}
/** A step's hover toolbar, or a chosen trigger's (one Remove button). */
interface ToolbarView {
  id: string;
  /** What "Commands for …" names: the step ID, or "the Webhook trigger". */
  name: string;
  x: number;
  y: number;
  /** How much larger than at 100% it draws, so its buttons keep their size on screen. */
  scale: number;
  /** Nothing else is drawn where it sits. */
  clear: boolean;
  /** From its bottom to its step's top, in canvas units. */
  gap: number;
  locked: boolean;
  tabIndex: 0 | -1;
  menu: RowMenuItem[];
  /** A trigger's buttons: Execute workflow, and Remove for a chosen trigger. */
  trigger: { intent: string | null; label: string; execute: boolean } | null;
}

/** Steps waiting to be grouped, in the workflow as it was when they were asked about. */
interface GroupRequest {
  model: StructuredCanvasAdapter;
  opened: number;
  revision: number;
  workflow: Workflow;
  run: GroupRun;
  count: number;
  grouped: GroupedSteps;
}
const GROUP_CHANGED = "The workflow changed since. Select the steps again.";
const TARGET_UNREAD =
  "Studio couldn't read what this platform runs. Press Group in a transaction again.";

/** Ruling 19: the canvas never makes data, so a step without output says how to pin it. */
export const NO_PIN_YET = "Set test output or generate a sample to pin it.";

@Component({
  selector: "weave-canvas-view",
  standalone: true,
  imports: [
    FFlowModule,
    Icon,
    Modal,
    RowMenu,
    NodeTile,
    EdgeLayer,
    SubNodeRow,
    CanvasTools,
    SelectionToolbar,
    NotesLayer,
    ItemChip,
    GroupDialog,
  ],
  // A drag on empty canvas draws a selection box; Space, Ctrl or Command
  // with a drag, or the middle button, pans; the canvas handles the wheel.
  providers: [provideFFlow(withControlScheme(F_SCROLL_PAN_CONTROL_SCHEME))],
  changeDetection: ChangeDetectionStrategy.Eager,
  encapsulation: ViewEncapsulation.None,
  host: { "(document:keydown.escape)": "escapeOutside($event)" },
  templateUrl: "./canvas-view.html",
  styleUrl: "./canvas.css",
})
export class CanvasView implements OnInit, DoCheck {
  /** The editor: it owns the workflow and runs every command. */
  host = input.required<CanvasHost>();
  /** The trigger choice listening for a test event now: its tile pulses. */
  readonly listening = input<string | null>(null);
  private readonly root = viewChild.required<ElementRef<HTMLElement>>("root");
  /** The flow library keeps a selection of its own, filled only by the selection box. */
  private readonly flow = viewChild(FFlowComponent);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly injector = inject(Injector);
  /** The step kinds are registered: tiles draw their roles and icons. */
  ready = false;
  /** Zoom and pan: screen = canvas × zoom + pan. */
  view: View = { zoom: 1, pan: { x: 0, y: 0 } };
  /** The edge under the pointer: its "+" shows. */
  hoveredEdge = "";
  /** The step under the pointer, and the one with focus: the hover toolbar's step. */
  hoveredTile = "";
  focusTile = "";
  /** The loop whose header (or its tooltip) the pointer is on, and the one keyboard focus is on. */
  private hoveredHeader = "";
  private focusedHeader = "";
  /** The canvas's width on screen when a header's tooltip was asked for: the tooltip stays inside it. */
  private tipRoom = 0;
  /**
   * Where a key sent focus, until it lands there a render or two later (a
   * tile, or an empty loop's slot): the keys pressed meanwhile go on from it.
   */
  private pendingFocus: { id: string; slot: boolean } | null = null;
  /** A press on an output handle, a "+" or a step, until it is a click or a drag. */
  private press: {
    kind: "handle" | "tile";
    key: string;
    start: Point;
    pointer: number;
    target: Element;
    dragging: boolean;
  } | null = null;
  /** The edge drawn from a handle while it is dragged, in canvas units. */
  band: { key: string; from: Point; to: Point } | null = null;
  /** The insertion a dropped edge opened Add a step for: its edge stays drawn meanwhile. */
  private bandFor: Insertion | null = null;
  /** "Ctrl+V", or "Cmd+V" on macOS, for the empty canvas's hint. */
  readonly pasteKeys = formatCombo("Mod+V", keyPlatform());
  /** References pasted steps hold that their place can't read, until they are fixed. */
  private readonly pasteGaps = new Map<string, readonly Unreadable[]>();
  /** Bumped when pasteGaps changes, so the tiles draw again. */
  private pasteGapsVersion = 0;
  /** The note whose text is edited, and the note "Move…" places, or "". */
  editingNote = "";
  placingNote = "";
  private cachedNotes: NoteView[] | null = null;
  /** A coarse pointer: the toolbars' buttons keep 44 px on screen instead of 24. */
  private readonly coarse =
    typeof matchMedia === "function" ? matchMedia("(pointer: coarse)") : null;
  /** The step dragged to a new place, or "". */
  draggingStep = "";
  /** The click that ends a drag does nothing else. */
  private suppressClick = false;
  /** The selected steps and the one with focus. */
  selection: Selection = NO_SELECTION;
  /** More than one step is selected: the selection toolbar shows. */
  private several = false;
  /** The editor's selected step when the canvas last looked. */
  private seenSelected = "";
  /** Space is held: a drag pans. */
  private space = false;
  private spacePanned = false;
  private panPress: {
    pointer: number;
    start: Point;
    pan: Point;
    dragging: boolean;
    space: boolean;
  } | null = null;
  private viewDragging = false;
  /** A selection box being drawn, and whether it adds to the selection. */
  private box: { additive: boolean; ids: string[] } | null = null;
  private boxAdditive = false;
  /** Where the last press began, to tell a click from a drag. */
  private downAt: Point | null = null;
  /** "Show minimap" is on. */
  minimapOn = minimapPinned();
  readonly platform = keyPlatform();
  /** The "?" sheet: what works everywhere and on the canvas. */
  readonly sheet = canvasSheet(this.platform);
  sheetOpen = false;
  /** The pointer whose drag Escape ended: letting go of it does nothing. */
  private cancelledPointer: number | null = null;
  /** Browser storage refused "Show minimap" once: said once. */
  private minimapNoticeShown = false;
  /** The view is moving: the minimap shows. */
  panning = false;
  private panningTimer: ReturnType<typeof setTimeout> | undefined;
  /** Steps whose toolbar Escape hid, until the pointer or focus reaches another step. */
  private dismissed: readonly string[] = [];
  /** The workflow the view was last fitted to (StructuredCanvasAdapter.opened). */
  private fitted = -1;
  private fitPending = false;
  private revealed = "";
  /** The run results the view last kept in sight (undefined before the first look). */
  private keptRun: unknown = undefined;
  /**
   * The step a pointer press on its card just selected. It is in view where
   * the pointer is, so selecting it pans only when part of it is hidden:
   * otherwise the second click of a double-click would miss it.
   */
  private pointed = "";
  private readonly positions = new WeakMap<LtrTile, Point>();

  private readonly lifetime = inject(DestroyRef);

  constructor() {
    this.lifetime.onDestroy(() => clearTimeout(this.panningTimer));
    // After an execution (the run log takes its share of the canvas), the
    // steps that ran stay in sight.
    effect(() => {
      const run = this.host().runStamp?.() ?? null;
      untracked(() => {
        const first = this.keptRun === undefined;
        this.keptRun = run;
        if (!first && run)
          afterNextRender(() => this.keepRunInView(), {
            injector: this.injector,
          });
      });
    });
    afterNextRender(
      () => {
        if (typeof ResizeObserver === "undefined") return;
        const resized = new ResizeObserver(() => this.reframeOnResize());
        resized.observe(this.root().nativeElement);
        this.lifetime.onDestroy(() => resized.disconnect());
      },
      { injector: this.injector },
    );
    // Execute workflow frames the run it plays back: when it starts and
    // when it ends.
    effect(() => {
      const run = this.host().canvasRun();
      untracked(() => {
        if (run?.mode !== "simulated" || !run.trace) return;
        const phase = run.ended ? "end" : run.at === 0 ? "start" : null;
        const last = this.framedPlay;
        if (!phase || (last?.trace === run.trace && last.phase === phase))
          return;
        this.framedPlay = { trace: run.trace, phase };
        afterNextRender(() => this.frameExecution(), {
          injector: this.injector,
        });
      });
    });
    // The Runs tab frames the run it draws: when it is chosen, and when a
    // followed run moves to another step.
    effect(() => {
      const run = this.host().canvasRun();
      untracked(() => {
        if (!isRecordedRun(run)) return void (this.framed = "");
        afterNextRender(() => this.frameRecorded(), {
          injector: this.injector,
        });
      });
    });
    // A tile opened while the chosen run was read opens once that run shows.
    // Another run chosen, a read that failed or leaving the tab drops it;
    // so do Escape and moving on to another tile (escape, movedOn).
    effect(() => {
      const shown = this.host().runView?.() ?? null;
      untracked(() => {
        const wanted = this.openWhenShown();
        if (!wanted) return;
        if (!this.viewingRuns() || shown?.chosen !== wanted.run)
          return this.openWhenShown.set(null);
        if (shown.loading) return;
        this.openWhenShown.set(null);
        if (!this.host().runData) return;
        afterNextRender(() => this.openDetails(wanted.id), {
          injector: this.injector,
        });
      });
    });
    inject(FControlSchemeController).setScheme({
      nodeMove: () => false,
      createConnection: () => false,
      reassignConnection: () => false,
      nodeResize: () => false,
      nodeRotate: () => false,
      zoom: () => false,
      scrollPan: false,
      // Handle pan here too, so a tile's drag blocker never claims it.
      canvasMove: () => false,
      selection: (event) => this.boxTrigger(event),
    });
  }
  /** A press on empty canvas, without Space, Ctrl or Command, draws a selection box. */
  readonly boxTrigger = (event: FTriggerEvent): boolean =>
    primaryButtonEventTrigger(event) &&
    !this.space &&
    !event.ctrlKey &&
    !event.metaKey &&
    isOnFlowBackground(event) &&
    !(event.target as Element | null)?.closest?.(
      ".f-minimap, [data-handle], .tile-toolbar, .sticky-note",
    );

  ngOnInit() {
    // The Runs tab's canvas opens with nothing selected: the step selected
    // in the Designer stays the Designer's, never a hidden selection that
    // Escape, Enter or P would act on here.
    if (this.viewingRuns()) this.seenSelected = this.host().model.selected;
    // A lost chunk still draws: unknown kinds draw as app actions, with
    // the labels Studio knows. The failure is logged, not hidden.
    loadKindRegistrations()
      .catch((error: unknown) =>
        console.error("Could not load the step kinds.", error),
      )
      .finally(() => {
        this.ready = true;
        this.cdr.markForCheck();
      });
  }

  ngDoCheck() {
    if (!this.ready) return;
    const h = this.host();
    if (this.bandFor && !h.isPickerOpenAt(this.bandFor)) {
      this.band = null;
      this.bandFor = null;
    }
    const notes = this.noteViews();
    if (notes !== this.cachedNotes) {
      this.cachedNotes = notes;
      h.model.cacheNotePositions(
        new Map(
          notes
            .filter((note) => note.anchor)
            .map((note) => [note.id, { x: note.x, y: note.y }]),
        ),
      );
    }
    if (this.fitted !== h.model.opened && !this.fitPending) {
      this.fitPending = true;
      afterNextRender(
        () => {
          this.fitPending = false;
          this.fitIfNew();
        },
        { injector: this.injector },
      );
    }
    this.syncSelection();
    this.sayLoopProgress();
    const several = this.selectedCount() > 1;
    if (several && !this.several) this.askTarget();
    this.several = several;
    const selected = h.model.selected;
    if (selected !== this.revealed) {
      this.revealed = selected;
      const margin = selected && selected === this.pointed ? 0 : undefined;
      this.pointed = "";
      if (selected)
        afterNextRender(() => this.revealTile(selected, margin), {
          injector: this.injector,
        });
    }
  }
  /**
   * The editor's selected step (the one step details show) is the
   * selection's focus: a step selected elsewhere (Outline, an insert, Undo)
   * becomes the selection, and steps that no longer exist leave it.
   */
  private syncSelection() {
    const selected = this.host().model.selected;
    if (selected !== this.seenSelected) {
      this.seenSelected = selected;
      // The Runs tab keeps no selection: the step step details show there
      // isn't drawn as selected, so Escape and keys never act on it.
      if (!selected || this.viewingRuns()) this.selection = NO_SELECTION;
      else if (!this.selection.ids.includes(selected))
        this.selection = only(selected);
      else if (this.selection.focus !== selected)
        this.selection = { ...this.selection, focus: selected };
    }
    const places = this.places();
    if (this.selection.ids.some((id) => !places.has(id)))
      this.selection = selectionOf(
        this.selection.ids.filter((id) => places.has(id)),
        this.selection.focus,
      );
  }

  // ------------------------------------------------------------ layout

  private readonly layoutMemo = memo(
    (
      _tick: number,
      workflow: Workflow,
      _ready: boolean,
      canvas: CanvasSidecar,
    ): LtrLayout =>
      layoutLtr(workflow, {
        role: (kind) => ndvRegistry.kind(kind)?.role,
        slots: (kind) =>
          ndvRegistry.subNodes(kind).map((slot) => ({
            id: slot.id,
            label: slot.label,
            required: slot.required,
          })),
        triggers: triggerInputs(canvas, workflow.spec.steps.length > 0),
      }),
  );
  layout(): LtrLayout {
    const h = this.host();
    return this.layoutMemo(
      h.tick(),
      h.model.definition,
      this.ready,
      h.model.canvas,
    );
  }
  private readonly placesMemo = memo((layout: LtrLayout) => placesOf(layout));
  places(): Map<string, StepPlace> {
    return this.placesMemo(this.layout());
  }
  /** The Runs tab: runs that happened, drawn read-only. */
  viewingRuns(): boolean {
    return !!this.host().viewingRuns;
  }
  /** Nothing can change: a simulation runs, or the source doesn't parse. */
  locked(): boolean {
    const h = this.host();
    return h.editingLocked || h.model.readonly;
  }
  /** The step being placed with "Move to…" or dragged, or "". */
  moving(): string {
    return this.host().connectingNode || this.draggingStep;
  }
  /** Every "+" shows: a step is being placed, or a step kind is dragged in. */
  revealing(): boolean {
    return !!this.moving() || !!this.host().dragPreview;
  }
  level() {
    return levelOfDetail(this.view.zoom);
  }
  /** How much an AI agent's chips show at this zoom. */
  chipDetail() {
    return chipDetail(this.view.zoom);
  }
  /** Text under tiles draws this much larger, so names stay readable. */
  labelScale() {
    return labelScale(this.view.zoom);
  }
  /** Path labels and "All branches done" draw this much larger, never below 10 px. */
  pathLabelScale() {
    return pathLabelScale(this.view.zoom);
  }
  focusWidth() {
    return Math.ceil(2 / this.view.zoom);
  }
  /** The tile that takes Tab: the selection's focus, else the first tile. */
  active(): string {
    const layout = this.layout();
    const focus = this.selection.focus;
    return focus && layout.tiles.some((tile) => tile.id === focus)
      ? focus
      : (layout.tiles[0]?.id ?? "");
  }
  isFitted(): boolean {
    return this.fitted === this.host().model.opened;
  }

  // ------------------------------------------------------------- tiles

  private readonly tilesMemo = memo(
    (
      layout: LtrLayout,
      facts: ReadonlyMap<string, StepFacts>,
      selection: Selection,
      active: string,
      run: CanvasRun | null,
      canvas: CanvasSidecar,
      _gapsVersion: number,
      pins: ReadonlyMap<string, { stale: string | null }>,
      _runStamp: unknown,
      listening: string | null,
    ): TileView[] => {
      const ctx = this.host().kindContext();
      const places = this.places();
      const frames = new Map(layout.frames.map((frame) => [frame.id, frame]));
      // A selected decision or parallel step shows every step inside it as
      // selected; a selected frame says its steps come with it.
      // How a step of a transaction is undone shows while no run does.
      const undone =
        run || this.viewingRuns()
          ? NONE
          : stepsInTransactions(layout.tiles, layout.frames);
      const chosen = drawnSelected(
        covered(selection, places),
        selection.ids,
        (id) => places.get(id)?.parent ?? null,
        new Set(frames.keys()),
      );
      // In a simulation played back, each loop's progress at this frame.
      const progress = this.loopRuns(layout, run);
      const transactions = run?.transactions;
      const going = !!run && !runEnded(run);
      return layout.tiles.map((tile) => {
        const loopRun = progress?.filter((each) => each.id === tile.id).at(-1);
        // Where its transaction left a step, and where a transaction stands.
        const left =
          transactions && tile.step
            ? stepState(transactions, tile.id, going)
            : null;
        const stands =
          transactions && frames.get(tile.id)?.transaction
            ? frameState(transactions, tile.id, going)
            : null;
        const state = loopRun
          ? LOOP_TILE_RUN[loopRun.status]
          : tile.step
            ? transactionTileRun(tileRun(tile.id, run), stands ?? left)
            : null;
        return this.tileView(
          tile,
          ctx,
          this.withRealSetup(
            tile,
            this.withPasteGaps(
              tile,
              // A loop without a list, or a transaction without steps, says
              // what it needs on its header.
              frameFacts(
                tile,
                frames.get(tile.id),
                facts.get(tile.id) ?? NO_FACTS,
              ),
            ),
          ),
          {
            selected: chosen.has(tile.id),
            active: tile.id === active,
            run: state,
            pulse: pulses(state, run),
            // The trigger's note is the one its step details keep.
            note: tile.step
              ? stepNoteLine(canvas, tile.id)
              : tile.kind === "trigger"
                ? stepNoteLine(canvas, triggerNoteKey(tile.id, canvas))
                : "",
            pin: tile.step ? pins.get(tile.id) : undefined,
            simulated: run?.mode === "simulated",
            handled: run?.handled?.[tile.id],
            recorded: isRecordedRun(run) ? run : null,
            listening:
              !!listening && tile.id === triggerChoiceTarget(listening),
            frame: tile.step ? frames.get(tile.id) : undefined,
            loop: loopRun,
            ended: !!run?.ended,
            undone: undone.has(tile.id),
            left,
            stands,
          },
        );
      });
    },
  );
  tiles(): TileView[] {
    const h = this.host();
    // The Runs tab shows runs, not the draft's errors, setup or pins.
    const viewing = this.viewingRuns();
    return this.tilesMemo(
      this.layout(),
      viewing ? NO_STEP_FACTS : h.canvasFacts(),
      // The Runs tab draws the run, not the Designer's selection; focus keeps its own ring.
      viewing ? NO_SELECTION : this.selection,
      this.active(),
      h.canvasRun(),
      h.model.canvas,
      this.pasteGapsVersion,
      viewing ? NO_PINS : h.pinStates(),
      h.runStamp?.() ?? null,
      viewing ? null : this.listening(),
    );
  }
  private position(tile: LtrTile): Point {
    let point = this.positions.get(tile);
    if (!point) {
      point = { x: tile.x, y: tile.y };
      this.positions.set(tile, point);
    }
    return point;
  }
  private tileView(
    tile: LtrTile,
    ctx: KindContext,
    facts: StepFacts,
    state: {
      selected: boolean;
      active: boolean;
      run: TileRun;
      pulse: boolean;
      listening?: boolean;
      /** The first line of the step's note when it shows on the canvas. */
      note: string;
      /** Its pinned output, and why it may be out of date. */
      pin?: { stale: string | null };
      /** The run drawn is a simulation Studio played back. */
      simulated?: boolean;
      /** The failure the step's On error handled in that run. */
      handled?: HandledFailure;
      /** The run drawn happened (the Runs tab): tiles show it, not the draft's state. */
      recorded?: RecordedRun | null;
      /** A loop's or a transaction's frame: the tile is its header band. */
      frame?: LtrFrame;
      /** A loop's progress in the simulation played back. */
      loop?: LoopRun;
      /** The simulation's playback has ended: the whole run has played. */
      ended?: boolean;
      /** A step of a transaction, while no run shows: it says how it is undone. */
      undone?: boolean;
      /** In a run: where its transaction left the step. */
      left?: StepState | null;
      /** In a run: where the transaction stands. */
      stands?: FrameState | null;
    },
  ): TileView {
    const h = this.host();
    const common = {
      id: tile.id,
      kind: tile.kind,
      shape: tile.shape,
      wideLabel: tile.wideLabel,
      position: this.position(tile),
      width: tile.width,
      height: tile.height,
      labelTop: tile.labelY - tile.y,
      paintMargin: tilePaintMargin(tile),
      tabIndex: state.active ? (0 as const) : (-1 as const),
      pulse: state.pulse,
      note: state.note,
      output: "",
    };
    if (!tile.step) {
      const trigger =
        tile.kind === "trigger" ? this.triggerText(tile.id) : null;
      const shown = this.triggerFacts(tile.id);
      const badge = shown ? tileBadge(shown) : null;
      const full = trigger?.name ?? "";
      return {
        ...common,
        step: false,
        icon: trigger?.icon ?? "",
        title: trigger ? trigger.title : "End",
        subtitle: state.listening ? LISTENING : (trigger?.subtitle ?? ""),
        name: trigger
          ? full && !state.listening
            ? [full, badge?.text].filter(Boolean).join(". ")
            : `${trigger.title} trigger, ${state.listening ? LISTENING : trigger.subtitle}`
          : "End, workflow result",
        tooltip: trigger
          ? trigger.manual
            ? "Open the workflow inputs"
            : full
              ? [full, badge?.text].filter(Boolean).join(". ")
              : `${trigger.title} · ${trigger.subtitle}`
          : "Open the workflow result",
        badge,
        borders: state.listening
          ? LISTENING_BORDERS
          : shown
            ? tileBorders(shown)
            : NO_BORDERS,
        listening: !!state.listening,
        selected: false,
      };
    }
    const descriptor = ndvRegistry.kind(tile.kind);
    const kindLabel = descriptor?.label ?? h.label(tile.kind);
    // A loop's header says what it goes over: "For each item in input.orders".
    const recorded = state.recorded;
    // A recorded loop keeps the item it failed at in its header, whichever item its chip shows.
    const recordedRun =
      recorded && state.frame ? this.recordedLoop(tile.id, recorded) : null;
    const failedItem = recordedRun?.items.find(
      (item) => item.status === "failed",
    );
    // A cancelled run cut the loop off at this item.
    const stoppedItem = recordedRun?.items.find(
      (item) => item.status === "stopped",
    );
    const frameRun = state.loop
      ? frameRunOf(state.loop)
      : failedItem
        ? {
            text: loopRunText({
              finished: 0,
              count: null,
              status: "failed",
              failedAt: failedItem.index + 1,
            }),
            tone: "failed" as const,
            progress: null,
          }
        : stoppedItem
          ? {
              text: `canceled at item ${(stoppedItem.index + 1).toLocaleString("en-US")}`,
              tone: "stopped" as const,
              progress: null,
            }
          : // A recorded loop that finished counts its items, as Execute does.
            recordedRun && state.run === "done"
            ? {
                text: loopRunText({
                  finished: recordedRun.count,
                  count: recordedRun.count,
                  status: "done",
                  failedAt: null,
                }),
                tone: "done" as const,
                progress: null,
              }
            : null;
    const frame = state.frame
      ? frameView(tile.step, state.frame, frameRun, state.stands)
      : null;
    const summary = frame?.promise
      ? frame.promise
      : frame
        ? `For each item in ${frame.items}${
            frameRun
              ? ` · ${frameRun.text}`
              : frame.suffix
                ? ` ${frame.suffix}`
                : ""
          }`
        : (descriptor?.summary(tile.step, ctx) ?? "");
    // A run that happened shows what it did, not the draft's errors, setup or pins.
    const shown = recorded
      ? {
          ...NO_FACTS,
          run: state.run,
          failure:
            state.run === "failed"
              ? { code: recorded.failures[tile.id] }
              : state.run === "handled" && state.handled
                ? { code: state.handled.code, message: state.handled.message }
                : null,
          handled: state.handled?.policy,
          stale: null,
          pinned: false,
          selected: state.selected,
          changed: recorded.changed.includes(tile.id),
          added: recorded.added.includes(tile.id),
        }
      : {
          ...facts,
          run: state.run,
          failure:
            state.run === "failed"
              ? (h.runFailure?.(tile.id) ?? {})
              : state.run === "handled" && state.handled
                ? { code: state.handled.code, message: state.handled.message }
                : null,
          handled: state.handled?.policy,
          stale: state.pin?.stale ?? null,
          pinned: !!state.pin,
          selected: state.selected,
          simulated: !!state.simulated,
        };
    // A frame's header shows what the block needs, not how its steps ran. A
    // transaction that failed says how it ended in its header.
    const own = stepBadge(shown, state.left);
    const badge = !state.frame
      ? own
      : state.stands && own?.kind === "failed"
        ? null
        : frameBadge(own, state.frame.transaction);
    // Where the simulated run stopped: what it needs ("Step check needs test data.").
    const note = state.run && !recorded ? (h.runNote?.(tile.id) ?? "") : "";
    // A loop the run finished says how many items it had under its frame;
    // a failed one says it in its header, and its failed step shows the code.
    // Under the frame once the whole playback has ended, not while later steps play.
    // A transaction that shows how it stands says it in its header, in a recorded run too.
    const finishedLoop =
      state.loop?.status === "done" && state.ended && state.loop.count !== null
        ? state.loop
        : recordedRun && state.run === "done"
          ? recordedRun
          : null;
    const fact = finishedLoop
      ? {
          text: loopResultText(finishedLoop.count!, finishedLoop.results),
          tone: null,
        }
      : state.run === "handled"
        ? runFact(shown)
        : state.left
          ? transactionFact(state.left)
          : recordedRun || (state.frame && state.stands)
            ? null
            : recorded
              ? recordedFact(shown, tile.kind, recorded.runningFor?.[tile.id])
              : null;
    // The Runs tab draws the run only: nothing from the editor's executions.
    // A frame says nothing under it while its playback runs.
    const runLine = fact
      ? fact.text
      : this.viewingRuns() ||
          (state.frame && (state.loop || state.stands) && !state.ended)
        ? ""
        : (h.summaryOf?.(tile.id) ?? "");
    // A call that doesn't wait says so on its own line while no run line shows.
    const detached =
      !runLine &&
      tile.kind === "callWorkflow" &&
      tile.step["mode"] === "detach";
    // What the step's failure does: in its name, and under a step that
    // continues on error while no run line shows (its outputs say the rest).
    const failure = failureText(tile.step);
    const continues = !runLine && tile.step["onError"] === "continue";
    const undo = state.undone ? undoBadge(tile.step) : null;
    // What a transaction does now is its own word, not "Running".
    const lives =
      (!!frame?.state && frame.state.tone === "live") ||
      (state.left?.tone === "live" && !!state.left.text);
    return {
      ...common,
      step: true,
      icon: ndvRegistry.stepIcon(tile.step) ?? "action",
      title: tile.id,
      subtitle: summary || kindLabel,
      output: detached
        ? "Doesn't wait"
        : continues
          ? "Continues on error"
          : runLine,
      outputTone: fact?.tone ?? (detached ? "info" : null),
      name: tileName({
        // A transaction's name holds its header's words as they show: the rest comes after them.
        id: failure && !frame?.promise ? `${tile.id}, ${failure}` : tile.id,
        kindLabel,
        // A frame's summary under it is in its name, whole.
        summary: [
          summary,
          frame?.promise ? failure : "",
          state.frame && fact ? fact.text : "",
          detached ? "doesn't wait" : "",
        ]
          .filter(Boolean)
          .join(", "),
        status: [
          note ||
            (lives ? "" : runText(state.run, tile.kind)) ||
            handledStatus(shown) ||
            badge?.text,
          lives || state.stands || state.left?.status === "unknown"
            ? (frame?.state?.text ?? state.left?.text)
            : "",
        ]
          .filter(Boolean)
          .join(", "),
        index: tile.index,
        count: tile.count,
        place: undo ? `${tile.place}, ${undoText(tile.step)}` : tile.place,
      }),
      tooltip: [
        frame?.promise
          ? `${tile.id}: ${kindLabel} · ${summary}`
          : frame
            ? `${tile.id}: ${summary}`
            : `${tile.id}, ${kindLabel}`,
        note || badge?.text,
        state.stands ? stateText(state.stands) : "",
      ]
        .filter(Boolean)
        .join(". "),
      badge,
      undo: undo && {
        ...undo,
        warning: undo.icon === "critical",
        word: !runLine,
      },
      borders: tileBorders(shown),
      selected: state.selected,
      frame,
    };
  }
  private intentOf(tileId: string): TriggerIntent | null {
    return (
      this.host().model.canvas.triggers?.find(
        (item) => `$trigger:${item.id}` === tileId,
      ) ?? null
    );
  }
  /** A trigger tile's icon and subtitle; the implicit input form has no choice behind it. */
  private triggerText(tileId: string) {
    const kind = this.intentOf(tileId)?.kind ?? "manual";
    return {
      ...triggerTile(
        kind,
        this.host().model.definition,
        activatedIntent(this.intentOf(tileId)),
      ),
      manual: kind === "manual",
    };
  }
  /** What a platform event's tile says is wrong; other triggers say it at activation. */
  private triggerFacts(tileId: string): TileFacts | null {
    const h = this.host();
    if (this.viewingRuns() || this.intentOf(tileId)?.kind !== "event")
      return null;
    return {
      ...eventTileFacts(
        h.model.definition,
        h.diagnostics
          ? {
              definition: h.diagnosticsDefinition,
              diagnostics: h.diagnostics.diagnostics,
            }
          : null,
      ),
      run: null,
      failure: null,
      stale: null,
      pinned: false,
      selected: false,
    };
  }
  /** Double-click or Enter on a trigger opens its settings: the input form's, or the trigger choice's. */
  private openTrigger(tileId: string) {
    const h = this.host();
    const intent = this.intentOf(tileId);
    if (!intent || intent.kind === "manual")
      return void h.openWorkflowSection("spec/inputSchema");
    void h.openTrigger(intent.id);
  }

  // -------------------------------------------------- insertion targets

  private readonly targetsMemo = memo(
    (
      layout: LtrLayout,
      places: Map<string, StepPlace>,
      moving: string,
      active: string,
    ) => {
      /** While a step moves: only where it can go, named for the move. */
      const refusal = this.refusalOf(layout, moving);
      const offer = (target: InsertView): InsertView | null => {
        if (!moving) return target;
        if (places.has(moving) && !moveAllowed(places, moving, target.insert))
          return null;
        const refused = refusal(target.insert);
        return {
          ...target,
          name: moveName(target.name, moving),
          moving: !refused,
          refused,
        };
      };
      const tab = (tile: string): 0 | -1 => (tile === active ? 0 : -1);
      const pluses = layout.handles.flatMap((handle) => {
        if (!handle.plus) return [];
        const view = offer({
          key: handle.key,
          tile: handle.tile,
          x: handle.plus.x - 12,
          y: handle.plus.y - 12,
          name: handle.name,
          insert: handle.insert,
          moving: false,
          tabIndex: tab(handle.tile),
        });
        return view ? [view] : [];
      });
      const slots = layout.slots.flatMap((slot) => {
        const view = offer({
          key: slot.owner,
          tile: slot.tile,
          x: slot.x,
          y: slot.y,
          name: slot.name,
          insert: slot.insert,
          moving: false,
          tabIndex: tab(slot.tile),
        });
        return view ? [view] : [];
      });
      const onEdges = new Map<string, InsertView | null>();
      for (const edge of layout.edges) {
        if (!edge.insert || !edge.name) continue;
        const mid = midpoint(edge);
        onEdges.set(
          edge.key,
          offer({
            key: edge.key,
            tile: edge.tile,
            x: mid.x - 12,
            y: mid.y - 12,
            name: edge.name,
            insert: edge.insert,
            moving: false,
            tabIndex: tab(edge.tile),
          }),
        );
      }
      // A step's Error output is a keyboard stop too: Enter adds a step at
      // the start of its error path. An empty path's slot, beside it, does
      // that already, under the same name: the output stays a drawing.
      const slotted = new Set(layout.slots.map((slot) => slot.insert.owner));
      const outputs = new Map<string, InsertView>();
      for (const handle of layout.handles) {
        if (handle.tone !== "danger" || slotted.has(handle.insert.owner))
          continue;
        const view = offer({
          key: handle.key,
          tile: handle.tile,
          x: handle.x,
          y: handle.y,
          name: handle.name,
          insert: handle.insert,
          moving: false,
          tabIndex: tab(handle.tile),
        });
        if (view && !view.refused) outputs.set(handle.key, view);
      }
      return { pluses, slots, onEdges, outputs };
    },
  );
  /** Why the step being moved can't go to a place, because of a transaction there. */
  private refusalOf(layout: LtrLayout, moving: string) {
    const step = moving
      ? layout.tiles.find((tile) => tile.id === moving)?.step
      : null;
    if (!step || !layout.frames.some((frame) => frame.transaction))
      return () => null;
    const definition = this.host().model.definition;
    return (insert: Insertion) => moveRefusal(definition, step, insert);
  }
  /** The place refused to the step being moved that the pointer or focus is on. */
  private refusedAt = "";
  private refusedKey({ owner, index }: Insertion): string {
    return `${this.moving()} ${owner} ${index}`;
  }
  refusedOver(insert: Insertion): boolean {
    return !!this.refusedAt && this.refusedKey(insert) === this.refusedAt;
  }
  /** Says why that place is refused, under it, at screen size. */
  moveReason(): { x: number; y: number; text: string } | null {
    if (!this.moving() || !this.refusedAt) return null;
    const { pluses, slots, onEdges } = this.targets();
    const at = [...pluses, ...slots, ...onEdges.values()].find(
      (view) => view?.refused && this.refusedOver(view.insert),
    );
    if (!at?.refused) return null;
    const size = slots.includes(at) ? LTR.slot : 24;
    return { x: at.x + size / 2, y: at.y + size, text: at.refused };
  }
  /** Why the places refused to the step being moved are: one reason for them all. */
  refusedReason(): string {
    if (!this.moving()) return "";
    const { pluses, slots, onEdges } = this.targets();
    return (
      [...pluses, ...slots, ...onEdges.values()].find((view) => view?.refused)
        ?.refused ?? ""
    );
  }
  /**
   * Follows the pointer or focus onto a refused place, or off it. Only a
   * place there reads what moves: the canvas's first events may come before
   * its data does.
   */
  private markRefused(element: Element | null) {
    const control = element?.closest?.("[data-refused]");
    const insert = control ? this.insertOf(control) : null;
    const key = insert ? this.refusedKey(insert) : "";
    if (key === this.refusedAt) return;
    this.refusedAt = key;
    this.cdr.markForCheck();
  }
  private readonly dividersMemo = memo((layout: LtrLayout) =>
    layout.dividers.map((divider) => ({
      ...divider,
      ...pointOfNoReturnText(divider.stepId),
    })),
  );
  /** The points of no return, drawn in runs too. */
  dividers() {
    return this.dividersMemo(this.layout());
  }
  /** The points of no return are labeled from 55% up, as the zoom control reads the zoom. */
  pointLabels() {
    return showsPointLabel(this.view.zoom);
  }
  /** Draws the line's label at 11 px or more on screen. */
  pointScale() {
    return Math.max(1, 11 / (12 * this.view.zoom));
  }
  private targets() {
    return this.targetsMemo(
      this.layout(),
      this.places(),
      this.moving(),
      this.active(),
    );
  }
  pluses(): InsertView[] {
    return this.locked() ? [] : this.targets().pluses;
  }
  /** The Error output `key` as a button; null draws it as a plain handle. */
  outputButton(key: string): InsertView | null {
    return this.locked() ? null : (this.targets().outputs.get(key) ?? null);
  }
  readonly touchTap = touchTap;
  /** Draws a tip at its size on screen, whatever the zoom. */
  tipScale() {
    return 1 / this.view.zoom;
  }
  /** The sequence a drag from an output adds to: its empty slot is the target. */
  bandOwner(): string {
    const key = this.band?.key;
    return key
      ? (this.layout().handles.find((item) => item.key === key)?.insert.owner ??
          "")
      : "";
  }
  /**
   * Beside the pointer while a drag from a step's Error output runs; gone
   * once it is let go, though the line stays while Add a step is open.
   */
  bandGhost(): string {
    const press = this.press;
    return press?.kind === "handle" &&
      press.dragging &&
      this.layout().handles.some(
        (item) => item.key === press.key && item.tone === "danger",
      )
      ? "Add to the error path"
      : "";
  }
  slots(): InsertView[] {
    return this.targets().slots;
  }
  private readonly edgesMemo = memo(
    (
      layout: LtrLayout,
      onEdges: ReadonlyMap<string, InsertView | null>,
      hovered: string,
      locked: boolean,
      run: CanvasRun | null,
      places: Map<string, StepPlace>,
    ): EdgeView[] => {
      // A run records a decision or parallel step only when it finishes, so
      // the way into one counts once the run is at a step inside it.
      const inside = groupsEntered(run, (id) => places.get(id)?.parent ?? null);
      const frames = this.framesMemo(layout);
      return layout.edges.map((edge) => ({
        edge,
        d: edgePath(edge),
        state: edgeRun(edge, run, inside),
        shown: hovered === edge.key,
        plus: locked ? null : (onEdges.get(edge.key) ?? null),
        arrow: !endsAtFrame(edge, frames),
      }));
    },
  );
  edges(): EdgeView[] {
    return this.edgesMemo(
      this.layout(),
      this.targets().onEdges,
      this.hoveredEdge,
      this.locked(),
      this.host().canvasRun(),
      this.places(),
    );
  }
  private readonly framesMemo = memo(
    (layout: LtrLayout) =>
      new Map(layout.frames.map((frame) => [frame.id, frame])),
  );
  private readonly loopsMemo = memo(
    (layout: LtrLayout) =>
      new Set(
        layout.frames.flatMap((frame) => (frame.transaction ? [] : [frame.id])),
      ),
  );
  /** The frames (by default, the loops) around each step, outermost first, read from the layout. */
  private loopsAroundOf(
    layout: LtrLayout,
    frames: { has(id: string): boolean } = this.loopsMemo(layout),
  ) {
    const places = this.places();
    return (id: string): readonly string[] => {
      const around: string[] = [];
      for (
        let parent = places.get(id)?.parent ?? null;
        parent;
        parent = places.get(parent)?.parent ?? null
      )
        if (frames.has(parent)) around.unshift(parent);
      return around;
    };
  }
  private readonly loopRunsMemo = memo(
    (layout: LtrLayout, run: CanvasRun | null): LoopRun[] | null =>
      run?.trace
        ? loopProgress(
            run.trace,
            run.at ?? 0,
            run.counts ?? {},
            this.loopsAroundOf(layout),
            !!run.ended,
            run.paused,
          )
        : null,
  );
  /** Each loop's progress in the simulation played back at this frame; null without one. */
  private loopRuns(layout: LtrLayout, run: CanvasRun | null): LoopRun[] | null {
    return this.loopRunsMemo(layout, run);
  }
  /** "orders, 7 of 20": the loops' progress, said at most every 2 s while a simulation plays. */
  loopSaid = "";
  private loopSaidAt = 0;
  private sayLoopProgress() {
    const run = this.viewingRuns() ? null : this.host().canvasRun();
    const progress =
      run && !run.ended ? this.loopRuns(this.layout(), run) : null;
    if (!progress) {
      this.loopSaid = "";
      return;
    }
    const text = progress
      .filter((loop) => !loop.within.length)
      .map((loop) => `${loop.id}, ${loopRunText(loop)}`)
      .join("; ");
    const now = Date.now();
    if (text && text !== this.loopSaid && now - this.loopSaidAt >= 2000) {
      this.loopSaid = text;
      this.loopSaidAt = now;
    }
  }
  /** A frame's one output dot sits 8 units out from it, clear of its last "+". */
  handleOffset(output: LtrHandle): number {
    return this.atFrame(output) && !output.label ? 8 : 0;
  }
  /** A transaction's Success and Error outputs sit on its frame's border. */
  onFrame(output: LtrHandle): boolean {
    return this.atFrame(output) && !!output.label;
  }
  private atFrame({ tile, x }: LtrHandle): boolean {
    const frame = this.framesMemo(this.layout()).get(tile);
    return !!frame && x === frame.x + frame.width;
  }
  /**
   * A loop's run in a recorded run: the one in the items picked on the
   * loops around it; null when the run has none.
   */
  private recordedLoop(id: string, run: RecordedRun): RecordedLoop | null {
    const loops = this.loopsMemo(this.layout());
    const places = this.places();
    const within: number[] = [];
    for (
      let parent = places.get(id)?.parent ?? null;
      parent;
      parent = places.get(parent)?.parent ?? null
    )
      if (loops.has(parent)) within.unshift(run.picks?.[parent] ?? 0);
    return (
      run.loops?.find(
        (loop) => loop.id === id && loop.within.join() === within.join(),
      ) ?? null
    );
  }
  private readonly chipsOnFramesMemo = memo(
    (layout: LtrLayout, run: CanvasRun | null, zoom: number): ChipView[] => {
      if (!isRecordedRun(run) || !run.picks || !run.loops?.length) return [];
      return layout.frames.flatMap((frame) => {
        const loop = this.recordedLoop(frame.id, run);
        if (!loop) return [];
        return [
          {
            id: frame.id,
            x: frame.x + frame.width,
            y: frame.y - 6 / zoom,
            scale: 1 / zoom,
            loop,
            index: run.picks?.[frame.id] ?? 0,
          },
        ];
      });
    },
  );
  /** The item chips above the frames of a recorded run's loops (the Runs tab). */
  itemChips(): ChipView[] {
    if (!this.viewingRuns()) return [];
    return this.chipsOnFramesMemo(
      this.layout(),
      this.host().canvasRun(),
      this.view.zoom,
    );
  }
  /** A chip's item was chosen: the run draws the loop's steps in it. */
  pickItem(loop: string, index: number): void {
    const run = this.host().canvasRun();
    if (isRecordedRun(run)) run.pick?.(loop, index);
  }
  private readonly chipsMemo = memo(
    (
      layout: LtrLayout,
      diagnostics: CanvasHost["diagnostics"],
      _reads: number,
      _contracts: unknown,
    ): SubNodeView[] => {
      if (!layout.subNodes.length) return [];
      const h = this.host();
      const editor = h.toolReadsEditor;
      const findings = stepFindings(
        diagnostics?.diagnostics ?? [],
        h.diagnosticsDefinition,
      );
      const ctx: KindContext = {
        ...h.kindContext(),
        ...(editor ? { toolRead: editorToolRead(editor) } : {}),
        findings: (id) => findings.get(id) ?? [],
      };
      return layout.subNodes.map((row) => {
        const tile = layout.tiles.find((item) => item.id === row.step)!;
        const slots = ndvRegistry.subNodes(tile.kind);
        return {
          step: row.step,
          chips: row.chips.map((chip) => {
            const data = slots
              .find((slot) => slot.id === chip.id)
              ?.chip(tile.step!, ctx) ?? { text: "", state: "ok" as const };
            const warn = data.state === "missing" && chip.required;
            const slot = chip.label.replace(/\*$/, "");
            return {
              ...chip,
              icon: chipIcon(chip.id),
              state: data.state,
              warn,
              value: data.text,
              tip: data.problem ?? `${slot}: ${data.text}`,
              name: `${slot}${chip.required ? ", required" : ""}, ${data.state === "missing" ? "not set" : data.text}`,
            };
          }),
        };
      });
    },
  );
  chips(): SubNodeView[] {
    const h = this.host();
    const editor = h.toolReadsEditor;
    return this.chipsMemo(
      this.layout(),
      h.diagnostics,
      editor ? editorToolReads(editor).version() : 0,
      editor?.catalogContracts,
    );
  }

  // ----------------------------------------------------------- pointer

  click(event: MouseEvent) {
    if (this.suppressClick) {
      this.suppressClick = false;
      return;
    }
    if (this.placingNote) {
      const target = event.target as Element;
      if (
        target.closest(
          "[data-action], .sticky-note, .tile-node, .canvas-v2-tools, [role='menu']",
        )
      )
        return;
      const id = this.placingNote;
      this.placingNote = "";
      const note = this.noteViews().find((item) => item.id === id);
      const point = this.toWorld(event.clientX, event.clientY);
      if (note)
        this.noteEdit({
          kind: "box",
          id,
          x: point.x,
          y: point.y,
          width: note.width,
          height: note.height,
        });
      return;
    }
    const control = (event.target as Element).closest<HTMLElement>(
      "[data-action]",
    );
    if (!control) {
      // A click on empty canvas, not the end of a drag, clears the selection.
      const still =
        !!this.downAt &&
        Math.hypot(
          event.clientX - this.downAt.x,
          event.clientY - this.downAt.y,
        ) < 4;
      if (
        still &&
        !(event.target as Element).closest(
          "button, a, [role=menu], [data-handle], [data-tile], .canvas-v2-tools, .selection-toolbar, .tile-toolbar, .sticky-note, f-minimap",
        )
      )
        this.clearSelection();
      return;
    }
    const action = control.dataset["action"];
    if (action === "issues") {
      const id = control.closest<HTMLElement>("[data-tile]")?.dataset["tile"];
      if (id?.startsWith("$trigger:")) {
        if (event.detail < 2) this.openTrigger(id);
      } else if (id && event.detail < 2)
        void this.host().openStep(id, "issues");
    } else if (action === "tile") {
      const id = control.closest<HTMLElement>("[data-tile]")?.dataset["tile"];
      if (id) void this.openTile(id, event);
    } else if (action === "insert") this.insertAt(control);
    else if (action === "templates") this.host().showTemplates = true;
    else if (action === "execute-workflow") {
      if (control.getAttribute("aria-disabled") !== "true")
        this.host().executeWorkflow?.();
    } else if (action === "remove-trigger") {
      const id = control.dataset["target"];
      if (id && control.getAttribute("aria-disabled") !== "true")
        void this.host().removeTrigger(id);
    } else if (action === "delete") {
      const id = control.dataset["target"];
      if (id && control.getAttribute("aria-disabled") !== "true")
        void this.host().removeSteps([id]);
    }
  }
  doubleClick(event: MouseEvent) {
    if (event.shiftKey || event.ctrlKey || event.metaKey || this.suppressClick)
      return;
    if ((event.target as Element).closest(".tile-issue")) return;
    const tile = (event.target as Element)
      .closest(".tile-body")
      ?.closest("[data-tile]");
    const id = tile?.getAttribute("data-tile");
    if (!id) return;
    this.openDetails(id);
  }
  /** A tile to open once the run being read shows, on the Runs tab. */
  private readonly openWhenShown = signal<{
    id: string;
    run: string | null;
  } | null>(null);
  /** Said while a tile waits for its run: nothing else shows the wait. */
  readonly waitSaid = computed(() => {
    const wanted = this.openWhenShown();
    if (!wanted) return "";
    return wanted.run
      ? `Step details open once run ${shortId(wanted.run)} loads.`
      : "Step details open once the run loads.";
  });
  /**
   * Opens a tile's step details: a trigger's, End's (the workflow's result)
   * or a step's. On the Runs tab the canvas still draws the draft while the
   * chosen run is read: the request waits for that run and opens on it.
   */
  private openDetails(id: string) {
    const h = this.host();
    const shown = h.runView?.();
    if (this.viewingRuns() && shown?.loading) {
      this.openWhenShown.set({ id, run: shown.chosen });
      return;
    }
    if (id.startsWith("$trigger:")) this.openTrigger(id);
    else if (id === "$end") void h.openWorkflowSection("spec/output");
    else void h.openStep(id, "details");
  }
  /**
   * A click selects; with Shift, Ctrl or Command it adds the step to the
   * selection, or takes it out. Opening belongs to double-click and keys.
   */
  private async openTile(id: string, event: MouseEvent) {
    const h = this.host();
    if (id.startsWith("$trigger:") || id === "$end") return;
    // The Runs tab keeps no selection of its own; the click still marks the
    // step the editor shows next.
    if (this.viewingRuns()) {
      this.seenSelected = id;
      this.pointed = id;
      await h.selectStep(id, false);
      return;
    }
    if (event.shiftKey || event.ctrlKey || event.metaKey) {
      this.selection = toggledCovering(this.selection, id, this.places());
      this.seenSelected = this.selection.focus ?? "";
      this.pointed = this.selection.focus === id ? id : "";
      if (this.selection.focus) await h.selectStep(this.selection.focus, false);
      else await h.deselect();
      return;
    }
    this.selection = only(id);
    this.seenSelected = id;
    this.pointed = id;
    await h.selectStep(id, false);
  }
  private insertAt(control: HTMLElement) {
    const h = this.host();
    const insert = this.insertOf(control);
    const refused = control.getAttribute("data-refused");
    if (refused) return h.notify(refused);
    if (!insert || control.getAttribute("aria-disabled") === "true") return;
    const moving = this.moving();
    if (moving) return h.moveStep(moving, insert);
    if (h.isPickerOpenAt(insert)) h.closePicker();
    else
      h.openPicker(
        insert,
        control.getAttribute("aria-label") ?? "Add a step",
        control,
      );
  }
  private insertOf(control: Element): Insertion | null {
    const owner = control.getAttribute("data-insert-owner");
    const index = Number(control.getAttribute("data-insert-index"));
    return owner && Number.isInteger(index) ? { owner, index } : null;
  }
  hover(event: PointerEvent) {
    const target = event.target as Element;
    this.markRefused(target);
    const edge =
      target.closest?.("[data-edge]")?.getAttribute("data-edge") ?? "";
    if (edge !== this.hoveredEdge) this.hoveredEdge = edge;
    const tile = this.toolbarStep(target);
    if (tile !== this.hoveredTile) {
      this.hoveredTile = tile;
      this.reached(tile);
    }
    this.movedOn(target);
    const header =
      target.closest?.("[data-frame-tip]")?.getAttribute("data-frame-tip") ??
      this.headerOf(target);
    if (header && header !== this.hoveredHeader) this.measureTipRoom();
    this.hoveredHeader = header;
  }
  unhover() {
    this.hoveredEdge = "";
    this.hoveredTile = "";
    this.hoveredHeader = "";
    this.refusedAt = "";
  }
  /** Focus on a step, or in its toolbar, shows that step's toolbar. */
  focusIn(event: FocusEvent) {
    const target = event.target as Element;
    this.markRefused(target);
    this.focusTile = this.toolbarStep(target);
    this.reached(this.focusTile);
    this.movedOn(target);
    // Keyboard focus on a loop's header shows its whole sentence; a click's doesn't.
    this.focusedHeader = target.matches?.(":focus-visible")
      ? this.headerOf(target)
      : "";
    if (this.focusedHeader) this.measureTipRoom();
  }
  private measureTipRoom() {
    this.tipRoom = this.root().nativeElement.clientWidth;
  }
  /** Focus left the canvas: only the pointer shows a toolbar now, and Space no longer pans. */
  focusOut(event: FocusEvent) {
    const next = event.relatedTarget;
    if (!(next instanceof Node && this.root().nativeElement.contains(next))) {
      this.focusTile = "";
      this.focusedHeader = "";
      this.space = false;
    }
  }
  /** The loop whose header an element is in, or "". */
  private headerOf(element: Element): string {
    return (
      element
        .closest?.(".frame-header")
        ?.closest("[data-tile]")
        ?.getAttribute("data-tile") ?? ""
    );
  }
  /**
   * The loop header's whole sentence ("orders: For each item in
   * input.orders · up to 4 at a time"), under its band, at screen size: on
   * keyboard focus, and while the pointer is on the header or the tooltip.
   * Escape hides it with the toolbar.
   */
  frameTip(): {
    id: string;
    x: number;
    y: number;
    /** Its widest, in screen pixels. */
    width: number;
    text: string;
    scale: number;
    pointer: boolean;
  } | null {
    if (this.dragging() || this.box || this.viewDragging) return null;
    const id = [this.focusedHeader, this.hoveredHeader].find(
      (item) => item && !this.dismissed.includes(item),
    );
    const tile = id
      ? this.tiles().find((item) => item.id === id && item.frame)
      : undefined;
    if (!tile) return null;
    const { zoom, pan } = this.view;
    // Under the header's left end, moved left and narrowed to stay on the canvas.
    const width = Math.max(120, Math.min(320, this.tipRoom - 16));
    const left = Math.max(
      8,
      Math.min(tile.position.x * zoom + pan.x, this.tipRoom - width - 8),
    );
    return {
      id: tile.id,
      x: (left - pan.x) / zoom,
      y: tile.position.y + frameHeaderHeight(zoom) + 4 / zoom,
      width,
      text: tile.tooltip,
      scale: 1 / zoom,
      pointer: tile.id !== this.focusedHeader,
    };
  }
  /**
   * The pointer or focus reached an element: on another tile than the one
   * waiting for its run, the person has moved on and the wait ends. Its own
   * tile and toolbar, and the canvas between tiles, keep it.
   */
  private movedOn(element: Element) {
    const wanted = this.openWhenShown();
    if (!wanted) return;
    const holder = element.closest?.("[data-tile], [data-toolbar-for]");
    const tile =
      holder?.getAttribute("data-tile") ??
      holder?.getAttribute("data-toolbar-for");
    if (tile && tile !== wanted.id) this.openWhenShown.set(null);
  }
  /** The pointer or focus reached a step: a toolbar Escape hid elsewhere may show again. */
  private reached(id: string) {
    if (id && this.dismissed.length && !this.dismissed.includes(id))
      this.dismissed = [];
  }
  /** The step an element belongs to, as a step or in its toolbar; else "". */
  private toolbarStep(element: Element): string {
    const holder = element.closest?.(
      "[data-step], [data-trigger], [data-toolbar-for]",
    );
    return (
      holder?.getAttribute("data-step") ??
      holder?.getAttribute("data-trigger") ??
      holder?.getAttribute("data-toolbar-for") ??
      ""
    );
  }

  // ------------------------------------------------------ hover toolbar

  private readonly toolbarsMemo = memo(
    (
      layout: LtrLayout,
      focused: string,
      hovered: string,
      locked: boolean,
      dismissed: readonly string[],
      canvas: CanvasSidecar,
      zoom: number,
      coarse: boolean,
      execute: boolean,
    ) =>
      [...new Set([focused, hovered])].flatMap((id): ToolbarView[] => {
        const tile =
          id && !dismissed.includes(id)
            ? layout.tiles.find((item) => item.id === id)
            : undefined;
        if (!tile || tile.kind === "end") return [];
        const tabIndex = id === focused ? (0 as const) : (-1 as const);
        if (!tile.step) {
          const intent = canvas.triggers?.find(
            (item) => `$trigger:${item.id}` === tile.id,
          );
          // The trigger runs the workflow: Execute workflow on hover and focus.
          if (!intent && !execute) return [];
          const label = TRIGGER_LABELS[intent?.kind ?? "manual"];
          const spot = toolbarSpot(tile, layout, zoom, {
            buttons: intent && execute ? 2 : 1,
            coarse,
          });
          return [
            {
              id: tile.id,
              name: `the ${label} trigger`,
              x: spot.x,
              y: spot.y,
              scale: spot.scale,
              clear: spot.clear,
              gap: spot.gap,
              locked,
              tabIndex,
              menu: [],
              trigger: { intent: intent?.id ?? null, label, execute },
            },
          ];
        }
        const spot = toolbarSpot(tile, layout, zoom, { coarse });
        return [
          {
            id: tile.id,
            name: tile.id,
            x: spot.x,
            y: spot.y,
            scale: spot.scale,
            clear: spot.clear,
            gap: spot.gap,
            locked,
            tabIndex,
            menu: this.menuFor(tile, locked),
            trigger: null,
          },
        ];
      }),
  );
  /**
   * Delete and More for the step with focus and the one under the pointer.
   * Each keeps its own toolbar, so an open menu never changes step when the
   * pointer moves over another one.
   */
  toolbars() {
    if (this.dragging() || this.box || this.viewDragging) return [];
    // Every command on a tile's toolbar edits or executes the draft.
    if (this.viewingRuns()) return [];
    return this.toolbarsMemo(
      this.layout(),
      this.focusTile,
      this.hoveredTile,
      this.locked(),
      this.dismissed,
      this.host().model.canvas,
      this.view.zoom,
      this.coarse?.matches ?? false,
      !!this.host().executeWorkflow,
    );
  }
  /**
   * Hides the toolbars on screen, which appear on hover and focus, until
   * the pointer or focus reaches another step; false when none shows.
   * Focus inside a toolbar returns to its step.
   */
  private hideToolbars(target: Element): boolean {
    const shown = this.toolbars().map((bar) => bar.id);
    if (!shown.length) return false;
    this.dismissed = shown;
    this.cdr.markForCheck();
    const inside = target.closest?.("[data-toolbar-for]");
    if (inside)
      this.root()
        .nativeElement.querySelector<HTMLElement>(
          `[data-tile="${CSS.escape(inside.getAttribute("data-toolbar-for")!)}"] .tile-body`,
        )
        ?.focus();
    return true;
  }
  /**
   * Escape with focus outside the canvas (keys inside it go through key()),
   * for example on the page while the pointer drags: it ends the drag, or
   * else hides the toolbars the pointer shows, and goes no further. A
   * field, a dialog or an open menu takes Escape first; "Move to…" and
   * everything else go on to the editor.
   */
  escapeOutside(event: Event) {
    const h = this.host();
    const target = event.target as Element;
    if (
      event.defaultPrevented ||
      this.root().nativeElement.contains(target) ||
      target.closest?.("input, textarea, select, [role=dialog], .modal-panel")
    )
      return;
    const done = this.dragging()
      ? this.endGesture()
      : !h.connectingNode && !h.dragPreview && this.hideToolbars(target);
    if (done) {
      event.preventDefault();
      event.stopPropagation();
    }
  }
  /** Execute in an environment found no connection for the step's slot: setup it needs, after that attempt only. */
  private withRealSetup(tile: LtrTile, facts: StepFacts): StepFacts {
    const h = this.host();
    const kept = h.realSetup?.();
    const slot =
      kept && kept.draft === (h.draftId ?? "")
        ? kept.steps.get(tile.id)
        : undefined;
    return slot
      ? {
          ...facts,
          setup: [...facts.setup, `choose a connection for slot ${slot}`],
        }
      : facts;
  }
  /** A pasted reference its place can't read is setup the step needs, until it is fixed. */
  private withPasteGaps(tile: LtrTile, facts: StepFacts): StepFacts {
    const gaps = tile.step ? this.pasteGaps.get(tile.id) : undefined;
    if (!gaps || !tile.step) return facts;
    const definition = this.host().model.definition;
    const open = gaps.filter((gap) =>
      stillUnreadable(definition, tile.step!, gap),
    );
    if (open.length) this.pasteGaps.set(tile.id, open);
    else this.pasteGaps.delete(tile.id);
    return open.length
      ? {
          ...facts,
          setup: [
            ...facts.setup,
            ...open.map((gap) => `replace the reference to ${gap.target}`),
          ],
        }
      : facts;
  }
  /**
   * Pin output or Unpin in a step's menu; the canvas never makes data, so
   * without output it says how. Pins are the draft's test data: while the
   * canvas is locked, the menu refuses them as P does, for the same reason.
   */
  private pinItem(id: string, locked: boolean): RowMenuItem {
    const h = this.host();
    const pinned = h.pinStates().has(id);
    const blocked =
      (locked ? this.lockedReason() : null) ??
      (pinned
        ? null
        : !this.pinnable(id)
          ? "This step's output can't be pinned."
          : NO_PIN_YET);
    return {
      label: pinned ? "Unpin" : "Pin output",
      disabled: !!blocked,
      ...(blocked ? { detail: blocked } : {}),
      run: () => h.togglePins([id]),
    };
  }
  /** Whether a step's output can be pinned (actions, AI steps; not what is computed from the input). */
  private pinnable(id: string): boolean {
    const step =
      this.host()
        .model.nodes()
        .find((node) => node.step.id === id)?.step ?? null;
    const descriptor = step ? ndvRegistry.kind(step.kind) : undefined;
    if (!step || !descriptor) return false;
    return typeof descriptor.pinnable === "function"
      ? descriptor.pinnable(step)
      : descriptor.pinnable;
  }
  /** Group in a transaction in a selected step's menu: it groups the selection. */
  private groupItem(): RowMenuItem {
    const reason = this.lockedReason() ?? this.groupBlocked();
    return {
      label: "Group in a transaction",
      blocked: !!reason,
      ...(reason ? { detail: reason } : {}),
      run: () => void this.groupSelection(),
    };
  }
  private menuFor(tile: LtrTile, locked: boolean): RowMenuItem[] {
    const h = this.host();
    const id = tile.id;
    return [
      { label: "Open", run: () => void h.openStep(id, "details") },
      // A call step also opens the workflow it calls.
      ...(tile.kind === "callWorkflow" &&
      typeof tile.step?.["uses"] === "string" &&
      tile.step["uses"]
        ? [
            {
              label: "Open workflow",
              run: () => h.openWorkflow?.(String(tile.step?.["uses"])),
            },
          ]
        : []),
      {
        label: "Rename",
        disabled: locked,
        run: () => void h.openStep(id, "rename"),
      },
      { label: "Copy", run: () => void this.copyIds([id], false) },
      this.pinItem(id, locked),
      {
        label: "Duplicate",
        disabled: locked,
        run: () => void h.duplicateSteps([id]),
      },
      ...(this.selectedCount() > 1 &&
      covered(this.selection, this.places()).has(id)
        ? [this.groupItem()]
        : []),
      { label: "Move to…", disabled: locked, run: () => h.startMove(id) },
      ...(tile.kind === "humanTask"
        ? [
            {
              label: "Add paths for answers",
              disabled: locked,
              run: () => void h.branchOnDecision(id),
            },
          ]
        : []),
      {
        label: "Delete",
        danger: true,
        disabled: locked,
        run: () => void h.removeSteps([id]),
      },
    ];
  }
  /** Right-click on a step opens its More menu, also after Escape hid its toolbar. */
  contextMenu(event: MouseEvent) {
    const id = (event.target as Element)
      .closest?.("[data-step]")
      ?.getAttribute("data-step");
    if (!id) return;
    event.preventDefault();
    this.hoveredTile = id;
    this.dismissed = this.dismissed.filter((step) => step !== id);
    this.cdr.markForCheck();
    afterNextRender(
      () =>
        this.root()
          .nativeElement.querySelector<HTMLElement>(
            `[data-toolbar-for="${CSS.escape(id)}"] .row-menu-toggle`,
          )
          ?.click(),
      { injector: this.injector },
    );
  }

  // ------------------------------------------------- drags on the canvas

  /** A press on a handle or "+" may draw an edge; on a step, may move it. */
  pointerDown(event: PointerEvent) {
    this.downAt = { x: event.clientX, y: event.clientY };
    this.cancelledPointer = null;
    // The pointer takes over: a focus a key sent elsewhere doesn't land.
    this.pendingFocus = null;
    this.boxAdditive = event.shiftKey;
    const target = event.target as Element;
    if (
      (event.button === 1 ||
        (event.button === 0 &&
          (this.space || event.ctrlKey || event.metaKey))) &&
      !target.closest(
        "f-minimap, .canvas-v2-tools, .canvas-v2-tools-menu, .selection-toolbar, .tile-toolbar",
      )
    ) {
      this.panPress = {
        pointer: event.pointerId,
        start: { x: event.clientX, y: event.clientY },
        pan: { ...this.view.pan },
        dragging: false,
        space: this.space,
      };
      event.preventDefault();
      return;
    }
    if (event.button !== 0 || this.locked()) return;
    const port = target.closest?.("[data-handle]");
    const key = port?.getAttribute("data-handle") ?? "";
    const start = { x: event.clientX, y: event.clientY };
    if (
      port &&
      !this.moving() &&
      this.layout().handles.some((item) => item.key === key)
    ) {
      this.press = {
        kind: "handle",
        key,
        start,
        pointer: event.pointerId,
        target: port,
        dragging: false,
      };
      return;
    }
    const body = target.closest?.(".tile-body");
    const step = body?.closest("[data-step]")?.getAttribute("data-step");
    if (body && step)
      this.press = {
        kind: "tile",
        key: step,
        start,
        pointer: event.pointerId,
        target: body,
        dragging: false,
      };
  }
  pointerMove(event: PointerEvent) {
    const pan = this.panPress;
    if (pan && event.pointerId === pan.pointer) {
      const dx = event.clientX - pan.start.x;
      const dy = event.clientY - pan.start.y;
      if (!pan.dragging) {
        if (Math.hypot(dx, dy) < 4) return;
        pan.dragging = true;
        this.root().nativeElement.setPointerCapture(event.pointerId);
        this.panning = true;
        clearTimeout(this.panningTimer);
        if (pan.space) this.spacePanned = true;
      }
      this.setView({
        zoom: this.view.zoom,
        pan: { x: pan.pan.x + dx, y: pan.pan.y + dy },
      });
      return;
    }
    const press = this.press;
    if (!press || event.pointerId !== press.pointer) return;
    if (!press.dragging) {
      if (
        Math.hypot(
          event.clientX - press.start.x,
          event.clientY - press.start.y,
        ) < 4
      )
        return;
      press.dragging = true;
      (press.target as HTMLElement).setPointerCapture?.(event.pointerId);
      // A drag replaces a "Move to…" still waiting for its "+".
      if (this.host().connectingNode) this.host().cancelGesture();
    }
    if (press.kind === "handle") {
      const port = this.layout().handles.find((item) => item.key === press.key);
      if (!port) return this.cancelPress();
      this.band = {
        key: press.key,
        from: { x: port.x, y: port.y },
        to: this.toWorld(event.clientX, event.clientY),
      };
    } else {
      this.draggingStep = press.key;
      // The step keeps the pointer while it is dragged: what is under it is asked.
      this.markRefused(document.elementFromPoint(event.clientX, event.clientY));
    }
    this.cdr.markForCheck();
  }
  pointerUp(event: PointerEvent) {
    if (event.pointerId === this.cancelledPointer) {
      // Escape ended this drag: letting go drops nothing and clicks nothing.
      this.cancelledPointer = null;
      this.suppressClick = true;
      setTimeout(() => (this.suppressClick = false));
      return;
    }
    const pan = this.panPress;
    if (pan && event.pointerId === pan.pointer) {
      this.panPress = null;
      if (pan.dragging) {
        this.suppressClick = true;
        setTimeout(() => (this.suppressClick = false));
        this.showWhilePanning();
      }
      return;
    }
    const press = this.press;
    if (!press || event.pointerId !== press.pointer) return;
    this.press = null;
    if (!press.dragging) return;
    this.suppressClick = true;
    setTimeout(() => (this.suppressClick = false));
    const h = this.host();
    if (press.kind === "handle") {
      const band = this.band;
      this.band = null;
      const control = press.target as HTMLElement;
      const hit = control.getBoundingClientRect();
      if (
        control.dataset["action"] === "insert" &&
        event.clientX >= hit.left &&
        event.clientX <= hit.right &&
        event.clientY >= hit.top &&
        event.clientY <= hit.bottom
      ) {
        this.insertAt(control);
        this.cdr.markForCheck();
        return;
      }
      const port = this.layout().handles.find((item) => item.key === press.key);
      const box = this.root().nativeElement.getBoundingClientRect();
      const inside =
        event.clientX >= box.left &&
        event.clientX <= box.right &&
        event.clientY >= box.top &&
        event.clientY <= box.bottom;
      // Let go outside the canvas: nothing happens.
      if (port && inside) {
        const point = this.toWorld(event.clientX, event.clientY);
        if (dropOutcome(point, this.layout(), this.view.zoom) === "refused")
          h.notify(DROP_REFUSED);
        else {
          h.openPicker(port.insert, port.name, {
            left: event.clientX,
            top: event.clientY,
            width: 0,
            height: 0,
          });
          // The edge stays drawn to where it was dropped while Add a step is open there.
          if (band && h.isPickerOpenAt(port.insert)) {
            this.band = band;
            this.bandFor = port.insert;
          }
        }
      }
    } else {
      this.draggingStep = "";
      const over = document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest("[data-insert], [data-refused]");
      const refused = over?.getAttribute("data-refused");
      const insert = over ? this.insertOf(over) : null;
      const places = this.places();
      this.refusedAt = "";
      if (refused) h.notify(refused);
      else if (
        insert &&
        (!places.has(press.key) || moveAllowed(places, press.key, insert))
      )
        h.moveStep(press.key, insert);
      else h.notify("Drop on a highlighted + to move this step.");
    }
    this.cdr.markForCheck();
  }
  /** A handle or a step is being dragged. */
  private dragging(): boolean {
    return (
      !!this.panPress?.dragging ||
      !!this.press?.dragging ||
      !!this.band ||
      !!this.draggingStep
    );
  }
  cancelPress() {
    const panned = this.panPress?.dragging;
    this.panPress = null;
    this.press = null;
    this.band = null;
    this.draggingStep = "";
    this.refusedAt = "";
    if (panned) this.showWhilePanning();
    this.cdr.markForCheck();
  }
  /** Screen pixels to canvas units. */
  private toWorld(x: number, y: number): Point {
    const box = this.root().nativeElement.getBoundingClientRect();
    return {
      x: (x - box.left - this.view.pan.x) / this.view.zoom,
      y: (y - box.top - this.view.pan.y) / this.view.zoom,
    };
  }

  // ------------------------------------------- step kinds dropped on a "+"

  /** A step kind dragged in from the editor may drop here, while editing is open. */
  dragOver(event: DragEvent) {
    if (
      !this.locked() &&
      event.dataTransfer?.types.includes("application/weave-step")
    )
      this.host().allowDrop(event);
  }
  async dropOn(event: DragEvent) {
    if (!event.dataTransfer?.types.includes("application/weave-step")) return;
    event.preventDefault();
    const over = (event.target as Element).closest?.("[data-insert]");
    const insert = over ? this.insertOf(over) : null;
    if (insert) await this.host().dropStep(event, insert);
    else this.host().notify("Drop the step on a + to place it.");
  }

  // ---------------------------------------------------------- viewport

  wheel(event: WheelEvent) {
    event.preventDefault();
    this.showWhilePanning();
    const box = this.root().nativeElement.getBoundingClientRect();
    if (event.ctrlKey || event.metaKey)
      this.setView(
        zoomAt(this.view, wheelFactor(event.deltaY), {
          x: event.clientX - box.left,
          y: event.clientY - box.top,
        }),
      );
    else {
      const sideways = event.shiftKey && !event.deltaX;
      this.setView({
        zoom: this.view.zoom,
        pan: {
          x: this.view.pan.x - (sideways ? event.deltaY : event.deltaX),
          y: this.view.pan.y - (sideways ? 0 : event.deltaY),
        },
      });
    }
  }
  /** Focus scrolls the canvas to show a tile; that scroll becomes pan. */
  scrolled(event: Event) {
    const element = event.target as HTMLElement;
    const dx = element.scrollLeft;
    const dy = element.scrollTop;
    if (!dx && !dy) return;
    element.scrollLeft = 0;
    element.scrollTop = 0;
    this.setView({
      zoom: this.view.zoom,
      pan: { x: this.view.pan.x - dx, y: this.view.pan.y - dy },
    });
  }
  zoomBy(factor: number) {
    const root = this.root().nativeElement;
    this.setView(
      zoomAt(this.view, factor, {
        x: root.clientWidth / 2,
        y: root.clientHeight / 2,
      }),
    );
  }
  /**
   * Fit view, also the view a workflow opens with: the whole workflow when
   * it fits at 50% or more, else 50% from the trigger (openView).
   */
  fit(): boolean {
    const root = this.root().nativeElement;
    if (!root.clientWidth || !root.clientHeight) return false;
    this.setView(
      openView(this.fitBounds(), {
        width: root.clientWidth,
        height: root.clientHeight,
      }),
    );
    return true;
  }
  /** What Fit view shows: the steps and every note. */
  private fitBounds(): LtrBounds {
    const bounds = this.layout().bounds;
    const notes = this.noteViews();
    if (!notes.length) return bounds;
    const steps = this.layout().tiles.length > 0;
    return {
      minX: Math.min(
        ...(steps ? [bounds.minX] : []),
        ...notes.map((note) => note.x),
      ),
      minY: Math.min(
        ...(steps ? [bounds.minY] : []),
        ...notes.map((note) => note.y),
      ),
      maxX: Math.max(
        ...(steps ? [bounds.maxX] : []),
        ...notes.map((note) => note.x + note.width),
      ),
      maxY: Math.max(
        ...(steps ? [bounds.maxY] : []),
        ...notes.map((note) => note.y + note.height),
      ),
    };
  }
  /** Opens a workflow the canvas hasn't shown yet with Fit view. */
  fitIfNew() {
    const opened = this.host().model.opened;
    if (this.ready && this.fitted !== opened && this.fit()) {
      this.fitted = opened;
      this.frameRecorded();
    }
  }
  /** The step the drawn run was last framed on, and the run. */
  private framed = "";
  /** The playback Execute workflow last framed, and when. */
  private framedPlay: {
    trace: readonly unknown[];
    phase: "start" | "end";
  } | null = null;
  /**
   * The canvas area a run is framed in: above the band that holds the canvas
   * tools, and clear of the run log, which docks over the canvas's right
   * side (a sheet over its bottom on narrow windows).
   */
  private runArea(): { width: number; height: number } {
    const root = this.root().nativeElement;
    const frame = root.getBoundingClientRect();
    const tools = [
      ...root.querySelectorAll<HTMLElement>(
        ".canvas-v2-tools, .canvas-v2-tools-menu, .canvas-read-only",
      ),
    ].reduce((most, item) => Math.max(most, item.offsetHeight), 0);
    let width = root.clientWidth;
    let height = Math.max(1, root.clientHeight - (16 + tools + 8));
    const log = root.closest(".canvas-panel")?.querySelector("weave-run-log");
    const box = log?.getBoundingClientRect();
    if (box?.width && box.height) {
      if (box.top <= frame.top + 1)
        width = Math.max(1, Math.min(width, box.left - frame.left));
      else height = Math.max(1, Math.min(height, box.top - frame.top));
    }
    return { width, height };
  }
  /**
   * Frames the run Execute workflow plays back in a workflow with loops or
   * transactions: the whole workflow at 55% or more; else the one holding the
   * step it failed or is at (else the last it finished); else that step at 60%.
   */
  private frameExecution() {
    const run = this.host().canvasRun();
    const root = this.root().nativeElement;
    if (run?.mode !== "simulated" || !run.trace) return;
    if (!this.ready || !root.clientWidth) return;
    const layout = this.layout();
    // Workflows without frames keep their steps in sight as before (keepRunInView).
    if (!layout.frames.length) return;
    const frames = this.framesMemo(layout);
    const order = layout.tiles.map((tile) => tile.id);
    const at =
      run.current.find((id) => order.includes(id)) ??
      [...order].reverse().find((id) => run.done.includes(id)) ??
      null;
    const around = at
      ? frames.has(at)
        ? at
        : this.loopsAroundOf(layout, frames)(at).at(-1)
      : undefined;
    const frame = around ? frames.get(around) : undefined;
    const tile = layout.tiles.find((item) => item.id === at);
    const halves = this.labelTextHalves(layout);
    const outlineAt = (zoom: number) => {
      const bounds = runOutline(layout, zoom, (id) => halves.get(id));
      return {
        x: bounds.minX,
        y: bounds.minY,
        width: bounds.maxX - bounds.minX,
        height: bounds.maxY - bounds.minY,
      };
    };
    this.framedView = this.frameView(
      frameExecuted(
        outlineAt,
        frame
          ? { x: frame.x, y: frame.y, width: frame.width, height: frame.height }
          : null,
        tile
          ? {
              x: tile.x,
              y: tile.y,
              width: tile.width,
              height: tile.labelY + LTR.labelHeight - tile.y,
            }
          : null,
        this.runArea(),
      ),
    );
  }
  /**
   * Frames a run that happened (the Runs tab) in the area the canvas tools
   * leave: the whole workflow from 100% to 60%, else the step that failed,
   * runs or finished last, centered at 60%. Again only once the run moves on.
   */
  private frameRecorded() {
    const run = this.host().canvasRun();
    const root = this.root().nativeElement;
    if (!isRecordedRun(run) || !this.ready || !root.clientWidth) return;
    const layout = this.layout();
    const focus = framedStep(
      run,
      layout.tiles.map((tile) => tile.id),
    );
    const key = `${focus}|${run.status}`;
    if (key === this.framed) return;
    this.framed = key;
    const tile = layout.tiles.find((item) => item.id === focus);
    // The transaction the step sits in, the innermost: its header says how it stands.
    const frame = tile
      ? (layout.frames
          .filter(
            (one) =>
              one.transaction &&
              one.x <= tile.x &&
              tile.x + tile.width <= one.x + one.width &&
              one.y <= tile.y &&
              tile.y + tile.height <= one.y + one.height,
          )
          .sort((a, b) => b.depth - a.depth)[0] ?? null)
      : null;
    const halves = this.labelTextHalves(layout);
    const outlineAt = (zoom: number) => {
      const bounds = runOutline(layout, zoom, (id) => halves.get(id));
      return {
        x: bounds.minX,
        y: bounds.minY,
        width: bounds.maxX - bounds.minX,
        height: bounds.maxY - bounds.minY,
      };
    };
    const tools = [
      ...root.querySelectorAll<HTMLElement>(
        ".canvas-v2-tools, .canvas-v2-tools-menu, .canvas-read-only",
      ),
    ].reduce((most, item) => Math.max(most, item.offsetHeight), 0);
    this.framedView = this.frameView(
      frameRun(
        outlineAt,
        tile
          ? {
              x: tile.x,
              y: tile.y,
              width: tile.width,
              height: tile.labelY + LTR.labelHeight - tile.y,
            }
          : null,
        {
          width: root.clientWidth,
          // The band at the bottom that holds the canvas tools.
          height: Math.max(1, root.clientHeight - (16 + tools + 8)),
        },
        frame,
      ),
    );
  }
  /**
   * Half the widest line of each tile's label as drawn now, unscaled (canvas
   * units at a label scale of 1), so the frame counts text, not the label's
   * wider block. The zoom on screen is read from a drawn tile: the view may
   * have changed since the page was last drawn.
   */
  private labelTextHalves(layout: LtrLayout): Map<string, number> {
    const halves = new Map<string, number>();
    const root = this.root().nativeElement;
    const sample = layout.tiles[0];
    const body = sample
      ? root.querySelector<HTMLElement>(
          `.tile-node[data-tile="${CSS.escape(sample.id)}"] .tile-body`,
        )
      : null;
    const shown = body ? body.getBoundingClientRect().width / sample.width : 0;
    if (!shown) return halves;
    const scale = labelScale(shown);
    for (const node of root.querySelectorAll<HTMLElement>(
      ".tile-node[data-tile]",
    )) {
      let widest = 0;
      for (const line of node.querySelectorAll<HTMLElement>(
        ".tile-label strong, .tile-label span",
      ))
        widest = Math.max(widest, line.getBoundingClientRect().width);
      const id = node.dataset["tile"];
      if (id && widest) halves.set(id, widest / shown / scale / 2);
    }
    return halves;
  }
  /** The view the run was last framed with; any pan or zoom since replaces it. */
  private framedView: View | null = null;
  private frameView(view: View): View {
    this.setView(view);
    return this.view;
  }
  /**
   * The canvas column changed size: a run still framed as Studio left it is
   * framed again; one the person panned or zoomed since stays as they left it.
   */
  private reframeOnResize() {
    if (!this.framedView || this.view !== this.framedView) return;
    this.framed = "";
    this.frameRecorded();
    this.frameExecution();
  }
  /** Pans so a tile and its label sit at least `margin` px inside the canvas. */
  /**
   * Brings the steps the last execution reached (and the trigger it started
   * from) into the canvas's visible area, above the floating canvas tools:
   * at this zoom when they fit, else zoomed out as far as 40%. The view then
   * settles where no tile is cut at an edge, keeping the last of those steps
   * and as many of the others as fit in sight. Nothing moves when they all are.
   */
  keepRunInView(stage = 0) {
    const h = this.host();
    const root = this.root().nativeElement;
    if (this.lifetime.destroyed || !root.clientWidth || !root.clientHeight)
      return;
    // A run of a workflow with frames is framed as Execute workflow frames it.
    if (h.canvasRun()?.trace && this.layout().frames.length) return;
    const frame = root.getBoundingClientRect();
    // Tiles as drawn (body, label, summary line), in world units.
    const { zoom, pan } = this.view;
    const tiles = [...root.querySelectorAll<HTMLElement>(".tile-node")]
      .map((node) => {
        const boxes = [
          ...node.querySelectorAll<HTMLElement>(
            ".tile-body, .tile-label, .tile-output",
          ),
        ]
          .map((part) => part.getBoundingClientRect())
          .filter((box) => box.width > 0 && box.height > 0);
        if (!boxes.length) return null;
        const left = Math.min(...boxes.map((box) => box.left)) - frame.left;
        const top = Math.min(...boxes.map((box) => box.top)) - frame.top;
        const right = Math.max(...boxes.map((box) => box.right)) - frame.left;
        const bottom = Math.max(...boxes.map((box) => box.bottom)) - frame.top;
        return {
          id: node.dataset["tile"] ?? "",
          x: (left - pan.x) / zoom,
          y: (top - pan.y) / zoom,
          right: (right - pan.x) / zoom,
          bottom: (bottom - pan.y) / zoom,
        };
      })
      .filter((tile) => tile !== null);
    const steps = tiles.filter(
      (tile) => !tile.id.startsWith("$") && h.ranInRun?.(tile.id),
    );
    if (!steps.length) return;
    const ran = [
      ...tiles.filter((tile) => tile.id.startsWith("$trigger:")),
      ...steps,
    ];
    const last = steps.reduce((a, b) => (b.x > a.x ? b : a));
    // The area the tiles may use: the canvas above its floating tools.
    let height = root.clientHeight;
    for (const tools of root.querySelectorAll<HTMLElement>(
      ".canvas-tools, .canvas-v2-tools, .canvas-v2-tools-menu",
    )) {
      const box = tools.getBoundingClientRect();
      if (box.width && box.height)
        height = Math.min(height, box.top - frame.top);
    }
    // The run log docks over the canvas's right side (a sheet over its
    // bottom on narrow windows): the tiles keep clear of it.
    let width = root.clientWidth;
    const log = root.closest(".canvas-panel")?.querySelector("weave-run-log");
    if (log) {
      const box = log.getBoundingClientRect();
      if (box.width && box.height) {
        if (box.top <= frame.top + 1)
          width = Math.min(width, box.left - frame.left);
        else height = Math.min(height, box.top - frame.top);
      }
    }
    const margin = 4;
    const span = {
      x: Math.min(...ran.map((tile) => tile.x)),
      y: Math.min(...ran.map((tile) => tile.y)),
      right: Math.max(...ran.map((tile) => tile.right)),
      bottom: Math.max(...ran.map((tile) => tile.bottom)),
    };
    const inside = (z: number, px: number, py: number, t: typeof span) =>
      t.x * z + px >= margin - 0.5 &&
      t.y * z + py >= margin - 0.5 &&
      t.right * z + px <= width - margin + 0.5 &&
      t.bottom * z + py <= height - margin + 0.5;
    if (ran.every((tile) => inside(zoom, pan.x, pan.y, tile))) return;
    const room = Math.min(
      (width - 2 * margin) / (span.right - span.x),
      (height - 2 * margin) / (span.bottom - span.y),
    );
    // Down to 40%, where tiles still show their labels. Labels change size
    // with the zoom on narrow windows, so the place is chosen once the new
    // zoom has drawn.
    const z = stage > 0 || room >= zoom ? zoom : Math.max(room, 0.4);
    if (z !== zoom) {
      this.setView(
        zoomAt(this.view, z / zoom, { x: width / 2, y: height / 2 }),
      );
      afterNextRender(() => this.keepRunInView(1), {
        injector: this.injector,
      });
      return;
    }
    // Offsets that put a tile's edge on the area's edge, and the one that
    // centers the run: the candidates where nothing is cut.
    const xs = new Set<number>([
      (width - (span.x + span.right) * z) / 2,
      margin - span.x * z,
      width - margin - span.right * z,
    ]);
    const ys = new Set<number>([
      (height - (span.y + span.bottom) * z) / 2,
      margin - span.y * z,
      height - margin - span.bottom * z,
    ]);
    for (const tile of tiles) {
      xs.add(margin - tile.x * z);
      xs.add(width - margin - tile.right * z);
      xs.add(-tile.right * z - 1);
      xs.add(width - tile.x * z + 1);
      ys.add(margin - tile.y * z);
      ys.add(height - margin - tile.bottom * z);
      ys.add(-tile.bottom * z - 1);
      ys.add(height - tile.y * z + 1);
    }
    const out = (px: number, py: number, t: typeof span) =>
      t.right * z + px <= 0 ||
      t.x * z + px >= width ||
      t.bottom * z + py <= 0 ||
      t.y * z + py >= height;
    let best: { x: number; y: number; score: number } | null = null;
    for (const x of xs)
      for (const y of ys) {
        if (!tiles.every((t) => inside(z, x, y, t) || out(x, y, t))) continue;
        const shown = ran.filter((t) => inside(z, x, y, t)).length;
        const score =
          shown * 4 +
          (inside(z, x, y, last) ? 1000 : 0) -
          (Math.abs(x - pan.x) + Math.abs(y - pan.y)) / 100000;
        if (!best || score > best.score) best = { x, y, score };
      }
    // The last step can't be shown without cutting a tile: the columns
    // don't divide the width. Zoom so a whole number of them does, once.
    if ((!best || best.score < 1000) && stage < 2) {
      const row = ran
        .filter((t) => Math.abs(t.y - last.y) < 1)
        .sort((a, b) => a.x - b.x);
      const steps = row.slice(1).map((t, i) => (t.x - row[i].x) * z);
      const pitch = steps.length ? Math.min(...steps) : 0;
      if (pitch > 0) {
        const columns = Math.max(1, Math.floor((width - margin) / pitch));
        const snapped = Math.min(1, (z * (width - margin)) / (columns * pitch));
        this.setView(
          zoomAt(this.view, snapped / z, { x: width / 2, y: height / 2 }),
        );
        afterNextRender(() => this.keepRunInView(2), {
          injector: this.injector,
        });
        return;
      }
    }
    if (best) this.setView({ zoom: z, pan: { x: best.x, y: best.y } });
    else
      this.setView(
        openView(
          { minX: span.x, minY: span.y, maxX: span.right, maxY: span.bottom },
          { width, height },
        ),
      );
    this.cdr.markForCheck();
  }
  revealTile(id: string, margin = 64) {
    const layout = this.layout();
    const tile = layout.tiles.find((item) => item.id === id);
    const root = this.root().nativeElement;
    if (!tile || !root.clientWidth) return;
    const size = { width: root.clientWidth, height: root.clientHeight };
    // A frame shows whole; where that misses with the usual
    // margin, with less, and else from its header's start.
    const frame = layout.frames.find((item) => item.id === id);
    const rect = frame
      ? { x: frame.x, y: frame.y, width: frame.width, height: frame.height }
      : {
          x: tile.x,
          y: tile.y,
          width: tile.width,
          height: tile.labelY + LTR.labelHeight - tile.y,
        };
    const room = Math.min(
      margin,
      Math.max(0, (size.width - rect.width * this.view.zoom) / 2),
      Math.max(0, (size.height - rect.height * this.view.zoom) / 2),
    );
    const pan = reveal(this.view, rect, size, frame ? room : margin);
    if (pan.x !== this.view.pan.x || pan.y !== this.view.pan.y)
      this.setView({ zoom: this.view.zoom, pan });
  }

  /** Returns from a dialog to a current tile, revealing it after any resize. */
  restoreFocus(target: string, current: () => boolean) {
    const id =
      target === "$trigger"
        ? this.layout().tiles.find((tile) => tile.id.startsWith("$trigger:"))
            ?.id
        : target;
    if (!id || this.lifetime.destroyed || !current()) return;
    this.revealTile(id);
    this.cdr.markForCheck();
    afterNextRender(
      () =>
        setTimeout(() => {
          if (this.lifetime.destroyed || !current()) return;
          const tile = this.root().nativeElement.querySelector<HTMLElement>(
            `[data-tile="${CSS.escape(id)}"] .tile-body`,
          );
          if (tile?.isConnected) tile.focus({ preventScroll: true });
        }),
      { injector: this.injector },
    );
  }

  // ---------------------------------------- selection, box and minimap

  clearSelection() {
    if (!this.selection.ids.length) return;
    this.selection = NO_SELECTION;
    this.seenSelected = "";
    void this.host().deselect();
  }
  /** How many steps the selection toolbar counts: the top-level ones. */
  selectedCount(): number {
    return topLevel(this.selection, this.places()).length;
  }
  duplicateBlocked(): string | null {
    return blockedReason("duplicate", this.selection, this.places());
  }
  /** Why nothing can change now, or null. */
  lockedReason(): string | null {
    const h = this.host();
    if (h.viewingRuns) {
      const run = h.runData?.label();
      return run
        ? `You're looking at ${run}. Go back to editing to change the workflow.`
        : "The workflow is read-only on the Runs tab. Go back to editing to change it.";
    }
    if (h.editingLocked) return "Editing is paused while the simulation runs.";
    if (h.model.readonly) return "Fix the source before changing steps.";
    return null;
  }
  async duplicateSelection() {
    const reason = this.lockedReason() ?? this.duplicateBlocked();
    if (reason) return this.host().notify(reason);
    await this.host().duplicateSteps(topLevel(this.selection, this.places()));
  }
  /** Why Group in a transaction can't run on a selection, or null. */
  groupBlocked(chosen: Selection = this.selection): string | null {
    const h = this.host();
    const places = this.places();
    const run = contiguity(chosen, places);
    return (
      this.targetLacks ??
      blockedReason("group", chosen, places) ??
      (run.ok
        ? this.nestedMemo(
            h.tick(),
            h.model.definition,
            run.owner,
            run.from,
            run.to,
          )
        : null)
    );
  }
  private readonly nestedMemo = memo(
    (
      _tick: number,
      workflow: Workflow,
      owner: string,
      from: number,
      to: number,
    ) => nestedReason(workflow, { owner, from, to }),
  );
  /** Why the target can't run transactions, once it is known. */
  private targetLacks: string | null = null;
  /** What the target runs couldn't be read: no reason, and not known to run them. */
  private targetUnread = false;
  private targetRead: Promise<void> | null = null;
  /**
   * Asks what the target runs, once for each selection of several steps: a
   * read that failed is asked again with the next one or with a press, never
   * by drawing.
   */
  private askTarget() {
    const h = this.host();
    this.targetRead = Promise.all([
      import("../add-step/catalog-sources"),
      import("../add-step/entries"),
    ])
      .then(async ([{ loadLanguage }, { gateReason }]) => {
        const language = await loadLanguage(h.api, !!h.profile);
        this.targetUnread = !language;
        this.targetLacks =
          language &&
          gateReason(
            "flow.transaction",
            "transaction",
            true,
            language,
            "transactions",
          );
      })
      .catch(() => {
        this.targetUnread = true;
        this.targetLacks = null;
      })
      .then(() => this.cdr.markForCheck());
  }
  /** The steps waiting for an answer about the later reads grouping would break. */
  readonly grouping = signal<GroupRequest | null>(null);
  /**
   * Groups the selected steps in a transaction as one undo step. Later reads
   * of their data would break, so those are listed first, with Cancel ahead.
   */
  async groupSelection() {
    // A second press while the platform is asked adds nothing.
    if (this.groupAsked) return;
    this.groupAsked = true;
    try {
      await this.askAndGroup();
    } finally {
      this.groupAsked = false;
    }
  }
  private groupAsked = false;
  private async askAndGroup() {
    const h = this.host();
    const model = h.model;
    const opened = model.opened;
    // The steps asked about: an answer that arrives after they changed groups none.
    const chosen = this.selection;
    const ids = topLevel(chosen, this.places()).join();
    const here = () => h.model === model && model.opened === opened;
    if (!this.targetRead || this.targetUnread) this.askTarget();
    await this.targetRead;
    if (!here()) return;
    const reason =
      this.lockedReason() ??
      this.groupBlocked(chosen) ??
      (this.targetUnread ? TARGET_UNREAD : null);
    if (reason) return h.notify(reason);
    if (!(await h.ensureApplied()) || !here()) return;
    const run = contiguity(chosen, this.places());
    if (!run.ok || run.ids.join() !== ids) return h.notify(GROUP_CHANGED);
    const grouped = groupInTransaction(
      model.definition,
      run,
      nextFreeId("transaction", model.stepIdSet()),
    );
    if ("refused" in grouped) return h.notify(grouped.refused);
    const request: GroupRequest = {
      model,
      opened,
      revision: model.revision,
      workflow: model.definition,
      run,
      count: run.ids.length,
      grouped,
    };
    if (grouped.outsideReads.length) this.grouping.set(request);
    else this.applyGrouping(request);
  }
  groupAnswered(anyway: boolean) {
    const request = this.grouping();
    this.grouping.set(null);
    if (request && anyway) this.applyGrouping(request);
  }
  private applyGrouping({
    model,
    opened,
    revision,
    run,
    count,
    grouped,
  }: GroupRequest) {
    const h = this.host();
    const here = (at: number) =>
      h.model === model && model.opened === opened && model.revision === at;
    if (!here(revision)) return h.notify(GROUP_CHANGED);
    h.perform(() => applyGroup(model, run, grouped));
    if (h.error) return;
    const id = model.selected;
    const after = model.revision;
    this.choose(only(id));
    this.focusTileLater(id);
    h.notify(`Grouped ${count} ${count === 1 ? "step" : "steps"} in ${id}.`, {
      label: "Undo",
      run: async () => {
        const done = await h.undoIfUnchanged(() => here(after));
        if (done === "changed")
          h.notify("The workflow changed since. Use Undo in the toolbar.");
      },
    });
  }
  async removeSelection() {
    const reason = this.lockedReason();
    if (reason) return this.host().notify(reason);
    await this.host().removeSteps(topLevel(this.selection, this.places()));
  }
  /** Space held: a drag pans. */
  trackSpace(event: KeyboardEvent) {
    if (event.key !== " " || typingIn(event.target)) return;
    const target = event.target as HTMLElement;
    const tile = target.classList.contains("tile-body");
    const wasHeld = this.space;
    this.space = event.type === "keydown";
    if (this.space) {
      if (!event.repeat) this.spacePanned = false;
      if (tile) event.preventDefault();
    } else {
      const panned = this.spacePanned;
      this.spacePanned = false;
      if (panned || tile) event.preventDefault();
      if (
        wasHeld &&
        !panned &&
        tile &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      )
        this.run("openStepDetails", target);
    }
  }
  dragStarted(event: FDragStartedEvent) {
    if (event.kind === "selection-area")
      this.box = { additive: this.boxAdditive, ids: [] };
    else {
      this.viewDragging = true;
      this.panning = true;
      clearTimeout(this.panningTimer);
    }
    this.cdr.markForCheck();
  }
  boxSelected(event: FSelectionChangeEvent) {
    if (this.box) this.box.ids = event.nodeIds;
  }
  /**
   * The boxed steps arrive right after the drag ends: apply them then. A
   * box drawn with Shift adds to the selection. Like a click, it never
   * lists a group together with a step inside it.
   */
  dragEnded() {
    if (this.viewDragging) {
      this.viewDragging = false;
      this.showWhilePanning();
    }
    const box = this.box;
    if (!box) return;
    queueMicrotask(() => {
      if (this.box !== box) return;
      this.box = null;
      const places = this.places();
      const ids = box.ids.filter((id) => places.has(id));
      const boxed = box.additive
        ? selectionOf(
            [...this.selection.ids, ...ids],
            ids[0] ?? this.selection.focus,
          )
        : selectionOf(ids);
      const next = selectionOf(topLevel(boxed, places), boxed.focus);
      // The next box starts from nothing: what it adds comes from this
      // selection, not from steps the library still holds.
      this.flow()?.clearSelection();
      this.choose(next);
      this.cdr.markForCheck();
    });
  }
  /** The view moved by a drag or the minimap. */
  canvasMoved(event: FCanvasChangeEvent) {
    const { x, y } = event.position;
    if (
      event.scale === this.view.zoom &&
      x === this.view.pan.x &&
      y === this.view.pan.y
    )
      return;
    this.setView({ zoom: event.scale, pan: { x, y } });
    this.showWhilePanning();
  }
  /** "Show minimap": kept for this viewer, or for this session when browser storage refuses. */
  toggleMinimap() {
    this.minimapOn = !this.minimapOn;
    if (!setMinimapPinned(this.minimapOn) && !this.minimapNoticeShown) {
      this.minimapNoticeShown = true;
      this.host().notify(CHOICE_NOT_KEPT);
    }
  }
  /** The minimap shows while the view moves, then fades. */
  private showWhilePanning() {
    this.panning = true;
    clearTimeout(this.panningTimer);
    this.panningTimer = setTimeout(() => {
      this.panning = false;
      this.cdr.markForCheck();
    }, 1200);
  }

  // ----------------------------------------------------------- keyboard

  /**
   * Keys on the canvas: the canvas rows of the shortcut table. Commands
   * about steps act from a step or the canvas itself; on a "+", a tool, a
   * toolbar or a menu, keys act on that control.
   */
  key(event: KeyboardEvent) {
    const into = event.target as HTMLElement;
    const noteId =
      into.closest?.("[data-note]")?.getAttribute("data-note") ?? "";
    // A note's text box keeps its keys, its own undo and the paste included.
    if (noteId && into.matches("textarea")) return;
    if (noteId && !into.closest("[role=menu], .sticky-note-toolbar")) {
      const command = noteCommand(event, this.platform);
      if (command && this.runNote(command, noteId, event.shiftKey)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }
    this.trackSpace(event);
    const target = event.target as HTMLElement;
    // A control that handled the key, or an open menu, owns it.
    if (event.defaultPrevented || target.closest("[role=menu]")) return;
    const pending = this.pendingFocus;
    const slotFor = pending
      ? pending.slot
        ? this.bodySlot(pending.id)
        : ""
      : target.closest<HTMLElement>("[data-slot-for]")?.dataset["insertOwner"];
    if (slotFor && this.slotKey(event, slotFor)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    // On its way to an empty frame's Add a step, keys act on that slot:
    // Enter opens it, and the commands about steps wait for it.
    if (pending?.slot && event.key === "Enter" && !modified(event)) {
      const slot = this.root().nativeElement.querySelector<HTMLElement>(
        this.slotSelector(this.bodySlot(pending.id)),
      );
      this.pendingFocus = null;
      if (slot) this.insertAt(slot);
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const typing = typingIn(target);
    const onStep =
      !pending?.slot &&
      (target === this.root().nativeElement ||
        target.classList.contains("tile-body") ||
        !!pending);
    const command = canvasCommand(event, {
      platform: this.platform,
      typing,
      onStep,
    });
    if (!command || !this.run(command, target)) return;
    event.preventDefault();
    event.stopPropagation();
  }
  /** Runs a command; false when it had nothing to do, so the key goes on. */
  run(command: KeymapCommand, target: HTMLElement): boolean {
    const h = this.host();
    const places = this.places();
    // Focus on a tile acts on it, or on the tile a key is sending it to;
    // focus on the canvas, on the selection's focus.
    const pending = this.pendingFocus;
    const focus =
      (pending && !pending.slot ? pending.id : null) ??
      target.closest("[data-tile]")?.getAttribute("data-tile") ??
      this.selection.focus ??
      "";
    const step = places.has(focus) ? focus : "";
    switch (command) {
      case "zoomIn":
        this.zoomBy(1.2);
        return true;
      case "zoomOut":
        this.zoomBy(1 / 1.2);
        return true;
      case "zoomReset":
        this.zoomBy(1 / this.view.zoom);
        return true;
      case "fitView":
        this.fit();
        return true;
      case "openStepDetails":
        if (!step && !focus.startsWith("$trigger:") && focus !== "$end")
          return false;
        this.openDetails(step || focus);
        return true;
      case "renameStep":
        if (!step) return false;
        void h.openStep(step, "rename");
        return true;
      case "openAddStep":
      case "searchAddStep":
        this.addStep(target, focus);
        return true;
      case "selectAll":
        return this.selectAll(step);
      case "togglePin": {
        // Pins are the draft's test data: nothing changes them while the
        // canvas is read-only (the Runs tab, a simulation).
        const locked = this.lockedReason();
        if (locked) {
          h.notify(locked);
          return true;
        }
        const chosen = this.selection.ids.length
          ? [...this.selection.ids]
          : step
            ? [step]
            : [];
        if (!chosen.length) return false;
        const pinnable = chosen.filter(
          (id) => places.has(id) && this.pinnable(id),
        );
        if (pinnable.length) h.togglePins(pinnable);
        else h.notify("This step's output can't be pinned.");
        return true;
      }
      case "duplicate": {
        const chosen = this.keyTargets(target, step);
        const reason =
          this.lockedReason() ?? blockedReason("duplicate", chosen, places);
        if (reason) h.notify(reason);
        else void h.duplicateSteps(topLevel(chosen, places));
        return true;
      }
      case "groupInTransaction":
        void this.groupSelection();
        return true;
      case "deleteSelection": {
        const chosen = focus.startsWith("$trigger:")
          ? this.intentOf(focus)
          : null;
        if (chosen && target.closest("[data-trigger]")) {
          const reason = this.lockedReason();
          if (reason) h.notify(reason);
          else void h.removeTrigger(chosen.id);
          return true;
        }
        const ids = topLevel(this.keyTargets(target, step), places);
        if (!ids.length) return false;
        const reason = this.lockedReason();
        if (reason) h.notify(reason);
        else void h.removeSteps(ids);
        return true;
      }
      case "undo":
        h.undo();
        return true;
      case "redo":
        h.redo();
        return true;
      case "previousStep":
        return this.moveFocus(focus, "previous");
      case "nextStep":
        return this.moveFocus(focus, "next");
      case "laneAbove":
        return this.moveFocus(focus, "above");
      case "laneBelow":
        return this.focusChips(focus) || this.moveFocus(focus, "below");
      case "extendUpstream":
      case "extendDownstream":
        return this.extend(
          step,
          command === "extendUpstream" ? "upstream" : "downstream",
        );
      case "copy":
      case "cut":
        void this.copySelection(
          command === "cut",
          this.keyTargets(target, step),
        );
        return true;
      case "paste":
        // The browser's paste event brings the clipboard's text: pasteEvent.
        return false;
      case "tidyLayout":
        this.tidy();
        return true;
      case "addStickyNote":
        this.addNote();
        return true;
      case "save":
        h.saveShortcut();
        return true;
      case "escape":
        return this.escape(target);
      case "showShortcuts":
        this.sheetOpen = true;
        return true;
      case "executeWorkflow":
        if (!h.executeWorkflow) return false;
        h.executeWorkflow();
        return true;
      case "toggleRunLog":
        if (!h.toggleRunLog) return false;
        h.toggleRunLog();
        return true;
      case "toggleBreakpoint": {
        const at = step ?? this.selection.ids[0];
        if (!at || !h.toggleBreakpoint) return false;
        h.toggleBreakpoint(at);
        return true;
      }
      default:
        return false;
    }
  }
  /**
   * The steps a key acts on: the selection when focus is on the canvas or
   * on a step the selection covers, else the step with focus alone. The
   * trigger and End are not steps.
   */
  private keyTargets(target: HTMLElement, step: string): Selection {
    if (!target.closest("[data-tile]")) return this.selection;
    if (!step) return NO_SELECTION;
    return covered(this.selection, this.places()).has(step)
      ? this.selection
      : only(step);
  }
  /**
   * Makes a selection the canvas's, and its focus the editor's selected step.
   * The Runs tab keeps no selection of its own, as for a click: the keys and
   * a box only mark the step the editor shows, so Escape and Enter never act
   * on a selection nobody can see.
   */
  private choose(next: Selection) {
    this.selection = this.viewingRuns() ? NO_SELECTION : next;
    this.seenSelected = next.focus ?? "";
    const h = this.host();
    if (next.focus) void h.selectStep(next.focus, false);
    else void h.deselect();
  }
  /** ↓ on an AI agent's tile: its first chip, when its chips show. */
  private focusChips(focus: string): boolean {
    const row = this.chips().find((candidate) => candidate.step === focus);
    if (!row?.chips.length) return false;
    const chip = this.root().nativeElement.querySelector<HTMLElement>(
      `.sub-node-chip[data-chip-step="${CSS.escape(focus)}"][data-chip-slot="${CSS.escape(row.chips[0].id)}"]`,
    );
    if (!chip) return false;
    // Below 60% the chips are hidden and leave the keyboard order: ↓ goes on.
    chip.focus();
    return document.activeElement === chip;
  }
  /** Arrow keys: focus (and select) the neighbor in that direction. */
  private moveFocus(
    from: string,
    direction: Direction,
    /** From an empty frame's slot: on past the frame. */
    pastBody = false,
  ): boolean {
    const start = from || this.active();
    // An empty frame's "Add a step" is the way into it.
    const slot = direction === "next" && !pastBody && this.bodySlot(start);
    if (slot) {
      this.focusLater(start, this.slotSelector(slot), true);
      return true;
    }
    const next = neighbor(this.layout(), start, direction);
    if (!next) return true;
    if (this.places().has(next)) this.choose(only(next));
    this.focusTileLater(next);
    return true;
  }
  /** Shift+← and Shift+→: add the step before or after the focused one, and focus it. */
  private extend(step: string, direction: "upstream" | "downstream"): boolean {
    if (!step) return false;
    const base = this.selection.ids.includes(step)
      ? { ...this.selection, focus: step }
      : only(step);
    const next = extended(base, this.places(), direction);
    this.choose(next);
    this.focusTileLater(next.focus ?? step);
    return true;
  }
  /**
   * Ctrl/Cmd+A: every step of the main sequence, which covers the steps
   * inside its groups. The focused step, or the group holding it, keeps focus.
   */
  private selectAll(step: string): boolean {
    const places = this.places();
    const ids = [...places.values()]
      .filter((place) => place.owner === "root")
      .map((place) => place.id);
    if (!ids.length) return false;
    let top = step;
    while (places.get(top)?.parent) top = places.get(top)!.parent!;
    this.choose(selectionOf(ids, top || ids[0]));
    return true;
  }
  private focusTileLater(id: string) {
    this.focusLater(id, `[data-tile="${CSS.escape(id)}"] .tile-body`);
  }
  /** The sequence a loop's or a transaction's "Add a step" slot adds to, while its frame is empty; else "". */
  private bodySlot(id: string): string {
    return (
      this.layout().slots.find(
        ({ owner }) => owner === `${id}/body` || owner === `${id}/steps`,
      )?.owner ?? ""
    );
  }
  private slotSelector(owner: string): string {
    return `.lane-slot[data-insert-owner="${CSS.escape(owner)}"]`;
  }
  /**
   * ← and → on an empty frame's "Add a step": back to the frame's header, or
   * on past it, as from its last step. Enter is the button's own.
   */
  private slotKey(event: KeyboardEvent, owner: string): boolean {
    if (modified(event)) return false;
    const id = owner.slice(0, owner.indexOf("/"));
    if (!id || this.bodySlot(id) !== owner) return false;
    if (event.key === "ArrowLeft") {
      if (this.places().has(id)) this.choose(only(id));
      this.focusTileLater(id);
      return true;
    }
    if (event.key === "ArrowRight") return this.moveFocus(id, "next", true);
    return false;
  }
  /**
   * Focuses an element of a tile's group once the canvas has drawn that
   * tile in view. A later key that sends focus elsewhere first wins.
   */
  private focusLater(id: string, selector: string, slot = false) {
    const pending = { id, slot };
    this.pendingFocus = pending;
    this.cdr.markForCheck();
    afterNextRender(
      () => {
        if (this.pendingFocus !== pending) return;
        // The canvas moves its own view first, and the step takes focus
        // once it is drawn there. A focus that scrolled the flow would move
        // the view again, from where the step was before.
        this.revealTile(id);
        this.cdr.markForCheck();
        afterNextRender(
          () => {
            if (this.pendingFocus !== pending) return;
            this.pendingFocus = null;
            this.root()
              .nativeElement.querySelector<HTMLElement>(selector)
              ?.focus({ preventScroll: true });
          },
          { injector: this.injector },
        );
      },
      { injector: this.injector },
    );
  }
  /**
   * N and /: today's step picker for the "+" with focus, after the step
   * with focus, or for the first step.
   */
  private addStep(target: HTMLElement, focus: string) {
    const h = this.host();
    const reason = this.lockedReason();
    if (reason) return h.notify(reason);
    // A place refused to the step being moved says why, as a click on it does.
    const control = target.closest<HTMLElement>(
      "[data-insert], [data-refused]",
    );
    if (control) return this.insertAt(control);
    const root = this.root().nativeElement;
    if (!h.model.definition.spec.steps.length) {
      h.openPicker(
        { owner: "root", index: 0 },
        "Add first step",
        root.querySelector<HTMLElement>(".empty-trigger") ?? root,
      );
      return;
    }
    const tile = this.layout().tiles.find((item) => item.id === focus);
    const insert = tile?.after ?? {
      owner: "root",
      index: h.model.definition.spec.steps.length,
    };
    const label = !tile?.after
      ? "Add a step at the end"
      : tile.kind === "trigger"
        ? "Add a step at the start"
        : `Add a step after ${tile.id}`;
    const anchor =
      (tile &&
        root.querySelector<HTMLElement>(
          `[data-tile="${CSS.escape(tile.id)}"] .tile-body`,
        )) ||
      root;
    h.openPicker(insert, label, anchor);
  }
  /**
   * Escape on the canvas, one meaning per press: end a drag or "Move to…",
   * else hide the toolbars on screen, else clear the selection. A field, a
   * dialog or an open menu takes Escape first. Every Escape here also drops
   * a tile waiting for its run: on the Runs tab it goes on to the run's row.
   */
  private escape(target: HTMLElement): boolean {
    this.openWhenShown.set(null);
    if (this.placingNote) {
      this.placingNote = "";
      this.cdr.markForCheck();
      return true;
    }
    if (this.endGesture() || this.hideToolbars(target)) return true;
    if (!this.selection.ids.length) return false;
    const focus = this.selection.focus;
    this.clearSelection();
    // The selection toolbar goes with the selection: focus stays on the canvas.
    if (focus && target.closest(".selection-toolbar"))
      this.focusTileLater(focus);
    return true;
  }
  /** Ends a drag, or a step "Move to…" is placing; false when none is under way. */
  private endGesture(): boolean {
    const h = this.host();
    if (this.dragging()) {
      // Letting go of the pointer then drops nothing and clicks nothing.
      this.cancelledPointer =
        this.panPress?.pointer ?? this.press?.pointer ?? null;
      this.cancelPress();
      return true;
    }
    if (!h.connectingNode && !h.dragPreview) return false;
    h.cancelMove();
    return true;
  }
  // ------------------------------------------------------------- notes

  private readonly notesMemo = memo(
    (layout: LtrLayout, notes: StickyNote[] | undefined): NoteView[] =>
      (notes ?? []).map((note) => {
        const tile = note.anchor
          ? layout.tiles.find((item) => item.id === note.anchor!.stepId)
          : undefined;
        return {
          id: note.id,
          text: note.text,
          color: note.color,
          x: tile ? tile.x + note.anchor!.dx : note.x,
          y: tile ? tile.y + note.anchor!.dy : note.y,
          width: note.width,
          height: note.height,
          anchor: tile?.id ?? "",
          title: noteTitle(note.text),
        };
      }),
  );
  noteViews(): NoteView[] {
    return this.notesMemo(this.layout(), this.host().model.canvas.notes);
  }
  /**
   * Shift+S and the tools' note: under the selected step (anchored), else at
   * the view's center; then the nearest free spot. A step's note keeps clear
   * of every step, name, path label, "+" and other note at this zoom; a free
   * note keeps clear of other notes (Tidy layout moves it off any step it
   * covers), so a second Shift+S never stacks on the first.
   */
  addNote() {
    const h = this.host();
    const reason = this.lockedReason();
    if (reason)
      return h.notify(
        h.model.readonly ? "Fix the source before adding notes." : reason,
      );
    const focus = this.selection.focus ?? h.model.selected;
    const tile = this.layout().tiles.find(
      (item) => item.id === focus && item.step,
    );
    const below = LTR.tile + LTR.labelGap + LTR.labelHeight + 16;
    const box = this.root().nativeElement.getBoundingClientRect();
    const center = this.toWorld(
      box.left + box.width / 2,
      box.top + box.height / 2,
    );
    const notes: Box[] = this.noteViews();
    const spot = freeSpot(
      {
        ...(tile
          ? { x: tile.x, y: tile.y + below }
          : {
              x: center.x - NOTE_SIZES.small.width / 2,
              y: center.y - NOTE_SIZES.small.height / 2,
            }),
        ...NOTE_SIZES.small,
      },
      tile
        ? [...noteObstacles(this.layout(), this.view.zoom), ...notes]
        : notes,
    );
    let added: { canvas: CanvasSidecar; id: string };
    try {
      added = addNote(
        h.model.canvas,
        spot,
        tile
          ? { stepId: tile.id, dx: spot.x - tile.x, dy: spot.y - tile.y }
          : null,
      );
    } catch (error) {
      return h.notify(error instanceof Error ? error.message : String(error));
    }
    if (!h.changeCanvas(added.canvas)) return;
    this.editingNote = added.id;
    this.cdr.markForCheck();
  }
  noteEdit(edit: NoteEdit) {
    const h = this.host();
    if (edit.kind === "place") {
      this.placingNote = edit.id;
      this.cdr.markForCheck();
      return;
    }
    if (edit.kind === "remove") {
      if (!h.changeCanvas(removeNote(h.model.canvas, edit.id))) return;
      const revision = h.model.revision;
      h.notify("Deleted the note.", {
        label: "Undo",
        run: () =>
          h.model.revision === revision
            ? h.undo()
            : h.notify("The workflow changed since. Use Undo in the toolbar."),
      });
      return;
    }
    const patch: NotePatch =
      edit.kind === "text"
        ? { text: edit.text }
        : edit.kind === "color"
          ? { color: edit.color }
          : this.boxPatch(edit);
    let next: CanvasSidecar;
    try {
      next = updateNote(h.model.canvas, edit.id, patch);
    } catch (error) {
      return h.notify(error instanceof Error ? error.message : String(error));
    }
    if (next !== h.model.canvas) h.changeCanvas(next);
  } /** Tidy layout: legacy positions go, free notes leave the steps they cover, then Fit view. */
  tidy() {
    const h = this.host();
    const moves = tidyNotes(
      this.noteViews().map((note) => ({ ...note, anchored: !!note.anchor })),
      tileBoxes(this.layout()),
    );
    const canvas = h.model.canvas;
    const next = moves.size
      ? {
          ...canvas,
          notes: (canvas.notes ?? []).map((note) => {
            const to = moves.get(note.id);
            return to ? { ...note, x: to.x, y: to.y } : note;
          }),
        }
      : null;
    if (next && canvasBytes(next) > CANVAS_MAX_BYTES)
      return h.notify(CANVAS_TOO_BIG);
    if (h.tidyCanvas(next)) this.fit();
  }

  /** A moved anchored note keeps following its step from its new offset. */
  private boxPatch(edit: {
    id: string;
    x: number;
    y: number;
    width: number;
    height: number;
  }): NotePatch {
    const note = this.host().model.canvas.notes?.find(
      (item) => item.id === edit.id,
    );
    const tile = note?.anchor
      ? this.layout().tiles.find((item) => item.id === note.anchor!.stepId)
      : undefined;
    return {
      x: edit.x,
      y: edit.y,
      width: edit.width,
      height: edit.height,
      ...(note?.anchor && tile
        ? {
            anchor: {
              ...note.anchor,
              dx: edit.x - tile.x,
              dy: edit.y - tile.y,
            },
          }
        : {}),
    };
  }
  /** A focused note's keys: Enter edits, Delete deletes, arrows move it (Shift: farther). */
  private runNote(command: KeymapCommand, id: string, far: boolean): boolean {
    const note = this.noteViews().find((item) => item.id === id);
    if (!note || this.locked()) return false;
    const by = far ? 32 : 8;
    const shift = (dx: number, dy: number) =>
      this.noteEdit({
        kind: "box",
        id,
        x: note.x + dx,
        y: note.y + dy,
        width: note.width,
        height: note.height,
      });
    switch (command) {
      case "editNote":
        this.editingNote = id;
        this.cdr.markForCheck();
        return true;
      case "deleteNote":
        this.noteEdit({ kind: "remove", id });
        this.root().nativeElement.focus();
        return true;
      case "nudgeNoteLeft":
        shift(-by, 0);
        return true;
      case "nudgeNoteRight":
        shift(by, 0);
        return true;
      case "nudgeNoteUp":
        shift(0, -by);
        return true;
      case "nudgeNoteDown":
        shift(0, by);
        return true;
      default:
        return false;
    }
  }

  // ------------------------------------------------------ copy and paste

  copyBlocked(): string | null {
    return blockedReason("copy", this.selection, this.places());
  }
  /**
   * Ctrl/Cmd+C or X and the selection toolbar's Copy: the steps a key acts
   * on (the selection, or the focused step outside it), else the selection.
   */
  async copySelection(cut: boolean, chosen: Selection = this.selection) {
    const places = this.places();
    const reason =
      (cut ? this.lockedReason() : null) ??
      blockedReason(cut ? "cut" : "copy", chosen, places);
    if (reason) return this.host().notify(reason);
    await this.copyIds(topLevel(chosen, places), cut);
  }
  async copyIds(ids: string[], cut: boolean) {
    const h = this.host();
    // A cut that can't delete says why and leaves the clipboard as it was.
    const blocked = cut ? h.model.removalBlocked(ids) : null;
    if (blocked) return h.notify(blocked);
    const copied = copySteps(
      h.model.definition,
      ids,
      h.pinsForCopy(),
      ownedActionsOf(h.model.canvas),
      h.failuresForCopy(),
    );
    if (!(await this.writeClipboard(copied)))
      return h.notify("Studio couldn't write to the clipboard. Try again.");
    if (cut) await h.removeSteps(ids);
    else
      h.notify(`Copied ${ids.length === 1 ? ids[0] : `${ids.length} steps`}.`);
  }
  /** YAML as text, and the same document as JSON in the web custom format where the browser has it. */
  private async writeClipboard(copied: Copied): Promise<boolean> {
    try {
      const item = globalThis.ClipboardItem as
        | (typeof ClipboardItem & { supports?: (type: string) => boolean })
        | undefined;
      if (item?.supports?.(CLIPBOARD_WEB_FORMAT))
        await navigator.clipboard.write([
          new item({
            "text/plain": new Blob([copied.yaml], { type: "text/plain" }),
            [CLIPBOARD_WEB_FORMAT]: new Blob([copied.json], {
              type: CLIPBOARD_WEB_FORMAT,
            }),
          }),
        ]);
      else await navigator.clipboard.writeText(copied.yaml);
      return true;
    } catch {
      return false;
    }
  }
  /** Ctrl/Cmd+V on the canvas: the browser's paste event, read without a permission prompt. */
  pasteEvent(event: ClipboardEvent) {
    const target = event.target as HTMLElement;
    if (typingIn(target)) return;
    event.preventDefault();
    // Only the text: a paste event doesn't expose the web custom format copy
    // also writes, and the text holds the same document.
    void this.paste(
      event.clipboardData?.getData("text/plain") ?? "",
      this.pastePlace(target),
    );
  }
  /** At the focused "+", else after the focused or selected step, else at the end. */
  private pastePlace(target: HTMLElement): Insertion {
    // One refused to the step being moved takes other steps as any does.
    const control = target.closest?.("[data-insert], [data-refused]");
    const insert = control ? this.insertOf(control) : null;
    if (insert) return insert;
    const id =
      target.closest?.("[data-tile]")?.getAttribute("data-tile") ??
      this.selection.focus ??
      this.host().model.selected;
    const tile = this.layout().tiles.find((item) => item.id === id);
    return (
      tile?.after ?? {
        owner: "root",
        index: this.host().model.definition.spec.steps.length,
      }
    );
  }
  async paste(text: string, at: Insertion) {
    const h = this.host();
    const reason = this.lockedReason();
    if (reason)
      return h.notify(
        h.model.readonly ? "Fix the source before pasting steps." : reason,
      );
    const reading = readClipboard(text);
    if (!reading.ok) return h.notify(reading.reason);
    const plan = await h.pasteSteps(reading.content, at);
    if (!plan) return;
    for (const gap of plan.unreadable)
      this.pasteGaps.set(gap.stepId, [
        ...(this.pasteGaps.get(gap.stepId) ?? []),
        gap,
      ]);
    this.pasteGapsVersion++;
    if (plan.unreadable.length) {
      const first = plan.unreadable[0].stepId;
      h.notify(unreadableMessage(plan.unreadable), {
        label: "Review",
        run: () => void h.selectStep(first, true),
      });
    }
    this.selection = selectionOf(plan.ids, plan.ids[0]);
    this.seenSelected = plan.ids[0];
    this.cdr.markForCheck();
  }

  private setView(view: View) {
    this.view = view;
    this.cdr.markForCheck();
  }
}

/**
 * The line under a tile on the Runs tab: what a badge only hints at, so
 * nobody needs its tooltip (touch has none). Failed steps name the code.
 */
function recordedFact(
  facts: {
    run: TileRun;
    failure: { code?: string } | null;
    changed?: boolean;
    added?: boolean;
  },
  kind: string,
  runningFor?: number,
): { text: string; tone: "danger" | "info" | null } | null {
  if (facts.run === "failed")
    return { text: facts.failure?.code || "Failed", tone: "danger" };
  if (facts.run === "live" && runningFor !== undefined)
    return { text: `Running for ${durationText(runningFor)}`, tone: null };
  if (facts.run === "live" || facts.run === "waiting")
    return { text: runText(facts.run, kind), tone: null };
  if (facts.changed) return { text: "Changed since this run", tone: "info" };
  if (facts.added) return { text: "New in this draft", tone: "info" };
  return null;
}
