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
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { python, pythonAvailable } from "./python-path";
import {
  ChangeDetectorRef,
  ElementRef,
  Injector,
  runInInjectionContext,
  signal,
} from "@angular/core";
import { describe, expect, it } from "vitest";
import { ApiError } from "../src/app/api";
import {
  ActivationPinsPicker,
  activationPins,
  agentToolsUnread,
  aiStepsFromExport,
  draftAgentNames,
  assignmentCandidates,
  assignmentLabel,
  assignmentPreselect,
  cantAssign,
  connectorKey,
  connectorReleaseCandidates,
  connectorVersionFor,
  onlyChoice,
  onlyReviewer,
  peopleDetail,
  peopleMissing,
  readAssignmentBindings,
  readConnectorVersions,
  readDescriptor,
  readReleases,
  releaseLabel,
  requirementsFromExport,
  requirementsFromWorkflow,
  resolveConnector,
  workerReleaseCandidates,
} from "../src/app/integrations/activation-requirements";
import { preferredConnection } from "../src/app/integrations/connection-choice";

const digest =
  "eddfa829184f8505fd0e1bc7a84b490fc57b555a39495b9724b2728b277133d8";
const other = "1".repeat(64);
const version = "7a8cbeef-7d5c-483a-b926-4157ad4286d0";
const release = "3f2a9b1c-0000-4000-8000-000000000001";
const workerRelease = "3f2a9b1c-0000-4000-8000-000000000002";
const binding = "3f2a9b1c-0000-4000-8000-000000000003";

/** The shape of a definitions.export response, trimmed to the fields Studio reads. */
const exported = {
  id: "11111111-1111-4111-8111-111111111111",
  document: {
    spec: { connections: { pets: { connector: "weave-http@2.0.0" } } },
  },
  artifact: {
    executable: {
      connections: {
        pets: { connector: "weave-http@2.0.0", required: true },
        audit: { connector: "weave-http@2.0.0", required: false },
      },
      dependencies: [
        {
          kind: "Action",
          reference: "crm.lookup@2.0.0",
          digest: "2".repeat(64),
          document: {
            spec: {
              implementation: {
                kind: "worker",
                taskType: "crm-lookup",
                taskVersion: "1.0.0",
              },
            },
          },
        },
        {
          kind: "Action",
          reference: "get-pet@1.0.0",
          digest: "3".repeat(64),
          document: {
            spec: {
              implementation: {
                kind: "connector",
                uses: "weave-http@2.0.0",
                action: "read",
              },
            },
          },
        },
        {
          kind: "Action",
          reference: "add-pet@1.0.0",
          digest: "4".repeat(64),
          document: {
            spec: {
              implementation: {
                kind: "connector",
                uses: "weave-http@2.0.0",
                action: "write",
              },
            },
          },
        },
        {
          kind: "Connector",
          reference: "weave-http@2.0.0",
          digest,
          document: { spec: { adapter: "weave-http-v2" } },
        },
        { kind: "Adapter", reference: "weave-http-v2", digest: "5".repeat(64) },
      ],
      graph: {
        nodes: [
          { kind: "start", id: "@start" },
          { kind: "action", id: "fetch" },
          { kind: "humanTask", id: "review", assignment: "reviewers" },
          { kind: "humanTask", id: "second", assignment: "reviewers" },
          { kind: "humanTask", id: "audit", assignment: "auditors" },
        ],
      },
    },
  },
};

const releases = readReleases([
  {
    id: release,
    image_digest: "sha256:" + "a".repeat(64),
    capabilities: [
      { taskType: "weave-connector-http-read", taskVersion: "2.0.0" },
      { taskType: "weave-connector-http-write", taskVersion: "2.0.0" },
    ],
    connector_bindings: [
      {
        connector_digest: digest,
        action: "read",
        adapter: "weave-http-v2",
        implementation_version: "2.0.0",
        task_reference: "weave-connector-http-read@2.0.0",
      },
      {
        connector_digest: digest,
        action: "write",
        adapter: "weave-http-v2",
        implementation_version: "2.0.0",
        task_reference: "weave-connector-http-write@2.0.0",
      },
    ],
  },
  {
    // Read only: cannot serve a workflow that also writes.
    id: "3f2a9b1c-0000-4000-8000-000000000009",
    image_digest: "sha256:" + "b".repeat(64),
    capabilities: [
      { taskType: "weave-connector-http-read", taskVersion: "2.0.0" },
    ],
    connector_bindings: [
      {
        connector_digest: digest,
        action: "read",
        adapter: "weave-http-v2",
        task_reference: "weave-connector-http-read@2.0.0",
      },
    ],
  },
  {
    id: workerRelease,
    image_digest: "sha256:" + "c".repeat(64),
    capabilities: [{ taskType: "crm-lookup", taskVersion: "1.0.0" }],
  },
  { id: "not-a-uuid", capabilities: [] },
]);

