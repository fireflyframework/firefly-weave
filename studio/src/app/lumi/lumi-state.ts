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
import { parse } from "yaml";
import type { Diagnostic } from "../api";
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
  /** The copy to validate, as JSON. */
  source: string;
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
  let document: unknown;
  try {
    document = format === "json" ? JSON.parse(source) : parse(source);
  } catch {
    return null;
  }
  if (!isAiWorkflow(document)) return null;
  const copy = structuredClone(document);
  const spec = copy.spec as Record<string, unknown>;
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
  // Walked with a list, not by recursion: a proposal's nesting is the model's to choose.
  const pending: { value: unknown; at: string }[] = [
    { value: spec["steps"], at: "/spec/steps" },
  ];
  while (pending.length) {
    const { value, at } = pending.pop()!;
    if (Array.isArray(value)) {
      value.forEach((item, index) =>
        pending.push({ value: item, at: `${at}/${index}` }),
      );
      continue;
    }
    if (!isRecord(value)) continue;
    if (typeof value["id"] === "string" && aiTaskSetup(copy, value as Step)) {
      steps.push(value["id"]);
      value["profile"] = name;
      value["connection"] = name;
      placeholder.push(`${at}/profile`, `${at}/connection`);
    }
    for (const [key, child] of Object.entries(value))
      pending.push({
        value: child,
        at: `${at}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`,
      });
  }
  if (!steps.length) return null;
  spec["llmProfiles"] = {
    ...profiles,
    [name]: {
      provider: "openai-chat",
      model: PLACEHOLDER,
      options: { max_tokens: 1024 },
      outputSchema: {},
    },
  };
  spec["connections"] = {
    ...slots,
    [name]: { connector: AI_CONNECTOR, required: true },
  };
  placeholder.push(`/spec/llmProfiles/${name}`, `/spec/connections/${name}`);
  return {
    source: JSON.stringify(copy),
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
  diagnostics: readonly Diagnostic[],
  placed: ModelPlaceholders,
): { errors: string[]; setup: string[] } {
  const about = (path: string) =>
    placed.placeholder.some((at) => path === at || path.startsWith(`${at}/`));
  const errors = diagnostics
    .filter(
      (item) =>
        item.severity === "error" &&
        !(typeof item["path"] === "string" && about(item["path"])),
    )
    .map((item) => item.message);
  return {
    errors,
    setup: placed.steps.map((stepId) => `${stepId}: ${SETUP}`),
  };
}
