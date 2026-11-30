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
// The connection slots an AI agent uses: its model's, and each tool's. Kept
// small, without step details: the connection list, slot renames and the
// paste notice read it.
import type { Step } from "../../model";
import type { PastePlan } from "../state/clipboard";

type Record_ = Record<string, unknown>;
const isRecord = (value: unknown): value is Record_ =>
  !!value && typeof value === "object" && !Array.isArray(value);
const isAgent = (step: Step): boolean => (step.kind as string) === "agent";

/** An agent's tools, each of which may name a slot. */
export const toolsOf = (step: Step): Record_[] =>
  isAgent(step) && Array.isArray(step["tools"])
    ? step["tools"].filter(isRecord)
    : [];

/** Whether an agent's model or one of its tools runs on this slot. */
export function usesSlot(step: Step, slot: string): boolean {
  return (
    isAgent(step) &&
    (step["connection"] === slot ||
      toolsOf(step).some((tool) => tool["connection"] === slot))
  );
}

/** The agent with a slot renamed (`next`) or removed (null), in its model and every tool. */
export function renameSlotIn(
  step: Step,
  previous: string,
  next: string | null,
): Step {
  const copy: Step = structuredClone(step);
  const move = (holder: Record_) => {
    if (holder["connection"] !== previous) return;
    if (next) holder["connection"] = next;
    else delete holder["connection"];
  };
  move(copy);
  for (const tool of toolsOf(copy)) move(tool);
  return copy;
}

/** What a paste says when an agent's slot took a new name: its connection is chosen again. */
export function pastedAgentNotes(plan: PastePlan): string[] {
  const used = new Set<string>();
  for (const step of plan.steps)
    for (const [previous, next] of Object.entries(plan.renamedSlots))
      if (usesSlot(step, next)) used.add(previous);
  return [...used].map(
    (previous) =>
      `${previous} is another connection here. The pasted agent uses ${plan.renamedSlots[previous]}; choose its connection.`,
  );
}
