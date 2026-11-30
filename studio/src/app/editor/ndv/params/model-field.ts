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
// An AI step's Model field, the same for an AI task and an agent: one row with
// the chosen model, the connection and provider its data goes to, and "Calls
// tools"; its list holds the approved models of every AI connection the
// person may use, grouped by connection, with what each model can do. Set up
// AI, beside the field's label, adds a connection that doesn't exist yet.
// Choosing one writes the step's AI settings, its connection slot and its
// action as one undo step, and keeps the chosen connection as the slot's
// binding on this computer for Execute in an environment (never in the test
// data).
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  input,
} from "@angular/core";
import { describeError } from "../../../errors";
import { Select, type SelectOption } from "../../../forms/ui/select";
import { Icon } from "../../../icon";
import {
  AiSetupApi,
  type BindableConnection,
} from "../../../integrations/ai-setup-api";
import type { StudioApi } from "../../../api";
import { AGENT_RULES } from "../../agents/agent-model";
import { connectionsPort } from "../../connections/connections-port";
import {
  AI_CONNECTOR,
  bindChosen,
  chooseModel,
  currentModelValue,
  modelOptions,
  modelSummary,
  parseModelValue,
  profileNameOf,
  profileOf,
  providerName,
  rememberConnections,
  sharingNote,
  type BoundTo,
  type ConnectionModels,
} from "../kinds/ai-task-model";
import type { ParamSpec } from "../registry";
import type { StepDetailsHost } from "../step-details-host";
import type { FormSession } from "./form-session";
import { FormWriteError } from "./value-io";

/** The current settings when no listed model matches them. */
const UNLISTED = "\u0000unlisted";
const OFFLINE = "Connect to a platform to choose a model.";
const NONE = "No AI connection yet. Set up AI to add one.";

/** The AI connections and their models, loaded once per account and AI setup change. */
async function loadModels(api: StudioApi): Promise<ConnectionModels[]> {
  const setup = new AiSetupApi(api);
  // The approved endpoints only name the provider ("Ollama"): without them the
  // field still lists every model and says where its data goes.
  const [bindable, endpoints] = await Promise.all([
    setup.bindable(),
    setup.endpoints().then(
      (approved) => approved.endpoints ?? [],
      () => [],
    ),
  ]);
  const connections = bindable.filter(
    (connection: BindableConnection) =>
      connection.enabled && connection.connector === AI_CONNECTOR,
  );
  // Execute in an environment asks about cost for connections that aren't local.
  rememberConnections(connections);
  return Promise.all(
    connections.map(async (connection) => {
      const named = providerName(connection, endpoints);
      try {
        return {
          connection,
          models: (await setup.models(connection.revision_id)).models,
          providerName: named,
        };
      } catch (error) {
        return {
          connection,
          models: null,
          error: describeError(error).message,
          providerName: named,
        };
      }
    }),
  );
}
/** Set up AI can add a connection: Studio is connected and the app offers the sheet. */
export function canSetUpAi(host: StepDetailsHost): boolean {
  return !!host.profile && !!host.openAiConnectionDialog;
}
/** Opens the AI connection sheet over step details. */
export function setUpAi(host: StepDetailsHost): void {
  if (canSetUpAi(host)) host.openAiConnectionDialog?.({});
}
/**
 * The connection revision last chosen for each set of AI settings, per account:
 * when two connections serve one model, the field keeps showing the one chosen
 * (the field is created again after every change).
 */
const chosenFor = new WeakMap<StudioApi, Map<string, string>>();
const cache = new WeakMap<
  StudioApi,
  { generation: number; groups: Promise<ConnectionModels[]> }
>();

@Component({
  selector: "weave-model-field",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [Icon, Select],
  template: `<div class="param-model">
    @let chosen = summary();
    <weave-select
      class="param-model-select"
      icon="chevronDown"
      leadIcon="model"
      [label]="spec().label"
      [hideLabel]="true"
      [controlId]="controlId()"
      [options]="options()"
      [value]="value()"
      [detail]="chosen?.detail ?? null"
      [tag]="chosen?.tag ?? null"
      [disabled]="!!readOnly() || !session().host.profile"
      [invalid]="invalid()"
      [describedBy]="described()"
      placeholder="Choose a model"
      (choose)="choose($event)"
    />
    @for (text of notices(); track text; let index = $index) {
      <p class="param-model-notice" [id]="controlId() + '-notice-' + index">
        <weave-icon name="info" [size]="16" /><span>{{ text }}</span>
      </p>
    }
  </div>`,
})
export class ModelField {
  session = input.required<FormSession>();
  spec = input.required<ParamSpec>();
  controlId = input.required<string>();
  describedBy = input("");
  readOnly = input<string | null>(null);
  /** The field's own error: the picker says it (aria-invalid). */
  invalid = input(false);
  private readonly lifetime = inject(DestroyRef);
  private groups: ConnectionModels[] | null = null;
  private failure = "";
  private loading: Promise<ConnectionModels[]> | null = null;

