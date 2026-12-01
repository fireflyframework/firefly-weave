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
// The activation dialog's first two steps: whether the platform runs the
// workflow's language features, and one connection row per slot the
// activation needs, prefilled from this computer's dev bindings.
import { describe, expect, it } from "vitest";
import type { BindableItem } from "../src/app/editor/connections/connections-api";
import {
  aiConnectionProblem,
  aiSlotNeeds,
  chosenSummary,
  connectionRows,
  missingFeatures,
  providerWord,
  slotWords,
  type ConnectionNeeds,
} from "../src/app/editor/activation/activation-rows";

describe("the language features check", () => {
  it("names the first feature the platform doesn't run, in words", () => {
    expect(
      missingFeatures(
        ["ai.agent", "flow.forEach", "flow.transaction"],
        ["ai.agent", "text.concat"],
      ),
    ).toBe(
      "This platform doesn't run loops yet (flow.forEach). Update the platform first.",
    );
    expect(missingFeatures(["text.join"], [])).toBe(
      "This platform doesn't run joined text yet (text.join). Update the platform first.",
    );
  });

  it("names a feature it has no words for by its name", () => {
    expect(missingFeatures(["flow.later"], ["flow.forEach"])).toBe(
      "This platform doesn't run flow.later yet. Update the platform first.",
    );
  });

  it("lets the dialog go on when the platform runs every feature", () => {
    expect(
      missingFeatures(["flow.forEach"], ["flow.forEach", "ai.agent"]),
    ).toBeNull();
    expect(missingFeatures([], [])).toBeNull();
  });
});

