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
// runs.agent_log as Studio reads it: the address, the page size, the
// contract's words, how a failed read waits before it may be tried again,
// and what a refusal or a failure means.
import { execFileSync } from "node:child_process";
import { delimiter, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ApiError } from "../src/app/api";
import {
  AGENT_LOG_PAGE,
  agentStatuses,
  callStatuses,
  logFailure,
  readAgentLog,
  retryWait,
} from "../src/app/editor/agents/agent-log-api";
import {
  LOG_RUN,
  RECORDED,
  agentLog,
  call,
  page,
  turn,
} from "./agent-log-fixture";
import { pythonAvailable as pythonFound } from "./python-path";

const root = resolve(import.meta.dirname, "../..");
const python = resolve(root, ".venv/bin/python");
const pythonAvailable = pythonFound({ path: python });
const script = `
import json, sys
from typing import get_args
from firefly_weave.contracts import agent_log as a
from firefly_weave.operations.redaction import Omission
for item in json.load(sys.stdin):
    a.AgentLogPage.model_validate_json(json.dumps(item))
print(json.dumps({
    "agent": get_args(a.AgentStatus.__value__),
    "call": get_args(a.CallStatus.__value__),
    "page": a.MAX_AGENT_LOG_PAGE,
    "omissions": get_args(Omission.model_fields["reason"].annotation),
}))
`;
function validate(pages: unknown[]): Record<string, unknown> {
  return JSON.parse(
    execFileSync(python, ["-c", script], {
      cwd: root,
      encoding: "utf8",
      timeout: 180_000,
      input: JSON.stringify(pages),
      env: {
        ...process.env,
        PYTHONPATH: [resolve(root, "src"), process.env["PYTHONPATH"]]
          .filter(Boolean)
          .join(delimiter),
      },
    }),
  ) as Record<string, unknown>;
}

/** A run views API that answers `answer` and records each path asked. */
function api(answer: () => unknown) {
  const asked: string[] = [];
  return {
    asked,
    environment: "environments/e-1",
    request<T>(path: string): Promise<T> {
      asked.push(path);
      return Promise.resolve(answer() as T);
    },
  };
}

describe("reading an agent log", () => {
  it("asks for one run's agent by its key, twenty activations a page, from a cursor", async () => {
    const platform = api(() => page([RECORDED], "next-1"));
    const first = await readAgentLog(platform, LOG_RUN, "assistant");
    expect(first.next_cursor).toBe("next-1");
    await readAgentLog(platform, LOG_RUN, "assistant[2]", "next-1");
    expect(platform.asked).toEqual([
      `environments/e-1/runs/${LOG_RUN}/agents/assistant/log?limit=20`,
      `environments/e-1/runs/${LOG_RUN}/agents/assistant%5B2%5D/log?limit=20&cursor=next-1`,
    ]);
  });

  it("marks an activation that doesn't fit the contract and keeps the others", async () => {
    const broken = structuredClone(RECORDED) as unknown as Record<
      string,
      unknown
    >;
    // A left-out value without its reasons, and a turn whose calls aren't a list.
    (broken["turns"] as Record<string, unknown>[])[0]["calls"] = "none";
    const left = agentLog({
      instance_key: "assistant[1]",
      turns: [
        turn({
          calls: [
            call({
              output: { available: false, value: null } as never,
            }),
          ],
        }),
      ],
    });
    const platform = api(() => page([RECORDED, broken as never, left]));
    const read = await readAgentLog(platform, LOG_RUN, "assistant");
    expect(read.items.map((item) => "unfit" in item)).toEqual([
      false,
      true,
      true,
    ]);
    expect(read.items[0]).toEqual(RECORDED);
    expect(read.items[2].instance_key).toBe("assistant[1]");
  });

  it("refuses an answer that isn't a page", async () => {
    await expect(
      readAgentLog(
        api(() => ({ items: "none" })),
        LOG_RUN,
        "assistant",
      ),
    ).rejects.toThrow("The platform's answer doesn't fit the agent log.");
  });

  it("waits 5 s after a failed read, doubling each time, never more than 60 s", () => {
    expect([1, 2, 3, 4, 5, 6, 9].map(retryWait)).toEqual([
      5, 10, 20, 40, 60, 60, 60,
    ]);
  });

  it("reads a refusal as no permission and anything else as a failure with its words", () => {
    expect(logFailure(new ApiError(403, { code: "WV-FORBIDDEN" }))).toEqual({
      kind: "refused",
    });
    const failed = logFailure(new ApiError(503, { code: "WV-UNAVAILABLE" }));
    expect(failed.kind).toBe("failed");
    expect(failed.kind === "failed" && failed.message.length).toBeGreaterThan(
      0,
    );
    expect(logFailure(new TypeError("Failed to fetch")).kind).toBe("failed");
  });
});

describe.skipIf(!pythonAvailable)(
  "the agent log against the Python contract",
  () => {
    it("accepts every fixture page and shares the statuses and the page size", () => {
      const running = agentLog({
        status: "running",
        stop: null,
        ended_at: null,
        turns: [
          turn({
            ended_at: null,
            calls: [
              call({ status: "review", ended_at: null, output: null }),
              call({
                instance_key: "assistant#1.2",
                status: "queued",
                output: null,
              }),
            ],
          }),
        ],
      });
      const words = validate([
        page([RECORDED], "c1"),
        page([running]),
        page([]),
      ]);
      expect(words["agent"]).toEqual([...agentStatuses]);
      expect(words["call"]).toEqual([...callStatuses]);
      expect(words["page"]).toBe(AGENT_LOG_PAGE);
    });
  },
);
