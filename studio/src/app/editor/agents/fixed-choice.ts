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
// Who sets each of a tool's fixed fields: The model decides, or Fixed. The
// workflow holds a fixed value only once one is set, so an empty field is
// the model's, as the compiler, the simulator and the platform read it.
// Fixed chosen on an empty field writes nothing: it shows the value's box
// and is remembered here, for the open form, until a value is set or The
// model decides is chosen again. The model decides clears the value.
import { signal } from "@angular/core";
import { canonicalJson } from "../../forms/core/json";
import type { FormSession } from "../ndv/params/form-session";
import { ABSENT } from "../ndv/params/value-io";
import type { ParamSpec } from "../ndv/registry";
import { toolsOf } from "./agent-slots";

export type FixedChoice = "model" | "fixed";

export const FIXED_CHOICES: readonly { value: FixedChoice; label: string }[] = [
  { value: "model", label: "The model decides" },
  { value: "fixed", label: "Fixed" },
];

export class FixedChoices {
  /** Fields set to Fixed that hold no value yet. */
  private readonly chosen = signal<ReadonlySet<string>>(new Set());

  constructor(readonly session: FormSession) {}

  /**
   * A field by its tool's name and its place in the tool's fixed object
   * (`["tools", 0, "fixed", "record_id"]`), so the choice stays with its
   * tool when an earlier one is removed or the tools move.
   */
  private key(spec: ParamSpec): string {
    const [, index, , ...field] = spec.path;
    const step = this.session.controller.step(this.session.target);
    const tool = step ? toolsOf(step)[Number(index)] : undefined;
    return canonicalJson([tool?.["name"] ?? null, field]);
  }
  /** The choice a field shows: Fixed while it holds a value or Fixed was chosen. */
  choice(spec: ParamSpec): FixedChoice {
    const chosen = this.chosen().has(this.key(spec));
    return chosen || this.session.read(spec).mode !== "absent"
      ? "fixed"
      : "model";
  }
  /**
   * Fixed shows the field's value and writes nothing; The model decides
   * clears a value as one undo step, or forgets what an empty box held.
   * False when the form can't change (a run, a locked draft).
   */
  choose(spec: ParamSpec, choice: FixedChoice): boolean {
    const session = this.session;
    if (
      !session.isCurrent() ||
      session.controller.readOnlyReason(session.target)
    )
      return false;
    const key = this.key(spec);
    const chosen = new Set(this.chosen());
    if (choice === "fixed") {
      chosen.add(key);
      this.chosen.set(chosen);
      return true;
    }
    chosen.delete(key);
    this.chosen.set(chosen);
    if (session.read(spec).mode !== "absent") {
      // Its own undo step, never merged with typing in the box just before.
      session.release(spec);
      return session.write(spec, ABSENT, `${spec.id}:model-decides`);
    }
    // Nothing saved: an entry that didn't apply, and a mapping being
    // typed, go with the box.
    session.release(spec);
    void session.setMode(spec, "fixed");
    session.host.refreshView();
    return true;
  }
}
