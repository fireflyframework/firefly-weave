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
// One field: the label row (label, required star, help, Fixed | Mapped and
// the field menu), the control, and one line under it (the message, else the
// resolved preview, else the hint or the read-only reason). This component
// draws the simple controls itself; lists, key-value rows, groups,
// conditions, resources, connections, schemas and URLs have components of
// their own.
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  ViewContainerRef,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
  type ComponentRef,
  type OnInit,
  type Type,
  type WritableSignal,
} from "@angular/core";
import {
  durationSeconds,
  splitDuration,
} from "../../../designer/canvas-summary";
import { NgTemplateOutlet } from "@angular/common";
import { canonicalJson } from "../../../forms/core/json";
import { localDateTime, storedDateTime } from "../../../forms/core/form-model";
import { Select, type SelectOption } from "../../../forms/ui/select";
import { Icon } from "../../../icon";
import { RowMenu, type RowMenuItem } from "../../../row-menu";
import {
  ndvRegistry,
  type Choice,
  type FieldAction,
  type Json,
  type ParamSpec,
} from "../registry";
import type { FieldEntry } from "./form-model";
import { ListField } from "./list-field";
import { KeyValueField } from "./key-value-field";
import { FieldsField } from "./fields-field";
import { ResourceField } from "./resource-field";
import { ConnectionField } from "./connection-field";
import { ModelField, canSetUpAi, setUpAi } from "./model-field";
import { ConditionsField } from "./conditions-field";
import { parseCondition } from "../../../designer/conditions";
import { EditFormulaDialog } from "./edit-formula-dialog";
import { UrlField } from "./url-field";
import { SchemaField } from "./schema-field";
import { slotsOf } from "./slots";
import { FormulaField } from "./formula-field";
import { parseTemplate } from "../../formula/grammar";
import { printFormula } from "../../formula/printer";
import { escapeTemplateText } from "../../formula/template";
import type { FieldLine, FormSession } from "./form-session";
import { normalizeIdentifier } from "./identifiers";
import { Toggletip } from "./toggletip";
import {
  activeDrag,
  canMapFields,
  caretFromPoint,
  type FieldDrop,
} from "./drag-map";
import { partsToText } from "./template-text";
import { ABSENT } from "./value-io";
import { fieldRules } from "./field-rules";

let sequence = 0;
const UNIT_SECONDS: Record<string, number> = {
  seconds: 1,
  minutes: 60,
  hours: 3600,
  days: 86400,
};
const UNIT_CODE: Record<string, string> = {
  seconds: "s",
  minutes: "min",
  hours: "h",
  days: "d",
};
/** Text in parts for the screen: odd parts were between backticks (a function name), and show as code. */
export const codeParts = (text: string): string[] => text.split("`");

