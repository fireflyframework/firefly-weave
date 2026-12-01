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
// A task's status in My tasks says what Studio knows of its answer: the list
// row and the open task's chip read the same answer state.
import "@angular/compiler";
import { signal } from "@angular/core";
import { afterAll, describe, expect, it, vi } from "vitest";
vi.hoisted(() =>
  vi.stubGlobal("document", {
    addEventListener: vi.fn(),
    documentElement: { style: {} },
  }),
);
import type { App } from "../src/app/app";
import type { AnswerState } from "../src/app/operations/agent-review";
import { RecordsView } from "../src/app/operations/records-view";
afterAll(() => vi.unstubAllGlobals());

const claimed = (id: string) => ({
  id,
  status: "claimed",
  claimant_id: "human",
  revision: 3,
});

/** My tasks with two claimed tasks, the second open, and what Studio knows of each answer. */
function tasksWith(answers: Record<string, AnswerState>) {
  const records = [claimed("task-1"), claimed("task-2")];
  const shell = {
    identity: { principal_id: "human" },
    workflowVersions: new Map(),
    activationsByVersion: new Map(),
    workspaceNames: { environment: "development" },
    libraryCollection: "platform",
    knownRuns: new Map(),
    records,
    selectedRecord: records[1],
  };
  const view = Object.create(RecordsView.prototype) as RecordsView;
  Object.assign(view, {
    host: () => shell as unknown as App,
    contextCache: { key: [], value: {} },
    pills: new Map(),
    answers: signal(
      new Map(
        Object.entries(answers).map(([id, state]) => [
          id,
          { state, pressed: "approve", revision: 3 },
        ]),
      ),
    ),
  });
  return { view, task: records[0]! };
}

describe("a task's status in My tasks", () => {
  it("says a task's answer expired even when another task is open, until the task changes", () => {
    const { view, task } = tasksWith({ "task-1": { kind: "expired" } });
    expect(view.shownPill("tasks", task)?.label).toBe("Expired");
    // A newer read of the task (claimed back, reassigned back): the platform's status.
    task.revision = 4;
    expect(view.shownPill("tasks", task)?.label).toBe("Claimed by you");
  });

  it("says the run ended, with the same chip each time it is read", () => {
    const { view, task } = tasksWith({ "task-1": { kind: "ended" } });
    const shown = view.shownPill("tasks", task);
    expect(shown?.label).toBe("Run ended");
    // One object per label and tone: the row's bindings stay stable.
    expect(view.shownPill("tasks", task)).toBe(shown);
  });
});
