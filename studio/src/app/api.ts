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
import { describeResponse, PlainError } from "./errors";
export interface Profile {
  name: string;
  baseUrl: string;
  tenantId: string | null;
  projectId: string | null;
  environmentId: string | null;
}
export interface Session {
  paired: boolean;
  csrfToken?: string;
  version: string;
  mode: "offline" | "connected";
  profile: Profile | null;
  connection?: { configured?: boolean; login_supported?: boolean };
}
export interface Diagnostic {
  message: string;
  code?: string;
  severity?: string;
  [key: string]: unknown;
}
export interface Validation {
  validationOk: boolean;
  errorCount: number;
  diagnostics: Diagnostic[];
  partial?: boolean;
  artifact?: unknown;
}
export interface ProfileValidation {
  valid: boolean;
  issues: { path: (string | number)[]; message: string }[];
}
export class ApiError extends Error {
  readonly plain: PlainError;
  /**
   * @param retryAfter the platform's `Retry-After` in seconds, when it sent
   * one as a number of seconds
   */
  constructor(
    public status: number,
    public detail: unknown,
    readonly retryAfter?: number,
  ) {
    const plain = describeResponse(status, detail);
    super(plain.message);
    this.plain = plain;
  }
  get code() {
    return this.plain.code;
  }
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Host/platform admission rejections: nothing ran, so a safe request may be sent again. */
const capacityCodes = new Set([
  "WV-OPERATION-CAPACITY",
  "WV-REQUEST-CAPACITY",
  "WV-STUDIO-BUSY",
]);
/** An admission refusal: nothing ran, and Studio sends a safe request again. */
export const capacityRefusal = (status: number, code: string) =>
  status === 429 && capacityCodes.has(code);
const capacityAttempts = 4;
/** The longest pause, in seconds, before a rejected request is sent again. */
const longestPause = 5;
/** `Retry-After` as a number of seconds; undefined when missing or written another way. */
const retryAfterSeconds = (header: string | null): number | undefined =>
  header !== null && /^\s*\d+(?:\.\d+)?\s*$/.test(header)
    ? Number(header)
    : undefined;
/** `Retry-After` in seconds, kept between a quarter second and the longest pause. */
const retryDelay = (header: string | null) => {
  const seconds = Number(header);
  return Number.isFinite(seconds) && header !== null && header.trim() !== ""
    ? Math.min(Math.max(seconds, 0.25), longestPause) * 1000
    : 1000;
};
/**
 * The platform refused a change before it ran: for capacity, or while it confirms
 * compatibility. It is sent again when it has no Retry-After, or one that falls
 * within one pause; a refusal that asks for a longer wait, or whose Retry-After
 * Studio can't read, stands at once, as the SDK's does.
 */
const replayable = (
  status: number,
  code: string,
  retryAfter: string | null,
) => {
  if (
    !capacityRefusal(status, code) &&
    !(status === 503 && code === "WV-COMPATIBILITY")
  )
    return false;
  if (retryAfter === null) return true;
  const seconds = retryAfterSeconds(retryAfter);
  return seconds !== undefined && seconds <= longestPause;
};
/**
 * A signal that aborts when `signal` does, or after `timeout` milliseconds.
 * `dispose` drops the timer and the listener once the request has its answer.
 */
function cancellable(
  signal: AbortSignal,
  timeout: number,
): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const follow = () => controller.abort(signal.reason);
  const timer = setTimeout(
    () =>
      controller.abort(
        new DOMException("The request took too long.", "TimeoutError"),
      ),
    timeout,
  );
  const dispose = () => {
    clearTimeout(timer);
    signal.removeEventListener("abort", follow);
  };
  controller.signal.addEventListener("abort", dispose, { once: true });
  if (signal.aborted) follow();
  else signal.addEventListener("abort", follow, { once: true });
  return { signal: controller.signal, dispose };
}