@Component({
  selector: "weave-param-field",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [
    NgTemplateOutlet,
    Icon,
    RowMenu,
    Select,
    Toggletip,
    FormulaField,
    ResourceField,
    ConnectionField,
    ModelField,
    ListField,
    KeyValueField,
    FieldsField,
    ConditionsField,
    UrlField,
    SchemaField,
    EditFormulaDialog,
  ],
  templateUrl: "./param-field.html",
  host: {
    class: "param-host",
    "[attr.data-fit]": "fit()?.fit ?? null",
    "(weavefielddragstart)": "beginDrop()",
    "(weavefielddrop)": "dropped($event)",
    "(weavefieldmappingcheck)": "checkMapping($event)",
    "[class.is-option]": "entry().option && isGroup()",
    "[class.is-conditions]": "spec().type === 'conditions'",
    "[attr.data-param]": "spec().id",
    "[attr.data-param-path]": "pathKey()",
    "[attr.data-mode]": "mode()",
    "[attr.data-required-empty]":
      "!readOnly() && session().requiredEmpty(spec()) ? '' : null",
  },
})
export class ParamField implements OnInit {
  session = input.required<FormSession>();
  spec = input.required<ParamSpec>();
  entry = input.required<FieldEntry>();
  row = input(false);
  /**
   * A card's own group (Otherwise): the card's header names it, so its label
   * is for assistive technology only, and its hint opens the card's body.
   */
  card = input(false);
  /**
   * The ID of the field's help where its row shows it, outside the field (a
   * tool's fixed field, whose "?" shows in both of its choices): no "?" of
   * its own, and the control is described by that text.
   */
  helpId = input<string | null>(null);
  /** Edit formula is open for this field. */
  readonly formulaDialog = signal(false);
  /** Add actions of the group around this field, shown on its own add line (a path's options after Add condition). */
  actions = input<readonly { label: string; run: () => void }[]>([]);
  /**
   * A row's value shows its tools after it, inside its box: they follow the
   * value in the Tab order too. Other fields keep them in the label row.
   */
  toolsAfter(): boolean {
    return (this.row() && !this.isGroup()) || this.spec().type === "conditions";
  }
  /** A structural group with no value of its own (a decision's paths) has no field menu. */
  hasMenu(): boolean {
    const spec = this.spec();
    return !(spec.labelHidden && this.isGroup() && spec.path.length === 0);
  }
  /**
   * A group of fields introduces its contents: its hint comes before them.
   * One whose fields all show reads as one field, with its hint under them.
   */
  introFirst(): boolean {
    const spec = this.spec();
    return (
      (spec.type === "fields" && !spec.expandChildren) || spec.type === "schema"
    );
  }
  isGroup(): boolean {
    return [
      "list",
      "keyValue",
      "fields",
      "conditions",
      "schema",
      "custom",
    ].includes(this.spec().type);
  }
  /** A kind's own component for a custom field (an agent's tool list), once its chunk loads. */
  private customLoad: {
    key: string;
    type: WritableSignal<Type<unknown> | null>;
  } | null = null;
  custom(): Type<unknown> | null {
    const spec = this.spec();
    const session = this.session();
    const kind =
      spec.type === "custom" && spec.component
        ? session.controller.step(session.target)?.kind
        : undefined;
    if (!kind) return null;
    const key = `${kind}/${spec.component}`;
    if (this.customLoad?.key !== key) {
      const type = signal<Type<unknown> | null>(null);
      this.customLoad = { key, type };
      void ndvRegistry
        .parameters(kind, spec.component)
        ?.load()
        .then(
          (loaded) => type.set(loaded),
          () =>
            session.host.notify(
              "Studio couldn't load this part of step details. Reload Studio to try again.",
              undefined,
              "danger",
            ),
        );
    }
    return this.customLoad.type();
  }
  readonly String = String;
  private readonly formula = viewChild(FormulaField);
  private readonly resource = viewChild(ResourceField);
  private readonly conditions = viewChild(ConditionsField);
  private readonly modelField = viewChild(ModelField);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  readonly uid = `p${++sequence}`;
  choices: Choice[] = [];
  private readonly lifetime = inject(DestroyRef);
  /**
   * Where a custom field's component goes. It is created here rather than
   * with NgComponentOutlet, which would bring Angular's common directives
   * into the first page.
   */
  private readonly customHost = viewChild("customHost", {
    read: ViewContainerRef,
  });
  private customRef: ComponentRef<unknown> | null = null;
  /**
   * The custom field is drawn once Angular renders this field, so its effect
   * starts here rather than in the constructor: an effect needs change
   * detection's scheduler when it is created, and a ParamField built outside
   * a rendered view (as the unit tests build one) has none.
   */
  ngOnInit(): void {
    effect(
      () => {
        const host = this.customHost();
        const type = host ? this.custom() : null;
        untracked(() => {
          if (!host || !type) {
            this.customRef = null;
            return;
          }
          if (this.customRef?.componentType !== type) {
            host.clear();
            this.customRef = host.createComponent(type);
          }
          this.customInputs();
        });
      },
      { injector: this.injector },
    );
  }
  /** Its inputs on every check, as NgComponentOutlet does; an unchanged value changes nothing. */
  ngDoCheck(): void {
    this.customInputs();
  }
  private customInputs(): void {
    const ref = this.customRef;
    if (!ref) return;
    ref.setInput("session", this.session());
    ref.setInput("spec", this.spec());
    ref.setInput("readOnly", this.readOnly());
  }
  private loadedChoices: {
    session: FormSession;
    descriptor: string;
    provider: ParamSpec["choices"];
    profile: FormSession["host"]["profile"];
    api: FormSession["host"]["api"];
    scope: FormSession["host"]["stepDataScope"];
    catalog: FormSession["host"]["actionVersions"] | null;
  } | null = null;
  private choicesLoading = false;
  private choicesError = "";
  /**
   * A number or duration box while the person types in it: its text (and a
   * duration's unit) as typed, until the box is left. Each key saves, and
   * what is saved can read otherwise: a default can be left out, 60 minutes
   * is an hour. Undo, Redo or another change of the value shows the value.
   */
  private typing: {
    session: FormSession;
    field: string;
    stored: string;
    text: string;
    unit: string | null;
  } | null = null;
  private typed() {
    const typing = this.typing;
    if (
      typing?.session === this.session() &&
      typing.field === this.fieldIdentity() &&
      typing.stored === canonicalJson(this.value())
    )
      return typing;
    return (this.typing = null);
  }
  /** The field this is, whatever its hint or limits say now. */
  private fieldIdentity(): string {
    const { id, path, scope, type } = this.spec();
    return canonicalJson([id, path, scope ?? "step", type]);
  }
  private keepTyped(text: string, unit: string | null = null): void {
    this.typing = {
      session: this.session(),
      field: this.fieldIdentity(),
      stored: canonicalJson(this.value()),
      text,
      unit,
    };
  }
  /**
   * The text in a number or duration box that isn't the stored value: what
   * is being typed, else an entry that doesn't apply (not a number, or below
   * a minimum the field can't hold), which the session keeps through closing
   * and reopening; null when the box shows the stored value.
   */
  get numberText(): string | null {
    const typed = this.typed();
    if (typed) return typed.text;
    const held = this.session().held(this.spec());
    return held?.kind === "number" ? held.text : null;
  }
  /** An entry that doesn't apply (null: none) waits in the box. */
  private holdNumber(text: string | null): void {
    this.typing = null;
    if (text)
      this.session().hold(
        this.spec(),
        "number",
        text,
        this.numberMessage(text),
      );
    else this.session().release(this.spec());
  }
  /** What a field holds that doesn't apply yet, and why: shown under it, marked Not applied. */
  heldProblem(): string {
    const held = this.session().held(this.spec());
    return held && held.kind !== "note" ? held.message : "";
  }
  /**
   * Escape in a field holding an entry that doesn't apply takes it back: the
   * box shows the saved value again. Without one, Escape is step details'.
   */
  heldKey(event: KeyboardEvent): void {
    this.discardHeld(event);
  }
  private discardHeld(event: KeyboardEvent): boolean {
    if (event.key !== "Escape" || !this.session().held(this.spec()))
      return false;
    event.preventDefault();
    event.stopPropagation();
    this.typing = null;
    this.session().release(this.spec());
    this.session().host.refreshView();
    return true;
  }
  pathKey(): string {
    return JSON.stringify(this.spec().path);
  }
  checkMapping(event: Event) {
    // Conditions place mapped data in their own rows, so only a write over
    // the whole field (from a field around it) could lose unfinished rows.
    const around =
      (event as CustomEvent<HTMLElement | null>).detail !==
      this.element.nativeElement;
    if (
      (around && this.conditions()?.hasDraft()) ||
      this.resource()?.hasDraft() ||
      this.heldProblem() ||
      this.formula()?.templateError() ||
      this.formula()?.typedRef
    )
      event.preventDefault();
  }

