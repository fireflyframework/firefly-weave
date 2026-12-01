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
// What Studio says about test data that lasts this session only: data from
// a run the platform couldn't check yet, an agent's data from a run on a
// draft kept on this computer, and changes made after the platform's copy
// couldn't be read. Closing or reloading Studio loses them.
import type { SessionOnlyReason } from "./test-data-service";

const UNTIL = "until you close or reload Studio";

/**
 * The notice's two lines, for one output, one input, a plain AI task's
 * answer (shown, or kept but not the output shown), or an agent's turns.
 * Without permission to read runs, `environment` names where, so the person
 * knows which permission to ask for; left out while Studio can't name it.
 */
export function sessionOnlyNotice(
  what: "output" | "input" | "answer" | "kept answer" | "turns",
  reason: SessionOnlyReason,
  environment?: string | null,
): [string, string] {
  const first =
    what === "turns"
      ? `These turns stay only ${UNTIL}.`
      : what === "kept answer"
        ? `The kept answer stays only ${UNTIL}.`
        : `This ${what} stays only ${UNTIL}.`;
  const it = what === "turns" ? "them" : "it";
  const second =
    reason === "local"
      ? "Data from a run isn't kept on this computer."
      : reason === "no-read"
        ? `Without permission to read runs${environment ? ` in ${environment}` : ""}, Studio can't save ${it} as test data.`
        : `The platform couldn't check ${it}, and data from a run isn't kept on this computer.`;
  return [first, second];
}

/**
 * The notice that the person can't read runs, so can't keep a test's turns
 * (`turns`: "2 turns"); with `offer`, what Keep the answer only, the button
 * right under it, keeps instead, since the platform saves data from a run
 * only for people who may read that run.
 */
export function noReadOffer(
  environment: string,
  turns: string,
  offer: boolean,
): string {
  const need = `You need permission to read runs in ${environment} to keep this test's ${turns}.`;
  return offer
    ? `${need} Without it, you can keep the answer only ${UNTIL}.`
    : need;
}

/** The toast after an agent's answer and its turns are kept for this session only. */
export function keptUntilClosed(turns: number): string {
  if (!turns) return `Kept the answer ${UNTIL}.`;
  return `Kept the answer and ${turns} ${turns === 1 ? "turn" : "turns"} ${UNTIL}.`;
}

/** What a reload loses, one sentence per cause, and how to keep it. */
export function reloadLoses(lost: {
  runs: boolean;
  changes: boolean;
}): string | null {
  const runs = "the test data from runs in this window";
  const changes =
    "your changes to test data since Studio couldn't read the platform's copy";
  // The export's main answer leaves run data out: name the one that keeps it.
  const keepRuns =
    "export your workflow and choose Save anyway when the export asks about data recorded from runs";
  if (!lost.runs && !lost.changes) return null;
  if (!lost.runs)
    return `Reloading loses ${changes}. To keep them, cancel and export your workflow first.`;
  return lost.changes
    ? `Reloading loses ${runs} and ${changes}. To keep them, cancel, ${keepRuns}.`
    : `Reloading loses ${runs}. To keep it, cancel, ${keepRuns}.`;
}

/**
 * The banner after the desktop session ended, by what Reload and pair again
 * would lose: it can't reload (edits are at stake), it would lose test data
 * that lasts this session only, or nothing.
 */
export function sessionEndedWords(state: {
  canReload: boolean;
  testDataAtStake: boolean;
}): string {
  if (!state.canReload)
    return "Your Studio session ended. Export your workflow to keep your edits and test data, then quit and reopen Firefly Weave Studio.";
  return state.testDataAtStake
    ? "Your Studio session ended. Export your workflow to keep your test data, then reload and pair again."
    : "Your Studio session ended. Reload and pair again to keep working. Nothing in this window is lost.";
}

/** Where the Test event says how its input is kept, after a failed read of the platform's copy. */
export const TEST_INPUT_AFTER_FAILED_READ = `Test input stays only ${UNTIL}, because Studio couldn't read the platform's copy.`;

/**
 * Reading the platform's test data failed (not a 403). Once test data
 * changed since, Try again replaces those changes when its read succeeds,
 * and the second line says so.
 */
export function readFailedNotice(changed: boolean): [string, string] {
  return [
    "Studio couldn't read this draft's test data from the platform.",
    changed
      ? `Your changes to test data stay only ${UNTIL}, and Try again replaces them with the platform's copy.`
      : `Changes to test data stay only ${UNTIL}.`,
  ];
}
