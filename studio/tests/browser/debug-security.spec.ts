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
// The rules for a run's data in test data, end to end: a value the platform
// marks secret never reaches test data, storage, the console or the address;
// Debug in editor is refused, reading nothing, where test data can't be kept
// on the platform or the role can't change it; a refused read shows nothing
// of the run; signing out forgets the run and the run's data kept on this
// computer; and the run's error is said by its code only.
import { expect, test, type Page, type Route } from "@playwright/test";
import { useNewEditor } from "./canvas-po";
import { DesignerPage } from "./designer-po";
import { hasPython, localAuthoring } from "./local-authoring";
import { acmePlatform, platformHost } from "./platform-host";
import {
  keepDrafts,
  listedKinds,
  NOW,
  openRunsTab,
  RUN_IDS,
  RUNS_ACCOUNT,
  RUNS_ENV,
  routeRuns,
  runFixture,
  runsPage,
  runsWorkflow,
  WORKER_CATALOG,
  type KeptDrafts,
  type RunFixture,
  type RunsPage,
  type RunsPlatform,
} from "./runs-po";
import { StepDetailsPage } from "./step-details-po";
import {
  allCapabilities,
  connected,
  newWorkflow,
  type CatalogEntry,
} from "./support";

test.skip(
  !hasPython,
  "Execute runs on the Studio host's Python, not found here.",
);
test.use({ viewport: { width: 1440, height: 900 } });

const MARKER = "s3cr3t-marker-91";
const ROLE_CANT = "Your role can't change this workflow's test data.";

/** The runs, the failed one changed by `change` (as JSON text). */
const runsWith = (change: (text: string) => string): RunFixture[] =>
  listedKinds.map((kind) => {
    const run = runFixture(kind);
    return kind === "failed" ? JSON.parse(change(JSON.stringify(run))) : run;
  });
/** The runs' workflow as a platform draft under an account Studio keeps test data for, on its Runs tab. */
async function openDraftRuns(
  page: Page,
  options: {
    runs?: RunFixture[];
    catalog?: CatalogEntry[];
    capabilities?: string[];
  } = {},
) {
  const { runs, platform } = await openRunsTab(page, {
    runs: options.runs,
    account: RUNS_ACCOUNT,
    catalog: options.catalog ?? WORKER_CATALOG,
    capabilities: options.capabilities,
  });
  await expect(runs.rows).toHaveCount(listedKinds.length + 1);
  const id = /\/workflows\/([^/]+)\/designer/.exec(
    new URL(page.url()).pathname,
  )![1];
  const kept = await keepDrafts(page, [{ id, document: runsWorkflow }]);
  await page.goto(`/workflows/${id}/designer?tab=runs`);
  await expect(runs.rows).toHaveCount(listedKinds.length + 1);
  return { runs, platform, kept };
}
async function choose(page: Page, runs: RunsPage, id: string) {
  await runs.row(id).click();
  await expect(runs.canvas.locator(".run-header h2")).toHaveText(
    `Run ${id.slice(0, 8)}`,
  );
  await expect(runs.canvas.locator(".run-header .run-caption")).toBeVisible();
}
/** Every key and value this page keeps in browser storage. */
const storage = (page: Page) =>
  page.evaluate(() =>
    [localStorage, sessionStorage].flatMap((store) =>
      Object.keys(store).flatMap((key) => [key, store.getItem(key) ?? ""]),
    ),
  );
const outputReads = (requests: URL[]) =>
  requests.filter((url) => url.searchParams.get("include") === "output");

