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
// runs.agent_log: what one AI agent activation did, turn by turn. Mirrors
// src/firefly_weave/contracts/agent_log.py; wire fields are snake_case and
// every key is present unless it is marked optional here. Studio keeps what
// it reads in memory only.
import { ApiError } from "../../api";
import { describeError } from "../../errors";
import type { OmissionReason, RunViewsApi } from "../../operate/run-contracts";

/** A page holds at most this many activations. */
export const AGENT_LOG_PAGE = 20;
export const agentStatuses = [
  "running",
  "waiting",
  "succeeded",
  "failed",
  "cancelled",
  "timed_out",
] as const;
export type AgentStatus = (typeof agentStatuses)[number];
export const callStatuses = [
  "queued",
  "review",
  "running",
  "succeeded",
  "failed",
  "refused",
  "rejected",
  "expired",
  "not_run",
  "cancelled",
] as const;
export type CallStatus = (typeof callStatuses)[number];

/** A value as the run views show it: whole, or left out with the reasons. */
export interface SafeProjection {
  available: boolean;
  value: unknown;
  omissions: { path: string; reason: OmissionReason }[];
}
export interface AgentToolTarget {
  /** action, workflow or human today; a newer kind shows by its reference only. */
  kind: string;
  reference: string | null;
}
export interface AgentCall {
  instance_key: string;
  /** The model's text, escaped by the platform. */
  name: string;
  /** Null when the name matches none of the step's tools. */
  target: AgentToolTarget | null;
  status: CallStatus;
  started_at: string | null;
  ended_at: string | null;
  arguments: SafeProjection;
  output: SafeProjection | null;
  error: { code: string } | null;
  review: {
    decision: "approve" | "reject" | "expired";
    comment: string | null;
  } | null;
  child_run_id: string | null;
}
export interface AgentTurn {
  turn: number;
  /** The forced final turn: the model could call no tools and had to answer. */
  forced: boolean;
  input_tokens: number | null;
  output_tokens: number | null;
  started_at: string | null;
  ended_at: string | null;
  final: SafeProjection | null;
  calls: AgentCall[];
  /** Calls past the 16 a turn keeps; none of them ran. */
  dropped_tool_calls: number;
  error: { code: string } | null;
}
export interface AgentMemoryUse {
  scope: "step" | "run" | "conversation";
  loaded: number;
  conversation?: {
    key_hash: string;
    version: number;
    expired: boolean;
    /** A test run loads nothing; present only when true. */
    test?: boolean;
  };
}
export interface AgentLog {
  node_id: string;
  instance_key: string;
  provider: string;
  model: string;
  status: AgentStatus;
  stop: "final" | "forced_final" | null;
  error: { code: string } | null;
  started_at: string | null;
  ended_at: string | null;
  memory: AgentMemoryUse;
  turns: AgentTurn[];
  totals: {
    turns: number;
    tool_calls: number;
    input_tokens: number;
    output_tokens: number;
    duration_ms: number | null;
  };
}
export interface AgentLogPage {
  items: AgentLog[];
  next_cursor: string | null;
}

/**
 * One page of a run's agent log: `key` is the agent step's ID, which pages
 * through its activations, or one activation's instance key (`assistant[2]`).
 */
export function readAgentLog(
  api: RunViewsApi,
  runId: string,
  key: string,
  cursor?: string,
): Promise<AgentLogPage> {
  const query = `limit=${AGENT_LOG_PAGE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
  return api.request<AgentLogPage>(
    `${api.environment}/runs/${encodeURIComponent(runId)}/agents/${encodeURIComponent(key)}/log?${query}`,
  );
}

/** Seconds to wait before the `failures`th read again: 5, doubling, at most 60. */
export function retryWait(failures: number): number {
  return Math.min(60, 5 * 2 ** Math.max(0, failures - 1));
}

export type LogFailure =
  | { kind: "refused" }
  | { kind: "failed"; message: string };
/** A refusal means no permission to read runs; anything else may be tried again. */
export function logFailure(error: unknown): LogFailure {
  if (error instanceof ApiError && error.status === 403)
    return { kind: "refused" };
  return { kind: "failed", message: describeError(error).message };
}
