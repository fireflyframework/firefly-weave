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
// Add a tool: the Add a step panel in a scoped mode for one agent, and the
// registry's openAddStep and openSubNode for agents. The panel lists what
// toolEntries offers under its own title, searches every group, says what it
// waits for (Ask a person stays in every state), and adds the chosen tool as
// one undo step, then opens it in step details. Step details only forwards
// here: what it needs is the AgentToolPort.
import { catalogItems } from "../../integrations/catalog-picker";
import { notCallable } from "../calls/callable-catalog";
import { latestActions } from "../../integrations/action-picker";
import type { Step, Workflow } from "../../model";
import { memo } from "../memo";
import type { PanelEntry, PanelSection, PanelView } from "../add-step/entries";
import type { PanelState, Shown } from "../add-step/panel-model";
import { toolCatalogStatus } from "../add-step/catalog-sources";
import { matchScore } from "../add-step/search";
import { FormWriteError, type FormChange } from "../ndv/params/value-io";
import type { FocusTarget } from "../ndv/step-details-service";
import { MAX_TOOLS } from "./agent-model";
import {
  newTool,
  toolEntries,
  type ToolCatalog,
  type ToolEntry,
  type ToolTarget,
} from "./agent-tools";

/** What the panel reads now: the catalog, how far it got, and the agent as it is. */
export interface ToolPanelSource {
  /** "forbidden": the account can't read the catalog, so reading again can't help. */
  status: "ready" | "loading" | "error" | "forbidden" | "offline";
  catalog: ToolCatalog;
  step: Step;
}
/** The tool panel's view and entries; `targets` says what each entry adds. */
export interface ToolPanel {
  view: PanelView;
  entries: readonly PanelEntry[];
  /** By section: "Actions", "Workflows", "People". */
  sections: readonly PanelSection[];
  targets: ReadonlyMap<string, ToolTarget | "retry">;
}

const RETRY_ID = "tool:retry";
const panelEntry = (entry: ToolEntry): PanelEntry => ({
  id: `tool:${entry.id}`,
  label: entry.label,
  description: entry.description,
  icon: entry.icon,
  shape: "step",
  section: "actions",
  keywords: "",
  aliases: "",
  disabled: entry.disabled,
  ...(entry.tooltip ? { tooltip: entry.tooltip } : {}),
  insert: null,
  open: null,
  drag: null,
  meta: "",
  chevron: false,
  older: false,
});
const NOTES: Record<ToolPanelSource["status"], string> = {
  ready: "",
  loading: "Loading actions and workflows…",
  offline:
    "Connect to a platform to add actions and workflows. Ask a person works without one.",
  error:
    "Couldn't read this project's actions and workflows. The platform didn't answer.",
  forbidden:
    "Your account can't read this project's actions and workflows. Ask a person works without them.",
};
const NOTHING_PUBLISHED =
  "This project has no published actions or workflows yet. Publish one to use it as a tool.";

/** The panel for an agent, from what step details read so far. */
export function toolPanel(source: ToolPanelSource): ToolPanel {
  const targets = new Map<string, ToolTarget | "retry">();
  const ready = source.status === "ready";
  const groups = toolEntries(
    ready ? source.catalog : { actions: [], workflows: [] },
    source.step,
  );
  const sections: PanelSection[] = [];
  for (const group of groups) {
    const entries = group.entries.map((entry) => {
      const shown = panelEntry(entry);
      targets.set(shown.id, entry.target);
      return shown;
    });
    if (group.heading === "Actions" && source.status === "error") {
      const retry: PanelEntry = {
        ...panelEntry({
          id: "retry",
          label: "Try again",
          description: "Read actions and workflows again",
          icon: "refresh",
          disabled: null,
          target: { kind: "human" },
        }),
        id: RETRY_ID,
      };
      targets.set(RETRY_ID, "retry");
      sections.push({ heading: group.heading, entries: [retry] });
    } else if (entries.length)
      sections.push({ heading: group.heading, entries });
  }
  const tools = Array.isArray(source.step["tools"])
    ? source.step["tools"].length
    : 0;
  const published =
    source.catalog.actions.some((action) => action.published) ||
    source.catalog.workflows.length > 0;
  const note =
    tools >= MAX_TOOLS
      ? `This agent has ${MAX_TOOLS} tools, the most it can have. Remove one to add another.`
      : ready && !published
        ? NOTHING_PUBLISHED
        : NOTES[source.status];
  return {
    view: {
      id: "tools",
      title: "Add a tool",
      subtitle: "The agent decides when to call it.",
      parent: null,
      sections,
      note,
    },
    sections,
    entries: sections.flatMap((section) => section.entries),
    targets,
  };
}

