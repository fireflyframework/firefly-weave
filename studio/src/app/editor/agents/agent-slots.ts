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
// small, without step details: the connection list, slot renames, the slot
// removal dialog and paste read it.
import type { Step } from "../../model";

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

/** Agents by ID: all of up to three, else the first two and how many more. */
function agentNames(agents: readonly string[]): string {
  const noun = agents.length === 1 ? "the AI agent" : "the AI agents";
  if (agents.length === 1) return `${noun} ${agents[0]}`;
  const [shown, rest] =
    agents.length > 3
      ? [agents.slice(0, 2), `${agents.length - 2} more`]
      : [agents.slice(0, -1), agents.at(-1)!];
  return `${noun} ${shown.join(", ")} and ${rest}`;
}

/**
 * What the dialog says before a slot is removed: the steps using it
 * (`count`, agents included) and the agents named, never counting an agent
 * as a step and then naming it again.
 */
export function slotRemovalMessage(
  name: string,
  count: number,
  agents: readonly string[],
): string {
  const used = !agents.length
    ? `${count} ${count === 1 ? "step" : "steps"}`
    : count <= agents.length
      ? agentNames(agents)
      : `${count} steps, including ${agentNames(agents)}`;
  return `${name} is used by ${used}. Removing it clears those assignments. Steps that require a connection will need another slot.`;
}
