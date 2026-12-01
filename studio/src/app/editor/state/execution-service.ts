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
// Runs Execute step, Execute previous steps and Execute workflow on the
// Studio host, one at a time, and keeps the last results. Loaded with the
// designer (the shell never imports it by value).
//
// Every answer is fenced: what an execution reads (the draft, its revision,
// the account's place, the steps' fingerprints, the test data) is taken
// before its first await, and the answer lands only when the same draft, at
// the same revision, with the same steps, is still open. Results live in
// memory, and on this computer only under the account's prefix, at most
// 1 MiB.
import { signal } from "@angular/core";
import type { StudioApi } from "../../api";
import { ApiError } from "../../api";
import type { DebugCommandBody } from "../../designer/simulation/simulation-plan";
import type { Workflow } from "../../model";
import { sampleFromSchema } from "../ndv/panes/sample";
import { eventSampleInput } from "../triggers/event-trigger";
import type { Json } from "../ndv/registry";
import type { StoreBackend } from "./browser-store";
import {
  executeBody,
  executeRequest,
  splitCalls,
  tooManyCallees,
  type CalledRuns,
  type CalledWorkflows,
} from "./execute-request";
import type {
  ExecuteRequest,
  ExecuteResponse,
  ExecuteTarget,
  SimulationRequest,
  StepTestView,
} from "./execution";
import type { StepFingerprints } from "./fingerprints";
import {
  keptText,
  lastResultsKey,
  pruneResults,
  readResults,
  withExecution,
  type LastResult,
  type LastResults,
  type RealResult,
} from "./last-results";
import type { Fingerprint, StudioTestData } from "./test-data";

type JsonObject = { [key: string]: Json };

export interface ExecutionDraft {
  id: string;
  source: string;
  format: "yaml" | "json";
  /** Bumped by every change to the workflow. */
  revision: number;
  workflow: Workflow;
}

export interface ExecutionHost {
  api: Pick<StudioApi, "request">;
  /** Where results are kept; null keeps them in memory only. */
  backend: StoreBackend | null;
  now(): Date;
  draft(): ExecutionDraft | null;
  /** The account's storage prefix, or null when no account can own results. */
  place(): { prefix: string } | null;
  connected(): boolean;
  /** Documents of the actions the workflow owns and local definitions it uses. */
  definitions(): JsonObject[] | Promise<JsonObject[]>;
  testData(): StudioTestData;
  prints(): ReadonlyMap<string, StepFingerprints> | null;
  /** The workflow's input fields, sampled when test data has no input. */
  inputSchema(): Json;
  /** The workflows it reaches, the drafts on this computer among them with their source. */
  callees?(): CalledWorkflows;
}

export type ExecuteOutcome =
  | { kind: "done"; response: ExecuteResponse }
  /** The host's one slot is taken; `stopping`: by the execution Stop left running there. */
  | { kind: "busy"; stopping?: boolean }
  | { kind: "stale" }
  | { kind: "refused"; code: string; message: string; paths: string[] }
  | { kind: "conflict" }
  | { kind: "catalog" }
  | { kind: "failed"; message: string };

/** A step-through session of the host, as the run log reads it. */
export interface HostSession {
  id: string;
  revision: number;
  view: Record<string, unknown>;
}

const EXECUTE = "/studio/local/debug/execute";
const SESSIONS = "/studio/local/debug/sessions";
/** The host's slot is busy for a moment after an execution Studio itself sent. */
const BUSY_RETRY_MS = 500;
/** An execution may take the host's full 30 s, plus the way there and back. */
const EXECUTE_TIMEOUT_MS = 35_000;

const sameSteps = (
  before: ReadonlyMap<string, unknown> | null,
  after: ReadonlyMap<string, unknown> | null,
): boolean =>
  !before ||
  !after ||
  (before.size === after.size &&
    [...before.keys()].every((id) => after.has(id)));

