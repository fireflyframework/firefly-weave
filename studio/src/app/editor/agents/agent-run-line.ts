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
// The line under an AI agent's tile after a run. Kept free of imports: the
// canvas summary reads it without loading the agent's kind.
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const plural = (n: number, noun: string) =>
  `${n.toLocaleString("en-US")} ${noun}${n === 1 ? "" : "s"}`;

/** 1,840; 38.4k from 10,000; 1.2M from a million. */
function tokens(count: number): string {
  if (count >= 999_950) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 10_000) return `${(count / 1_000).toFixed(1)}k`;
  return count.toLocaleString("en-US");
}

/**
 * The line under an agent after a run: "3 turns · 2 tool calls · 1,840
 * tokens". A simulated run calls no model, so it counts no tokens and says
 * none. Null for an output that isn't an agent's.
 */
export function agentRunLine(output: unknown): string | null {
  if (!isRecord(output) || !isRecord(output["usage"])) return null;
  const turns = output["turns"];
  const usage = output["usage"];
  const calls = usage["toolCalls"];
  if (!Number.isInteger(turns) || !Number.isInteger(calls)) return null;
  const used =
    (Number(usage["inputTokens"]) || 0) + (Number(usage["outputTokens"]) || 0);
  const parts = [
    plural(turns as number, "turn"),
    plural(calls as number, "tool call"),
  ];
  if (used > 0) parts.push(`${tokens(used)} tokens`);
  return parts.join(" · ");
}