/** What the panel shows: its groups, or the matches of the search in each group. */
export function toolShown(state: PanelState, panel: ToolPanel): Shown {
  const query = state.query.trim();
  let sections = panel.sections as PanelSection[];
  let note = panel.view.note;
  if (query) {
    sections = panel.sections
      .map((section) => ({
        heading: section.heading,
        entries: section.entries
          .map((entry, index) => ({
            entry,
            index,
            score: matchScore(query, entry),
          }))
          .filter((hit) => hit.score !== null)
          .sort((a, b) => a.score! - b.score! || a.index - b.index)
          .map((hit) => hit.entry),
      }))
      .filter((section) => section.entries.length);
    if (!sections.length) {
      note = `Nothing matches “${query}”. Tools are published actions and workflows of this project.`;
      sections = panel.sections.filter(
        (section) => section.heading === "People",
      );
    }
  }
  const starts: number[] = [];
  let count = 0;
  for (const section of sections) {
    starts.push(count);
    count += section.entries.length;
  }
  return {
    view: panel.view,
    parent: null,
    sections,
    starts,
    options: sections.flatMap((section) => section.entries),
    note,
    searching: !!query,
  };
}

// ------------------------------------------------------------ the registry's hooks

/**
 * Where each of an agent's slots is in its Parameters: the path its section
 * binds, or, for a field kept in the agent's AI settings (the model, the
 * output), that field's ID.
 */
export const SUB_NODE_PATHS: Readonly<Record<string, readonly string[]>> = {
  memory: ["memory"],
  tools: ["tools"],
};
const SUB_NODE_FIELDS: Readonly<Record<string, string>> = {
  model: "model",
  output: "output",
};
/** openSubNode: step details on the slot's section, or on one tool. */
export function subNodeRequest(
  slot: string,
  index?: number,
): { tab: "parameters"; focus: FocusTarget } {
  const field = SUB_NODE_FIELDS[slot];
  if (field)
    return {
      tab: "parameters",
      focus: { kind: "field", id: field, tab: "parameters" },
    };
  const base = [...(SUB_NODE_PATHS[slot] ?? [slot])];
  return {
    tab: "parameters",
    focus: {
      kind: "path",
      path: slot === "tools" && index !== undefined ? [...base, index] : base,
    },
  };
}

/**
 * The paste toast's Open action: step details of the pasted agent on its
 * first tool without a connection, else on its model. Nothing opens once
 * `here` says another workflow, or another opening of it, is shown: a step
 * of the same ID there is another step.
 */
export async function openPastedAgent(
  open: { step: string; tool: number | null },
  here: () => boolean,
  openDetails: (
    step: string,
    request: ReturnType<typeof subNodeRequest>,
  ) => unknown,
): Promise<boolean> {
  if (!here()) return false;
  await openDetails(
    open.step,
    open.tool === null
      ? subNodeRequest("model")
      : subNodeRequest("tools", open.tool),
  );
  return true;
}

/** The open panel's request: the editor's Add a step panel draws it in place of steps. */
export interface ToolPanelRequest {
  /** The agent's ID. */
  step: string;
  source(): ToolPanelSource;
  /** Writes the tool as one undo step and opens it; "refused" said why, "gone" when the agent is. */
  add(target: ToolTarget): Promise<"done" | "refused" | "gone">;
  retry(): void;
  /** The agent isn't in the workflow anymore: the panel closes. */
  gone(): boolean;
}
/** What adding a tool needs from step details. */
export interface AgentToolPort {
  step(): Step | null;
  workflow(): Workflow;
  source(): ToolPanelSource;
  retry(): void;
  /** One undo step; false when step details refused it. */
  commit(changes: FormChange[]): boolean;
  openDetails(request: ReturnType<typeof subNodeRequest>): void;
  notify(text: string): void;
  /** Opens the panel; absent where the editor has none. Escape returns focus to `anchor`. */
  openToolPanel?(request: ToolPanelRequest, anchor: HTMLElement | null): void;
}

