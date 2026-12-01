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
// Execute in an environment for an AI agent: it runs alone, for real, only
// when every tool is a read-only action nobody reviews. What keeps it from
// running is known before a click (its tools, its model, each tool's
// connection); what it sends works out its texts and fixed values from the
// data step details have. Every test asks first: what it calls, where the
// model may send data, who can read the run, when it stops and what it
// remembers. Nothing here talks to the platform. DOM-free.
import type { Step } from "../../model";
import {
  CHOOSE_MODEL,
  connectionLabel,
  profileNameOf,
  profileOf,
} from "../ndv/kinds/ai-task-model";
import type {
  Json,
  KindContext,
  NdvContext,
  RealExecutionSupport,
  RealQuestion,
} from "../ndv/registry";
import { AGENT_LIMITS, TURN_ACTION } from "./agent-model";
import { toolsOf } from "./agent-slots";
import { reviewBasis, reviewedOn, toolReader, toolTarget } from "./agent-tools";

/** An agent's step test waits at most this long, whatever its limits say. */
export const AGENT_TEST_MAX_SECONDS = 900;

type Record_ = Record<string, unknown>;
const isRecord = (value: unknown): value is Record_ =>
  !!value && typeof value === "object" && !Array.isArray(value);
const plural = (n: number, word: string) =>
  `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
const slotOf = (tool: Record_): string =>
  typeof tool["connection"] === "string" ? tool["connection"] : "";

/** A tool Studio is still reading: no reason yet, as the read ends in about a second. */
const READING = "reading";
/** A tool whose version the project doesn't have: tool details' own fix, said alone. */
const MISSING = "missing";
/** Why one tool keeps the agent from running: the words after its name, a marker above, or null when it may run. */
function toolClause(
  tool: Record_,
  kind: Pick<KindContext, "actionContract" | "workflowContract" | "toolRead">,
): string | null {
  const target = toolTarget(tool);
  if (target === "human") return "asks a person";
  if (target === "workflow") return "is a workflow";
  const basis = reviewBasis(tool, toolReader(kind)(tool));
  switch (basis) {
    case "changes":
      return "changes data";
    case "unknown":
      return "may change data";
    case "reading":
      // A tool set to ask for a review needs one whatever the read says.
      return tool["approval"] === "required" ? "needs a review" : READING;
    case "unreadable":
      return "has an action Studio couldn't read";
    case "missing":
      return MISSING;
    default:
      return reviewedOn(tool, basis) ? "needs a review" : null;
  }
}

/**
 * Why the tools keep the agent from running: the first lasting reason and
 * how many more tools have one; "reading" when Studio still reads a tool
 * and nothing lasting stands; null when every tool can run.
 */
function toolsBlocked(
  step: Step,
  kind: Pick<KindContext, "actionContract" | "workflowContract" | "toolRead">,
  environment: string,
): string | typeof READING | null {
  const clauses = toolsOf(step).flatMap((tool) => {
    const clause = toolClause(tool, kind);
    return clause ? [{ name: String(tool["name"] ?? ""), clause }] : [];
  });
  const lasting = clauses.filter(({ clause }) => clause !== READING);
  if (!lasting.length) return clauses.length ? READING : null;
  const first = lasting[0]!;
  if (first.clause === MISSING)
    return `${first.name} uses a version the project doesn't have. Remove the tool and add it again from Add a tool.`;
  const more = lasting.length - 1;
  return [
    `${first.name} ${first.clause}, so Studio doesn't run it from a step test.`,
    more ? `${plural(more, "more tool")} can't run here either.` : "",
    `Simulate it, or use Execute workflow in ${environment}, where reviews are real.`,
  ]
    .filter(Boolean)
    .join(" ");
}

const modelOf = (ctx: Pick<NdvContext, "workflow" | "step">): string => {
  const model = profileOf(ctx.workflow, ctx.step)?.["model"];
  return typeof model === "string" ? model : "";
};

/**
 * Why the agent can't run in the environment, known before a click: a tool
 * that isn't a read-only action nobody reviews, no model, a tool's
 * connection not chosen here, and last a tool Studio is still reading. Null
 * when it can try; the model's own connection and the data its texts read
 * are said after trying.
 */