export class StudioApi {
  session: Session = {
    paired: false,
    version: "",
    mode: "offline",
    profile: null,
  };
  /** Called when the local host no longer recognizes this window's pairing. */
  onSessionEnded: (() => void) | null = null;
  /**
   * Who is signed in, and where, for a keyed change sent again after a
   * capacity pause: the host sends it for whoever is signed in by then.
   * `settled` waits for a sign-in check still out; `scope` names the person
   * and workspace right then. The shell sets it.
   */
  replayGuard: {
    settled: () => Promise<void>;
    scope: () => string;
  } | null = null;
  /**
   * The person Studio shows as signed in: every change sent to the platform
   * names them, and the platform refuses one that would run as someone else.
   * The shell sets it.
   */
  expectedPrincipal: (() => string | null) | null = null;
  /** Pauses before replaying a request the host or platform turned away for capacity. */
  wait = (milliseconds: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
  /** A pause that a cancel ends at once, so a canceled request is never sent again. */
  private pause(milliseconds: number, signal?: AbortSignal) {
    return this.untilCanceled(() => this.wait(milliseconds), signal);
  }
  /** Waits for `work`, or rejects at once when `signal` cancels first. */
  private async untilCanceled(work: () => Promise<void>, signal?: AbortSignal) {
    if (!signal) return work();
    signal.throwIfAborted();
    let stop = () => {};
    const canceled = new Promise<never>((_resolve, reject) => {
      stop = () => reject(signal.reason);
      signal.addEventListener("abort", stop, { once: true });
    });
    try {
      await Promise.race([work(), canceled]);
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }
  /**
   * Calls the paired local host. `timeout` (milliseconds) bounds the wait;
   * platform checks that reach a remote server or identity provider pass more.
   * `signal` lets the caller cancel (a model test); a canceled request is never
   * sent again.
   */
  async request<T>(
    path: string,
    method = "GET",
    body?: unknown,
    headers: Record<string, string> = {},
    timeout = 15000,
    signal?: AbortSignal,
  ): Promise<T> {
    if (!path.startsWith("/studio/") || path.startsWith("//"))
      throw Error("Studio requests must use the same-origin host boundary.");
    const h: Record<string, string> = { ...headers };
    if (body !== undefined) h["Content-Type"] = "application/json";
    if (method !== "GET" && this.session.csrfToken)
      h["X-Weave-CSRF"] = this.session.csrfToken;
    if (method !== "GET" && path.startsWith("/studio/api/")) {
      const principal = this.expectedPrincipal?.();
      if (principal && UUID.test(principal)) h["X-Weave-Principal"] = principal;
    }
    // A capacity or compatibility rejection means the host or platform did not admit the
    // request, so a read, or a change that carries an idempotency key, can be sent again.
    const keyed = method !== "GET" && "Idempotency-Key" in h;
    const safe = method === "GET" || keyed;
    // A change is sent again only for the person and workspace it was first sent for.
    const scope = keyed ? this.replayGuard?.scope() : undefined;
    for (let attempt = 1; ; attempt++) {
      const scoped = signal ? cancellable(signal, timeout) : null;
      let response: Response;
      let value: unknown;
      try {
        response = await fetch(path, {
          method,
          credentials: "same-origin",
          headers: h,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: scoped?.signal ?? AbortSignal.timeout(timeout),
        });
        const answer = response;
        value = await answer
          .json()
          .catch(() => ({ message: `HTTP ${answer.status}` }));
      } finally {
        scoped?.dispose();
      }
      if (response.ok) return value as T;
      const error = new ApiError(
        response.status,
        value,
        retryAfterSeconds(response.headers.get("Retry-After")),
      );
      if (
        safe &&
        attempt < capacityAttempts &&
        replayable(
          response.status,
          error.code,
          response.headers.get("Retry-After"),
        )
      ) {
        await this.pause(
          retryDelay(response.headers.get("Retry-After")),
          signal,
        );
        const guard = keyed ? this.replayGuard : null;
        if (guard) {
          await this.untilCanceled(() => guard.settled(), signal);
          // Nothing ran: the refusal stands, rather than a send as someone else.
          if (guard.scope() !== scope) throw error;
        }
        continue;
      }
      if (
        response.status === 401 &&
        error.code === "WV-STUDIO-SESSION" &&
        path !== "/studio/session"
      )
        this.onSessionEnded?.();
      throw error;
    }
  }
  /** Takes a session payload from a connection change, keeping this window's CSRF token. */
  adopt(session: Session | null | undefined) {
    if (!session || typeof session !== "object" || !("paired" in session))
      return this.session;
    return (this.session = {
      ...session,
      csrfToken: session.csrfToken ?? this.session.csrfToken,
    });
  }
  async pair(code?: string) {
    return (this.session = await this.request<Session>(
      "/studio/session",
      code === undefined ? "GET" : "POST",
      code === undefined ? undefined : { code },
    ));
  }
  get project() {
    const p = this.session.profile;
    if (!p?.tenantId || !p.projectId)
      throw Error("Choose an authorized workspace before this action.");
    return `/studio/api/api/v1/tenants/${encodeURIComponent(p.tenantId)}/projects/${encodeURIComponent(p.projectId)}`;
  }
  get environment() {
    const p = this.session.profile;
    if (!p) throw Error("Choose an environment.");
    if (!p.environmentId)
      throw Error("Choose an authorized environment before this action.");
    return `${this.project}/environments/${encodeURIComponent(p.environmentId)}`;
  }
  validate(source: string, format: string) {
    return this.request<Validation>("/studio/local/validate", "POST", {
      source,
      format,
    });
  }
  validateLlmProfile(profile: Record<string, unknown>) {
    return this.request<ProfileValidation>(
      "/studio/contracts/llm-profile/validate",
      "POST",
      profile,
    );
  }
  async page(
    collection: string,
    environment = false,
    cursor?: string,
    filters: Record<string, string> = {},
    limit = 50,
  ) {
    return this.request<{
      items: Record<string, unknown>[];
      next_cursor: string | null;
    }>(
      `${environment ? this.environment : this.project}/${collection}?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}${Object.entries(
        filters,
      )
        .filter(([, value]) => value)
        .map(
          ([key, value]) =>
            `&${encodeURIComponent(key)}=${encodeURIComponent(value)}`,
        )
        .join("")}`,
    );
  }
  mutate<T>(
    path: string,
    method: string,
    body: unknown,
    revision?: number,
    key: string = crypto.randomUUID(),
  ) {
    const headers: Record<string, string> = { "Idempotency-Key": key };
    if (revision !== undefined) headers["If-Match"] = `"${revision}"`;
    return this.request<T>(path, method, body, headers);
  }
}

/**
 * The environment Studio works in and who is signed in, right now; null
 * without an environment. The account is the person's, whatever a newer
 * sign-in check says they may do; one that couldn't be read is another.
 */
export function placeOf(
  api: Pick<StudioApi, "environment" | "expectedPrincipal">,
): string | null {
  try {
    return JSON.stringify([api.environment, api.expectedPrincipal?.() ?? null]);
  } catch {
    return null;
  }
}
