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
// How far a pane scrolls so a focused field shows whole, label included,
// 8 px below a sticky line over it: only when it starts higher, and only
// when it fits below the line.
import { describe, expect, it } from "vitest";
import { PaneOffsets, clearOfLine } from "../src/app/editor/ndv/scroll-area";

// The line's bottom edge and the view's bottom edge, in viewport pixels.
const LINE = 100;
const VIEW = 600;

describe("clearOfLine", () => {
  it("moves a field half under the line to 8 px below it", () => {
    // Its top is 20 px under the line: the pane scrolls up 28 px.
    expect(clearOfLine({ top: 80, bottom: 164 }, LINE, VIEW)).toBe(-28);
  });

  it("moves a field wholly above the line to 8 px below it", () => {
    expect(clearOfLine({ top: -60, bottom: 20 }, LINE, VIEW)).toBe(-168);
  });

  it("moves a field that starts less than 8 px below the line", () => {
    expect(clearOfLine({ top: 103, bottom: 160 }, LINE, VIEW)).toBe(-5);
  });

  it("leaves a field that starts 8 px or more below the line", () => {
    expect(clearOfLine({ top: 108, bottom: 160 }, LINE, VIEW)).toBeNull();
    expect(clearOfLine({ top: 300, bottom: 360 }, LINE, VIEW)).toBeNull();
  });

  it("moves a field exactly as tall as the room below the line", () => {
    expect(clearOfLine({ top: 50, bottom: 542 }, LINE, VIEW)).toBe(-58);
  });

  it("leaves a field taller than the room below the line to the browser", () => {
    expect(clearOfLine({ top: 50, bottom: 543 }, LINE, VIEW)).toBeNull();
  });
});

// A scroller that shows one pane at a time (the phone sheet) keeps where
// each pane was scrolled when it was left.
describe("PaneOffsets", () => {
  it("brings a pane shown again back to where it was left", () => {
    const offsets = new PaneOffsets<string>();
    offsets.show("parameters");
    offsets.scrolled(900);
    expect(offsets.show("output")).toBe(0);
    offsets.scrolled(120);
    expect(offsets.show("parameters")).toBe(900);
    expect(offsets.show("output")).toBe(120);
  });

  it("opens a pane shown for the first time at its top, not where the last pane was", () => {
    const offsets = new PaneOffsets<string>();
    offsets.show("parameters");
    offsets.scrolled(900);
    expect(offsets.show("input")).toBe(0);
  });

  it("leaves the scroll alone on its first pane and while the pane stays", () => {
    const offsets = new PaneOffsets<string>();
    expect(offsets.show("parameters")).toBeNull();
    offsets.scrolled(300);
    expect(offsets.show("parameters")).toBeNull();
  });

  it("forgets every pane when the scroller stops showing panes, or with forget", () => {
    const offsets = new PaneOffsets<string>();
    offsets.show("parameters");
    offsets.scrolled(900);
    expect(offsets.show(null)).toBeNull();
    expect(offsets.show("output")).toBeNull();
    expect(offsets.show("parameters")).toBe(0);
    offsets.scrolled(500);
    offsets.forget();
    expect(offsets.show("output")).toBe(0);
    expect(offsets.show("parameters")).toBe(0);
  });

  it("opens the pane on screen at its top after forget, as another step's", () => {
    const offsets = new PaneOffsets<string>();
    offsets.show("parameters");
    offsets.show("output");
    offsets.scrolled(700);
    offsets.forget();
    expect(offsets.show("output")).toBe(0);
    // Once at its top, the pane stays where the person scrolls it.
    offsets.scrolled(40);
    expect(offsets.show("output")).toBeNull();
  });
});
