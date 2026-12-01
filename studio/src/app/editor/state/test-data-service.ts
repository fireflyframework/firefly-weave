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
// One workflow's test data: what the trigger's Test event, pinned output and
// (later) scripts hold. It lives in memory while the workflow is open and on
// this computer next to the draft (a local draft's key, or a copy under the
// account's prefix for a platform draft). Every changed entry is checked
// before it is kept; a refused one is never kept anywhere. Test data is
// outside the workflow's undo history: callers offer Undo with `restore`.
//
// A platform draft's test data also lives on the platform. The platform's
// copy replaces this computer's when the draft opens, except entries the
// platform couldn't classify yet (an action not published): those are kept
// on this computer only, listed beside the copy, and sent once publishing
// makes them classifiable. A value the platform refuses as secret leaves
// every copy at once.
//
// Data from a run or a test call never reaches this computer's copy of a
// platform draft: it lives in memory until the platform has it, and comes
// back from the platform (under its own check of who may read the run) when
// the draft opens. A draft on this computer has no platform copy: its
// agents' entries from a run last the session, and so does a called
// workflow's test output from a run for an agent, or for a step of a workflow
// Studio can't read; its other entries stay.
import { signal } from "@angular/core";
import type { StudioApi } from "../../api";
import {
  connectedPrefix,
  storeKey,
  type AccountScope,
  type StoreBackend,
} from "./browser-store";
import {
  checkEntries,
  type CheckInputs,
  type EntryVerdict,
} from "./test-data-check";
import {
  TEST_DATA_TOO_LARGE,
  emptyTestData,
  entriesOf,
  fitsTestData,
  ownerOf,
  pruneEntries,
  renameEntries,
  runDerived,
  withoutRunData,
} from "./test-data-ops";
import { canonicalJson } from "../../forms/core/json";
import type { CheckCode } from "./execution";
import { readTestData } from "./test-data-read";
import { instanceStep } from "./instance-keys";
import type { Provenance, StudioDocument, StudioTestData } from "./test-data";

const unescapePointer = (segment: string) =>
  segment.replace(/~1/g, "/").replace(/~0/g, "~");
/** Where a document pointer points: a section and key, or a called workflow's mock. */
function locate(
  pointer: string,
):
  | { section: "input" }
  | { section: string; key: string }
  | { section: "workflows"; reference: string; key: string }
  | null {
  const parts = pointer.split("/").slice(1).map(unescapePointer);
  if (parts.length === 1 && parts[0] === "input") return { section: "input" };
  if (parts.length === 2) return { section: parts[0]!, key: parts[1]! };
  if (parts.length === 4 && parts[0] === "workflows" && parts[2] === "mocks")
    return { section: "workflows", reference: parts[1]!, key: parts[3]! };
  return null;
}
type Sections = Record<string, unknown>;
/** The entry at a pointer, or undefined. */
function entryAt(data: StudioTestData, pointer: string): unknown {
  const at = locate(pointer);
  const doc = data as unknown as Sections;
  if (!at) return undefined;
  if (at.section === "input") return data.input;
  if ("reference" in at) return data.workflows?.[at.reference]?.mocks[at.key];
  return (doc[at.section] as Sections | undefined)?.[
    (at as { key: string }).key
  ];
}
/** The document with the entry at `pointer` set (or removed when `entry` is undefined). */
function withEntry(
  data: StudioTestData,
  pointer: string,
  entry: unknown,
): StudioTestData {
  const at = locate(pointer);
  if (!at) return data;
  const next = { ...(data as unknown as Sections) };
  if (at.section === "input") {
    if (entry === undefined) delete next["input"];
    else next["input"] = entry;
    return next as unknown as StudioTestData;
  }
  if ("reference" in at) {
    const workflows = { ...(data.workflows ?? {}) } as Record<
      string,
      { mocks: Sections }
    >;
    const mocks = { ...(workflows[at.reference]?.mocks ?? {}) };
    if (entry === undefined) delete mocks[at.key];
    else mocks[at.key] = entry;
    workflows[at.reference] = { mocks };
    next["workflows"] = workflows;
    return next as unknown as StudioTestData;
  }
  const key = (at as { key: string }).key;
  const section = { ...((next[at.section] as Sections | undefined) ?? {}) };
  if (entry === undefined) delete section[key];
  else section[key] = entry;
  if (Object.keys(section).length) next[at.section] = section;
  else delete next[at.section];
  return next as unknown as StudioTestData;
}

