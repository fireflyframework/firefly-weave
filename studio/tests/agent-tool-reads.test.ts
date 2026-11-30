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
// What Studio knows of an agent's tool's action or workflow: read, being
// read, couldn't be read (and why), or not in this project. A read starts
// the first time anything asks, and asks the platform once per version.
import { describe, expect, it } from "vitest";
import { ApiError } from "../src/app/api";
import {
  ToolReads,
  editorToolReads,
  workflowRead,
  type ToolReadsEditor,
  type ToolReadsHost,
} from "../src/app/editor/agents/tool-reads";

const DOC = { kind: "Action", spec: { sideEffect: "read_only" } };
interface Fake extends ToolReadsHost {
  calls: string[];
  answers: Map<string, () => Promise<unknown>>;
  kept: Map<string, Record<string, unknown>>;
  connected: boolean;
  readable: boolean;
  account: string;
}
function fake(ids: Record<string, string> = {}): Fake {
  const host: Fake = {
    calls: [],
    answers: new Map(),
    kept: new Map(),
    connected: true,
    readable: true,
    account: "a",
    scope: () => (host.connected ? host.account : null),
    canRead: () => host.readable,
    documents: () => host.kept,
    actionId: async (uses) => ids[uses] ?? null,
    exportAction: (id) => {
      host.calls.push(id);
      return (
        host.answers.get(id)?.() ?? Promise.resolve({ document: { ...DOC } })
      );
    },
    keep: (uses, document) => host.kept.set(uses, document),
  };
  return host;
}
const settle = () => new Promise((done) => setTimeout(done, 0));
const failing = (status: number, code?: string) => () =>
  Promise.reject(
    new ApiError(
      status,
      code ? { code, message: "refused" } : { detail: "refused" },
    ),
  );

describe("an agent tool's action, as Studio reads it", () => {
  it("is read at once when Studio already holds its document, with no request", () => {
    const host = fake({ "records.get@1.0.0": "id-1" });
    host.kept.set("records.get@1.0.0", DOC);
    const reads = new ToolReads(host);
    expect(reads.action("records.get@1.0.0")).toEqual({
      state: "read",
      document: DOC,
    });
    expect(host.calls).toEqual([]);
  });

  it("is being read until its export arrives, asked for once, then read", async () => {
    const host = fake({ "records.get@1.0.0": "id-1" });
    const reads = new ToolReads(host);
    const before = reads.version();
    expect(reads.action("records.get@1.0.0")).toEqual({ state: "reading" });
    expect(reads.action("records.get@1.0.0")).toEqual({ state: "reading" });
    await settle();
    expect(host.calls).toEqual(["id-1"]);
    expect(reads.version()).toBeGreaterThan(before);
    expect(reads.action("records.get@1.0.0")).toEqual({
      state: "read",
      document: DOC,
    });
  });

  it("couldn't be read when the platform fails, may not be read with a 403, and isn't in the project with the platform's own 404", async () => {
    const host = fake({
      "records.update@2.0.0": "id-2",
      "records.secret@1.0.0": "id-3",
      "records.gone@1.0.0": "id-4",
    });
    host.answers.set("id-2", failing(500));
    host.answers.set("id-3", failing(403));
    host.answers.set("id-4", failing(404, "WV-NOT-FOUND"));
    const reads = new ToolReads(host);
    reads.action("records.update@2.0.0");
    reads.action("records.secret@1.0.0");
    reads.action("records.gone@1.0.0");
    await settle();
    expect(reads.action("records.update@2.0.0")).toEqual({
      state: "failed",
      cause: "unavailable",
    });
    expect(reads.action("records.secret@1.0.0")).toEqual({
      state: "failed",
      cause: "forbidden",
    });
    expect(reads.action("records.gone@1.0.0")).toEqual({ state: "missing" });
    // A failure isn't asked again by itself.
    expect(host.calls).toEqual(["id-2", "id-3", "id-4"]);
  });

  it("couldn't be read when a 404 isn't the platform's not-found answer", async () => {
    const host = fake({ "records.get@1.0.0": "id-1" });
    host.answers.set("id-1", () =>
      Promise.reject(new ApiError(404, { detail: "Not Found" })),
    );
    const reads = new ToolReads(host);
    reads.action("records.get@1.0.0");
    await settle();
    expect(reads.action("records.get@1.0.0")).toEqual({
      state: "failed",
      cause: "unavailable",
    });
  });

  it("isn't in the project when the project's action list doesn't have its version", async () => {
    const reads = new ToolReads(fake());
    reads.action("records.look-up@1.2.0");
    await settle();
    expect(reads.action("records.look-up@1.2.0")).toEqual({
      state: "missing",
    });
  });

  it("couldn't be read when the export answers with no definition, and is read again on Try again", async () => {
    const host = fake({ "records.update@2.0.0": "id-2" });
    host.answers.set("id-2", () => Promise.resolve({}));
    const reads = new ToolReads(host);
    reads.action("records.update@2.0.0");
    await settle();
    expect(reads.action("records.update@2.0.0")).toEqual({
      state: "failed",
      cause: "no-definition",
    });
    host.answers.delete("id-2");
    reads.retry("records.update@2.0.0");
    await settle();
    expect(reads.action("records.update@2.0.0").state).toBe("read");
  });

  it("can't be read without a platform or the catalog permission, and asks nothing", () => {
    const host = fake({ "records.get@1.0.0": "id-1" });
    const reads = new ToolReads(host);
    host.connected = false;
    expect(reads.action("records.get@1.0.0")).toEqual({
      state: "failed",
      cause: "offline",
    });
    host.connected = true;
    host.readable = false;
    expect(reads.action("records.get@1.0.0")).toEqual({
      state: "failed",
      cause: "forbidden",
    });
    expect(host.calls).toEqual([]);
  });

  it("keeps the failure while Try again reads, then shows what arrived", async () => {
    const host = fake({ "records.update@2.0.0": "id-2" });
    host.answers.set("id-2", failing(500));
    const reads = new ToolReads(host);
    reads.action("records.update@2.0.0");
    await settle();
    host.answers.delete("id-2");
    reads.retry("records.update@2.0.0");
    expect(reads.action("records.update@2.0.0")).toEqual({
      state: "failed",
      cause: "unavailable",
      retrying: true,
    });
    await settle();
    expect(reads.action("records.update@2.0.0")).toEqual({
      state: "read",
      document: DOC,
    });
    expect(host.calls).toEqual(["id-2", "id-2"]);
  });

  it("forgets a failure, and a late answer, once Studio works for another account", async () => {
    const host = fake({ "records.update@2.0.0": "id-2" });
    host.answers.set("id-2", failing(500));
    const reads = new ToolReads(host);
    reads.action("records.update@2.0.0");
    await settle();
    host.account = "b";
    host.answers.delete("id-2");
    expect(reads.action("records.update@2.0.0")).toEqual({ state: "reading" });
    // The answer of the first account arrives after the switch: dropped.
    let release!: (value: unknown) => void;
    host.answers.set("id-2", () => new Promise((done) => (release = done)));
    host.account = "c";
    reads.action("records.update@2.0.0");
    await settle();
    host.account = "d";
    release({ document: DOC });
    await settle();
    expect(host.kept.size).toBe(0);
  });

  it("asks for many versions at most three at a time", async () => {
    const ids: Record<string, string> = {};
    for (let n = 0; n < 7; n++) ids[`a${n}@1.0.0`] = `id-${n}`;
    const host = fake(ids);
    const open: (() => void)[] = [];
    let most = 0;
    for (const id of Object.values(ids))
      host.answers.set(
        id,
        () =>
          new Promise((done) => {
            open.push(() => done({ document: DOC }));
            most = Math.max(most, open.length);
          }),
      );
    const reads = new ToolReads(host);
    for (const uses of Object.keys(ids)) reads.action(uses);
    for (let round = 0; round < 10; round++) {
      await settle();
      open.splice(0).forEach((done) => done());
    }
    await settle();
    expect(most).toBe(3);
    expect(host.calls).toHaveLength(7);
  });
});