  private load(): ConnectionModels[] | null {
    const host = this.session().host;
    if (!host.profile) return null;
    const generation = host.aiSetupGeneration ?? 0;
    let entry = cache.get(host.api);
    if (!entry || entry.generation !== generation) {
      entry = { generation, groups: loadModels(host.api) };
      cache.set(host.api, entry);
    }
    if (entry.groups !== this.loading) {
      const loading = entry.groups;
      this.loading = loading;
      this.groups = null;
      this.failure = "";
      loading.then(
        (groups) => {
          if (this.lifetime.destroyed || this.loading !== loading) return;
          this.groups = groups;
          host.refreshView();
        },
        (error) => {
          if (this.lifetime.destroyed || this.loading !== loading) return;
          cache.delete(host.api);
          this.failure = describeError(error).message;
          host.refreshView();
        },
      );
    }
    return this.groups;
  }
  private boundTo(): BoundTo {
    const session = this.session();
    const ctx = session.controller.ndvContext(session.target);
    return (slot) => ctx.connections.devBinding(slot)?.connectionId ?? null;
  }
  private current(): { label: string; provider: string } | null {
    const { workflow, step } = this.session().subject();
    const profile = step ? profileOf(workflow, step) : null;
    return profile && typeof profile["model"] === "string"
      ? { label: profile["model"], provider: String(profile["provider"]) }
      : null;
  }
  /** An agent lists the models that can call tools; an AI task every approved one. */
  private agent(): boolean {
    return (this.session().subject().step?.kind as string) === "agent";
  }
  options(): SelectOption[] {
    const groups = this.load() ?? [];
    const options = modelOptions(
      groups,
      this.agent()
        ? {
            kind: "agent",
            environment: connectionsPort(this.session().host)?.environment.name,
          }
        : { kind: "llm" },
    );
    const current = this.current();
    if (current && !this.listedValue())
      options.unshift({
        value: UNLISTED,
        label: current.label,
        description: `${current.provider}. No AI connection you can use serves it here.`,
      });
    return options;
  }
  private listedValue(): string {
    const { workflow, step } = this.session().subject();
    return step
      ? currentModelValue(
          workflow,
          step,
          this.groups ?? [],
          this.boundTo(),
          chosenFor.get(this.session().host.api)?.get(profileNameOf(step)),
        )
      : "";
  }
  value(): string {
    return this.listedValue() || (this.current() ? UNLISTED : "");
  }
  /** Where the chosen model's data goes, and whether it calls tools. */
  summary(): { detail: string; tag: string | null } | null {
    const value = this.value();
    return value === UNLISTED ? null : modelSummary(this.groups ?? [], value);
  }
  /** Why the list has nothing to choose: offline, no AI connection, or the list failed; else null. */
  emptyReason(): string | null {
    if (!this.session().host.profile) return OFFLINE;
    if (this.failure) return this.failure;
    if (this.groups && !this.groups.length) return NONE;
    return null;
  }
  /**
   * The sentences under the field: why it is off or empty, then whether the
   * settings are shared, and what Weave can't tell about the chosen model.
   */
  notices(): string[] {
    const empty = this.emptyReason();
    if (empty) return [empty];
    const { workflow, step } = this.session().subject();
    const chosen = this.options().find(
      (option) => option.value === this.value(),
    );
    return [step ? sharingNote(workflow, step) : "", chosen?.note ?? ""].filter(
      Boolean,
    );
  }
  /**
   * What describes the field: its notes, which take the hint's place under
   * it, then the field's own line and help.
   */
  described(): string {
    return [
      ...this.notices().map(
        (_, index) => `${this.controlId()}-notice-${index}`,
      ),
      this.describedBy(),
    ]
      .filter(Boolean)
      .join(" ");
  }
  /** Keeps the chosen connection as the slot's binding in this environment; says so when it can't. */
  private async bind(
    session: FormSession,
    slot: string,
    connection: BindableConnection,
  ): Promise<void> {
    const port = connectionsPort(session.host);
    if (!port) return;
    const workflow = session.host.model.definition.metadata.name;
    // A refused or failed write is said; it never escapes as an unhandled rejection.
    const unkept = await bindChosen(port, workflow, slot, connection);
    if (!port.live || !session.isCurrent()) return;
    port.bound(session.host, slot);
    if (unkept) session.host.notify(unkept, undefined, "danger");
  }
  choose(value: string): void {
    const session = this.session();
    if (this.readOnly() || !session.isCurrent()) return;
    const parsed = parseModelValue(value);
    const group = this.groups?.find(
      ({ connection }) => connection.revision_id === parsed?.revisionId,
    );
    const { workflow, step } = session.subject();
    if (!parsed || !group || !step) return;
    try {
      const changes = chooseModel(
        workflow,
        step,
        {
          connectionId: group.connection.connection_id,
          revisionId: group.connection.revision_id,
          connection: group.connection.name,
          provider: group.connection.provider ?? "",
          model: parsed.model,
        },
        this.boundTo(),
        this.agent() ? AGENT_RULES : undefined,
      );
      const name = changes.find((change) => change.path[1] === "llmProfiles")
        ?.path[2];
      if (typeof name === "string") {
        const chosen = chosenFor.get(session.host.api) ?? new Map();
        chosen.set(name, group.connection.revision_id);
        chosenFor.set(session.host.api, chosen);
      }
      if (!session.commit(changes, this.spec().id)) return;
      const slot = changes.find(
        (change) => change.scope === "step" && change.path[0] === "connection",
      )?.value;
      if (typeof slot === "string")
        void this.bind(session, slot, group.connection);
    } catch (error) {
      if (error instanceof FormWriteError) session.host.notify(error.message);
      else throw error;
    }
  }
}
