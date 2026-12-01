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
// The banner of an AI agent that failed in a run: what happened (the
// platform's sentence), why, with the values the run itself recorded (the
// version's limits, the agent log's turns, tokens and calls, the bound
// connection), the code, and the one action. A value the run doesn't hold
// leaves out the part that needs it.
import { describe, expect, it } from "vitest";
import {
  agentFailure,
  type AgentFailureFacts,
} from "../src/app/editor/runs-tab/failure-codes";
import { readRunRecord } from "../src/app/editor/runs-tab/run-record";
import type { Step } from "../src/app/model";
import { agentLog, call, turn } from "./agent-log-fixture";

const STEP = {
  id: "assistant",
  kind: "agent",
  connection: "ai",
  memory: { scope: "conversation", key: { ref: "/input/sender_id" } },
  limits: {
    maxIterations: 6,
    maxToolCalls: 12,
    maxTotalTokens: 60000,
    timeoutSeconds: 900,
    onToolError: "incident",
  },
} as unknown as Step;
const OLLAMA = { id: "c-1", name: "ollama-local", hosted: false };
const OPENAI = { id: "c-2", name: "openai-dev", hosted: true };

const facts = (extra: Partial<AgentFailureFacts>): AgentFailureFacts => ({
  code: "WV-AGENT-ITERATIONS",
  step: STEP,
  log: null,
  model: "qwen3:4b",
  input: {},
  environment: "development",
  connection: OLLAMA,
  manageConnections: true,
  ...extra,
});
const shown = (extra: Partial<AgentFailureFacts>) => {
  const view = agentFailure(facts(extra));
  return view && [view.title, view.detail, view.code, view.action?.label];
};

describe("an agent that stopped at a limit", () => {
  it("says how many turns it made, from the limit the run's version had, and opens Limits on Turns", () => {
    const view = agentFailure(facts({ code: "WV-AGENT-ITERATIONS" }));
    expect(view).toEqual({
      title: "The agent reached its limit of turns.",
      detail: "It made 6 turns without a final answer.",
      code: "WV-AGENT-ITERATIONS",
      action: {
        label: "Open Limits",
        does: { kind: "limits", field: "maxIterations" },
      },
    });
    expect(
      shown({
        step: { ...STEP, limits: { maxIterations: 1 } } as unknown as Step,
      })?.[1],
    ).toBe("It made 1 turn without a final answer.");
    // The run's version wasn't read: no number is guessed.
    expect(shown({ step: null })).toEqual([
      "The agent reached its limit of turns.",
      "",
      "WV-AGENT-ITERATIONS",
      "Open Limits",
    ]);
  });

  it("says the tokens it used of its budget by the last turn, from the agent log", () => {
    const log = agentLog({
      turns: [
        turn({ turn: 1, input_tokens: 30000, output_tokens: 100 }),
        turn({ turn: 5, input_tokens: 30000, output_tokens: 112 }),
      ],
    });
    const view = agentFailure(facts({ code: "WV-AGENT-BUDGET", log }));
    expect(view?.title).toBe("The agent reached its budget.");
    expect(view?.detail).toBe("It used 60,212 of 60,000 tokens by turn 5.");
    expect(view?.action).toEqual({
      label: "Open Limits",
      does: { kind: "limits", field: "maxTotalTokens" },
    });
    // Under the step's own budget, the run's limit stopped it: no "of".
    const under = agentLog({
      turns: [turn({ turn: 3, input_tokens: 41000, output_tokens: 0 })],
    });
    expect(shown({ code: "WV-AGENT-BUDGET", log: under })?.[1]).toBe(
      "It used 41,000 tokens by turn 3.",
    );
    expect(shown({ code: "WV-AGENT-BUDGET", log: null })?.[1]).toBe("");
  });

  it("says how long it had and which call waited for a review, and opens the agent log", () => {
    const waiting = agentLog({
      turns: [
        turn({
          turn: 2,
          calls: [
            call({ instance_key: "assistant#2.1", name: "look_up_record" }),
            call({
              instance_key: "assistant#2.2",
              name: "update_record",
              status: "review",
            }),
          ],
        }),
      ],
    });
    expect(shown({ code: "WV-AGENT-TIMEOUT", log: waiting })).toEqual([
      "The agent ran out of time.",
      "It didn't finish within 15 minutes. update_record was waiting for a review.",
      "WV-AGENT-TIMEOUT",
      "Open agent log",
    ]);
    expect(
      shown({
        code: "WV-AGENT-TIMEOUT",
        log: agentLog({ turns: [turn()] }),
      })?.[1],
    ).toBe("It didn't finish within 15 minutes.");
    expect(
      shown({
        code: "WV-AGENT-TIMEOUT",
        step: { ...STEP, limits: { timeoutSeconds: 3600 } } as unknown as Step,
      })?.[1],
    ).toBe("It didn't finish within 1 hour.");
    expect(
      shown({
        code: "WV-AGENT-TIMEOUT",
        step: { ...STEP, limits: { timeoutSeconds: 90 } } as unknown as Step,
      })?.[1],
    ).toBe("It didn't finish within 90 seconds.");
  });
});

