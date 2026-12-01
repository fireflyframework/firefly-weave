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
// What the Add a step panel reads from the target once per workspace: the
// language manifest (the features it runs, and what Studio can't edit yet).
// Connected, the platform's `language.read`; locally, the Studio host's copy.
// Connected, also the installed apps, kept per platform, account and
// workspace. A read that fails is tried again the next time the panel opens.
// An agent's tool panel says what the project's action list read answered.
import type { StudioApi } from "../../api";
import type { ToolPanelSource } from "../agents/tool-panel";
import type { AddStepHost } from "./add-step-host";
import type { CatalogState, ConnectorInfo, LanguageTarget } from "./entries";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const records = (value: unknown) =>
  Array.isArray(value) ? value.filter(isRecord) : [];

/**
 * What an agent's tool panel says of the project's actions. A 403 from the
 * platform's action list means this account can't read them, as a missing
 * catalog.read does: reading again can't succeed until someone gives the
 * account access, so the panel shows that, not a failed read with Try again.
 */
export function toolCatalogStatus(
  status: ToolPanelSource["status"],
  catalogError: { readonly status: number } | null,
): ToolPanelSource["status"] {
  return status === "error" && catalogError?.status === 403
    ? "forbidden"
    : status;
}

/**
 * What the panel's Actions part says of the project's published actions. A
 * 403 from the action list is no access, as the tool panel says it: Try
 * again can't succeed until someone gives the account access.
 */
export function actionCatalogState(
  host: Pick<
    AddStepHost,
    "profile" | "identity" | "can" | "catalogState" | "catalogError"
  >,
): CatalogState {
  if (!host.profile) return "offline";
  if (!host.identity) return "loading";
  if (!host.can("catalog.read") || host.catalogError?.status === 403)
    return "forbidden";
  if (host.catalogState === "error") return "error";
  return host.catalogState === "ready" ? "ready" : "loading";
}

/** The panel's view of a language manifest; null when the value isn't one. */
export function languageTarget(manifest: unknown): LanguageTarget | null {
  if (!isRecord(manifest) || !Array.isArray(manifest["features"])) return null;
  const pending = new Set<string>();
  for (const kind of records(manifest["step_kinds"]))
    if (kind["studio"] === "pending" && typeof kind["kind"] === "string")
      pending.add(kind["kind"]);
  for (const field of records(manifest["workflow_fields"]))
    if (field["studio"] === "pending" && typeof field["name"] === "string")
      pending.add(field["name"]);
  return {
    features: manifest["features"].filter(
      (item: unknown): item is string => typeof item === "string",
    ),
    pending,
  };
}

const languages = new Map<string, Promise<LanguageTarget | null>>();

export function loadLanguage(
  api: StudioApi,
  connected: boolean,
): Promise<LanguageTarget | null> {
  const key = connected ? api.project : "local";
  let pending = languages.get(key);
  if (!pending) {
    pending = api
      .request<unknown>(
        connected ? `${api.project}/language` : "/studio/contracts/language",
      )
      .then(languageTarget, () => null);
    languages.set(key, pending);
    void pending.then((target) => {
      if (!target) languages.delete(key);
    });
  }
  return pending;
}

/** One page of `connector_descriptors.list`; null when the answer isn't one. */
export function connectorPage(
  body: unknown,
): { items: ConnectorInfo[]; next: string | null } | null {
  if (!isRecord(body) || !Array.isArray(body["items"])) return null;
  return {
    items: records(body["items"]).flatMap((item) =>
      typeof item["adapter"] === "string" &&
      typeof item["reference"] === "string"
        ? [{ adapter: item["adapter"], reference: item["reference"] }]
        : [],
    ),
    next: typeof body["next_cursor"] === "string" ? body["next_cursor"] : null,
  };
}

const apps = new Map<string, Promise<ConnectorInfo[] | null>>();
/** Separates a scope's parts; never in a platform's name. */
const PART = "\u0000";

/**
 * Whose installed apps a list is: the saved platform, the signed-in account
 * and the workspace. Two platforms, or two accounts, never share one.
 */
export function catalogScope(
  profile: { name: string } | null,
  identity: unknown,
  api: Pick<StudioApi, "project">,
): string {
  const principal =
    isRecord(identity) && typeof identity["principal_id"] === "string"
      ? identity["principal_id"]
      : "";
  return [profile?.name ?? "", principal, api.project].join(PART);
}

/** Forgets the installed apps of one platform (on sign-out or removal), or of all. */
export function forgetCatalog(platform?: string) {
  for (const key of [...apps.keys()])
    if (platform === undefined || key.startsWith(platform + PART))
      apps.delete(key);
}

const forbidden = (error: unknown) =>
  !!error &&
  typeof error === "object" &&
  (error as { status?: unknown }).status === 403;

/**
 * The installed apps, up to ten pages; null when they can't be read. A read
 * the account may not make is not sent again until the platform signs out
 * or the page reloads; any other failure is tried again next time.
 */
export function loadConnectors(
  api: StudioApi,
  scope: string,
): Promise<ConnectorInfo[] | null> {
  let pending = apps.get(scope);
  if (!pending) {
    let keep = false;
    pending = (async (): Promise<ConnectorInfo[] | null> => {
      const found: ConnectorInfo[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 10; page++) {
        const parsed = connectorPage(
          await api.page("connector-descriptors", false, cursor),
        );
        if (!parsed) return null;
        found.push(...parsed.items);
        if (!parsed.next) return found;
        cursor = parsed.next;
      }
      return found;
    })().catch((error: unknown) => {
      keep = forbidden(error);
      return null;
    });
    apps.set(scope, pending);
    void pending.then((list) => {
      if (!list && !keep && apps.get(scope) === pending) apps.delete(scope);
    });
  }
  return pending;
}
