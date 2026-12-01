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
import { describe, expect, it } from "vitest";
import { newAgentStep } from "../src/app/editor/agents/agent-model";
import { agentForm } from "../src/app/editor/ndv/kinds/forms/agent-forms";
import { notCallable } from "../src/app/editor/calls/callable-catalog";
import type { ToolCatalog } from "../src/app/editor/agents/agent-tools";
import {
  agentToolPort,
  openPastedAgent,
  openToolPanel,
  stepDetailsToolPort,
  subNodeRequest,
  toolPanel,
  toolShown,
  type AgentToolPort,
  type ToolPanelRequest,
  type ToolPanelSource,
} from "../src/app/editor/agents/tool-panel";
import {
  reduceWith,
  startState,
  type PanelState,
} from "../src/app/editor/add-step/panel-model";
import {
  applyChange,
  type FormChange,
} from "../src/app/editor/ndv/params/value-io";
import { freshWorkflow, type Step, type Workflow } from "../src/app/model";

const readOnly = {
  apiVersion: "weave/v1alpha1",
  kind: "Action",
  metadata: { name: "records.look-up", version: "1.0.0" },
  spec: {
    implementation: { uses: "weave-http@2.0.0" },
    sideEffect: "read_only",
    timeoutSeconds: 30,
    inputSchema: { type: "object", properties: { id: { type: "string" } } },
    outputSchema: { type: "object" },
    connection: { connector: "weave-http@2.0.0" },
  },
};
const catalog: ToolCatalog = {
  actions: [
    {
      uses: "records.look-up@1.0.0",
      title: "records.look-up",
      document: readOnly,
      published: true,
    },
    {
      uses: "ping@1.0.0",
      title: "ping",
      document: {
        spec: { sideEffect: "read_only", inputSchema: { type: "string" } },
      },
      published: true,
    },
  ],
  workflows: [{ uses: "notify-team@1.2.0", title: "notify-team" }],
};
const source = (
  status: ToolPanelSource["status"] = "ready",
  step: Step = newAgentStep("assistant"),
): ToolPanelSource => ({ status, catalog, step });
const shownOf = (s: ToolPanelSource, state: PanelState = startState("tools")) =>
  toolShown(state, toolPanel(s));
const outline = (s: ToolPanelSource, state?: PanelState) => {
  const shown = shownOf(s, state);
  return {
    title: shown.view.title,
    subtitle: shown.view.subtitle,
    note: shown.note,
    sections: shown.sections.map((section) => [
      section.heading,
      section.entries.map((entry) => entry.label),
    ]),
  };
};