export interface ExecuteOptions {
  /** "none": execute without the project's catalog. */
  catalog?: "none";
  /** Only test data feeds the steps: the last results stay out, and are replaced. */
  fresh?: boolean;
}
export class ExecutionService {
  /** The execution running now, or null. */
  readonly running = signal<ExecuteTarget | null>(null);
  /** The open draft's last results. */
  readonly results = signal<LastResults | null>(null);
  /** The last answer, for the run log and a decision's paths: this workflow's steps only. */
  readonly last = signal<ExecuteResponse | null>(null);
  /**
   * What the last answer ran inside the workflows it called, for the run log
   * alone; `fromRun` when that execution carried a run's data, so every
   * output in it was made from that data.
   */
  readonly called = signal<(CalledRuns & { fromRun?: true }) | null>(null);
  /** The last execution ran with a sample of the input fields (no test input). */
  readonly sampledInput = signal(false);
  /** That sample of the input fields, shown as the workflow input it ran with. */
  readonly sampleUsed = signal<Json | null>(null);
  /** Bumped by open and forget: an answer asked for before never lands. */
  private generation = 0;
  /** Bumped by every execution and by Stop: only the newest answer lands. */
  private ticket = 0;
  private session: HostSession | null = null;
  /** The draft `results` belong to: another draft's are never sent or merged. */
  private resultsDraft: string | null = null;
  /** Stop leaves the host's slot busy until that execution ends there. */
  private stopped = false;

  constructor(private readonly host: ExecutionHost) {}

  /** Opens a draft's kept results (this computer, this account), or none. */
  async open(draftId: string): Promise<void> {
    const generation = ++this.generation;
    this.dropSession();
    this.running.set(null);
    this.results.set(null);
    this.last.set(null);
    this.called.set(null);
    this.sampleUsed.set(null);
    this.resultsDraft = draftId;
    const place = this.host.place();
    const backend = this.host.backend;
    if (!place || !backend) return;
    const text = await backend
      .get(lastResultsKey(place.prefix, draftId))
      .catch(() => null);
    if (generation === this.generation && this.resultsDraft === draftId)
      this.results.set(readResults(text));
  }

  /**
   * A step's real run in an environment (Execute in local) as its last
   * result, in memory only: `keep` never writes it to this computer, and the
   * next execution that reaches the step replaces it.
   */
  recordTestCall(
    stepId: string,
    view: StepTestView,
    environment: { id: string; name: string },
    execution: Fingerprint,
    timeoutSeconds?: number,
  ): void {
    const previous = this.results();
    const succeeded = view.status === "succeeded";
    const real: RealResult = {
      runId: view.run_id,
      environmentId: environment.id,
      environmentName: environment.name,
      status: view.status,
    };
    if (view.omitted) real.omitted = view.omitted;
    if (view.error) real.error = view.error;
    if (timeoutSeconds) real.timeoutSeconds = timeoutSeconds;
    if (typeof view.duration_ms === "number" && view.duration_ms >= 0)
      real.durationMs = view.duration_ms;
    const result: LastResult = {
      status: succeeded ? "completed" : "failed",
      execution,
      real,
    };
    if (succeeded && !view.omitted) result.output = view.output;
    this.results.set({
      schemaVersion: 1,
      at: this.host.now().toISOString(),
      status: previous?.status ?? "completed",
      steps: { ...(previous?.steps ?? {}), [stepId]: result },
    });
  }
  /** Sign-out, an account switch or a closed workflow: nothing stays in memory. */
  forget(): void {
    this.generation++;
    this.ticket++;
    this.running.set(null);
    this.results.set(null);
    this.last.set(null);
    this.called.set(null);
    this.sampleUsed.set(null);
    this.dropSession();
  }

  /** Closes the step-through session on the host before Studio lets go of it: the host keeps only four. */
  private dropSession(): void {
    const session = this.session;
    this.session = null;
    if (session) this.deleteSession(session.id);
  }
  private deleteSession(id: string): void {
    void this.host.api
      .request(`${SESSIONS}/${encodeURIComponent(id)}`, "DELETE")
      .catch(() => undefined);
  }

  /** Stops waiting for the running execution; its answer is dropped. */
  stop(): void {
    if (this.running()) this.stopped = true;
    this.ticket++;
    this.running.set(null);
  }

