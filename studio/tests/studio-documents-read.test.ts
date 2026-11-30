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
// Reading a platform draft's studio document: a 404 means it has none, and
// an answer that isn't a document of the kind asked for is a failed read,
// never "none" (Studio would then save over the platform's copy).
import { describe, expect, it } from "vitest";
import {
  readStudioDocument,
  StudioDocumentUnreadable,
} from "../src/app/editor/state/studio-documents";

const api = (answer: () => unknown) =>
  ({
    project: "p",
    request: async () => answer(),
  }) as never;

describe("reading a platform draft's test data", () => {
  it("is none when the platform has none", async () => {
    const missing = api(() => {
      throw Object.assign(new Error("Not found"), { status: 404 });
    });
    expect(await readStudioDocument(missing, "d-1", "test-data")).toBeNull();
  });

  it("refuses an answer that isn't a test data document", async () => {
    const answers: unknown[] = [
      { kind: "test-data", revision: "3", document: { pins: {} } },
      { kind: "canvas", revision: 3, document: {} },
      { kind: "test-data", revision: 3, document: [] },
      null,
    ];
    for (const answer of answers)
      await expect(
        readStudioDocument(
          api(() => answer),
          "d-1",
          "test-data",
        ),
      ).rejects.toBeInstanceOf(StudioDocumentUnreadable);
  });

  it("reads a test data document", async () => {
    const answer = {
      kind: "test-data",
      revision: 3,
      document: { schemaVersion: 1 },
    };
    expect(
      await readStudioDocument(
        api(() => answer),
        "d-1",
        "test-data",
      ),
    ).toEqual(answer);
  });
});
