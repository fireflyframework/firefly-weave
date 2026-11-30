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

// An AI agent's Parameters, in the order of work: its model, what it is
// told, its prompt and its output; then the options Context, Limits and the
// model's own settings. The model's settings live in the workflow
// (`llmProfiles`), so the options that tune them wait until a model is
// chosen. An agent has no Retry setting: the platform retries a turn itself.
import type { Step } from "../../../../model";
import { AGENT_LIMITS } from "../../../agents/agent-model";
import type { FormSpec, KindContext, ParamSpec } from "../../registry";
import {
  DEFAULT_MAX_TOKENS,
  TEXT_RESULT,
  profileNameOf,
  profileOf,
} from "../ai-task-model";
import { durationParam } from "./shared";

const settingsPath = (step: Step, ...rest: string[]) => [
  "spec",
  "llmProfiles",
  profileNameOf(step),
  ...rest,
];
/** Options that tune the agent's settings appear once a model is chosen. */
const afterModel: Pick<ParamSpec, "showWhen" | "hiddenReason" | "whenHidden"> =
  {
    showWhen: (step, ctx) => !!profileOf(ctx.workflow, step),
    hiddenReason: () => "Choose a model first.",
    whenHidden: "keep",
  };

const limit = (
  id: keyof typeof AGENT_LIMITS,
  label: string,
  min: number,
  max: number,
  hint: string,
): ParamSpec => ({
  id,
  path: ["limits", id],
  type: "number",
  label,
  min,
  max,
  whole: true,
  default: AGENT_LIMITS[id],
  whenRemoved: "default",
  hint,
});

function limits(): ParamSpec[] {
  return [
    limit(
      "maxIterations",
      "Turns",
      1,
      32,
      "The model's turns before its final answer.",
    ),
    limit(
      "maxToolCalls",
      "Tool calls",
      0,
      64,
      "Calls past this one are refused and the agent goes on.",
    ),
    limit(
      "parallelToolCalls",
      "Calls at once",
      1,
      8,
      "Tool calls one turn may run together.",
    ),
    limit(
      "maxTotalTokens",
      "Tokens in all",
      1,
      2_000_000,
      "The agent stops after the turn that passes it.",
    ),
    durationParam("timeoutSeconds", ["limits", "timeoutSeconds"], "Timeout", {
      max: 604_800,
      default: AGENT_LIMITS.timeoutSeconds,
      whenRemoved: "default",
      hint: "The step stops with an error after this time.",
    }),
    {
      id: "onToolError",
      path: ["limits", "onToolError"],
      type: "select",
      label: "When a tool fails",
      default: AGENT_LIMITS.onToolError,
      whenRemoved: "default",
      choices: [
        {
          value: "return_to_model",
          label: "The agent reads the error",
          description: "The model reads it and decides what to do next.",
        },
        {
          value: "incident",
          label: "The step fails",
          description: "The step stops with the tool's error.",
        },
      ],
    },
  ];
}

export function agentForm(step: Step, _ctx: KindContext): FormSpec {
  return {
    fields: [
      {
        id: "model",
        path: settingsPath(step, "model"),
        scope: "workflow",
        type: "model",
        label: "Model",
        required: true,
        description:
          "The model that works in turns. Choosing one also chooses its AI connection; Studio adds the connection slot and the agent's AI settings.",
      },
      {
        id: "instructions",
        path: ["instructions"],
        type: "multiline",
        label: "Instructions",
        required: true,
        mapping: "both",
        templateCapable: true,
        hint: "What the model is told before every turn.",
      },
      {
        id: "prompt",
        path: ["prompt"],
        type: "multiline",
        label: "Prompt",
        required: true,
        default: "",
        whenRemoved: "default",
        mapping: "both",
        templateCapable: true,
        hint: "Sent to the model and kept with the run.",
      },
      {
        id: "output",
        path: settingsPath(step, "outputSchema"),
        scope: "workflow",
        type: "schema",
        label: "Output",
        default: { ...TEXT_RESULT },
        whenRemoved: "default",
        hint: "Without fields, the agent's final answer, as text.",
        ...afterModel,
      },
    ],
    options: [
      {
        id: "context",
        path: ["context"],
        type: "keyValue",
        label: "Context",
        mapping: "both",
        addLabel: "Add context field",
        hint: "Data the model reads with the prompt.",
      },
      {
        id: "limits",
        path: ["limits"],
        type: "fields",
        label: "Limits",
        default: { ...AGENT_LIMITS },
        whenRemoved: "default",
        expandChildren: true,
        children: limits,
      },
      {
        id: "maxTokens",
        path: settingsPath(step, "options", "max_tokens"),
        scope: "workflow",
        type: "number",
        label: "Answer tokens per turn",
        default: DEFAULT_MAX_TOKENS,
        min: 1,
        max: 32768,
        whole: true,
        whenRemoved: "default",
        hint: "The longest answer the model may write in one turn.",
        ...afterModel,
      },
      {
        id: "temperature",
        path: settingsPath(step, "options", "temperature"),
        scope: "workflow",
        type: "number",
        label: "Temperature",
        min: 0,
        max: 2,
        placeholder: "Model default",
        hint: "Lower answers are more predictable.",
        ...afterModel,
      },
    ],
  };
}

/** On error, Notes and About this step come from step details; nothing else. */
export function agentSettings(_step: Step, _ctx: KindContext): FormSpec {
  return { fields: [] };
}
