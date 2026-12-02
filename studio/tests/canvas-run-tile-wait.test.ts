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
// A tile pressed on the Runs tab while the chosen run loads waits for that
// run; the person moving on ends the wait.
import { describe, expect, it } from "vitest";
import { RunTileWait } from "../src/app/editor/canvas/run-tile-wait";

const RUN = "3e2f9bac-6f88-4a9e-8d84-7c4e3f5a0b34";
const OTHER = "6b5c2edf-9cbb-4dc1-9ab7-af7b6c8d3e67";
const loading = (chosen: string) => ({ chosen, loading: true });
const loaded = (chosen: string) => ({ chosen, loading: false });

describe("a Runs tile waiting for its run", () => {
  it("waits while its run loads, says so, and opens once that run shows", () => {
    const wait = new RunTileWait();
    wait.hold("send", RUN);
    expect(wait.said()).toBe("Step details open once run 3e2f9bac loads.");
    expect(wait.shown(loading(RUN), true)).toBeNull();
    expect(wait.shown(loaded(RUN), true)).toBe("send");
    expect(wait.said()).toBe("");
    // It opens once: the next look at the run opens nothing.
    expect(wait.shown(loaded(RUN), true)).toBeNull();
  });

  it("ends when another run is chosen or the Runs tab is left", () => {
    const wait = new RunTileWait();
    wait.hold("send", RUN);
    expect(wait.shown(loading(OTHER), true)).toBeNull();
    expect(wait.shown(loaded(RUN), true)).toBeNull();
    wait.hold("send", RUN);
    expect(wait.shown(null, false)).toBeNull();
    expect(wait.said()).toBe("");
    expect(wait.shown(loaded(RUN), true)).toBeNull();
  });

  it("ends on Escape", () => {
    const wait = new RunTileWait();
    wait.hold("send", RUN);
    wait.end();
    expect(wait.said()).toBe("");
    expect(wait.shown(loaded(RUN), true)).toBeNull();
  });

  it("ends when the pointer or focus reaches another tile; its own tile and the canvas between tiles keep it", () => {
    const wait = new RunTileWait();
    wait.hold("send", RUN);
    wait.reached("send");
    wait.reached("");
    expect(wait.said()).toBe("Step details open once run 3e2f9bac loads.");
    expect(wait.shown(loaded(RUN), true)).toBe("send");
    wait.hold("send", RUN);
    wait.reached("check");
    expect(wait.said()).toBe("");
    expect(wait.shown(loaded(RUN), true)).toBeNull();
  });
});
