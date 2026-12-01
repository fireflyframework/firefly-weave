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
// reads a field of the run's input, directly or through a transform, a
// block's output, a loop's item or a model's answer, lets whoever sends that
// field choose whose conversation the agent reads. That last one is a note on the field, never a problem: the
// trigger may verify the sender. Walks use work lists, never recursion, so a
// long chain of steps can't exhaust the stack.
import type { Step, Workflow } from "../../model";
import { isRecord, type Record_ } from "../ndv/kinds/ai-task-setup";
import { blocksOf } from "../step-blocks";

export const KEY_EMPTY =
  "Choose what identifies the conversation, such as a sender's ID.";
export const KEY_FROM_INPUT =
  "Whoever sends this field chooses whose conversation the agent reads and adds to. Use it only when the trigger verifies the sender, such as a signed webhook, and that sender checked this value.";
export const KEY_FROM_MODEL =
  "An AI model wrote this value, so it proves no one's identity, and the text the model read can steer it to any conversation. Choose a field the trigger verified instead.";
export const KEY_FIXED =
  "This key is fixed text, so every run shares one conversation. Choose a field instead.";

// Whitespace, separators, control and format characters, and every character
// that draws nothing (variation selectors, fillers, the Braille blank): the
// platform's own class for a conversation key that reads as blank.
const BLANK =
  /^[\p{White_Space}\p{Z}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]*$/u;

/** Whether text shows nothing, so the platform refuses it as a conversation's key. */
export function showsNothing(text: string): boolean {
  return BLANK.test(text);
}

export interface KeyNote {
  /** Why the key can't be used: nothing is kept until it changes. */
  blocked?: string;
  /** A note under the field; publishing stays clean. */
  warning?: string;
}

/**
 * Every reference an expression makes, walked by its tags: a reference, an
 * object's values, an array's items and an operation's arguments. A literal
 * is data, so nothing inside it is read; an object's field named `literal`
 * is a field like any other.
 */
export function refsOf(expression: unknown): string[] {
  const refs: string[] = [];
  const work: unknown[] = [expression];
  while (work.length) {
    const node = work.pop();
    if (!isRecord(node)) continue;
    const op = node["op"];
    if (typeof node["ref"] === "string") refs.push(node["ref"]);
    else if (isRecord(node["object"]))
      work.push(...Object.values(node["object"]));
    else if (Array.isArray(node["array"])) work.push(...node["array"]);
    else if (isRecord(op) && Array.isArray(op["args"]))
      work.push(...op["args"]);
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
 * value, through the output of any block of a step (a decision's paths, a
 * parallel step's branches, a loop's body, a transaction, an error path), or
 * through the item of a loop whose items read it; or whether a model wrote
 * it (an AI task's or an agent's answer), which says the most, since the
 * text a model reads can steer it. An action's or a called workflow's answer
 * is that step's own, not the sender's.
 */
function keySource(
  workflow: Workflow,
  step: Step,
  key: unknown,
): "input" | "model" | null {
  const steps = placed(workflow);
  const seen = new Set<string>();
  const work: { expression: unknown; loops: Step[] }[] = [
    { expression: key, loops: steps.get(step.id)?.loops ?? [] },
  ];
  let input = false;
  while (work.length) {
    const { expression, loops } = work.pop()!;
    for (const ref of refsOf(expression)) {
      if (ref === "/input" || ref.startsWith("/input/")) {
        input = true;
        continue;
      }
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
      const source = /^\/steps\/([^/]+)\/output(?:\/|$)/.exec(ref)?.[1];
      const from = source ? steps.get(source) : undefined;
      if (!from || seen.has(from.step.id)) continue;
      seen.add(from.step.id);
      const kind = from.step.kind as string;
      if (kind === "llm" || kind === "agent") return "model";
      // A signal's payload comes from whoever sends it (a webhook, an email
      // reply), like the run's input.
      if (kind === "signal") input = true;
      if (kind === "transform")
        work.push({ expression: from.step["value"], loops: from.loops });
      for (const block of blocksOf(from.step))
        if (isRecord(block.branch))
          work.push({
            expression: block.branch["output"],
            // A loop's body reads its own item.
            loops: kind === "forEach" ? [from.step, ...from.loops] : from.loops,
          });
    }
  }
  return input ? "input" : null;
}

/** What the agent's conversation key says: blocked, a warning, or nothing. */
export function memoryKeyNote(workflow: Workflow, step: Step): KeyNote {
  const memory: Record_ = isRecord(step["memory"]) ? step["memory"] : {};
  if (memory["scope"] !== "conversation") return {};
  const key = memory["key"];
  if (!isRecord(key)) return { blocked: KEY_EMPTY };
  if ("literal" in key) {
    const text = key["literal"];
    return typeof text !== "string" || showsNothing(text)
      ? { blocked: KEY_EMPTY }
      : { warning: KEY_FIXED };
  }
  const source = keySource(workflow, step, key);
  return source === "model"
    ? { warning: KEY_FROM_MODEL }
    : source === "input"
      ? { warning: KEY_FROM_INPUT }
      : {};
}
