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
// Shared choice control. The top-layer list remains inside the viewport even
// when its field lives at the bottom of a scrolling inspector or modal sheet.
import {
  Component,
  ElementRef,
  afterRenderEffect,
  computed,
  inject,
  input,
  output,
  signal,
} from "@angular/core";
import { Icon } from "../../icon";
import {
  AnchoredPopover,
  pageOptionIndex,
  revealPopoverOption,
} from "./anchored-popover";

export interface SelectOption {
  value: string;
  label: string;
  description?: string;
  group?: string;
  disabled?: boolean;
  /** A command rather than a choice ("Create connection"): set apart below a rule, with a plus, in the link color. */
  action?: boolean;
  /** A short caution after the description ("Not encrypted"), in the warning ink. */
  note?: string;
  /** A heading inside the group (a workflow's name over its versions); the row then shows what follows it. */
  heading?: string;
  /** A short fact at the end of the row's first line ("Draft"), in the muted ink. */
  aside?: string;
}

/** The heading that starts at this option: a new one, or the same one in a new group; else null. */
export function headingAt(
  options: readonly SelectOption[],
  index: number,
): string | null {
  const option = options[index];
  if (!option?.heading) return null;
  const before = options[index - 1];
  return before?.heading === option.heading && before.group === option.group
    ? null
    : option.heading;
}
/** An option's text in the list: under its heading, what follows the heading in its label. */
export function optionText(option: SelectOption): string {
  const prefix = option.heading ? `${option.heading} ` : "";
  return prefix && option.label.startsWith(prefix)
    ? option.label.slice(prefix.length)
    : option.label;
}

export function selectOptions(
  options: readonly SelectOption[],
  query: string,
): SelectOption[] {
  const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const seen = new Set<string>();
  return options.filter((option) => {
    if (seen.has(option.value)) return false;
    seen.add(option.value);
    const text = [option.label, option.description, option.group]
      .join(" ")
      .toLocaleLowerCase();
    return words.every((word) => text.includes(word));
  });
}
/**
 * How a chosen value shows with its detail and tag: all on one row; without
 * the tag, which gives way first and whole; or with the detail on a second
 * line, so it is never cut, and the tag at the end of the first line where
 * it fits there ("two-tag").
 */
export type ValueFit = "one" | "no-tag" | "two" | "two-tag";
/** The layout for these natural widths (0 for a part that isn't shown) in the room there is. */
export function valueFit(widths: {
  text: number;
  detail: number;
  tag: number;
  gap: number;
  available: number;
}): ValueFit {
  const { text, detail, tag, gap, available } = widths;
  const withDetail = text + (detail ? gap + detail : 0);
  // Half a pixel for subpixel widths that round on either side.
  if (withDetail + (tag ? gap + tag : 0) <= available + 0.5) return "one";
  if (!detail || withDetail <= available + 0.5) return "no-tag";
  // On a line of its own, the detail leaves the value's line room for the tag.
  return tag && text + gap + tag <= available + 0.5 ? "two-tag" : "two";
}
/**
 * A detail in the parts its line may break between ("on ollama-local ·",
 * "Ollama"): each keeps the dot that follows it, so a line never starts with one.
 */
export function detailParts(detail: string | null): string[] {
  const parts = detail ? detail.split(" · ") : [];
  return parts.map((part, index) =>
    index < parts.length - 1 ? `${part}\u00a0·` : part,
  );
}
let sequence = 0;

