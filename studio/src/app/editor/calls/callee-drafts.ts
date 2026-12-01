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
// The workflows an execution reaches, for the Studio host: every workflow
// the open one calls and, through the drafts on this computer among them, the
// ones those call. A draft here goes with its source, so it runs in the test;
// the others run from the project's copy when the host has one.
import { parse } from "yaml";
import { isJsonObject, type JsonObject } from "../../forms/core/json";
import type { LocalDrafts } from "../../local-drafts";
import type { Step } from "../../model";
import { calledReferenceSites } from "../activation/callee-pins";
import { allSteps } from "../ndv/step-walk";
import type { CalledWorkflows, LocalSource } from "../state/execute-request";
import type { TestDataHost } from "../state/test-data-service";
import { phaseOperation, phasesOf } from "../transactions/phases";
import {
  CALLERS_WAIT_MS,
  callSources,
  type CallSourcesHost,
} from "./call-sources";

/** `name@version` split; null when it isn't one. */
function split(reference: string): [string, string] | null {
  const at = reference.lastIndexOf("@");
  return at > 0 ? [reference.slice(0, at), reference.slice(at + 1)] : null;
}

/** A draft's document, or null when it doesn't parse. */
function documentOf(saved: LocalSource): unknown {
  try {
    return saved.format === "json"
      ? JSON.parse(saved.source)
      : parse(saved.source);
  } catch {
    return null;
  }
}

/** The draft on this computer `reference` names, unless the project publishes that version; null without one. */
function draftOf(
  drafts: Pick<LocalDrafts, "list" | "read"> | undefined,
  reference: string,
  published: (reference: string) => boolean,
): LocalSource | null {
  const named = split(reference);
  const entry = named
    ? (drafts?.list() ?? []).find(
        (item) => item.name === named[0] && item.version === named[1],
      )
    : undefined;
  const saved = entry && !published(reference) ? drafts?.read(entry.id) : null;
  return saved
    ? {
        source: saved.source,
        format: saved.format === "json" ? "json" : "yaml",
      }
    : null;
}

/**
 * `published` names the references the project publishes: the published
 * version wins over a draft with the same name and version, as in the list.
 */
export function calledWorkflows(
  drafts: Pick<LocalDrafts, "list" | "read"> | undefined,
  workflow: unknown,
  published: (reference: string) => boolean = () => false,
): CalledWorkflows {
  const sources: Record<string, LocalSource> = {};
  const references: string[] = [];
  const queue = calledReferenceSites(workflow).map((site) => site.reference);
  for (let next = 0; next < queue.length; next++) {
    const reference = queue[next];
    if (references.includes(reference)) continue;
    references.push(reference);
    // A draft that doesn't parse still goes: the host says what's wrong with it.
    const source = draftOf(drafts, reference, published);
    if (!source) continue;
    sources[reference] = source;
    queue.push(
      ...calledReferenceSites(documentOf(source)).map((site) => site.reference),
    );
  }
  return { sources, references };
}

/** What the shell gives for the workflows it reaches. */
export type CalleesHost = CallSourcesHost & {
  readonly model: { readonly definition: unknown };
};

/** The project's published workflows, as far as Studio has read them. */
function publishedOf(host: CalleesHost) {
  return publishedRead(host) ?? new Map();
}

/** The project's published workflows; null until Studio has read them. */
function publishedRead(host: CalleesHost) {
  const state = callSources(host).lock.current();
  return state.kind === "ready" ? state.lock.workflows : null;
}

/** The workflows the open workflow reaches, for the execution host. */
export function studioCallees(host: CalleesHost): CalledWorkflows {
  const published = publishedOf(host);
  return calledWorkflows(host.localDrafts, host.model.definition, (reference) =>
    published.has(reference),
  );
}

/** Drafts read last, by their text: test data asks about a draft's steps often. */
const readDrafts = new Map<string, unknown>();
function readDraft(source: LocalSource): unknown {
  const key = `${source.format}\n${source.source}`;
  if (readDrafts.has(key)) return readDrafts.get(key);
  if (readDrafts.size >= 8) readDrafts.clear();
  const document = documentOf(source);
  readDrafts.set(key, document);
  return document;
}

