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
import {
  Component,
  EventEmitter,
  Input,
  Output,
  OnChanges,
  forwardRef,
  ViewChildren,
  QueryList,
  ElementRef,
  AfterViewChecked,
} from "@angular/core";
import { typeLabels } from "./forms/core/type-labels";
import { schemaTypes, typeLabel, type Schema } from "./forms/core/scope";
import { resolveSchema } from "./forms/core/resolve";
import { FieldsDraft, type FieldRow } from "./forms/core/fields";
import { decode, encode, set } from "./forms/core/binding";
import { Select } from "./forms/ui/select";
import { RowMenu, type RowMenuItem } from "./row-menu";
import { conditionOperators } from "./designer/conditions";
import { ReferenceCombobox } from "./forms/ui/reference-combobox";
import type { ReferenceOption } from "./forms/ui/reference-combobox";
export const supportedOperators = [
  "eq",
  "ne",
  "lt",
  "lte",
  "gt",
  "gte",
  "and",
  "or",
  "not",
  "exists",
  "coalesce",
  "contains",
  "notContains",
  "in",
  "notIn",
  "startsWith",
  "endsWith",
];
/** Operators in words; the stored name stays the language's own. */
export const operatorLabels: Record<string, string> = Object.fromEntries([
  ...conditionOperators.map(({ value, label }) => [value, label]),
  ["and", "all of"],
  ["or", "any of"],
  ["not", "not"],
  ["coalesce", "first available of"],
]);
export const operatorGroups = [
  {
    label: "Compare",
    names: [
      "eq",
      "ne",
      "lt",
      "lte",
      "gt",
      "gte",
      "contains",
      "notContains",
      "in",
      "notIn",
      "startsWith",
      "endsWith",
    ],
    description: "Compare two values.",
  },
  {
    label: "Combine",
    names: ["and", "or", "coalesce"],
    description: "Combine rules, or use the first value that is present.",
  },
  {
    label: "Check",
    names: ["not", "exists"],
    description: "Check whether data is present, or reverse a rule.",
  },
];
/**
 * Where an expression's value comes from, in the words the action input
 * form uses too: Value, Data, Formula, Fields, List.
 */
export const expressionModes = [
  {
    value: "literal",
    label: "Value",
    hint: "Type a fixed value. It stays the same on every run.",
    example: 'For example: "Ready for review", 3, or Yes.',
  },
  {
    value: "ref",
    label: "Data",
    hint: "Read this run's workflow input or an earlier step's result.",
    example: "For example: the customer ID from Workflow input.",
  },
  {
    value: "op",
    label: "Formula",
    hint: "Apply a supported rule or choose a fallback value.",
    example:
      "For example: check an amount, or use the first available value. Formulas do not run JavaScript or Python.",
  },
  {
    value: "object",
    label: "Fields",
    hint: "Build a record with named properties. Each field has its own value or data source.",
    example:
      "For example: customerId from the request and channel set to email.",
  },
  {
    value: "array",
    label: "List",
    hint: "Build an ordered collection. Each item has its own value or data source.",
    example: "For example: a list of recipients, with one item per recipient.",
  },
];
/** A formula whose operation isn't chosen yet ("Choose a formula…"). */
export const unchosenFormula = { op: { name: "", args: [] } };
type RecordValue = Record<string, unknown>;
const object = (v: unknown): v is RecordValue =>
  !!v && typeof v === "object" && !Array.isArray(v);
