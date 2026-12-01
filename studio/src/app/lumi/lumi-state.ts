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
import { parseDocument, type Document } from "yaml";
import type { Validation } from "../api";
import { AI_CONNECTOR } from "../editor/ndv/kinds/ai-task-model";
import {
  SETUP,
  aiTaskSetup,
  isAiWorkflow,
  isRecord,
} from "../editor/ndv/kinds/ai-task-setup";
import type { Step } from "../model";

export interface DraftRevision {
  opened: number;
  revision: number;
  source: string;
  buffer: string;
}
export interface LumiOperationAttachment {
  kind:
    | "deployment-target"
    | "deployment"
    | "deployment-observation"
    | "deployment-plan"
    | "deployment-job";
  id: string;
  label: string;
}
export interface LumiProposal {
  title: string;
  kind: "workflow" | "decisionTable" | "action" | "connector";
  format: "yaml" | "json";
  source: string;
  /** Errors the platform found when it checked the proposal; 0 when it is valid. */
  diagnostics?: number;
}
/** The longest message Weave AI accepts. */
const MESSAGE_LIMIT = 20000;
/** "2 problems", or "" for a proposal the platform found valid. */
export function problemLabel(proposal: LumiProposal): string {
  const count = proposal.diagnostics ?? 0;
  return count ? `${count} problem${count === 1 ? "" : "s"}` : "";
}
/** A request that asks Weave AI to fix a proposal: the problems in the message, the proposal as the draft. */
export function fixRequest(
  proposal: LumiProposal,
  problems: readonly string[],
): { message: string; draft: { format: "yaml" | "json"; source: string } } {
  const count = problems.length;
  let message = `Fix the proposal "${proposal.title}". The platform found ${count} problem${count === 1 ? "" : "s"}:\n${problems
    .map((problem) => `- ${problem}`)
    .join("\n")}`;
  if (message.length > MESSAGE_LIMIT)
    message = message.slice(0, MESSAGE_LIMIT - 1) + "…";
  return {
    message,
    draft: { format: proposal.format, source: proposal.source },
  };
}
export interface ProposalReview extends LumiProposal {
  base: DraftRevision;
  validated: string | null;
  problems: string[];
  /** The AI steps that only need a model, which the editor asks for once applied. */
  setup?: string[];
  /** Weave AI's answer that came with it: what it kept of the draft's safeguards, among the rest. */
  answer?: string;
}
export interface LumiTurn {
  role: "user" | "assistant";
  content: string;
  proposals?: ProposalReview[];
  followUps?: string[];
}
export class LumiConversation {
  key = "";
  generation = 0;
  turns: LumiTurn[] = [];
  sync(key: string) {
    if (key === this.key) return false;
    this.key = key;
    this.clear();
    return true;
  }
  clear() {
    this.generation++;
    this.turns = [];
  }
  history() {
    return this.turns
      .slice(-16)
      .map(({ role, content }) => ({ role, content }));
  }
}
export const unchangedDraft = (base: DraftRevision, current: DraftRevision) =>
  base.opened === current.opened &&
  base.revision === current.revision &&
  base.source === current.source &&
  base.buffer === current.buffer;

/** A proposal made checkable for every AI step without a model: see `withModelPlaceholders`. */
export interface ModelPlaceholders {
  /** The copy to validate, in the proposal's own format. */
  source: string;
  format: "yaml" | "json";
  /** The AI steps that had no model, by ID. */
  steps: string[];
  /** Where an error is about the placeholder, which the editor asks a model for. */
  placeholder: string[];
}
const PLACEHOLDER = "model-to-choose";

/**
 * A copy of the proposal where each AI step without a model has a
 * placeholder model and connection, so its validation reports what the
 * step would still get wrong once a model is chosen, and nothing about the
 * missing model; null when no AI step lacks a model, or the proposal
 * doesn't parse.
 */