describe("an agent whose tool failed", () => {
  it("names the tool and its code and opens that turn", () => {
    const log = agentLog({
      turns: [
        turn({ turn: 1, calls: [call()] }),
        turn({
          turn: 2,
          calls: [
            call({
              instance_key: "assistant#2.1",
              status: "failed",
              error: { code: "HTTP_DEADLINE" },
            }),
          ],
        }),
      ],
    });
    const view = agentFailure(facts({ code: "WV-AGENT-TOOL-FAILED", log }));
    expect(view).toEqual({
      title: "A tool the agent called failed.",
      detail:
        "look_up_record failed: HTTP_DEADLINE. The step fails when a tool fails.",
      code: "WV-AGENT-TOOL-FAILED",
      action: { label: "Open turn 2", does: { kind: "turn", turn: 2 } },
    });
  });

  it("without the agent log, says only why the step failed and opens the log", () => {
    expect(shown({ code: "WV-AGENT-TOOL-FAILED", log: null })).toEqual([
      "A tool the agent called failed.",
      "The step fails when a tool fails.",
      "WV-AGENT-TOOL-FAILED",
      "Open agent log",
    ]);
  });
});

describe("an agent whose conversation key can't be used", () => {
  it("names the input field the key read when the run's input had it empty, and opens Memory", () => {
    expect(
      shown({ code: "WV-AGENT-CONVERSATION-KEY", input: { sender_id: "" } }),
    ).toEqual([
      "The conversation's key can't be used.",
      "sender_id was empty. The key must be text of 1 to 256 characters.",
      "WV-AGENT-CONVERSATION-KEY",
      "Open Memory",
    ]);
    // A value the input holds isn't called empty.
    expect(
      shown({
        code: "WV-AGENT-CONVERSATION-KEY",
        input: { sender_id: "s-1" },
      })?.[1],
    ).toBe("The key must be text of 1 to 256 characters.");
  });
});

describe("a call that may have changed data", () => {
  it("names the call still running and opens the run in Operate", () => {
    const log = agentLog({
      status: "failed",
      turns: [
        turn({
          turn: 2,
          calls: [
            call({
              instance_key: "assistant#2.1",
              name: "update_record",
              status: "running",
            }),
          ],
        }),
      ],
    });
    expect(agentFailure(facts({ code: "WV-TASK-AMBIGUOUS", log }))).toEqual({
      title: "update_record may have changed data.",
      detail:
        "Nobody knows whether it finished. Someone must resolve it in Operate.",
      code: "WV-TASK-AMBIGUOUS",
      action: { label: "Open in Operate", does: { kind: "operate" } },
    });
    // Without the call's name, the run's own notice stands.
    expect(agentFailure(facts({ code: "WV-TASK-AMBIGUOUS", log: null }))).toBe(
      null,
    );
  });
});

