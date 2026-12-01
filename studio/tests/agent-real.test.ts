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
// Execute in an environment for an AI agent: what keeps it from running,
// the step test it sends, the question it asks first and how the platform's
// refusals read.
import "@angular/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import { ApiError } from "../src/app/api";
import {
  agentLimits,
  agentToolRefusal,
  agentUsageLine,
} from "../src/app/editor/agents/agent-real";
import type { ToolRead } from "../src/app/editor/agents/agent-tools";
import { loadKindRegistrations } from "../src/app/editor/ndv/kinds";
import {
  AI_EFFECT,
  effectToAcknowledge,
  rememberConnections,
  withoutAsking,
} from "../src/app/editor/ndv/kinds/ai-task-model";
import { toolsLine } from "../src/app/editor/ndv/execute-dialogs";
import { refusalWords } from "../src/app/editor/ndv/real-words";
import {
  ndvRegistry,
  type KindContext,
  type NdvContext,
} from "../src/app/editor/ndv/registry";
import { refusalOf } from "../src/app/editor/state/step-test-client";
import { freshWorkflow, type Step, type Workflow } from "../src/app/model";

beforeAll(() => loadKindRegistrations());

const ENV = "Production";
const MODEL = {
  connectionId: "11111111-1111-4111-8111-111111111111",
  revisionId: "22222222-2222-4222-8222-222222222222",
  name: "openai-prod",
  tested: "ok" as const,
};
const RECORDS = {
  connectionId: "33333333-3333-4333-8333-333333333333",
  revisionId: "44444444-4444-4444-8444-444444444444",
  name: "records-dev",
  tested: "ok" as const,
};
const action = (sideEffect: string) => ({
  apiVersion: "weave/v1alpha1",
  kind: "Action",
  metadata: { name: "records.get", version: "1.0.0" },
  spec: {
    sideEffect,
    inputSchema: {
      type: "object",
      properties: { record_id: { type: "string" }, region: { type: "string" } },
    },
  },
});
const lookUp = {
  name: "look_up_record",
  description: "Reads a record.",
  action: "records.get@1.0.0",
  connection: "records",
};

function agent(over: Record<string, unknown> = {}, model = true) {
  const workflow = freshWorkflow();
  const step = {
    id: "assistant",
    kind: "agent",
    uses: "weave-agentic-turn@1.0.0",
    profile: "assistant",
    connection: "ai",
    instructions: { literal: "Answer from the tools." },
    prompt: { literal: "What is REF-1029?" },
    tools: [lookUp],
    memory: { scope: "step", window: 24, contextTokens: 8192 },
    limits: {
      maxIterations: 6,
      maxToolCalls: 12,
      parallelToolCalls: 4,
      maxTotalTokens: 60000,
      timeoutSeconds: 900,
    },
    ...over,
  } as unknown as Step;
  workflow.spec.steps.push(step);
  workflow.spec["llmProfiles"] = model
    ? {
        assistant: {
          provider: "openai-chat",
          model: "large-1",
          outputSchema: { type: "string" },
        },
      }
    : {};
  return { workflow, step };
}

/** What the kind reads: each action's published effect by reference. */
const kindOf = (
  workflow: Workflow,
  effects: Record<string, string> = { "records.get@1.0.0": "read_only" },
): KindContext => ({
  workflow,
  features: [],
  actionContract: (uses) => (effects[uses] ? action(effects[uses]!) : null),
  tableContract: () => null,
  workflowContract: () => null,
});

/** A kind whose host reads each action: these states by reference, a read-only action otherwise. */
const readsOf = (
  workflow: Workflow,
  states: Record<string, ToolRead>,
): KindContext => ({
  ...kindOf(workflow, {
    "records.get@1.0.0": "read_only",
    "records.update@1.0.0": "idempotent",
  }),
  toolRead: (_kind, uses) =>
    states[uses] ?? {
      state: "read",
      document: action(
        uses === "records.update@1.0.0" ? "idempotent" : "read_only",
      ),
    },
});

/** Literals and objects of them work out; a reference needs earlier steps' data. */
const literals: NdvContext["evaluate"] = (expression) => {
  if ("literal" in expression)
    return { ok: true, value: expression["literal"] as never };
  if (!("object" in expression)) return { ok: false };
  const fields = Object.entries(
    expression["object"] as Record<string, never>,
  ).map(([name, value]) => [name, literals(value, [])] as const);
  return fields.every(([, read]) => read.ok)
    ? {
        ok: true,
        value: Object.fromEntries(
          fields.map(([name, read]) => [
            name,
            (read as { value: never }).value,
          ]),
        ) as never,
      }
    : { ok: false };
};