describe("activation requirements from a published export", () => {
  const requirements = requirementsFromExport(exported)!;
  it("groups connector actions by connector digest", () => {
    expect(requirements.source).toBe("artifact");
    expect(requirements.connectors).toEqual([
      {
        reference: "weave-http@2.0.0",
        digest,
        adapter: "weave-http-v2",
        actions: ["read", "write"],
        usedBy: ["add-pet@1.0.0", "get-pet@1.0.0"],
      },
    ]);
  });
  it("lists worker task types and human assignments once", () => {
    expect(requirements.workers).toEqual([
      {
        taskType: "crm-lookup",
        versions: ["1.0.0"],
        usedBy: ["crm.lookup@2.0.0"],
      },
    ]);
    expect(requirements.assignments).toEqual(["auditors", "reviewers"]);
    expect(requirements.slots).toEqual([
      { name: "audit", connector: "weave-http@2.0.0", required: false },
      { name: "pets", connector: "weave-http@2.0.0", required: true },
    ]);
  });
  it("returns null for anything that is not a compiled export", () => {
    expect(requirementsFromExport({ items: [], next_cursor: null })).toBeNull();
    expect(requirementsFromExport(null)).toBeNull();
    expect(requirementsFromExport("x")).toBeNull();
  });
});

/** An export whose graph holds these nodes, beside the human task above. */
const withNodes = (...nodes: unknown[]) => ({
  ...exported,
  artifact: {
    executable: {
      ...exported.artifact.executable,
      graph: { nodes: [...exported.artifact.executable.graph.nodes, ...nodes] },
    },
  },
});
const tool = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  description: `${name} tool`,
  parametersRef: "6".repeat(64),
  target: "action",
  approval: "auto",
  ...extra,
});

describe("an AI agent's people, read from the compiled agent", () => {
  it("adds no row for a step-level review that no tool uses", () => {
    // The definition's review stays on the step; the compiler copies it only
    // to the tools whose calls need one, so a read-only agent has no slot.
    const requirements = requirementsFromExport(
      withNodes({
        kind: "agent",
        id: "assistant",
        review: { assignment: "leads" },
        tools: [tool("look_up_record")],
      }),
    )!;
    expect(requirements.assignments).toEqual(["auditors", "reviewers"]);
    expect(requirements.agentAssignments).toEqual([]);
  });
  it("adds the reviewers a tool inherits and the people a tool asks", () => {
    const requirements = requirementsFromExport(
      withNodes({
        kind: "agent",
        id: "assistant",
        tools: [
          tool("look_up_record"),
          tool("update_record", {
            approval: "required",
            review: { assignment: "leads", expirySeconds: 86400 },
          }),
          tool("notify_team", {
            target: "workflow",
            approval: "required",
            review: { assignment: "leads" },
          }),
          tool("ask_lead", {
            target: "human",
            human: { assignment: "leads", questionSchema: {}, formSchema: {} },
          }),
          tool("ask_helper", {
            target: "human",
            human: {
              assignment: "helpers",
              questionSchema: {},
              formSchema: {},
            },
          }),
        ],
      }),
    )!;
    expect(requirements.assignments).toEqual([
      "auditors",
      "helpers",
      "leads",
      "reviewers",
    ]);
    expect(requirements.agentAssignments).toEqual([
      { name: "helpers", reviews: [], answers: ["ask_helper"] },
      {
        name: "leads",
        reviews: ["update_record", "notify_team"],
        answers: ["ask_lead"],
      },
    ]);
  });
  it("marks a name whose reviews need someone other than the person who started the run", () => {
    const requirements = requirementsFromExport(
      withNodes({
        kind: "agent",
        id: "assistant",
        tools: [
          tool("update_record", {
            approval: "required",
            review: { assignment: "leads", distinctReviewer: true },
          }),
          tool("delete_record", {
            approval: "required",
            review: { assignment: "owners", distinctReviewer: false },
          }),
          // A question has no reviewer to keep apart from the run's starter.
          tool("ask_lead", {
            target: "human",
            human: { assignment: "leads", questionSchema: {}, formSchema: {} },
          }),
        ],
      }),
    )!;
    expect(requirements.agentAssignments).toEqual([
      {
        name: "leads",
        reviews: ["update_record"],
        answers: ["ask_lead"],
        distinct: true,
      },
      { name: "owners", reviews: ["delete_record"], answers: [] },
    ]);
  });
  it("ignores a name that isn't an assignment name", () => {
    const requirements = requirementsFromExport(
      withNodes({
        kind: "agent",
        id: "assistant",
        tools: [
          tool("update_record", {
            approval: "required",
            review: { assignment: "../leads" },
          }),
        ],
      }),
    )!;
    expect(requirements.agentAssignments).toEqual([]);
  });
});

