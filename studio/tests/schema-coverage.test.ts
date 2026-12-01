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
import "@angular/compiler";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { python, pythonAvailable } from "./python-path";
import { describe, expect, it } from "vitest";
import { supportedOperators } from "../src/app/property-grid";
/** The first key of each field Studio edits on a new step of each kind. */
const STEP_FIELDS: Record<string, string[]> = {
  action: ["uses", "connection", "with"],
  decisionTable: ["uses", "with"],
  llm: ["uses", "profile", "connection", "prompt", "context"],
  transform: ["value"],
  switch: ["cases", "default"],
  parallel: ["concurrency", "branches"],
  wait: ["durationSeconds"],
  signal: ["name", "timeoutSeconds", "payloadSchema"],
  humanTask: [
    "assignment",
    "title",
    "context",
    "decisions",
    "dueSeconds",
    "expirySeconds",
    "formSchema",
  ],
  fail: ["code", "message"],
  forEach: ["items", "concurrency", "maxItems", "collect", "body"],
};
/** The workflow's own fields Studio edits, by their key under spec and metadata. */
const WORKFLOW_SPEC_FIELDS = [
  "inputSchema",
  "outputSchema",
  "output",
  "timeoutSeconds",
];
const WORKFLOW_METADATA_FIELDS = ["name", "version"];
/** A decision case's and a parallel branch's own fields, apart from their steps. */
const CASE_FIELDS = ["when", "output"];
const BRANCH_FIELDS = ["output"];
import { createStep, freshWorkflow, kinds, type Step } from "../src/app/model";
import {
  onErrorFields,
  onErrorKinds,
} from "../src/app/editor/ndv/settings/on-error";
import { undoFields } from "../src/app/editor/transactions/undo-fields";
import { writeUndo } from "../src/app/editor/transactions/undo";
import {
  pendingStepFields,
  readyKinds,
  type LanguageManifest,
} from "../src/app/editor/language-manifest";
import { allParams } from "../src/app/editor/ndv/form-contract";
import { loadKindRegistrations } from "../src/app/editor/ndv/kinds";
import { workflowSettingsForm } from "../src/app/editor/ndv/kinds/forms/workflow-forms";
import { ndvRegistry, type KindContext } from "../src/app/editor/ndv/registry";
import {
  ARITY,
  FUNCTIONS,
  functionList,
} from "../src/app/editor/formula/grammar";
import { loadLanguageManifest } from "./support/language-manifest";

const root = resolve(import.meta.dirname, "../..");

/** The language manifest's entries; Studio compares only `ready` ones. */
interface Marked {
  studio: "ready" | "pending";
  feature?: string;
}
interface Manifest {
  step_kinds: (Marked & { kind: string })[];
  operators: (Marked & { name: string })[];
  workflow_fields: (Marked & { name: string })[];
}
const ready = <T extends Marked>(entries: T[]) =>
  entries.filter((entry) => entry.studio === "ready");

// CI installs the repository environment. Frontend-only contributors can still
// run UI tests; this cross-language contract check explicitly reports a skip.
const available = pythonAvailable();
const schema = available
  ? JSON.parse(
      execFileSync(
        python,
        [
          "-c",
          `
import json
from typing import get_args
from firefly_weave.contracts import definitions as d
from firefly_weave.contracts.language import language_manifest
models = get_args(get_args(d.Step.__value__)[0])
def fields(model):
    return [f.alias or name for name, f in model.model_fields.items()]
print(json.dumps({
    "steps": {get_args(m.model_fields["kind"].annotation)[0]: fields(m) for m in models},
    "workflow": fields(d.WorkflowSpec), "metadata": fields(d.Metadata),
    "case": fields(d.SwitchCase), "branch": fields(d.Branch),
    "operators": list(get_args(d.OperatorName.__value__)),
    "manifest": language_manifest().model_dump(mode="json"),
}))
`,
        ],
        { cwd: root, encoding: "utf8", timeout: 180_000 },
      ),
    )
  : null;
const manifest = schema?.manifest as Manifest;
/**
 * On error and Result on error: step details' Settings adds them to every
 * kind the language lets choose what its failure does, after its own fields.
 */
const onErrorPaths = (step: Step, ctx: KindContext): string[] =>
  onErrorFields(step, {
    ...ctx,
    features: ["flow.onError"],
    onErrorKinds: onErrorKinds(manifest),
  })
    .filter((spec) => !spec.readOnly)
    .map((spec) => String(spec.path[0]));

/**
 * How it's undone: step details' Settings adds it to every kind the language
 * lets declare it, inside a transaction. Each way shows its own fields.
 */
