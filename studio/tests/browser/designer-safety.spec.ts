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
// The editor never saves over another draft, never sends an entry step
// details couldn't apply, never undoes into another workflow, and reports
// what the platform said when publishing fails. Real clicks and keys at
// 1440x900 and 600x500.
import { test, expect, Page, Request } from "@playwright/test";
import {
  allCapabilities,
  command,
  connected,
  insertStep,
  newWorkflow,
  offline,
  sourceText,
} from "./support";
import { DesignerPage } from "./designer-po";
import { CanvasPage } from "./canvas-po";
import { StepDetailsPage } from "./step-details-po";

const project = "**/studio/api/api/v1/tenants/tenant/projects/project";
const workflow = (name: string, steps: unknown[] = []) => ({
  apiVersion: "weave/v1alpha1",
  kind: "Workflow",
  metadata: { name, version: "1.0.0" },
  spec: {
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    steps,
    output: { literal: {} },
  },
});
const draftId = "11111111-1111-4111-8111-111111111111";
const versionId = "22222222-2222-4222-8222-222222222222";

/** Adds a step through Add a step, then closes the step details it opens. */
async function addStep(page: Page, label: string) {
  await insertStep(page, label);
  await new CanvasPage(page).closeInspector();
}
/** Step details' "Wait for" box of a Wait for time step. */
const waitFor = (details: StepDetailsPage) =>
  details.field("duration").getByRole("textbox", { name: "Wait for" });
/** A field's line under it: its message and whether it is applied. */
const lineOf = (field: ReturnType<StepDetailsPage["field"]>) =>
  field.locator(":scope > .param > .param-line").first();
const toolbar = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