  private dropOwner: {
    session: FormSession;
    spec: ParamSpec;
    owns: () => boolean;
  } | null = null;
  beginDrop() {
    const session = this.session(),
      spec = this.spec();
    this.dropOwner = { session, spec, owns: session.owns(spec) };
  }
  fit() {
    const drag = activeDrag();
    return drag ? this.session().dropFit(this.spec(), drag) : null;
  }
  dropped(event: Event) {
    const owner = this.dropOwner;
    this.dropOwner = null;
    if (
      !owner ||
      !owner.owns() ||
      this.session() !== owner.session ||
      canonicalJson(this.spec()) !== canonicalJson(owner.spec)
    )
      return;
    const { drag, x, y, shift } = (event as CustomEvent<FieldDrop>).detail;
    if (this.spec().type === "conditions") {
      this.conditions()?.drop(drag, x, y);
      return;
    }
    // Text in the formula editor: the path goes in at the drop point, as typing would
    // (its own unapplied text is what the drop extends).
    const formula = this.formula();
    if (this.mode() === "mapped" && formula?.view() === "editor") {
      formula.dropAt(drag.ref, x, y);
      return;
    }
    if (!canMapFields(this.element.nativeElement, this.session())) return;
    const control = this.element.nativeElement.querySelector(
      ".param-control input:not([type=checkbox]), .param-control textarea",
    );
    const session = this.session(),
      spec = this.spec();
    const caret = caretFromPoint(control, x, y);
    const old = session.read(spec);
    const text =
      control instanceof HTMLInputElement ||
      control instanceof HTMLTextAreaElement
        ? control.value
        : null;
    const prefix = text === null ? "" : text.slice(0, caret ?? text.length);
    const after =
      session.templates(spec) && text !== null
        ? (old.mode === "fixed" ? partsToText([{ text: prefix }]) : prefix)
            .length + partsToText([{ ref: drag.ref }]).length
        : undefined;
    if (session.applyDrop(spec, drag, { caret, shift }))
      this.focusControl(session, spec, false, after);
  }