test("a value marked secret in a run never reaches test data", async ({
  page,
}) => {
  // The platform's sql.lookup marks the IDs it returns secret; the failed
  // run's fetch returned one.
  const lookup = WORKER_CATALOG[0].document as unknown as {
    spec: Record<string, unknown>;
  };
  const catalog: CatalogEntry[] = [
    {
      id: "a1",
      document: {
        ...lookup,
        spec: {
          ...lookup.spec,
          outputSchema: {
            type: "object",
            properties: {
              rows: {
                type: "array",
                items: {
                  type: "object",
                  properties: { id: { type: "string", "x-secret": true } },
                },
              },
            },
          },
        },
      } as unknown as CatalogEntry["document"],
    },
    WORKER_CATALOG[1],
  ];
  const messages: string[] = [];
  page.on("console", (message) => messages.push(message.text()));
  const { runs, kept } = await openDraftRuns(page, {
    catalog,
    runs: runsWith((text) => text.replaceAll('"c-1"', `"${MARKER}"`)),
  });
  await localAuthoring(page);
  await choose(page, runs, RUN_IDS.failed);
  await runs.canvas.getByRole("button", { name: "Debug in editor" }).click();
  await expect(page.locator(".toast-detail")).toHaveText(
    "Left out 1 value: fetch (marked secret).",
  );
  await expect(new StepDetailsPage(page).dialogFor("fetch")).toBeVisible();
  await page.clock.runFor(11_000);
  await expect.poll(() => kept.saved.length).toBeGreaterThan(0);
  for (const document of kept.saved)
    expect(JSON.stringify(document)).not.toContain(MARKER);
  for (const item of await storage(page)) expect(item).not.toContain(MARKER);
  for (const message of messages) expect(message).not.toContain(MARKER);
  expect(page.url()).not.toContain(MARKER);
});

test("Debug is refused, reading nothing, where test data can't be kept on the platform", async ({
  page,
}) => {
  // A new workflow under an account Studio can't keep test data for.
  const { runs, platform } = await openRunsTab(page);
  await choose(page, runs, RUN_IDS.failed);
  const debug = runs.canvas.getByRole("button", { name: "Debug in editor" });
  await expect(debug).toHaveAttribute("aria-disabled", "true");
  await expect(debug).toHaveAttribute("aria-describedby", "run-refusal");
  await expect(runs.canvas.locator("#run-refusal")).toHaveText(
    "This workflow is kept on this computer only. Save it to the platform to copy a run's data into its test data.",
  );
  await debug.click({ force: true });
  await page.clock.runFor(2_000);
  expect(outputReads(platform.requests)).toEqual([]);
  await expect(page.locator(".toast")).toHaveCount(0);
});

test("Debug is refused without the roles to change test data", async ({
  page,
}) => {
  const { runs, platform, kept } = await openDraftRuns(page, {
    capabilities: [...allCapabilities, "compile"].filter(
      (capability) => capability !== "definition.write",
    ),
  });
  await choose(page, runs, RUN_IDS.failed);
  const debug = runs.canvas.getByRole("button", { name: "Debug in editor" });
  await expect(runs.canvas.locator("#run-refusal")).toHaveText(ROLE_CANT);
  await debug.click({ force: true });
  await page.clock.runFor(2_000);
  expect(outputReads(platform.requests)).toEqual([]);
  expect(kept.saved).toEqual([]);
});

test("a role the platform refuses at the save keeps nothing there", async ({
  page,
}) => {
  // Studio's list of capabilities is stale: the platform refuses the save.
  const { runs, kept } = await openDraftRuns(page);
  await localAuthoring(page);
  kept.refuseTestData = {
    status: 403,
    code: "WV-FORBIDDEN",
    message: "You can't change this draft's test data.",
  };
  await choose(page, runs, RUN_IDS.failed);
  await runs.canvas.getByRole("button", { name: "Debug in editor" }).click();
  await expect(new StepDetailsPage(page).dialogFor("send")).toBeVisible();
  await new StepDetailsPage(page).close();
  await page.clock.runFor(11_000);
  await expect(page.getByText("Not saved: retry")).toBeVisible();
  expect(kept.saved).toEqual([]);
});

test("a refused run read shows the access state and nothing of the run", async ({
  page,
}) => {
  const { runs, platform } = await openDraftRuns(page);
  platform.readFailure = {
    status: 403,
    code: "WV-FORBIDDEN",
    message: "Not allowed.",
  };
  await runs.row(RUN_IDS.failed).click();
  await expect(runs.panel).toContainText("You need run.read in development.");
  await expect(runs.rows).toHaveCount(0);
  await expect(runs.canvas.locator(".run-header")).toHaveCount(0);
  await expect(runs.canvas.locator(".tile-output")).toHaveCount(0);
  expect(outputReads(platform.requests)).toEqual([]);
});

