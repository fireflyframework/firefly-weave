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
// The execution service: one execution at a time, an answer applied only to
// the draft and revision it was asked for, and results kept only on this
// computer under the account's prefix.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/app/api";
import type { StoreBackend } from "../src/app/editor/state/browser-store";
import {
  ExecutionService,
  type ExecutionHost,
} from "../src/app/editor/state/execution-service";
import type { StepFingerprints } from "../src/app/editor/state/fingerprints";
import { sampleFromSchema } from "../src/app/editor/ndv/panes/sample";
import type { StudioTestData } from "../src/app/editor/state/test-data";
import { finalRun } from "../src/app/editor/canvas/trace-playback";
import type { Json } from "../src/app/editor/ndv/registry";
import type { Workflow } from "../src/app/model";
import { RESPONSE, print } from "./execution-fixtures";

const WORKFLOW = {
  apiVersion: "weave/v1alpha1",
  kind: "Workflow",
  metadata: { name: "orders", version: "1.0.0" },
  spec: {
    steps: [
      { id: "check", kind: "action", uses: "crm.check@1.0.0", with: {} },
      { id: "send", kind: "action", uses: "mail.send@1.0.0", with: {} },
    ],
  },
} as unknown as Workflow;
const EMPTY: StudioTestData = {
  schemaVersion: 1,
  kind: "weave.studio/testData",
  updatedAt: "2026-10-26T10:00:00Z",
};
const INPUT_SCHEMA = {
  type: "object",
  properties: { id: { type: "string" }, amount: { type: "number" } },
};

interface Pending {
  path: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
  answer: (value: unknown) => void;
  refuse: (error: unknown) => void;
}

function fixture(
  workflow: Workflow = WORKFLOW,
  inputSchema: Json = INPUT_SCHEMA,
) {
  const values = new Map<string, string>();
  const backend: StoreBackend = {
    keys: async (prefix) =>
      [...values.keys()].filter((key) => key.startsWith(prefix)),
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => (values.set(key, value), true),
    remove: async (key) => values.delete(key),
  };
  const sent: Pending[] = [];
  const state = {
    draft: { id: "d-1", revision: 1 },
    prefix: "p:s:t:pr:" as string | null,
    prints: new Map<string, StepFingerprints>([
      ["check", print(1)],
      ["send", print(2)],
    ]),
    testData: EMPTY,
    callees: undefined as
      | ReturnType<NonNullable<ExecutionHost["callees"]>>
      | undefined,
  };
  const host: ExecutionHost = {
    api: {
      request: <T>(
        path: string,
        method = "GET",
        body?: unknown,
        headers: Record<string, string> = {},
      ) =>
        new Promise<T>((answer, refuse) =>
          sent.push({
            path,
            method,
            body,
            headers,
            answer: answer as (value: unknown) => void,
            refuse,
          }),
        ),
    },
    backend,
    now: () => new Date("2026-10-26T12:04:00Z"),
    draft: () => ({
      id: state.draft.id,
      revision: state.draft.revision,
      source: "{}",
      format: "json",
      workflow,
    }),
    place: () => (state.prefix === null ? null : { prefix: state.prefix }),
    connected: () => false,
    definitions: () => [],
    testData: () => state.testData,
    prints: () => state.prints,
    inputSchema: () => inputSchema,
    callees: () => state.callees ?? { sources: {}, references: [] },
  };
  return { service: new ExecutionService(host), sent, values, state };
}

/** Lets the service reach its next await. */
const settle = () => new Promise((done) => setTimeout(done, 0));

afterEach(() => vi.useRealTimers());

