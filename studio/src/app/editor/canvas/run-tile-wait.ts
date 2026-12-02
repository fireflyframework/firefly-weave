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
// A tile pressed on the Runs tab while the chosen run loads. The canvas still
// draws the draft then, so step details wait for that run and open on it.
// The person moving on ends the wait: Escape, another tile, another run, a
// refused read or leaving the tab.
import { computed, signal } from "@angular/core";
import { shortId } from "../../format";
import type { RunViewPort } from "../runs-tab/run-port";

/** The Runs tab's chosen run as the canvas sees it; null when none is chosen. */
export type ShownRun = Pick<RunViewPort, "chosen" | "loading"> | null;

export class RunTileWait {
  private readonly wanted = signal<{ id: string; run: string | null } | null>(
    null,
  );
  /** Said while a tile waits: nothing else shows the wait. */
  readonly said = computed(() => {
    const wanted = this.wanted();
    if (!wanted) return "";
    return wanted.run
      ? `Step details open once run ${shortId(wanted.run)} loads.`
      : "Step details open once the run loads.";
  });

  /** A tile pressed while `run` is read waits for that run. */
  hold(id: string, run: string | null): void {
    this.wanted.set({ id, run });
  }
  /** Escape on the canvas: the wait ends. */
  end(): void {
    this.wanted.set(null);
  }
  /** The pointer or focus reached a tile ("" between tiles): another tile than the waiting one ends the wait. */
  reached(tile: string): void {
    const wanted = this.wanted();
    if (wanted && tile && tile !== wanted.id) this.wanted.set(null);
  }
  /**
   * The chosen run changed: the tile to open now that its run shows, at most
   * once, or null. Another run chosen or the Runs tab left ends the wait; a
   * read still under way keeps it. A read that ended refused gives the tile
   * too: the caller opens it only when the run's data is there.
   */
  shown(view: ShownRun, viewingRuns: boolean): string | null {
    const wanted = this.wanted();
    if (!wanted) return null;
    if (!viewingRuns || view?.chosen !== wanted.run) {
      this.wanted.set(null);
      return null;
    }
    if (view.loading) return null;
    this.wanted.set(null);
    return wanted.id;
  }
}