@Component({
  selector: "weave-select",
  standalone: true,
  imports: [Icon, AnchoredPopover],
  host: {
    "(focusout)": "leave($event)",
    "(document:pointerdown)": "outside($event)",
  },
  template: `
    <label [for]="controlId() || id + '-input'" [class.sr-only]="hideLabel()">{{
      label()
    }}</label>
    <div
      #anchor
      class="choice-field"
      [class.is-disabled]="disabled()"
      [class.is-rich]="rich()"
      [class.is-searching]="rich() && open() && searchable()"
      [attr.data-value-fit]="rich() ? fit() : null"
      [attr.title]="rich() && cut() ? wholeText() : null"
    >
      @if (leadIcon(); as lead) {
        <weave-icon class="choice-lead" [name]="lead" [size]="16" />
      }
      <input
        [id]="controlId() || id + '-input'"
        type="text"
        role="combobox"
        autocomplete="off"
        spellcheck="false"
        [readOnly]="!searchable()"
        [disabled]="disabled()"
        [value]="open() ? query() : (selected()?.label ?? '')"
        [placeholder]="
          open() && searchable()
            ? (searchText() ?? 'Search choices…')
            : placeholder()
        "
        [attr.aria-label]="label()"
        [attr.data-value]="value()"
        [attr.aria-invalid]="invalid() || null"
        [attr.aria-describedby]="describedByIds() || null"
        [attr.aria-expanded]="open()"
        [attr.aria-controls]="id + '-list'"
        [attr.aria-autocomplete]="searchable() ? 'list' : 'none'"
        [attr.aria-activedescendant]="
          open() && active() >= 0 ? id + '-option-' + active() : null
        "
        (click)="show()"
        (keydown)="key($event)"
        (input)="typed($event)"
      />
      @if (rich()) {
        <!-- What the box shows while it isn't being searched: the chosen
             value, its detail and its tag, or the placeholder. The input
             under it keeps the value for assistive technology and typing. -->
        <span class="choice-value" aria-hidden="true">
          @if (selected(); as chosen) {
            <span class="choice-value-text">{{ chosen.label }}</span>
            @if (parts().length) {
              <!-- On a line of its own, it breaks only between its parts. -->
              <span class="choice-value-detail">
                @for (part of parts(); track $index) {
                  @if (!$first) {
                    {{ " " }}
                  }
                  <span class="choice-value-part">{{ part }}</span>
                }
              </span>
            }
            @if (tag(); as text) {
              <span class="pill choice-value-tag">{{ text }}</span>
            }
          } @else {
            <span class="choice-value-placeholder">{{ placeholder() }}</span>
          }
        </span>
        <!-- The same parts on one row at their natural widths, out of sight:
             what the room is measured against. Their classes are their own,
             so nothing that finds the shown parts finds these. -->
        <span class="choice-value-measure" aria-hidden="true">
          <span>{{ selected()?.label }}</span>
          <span>{{ detail() }}</span>
          <span class="pill choice-measure-tag">{{ tag() }}</span>
        </span>
        <!-- Read as the input's description only: hidden, so a screen reader
             moving line by line doesn't read it again after the field. -->
        @if (selected() && spoken(); as text) {
          <span hidden [id]="id + '-detail'">{{ text }}</span>
        }
      }
      <button
        type="button"
        tabindex="-1"
        [disabled]="disabled()"
        [attr.aria-label]="'Show choices for ' + label()"
        (mousedown)="$event.preventDefault()"
        (click)="toggle()"
      >
        <weave-icon [name]="icon()" />
      </button>
    </div>
    <!-- The popup scrolls; inside it, a phone sheet's title row and the listbox. -->
    <div
      class="choice-list"
      [hidden]="!open()"
      [weaveAnchoredPopover]="open()"
      [popoverAnchor]="anchor"
      [popoverSheet]="!!sheetTitle()"
      (popoverClosed)="close()"
      (mousedown)="$event.preventDefault()"
    >
      @if (open() && sheetTitle()) {
        <div class="choice-sheet-title">
          <span>{{ sheetTitle() }}</span>
          <!-- For touch and pointer; the keyboard closes the list with Escape
               and keeps its focus in the field. -->
          <button
            type="button"
            class="icon-button choice-sheet-close"
            tabindex="-1"
            aria-label="Close choices"
            (click)="close()"
          >
            <weave-icon name="close" />
          </button>
        </div>
      }
      <div
        class="choice-options"
        role="listbox"
        [id]="id + '-list'"
        [attr.aria-label]="label() + ' options'"
      >
        @if (open()) {
          <!-- Why some choices are missing: first, never a choice; the field's line says it too. -->
          @if (note()) {
            <p class="choice-list-note" role="presentation">{{ note() }}</p>
          }
          @for (option of filtered(); track option.value; let index = $index) {
            @if (option.action && index > 0 && !filtered()[index - 1]?.action) {
              <div class="choice-rule" role="presentation"></div>
            }
            @if (
              option.group && option.group !== filtered()[index - 1]?.group
            ) {
              <div class="choice-group" role="presentation">
                {{ option.group }}
              </div>
            }
            @if (headingAt(filtered(), index); as heading) {
              <div class="choice-heading" role="presentation">
                {{ heading }}
              </div>
            }
            <div
              role="option"
              class="choice-option"
              [class.choice-action]="option.action"
              [class.choice-version]="!!option.heading"
              [id]="id + '-option-' + index"
              [attr.data-value]="option.value"
              [attr.aria-selected]="value() === option.value"
              [attr.aria-disabled]="option.disabled || null"
              [attr.aria-label]="option.heading ? option.label : null"
              [class.active]="active() === index"
              (mousemove)="hover(index)"
              (click)="$event.preventDefault(); pick(index)"
            >
              @if (option.action) {
                <span class="choice-label"
                  ><weave-icon name="plus" [size]="16" />{{
                    option.label
                  }}</span
                >
              } @else {
                <span class="choice-line"
                  ><span>{{ optionText(option) }}</span>
                  @if (option.aside) {
                    <small class="choice-aside">{{ option.aside }}</small>
                  }
                </span>
              }
              @if (option.description) {
                <small
                  >{{ option.description }}
                  @if (option.note) {
                    · <span class="choice-note">{{ option.note }}</span>
                  }
                </small>
              } @else if (option.note) {
                <small
                  ><span class="choice-note">{{ option.note }}</span></small
                >
              }
              @if (value() === option.value) {
                <weave-icon name="check" />
              }
            </div>
          } @empty {
            <p class="choice-empty" role="presentation">No matching choices.</p>
          }
        }
      </div>
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
      }
      label {
        display: block;
        font-size: 13px;
        font-weight: 600;
        margin-bottom: 6px;
      }
      .choice-field {
        display: flex;
        align-items: center;
        min-height: 36px;
        border: 1px solid var(--field-border);
        border-radius: var(--radius-sm);
        background: var(--surface);
        color: var(--text);
      }
      /* data-control: exactly one control height (--select-height, 36 px by
         default), as the inputs beside it, instead of growing around the
         chevron button's own height. */
      :host([data-control]) .choice-field {
        box-sizing: border-box;
        height: var(--select-height, var(--control-md));
        min-height: 0;
      }
      :host([data-control]) .choice-field button {
        min-height: 0;
        height: 100%;
      }
      /* Its text box fills the field to the border, as in the parameter
         form, so a tap anywhere in the field opens the choices. */
      :host([data-control]) .choice-field input {
        min-height: var(--select-height, var(--control-md));
        margin-block: -1px;
      }
      .choice-field:focus-within {
        outline: 2px solid var(--focus);
        outline-offset: 2px;
      }
      /* In error, the box draws the red edge an invalid input draws (its
         input has no border of its own); focused, it shows focus instead. */
      .choice-field:has(> input[aria-invalid="true"]):not(:focus-within) {
        border-color: var(--danger);
        box-shadow: inset 3px 0 0 var(--danger);
      }
      .choice-field input {
        flex: 1;
        width: 0;
        min-width: 0;
        padding: 8px 10px;
        font: inherit;
        font-size: 13px;
        background: transparent;
        color: inherit;
        border: 0;
        outline: none;
        box-shadow: none;
      }
      .choice-field input[readonly] {
        cursor: pointer;
      }
      .choice-field button {
        display: grid;
        place-items: center;
        padding: 4px;
        width: 32px;
        min-width: 32px;
        height: 32px;
        border: 0;
        background: transparent;
        color: var(--text);
      }
      .is-disabled {
        background: var(--disabled-bg);
        color: var(--muted);
      }
      /* A box with an icon, a detail or a tag: the parts sit in a row of
         their own over the input, which fills the box so a press anywhere
         opens the list. The detail takes a second line rather than being
         cut; the tag gives way first, whole, and comes back at the end of
         the value's line when it fits there. */
      .is-rich {
        position: relative;
        gap: var(--space-2);
        padding-left: 10px;
        /* Keeps the measuring row, as wide as its text, from widening a scroller. */
        overflow: hidden;
      }
      .is-rich input {
        position: absolute;
        inset: 0;
        width: 100%;
        padding-left: calc(10px + var(--choice-lead, 0px));
        padding-right: 32px;
        color: transparent;
        caret-color: transparent;
      }
      .is-rich:has(.choice-lead) {
        --choice-lead: 24px;
      }
      .is-rich input::placeholder {
        color: transparent;
      }
      .is-rich.is-searching input {
        color: inherit;
        caret-color: auto;
      }
      .is-rich.is-searching input::placeholder {
        color: var(--subtle);
      }
      .is-rich.is-searching .choice-value {
        visibility: hidden;
      }
      /* Forced colors repaint every text in a system color, a transparent one
         too: the input keeps its own colors, so the value isn't drawn twice.
         They also drop the accent fill of the active option, so an outline in
         the system's highlight color marks the row Enter would choose. */
      @media (forced-colors: active) {
        .is-rich:not(.is-searching) input {
          forced-color-adjust: none;
          color: transparent;
        }
        .choice-option.active,
        .choice-action.active {
          outline: 2px solid Highlight;
          outline-offset: -2px;
        }
      }
      .is-rich button {
        position: relative;
        margin-left: auto;
      }
      .choice-lead {
        flex: none;
        width: 16px;
        height: 16px;
        color: var(--muted);
        pointer-events: none;
      }
      /* On one row the parts center in the box's own height, so the 22 px
         tag never makes the box taller than a control. */
      .choice-value {
        flex: 1;
        display: flex;
        align-items: center;
        gap: var(--space-2);
        min-width: 0;
        font-size: 13px;
        line-height: 18px;
        pointer-events: none;
      }
      .choice-value-text {
        flex: 0 1 auto;
        min-width: 0;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
      }
      .choice-value-detail {
        flex: 0 1 auto;
        min-width: 0;
        white-space: nowrap;
        color: var(--muted);
      }
      .choice-value-tag {
        flex: none;
        margin-left: auto;
      }
      /* Capabilities, not a status: no status dot. */
      .choice-value-tag::before,
      .choice-measure-tag::before {
        display: none;
      }
      .choice-value-placeholder {
        min-width: 0;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
        color: var(--subtle);
      }
      [data-value-fit="no-tag"] .choice-value .choice-value-tag,
      [data-value-fit="two"] .choice-value .choice-value-tag {
        display: none;
      }
      /* Two lines: the value, with the tag at the line's end when it fits,
         then the detail on a line of its own. */
      [data-value-fit^="two"] .choice-value {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        align-content: center;
        align-items: center;
        gap: 0;
        padding: 8px 0;
      }
      [data-value-fit^="two"] .choice-value-text {
        grid-area: 1 / 1;
        justify-self: start;
        max-width: 100%;
      }
      [data-value-fit^="two"] .choice-value-detail {
        grid-area: 2 / 1 / 3 / 3;
        justify-self: start;
        max-width: 100%;
        white-space: normal;
        font: var(--type-caption);
      }
      /* The 22 px tag keeps the value's 18 px line, so the field stays 52 px. */
      [data-value-fit="two-tag"] .choice-value-tag {
        grid-area: 1 / 2;
        margin-block: -2px;
        margin-left: var(--space-2);
      }
      /* Each part stays on one line ("OpenAI compatible") unless it is longer
         than the line, which it then wraps rather than be cut. */
      .choice-value-part {
        display: inline-block;
        max-width: 100%;
        overflow-wrap: anywhere;
      }
      .choice-value-measure {
        position: absolute;
        top: 0;
        left: 0;
        display: flex;
        gap: var(--space-2);
        width: max-content;
        font-size: 13px;
        line-height: 18px;
        white-space: nowrap;
        visibility: hidden;
        pointer-events: none;
      }
      /* With touch or below 768 px the list says it; the box never shows a tag. */
      @media (max-width: 767px), (pointer: coarse) {
        .choice-value-tag {
          display: none;
        }
      }
      .is-disabled .choice-lead,
      .is-disabled .choice-value,
      .is-disabled .choice-value-detail,
      .is-disabled .choice-value-placeholder {
        color: var(--disabled-ink);
      }
      /* The popup frames; the listbox inside it scrolls, so the listbox is
         the box people see and the one that pages and reveals options. */
      .choice-list {
        flex-direction: column;
        /* Without this, the popover's own 0.25em padding would apply. */
        padding: 0;
        background: var(--surface);
        color: var(--text);
        border: 1px solid var(--border);
        border-radius: var(--radius-md);
        box-shadow: var(--shadow-2);
        overflow: hidden;
      }
      .choice-list:popover-open {
        display: flex;
      }
      .choice-options {
        flex: 1 1 auto;
        min-height: 0;
        padding: 4px;
        overflow: auto;
      }
      .choice-option {
        position: relative;
        display: grid;
        gap: 3px;
        min-height: 36px;
        padding: 8px 30px 8px 10px;
        border-radius: var(--radius-sm);
        cursor: pointer;
        font-size: 13px;
        overflow-wrap: anywhere;
      }
      .choice-option.active {
        background: var(--accent);
        color: var(--on-accent);
      }
      .choice-option small {
        font-size: 12px;
        color: var(--muted);
      }
      .choice-option.active small {
        color: var(--on-accent);
      }
      .choice-option > weave-icon {
        position: absolute;
        top: 10px;
        right: 8px;
        width: 16px;
        height: 16px;
      }
      .choice-option[aria-disabled="true"] {
        color: var(--muted);
        cursor: not-allowed;
      }
      .choice-rule {
        margin: 4px 6px;
        border-top: 1px solid var(--line);
      }
      .choice-action:not([aria-disabled="true"]) {
        color: var(--link);
      }
      .choice-action.active {
        color: var(--on-accent);
      }
      .choice-label {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      .choice-note {
        color: var(--warning-ink);
      }
      .choice-option.active .choice-note {
        color: inherit;
      }
      /* Below 768 px, with a title: a sheet along the bottom edge over a
         scrim, with 48 px rows, instead of a list over the fields above. */
      .choice-sheet-title {
        display: none;
      }
      .choice-list[data-side="sheet"] {
        padding: var(--space-2) var(--space-2) var(--space-4);
        border-width: 1px 0 0;
        border-radius: var(--radius-lg) var(--radius-lg) 0 0;
        box-shadow: var(--shadow-3);
      }
      .choice-list[data-side="sheet"] .choice-options {
        padding: 0;
      }
      .choice-list[data-side="sheet"]::backdrop {
        background: var(--scrim);
      }
      .choice-list[data-side="sheet"] .choice-sheet-title {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-2);
        padding: 0 0 var(--space-1) 10px;
        font: var(--type-label);
      }
      .choice-sheet-close {
        flex: none;
        width: 44px;
        min-width: 44px;
        height: 44px;
      }
      .choice-list[data-side="sheet"] .choice-option {
        align-content: center;
        min-height: 48px;
      }
      .choice-group {
        font-size: 12px;
        font-weight: 700;
        padding: 10px 10px 4px;
        color: var(--muted);
      }
      .choice-heading {
        font-size: 13px;
        font-weight: 600;
        padding: 6px 10px 2px;
        color: var(--text);
      }
      /* A version under its workflow's name: it and its sentence line up, indented. */
      .choice-version {
        padding-left: 22px;
      }
      .choice-line {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: var(--space-2);
      }
      .choice-aside {
        flex: none;
      }
      .choice-version[aria-disabled="true"]:not(.active) {
        color: var(--disabled-ink);
      }
      .choice-empty {
        font-size: 13px;
        padding: 8px;
        margin: 0;
        color: var(--muted);
      }
      .choice-list-note {
        margin: 0;
        padding: 10px 10px 4px;
        font-size: 13px;
        color: var(--muted);
      }
    `,
  ],
})
export class Select {
  protected readonly headingAt = headingAt;
  protected readonly optionText = optionText;
  label = input.required<string>();
  options = input<readonly SelectOption[]>([]);
  /** A line at the top of the open list, not a choice. */
  note = input<string | null>(null);
  value = input("");
  placeholder = input("Choose an option");
  /** What the box of an open list that searches says before anything is typed. */
  searchText = input<string | null>(null);
  disabled = input(false);
  hideLabel = input(false);
  controlId = input("");
  invalid = input<boolean | null>(false);
  describedBy = input<string | null>(null);
  /** The toggle's icon; "chevronDown" where the list opens in place, under the field. */
  icon = input("chevron");
  /**
   * Below 768 px the choices open as a sheet along the bottom edge with this
   * title ("Connection for crm-lookup"); without one, they open at the field.
   */
  sheetTitle = input<string | null>(null);
  /** An icon at the start of the box ("model"). */
  leadIcon = input<string | null>(null);
  /**
   * Muted text after the chosen value ("on ollama-local · Ollama"). Where it
   * doesn't fit beside the value it takes a second line; it is never cut.
   */
  detail = input<string | null>(null);
  /**
   * A short fact at the end of the chosen value ("Calls tools"). It gives way
   * first, whole, and comes back at the end of the value's line once the
   * detail has a line of its own; it never shows with touch or below 768 px.
   */
  tag = input<string | null>(null);
  protected readonly parts = computed(() => detailParts(this.detail()));
  /** The box draws its parts over the input: an icon, a detail or a tag. */
  rich = computed(() => !!(this.leadIcon() || this.detail() || this.tag()));
  fit = signal<ValueFit>("one");
  /** The chosen value's text is wider than its row, so it shows shortened. */
  cut = signal(false);
  choose = output<string>();
  id = `choice-${++sequence}`;
  open = signal(false);
  query = signal("");
  active = signal(-1);
  selected = computed(() =>
    this.options().find((option) => option.value === this.value()),
  );
  searchable = computed(() => this.options().length > 7);
  filtered = computed(() => selectOptions(this.options(), this.query()));
  private host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private typeahead = "";
  private typedAt = 0;