function context(
  { workflow, step }: { workflow: Workflow; step: Step },
  bindings: Record<string, typeof MODEL | null> = {
    ai: MODEL,
    records: RECORDS,
  },
  evaluate: NdvContext["evaluate"] = literals,
): NdvContext {
  return {
    step,
    workflow,
    evaluate,
    environment: { id: "env-1", name: ENV, testCalls: "enabled" },
    connections: { devBinding: (slot: string) => bindings[slot] ?? null },
  } as unknown as NdvContext;
}
const real = () => ndvRegistry.kind("agent")!.real!;
const blocked = (
  made: { workflow: Workflow; step: Step },
  kind = kindOf(made.workflow),
  ctx = context(made),
) => real().blocked!(ctx, kind);
const request = (
  made: { workflow: Workflow; step: Step },
  kind = kindOf(made.workflow),
  ctx = context(made),
) => real().request(ctx, kind);

const ENDING =
  " Simulate it, or use Execute workflow in Production, where reviews are real.";

describe("what keeps an AI agent from running in an environment", () => {
  it("runs only when every tool is a read-only action nobody reviews", () => {
    expect(blocked(agent())).toBeNull();
  });
  it("names a tool that changes data", () => {
    const made = agent();
    expect(
      blocked(
        made,
        kindOf(made.workflow, { "records.get@1.0.0": "non_idempotent" }),
      ),
    ).toBe(
      "look_up_record changes data, so Studio doesn't run it from a step test." +
        ENDING,
    );
  });
  it("names a workflow, a person and a read-only action someone reviews", () => {
    const workflow = {
      name: "notify_team",
      description: "Tells the team.",
      workflow: "notify-team@1.2.0",
    };
    const person = {
      name: "ask_lead",
      description: "Asks a lead.",
      human: { questionSchema: { type: "object" } },
    };
    const reviewed = { ...lookUp, approval: "required" };
    expect(blocked(agent({ tools: [workflow] }))).toBe(
      "notify_team is a workflow, so Studio doesn't run it from a step test." +
        ENDING,
    );
    expect(blocked(agent({ tools: [person] }))).toBe(
      "ask_lead asks a person, so Studio doesn't run it from a step test." +
        ENDING,
    );
    expect(blocked(agent({ tools: [reviewed] }))).toBe(
      "look_up_record needs a review, so Studio doesn't run it from a step test." +
        ENDING,
    );
  });
  it("names the first tool and counts the others", () => {
    const tools = [
      { ...lookUp, name: "update_record", action: "records.update@1.0.0" },
      { ...lookUp, name: "notify_team", action: undefined, workflow: "n@1" },
      { ...lookUp, name: "ask_lead", action: undefined, human: {} },
      lookUp,
    ].map((tool) =>
      Object.fromEntries(Object.entries(tool).filter(([, v]) => v)),
    );
    const made = agent({ tools });
    expect(
      blocked(
        made,
        kindOf(made.workflow, {
          "records.get@1.0.0": "read_only",
          "records.update@1.0.0": "idempotent",
        }),
      ),
    ).toBe(
      "update_record changes data, so Studio doesn't run it from a step test. 2 more tools can't run here either." +
        ENDING,
    );
    expect(blocked(agent({ tools: tools.slice(0, 2) }))).toContain(
      "1 more tool can't run here either.",
    );
  });
  it("asks for a model, then each tool's connection", () => {
    expect(blocked(agent({}, false))).toBe("Choose a model first.");
    const made = agent();
    expect(blocked(made, undefined, context(made, { ai: MODEL }))).toBe(
      "Choose the connection look_up_record uses in Production.",
    );
  });
  it("needs nothing chosen for a tool that uses no connection", () => {
    const { connection: _, ...none } = lookUp;
    expect(blocked(agent({ tools: [none] }))).toBeNull();
  });
  it("waits for a tool Studio is still reading only when nothing lasting keeps the agent from running", () => {
    const update = {
      ...lookUp,
      name: "update_record",
      action: "records.update@1.0.0",
    };
    const reading = (made: { workflow: Workflow; step: Step }) =>
      readsOf(made.workflow, { "records.get@1.0.0": { state: "reading" } });
    const alone = agent();
    expect(blocked(alone, reading(alone))).toBe(
      "Studio is still reading what this agent's tools do. Try again in a moment.",
    );
    // Another tool's reason comes first, and the tool being read isn't counted.
    const both = agent({ tools: [lookUp, update] });
    expect(blocked(both, reading(both))).toBe(
      "update_record changes data, so Studio doesn't run it from a step test." +
        ENDING,
    );
    const noModel = agent({}, false);
    expect(blocked(noModel, reading(noModel))).toBe("Choose a model first.");
    // A tool set to ask for a review needs one whatever the read says.
    const reviewed = agent({ tools: [{ ...lookUp, approval: "required" }] });
    expect(blocked(reviewed, reading(reviewed))).toBe(
      "look_up_record needs a review, so Studio doesn't run it from a step test." +
        ENDING,
    );
  });
  it("says a version the project doesn't have in tool details' words alone", () => {
    const update = {
      ...lookUp,
      name: "update_record",
      action: "records.update@1.0.0",
    };
    const made = agent({ tools: [lookUp, update] });
    expect(
      blocked(
        made,
        readsOf(made.workflow, { "records.get@1.0.0": { state: "missing" } }),
      ),
    ).toBe(
      "look_up_record uses a version the project doesn't have. Remove the tool and add it again from Add a tool.",
    );
  });
  it("names a tool whose action Studio couldn't read or didn't find", () => {
    const made = agent();
    for (const read of [
      { state: "failed", cause: "unavailable" },
      { state: "unfound" },
    ] as const)
      expect(
        blocked(made, readsOf(made.workflow, { "records.get@1.0.0": read })),
        read.state,
      ).toBe(
        "look_up_record has an action Studio couldn't read, so Studio doesn't run it from a step test." +
          ENDING,
      );
  });
});

