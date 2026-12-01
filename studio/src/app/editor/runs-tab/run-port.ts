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
// What the shell and step details read of the run open in the Runs tab.
// Types only: the shell imports this file without loading the Runs tab's
// code, which stays in its own chunk.
import type { Workflow } from "../../model";
import type { CanvasRun } from "../canvas/run-state";
import type { OmissionReason } from "../../operate/run-contracts";

type Json = unknown;

/** One step instance's recorded output, as step details show it. */
export type RecordedOutput =
  | { kind: "value"; value: Json }
  | { kind: "omitted"; reason: OmissionReason }
  | { kind: "none"; why: "not-reached" | "running" | "not-recorded" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "too-large" };

/** A failure a step's On error handled in a run, as its banner reads it. */
export interface HandledRecord {
  code: string;
  /** "" when the run no longer holds it. */
  message: string;
  /** null when the run no longer holds it (an item of a loop that ended). */
  outcome: string | null;
  attempts: number;
  policy: "continue" | "errorOutput";
  /**
   * The step whose output its error path gave as the result, in the run's
   * own version; null when that version isn't loaded or the result isn't one
   * step's output.
   */
  from: string | null;
}

/** What a run's transactions say in a step's details: a transaction in doubt, or a step it undid. */
export type RecordedTransactionFacts =
  | {
      kind: "in-doubt";
      /** "In doubt · action needed" */
      pill: string;
      title: string;
      /** Which undo step failed and what stayed applied; null when the run doesn't say. */
      detail: string | null;
      /** Said where its result would be. */
      result: string;
      /** Its incident, which Open in Operate opens; null when the run names none. */
      incident: string | null;
    }
  | { kind: "undone"; line: string };

/** What a step received, recomputed from the run's data, or why it can't be. */
export type Received =
  | { ok: true; value: Json }
  | { ok: false; reason: string };

/** The data of one run, kept in memory while it is open. */
export interface RunDataPort {
  readonly runId: string;
  readonly environmentId: string;
  /** Changes whenever the run's data does: views read it to redraw. */
  version(): number;
  /** Reads a step's recorded outputs, once per step while the run is open. */
  read(stepId: string): void;
  /** The platform refused a read of the run: the Runs tab forgets what it read. */
  refused(): void;
  /** The run's input. */
  input(): Json;
  /** The recorded output of a step instance (its instance key). */
  output(key: string): RecordedOutput;
  /**
   * What the step received, recomputed with the version the run used; for a
   * step inside a loop, in the item its instance key names.
   */
  received(stepId: string, key?: string): Received;
  /** How one step instance went in the run; "handled": it failed and its On error went on. */
  state(
    key: string,
  ): "failed" | "handled" | "running" | "finished" | "not-reached";
  /** The step's instance keys, the one the run stopped at first. */
  iterations(stepId: string): readonly string[];
  /** The error code the run stopped at this step with; null when it didn't stop there. */
  failure(stepId: string): string | null;
  /**
   * The call of the agent at `agentKey` whose WV-TASK-AMBIGUOUS incident is
   * open, by its instance key (`assistant#2.1`); null when none. The agent
   * itself keeps running while it is open.
   */
  heldCall(agentKey: string): string | null;
  /** The failure this step instance's On error handled in the run; null when none. */
  handled(key: string): HandledRecord | null;
  /** The run a call step started; null when none. */
  childRun(key: string): string | null;
  /** The connection revision the run's activation bound to `slot`; null when it names none. */
  connectionRevision(slot: string): string | null;
  /** "run 3f2a…" */
  label(): string;
  /** The version the run used ("1.2.0"); null when Studio couldn't read it. */
  definitionVersion(): string | null;
  /** The workflow as the version the run used defines it; null when Studio couldn't read it. */
  workflow(): Workflow | null;
  /**
   * What the run's transactions say of a step instance: a transaction in
   * doubt, or a step its transaction undid; null otherwise, and while they
   * aren't read.
   */
  transaction(stepId: string, key: string): RecordedTransactionFacts | null;
}

/** The Runs tab and the run open in it, as the shell draws them. */
export interface RunViewPort {
  /** The run as the canvas draws it; null until it has loaded. */
  canvas(): CanvasRun | null;
  /** The chosen run's data; null while none is chosen or it loads. */
  readonly data: RunDataPort | null;
  /** The list has runs to choose from. */
  readonly listed: boolean;
  /** The chosen run's ID, while it loads too; null when none is chosen. */
  readonly chosen: string | null;
  /** The chosen run is being read: its data isn't here yet. */
  readonly loading: boolean;
  /** Forgets the run and stops following it. */
  close(): void;
}
