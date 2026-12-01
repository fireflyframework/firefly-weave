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
// Operate navigation: the Work and Operate groups, entries shown by
// capability, the paths from before Operate, and run addresses that open and
// close the run. The Runs list reads run summaries; a run's detail reads the
// run itself.
import { test, expect, Page, Route } from "@playwright/test";
import { connected, offline } from "./support";

const environment =
  "**/studio/api/api/v1/tenants/tenant/projects/project/environments/development";
const runId = "5e6f7a8b-0000-4000-8000-000000000001";
const targetId = "11111111-1111-4111-8111-111111111111";
const run = {
  id: runId,
  business_key: "order-7",
  state: { status: "waiting", active: [] },
};
/** The run as the Runs list summarizes it: its row opens by its workflow name. */
const summaryOf = (record: typeof run, workflow: string) => ({
  id: record.id,
  workflow: {
    name: workflow,
    version: "1.0.0",
    definition_version_id: "5e6f7a8b-0000-4000-8000-0000000000aa",
  },
  activation_id: "5e6f7a8b-0000-4000-8000-0000000000bb",
  activation: { name: workflow, revision: 1 },
  status: record.state.status,
  paused: false,
  test: false,
  origin: "manual",
  caller: null,
  retried_from_run_id: null,
  started_at: new Date(Date.now() - 60_000).toISOString(),
  updated_at: new Date(Date.now() - 30_000).toISOString(),
  ended_at: null,
  duration_ms: null,
  business_key: record.business_key,
  correlation_key: null,
  failed_step: null,
  active_incidents: 0,
  archived: false,
});

async function navLabels(page: Page) {
  return page
    .getByRole("navigation", { name: "Main navigation" })
    .locator("button span, .nav-group")
    .evaluateAll((items) =>
      items
        .filter((item) => getComputedStyle(item).display !== "none")
        .map((item) => item.textContent?.trim()),
    );
}

const denied = (r: Route) =>
  r.fulfill({
    status: 403,
    json: { code: "WV-FORBIDDEN", message: "Access denied" },
  });