describe("the step test an AI agent sends", () => {
  it("sends its texts, fixed values and every slot's connection, and no tool mocks", () => {
    const fixed = {
      ...lookUp,
      fixed: { object: { region: { literal: "eu" } } },
    };
    const answer = request(
      agent({ context: { literal: { ticket: "T-1" } }, tools: [fixed] }),
    );
    expect(answer).toMatchObject({
      body: {
        kind: "agent",
        step_id: "assistant",
        uses: "weave-agentic-turn@1.0.0",
        profile: "assistant",
        input: {
          instructions: "Answer from the tools.",
          prompt: "What is REF-1029?",
          context: { ticket: "T-1" },
          fixed: { look_up_record: { region: "eu" } },
        },
        connections: { ai: MODEL.revisionId, records: RECORDS.revisionId },
        timeout_seconds: 900,
      },
    });
    const body = "body" in answer ? answer.body : {};
    expect(body).not.toHaveProperty("tool_mocks");
    expect(body).not.toHaveProperty("real_tools");
    // The question answers for it: nothing is acknowledged before it.
    expect(body).not.toHaveProperty("acknowledged_side_effect");
  });
  it("sends no context or fixed values the step doesn't have", () => {
    const answer = request(agent());
    expect("body" in answer && answer.body.input).toEqual({
      instructions: "Answer from the tools.",
      prompt: "What is REF-1029?",
    });
  });
  it("waits at most 900 s, or less when the agent stops sooner", () => {
    const made = agent({ limits: { timeoutSeconds: 120 } });
    expect(request(made)).toMatchObject({ body: { timeout_seconds: 120 } });
    const long = agent({ limits: { timeoutSeconds: 3600 } });
    expect(request(long)).toMatchObject({ body: { timeout_seconds: 900 } });
  });
  it("says it needs earlier steps' data when a text can't be worked out", () => {
    const made = agent({ prompt: { ref: "/steps/fetch/output/text" } });
    expect(request(made)).toEqual({
      blocked:
        "assistant needs data from earlier steps. Execute previous steps first.",
    });
  });
  it("refuses what the menu refuses", () => {
    const made = agent();
    expect(
      request(
        made,
        kindOf(made.workflow, { "records.get@1.0.0": "non_idempotent" }),
      ),
    ).toEqual({ blocked: expect.stringContaining("changes data") });
  });
});