describe("the AI steps of the published version", () => {
  it("reads each AI step's slot, provider and model from the compiled graph", () => {
    expect(
      aiStepsFromExport(
        withNodes(
          {
            kind: "agent",
            id: "assistant",
            connection: "ai",
            llmProfile: { provider: "openai-chat", model: "qwen3:4b" },
            tools: [],
          },
          {
            kind: "action",
            id: "summarize",
            connection: "ai-cloud",
            llmProfile: { provider: "openai-responses", model: "gpt-5-mini" },
          },
        ),
      ),
    ).toEqual([
      {
        slot: "ai",
        step: "assistant",
        provider: "openai-chat",
        model: "qwen3:4b",
      },
      {
        slot: "ai-cloud",
        step: "summarize",
        provider: "openai-responses",
        model: "gpt-5-mini",
      },
    ]);
  });
  it("reads nothing from what isn't a compiled export", () => {
    expect(aiStepsFromExport({ items: [] })).toBeNull();
  });
});

describe("an AI agent's people rows", () => {
  const leads = {
    name: "leads",
    reviews: ["update_record", "notify_team"],
    answers: ["ask_lead"],
  };
  const helpers = { name: "helpers", reviews: [], answers: ["ask_lead"] };
  it("says which tools' calls a name reviews and which questions it answers", () => {
    expect(peopleDetail(leads)).toBe(
      "Reviews update_record and notify_team; answers ask_lead",
    );
    expect(peopleDetail(helpers)).toBe("Answers ask_lead");
    expect(
      peopleDetail({
        name: "leads",
        reviews: ["a", "b", "c"],
        answers: [],
      }),
    ).toBe("Reviews a, b and c");
  });
  it("asks who receives a name's reviews, or who answers when it only answers", () => {
    expect(peopleMissing(leads)).toBe("Choose who receives the leads reviews.");
    expect(peopleMissing(helpers)).toBe("Choose who answers ask_lead.");
  });
  it("names every row Activate waits for, not only the first", () => {
    const picker = Object.create(
      ActivationPinsPicker.prototype,
    ) as ActivationPinsPicker;
    const asks = { name: "helpers", reviews: [], answers: ["ask_helper"] };
    const reviewers = {
      name: "reviewers",
      reviews: ["delete_record"],
      answers: [],
    };
    const waiting = (...uses: (typeof leads)[]) => {
      picker.rows = signal([
        // A chosen row and a release row never wait.
        { kind: "assignment", people: reviewers, value: binding },
        { kind: "connector", value: "" },
        ...uses.map((use) => ({ kind: "assignment", people: use, value: "" })),
      ] as never);
      return picker.missing();
    };
    expect(waiting()).toBeNull();
    expect(waiting(asks)).toBe("Choose who answers ask_helper.");
    expect(waiting(asks, leads)).toBe(
      "Choose who answers ask_helper and who receives the leads reviews.",
    );
    expect(waiting(asks, leads, { ...reviewers, name: "auditors" })).toBe(
      "Choose people for helpers, leads and auditors.",
    );
  });
  it("puts a comma between two rows when the first already lists tools with and", () => {
    const picker = Object.create(
      ActivationPinsPicker.prototype,
    ) as ActivationPinsPicker;
    const waiting = (...uses: (typeof leads)[]) => {
      picker.rows = signal(
        uses.map((use) => ({ kind: "assignment", people: use, value: "" })),
      ) as never;
      return picker.missing();
    };
    const two = { name: "helpers", reviews: [], answers: ["ask_a", "ask_b"] };
    expect(waiting(two, leads)).toBe(
      "Choose who answers ask_a and ask_b, and who receives the leads reviews.",
    );
    // Listed last, the tools read clearly without the comma.
    expect(waiting(leads, two)).toBe(
      "Choose who receives the leads reviews and who answers ask_a and ask_b.",
    );
  });
  it("names three rows at most, then how many more", () => {
    const picker = Object.create(
      ActivationPinsPicker.prototype,
    ) as ActivationPinsPicker;
    const named = (name: string) => ({ name, reviews: ["r"], answers: [] });
    picker.rows = signal(
      ["helpers", "leads", "auditors", "owners", "agents"].map((name) => ({
        kind: "assignment",
        people: named(name),
        value: "",
      })),
    ) as never;
    expect(picker.missing()).toBe(
      "Choose people for helpers, leads, auditors and 2 more.",
    );
  });
  const one = readAssignmentBindings([
    {
      binding_id: binding,
      name: "leads",
      enabled: true,
      revision: 1,
      principal_ids: ["p"],
    },
  ]);
  it("never preselects a reviewer or a person, even the only binding", () => {
    expect(assignmentPreselect("leads", one, [leads])).toBe("");
  });
  it("never counts the people the person chose as chosen for them, so their row stays open", () => {
    const picker = Object.create(
      ActivationPinsPicker.prototype,
    ) as ActivationPinsPicker;
    const only = (people?: typeof leads) => ({
      kind: "assignment",
      key: "leads",
      options: [{ id: binding, label: "leads · revision 1 · 1 person" }],
      value: binding,
      custom: false,
      typeVersion: false,
      ...(people ? { people } : {}),
    });
    picker.rows = signal([only(leads), only()] as never);
    // A human task's only binding is Studio's choice; an agent's reviewers never are.
    expect(picker.automaticRows()).toEqual([only()]);
  });
  it("still chooses the only binding of a human task's name", () => {
    expect(assignmentPreselect("leads", one, [])).toBe(binding);
  });
});