describe("connection rows", () => {
  const NOW = new Date("2026-11-18T10:00:00Z");
  const http = (
    revision: string,
    name: string,
    enabled = true,
  ): BindableItem => ({
    revisionId: revision,
    connectionId: `c-${revision}`,
    name,
    connector: "weave-http@2.0.0",
    enabled,
    origin: "https://crm.example",
  });
  const NEEDS: ConnectionNeeds = {
    environment: "local",
    slots: [{ name: "crm", connector: "weave-http@2.0.0", required: true }],
    aiSteps: [],
    agentToolSlots: [],
    bindable: [],
    devBindings: [],
    now: NOW,
  };

  it("prefills from a dev binding that can still be bound, and says when it was tested", () => {
    const rows = connectionRows({
      ...NEEDS,
      bindable: [http("r-1", "crm-dev"), http("r-2", "crm-sandbox")],
      devBindings: [
        {
          slot: "crm",
          binding: {
            connectionId: "c-r-2",
            revisionId: "r-2",
            name: "crm-sandbox",
            tested: { ok: true, at: "2026-11-18T09:58:00Z" },
          },
        },
      ],
    });
    expect(rows).toEqual([
      {
        slot: "crm",
        connector: "weave-http@2.0.0",
        required: true,
        source: "workflow",
        candidates: [
          expect.objectContaining({ revisionId: "r-1" }),
          expect.objectContaining({ revisionId: "r-2" }),
        ],
        chosen: "r-2",
        chosenBy: "dev-binding",
        tested: "Tested 2 min ago",
      },
    ]);
  });

  it("chooses the only connection when the dev binding can't be bound any more", () => {
    const [row] = connectionRows({
      ...NEEDS,
      bindable: [http("r-1", "crm-dev"), http("r-gone", "crm-old", false)],
      devBindings: [
        {
          slot: "crm",
          binding: {
            connectionId: "c-gone",
            revisionId: "r-gone",
            name: "crm-old",
          },
        },
      ],
    });
    expect([
      row.chosen,
      row.chosenBy,
      row.tested,
      row.candidates.length,
    ]).toEqual(["r-1", "only-candidate", undefined, 1]);
  });

  it("chooses an optional slot only from this computer's dev binding, never as the only one", () => {
    const optional = {
      ...NEEDS,
      slots: [{ name: "crm", connector: "weave-http@2.0.0", required: false }],
      bindable: [http("r-1", "crm-dev")],
    };
    const [alone] = connectionRows(optional);
    expect([alone.chosen, alone.chosenBy]).toEqual([undefined, undefined]);
    const [bound] = connectionRows({
      ...optional,
      devBindings: [
        {
          slot: "crm",
          binding: {
            connectionId: "c-r-1",
            revisionId: "r-1",
            name: "crm-dev",
          },
        },
      ],
    });
    expect([bound.chosen, bound.chosenBy]).toEqual(["r-1", "dev-binding"]);
  });

  it("chooses the connection named like the slot among several, as the dialog always has", () => {
    // Another weave-http connection lives in the environment; the one made for
    // this slot carries the slot's name. No dev binding: it was made elsewhere.
    const [row] = connectionRows({
      ...NEEDS,
      bindable: [http("r-other", "acme-local"), http("r-crm", "crm")],
    });
    expect([row.chosen, row.chosenBy]).toEqual(["r-crm", "slot-name"]);
    // A dev binding still comes first.
    const [bound] = connectionRows({
      ...NEEDS,
      bindable: [http("r-other", "acme-local"), http("r-crm", "crm")],
      devBindings: [
        {
          slot: "crm",
          binding: {
            connectionId: "c-r-other",
            revisionId: "r-other",
            name: "acme-local",
          },
        },
      ],
    });
    expect([bound.chosen, bound.chosenBy]).toEqual(["r-other", "dev-binding"]);
  });

  it("leaves a required slot for the person when several revisions carry its name", () => {
    // The listing has no revision number, so Studio can't tell the newest
    // revision of crm: choosing one could pick old settings.
    const older = { ...http("r-crm-a", "crm"), connectionId: "c-crm" };
    const newer = { ...http("r-crm-b", "crm"), connectionId: "c-crm" };
    for (const bindable of [
      [older, newer, http("r-other", "acme-local")],
      [newer, older, http("r-other", "acme-local")],
      [newer, older],
    ]) {
      const [row] = connectionRows({ ...NEEDS, bindable });
      expect([row.chosen, row.chosenBy]).toEqual([undefined, undefined]);
    }
  });

  it("leaves the choice to the person when there are several and no dev binding", () => {
    const [row] = connectionRows({
      ...NEEDS,
      bindable: [http("r-1", "a"), http("r-2", "b")],
    });
    expect([row.chosen, row.chosenBy, row.message]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("says where to create one when there is none for the connector", () => {
    const [row] = connectionRows({
      ...NEEDS,
      bindable: [{ ...http("r-1", "mail"), connector: "weave-email@1.0.0" }],
    });
    expect(row.message).toBe(
      "No connection for weave-http 2.0.0 in local. Create one in Connections.",
    );
    expect(row.candidates).toEqual([]);
  });

  it("says who can bind when the person may not bind connections here", () => {
    const [row] = connectionRows({
      ...NEEDS,
      bindable: "forbidden",
      devBindings: [
        {
          slot: "crm",
          binding: {
            connectionId: "c-r-1",
            revisionId: "r-1",
            name: "crm-dev",
          },
        },
      ],
    });
    expect([row.chosen, row.message]).toEqual([
      undefined,
      "You can't bind connections in local. Ask an administrator for the connection binder role.",
    ]);
  });

  it("lists AI steps' and agent tools' connections after the workflow's, once per slot", () => {
    const ai: BindableItem = {
      ...http("r-ai", "openai"),
      connector: "weave-openai@1.0.0",
    };
    const rows = connectionRows({
      ...NEEDS,
      aiSteps: [
        {
          name: "model",
          connector: "weave-openai@1.0.0",
          required: true,
          step: "summarize",
        },
        {
          name: "crm",
          connector: "weave-http@2.0.0",
          required: false,
          step: "draft",
        },
      ],
      agentToolSlots: [
        {
          name: "lookup-api",
          connector: "weave-http@2.0.0",
          required: false,
          step: "helper",
          tool: "lookup",
        },
      ],
      bindable: [http("r-1", "crm-dev"), ai],
    });
    expect(
      rows.map((row) => [
        row.slot,
        row.source,
        row.required,
        row.step,
        row.tool,
        row.chosen,
      ]),
    ).toEqual([
      ["crm", "workflow", true, undefined, undefined, "r-1"],
      ["model", "ai-step", true, "summarize", undefined, "r-ai"],
      // Optional, with no dev binding: left to the person even as the only one.
      ["lookup-api", "agent-tool", false, "helper", "lookup", undefined],
    ]);
  });

  it("counts the rows Studio chose for the person", () => {
    const rows = connectionRows({
      ...NEEDS,
      slots: [
        { name: "a", connector: "weave-http@2.0.0", required: true },
        { name: "b", connector: "weave-http@2.0.0", required: true },
        { name: "c", connector: "weave-http@2.0.0", required: true },
      ],
      bindable: [http("r-1", "only")],
    });
    expect(chosenSummary(rows)).toBe("3 chosen for you · Review");
    expect(
      chosenSummary(connectionRows({ ...NEEDS, bindable: [] })),
    ).toBeNull();
  });
});

describe("the connections of AI steps and agent tools", () => {
  const slots = [
    { name: "ai", connector: "weave-agentic-provider@1.0.0", required: true },
    { name: "pets", connector: "weave-http@2.0.0", required: true },
    { name: "records", connector: "records@1.0.0", required: true },
  ];
  const tool = (name: string) => ({
    name,
    description: name,
    action: "records-get@1.0.0",
    connection: "records",
  });
  const definition = {
    apiVersion: "weave/v1alpha1",
    kind: "Workflow",
    metadata: { name: "answer-requests", version: "1.0.0" },
    spec: {
      connections: {},
      llmProfiles: {
        assistant: { provider: "openai-chat", model: "qwen3:4b" },
      },
      steps: [
        {
          id: "fetch",
          kind: "action",
          uses: "get-pet@1.0.0",
          connection: "pets",
        },
        {
          id: "assistant",
          kind: "agent",
          profile: "assistant",
          connection: "ai",
          tools: [tool("look_up_record"), tool("update_record")],
        },
      ],
    },
  };
  // Read in each test, so the rest of this file runs without it.
  const split = () => aiSlotNeeds(definition, slots);
  it("takes each AI step's model slot and each agent tool's slot out of the workflow's", () => {
    const needs = split();
    expect(needs.slots.map((slot) => slot.name)).toEqual(["pets"]);
    expect(needs.aiSteps).toEqual([
      {
        name: "ai",
        connector: "weave-agentic-provider@1.0.0",
        required: true,
        step: "assistant",
        provider: "openai-chat",
        model: "qwen3:4b",
      },
    ]);
    expect(needs.agentToolSlots.map((slot) => [slot.name, slot.tool])).toEqual([
      ["records", "look_up_record"],
      ["records", "update_record"],
    ]);
  });
  it("keeps a slot an action uses with the workflow's", () => {
    const shared = aiSlotNeeds(
      {
        ...definition,
        spec: {
          ...definition.spec,
          steps: [
            ...definition.spec.steps,
            { id: "save", kind: "action", connection: "records" },
          ],
        },
      },
      slots,
    );
    expect(shared.slots.map((slot) => slot.name)).toEqual(["pets", "records"]);
  });
  it("names the agent and the tools each row is for", () => {
    const needs = split();
    const rows = connectionRows({
      environment: "development",
      ...needs,
      bindable: [],
      devBindings: [],
    });
    expect(rows.map((row) => slotWords(row, needs))).toEqual([
      null,
      { title: "AI model of assistant", detail: "qwen3:4b · slot ai" },
      {
        title: "Tools look_up_record and update_record",
        detail: "Used by assistant · slot records",
      },
    ]);
  });
});

describe("an AI step's connection, checked before activating", () => {
  const step = {
    step: "assistant",
    provider: "openai-chat",
    model: "qwen3:4b",
  };
  const ollama = {
    name: "ollama-local",
    provider: "openai-chat",
    word: "Ollama",
  };
  const openai = {
    name: "openai-dev",
    provider: "openai-responses",
    word: "OpenAI",
  };
  const models = (approved: boolean, approval = "served") => ({
    approval,
    models: [{ name: "qwen3:4b", approved, available: true, tools: "yes" }],
  });
  it("says the step needs another provider's connection", () => {
    expect(
      aiConnectionProblem(step, "Ollama", openai, null, "development"),
    ).toBe(
      "assistant needs an Ollama connection. openai-dev is an OpenAI connection.",
    );
  });
  it("says the model isn't approved for the chosen connection", () => {
    expect(
      aiConnectionProblem(step, "Ollama", ollama, models(false), "development"),
    ).toBe(
      "qwen3:4b isn't approved for ollama-local in development. Ask an administrator to approve it.",
    );
  });
  it("writes OpenAI-compatible with a hyphen inside the sentence", () => {
    expect(
      aiConnectionProblem(
        { ...step, provider: "openai-chat" },
        "OpenAI compatible",
        { ...ollama, provider: "openai-responses", word: "OpenAI compatible" },
        null,
        "development",
      ),
    ).toBe(
      "assistant needs an OpenAI-compatible connection. ollama-local is an OpenAI-compatible connection.",
    );
  });
  it("says nothing when the connection doesn't name its provider", () => {
    expect(
      aiConnectionProblem(
        step,
        "Ollama",
        { ...openai, provider: "" },
        null,
        "development",
      ),
    ).toBeNull();
  });
  it("finds nothing when the connection serves the approved model", () => {
    expect(
      aiConnectionProblem(step, "Ollama", ollama, models(true), "development"),
    ).toBeNull();
  });
  it("never guesses when the platform can't tell or doesn't list the model", () => {
    expect(
      aiConnectionProblem(
        step,
        "Ollama",
        ollama,
        models(false, "unknown"),
        "development",
      ),
    ).toBeNull();
    expect(
      aiConnectionProblem(
        { ...step, model: "llama3:8b" },
        "Ollama",
        ollama,
        models(false),
        "development",
      ),
    ).toBeNull();
  });
  it("shows names other people wrote as text, direction marks escaped", () => {
    expect(
      aiConnectionProblem(
        { ...step, model: "qwen\u202e3" },
        "Ollama",
        { ...ollama, name: "local\u202ecod.exe" },
        {
          approval: "served",
          models: [{ name: "qwen\u202e3", approved: false }],
        },
        "development",
      ),
    ).toBe(
      "qwen\\u202e3 isn't approved for local\\u202ecod.exe in development. Ask an administrator to approve it.",
    );
  });
  it("names a step's provider by the connections that serve it here", () => {
    expect(providerWord("openai-chat", [ollama, openai])).toBe("Ollama");
    expect(providerWord("anthropic", [])).toBe("Anthropic");
    expect(providerWord("azure-chat", [])).toBe("Azure OpenAI");
    expect(providerWord("openai-responses", [])).toBe("OpenAI");
  });
});