  ids() {
    const id = this.spec().id.replace(/[^A-Za-z0-9_-]/g, "-");
    return {
      control: `${this.uid}-${id}`,
      line: `${this.uid}-${id}-line`,
      help: `${this.uid}-${id}-help`,
    };
  }
  describedBy(): string {
    const ids = this.ids();
    return [
      ids.line,
      this.spec().description ? (this.helpId() ?? ids.help) : "",
    ]
      .filter(Boolean)
      .join(" ");
  }
  value() {
    return this.session().read(this.spec());
  }
  fixedValue(): Json | undefined {
    const value = this.value();
    return value.mode === "fixed" ? value.value : undefined;
  }
  mode() {
    return this.session().mode(this.spec());
  }
  readOnly(): string | null {
    return this.session().readOnly(this.entry());
  }
  line() {
    const choices =
      this.spec().type === "resource" ? this.loadChoices() : this.choices;
    const line = this.session().line(this.spec(), this.entry());
    // With nothing to choose, the Model field's note says why: the field asks
    // for no choice, while the step's issues still count and list it.
    if (
      line.kind === "error" &&
      this.modelField()?.emptyReason() &&
      this.session().problems(this.spec(), this.readOnly())[0]?.code ===
        "required"
    )
      return { kind: "none" as const, text: "" };
    // Why the list has nothing to offer (still loading, a failed read and its
    // Try again, no access, none yet) says more than "required" does.
    const source = this.choicesState();
    if (
      source &&
      ((line.kind !== "error" && line.kind !== "warning") ||
        this.session().problems(this.spec(), this.readOnly())[0]?.code ===
          "required")
    )
      return source;
    if (line.kind === "error" || line.kind === "warning") return line;
    // A notice's text is its banner: the line under it would say it again.
    if (this.spec().type === "notice" && line.kind === "hint")
      return { kind: "none" as const, text: "" };
    // A note under the Model field (why it is empty, a shared model) takes
    // the hint's place: one sentence in one style under the field.
    if (line.kind === "hint" && this.modelField()?.notices().length)
      return { kind: "none" as const, text: "" };
    if (this.choicesError) {
      const load = this.loadedChoices;
      return {
        kind: "error" as const,
        text: this.choicesError,
        fixLabel: "Retry",
        fix: () => {
          if (
            !load ||
            this.loadedChoices !== load ||
            this.lifetime.destroyed ||
            this.session() !== load.session ||
            !load.session.isCurrent() ||
            canonicalJson(this.spec()) !== load.descriptor ||
            this.spec().choices !== load.provider ||
            load.session.host.profile !== load.profile ||
            load.session.host.api !== load.api ||
            (load.catalog !== null &&
              load.session.host.actionVersions !== load.catalog)
          )
            return;
          this.loadedChoices = null;
          this.choicesError = "";
          this.loadChoices();
          this.session().host.refreshView();
        },
      };
    }
    if (this.choicesLoading)
      return { kind: "hint" as const, text: "Loading choices…" };
    if (
      this.spec().type === "resource" &&
      this.resource()?.mode() === "list" &&
      !choices.length
    )
      return {
        kind: "hint" as const,
        text:
          this.spec().emptyChoices?.(
            this.session().controller.ndvContext(this.session().target),
          ) ?? "Nothing to choose from yet. Use By name.",
      };
    // While the Result panel is open under the field, the "=" line would repeat it.
    if (line.kind === "preview" && this.formula()?.focusedIn())
      return this.spec().hint
        ? { kind: "hint" as const, text: this.spec().hint! }
        : { kind: "none" as const, text: "" };
    return line;
  }
  /** A resource list's word on its source (spec.choicesState), while the list shows and the field is editable. */
  private choicesState(): FieldLine | null {
    const spec = this.spec();
    if (
      spec.type !== "resource" ||
      !spec.choicesState ||
      this.readOnly() ||
      this.resource()?.mode() !== "list"
    )
      return null;
    const session = this.session();
    const state = spec.choicesState(
      session.controller.ndvContext(session.target),
    );
    return state && { ...state, sourceError: state.kind === "error" };
  }
  /** A notice's text in parts: odd parts were between backticks, and read as code. */
  noticeParts(): string[] {
    return codeParts(this.spec().hint ?? "");
  }
  readonly codeParts = codeParts;
  /** An unfinished condition row, once the rows were left. */
  conditionsProblem(): string {
    return this.conditions()?.draftProblem() ?? "";
  }
  problemShown(): boolean {
    const kind = this.line().kind;
    return kind === "error" || kind === "warning";
  }

