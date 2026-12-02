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
import "@angular/compiler";
import { describe, expect, it } from "vitest";
import {
  actionPickerItem,
  latestActions,
} from "../src/app/integrations/action-picker";

describe("action picker entries", () => {
  it("reads the operation, connector and description from the exported contract", () => {
    const item = actionPickerItem(
      { id: "v1", name: "pets.get-pet", version: "1.0.0" },
      {
        spec: {
          implementation: {
            kind: "connector",
            uses: "weave-http@2.0.0",
            action: "read",
            config: { method: "GET", path: "/v1/pets/{petId}" },
          },
          inputSchema: { description: "Find one pet" },
        },
      },
    );
    expect(item).toEqual({
      id: "v1",
      name: "pets.get-pet",
      version: "1.0.0",
      connector: "weave-http@2.0.0",
      operation: "GET /v1/pets/{petId}",
      description: "Find one pet",
    });
    expect(
      actionPickerItem(
        { name: "billing.create-invoice", version: "2.0.0" },
        {
          spec: {
            implementation: {
              kind: "worker",
              taskType: "billing.invoice",
              taskVersion: "2.0.0",
            },
          },
        },
      ),
    ).toEqual({
      name: "billing.create-invoice",
      version: "2.0.0",
      worker: "billing.invoice@2.0.0",
    });
  });
  it("lists a row before its contract loads and skips retired or unreadable rows", () => {
    expect(actionPickerItem({ name: "a", version: "1.0.0" })).toEqual({
      name: "a",
      version: "1.0.0",
    });
    expect(
      actionPickerItem({ name: "a", version: "1.0.0", retired: true }),
    ).toBeNull();
    expect(actionPickerItem({ id: "x", unavailable: true })).toBeNull();
  });
});

it("keeps the latest stable semantic version of each name", () => {
  const versions = ["3.0.0", "2.0.0", "3.1.0-rc.1", "3.1.0", "3.10.0", "3.2.0"];
  const actions = versions.map((version) => ({ name: "erp.lookup", version }));
  expect(latestActions(actions).map((item) => item.version)).toEqual([
    "3.10.0",
  ]);
});

it("reads worker connection and side-effect metadata for action grouping", () => {
  const item = actionPickerItem(
    { name: "crm.update", version: "1.0.0" },
    {
      spec: {
        implementation: {
          kind: "worker",
          taskType: "crm.update",
          taskVersion: "1.0.0",
        },
        connection: { connector: "salesforce@1.0.0" },
        sideEffect: "non_idempotent",
      },
    },
  );
  expect(item?.connector).toBe("salesforce@1.0.0");
  expect(item?.sideEffect).toBe("non_idempotent");
});