describe("the question before an AI agent runs", () => {
  const remember = (endpoint: string, label = "OpenAI · openai-prod") =>
    rememberConnections([
      {
        connection_id: MODEL.connectionId,
        revision_id: MODEL.revisionId,
        name: MODEL.name,
        connector: "weave-agentic-provider@1.0.0",
        label,
        enabled: true,
        provider: "openai-chat",
        endpoint_origin: endpoint,
      },
    ]);
  it("names the model, its connection and the cost, every tool with its connection, and the limits", () => {
    remember("https://api.openai.com");
    const { connection: _, ...none } = { ...lookUp, name: "format_text" };
    expect(request(agent({ tools: [lookUp, none] }))).toMatchObject({
      question: {
        calls: "This calls large-1 on OpenAI (openai-prod) and may incur cost.",
        tools: [
          { name: "look_up_record", connection: "records-dev" },
          { name: "format_text", connection: null },
        ],
        limits: [
          "The agent gets 6 turns and a final answer, at most 12 tool calls, and stops at about 60,000 tokens.",
        ],
      },
    });
  });
  it("says a local model may incur cost too, until the platform says it needs no key", () => {
    remember("http://ollama:11434", "Ollama · openai-prod");
    expect(request(agent())).toMatchObject({
      question: {
        calls: "This calls large-1 on Ollama (openai-prod) and may incur cost.",
      },
    });
  });
  it("lists no tools for an agent without any", () => {
    expect(request(agent({ tools: [] }))).toMatchObject({
      question: { tools: [] },
    });
  });
  it("describes the tools in one line for screen readers, three by name and then how many more", () => {
    const named = (...names: string[]) => names.map((name) => ({ name }));
    expect(toolsLine(named("look_up_record"))).toBe(
      "The model may call 1 tool: look_up_record.",
    );
    expect(toolsLine(named("look_up_record", "update_record"))).toBe(
      "The model may call 2 tools: look_up_record and update_record.",
    );
    expect(
      toolsLine(named("look_up_record", "update_record", "notify_team")),
    ).toBe(
      "The model may call 3 tools: look_up_record, update_record and notify_team.",
    );
    expect(
      toolsLine(
        named(
          "look_up_record",
          "update_record",
          "notify_team",
          "a",
          "b",
          "c",
          "d",
          "e",
          "f",
        ),
      ),
    ).toBe(
      "The model may call 9 tools: look_up_record, update_record, notify_team and 6 more.",
    );
    expect(toolsLine(named("a", "b", "c", "d"))).toBe(
      "The model may call 4 tools: a, b, c and 1 more.",
    );
    // No tools: no line, as with the list.
    expect(toolsLine([])).toBeNull();
  });
});

describe("the limits a test of an AI agent runs with", () => {
  it("takes the draft's limits below the test's caps, in the singular for one", () => {
    expect(
      agentLimits(
        agent({
          limits: { maxIterations: 1, maxToolCalls: 1, maxTotalTokens: 8000 },
        }).step,
      ),
    ).toEqual([
      "The agent gets 1 turn and a final answer, at most 1 tool call, and stops at about 8,000 tokens.",
    ]);
  });
  it("says the published agent keeps its own limits when the test's caps are lower", () => {
    expect(
      agentLimits(
        agent({
          limits: { maxIterations: 20, maxToolCalls: 2, maxTotalTokens: 9000 },
        }).step,
      ),
    ).toEqual([
      "The agent gets 6 turns and a final answer, at most 2 tool calls, and stops at about 9,000 tokens.",
      "The published agent keeps its own limits.",
    ]);
  });
  it("takes a draft that allows no tool calls at its word", () => {
    expect(
      agentLimits(
        agent({
          limits: { maxIterations: 2, maxToolCalls: 0, maxTotalTokens: 8000 },
        }).step,
      ),
    ).toEqual([
      "The agent gets 2 turns and a final answer, at most 0 tool calls, and stops at about 8,000 tokens.",
    ]);
  });
  it("uses the defaults for limits the draft doesn't set", () => {
    expect(agentLimits(agent({ limits: undefined }).step)).toEqual([
      "The agent gets 6 turns and a final answer, at most 12 tool calls, and stops at about 60,000 tokens.",
    ]);
  });
});

describe("what an AI agent's test acknowledges", () => {
  const body = (made: { workflow: Workflow; step: Step }) => {
    const answer = request(made);
    if (!("body" in answer)) throw new Error("blocked");
    return answer;
  };
  it("always asks first: for a tool with a connection, one without, and no tool at all", () => {
    const { connection: _, ...unconnected } = lookUp;
    for (const tools of [[lookUp], [unconnected], []])
      expect(withoutAsking(body(agent({ tools })), AI_EFFECT)).toBeNull();
  });
  it("acknowledges the AI effect, never the turn action's own", () => {
    // The turn action is published as idempotent, which would answer 409 again.
    expect(effectToAcknowledge(body(agent()).body, "idempotent")).toBe(
      "non_idempotent",
    );
    expect(effectToAcknowledge(body(agent()).body, null)).toBe(
      "non_idempotent",
    );
  });
});