  // ------------------------------------------------------------- menu
  menuItems(): RowMenuItem[] {
    const spec = this.spec();
    const session = this.session();
    const locked = !!this.readOnly();
    const resetReason = session.resetReason(spec);
    const items: RowMenuItem[] = [
      {
        label: "Reset to default",
        disabled: locked || !!resetReason || session.atDefault(spec),
        detail: resetReason ?? undefined,
        run: () => session.clear(spec),
      },
    ];
    if (this.mode() !== null)
      items.push({
        label: "Use data…",
        disabled: locked,
        run: () => this.setMode("mapped", true),
      });
    if (this.mode() === "mapped") {
      // A tree the formula printer can't write stays as it is (Edit as YAML).
      const value = session.read(spec);
      const opaque =
        value.mode === "mapped" && printFormula(value.expression) === null;
      items.push({
        label: "Edit formula",
        detail: opaque
          ? "This formula uses parts the editor can't show."
          : undefined,
        disabled: locked || opaque,
        run: () => this.formulaDialog.set(true),
      });
    }
    if (
      ["list", "keyValue", "fields"].includes(spec.type) &&
      spec.mapping !== "fixed" &&
      this.session()
        .subject()
        .roots.some((root) => String(root[0]) === String(spec.path[0]))
    )
      items.push(
        this.session().wholeMapping(spec)
          ? {
              label: "Use rows",
              disabled: locked,
              run: () => void session.useRows(spec),
            }
          : {
              label:
                spec.type === "list"
                  ? "Map the whole list"
                  : "Map the whole input",
              disabled: locked,
              run: () => this.setMode("mapped"),
            },
      );
    if (spec.type === "connection")
      items.push(
        {
          label: "Use another slot",
          disabled: locked,
          run: () => this.openChoices(session, spec),
        },
        {
          label: "Rename slot",
          disabled:
            locked ||
            !slotsOf(session.host.model.definition).some(
              (slot) => slot.name === this.fixedValue(),
            ),
          run: () => void session.renameSlot(spec),
        },
      );
    if (spec.type === "conditions") {
      const value = session.read(spec);
      const when =
        value.mode === "mapped"
          ? value.expression
          : value.mode === "fixed"
            ? value.value
            : undefined;
      const rows = parseCondition(when) !== null;
      items.push(
        session.formulaView(spec) || !rows
          ? {
              label: "Edit as rows",
              detail: rows ? undefined : "This condition doesn't fit in rows.",
              disabled: locked || !rows,
              run: () => {
                session.setFormulaView(spec, false);
                session.host.refreshView();
              },
            }
          : {
              label: "Edit as formula",
              disabled: locked,
              run: () => {
                session.setFormulaView(spec, true);
                session.requestEditor(spec, { caret: "end" });
                session.host.refreshView();
              },
            },
      );
    }
    items.push({ label: "Copy value", run: () => void this.copyValue() });
    if (this.entry().option && !spec.required)
      items.push({
        label: "Remove option",
        danger: true,
        disabled: locked,
        run: () => session.removeOption(spec),
      });
    return items;
  }
  private openChoices(session: FormSession, spec: ParamSpec) {
    const owns = session.owns(spec);
    setTimeout(() => {
      if (
        this.lifetime.destroyed ||
        this.session() !== session ||
        canonicalJson(this.spec()) !== canonicalJson(spec) ||
        !owns() ||
        this.readOnly()
      )
        return;
      const control =
        this.element.nativeElement.querySelector<HTMLInputElement>(
          ".param-control input[role=combobox]",
        );
      control?.focus();
      control?.click();
    });
  }
  private async copyValue() {
    const value = this.value();
    const text =
      value.mode === "absent"
        ? ""
        : JSON.stringify(
            value.mode === "fixed" ? value.value : value.expression,
          );
    try {
      await navigator.clipboard.writeText(text);
      this.session().announce(`Copied the value of ${this.spec().label}.`);
    } catch {
      this.session().announce("Studio couldn't reach the clipboard.");
    }
  }
  private focusControl(
    session = this.session(),
    spec = this.spec(),
    pick = false,
    caret?: number,
  ) {
    setTimeout(() => {
      if (
        !this.lifetime.destroyed &&
        this.session() === session &&
        canonicalJson(this.spec()) === canonicalJson(spec) &&
        session.isCurrent()
      ) {
        if (pick) {
          if (this.readOnly()) return;
          this.formula()?.beginPick();
          this.focusControl(session, spec);
          return;
        }
        // Its own control: a row in a group is inside the group's control too.
        const control = this.element.nativeElement.querySelector<HTMLElement>(
          ":scope .param-control :is(input, textarea, select, button, [tabindex='0'], [contenteditable='true'])",
        );
        // A drop that made the text a template: the caret goes after the
        // placeholder in the formula editor (which may still be loading).
        const formula = this.formula();
        if (
          caret !== undefined &&
          formula &&
          !(
            control instanceof HTMLInputElement ||
            control instanceof HTMLTextAreaElement
          )
        ) {
          formula.focusEditor(caret);
          return;
        }
        control?.focus();
        if (
          caret !== undefined &&
          (control instanceof HTMLInputElement ||
            control instanceof HTMLTextAreaElement)
        )
          control.setSelectionRange(caret, caret);
      }
    });
  }

