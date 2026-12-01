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
// What Studio knows of the actions and workflows an agent's tools run. An
// action is read from its export, as the tool panel reads one, the first time
// step details, a tool's row or Problems asks; a workflow follows the
// project's catalog lock, which the call step reads. A failed read stays
// failed until Try again, and Studio working for another account or project
// forgets what it knew. A tool whose target Studio couldn't read is
// reviewed, as the compiler fails closed for it.
import { signal } from "@angular/core";
import { describeError } from "../../errors";
import { callSources, type CallSourcesHost } from "../calls/call-sources";
import type { CatalogLockState } from "../calls/catalog-lock";
import type { Json } from "../../forms/core/json";
import type { ReadFailure, ToolRead } from "./agent-tools";

/** What the reads need from the editor. */
export interface ToolReadsHost {
  /** The platform, account and project answers belong to; null when not connected. */
  scope(): unknown;
  /** Whether the account holds catalog.read here. */
  canRead(): boolean;
  /** The Action documents Studio holds, by `name@version`. */
  documents(): ReadonlyMap<string, Record<string, unknown>>;
  /**
   * The export ID of `uses` in the project's action list, empty when the
   * list names the version without one, null when the whole list doesn't
   * have that version, or UNLISTED when Studio stopped reading the list
   * before its end.
   */
  actionId(uses: string): Promise<string | null | typeof UNLISTED>;
  /** `GET {project}/actions/{id}/export`. */
  exportAction(id: string): Promise<unknown>;
  /** Keeps a document read here, for every reader of the catalog's documents. */
  keep(uses: string, document: Record<string, unknown>): void;
  /** A read ended: what shows it draws again. */
  changed?(): void;
}

const READING: ToolRead = { state: "reading" };
const MISSING: ToolRead = { state: "missing" };
const UNFOUND: ToolRead = { state: "unfound" };
/** What finding an export ID answers when Studio stopped reading the action list before its end. */
export const UNLISTED = Symbol("past the pages Studio reads");
/** Exports asked for at once, as the tool panel's queue asks. */
const AT_ONCE = 3;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** The reads of one editor window's tool actions. */
export class ToolReads {
  private readonly changed = signal(0);
  /** Changes whenever a read ends or is forgotten. */
  readonly version = this.changed.asReadonly();
  private scope: unknown = null;
  private readonly failed = new Map<string, ReadFailure>();
  private readonly missing = new Set<string>();
  private readonly unfound = new Set<string>();
  private readonly pending = new Set<string>();
  private readonly queue: string[] = [];
  private running = 0;

  constructor(private readonly host: ToolReadsHost) {}

  /** What Studio knows of the action `uses`, starting its read when none ran. Safe to call while rendering. */
  action(uses: string): ToolRead {
    this.version();
    const scope = this.host.scope();
    if (!scope) return { state: "failed", cause: "offline" };
    if (!this.host.canRead()) return { state: "failed", cause: "forbidden" };
    this.follow(scope);
    const document = this.host.documents().get(uses);
    if (document) return { state: "read", document: document as Json };
    if (this.missing.has(uses)) return MISSING;
    if (this.unfound.has(uses)) return UNFOUND;
    const cause = this.failed.get(uses);
    if (cause)
      return this.pending.has(uses)
        ? { state: "failed", cause, retrying: true }
        : { state: "failed", cause };
    this.ask(uses);
    return READING;
  }

  /** Try again: reads `uses` once more, keeping the failure on show while it reads. */
  retry(uses: string): void {
    const scope = this.host.scope();
    if (!scope) return;
    this.follow(scope);
    this.missing.delete(uses);
    this.unfound.delete(uses);
    this.ask(uses);
    this.changed.update((n) => n + 1);
  }

  /** Another account or project: what was known belongs to the last one. */
  private follow(scope: unknown): void {
    if (scope === this.scope) return;
    this.scope = scope;
    this.failed.clear();
    this.missing.clear();
    this.unfound.clear();
    this.pending.clear();
    this.queue.length = 0;
  }

  private ask(uses: string): void {
    if (this.pending.has(uses)) return;
    this.pending.add(uses);
    this.queue.push(uses);
    this.drain();
  }

  private drain(): void {
    while (this.running < AT_ONCE && this.queue.length) {
      const uses = this.queue.shift()!;
      this.running++;
      void this.read(uses, this.scope).finally(() => {
        this.running--;
        this.drain();
      });
    }
  }

  private async read(uses: string, scope: unknown): Promise<void> {
    let outcome:
      | { document: Record<string, unknown> }
      | ReadFailure
      | typeof UNLISTED
      | null;
    try {
      const id = await this.host.actionId(uses);
      if (id === null || id === UNLISTED) outcome = id;
      else if (!id) outcome = "no-definition";
      else {
        const answer = await this.host.exportAction(id);
        const document = isRecord(answer) ? answer["document"] : null;
        outcome = isRecord(document) ? { document } : "no-definition";
      }
    } catch (error) {
      // Only the platform's own not-found answer says the version isn't
      // there; any other 404 (a proxy, a platform without the route) is no
      // answer.
      const { status, code } = describeError(error);
      outcome =
        status === 404 && code === "WV-NOT-FOUND"
          ? null
          : status === 403
            ? "forbidden"
            : "unavailable";
    }
    // Studio moved to another account or project while this read ran.
    if (scope !== this.scope || this.host.scope() !== scope) return;
    this.pending.delete(uses);
    if (outcome === null || outcome === UNLISTED) {
      this.failed.delete(uses);
      (outcome === null ? this.missing : this.unfound).add(uses);
    } else if (typeof outcome === "string") this.failed.set(uses, outcome);
    else {
      this.failed.delete(uses);
      this.host.keep(uses, outcome.document);
    }
    this.changed.update((n) => n + 1);
    this.host.changed?.();
  }
}