describe("the execution service", () => {
  it("applies an answer only to the draft and revision it was asked for", async () => {
    const { service, sent, values, state } = fixture();
    await service.open("d-1");
    const first = service.execute({ mode: "workflow" });
    await settle();
    sent[0].answer(RESPONSE);
    expect((await first).kind).toBe("done");
    const before = service.results();
    // Another draft opens while the host is still answering.
    const second = service.execute({ mode: "workflow" });
    await settle();
    state.draft = { id: "d-2", revision: 1 };
    await service.open("d-2");
    sent[1].answer({ ...RESPONSE, trace: [] });
    expect((await second).kind).toBe("stale");
    expect(service.results()).toBeNull();
    expect(values.has("p:s:t:pr:weave.lastExecution.d-2")).toBe(false);
    // The same draft, edited meanwhile.
    state.draft = { id: "d-1", revision: 1 };
    await service.open("d-1");
    expect(service.results()).toEqual(before);
    const third = service.execute({ mode: "workflow" });
    await settle();
    state.draft = { id: "d-1", revision: 2 };
    sent[2].answer({ ...RESPONSE, trace: [] });
    expect((await third).kind).toBe("stale");
    expect(service.results()).toEqual(before);
  });

  describe("a workflow whose input is the platform event", () => {
    const event = { $ref: "weave.platform-event-v1" };
    const reacting = {
      ...WORKFLOW,
      spec: {
        ...WORKFLOW.spec,
        inputSchema: event,
        eventTrigger: {
          events: ["transaction.completed", "transaction.compensated"],
          from: ["sync-records"],
        },
      },
    } as Workflow;

    it("starts from a sample of the first event it reacts to, in the order people choose", async () => {
      const { service, sent } = fixture(reacting, event);
      await service.open("d-1");
      void service.execute({ mode: "workflow" });
      await settle();
      const input = (sent[0]!.body as { input: Record<string, unknown> }).input;
      expect(input).toMatchObject({
        type: "transaction.compensated",
        transaction: { workflow: { name: "sync-records" } },
      });
      expect(service.workflowInput()).toEqual(input);
    });

    it("starts from the same sample each time, until the trigger reacts to something else", () => {
      const sample = fixture(reacting, event).service.workflowInput() as {
        event_id: string;
        transaction: { run_id: string };
      };
      // After a reload, another day, too: a kept result keeps matching what it read.
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-01") });
      expect(fixture(reacting, event).service.workflowInput()).toEqual(sample);
      vi.useRealTimers();
      for (const id of [sample.event_id, sample.transaction.run_id])
        expect(id).toMatch(/^00000000-0000-4000-8000-[0-9a-f]{12}$/);
      expect(sample.event_id).not.toBe(sample.transaction.run_id);
      const other = (eventTrigger: unknown) =>
        fixture(
          {
            ...reacting,
            spec: { ...reacting.spec, eventTrigger },
          } as Workflow,
          event,
        ).service.workflowInput();
      expect(other({ events: ["transaction.completed"] })).not.toEqual(sample);
      expect(
        other({
          events: ["transaction.compensated"],
          from: ["move-files-nightly"],
        }),
      ).toMatchObject({
        transaction: { workflow: { name: "move-files-nightly" } },
      });
    });

    it("starts from the test event when there is one", async () => {
      const { service, sent, state } = fixture(reacting, event);
      const pasted = { type: "transaction.completed" };
      state.testData = {
        ...EMPTY,
        input: { value: pasted, source: "manual" },
      };
      await service.open("d-1");
      void service.execute({ mode: "workflow" });
      await settle();
      expect((sent[0]!.body as { input: unknown }).input).toEqual(pasted);
    });

    it("samples an event that needs attention while none is chosen", () => {
      const { service } = fixture(
        {
          ...reacting,
          spec: { ...reacting.spec, eventTrigger: { events: [] } },
        },
        event,
      );
      expect(service.workflowInput()).toMatchObject({
        type: "transaction.in_doubt",
      });
    });
  });

  describe("an input Studio can't sample", () => {
    // Every run needs a code no sample can be made up for.
    const coded = {
      type: "object",
      properties: { code: { type: "string", pattern: "^[A-Z]{3}$" } },
    };
    const withInput: StudioTestData = {
      ...EMPTY,
      input: { value: { code: "ABC" }, source: "manual" },
    };

    it("isn't sampled for Execute when there is a test input", async () => {
      const { service, sent, state } = fixture(WORKFLOW, coded);
      state.testData = withInput;
      await service.open("d-1");
      void service.execute({ mode: "workflow" });
      await settle();
      expect((sent[0]?.body as { input?: unknown })?.input).toEqual({
        code: "ABC",
      });
    });

    it("isn't sampled for the run log when there is a test input", async () => {
      const { service, sent, state } = fixture(WORKFLOW, coded);
      state.testData = withInput;
      await service.open("d-1");
      void service.sessions.create();
      await settle();
      expect((sent[0]?.body as { input?: unknown })?.input).toEqual({
        code: "ABC",
      });
    });
  });

  it("drops an answer for steps renamed or deleted meanwhile", async () => {
    const { service, sent, state } = fixture();
    await service.open("d-1");
    const running = service.execute({ mode: "workflow" });
    await settle();
    state.prints = new Map([
      ["check-customer", print(1)],
      ["send", print(2)],
    ]);
    sent[0].answer(RESPONSE);
    expect((await running).kind).toBe("stale");
    expect(service.results()).toBeNull();
  });

  it("runs one execution at a time", async () => {
    const { service, sent } = fixture();
    await service.open("d-1");
    const first = service.execute({ mode: "workflow" });
    await settle();
    expect(service.running()).toEqual({ mode: "workflow" });
    expect(await service.execute({ mode: "step", stepId: "send" })).toEqual({
      kind: "busy",
    });
    expect(sent).toHaveLength(1);
    sent[0].answer(RESPONSE);
    await first;
    expect(service.running()).toBeNull();
  });

  it("keeps results only under a known account, and in memory otherwise", async () => {
    const { service, sent, values, state } = fixture();
    await service.open("d-1");
    const kept = service.execute({ mode: "workflow" });
    await settle();
    sent[0].answer(RESPONSE);
    await kept;
    const text = values.get("p:s:t:pr:weave.lastExecution.d-1");
    expect(JSON.parse(text!).steps.check.output).toEqual({ ok: true });
    values.clear();
    state.prefix = null;
    await service.open("d-1");
    const memory = service.execute({ mode: "workflow" });
    await settle();
    sent[1].answer(RESPONSE);
    await memory;
    expect([...values.keys()]).toEqual([]);
    expect(service.results()?.steps["check"]?.output).toEqual({ ok: true });
  });

  it("reads the kept results back when the draft opens again", async () => {
    const { service, sent } = fixture();
    await service.open("d-1");
    const kept = service.execute({ mode: "workflow" });
    await settle();
    sent[0].answer(RESPONSE);
    await kept;
    const results = service.results();
    service.forget();
    expect(service.results()).toBeNull();
    await service.open("d-1");
    expect(service.results()).toEqual(results);
  });

  it("drops results larger than 1 MiB instead of keeping half", async () => {
    const { service, sent, values } = fixture();
    await service.open("d-1");
    const big = service.execute({ mode: "workflow" });
    await settle();
    const output = "x".repeat(2 * 1024 * 1024);
    sent[0].answer({ ...RESPONSE, trace: [{ ...RESPONSE.trace[0], output }] });
    await big;
    expect(values.has("p:s:t:pr:weave.lastExecution.d-1")).toBe(false);
    expect(service.results()?.steps["check"]?.output).toBe(output);
  });

  it("turns host refusals into plain outcomes and never repeats a value", async () => {
    vi.useFakeTimers();
    const { service, sent, state } = fixture();
    state.testData = {
      ...EMPTY,
      input: { value: { id: "s3cr3t" }, source: "manual" },
    };
    await service.open("d-1");
    const refuse = async (error: ApiError, retried = false) => {
      const outcome = service.execute({ mode: "workflow" });
      await vi.advanceTimersByTimeAsync(0);
      sent.at(-1)!.refuse(error);
      if (retried) {
        await vi.advanceTimersByTimeAsync(500);
        sent.at(-1)!.refuse(error);
      }
      return outcome;
    };
    const secret = await refuse(
      new ApiError(422, {
        status: 422,
        code: "WV-SCHEMA-SECRET_VALUE",
        message: "Test data can't hold values marked secret; leave them out",
        result: { paths: ["/input"] },
      }),
    );
    expect(secret).toMatchObject({
      kind: "refused",
      code: "WV-SCHEMA-SECRET_VALUE",
      paths: ["/input"],
    });
    expect(JSON.stringify(secret)).not.toContain("s3cr3t");
    expect(
      await refuse(
        new ApiError(409, { status: 409, code: "WV-STUDIO-CATALOG-CONFLICT" }),
      ),
    ).toEqual({ kind: "conflict" });
    expect(
      await refuse(
        new ApiError(502, { status: 502, code: "WV-STUDIO-CATALOG" }),
      ),
    ).toEqual({ kind: "catalog" });
    const before = sent.length;
    expect(
      await refuse(
        new ApiError(503, { status: 503, code: "WV-STUDIO-BUSY" }),
        true,
      ),
    ).toEqual({ kind: "busy" });
    expect(sent.length - before).toBe(2);
    expect(service.running()).toBeNull();
  });

  it("sends the workflows it calls, and refuses a test that would run more than the host takes", async () => {
    const { service, sent, state } = fixture();
    await service.open("d-1");
    state.callees = {
      sources: { "lookup@0.1.0": { source: "kind: Workflow", format: "yaml" } },
      references: ["lookup@0.1.0"],
    };
    const running = service.execute({ mode: "workflow" });
    await settle();
    expect((sent[0].body as { workflows: unknown }).workflows).toEqual({
      "lookup@0.1.0": { source: "kind: Workflow", format: "yaml", mocks: {} },
    });
    sent[0].answer(RESPONSE);
    await running;
    state.callees = {
      sources: {},
      references: Array.from({ length: 51 }, (_, n) => `w${n}@1.0.0`),
    };
    expect(await service.execute({ mode: "workflow" })).toEqual({
      kind: "failed",
      message:
        "This test would run 51 called workflows. Studio can run at most 50 in one test.",
    });
    expect(sent).toHaveLength(1);
  });

  it("words the host's block on a call as the call's", async () => {
    const { service, sent } = fixture({
      ...WORKFLOW,
      spec: {
        steps: [
          {
            id: "notify",
            kind: "callWorkflow",
            uses: "notify-customer@1.0.0",
            mode: "wait",
            with: { literal: {} },
          },
        ],
      },
    } as unknown as Workflow);
    await service.open("d-1");
    const running = service.execute({ mode: "workflow" });
    await settle();
    sent[0].answer({
      ...RESPONSE,
      status: "blocked",
      blocked: {
        reason: "missing_mock",
        nodeId: "notify",
        instanceKey: "",
        message: "Step notify needs test data.",
      },
    });
    const outcome = await running;
    expect(outcome.kind === "done" && outcome.response.blocked).toEqual({
      reason: "callee",
      nodeId: "notify",
      instanceKey: "",
      message: "Call notify-customer needs test data or the workflow itself.",
    });
  });

  it("never reads a called workflow's step as this workflow's step with the same ID", async () => {
    // order-intake and the notify-customer it calls both have a step "send":
    // the called one failed, order-intake continued and ran its own.
    const { service, sent } = fixture({
      ...WORKFLOW,
      spec: {
        steps: [
          {
            id: "notify",
            kind: "callWorkflow",
            uses: "notify-customer@1.0.0",
            mode: "wait",
            onFailure: "continue",
            with: { literal: {} },
          },
          { id: "send", kind: "action", uses: "mail.send@1.0.0", with: {} },
        ],
      },
    } as unknown as Workflow);
    await service.open("d-1");
    const running = service.execute({ mode: "workflow" });
    await settle();
    const step = (nodeId: string, status: string, output: unknown) => ({
      index: 0,
      nodeId,
      instanceKey: "",
      kind: "action",
      status,
      output,
    });
    sent[0].answer({
      ...RESPONSE,
      trace: [
        step("notify", "completed", { status: "failed" }),
        { ...step("send", "failed", undefined), frame: "notify" },
        step("send", "completed", { by: "order-intake" }),
      ],
      frames: [
        {
          key: "notify",
          workflow: "notify-customer@1.0.0",
          callNode: "notify",
          status: "failed",
        },
      ],
    });
    const outcome = await running;
    const response = outcome.kind === "done" ? outcome.response : null;
    // What every reader gets: the step the Runs tab stops at, the canvas, the last results.
    expect(response?.trace.some((item) => item.status === "failed")).toBe(
      false,
    );
    expect(finalRun(service.last()!).current).toEqual([]);
    expect(finalRun(service.last()!).done).toEqual(["notify", "send"]);
    expect(service.results()?.steps["send"]).toMatchObject({
      status: "completed",
      output: { by: "order-intake" },
    });
    // The run log alone gets what ran inside notify-customer.
    expect(
      service.called()?.trace.map((item) => [item.nodeId, item.status]),
    ).toEqual([["send", "failed"]]);
    expect(service.called()?.frames.map((frame) => frame.status)).toEqual([
      "failed",
    ]);
    // Opening another draft forgets them with the answer.
    await service.open("d-2");
    expect(service.called()).toBeNull();
  });

  it("says what ran inside called workflows was made from a run's data when the test data came from a run", async () => {
    const { service, sent, state } = fixture({
      ...WORKFLOW,
      spec: {
        steps: [
          {
            id: "notify",
            kind: "callWorkflow",
            uses: "notify-customer@1.0.0",
            mode: "wait",
            with: { literal: {} },
          },
        ],
      },
    } as unknown as Workflow);
    state.prints = new Map([["notify", print(1)]]);
    state.testData = {
      ...EMPTY,
      input: {
        value: { id: "c-1" },
        source: "run",
        runId: "9d8c7b6a-1111-4222-8333-444455556666",
        runEnvironmentId: "3f2a9c1e-1111-4222-8333-444455556666",
      },
    };
    await service.open("d-1");
    const answer = {
      ...RESPONSE,
      trace: [
        {
          index: 0,
          nodeId: "notify",
          instanceKey: "",
          kind: "callWorkflow",
          status: "completed",
          output: {},
        },
        {
          index: 0,
          nodeId: "send",
          instanceKey: "",
          kind: "action",
          status: "completed",
          output: { to: "c-1" },
          frame: "notify",
        },
      ],
      frames: [
        {
          key: "notify",
          workflow: "notify-customer@1.0.0",
          callNode: "notify",
          status: "completed",
        },
      ],
    };
    const fromRun = service.execute({ mode: "workflow" });
    await settle();
    sent[0].answer(answer);
    await fromRun;
    expect(service.called()?.fromRun).toBe(true);
    // Test data typed by hand, and no earlier result fed in: nothing from a run.
    state.testData = {
      ...EMPTY,
      input: { value: { id: "c-2" }, source: "manual" },
    };
    const typed = service.execute({ mode: "workflow" }, { fresh: true });
    await settle();
    sent[1].answer(answer);
    await typed;
    expect(service.called()?.trace).toHaveLength(1);
    expect(service.called()).not.toHaveProperty("fromRun");
  });

  it("sends a sample of the input fields when there is no test input", async () => {
    const { service, sent } = fixture();
    await service.open("d-1");
    const running = service.execute({ mode: "workflow" });
    await settle();
    expect(sent[0].path).toBe("/studio/local/debug/execute");
    expect((sent[0].body as { input: unknown }).input).toEqual(
      sampleFromSchema(INPUT_SCHEMA),
    );
    expect((sent[0].body as { catalog: string }).catalog).toBe("none");
    sent[0].answer(RESPONSE);
    await running;
    expect(service.sampledInput()).toBe(true);
    // The sample it ran with, for the Input pane of the steps that read it.
    expect(service.sampleUsed()).toEqual(sampleFromSchema(INPUT_SCHEMA));
    service.forget();
    expect(service.sampleUsed()).toBeNull();
  });

  it("Stop drops the running answer", async () => {
    const { service, sent } = fixture();
    await service.open("d-1");
    const running = service.execute({ mode: "workflow" });
    await settle();
    service.stop();
    expect(service.running()).toBeNull();
    sent[0].answer(RESPONSE);
    expect((await running).kind).toBe("stale");
    expect(service.results()).toBeNull();
  });

  it("steps through a session with the revision it was given", async () => {
    const { service, sent } = fixture();
    const created = service.sessions.create();
    await settle();
    expect(sent[0].path).toBe("/studio/local/debug/sessions");
    sent[0].answer({ id: "s-1", revision: 1, view: { status: "running" } });
    expect((await created)?.revision).toBe(1);
    const moved = service.sessions.command({ kind: "next" });
    await settle();
    expect(sent[1].path).toBe("/studio/local/debug/sessions/s-1/commands");
    expect(sent[1].headers["If-Match"]).toBe('"1"');
    sent[1].answer({ id: "s-1", revision: 2, view: { status: "paused" } });
    expect((await moved)?.revision).toBe(2);
    const closed = service.sessions.close();
    await settle();
    expect([sent[2].path, sent[2].method]).toEqual([
      "/studio/local/debug/sessions/s-1",
      "DELETE",
    ]);
    sent[2].answer(undefined);
    await closed;
    expect(service.sessions.current()).toBeNull();
  });
  it("closes the host's session when the draft changes or Studio forgets", async () => {
    for (const leave of [
      (service: ExecutionService) => service.forget(),
      (service: ExecutionService) => void service.open("d-2"),
    ]) {
      const { service, sent } = fixture();
      const created = service.sessions.create();
      await settle();
      sent[0].answer({ id: "s-1", revision: 1, view: { status: "paused" } });
      await created;
      leave(service);
      await settle();
      const deletes = sent.filter((call) => call.method === "DELETE");
      expect(deletes.map((call) => call.path)).toEqual([
        "/studio/local/debug/sessions/s-1",
      ]);
      expect(service.sessions.current()).toBeNull();
    }
  });
  it("closes every session the host keeps when asked", async () => {
    const { service, sent } = fixture();
    const closed = service.sessions.closeAll();
    await settle();
    expect([sent[0].path, sent[0].method]).toEqual([
      "/studio/local/debug/sessions",
      "DELETE",
    ]);
    sent[0].answer(undefined);
    await closed;
  });
  it("closes a session the host created after the draft changed", async () => {
    const { service, sent } = fixture();
    const created = service.sessions.create();
    await settle();
    service.forget();
    sent[0].answer({ id: "s-late", revision: 1, view: { status: "paused" } });
    expect(await created).toBeNull();
    await settle();
    expect(
      sent.filter((call) => call.method === "DELETE").map((call) => call.path),
    ).toEqual(["/studio/local/debug/sessions/s-late"]);
  });
  it("never uses another draft's results, even before that draft's own open", async () => {
    const { service, sent, state, values } = fixture();
    await service.open("d-1");
    const first = service.execute({ mode: "workflow" });
    await settle();
    sent[0].answer(RESPONSE);
    await first;
    // Draft B shows before its results are read (its test data is still on the way).
    state.draft = { id: "d-2", revision: 1 };
    const second = service.execute({ mode: "workflow" });
    await settle();
    expect((sent[1].body as { mocks: object }).mocks).toEqual({});
    sent[1].answer({ ...RESPONSE, trace: [] });
    expect((await second).kind).toBe("done");
    expect(service.results()?.steps).toEqual({});
    expect(
      JSON.parse(values.get("p:s:t:pr:weave.lastExecution.d-2")!).steps,
    ).toEqual({});
  });

  it("with only test data, the last results feed no step and aren't kept on", async () => {
    const { service, sent } = fixture();
    await service.open("d-1");
    const first = service.execute({ mode: "workflow" });
    await settle();
    sent[0].answer(RESPONSE);
    await first;
    expect(Object.keys(service.results()?.steps ?? {}).length).toBeGreaterThan(
      0,
    );
    // A run's data reproduced as it was: no step takes an earlier result.
    const fresh = service.execute({ mode: "workflow" }, { fresh: true });
    await settle();
    expect((sent[1].body as { mocks: object }).mocks).toEqual({});
    sent[1].answer({ ...RESPONSE, trace: [] });
    expect((await fresh).kind).toBe("done");
    expect(service.results()?.steps).toEqual({});
  });

  it("says the host took too long instead of retrying it as busy", async () => {
    const { service, sent } = fixture();
    await service.open("d-1");
    const slow = service.execute({ mode: "workflow" });
    await settle();
    sent[0].refuse(
      new ApiError(503, {
        status: 503,
        code: "WV-STUDIO-TIMEOUT",
        message: "Executing took longer than 30 seconds; execute fewer steps",
      }),
    );
    expect(await slow).toEqual({
      kind: "failed",
      message: "Executing took longer than 30 seconds; execute fewer steps",
    });
    expect(sent).toHaveLength(1);
  });

  it("after Stop, a busy host is finishing the stopped execution", async () => {
    vi.useFakeTimers();
    const { service, sent } = fixture();
    await service.open("d-1");
    void service.execute({ mode: "workflow" });
    await vi.advanceTimersByTimeAsync(0);
    service.stop();
    const again = service.execute({ mode: "workflow" });
    await vi.advanceTimersByTimeAsync(0);
    const busy = new ApiError(503, { status: 503, code: "WV-STUDIO-BUSY" });
    sent[1].refuse(busy);
    await vi.advanceTimersByTimeAsync(500);
    sent[2].refuse(busy);
    expect(await again).toEqual({ kind: "busy", stopping: true });
  });
});
