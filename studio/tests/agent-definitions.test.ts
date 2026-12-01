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
// The definition set's agents are the platform's canonical form, step for
// step and key for key, and Studio reads each one: its chips and its summary.
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { AGENT_SLOTS } from "../src/app/editor/agents/agent-chips";
import { agentKind } from "../src/app/editor/ndv/kinds/agent";
import type { KindContext } from "../src/app/editor/ndv/registry";
import { AGENT_DEFINITIONS, workflowWith } from "./agent-definitions";
import { python, pythonAvailable } from "./python-path";

const entries = Object.entries(AGENT_DEFINITIONS);

describe("the definition set", () => {
  it("has twelve agents with every tool kind and every memory scope", () => {
    expect(entries).toHaveLength(12);
    const tools = entries.flatMap(([, step]) => step["tools"] as object[]);
    for (const target of ["action", "workflow", "human"])
      expect(
        tools.some((tool) => target in tool),
        target,
      ).toBe(true);
    const scopes = new Set(
      entries.map(([, step]) => (step["memory"] as { scope: string }).scope),
    );
    expect([...scopes].sort()).toEqual(["conversation", "run", "step"]);
  });
  it("is read by the agent's kind: a model under the tile and four chips", () => {
    for (const [name, step] of entries) {
      const workflow = workflowWith(step);
      const ctx: KindContext = {
        workflow,
        features: ["ai.agent", "ai.memory"],
        actionContract: () => null,
        tableContract: () => null,
        workflowContract: () => null,
      };
      expect(agentKind.summary(step, ctx), name).toBe("qwen3:4b");
      const chips = AGENT_SLOTS.map((slot) => ({
        slot: slot.id,
        ...slot.chip(step, ctx),
      }));
      expect(
        chips.map((chip) => chip.slot),
        name,
      ).toEqual(["model", "memory", "tools", "output"]);
    }
  });
});

describe.skipIf(!pythonAvailable())(
  "the definition set, read by the platform",
  () => {
    it("is its own canonical form: each agent loads and dumps unchanged, key for key", () => {
      const workflows = entries.map(([, step]) => workflowWith(step));
      const output = execFileSync(
        python,
        [
          "-c",
          "import json, sys; from firefly_weave.contracts.definitions import load_definition; " +
            "docs = json.load(sys.stdin); " +
            "print(json.dumps([load_definition(d).model_dump(by_alias=True)['spec']['steps'] for d in docs]))",
        ],
        { cwd: "..", encoding: "utf8", input: JSON.stringify(workflows) },
      );
      const dumped = JSON.parse(output) as unknown[];
      entries.forEach(([name], index) => {
        expect(JSON.stringify(dumped[index]), name).toBe(
          JSON.stringify(workflows[index].spec.steps),
        );
      });
    });
  },
);