export function agentRealBlocked(
  ctx: NdvContext,
  kind: KindContext,
): string | null {
  const environment = ctx.environment?.name ?? "";
  const tools = toolsBlocked(ctx.step, kind, environment);
  if (tools && tools !== READING) return tools;
  if (!modelOf(ctx)) return CHOOSE_MODEL;
  for (const tool of toolsOf(ctx.step)) {
    const slot = slotOf(tool);
    if (slot && !ctx.connections.devBinding(slot))
      return `Choose the connection ${String(tool["name"] ?? "")} uses in ${environment}.`;
  }
  return tools
    ? "Studio is still reading what this agent's tools do. Try again in a moment."
    : null;
}

/** A limit the draft sets, else its default. */
function limitOf(step: Step, field: keyof typeof CAPS): number {
  const limits = isRecord(step["limits"]) ? step["limits"] : {};
  const value = limits[field];
  return typeof value === "number" && value >= LOWEST[field]
    ? value
    : CAPS[field];
}
/** The lowest value the contract allows for each limit: an agent may be allowed no tool calls. */
const LOWEST = {
  maxIterations: 1,
  maxToolCalls: 0,
  maxTotalTokens: 1,
} as const;
/** What a step test may spend at most, whatever the draft allows: the defaults of an agent's limits. */
const CAPS = {
  maxIterations: AGENT_LIMITS.maxIterations,
  maxToolCalls: AGENT_LIMITS.maxToolCalls,
  maxTotalTokens: AGENT_LIMITS.maxTotalTokens,
} as const;

/**
 * The limits the test really has, each the lower of the draft's and the
 * test's cap, and a second sentence when a cap cuts the draft's.
 */
export function agentLimits(step: Step): string[] {
  const fields = Object.keys(CAPS) as (keyof typeof CAPS)[];
  const [turns, calls, tokens] = fields.map((field) =>
    Math.min(limitOf(step, field), CAPS[field]),
  );
  const cut = fields.some((field) => limitOf(step, field) > CAPS[field]);
  return [
    `The agent gets ${plural(turns, "turn")} and a final answer, at most ${plural(calls, "tool call")}, and stops at about ${tokens.toLocaleString("en-US")} tokens.`,
    ...(cut ? ["The published agent keeps its own limits."] : []),
  ];
}

/** How long the test may run: the agent's own timeout, at most 900 s. */
function timeoutOf(step: Step): number {
  const limits = isRecord(step["limits"]) ? step["limits"] : {};
  const seconds = limits["timeoutSeconds"];
  return Math.min(
    typeof seconds === "number" && seconds > 0
      ? Math.ceil(seconds)
      : AGENT_LIMITS.timeoutSeconds,
    AGENT_TEST_MAX_SECONDS,
  );
}

/**
 * Execute in an environment for an AI agent: its instructions, prompt,
 * context and each tool's fixed values worked out from the data step
 * details have, sent with every slot's connection here, and what the
 * question before it says. A test always asks first, so nothing is
 * acknowledged here.
 */
