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
// The AI agent descriptor: a model that works in turns with the tools, the
// memory and the output its four slots hold. Its canvas subtitle is the
// model, or "Choose a model" until it has one. Execute step replays its saved
// turns. Loaded with every kind when the editor opens, so it holds the
// descriptor and the slots; the tool panel, the Test answer editor and the
// agent log load on their own.
import { AGENT_SLOTS } from "../../agents/agent-chips";
import { newAgentStep } from "../../agents/agent-model";
import { agentRealBlocked, agentRequest } from "../../agents/agent-real";
import { toolsOf } from "../../agents/agent-slots";
import {
  registerKind,
  registerParameters,
  registerSubNodes,
  type FieldSpec,
  type StepKindDescriptor,
} from "../registry";
import { SETUP, profileOf } from "./ai-task-model";
import { agentForm, agentSettings } from "./forms/agent-forms";
import { inferredOutput } from "./shared";

export const agentKind: StepKindDescriptor = {
  kind: "agent",
  feature: "ai.agent",
  label: "AI agent",
  description: "Reasons with a model, tools and memory",
  keywords: "agent assistant chat tools memory reasoning",
  icon: "agent",
  role: "ai-agent",
  category: "ai",
  idPrefix: "assistant",
  create: (id, workflow) => newAgentStep(id, workflow),
  fields: (step) => [
    { path: ["instructions"], label: "Instructions", templateCapable: true },
    { path: ["prompt"], label: "Prompt", templateCapable: true },
    { path: ["context"], label: "Context" },
    // Every action tool's fixed fields, so a first fixed value is written
    // as an expression inside them.
    ...toolsOf(step).flatMap((tool, index): FieldSpec[] =>
      "fixed" in tool || "action" in tool
        ? [{ path: ["tools", index, "fixed"], label: "Fixed fields" }]
        : [],
    ),
  ],
  summary: (step, ctx) => {
    const model = profileOf(ctx.workflow, step)?.["model"];
    return typeof model === "string" && model ? model : SETUP;
  },
  outputSchema: inferredOutput,
  pinnable: true,
  script: "ai-turns",
  real: { request: agentRequest, blocked: agentRealBlocked },
  form: agentForm,
  settings: agentSettings,
};

export function register(): void {
  registerKind(agentKind);
  registerSubNodes("agent", [...AGENT_SLOTS]);
  // The tool list and a tool's details load with the agent's step details.
  registerParameters({
    kind: "agent",
    subNode: "tools",
    load: () =>
      import("../../agents/tools-field").then((m) => m.AgentToolsField),
  });
}
