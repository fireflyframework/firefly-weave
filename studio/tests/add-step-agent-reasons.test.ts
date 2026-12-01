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
// Why Add a step can't add an AI agent, said on its entries: the AI agent
// entry inside a transaction, and the agent's tool panel when the platform
// refuses the project's action list.
import "@angular/compiler";
import { describe, expect, it } from "vitest";
import { toolCatalogStatus } from "../src/app/editor/add-step/catalog-sources";
import { buildCatalog } from "../src/app/editor/add-step/entries";
import { shown, startState } from "../src/app/editor/add-step/panel-model";
import { toolPanel } from "../src/app/editor/agents/tool-panel";
import { agentKind } from "../src/app/editor/ndv/kinds/agent";
import type { Step } from "../src/app/model";
import { catalogInput, entryById, kinds } from "./add-step-fixtures";

describe("the AI agent entry inside a transaction", () => {
  /** A platform that runs AI agents and transactions, with the agent kind registered. */
  const input = (extra: Parameters<typeof catalogInput>[0] = {}) =>
    catalogInput({
      kinds: [
        ...kinds,
        {
          kind: agentKind.kind,
          label: agentKind.label,
          description: agentKind.description,
          keywords: agentKind.keywords,
          icon: agentKind.icon,
        },
      ],
      language: {
        features: ["ai.agent", "flow.transaction"],
        pending: new Set(),
      },
      ...extra,
    });

  const reason = (extra: Parameters<typeof catalogInput>[0]) =>
    entryById(buildCatalog(input(extra)), "kind:agent").disabled;

  it("says an AI agent can't run inside a transaction, in the AI group and in search, and can be added outside one", () => {
    const catalog = buildCatalog(input({ insideTransaction: true }));
    expect(entryById(catalog, "kind:agent").disabled).toBe(
      "An AI agent can't run inside a transaction.",
    );
    const found = shown(
      { ...startState("next"), query: "agent" },
      catalog,
      false,
    ).options.find((entry) => entry.id === "kind:agent");
    expect(found?.disabled).toBe("An AI agent can't run inside a transaction.");
    // Other AI steps may still go there.
    expect(entryById(catalog, "kind:llm").disabled).toBeNull();
    expect(reason({})).toBeNull();
  });

  it("names the platform first where it has no AI agents, and the transaction once it has them", () => {
    // The platform is what must change before the place matters.
    expect(
      reason({
        language: { features: ["flow.transaction"], pending: new Set() },
        insideTransaction: true,
      }),
    ).toBe("Needs a platform with AI agents (ai.agent)");
    expect(reason({ insideTransaction: true })).toBe(
      "An AI agent can't run inside a transaction.",
    );
  });
});

describe("the tool panel when the platform refuses the action list", () => {
  const agent = {
    id: "assistant",
    kind: "agent",
    tools: [],
  } as unknown as Step;
  const panel = (status: ReturnType<typeof toolCatalogStatus>) =>
    toolPanel({ status, catalog: { actions: [], workflows: [] }, step: agent });

  it("a 403 says the account can't read them, with Ask a person and no Try again", () => {
    const refused = panel(toolCatalogStatus("error", { status: 403 }));
    expect(refused.view.note).toBe(
      "Your account can't read this project's actions and workflows. Ask a person works without them.",
    );
    expect(refused.entries.map((entry) => entry.label)).not.toContain(
      "Try again",
    );
    const person = refused.entries.find(
      (entry) => entry.label === "Ask a person",
    );
    expect(person?.disabled).toBeNull();
  });

  it("a read the platform didn't answer keeps Couldn't read and Try again", () => {
    const failed = panel(toolCatalogStatus("error", { status: 503 }));
    expect(failed.view.note).toBe(
      "Couldn't read this project's actions and workflows. The platform didn't answer.",
    );
    expect(failed.entries.map((entry) => entry.label)).toContain("Try again");
  });

  it("a read that ended leaves the panel's own state alone", () => {
    // A 403 kept from an earlier read never hides actions read since.
    expect(toolCatalogStatus("ready", { status: 403 })).toBe("ready");
    expect(toolCatalogStatus("loading", { status: 403 })).toBe("loading");
    expect(toolCatalogStatus("offline", { status: 403 })).toBe("offline");
  });
});