/** openAddStep({slot: "tools"}): the panel for this agent, opened from what was pressed. */
export function openToolPanel(
  port: AgentToolPort,
  anchor: HTMLElement | null,
): void {
  const agent = port.step();
  if (!agent || !port.openToolPanel) return;
  const id = agent.id;
  const current = () => {
    const step = port.step();
    return step && step.id === id ? step : null;
  };
  port.openToolPanel(
    {
      step: id,
      source: () => port.source(),
      retry: () => port.retry(),
      gone: () => !current(),
      add: async (target) => {
        const step = current();
        if (!step) return "gone";
        let added: ReturnType<typeof newTool>;
        try {
          added = newTool(port.workflow(), step, target);
        } catch (error) {
          if (!(error instanceof FormWriteError)) throw error;
          port.notify(error.message);
          return "refused";
        }
        if (!port.commit(added.changes)) return "refused";
        port.openDetails(subNodeRequest("tools", added.index));
        return "done";
      },
    },
    anchor,
  );
}

// ------------------------------------------------------------ step details' port

/** What the port reads from the editor that hosts step details. */
export interface ToolPortHost {
  readonly profile: unknown;
  readonly catalogState: "idle" | "loading" | "ready" | "error";
  /** Why the project's action list read failed, with the platform's HTTP status; null when it didn't. */
  readonly catalogError?: { readonly status: number } | null;
  readonly actionVersions: Record<string, unknown>[];
  readonly catalogContracts: ReadonlyMap<string, Record<string, unknown>>;
  can(capability: string): boolean;
  loadActionCatalog(append?: boolean, force?: boolean): Promise<void>;
  notify(text: string): void;
  refreshView(): void;
  openToolPanel?(request: ToolPanelRequest, anchor: HTMLElement | null): void;
}
/** What step details gives the port for one agent. */
export interface ToolPortParts {
  host: ToolPortHost;
  step(): Step | null;
  workflow(): Workflow;
  /** The workflows this one may call, with why one may not (the call step's list). */
  workflows(): Promise<ToolCatalog["workflows"]>;
  commit(changes: FormChange[]): boolean;
  openDetails(request: ReturnType<typeof subNodeRequest>): void;
}

const actionsOf = memo(
  (
    rows: Record<string, unknown>[],
    contracts: ReadonlyMap<string, Record<string, unknown>>,
  ): ToolCatalog["actions"] =>
    latestActions(catalogItems(rows, contracts)).map((item) => {
      const uses = `${item.name}@${item.version}`;
      return {
        uses,
        title: item.name,
        ...(item.description ? { description: item.description } : {}),
        document:
          (contracts.get(uses) as ToolCatalog["actions"][number]["document"]) ??
          null,
        published: true,
      };
    }),
);

/**
 * The port step details forwards to: the project's latest published actions
 * (their documents once read), the workflows this one may call, read when
 * the panel opens and again on Try again.
 */