  /** The workflow's input as Execute workflow uses it: its test data, or a sample of its input fields. */
  workflowInput(): Json {
    const input = this.host.testData().input?.value;
    return input === undefined
      ? this.sampleInput(this.host.draft()?.workflow)
      : (input as Json);
  }
  /**
   * A sample of what a run starts with: the workflow's input fields, or the
   * first event it reacts to while its input is the platform event.
   */
  private sampleInput(workflow: Workflow | undefined): Json {
    return ((workflow && eventSampleInput(workflow)) ??
      sampleFromSchema(this.host.inputSchema())) as Json;
  }
  async execute(
    target: ExecuteTarget,
    options: ExecuteOptions = {},
  ): Promise<ExecuteOutcome> {
    if (this.running()) return { kind: "busy" };
    // Everything the answer is fenced on, before the first await.
    const draft = this.host.draft();
    if (!draft)
      return { kind: "failed", message: "Open a workflow to execute it." };
    const generation = this.generation;
    const ticket = ++this.ticket;
    const place = this.host.place();
    const prints = this.host.prints();
    // Results kept for another draft (this one's aren't read yet) stay out.
    if (this.resultsDraft !== draft.id) {
      this.resultsDraft = draft.id;
      this.results.set(null);
      this.last.set(null);
      this.called.set(null);
    }
    // Only test data feeds the steps when asked (a run's data reproduced as it was).
    const previous = options.fresh ? null : this.results();
    const testData = this.host.testData();
    const sampled = testData.input?.value === undefined;
    let definitions: JsonObject[];
    try {
      definitions = await this.host.definitions();
    } catch (error) {
      return {
        kind: "failed",
        message: error instanceof Error ? error.message : String(error),
      };
    }
    if (generation !== this.generation || ticket !== this.ticket)
      return { kind: "stale" };
    const { request: body, runData } = executeBody({
      source: draft.source,
      format: draft.format,
      workflow: draft.workflow,
      definitions,
      connected: this.host.connected(),
      testData,
      results: previous,
      // Not every input can be sampled: only when there is no test input.
      sampleInput: sampled ? this.sampleInput(draft.workflow) : null,
      callees: this.host.callees?.(),
      target,
      now: this.host.now(),
    });
    if (options.catalog) body.catalog = options.catalog;
    const over = tooManyCallees(body);
    if (over) return { kind: "failed", message: over };
    this.running.set(target);
    let answer: ExecuteResponse | ExecuteOutcome;
    try {
      answer = await this.send(body);
    } finally {
      if (ticket === this.ticket) this.running.set(null);
    }
    const now = this.host.draft();
    if (
      ticket !== this.ticket ||
      generation !== this.generation ||
      now?.id !== draft.id ||
      now.revision !== draft.revision ||
      !sameSteps(prints, this.host.prints())
    )
      return { kind: "stale" };
    if ("kind" in answer)
      return answer.kind === "busy" && this.stopped
        ? { kind: "busy", stopping: true }
        : answer;
    const { response, called } = splitCalls(draft.workflow, answer);
    answer = response;
    this.stopped = false;
    let results = withExecution(
      previous,
      answer,
      prints ?? new Map(),
      this.host.now().toISOString(),
      runData,
    );
    if (prints) results = pruneResults(results, (id) => prints.has(id));
    this.results.set(results);
    this.last.set(answer);
    this.called.set(called && runData ? { ...called, fromRun: true } : called);
    this.sampledInput.set(sampled);
    // Only a sample with fields is worth showing: none keeps "Add test input".
    const sample = body.input as Json | undefined;
    this.sampleUsed.set(
      sampled &&
        !!sample &&
        typeof sample === "object" &&
        Object.keys(sample).length > 0
        ? sample
        : null,
    );
    await this.keep(place, draft.id, results);
    return { kind: "done", response: answer };
  }

