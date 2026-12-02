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

# Loop over a list

A **Loop over items** step (`forEach`) runs the steps inside it once for each
item of a list and returns one result per item, in item order. Use it to send
one reminder per overdue invoice, check each line of an order, or call a
workflow for each customer, all inside one run. This guide writes a loop, reads
the current item and the results, lets one item fail without stopping the run,
and simulates the loop on your own computer.

## Before you start

- The [installed CLI](../installation.md) and Python 3.12 or later.
- A working directory with an empty `.local/loops/` folder in it. Every command
  below runs offline, from that working directory.

To run a loop on a platform, the platform's language manifest must list
`flow.forEach` (`weave remote capabilities` shows it in `language_features`). A
platform that doesn't list it refuses to publish, import, or activate the
workflow with `WV-IR-UNSUPPORTED`.

## 1. Write the loop

Save this as `.local/loops/overdue-reminders.workflow.yaml`. It is the loop of
the example [`notify-overdue.workflow.yaml`](../../examples/language/notify-overdue.workflow.yaml)
with a Transform in place of its email action, so it compiles and simulates
without a catalog:

```yaml
apiVersion: weave/v1alpha1
kind: Workflow
metadata:
  name: overdue-reminders
  version: 1.0.0
spec:
  inputSchema:
    type: object
    properties:
      invoices:
        type: array
        items:
          type: object
          properties:
            number: {type: string}
            customerEmail: {type: string}
            daysLate: {type: integer}
          required: [number, customerEmail, daysLate]
          additionalProperties: false
    required: [invoices]
    additionalProperties: false
  outputSchema:
    type: object
  steps:
    - id: remind
      kind: forEach
      items: {ref: /input/invoices}
      concurrency: 4
      maxItems: 500
      collect: all
      body:
        steps:
          - id: reminder
            kind: transform
            value:
              object:
                to: {ref: /item/customerEmail}
                invoice: {ref: /item/number}
                daysLate: {ref: /item/daysLate}
        output:
          object:
            position: {ref: /index}
            reminder: {ref: /steps/reminder/output}
  output:
    object:
      reminders: {ref: /steps/remind/output}
```

The loop step `remind` has these fields:

| Field | Required | What it does |
| --- | --- | --- |
| `items` | Yes | An expression that gives the list. Here it reads the input's `invoices`. |
| `body` | Yes | The `steps` to run for each item, and the `output` each item gives. |
| `concurrency` | No, default `1` | How many items run at the same time, at most 1,000. |
| `maxItems` | No, default `1000` | The longest list the loop accepts, at most 10,000. |
| `collect` | No, default `all` | `all` keeps one result per item; `nonNull` leaves out the results that are `null`. |

The loop starts the items in list order, never more than `concurrency` at a
time, and starts the next one as each finishes. You can leave out
`concurrency`, `maxItems`, and `collect`: the compiler fills in their defaults.