const problem = (status: number, code: string, result?: unknown) =>
  new ApiError(status, { code, message: `${code} said no.`, result });

describe("the platform's refusals of an AI agent's test", () => {
  it("reads which tools it refused and why", () => {
    expect(
      refusalOf(
        problem(422, "WV-STEPTEST-AGENT-TOOL", {
          tools: { update_record: "changes_data", notify_team: "workflow" },
        }),
      ),
    ).toEqual({
      kind: "agent-tool",
      tools: { update_record: "changes_data", notify_team: "workflow" },
    });
    // A shape it can't read is the platform's message.
    expect(
      refusalOf(problem(422, "WV-STEPTEST-AGENT-TOOL", { tools: [1] })),
    ).toEqual({ kind: "failed", message: "WV-STEPTEST-AGENT-TOOL said no." });
  });
  it("reads a draft it couldn't check, with the platform's sentence", () => {
    const refusal = refusalOf(
      problem(422, "WV-STEPTEST-DRAFT", {
        diagnostics: [{ path: "/spec/steps/0", code: "UNKNOWN_REF" }],
      }),
    );
    expect(refusal).toEqual({
      kind: "draft",
      message: "WV-STEPTEST-DRAFT said no.",
      diagnostics: [{ path: "/spec/steps/0", code: "UNKNOWN_REF" }],
    });
    expect(refusalWords(refusal, "assistant", ENV)).toBe(
      "WV-STEPTEST-DRAFT said no.",
    );
  });
  it("shows an older platform's refusal of the kind as it is", () => {
    const refusal = refusalOf(problem(422, "WV-STEPTEST-KIND"));
    expect(refusalWords(refusal, "assistant", ENV)).toBe(
      "WV-STEPTEST-KIND said no.",
    );
  });
  it("says what the platform found, and offers Refresh tools for a version that changed", () => {
    expect(agentToolRefusal({ update_record: "changes_data" })).toEqual({
      title:
        "The platform didn't run this test: update_record changes data there.",
      detail: "Its published version changed since Studio read it.",
      refresh: true,
    });
    expect(
      agentToolRefusal({
        look_up_record: "reviewed",
        notify_team: "workflow",
        b: "person",
      }),
    ).toEqual({
      title:
        "The platform didn't run this test: look_up_record needs a review there. 2 more tools can't run here either.",
      detail: "Its published version changed since Studio read it.",
      refresh: true,
    });
    expect(agentToolRefusal({ notify_team: "workflow" })).toEqual({
      title: "The platform didn't run this test: notify_team is a workflow.",
      detail: null,
      refresh: false,
    });
  });
  it("names first a tool Refresh tools can fix, in the platform's order of names", () => {
    expect(
      agentToolRefusal({ ask_lead: "person", update_record: "changes_data" }),
    ).toEqual({
      title:
        "The platform didn't run this test: update_record changes data there. 1 more tool can't run here either.",
      detail: "Its published version changed since Studio read it.",
      refresh: true,
    });
  });
  it("says a tool's action version isn't there when the platform found none", () => {
    expect(agentToolRefusal({ look_up_record: "unresolved" })).toEqual({
      title:
        "The platform didn't run this test: look_up_record uses a version of its action that isn't there.",
      detail: "Its published version changed since Studio read it.",
      refresh: true,
    });
  });
});

describe("the line over an AI agent's real answer", () => {
  it("counts turns, tool calls, tokens and the time it took", () => {
    expect(
      agentUsageLine(
        {
          result: "REF-1029 is open.",
          turns: 2,
          usage: {
            requests: 2,
            inputTokens: 1073,
            outputTokens: 81,
            toolCalls: 1,
          },
        },
        4100,
      ),
    ).toBe("2 turns · 1 tool call · 1,073 in · 81 out tokens · 4.1 s");
    expect(
      agentUsageLine(
        {
          turns: 1,
          usage: { requests: 1, inputTokens: 5, outputTokens: 1, toolCalls: 0 },
        },
        null,
      ),
    ).toBe("1 turn · 0 tool calls · 5 in · 1 out token");
    expect(agentUsageLine({ result: "x" }, 10)).toBeNull();
  });
});
