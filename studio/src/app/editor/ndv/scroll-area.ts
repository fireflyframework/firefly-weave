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
// The part of a scrolling pane the person can see, and moves that keep a
// popup or a field's top inside it.

/** The nearest ancestor that scrolls vertically. */
export function scrollingParent(element: HTMLElement): HTMLElement | null {
  for (
    let parent = element.parentElement;
    parent;
    parent = parent.parentElement
  )
    if (/^(auto|scroll)$/.test(getComputedStyle(parent).overflowY))
      return parent;
  return null;
}

/** What the person sees of a scroller: below the sticky bars that cover its top. */
export function visibleBox(scroller: HTMLElement) {
  const bounds = scroller.getBoundingClientRect();
  let top = bounds.top;
  for (const child of scroller.querySelectorAll<HTMLElement>(
    ":scope > *, :scope > * > *",
  ))
    if (getComputedStyle(child).position === "sticky")
      top = Math.max(top, child.getBoundingClientRect().bottom);
  return {
    top,
    bottom: bounds.top + scroller.clientHeight,
    right: bounds.left + scroller.clientWidth,
  };
}

/**
 * How far a pane scrolls so a field starts `gap` px below a sticky line
 * over it (`line` is the line's bottom edge, `bottom` the view's, in
 * viewport pixels): null when the field already starts there or lower, or
 * when it is taller than the room from there to the view's bottom.
 */
export function clearOfLine(
  field: { top: number; bottom: number },
  line: number,
  bottom: number,
  gap = 8,
): number | null {
  const top = line + gap;
  if (field.top >= top - 0.5) return null;
  if (field.bottom - field.top > bottom - top) return null;
  return field.top - top;
}

/**
 * Scrolls as little as needed for the element's top to be in view, with
 * its scroll margin above it (a group's heading over its first field).
 */
export function revealTop(element: HTMLElement) {
  const scroller = scrollingParent(element);
  if (!scroller) return;
  const view = visibleBox(scroller);
  const margin =
    parseFloat(getComputedStyle(element).scrollMarginBlockStart) || 0;
  const top = element.getBoundingClientRect().top - margin;
  if (top < view.top || top >= view.bottom)
    scroller.scrollTop += top - view.top;
}

/**
 * Where each pane of a scroller that shows one pane at a time (the phone
 * sheet) was scrolled when it was left: a pane shown again goes back there,
 * and a pane shown for the first time to its top, never to the offset of
 * the pane before it.
 */
export class PaneOffsets<Pane> {
  private readonly offsets = new Map<Pane, number>();
  private shown: Pane | null = null;
  /** The pane on screen belongs to a step that is no longer open. */
  private stale = false;
  /** The scroller scrolled to `offset` while it showed its pane. */
  scrolled(offset: number) {
    if (this.shown !== null) this.offsets.set(this.shown, offset);
  }
  /**
   * The scroller now shows `pane` (null: no single pane): the offset to
   * scroll it to, or null to leave its scroll alone (its first pane, the
   * same pane of the same step).
   */
  show(pane: Pane | null): number | null {
    if (pane === this.shown && !this.stale) return null;
    const switched = this.shown !== null;
    this.shown = pane;
    this.stale = false;
    if (pane === null) this.offsets.clear();
    return pane !== null && switched ? (this.offsets.get(pane) ?? 0) : null;
  }
  /**
   * Another step opened: each pane opens at its top, the one on screen
   * too.
   */
  forget() {
    this.offsets.clear();
    this.stale = this.shown !== null;
  }
}