export function agentToolPort(parts: ToolPortParts): AgentToolPort {
  const { host } = parts;
  let workflows: ToolCatalog["workflows"] = [];
  let read: "loading" | "ready" | "error" = "loading";
  let generation = 0;
  const readWorkflows = () => {
    const mine = ++generation;
    read = "loading";
    parts.workflows().then(
      (list) => {
        if (mine !== generation) return;
        workflows = list;
        read = "ready";
        host.refreshView();
      },
      () => {
        if (mine !== generation) return;
        read = "error";
        host.refreshView();
      },
    );
  };
  const catalogOf = memo(
    (
      actions: ToolCatalog["actions"],
      list: ToolCatalog["workflows"],
    ): ToolCatalog => ({
      actions,
      workflows: list,
    }),
  );
  return {
    step: parts.step,
    workflow: parts.workflow,
    commit: parts.commit,
    openDetails: parts.openDetails,
    notify: (text) => host.notify(text),
    source: () => {
      const step = parts.step();
      const status: ToolPanelSource["status"] = !host.profile
        ? "offline"
        : !host.can("catalog.read")
          ? "forbidden"
          : host.catalogState === "error" || read === "error"
            ? "error"
            : host.catalogState === "ready" && read === "ready"
              ? "ready"
              : "loading";
      return {
        // A 403 to the action list is no access, as a missing catalog.read is.
        status: toolCatalogStatus(status, host.catalogError ?? null),
        catalog: catalogOf(
          actionsOf(host.actionVersions, host.catalogContracts),
          workflows,
        ),
        step: step ?? ({ id: "", kind: "agent" } as unknown as Step),
      };
    },
    retry: () => {
      void host.loadActionCatalog(false, true);
      readWorkflows();
    },
    ...(host.openToolPanel
      ? {
          openToolPanel: (
            request: ToolPanelRequest,
            anchor: HTMLElement | null,
          ) => {
            if (host.profile && host.can("catalog.read")) {
              void host.loadActionCatalog();
              readWorkflows();
            }
            host.openToolPanel!(request, anchor);
          },
        }
      : {}),
  };
}

/** What the editor that hosts step details gives an agent's tool panel. */
export type ToolPortEditor = Omit<
  ToolPortHost,
  "catalogState" | "loadActionCatalog"
> & {
  readonly model: unknown;
  readonly catalogState?: ToolPortHost["catalogState"];
  loadActionCatalog?(append?: boolean, force?: boolean): Promise<void>;
  openStepDetails?(
    target: string,
    request: ReturnType<typeof subNodeRequest>,
  ): Promise<boolean>;
};
/** The agent step details has open: its ID, the step as it is now, the workflows it may call and one undo step. */
export interface ToolPortAgent {
  id: string;
  step(): Step | null;
  /** The call step's list of workflows for a caller; `disabled` says why one may not be called. */
  callable(
    caller: string,
  ): Promise<readonly { uses: string; title: string; disabled?: string }[]>;
  commit(changes: FormChange[]): boolean;
}

/**
 * Step details' port for one agent of one opened workflow: nothing reads,
 * writes or opens once another workflow or another opening of it is shown.
 */
export function stepDetailsToolPort(
  editor: ToolPortEditor,
  model: { readonly opened: number; readonly definition: Workflow },
  opened: number,
  agent: ToolPortAgent,
): AgentToolPort {
  const here = () => editor.model === model && model.opened === opened;
  return agentToolPort({
    host: {
      get profile() {
        return editor.profile;
      },
      get catalogState() {
        return editor.catalogState ?? "idle";
      },
      get actionVersions() {
        return editor.actionVersions;
      },
      get catalogContracts() {
        return editor.catalogContracts;
      },
      get catalogError() {
        return editor.catalogError ?? null;
      },
      can: (capability) => editor.can(capability),
      loadActionCatalog: async (append, force) =>
        editor.loadActionCatalog?.(append, force),
      notify: (text) => editor.notify(text),
      refreshView: () => editor.refreshView(),
      ...(editor.openToolPanel
        ? {
            openToolPanel: (
              request: ToolPanelRequest,
              anchor: HTMLElement | null,
            ) => here() && editor.openToolPanel!(request, anchor),
          }
        : {}),
    },
    step: () => (here() ? agent.step() : null),
    workflow: () => model.definition,
    workflows: async () => {
      const caller = model.definition.metadata.name;
      const refused = notCallable(caller);
      return (await agent.callable(caller)).map(
        ({ uses, title, disabled }) => ({
          uses,
          title,
          // The compiler's sentence is long and names a field: the entry says
          // it in a few words, and its tooltip keeps it whole.
          ...(disabled === refused
            ? {
                disabled: `It doesn't allow calls from ${caller}.`,
                detail: refused,
              }
            : disabled
              ? { disabled }
              : {}),
        }),
      );
    },
    commit: (changes) => here() && agent.commit(changes),
    openDetails: (request) => {
      if (here()) void editor.openStepDetails?.(agent.id, request);
    },
  });
}
