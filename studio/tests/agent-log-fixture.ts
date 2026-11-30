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
// Agent logs as runs.agent_log answers them: a recorded run of three turns
// (a refused call, a value left out, a rejected and an expired review, the
// forced last turn), and builders for the other states. The contract test
// holds every page here to src/firefly_weave/contracts/agent_log.py.
import type {
  AgentCall,
  AgentLog,
  AgentLogPage,
  AgentTurn,
} from "../src/app/editor/agents/agent-log-api";

export const LOG_RUN = "9b1c4e2a-3f4a-4b5c-8d6e-7f8a9b0c1d2e";
export const CHILD = "51e07c33-1a2b-4c3d-8e4f-5a6b7c8d9e0f";
const T0 = Date.parse("2026-10-07T11:50:00Z");
/** An ISO time `ms` after the run's start. */
export const at = (ms: number) => new Date(T0 + ms).toISOString();

export function call(extra: Partial<AgentCall> = {}): AgentCall {
  return {
    instance_key: "assistant#1.1",
    name: "look_up_record",
    target: { kind: "action", reference: "records.look-up@1.2.0" },
    status: "succeeded",
    started_at: at(1_000),
    ended_at: at(1_180),
    arguments: {
      available: true,
      value: { record_id: "REF-1029" },
      omissions: [],
    },
    output: {
      available: true,
      value: { status: "open", owner: "team-a" },
      omissions: [],
    },
    error: null,
    review: null,
    child_run_id: null,
    ...extra,
  };
}

export function turn(extra: Partial<AgentTurn> = {}): AgentTurn {
  return {
    turn: 1,
    forced: false,
    input_tokens: 512,
    output_tokens: 48,
    started_at: at(0),
    ended_at: at(1_900),
    final: null,
    calls: [],
    dropped_tool_calls: 0,
    error: null,
    ...extra,
  };
}

export function agentLog(extra: Partial<AgentLog> = {}): AgentLog {
  const turns = extra.turns ?? [];
  return {
    node_id: "assistant",
    instance_key: "assistant",
    provider: "ollama",
    model: "qwen3:4b",
    status: "succeeded",
    stop: "final",
    error: null,
    started_at: at(0),
    ended_at: at(9_000),
    memory: { scope: "step", loaded: 0 },
    turns,
    totals: {
      turns: turns.length,
      tool_calls: turns.reduce((sum, item) => sum + item.calls.length, 0),
      input_tokens: turns.reduce(
        (sum, item) => sum + (item.input_tokens ?? 0),
        0,
      ),
      output_tokens: turns.reduce(
        (sum, item) => sum + (item.output_tokens ?? 0),
        0,
      ),
      duration_ms: 9_000,
    },
    ...extra,
  };
}

/** The recorded run of the mockup: three turns, four calls, a forced final answer. */
export const RECORDED: AgentLog = agentLog({
  stop: "forced_final",
  memory: {
    scope: "conversation",
    loaded: 2,
    conversation: {
      key_hash: "a".repeat(64),
      version: 3,
      expired: false,
    },
  },
  turns: [
    turn({
      calls: [
        call({
          instance_key: "assistant#1.1",
          name: "find_record",
          target: null,
          status: "refused",
          started_at: null,
          ended_at: null,
          arguments: {
            available: true,
            value: { id: "REF-1029" },
            omissions: [],
          },
          output: null,
          error: { code: "UNKNOWN_TOOL" },
        }),
        call({
          instance_key: "assistant#1.2",
          output: {
            available: false,
            value: null,
            omissions: [{ path: "", reason: "classified_secret" }],
          },
        }),
      ],
    }),
    turn({
      turn: 2,
      input_tokens: 961,
      output_tokens: 88,
      started_at: at(2_000),
      ended_at: at(4_200),
      calls: [
        call({
          instance_key: "assistant#2.1",
          name: "update_record",
          target: { kind: "action", reference: "records.update@2.0.0" },
          status: "rejected",
          started_at: at(4_300),
          ended_at: at(4_300 + 4 * 60_000),
          arguments: {
            available: true,
            value: { record_id: "REF-1029", status: "closed" },
            omissions: [],
          },
          output: null,
          review: {
            decision: "reject",
            comment: "Ask the sender to confirm first.",
          },
        }),
        call({
          instance_key: "assistant#2.2",
          name: "notify_team",
          target: { kind: "workflow", reference: "notify-team@1.2.0" },
          status: "expired",
          arguments: {
            available: true,
            value: { text: "REF-1029 needs a look" },
            omissions: [],
          },
          output: null,
          review: { decision: "expired", comment: null },
        }),
      ],
    }),
    turn({
      turn: 3,
      forced: true,
      input_tokens: 1_204,
      output_tokens: 45,
      started_at: at(7_000),
      ended_at: at(8_600),
      final: {
        available: true,
        value: "I can't close REF-1029 yet: a lead asked for a confirmation.",
        omissions: [],
      },
    }),
  ],
});

export const page = (
  items: AgentLog[],
  next_cursor: string | null = null,
): AgentLogPage => ({ items, next_cursor });
