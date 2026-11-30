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
// A step that calls another workflow: which workflow version, its input in
// rows from the called workflow's input, whether this workflow waits for the
// result, and what a failed call does. If it fails exists only for a call
// that waits: choosing Start it and continue hides it, and step details clear
// its choice in the same change, so the compiler's CALL_MODE never fires.
import {
  describeField,
  fieldsOf,
  resolveSchema,
  type ResolveOptions,
} from "../../../../forms/core/resolve";
import { allowsCaller } from "../../../calls/callable-catalog";
import type { Step } from "../../../../model";
import {
  isShownField,
  paramFromField,
  paramsFromSchema,
} from "../../params/schema-params";
import type {
  Choice,
  FieldAction,
  FieldSpec,
  FormSpec,
  KindContext,
  NdvContext,
  ParamSpec,
  Path,
} from "../../registry";
import { isRecord, schemaOf } from "../shared";
import { BUSINESS_KEY_SCHEMA, wholeMapping } from "./shared";

/** A new call step: it waits for the result and sends an empty input until a workflow is chosen. */
export const newCallStep = (id: string): Step => ({
  id,
  // The canvas model's Kind lists the kinds it creates by itself; a call
  // step comes from its own descriptor.
  kind: "callWorkflow" as Step["kind"],
  mode: "wait",
  with: { literal: {} },
});

const calleeOf = (step: Step) => {
  const uses = typeof step["uses"] === "string" ? step["uses"] : "";
  const at = uses.indexOf("@");
  return { uses, name: at > 0 ? uses.slice(0, at) : "" };
};
/** What step details know of the called version: its contract as `workflowContract` gives it. */
function contractOf(
  step: Step,
  ctx: KindContext,
): Record<string, unknown> | null {
  const { uses } = calleeOf(step);
  const contract = uses ? ctx.workflowContract(uses) : null;
  return isRecord(contract) ? contract : null;
}
/** An input schema and where its references resolve. */
export interface TargetInput {
  schema: Record<string, unknown>;
  resolve: ResolveOptions;
}
/** An input schema Studio can read, or null (unknown, or a reference it can't follow). */
export function readableInput(
  inputSchema: unknown,
  schemas: unknown = {},
): TargetInput | null {
  const schema = schemaOf(inputSchema);
  if (!schema) return null;
  const resolve: ResolveOptions = {
    root: schema,
    bundle: isRecord(schemas) ? schemas : {},
  };
  const unresolved =
    resolveSchema(schema, resolve).unresolved.length > 0 ||
    fieldsOf(schema, resolve).some((field) => field.unresolved.length > 0);
  return unresolved ? null : { schema, resolve };
}
/** The called workflow's input. */
function calleeInput(step: Step, ctx: KindContext): TargetInput | null {
  const contract = contractOf(step, ctx);
  return readableInput(contract?.["inputSchema"], contract?.["schemas"]);
}

/** The step's expression fields: its input and its business key. */
export const callFields = (): FieldSpec[] => [
  {
    path: ["with"],
    label: "Input",
    expectedSchema: (step, ctx) => calleeInput(step, ctx)?.schema ?? null,
  },
  {
    path: ["businessKey"],
    label: "Business key",
    templateCapable: true,
    expectedSchema: () => BUSINESS_KEY_SCHEMA,
  },
];

/**
 * The versions this workflow may call, from step details' catalog port. One
 * function for every form, so the field keeps its list while the form is
 * drawn again.
 */
const workflowChoices = (ndv: NdvContext) =>
  ndv.catalog
    .workflows({ callableBy: ndv.workflow.metadata.name })
    .then((rows) =>
      rows.map(
        (row): Choice => ({
          value: row.uses,
          label: row.title,
          ...(row.group ? { group: row.group } : {}),
          ...(row.heading ? { heading: row.heading } : {}),
          ...(row.description ? { description: row.description } : {}),
          ...(row.note ? { note: row.note } : {}),
          ...(row.aside ? { aside: row.aside } : {}),
          ...(row.disabled ? { disabled: row.disabled } : {}),
        }),
      ),
    );

/** Where an input is, what it holds, and what its field says. */
interface InputPlace {
  id: string;
  path: Path;
  /** The stored input. */
  value: unknown;
  /** What takes the input, for the line while Studio can't read it. */
  name: string;
  /** What the group of rows says of itself. */
  rows: Pick<ParamSpec, "label" | "labelHidden" | "hint">;
}
/** Input: rows from the target's input, free-form JSON when Studio can't read it. */
export function inputParams(
  { id, path, value, name, rows: group }: InputPlace,
  target: TargetInput | null,
): ParamSpec[] {
  if (!target)
    return [
      {
        id,
        path,
        type: "json",
        label: "Input",
        mapping: "both",
        hint: `Studio can't read ${name}'s input.`,
      },
    ];
  const { schema: input, resolve } = target;
  const info = describeField("input", input, { ...resolve, required: true });
  if (!isShownField(info)) return [];
  // An input that lists no fields takes any named values, none included.
  if (!fieldsOf(input, resolve).length)
    return [
      {
        ...paramFromField(info, path, "", 0),
        id,
        label: "Input",
        required: false,
      },
    ];
  const rows = paramsFromSchema(input, path, { idPrefix: `${id}.`, resolve });
  if (wholeMapping(value))
    return [
      {
        id,
        path,
        type: "fields",
        label: "Input",
        mapping: "both",
        hint: "The whole input is mapped. Switch to Fixed to fill it field by field.",
        children: () => rows.fields,
      },
    ];
  return [
    {
      id,
      path,
      type: "fields",
      ...group,
      children: () => [...rows.fields, ...(rows.options ?? [])],
    },
  ];
}
/** The call's input; read from a run, the Input pane holds what the call received. */
function callInput(step: Step, ctx: KindContext, name: string): ParamSpec[] {
  const target = calleeInput(step, ctx);
  return !target && ctx.viewingRun
    ? []
    : inputParams(
        {
          id: "input",
          path: ["with"],
          value: step["with"],
          name,
          rows: { label: "Input", hint: `From ${name}'s input` },
        },
        target,
      );
}

