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
// What an AI agent's tool list says: its count, each tool's row (what it is,
// what it does to data, its first problem and its size note), the agent's
// reviewers and the size of all the tools' fields. Data only: the Tools
// section draws it.
import type { Step } from "../../model";
import { isRecord } from "../ndv/kinds/ai-task-setup";
import type { Json, KindContext } from "../ndv/registry";
import { MAX_TOOLS } from "./agent-model";
import { toolsOf } from "./agent-slots";
import {
  sizeNotes,
  toolProblem,
  toolReader,
  toolRow,
  toolsSize,
  type ToolRead,
  type ToolTargetKind,
} from "./agent-tools";

export interface ToolListRow {
  index: number;
  name: string;
  kind: ToolTargetKind | null;
  /** "Action · records.get 1.0.0", "Workflow · notify-team 1.2.0", "Ask a person". */
  what: string;
  /** "Reads data", "Reviewed by leads", "Asks leads", or "" when nobody is chosen yet. */
  effect: string;
  /** The first problem, else the tool's size note; null when it has neither. */
  problem: string | null;
}
export interface ToolList {
  /** "4 of 32". */
  count: string;
  rows: ToolListRow[];
  /** The agent's reviewers, for the header's Reviews link; null when it has none. */
  reviewers: string | null;
  /** Under the list: how much of the 64 KiB the tools' fields use, from three quarters of it. */
  size: string | null;
  /** Add a tool is refused at the most an agent can have. */
  full: boolean;
}
export const NO_TOOLS =
  "No tools. The agent answers from its instructions and prompt.";

const specOf = (document: Json | null) =>
  isRecord(document) && isRecord(document["spec"]) ? document["spec"] : null;

export function toolList(step: Step, ctx: KindContext): ToolList {
  const tools = toolsOf(step);
  const read = (uses: string) => ctx.actionContract(uses);
  const reader = toolReader(ctx);
  const notes = sizeNotes(
    toolsSize(tools, (tool) =>
      typeof tool["action"] === "string"
        ? ((specOf(read(tool["action"]))?.["inputSchema"] as Json) ?? null)
        : null,
    ),
  );
  const review = step["review"];
  return {
    count: `${tools.length} of ${MAX_TOOLS}`,
    rows: tools.map((tool, index) => ({
      index,
      name: typeof tool["name"] === "string" ? tool["name"] : "",
      ...toolRow(step, index, reader),
      problem: toolProblem(step, index, reader) ?? notes.tools[index],
    })),
    reviewers:
      isRecord(review) && typeof review["assignment"] === "string"
        ? review["assignment"]
        : null,
    size: notes.total,
    full: tools.length >= MAX_TOOLS,
  };
}

/** What a tool's details say in the place of its target's fields while Studio reads it, or after it couldn't. */
export interface ReadView {
  view: "reading" | "failed";
  /** "Reading the action…", beside Try again while it reads again. */
  reading: string;
  lines: string[];
  /** Try again's description; null when reading again can't help. */
  again: string | null;
  retrying: boolean;
  /** Changes when a read fails again, so the failure is read once more. */
  attempt: number;
}
export function readView(
  target: "action" | "workflow",
  uses: string,
  read: ToolRead,
  attempt = 0,
): ReadView | null {
  const reading =
    target === "action" ? "Reading the action…" : "Reading the workflow…";
  if (read.state === "reading")
    return {
      view: "reading",
      reading,
      lines: [],
      again: null,
      retrying: false,
      attempt,
    };
  const what = target === "action" ? "action" : "workflow";
  const at = uses.lastIndexOf("@");
  const named = at < 0 ? uses : `${uses.slice(0, at)} ${uses.slice(at + 1)}`;
  if (read.state === "missing" || read.state === "unfound")
    return {
      view: "failed",
      reading,
      lines:
        read.state === "missing"
          ? [
              `${uses} isn't in this project.`,
              "Remove the tool and add it again from Add a tool.",
            ]
          : [
              `Studio couldn't find ${uses} in this project.`,
              "Validate checks it against the whole project.",
            ],
      again: null,
      retrying: false,
      attempt,
    };
  if (read.state !== "failed") return null;
  const lines =
    read.cause === "forbidden"
      ? [`Your account can't read this ${what}.`]
      : read.cause === "offline"
        ? [`Connect to a platform to read this ${what}.`]
        : [
            `Couldn't read this ${what}.`,
            read.cause === "no-definition"
              ? "The platform's answer had no definition."
              : "The platform didn't answer.",
          ];
  const again = read.cause === "unavailable" || read.cause === "no-definition";
  return {
    view: "failed",
    reading,
    lines,
    again: again ? `Read ${named} again` : null,
    retrying: !!read.retrying,
    attempt,
  };
}