  // ------------------------------------------------------------ modes
  setMode(mode: "fixed" | "mapped", pick = false) {
    if (this.resource()?.hasDraft()) {
      this.session().announce(
        "Finish or clear the unapplied value before mapping data.",
      );
      return;
    }
    const session = this.session();
    const spec = this.spec();
    void session.setMode(spec, mode).then(() => {
      if (
        this.lifetime.destroyed ||
        this.session() !== session ||
        canonicalJson(this.spec()) !== canonicalJson(spec) ||
        !session.isCurrent() ||
        this.readOnly()
      )
        return;
      if (mode === "mapped" && !pick) {
        // Typing comes first, as in n8n: the editor takes focus; Use data… opens the picker.
        setTimeout(() => this.formula()?.focusEditor("end"));
        return;
      }
      this.focusControl(session, spec, mode === "mapped");
    });
  }
  /** Set up AI beside the Model field's label: off while Studio isn't connected. */
  canSetUpAi(): boolean {
    return canSetUpAi(this.session().host);
  }
  setUpAi(): void {
    if (!this.readOnly()) setUpAi(this.session().host);
  }
  toolsKey(event: KeyboardEvent) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const items = [
      ...this.element.nativeElement.querySelectorAll<HTMLElement>(
        ".param-tools [role=radio], .param-tools weave-row-menu > button",
      ),
    ];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    event.preventDefault();
    items[
      (at + (event.key === "ArrowRight" ? 1 : items.length - 1)) % items.length
    ].focus();
  }
  /**
   * "=" in an empty Fixed field switches it to Mapped. With Ctrl, Cmd or Alt
   * the key belongs to the browser (Ctrl/Cmd+= zooms in).
   */
  controlKey(event: KeyboardEvent) {
    if (this.discardHeld(event)) return;
    if (this.openTemplate(event)) return;
    if (event.key !== "=" || event.ctrlKey || event.metaKey || event.altKey)
      return;
    if (this.mode() !== "fixed") return;
    const target = event.target as HTMLInputElement;
    if (target.value) return;
    event.preventDefault();
    event.stopPropagation();
    this.setMode("mapped");
  }
  /**
   * `{{` in a Fixed text field that takes templates switches it to Mapped,
   * keeps the text, closes the braces and opens suggestions between them.
   */
  private openTemplate(event: KeyboardEvent): boolean {
    const spec = this.spec();
    if (event.key !== "{" || event.ctrlKey || event.metaKey || event.altKey)
      return false;
    if (this.mode() !== "fixed" || !["text", "multiline"].includes(spec.type))
      return false;
    const session = this.session();
    if (!session.templates(spec) || this.readOnly()) return false;
    const target = event.target as HTMLInputElement | HTMLTextAreaElement;
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? start;
    if (start === 0 || target.value[start - 1] !== "{") return false;
    event.preventDefault();
    event.stopPropagation();
    const before = escapeTemplateText(
      target.value.slice(0, start - 1),
      "placeholder",
    );
    const text = `${before}{{  }}${escapeTemplateText(target.value.slice(end), "end")}`;
    const parsed = parseTemplate(text, session.formulaOptions(spec));
    session.hold(
      spec,
      "template",
      text,
      parsed.kind === "error"
        ? parsed.error.message
        : "The formula ends too early. Add a value inside the braces.",
    );
    session.requestEditor(spec, { caret: before.length + 3, complete: true });
    session.host.refreshView();
    return true;
  }

  // ---------------------------------------------------------- writing
  left(event?: FocusEvent) {
    this.session().touch(this.spec());
    // What is typed shows only while its box has focus; left, the box shows
    // the value it saved. An unfinished entry stays, with its message.
    const typed = this.typed();
    this.typing = null;
    if (!typed || !event) return;
    const box = event.target;
    if (
      !(box instanceof HTMLInputElement) ||
      !box.closest(".param-control") ||
      !["number", "duration"].includes(this.spec().type)
    )
      return;
    // What it saved can read as the box did when it was last drawn (a cleared
    // or a typed default, or a box left at once), and nothing redraws it then.
    box.value =
      this.spec().type === "duration"
        ? this.durationParts().amount
        : String(this.fixedValue() ?? "");
  }
  text(event: Event) {
    if (
      this.spec().identifier &&
      this.identifierBefore?.field !== this.fieldIdentity()
    )
      this.identifierBefore = {
        field: this.fieldIdentity(),
        text: String(this.fixedValue() ?? ""),
      };
    const appeared = this.session().typeText(
      this.spec(),
      (event.target as HTMLInputElement).value,
    );
    // Why the braces stay text shows under the field as it appears; on a
    // short window that can be below the fold. Focus and caret stay here.
    if (appeared)
      afterNextRender(
        () =>
          this.element.nativeElement.ownerDocument
            .getElementById(this.ids().line)
            ?.scrollIntoView({ block: "nearest", inline: "nearest" }),
        { injector: this.injector },
      );
  }
  /**
   * The text an identifier box showed before the person typed in it, until
   * the box is left; null when nothing was typed since it took focus.
   */
  private identifierBefore: { field: string; text: string } | null = null;
  /**
   * Identifiers are typed freely and stored normalized when the field is
   * left. Only typed text is: a stored value that isn't an ID stays as it is
   * until the person changes it, and validation names the problem.
   */
  identifierLeft(event: Event) {
    const input = event.target as HTMLInputElement;
    const before = this.identifierBefore;
    this.identifierBefore = null;
    const changed =
      before?.field === this.fieldIdentity() && before.text !== input.value;
    const normalized = changed ? normalizeIdentifier(input.value) : "";
    if (normalized && normalized !== input.value) {
      input.value = normalized;
      this.session().write(
        this.spec(),
        { mode: "fixed", value: normalized },
        `${this.spec().id}:normalize`,
      );
    }
    this.left();
  }
  number(event: Event) {
    const text = (event.target as HTMLInputElement).value.trim();
    if (!text) {
      // The box stays empty while the person retypes, even where clearing
      // writes the field's default.
      this.session().clear(this.spec());
      this.holdNumber(null);
      this.keepTyped("");
      return;
    }
    const value = Number(text);
    if (!Number.isFinite(value) || this.heldBelowMin(value)) {
      this.holdNumber(text);
      return;
    }
    this.holdNumber(null);
    if (this.session().write(this.spec(), { mode: "fixed", value }))
      this.keepTyped((event.target as HTMLInputElement).value);
  }
  /** A value under the minimum of a field that can't hold one waits in the box. */
  private heldBelowMin(value: number): boolean {
    const spec = this.spec();
    return !!spec.holdBelowMin && spec.min !== undefined && value < spec.min;
  }
  numberProblem(): string {
    const held = this.session().held(this.spec());
    return held?.kind === "number" ? held.message : "";
  }
  /** Why a typed number doesn't apply: it isn't one, or it is below what the field can hold. */
  private numberMessage(text: string): string {
    const value = Number(text);
    if (!Number.isFinite(value)) return "Enter a number.";
    return (
      fieldRules(this.spec(), { mode: "fixed", value }, { kind: "absent" })[0]
        ?.message ?? "Enter a number."
    );
  }
  units(): string[] {
    return [...(this.spec().units ?? ["seconds", "minutes", "hours", "days"])];
  }
  durationParts(): { amount: string; unit: string } {
    const seconds = this.fixedValue();
    // Empty, it shows its default in the default's own unit ("1 day").
    const split = splitDuration(
      typeof seconds === "number" ? seconds : this.spec().default,
    );
    const splitUnit = Object.keys(UNIT_CODE).find(
      (u) => UNIT_CODE[u] === split.unit,
    );
    // A stored amount above zero shows in its largest whole unit (60 minutes
    // is an hour). Empty, zero or below, it names no unit of its own: the
    // box keeps the unit the person chose, so the next amount is read in it.
    const unit =
      this.typed()?.unit ??
      (typeof seconds === "number" && seconds > 0 ? splitUnit : undefined) ??
      this.session().durationUnit(this.spec()) ??
      splitUnit ??
      "minutes";
    const usable = this.units().includes(unit) ? unit : this.units()[0];
    if (typeof seconds !== "number") return { amount: "", unit: usable };
    return {
      amount: String(
        Math.round((seconds / UNIT_SECONDS[usable]) * 1000) / 1000,
      ),
      unit: usable,
    };
  }
  /** The unit chosen beside a duration's amount; a duration in one unit has no choice. */
  unitOf(amount: HTMLInputElement): string {
    return (
      amount.parentElement?.querySelector<HTMLSelectElement>(
        "select.param-unit",
      )?.value ?? this.units()[0]
    );
  }
  /** The default, in the unit shown beside the amount. */
  durationPlaceholder(unit: string): string {
    const fallback = this.spec().default;
    if (typeof fallback !== "number") return "";
    return String(
      Math.round((fallback / (UNIT_SECONDS[unit] ?? 1)) * 1000) / 1000,
    );
  }
  duration(amountText: string, unit: string) {
    this.session().chooseDurationUnit(this.spec(), unit);
    if (!amountText.trim()) {
      // Like a number's: the box stays empty while the person retypes.
      this.session().clear(this.spec());
      this.holdNumber(null);
      this.keepTyped("", unit);
      return;
    }
    const seconds = durationSeconds(amountText, UNIT_CODE[unit] ?? "s");
    const value =
      seconds === undefined || Number.isNaN(seconds)
        ? Number(amountText) * (UNIT_SECONDS[unit] ?? 1)
        : seconds;
    if (!Number.isFinite(value)) {
      // Not a number: it waits in the box, Not applied, with its message.
      this.holdNumber(amountText.trim());
      return;
    }
    this.holdNumber(null);
    if (this.session().write(this.spec(), { mode: "fixed", value }))
      this.keepTyped(amountText, unit);
  }
  /** A switch, a presence switch (one choice: on writes it), or Not set / Yes / No for optional booleans. */
  presence(): Choice | null {
    const choices = Array.isArray(this.spec().choices)
      ? (this.spec().choices as Choice[])
      : [];
    return choices.length === 1 ? choices[0] : null;
  }
  threeWay(): boolean {
    const spec = this.spec();
    return !spec.required && spec.default === undefined && !this.presence();
  }
  checked(): boolean {
    const presence = this.presence();
    const value = this.value();
    if (presence) return value.mode !== "absent";
    return value.mode === "fixed"
      ? value.value === true
      : this.spec().default === true;
  }
  toggle() {
    const presence = this.presence();
    if (presence)
      return this.session().write(
        this.spec(),
        this.checked() ? ABSENT : { mode: "fixed", value: presence.value },
      );
    this.session().write(this.spec(), {
      mode: "fixed",
      value: !this.checked(),
    });
  }
  threeWayValue(): string {
    const value = this.fixedValue();
    return value === true ? "yes" : value === false ? "no" : "";
  }
  chooseThreeWay(choice: string) {
    this.session().write(
      this.spec(),
      choice === "yes"
        ? { mode: "fixed", value: true }
        : choice === "no"
          ? { mode: "fixed", value: false }
          : ABSENT,
    );
  }
  // --------------------------------------------------------- actions
  /** Why a field's command can't be used now: the field's own reason first. */
  actionReason(action: FieldAction, reason: string | null): string | null {
    if (reason && !action.whileReadOnly) return reason;
    const session = this.session();
    const step = session.controller.step(session.target);
    if (!step || !action.disabled) return null;
    return action.disabled(step, session.controller.ndvContext(session.target));
  }
  runAction(action: FieldAction, reason: string | null): void {
    if (this.actionReason(action, reason)) return;
    const session = this.session();
    action.run(session.controller.ndvContext(session.target));
  }
  // --------------------------------------------------------- choices
  loadChoices(): Choice[] {
    const session = this.session();
    const spec = this.spec();
    const choices = spec.choices;
    const descriptor = canonicalJson(spec);
    const catalog =
      spec.type === "resource" && spec.id === "action"
        ? session.host.actionVersions
        : null;
    if (this.lifetime.destroyed || !session.isCurrent()) {
      this.loadedChoices = null;
      this.choices = [];
      this.choicesError = "";
      this.choicesLoading = false;
      return [];
    }
    if (Array.isArray(choices)) {
      this.loadedChoices = null;
      this.choices = [];
      this.choicesError = "";
      this.choicesLoading = false;
      return choices;
    }
    const cached = this.loadedChoices;
    if (
      !cached ||
      cached.session !== session ||
      cached.provider !== choices ||
      cached.descriptor !== descriptor ||
      cached.profile !== session.host.profile ||
      cached.api !== session.host.api ||
      cached.scope !== session.host.stepDataScope ||
      cached.catalog !== catalog
    ) {
      this.choices = [];
      this.choicesError = "";
      this.choicesLoading = !!choices;
      const load = {
        session,
        descriptor,
        provider: choices,
        profile: session.host.profile,
        api: session.host.api,
        scope: session.host.stepDataScope,
        catalog,
      };
      this.loadedChoices = load;
      const current = () =>
        !this.lifetime.destroyed &&
        session.isCurrent() &&
        this.session() === session &&
        this.loadedChoices === load &&
        session.host.profile === load.profile &&
        session.host.api === load.api &&
        (catalog === null || session.host.actionVersions === catalog) &&
        this.spec().choices === choices &&
        canonicalJson(this.spec()) === descriptor;
      if (choices) {
        const failed = () => {
          if (!current()) return;
          this.choices = [];
          this.choicesLoading = false;
          this.choicesError = "Couldn't load the list.";
          session.host.refreshView();
        };
        try {
          void choices(session.controller.ndvContext(session.target)).then(
            (loaded) => {
              if (!current()) return;
              this.choices = loaded;
              this.choicesLoading = false;
              session.host.refreshView();
            },
            failed,
          );
        } catch {
          failed();
        }
      }
    }
    return this.choices;
  }
  selectOptions(): SelectOption[] {
    const spec = this.spec();
    return this.loadChoices().map((choice, index) => ({
      value: String(index),
      // Segments show which is chosen; a list marks the language's default.
      label: `${choice.label}${spec.display !== "segments" && spec.display !== "cards" && spec.default !== undefined && JSON.stringify(choice.value) === JSON.stringify(spec.default) ? " (default)" : ""}`,
      description: choice.disabled ?? choice.description,
      group: choice.group,
      disabled: !!choice.disabled,
    }));
  }
  selectedIndex(): string {
    const value = this.fixedValue() ?? this.spec().default;
    const index = this.loadChoices().findIndex(
      (choice) => JSON.stringify(choice.value) === JSON.stringify(value),
    );
    return index < 0 ? "" : String(index);
  }
  choose(index: string) {
    const choice = this.loadChoices()[Number(index)];
    if (choice && !choice.disabled)
      this.session().write(this.spec(), { mode: "fixed", value: choice.value });
  }
  segmented(): boolean {
    const choices = this.loadChoices();
    return (
      choices.length >= 2 &&
      choices.length <= 3 &&
      (this.spec().display === "segments" ||
        choices.every((c) => c.label.length <= 12))
    );
  }
  dateValue(): string {
    return localDateTime(this.fixedValue());
  }
  date(event: Event) {
    const stored = storedDateTime((event.target as HTMLInputElement).value);
    this.session().write(
      this.spec(),
      stored ? { mode: "fixed", value: stored } : ABSENT,
    );
  }
  json(): string {
    const value = this.fixedValue();
    return value === undefined ? "" : JSON.stringify(value, null, 2);
  }
  /** The JSON on screen: what the person typed that doesn't parse, else the stored value. */
  jsonShown(): string {
    const held = this.session().held(this.spec());
    return held?.kind === "json" ? held.text : this.json();
  }
  /** Why the JSON on screen doesn't apply, or "". */
  get jsonProblem(): string {
    const held = this.session().held(this.spec());
    return held?.kind === "json" ? held.message : "";
  }
  jsonText(event: Event) {
    const text = (event.target as HTMLTextAreaElement).value;
    if (!text.trim()) {
      this.session().release(this.spec());
      return this.session().clear(this.spec());
    }
    let value: Json;
    try {
      value = JSON.parse(text) as Json;
    } catch (error) {
      this.session().hold(
        this.spec(),
        "json",
        text,
        `This isn't valid JSON: ${(error as Error).message}`,
      );
      return;
    }
    this.session().release(this.spec());
    this.session().write(this.spec(), { mode: "fixed", value });
  }
}