const undoPaths = (step: Step, ctx: KindContext): string[] =>
  (["reserve", "compensate", "irreversible"] as const).flatMap((way) => {
    const chosen = structuredClone(step) as Record<string, unknown>;
    for (const { path, value } of writeUndo(step, way).patch)
      chosen[String(path[0])] = value;
    return undoFields(chosen as unknown as Step, {
      ...ctx,
      features: ["flow.transaction"],
      manifest: manifest as unknown as LanguageManifest,
      inTransaction: createStep("transform", "move"),
      sideEffect: "non_idempotent",
    }).map((spec) => String(spec.path[0]));
  });

describe.skipIf(!available)(
  "editor coverage of the real Python contracts",
  () => {
    it("lists every Python step kind, operator and workflow field in the language manifest", () => {
      expect(manifest.step_kinds.map((entry) => entry.kind).sort()).toEqual(
        Object.keys(schema.steps).sort(),
      );
      expect(manifest.operators.map((entry) => entry.name).sort()).toEqual(
        [...schema.operators].sort(),
      );
      expect(
        manifest.workflow_fields.map((entry) => entry.name).sort(),
      ).toEqual([...schema.workflow].sort());
    });
    it("covers every ready step kind and its configuration fields", async () => {
      // Kinds the palette doesn't list come with their own descriptor; a kind
      // still marked pending may have one already.
      await loadKindRegistrations();
      const own = ndvRegistry
        .kinds()
        .filter((d) => !(kinds as readonly string[]).includes(d.kind))
        .filter((d) =>
          ready(manifest.step_kinds).some((entry) => entry.kind === d.kind),
        );
      expect(own.map((d) => d.kind).sort()).toEqual([
        "agent",
        "callWorkflow",
        "transaction",
      ]);
      expect([...kinds, ...own.map((d) => d.kind)].sort()).toEqual(
        ready(manifest.step_kinds)
          .map((entry) => entry.kind)
          .sort(),
      );
      // A call shows its input once its workflow is chosen.
      const configured: Record<string, object> = {
        callWorkflow: { uses: "notify-customer@1.0.0" },
      };
      for (const descriptor of own) {
        const step = {
          ...descriptor.create("step"),
          ...configured[descriptor.kind],
        };
        const workflow = freshWorkflow();
        workflow.spec.steps.push(step);
        const ctx: KindContext = {
          workflow,
          features: [],
          actionContract: () => null,
          tableContract: () => null,
          workflowContract: () => null,
        };
        const params = [
          ...allParams(descriptor.form?.(step, ctx), step, ctx),
          ...allParams(descriptor.settings?.(step, ctx), step, ctx),
        ].map(({ spec }) => spec);
        const fields = new Set([
          // A step's own fields; the workflow's (an AI step's model
          // settings) are covered with the workflow's.
          ...params
            .filter(
              (spec) => (spec.scope ?? "step") === "step" && spec.path.length,
            )
            .map((spec) => String(spec.path[0])),
          // The Model field writes the step's settings name, its connection
          // slot and the model's action.
          ...(params.some((spec) => spec.type === "model")
            ? ["uses", "profile", "connection"]
            : []),
          ...onErrorPaths(step, ctx),
          ...undoPaths(step, ctx),
          // The canvas edits a kind's own steps (a transaction's).
          ...(descriptor.containers?.(step) ?? []).map(({ path }) =>
            String(path[0]),
          ),
        ]);
        fields.add("id");
        fields.add("kind");
        const pending = new Set(
          pendingStepFields(
            manifest as unknown as LanguageManifest,
            descriptor.kind,
          ),
        );
        expect([...fields].sort(), descriptor.kind).toEqual(
          (schema.steps[descriptor.kind] as string[])
            .filter((name) => !pending.has(name))
            .sort(),
        );
      }
      for (const kind of kinds) {
        const step = createStep(kind, "step");
        const workflow = freshWorkflow();
        workflow.spec.steps.push(step);
        const ctx: KindContext = {
          workflow,
          features: [],
          actionContract: () => null,
          tableContract: () => null,
          workflowContract: () => null,
        };
        const fields = new Set([
          ...STEP_FIELDS[kind],
          ...onErrorPaths(step, ctx),
          ...undoPaths(step, ctx),
        ]);
        // Identity is displayed separately; branch steps are managed on canvas.
        fields.add("id");
        fields.add("kind");
        // Settings Studio does not edit yet (pending step fields) are left to source mode.
        const pending = new Set(
          pendingStepFields(manifest as unknown as LanguageManifest, kind),
        );
        expect([...fields].sort(), kind).toEqual(
          (schema.steps[kind] as string[])
            .filter((name) => !pending.has(name))
            .sort(),
        );
      }
    });
    it("edits every field of a loop in step details once loops are ready", async () => {
      expect(ready(manifest.step_kinds).map((entry) => entry.kind)).toContain(
        "forEach",
      );
      await loadKindRegistrations();
      const loop = ndvRegistry.kind("forEach")!;
      const step = createStep("forEach", "loop");
      const workflow = freshWorkflow();
      const form = loop.form!(step, {
        workflow,
        features: ["flow.forEach"],
        actionContract: () => null,
        tableContract: () => null,
        workflowContract: () => null,
      });
      // Items and the options by their first key; the body by its container.
      const edited = new Set(
        [
          ...form.fields,
          ...(form.options ?? []),
          ...(loop.containers?.(step) ?? []),
        ].map((part) => part.path[0]),
      );
      edited.add("id");
      edited.add("kind");
      expect([...edited].sort()).toEqual(
        (schema.steps["forEach"] as string[]).sort(),
      );
    });
    it("covers ready workflow configuration and metadata without hiding fields in source mode", () => {
      const spec = WORKFLOW_SPEC_FIELDS;
      // The workflow settings in step details add what the property grid lacks (callable).
      const settings = [
        ...workflowSettingsForm().fields,
        ...(workflowSettingsForm().options ?? []),
      ]
        .filter((f) => f.scope === "workflow" && f.path[0] === "spec")
        .map((f) => String(f.path[1]));
      // Canvas owns steps and the platform event trigger, ConnectionSlotList
      // the slots, and LlmInspector profiles.
      expect(
        [
          ...new Set([
            ...spec,
            ...settings,
            "steps",
            "eventTrigger",
            "connections",
            "llmProfiles",
          ]),
        ].sort(),
      ).toEqual(
        ready(manifest.workflow_fields)
          .map((entry) => entry.name)
          .sort(),
      );
      expect([...WORKFLOW_METADATA_FIELDS].sort()).toEqual(
        schema.metadata.sort(),
      );
    });
    it("covers branch configuration and every ready expression operation", () => {
      expect([...CASE_FIELDS, "steps"].sort()).toEqual(schema.case.sort());
      expect([...BRANCH_FIELDS, "steps"].sort()).toEqual(schema.branch.sort());
      // The condition builder edits the operators every platform has; those
      // behind a language feature are written in formulas (checked below).
      expect([...supportedOperators].sort()).toEqual(
        ready(manifest.operators)
          .filter((entry) => !entry.feature)
          .map((entry) => entry.name)
          .sort(),
      );
    });
  },
);