describe("the only reviewer of reviews that need someone else", () => {
  const you = "8c1f1c55-0000-4000-8000-000000000001";
  const someone = "8c1f1c55-0000-4000-8000-000000000002";
  const group = "9d2e0a11-0000-4000-8000-000000000001";
  const leads = {
    name: "leads",
    reviews: ["update_record"],
    answers: [],
    distinct: true,
  };
  const bound = (principal_ids: string[], group_ids: string[] = []) =>
    readAssignmentBindings([
      {
        binding_id: binding,
        name: "leads",
        enabled: true,
        revision: 1,
        principal_ids,
        group_ids,
      },
    ])[0];
  const warning =
    "You are the only reviewer, so nobody can review the runs you start. Add another person.";
  it("keeps who each binding assigns", () => {
    expect(bound([you, someone], [group])).toMatchObject({
      principal_ids: [you, someone],
      group_ids: [group],
    });
  });
  it("warns when the person activating is the only one who could review", () => {
    expect(onlyReviewer(leads, bound([you]), you)).toBe(warning);
    expect(onlyReviewer(leads, bound([you, you]), you)).toBe(warning);
  });
  it("says nothing when someone else or a group could review too", () => {
    expect(onlyReviewer(leads, bound([you, someone]), you)).toBeNull();
    // Studio can't see who is in a group, so it never says nobody is.
    expect(onlyReviewer(leads, bound([you], [group]), you)).toBeNull();
    expect(onlyReviewer(leads, bound([someone]), you)).toBeNull();
  });
  it("says nothing without Require a different reviewer", () => {
    expect(
      onlyReviewer(
        { name: "leads", reviews: ["update_record"], answers: [] },
        bound([you]),
        you,
      ),
    ).toBeNull();
  });
  it("says nothing before a binding is chosen, or without knowing who is signed in", () => {
    expect(onlyReviewer(leads, undefined, you)).toBeNull();
    expect(onlyReviewer(leads, bound([you]), null)).toBeNull();
  });
});

describe("a person who can't list assignment bindings", () => {
  const typed =
    "Your account can't list assignment bindings. Enter the binding ID a task manager gives you.";
  /** The picker as the dialog opens it, on a platform that refuses the bindings list. */
  const opened = async (published: unknown) => {
    const picker = runInInjectionContext(
      Injector.create({
        providers: [
          {
            provide: ElementRef,
            useValue: { nativeElement: { querySelector: () => null } },
          },
          { provide: ChangeDetectorRef, useValue: { markForCheck() {} } },
        ],
      }),
      () => new ActivationPinsPicker(),
    );
    picker.api = (() => ({
      project: "/projects/project",
      environment: "/environments/development",
      expectedPrincipal: null,
      page: async () => ({ items: [], next_cursor: null }),
      request: async (path: string) => {
        if (path.endsWith("/export")) return published;
        if (path.endsWith("/human-assignments"))
          throw new ApiError(403, {
            code: "WV-FORBIDDEN",
            message: "Access denied",
          });
        throw new ApiError(404, { code: "WV-NOT-FOUND", message: "Not found" });
      },
    })) as never;
    picker.versionId = signal(version) as never;
    picker.environment = signal("development") as never;
    await picker.load();
    return picker;
  };
  const assignmentRows = (picker: ActivationPinsPicker) =>
    picker
      .rows()
      .filter((row) => row.kind === "assignment")
      .map((row) => [row.key, !!row.locked, row.note]);
  it("still takes a typed binding ID for a human task, and Activate doesn't wait", async () => {
    // A deployer: release.activate, but no assignment.read.
    const picker = await opened(exported);
    expect(assignmentRows(picker)).toEqual([
      ["auditors", false, typed],
      ["reviewers", false, typed],
    ]);
    expect(picker.missing()).toBeNull();
  });
  it("locks only an agent's People rows, and Activate waits saying why", async () => {
    const picker = await opened(
      withNodes({
        kind: "agent",
        id: "assistant",
        tools: [
          tool("update_record", {
            approval: "required",
            review: { assignment: "leads" },
          }),
        ],
      }),
    );
    // The notice above the rows says why nobody can be chosen for leads,
    // naming it, since the other rows still take a binding ID.
    expect(assignmentRows(picker)).toEqual([
      ["auditors", false, typed],
      ["leads", true, ""],
      ["reviewers", false, typed],
    ]);
    const named =
      "You can't assign people to leads in development. Ask an administrator.";
    expect(picker.missing()).toBe(named);
    expect(picker.cantAssignNotice()).toBe(named);
  });
  it("names no row when every People row is locked", async () => {
    // The agent's tools use every name the version needs, human tasks' too.
    const picker = await opened(
      withNodes({
        kind: "agent",
        id: "assistant",
        tools: [
          tool("update_record", {
            approval: "required",
            review: { assignment: "auditors" },
          }),
          tool("ask_reviewer", {
            target: "human",
            human: {
              assignment: "reviewers",
              questionSchema: {},
              formSchema: {},
            },
          }),
        ],
      }),
    );
    expect(assignmentRows(picker)).toEqual([
      ["auditors", true, ""],
      ["reviewers", true, ""],
    ]);
    const every =
      "You can't assign people in development. Ask an administrator.";
    expect(picker.missing()).toBe(every);
    expect(picker.cantAssignNotice()).toBe(every);
  });
});