describe("the tool panel", () => {
  it("lists actions, workflows and people under its own title", () => {
    expect(outline(source())).toEqual({
      title: "Add a tool",
      subtitle: "The agent decides when to call it.",
      note: "",
      sections: [
        ["Actions", ["records.look-up", "ping"]],
        ["Workflows", ["notify-team"]],
        ["People", ["Ask a person"]],
      ],
    });
  });
  it("says it is loading, keeping Ask a person", () => {
    expect(outline(source("loading"))).toMatchObject({
      note: "Loading actions and workflows…",
      sections: [["People", ["Ask a person"]]],
    });
  });
  it("says how to connect when it isn't connected, keeping Ask a person", () => {
    expect(outline(source("offline"))).toMatchObject({
      note: "Connect to a platform to add actions and workflows. Ask a person works without one.",
      sections: [["People", ["Ask a person"]]],
    });
  });
  it("offers to read actions and workflows again when the platform didn't answer", () => {
    expect(outline(source("error"))).toMatchObject({
      note: "Couldn't read this project's actions and workflows. The platform didn't answer.",
      sections: [
        ["Actions", ["Try again"]],
        ["People", ["Ask a person"]],
      ],
    });
    const retry = shownOf(source("error")).options[0];
    expect([retry.label, retry.description]).toEqual([
      "Try again",
      "Read actions and workflows again",
    ]);
  });
  it("says the account can't read them, with no Try again, when it lacks access", () => {
    expect(outline(source("forbidden"))).toEqual({
      title: "Add a tool",
      subtitle: "The agent decides when to call it.",
      note: "Your account can't read this project's actions and workflows. Ask a person works without them.",
      sections: [["People", ["Ask a person"]]],
    });
  });
  it("says nothing is published yet when the project has no actions or workflows", () => {
    const empty: ToolPanelSource = {
      status: "ready",
      catalog: { actions: [], workflows: [] },
      step: newAgentStep("assistant"),
    };
    expect(outline(empty)).toMatchObject({
      note: "This project has no published actions or workflows yet. Publish one to use it as a tool.",
      sections: [["People", ["Ask a person"]]],
    });
  });
  it("lists a project's workflows without that note when it has no actions", () => {
    const workflowsOnly: ToolPanelSource = {
      status: "ready",
      catalog: { actions: [], workflows: catalog.workflows },
      step: newAgentStep("assistant"),
    };
    const shown = outline(workflowsOnly);
    expect(shown.note).not.toBe(
      "This project has no published actions or workflows yet. Publish one to use it as a tool.",
    );
    expect(shown.sections).toContainEqual(["Workflows", ["notify-team"]]);
  });
  it("says when the agent can take no more tools", () => {
    const step = newAgentStep("assistant");
    step["tools"] = Array.from({ length: 32 }, (_, n) => ({
      name: `t${n}`,
      human: {},
    }));
    const shown = shownOf(source("ready", step));
    expect(shown.note).toBe(
      "This agent has 32 tools, the most it can have. Remove one to add another.",
    );
    expect(
      shown.options.every(
        (entry) => entry.disabled === "This agent has 32 tools.",
      ),
    ).toBe(true);
  });
  it("searches every group and says what tools are when nothing matches", () => {
    const query = (text: string) => ({ ...startState("tools"), query: text });
    expect(outline(source(), query("look")).sections).toEqual([
      ["Actions", ["records.look-up"]],
    ]);
    expect(outline(source(), query("notify")).sections).toEqual([
      ["Workflows", ["notify-team"]],
    ]);
    expect(outline(source(), query("xyz7"))).toMatchObject({
      note: "Nothing matches “xyz7”. Tools are published actions and workflows of this project.",
      sections: [["People", ["Ask a person"]]],
    });
  });
  it("moves through disabled entries, and Enter adds only one that can be a tool", () => {
    const panel = toolPanel(source());
    const show = (state: PanelState) => toolShown(state, panel);
    let state = startState("tools");
    state = reduceWith(state, { type: "move", delta: 1 }, show).state;
    expect(show(state).options[state.active].label).toBe("ping");
    expect(reduceWith(state, { type: "enter" }, show).effect).toEqual({
      kind: "none",
    });
    state = reduceWith(state, { type: "move", delta: -1 }, show).state;
    const chosen = reduceWith(state, { type: "enter" }, show).effect;
    expect(
      chosen.kind === "choose" && panel.targets.get(chosen.entry.id),
    ).toMatchObject({
      kind: "action",
      uses: "records.look-up@1.0.0",
    });
  });
});

describe("opening a slot of an agent", () => {
  it.each([
    ["memory", undefined, ["memory"]],
    ["tools", undefined, ["tools"]],
    ["tools", 2, ["tools", 2]],
  ] as const)("%s %s opens Parameters on %j", (slot, index, path) => {
    expect(subNodeRequest(slot, index)).toEqual({
      tab: "parameters",
      focus: { kind: "path", path },
    });
  });
  it.each(["model", "output"] as const)(
    "%s opens Parameters on the agent's field of that ID, which lives in its AI settings",
    (slot) => {
      expect(subNodeRequest(slot)).toEqual({
        tab: "parameters",
        focus: { kind: "field", id: slot, tab: "parameters" },
      });
      const workflow = freshWorkflow();
      const step = newAgentStep("assistant", workflow);
      const ids = agentForm(step, {
        workflow,
        features: [],
        actionContract: () => null,
        tableContract: () => null,
        workflowContract: () => null,
      }).fields.map((field) => field.id);
      expect(ids).toContain(slot);
    },
  );
});