describe("a model that couldn't run", () => {
  it("names the model and its connection, and opens Model", () => {
    expect(shown({ code: "LLM_NO_TOOL_SUPPORT", model: "tiny-embed" })).toEqual(
      [
        "The model cannot call tools.",
        "tiny-embed on ollama-local. Choose a model that can.",
        "LLM_NO_TOOL_SUPPORT",
        "Open Model",
      ],
    );
    expect(
      shown({
        code: "LLM_NO_TOOL_SUPPORT",
        model: "tiny-embed",
        connection: null,
      })?.[1],
    ).toBe("tiny-embed. Choose a model that can.");
    expect(shown({ code: "LLM_MODEL_NOT_FOUND" })).toEqual([
      "The model is not installed on the endpoint.",
      "qwen3:4b isn't on ollama-local.",
      "LLM_MODEL_NOT_FOUND",
      "Open Model",
    ]);
    expect(shown({ code: "LLM_MODEL_NOT_FOUND", connection: null })?.[1]).toBe(
      "",
    );
    expect(shown({ code: "LLM_POLICY" })).toEqual([
      "This model is not approved for the endpoint.",
      "development refused qwen3:4b on ollama-local. Ask an administrator to check its approved models and addresses, or choose another model.",
      "LLM_POLICY",
      "Open Model",
    ]);
  });

  it("asks for fewer messages when the prompt is too long, and opens Memory", () => {
    expect(shown({ code: "LLM_CONTEXT_LIMIT" })).toEqual([
      "The prompt is too long for the model's context.",
      "Keep fewer messages, or shorten the instructions.",
      "LLM_CONTEXT_LIMIT",
      "Open Memory",
    ]);
  });

  it("says what to check when the endpoint didn't answer: its own server, or a hosted provider", () => {
    const own = agentFailure(facts({ code: "LLM_UNREACHABLE" }));
    expect(own).toEqual({
      title: "Weave could not reach the endpoint.",
      detail:
        "Check the address of ollama-local and that its server is running.",
      code: "LLM_UNREACHABLE",
      action: {
        label: "Open connection",
        does: { kind: "connection", connection: "c-1" },
      },
    });
    expect(shown({ code: "LLM_UNREACHABLE", connection: OPENAI })).toEqual([
      "Weave could not reach the endpoint.",
      "Check that development can reach openai-dev.",
      "LLM_UNREACHABLE",
      "Open connection",
    ]);
  });

  it("without permission to manage connections, asks an administrator and offers no button", () => {
    expect(
      shown({ code: "LLM_UNREACHABLE", manageConnections: false }),
    ).toEqual([
      "Weave could not reach the endpoint.",
      "Check the address of ollama-local and that its server is running. Ask an administrator to check it.",
      "LLM_UNREACHABLE",
      undefined,
    ]);
  });
});

describe("codes without an agent banner", () => {
  it("leaves the run's own notice for them", () => {
    for (const code of ["TRANSIENT", "LLM_AUTH", "WV-EXPR-MISSING"])
      expect(agentFailure(facts({ code }))).toBe(null);
  });
});

describe("the AI connection a run's activation bound", () => {
  const view = (bound: unknown) => ({
    id: "9b1c4e2a-3f4a-4b5c-8d6e-7f8a9b0c1d2e",
    activation: {
      request: {
        version_id: "5f0c2d4e-7a1b-4c3d-8e9f-0a1b2c3d4e5f",
        connection_revision_ids: bound,
      },
    },
    state: { status: "failed", steps: {} },
  });

  it("keeps each slot's revision the activation names, and nothing that isn't a revision ID", () => {
    const revision = "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
    expect(
      readRunRecord(view({ ai: revision, records: "latest", other: 7 }))
        ?.connections,
    ).toEqual({ ai: revision });
    // An older platform that leaves the bindings out names none.
    expect(readRunRecord(view(undefined))?.connections).toEqual({});
  });
});