/** The key of a list kept beside a copy: `<copy key>.local`. */
const storeKeyFor = (key: string, suffix: string) => `${key}.${suffix}`;

export type TestDataPlace =
  | { kind: "local"; draftId: string }
  | { kind: "connected"; scope: AccountScope; draftId: string }
  | { kind: "memory" };
export interface TestDataHost {
  api: Pick<StudioApi, "request">;
  backend: StoreBackend;
  now(): Date;
  /** What the check needs to know about the workflow (may load first). */
  inputs(): CheckInputs | Promise<CheckInputs>;
  /** Called after each change is kept (a platform draft then saves it with the draft). */
  changed?(): void;
  /** Whether a step of the open workflow is an AI agent (its run data stays off a local draft's copy). */
  isAgent?(stepId: string): boolean;
  /**
   * Whether a step of a called workflow (`notify@1.0.0`) is an AI agent;
   * undefined when Studio can't read that workflow. Test output from a run
   * for one that is, or may be, stays off a local draft's copy, as an
   * agent's own does. Without it, none of those is kept on this computer.
   */
  calleeIsAgent?(reference: string, stepId: string): boolean | undefined;
  /**
   * Reads what `calleeIsAgent` needs (the project's published workflows);
   * it settles when Studio has them or can't read them. Opening waits for
   * it at most 3 s before it decides which entries stay.
   */
  calleesRead?(): Promise<unknown>;
}
/**
 * Why an entry lasts this session only: the platform couldn't check it yet
 * ("unchecked"), it is an agent's data from a run on a draft kept on this
 * computer ("local"), or it comes from a run this account can't read, so the
 * platform won't save it ("no-read", `cantReadRuns`). None is written to
 * this computer's copy.
 */
export type SessionOnlyReason = "unchecked" | "local" | "no-read";
/** One line of what a copy from a run left out of an agent. */
export interface CopyNote {
  agent: string;
  /** Its turn in the run; null for the whole run. */
  turn: number | null;
  /**
   * A turn left out for its arguments: its place among the copied turns,
   * where Add turn N (N one more) puts a turn back. A turn the run had
   * before it and that wasn't copied makes it differ from `turn`.
   */
  place?: number;
  text: string;
}
/** What the latest copy from a run that wrote an agent's turns left out of it. */
export interface CopiedNotes {
  runId: string;
  /** Kept as test data from a step test, rather than copied from a run. */
  kept?: true;
  notes: readonly CopyNote[];
}
export type ChangeOutcome =
  | { ok: true; previous: StudioTestData }
  | { ok: false; message: string; pointer?: string };

/**
 * Why an output Execute made from a run's data can't be kept as edited by
 * hand: it names no one run, so the platform couldn't keep it only for
 * people who may read that run.
 */
export const MADE_FROM_RUN =
  "This output was made from a run's data, so Studio can't keep an edited copy of it as test data.";
const UNREADABLE =
  "Studio couldn't read the test data kept for this workflow, so it starts empty.";
const REFUSED_RUN_DATA =
  "This workflow's test data includes data from runs you can't read, so Studio didn't load it.";

/** The document without the entry at `pointer` ("/input", "/pins/send"). */
function withoutEntry(data: StudioTestData, pointer: string): StudioTestData {
  const [, section, ...rest] = pointer.split("/");
  if (section === "input" && !rest.length) {
    const next = { ...data };
    delete next.input;
    return next;
  }
  const key = rest.join("/").replace(/~1/g, "/").replace(/~0/g, "~");
  if (
    section !== "pins" &&
    section !== "humans" &&
    section !== "signals" &&
    section !== "aiTurns"
  )
    return data;
  const entries = { ...(data[section] ?? {}) } as Record<string, unknown>;
  delete entries[key];
  const next = { ...data, [section]: entries } as StudioTestData;
  if (!Object.keys(entries).length) delete next[section];
  return next;
}
const KEEP_MS = 800;
/** How long opening waits to learn which called steps are agents. */
const CALLEES_WAIT_MS = 3_000;