describe("an agent tool's workflow, as Studio reads it", () => {
  const contract = { inputSchema: { type: "object" } };
  it("follows the project's catalog: being read, read, couldn't, or not there", () => {
    expect(workflowRead({ kind: "loading" }, null)).toEqual({
      state: "reading",
    });
    expect(
      workflowRead({ kind: "ready", lock: {} as never }, contract),
    ).toEqual({ state: "read", document: contract });
    expect(workflowRead({ kind: "ready", lock: {} as never }, null)).toEqual({
      state: "missing",
    });
    expect(workflowRead({ kind: "failed", message: "x" }, null)).toEqual({
      state: "failed",
      cause: "unavailable",
    });
    expect(workflowRead({ kind: "forbidden" }, null)).toEqual({
      state: "failed",
      cause: "forbidden",
    });
    expect(workflowRead({ kind: "offline" }, null)).toEqual({
      state: "failed",
      cause: "offline",
    });
  });
  it("is read from a draft on this computer whatever the catalog says", () => {
    expect(workflowRead({ kind: "offline" }, contract)).toEqual({
      state: "read",
      document: contract,
    });
  });
});

describe("finding an action's export in the project's action list", () => {
  /**
   * An editor whose action list has `pages` of rows, read one page per call.
   * A page at `failAt` fails as the app's loader fails an extra page: the
   * list stays ready and keeps its cursor.
   */
  function editor(pages: string[][], failList = false, failAt = -1) {
    const asked: string[] = [];
    let read = 0;
    const e: ToolReadsEditor & {
      asked: string[];
      appends: number;
      failAt: number;
    } = {
      asked,
      appends: 0,
      failAt,
      profile: {},
      api: {
        project: "/p",
        request: async <T>(path: string) => {
          asked.push(path);
          return { document: { ...DOC } } as T;
        },
      },
      catalogState: "idle",
      actionVersions: [],
      actionNextCursor: null,
      catalogContracts: new Map(),
      can: () => true,
      loadActionCatalog: async (append = false) => {
        if (failList) {
          e.catalogState = "error" as never;
          return;
        }
        if (!append) read = 0;
        else e.appends++;
        if (append && read === e.failAt) return;
        const rows = pages[read].map((uses) => {
          const [name, version] = uses.split("@");
          return { id: `id-${uses}`, name, version };
        });
        (e as { actionVersions: unknown[] }).actionVersions = append
          ? [...e.actionVersions, ...rows]
          : rows;
        read++;
        (e as { actionNextCursor: string | null }).actionNextCursor =
          read < pages.length ? `c${read}` : null;
        (e as { catalogState: string }).catalogState = "ready";
      },
      cacheContract: (uses, document) =>
        (e.catalogContracts as Map<string, unknown>).set(uses, document),
      refreshView: () => undefined,
    };
    return e;
  }
  it("reads pages until the version shows, then exports it by its ID", async () => {
    const pages = Array.from({ length: 30 }, (_, n) => [`a${n}@1.0.0`]);
    const host = editor(pages);
    const reads = editorToolReads(host);
    reads.action("a29@1.0.0");
    await settle();
    await settle();
    expect(host.asked).toEqual(["/p/actions/id-a29%401.0.0/export"]);
    expect(reads.action("a29@1.0.0").state).toBe("read");
  });
  it("says a version the whole list doesn't have isn't in this project", async () => {
    const reads = editorToolReads(editor([["a@1.0.0"], ["b@1.0.0"]]));
    reads.action("c@1.0.0");
    await settle();
    expect(reads.action("c@1.0.0")).toEqual({ state: "missing" });
  });
  it("says it couldn't read the action when the list can't be read", async () => {
    const reads = editorToolReads(editor([], true));
    reads.action("a@1.0.0");
    await settle();
    expect(reads.action("a@1.0.0")).toEqual({
      state: "failed",
      cause: "unavailable",
    });
  });
  it("says it couldn't read the action when an extra page of the list fails, and stops asking for it", async () => {
    const host = editor([["a@1.0.0"], ["b@1.0.0"], ["c@1.0.0"]], false, 1);
    const reads = editorToolReads(host);
    reads.action("c@1.0.0");
    await settle();
    expect(reads.action("c@1.0.0")).toEqual({
      state: "failed",
      cause: "unavailable",
    });
    expect(host.appends).toBe(1);
    expect(host.asked).toEqual([]);
  });
  it("reads on when another caller's page request replaced its own, and finds the version", async () => {
    const host = editor([["a@1.0.0"], ["b@1.0.0"], ["c@1.0.0"]]);
    const load = host.loadActionCatalog!;
    let replaced = false;
    host.loadActionCatalog = async (append, force) => {
      // The app drops an older page request when another caller asks for
      // the next page: the list stays where it was while that one runs.
      if (append && !replaced) {
        replaced = true;
        (host as { catalogAppending: boolean }).catalogAppending = true;
        return;
      }
      (host as { catalogAppending: boolean }).catalogAppending = false;
      await load(append, force);
    };
    const reads = editorToolReads(host);
    reads.action("c@1.0.0");
    await settle();
    await settle();
    expect(reads.action("c@1.0.0").state).toBe("read");
    expect(host.asked).toEqual(["/p/actions/id-c%401.0.0/export"]);
  });
  it("reads on from the failed page on Try again, and finds the version", async () => {
    const host = editor([["a@1.0.0"], ["b@1.0.0"], ["c@1.0.0"]], false, 1);
    const reads = editorToolReads(host);
    reads.action("c@1.0.0");
    await settle();
    host.failAt = -1;
    reads.retry("c@1.0.0");
    await settle();
    await settle();
    expect(reads.action("c@1.0.0").state).toBe("read");
    expect(host.asked).toEqual(["/p/actions/id-c%401.0.0/export"]);
  });
  it("couldn't be found past 40 pages of the list, which isn't the same as missing", async () => {
    const pages = Array.from({ length: 45 }, (_, n) => [`a${n}@1.0.0`]);
    const host = editor(pages);
    const reads = editorToolReads(host);
    reads.action("a44@1.0.0");
    await settle();
    await settle();
    expect(reads.action("a44@1.0.0")).toEqual({ state: "unfound" });
    expect(host.appends).toBe(40);
    expect(host.asked).toEqual([]);
  });
  it("couldn't be read when the list names the version without an ID, and asks for no export", async () => {
    const host = editor([["a@1.0.0"]]);
    const load = host.loadActionCatalog!;
    host.loadActionCatalog = async (append, force) => {
      await load(append, force);
      (host as { actionVersions: unknown[] }).actionVersions = [
        { name: "a", version: "1.0.0" },
      ];
    };
    const reads = editorToolReads(host);
    reads.action("a@1.0.0");
    await settle();
    expect(reads.action("a@1.0.0")).toEqual({
      state: "failed",
      cause: "no-definition",
    });
    expect(host.asked).toEqual([]);
  });
});