describe("why nobody can be chosen for some People rows", () => {
  it("names the locked rows, three at most, then how many more", () => {
    expect(cantAssign("development", ["leads", "auditors"])).toBe(
      "You can't assign people to leads and auditors in development. Ask an administrator.",
    );
    expect(cantAssign("development", ["helpers", "leads", "auditors"])).toBe(
      "You can't assign people to helpers, leads and auditors in development. Ask an administrator.",
    );
    expect(
      cantAssign("development", [
        "helpers",
        "leads",
        "auditors",
        "owners",
        "managers",
      ]),
    ).toBe(
      "You can't assign people to helpers, leads, auditors and 2 more in development. Ask an administrator.",
    );
  });
  it("names no row when none is given", () => {
    expect(cantAssign("development")).toBe(
      "You can't assign people in development. Ask an administrator.",
    );
  });
});

describe("activating without the version's export", () => {
  const draft = (steps: unknown[]) => ({
    apiVersion: "weave/v1alpha1",
    kind: "Workflow",
    metadata: { name: "answer-requests", version: "1.0.0" },
    spec: { steps },
  });
  it("says the agents' reviewers aren't listed when an agent has a tool", () => {
    // Inside a loop too: the draft's steps at any depth.
    const loop = {
      id: "each",
      kind: "forEach",
      items: { ref: "/input/items" },
      body: {
        steps: [{ id: "assistant", kind: "agent", tools: [{ name: "x" }] }],
      },
    };
    expect(agentToolsUnread(draft([loop]))).toBe(true);
  });
  it("lists the names the draft's agents use, so no human task's binding is chosen for them", () => {
    const agent = {
      id: "assistant",
      kind: "agent",
      review: { assignment: "leads" },
      tools: [
        { name: "a", review: { assignment: "auditors" } },
        { name: "b", human: { assignment: "helpers" } },
      ],
    };
    expect(draftAgentNames(draft([agent]))).toEqual([
      "auditors",
      "helpers",
      "leads",
    ]);
    expect(draftAgentNames(null)).toEqual([]);
  });
  it("says nothing for an agent without tools or a workflow without agents", () => {
    expect(
      agentToolsUnread(draft([{ id: "assistant", kind: "agent", tools: [] }])),
    ).toBe(false);
    expect(agentToolsUnread(draft([{ id: "fetch", kind: "action" }]))).toBe(
      false,
    );
    expect(agentToolsUnread(null)).toBe(false);
  });
});

describe("matching environment releases and bindings", () => {
  const [connector] = requirementsFromExport(exported)!.connectors;
  it("offers only releases that bind every action of the exact digest", () => {
    expect(
      connectorReleaseCandidates(connector, releases).map((r) => r.id),
    ).toEqual([release]);
    expect(
      connectorReleaseCandidates({ ...connector, digest: other }, releases),
    ).toEqual([]);
    // A binding whose task capability the release does not offer is ignored.
    const broken = releases.map((r) => ({ ...r, capabilities: [] }));
    expect(connectorReleaseCandidates(connector, broken)).toEqual([]);
  });
  it("matches worker releases by every required task version", () => {
    const [worker] = requirementsFromExport(exported)!.workers;
    expect(workerReleaseCandidates(worker, releases).map((r) => r.id)).toEqual([
      workerRelease,
    ]);
    expect(
      workerReleaseCandidates({ ...worker, versions: ["2.0.0"] }, releases),
    ).toEqual([]);
  });
  it("matches enabled assignment bindings by name", () => {
    const bindings = readAssignmentBindings([
      {
        binding_id: binding,
        name: "reviewers",
        enabled: true,
        revision: 2,
        principal_ids: ["a"],
        group_ids: ["b", "c"],
      },
      {
        binding_id: "3f2a9b1c-0000-4000-8000-000000000004",
        name: "auditors",
        enabled: false,
        revision: 1,
      },
    ]);
    expect(
      assignmentCandidates("reviewers", bindings).map((b) => b.binding_id),
    ).toEqual([binding]);
    expect(assignmentCandidates("auditors", bindings)).toEqual([]);
    expect(assignmentLabel(bindings[0])).toBe(
      "reviewers · revision 2 · 1 person, 2 groups",
    );
  });
  it("auto-selects only a unique match", () => {
    expect(onlyChoice([release])).toBe(release);
    expect(onlyChoice([])).toBe("");
    expect(onlyChoice([release, workerRelease])).toBe("");
    expect(releaseLabel(releases[0])).toBe("Version 2.0.0");
    expect(
      releaseLabel({ ...releases[0], created_at: "2026-10-03T12:00:00Z" }),
    ).toBe("Version 2.0.0 · 2026-10-03");
  });
});