export class TestDataService {
  readonly version = signal(0);
  private current: StudioTestData;
  private where: TestDataPlace = { kind: "memory" };
  private key: string | null = null;
  private opened = 0;
  /** Bumped each time a document finishes opening: whose data `data()` holds changed. */
  private loaded = 0;
  private problem: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> = Promise.resolve();
  /** A read of what tells which called steps are agents is running, for `writeWhenKnown`. */
  private rereading = false;
  /** Pointers of entries kept on this computer until the platform can classify them. */
  private waiting = new Set<string>();
  private waitingKey: string | null = null;
  /** Entries pruned with their steps, by pointer, while this opening lasts. */
  private readonly deleted = new Map<
    string,
    { entry: unknown; step: string | undefined }
  >();
  /**
   * The sample ID each real ID entered here got, by the real one: entered
   * again, it gets the same one while this opening lasts. Never kept.
   */
  readonly sampleIds = new Map<string, string>();
  /** What was set in memory before the account was known, waiting for `carryOver`. */
  private carried: StudioTestData | null = null;
  /** Keys of accounts signed out since: a write queued for one never runs. */
  private readonly forgotten = new Set<string>();
  /** The platform revision this copy is based on. */
  private platformRevision: number | undefined;
  /** The platform refused to read this draft's test data: nothing is saved over it. */
  private saveRefused = false;
  /**
   * The platform's copy was read since this opening. Until then nothing is
   * saved there: this computer's copy holds no run data, so a save would
   * remove the platform's.
   */
  private platformRead = false;
  /** The platform can't save simulated failures: they stay in this session only. */
  private failuresKept = false;
  /** Reading the platform's copy failed for another reason than a 403: nothing is saved there. */
  private readFailure = false;
  /** A change was kept since the read failed: it lasts this session only. */
  private changedSinceFailure = false;
  /**
   * Environments whose runs this account can't read, so the platform saves
   * no data from their runs for it: entries from one last this session only.
   */
  private unreadable = new Set<string>();

