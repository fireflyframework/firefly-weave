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
// A control's description reaches screen readers through aria-describedby,
// pointing at an element with the words. That element is hidden: the
// description still reads it, and browse mode doesn't read it a second time
// as text of its own. The desktop app on
// macOS runs in WebKit, where VoiceOver isn't known to read aria-description,
// so a description given that way may never be heard there.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const APP = fileURLToPath(new URL("../src/app", import.meta.url));

function tree(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return tree(path);
    return /\.(?:ts|html)$/.test(name) ? [path] : [];
  });
}

/** Every place a template or code sets aria-description, as "file:line". */
function ariaDescriptions(files: string[]): string[] {
  return files.flatMap((path) =>
    readFileSync(path, "utf8")
      .split("\n")
      .flatMap((line, index) =>
        /(?:\[attr\.)?aria-description\]?\s*=|\bariaDescription\s*=/.test(line)
          ? [`${path}:${index + 1}`]
          : [],
      ),
  );
}

describe("screen-reader descriptions", () => {
  it("are given with aria-describedby, never aria-description", () => {
    const files = tree(APP);
    // The scan read Studio's sources, wherever the run started from.
    expect(files).toContain(join(APP, "app.ts"));
    expect(ariaDescriptions(files)).toEqual([]);
  });
});
