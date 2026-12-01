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
// The host can hold another person's sign-in before Studio has read who it
// is (a sign-in finished in the browser, noticed at the next poll). A
// message or key typed on Operate's Logs and Runs pages in that moment is
// sent only for the person who typed it: the platform refuses a read made
// for someone else and answers nothing, Studio reads who is signed in, and
// the page starts again for them without what was typed.
import { expect, test, type Page, type Route } from "@playwright/test";
import { acmePlatform, platformHost } from "./platform-host";

test.use({ viewport: { width: 1440, height: 900 } });

const NOW = "2026-11-18T10:54:10Z";

interface Read {
  /** Whose sign-in the platform held when the read arrived. */
  person: string;
  /** The person Studio made the read for, when it named one. */
  madeFor: string | null;
  query: URLSearchParams;
  refused: boolean;
}

/**
 * Jane is signed in. `switchTo` makes the platform hold another person's
 * sign-in without telling Studio, as a sign-in finished in the browser
 * does until Studio's next poll. The platform answers `path` reads as its
 * authentication does: a read made for someone else than the person signed
 * in is refused with WV-PRINCIPAL-CHANGED, and nothing is read.
 */
async function signedInAsJane(page: Page, path: string, empty: unknown) {
  await page.clock.install({ time: new Date(NOW) });
  let person = "jane";
  const host = await platformHost(page, {
    platforms: [acmePlatform()],
    active: "Acme",
    test: (current) => ({
      json: {
        session: current.session(),
        identity: {
          ...current.identity(),
          principal_id: `principal-${person}`,
        },
        workspaces: current.current?.workspaces ?? [],
        truncated: false,
        workspace_revoked: false,
      },
    }),
  });
  await page.route("**/studio/api/api/v1/identity", (route) =>
    route.fulfill({
      json: { ...host.identity(), principal_id: `principal-${person}` },
    }),
  );
  const reads: Read[] = [];
  await page.route(path, async (route: Route) => {
    const madeFor = route.request().headers()["x-weave-principal"] ?? null;
    const refused = madeFor !== null && madeFor !== `principal-${person}`;
    reads.push({
      person,
      madeFor,
      query: new URL(route.request().url()).searchParams,
      refused,
    });
    await route
      .fulfill(
        refused
          ? {
              status: 409,
              json: {
                code: "WV-PRINCIPAL-CHANGED",
                message:
                  "This request was made for another person; nothing was changed.",
              },
            }
          : { json: empty },
      )
      .catch(() => undefined);
  });
  return {
    reads,
    switchTo: (next: string) => (person = next),
  };
}

test("a message typed for one person is never searched in the next person's sign-in", async ({
  page,
}) => {
  const { reads, switchTo } = await signedInAsJane(
    page,
    "**/execution-logs**",
    { items: [], next_cursor: null },
  );
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  const message = page.getByLabel("Message contains");
  await message.fill("jane-private-search");
  await page.clock.runFor(500);
  await expect
    .poll(() => reads.at(-1)?.query.get("contains"))
    .toBe("jane-private-search");
  expect(reads.at(-1)).toMatchObject({ person: "jane", refused: false });
  // John's sign-in finished in the browser; Studio hasn't read it yet.
  switchTo("john");
  await message.fill("jane-private-search-2");
  await page.clock.runFor(500);
  const typed = () =>
    reads.find(
      (read) => read.query.get("contains") === "jane-private-search-2",
    );
  await expect.poll(typed).toBeTruthy();
  // Made for Jane: the platform, now holding John's sign-in, answers nothing.
  expect(typed()).toMatchObject({
    person: "john",
    madeFor: "principal-jane",
    refused: true,
  });
  // Studio reads who is signed in, and the page starts again for John.
  await expect(message).toHaveValue("");
  await expect
    .poll(
      () =>
        reads.filter((read) => !read.refused && read.person === "john").length,
    )
    .toBeGreaterThan(0);
  for (const read of reads.filter((item) => item.person === "john")) {
    if (read.query.has("contains")) expect(read.refused).toBe(true);
    if (!read.refused) expect(read.madeFor).toBe("principal-john");
  }
  for (const read of reads.filter((item) => item.person === "jane"))
    expect(read.madeFor).toBe("principal-jane");
  await expect(page.locator(".logs-page")).not.toContainText(
    "signed in as someone else",
  );
});

test("a business key typed for one person is never searched in the next person's sign-in", async ({
  page,
}) => {
  const { reads, switchTo } = await signedInAsJane(
    page,
    "**/run-summaries?**",
    { items: [], next_cursor: null },
  );
  await page.getByRole("button", { name: "Runs", exact: true }).click();
  await expect
    .poll(() => reads.filter((read) => read.person === "jane").length)
    .toBeGreaterThan(0);
  const key = page.getByLabel("Business key");
  await key.fill("jane-secret");
  await page.clock.runFor(500);
  await expect
    .poll(() => reads.at(-1)?.query.get("business_key"))
    .toBe("jane-secret");
  expect(reads.at(-1)).toMatchObject({ person: "jane", refused: false });
  // John's sign-in finished in the browser; Studio hasn't read it yet.
  switchTo("john");
  await key.fill("jane-secret-2");
  await page.clock.runFor(500);
  const typed = () =>
    reads.find((read) => read.query.get("business_key") === "jane-secret-2");
  await expect.poll(typed).toBeTruthy();
  // Made for Jane: the platform, now holding John's sign-in, answers nothing.
  expect(typed()).toMatchObject({
    person: "john",
    madeFor: "principal-jane",
    refused: true,
  });
  // Studio reads who is signed in, and the page starts again for John.
  await expect(key).toHaveValue("");
  await expect
    .poll(
      () =>
        reads.filter((read) => !read.refused && read.person === "john").length,
    )
    .toBeGreaterThan(0);
  for (const read of reads.filter((item) => item.person === "john")) {
    if (read.query.has("business_key")) expect(read.refused).toBe(true);
    if (!read.refused) expect(read.madeFor).toBe("principal-john");
  }
  for (const read of reads.filter((item) => item.person === "jane"))
    expect(read.madeFor).toBe("principal-jane");
});