export function withModelPlaceholders(
  source: string,
  format: "yaml" | "json",
): ModelPlaceholders | null {
  // Read as the editor's setSource reads a source: a duplicate key, an
  // alias or a tag it doesn't know leaves no copy, and the original's check
  // refuses it. A YAML proposal's copy stays YAML, edited in place.
  let document: unknown;
  let yamlDocument: Document | null = null;
  try {
    const parsed = parseDocument(source, { uniqueKeys: true });
    if (parsed.errors.length || parsed.warnings.length) return null;
    if (format === "json") document = JSON.parse(source);
    else {
      yamlDocument = parsed;
      document = parsed.toJS({ maxAliasCount: 0 });
    }
  } catch {
    return null;
  }
  if (!isAiWorkflow(document)) return null;
  const spec = document.spec as Record<string, unknown>;
  // A section that is there but isn't a mapping is the proposal's own error:
  // the copy would replace it, so the original is checked as it is.
  for (const section of ["llmProfiles", "connections"])
    if (section in spec && !isRecord(spec[section])) return null;
  const profiles = isRecord(spec["llmProfiles"]) ? spec["llmProfiles"] : {};
  const slots = isRecord(spec["connections"]) ? spec["connections"] : {};
  let name = PLACEHOLDER;
  for (let n = 2; name in profiles || name in slots; n++)
    name = `${PLACEHOLDER}-${n}`;
  const steps: string[] = [];
  const placeholder: string[] = [];
  /** Where each step without a model is, as keys from the document's root. */
  const places: (string | number)[][] = [];
  // Walked with a list, not by recursion: a proposal's nesting is the model's to choose.
  const pending: { value: unknown; path: (string | number)[] }[] = [
    { value: spec["steps"], path: ["spec", "steps"] },
  ];
  while (pending.length) {
    const { value, path } = pending.pop()!;
    if (Array.isArray(value)) {
      value.forEach((item, index) =>
        pending.push({ value: item, path: [...path, index] }),
      );
      continue;
    }
    if (!isRecord(value)) continue;
    if (
      typeof value["id"] === "string" &&
      aiTaskSetup(document, value as Step)
    ) {
      steps.push(value["id"]);
      places.push(path);
      const at = `/${path
        .map((key) => String(key).replace(/~/g, "~0").replace(/\//g, "~1"))
        .join("/")}`;
      placeholder.push(`${at}/profile`, `${at}/connection`);
    }
    for (const [key, child] of Object.entries(value))
      pending.push({ value: child, path: [...path, key] });
  }
  if (!steps.length) return null;
  const profile = {
    provider: "openai-chat",
    model: PLACEHOLDER,
    options: { max_tokens: 1024 },
    outputSchema: {},
  };
  const slot = { connector: AI_CONNECTOR, required: true };
  placeholder.push(`/spec/llmProfiles/${name}`, `/spec/connections/${name}`);
  let copied: string;
  if (yamlDocument) {
    for (const path of places) {
      yamlDocument.setIn([...path, "profile"], name);
      yamlDocument.setIn([...path, "connection"], name);
    }
    yamlDocument.setIn(["spec", "llmProfiles", name], profile);
    yamlDocument.setIn(["spec", "connections", name], slot);
    copied = yamlDocument.toString();
  } else {
    for (const path of places) {
      let step: unknown = document;
      for (const key of path) step = (step as Record<string, unknown>)[key];
      (step as Record<string, unknown>)["profile"] = name;
      (step as Record<string, unknown>)["connection"] = name;
    }
    spec["llmProfiles"] = { ...profiles, [name]: profile };
    spec["connections"] = { ...slots, [name]: slot };
    copied = JSON.stringify(document);
  }
  return {
    source: copied,
    format,
    steps: [...new Set(steps)],
    placeholder,
  };
}

/**
 * The validation of a proposal's placeholder copy as its review shows it:
 * the errors that block Apply, and the AI steps that only need a model
 * ("assistant: Choose a model"), which the editor asks for once applied.
 * Only errors about the placeholder model and connection are left out.
 */
export function proposalProblems(
  result: Pick<Validation, "validationOk" | "errorCount" | "diagnostics">,
  placed: ModelPlaceholders,
): { errors: string[]; setup: string[]; applicable: boolean } {
  const about = (path: string) =>
    placed.placeholder.some((at) => path === at || path.startsWith(`${at}/`));
  const listed = result.diagnostics.filter((item) => item.severity === "error");
  const errors = listed
    .filter(
      (item) => !(typeof item["path"] === "string" && about(item["path"])),
    )
    .map((item) => item.message);
  const dropped = listed.length - errors.length;
  return {
    errors,
    setup: placed.steps.map((stepId) => `${stepId}: ${SETUP}`),
    // Apply only when the check listed every error it counted and each one
    // was about the placeholder; a check that failed without one proves nothing.
    applicable:
      !errors.length &&
      result.errorCount === dropped &&
      (result.validationOk || dropped > 0),
  };
}

/**
 * What a proposal's review says once it passed: when steps still wait for
 * their model, when to choose them (the list below names the steps).
 */
export function passedWords(waiting: number): string {
  const passed = "The proposal passed local validation.";
  if (!waiting) return passed;
  return `${passed} Choose its ${waiting === 1 ? "model" : `${waiting} models`} after you apply it.`;
}
