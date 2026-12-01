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
// What Studio says about test data that lasts this session only.
import { describe, expect, it } from "vitest";
import {
  keptUntilClosed,
  noReadOffer,
  readFailedNotice,
  reloadLoses,
  sessionEndedWords,
  sessionOnlyNotice,
} from "../src/app/editor/state/session-only";

describe("the words for test data that lasts this session only", () => {
  it("names the entry and why, for a platform draft and for a draft on this computer", () => {
    expect(sessionOnlyNotice("output", "unchecked")).toEqual([
      "This output stays only until you close or reload Studio.",
      "The platform couldn't check it, and data from a run isn't kept on this computer.",
    ]);
    expect(sessionOnlyNotice("input", "local")).toEqual([
      "This input stays only until you close or reload Studio.",
      "Data from a run isn't kept on this computer.",
    ]);
    expect(sessionOnlyNotice("turns", "unchecked")).toEqual([
      "These turns stay only until you close or reload Studio.",
      "The platform couldn't check them, and data from a run isn't kept on this computer.",
    ]);
    // A plain AI task keeps one answer and no turns.
    expect(sessionOnlyNotice("answer", "unchecked")).toEqual([
      "This answer stays only until you close or reload Studio.",
      "The platform couldn't check it, and data from a run isn't kept on this computer.",
    ]);
    expect(sessionOnlyNotice("turns", "local")).toEqual([
      "These turns stay only until you close or reload Studio.",
      "Data from a run isn't kept on this computer.",
    ]);
  });

  it("says an answer kept without permission to read runs can't be saved as test data, and in which environment", () => {
    expect(sessionOnlyNotice("answer", "no-read", "development")).toEqual([
      "This answer stays only until you close or reload Studio.",
      "Without permission to read runs in development, Studio can't save it as test data.",
    ]);
    // An environment Studio can't name yet leaves the name out, never a guess.
    expect(sessionOnlyNotice("answer", "no-read")).toEqual([
      "This answer stays only until you close or reload Studio.",
      "Without permission to read runs, Studio can't save it as test data.",
    ]);
  });

  it("says which permission keeps the turns and leads into Keep the answer only", () => {
    expect(noReadOffer("development", "2 turns", true)).toBe(
      "You need permission to read runs in development to keep this test's 2 turns. Without it, you can keep the answer only until you close or reload Studio.",
    );
    // Where Keep the answer only isn't offered, the first sentence stands alone.
    expect(noReadOffer("development", "1 turn", false)).toBe(
      "You need permission to read runs in development to keep this test's 1 turn.",
    );
  });

  it("counts the kept turns, one in the singular", () => {
    expect(keptUntilClosed(2)).toBe(
      "Kept the answer and 2 turns until you close or reload Studio.",
    );
    expect(keptUntilClosed(1)).toBe(
      "Kept the answer and 1 turn until you close or reload Studio.",
    );
    expect(keptUntilClosed(0)).toBe(
      "Kept the answer until you close or reload Studio.",
    );
  });

  it("warns that Try again replaces changes made after a failed read", () => {
    expect(readFailedNotice(false)).toEqual([
      "Studio couldn't read this draft's test data from the platform.",
      "Changes to test data stay only until you close or reload Studio.",
    ]);
    expect(readFailedNotice(true)).toEqual([
      "Studio couldn't read this draft's test data from the platform.",
      "Your changes to test data stay only until you close or reload Studio, and Try again replaces them with the platform's copy.",
    ]);
  });

  it("has nothing to say when a reload loses no test data", () => {
    expect(reloadLoses({ runs: false, changes: false })).toBeNull();
  });

  it("says what a reload loses, one sentence per cause, and how to keep it", () => {
    expect(reloadLoses({ runs: true, changes: false })).toBe(
      "Reloading loses the test data from runs in this window. To keep it, cancel, export your workflow and choose Save anyway when the export asks about data recorded from runs.",
    );
    expect(reloadLoses({ runs: false, changes: true })).toBe(
      "Reloading loses your changes to test data since Studio couldn't read the platform's copy. To keep them, cancel and export your workflow first.",
    );
    expect(reloadLoses({ runs: true, changes: true })).toBe(
      "Reloading loses the test data from runs in this window and your changes to test data since Studio couldn't read the platform's copy. To keep them, cancel, export your workflow and choose Save anyway when the export asks about data recorded from runs.",
    );
  });

  it("says what an ended desktop session leaves to do, by what a reload would lose", () => {
    // Edits or nothing to reload with: export, then quit and reopen.
    expect(sessionEndedWords({ canReload: false, testDataAtStake: true })).toBe(
      "Your Studio session ended. Export your workflow to keep your edits and test data, then quit and reopen Firefly Weave Studio.",
    );
    // Edits alone still need the export: never "Nothing in this window is lost."
    expect(
      sessionEndedWords({ canReload: false, testDataAtStake: false }),
    ).toBe(
      "Your Studio session ended. Export your workflow to keep your edits and test data, then quit and reopen Firefly Weave Studio.",
    );
    expect(sessionEndedWords({ canReload: true, testDataAtStake: true })).toBe(
      "Your Studio session ended. Export your workflow to keep your test data, then reload and pair again.",
    );
    expect(sessionEndedWords({ canReload: true, testDataAtStake: false })).toBe(
      "Your Studio session ended. Reload and pair again to keep working. Nothing in this window is lost.",
    );
  });
});