describe("adding a tool from the panel", () => {
  function port(workflow: Workflow) {
    const state = {
      workflow,
      commits: [] as FormChange[][],
      opened: [] as unknown[],
      notices: [] as string[],
      request: null as ToolPanelRequest | null,
      anchor: null as unknown,
      retried: 0,
    };
    const agent = () =>
      state.workflow.spec.steps.find((s) => s.id === "assistant") ?? null;
    const p: AgentToolPort = {
      step: agent,
      workflow: () => state.workflow,
      source: () => ({ status: "ready", catalog, step: agent()! }),
      retry: () => void state.retried++,
      commit: (changes) => {
        const step = agent()!;
        let subject = {
          workflow: state.workflow,
          step,
          action: null,
          roots: [],
        } as any;
        for (const change of changes) subject = applyChange(subject, change);
        const next = structuredClone(subject.workflow) as Workflow;
        next.spec.steps[0] = subject.step;
        state.workflow = next;
        state.commits.push(changes);
        return true;
      },
      openDetails: (request) => void state.opened.push(request),
      notify: (text) => void state.notices.push(text),
      openToolPanel: (request, anchor) => {
        state.request = request;
        state.anchor = anchor;
      },
    };
    return { state, port: p };
  }
  const withAgent = () => {
    const workflow = freshWorkflow();
    workflow.spec.steps.push(newAgentStep("assistant", workflow));
    return workflow;
  };
  it("opens the panel from what was pressed, and writes the chosen tool in one change, then opens it", async () => {
    const { state, port: p } = port(withAgent());
    const chip = { focus: () => undefined };
    openToolPanel(p, chip as never);
    expect(state.anchor).toBe(chip);
    expect(state.request!.step).toBe("assistant");
    const outcome = await state.request!.add({
      kind: "action",
      uses: "records.look-up@1.0.0",
      document: readOnly,
    });
    expect(outcome).toBe("done");
    expect(state.commits).toHaveLength(1);
    expect((state.workflow.spec.steps[0]["tools"] as unknown[]).length).toBe(1);
    expect(state.opened).toEqual([subNodeRequest("tools", 0)]);
  });
  it("refuses with the reason when the tool can't be written", async () => {
    const { state, port: p } = port(withAgent());
    openToolPanel(p, null);
    const outcome = await state.request!.add({
      kind: "action",
      uses: "ping@1.0.0",
      document: { spec: { inputSchema: { type: "string" } } },
    });
    expect(outcome).toBe("refused");
    expect(state.commits).toEqual([]);
    expect(state.notices).toEqual([
      "It takes no fields, so a model can't call it.",
    ]);
  });
  it("is gone once the agent is", async () => {
    const { state, port: p } = port(withAgent());
    openToolPanel(p, null);
    state.workflow = freshWorkflow();
    expect(state.request!.gone()).toBe(true);
    expect(await state.request!.add({ kind: "human" })).toBe("gone");
    expect(state.commits).toEqual([]);
  });
  it("reads the catalog again on Try again", () => {
    const { state, port: p } = port(withAgent());
    openToolPanel(p, null);
    state.request!.retry();
    expect(state.retried).toBe(1);
  });
});

