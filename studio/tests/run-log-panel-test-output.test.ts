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
// Set test output on a step inside a called workflow, in the run log: an
// edit of a run's test output stays that run's, and an output an execution
// made from a run's data, which names no run, isn't kept as typed by hand.
import "@angular/compiler";
import { signal } from "@angular/core";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  RunLogPanel,
  type FrameLog,
  type FrameStep,
} from "../src/app/editor/debugger/run-log-panel";
import type { CalledRuns } from "../src/app/editor/state/execute-request";
import type { StudioTestData } from "../src/app/editor/state/test-data";
import { MADE_FROM_RUN } from "../src/app/editor/state/test-data-service";

// Focus moves by selector; the selectors are built with CSS.escape.
vi.stubGlobal("CSS", { escape: (text: string) => text });
afterAll(() => vi.unstubAllGlobals());

const AT = "2026-10-20T10:00:00Z";
const RUN = {
  runId: "9d8c7b6a-1111-4222-8333-444455556666",
  runEnvironmentId: "3f2a9c1e-1111-4222-8333-444455556666",
};
const EMPTY: StudioTestData = {
  schemaVersion: 1,
  kind: "weave.studio/testData",
  updatedAt: AT,
};
const FRAME: FrameLog = {
  key: "notify",
  workflow: "notify-customer@1.0.0",
  name: "notify-customer",
  version: "1.0.0",
  item: null,
  status: "completed",
  steps: [],
};
const SEND: FrameStep = {
  id: "send",
  kind: "action",
  status: "completed",
  summary: "1 field",
  output: { to: "c-1" },
  needsData: false,
  frames: [],
};
const EVENT = {
  preventDefault: () => undefined,
  stopPropagation: () => undefined,
} as unknown as Event;

/** The run log after an execution that called notify-customer; `fromRun` when it carried a run's data. */
function runLog(fromRun: boolean, testData: StudioTestData = EMPTY) {
  let data = testData;
  const kept: string[] = [];
  const called: CalledRuns & { fromRun?: true } = {
    frames: [],
    trace: [],
    blocked: null,
    ...(fromRun ? { fromRun: true as const } : {}),
  };
  const host = {
    execution: { called: () => called },
    testData: { data: () => data },
    keepForRunLog: async (
      change: (data: StudioTestData, now: string) => StudioTestData,
      pointer: string,
    ) => {
      data = change(data, AT);
      kept.push(pointer);
      return true;
    },
  };
  const panel = Object.assign(Object.create(RunLogPanel.prototype), {
    host: () => host,
    setId: "run-log-set",
    setJson: signal("{}"),
    setProblem: signal(""),
    editing: signal(null),
    focusOn: () => undefined,
  }) as RunLogPanel;
  return { panel, kept, data: () => data };
}
const mockOf = (data: StudioTestData) =>
  data.workflows?.["notify-customer@1.0.0"]?.mocks["send"];

describe("Set test output inside a called workflow", () => {
  it("refuses an edit of an output made from a run's data, keeps nothing, and Cancel closes it", async () => {
    const { panel, kept, data } = runLog(true);
    panel.startEdit(FRAME, SEND);
    expect(JSON.parse(panel.setJson())).toEqual({ to: "c-1" });
    panel.setJson.set('{"to": "c-2"}');
    await panel.saveOutput(EVENT, FRAME, SEND);
    expect(panel.setProblem()).toBe(MADE_FROM_RUN);
    expect(kept).toEqual([]);
    expect(mockOf(data())).toBeUndefined();
    panel.cancelEdit(FRAME, SEND);
    expect(panel.editing()).toBeNull();
  });

  it("keeps an edit of a run's test output as that run's", async () => {
    const { panel, data } = runLog(true, {
      ...EMPTY,
      workflows: {
        "notify-customer@1.0.0": {
          mocks: { send: { output: { to: "c-9" }, source: "run", ...RUN } },
        },
      },
    });
    panel.startEdit(FRAME, SEND);
    expect(JSON.parse(panel.setJson())).toEqual({ to: "c-9" });
    panel.setJson.set('{"to": "c-10"}');
    await panel.saveOutput(EVENT, FRAME, SEND);
    expect(panel.setProblem()).toBe("");
    expect(mockOf(data())).toEqual({
      output: { to: "c-10" },
      source: "run",
      ...RUN,
    });
    expect(panel.editing()).toBeNull();
  });

  it("keeps an edit as typed by hand when the execution carried no run's data", async () => {
    const { panel, kept, data } = runLog(false);
    panel.startEdit(FRAME, SEND);
    panel.setJson.set('{"to": "c-3"}');
    await panel.saveOutput(EVENT, FRAME, SEND);
    expect(kept).toEqual(["/workflows/notify-customer@1.0.0/mocks/send"]);
    expect(mockOf(data())).toEqual({ output: { to: "c-3" }, source: "manual" });
  });
});