In Studio, choose **Loop over items** under **Flow** in the step picker. Its
**Items**, **At a time**, **Up to**, **Results**, and **Result per item** are
these fields; see [Loop over items in Studio](studio.md#loop-over-items).

## 2. Read the current item

Expressions inside the body read the item that is running:

| Reference | Value |
| --- | --- |
| `/item` | The current item, such as `/item/number` for its invoice number. |
| `/index` | The item's position in the list, from 0. |
| `/loops/<loop id>/item`, `/loops/<loop id>/index` | The item and position of a loop around this one, by that loop's step ID. |
| `/steps/<id>/output` | A step before the loop, or an earlier body step of the same item. |

A body step never sees the steps of other items. `items` is read once, before
the loop starts, so it can't read `/item`. In Studio, the same data is
`item`, `index`, and `loops.<loop id>.item`.

In a loop inside a loop, `/item` and `/index` belong to the innermost loop. This
excerpt lists every line of every order, and names the outer order by its loop's
step ID, `orders`:

```yaml
- id: orders
  kind: forEach
  items: {ref: /input/orders}
  maxItems: 100
  body:
    steps:
      - id: lines
        kind: forEach
        items: {ref: /item/lines}
        maxItems: 50
        body:
          steps: []
          output:
            object:
              order: {ref: /loops/orders/item/number}
              line: {ref: /index}
              product: {ref: /item}
    output: {ref: /steps/lines/output}
```

## 3. Read the results

After the loop, later steps read only `/steps/<loop id>/output`: a list with one
result per item, in item order, whatever order the items finished in. The steps
inside the body are not visible after the loop. An empty list completes the
loop at once with `[]`.

In `overdue-reminders`, the workflow's `output` returns that list as
`reminders`.

## 4. Check and simulate the loop

1. **Save an empty catalog** as `.local/loops/empty-catalog.json`. The workflow
   calls no Action, so the compiler needs no dependency contracts:

    ```json
    {"definitions": [], "tasks": [], "adapters": [], "schemas": {}}
    ```

1. **Validate and compile:**

    ```sh
    # Check the language shape, then compile against the empty catalog and export the artifact.
    weave workflow validate .local/loops/overdue-reminders.workflow.yaml
    weave workflow compile .local/loops/overdue-reminders.workflow.yaml \
      --catalog .local/loops/empty-catalog.json --strict --directory .local/loops/compiled --output json
    ```

    Expected: `Partial validation passed; catalog required for complete
    compilation; no executable produced.`, then `ok: true` with no diagnostics.
    The artifact's `executable` lists `"features": ["flow.forEach"]`: a platform
    runs it only when it lists that feature.

1. **Build a simulation request** with three invoices. Save this as
   `.local/loops/make-request.py`:

    ```python
    import json
    from pathlib import Path

    request = {
        "artifact": json.loads(Path(".local/loops/compiled/compiled-artifact.json").read_text()),
        "mocks": {},
        "input": {
            "invoices": [
                {"number": "INV-101", "customerEmail": "ana@example.com", "daysLate": 12},
                {"number": "INV-102", "customerEmail": "ben@example.com", "daysLate": 3},
                {"number": "INV-103", "customerEmail": "chen@example.com", "daysLate": 40},
            ]
        },
        "now": "2026-01-01T00:00:00Z",
    }
    Path(".local/loops/request.json").write_text(json.dumps(request))
    ```

1. **Simulate the run:**

    ```sh
    # Write the request, then run it in memory with no external effects.
    python3 .local/loops/make-request.py
    weave workflow simulate .local/loops/request.json
    weave workflow simulate .local/loops/request.json --output json
    ```

    Expected: `Simulation succeeded; 1 accepted facts; 11 boundaries.` and
    `Loop remind: 3 of 3 items finished, 0 running.`, then, in the JSON view,
    `variables.output.reminders` holds three results in invoice order:
    `{"position": 0, "reminder": {"daysLate": 12, "invoice": "INV-101", "to":
    "ana@example.com"}}`, then `INV-102` at position 1, and `INV-103` at
    position 2.

1. **Stop before one item.** Each run of a body step has its own instance key:
   `reminder[1]` is `reminder` for the item at position 1. Save this as
   `.local/loops/stop-at-second.json`:

    ```json
    [{"kind": "breakpoints", "node_ids": ["reminder[1]"]}, {"kind": "continue"}]
    ```

    ```sh
    # Pause before the second invoice's reminder and show what its expressions read.
    weave workflow simulate .local/loops/request.json --commands .local/loops/stop-at-second.json --output json
    ```

    Expected: `"status": "paused"`, `"selected_node": "reminder[1]"`, and
    `selected_scope` with `"index": 1` and `INV-102` as `item`. A breakpoint on
    `reminder` instead stops before every item. [Simulate loops](../reference/simulation.md#simulate-loops)
    explains the `loops` progress list and mocks for one item.

## 5. Let one item fail without stopping the run

By default, a step that fails after its last retry inside a loop stops the whole run behind
an incident. The results of the other items are kept and used once a person
resolves the incident. A **Stop with error** step in any item fails the run and
cancels the items still running.

The loop step itself has no **On error** setting. Give it to the step in the
body that can fail, here `reminder`:

```yaml
- id: reminder
  kind: transform
  onError: continue
  value:
    object:
      to: {ref: /item/customerEmail}
      invoice: {ref: /item/number}
      daysLate: {ref: /item/daysLate}
```

1. **Add `onError: continue`** to `reminder` in your file, as the excerpt shows.
1. **Compile again and replace the export:**

    ```sh
    # Recompile into the same folder; --force replaces the earlier export.
    weave workflow compile .local/loops/overdue-reminders.workflow.yaml \
      --catalog .local/loops/empty-catalog.json --strict --directory .local/loops/compiled --force --output json
    ```

    Expected: `ok: true`, and `features` now lists `flow.forEach` and
    `flow.onError`.

1. **Make the second item fail** in the simulation:

    ```sh
    # Rebuild the request from the new artifact, then fail reminder for the item at position 1.
    python3 .local/loops/make-request.py
    weave workflow simulate .local/loops/request.json --error 'node:reminder[1]=BAD_ADDRESS' --output json
    ```

    Expected: `"status": "succeeded"`. In `variables.output.reminders`, the
    result at position 1 is `{"position": 1, "reminder": null}`; the other two
    are unchanged. Inside that item, the error is at `/steps/reminder/error`,
    with `code` `BAD_ADDRESS`.

In a real workflow, the step that fails is most often an action, such as `send`
in `notify-overdue`. A simulation can make any step with an **On error** setting
fail, so you can try it here.
The example [`step-errors.workflow.yaml`](../../examples/language/step-errors.workflow.yaml)
has a loop whose action continues on error. [Handle step errors](handle-step-errors.md)
explains **Continue with error output**, which runs an error path instead.

**Leave failed items out.** To return only the items that succeeded, make the
body's `output` the step's own output and collect only results that are not
`null`:

```yaml
collect: nonNull
body:
  steps:
    - id: reminder
      kind: transform
      onError: continue
      value:
        object:
          to: {ref: /item/customerEmail}
          invoice: {ref: /item/number}
          daysLate: {ref: /item/daysLate}
  output: {ref: /steps/reminder/output}
```

With the same failure, `reminders` then holds two results, for `INV-101` and
`INV-103`. The list no longer lines up with the item positions, so keep an
identifier, here `invoice`, in each result.

## 6. Call an action for each item

The example `notify-overdue` sends one email per invoice with the action
`mail.send-reminder@1.0.0`, four at a time:

```yaml
- id: notify
  kind: forEach
  items: {ref: /input/invoices}
  concurrency: 4
  maxItems: 500
  collect: all
  body:
    steps:
      - id: send
        kind: action
        uses: mail.send-reminder@1.0.0
        connection: mail
        with:
          object:
            to: {ref: /item/customerEmail}
            subject:
              op:
                name: concat
                args:
                  - {literal: "Invoice "}
                  - {ref: /item/number}
                  - {literal: " is overdue by "}
                  - {ref: /item/daysLate}
                  - {literal: " days"}
    output:
      object:
        invoice: {ref: /item/number}
        messageId: {ref: /steps/send/output/id}
```

Each item's action call has its own retries and its own idempotency key,
`{run_id}:send[<position>]`: the retries of one item share the key, and two
items never do. The subject is a text template; see
[Build text with templates](build-text.md).

From a checkout of the repository, validate the example:

```sh
# Check the example's language shape; its action is not in any local catalog.
weave workflow validate examples/language/notify-overdue.workflow.yaml
```

Expected: `Partial validation passed; catalog required for complete compilation;
no executable produced.` Compiling it needs a catalog that has the action. In a
simulation, the mock key `node:send` answers every item, and `node:send[1]` only
the item at position 1.

## Limits

| Limit | Value | What happens past it |
| --- | --- | --- |
| Items in one loop (`maxItems`) | Default 1,000, at most 10,000 | The compiler refuses a higher `maxItems` (`WV-COMP-LOOP_MAX_ITEMS`). At run time, a longer list stops the run behind `WV-RUNTIME-LOOP-LIMIT`. |
| Items at the same time (`concurrency`) | At most 1,000 | The compiler refuses it (`WV-COMP-CONCURRENCY_LIMIT`). |
| Loops inside loops | 3 deep | The compiler refuses a fourth level (`WV-COMP-LOOP_DEPTH`). |
| Items in one run | 100,000: every loop's `maxItems`, multiplied by the `maxItems` of the loops around it, added up | The compiler refuses the workflow and suggests a lower `maxItems` for an inner loop (`WV-COMP-LOOP_BUDGET`). |
| Collected results | 1 MiB | The run stops behind `WV-RUNTIME-LOOP-OUTPUT`. |
| Waiting for a signal | Not inside a loop | The compiler refuses a **Wait for signal** step in the body (`WV-COMP-LOOP_SIGNAL`). |

A long loop spreads its work over more than one turn of the run, so other runs keep
moving; [Loops at run time](../reference/compiler.md#loops-at-run-time)
explains how.

## Troubleshooting

| Code | Cause | Fix |
| --- | --- | --- |
| `WV-COMP-LOOP_ITEMS` at `…/items` | `items` can never be a list | Point `items` at a list, such as an array field of the input or of a step's output |
| `WV-COMP-LOOP_SCOPE` at `…/ref` | `/item`, `/index`, or `/loops/<id>` is read outside the loop's body, in the loop's own `items`, or names a loop that isn't around the expression | Read loop data only inside the body; for an outer loop, use `/loops/<id>/item` |
| `WV-COMP-LOOP_SIGNAL` | The body has a **Wait for signal** step | Move the wait before or after the loop |
| `WV-COMP-LOOP_BODY_INCOMPLETE` at `…/body` | Every path through the body ends in a **Stop with error** step | Let the body finish with a result for each item |
| `WV-COMP-LOOP_DEPTH` | A loop is nested more than three deep | Flatten the inner loops, or move one into a called workflow |
| `WV-COMP-LOOP_MAX_ITEMS` at `…/maxItems` | `maxItems` is more than 10,000 | Lower `maxItems`, or split the list before the loop |
| `WV-COMP-LOOP_BUDGET` | All loops together could need more than 100,000 items in one run | Apply the suggested edit, which lowers an inner loop's `maxItems` |
| `WV-COMP-LOOP_FANOUT` (warning) | Nested loops could start more than 1,000 tasks at once | Nothing to fix: the run spreads them over more than one turn. Lower `concurrency` if they must start together |
| `WV-COMP-CONCURRENCY_LIMIT` at `…/concurrency` | `concurrency` is more than 1,000 | Lower `concurrency` |
| Incident `WV-RUNTIME-LOOP-ITEMS` | `items` was not a list when the loop started | End the run with `terminate`, then fix the step that produces the list |
| Incident `WV-RUNTIME-LOOP-LIMIT` | The list was longer than `maxItems` | End the run with `terminate`; raise `maxItems` or split the list |
| Incident `WV-RUNTIME-LOOP-OUTPUT` | The collected results would exceed 1 MiB | End the run with `terminate`; return less from each item, or use `collect: nonNull` |
| `WV-IR-UNSUPPORTED`, with `flow.forEach` in `missing_features` | The platform doesn't run loops | Upgrade the platform, or keep the workflow as a draft until it lists the feature |

`terminate` is the only resolution of these three incidents; see
[Resolve incidents](../reference/incident-operations.md). The
[compiler reference](../reference/compiler.md#troubleshooting) lists every
other diagnostic.

## See also

- [Steps in Definition contracts](../contracts.md#steps) for the exact rules of
  loop scope.
- [Simulate loops](../reference/simulation.md#simulate-loops) for mocks,
  breakpoints, and progress per item.
- [Call another workflow](call-workflows.md) to run a whole workflow for each
  item.
