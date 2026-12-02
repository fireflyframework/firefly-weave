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
// An output Execute made from a run's data names no run: Edit output says
// it can't keep an edited copy, keeps nothing, and Cancel closes the editor.
// The repository's own host code answers Execute (localAuthoring).
import { expect, test, type Page } from "@playwright/test";
import { stringify } from "yaml";
import { executeButton, executions } from "./execute-po";
import { hasPython, localAuthoring } from "./local-authoring";
import {
  StepDetailsPage,
  withLanguageFeatures,
  withNewEditor,
  yamlFile,
} from "./step-details-po";
import { connected, defaultCatalog } from "./support";
import {
  banner,
  lookupContract,
  outputPane,
  PROJECT,
  TENANT,
} from "./test-data-po";

test.skip(
  !hasPython,
  "Execute runs on the Studio host's Python, not found here.",
);
test.use({ viewport: { width: 1440, height: 900 } });

const AT = "2026-10-20T10:00:00.000Z";
/** Called by order-intake, kept on this computer as a draft. */
const lookupCustomer = {
  apiVersion: "weave/v1alpha1",
  kind: "Workflow",
  metadata: { name: "lookup-customer", version: "0.1.0" },
  spec: {
    inputSchema: { type: "object" },
    outputSchema: {
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
    },
    callable: {},
    steps: [
      { id: "find", kind: "transform", value: { literal: { name: "Ada" } } },
    ],
    output: { ref: "/steps/find/output" },
  },
};
const orderIntake = {
  apiVersion: "weave/v1alpha1",
  kind: "Workflow",
  metadata: { name: "order-intake", version: "1.2.0" },
  spec: {
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    steps: [
      {
        id: "lookup",
        kind: "callWorkflow",
        uses: "lookup-customer@0.1.0",
        mode: "wait",
        with: { literal: {} },
      },
    ],
    output: { ref: "/steps/lookup/output" },
  },
};
/** order-intake's test input, copied from a run in an environment. */
const fromRun = JSON.stringify({
  schemaVersion: 1,
  kind: "weave.studio/testData",
  updatedAt: AT,
  input: {
    value: { customerId: "c-5" },
    source: "run",
    runId: "3f2a6c1e-0d5b-4a63-9c1f-2b7e8d9a0b11",
    runEnvironmentId: "9b1c2d3e-4f50-4a61-8b72-c3d4e5f60718",
  },
});

/** order-intake opened with its test data from a run, lookup-customer kept on this computer. */
async function open(page: Page) {
  await withNewEditor(page);
  await page.addInitScript((kept) => {
    if (localStorage.getItem("local:weave.localDrafts.v1")) return;
    localStorage.setItem(
      "local:weave.localDrafts.v1",
      JSON.stringify([
        {
          id: "d-lookup",
          name: "lookup-customer",
          version: "0.1.0",
          savedAt: "2026-11-18T10:00:00Z",
        },
      ]),
    );
    localStorage.setItem(
      "local:weave.localDraft.d-lookup",
      JSON.stringify({
        source: kept,
        format: "yaml",
        layout: null,
        savedAt: "2026-11-18T10:00:00Z",
      }),
    );
  }, stringify(lookupCustomer));
  await connected(page, {
    catalog: [...defaultCatalog, { id: "a3", document: lookupContract }],
    tenantId: TENANT,
    projectId: PROJECT,
  });
  await withLanguageFeatures(page, ["flow.callWorkflow"]);
  // The host's check of test output for the call, as check_test_data
  // answers it once a Workflow definition gives the called workflow's output.
  await page.route("**/studio/local/testdata/check", async (route) => {
    const body = route.request().postDataJSON() as {
      definitions: Record<string, any>[];
      testData: { pins?: Record<string, unknown> };
    };
    if (!body.testData.pins?.["lookup"]) return route.fallback();
    const known = body.definitions.some(
      (item) =>
        item["kind"] === "Workflow" &&
        item["metadata"]?.["name"] === "lookup-customer" &&
        item["spec"]?.["outputSchema"],
    );
    return route.fulfill({
      json: {
        entries: [
          known
            ? { path: "/pins/lookup", ok: true }
            : {
                path: "/pins/lookup",
                ok: false,
                code: "WV-STUDIO-TESTDATA-UNRESOLVED",
              },
        ],
      },
    });
  });
  await page.getByLabel("Choose a workflow file").setInputFiles([
    yamlFile("order-intake.yaml", stringify(orderIntake)),
    {
      name: "order-intake.testdata.json",
      mimeType: "application/json",
      buffer: Buffer.from(fromRun),
    },
  ]);
  await page
    .getByRole("dialog", {
      name: "Load the test data saved with this workflow?",
    })
    .getByRole("button", { name: "Load" })
    .click();
  const calls = await localAuthoring(page);
  const details = new StepDetailsPage(page);
  await details.open("lookup");
  return { details, calls };
}

test("Edit output on a result made from a run's data refuses to keep it, and Cancel closes the editor", async ({
  page,
}) => {
  const { details, calls } = await open(page);
  await executeButton(details.dialog).click();
  await expect.poll(() => executions(calls).length).toBe(1);
  const pane = await outputPane(details);
  await pane.getByRole("radio", { name: "JSON" }).click();
  await expect(pane.locator(".pane-json")).toContainText('"Ada"');
  const edit = pane.getByRole("button", { name: "Edit output" });
  await edit.click();
  const editor = pane.locator(".output-editor").getByRole("textbox").first();
  await expect(editor).toBeFocused();
  await expect(editor).toContainText('"Ada"');
  await pane.getByRole("button", { name: "Save", exact: true }).click();
  await expect(pane.getByRole("alert")).toHaveText(
    "This output was made from a run's data, so Studio can't keep an edited copy of it as test data.",
  );
  await expect(banner(pane)).toHaveCount(0);
  // Cancel closes the editor and leaves the executed output, unpinned.
  await pane.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(pane.locator(".output-editor")).toHaveCount(0);
  await expect(banner(pane)).toHaveCount(0);
  await expect(pane.locator(".pane-json")).toContainText('"Ada"');
  await expect(edit).toBeEnabled();
});
