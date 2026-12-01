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
// Operate's reads of runs and logs name the person Studio knows is signed
// in, so a search or key one person typed is never answered in the next
// person's session: the platform refuses a read made for someone else.
import { describe, expect, it } from "vitest";
import {
  principalChanged,
  readsFor,
  typedKeys,
} from "../src/app/operate/runs/person-scope";
import { ApiError } from "../src/app/api";

const JANE = "7f9c2b1e-1111-4222-8333-444455556666";

function api(
  environment = "/studio/api/api/v1/tenants/t/projects/p/environments/e",
) {
  const sent: {
    path: string;
    method: string;
    headers: Record<string, string>;
  }[] = [];
  return {
    sent,
    value: {
      get environment() {
        if (!environment) throw Error("No environment");
        return environment;
      },
      request: async <T>(
        path: string,
        method = "GET",
        _body?: unknown,
        headers: Record<string, string> = {},
      ) => {
        sent.push({ path, method, headers });
        return { items: [] } as T;
      },
    },
  };
}

describe("reads made for the person Studio knows", () => {
  it("name that person on every read, in the environment of now", async () => {
    const { sent, value } = api();
    const reads = readsFor(value, { principal_id: JANE })!;
    expect(reads.environment).toBe(value.environment);
    await reads.request(`${reads.environment}/execution-logs?contains=jane`);
    expect(sent).toEqual([
      {
        path: `${value.environment}/execution-logs?contains=jane`,
        method: "GET",
        headers: { "X-Weave-Principal": JANE },
      },
    ]);
  });

  it("aren't made while Studio doesn't know who is signed in", () => {
    const { value } = api();
    expect(readsFor(value, null)).toBeNull();
    expect(readsFor(value, { principal_id: "" })).toBeNull();
    expect(readsFor(value, { kind: "human" })).toBeNull();
  });

  it("say an unknown environment as the platform's reads do", () => {
    const { value } = api("");
    const reads = readsFor(value, { principal_id: JANE })!;
    expect(() => reads.environment).toThrow("No environment");
  });

  it("tell a query with keys a person typed from one without", () => {
    expect(typedKeys({ business_key: "INV-1" })).toBe(true);
    expect(typedKeys({ correlation_key: "order-7" })).toBe(true);
    expect(typedKeys({ business_key: "", correlation_key: "" })).toBe(false);
    expect(typedKeys({})).toBe(false);
  });

  it("know the platform's refusal of a read made for someone else", () => {
    expect(
      principalChanged(
        new ApiError(409, {
          code: "WV-PRINCIPAL-CHANGED",
          message:
            "This request was made for another person; nothing was changed.",
        }),
      ),
    ).toBe(true);
    expect(principalChanged(new ApiError(409, { code: "WV-CONFLICT" }))).toBe(
      false,
    );
    expect(principalChanged(new Error("offline"))).toBe(false);
  });
});