describe("the port step details gives the tool panel", () => {
  function host(profile: unknown = { id: "p" }) {
    const calls = { loads: [] as unknown[][], refreshed: 0, opened: 0 };
    const value = {
      profile,
      catalogState: "ready" as "idle" | "loading" | "ready" | "error",
      actionVersions: [
        { name: "records.look-up", version: "1.0.0" },
        { name: "records.look-up", version: "1.1.0" },
      ] as Record<string, unknown>[],
      catalogContracts: new Map<string, Record<string, unknown>>([
        ["records.look-up@1.1.0", readOnly],
      ]),
      can: () => true,
      loadActionCatalog: async (...args: unknown[]) =>
        void calls.loads.push(args),
      notify: () => undefined,
      refreshView: () => void calls.refreshed++,
      openToolPanel: () => void calls.opened++,
    };
    return { value, calls };
  }
  const parts = (
    h: ReturnType<typeof host>["value"],
    workflows: () => Promise<ToolCatalog["workflows"]>,
  ) => {
    const workflow = freshWorkflow();
    workflow.spec.steps.push(newAgentStep("assistant", workflow));
    return {
      host: h,
      step: () => workflow.spec.steps[0],
      workflow: () => workflow,
      workflows,
      commit: () => true,
      openDetails: () => undefined,
    };
  };
  it("can't read without catalog.read, and reads nothing", () => {
    const { value, calls } = host();
    value.can = () => false;
    let asked = 0;
    const port = agentToolPort(parts(value, async () => (asked++, [])));
    openToolPanel(port, null);
    expect(port.source().status).toBe("forbidden");
    expect(calls.loads).toEqual([]);
    expect(asked).toBe(0);
  });
  it("can't read when the platform refused the action list, and a 503 stays a failed read", () => {
    for (const [status, shown] of [
      [403, "forbidden"],
      [503, "error"],
    ] as const) {
      const { value } = host();
      const port = agentToolPort(
        parts(
          { ...value, catalogState: "error", catalogError: { status } },
          async () => [],
        ),
      );
      expect(port.source().status, String(status)).toBe(shown);
    }
  });
  it("is offline without a connection, and reads nothing", () => {
    const { value, calls } = host(null);
    const port = agentToolPort(parts(value, async () => []));
    openToolPanel(port, null);
    expect(port.source().status).toBe("offline");
    expect(calls.loads).toEqual([]);
    expect(calls.opened).toBe(1);
  });
  it("waits for the workflows, then lists the latest version of each action with its document", async () => {
    const { value, calls } = host();
    let answer!: (list: ToolCatalog["workflows"]) => void;
    const port = agentToolPort(
      parts(value, () => new Promise((resolve) => (answer = resolve))),
    );
    openToolPanel(port, null);
    expect(calls.loads).toEqual([[]]);
    expect(port.source().status).toBe("loading");
    answer([{ uses: "notify-team@1.2.0", title: "notify-team" }]);
    await Promise.resolve();
    expect(calls.refreshed).toBe(1);
    const source = port.source();
    expect(source.status).toBe("ready");
    expect(source.catalog.actions).toEqual([
      {
        uses: "records.look-up@1.1.0",
        title: "records.look-up",
        document: readOnly,
        published: true,
      },
    ]);
    expect(source.catalog.workflows).toEqual([
      { uses: "notify-team@1.2.0", title: "notify-team" },
    ]);
    // Read again only when something it reads changed.
    expect(port.source().catalog).toBe(source.catalog);
  });
  it("keeps the newer workflows read when an older one answers after it", async () => {
    const { value } = host();
    const answers: ((list: ToolCatalog["workflows"]) => void)[] = [];
    const port = agentToolPort(
      parts(value, () => new Promise((resolve) => answers.push(resolve))),
    );
    openToolPanel(port, null);
    port.retry();
    answers[1]([{ uses: "notify-team@1.3.0", title: "notify-team" }]);
    await Promise.resolve();
    answers[0]([{ uses: "notify-team@1.2.0", title: "notify-team" }]);
    await Promise.resolve();
    expect(port.source().catalog.workflows).toEqual([
      { uses: "notify-team@1.3.0", title: "notify-team" },
    ]);
  });
  it("says the catalog failed when the workflows couldn't be read, and reads both again on Try again", async () => {
    const { value, calls } = host();
    let fail = true;
    const port = agentToolPort(
      parts(value, async () => {
        if (fail) throw new Error("down");
        return [];
      }),
    );
    openToolPanel(port, null);
    await Promise.resolve();
    await Promise.resolve();
    expect(port.source().status).toBe("error");
    fail = false;
    port.retry();
    expect(calls.loads.at(-1)).toEqual([false, true]);
    await Promise.resolve();
    await Promise.resolve();
    expect(port.source().status).toBe("ready");
  });
});

