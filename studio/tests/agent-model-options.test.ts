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
// The models the Model field lists for an AI agent and for an AI task.
import { describe, expect, it } from "vitest";
import {
  AI_CONNECTOR,
  modelOptions,
  modelValue,
  type ConnectionModels,
} from "../src/app/editor/ndv/kinds/ai-task-model";
import type { BindableConnection } from "../src/app/integrations/ai-setup-api";

const ollama: BindableConnection = {
  connection_id: "c-ollama",
  revision_id: "r-ollama",
  name: "ollama-local",
  connector: AI_CONNECTOR,
  label: "Ollama · ollama-local",
  enabled: true,
  provider: "openai-chat",
  endpoint_origin: "http://ollama:11434",
};
const groups: ConnectionModels[] = [
  {
    connection: ollama,
    models: [
      {
        name: "qwen3:4b",
        approved: true,
        available: true,
        tools: "yes",
        context_tokens: 8192,
      },
      { name: "gemma3:270m", approved: true, available: true, tools: "no" },
      { name: "phi4-mini", approved: true, available: true, tools: "unknown" },
    ],
  },
];

describe("the models an agent may run", () => {
  it("lists a model that can't call tools as disabled, and notes one Weave can't tell about", () => {
    expect(
      modelOptions(groups, { kind: "agent", environment: "development" }),
    ).toEqual([
      {
        value: modelValue("r-ollama", "qwen3:4b"),
        label: "qwen3:4b",
        description: "Calls tools · 8,192 tokens of context",
        group: "Ollama · ollama-local",
      },
      {
        value: modelValue("r-ollama", "gemma3:270m"),
        label: "gemma3:270m",
        description: "Cannot call tools",
        group: "Ollama · ollama-local",
        disabled: true,
      },
      {
        value: modelValue("r-ollama", "phi4-mini"),
        label: "phi4-mini",
        description: "",
        note: "Weave can't tell whether this model calls tools. Try it with Execute in development.",
        group: "Ollama · ollama-local",
      },
    ]);
  });
  it("says to choose an environment first when none is chosen", () => {
    for (const environment of [null, undefined, ""])
      expect(
        modelOptions(groups, { kind: "agent", environment })[2].note,
        String(environment),
      ).toBe(
        "Weave can't tell whether this model calls tools. To try it, choose an environment in Settings.",
      );
  });
  it("keeps an AI task's list as it was: every approved model, Local included", () => {
    expect(modelOptions(groups).map((option) => option.disabled)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(modelOptions(groups)[0].description).toBe(
      "Calls tools · 8,192 tokens of context · Local",
    );
  });
});
