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
// The four slots under an AI agent's tile, Model, Memory, Tools and Output,
// and what each chip says; and the line under the tile after a run. Data
// only: the canvas draws the chips and step details opens their sections.
import type { Step } from "../../model";
import { isTextResult } from "../ndv/kinds/ai-task-model";
import { isRecord, profileOf } from "../ndv/kinds/ai-task-setup";
import type {
  KindContext,
  SubNodeChip,
  SubNodeSlotSpec,
} from "../ndv/registry";
import { MAX_TOOLS } from "./agent-model";
import { toolsOf } from "./agent-slots";
import { toolProblem, toolReader } from "./agent-tools";

const plural = (n: number, noun: string) =>
  `${n.toLocaleString("en-US")} ${noun}${n === 1 ? "" : "s"}`;

function modelChip(step: Step, ctx: KindContext): SubNodeChip {
  const model = profileOf(ctx.workflow, step)?.["model"];
  return typeof model === "string" && model
    ? { text: model, state: "ok" }
    : { text: "Not set", state: "missing" };
}

function memoryChip(step: Step): SubNodeChip {
  const memory = isRecord(step["memory"]) ? step["memory"] : {};
  if (memory["scope"] === "run")
    return { text: `Run: ${String(memory["key"] ?? "")}`, state: "ok" };
  if (memory["scope"] === "conversation")
    return { text: "Across runs", state: "ok" };
  return { text: "This step", state: "ok" };
}

/** Each tool's first problem, in order; null where a tool has none. */
export function toolProblems(step: Step, ctx: KindContext): (string | null)[] {
  return toolsOf(step).map((_, index) =>
    toolProblem(step, index, toolReader(ctx)),
  );
}

/**
 * The Tools chip: each tool with a problem, on its row or from the compiler,
 * counts once, and so does each finding about the tool list as a whole; the
 * first problem's sentence is the chip's tooltip.
 */
function toolsChip(step: Step, ctx: KindContext): SubNodeChip {
  const findings = (ctx.findings?.(step.id) ?? []).flatMap((finding) => {
    const match = /^\/tools(?:\/(\d+))?(?:\/|$)/.exec(finding.at);
    return match
      ? [
          {
            tool: match[1] === undefined ? null : Number(match[1]),
            text: finding.text,
          },
        ]
      : [];
  });
  const rows = toolProblems(step, ctx).map(
    (problem, index) =>
      problem ??
      findings.find((finding) => finding.tool === index)?.text ??
      null,
  );
  const problems = [
    ...rows.filter((p): p is string => !!p),
    ...findings.filter((finding) => finding.tool === null).map((f) => f.text),
  ];
  if (problems.length)
    return {
      text: plural(problems.length, "problem"),
      state: "error",
      problem: problems[0],
    };
  const count = toolsOf(step).length;
  return { text: count ? plural(count, "tool") : "None", state: "ok" };
}

function outputChip(step: Step, ctx: KindContext): SubNodeChip {
  const schema = profileOf(ctx.workflow, step)?.["outputSchema"];
  if (schema === undefined || isTextResult(schema))
    return { text: "Text", state: "ok" };
  const properties = isRecord(schema) ? schema["properties"] : undefined;
  return {
    text: plural(
      isRecord(properties) ? Object.keys(properties).length : 0,
      "field",
    ),
    state: "ok",
  };
}

/** The slots, in the one order the canvas and the slot bar use. */
export const AGENT_SLOTS: readonly SubNodeSlotSpec[] = [
  {
    id: "model",
    label: "Model",
    required: true,
    max: 1,
    chip: modelChip,
    entries: async () => [],
  },
  {
    id: "memory",
    label: "Memory",
    required: false,
    max: 1,
    chip: memoryChip,
    entries: async () => [],
  },
  {
    id: "tools",
    label: "Tools",
    required: false,
    max: MAX_TOOLS,
    chip: toolsChip,
    entries: async () => [],
  },
  {
    id: "output",
    label: "Output",
    required: false,
    max: 1,
    chip: outputChip,
    entries: async () => [],
  },
];

/** What every chip says, with the first tool problem's sentence on the Tools chip. */
export function agentChips(
  step: Step,
  ctx: KindContext,
): (SubNodeChip & { slot: string })[] {
  return AGENT_SLOTS.map((slot) => ({
    slot: slot.id,
    ...slot.chip(step, ctx),
  }));
}