describe("connector version resolution", () => {
  const [connector] = requirementsFromExport(exported)!.connectors;
  const descriptor = readDescriptor({
    adapter: "weave-http-v2",
    reference: "weave-http@2.0.0",
    digest,
    published_version_id: version,
    manifest: {},
  });
  const versions = readConnectorVersions([
    {
      id: "6a8cbeef-7d5c-483a-b926-4157ad4286d0",
      kind: "Connector",
      name: "weave-http",
      version: "2.0.0",
      definition_digest: digest,
    },
    { id: "6a8cbeef-7d5c-483a-b926-4157ad4286d1", unavailable: true },
  ]);
  it("prefers the descriptor's published version", () => {
    expect(connectorVersionFor(connector, descriptor, versions)).toEqual({
      id: version,
      via: "descriptor",
    });
  });
  it("falls back to the project's published connectors", () => {
    expect(connectorVersionFor(connector, null, versions)).toEqual({
      id: "6a8cbeef-7d5c-483a-b926-4157ad4286d0",
      via: "catalog",
    });
    expect(versions).toHaveLength(1);
  });
  it("explains an unpublished or changed connector", () => {
    expect(connectorVersionFor(connector, null, [])).toEqual({
      problem: "not-published",
    });
    expect(
      connectorVersionFor(
        connector,
        { ...descriptor!, digest: other, published_version_id: null },
        [],
      ),
    ).toEqual({ problem: "installed-mismatch" });
    expect(readDescriptor({ items: [] })).toBeNull();
  });
  it("resolves slot-derived requirements through the published connectors", () => {
    const fallback = requirementsFromWorkflow(
      [{ name: "pets", connector: "weave-http@2.0.0", required: true }],
      ["crm-lookup", "bad name"],
      ["reviewers"],
    );
    expect(fallback.source).toBe("workflow");
    expect(fallback.workers.map((w) => w.taskType)).toEqual(["crm-lookup"]);
    const resolved = resolveConnector(fallback.connectors[0], versions);
    expect(resolved.digest).toBe(digest);
    expect(
      connectorReleaseCandidates(resolved, releases).map((r) => r.id),
    ).toEqual([release, "3f2a9b1c-0000-4000-8000-000000000009"]);
  });
});

describe("activation pins", () => {
  const requirements = requirementsFromExport(exported)!;
  const key = connectorKey(requirements.connectors[0]);
  const complete = {
    connectorVersions: { [key]: version },
    connectorReleases: { [key]: release },
    workers: { "crm-lookup": workerRelease },
    assignments: { reviewers: binding, auditors: binding },
  };
  it("sends connector_release_ids keyed by the connector version", () => {
    expect(activationPins(requirements, complete)).toEqual({
      connector_release_ids: { [version]: release },
      worker_release_ids: { "crm-lookup": workerRelease },
      assignment_binding_ids: { reviewers: binding, auditors: binding },
    });
  });
  it("names the first missing pin of an exact export", () => {
    expect(
      activationPins(requirements, { ...complete, connectorReleases: {} }),
    ).toEqual({
      problem: expect.stringContaining(
        "Choose a connector release for weave-http@2.0.0",
      ),
    });
    expect(
      activationPins(requirements, {
        ...complete,
        workers: { "crm-lookup": "x" },
      }),
    ).toEqual({
      problem: expect.stringContaining(
        "Choose a worker release for crm-lookup",
      ),
    });
    expect(
      activationPins(requirements, { ...complete, assignments: {} }),
    ).toEqual({
      problem: expect.stringContaining("auditors"),
    });
  });
  it("leaves unknown rows of an editor-derived workflow to the server", () => {
    const fallback = requirementsFromWorkflow(
      [{ name: "crm", connector: "crm@1.0.0", required: true }],
      ["crm-lookup"],
      ["reviewers"],
    );
    expect(
      activationPins(fallback, {
        // A resolved version alone is no pin: the slot may serve a worker.
        connectorVersions: { "crm@1.0.0": version },
        connectorReleases: {},
        workers: {},
        assignments: {},
      }),
    ).toEqual({
      connector_release_ids: {},
      worker_release_ids: {},
      assignment_binding_ids: {},
    });
  });
});