  constructor() {
    // The room for the parts changes with the box's width and with what each
    // part says: the shown row and every measured part resize, so one
    // observer covers them. Only a box that draws its parts has one, from the
    // render that first draws them (a detail can arrive after the first).
    afterRenderEffect((onCleanup) => {
      if (!this.rich() || typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver(() => this.measure());
      for (const part of this.host.querySelectorAll(
        ".choice-value, .choice-value-measure > *",
      ))
        observer.observe(part);
      onCleanup(() => observer.disconnect());
    });
  }
  /** What the detail and tag add for a screen reader, after the value. */
  spoken(): string {
    return [this.detail(), this.tag()].filter(Boolean).join(", ");
  }
  /** The whole value, on hover while its text is cut, worded as a screen reader hears it. */
  wholeText(): string | null {
    const chosen = this.selected();
    return chosen
      ? [chosen.label, this.spoken()].filter(Boolean).join(" ")
      : null;
  }
  describedByIds(): string {
    return [
      this.rich() && this.selected() && this.spoken()
        ? `${this.id}-detail`
        : "",
      this.describedBy() ?? "",
    ]
      .filter(Boolean)
      .join(" ");
  }
  /**
   * Chooses one row, one row without the tag, or the detail on a second line,
   * and finds whether the text is cut.
   */
  private measure() {
    const row = this.host.querySelector<HTMLElement>(".choice-value");
    const measured = this.host.querySelector<HTMLElement>(
      ".choice-value-measure",
    );
    if (!row || !measured) return;
    const [text, detail, tag] = [...measured.children].map((part) =>
      this.selected() && part.textContent?.trim()
        ? part.getBoundingClientRect().width
        : 0,
    );
    // Only the text can be cut: the tag gives way whole, the detail wraps.
    this.cut.set(text > row.clientWidth + 0.5);
    this.fit.set(
      valueFit({
        text,
        detail: this.detail() ? detail : 0,
        tag: this.tag() ? tag : 0,
        gap: parseFloat(getComputedStyle(measured).columnGap) || 0,
        available: row.clientWidth,
      }),
    );
  }

  show() {
    if (this.disabled() || this.open()) return;
    this.query.set("");
    this.open.set(true);
    this.active.set(
      this.filtered().findIndex(
        (option) => option.value === this.value() && !option.disabled,
      ),
    );
  }
  toggle() {
    if (this.open()) this.close();
    else this.show();
    this.host.querySelector<HTMLInputElement>("input")?.focus();
  }
  close() {
    this.open.set(false);
    this.query.set("");
    this.active.set(-1);
  }
  typed(event: Event) {
    if (!this.searchable() || this.disabled()) return;
    this.open.set(true);
    this.query.set((event.target as HTMLInputElement).value);
    this.active.set(this.filtered().findIndex((option) => !option.disabled));
  }
  hover(index: number) {
    if (!this.filtered()[index]?.disabled) this.active.set(index);
  }
  pick(index: number) {
    const option = this.filtered()[index];
    if (!option || option.disabled || this.disabled()) return;
    this.choose.emit(option.value);
    this.close();
    this.host.querySelector<HTMLInputElement>("input")?.focus();
  }
  leave(event: FocusEvent) {
    if (!this.host.contains(event.relatedTarget as Node | null)) this.close();
  }
  outside(event: PointerEvent) {
    if (!this.open()) return;
    const list = this.host.querySelector<HTMLElement>(".choice-list");
    // A press on a sheet's scrim lands on the list itself, above its top edge.
    const scrim =
      !!list &&
      event.target === list &&
      event.clientY < list.getBoundingClientRect().top;
    if (scrim || !event.composedPath().includes(this.host)) this.close();
  }
  private move(next: number, direction: 1 | -1) {
    const items = this.filtered();
    next = Math.max(0, Math.min(items.length - 1, next));
    while (items[next]?.disabled) {
      next += direction;
      if (next < 0 || next >= items.length) return;
    }
    this.active.set(next);
    requestAnimationFrame(() => {
      const list = this.host.querySelector<HTMLElement>('[role="listbox"]');
      const row = list?.querySelector<HTMLElement>(
        `[id="${this.id}-option-${next}"]`,
      );
      if (list && row) revealPopoverOption(list, row);
    });
  }
  key(event: KeyboardEvent) {
    if (this.disabled()) return;
    if (event.key === "Escape") {
      if (this.open()) {
        event.preventDefault();
        event.stopPropagation();
        this.close();
      }
      return;
    }
    if (event.key === "Tab") {
      this.close();
      return;
    }
    if (event.key === "Enter" || (event.key === " " && !this.searchable())) {
      event.preventDefault();
      if (!this.open()) this.show();
      else this.pick(this.active());
      return;
    }
    if (
      ["ArrowDown", "ArrowUp", "Home", "End", "PageDown", "PageUp"].includes(
        event.key,
      )
    ) {
      event.preventDefault();
      const wasOpen = this.open();
      this.show();
      const direction: 1 | -1 = ["ArrowUp", "PageUp", "Home"].includes(
        event.key,
      )
        ? -1
        : 1;
      let next = this.active();
      if (event.key === "Home") next = 0;
      else if (event.key === "End") next = this.filtered().length - 1;
      else if (event.key.startsWith("Page")) {
        const list = this.host.querySelector<HTMLElement>('[role="listbox"]');
        next = list
          ? pageOptionIndex(list, this.active(), direction)
          : this.active() + direction;
      } else if (wasOpen || next < 0)
        next =
          next < 0
            ? direction === 1
              ? 0
              : this.filtered().length - 1
            : next + direction;
      this.move(next, direction);
      return;
    }
    if (
      !this.searchable() &&
      event.key.length === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      event.preventDefault();
      this.show();
      const now = Date.now();
      this.typeahead =
        (now - this.typedAt > 600 ? "" : this.typeahead) +
        event.key.toLocaleLowerCase();
      this.typedAt = now;
      const index = this.filtered().findIndex(
        (option) =>
          !option.disabled &&
          option.label.toLocaleLowerCase().startsWith(this.typeahead),
      );
      if (index >= 0) this.move(index, 1);
    }
  }
}