/** Library routes: one draft and one published version. */
async function library(page: Page) {
  await page.route(`${project}/drafts?*`, (r) =>
    r.fulfill({
      json: {
        items: [{ id: draftId, revision: 3, name: "draft-one" }],
        next_cursor: null,
      },
    }),
  );
  await page.route(`${project}/workflows?*`, (r) =>
    r.fulfill({
      json: {
        items: [{ id: versionId, name: "published-one", version: "1.0.0" }],
        next_cursor: null,
      },
    }),
  );
  await page.route(`${project}/drafts/${draftId}`, (r) =>
    r.request().method() === "GET"
      ? r.fulfill({
          json: {
            id: draftId,
            revision: 3,
            definition: workflow("draft-one", [
              { id: "keep", kind: "wait", durationSeconds: 60 },
            ]),
          },
        })
      : r.fallback(),
  );
  await page.route(`${project}/workflows/${versionId}/export`, (r) =>
    r.fulfill({ json: { document: workflow("published-one") } }),
  );
}
async function openFromLibrary(page: Page, collection: string, name: string) {
  await page.getByRole("button", { name: "Workflows", exact: true }).click();
  await page.getByRole("button", { name: collection, exact: true }).click();
  await page.locator(".resource-row").filter({ hasText: name }).click();
  await expect(
    page.getByRole("heading", { name, exact: true, level: 1 }),
  ).toBeVisible();
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 600, height: 500 },
])
  test.describe(`${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test("a published version opened after a draft saves as a new draft", async ({
      page,
    }) => {
      await connected(page);
      await library(page);
      const saves: Request[] = [];
      await page.route(`${project}/drafts/*`, (r) => {
        if (r.request().method() !== "PUT") return r.fallback();
        saves.push(r.request());
        return r.fulfill({
          json: { id: "new", revision: 1, document: {} },
        });
      });
      await openFromLibrary(page, "Drafts", "draft-one");
      await expect(page).toHaveURL(
        new RegExp(`/workflows/${draftId}/designer`),
      );
      await openFromLibrary(page, "Published", "published-one");
      await expect(page).not.toHaveURL(new RegExp(draftId));
      // The edit saves itself, as a new draft.
      await addStep(page, "Transform");
      await expect.poll(() => saves.length).toBe(1);
      expect(saves[0].url()).not.toContain(draftId);
      expect(saves[0].headers()["if-match"]).toBeUndefined();
      expect(saves[0].postDataJSON().document.metadata.name).toBe(
        "published-one",
      );
      await expect(page).toHaveURL(
        new RegExp(
          `/workflows/${new URL(saves[0].url()).pathname.split("/").at(-1)}/designer`,
        ),
      );
    });

    test("undo after opening a workflow never restores the previous one", async ({
      page,
    }) => {
      await connected(page);
      await library(page);
      await newWorkflow(page);
      await addStep(page, "Transform");
      // The new step saves itself on the way out: leaving asks nothing.
      await page
        .getByRole("button", { name: "Workflows", exact: true })
        .click();
      await openFromLibrary(page, "Published", "published-one");
      // Undo sits in the toolbar, or in More on narrow screens.
      const undo = page.getByRole("button", { name: "Undo" });
      if (await undo.isVisible()) await expect(undo).toBeDisabled();
      else {
        await page.getByRole("button", { name: "More", exact: true }).click();
        await expect(
          page.getByRole("menuitem", { name: "Undo" }),
        ).toHaveAttribute("aria-disabled", "true");
        await page.keyboard.press("Escape");
      }
      await page.getByLabel("Workflow canvas", { exact: true }).focus();
      await page.keyboard.press("ControlOrMeta+z");
      await expect(
        page.getByRole("heading", { name: "published-one", level: 1 }),
      ).toBeVisible();
      await expect(new CanvasPage(page).tile("transform-1")).toHaveCount(0);
    });

    test("Validate checks what step details just applied and asks nothing", async ({
      page,
    }) => {
      await offline(page);
      const bodies: { source: string }[] = [];
      await page.route("**/studio/local/validate", (r) => {
        bodies.push(r.request().postDataJSON());
        return r.fulfill({
          json: {
            validationOk: true,
            errorCount: 0,
            diagnostics: [],
            partial: true,
          },
        });
      });
      await newWorkflow(page);
      // The new step's details open on insert.
      await insertStep(page, "Stop with error");
      const details = new StepDetailsPage(page);
      await details
        .field("message")
        .getByRole("textbox")
        .first()
        .fill("Customer not found");
      await details.close();
      await command(page, "Validate");
      await expect
        .poll(() =>
          bodies.some((body) =>
            body.source.includes("message: Customer not found"),
          ),
        )
        .toBe(true);
      await expect(page.getByRole("dialog")).toHaveCount(0);
    });

    test("Validate never sends an entry step details couldn't apply, and the entry stays", async ({
      page,
    }) => {
      await offline(page);
      const bodies: { source: string }[] = [];
      await page.route("**/studio/local/validate", (r) => {
        bodies.push(r.request().postDataJSON());
        return r.fulfill({
          json: { validationOk: true, errorCount: 0, diagnostics: [] },
        });
      });
      await newWorkflow(page);
      await insertStep(page, "Wait for time");
      const details = new StepDetailsPage(page);
      const wait = details.field("duration");
      await waitFor(details).fill("abc");
      await expect(lineOf(wait)).toContainText("Not applied");
      await details.close();
      // The live check may have sent the source already: what counts is the
      // last body sent since the press.
      const before = bodies.length;
      await command(page, "Validate");
      await expect.poll(() => bodies.length).toBeGreaterThan(before);
      expect(bodies.at(-1)!.source).toContain("durationSeconds: 60");
      expect(bodies.at(-1)!.source).not.toContain("abc");
      await details.openWithKeyboard("wait-1");
      await expect(waitFor(details)).toHaveValue("abc");
      await expect(lineOf(wait)).toContainText("Not applied");
      // Corrected, the entry applies, and the next check holds it.
      await waitFor(details).fill("2");
      await expect(lineOf(wait)).not.toContainText("Not applied");
      await details.close();
      const corrected = bodies.length;
      await command(page, "Validate");
      await expect
        .poll(() => bodies.slice(corrected).at(-1)?.source ?? "")
        .toContain("durationSeconds: 120");
    });

    test("a saved draft never saves or publishes an entry step details couldn't apply", async ({
      page,
    }) => {
      await connected(page);
      await library(page);
      await openFromLibrary(page, "Drafts", "draft-one");
      const canvas = new CanvasPage(page);
      await canvas.ready();
      const saves: Request[] = [];
      await page.route(`${project}/drafts/*`, (route) => {
        if (route.request().method() !== "PUT") return route.fallback();
        saves.push(route.request());
        return route.fulfill({
          json: { id: draftId, revision: 4, document: {} },
        });
      });
      const publishes: Request[] = [];
      await page.route(`${project}/workflows`, (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        publishes.push(route.request());
        return route.fulfill({
          status: 201,
          json: {
            id: versionId,
            name: "draft-one",
            version: "1.0.0",
            digest: "sha256:" + "a".repeat(64),
          },
        });
      });
      const details = new StepDetailsPage(page);
      await details.openWithKeyboard("keep");
      const wait = details.field("duration");
      await waitFor(details).fill("abc");
      await expect(lineOf(wait)).toContainText("Not applied");
      await details.close();
      // Nothing changed in the workflow, so it isn't marked unsaved.
      await expect(
        page.locator(".editor-identity .status-chip"),
      ).not.toHaveText("Unsaved");
      // Publishing sends the workflow as it is, without the entry.
      await command(page, "Publish…");
      await page.getByRole("button", { name: "Publish version" }).click();
      await expect.poll(() => publishes.length).toBe(1);
      const published = JSON.stringify(publishes[0].postDataJSON());
      expect(published).toContain("durationSeconds: 60");
      expect(published).not.toContain("abc");
      for (const save of saves)
        expect(JSON.stringify(save.postDataJSON())).not.toContain("abc");
      // The entry is still there to finish.
      await details.openWithKeyboard("keep");
      await expect(waitFor(details)).toHaveValue("abc");
      await expect(lineOf(wait)).toContainText("Not applied");
    });

    test("an existing invalid field does not prevent another valid field from updating", async ({
      page,
    }) => {
      await offline(page);
      await newWorkflow(page);
      const designer = new DesignerPage(page);
      await designer.setSource(
        JSON.stringify({
          ...workflow("stored-invalid"),
          spec: {
            ...workflow("stored-invalid").spec,
            steps: [
              { id: "stop", kind: "fail", code: "not valid!", message: "x" },
            ],
          },
        }),
      );
      const details = new StepDetailsPage(page);
      await details.openWithKeyboard("stop");
      await details
        .field("message")
        .getByRole("textbox")
        .first()
        .fill("Changed");
      await details.close();
      const source = await sourceText(page);
      expect(source).toContain("Changed");
      expect(source).toContain("not valid!");
      await expect(page.getByRole("dialog")).toHaveCount(0);
    });

    test("Publish opens its own review directly after an entry in step details", async ({
      page,
    }) => {
      await connected(page);
      const posts: Request[] = [];
      await page.route(project + "/workflows", (r) => {
        posts.push(r.request());
        return r.fulfill({ status: 201, json: { id: versionId } });
      });
      await newWorkflow(page);
      await insertStep(page, "Stop with error");
      const details = new StepDetailsPage(page);
      await details
        .field("message")
        .getByRole("textbox")
        .first()
        .fill("Ready to review");
      await details.close();
      await command(page, "Publish…");
      const review = page.getByRole("dialog", { name: /^Publish / });
      await expect(review).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(1);
      expect(posts).toHaveLength(0);
    });

    test("a rejected publish shows the platform's diagnostics", async ({
      page,
    }) => {
      await connected(page);
      await page.route(`${project}/workflows`, (r) =>
        r.fulfill({
          status: 422,
          json: {
            code: "WV-COMPILE",
            message: "Definition compilation failed",
            result: {
              ok: false,
              validationOk: false,
              partial: false,
              errorCount: 1,
              diagnostics: [
                {
                  code: "WV-COMP-UNAVAILABLE_REFERENCE",
                  severity: "error",
                  path: "/spec/steps/0/value/ref",
                  message:
                    "Referenced step does not dominate this expression in its lexical scope.",
                },
              ],
            },
          },
        }),
      );
      await newWorkflow(page);
      await addStep(page, "Transform");
      await command(page, "Publish…");
      await page.getByRole("button", { name: "Publish version" }).click();
      const panel = page.getByRole("region", { name: "Compiler diagnostics" });
      await expect(panel).toContainText("WV-COMP-UNAVAILABLE_REFERENCE");
      await expect(panel).toContainText("1 error");
      // The canvas keeps its own, empty, alert region for run results.
      await expect(
        page
          .getByRole("alert")
          .filter({ hasText: "The platform found problems" }),
      ).toBeVisible();
    });

    test("a taken version offers the next patch version with a new request", async ({
      page,
    }) => {
      await connected(page);
      const posts: Request[] = [];
      await page.route(`${project}/workflows`, (r) => {
        posts.push(r.request());
        return posts.length === 1
          ? r.fulfill({
              status: 409,
              json: {
                code: "WV-VERSION-CONFLICT",
                message: "An immutable version already has different content",
                result: { ok: false, errorCount: 1, diagnostics: [] },
              },
            })
          : r.fulfill({
              status: 201,
              json: {
                id: versionId,
                name: "untitled-workflow",
                version: "1.0.1",
                digest: "sha256:" + "a".repeat(64),
              },
            });
      });
      await newWorkflow(page);
      await addStep(page, "Transform");
      await command(page, "Publish…");
      await page.getByRole("button", { name: "Publish version" }).click();
      const conflict = page.getByRole("dialog", {
        name: "Version 1.0.0 is already published",
      });
      await expect(conflict).toBeVisible();
      await conflict.getByRole("button", { name: "Publish as 1.0.1" }).click();
      await expect.poll(() => posts.length).toBe(2);
      expect(posts[1].postDataJSON().source).toContain("version: 1.0.1");
      expect(posts[1].headers()["idempotency-key"]).not.toBe(
        posts[0].headers()["idempotency-key"],
      );
      await expect(page.locator(".version-badge")).toHaveText("1.0.1");
      expect(await sourceText(page)).toContain("version: 1.0.1");
    });

    test("Save shortcut needs the save permission and disabled buttons say why", async ({
      page,
    }) => {
      await connected(page, {
        capabilities: allCapabilities.filter((c) => c !== "definition.write"),
      });
      const saves: string[] = [];
      await page.route(`${project}/drafts*`, (r) => {
        if (r.request().method() === "GET") return r.fallback();
        saves.push(`${r.request().method()} ${r.request().url()}`);
        return r.fulfill({ json: { id: "x", revision: 1, document: {} } });
      });
      await newWorkflow(page);
      await addStep(page, "Transform");
      await page.getByLabel("Workflow canvas", { exact: true }).focus();
      await page.keyboard.press("ControlOrMeta+s");
      await page.waitForTimeout(300);
      expect(saves).toEqual([]);
      const save = toolbar(page, "Save draft");
      await expect(save).toBeDisabled();
      await expect(save).toHaveAccessibleDescription(
        "Your account can't save drafts in this workspace.",
      );
      // The other commands wait in More, each with its reason.
      await page.getByRole("button", { name: "More", exact: true }).click();
      await expect(
        page.getByRole("menuitem", { name: /^Activate…/ }),
      ).toContainText("Publish this version before activating it.");
    });

    test("offline, the platform commands explain that a connection is needed", async ({
      page,
    }) => {
      await offline(page);
      await newWorkflow(page);
      const localHelp = page.locator(".toolbar-help");
      await localHelp.locator(":scope > summary").click();
      await expect(localHelp).toContainText("Save to file downloads a copy.");
      await expect(localHelp).toContainText(
        "Connect to a platform to publish, activate and run it.",
      );
      await localHelp.locator(":scope > summary").press("Escape");
      // Execute workflow runs on this computer; nothing in the bar asks for
      // a platform it can't reach.
      await expect(toolbar(page, "Save draft")).toHaveCount(0);
      await page.getByLabel("Workflow canvas", { exact: true }).focus();
      await page.keyboard.press("ControlOrMeta+s");
      // No alert says anything (the canvas's run alert region stays empty).
      await expect(
        page.getByRole("alert").filter({ hasText: /\S/ }),
      ).toHaveCount(0);
    });

    test("a connection without destinations says it cannot reach any host", async ({
      page,
    }) => {
      await connected(page);
      const connection = {
        id: "33333333-3333-4333-8333-333333333333",
        name: "crm",
        connector: "weave-http@2.0.0",
        adapter: "weave-http-v2",
        revision: 1,
        allowed_destinations: [],
      };
      await page.route("**/environments/development/connections?*", (r) =>
        r.fulfill({ json: { items: [connection], next_cursor: null } }),
      );
      await page.route(
        `**/environments/development/connections/${connection.id}`,
        (r) => r.fulfill({ json: connection }),
      );
      await page
        .getByRole("button", { name: "Connections", exact: true })
        .click();
      await page.locator(".resource-row").click();
      await expect(page.locator(".record-detail")).toContainText(
        "None — this connection can't reach any host",
      );
    });
  });