describe("step details' port for an open agent", () => {
  function opened(
    workflows: { uses: string; title: string; disabled?: string }[] = [],
  ) {
    const workflow = freshWorkflow();
    workflow.metadata.name = "answer-requests";
    workflow.spec.steps.push(newAgentStep("assistant", workflow));
    const model = { opened: 1, definition: workflow };
    const seen = {
      callers: [] as string[],
      commits: 0,
      details: [] as unknown[],
    };
    const editor = {
      model: model as unknown,
      profile: { id: "p" },
      catalogState: "ready" as const,
      actionVersions: [],
      catalogContracts: new Map<string, Record<string, unknown>>(),
      can: () => true,
      notify: () => undefined,
      refreshView: () => undefined,
      openStepDetails: async (...args: unknown[]) => !!seen.details.push(args),
    };
    const port = stepDetailsToolPort(editor, model, 1, {
      id: "assistant",
      step: () => workflow.spec.steps[0],
      callable: async (caller) => {
        seen.callers.push(caller);
        return workflows;
      },
      commit: () => !!++seen.commits,
    });
    return { editor, model, port, seen };
  }
  it("asks for the workflows this one may call, and writes and opens the agent while it is open", async () => {
    const { port, seen } = opened();
    port.retry();
    await Promise.resolve();
    expect(seen.callers).toEqual(["answer-requests"]);
    expect(port.step()?.id).toBe("assistant");
    expect(port.commit([])).toBe(true);
    port.openDetails(subNodeRequest("tools", 0));
    expect(seen.details).toEqual([["assistant", subNodeRequest("tools", 0)]]);
  });
  it("says in a few words that a workflow doesn't allow calls from this one, keeping the whole reason for its tooltip", async () => {
    const { port } = opened([
      {
        uses: "billing@2.0.0",
        title: "billing",
        disabled: notCallable("answer-requests"),
      },
    ]);
    port.retry();
    await Promise.resolve();
    await Promise.resolve();
    expect(port.source().catalog.workflows).toEqual([
      {
        uses: "billing@2.0.0",
        title: "billing",
        disabled: "It doesn't allow calls from answer-requests.",
        detail: notCallable("answer-requests"),
      },
    ]);
    const entry = toolPanel(port.source()).entries.find(
      (shown) => shown.label === "billing",
    )!;
    expect([entry.disabled, entry.tooltip]).toEqual([
      "It doesn't allow calls from answer-requests.",
      notCallable("answer-requests"),
    ]);
  });
  it("reads, writes and opens nothing once another opening of the workflow is shown", () => {
    const { editor, port, seen } = opened();
    editor.model = { opened: 2, definition: freshWorkflow() };
    expect(port.step()).toBeNull();
    expect(port.commit([])).toBe(false);
    port.openDetails(subNodeRequest("tools", 0));
    expect(seen).toMatchObject({ commits: 0, details: [] });
  });
});

describe("the paste toast's Open action", () => {
  it("opens the pasted agent on its tool, or on its model, while the same opening of the workflow is shown", async () => {
    const opened: unknown[] = [];
    const open = (step: string, request: unknown) =>
      opened.push([step, request]);
    expect(
      await openPastedAgent({ step: "assistant", tool: 1 }, () => true, open),
    ).toBe(true);
    expect(
      await openPastedAgent({ step: "triage", tool: null }, () => true, open),
    ).toBe(true);
    expect(opened).toEqual([
      ["assistant", subNodeRequest("tools", 1)],
      ["triage", subNodeRequest("model")],
    ]);
  });
  it("opens nothing once another workflow, or another opening of it, is shown", async () => {
    const opened: unknown[] = [];
    expect(
      await openPastedAgent(
        { step: "assistant", tool: 0 },
        () => false,
        (...call) => opened.push(call),
      ),
    ).toBe(false);
    expect(opened).toEqual([]);
  });
});
