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
// Which change of an Operate page's scope (scopeKeyOf: the environment, the
// person and whether their sign-in ended) keeps what the person typed, and
// the reads that carry it, made for that person only.
import { describeError } from "../../errors";
import type { RunViewsApi } from "../run-contracts";

/** The header naming the person a request is made for; the platform refuses it for anyone else. */
const PRINCIPAL_HEADER = "X-Weave-Principal";

/** What the reads need of Studio's connection to the platform. */
export interface PlatformReads {
  readonly environment: string;
  request<T>(
    path: string,
    method?: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<T>;
}

/**
 * The platform's run views, each read naming the person Studio knows is
 * signed in. The host may hold another person's sign-in before Studio has
 * read who it is (a sign-in finished in the browser): the platform then
 * refuses the read (WV-PRINCIPAL-CHANGED) and answers nothing, so a search
 * or key typed for one person is never answered for the next. Null while
 * Studio doesn't know who is signed in: what was typed isn't sent then.
 */
export function readsFor(
  api: PlatformReads,
  identity: unknown,
): RunViewsApi | null {
  const principal =
    identity && typeof identity === "object"
      ? (identity as { principal_id?: unknown }).principal_id
      : undefined;
  if (typeof principal !== "string" || !principal) return null;
  return {
    // Read when used: it throws while the platform has no environment.
    get environment() {
      return api.environment;
    },
    request: <T>(path: string) =>
      api.request<T>(path, "GET", undefined, {
        [PRINCIPAL_HEADER]: principal,
      }),
  };
}

/** Whether a query of runs carries keys a person typed (business or correlation key). */
export const typedKeys = (query: {
  business_key?: string;
  correlation_key?: string;
}): boolean => !!(query.business_key || query.correlation_key);

/** The platform refused a request made for another person than the one signed in now. */
export const principalChanged = (error: unknown): boolean =>
  describeError(error).code === "WV-PRINCIPAL-CHANGED";

/**
 * Whether only the person behind the same platform, environment and sign-in
 * became known. A page reads before Studio knows them, with the same session,
 * so nothing read or typed belongs to anyone else; any other change of scope
 * does.
 */
export function personLearned(before: string, after: string): boolean {
  if (!before) return false;
  const [environment, person, ended] = JSON.parse(before) as unknown[];
  const [nextEnvironment, nextPerson, nextEnded] = JSON.parse(
    after,
  ) as unknown[];
  return (
    person === null &&
    nextPerson !== null &&
    environment === nextEnvironment &&
    ended === nextEnded
  );
}