test("signing out forgets the chosen run and the list, and the run's data never reaches this computer", async ({
  page,
}) => {
  await page.clock.install({ time: new Date(NOW) });
  await useNewEditor(page);
  await platformHost(page, {
    platforms: [acmePlatform()],
    active: "Acme",
    test: (host) => ({
      json: {
        session: host.session(),
        identity: {
          ...host.identity(),
          grants: host.identity().grants.map((grant) => ({
            ...grant,
            capabilities: [...allCapabilities, "compile"],
          })),
        },
        workspaces: host.current?.workspaces ?? [],
        truncated: false,
        workspace_revoked: false,
      },
    }),
  });
  await routeRuns(page, listedKinds.map(runFixture));
  await keepDrafts(page, []);
  await localAuthoring(page);
  await newWorkflow(page);
  await new DesignerPage(page).setSource(JSON.stringify(runsWorkflow, null, 2));
  const runs = runsPage(page);
  await runs.tabs.getByRole("tab", { name: "Runs" }).click();
  await expect(runs.rows).toHaveCount(listedKinds.length + 1);
  await choose(page, runs, RUN_IDS.failed);
  await runs.canvas.getByRole("button", { name: "Debug in editor" }).click();
  await expect(page.locator(".toast")).toContainText(
    "Test data now holds run 1c0d7f8a's data.",
  );
  const runData = async () =>
    (await storage(page)).filter((item) => item.includes('"source":"run"'));
  // The copy on this computer is written 800 ms after a change: once it is,
  // it holds none of the run's data.
  await page.clock.runFor(2_000);
  await expect
    .poll(async () =>
      (await storage(page)).some((item) => /testData\.[0-9a-f-]+$/.test(item)),
    )
    .toBe(true);
  expect(await runData()).toEqual([]);
  // Execute stopped where the run's data ended: its step details open.
  const details = new StepDetailsPage(page);
  await expect(details.dialog).toBeVisible();
  await details.close();

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Sign out of Acme" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Sign out" })
    .click();
  await expect(
    page.getByRole("button", { name: "Sign in to Acme" }),
  ).toBeVisible();
  // Nothing of the run's data stays on this computer.
  await expect.poll(runData).toEqual([]);
  // Back to the workflow: no list and no run without an account, and the
  // tab asks to sign in instead of loading.
  await page.goBack();
  await runs.tabs.getByRole("tab", { name: "Runs" }).click();
  await expect(runs.panel).toBeVisible();
  await page.clock.runFor(6_000);
  const body = runs.panel.locator(".runs-body");
  await expect(body.locator(".runs-message strong")).toHaveText(
    "Sign in to see this workflow's runs.",
  );
  await expect(body.getByRole("status")).toHaveCount(0);
  await expect(runs.rows).toHaveCount(0);
  await expect(body).not.toContainText("invoice-approval");
  await expect(runs.canvas.locator(".run-header")).toHaveCount(0);
  // Sign in starts Studio's sign-in for the platform.
  await body.getByRole("button", { name: "Sign in" }).click();
  await expect(page.locator("#wizard-heading")).toHaveText("Sign in to Acme");
});

test("the run's error is said by its code, never the platform's message", async ({
  page,
}) => {
  const said = "Mailbox ada@example.com rejected the message";
  const { runs } = await openDraftRuns(page, {
    runs: runsWith((text) =>
      text.replace(
        '"code":"SMTP_REJECTED"}',
        `"code":"SMTP_REJECTED","message":"${said}"}`,
      ),
    ),
  });
  await localAuthoring(page);
  await choose(page, runs, RUN_IDS.failed);
  await runs.canvas.getByRole("button", { name: "Debug in editor" }).click();
  const details = new StepDetailsPage(page);
  await expect(details.dialogFor("send")).toBeVisible();
  await expect(details.dialog).toContainText(
    "In run 1c0d7f8a, this step failed: SMTP_REJECTED.",
  );
  await expect(page.locator("body")).not.toContainText("ada@example.com");
});

// Debug in editor starts only from a click: a request from Operate whose run
// didn't load in the editor never starts Debug when that run is chosen later
// for another reason.
const DEBUG_DRAFT = "00000003-1111-4111-8111-111111111111";
/**
 * The failed run's workflow as a draft on the platform, and Debug in editor
 * clicked in Operate's detail of that run. The editor's first read of the
 * run goes to `editorRead`; Operate's own read before it goes through.
 */