// Formulas read and write every operator the language marks ready, with its
// arity, and offer an operator behind a feature only on a target that has it.
const published = JSON.parse(
  readFileSync(
    resolve(import.meta.dirname, "fixtures/language/manifest.json"),
    "utf8",
  ),
) as {
  manifest: {
    operators: (Marked & {
      name: string;
      arity: { min: number; max?: number };
    })[];
  };
};
describe("formulas against the language manifest", () => {
  it("read and write exactly the ready operators, with their arity, each behind its feature", () => {
    const operators = ready(published.manifest.operators);
    expect(operators.map((entry) => entry.name).sort()).toEqual(
      [...FUNCTIONS].sort(),
    );
    for (const { name, arity, feature } of operators) {
      expect(ARITY[name], name).toEqual([arity.min, arity.max ?? Infinity]);
      if (!feature) continue;
      expect(functionList([feature]), name).toContain(name);
      expect(functionList([]), name).not.toContain(name);
    }
  });
});

// Step details need a descriptor for every kind the language marks ready;
// kinds still marked pending may lack one.
const registryManifest = loadLanguageManifest();
describe.skipIf(!registryManifest)(
  "step details registry against the language manifest",
  () => {
    it("has a descriptor for every kind marked ready", async () => {
      await loadKindRegistrations();
      const registered = new Set(ndvRegistry.kinds().map((d) => d.kind));
      expect(
        readyKinds(registryManifest!).filter((kind) => !registered.has(kind)),
      ).toEqual([]);
    });
    it("registers only kinds the manifest lists, with their features", async () => {
      await loadKindRegistrations();
      const listed = new Map(
        registryManifest!.step_kinds.map((entry) => [entry.kind, entry]),
      );
      for (const descriptor of ndvRegistry.kinds()) {
        expect(listed.has(descriptor.kind), descriptor.kind).toBe(true);
        expect(descriptor.feature ?? null, descriptor.kind).toBe(
          listed.get(descriptor.kind)?.feature ?? null,
        );
      }
    });
  },
);
