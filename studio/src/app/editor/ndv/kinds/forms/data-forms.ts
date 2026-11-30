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
// Transform and Decision table. A transform builds fields from Fixed or
// Mapped values; a decision table maps its input row by row, or as a whole.
import type { Step } from "../../../../model";
import { escapeSegment } from "../../../../forms/core/json";
import { paramsFromSchema } from "../../params/schema-params";
import type {
  FieldAction,
  FormSpec,
  KindContext,
  NdvContext,
  ParamSpec,
} from "../../registry";
import { isRecord, schemaOf, specOf } from "../shared";
import { isTextValue, TEXT_FIELD_HINT } from "../text-template";
import { wholeMapping } from "./shared";

const literalObject = (value: unknown): boolean =>
  value === undefined ||
  (isRecord(value) &&
    ("object" in value || ("literal" in value && isRecord(value["literal"]))));

export const transformForm = (step: Step, ctx?: KindContext): FormSpec => ({
  fields: [
    isTextValue(step["value"])
      ? {
          id: "value-text",
          path: ["value"],
          type: "multiline",
          label: "Text",
          required: true,
          mapping: "both",
          templateCapable: true,
          default: "",
          whenRemoved: "default",
          // While the text is empty: how to add data, where the platform
          // can fill placeholders. The line hides it once there is text, so
          // the field stays the same field while the person types.
          ...(ctx?.features.includes("text.concat")
            ? { hint: TEXT_FIELD_HINT, hintWhileEmpty: true }
            : {}),
        }
      : literalObject(step["value"]) || wholeMapping(step["value"])
        ? {
            id: "value",
            path: ["value"],
            type: "keyValue",
            label: "Fields",
            mapping: "both",
            default: {},
            whenRemoved: "default",
            addLabel: "Add field",
            hint: "Drag input fields here, or add a field.",
          }
        : {
            id: "value-any",
            path: ["value"],
            type: "json",
            label: "Fields",
            mapping: "both",
            default: {},
            whenRemoved: "default",
            hint: "This value isn't a set of fields; edit it as JSON or map it.",
          },
  ],
});

/** Edit table opens the grid on the step's table; New table starts one named after the step. */
const tableActions: FieldAction[] = [
  {
    id: "edit-table",
    label: "Edit table",
    icon: "edit",
    run: (ndv) => ndv.openParameterComponent?.("decisionTable", "grid"),
    disabled: (step, ndv) => {
      const uses = typeof step["uses"] === "string" ? step["uses"] : "";
      if (!uses) return "Choose a table first.";
      return ndv.tables?.document(uses)
        ? null
        : `Read ${uses} first: connect to the platform.`;
    },
  },
  {
    id: "new-table",
    label: "New table",
    icon: "plus",
    run: (ndv) => {
      void ndv.tables?.newTable().then((uses) => {
        if (uses) ndv.openParameterComponent?.("decisionTable", "grid");
      });
    },
  },
];

const tableChoices = (ndv: NdvContext) =>
  ndv.catalog
    .tables()
    .then((rows) => rows.map((row) => ({ value: row.uses, label: row.title })));

export function decisionTableForm(step: Step, ctx: KindContext): FormSpec {
  const uses = String(step["uses"] ?? "");
  const input = schemaOf(
    specOf(uses ? ctx.tableContract(uses) : null)["inputSchema"],
  );
  const table = {
    id: "table",
    path: ["uses"],
    type: "resource" as const,
    label: "Table",
    required: true,
    requiredText: "Choose a decision table.",
    placeholder: "payment-policy@1.0.0",
    hint: "The workflow uses this exact published version.",
    choices: tableChoices,
    emptyChoices: (ndv: NdvContext) => ndv.catalog.tablesNote?.() ?? null,
    actions: tableActions,
  };
  if (!input) return { fields: [table] };
  const rows = paramsFromSchema(input, ["with"], { idPrefix: "input." });
  const schema = ctx.workflow.spec.inputSchema;
  const properties =
    isRecord(schema) && isRecord(schema["properties"])
      ? schema["properties"]
      : {};
  const required =
    isRecord(schema) && Array.isArray(schema["required"])
      ? schema["required"]
      : [];
  // Enumerating a whole input must not drop extra keys or introduce references
  // to optional keys that may be absent when the workflow runs.
  const enumerable =
    isRecord(schema) &&
    schema["type"] === "object" &&
    schema["additionalProperties"] === false &&
    (schema["patternProperties"] === undefined ||
      (isRecord(schema["patternProperties"]) &&
        !Object.keys(schema["patternProperties"]).length)) &&
    Object.keys(properties).every((key) => required.includes(key));
  if (
    isRecord(step["with"]) &&
    Object.keys(step["with"]).length === 1 &&
    step["with"]["ref"] === "/input" &&
    enumerable
  ) {
    const referenceProjection = {
      pointer: "/input",
      values: Object.fromEntries(
        Object.keys(properties).map((key) => [
          key,
          { ref: `/input/${escapeSegment(key)}` },
        ]),
      ),
    };
    const project = (param: ParamSpec): ParamSpec => ({
      ...param,
      referenceProjection,
      ...(param.children
        ? {
            children: (owner, kind) =>
              param.children!(owner, kind).map(project),
          }
        : {}),
    });
    return {
      fields: [table, ...rows.fields.map(project)],
      options: rows.options?.map(project),
    };
  }
  if (wholeMapping(step["with"]))
    return {
      fields: [
        table,
        {
          id: "input",
          path: ["with"],
          type: "fields",
          label: "Table input",
          mapping: "both",
          default: {},
          whenRemoved: "default",
          hint: "The whole input is mapped. Switch to Fixed to fill it field by field.",
          children: () => rows.fields,
        },
      ],
    };
  return { fields: [table, ...rows.fields], options: rows.options };
}