  /** Step-through sessions for the run log, created from the same request as Execute workflow. */
  readonly sessions = {
    current: (): HostSession | null => this.session,
    create: async (): Promise<HostSession | null> => {
      const draft = this.host.draft();
      if (!draft) return null;
      const definitions = await this.host.definitions();
      const testData = this.host.testData();
      const { target: _, ...body } = executeRequest({
        source: draft.source,
        format: draft.format,
        workflow: draft.workflow,
        definitions,
        connected: this.host.connected(),
        testData,
        results: this.results(),
        sampleInput:
          testData.input?.value === undefined
            ? this.sampleInput(draft.workflow)
            : null,
        callees: this.host.callees?.(),
        target: { mode: "workflow" },
        now: this.host.now(),
      });
      const generation = this.generation;
      const session = await this.host.api.request<HostSession>(
        SESSIONS,
        "POST",
        body satisfies SimulationRequest,
      );
      if (generation !== this.generation) {
        // The draft changed while the host made it: nobody will close it.
        this.deleteSession(session.id);
        return null;
      }
      this.dropSession();
      return (this.session = session);
    },
    /** The session as the host keeps it now (after a 409, say). */
    read: async (): Promise<HostSession | null> => {
      const session = this.session;
      if (!session) return null;
      const latest = await this.host.api.request<HostSession>(
        `${SESSIONS}/${encodeURIComponent(session.id)}`,
      );
      if (this.session?.id !== session.id) return null;
      return (this.session = latest);
    },
    command: async (command: DebugCommandBody): Promise<HostSession | null> => {
      const session = this.session;
      if (!session) return null;
      const moved = await this.host.api.request<HostSession>(
        `${SESSIONS}/${encodeURIComponent(session.id)}/commands`,
        "POST",
        command,
        { "If-Match": `"${session.revision}"` },
      );
      if (this.session?.id !== session.id) return null;
      return (this.session = moved);
    },
    /** Closes every run log the host keeps (another window may have left them open). */
    closeAll: async (): Promise<void> => {
      this.session = null;
      await this.host.api.request(SESSIONS, "DELETE");
    },
    close: async (): Promise<void> => {
      const session = this.session;
      this.session = null;
      if (!session) return;
      await this.host.api
        .request(`${SESSIONS}/${encodeURIComponent(session.id)}`, "DELETE")
        .catch(() => undefined);
    },
  };

  /** One request, sent once more after a 503 the previous execution caused. */
  private async send(
    body: ExecuteRequest,
  ): Promise<ExecuteResponse | ExecuteOutcome> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.host.api.request<ExecuteResponse>(
          EXECUTE,
          "POST",
          body,
          {},
          EXECUTE_TIMEOUT_MS,
        );
      } catch (error) {
        const outcome = outcomeOf(error);
        // Only a busy slot is worth one more try; a timeout would just time out again.
        if (outcome.kind !== "busy" || attempt > 1) return outcome;
        await new Promise((done) => setTimeout(done, BUSY_RETRY_MS));
      }
    }
  }

  private async keep(
    place: { prefix: string } | null,
    draftId: string,
    results: LastResults,
  ): Promise<void> {
    const backend = this.host.backend;
    if (!place || !backend) return;
    const key = lastResultsKey(place.prefix, draftId);
    const text = keptText(results);
    // Larger than 1 MiB: nothing is kept rather than half.
    await (text === null ? backend.remove(key) : backend.set(key, text)).catch(
      () => false,
    );
  }
}

/** A host refusal in plain terms: codes and pointers, never a value. */
function outcomeOf(error: unknown): ExecuteOutcome {
  if (!(error instanceof ApiError))
    return {
      kind: "failed",
      message:
        "Studio couldn't reach its host. Check that Weave Studio is running.",
    };
  if (error.status === 503 && error.code === "WV-STUDIO-BUSY")
    return { kind: "busy" };
  if (error.status === 503)
    return { kind: "failed", message: error.plain.message };
  if (error.status === 409) return { kind: "conflict" };
  if (error.status === 502) return { kind: "catalog" };
  const detail = (error.detail ?? {}) as {
    code?: unknown;
    message?: unknown;
    result?: { paths?: unknown };
  };
  const paths = Array.isArray(detail.result?.paths)
    ? detail.result.paths.filter(
        (path): path is string => typeof path === "string",
      )
    : [];
  return {
    kind: "refused",
    code: typeof detail.code === "string" ? detail.code : error.code,
    message: error.plain.message,
    paths,
  };
}