/**
 * What Studio knows of a tool's workflow: its call contract once found (a
 * draft on this computer included), else what the project's catalog lock
 * says.
 */
export function workflowRead(
  lock: CatalogLockState,
  contract: Json | null,
): ToolRead {
  if (contract) return { state: "read", document: contract };
  switch (lock.kind) {
    case "loading":
      return READING;
    case "ready":
      return MISSING;
    case "failed":
      return { state: "failed", cause: "unavailable" };
    default:
      return { state: "failed", cause: lock.kind };
  }
}

/** What the editor that hosts step details gives the reads. */
export interface ToolReadsEditor {
  readonly profile: unknown;
  readonly api: {
    readonly project: string;
    request<T>(path: string): Promise<T>;
  };
  readonly catalogState?: "idle" | "loading" | "ready" | "error";
  readonly actionVersions: readonly Record<string, unknown>[];
  readonly actionNextCursor?: string | null;
  /** A request for the list's next page is running, maybe another caller's. */
  readonly catalogAppending?: boolean;
  readonly catalogContracts: ReadonlyMap<string, Record<string, unknown>>;
  can(capability: string): boolean;
  /** Absent where the editor reads no catalog: no action can be found. */
  loadActionCatalog?(append?: boolean, force?: boolean): Promise<void>;
  cacheContract(uses: string, document: Record<string, unknown>): void;
  refreshView(): void;
}
/** Pages of the project's action list read to find one version, at most. */
const MAX_PAGES = 40;
const UNREAD_LIST = "Studio couldn't read this project's actions.";

const made = new WeakMap<object, ToolReads>();
/**
 * The reads of one editor window, made on first use. Finding an action's
 * export ID reads the project's action list, one lookup at a time, page
 * after page until the version shows or the list ends.
 */
export function editorToolReads(editor: ToolReadsEditor): ToolReads {
  let reads = made.get(editor);
  if (reads) return reads;
  let lookups: Promise<unknown> = Promise.resolve();
  const find = (uses: string) =>
    editor.actionVersions.find(
      (row) => `${String(row["name"])}@${String(row["version"])}` === uses,
    );
  const lookUp = async (
    uses: string,
  ): Promise<string | null | typeof UNLISTED> => {
    const state = () => editor.catalogState ?? "idle";
    // Another reader's list request may be running: read the list anew.
    if (state() !== "ready")
      await editor.loadActionCatalog?.(false, state() === "loading");
    let row = find(uses);
    if (!row && state() !== "ready") throw new Error(UNREAD_LIST);
    for (
      let page = 0;
      !row && editor.actionNextCursor && page < MAX_PAGES;
      page++
    ) {
      const cursor = editor.actionNextCursor,
        length = editor.actionVersions.length;
      await editor.loadActionCatalog?.(true);
      if (state() !== "ready") throw new Error(UNREAD_LIST);
      const moved =
        editor.actionNextCursor !== cursor ||
        editor.actionVersions.length !== length;
      // A page that failed leaves the list where it was, still ready. One
      // another caller asked for since replaced this request: ask again.
      if (!moved && !editor.catalogAppending) throw new Error(UNREAD_LIST);
      row = find(uses);
    }
    if (row) return String(row["id"] ?? "");
    // Only a list read to its end, every page answered, lacks the version.
    return editor.actionNextCursor ? UNLISTED : null;
  };
  reads = new ToolReads({
    scope: () => editor.profile,
    canRead: () => editor.can("catalog.read"),
    documents: () => editor.catalogContracts,
    actionId: (uses) => {
      const answer = lookups.then(() => lookUp(uses));
      lookups = answer.catch(() => undefined);
      return answer;
    },
    exportAction: (id) =>
      editor.api.request(
        `${editor.api.project}/actions/${encodeURIComponent(id)}/export`,
      ),
    keep: (uses, document) => editor.cacheContract(uses, document),
    changed: () => editor.refreshView(),
  });
  made.set(editor, reads);
  return reads;
}

/**
 * What an editor window knows of a tool's action or workflow: an action
 * Studio holds (`local`: a draft on this computer too) is read; any other is
 * read from its export. A workflow follows the catalog lock.
 */
export function editorToolRead(
  editor: ToolReadsEditor & CallSourcesHost,
  local: (uses: string) => Json | null = () => null,
): (kind: "action" | "workflow", uses: string) => ToolRead {
  return (kind, uses) => {
    if (kind === "workflow") {
      const sources = callSources(editor);
      return workflowRead(sources.lock.current(), sources.contract(uses));
    }
    const document = local(uses);
    return document
      ? { state: "read", document }
      : editorToolReads(editor).action(uses);
  };
}