async function debugFromOperate(
  page: Page,
  editorRead: (route: Route) => Promise<void>,
) {
  await page.clock.install({ time: new Date(NOW) });
  await useNewEditor(page);
  await connected(page, {
    capabilities: [...allCapabilities, "compile"],
    environmentId: RUNS_ENV,
    environmentName: "development",
    catalog: WORKER_CATALOG,
    ...RUNS_ACCOUNT,
  });
  const platform = await routeRuns(page, listedKinds.map(runFixture));
  const kept = await keepDrafts(page, [
    { id: DEBUG_DRAFT, revision: 5, document: runsWorkflow },
  ]);
  let first = true;
  await page.route(new RegExp(`/runs/${RUN_IDS.failed}$`), async (route) => {
    if (
      route.request().method() === "GET" &&
      first &&
      page.url().includes("/workflows/")
    ) {
      first = false;
      return editorRead(route);
    }
    return route.fallback();
  });
  await localAuthoring(page);
  await page.goto(`/operate/runs/${RUN_IDS.failed}`);
  await page
    .locator(".record-detail")
    .getByRole("button", { name: "Debug in editor" })
    .click();
  await expect(page).toHaveURL(
    new RegExp(`/workflows/${DEBUG_DRAFT}/designer`),
  );
  return { runs: runsPage(page), platform, kept };
}
/** Answers a run read with this problem. */
const refuseRead =
  (status: number, code: string, message: string) => (route: Route) =>
    route.fulfill({
      status,
      contentType: "application/problem+json",
      body: JSON.stringify({ code, message }),
    });
/** Long enough for Debug to copy, execute and say so if it started: it didn't. */
async function noDebugStarted(
  page: Page,
  platform: RunsPlatform,
  kept: KeptDrafts,
) {
  await page.clock.runFor(11_000);
  expect(outputReads(platform.requests)).toEqual([]);
  expect(kept.saved).toEqual([]);
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

test("a Debug request whose run didn't load never starts Debug later", async ({
  page,
}) => {
  const { runs, platform, kept } = await debugFromOperate(
    page,
    refuseRead(500, "WV-INTERNAL", "Try again."),
  );
  await expect(
    page.getByText("Studio can't show this run's data."),
  ).toBeVisible();

  // The person leaves the Runs tab, comes back, and chooses the run to read it.
  await runs.tabs.getByRole("tab", { name: "Canvas", exact: true }).click();
  await runs.tabs.getByRole("tab", { name: "Runs" }).click();
  await expect(runs.rows).toHaveCount(listedKinds.length + 1);
  await expect(runs.canvas.locator(".run-header .run-caption")).toBeVisible();
  await choose(page, runs, RUN_IDS.failed);
  await noDebugStarted(page, platform, kept);
  await expect(runs.tabs.getByRole("tab", { name: "Runs" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("a Debug request whose run didn't load is used up without leaving the tab", async ({
  page,
}) => {
  const { runs, platform, kept } = await debugFromOperate(
    page,
    refuseRead(500, "WV-INTERNAL", "Try again."),
  );
  await expect(
    page.getByText("Studio can't show this run's data."),
  ).toBeVisible();
  // On the same tab: another run, then the run Debug asked for.
  await choose(page, runs, RUN_IDS.retry);
  await choose(page, runs, RUN_IDS.failed);
  await noDebugStarted(page, platform, kept);
});

test("a Debug request is forgotten when the platform refuses its run", async ({
  page,
}) => {
  const { runs, platform, kept } = await debugFromOperate(
    page,
    refuseRead(403, "WV-FORBIDDEN", "Not allowed."),
  );
  await expect(runs.panel).toContainText("You need run.read in development.");
  // Allowed again: Refresh lists the runs, and the person chooses the run.
  await runs.panel.getByRole("button", { name: "Refresh runs" }).click();
  await choose(page, runs, RUN_IDS.failed);
  await noDebugStarted(page, platform, kept);
});

test("a Debug request is forgotten when another run is chosen before its run loads", async ({
  page,
}) => {
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  const { runs, platform, kept } = await debugFromOperate(
    page,
    async (route) => {
      await held;
      await route.fallback();
    },
  );
  // While the run Debug asked for loads, the person chooses another run,
  // which is still loading too when they choose the first one again.
  let releaseOther = () => {};
  const other = new Promise<void>((done) => (releaseOther = done));
  await page.route(new RegExp(`/runs/${RUN_IDS.retry}$`), async (route) => {
    await other;
    await route.fallback();
  });
  await runs.row(RUN_IDS.retry).click();
  await expect(runs.canvas.locator(".run-header h2")).toHaveText(
    `Run ${RUN_IDS.retry.slice(0, 8)}`,
  );
  release();
  await choose(page, runs, RUN_IDS.failed);
  await noDebugStarted(page, platform, kept);
  releaseOther();
});
