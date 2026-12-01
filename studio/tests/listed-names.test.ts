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
import { describe, expect, it } from "vitest";
import { listedNames } from "../src/app/editor/state/listed-names";

describe("names in one line", () => {
  it("joins every name with commas and a last and", () => {
    expect(listedNames([])).toBe("");
    expect(listedNames(["a"])).toBe("a");
    expect(listedNames(["a", "b"])).toBe("a and b");
    expect(listedNames(["a", "b", "c", "d", "e"])).toBe("a, b, c, d and e");
  });
  it("names the most it may, then says how many more", () => {
    expect(listedNames(["a", "b", "c"], 3)).toBe("a, b and c");
    expect(listedNames(["a", "b", "c", "d"], 3)).toBe("a, b, c and 1 more");
    expect(listedNames(["a", "b", "c", "d", "e", "f"], 3)).toBe(
      "a, b, c and 3 more",
    );
  });
});