/**
 * "In this project · callable by order-intake" once the version is known and
 * allows this workflow; why it can't be found, or why the project's versions
 * are missing, before.
 */
function workflowHint(step: Step, ctx: KindContext): Pick<ParamSpec, "hint"> {
  const { uses } = calleeOf(step);
  const contract = contractOf(step, ctx);
  if (!contract) {
    const note = ctx.callNote?.(uses || undefined);
    return note ? { hint: note } : {};
  }
  // Why the project's versions are missing stays under the field, chosen or not.
  const reason = ctx.callNote?.();
  if (reason) return { hint: reason };
  const caller = ctx.workflow.metadata.name;
  if (!caller || !allowsCaller(contract["callable"], caller)) return {};
  const where =
    contract["source"] === "project"
      ? "In this project"
      : contract["source"] === "local"
        ? "On this computer"
        : null;
  return where ? { hint: `${where} · callable by ${caller}` } : {};
}

/** Open workflow, and Choose another while the chosen version can't be found here. */
function workflowActions(step: Step, ctx: KindContext): FieldAction[] {
  const { uses } = calleeOf(step);
  if (!uses) return [];
  const open: FieldAction = {
    id: "open-workflow",
    label: "Open workflow",
    icon: "external",
    run: (ndv) => ndv.openWorkflow?.(uses),
    whileReadOnly: true,
  };
  // Read from a run, it only opens the workflow.
  if (ctx.viewingRun || contractOf(step, ctx)) return [open];
  return [
    open,
    {
      id: "choose-another",
      label: "Choose another",
      icon: "refresh",
      run: (ndv) =>
        ndv.edit(
          [{ path: ["uses"], value: undefined }],
          "Choose another workflow",
        ),
    },
  ];
}

/** The Parameters tab of a step that calls a workflow. */
export function callForm(step: Step, ctx: KindContext): FormSpec {
  const { uses, name } = calleeOf(step);
  const detached = step["mode"] === "detach";
  // Why the project's versions are missing (not connected, no catalog read, a failed read), if they are.
  const reason = ctx.callNote?.() ?? null;
  const workflow: ParamSpec = {
    id: "workflow",
    path: ["uses"],
    type: "resource",
    label: "Workflow",
    required: true,
    requiredText: reason ?? "Choose a workflow to call.",
    placeholder: "notify-customer@1.0.0",
    choices: workflowChoices,
    ...(reason ? { listNote: reason } : {}),
    actions: workflowActions(step, ctx),
    actionsBeside: true,
    ...workflowHint(step, ctx),
  };
  const mode: ParamSpec = {
    id: "mode",
    path: ["mode"],
    type: "select",
    label: "When it runs",
    display: "segments",
    required: true,
    default: "wait",
    whenRemoved: "default",
    choices: [
      { value: "wait", label: "Wait for its result" },
      { value: "detach", label: "Start it and continue" },
    ],
    ...(name
      ? {
          hint: detached
            ? `${name} runs on its own; this workflow doesn't wait and reads no result.`
            : `This workflow waits until ${name} finishes, then reads its result.`,
        }
      : {}),
  };
  // No default: a stored "stop" must be cleared too when the call stops
  // waiting, and clear-on-hide keeps a value equal to its default.
  const onFailure: ParamSpec = {
    id: "onFailure",
    path: ["onFailure"],
    type: "select",
    label: "If it fails",
    display: "segments",
    choices: [
      { value: "stop", label: "Stop this workflow" },
      { value: "continue", label: "Continue with the result status" },
    ],
    showWhen: (current) => current["mode"] !== "detach",
    ...(step["onFailure"] === undefined
      ? { hint: "Without a choice, a failed call stops this workflow." }
      : {}),
  };
  return {
    fields: [
      workflow,
      ...(uses && name ? callInput(step, ctx, name) : []),
      mode,
      onFailure,
    ],
    options: [
      {
        id: "businessKey",
        path: ["businessKey"],
        type: "text",
        label: "Business key",
        mapping: "both",
        templateCapable: true,
        // Studio never shows a business key, in a run or with test data.
        withholdsValue: true,
        maxLength: 200,
        hint: "Your own reference for the run it starts, such as an order number.",
      },
    ],
  };
}
