<!--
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
-->

# Build text with templates

The operators `concat` and `join` build text from workflow data: an email
subject, a message, a title, or a list of items on one line. They work in any
expression, and Studio's **Text template** writes them for you. This guide
builds an order summary from the example
[`order-summary.workflow.yaml`](../../examples/language/order-summary.workflow.yaml),
shows how each kind of value is written as text, and gives missing values a
default.

## Before you start

- The [installed CLI](../installation.md) and Python 3.12 or later.
- A working directory with an empty `.local/text/` folder in it. Every command
  below runs offline, from that working directory.

A workflow that uses `concat` or `join` compiles to the IR version
`weave/ir-v1alpha4` and lists the features it uses, `text.concat`, `text.join`,
or both. A platform runs it only when its language manifest lists those
features (`weave remote capabilities` shows them in `language_features`); an
older platform refuses to publish, import, or activate it with
`WV-IR-UNSUPPORTED`.

## 1. Put values one after another with `concat`

`concat` takes one or more values and writes them one after the other, with
nothing between them. Put fixed words, spaces included, in `literal` values:

```yaml
- id: title
  kind: transform
  value:
    op:
      name: concat
      args:
        - {literal: "Order "}
        - {ref: /input/number}
        - {literal: " totals "}
        - {ref: /input/total}
        - {literal: ", express: "}
        - {ref: /input/express}
```

Each value can be text, a number, or a Boolean. Here `number` is text, `total`
a number, and `express` a Boolean.

## 2. Join a list's items with `join`

`join` takes exactly two values: a list, then the separator to put between its
items. Each item can be text, a number, or a Boolean. An empty list gives `""`.

```yaml
- id: lines
  kind: transform
  value:
    op:
      name: join
      args: [{ref: /input/items}, {literal: ", "}]
```

## 3. Compile and simulate the summary

1. **Save the workflow** as `.local/text/order-summary.workflow.yaml`. It holds
   both steps and returns their text:

    ```yaml
    apiVersion: weave/v1alpha1
    kind: Workflow
    metadata:
      name: order-summary
      version: 1.0.0
    spec:
      inputSchema:
        type: object
        properties:
          number: {type: string}
          total: {type: number}
          express: {type: boolean}
          items:
            type: array
            items: {type: string}
        required: [number, total, express, items]
        additionalProperties: false
      outputSchema:
        type: object
        properties:
          title: {type: string}
          lines: {type: string}
        required: [title, lines]
        additionalProperties: false
      steps:
        - id: title
          kind: transform
          value:
            op:
              name: concat
              args:
                - {literal: "Order "}
                - {ref: /input/number}
                - {literal: " totals "}
                - {ref: /input/total}
                - {literal: ", express: "}
                - {ref: /input/express}
        - id: lines
          kind: transform
          value:
            op:
              name: join
              args: [{ref: /input/items}, {literal: ", "}]
      output:
        object:
          title: {ref: /steps/title/output}
          lines: {ref: /steps/lines/output}
    ```

1. **Save an empty catalog** as `.local/text/empty-catalog.json`. The workflow
   calls no Action:

    ```json
    {"definitions": [], "tasks": [], "adapters": [], "schemas": {}}
    ```

1. **Compile it:**

    ```sh
    # Compile against the empty catalog and export the artifact.
    weave workflow compile .local/text/order-summary.workflow.yaml \
      --catalog .local/text/empty-catalog.json --strict --directory .local/text/compiled --output json
    ```

    Expected: `ok: true` with no diagnostics. The artifact's `executable` has
    `"irVersion": "weave/ir-v1alpha4"` and `"features": ["text.concat",
    "text.join"]`.

1. **Build a simulation request** whose total is `2.0`. Save this as
   `.local/text/make-request.py`:

    ```python
    import json
    from pathlib import Path

    request = {
        "artifact": json.loads(Path(".local/text/compiled/compiled-artifact.json").read_text()),
        "mocks": {},
        "input": {"number": "A-17", "total": 2.0, "express": True, "items": ["pens", "paper", "ink"]},
        "now": "2026-01-01T00:00:00Z",
    }
    Path(".local/text/request.json").write_text(json.dumps(request))
    ```

1. **Simulate the run:**

    ```sh
    # Write the request, then run it in memory with no external effects.
    python3 .local/text/make-request.py
    weave workflow simulate .local/text/request.json --output json
    ```

    Expected: `"status": "succeeded"` and, in `variables.output`,
    `"title": "Order A-17 totals 2, express: true"` and
    `"lines": "pens, paper, ink"`. The total `2.0` is written `2`.

## 4. Know how each value is written

`concat` and `join` write each value the same way, on every platform:

| Value | Written as |
| --- | --- |
| Text | Unchanged |
| A Boolean | `true` or `false` |
| A number | As JavaScript's `String(x)` writes it: `2.0` is `2`, `0.1` is `0.1`, `-0.0` is `0`, and `1e21` is `1e+21` |
| `null`, an object, or a list inside `concat` | Not written: the step fails with `WV-EXPR-TYPE` |

`concat` and `join` use no locale: `1234.5` is written `1234.5`, never
`1,234.50`, and nothing is rounded. When the text needs a formatted amount, a date in words, or a
currency, have an earlier step or the run's input provide that text.

## 5. Give a missing value a default

A value that may be missing or `null` can't always be written:

- A field that the input schema doesn't require gets the warning
  `WV-COMP-REFERENCE_PRESENCE`, and `--strict` refuses the workflow. When a run's
  input leaves the field out, the run stops behind the incident `WV-EXPR-MISSING`.
- A field that may be `null`, or a list whose item type is unknown, gets the
  warning `WV-COMP-UNKNOWN_COMPATIBILITY`, and `--strict` refuses the workflow.
  When the value is `null`, the run stops behind `WV-EXPR-TYPE`.

Give such a value a default with `coalesce`, which returns its first argument
that is present and not `null`:

```yaml
- id: title
  kind: transform
  value:
    op:
      name: concat
      args:
        - {literal: "Order "}
        - {ref: /input/number}
        - {literal: ": "}
        - op:
            name: coalesce
            args: [{ref: /input/note}, {literal: "no note"}]
```

With the default, the compiler can prove the value is text, so the workflow
compiles under `--strict` with no warning. A transform with an **On error**
setting can also take the failure instead of stopping the run; see
[Handle step errors](handle-step-errors.md).

## 6. Build text for a decision table

Decision table rules can't use `concat` or `join` yet: compiling or evaluating
such a table reports `WV-DECISION-OPERATOR`. Build the text in a Transform step
before the **Decision table** step, and pass it to the table as input. See
[Decision tables](../reference/decision-tables.md).

## 7. Write a template in Studio

In Studio, choose **Add a step** › **Data transformation** › **Text template**.
Its **Text** field takes words with data between `{{` and `}}`, such as
`Order {{ input.number }} totals {{ input.total }}`. Other text fields, such as
a subject, a message, or a prompt, take `{{ }}` the same way. Studio saves a
template as a `concat` expression, and the functions `concat(a, b, …)` and
`join(list, ", ")` are in its formulas too. See
[Templates](../reference/formulas.md#templates) in Formulas in Studio.

On a platform without `text.concat`, **Text template** stays in the step
picker, dimmed, with the reason, and `{{` typed in a text field stays in the
text, braces included.

## Keep text out of code

`concat` only joins text; it never runs or escapes what it builds. Don't use it
to build SQL, HTML, or URLs from data: pass the values to the action as separate
fields, and let the connector or the system encode them.

## Troubleshooting

| Code | Cause | Fix |
| --- | --- | --- |
| `WV-COMP-TYPE_MISMATCH` at an argument | The value can never be text: an object, a list inside `concat`, or a list of objects in `join` | Read the field you want to write, or list a list's items with `join` |
| `WV-COMP-REFERENCE_PRESENCE` (a warning; an error with `--strict`) | The value reads a field that the schema doesn't require | Give it a default with `coalesce`, or require the field |
| `WV-COMP-UNKNOWN_COMPATIBILITY` (a warning; an error with `--strict`) | The value may be `null`, or a list's items may not be text | Give it a default with `coalesce`, or narrow the schema |
| Incident `WV-EXPR-MISSING` | A field the text reads was missing when the step ran | Give the value a default with `coalesce` |
| Incident `WV-EXPR-TYPE` | A value was `null`, an object, or a list when the step ran | Give the value a default with `coalesce`, or read a field that is text, a number, or a Boolean |
| Incident `WV-EXPR-RESOURCE_LIMIT` | The text would be longer than the payload limit, 1 MiB by default | Build shorter text, or join fewer items |
| `WV-DECISION-OPERATOR` | A decision table rule uses `concat` or `join` | Build the text in a Transform step before the table |
| `WV-IR-UNSUPPORTED`, with `text.concat` or `text.join` in `missing_features` | The platform doesn't run text templates | Upgrade the platform, or keep the workflow as a draft until it lists the feature |

[Resolve incidents](../reference/incident-operations.md) explains what a person
can do with a run that stopped behind an incident.

## See also

- [Compiler: text operators](../reference/compiler.md#cli-and-published-catalog-contract)
  for the exact rules of `concat` and `join`.
- [Loop over a list](loop-over-items.md), whose example writes one subject per
  item.
- [Formulas in Studio](../reference/formulas.md) for every function Studio's
  formulas offer.