async function runRoutes(page: Page) {
  await page.route(`${environment}/run-summaries?*`, (r) =>
    r.fulfill({
      json: { items: [summaryOf(run, "orders")], next_cursor: null },
    }),
  );
  await page.route(`${environment}/runs/*/steps?*`, (r) =>
    r.fulfill({ json: { items: [], next_cursor: null, complete: true } }),
  );
  await page.route(`${environment}/runs/${runId}`, (r) =>
    r.fulfill({ json: run }),
  );
  await page.route(`${environment}/runs/${runId}/lifecycle`, (r) =>
    r.fulfill({
      json: { run_id: runId, archived: false, purged: false, revision: 1 },
    }),
  );
  await page.route(`${environment}/runs/${runId}/history?*`, (r) =>
    r.fulfill({ json: { events: [], next_cursor: null } }),
  );
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 600, height: 500 },
])
  test.describe(`${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test("a reader sees only the Operate pages they can open", async ({
      page,
    }) => {
      await connected(page, { capabilities: ["run.read"] });
      await expect(
        page.getByRole("button", { name: "Runs", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Workers", exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Clusters", exact: true }),
      ).toHaveCount(0);
      if (viewport.width > 1280)
        expect(await navLabels(page)).toEqual([
          "Home",
          "Build",
          "Workflows",
          "Connections",
          "Work",
          "My tasks",
          "Email",
          "Operate",
          "Runs",
          "Logs",
          "Settings",
          "Collapse sidebar",
        ]);
    });

    test("a status reader sees Metrics last under Operate, and it opens", async ({
      page,
    }) => {
      await connected(page, { capabilities: ["status.read"] });
      await expect(
        page.getByRole("button", { name: "Metrics", exact: true }),
      ).toBeVisible();
      // Before Studio knows the person every entry shows: wait until it does.
      await expect(
        page.getByRole("button", { name: "Runs", exact: true }),
      ).toHaveCount(0);
      if (viewport.width > 1280)
        expect(await navLabels(page)).toEqual([
          "Home",
          "Build",
          "Workflows",
          "Connections",
          "Work",
          "My tasks",
          "Email",
          "Operate",
          "Overview",
          "Workers",
          "Metrics",
          "Settings",
          "Collapse sidebar",
        ]);
      await page.getByRole("button", { name: "Metrics", exact: true }).click();
      await expect(page).toHaveURL(/\/operate\/metrics$/);
      await expect(page.locator("#main h1")).toHaveText("Metrics");
      await expect(page).toHaveTitle("Metrics | Firefly Weave Studio");
    });

    test("a target-scoped deployment reader still sees Clusters", async ({
      page,
    }) => {
      await connected(page, { capabilities: [] });
      // The last matching route wins: this grant replaces the default one.
      await page.route("**/studio/api/api/v1/identity", (r) =>
        r.fulfill({
          json: {
            principal_id: "human",
            kind: "human",
            grants: [
              {
                role: "deployment_reader",
                scope: {
                  tenant_id: "tenant",
                  project_id: "project",
                  environment_id: "development",
                },
                resources: [targetId],
                capabilities: ["deployment.read"],
              },
            ],
            workspaces: [],
            truncated: false,
          },
        }),
      );
      await page.reload();
      await page.getByRole("button", { name: "Clusters", exact: true }).click();
      await expect(page).toHaveURL(/\/operate\/clusters$/);
      await expect(page.locator("#main h1")).toHaveText("Clusters");
    });

    test("local authoring lists every page, and old addresses still open", async ({
      page,
    }) => {
      await offline(page);
      for (const [old, path, heading] of [
        ["/runs", "/operate/runs", "Runs"],
        ["/workers", "/operate/workers", "Workers"],
        ["/operations", "/operate/clusters", "Clusters"],
        ["/operate", "/operate/overview", "Overview"],
      ]) {
        await page.goto(old);
        await expect(page).toHaveURL(new RegExp(`${path}$`));
        await expect(page.locator("#main h1")).toHaveText(heading);
      }
      await page.getByRole("button", { name: "Clusters", exact: true }).click();
      await expect(page).toHaveURL(/\/operate\/clusters$/);
      await expect(page).toHaveTitle("Clusters | Firefly Weave Studio");
    });

    test("an old record address opens the record under Clusters", async ({
      page,
    }) => {
      await connected(page, { capabilities: ["deployment.read"] });
      await page.route(`**/deployment-targets/${targetId}`, (r) =>
        r.fulfill({
          json: {
            id: targetId,
            name: "owned-target",
            adapter: "docker-compose",
            external_identity: "owned-docker",
            boundary: "weave-owned",
            runner_principal_id: "44444444-4444-4444-8444-444444444444",
            capabilities: ["observe"],
            scope: {
              tenant_id: "tenant",
              project_id: "project",
              environment_id: "development",
            },
            revision: 1,
            disabled: false,
            created_at: "2026-10-03T10:00:00Z",
          },
        }),
      );
      await page.goto(`/operations/targets/${targetId}`);
      await expect(page).toHaveURL(
        new RegExp(`/operate/clusters/targets/${targetId}$`),
      );
      await expect(
        page.getByRole("heading", { name: "owned-target", exact: true }),
      ).toBeVisible();
      await page.getByRole("button", { name: "Back to Clusters" }).click();
      await expect(page).toHaveURL(/\/operate\/clusters$/);
    });

    test("a run has its own address that opens, closes and goes back", async ({
      page,
    }) => {
      await connected(page, { capabilities: ["run.read"] });
      await runRoutes(page);
      await page.goto(`/operate/runs/${runId}`);
      const detail = page.locator(".record-detail");
      await expect(detail.locator("#record-detail-title")).toHaveText(
        "order-7",
      );
      await detail.getByRole("button", { name: "Close detail" }).click();
      await expect(page).toHaveURL(/\/operate\/runs$/);
      await expect(detail).toHaveCount(0);
      await page.getByRole("button", { name: "orders", exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/operate/runs/${runId}$`));
      await expect(detail.locator("#record-detail-title")).toHaveText(
        "order-7",
      );
      await page.goBack();
      await expect(page).toHaveURL(/\/operate\/runs$/);
      await expect(detail).toHaveCount(0);
    });

    test("closing a run steps back, so Back leaves Runs and does not repeat the list", async ({
      page,
    }) => {
      await connected(page, { capabilities: ["run.read"] });
      await runRoutes(page);
      // Once Studio has checked the platform at startup it reads the open
      // view again. Opening Runs only after it knows the person (Workers has
      // left the menu) keeps that startup read out of the count.
      await expect(
        page.getByRole("button", { name: "Runs", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Workers", exact: true }),
      ).toHaveCount(0);
      let listReads = 0;
      page.on("request", (request) => {
        if (/\/environments\/development\/run-summaries\?/.test(request.url()))
          listReads++;
      });
      await page.getByRole("button", { name: "Runs", exact: true }).click();
      await expect(page).toHaveURL(/\/operate\/runs$/);
      // Only the reads opening and closing cause count here, not the timer.
      await page.getByRole("switch", { name: "Auto-refresh" }).uncheck();
      await expect(
        page.getByRole("button", { name: "orders", exact: true }),
      ).toBeVisible();
      const reads = listReads;
      const detail = page.locator(".record-detail");
      for (let cycle = 0; cycle < 2; cycle++) {
        await page.getByRole("button", { name: "orders", exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`/operate/runs/${runId}$`));
        await expect(detail.locator("#record-detail-title")).toHaveText(
          "order-7",
        );
        await detail.getByRole("button", { name: "Close detail" }).click();
        await expect(page).toHaveURL(/\/operate\/runs$/);
        await expect(detail).toHaveCount(0);
      }
      // Closing steps back without reading the list again.
      expect(listReads).toBe(reads);
      // Two open-and-close cycles leave one Runs entry, not one per cycle.
      await page.goBack();
      await expect(page).toHaveURL(/\/home$/);
      await expect(detail).toHaveCount(0);
    });

    test("closing a run twice at once steps back only once", async ({
      page,
    }) => {
      await connected(page, { capabilities: ["run.read"] });
      await runRoutes(page);
      await page.getByRole("button", { name: "Runs", exact: true }).click();
      await page.getByRole("button", { name: "orders", exact: true }).click();
      const detail = page.locator(".record-detail");
      await expect(page).toHaveURL(new RegExp(`/operate/runs/${runId}$`));
      await expect(detail.locator("#record-detail-title")).toHaveText(
        "order-7",
      );
      // A second close arrives before the first step back has landed.
      await detail
        .getByRole("button", { name: "Close detail" })
        .evaluate((button: HTMLElement) => {
          button.click();
          button.click();
        });
      await expect(page).toHaveURL(/\/operate\/runs$/);
      await expect(detail).toHaveCount(0);
      await page.evaluate(
        () => new Promise<void>((resolve) => setTimeout(resolve, 500)),
      );
      await expect(page).toHaveURL(/\/operate\/runs$/);
      await page.goBack();
      await expect(page).toHaveURL(/\/home$/);
    });

    test("without run.read Runs names the access it needs, not an empty list", async ({
      page,
    }) => {
      await connected(page, { capabilities: ["status.read"] });
      await page.route(`${environment}/run-summaries?*`, denied);
      await page.goto("/operate/runs");
      await expect(page.locator("#main h1")).toHaveText("Runs");
      await expect(page.locator("weave-operate-state")).toContainText(
        "You need run.read in this environment.",
      );
      await expect(page.getByText("No runs yet")).toHaveCount(0);
      await expect(page.locator(".error-banner")).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Runs", exact: true }),
      ).toHaveCount(0);
    });

    test("a run link without run.read opens nothing and names the access it needs", async ({
      page,
    }) => {
      await connected(page, { capabilities: ["status.read"] });
      await page.route(`${environment}/run-summaries?*`, denied);
      await page.route(`${environment}/runs/${runId}`, denied);
      await page.goto(`/operate/runs/${runId}`);
      await expect(page.locator("weave-operate-state")).toContainText(
        "You need run.read in this environment.",
      );
      await expect(page).toHaveURL(/\/operate\/runs$/);
      await expect(page.locator(".record-detail")).toHaveCount(0);
      await expect(page.getByText("Run 5e6f7a8b")).toHaveCount(0);
      await expect(page.locator(".error-banner")).toHaveCount(0);
    });

    test("a run the person may not read opens nothing and says what access it needs", async ({
      page,
    }) => {
      const hidden = "6f7a8b9c-0000-4000-8000-000000000009";
      await connected(page, { capabilities: ["run.read"] });
      await runRoutes(page);
      await page.route(`${environment}/runs/${hidden}`, denied);
      await page.goto(`/operate/runs/${hidden}`);
      const state = page
        .locator("weave-operate-state")
        .filter({ hasText: "You don't have access to this run" });
      await expect(state).toContainText("You don't have access to this run");
      await expect(state).toContainText(
        "You need run.read in this environment.",
      );
      await expect(page).toHaveURL(/\/operate\/runs$/);
      await expect(page.locator(".record-detail")).toHaveCount(0);
      await expect(page.getByText("Run 6f7a8b9c")).toHaveCount(0);
      // The runs this person can read stay on the page.
      await expect(
        page.getByRole("button", { name: "orders", exact: true }),
      ).toBeVisible();
      await expect(page.locator(".error-banner")).toHaveCount(0);
      // Opening a run they can read puts the explanation away.
      await page.getByRole("button", { name: "orders", exact: true }).click();
      await expect(
        page.locator(".record-detail #record-detail-title"),
      ).toHaveText("order-7");
      await expect(state).toHaveCount(0);
    });

    if (viewport.width > 1024) {
      test("changing a filter with a run open leaves the address on the list", async ({
        page,
      }) => {
        await connected(page, { capabilities: ["run.read"] });
        await runRoutes(page);
        await page.getByRole("button", { name: "Runs", exact: true }).click();
        const detail = page.locator(".record-detail");
        await page.getByRole("button", { name: "orders", exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`/operate/runs/${runId}$`));
        await expect(detail).toHaveCount(1);
        await page
          .getByRole("group", { name: "Status" })
          .getByRole("button", { name: "Waiting", exact: true })
          .click();
        await expect(page).toHaveURL(/\/operate\/runs\?status=waiting$/);
        await expect(detail).toHaveCount(0);
        // The list and its filter stay after a reload, and Back leaves Runs.
        await page.reload();
        await expect(page).toHaveURL(/\/operate\/runs\?status=waiting$/);
        await expect(detail).toHaveCount(0);
        await page.goBack();
        await expect(page).toHaveURL(/\/home$/);
        await expect(detail).toHaveCount(0);
      });

      test("opening another run replaces the open one, so Close still steps back once", async ({
        page,
      }) => {
        const second = { ...run, id: "5e6f7a8b-0000-4000-8000-000000000002" };
        second.business_key = "order-8";
        await connected(page, { capabilities: ["run.read"] });
        await runRoutes(page);
        await page.route(`${environment}/run-summaries?*`, (r) =>
          r.fulfill({
            json: {
              items: [summaryOf(run, "orders"), summaryOf(second, "refunds")],
              next_cursor: null,
            },
          }),
        );
        await page.route(`${environment}/runs/${second.id}`, (r) =>
          r.fulfill({ json: second }),
        );
        await page.route(`${environment}/runs/${second.id}/lifecycle`, (r) =>
          r.fulfill({
            json: {
              run_id: second.id,
              archived: false,
              purged: false,
              revision: 1,
            },
          }),
        );
        await page.route(`${environment}/runs/${second.id}/history?*`, (r) =>
          r.fulfill({ json: { events: [], next_cursor: null } }),
        );
        await page.getByRole("button", { name: "Runs", exact: true }).click();
        const detail = page.locator(".record-detail");
        await page.getByRole("button", { name: "orders", exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`/operate/runs/${runId}$`));
        await page
          .getByRole("button", { name: "refunds", exact: true })
          .click();
        await expect(page).toHaveURL(new RegExp(`/operate/runs/${second.id}$`));
        await expect(detail.locator("#record-detail-title")).toHaveText(
          "order-8",
        );
        await detail.getByRole("button", { name: "Close detail" }).click();
        await expect(page).toHaveURL(/\/operate\/runs$/);
        await expect(detail).toHaveCount(0);
        await page.goBack();
        await expect(page).toHaveURL(/\/home$/);
        await expect(detail).toHaveCount(0);
      });
    }
  });
