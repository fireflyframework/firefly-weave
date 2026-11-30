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
// A Text template is a Transform whose value is text: plain text, a template
// (`concat`) or a joined list (`join`). The Text field edits all three, so the
// tile, step details' header and the run log name the step by what it makes.

/** The subtitle of a Text template on the canvas and in step details. */
export const TEXT_TEMPLATE = "Text template";
/** Its `<weave-icon>`: the text cursor. */
export const TEXT_TEMPLATE_ICON = "textTemplate";
/** Under the empty Text field, on a platform with text templates: how to add data. */
export const TEXT_FIELD_HINT =
  "Type the text. Type {{ to insert data from earlier steps.";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** True for `{literal: <text>}`, and a `concat` or `join` call, each with no other key. */
export function isTextValue(value: unknown): boolean {
  if (!isRecord(value) || Object.keys(value).length !== 1) return false;
  if (typeof value["literal"] === "string") return true;
  const op = value["op"];
  return (
    isRecord(op) &&
    (op["name"] === "concat" || op["name"] === "join") &&
    Array.isArray(op["args"])
  );
}

/** True while the text is still empty: `{literal: ""}`, or a `concat` of empty text only (the new step's `concat("")`). */
export function isEmptyText(value: unknown): boolean {
  if (!isRecord(value) || Object.keys(value).length !== 1) return false;
  if ("literal" in value) return value["literal"] === "";
  const op = value["op"];
  return (
    isRecord(op) &&
    op["name"] === "concat" &&
    Array.isArray(op["args"]) &&
    op["args"].every(
      (arg) =>
        isRecord(arg) && Object.keys(arg).length === 1 && arg["literal"] === "",
    )
  );
}
