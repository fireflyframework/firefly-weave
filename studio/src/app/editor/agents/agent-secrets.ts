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
// Whether an AI agent's text would read a value marked secret: the
// compiler refuses one that could reach the model (AI_SECRET_INPUT), and
// the field says so before it does. Offline, from the workflow's input and
// the output schemas Studio knows.
import { secretAt, stepOutputSchema } from "../../forms/core/scope";
import type { Workflow } from "../../model";
import { isRecord } from "../ndv/kinds/ai-task-setup";
import type { KindContext } from "../ndv/registry";
import { refsOf } from "./agent-memory";

const segmentsOf = (pointer: string): string[] =>
  pointer
    .split("/")
    .slice(1)
    .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));

const outputSchemaOf = (document: unknown): unknown =>
  isRecord(document) && isRecord(document["spec"])
    ? document["spec"]["outputSchema"]
    : undefined;

/** True when the expression reads a value its schema marks secret. */
export function readsSecret(
  workflow: Workflow,
  expression: unknown,
  ctx: Pick<KindContext, "actionContract">,
): boolean {
  for (const ref of refsOf(expression)) {
    const segments = segmentsOf(ref);
    if (segments[0] === "input") {
      const input = workflow.spec.inputSchema;
      if (isRecord(input) && secretAt(input, input, segments.slice(1)))
        return true;
    } else if (segments[0] === "steps" && segments[2] === "output") {
      const schema = stepOutputSchema(workflow, segments[1], {
        actionOutput: (uses) => outputSchemaOf(ctx.actionContract(uses)),
      });
      if (isRecord(schema) && secretAt(schema, schema, segments.slice(3)))
        return true;
    }
  }
  return false;
}
