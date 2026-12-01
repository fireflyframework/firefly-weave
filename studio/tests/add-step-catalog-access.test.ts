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
// What Add a step's Actions part says when the platform answers the
// project's action list: a 403 is no access, as a missing catalog.read is,
// never a failed read with Try again; any other failure keeps Try again.
import "@angular/compiler";
import { describe, expect, it } from "vitest";
import { actionCatalogState } from "../src/app/editor/add-step/catalog-sources";
import {
  buildCatalog,
  type CatalogState,
} from "../src/app/editor/add-step/entries";
import { catalogInput, viewLabels } from "./add-step-fixtures";

/** The HTTP app's view, where the panel lists the project's published actions. */
const httpView = (state: CatalogState) => {
  const catalog = buildCatalog(catalogInput({ catalog: state }));
  return {
    note: catalog.views.get("app:weave-http")?.note,
    labels: viewLabels(catalog, "app:weave-http"),
  };
};

/** A signed-in account that may read the catalog, whose last read of it failed with `status`. */
const host = (status: number, canRead = true) => ({
  profile: { name: "acme" } as never,
  identity: { principal_id: "p-1" },
  can: (capability: string) => capability !== "catalog.read" || canRead,
  catalogState: "error" as const,
  catalogError: { status },
});

describe("the Actions part of Add a step after the platform answers the action list", () => {
  it("says the account can't read the actions when the platform answers 403, with no Try again", () => {
    const shown = httpView(actionCatalogState(host(403)));
    expect(shown.note).toBe(
      "Your account can't read the published actions in this workspace.",
    );
    expect(shown.labels).not.toContain("Try again");
  });

  it("keeps Try again for a read that failed another way", () => {
    for (const status of [0, 500, 503]) {
      const shown = httpView(actionCatalogState(host(status)));
      expect(shown.note).toBe("Published actions couldn't be loaded.");
      expect(shown.labels).toContain("Try again");
    }
  });

  it("says no access for an account without catalog.read, whatever the read answered", () => {
    expect(actionCatalogState(host(500, false))).toBe("forbidden");
  });
});
