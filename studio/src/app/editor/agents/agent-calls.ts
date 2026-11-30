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
// The calls of an AI agent's saved turns. A tool's result belongs to its
// call, so it is pinned under the call's key (`support#1.1`: turn 1, call 1),
// stamped with the call's own fingerprints, and out of date on the call's
// row, never on the agent's tile. Editing the turns renumbers the calls, so
// the same change moves or drops their pins and review answers: one Undo
// takes back both. DOM-free.
import type { Step } from "../../model";
import type { Json, StaleReason } from "../ndv/registry";
import {
  fingerprint,
  staleReason,
  type StepFingerprints,
} from "../state/fingerprints";
import { instanceStep } from "../state/instance-keys";
import type { AiTurnsEntry, StudioTestData } from "../state/test-data";
import { toolsOf } from "./agent-slots";
import { toolTarget } from "./agent-tools";

type Record_ = Record<string, unknown>;
const isRecord = (value: unknown): value is Record_ =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** One call of an agent: the agent's key (its loop items included), its turn and its place in the turn, from 1. */
export interface CallAt {
  agent: string;
  turn: number;
  call: number;
}
/** A saved call: what the model asked a tool for. */
export interface SavedCall {
  name: string;
  arguments: Json;
}

const CALL_KEY = /^([^#~]+)#([1-9][0-9]{0,3})\.([1-9][0-9]{0,3})$/;
const REVIEW = ".review";

/** The call a key names (`support#2.1`, `support[3]#1.1`); null for any other key. */
export function callOf(key: string): CallAt | null {
  const match = CALL_KEY.exec(key);
  return match
    ? { agent: match[1]!, turn: Number(match[2]), call: Number(match[3]) }
    : null;
}
export const callKey = (agent: string, turn: number, call: number): string =>
  `${agent}#${turn}.${call}`;

/**
 * The fingerprints a call's pinned result is stamped with: its tool's name,
 * target kind, connection and fixed fields (settings); the target's
 * reference, or a person tool's question and answer forms (contract); and
 * the saved call's name and arguments (what it reads).
 */
export function callPrints(tool: Record_, saved: SavedCall): StepFingerprints {
  const target = toolTarget(tool);
  const config = fingerprint({
    name: tool["name"] ?? null,
    target,
    connection: tool["connection"] ?? null,
    fixed: tool["fixed"] ?? null,
  } as Json);
  const human = isRecord(tool["human"]) ? tool["human"] : {};
  const contract = fingerprint(
    (target === "human"
      ? {
          questionSchema: human["questionSchema"] ?? null,
          formSchema: human["formSchema"] ?? null,
        }
      : target
        ? (tool[target] ?? null)
        : null) as Json,
  );
  const upstream = fingerprint({
    name: saved.name,
    arguments: saved.arguments ?? null,
  });
  return {
    config,
    contract,
    upstream,
    execution: fingerprint([config, contract, upstream]),
  };
}

/** The saved call at a call's place: in the agent's own turns, else the step's for every item. */
export function savedCall(data: StudioTestData, at: CallAt): SavedCall | null {
  const turns = data.aiTurns ?? {};
  const entry = turns[at.agent] ?? turns[instanceStep(at.agent)];
  const calls = entry?.turns[at.turn - 1]?.["toolCalls"];
  const found = Array.isArray(calls) ? calls[at.call - 1] : undefined;
  return isRecord(found) && typeof found["name"] === "string"
    ? { name: found["name"], arguments: (found["arguments"] ?? null) as Json }
    : null;
}

/**
 * Whether the pin of one call of `step` is out of date, and why: its tool's
 * settings first, then its target, then the saved call. A call the saved
 * turns no longer hold, or whose tool is gone, reads as changed settings.
 * Null when the key holds no call pin.
 */
export function callPinStale(
  data: StudioTestData,
  step: Step,
  key: string,
): StaleReason | null {
  const at = callOf(key);
  const pin = data.pins?.[key];
  if (!at || !pin) return null;
  const saved = savedCall(data, at);
  const tool =
    saved && toolsOf(step).find((item) => item["name"] === saved.name);
  return staleReason(pin, tool && saved ? callPrints(tool, saved) : undefined);
}

/** One edit of an agent's saved turns; places count from 0. */
export type TurnsEdit =
  | { op: "insertTurn"; at: number; turn: { [key: string]: Json } }
  | { op: "removeTurn"; at: number }
  | { op: "moveTurn"; from: number; to: number }
  | { op: "insertCall"; turn: number; at: number; call: SavedCall }
  | { op: "removeCall"; turn: number; at: number }
  | { op: "moveCall"; turn: number; from: number; to: number };

/** A turn as the edit sees it: the turn, and for each of its calls the place it had before ("2.1"), or null for a new one. */
interface Placed {
  turn: { [key: string]: Json };
  calls: (string | null)[];
}
const callsIn = (turn: { [key: string]: Json }): Json[] =>
  Array.isArray(turn["toolCalls"]) ? (turn["toolCalls"] as Json[]) : [];
const within = (index: number, length: number) =>
  Number.isInteger(index) && index >= 0 && index < length;
/** A copy of `items` with `count` items from `at` replaced by `added`. */
function spliced<T>(items: T[], at: number, count: number, ...added: T[]): T[] {
  const next = [...items];
  next.splice(at, count, ...added);
  return next;
}
function moved<T>(items: T[], from: number, to: number): T[] {
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}

/** The turns after the edit, each with its calls' earlier places; null when the edit doesn't apply. */
function edited(turns: Placed[], edit: TurnsEdit): Placed[] | null {
  switch (edit.op) {
    case "insertTurn":
      if (!within(edit.at, turns.length + 1)) return null;
      return [
        ...turns.slice(0, edit.at),
        { turn: edit.turn, calls: callsIn(edit.turn).map(() => null) },
        ...turns.slice(edit.at),
      ];
    case "removeTurn":
      return within(edit.at, turns.length)
        ? turns.filter((_, index) => index !== edit.at)
        : null;
    case "moveTurn":
      return within(edit.from, turns.length) &&
        within(edit.to, turns.length) &&
        edit.from !== edit.to
        ? moved(turns, edit.from, edit.to)
        : null;
    default: {
      const placed = turns[edit.turn];
      if (!placed || !Array.isArray(placed.turn["toolCalls"])) return null;
      const calls = callsIn(placed.turn);
      let next: { calls: Json[]; places: (string | null)[] };
      if (edit.op === "insertCall") {
        if (!within(edit.at, calls.length + 1)) return null;
        next = {
          calls: spliced(calls, edit.at, 0, edit.call as unknown as Json),
          places: spliced(placed.calls, edit.at, 0, null),
        };
      } else if (edit.op === "removeCall") {
        if (!within(edit.at, calls.length)) return null;
        next = {
          calls: spliced(calls, edit.at, 1),
          places: spliced(placed.calls, edit.at, 1),
        };
      } else {
        if (
          !within(edit.from, calls.length) ||
          !within(edit.to, calls.length) ||
          edit.from === edit.to
        )
          return null;
        next = {
          calls: moved(calls, edit.from, edit.to),
          places: moved(placed.calls, edit.from, edit.to),
        };
      }
      // A turn of calls has one call at least: removing its last removes it.
      if (!next.calls.length)
        return turns.filter((_, index) => index !== edit.turn);
      return turns.map((item, index) =>
        index === edit.turn
          ? {
              turn: { ...placed.turn, toolCalls: next.calls },
              calls: next.places,
            }
          : item,
      );
    }
  }
}

/**
 * Whether the calls at `owner` (`support`, or an item `support[2]`) run the
 * saved turns at `agent`: its own, and when `agent` is the step's, every
 * item's that has none of its own (`savedCall`). An edit of those turns moves
 * their calls' pins and review answers with them.
 */
export function runsTurnsOf(
  data: StudioTestData,
  agent: string,
  owner: string,
): boolean {
  return (
    owner === agent ||
    (agent === instanceStep(agent) &&
      instanceStep(owner) === agent &&
      !Object.hasOwn(data.aiTurns ?? {}, owner))
  );
}

/**
 * The test data after one edit of the saved turns at `agent` (an agent's
 * key, `support` or `support[2]`), in one change: the turns, and the pins
 * and review answers of their calls under their new keys, also those of
 * every item that runs the step's turns for want of its own. A call that is
 * gone takes its pin and its review answer with it. The entry keeps where it
 * came from (a run stays a run). Unchanged when the edit doesn't apply.
 */
export function editTurns(
  data: StudioTestData,
  agent: string,
  edit: TurnsEdit,
  now: string,
): StudioTestData {
  const entry = data.aiTurns?.[agent];
  if (!entry) return data;
  const placed: Placed[] = entry.turns.map((turn, index) => ({
    turn,
    calls: callsIn(turn).map((_, call) => `${index + 1}.${call + 1}`),
  }));
  const after = edited(placed, edit);
  if (!after) return data;
  // Where each call that stays goes: its earlier place to its new one.
  const places = new Map<string, string>();
  after.forEach((item, index) =>
    item.calls.forEach((place, call) => {
      if (place) places.set(place, `${index + 1}.${call + 1}`);
    }),
  );
  const follows = (owner: string) => runsTurnsOf(data, agent, owner);
  const rekeyed = <T>(
    entries: Record<string, T> | undefined,
    suffix: string,
  ): Record<string, T> | undefined => {
    if (!entries) return entries;
    const next: Record<string, T> = {};
    for (const [key, value] of Object.entries(entries)) {
      const at = key.endsWith(suffix)
        ? callOf(key.slice(0, key.length - suffix.length))
        : null;
      if (!at || !follows(at.agent)) {
        next[key] = value;
        continue;
      }
      const place = places.get(`${at.turn}.${at.call}`);
      if (place) next[`${at.agent}#${place}${suffix}`] = value;
    }
    return next;
  };
  const turns: AiTurnsEntry = {
    ...entry,
    turns: after.map((item) => item.turn),
  };
  const next: StudioTestData = {
    ...data,
    updatedAt: now,
    aiTurns: { ...data.aiTurns, [agent]: turns },
  };
  const pins = rekeyed(data.pins, "");
  const humans = rekeyed(data.humans, REVIEW);
  if (pins) next.pins = pins;
  if (humans) next.humans = humans;
  if (pins && !Object.keys(pins).length) delete next.pins;
  if (humans && !Object.keys(humans).length) delete next.humans;
  return next;
}
