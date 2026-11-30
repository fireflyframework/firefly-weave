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
import { describe, it, expect } from "vitest";
import {
  detailParts,
  headingAt,
  optionText,
  selectOptions,
  valueFit,
} from "../src/app/forms/ui/select";

describe("themed choice options", () => {
  it("filters every word over the label, group and explanation", () => {
    const options = [
      {
        value: "one",
        label: "Customer number",
        description: "The external account",
        group: "Inputs",
      },
      {
        value: "two",
        label: "Invoice number",
        description: "The issued invoice",
        group: "Results",
      },
    ];
    expect(selectOptions(options, "input account")).toEqual([options[0]]);
    expect(selectOptions(options, "invoice missing")).toEqual([]);
  });
  it("keeps option order and first identity including the optional empty choice", () => {
    const options = [
      { value: "", label: "Not set" },
      { value: "a", label: "A" },
      { value: "a", label: "Duplicate" },
      { value: "b", label: "B" },
    ];
    expect(selectOptions(options, "")).toEqual([
      options[0],
      options[1],
      options[3],
    ]);
  });
  it("heads each workflow's versions with its name, inside their group", () => {
    const options = [
      {
        value: "a@2",
        label: "a 2.0.0",
        group: "In this project",
        heading: "a",
      },
      {
        value: "a@1",
        label: "a 1.0.0",
        group: "In this project",
        heading: "a",
      },
      {
        value: "b@1",
        label: "b 1.0.0",
        group: "In this project",
        heading: "b",
      },
      {
        value: "a@0",
        label: "a 0.1.0",
        group: "On this computer",
        heading: "a",
      },
      { value: "c", label: "Plain" },
    ];
    expect(options.map((_, index) => headingAt(options, index))).toEqual([
      "a",
      null,
      "b",
      "a",
      null,
    ]);
    // Under its heading a row shows what follows the name; elsewhere its label.
    expect(options.map(optionText)).toEqual([
      "2.0.0",
      "1.0.0",
      "1.0.0",
      "0.1.0",
      "Plain",
    ]);
    // The same name heads its versions again in the next group.
    const across = [
      {
        value: "a@1",
        label: "a 1.0.0",
        group: "In this project",
        heading: "a",
      },
      {
        value: "a@0",
        label: "a 0.1.0",
        group: "On this computer",
        heading: "a",
      },
    ];
    expect(headingAt(across, 1)).toBe("a");
    expect(optionText({ value: "x", label: "other 1.0.0", heading: "a" })).toBe(
      "other 1.0.0",
    );
  });
  it("finds a version by its workflow's name", () => {
    const options = [
      { value: "a@2", label: "a 2.0.0", heading: "a" },
      { value: "b@1", label: "b 1.0.0", heading: "b" },
    ];
    expect(selectOptions(options, "a 2")).toEqual([options[0]]);
  });
});

describe("a chosen value with its detail and tag", () => {
  const widths = { text: 60, detail: 140, tag: 70, gap: 8 };
  it("keeps the value, its detail and its tag on one row when all fit", () => {
    expect(valueFit({ ...widths, available: 286 })).toBe("one");
  });
  it("drops the tag whole before the detail gives way", () => {
    expect(valueFit({ ...widths, available: 285 })).toBe("no-tag");
    expect(valueFit({ ...widths, available: 208 })).toBe("no-tag");
  });
  it("moves the detail to a second line rather than cutting it", () => {
    expect(valueFit({ ...widths, available: 207 })).not.toMatch(
      /^(one|no-tag)$/,
    );
    expect(valueFit({ ...widths, tag: 0, available: 207 })).toBe("two");
  });
  it("brings the tag back at the end of the first line where it fits beside the value", () => {
    expect(valueFit({ ...widths, available: 207 })).toBe("two-tag");
    expect(valueFit({ ...widths, available: 138 })).toBe("two-tag");
    expect(valueFit({ ...widths, available: 137 })).toBe("two");
  });
  it("needs no second line without a detail, and no room for a hidden tag", () => {
    expect(valueFit({ ...widths, detail: 0, available: 40 })).toBe("no-tag");
    expect(valueFit({ ...widths, tag: 0, available: 208 })).toBe("one");
  });
  it("breaks the detail's line only between its parts, never before a dot", () => {
    expect(detailParts("on lab-server-eu-west-1 · OpenAI compatible")).toEqual([
      "on lab-server-eu-west-1\u00a0·",
      "OpenAI compatible",
    ]);
    expect(detailParts("on openai")).toEqual(["on openai"]);
    expect(detailParts(null)).toEqual([]);
  });
});
