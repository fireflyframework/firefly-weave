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
// What an AI agent's conversation key says under its field. An empty key
// blocks; fixed text shares one conversation with every run; and a key that
// reads a field of the run's input, directly, through a transform or through
// a loop's item, lets whoever sends that field choose whose conversation the
// agent reads. That last one is a note on the field, never a problem: the
// trigger may verify the sender. Walks use work lists, never recursion, so a
// long chain of steps can't exhaust the stack.
import type { Step, Workflow } from "../../model";
import { isRecord, type Record_ } from "../ndv/kinds/ai-task-setup";

export const KEY_EMPTY =
  "Choose what identifies the conversation, such as a sender's ID.";
export const KEY_FROM_INPUT =
  "Whoever sends this field chooses whose conversation the agent reads and adds to. Use it only when the trigger verifies the sender, such as a signed webhook, and that sender checked this value.";
export const KEY_FIXED =
  "This key is fixed text, so every run shares one conversation. Choose a field instead.";

export interface KeyNote {
  /** Why the key can't be used: nothing is kept until it changes. */
  blocked?: string;
  /** A note under the field; publishing stays clean. */
  warning?: string;
}

/** Every reference an expression makes, skipping literal values: they are data. */
function refsOf(expression: unknown): string[] {
  const refs: string[] = [];
  const work: unknown[] = [expression];
  while (work.length) {
    const value = work.pop();
    if (Array.isArray(value)) work.push(...value);
    else if (isRecord(value)) {
      if (typeof value["ref"] === "string") refs.push(value["ref"]);
      for (const [key, member] of Object.entries(value))
        if (key !== "literal") work.push(member);
    }
  }
  return refs;
}

interface Placed {
  step: Step;
  /** The loops around it, innermost first. */
  loops: Step[];
}
/** Every step of the workflow with the loops around it. */
function placed(workflow: Workflow): Map<string, Placed> {
  const found = new Map<string, Placed>();
  const work: { value: unknown; loops: Step[] }[] = [
    { value: workflow.spec.steps, loops: [] },
  ];
  while (work.length) {
    const { value, loops } = work.pop()!;
    if (Array.isArray(value)) {
      for (const item of value) work.push({ value: item, loops });
      continue;
    }
    if (!isRecord(value)) continue;
    let inner = loops;
    if (typeof value["id"] === "string" && typeof value["kind"] === "string") {
      const step = value as Step;
      found.set(step.id, { step, loops });
      if (step.kind === "forEach") inner = [step, ...loops];
    }
    for (const [key, member] of Object.entries(value))
      if (key !== "literal" && (isRecord(member) || Array.isArray(member)))
        work.push({ value: member, loops: inner });
  }
  return found;
}

/**
 * Whether the key reads the run's input: directly, through a transform's
 * output, or through the item of a loop whose items read it. Another step's
 * output (an action's, a model's) is that step's answer, not the sender's.
 */
function readsInput(workflow: Workflow, step: Step, key: unknown): boolean {
  const steps = placed(workflow);
  const seen = new Set<string>();
  const work: { expression: unknown; loops: Step[] }[] = [
    { expression: key, loops: steps.get(step.id)?.loops ?? [] },
  ];
  while (work.length) {
    const { expression, loops } = work.pop()!;
    for (const ref of refsOf(expression)) {
      if (ref === "/input" || ref.startsWith("/input/")) return true;
      const item = /^\/item(?:\/|$)/.test(ref)
        ? loops[0]
        : (() => {
            const named = /^\/loops\/([^/]+)\/item(?:\/|$)/.exec(ref);
            return named
              ? loops.find((loop) => loop.id === named[1])
              : undefined;
          })();
      if (item) {
        if (seen.has(`item:${item.id}`)) continue;
        seen.add(`item:${item.id}`);
        work.push({
          expression: item["items"],
          loops: steps.get(item.id)?.loops ?? [],
        });
        continue;
      }
      const source = /^\/steps\/([^/]+)/.exec(ref)?.[1];
      const from = source ? steps.get(source) : undefined;
      if (!from || from.step.kind !== "transform" || seen.has(from.step.id))
        continue;
      seen.add(from.step.id);
      work.push({ expression: from.step["expression"], loops: from.loops });
    }
  }
  return false;
}

/** What the agent's conversation key says: blocked, a warning, or nothing. */
export function memoryKeyNote(workflow: Workflow, step: Step): KeyNote {
  const memory: Record_ = isRecord(step["memory"]) ? step["memory"] : {};
  if (memory["scope"] !== "conversation") return {};
  const key = memory["key"];
  if (!isRecord(key)) return { blocked: KEY_EMPTY };
  if ("literal" in key) {
    const text = key["literal"];
    return typeof text !== "string" || !text.trim()
      ? { blocked: KEY_EMPTY }
      : { warning: KEY_FIXED };
  }
  return readsInput(workflow, step, key) ? { warning: KEY_FROM_INPUT } : {};
}
