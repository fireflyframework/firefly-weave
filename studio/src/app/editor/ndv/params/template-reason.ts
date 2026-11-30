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
// Why a field that takes text templates can't fill them on this platform:
// `{{` typed in its Fixed text stays as typed, and a saved template or joined
// list needs a feature the platform lacks. The sentence for a saved formula
// is the grammar's own, read by parsing it, so it never drifts from what the
// formula editor says.
import { parseFormula, type ParseOptions } from "../../formula/grammar";
import { printFormula } from "../../formula/printer";
import type { ParamSpec } from "../registry";
import type { ParamValue } from "./value-io";

/** What the line under a Fixed field says once its text holds `{{` on a platform without text templates. */
export const TEXT_TEMPLATES_REASON =
  "Text templates need a platform that supports them (text.concat). Runs use this text as typed, braces included.";
/** The grammar's code for a formula that needs text templates or joined lists the platform lacks. */
export const TEMPLATE_CODE = "WV-FORMULA-TEMPLATE";

/**
 * The reason for a template-capable field, or null when there is none or
 * while the platform's features are unknown (`options` null). A URL path is
 * always a template and has its own rules.
 */
export function templateReason(
  spec: ParamSpec,
  value: ParamValue,
  options: ParseOptions | null,
): string | null {
  if (!spec.templateCapable || spec.type === "urlTemplate" || !options)
    return null;
  if (value.mode === "fixed")
    return typeof value.value === "string" &&
      value.value.includes("{{") &&
      !options.features.includes("text.concat")
      ? TEXT_TEMPLATES_REASON
      : null;
  if (value.mode !== "mapped") return null;
  const text = printFormula(value.expression);
  if (text === null) return null;
  const parsed = parseFormula(text, options);
  return parsed.kind === "error" && parsed.error.code === TEMPLATE_CODE
    ? parsed.error.message
    : null;
}