/**
 * The kind of a step inside the workflow `reference` names, as Studio runs
 * it: the draft on this computer, else the project's published copy Studio
 * has read. Undefined when Studio can't read that workflow, or it has no
 * such step. Until Studio has read the published workflows, a draft's step
 * counts only when it is an agent: a published copy of the same version
 * wins over the draft, and may make it one.
 */
export function calleeStepKind(
  host: CalleesHost,
  reference: string,
  stepId: string,
): string | undefined {
  const published = publishedRead(host);
  const draft = draftOf(
    host.localDrafts,
    reference,
    (named) => published?.has(named) ?? false,
  );
  const document = draft
    ? readDraft(draft)
    : published?.get(reference)?.document;
  const spec = isJsonObject(document) ? document["spec"] : null;
  const steps = isJsonObject(spec) ? spec["steps"] : null;
  if (!Array.isArray(steps)) return undefined;
  const step = allSteps(steps as unknown as Step[]).find(
    (item) => item.id === stepId,
  );
  const kind: string | undefined =
    typeof step?.kind === "string" ? step.kind : undefined;
  return published || kind === "agent" ? kind : undefined;
}

/**
 * What test data asks about the steps of the workflows the open one calls:
 * whether one is an AI agent (undefined while Studio can't tell), and a read
 * of the project's published workflows, which can make it tell.
 */
export function calleeTestDataHooks(
  host: CalleesHost,
): Required<Pick<TestDataHost, "calleeIsAgent" | "calleesRead">> {
  return {
    calleeIsAgent: (reference, stepId) => {
      const kind = calleeStepKind(host, reference, stepId);
      return kind === undefined ? undefined : kind === "agent";
    },
    calleesRead: () => callSources(host).lock.read(),
  };
}

/**
 * The documents of the workflows it reaches, for the host's checks and
 * compiles: a call's output then has fields, so a pin on it can be checked.
 * The drafts here, and the published versions Studio has read. It waits for
 * the project's published workflows, at most 3 s, so right after a workflow
 * opens a draft doesn't run in place of the published version it repeats;
 * Execute reads the callees after it.
 */
export async function calleeDefinitions(
  host: CalleesHost,
): Promise<JsonObject[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    callSources(host)
      .lock.read()
      .catch(() => undefined),
    new Promise((done) => (timer = setTimeout(done, CALLERS_WAIT_MS))),
  ]).finally(() => clearTimeout(timer));
  const published = publishedOf(host);
  const reached = calledWorkflows(
    host.localDrafts,
    host.model.definition,
    (reference) => published.has(reference),
  );
  const documents: JsonObject[] = [];
  for (const reference of reached.references) {
    const local = reached.sources[reference];
    const document = local
      ? documentOf(local)
      : published.get(reference)?.document;
    if (isJsonObject(document)) documents.push(document);
  }
  return documents;
}

/**
 * The documents of the published actions that confirm, release or reverse a
 * step, as far as Studio has read them: an undo step's output then has
 * fields, so its test output can be checked. `known` go to the host already.
 */
export function undoDefinitions(
  host: CalleesHost,
  known: readonly JsonObject[],
): JsonObject[] {
  const state = callSources(host).lock.current();
  if (state.kind !== "ready") return [];
  const sent = new Set(
    known
      .filter((document) => document["kind"] === "Action")
      .map(({ metadata }) => {
        const { name, version } = (metadata ?? {}) as JsonObject;
        return `${String(name)}@${String(version)}`;
      }),
  );
  const spec = isJsonObject(host.model.definition)
    ? host.model.definition["spec"]
    : null;
  const steps = isJsonObject(spec) ? spec["steps"] : null;
  return allSteps((Array.isArray(steps) ? steps : []) as unknown as Step[])
    .flatMap((step) => phasesOf(step).map((name) => phaseOperation(step, name)))
    .flatMap((operation) => {
      if (operation?.kind !== "action" || sent.has(operation.uses)) return [];
      sent.add(operation.uses);
      const found = state.lock.actions.get(operation.uses);
      return found ? [found.document] : [];
    });
}