const pointer = /^(?:\/(?:[^~/]|~[01])*)*$/;
function expressionValid(v: unknown): boolean {
  if (!object(v) || Object.keys(v).length !== 1) return false;
  if ("literal" in v) return true;
  if ("ref" in v)
    return typeof v["ref"] === "string" && !!v["ref"] && pointer.test(v["ref"]);
  if ("object" in v)
    return (
      object(v["object"]) && Object.values(v["object"]).every(expressionValid)
    );
  if ("array" in v)
    return Array.isArray(v["array"]) && v["array"].every(expressionValid);
  if (!("op" in v) || !object(v["op"])) return false;
  const op = v["op"];
  if (
    !supportedOperators.includes(String(op["name"])) ||
    !Array.isArray(op["args"]) ||
    !op["args"].every(expressionValid)
  )
    return false;
  if (
    op["name"] === "exists" &&
    !op["args"].every((arg) => object(arg) && "ref" in arg)
  )
    return false;
  const count = op["args"].length;
  return ["not", "exists"].includes(String(op["name"]))
    ? count === 1
    : ["and", "or", "coalesce"].includes(String(op["name"]))
      ? count >= 1
      : count === 2;
}
@Component({
  selector: "weave-property-value",
  standalone: true,
  imports: [Select, forwardRef(() => PropertyValue)],
  template: `<div class="value-editor">
    @if (depth > 6) {
      <details>
        <summary>Advanced value (preserved)</summary>
        <textarea
          [disabled]="readOnly"
          [value]="advanced"
          (input)="parseAdvanced($event)"
          aria-label="Advanced JSON value"
        ></textarea>
      </details>
    } @else {
      @if (!simple || !types.includes(type)) {
        <weave-select
          label="Value type"
          [hideLabel]="true"
          [options]="typeOptions"
          [value]="type"
          [disabled]="readOnly"
          (choose)="changeType($event)"
        />
      }
      @switch (type) {
        @case ("object") {
          <div class="nested-properties">
            @for (entry of entries; track entry.key + ":" + generation) {
              <div class="nested-row">
                <span>{{ entry.key }}</span
                ><weave-property-value
                  [value]="entry.value"
                  [depth]="depth + 1"
                  [readOnly]="readOnly"
                  (valueChange)="child(entry.key, $event)"
                  (validityChange)="childValidity(entry.key, $event)"
                /><button
                  type="button"
                  [disabled]="readOnly"
                  (click)="remove(entry.key)"
                  [attr.aria-label]="'Remove ' + entry.key"
                >
                  ×
                </button>
              </div>
            }
            <div class="add-property">
              <input
                #key
                placeholder="Property name"
                [disabled]="readOnly"
                aria-label="New property name"
              /><button
                type="button"
                [disabled]="readOnly"
                (click)="add(key.value); key.value = ''"
              >
                Add property
              </button>
            </div>
          </div>
        }
        @case ("array") {
          @for (entry of entries; track entry.key + ":" + generation) {
            <div class="nested-row">
              <span>{{ entry.key }}</span
              ><weave-property-value
                [value]="entry.value"
                [depth]="depth + 1"
                [readOnly]="readOnly"
                (valueChange)="child(entry.key, $event)"
                (validityChange)="childValidity(entry.key, $event)"
              /><button
                type="button"
                [disabled]="readOnly"
                (click)="remove(entry.key)"
                aria-label="Remove item"
              >
                ×
              </button>
            </div>
          }
          <button type="button" [disabled]="readOnly" (click)="add('')">
            Add item
          </button>
        }
        @case ("boolean") {
          <weave-select
            label="Boolean value"
            [hideLabel]="true"
            [options]="booleanOptions"
            [value]="value === true ? 'true' : 'false'"
            [disabled]="readOnly"
            (choose)="scalar($event)"
          />
        }
        @case ("null") {
          <span>No value</span>
        }
        @default {
          @if (multiline && type === "string") {
            <textarea
              rows="6"
              [disabled]="readOnly"
              [value]="buffer"
              (input)="scalar($event)"
              [attr.aria-label]="label"
            ></textarea>
          } @else {
            <input
              [disabled]="readOnly"
              [type]="type === 'number' ? 'number' : 'text'"
              [value]="buffer"
              (input)="scalar($event)"
              aria-label="Property value"
            />
          }
        }
      }
    }
    @if (error) {
      <small class="property-error" role="alert">{{ error }}</small>
    }
  </div>`,
  styleUrl: "./property-grid.css",
})
export class PropertyValue implements OnChanges {
  @Input() allowedTypes: string[] | null = null;
  @Input() multiline = false;
  @Input() label = "Property value";
  @Input() value: unknown = null;
  @Input() depth = 0;
  @Input() simple = false;
  @Input() readOnly = false;
  @Output() valueChange = new EventEmitter<unknown>();
  @Output() validityChange = new EventEmitter<boolean>();
  typeLabels = typeLabels;
  get types() {
    return (
      this.allowedTypes ?? [
        "string",
        "number",
        "boolean",
        "object",
        "array",
        "null",
      ]
    );
  }
  buffer = "";
  advanced = "";
  error = "";
  invalid = new Set<string>();
  // Children are re-created only when the value changes from outside.
  generation = 0;
  private known: string | undefined;
  get type() {
    return this.value === null
      ? "null"
      : Array.isArray(this.value)
        ? "array"
        : typeof this.value === "object"
          ? "object"
          : typeof this.value;
  }
  get entries() {
    return Array.isArray(this.value)
      ? this.value.map((value, i) => ({ key: String(i), value }))
      : object(this.value)
        ? Object.entries(this.value).map(([key, value]) => ({ key, value }))
        : [];
  }
  ngOnChanges() {
    // Parents hand back a clone of what this editor emitted; keep local
    // validity unless the content really changed (undo, apply, another step).
    const incoming = JSON.stringify(this.value);
    if (incoming === this.known) return;
    const wasInvalid = !!this.error || this.invalid.size > 0;
    this.known = incoming;
    this.generation++;
    this.buffer = String(this.value ?? "");
    this.advanced = JSON.stringify(this.value, null, 2);
    this.error = "";
    this.invalid.clear();
    if (wasInvalid) this.validityChange.emit(true);
  }
  /** What each value type held, so switching back restores it. */
  private memory = new Map<string, unknown>();
  get typeOptions() {
    return [...new Set([...this.types, this.type])].map((value) => ({
      value,
      label: typeLabels[value],
    }));
  }
  booleanOptions = [
    { value: "true", label: "Yes" },
    { value: "false", label: "No" },
  ];
  changeType(e: Event | string) {
    if (this.readOnly) return;
    const type =
      typeof e === "string" ? e : (e.target as HTMLSelectElement).value;
    const defaults: RecordValue = {
      string: "",
      number: 0,
      boolean: false,
      object: {},
      array: [],
      null: null,
    };
    this.memory.set(this.type, structuredClone(this.value));
    this.emit(
      this.memory.has(type)
        ? structuredClone(this.memory.get(type))
        : defaults[type],
    );
  }
  emit(value: unknown) {
    if (this.readOnly) return;
    this.error = "";
    this.value = value;
    this.known = JSON.stringify(value);
    this.buffer = String(value ?? "");
    this.validityChange.emit(this.invalid.size === 0);
    this.valueChange.emit(structuredClone(value));
  }
  scalar(e: Event | string) {
    const text =
      typeof e === "string" ? e : (e.target as HTMLInputElement).value;
    this.buffer = text;
    if (this.type === "number") {
      const value = Number(text);
      if (!text.trim() || !Number.isFinite(value)) {
        this.error = "Enter a finite number.";
        this.validityChange.emit(false);
        return;
      }
      this.emit(value);
    } else this.emit(this.type === "boolean" ? text === "true" : text);
  }
  child(key: string, value: unknown) {
    const next = structuredClone(this.value) as Record<string, unknown>;
    next[key] = value;
    this.emit(next);
  }
  childValidity(key: string, valid: boolean) {
    if (valid) this.invalid.delete(key);
    else this.invalid.add(key);
    this.validityChange.emit(this.invalid.size === 0);
  }
  add(key: string) {
    if (this.readOnly) return;
    if (Array.isArray(this.value)) {
      this.emit([...this.value, ""]);
      return;
    }
    if (!key.trim() || !object(this.value) || Object.hasOwn(this.value, key)) {
      this.error = "Enter a new, nonempty property name.";
      this.validityChange.emit(false);
      return;
    }
    this.emit({ ...this.value, [key]: "" });
  }
  remove(key: string) {
    if (this.readOnly) return;
    this.invalid.delete(key);
    if (Array.isArray(this.value))
      this.emit(this.value.filter((_, i) => i !== Number(key)));
    else if (object(this.value)) {
      const next = { ...this.value };
      delete next[key];
      this.emit(next);
    }
  }
  parseAdvanced(e: Event) {
    if (this.readOnly) return;
    this.advanced = (e.target as HTMLTextAreaElement).value;
    try {
      this.emit(JSON.parse(this.advanced));
    } catch {
      this.error = "Invalid JSON; the committed value is preserved.";
      this.validityChange.emit(false);
    }
  }
}