export function agentRequest(
  ctx: NdvContext,
  kind: KindContext,
): ReturnType<RealExecutionSupport["request"]> {
  const why = agentRealBlocked(ctx, kind);
  if (why) return { blocked: why };
  const { step } = ctx;
  const modelSlot =
    typeof step["connection"] === "string" ? step["connection"] : "";
  const model = ctx.connections.devBinding(modelSlot);
  if (!model)
    return {
      blocked: `Choose a connection for slot ${modelSlot} to execute ${step.id} in ${ctx.environment?.name ?? ""}.`,
    };
  const later = {
    blocked: `${step.id} needs data from earlier steps. Execute previous steps first.`,
  };
  const read = (expression: unknown, at: (string | number)[]) => {
    if (!isRecord(expression)) return { ok: true as const, value: null };
    const value = ctx.evaluate(expression as never, at);
    return value.ok
      ? { ok: true as const, value: (value.value ?? null) as Json }
      : { ok: false as const };
  };
  const instructions = read(step["instructions"], ["instructions"]);
  const prompt = read(step["prompt"], ["prompt"]);
  if (!instructions.ok || !prompt.ok) return later;
  const input: Record<string, Json> = {
    instructions: instructions.value,
    prompt: prompt.value,
  };
  if ("context" in step) {
    const context = read(step["context"], ["context"]);
    if (!context.ok) return later;
    input["context"] = context.value;
  }
  const fixed: Record<string, Json> = {};
  const connections: Record<string, string> = {
    [modelSlot]: model.revisionId,
  };
  const tools: RealQuestion["tools"] = [];
  for (const [index, tool] of toolsOf(step).entries()) {
    const name = String(tool["name"] ?? "");
    if ("fixed" in tool) {
      const values = read(tool["fixed"], ["tools", index, "fixed"]);
      if (!values.ok) return later;
      fixed[name] = values.value;
    }
    const slot = slotOf(tool);
    const bound = slot ? ctx.connections.devBinding(slot) : null;
    if (bound) connections[slot] = bound.revisionId;
    tools.push({ name, connection: bound?.name ?? null });
  }
  if (Object.keys(fixed).length) input["fixed"] = fixed;
  return {
    body: {
      kind: "agent",
      step_id: step.id,
      uses: typeof step["uses"] === "string" ? step["uses"] : TURN_ACTION,
      profile: profileNameOf(step),
      input,
      connections,
      timeout_seconds: timeoutOf(step),
    },
    question: {
      // Whether a connection needs no key isn't known yet, so every model may bill.
      calls: `This calls ${modelOf(ctx)} on ${connectionLabel(model.revisionId, model.name)} and may incur cost.`,
      tools,
      limits: agentLimits(step),
    },
  };
}

/** Why the platform refused a tool (`WV-STEPTEST-AGENT-TOOL`): the words after its name. */
const REFUSED: Record<string, string> = {
  changes_data: "changes data there",
  reviewed: "needs a review there",
  workflow: "is a workflow",
  person: "asks a person",
  unresolved: "uses a version of its action that isn't there",
};
/** Reasons a newer published version, or one Studio hasn't read, explains: Refresh tools reads them again. */
const STALE = new Set(["changes_data", "reviewed", "unresolved"]);

/**
 * What step details say when the platform refused an agent's tools: the
 * first one, how many more, and, when Studio's read of an action is out of
 * date, that its published version changed, with Refresh tools.
 */
export function agentToolRefusal(tools: Record<string, string>): {
  title: string;
  detail: string | null;
  refresh: boolean;
} {
  const entries = Object.entries(tools);
  const first = entries.find(([, reason]) => STALE.has(reason)) ??
    entries[0] ?? ["", ""];
  const more = entries.length - 1;
  const refresh = entries.some(([, reason]) => STALE.has(reason));
  return {
    title: [
      `The platform didn't run this test: ${first[0]} ${REFUSED[first[1]] ?? "can't run here"}.`,
      more ? `${plural(more, "more tool")} can't run here either.` : "",
    ]
      .filter(Boolean)
      .join(" "),
    detail: refresh
      ? "Its published version changed since Studio read it."
      : null,
    refresh,
  };
}

const count = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 0;
/**
 * The line over an agent's real answer: "2 turns · 1 tool call · 1,073 in ·
 * 81 out tokens · 4.1 s"; null when its output has no counts.
 */
export function agentUsageLine(
  output: unknown,
  durationMs: number | null,
): string | null {
  if (!isRecord(output) || !isRecord(output["usage"])) return null;
  const turns = output["turns"];
  const { toolCalls, inputTokens, outputTokens } = output["usage"];
  if (![turns, toolCalls, inputTokens, outputTokens].every(count)) return null;
  const parts = [
    plural(turns as number, "turn"),
    plural(toolCalls as number, "tool call"),
    `${(inputTokens as number).toLocaleString("en-US")} in`,
    plural(outputTokens as number, "out token"),
  ];
  if (typeof durationMs === "number" && durationMs >= 0)
    parts.push(`${(durationMs / 1000).toFixed(1)} s`);
  return parts.join(" · ");
}