// The Python compiler is the authority on artifact field names: compile a
// workflow with a weave-http@2.0.0 Action, a worker Action and a human task,
// then read its envelope exactly as definitions.export returns it.
const root = resolve(import.meta.dirname, "../..");
const available = pythonAvailable();
describe.skipIf(!available)("parity with a compiled artifact", () => {
  it("derives the same pins the server admits", () => {
    const output = execFileSync(
      python,
      [
        "-c",
        `
import json
from uuid import uuid4
from firefly_weave.compiler.api import compile_source
from firefly_weave.compiler.catalog import CatalogSnapshot
from firefly_weave.contracts.definitions import load_definition
from firefly_weave.contracts.http_profiles import HTTP_PROFILE_DESCRIPTOR as D
from firefly_weave.contracts.workers import WorkerRelease

schema = {"type": "object"}
action = {"apiVersion": "weave/v1alpha1", "kind": "Action", "metadata": {"name": "get-pet", "version": "1.0.0"},
  "spec": {"implementation": {"kind": "connector", "uses": "weave-http@2.0.0", "action": "read",
    "config": {"profileVersion": "2.0.0", "method": "GET", "path": "/v1/pets/{petId}", "sideEffect": "read_only",
      "parameters": [{"name": "petId", "location": "path", "type": "string", "required": True}],
      "statuses": [200], "emptyStatuses": []}},
   "sideEffect": "read_only", "timeoutSeconds": 30,
   "inputSchema": {"type": "object", "properties": {"path": {"type": "object", "properties": {"petId": {"type": "string", "maxLength": 64}},
     "required": ["petId"], "additionalProperties": False}}, "required": ["path"], "additionalProperties": False},
   "outputSchema": {"type": "object", "properties": {"status": {"const": 200}, "body": schema}, "required": ["status", "body"]},
   "connection": {"connector": "weave-http@2.0.0"}}}
capability = {"taskType": "crm-lookup", "taskVersion": "1.0.0", "inputSchema": schema, "outputSchema": schema,
  "sideEffect": "idempotent", "timeoutSeconds": 60}
worker = {"apiVersion": "weave/v1alpha1", "kind": "Action", "metadata": {"name": "crm.lookup", "version": "2.0.0"},
  "spec": {"implementation": {"kind": "worker", "taskType": "crm-lookup", "taskVersion": "1.0.0"},
   "sideEffect": "idempotent", "timeoutSeconds": 60, "inputSchema": schema, "outputSchema": schema}}
workflow = {"apiVersion": "weave/v1alpha1", "kind": "Workflow", "metadata": {"name": "pets", "version": "1.0.0"},
  "spec": {"inputSchema": {"type": "object", "properties": {"petId": {"type": "string", "maxLength": 64}}, "required": ["petId"]},
   "outputSchema": schema, "timeoutSeconds": 3600, "connections": {"pets": {"connector": "weave-http@2.0.0"}},
   "steps": [
    {"id": "fetch", "kind": "action", "uses": "get-pet@1.0.0", "connection": "pets",
     "with": {"object": {"path": {"object": {"petId": {"ref": "/input/petId"}}}}}},
    {"id": "crm", "kind": "action", "uses": "crm.lookup@2.0.0", "with": {"literal": {}}},
    {"id": "review", "kind": "humanTask", "assignment": "reviewers", "title": {"literal": "Review"},
     "context": {"literal": {}}, "formSchema": schema, "decisions": ["approve", "reject"]}],
   "output": {"ref": "/steps/review/output"}}}
catalog = CatalogSnapshot.from_definitions(
    [load_definition(D.manifest.value), load_definition(action), load_definition(worker)],
    tasks=[capability], adapters=["weave-http-v2"])
result = compile_source(json.dumps(workflow), format="json", catalog=catalog)
assert result.artifact is not None, [d.message for d in result.diagnostics]
release = WorkerRelease(id=uuid4(), image_digest="sha256:" + "a" * 64, capabilities=list(D.capabilities),
    connector_bindings=list(D.bindings),
    credential_capabilities=[f"{c.task_type}@{c.task_version}" for c in D.capabilities])
print(json.dumps({"export": {"document": workflow, "artifact": json.loads(result.artifact.to_bytes())},
  "release": release.model_dump(mode="json", by_alias=True), "digest": D.manifest.digest}))
`,
      ],
      {
        cwd: root,
        encoding: "utf8",
        timeout: 180_000,
        env: { ...process.env, PYTHONPATH: resolve(root, "src") },
      },
    );
    const fixture = JSON.parse(output);
    const requirements = requirementsFromExport(fixture.export)!;
    expect(requirements.connectors).toEqual([
      {
        reference: "weave-http@2.0.0",
        digest: fixture.digest,
        adapter: "weave-http-v2",
        actions: ["read"],
        usedBy: ["get-pet@1.0.0"],
      },
    ]);
    expect(requirements.workers).toEqual([
      {
        taskType: "crm-lookup",
        versions: ["1.0.0"],
        usedBy: ["crm.lookup@2.0.0"],
      },
    ]);
    expect(requirements.assignments).toEqual(["reviewers"]);
    expect(requirements.slots).toEqual([
      { name: "pets", connector: "weave-http@2.0.0", required: true },
    ]);
    const releasesFromPython = readReleases([fixture.release]);
    expect(
      connectorReleaseCandidates(
        requirements.connectors[0],
        releasesFromPython,
      ),
    ).toHaveLength(1);
  });
});