let expressionSequence = 0;

@Component({
  selector: "weave-expression-editor",
  standalone: true,
  imports: [
    PropertyValue,
    Select,
    ReferenceCombobox,
    RowMenu,
    forwardRef(() => ExpressionEditor),
  ],
  styleUrl: "./property-grid.css",
  template: `<div class="expression-editor" (focusout)="touched = true">
    @if (controls) {
      <div class="expression-head">
        @if (heading) {
          <span class="expression-label" [id]="prefix + '-label'">{{
            heading
          }}</span>
        }
        @if (!compact && !conditionOnly) {
          <details class="source-help" (keydown.escape)="closeHelp($event)">
            <summary
              [attr.aria-label]="'Help for ' + label + ': data sources'"
              title="When should I use each source?"
            >
              <span aria-hidden="true">i</span><span>Data source</span>
            </summary>
            <div class="source-help-content">
              <strong>Choose a data source</strong>
              <p>
                Expected: {{ expectedType }}. Choose how to provide it below.
              </p>
              <dl>
                @for (option of allowedModes; track option.value) {
                  <dt>{{ option.label }}</dt>
                  <dd>{{ option.hint }} {{ sourceExample(option.value) }}</dd>
                }
              </dl>
              <p>
                Validate the workflow after mapping data. A source choice alone
                does not check the whole workflow.
              </p>
            </div>
          </details>
        }
        @if (!compact && !conditionOnly) {
          <span
            class="mode-switch"
            role="radiogroup"
            [attr.aria-label]="label + ' expression mode'"
          >
            @for (option of modes; track option.value) {
              <button
                type="button"
                role="radio"
                [attr.aria-checked]="option.value === displayMode"
                [attr.tabindex]="option.value === displayMode ? 0 : -1"
                (keydown)="modeKey($event, option.value)"
                [attr.data-mode]="option.value"
                [title]="option.hint"
                [disabled]="readOnly"
                (click)="setMode(option.value)"
              >
                {{ option.label }}
              </button>
            }
          </span>
        } @else if (!conditionOnly) {
          <button
            type="button"
            [disabled]="readOnly"
            (click)="setMode(mode === 'ref' ? valueMode : 'ref')"
          >
            {{ mode === "ref" ? "Use " + valueModeLabel : "Use data" }}
          </button>
        }
        <weave-row-menu [label]="label + ' options'" [items]="menuItems" />
      </div>
    }
    @if (sourceWarning) {
      <p class="property-error" role="status">{{ sourceWarning }}</p>
    }
    @if (advancedOpen) {
      <label
        >Advanced: JSON value
        <textarea
          [value]="advancedText"
          [disabled]="readOnly"
          (input)="editJson($event)"
          aria-label="Advanced JSON value"
        ></textarea>
      </label>
      <button type="button" (click)="advancedOpen = false">
        Done editing JSON
      </button>
    } @else if (isFields) {
      <div class="fields-builder">
        @for (row of fieldDraft.rows; track row.id; let index = $index) {
          <div class="fields-row">
            <label
              >Name
              <input
                #fieldName
                [value]="row.name"
                [disabled]="readOnly"
                aria-label="Field name"
                (change)="renameField(row, text($event))"
              />
            </label>
            <weave-expression-editor
              [value]="row.expression"
              [compact]="true"
              heading="Value"
              [label]="row.name || 'Field'"
              [references]="references"
              [expectedSchema]="childSchema(row.name)"
              [schemaRoot]="schemaRoot ?? expectedSchema"
              [readOnly]="readOnly"
              (valueChange)="updateField(row, $event)"
              (validityChange)="childValidity('field-' + row.id, $event)"
            />
            <div class="field-actions">
              <button
                type="button"
                aria-label="Move field up"
                [disabled]="readOnly || index === 0"
                (click)="moveField(row, -1)"
              >
                ↑
              </button>
              <button
                type="button"
                aria-label="Move field down"
                [disabled]="readOnly || index === fieldDraft.rows.length - 1"
                (click)="moveField(row, 1)"
              >
                ↓
              </button>
              <button
                type="button"
                aria-label="Remove field"
                [disabled]="readOnly"
                (click)="removeField(row)"
              >
                Remove
              </button>
            </div>
            @if (fieldDraft.error(row)) {
              <small class="property-error" role="alert">{{
                fieldDraft.error(row)
              }}</small>
            }
          </div>
        }
        <button type="button" [disabled]="readOnly" (click)="addField()">
          + Add field
        </button>
      </div>
    } @else if (mode === "literal" && !isList) {
      <weave-property-value
        [value]="body"
        [simple]="literalTypes.length === 1"
        [allowedTypes]="literalTypes"
        [multiline]="multiline"
        [label]="label"
        [readOnly]="readOnly"
        (valueChange)="replaceBody($event)"
        (validityChange)="validityChange.emit($event)"
      />
    } @else if (mode === "ref") {
      <weave-reference-combobox
        [value]="refText"
        [options]="references"
        [target]="receivingSchema"
        [ariaLabel]="label + ' reference'"
        [placeholder]="compact ? 'Choose data or type a value' : 'Choose data…'"
        [removable]="true"
        (removed)="setMode(valueMode)"
        [disabled]="readOnly"
        (valueChange)="replaceBody($event)"
      />
    } @else {
      @if (mode === "op") {
        <weave-select
          [label]="label + ' operator'"
          [hideLabel]="true"
          [options]="formulaOptions"
          [value]="operator"
          placeholder="Choose a formula…"
          [invalid]="touched && !operator"
          [disabled]="readOnly"
          (choose)="changeOperator($event)"
        />
        @if (operator) {
          <p class="property-hint">{{ formulaDescription }}</p>
        }
      }
      @for (entry of entries; track entry.key + ":" + generation) {
        <div class="expression-argument">
          @if (mode === "object") {
            <label
              >Key<input
                [disabled]="readOnly"
                [value]="entry.key"
                (change)="rename(entry.key, text($event))"
            /></label>
          }
          <weave-expression-editor
            [value]="entry.value"
            [readOnly]="readOnly"
            [references]="references"
            [expectedSchema]="childSchema(entry.key)"
            [schemaRoot]="schemaRoot ?? expectedSchema"
            [compact]="true"
            [heading]="
              isList
                ? 'Item ' + (Number(entry.key) + 1)
                : slotLabel(Number(entry.key))
            "
            [label]="label + ' ' + entry.key"
            (valueChange)="update(entry.key, $event)"
            (validityChange)="childValidity(entry.key, $event)"
          />
          @if (mode !== "op" || variableArity) {
            <button
              type="button"
              [disabled]="readOnly || entries.length <= 1"
              (click)="remove(entry.key)"
            >
              Remove {{ isList ? "item" : "value" }}
            </button>
          }
        </div>
      }
      @if (mode !== "op" || (operator && variableArity)) {
        <button type="button" [disabled]="readOnly" (click)="add()">
          Add {{ isList ? "item" : "value" }}
        </button>
      }
    }
    @if (error && touched) {
      <p role="alert" class="property-error">{{ error }}</p>
    }
  </div>`,
})
export class ExpressionEditor implements OnChanges, AfterViewChecked {
  /** The receiving field's contract; unknown types retain every source. */
  @Input() expectedSchema: Schema | null = null;
  @Input() schemaRoot: Schema | null = null;
  @Input() multiline = false;
  @Input() value: unknown = { literal: null };
  @Input() readOnly = false;
  @Input() compact = false;
  @Input() controls = true;
  @Input() conditionOnly = false;
  @Input() startWithField = false;
  @ViewChildren("fieldName") fieldNames?: QueryList<
    ElementRef<HTMLInputElement>
  >;
  private pendingFocus: number | null = null;
  fieldDraft = new FieldsDraft({ literal: {} });
  advancedOpen = false;
  advancedText = "";
  @Input() label = "Expression";
  /** Visible label beside the mode switch; empty when the host labels it. */
  @Input() heading = "";
  /** Data the expression may read here (forms/core/scope.ts). */
  @Input() references: readonly ReferenceOption[] = [];
  @Output() valueChange = new EventEmitter<unknown>();
  @Output() validityChange = new EventEmitter<boolean>();
  Number = Number;
  operators = supportedOperators;
  operatorGroups = operatorGroups;
  touched = false;
  get variableArity() {
    return ["and", "or", "coalesce"].includes(this.operator);
  }
  get formulaDescription() {
    return this.operator === "coalesce"
      ? "Use the first value that is present. Later values are fallbacks."
      : (operatorGroups.find((group) => group.names.includes(this.operator))
          ?.description ?? "");
  }
  slotLabel(index: number) {
    if (this.variableArity)
      return `${this.operatorLabel(this.operator)} · value ${index + 1}`;
    if (["exists", "not"].includes(this.operator))
      return this.operatorLabel(this.operator);
    return index === 0
      ? "Compare this value"
      : this.operatorLabel(this.operator);
  }
  modeKey(event: KeyboardEvent, current: string) {
    if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    const index = this.modes.findIndex((mode) => mode.value === current);
    const next =
      this.modes[
        (index + (event.key === "ArrowRight" ? 1 : this.modes.length - 1)) %
          this.modes.length
      ];
    this.setMode(next.value);
    (event.target as HTMLElement).parentElement
      ?.querySelector<HTMLElement>(`[data-mode="${next.value}"]`)
      ?.focus();
  }
  get expectedType() {
    return typeLabel(this.receivingSchema);
  }
  get receivingSchema(): Schema {
    const resolved = resolveSchema(this.expectedSchema ?? {}, {
      root: this.schemaRoot ?? this.expectedSchema ?? {},
    });
    // Preserve the null alternative even when the other branch has const/enum.
    const schema = resolved.nullable
      ? { anyOf: [resolved.schema, { type: "null" }] }
      : resolved.schema;
    const types = schemaTypes(
      schema,
      this.schemaRoot ?? this.expectedSchema ?? {},
    );
    return types.length
      ? {
          ...schema,
          type: types,
        }
      : schema;
  }
  sourceExample(mode: string) {
    const types = schemaTypes(this.receivingSchema);
    if (mode === "op" && types.length && !types.includes("boolean"))
      return "Choose first available of to use data when it is present, or a fallback of the same type.";
    if (mode === "literal" && types.length === 1)
      return types[0] === "string"
        ? 'For example: "Ready for review".'
        : types[0] === "boolean"
          ? "For example: Yes or No."
          : ["integer", "number"].includes(types[0])
            ? "For example: 3."
            : "Use an empty value (null).";
    return expressionModes.find((entry) => entry.value === mode)?.example ?? "";
  }
  get literalTypes() {
    const types = schemaTypes(this.receivingSchema);
    return [
      ...new Set(
        (types.length ? types : ["string", "number", "boolean", "null"])
          .filter((type) => !["object", "array"].includes(type))
          .map((type) => (type === "integer" ? "number" : type)),
      ),
    ];
  }
  get allowedModes() {
    const types = schemaTypes(this.receivingSchema);
    return expressionModes.filter(
      ({ value }) =>
        !types.length ||
        value === "ref" ||
        value === "op" ||
        (value === "object" && types.includes("object")) ||
        (value === "array" && types.includes("array")) ||
        (value === "literal" &&
          types.some((type) => !["object", "array"].includes(type))),
    );
  }
  get modes() {
    // Imported values remain editable even when their type needs repair.
    return expressionModes.filter(
      (mode) =>
        this.allowedModes.includes(mode) || mode.value === this.displayMode,
    );
  }
  get modeHelp() {
    return (
      expressionModes.find((mode) => mode.value === this.displayMode)?.hint ??
      ""
    );
  }
  get sourceWarning() {
    const incompatible =
      !this.allowedModes.some((mode) => mode.value === this.displayMode) ||
      (this.mode === "literal" &&
        !this.isFields &&
        !this.isList &&
        !this.literalTypes.includes(
          this.body === null ? "null" : typeof this.body,
        )) ||
      (this.mode === "op" &&
        !!this.operator &&
        !this.allowedOperators.includes(this.operator));
    return incompatible
      ? `This field expects ${this.expectedType}. Your imported expression is preserved. Choose a compatible source or correct it in Source, then validate.`
      : "";
  }
  get valueMode() {
    return (
      this.allowedModes.find((mode) =>
        ["literal", "object", "array"].includes(mode.value),
      )?.value ?? "literal"
    );
  }
  get valueModeLabel() {
    return (
      expressionModes
        .find((mode) => mode.value === this.valueMode)
        ?.label.toLowerCase() ?? "value"
    );
  }
  closeHelp(event: Event) {
    const details = event.currentTarget as HTMLDetailsElement;
    details.open = false;
    details.querySelector("summary")?.focus();
    event.stopPropagation();
  }
  childSchema(key: string): Schema | null {
    if (this.mode === "op") {
      if (["and", "or", "not"].includes(this.operator))
        return { type: "boolean" };
      return this.operator === "coalesce" ? this.receivingSchema : null;
    }
    const schema = resolveSchema(this.expectedSchema ?? {}, {
      root: this.schemaRoot ?? this.expectedSchema ?? {},
    }).schema;
    const candidate = this.isList
      ? schema["items"]
      : object(schema["properties"]) && Object.hasOwn(schema["properties"], key)
        ? schema["properties"][key]
        : schema["additionalProperties"];
    // Keep nullable and reference metadata for the child's receivingSchema.
    return object(candidate) ? candidate : null;
  }
  get allowedOperators() {
    const types = schemaTypes(this.receivingSchema);
    return !types.length || types.includes("boolean")
      ? supportedOperators
      : ["coalesce"];
  }
  readonly prefix = `expression-${++expressionSequence}`;
  operatorLabel(name: string) {
    return operatorLabels[name] ?? name;
  }
  current: RecordValue = { literal: null };
  error = "";
  invalid = new Set<string>();
  // Key renames that collide stay invalid until fixed, even when a sibling changes.
  renameErrors = new Map<string, string>();
  generation = 0;
  private known: string | undefined;
  ngOnChanges() {
    const incoming = JSON.stringify(this.value);
    if (incoming === this.known) return;
    const wasInvalid =
      !!this.error || this.invalid.size > 0 || this.renameErrors.size > 0;
    this.known = incoming;
    this.generation++;
    this.current = object(this.value)
      ? structuredClone(this.value)
      : { literal: null };
    this.invalid.clear();
    this.renameErrors.clear();
    this.error = "";
    this.resetFields();
    if (this.startWithField && this.isFields && !this.fieldDraft.rows.length)
      this.addField(false);
    if (wasInvalid) this.validityChange.emit(true);
  }
  ngAfterViewChecked() {
    if (this.pendingFocus === null) return;
    const input = this.fieldNames?.get(this.pendingFocus)?.nativeElement;
    if (input) {
      this.pendingFocus = null;
      input.focus();
    }
  }
  get isFields() {
    return (
      this.mode === "object" || (this.mode === "literal" && object(this.body))
    );
  }
  get isList() {
    return (
      this.mode === "array" ||
      (this.mode === "literal" && Array.isArray(this.body))
    );
  }
  get displayMode() {
    return this.isFields ? "object" : this.isList ? "array" : this.mode;
  }
  private resetFields() {
    this.fieldDraft = new FieldsDraft(this.current);
  }
  get menuItems(): RowMenuItem[] {
    return [
      {
        label: "Calculate…",
        disabled: this.readOnly,
        run: () => this.setMode("op"),
      },
      {
        label: "Advanced: JSON value",
        disabled: this.readOnly,
        run: () => {
          this.advancedText = JSON.stringify(
            this.mode === "literal" ? this.body : {},
            null,
            2,
          );
          this.advancedOpen = true;
        },
      },
    ];
  }
  editJson(event: Event) {
    if (this.readOnly) return;
    this.advancedText = this.text(event);
    try {
      this.current = { literal: JSON.parse(this.advancedText) };
      this.invalid.clear();
      this.resetFields();
      this.emit();
    } catch {
      this.error = "Enter valid JSON. Your last valid value is kept.";
      this.validityChange.emit(false);
    }
  }
  addField(focus = true) {
    if (this.readOnly) return;
    this.fieldDraft.add();
    this.pendingFocus = focus ? this.fieldDraft.rows.length - 1 : null;
  }
  renameField(row: FieldRow, name: string) {
    if (this.readOnly) return;
    this.fieldDraft.rename(row, name);
    this.emitFields();
  }
  updateField(row: FieldRow, expression: unknown) {
    if (this.readOnly) return;
    this.fieldDraft.update(row, expression);
    this.emitFields();
  }
  moveField(row: FieldRow, direction: number) {
    if (this.readOnly) return;
    this.fieldDraft.move(row, direction);
    this.emitFields();
  }
  removeField(row: FieldRow) {
    if (this.readOnly) return;
    this.fieldDraft.remove(row);
    this.invalid.delete("field-" + row.id);
    this.emitFields();
  }
  private emitFields() {
    if (!this.fieldDraft.valid) {
      this.validityChange.emit(false);
      return;
    }
    this.current = this.fieldDraft.expression() as RecordValue;
    this.emit();
  }
  get mode() {
    return Object.keys(this.current)[0] ?? "literal";
  }
  get body() {
    return this.current[this.mode];
  }
  get refText() {
    return typeof this.body === "string" ? this.body : "";
  }
  get operator() {
    return object(this.body) ? String(this.body["name"] ?? "") : "";
  }
  get entries() {
    const values =
      this.mode === "op" && object(this.body) ? this.body["args"] : this.body;
    return object(values) || Array.isArray(values)
      ? Object.entries(values).map(([key, value]) => ({
          key,
          value: this.mode === "literal" ? { literal: value } : value,
        }))
      : [];
  }
  text(event: Event) {
    return (event.target as HTMLInputElement).value;
  }
  emit() {
    const structural = expressionValid(this.current);
    const valid = !this.invalid.size && !this.renameErrors.size && structural;
    this.error =
      [...this.renameErrors.values()][0] ??
      (this.mode === "op" && !this.operator
        ? "Choose a formula."
        : !this.invalid.size && !structural
          ? "Fix references and operation arguments. The last valid value is kept."
          : "");
    this.validityChange.emit(valid);
    if (structural && !this.renameErrors.size && !this.readOnly) {
      this.known = JSON.stringify(this.current);
      this.valueChange.emit(structuredClone(this.current));
    }
  }
  replaceBody(value: unknown) {
    if (this.readOnly) return;
    this.current = { [this.mode]: value };
    this.emit();
  }
  /** What each mode held, so switching back restores it. */
  private memory = new Map<string, unknown>();
  changeMode(event: Event) {
    this.setMode(this.text(event));
  }
  setMode(mode: string) {
    if (
      this.readOnly ||
      mode === this.displayMode ||
      !this.allowedModes.some((option) => option.value === mode)
    )
      return;
    this.advancedOpen = false;
    this.touched = false;
    this.memory.set(
      this.displayMode,
      this.isFields || this.isList
        ? structuredClone(this.current)
        : structuredClone(this.body),
    );
    this.invalid.clear();
    this.renameErrors.clear();
    this.current = {
      [mode]: this.memory.has(mode)
        ? structuredClone(this.memory.get(mode))
        : mode === "ref"
          ? ""
          : mode === "op"
            ? structuredClone(unchosenFormula.op)
            : mode === "object"
              ? {}
              : mode === "array"
                ? []
                : this.defaultLiteral(),
    };
    if ((mode === "object" || mode === "array") && this.memory.has(mode))
      this.current = structuredClone(this.memory.get(mode)) as RecordValue;
    this.resetFields();
    this.emit();
  }
  get formulaOptions() {
    return this.operatorGroups.flatMap((group) =>
      group.names
        .filter(
          (value) =>
            this.allowedOperators.includes(value) || value === this.operator,
        )
        .map((value) => ({
          value,
          label: this.operatorLabel(value),
          group: group.label,
        })),
    );
  }
  private defaultLiteral(
    schema: Schema = this.receivingSchema,
    containers = false,
  ) {
    const type = schemaTypes(
      schema,
      this.schemaRoot ?? this.expectedSchema ?? schema,
    ).find((type) => containers || !["object", "array"].includes(type));
    return type === "boolean"
      ? false
      : type === "number" || type === "integer"
        ? 0
        : type === "null"
          ? null
          : type === "object"
            ? {}
            : type === "array"
              ? []
              : "";
  }
  changeOperator(event: Event | string) {
    if (this.readOnly) return;
    const name = typeof event === "string" ? event : this.text(event);
    let args = this.entries.map((e) => e.value);
    if (["not", "exists"].includes(name))
      args = [
        name === "exists"
          ? args[0] && object(args[0]) && "ref" in args[0]
            ? args[0]
            : { ref: "" }
          : (args[0] ?? { ref: "" }),
      ];
    else if (!["and", "or", "coalesce"].includes(name))
      args = [args[0] ?? { ref: "" }, args[1] ?? { ref: "" }];
    else if (!args.length) args = [{ ref: "" }, { ref: "" }];
    this.current = { op: { name, args } };
    this.emit();
  }
  childValidity(key: string, valid: boolean) {
    valid ? this.invalid.delete(key) : this.invalid.add(key);
    this.validityChange.emit(
      !this.invalid.size &&
        !this.renameErrors.size &&
        (!this.isFields || this.fieldDraft.valid) &&
        expressionValid(this.current),
    );
  }
  update(key: string, value: unknown) {
    if (this.readOnly) return;
    if (this.mode === "literal" && this.isList) {
      this.current = encode(
        set(decode(this.current), [Number(key)], decode(value)),
      ) as RecordValue;
      this.emit();
      return;
    }
    const next = structuredClone(this.body);
    if (this.mode === "op" && object(next))
      (next["args"] as unknown[])[Number(key)] = value;
    else (next as RecordValue)[key] = value;
    this.replaceBody(next);
  }
  add() {
    if (this.readOnly) return;
    const next = structuredClone(this.body);
    if (this.mode === "object" && object(next)) {
      let n = 1;
      while (`field${n}` in next) n++;
      next[`field${n}`] = { literal: null };
    } else if (this.mode === "op" && object(next))
      (next["args"] as unknown[]).push({ ref: "" });
    else {
      const initial = this.defaultLiteral(
        this.childSchema(String((next as unknown[]).length)) ?? {},
        true,
      );
      (next as unknown[]).push(
        this.mode === "literal" ? initial : { literal: initial },
      );
    }
    this.replaceBody(next);
  }
  remove(key: string) {
    if (this.readOnly) return;
    const next = structuredClone(this.body);
    this.invalid.delete(key);
    this.renameErrors.delete(key);
    if (this.mode === "object" && object(next)) delete next[key];
    else
      (this.mode === "op" && object(next)
        ? (next["args"] as unknown[])
        : (next as unknown[])
      ).splice(Number(key), 1);
    this.replaceBody(next);
  }
  rename(key: string, name: string) {
    if (this.readOnly || !object(this.body)) return;
    if (name === key) {
      if (this.renameErrors.delete(key)) this.emit();
      return;
    }
    if (!name || Object.hasOwn(this.body, name)) {
      this.renameErrors.set(key, "Use a unique nonempty key.");
      this.error = "Use a unique nonempty key.";
      this.validityChange.emit(false);
      return;
    }
    this.renameErrors.delete(key);
    const next = Object.fromEntries(
      Object.entries(this.body).map(([entry, value]) => [
        entry === key ? name : entry,
        value,
      ]),
    );
    this.replaceBody(next);
  }
}