  constructor(private readonly host: TestDataHost) {
    this.current = emptyTestData(host.now().toISOString());
  }
  data(): StudioTestData {
    return this.current;
  }
  /** Which opening `data()` comes from; it changes when another workflow or account opens. */
  generation(): number {
    return this.loaded;
  }
  place(): TestDataPlace {
    return this.where;
  }
  notice(): string | null {
    return this.problem;
  }
  async keyOf(place: TestDataPlace): Promise<string | null> {
    if (place.kind === "local")
      return storeKey("local:", `weave.localDraft.${place.draftId}.testData`);
    if (place.kind === "connected") {
      const prefix = await connectedPrefix(place.scope).catch(() => null);
      return prefix ? storeKey(prefix, `testData.${place.draftId}`) : null;
    }
    return null;
  }
  /**
   * Opens the test data kept at `place`. With `carry`, what was set in memory
   * just before (the same workflow, before the account was known) waits to
   * be carried over by `carryOver`, after the stored copy is read.
   */
  async open(
    place: TestDataPlace,
    options: { carry?: boolean } = {},
  ): Promise<void> {
    const carried =
      options.carry &&
      this.where.kind === "memory" &&
      entriesOf(this.current).length
        ? this.current
        : null;
    this.carried = null;
    this.copyNotes.set({});
    await this.flush();
    const opening = ++this.opened;
    const key = await this.keyOf(place);
    const raw = key ? await this.host.backend.get(key) : null;
    if (opening !== this.opened) return;
    await this.readCallees(place, raw);
    if (opening !== this.opened) return;
    this.deleted.clear();
    this.sampleIds.clear();
    // Opened again for that account: it signed in again.
    if (key) this.forgotten.delete(key);
    this.where = key ? place : { kind: "memory" };
    this.key = key;
    this.problem = null;
    this.saveRefused = false;
    this.platformRead = false;
    this.failuresKept = false;
    this.readFailure = false;
    this.changedSinceFailure = false;
    this.platformRevision = undefined;
    this.waitingKey =
      key && place.kind === "connected" ? storeKeyFor(key, "local") : null;
    if (this.waitingKey) this.forgotten.delete(this.waitingKey);
    this.waiting = new Set();
    this.unreadable = new Set();
    if (this.waitingKey) {
      try {
        const list: unknown = JSON.parse(
          (await this.host.backend.get(this.waitingKey)) ?? "[]",
        );
        if (Array.isArray(list))
          this.waiting = new Set(
            list.filter((item): item is string => typeof item === "string"),
          );
      } catch {
        this.waiting = new Set();
      }
      if (opening !== this.opened) return;
    }
    let data = emptyTestData(this.host.now().toISOString());
    if (raw !== null) {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
      const reading = readTestData(parsed);
      if (reading.ok) data = reading.data;
      else this.problem = UNREADABLE;
    }
    // A copy an earlier Studio wrote may hold run data: it leaves at once.
    // An entry whose called step Studio can't tell yet stays in memory for
    // this session, off this computer's copy until Studio can tell.
    const copy = this.copyOf(data, { keepUnknown: true });
    this.loaded++;
    this.set(copy);
    this.carried = carried;
    if (this.copyOf(data) !== data) this.write();
  }
  /**
   * Carries what was set in memory into this copy: entries it lacks are
   * added; entries it holds with another value are listed to `ask`, and
   * replace the stored ones only when it answers true. The result is
   * checked and kept as any change is. Returns the pointers carried.
   */
  async carryOver(
    ask: (conflicts: string[]) => Promise<boolean>,
  ): Promise<string[]> {
    const carried = this.carried;
    this.carried = null;
    if (!carried) return [];
    const opening = this.opened;
    const fresh: { path: string; entry: unknown }[] = [];
    const conflicts: { path: string; entry: unknown }[] = [];
    for (const { path, entry } of entriesOf(carried)) {
      const stored = entryAt(this.current, path);
      if (stored === undefined) fresh.push({ path, entry });
      else if (canonicalJson(stored) !== canonicalJson(entry))
        conflicts.push({ path, entry });
    }
    const taken = [...fresh];
    if (conflicts.length && (await ask(conflicts.map(({ path }) => path))))
      taken.push(...conflicts);
    if (opening !== this.opened || !taken.length) return [];
    let next = this.current;
    for (const { path, entry } of taken) next = withEntry(next, path, entry);
    const outcome = await this.change(
      { ...next, updatedAt: this.stamp() },
      taken.map(({ path }) => path),
    );
    return outcome.ok ? taken.map(({ path }) => path) : [];
  }
  /**
   * The account signed out: its data leaves memory now, and nothing waiting
   * or queued is written under its key afterwards (no flush, unlike `open`).
   */
  forget(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const key of [this.key, this.waitingKey])
      if (key && this.where.kind === "connected") this.forgotten.add(key);
    this.opened++;
    this.copyNotes.set({});
    this.deleted.clear();
    this.sampleIds.clear();
    this.where = { kind: "memory" };
    this.key = null;
    this.waitingKey = null;
    this.waiting = new Set();
    this.unreadable = new Set();
    this.problem = null;
    this.failuresKept = false;
    this.platformRead = false;
    this.readFailure = false;
    this.changedSinceFailure = false;
    this.platformRevision = undefined;
    this.loaded++;
    this.set(emptyTestData(this.stamp()));
  }
  /** Checks the entries at `pointers` and keeps the document if every one may be kept. */
  async change(
    next: StudioTestData,
    pointers: string[],
  ): Promise<ChangeOutcome> {
    if (!fitsTestData(next)) return { ok: false, message: TEST_DATA_TOO_LARGE };
    const opening = this.opened;
    const previous = this.current;
    const verdicts = pointers.length
      ? await checkEntries(
          this.host.api,
          next,
          pointers,
          await this.host.inputs(),
        )
      : new Map();
    if (opening !== this.opened || this.current !== previous)
      return {
        ok: false,
        message: "The test data changed meanwhile. Try again.",
      };
    for (const [pointer, verdict] of verdicts)
      if (!verdict.ok) return { ok: false, message: verdict.message, pointer };
    this.set(next);
    this.keep();
    return { ok: true, previous };
  }
  /**
   * A run's data (Debug in editor, Copy to editor): checks every pointer
   * once and keeps the document without the entries the check refuses,
   * listing them. Nothing is kept when it doesn't fit, when the test data
   * changed while the check was out, or when `holds` (what the caller is
   * fenced on: account, environment, workflow) no longer does.
   */
  async keepFromRun(
    next: StudioTestData,
    pointers: readonly string[],
    holds: () => boolean = () => true,
    /**
     * An AI agent's saved turns the check refused: the data without them, or
     * without the turns it named (from 0), and their calls' pins. Without
     * it the entry goes alone.
     */
    dropTurns?: (
      data: StudioTestData,
      agent: string,
      turns: readonly number[] | null,
    ) => StudioTestData,
  ): Promise<
    | {
        ok: true;
        previous: StudioTestData;
        version: number;
        refused: { pointer: string; code: CheckCode; turns?: number[] }[];
      }
    | { ok: false; message: string }
    | { ok: false; stale: true }
  > {
    if (!fitsTestData(next)) return { ok: false, message: TEST_DATA_TOO_LARGE };
    const opening = this.opened;
    const previous = this.current;
    const verdicts = pointers.length
      ? await checkEntries(
          this.host.api,
          next,
          [...pointers],
          await this.host.inputs(),
        )
      : new Map<string, EntryVerdict>();
    if (!holds()) return { ok: false, stale: true };
    if (opening !== this.opened || this.current !== previous)
      return {
        ok: false,
        message: "The test data changed meanwhile. Try again.",
      };
    const refused: { pointer: string; code: CheckCode; turns?: number[] }[] =
      [];
    let kept = next;
    // Whole entries first: dropping an agent's turns renumbers its calls' pins.
    const agents: [string, number[] | null][] = [];
    for (const [pointer, verdict] of verdicts) {
      if (verdict.ok) continue;
      refused.push({
        pointer,
        code: verdict.code,
        ...(verdict.turns ? { turns: verdict.turns } : {}),
      });
      if (dropTurns && pointer.startsWith("/aiTurns/"))
        agents.push([
          pointer
            .slice("/aiTurns/".length)
            .replace(/~1/g, "/")
            .replace(/~0/g, "~"),
          verdict.turns ?? null,
        ]);
      else kept = withoutEntry(kept, pointer);
    }
    for (const [agent, turns] of agents) kept = dropTurns!(kept, agent, turns);
    this.set(kept);
    this.keep();
    return { ok: true, previous, version: this.version(), refused };
  }
  /**
   * The platform refused to read this draft's test data. A 403 means it
   * holds data from runs this account can't read: it shows as empty, says
   * so, and nothing is saved over it until the draft opens again. Any other
   * failure (0 for no answer) keeps what is here, saves nothing to the
   * platform, and says so until a read succeeds (`readFailed`).
   */
  refuseRead(status: number): void {
    if (status !== 403) {
      // Changes made since an earlier failure still last this session only.
      this.readFailure = true;
      this.version.update((value) => value + 1);
      return;
    }
    this.problem = REFUSED_RUN_DATA;
    this.saveRefused = true;
    this.loaded++;
    this.set(emptyTestData(this.stamp()));
  }
  /** Reading the platform's copy failed (not a 403), and no read succeeded since. */
  readFailed(): boolean {
    this.version();
    return this.readFailure;
  }
  /** Test data changed since the read failed: a read that succeeds replaces those changes. */
  changedAfterFailedRead(): boolean {
    this.version();
    return this.readFailure && this.changedSinceFailure;
  }
  /**
   * Why the entry at `pointer` lasts this session only, or null when it is
   * kept on this computer or on the platform.
   */
  sessionOnly(pointer: string): SessionOnlyReason | null {
    this.version();
    const entry = entryAt(this.current, pointer);
    if (!runDerived(entry)) return null;
    if (this.where.kind === "connected") {
      if (this.unreadableRun(entry)) return "no-read";
      return this.waiting.has(pointer) ? "unchecked" : null;
    }
    return this.where.kind === "local" &&
      this.agentRunEntry(pointer, entry) !== false
      ? "local"
      : null;
  }
  /**
   * This account can't read runs in `environmentId` (Keep the answer only),
   * and the platform saves data from a run only for people who may read it:
   * on a platform draft, entries from those runs are never sent and last
   * this session only, until another draft or account opens.
   */
  cantReadRuns(environmentId: string): void {
    if (this.unreadable.has(environmentId)) return;
    this.unreadable.add(environmentId);
    this.version.update((value) => value + 1);
  }
  /** Whether `entry` comes from a run in an environment whose runs this account can't read. */
  private unreadableRun(entry: unknown): boolean {
    if (!runDerived(entry)) return false;
    const environment = (entry as Provenance).runEnvironmentId;
    return environment !== undefined && this.unreadable.has(environment);
  }
  /**
   * Whether closing or reloading Studio would lose test data: an entry that
   * lasts this session only, or a change kept since the platform's copy
   * couldn't be read.
   */
  sessionOnlyWork(): boolean {
    return this.changedAfterFailedRead() || this.sessionOnlyRunData();
  }
  /** Whether an entry from a run lasts this session only. */
  sessionOnlyRunData(): boolean {
    this.version();
    return entriesOf(this.current).some(
      ({ path }) => this.sessionOnly(path) !== null,
    );
  }
  /**
   * Whether the platform's copy may be saved over: not after a refused read
   * of run data, and for a platform draft not before its copy was read.
   */
  platformSaveAllowed(): boolean {
    return (
      !this.saveRefused &&
      (this.where.kind !== "connected" || this.platformRead)
    );
  }
  /**
   * What copies from runs (Debug in editor, Copy to editor, or Keep as test
   * data, `kept`) left out, by agent, each from the latest copy that wrote
   * the agent's turns, line by line, after its toast has gone: names, turns
   * and places only, never a value. Memory only; it goes when another draft
   * opens, on sign-out, when dismissed, and on the copy's own Undo.
   */
  readonly copyNotes = signal<Readonly<Record<string, CopiedNotes>>>({});
  /**
   * A copy's lines replace what earlier copies left out of the agents it
   * wrote: `agents` when it wrote only theirs (Keep as test data), else
   * every agent's, as a copy of a whole run replaces the test data.
   */
  keepCopyNotes(
    runId: string,
    notes: readonly CopyNote[],
    options: { kept?: boolean; agents?: readonly string[] } = {},
  ): void {
    const wrote = options.agents;
    const next: Record<string, CopiedNotes> = wrote
      ? Object.fromEntries(
          Object.entries(this.copyNotes()).filter(
            ([agent]) => !wrote.includes(agent),
          ),
        )
      : {};
    for (const note of notes)
      next[note.agent] = {
        runId,
        ...(options.kept ? { kept: true as const } : {}),
        notes: [...(next[note.agent]?.notes ?? []), note],
      };
    this.copyNotes.set(next);
  }
  /**
   * An agent's turns were saved again: the places its lines name may have
   * moved, so its turns are no longer offered back; the lines stay.
   */
  turnsSavedAgain(agent: string): void {
    const kept = this.copyNotes()[agent];
    if (!kept) return;
    this.copyNotes.set({
      ...this.copyNotes(),
      [agent]: {
        ...kept,
        notes: kept.notes.map((note) =>
          note.place !== undefined
            ? { agent: note.agent, turn: note.turn, text: note.text }
            : note,
        ),
      },
    });
  }
  /** Takes away what was left out of `agents`, or of every agent. */
  dismissCopyNotes(agents?: readonly string[]): void {
    this.copyNotes.set(
      agents
        ? Object.fromEntries(
            Object.entries(this.copyNotes()).filter(
              ([agent]) => !agents.includes(agent),
            ),
          )
        : {},
    );
  }
  restore(previous: StudioTestData, ifVersion: number): boolean {
    if (this.version() !== ifVersion) return false;
    this.set(previous);
    this.keep();
    return true;
  }
  rename(from: string, to: string): void {
    const next = renameEntries(this.current, from, to, this.stamp());
    if (next === this.current) return;
    this.set(next);
    this.keep();
  }
  /**
   * Drops the entries of steps that are gone, keeping them for an Undo that
   * brings those steps back. `identityOf` names each step as it was (its
   * definition), so only the same step gets them back.
   */
  prune(
    exists: (id: string) => boolean,
    identityOf: (stepId: string) => string | undefined = () => undefined,
  ): string[] {
    const before = this.current;
    const { data, removed } = pruneEntries(before, exists, this.stamp());
    if (!removed.length) return [];
    // Kept for an Undo that brings the steps back (the toast's or the toolbar's).
    const left = new Set(entriesOf(data).map(({ path }) => path));
    for (const { path, entry } of entriesOf(before))
      if (!left.has(path)) {
        const at = locate(path);
        const key = at && "key" in at ? at.key : null;
        const step = key ? ownerOf(key, entry) : "";
        this.deleted.set(path, { entry, step: identityOf(step) });
      }
    this.set(data);
    this.keep();
    return removed;
  }
  /**
   * Steps came back (an Undo of their deletion, a Redo of their insertion):
   * the entries their deletion took return, when the step is the same as it
   * was (`identityOf`) and nothing was set there since. A kept entry stays
   * kept until it is back: another step with the ID now leaves it for a later
   * Undo, and a change made during the host's check is met by trying again
   * against the data of now. What comes back is checked as any change is; one
   * refused (a value now secret) stays out. Returns the pointers brought back.
   */
  async revive(
    exists: (id: string) => boolean,
    identityOf: (stepId: string) => string | undefined = () => undefined,
  ): Promise<string[]> {
    const opening = this.opened;
    for (let attempt = 0; attempt < 5; attempt++) {
      if (opening !== this.opened) return [];
      let next = this.current;
      const pending: string[] = [];
      for (const [path, kept] of this.deleted) {
        const at = locate(path);
        const key = at && "key" in at ? at.key : null;
        const step = key ? ownerOf(key, kept.entry) : "";
        if (!key || !exists(step) || kept.step !== identityOf(step)) continue;
        // Set again since: the newer entry stays, and this one isn't needed.
        if (entryAt(next, path) !== undefined) {
          this.deleted.delete(path);
          continue;
        }
        next = withEntry(next, path, kept.entry);
        pending.push(path);
      }
      if (!pending.length) return [];
      const outcome = await this.change(
        { ...next, updatedAt: this.stamp() },
        pending,
      );
      if (outcome.ok) {
        for (const path of pending) this.deleted.delete(path);
        return pending;
      }
      // One refused (a value now secret): it stays out for good.
      if (outcome.pointer && pending.includes(outcome.pointer))
        this.deleted.delete(outcome.pointer);
      // Otherwise the data changed meanwhile: try again against it.
    }
    return [];
  }
  // --- the platform side (platform drafts) ---------------------------------
  /** The platform's document: it replaces this copy, except entries waiting for publishing. */
  syncFrom(document: StudioDocument | null): void {
    // The platform answered: a failed read's notice goes. A copy Studio
    // can't read says so with its own notice.
    if (this.readFailure) {
      this.readFailure = false;
      this.changedSinceFailure = false;
      this.version.update((value) => value + 1);
    }
    // Read, even when the platform holds none yet: saving may start.
    if (!document) {
      this.platformRead = true;
      return;
    }
    // Their copy replaces this one: what deleted steps held here is gone with it.
    this.deleted.clear();
    const reading = readTestData(document.document);
    // One Studio can't read is never saved over: its run entries would go.
    if (!reading.ok) {
      this.problem = UNREADABLE;
      return;
    }
    this.platformRead = true;
    let next = reading.data;
    for (const pointer of this.waiting) {
      const entry = entryAt(this.current, pointer);
      if (entry !== undefined) next = withEntry(next, pointer, entry);
    }
    // What the platform won't save for this account stays for the session.
    for (const { path, entry } of entriesOf(this.current))
      if (this.unreadableRun(entry)) next = withEntry(next, path, entry);
    this.platformRevision = document.revision;
    this.set(next);
    this.keep();
  }
  /**
   * What the platform receives: the document without the entries kept on
   * this computer, and without data from runs this account can't read,
   * which the platform would refuse the whole save for.
   */
  toPlatform(): { document: StudioTestData; localOnly: string[] } {
    let document = this.withoutKeptFailures(this.current);
    const localOnly = [...this.waiting].filter(
      (pointer) => entryAt(document, pointer) !== undefined,
    );
    for (const pointer of localOnly)
      document = withEntry(document, pointer, undefined);
    for (const { path, entry } of entriesOf(document))
      if (this.unreadableRun(entry))
        document = withEntry(document, path, undefined);
    return { document, localOnly };
  }
  /**
   * The platform refused simulated failures and took the same save without
   * them: they stay in this session only, sent nowhere and kept nowhere, and
   * go when another account, environment or workflow opens.
   */
  keepFailuresInSession(): void {
    this.failuresKept = true;
    this.version.update((value) => value + 1);
    if (this.key) this.write();
  }
  failuresInSession(): boolean {
    this.version();
    return this.failuresKept;
  }
  private withoutKeptFailures(data: StudioTestData): StudioTestData {
    if (!this.failuresKept || !data.errors) return data;
    const { errors: _, ...rest } = data;
    return rest;
  }
  /** Entries the platform can't classify yet ("Kept on this computer until the action is published"). */
  markLocalOnly(paths: readonly string[]): void {
    for (const path of paths) this.waiting.add(path);
    this.keepWaiting();
    this.version.update((value) => value + 1);
  }
  /** Publishing made them classifiable: the next save sends them. */
  releaseLocalOnly(): void {
    if (!this.waiting.size) return;
    this.waiting.clear();
    this.keepWaiting();
    this.version.update((value) => value + 1);
  }
  localOnly(): ReadonlySet<string> {
    return this.waiting;
  }
  /** Entries the platform refused as secret: removed from this copy and every copy on this computer, now. */
  async dropSecret(paths: readonly string[]): Promise<void> {
    let next = this.current;
    for (const path of paths) {
      next = withEntry(next, path, undefined);
      this.waiting.delete(path);
    }
    this.set(next);
    this.keepWaiting();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.write();
    await this.writing;
  }
  revision(): number | undefined {
    return this.platformRevision;
  }
  /** After a save on the platform: the revision the next save names. */
  savedOnPlatform(revision: number): void {
    this.platformRevision = revision;
  }
  private keepWaiting(): void {
    const key = this.waitingKey;
    if (!key) return;
    // One from a run lasts this session only: the copy doesn't hold it.
    const list = [...this.waiting]
      .filter((pointer) => !runDerived(entryAt(this.current, pointer)))
      .sort();
    this.writing = this.writing.then(async () => {
      if (this.forgotten.has(key)) return;
      if (list.length) await this.host.backend.set(key, JSON.stringify(list));
      else await this.host.backend.remove(key);
    });
  }

  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
      this.write();
    }
    await this.writing;
  }

  private stamp(): string {
    return this.host.now().toISOString();
  }
  private set(data: StudioTestData): void {
    this.current = data;
    this.version.update((value) => value + 1);
  }
  private keep(): void {
    if (this.readFailure) this.changedSinceFailure = true;
    this.host.changed?.();
    if (!this.key) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.write();
    }, KEEP_MS);
  }
  /**
   * What this computer's copy holds: no failure kept for the session, no
   * entry from a run of a platform draft, and no agent's entry from a run of
   * a local draft. The same document when nothing is left out.
   */
  private copyOf(
    data: StudioTestData,
    { keepUnknown = false }: { keepUnknown?: boolean } = {},
  ): StudioTestData {
    const kept = this.withoutKeptFailures(data);
    if (this.where.kind === "connected")
      return withoutRunData(kept, kept.updatedAt);
    if (this.where.kind !== "local") return kept;
    let next = kept;
    for (const { path, entry } of entriesOf(kept)) {
      if (!runDerived(entry)) continue;
      const agent = this.agentRunEntry(path, entry);
      if (agent || (agent === undefined && !keepUnknown))
        next = withEntry(next, path, undefined);
    }
    return next;
  }
  /**
   * Whether the entry at `pointer` is an AI agent's: an agent step's own, or
   * the test output of a called workflow's step that is an agent. Undefined
   * for a called workflow's step Studio can't tell is not one (yet).
   */
  private agentRunEntry(pointer: string, entry: unknown): boolean | undefined {
    const at = locate(pointer);
    if (!at || !("key" in at)) return false;
    if ("reference" in at)
      return this.host.calleeIsAgent?.(at.reference, instanceStep(at.key));
    const isAgent = this.host.isAgent;
    return !!isAgent && isAgent(ownerOf(at.key, entry));
  }
  /** The pointers of entries from a run whose called step Studio can't tell yet. */
  private unknownRunEntries(data: StudioTestData): string[] {
    return entriesOf(data)
      .filter(
        ({ path, entry }) =>
          runDerived(entry) && this.agentRunEntry(path, entry) === undefined,
      )
      .map(({ path }) => path);
  }
  /**
   * Waits, at most 3 s, for what tells which called steps are agents, when
   * the copy `raw` of a draft on this computer holds an entry from a run for
   * one Studio can't tell yet.
   */
  private async readCallees(
    place: TestDataPlace,
    raw: string | null,
  ): Promise<void> {
    const read = this.host.calleesRead;
    if (!read || place.kind !== "local" || raw === null) return;
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    const reading = readTestData(parsed);
    if (!reading.ok || !this.unknownRunEntries(reading.data).length) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      read().catch(() => undefined),
      new Promise((done) => (timer = setTimeout(done, CALLEES_WAIT_MS))),
    ]).finally(() => clearTimeout(timer));
  }
  private write(): void {
    const key = this.key;
    const data = this.copyOf(this.current);
    if (!key) return;
    this.writing = this.writing.then(async () => {
      if (this.forgotten.has(key)) return;
      await this.host.backend.set(key, JSON.stringify(data));
    });
    this.writeWhenKnown();
  }
  /**
   * Entries left off this computer's copy only because Studio couldn't yet
   * tell whether their called step is an agent: once it can, the copy is
   * written again, so an entry that is no agent's lands there.
   */
  private writeWhenKnown(): void {
    const read = this.host.calleesRead;
    if (!read || this.where.kind !== "local" || this.rereading) return;
    const unknown = this.unknownRunEntries(this.current);
    if (!unknown.length) return;
    const opening = this.opened;
    this.rereading = true;
    void read()
      .catch(() => undefined)
      .then(() => {
        this.rereading = false;
        if (opening !== this.opened) return;
        const known = unknown.some((path) => {
          const entry = entryAt(this.current, path);
          return (
            runDerived(entry) && this.agentRunEntry(path, entry) !== undefined
          );
        });
        if (known) {
          this.write();
          this.version.update((value) => value + 1);
        }
      });
  }
}
