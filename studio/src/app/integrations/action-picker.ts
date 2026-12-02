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
// Published actions as Add a step and an agent's tools list them: an entry
// from a catalog row and, once loaded, its contract; semantic version order;
// and the newest version of each action name.

/** One published action version, enriched from its contract when loaded. */
export interface ActionPickerItem {
  id?: string;
  name: string;
  version: string;
  description?: string;
  /** implementation.uses of a connector action, for example weave-http@2.0.0. */
  connector?: string;
  /** taskType@taskVersion of a worker action. */
  worker?: string;
  /** What it calls: "GET /v1/pets/{petId}", or the connector's action name. */
  operation?: string;
  sideEffect?: "read_only" | "idempotent" | "non_idempotent";
}

const text = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/**
 * Picker entry from a definitions.list row plus, when the host has it, the
 * exported Action document. Retired or unreadable rows return null.
 */
export function actionPickerItem(
  row: Record<string, unknown>,
  document?: Record<string, unknown> | null,
): ActionPickerItem | null {
  const name = text(row["name"]);
  const version = text(row["version"]);
  if (!name || !version || row["retired"] || row["unavailable"]) return null;
  const item: ActionPickerItem = { name, version };
  const id = text(row["id"]);
  if (id) item.id = id;
  const spec = record(record(document)["spec"]);
  const implementation = record(spec["implementation"]);
  const description =
    text(record(spec["inputSchema"])["description"]) ??
    text(record(spec["outputSchema"])["description"]);
  if (description) item.description = description;
  if (implementation["kind"] === "connector") {
    const uses = text(implementation["uses"]);
    if (uses) item.connector = uses;
    const config = record(implementation["config"]);
    const method = text(config["method"]);
    const path = text(config["path"]);
    const action = text(implementation["action"]);
    if (method && path) item.operation = `${method} ${path}`;
    else if (action) item.operation = action;
  } else if (implementation["kind"] === "worker") {
    const task = text(implementation["taskType"]);
    const taskVersion = text(implementation["taskVersion"]);
    if (task) item.worker = taskVersion ? `${task}@${taskVersion}` : task;
  }
  const sideEffect = spec["sideEffect"];
  if (
    sideEffect === "read_only" ||
    sideEffect === "idempotent" ||
    sideEffect === "non_idempotent"
  )
    item.sideEffect = sideEffect;
  const bound = text(record(spec["connection"])["connector"]);
  if (!item.connector && bound) item.connector = bound;
  return item;
}

/** Semantic version precedence; build labels do not make a release newer. */
export function compareActionVersions(a: string, b: string): number {
  const parts = (value: string) => {
    const [core, ...suffix] = value.split("+")[0].split("-");
    return {
      core: core.split("."),
      pre: suffix.join("-").split(".").filter(Boolean),
    };
  };
  const left = parts(a),
    right = parts(b);
  const numeric = (x: string, y: string) =>
    x.length - y.length || (x < y ? -1 : x > y ? 1 : 0);
  for (let i = 0; i < 3; i++) {
    const order = numeric(left.core[i] ?? "0", right.core[i] ?? "0");
    if (order) return order;
  }
  if (!left.pre.length || !right.pre.length)
    return left.pre.length ? -1 : right.pre.length ? 1 : 0;
  for (let i = 0; i < Math.max(left.pre.length, right.pre.length); i++) {
    const x = left.pre[i],
      y = right.pre[i];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    if (x === y) continue;
    const xn = /^\d+$/.test(x),
      yn = /^\d+$/.test(y);
    return xn && yn
      ? numeric(x, y)
      : xn !== yn
        ? xn
          ? -1
          : 1
        : x < y
          ? -1
          : 1;
  }
  return 0;
}

/** The newest version of each action name, stable versions before prereleases. */
export function latestActions(
  items: readonly ActionPickerItem[],
): ActionPickerItem[] {
  const latest = new Map<string, ActionPickerItem>();
  for (const item of items) {
    const current = latest.get(item.name);
    const stable = !item.version.split("+")[0].includes("-");
    const currentStable =
      current && !current.version.split("+")[0].includes("-");
    if (
      !current ||
      (stable && !currentStable) ||
      (stable === currentStable &&
        compareActionVersions(item.version, current.version) > 0)
    )
      latest.set(item.name, item);
  }
  return [...latest.values()];
}