// The server pins the human tasks' assignments and `assignment_slots` of the
// compiled IR; Studio's rows must be exactly that set, or `pin_assignments`
// refuses the activation.
describe.skipIf(!available)("parity with the server's assignment slots", () => {
  it("lists exactly the names the server pins for agents and human tasks", () => {
    const output = execFileSync(
      python,
      [
        "-c",
        `
import json, sys
sys.path.insert(0, "tests/unit/compiler")
from test_agent_workflows import CANCEL, LOOKUP, agent, catalog, workflow
from firefly_weave.compiler.api import compile_source
from firefly_weave.compiler.ir import HumanTaskNode, WorkflowIR
from firefly_weave.runtime.agent_tools import assignment_slots

ask = {"name": "ask_desk", "description": "Ask the order desk.",
  "human": {"questionSchema": {"type": "object", "properties": {"question": {"type": "string"}}, "required": ["question"]},
    "formSchema": {"type": "object", "properties": {"answer": {"type": "string"}}}, "assignment": "order-desk"}}
# Cancel changes data and takes its step's reviewers; the triage agent's review is used by no tool.
support = agent(tools=[LOOKUP, CANCEL, ask])
triage = agent(id="triage", tools=[LOOKUP], review={"assignment": "unused-leads"})
approve = {"id": "approve", "kind": "humanTask", "assignment": "approvers", "title": {"literal": "Approve"},
  "context": {"literal": {}}, "formSchema": {"type": "object"}, "decisions": ["approve", "reject"]}
document = workflow(support, triage, approve)
result = compile_source(document, format="object", catalog=catalog())
assert result.artifact is not None, [d.message for d in result.diagnostics]
ir = WorkflowIR.model_validate(result.artifact.executable)
server = {n.assignment for n in ir.graph.nodes if isinstance(n, HumanTaskNode)} | assignment_slots(ir)
print(json.dumps({"export": {"document": document, "artifact": json.loads(result.artifact.to_bytes())},
  "server": sorted(server)}))
`,
      ],
      {
        cwd: root,
        encoding: "utf8",
        timeout: 180_000,
        env: { ...process.env, PYTHONPATH: resolve(root, "src") },
      },
    );
    const fixture = JSON.parse(output);
    const requirements = requirementsFromExport(fixture.export)!;
    expect(fixture.server).toEqual([
      "approvers",
      "order-desk",
      "support-leads",
    ]);
    expect(requirements.assignments).toEqual(fixture.server);
    expect(requirements.agentAssignments).toEqual([
      { name: "order-desk", reviews: [], answers: ["ask_desk"] },
      { name: "support-leads", reviews: ["cancel_order"], answers: [] },
    ]);
  });
  it("marks the names whose reviews the run's starter can't answer, as the runtime reads them", () => {
    const output = execFileSync(
      python,
      [
        "-c",
        `
import json, sys
sys.path.insert(0, "tests/unit/compiler")
from test_agent_workflows import agent, catalog, workflow
from firefly_weave.compiler.api import compile_source
from firefly_weave.compiler.ir import AgentNode, WorkflowIR

# Require a different reviewer on the step's review, which cancel_order takes.
document = workflow(agent(review={"assignment": "support-leads", "distinctReviewer": True}))
result = compile_source(document, format="object", catalog=catalog())
assert result.artifact is not None, [d.message for d in result.diagnostics]
ir = WorkflowIR.model_validate(result.artifact.executable)
# The runtime keeps the run's starter out of the review when the tool's review says so.
distinct = sorted({tool.review.assignment for node in ir.graph.nodes if isinstance(node, AgentNode)
  for tool in node.tools if tool.review is not None and tool.review.distinct_reviewer})
print(json.dumps({"export": {"document": document, "artifact": json.loads(result.artifact.to_bytes())},
  "distinct": distinct}))
`,
      ],
      {
        cwd: root,
        encoding: "utf8",
        timeout: 180_000,
        env: { ...process.env, PYTHONPATH: resolve(root, "src") },
      },
    );
    const fixture = JSON.parse(output);
    expect(fixture.distinct).toEqual(["support-leads"]);
    expect(
      requirementsFromExport(fixture.export)!
        .agentAssignments.filter((use) => use.distinct)
        .map((use) => use.name),
    ).toEqual(fixture.distinct);
  });
});

describe("preferredConnection", () => {
  const connection = (id: string, name: string, revision: number) => ({
    id,
    name,
    revision,
    connector: "weave-http@2.0.0",
  });
  it("prefers the latest revision of the connection named like the slot", () => {
    expect(
      preferredConnection("todos", [
        connection("a", "jsonplaceholder", 1),
        connection("b", "todos", 1),
        connection("c", "todos", 3),
        connection("d", "todos", 2),
      ]),
    ).toBe("c");
  });
  it("falls back to the only compatible connection", () => {
    expect(
      preferredConnection("api", [connection("a", "jsonplaceholder", 1)]),
    ).toBe("a");
  });
  it("leaves the choice to the person when several could fit", () => {
    expect(
      preferredConnection("api", [
        connection("a", "jsonplaceholder", 1),
        connection("b", "todos", 1),
      ]),
    ).toBe("");
    expect(preferredConnection("api", [])).toBe("");
  });
});
