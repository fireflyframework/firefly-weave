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

# Resolve incidents, cancel runs, and retry them

An **incident** records a condition that needs a person's decision, most often
because Weave cannot tell whether an external action completed. While an incident
is active, the run is **suspended**: normal continuation waits for the decision.
This page shows how to make that decision safely, how to cancel a run, and how to
start a new run from a finished one.

**Who it is for.** Operators who keep runs healthy. **What you need.** The CLI
connected to a platform ([connect the CLI](../guides/connect-to-api.md)); the
`operator` role in the run's
environment (it grants `incident.read`, `incident.resolve`, `run.cancel`, and
`run.retry`), plus `viewer` to read runs and their history; and the run's `id`,
from its start response or a trigger or provider receipt. Allow 15 minutes, plus
the time to check the external system.

![Read-only replay separated from reconciliation, incident resolution, and whole-run retry](../diagrams/integrations-incidents-replay.svg)

Follow the lower row left to right when you change execution: check the external
system first, then submit a decision protected by the current revision and a
stable receipt ID. The upper replay row is useful inspection, but it cannot retry
an action or clear an incident.
[Open diagram at full size](../diagrams/integrations-incidents-replay.svg)

**Three actions, three meanings:**

| Action | Changes | Use it when |
| --- | --- | --- |
| Resolve an incident | The same run continues, or stops | One step's outcome is uncertain and you can decide it |
| Cancel a run | The run stops; work already sent elsewhere may continue | The execution should not go on |
| Retry a run | A **new** run starts, linked to the finished one | A finished run must be done again; it may repeat external effects |

## Resolve an incident

**In Studio**, open **Operate › Incidents**. It lists active incidents,
newest opened first, without test runs. The platform applies the filters
(status, code, workflow, step, an opening range, **Include test runs** and
**Order**), and the address keeps them and the incident you open
(`?incident=ID`), so a link opens that incident even when no loaded page lists
it. Select one to see its code, its step and full step instance, its workflow,
the run and its status, when it opened (marked **estimated** when the upgrade
inferred the time from the run's last recorded event, and **Unknown** when
nobody knows), and the run's last engine events (their types only). Then select
**Resolve incident**, choose a decision and give the reason. To accept a
verified result, also give its evidence reference and the result as JSON.
Studio sends the incident's revision and a new receipt, and reuses that receipt
if you send the same decision again after a lost answer. If someone changed the
incident first, it asks you to refresh it and decide again. Transactions in
doubt come first, under **High priority**, and offer their own decisions instead
of **Resolve incident**;
[See and resolve transactions in Operations](../guides/transactions.md#see-and-resolve-transactions-in-operations)
describes them. The steps below do the same from the CLI.

Run the commands with a saved platform and workspace from `weave auth setup` (see
[how remote commands choose a platform](../guides/connect-to-api.md#how-remote-commands-choose-a-platform)).
Saved platforms are new in 0.1.0a7; with an alpha6 or earlier CLI, these
commands use [explicit mode](../guides/connect-to-api.md#scripts-and-ci-explicit-mode).

1. **Spot the blocked run.** In Studio, **Runs** shows the status "On hold" for
   it, and its detail shows "This run stopped at STEP." with the incident's
   code, where STEP is the step's ID. The incident is also listed in
   **Operate › Incidents**. From the CLI, list the run's incidents:

    ```sh
    # List the incidents of one run, active and closed.
    weave runs incidents run-list RUN_ID --output json
    ```

    Expected: a page whose `items` include the active incident with `id`,
    `revision`, `node_id`, `generation`, `code`, and `"status": "active"`. Record
    them. `weave runs incidents list` shows every incident in the environment.

    The `code` says what happened:

    | `code` | What happened | Decisions that fit |
    | --- | --- | --- |
    | `WV-TASK-AMBIGUOUS` | An attempt of an Action that is not safe to repeat ended without a usable result, so its outcome is unknown | Check the other system, then `accept_reconciled_result` or `terminate` |
    | `WV-TASK-RETRIES-EXHAUSTED` | A safe-to-repeat Action used every automatic attempt, or no time was left for another | Fix the cause, then `retry_safe` before the Action's deadline, or `terminate` |
    | `WV-TASK-DEADLINE` | Nobody claimed the task before its deadline | Its time budget is spent, so another attempt cannot run: usually `terminate`, then check that an executor or worker is running and [start a linked retry](#start-a-new-run-from-a-finished-one) |
    | `WV-TASK-FAILED` | The executor or worker reported a failure | `retry_safe` only when the side effect is safe to repeat; otherwise reconcile or `terminate` |
    | `WV-AGENT-BUDGET`, `WV-AGENT-ITERATIONS`, `WV-AGENT-TIMEOUT`, `WV-AGENT-TOOL-FAILED` | An AI agent stopped without a final answer, and its step has no On error setting | See [AI agent incidents](#ai-agent-incidents) |
    | `WV-AGENT-CONVERSATION-KEY` | An AI agent couldn't use its conversation's key, and its step has no On error setting | See [AI agent incidents](#ai-agent-incidents) |

    The Action's side effect decides what is safe. Studio shows what the action
    does to data under **About this step**, on the **Settings** tab of the
    **Call an action** step's details, when connected; from the CLI, read
    `spec.sideEffect` in `weave definitions export ACTION_VERSION_ID
    --collection actions --output json`.

2. **Understand which attempt is involved.** Read the run's
   [history](history-and-replay.md) and the [worker recovery](../guides/workers.md)
   rules to see which action and attempt are uncertain.

3. **Check the external system.** Use that system's own authorized procedure.
   Weave does not look up a payment, message, or database change for you.

4. **Choose a decision:**

    | Decision | Choose it when | Requirements |
    | --- | --- | --- |
    | `retry_safe` | The action is safe to repeat | Only for actions declared `read_only`, `idempotent`, or `idempotency_key` |
    | `accept_reconciled_result` | Independent evidence shows the result | An `output` valid for the action's pinned output schema, and an `evidence_reference` |
    | `accept_reconciled_failure` | Independent evidence shows the action had no effect, and its step has an On error setting (Confirm it had no effect); only for `WV-TASK-AMBIGUOUS` on the step itself, never for a confirm, cancel or undo; on a transaction in doubt it is It didn't happen (below) | An `evidence_reference`; the step's setting then applies with error code `WV-TASK-RECONCILED-FAILURE` and outcome `failed`, and the task ends `handled` |
    | `terminate` | The run should stop | Nothing else |

5. **Write the decision.** Generate a new UUID for `receipt_id`; reusing one
   from another decision conflicts:

    ```sh
    # Generate a new receipt ID for this decision.
    python3 -c 'import uuid; print(uuid.uuid4())'
    ```

    Save this as `resolution.json` with that UUID, your real evidence reference,
    and the verified result in place of the output (`42` only fits an output
    schema that accepts that number):

    ```json
    {
      "receipt_id": "8947c9df-8766-4df1-963f-87acf8627edf",
      "kind": "accept_reconciled_result",
      "reason": "Provider lookup confirmed completion",
      "evidence_reference": "provider:receipt:123",
      "output": 42
    }
    ```

6. **Submit it with the revision you just read:**

    ```sh
    # Resolve the incident; the revision guards against a concurrent decision.
    weave runs incidents resolve INCIDENT_ID --revision REVISION --request resolution.json --output json
    ```

    Replace `REVISION` with the incident's `revision` from step 1.

    Expected: the incident with `"status": "resolved"` and your `resolution`.

7. **Read the incident and the run again.** The decision is audited, but another
   active incident or a deadline may still block the run. If the response was
   lost, resend the same receipt, body, and revision; if another decision won
   (HTTP 409), read the incident again before deciding anything.

## Cancel a run

Cancellation stops scheduling and revokes leases at once. It cannot recall work
already sent to an external system.

**In Studio**, open the run in **Operate › Runs**, select **Cancel run** and
give a reason for the audit log. **With the CLI**:

```sh
# Write the audited reason, then cancel the run.
printf '%s\n' '{"reason":"operator decision"}' > cancel.json
weave runs cancel RUN_ID --request cancel.json --output json
```

Expected: the cancelled run. Check `external_effects_may_continue` in the
response: when `true`, work already issued may still finish elsewhere. Cancelling
again returns the same cancelled snapshot without a new event; a run that already
ended in another state cannot be rewritten.

## Start a new run from a finished one

A **retry** of a whole run creates a new execution with new operation keys. The
original run, its outputs, and its history are unchanged.

**In Studio**, open the finished run in **Operate › Runs** and select
**Retry run**. Choose **Same version** or, when a newer one is active,
**Latest active version**; the run's input is filled in and you can change it.
**With the CLI**:

1. **Check that the original run has finished.** Retry needs a terminal parent.
2. **Find the activation and the input.** Read the original run with
   `weave runs read RUN_ID --output json`. Copy its `activation.id`, or a newer
   activation's ID from `weave definitions activations list --output json`, and,
   to repeat the same data, its `state.input`.
3. **Write the start request.** Save this as `new-run.json`, replacing the
   activation UUID and the input:

    ```json
    {"activation_id":"00000000-0000-4000-8000-000000000001","input":{}}
    ```

4. **Start it with an idempotency key:**

    ```sh
    # Start a new run linked to the finished one; the key makes a resend safe.
    weave runs retry RUN_ID --idempotency-key retry-123 --request new-run.json --output json
    ```

    Expected: a new run whose `parent_run_id` is the original run. Reuse the same
    key only to resend this exact request.

The new run is checked against the current definition, release, and connection
bindings, and **it may cause external effects again**.

## Decisions and endpoints in detail

All paths are under
`/api/v1/tenants/{tenant}/projects/{project}/environments/{environment}`.
Authorization uses your current scoped capabilities, even when a receipt is
repeated. Platform administration alone grants no execution rights.

| Request | CLI | Capability | Result |
| --- | --- | --- | --- |
| `GET /runs/{run}/incidents` | `weave runs incidents run-list` | `incident.read` | Incident views, including closed history |
| `GET /incidents` | `weave runs incidents list` | `incident.read` | Incidents across the environment |
| `GET /incidents/{incident}` | `weave runs incidents read` | `incident.read` | One incident, with its revision as `ETag` |
| `POST /incidents/{incident}/resolve` | `weave runs incidents resolve` | `incident.resolve` | An immutable, revision-fenced resolution |
| `POST /runs/{run}/cancel` | `weave runs cancel` | `run.cancel` | Terminal cancellation with the external-effects flag |
| `POST /runs/{run}/retry` | `weave runs retry` | `run.retry` and normal start admission | A new run linked by `parent_run_id` |

**Resolve requests.** Send `If-Match` with the positive revision from the read,
and a JSON body with a UUID `receipt_id`, a `kind`, and a nonblank `reason` (at
most 2,000 characters). Only `accept_reconciled_result` takes an `output`;
`retry_safe` and `terminate` reject any `output`, even `null`. A reconciled output
is checked against the 1 MiB payload limit before anything is stored. The same
person resending the same request with the original revision gets the original
receipt; a different request with that receipt ID conflicts, and so does a
decision on another incident of the same run; two competing receipts for one
revision cannot both win. Authority is checked before a resend
is honored, so removing a grant also stops resends.
Two decisions sent at once on one incident queue: the later one waits up to 2
seconds for the earlier one, then answers HTTP 409 `WV-INCIDENT-REVISION` (or
429 `WV-OPERATION-CAPACITY` if the wait runs out). Decisions on two incidents of
one transaction, or a decision and a cancel, don't queue for each other: the later
one answers 429 `WV-OPERATION-CAPACITY` and changes nothing. Read the incident
again and decide again. A caller without
`incident.resolve` is refused with HTTP 403 `WV-FORBIDDEN` at once and never
waits.

**`retry_safe`** may allow one attempt beyond the exhausted automatic budget, with
the original operation key and the remaining original action and run deadlines.
It neither resets the automatic budget nor extends a deadline. For an action whose
side effect is not safe to repeat, it fails with HTTP 409
`WV-RUNTIME-RECONCILIATION_REQUIRED`.

**`accept_reconciled_result`** needs an explicit `output` and a nonblank evidence
reference. An explicit `null` is valid only when the pinned output schema allows
it. The output is validated against the exact pinned schema and dependency bundle;
Weave performs no external lookup or effect itself.

**`terminate`** cancels the run: scheduling stops and leases are revoked
atomically. The response sets `external_effects_may_continue: true`. Authentic
late completions for revoked generations may receive an immutable `ignored`
receipt; they never advance the run.

### Transactions in doubt

An incident whose code starts with `WV-TXN-` holds a workflow transaction that
Weave can't finish on its own. Its view has `priority: "high"` and a
`transaction` object: the transaction's instance key, state and business key,
each step (`node_id`, `instance_key`, `mode`, `status`, `effect`, `attempts`),
the keys of the steps still `pending`, and, when there are any, the steps with an
open `WV-TXN-AFTER-PIVOT-STUCK` incident (`stuck_steps`), with no business
values. Each incident of a transaction shows it, however many it has; only the
earlier array of a run's incidents shows it once, when it would be
[too large](api.md) otherwise. Nothing but one of these decisions closes it; a
plain cancel is refused with HTTP 409 `WV-TXN-IN-DOUBT` while the run has an open
transaction.

| Decision | `kind` | Needs | Effect |
| --- | --- | --- | --- |
| Retry the undo, the confirm, or a step after the point of no return | `retry_safe` | `incident.resolve` | The stuck step's task is made ready again with the same operation key and a fresh time limit (`undoTimeoutSeconds` for an undo, confirm or cancel); a called undo starts the next generation of its call. Refused for the step that can't be undone. After a settle timeout, it waits again for the steps still in flight |
| Mark as reconciled | `accept_reconciled_result` | `incident.resolve`, `transaction.reconcile`, `evidence_reference` | `output` is `{"as": "compensated" \| "completed", "participants": [{"instance_key", "outcome": "undone" \| "confirmed" \| "done"}], "blockOutput"}`. Every step whose end isn't known for that ending must be named ([below](#what-mark-as-reconciled-must-name)); `blockOutput` is required with `completed` (checked against the block's output) and refused with `compensated`. While the run would go on after the block, `completed` is refused (`422 WV-RUNTIME-OUTPUT`) when the block can never complete, because every way through it reaches a Fail step. The rest of the transaction does not run; the block fails with `WV-TXN-ROLLED-BACK` or completes with `blockOutput` |
| It happened (`WV-TXN-PIVOT-UNKNOWN` only) | `accept_reconciled_result` | `incident.resolve`, `transaction.reconcile`, `evidence_reference` | `output` is the step's own output; the transaction goes ahead: confirms, then the steps after it |
| It didn't happen (`WV-TXN-PIVOT-UNKNOWN` only) | `accept_reconciled_failure` | `incident.resolve`, `transaction.reconcile`, `evidence_reference` | The transaction undoes the steps before it |
| Force end | `terminate` | `incident.resolve`, `transaction.reconcile` | The transaction ends `force_ended` and the run `cancelled`, `external_effects_may_continue: true`. On a run held behind `WV-TXN-RUN-OVERSIZED`, every open transaction ends this way |

Any decision while the stuck step's latest attempt or child run is still running
is refused (HTTP 409 `WV-RUNTIME-STATE`), Force end included. When a called run
doesn't end, cancel that run, then decide. After a settle timeout the steps still
in flight are what you decide about: Mark as reconciled and Force end settle
them (their leases are revoked and their child runs asked to stop), they don't
wait for them. The audit record adds the transaction's key and, for a
reconciliation, how it ended.

A refused decision changes nothing:

| Answer | Why | What to do |
| --- | --- | --- |
| HTTP 403 `WV-FORBIDDEN` | The token, or the principal it names, lacks `incident.resolve`, or `transaction.reconcile` for anything but `retry_safe` | Ask someone who holds both for the whole environment |
| HTTP 409 `WV-RUNTIME-RECONCILIATION_REQUIRED` | `retry_safe` on `WV-TXN-PIVOT-UNKNOWN`, anything but `terminate` on `WV-TXN-RUN-OVERSIZED`, `accept_reconciled_failure` on any other code or without `evidence_reference`, or `accept_reconciled_result` without `evidence_reference` or `output` | Send a decision that fits the code: `accept_reconciled_result` needs both fields, `accept_reconciled_failure` only `evidence_reference` |
| HTTP 409 `WV-RUNTIME-STATE` | The step's latest attempt or child run is still running, or the incident is no longer active | Read the incident again; decide once the step ended. When a called run doesn't end, cancel that run first |
| HTTP 409 `WV-RUNTIME-STATE` | `accept_reconciled_result` or `accept_reconciled_failure` on an incident with nothing left to decide, which an earlier version left | Send `retry_safe`, which closes it, or `terminate` |
| HTTP 409 `WV-INCIDENT-REVISION` | The incident or its transaction changed since you read it, or a deadline passed or a called run ended that your view doesn't show yet | Read it again, and check every step again |
| HTTP 409 `WV-INCIDENT-RECEIPT-CONFLICT` | The `receipt_id` was sent before with a different body or revision, by another person, or for another incident of the run | Resend the original request unchanged, or send a new decision with a new `receipt_id` |
| HTTP 422 `WV-TXN-RECONCILE-INCOMPLETE` | The record leaves out a step whose end Weave doesn't know for the ending you chose | Check the steps the message lists and add them; see [what Mark as reconciled must name](#what-mark-as-reconciled-must-name) |
| HTTP 422 `WV-RUNTIME-OUTPUT` | The record doesn't fit the transaction, or the output doesn't fit its schema | Read the incident again: a step may have changed. Then correct the record |
| HTTP 422 `WV-RUNTIME-OUTPUT` | `completed` for a block that can never complete, because every way through it reaches a Fail step, while the run would go on after it | Send `compensated` if everything was undone, or `terminate` |

**Name every step Weave asks about.** The platform refuses a record that leaves
out a step whose end it doesn't know for the ending you choose. Studio's
**Mark as reconciled** lists each of those steps for that ending, and sends the
record once you tick every line.

**Cases.** When a transaction's settle timeout waits for a called run whose own
transaction is in doubt, the two incidents name each other: `waits_on` on the
caller's, `held_by` on the called run's. Resolve the called run's first; then
the caller's `waits_on` is left out, and `retry_safe` waits again for its steps.
The [API reference](api.md) lists the fields and who sees them.

A transaction can have more than one open incident. Retry, It happened, and It
didn't happen decide one of them, and the transaction stays in doubt behind the
others. The incidents of a transaction get a new revision when its state, the
status of one of its steps, or the set of them changes, so a decision made on an
older view answers HTTP 409 `WV-INCIDENT-REVISION`. An attempt that fails and is
tried again raises no revision.

What already happened counts too. A deadline that passed or a called run that
ended is applied before the revision is checked, so a decision on a view that
doesn't have it yet is refused as well. The refusal applies nothing. The next
recovery scan does, and the incident then shows it. Force end waits for none of
it: only what ends the run, such as its own time limit, is applied around it.
A called run that already ended keeps its outcome on its own run; the
transaction's record shows the step as it was when you decided.

A decision that ends a transaction, or stops steps of it, closes their open
incidents too, a failure that recovery still handles included. Each one ends
`resolved` with the same actor, time, receipt, kind, reason, and evidence
reference, without an output, and at a higher revision. The audit record lists
their IDs in `closed`.

An incident can open again after it ended, at the same ID and a higher revision,
with a new `opened_at` and without the earlier resolution: a retried confirm, for
example, that no worker claims before its time passes. The earlier decision stays
in its receipt and its audit record. A suspended run that shows no active
incident at all, left by an earlier version, gets its incident back when someone
pauses the run.

`WV-TXN-AFTER-PIVOT-STUCK` also covers a step that failed beside the step that
can't be undone, once that one went through. Until then the failure opens no
incident. Such a step changes nothing, so a record can't name it. Retrying a step
that fails at once again, such as a Fail step, answers HTTP 409
`WV-RUNTIME-RESOLUTION`.

A run that an earlier version left suspended can hold an incident with nothing
left to decide: its transaction is already `reconciled` or `force_ended`, or the
run no longer waits for its step. Such an incident takes `retry_safe`, which runs
nothing again, closes it, and lets the run go on, and `terminate`, which ends the
run. The two other kinds answer HTTP 409 `WV-RUNTIME-STATE`. The recorded
resolution and the audit record say `leftover: true`.

#### What Mark as reconciled must name

A record names each step (`participants`) whose end Weave doesn't know for the
ending you state, by the status the incident's `transaction` shows:

| `as` | Must be named | Not asked |
| --- | --- | --- |
| `completed` | `dispatched`, `unknown`, `confirming`, `confirm_stuck`, `cancelling`, `cancelled`, `cancel_stuck`, `undoing`, `undone`, `undo_stuck`; `done` of a reservation; `failed` of a step in `stuck_steps` | `confirmed`, any other `done`, any other `failed`, `skipped`, `pending` |
| `compensated` | `dispatched`, `unknown`, `done`, `confirming`, `confirmed`, `confirm_stuck`, `cancelling`, `cancel_stuck`, `undoing`, `undo_stuck` | `undone`, `cancelled`, `failed`, `skipped`, `pending` |

A record that leaves one of them out answers HTTP 422
`WV-TXN-RECONCILE-INCOMPLETE` with a message such as
`Say what happened to: hold, add2.`, which lists the first 20 and counts the
rest. A record that doesn't fit the transaction in another way answers HTTP 422
`WV-RUNTIME-OUTPUT`. Neither changes anything. You may name more steps than
these; a step that confirmed while you decided stays `confirmed`.

A reconciler can also cancel a run without undoing its open transactions:
`{"reason": "...", "skip_undo": true}` needs `transaction.reconcile`, ends them
`force_ended`, and answers `external_effects_may_continue: true`.

That cancel is refused too (HTTP 409 `WV-TXN-IN-DOUBT`) and changes nothing in two
cases: while the run is held behind `WV-TXN-RUN-OVERSIZED`, and while the run has
an open transaction and any incident in doubt is open. The second counts an
incident of a transaction that a person already ended, too. The ways past it are
decisions on the incident:

| What holds the run | The way past it |
| --- | --- |
| A transaction in doubt | Any decision on its incident; Force end if nothing else fits |
| An incident of a transaction a person already ended | Retry (`retry_safe`), which closes it |
| A step in doubt whose called run still runs | Cancel the called run, then decide |
| `WV-TXN-RUN-OVERSIZED` | Force end on that incident |

It isn't refused for a run over the fetch budget of retained runs, whose incidents
take no decision.

An incident in doubt that a cancel closes ends `resolved` with the kind
`terminate`, the cancel's actor and reason, and the cancel event's ID as its
receipt. The cancel's audit record lists the incident IDs in `closed`.

Retiring an activation that a running transaction may still need to undo a step is
refused (HTTP 409 `WV-TXN-UNDO-PINNED`) unless the request has `?force=true`, a
`reason` in its body (HTTP 422 `WV-RETIRE-REASON` without one), and the caller
holds `transaction.reconcile`; the audit records both. If that undo is needed
later, its call can't start and the transaction is in doubt for a person.

A run too large to undo its transactions is held behind one run-level incident,
`WV-TXN-RUN-OVERSIZED`; its transactions stay `open` and emit no
`transaction.in_doubt` (a subscriber sees the run's `run.transition` to
`suspended`). Force end on that incident ends each of them `force_ended` and
emits `transaction.force_ended`, as for any other
transaction.

**Several incidents.** Each resolution stores the actor, reason, kind, evidence,
time, and receipt. Independent incidents on different nodes or generations share a
run-wide suspension barrier: authenticated results that arrive meanwhile are kept,
and the run continues once, after the last blocking incident clears. An expired
overall or wait deadline can still end a suspended run; reconciliation cannot
bypass it.

**Cancel and retry requests.** Cancel takes `{"reason": "..."}` (nonblank, at most
2,000 characters), and optionally `"skip_undo": true` (see
[Transactions in doubt](#transactions-in-doubt)). Retry takes a normal start request, `{activation_id, input}`
with optional `correlation_key` and `business_key`, and requires an
`Idempotency-Key` header.

**Older operator commands.** `weave incident list RUN_ID`,
`weave incident resolve INCIDENT_ID --revision N --request FILE`,
`weave run cancel RUN_ID --reason TEXT`, and
`weave run retry RUN_ID --idempotency-key KEY --request FILE` remain available.
They do not use saved platforms: they need `--environment-url` (or
`WEAVE_ENVIRONMENT_URL`) set to the full scoped environment URL and a
`WEAVE_ACCESS_TOKEN`. They require TLS outside loopback, refuse redirects, and
print JSON without the token.

### AI agent incidents

An [AI agent step](ai-agents.md) opens incidents at three kinds of
[keys](history-and-replay.md#ai-agent-runs-in-a-history): the agent's own
(`support`), a turn's (`support#2`), and a tool call's (`support#2.1`). Read the
[agent log](ai-agents.md#agent-log) first: it shows each turn and how each call
ended.

| Key | `code` | What happened | Decisions that fit |
| --- | --- | --- | --- |
| The agent | `WV-AGENT-BUDGET` | A turn crossed the step's `maxTotalTokens` or the run's 2,000,000 tokens. The calls that turn asked for didn't run | `retry_safe` grants one forced final turn, under the next turn's key, in which the model must answer without tools (a tool call then fails the agent with `WV-AGENT-ITERATIONS`); or `terminate` |
| The agent | `WV-AGENT-ITERATIONS`, `WV-AGENT-TIMEOUT`, `WV-AGENT-TOOL-FAILED` | The agent used its turns, passed its `timeoutSeconds`, or a tool failed with `onToolError: incident` | `terminate` only; then change the workflow or its limits and start a linked retry |
| The agent | `WV-AGENT-CONVERSATION-KEY` | The conversation's key was empty, blank or drew nothing, longer than 256 characters, or not text, so the agent loaded nothing and sent no turn | `terminate` only, since a retry reads the same key; then fix the key's value in the run's input, or the step's `memory.key`, and start a linked retry |
| A turn | `WV-TASK-RETRIES-EXHAUSTED` | The turn failed for good: with a code that isn't retried, such as `LLM_MODEL_NOT_FOUND`, or after its last attempt. The incident's `origin_code` is the model's own code, such as `LLM_NO_TOOL_SUPPORT`, `LLM_CONTEXT_LIMIT` or `LLM_UNREACHABLE`, and the turn's row in the agent log shows it too | Fix the cause, then `retry_safe`, which runs the turn again with the same input within its 600 seconds; or `terminate`. `accept_reconciled_result` takes an output that fits the [turn's output](worker-protocol.md#ai-agent-turn-tasks) |
| A tool call | `WV-TASK-AMBIGUOUS` | A call of a `non_idempotent` Action may have applied: its attempt ended with an unknown outcome, or it was still running when the agent ended | Check the other system, then `accept_reconciled_result` with the Action's output, or `accept_reconciled_failure` with your evidence; or `terminate`. `retry_safe` is refused |

When the agent is still running, the model reads a reconciled call's result on
its next turn: the Action's output, or the error `WV-TASK-RECONCILED-FAILURE`.
Any other tool failure opens no incident; the model reads the error as the
call's result, unless the step sets `onToolError: incident`.

An agent whose step has an On error setting doesn't open the agent's or a
turn's incident: the setting takes the failure. A tool call that may have
applied is different. When the agent ends while such a call still runs, the
call's lease is revoked, its task waits at its own `WV-TASK-AMBIGUOUS` incident
whatever the settings say, and the agent's failure waits too. Once a person has
settled every such call, the failure goes to the On error setting, or opens its
incident at the agent's key.

## Forward migration and compatibility

This section is for administrators who apply database migrations.

Revision `0010_incidents` adds the scoped `incidents`,
`incident_resolution_receipts`, and `run_retry_links` tables. The kernel and its
accepted events stay authoritative; the new tables are projections kept in sync
in the same transaction, and no read repairs them.

- Existing active incidents are backfilled with deterministic run and key
  identities and revision 1, keeping node, generation, and code, with no invented
  actor or evidence.
- Older suspended runs without that information become `@legacy`, with unknown
  node and generation, and support only termination.
- Previously closed incidents stay in the immutable `run_events`; they are not
  reconstructed as audited resolution rows. Existing run and event JSON is
  unchanged.

The migration identity needs its normal DDL and table privileges plus explicit
catalog-only enumeration authority. Before migrating, the function owner, or an
administrator who can grant its privileges, must run:

```sql
GRANT EXECUTE ON FUNCTION public.weave_tenant_ids() TO your_migration_role;
```

Never grant this to the application role. Without it, the migration fails
clearly. It lists tenant IDs through the existing fixed-search-path
`SECURITY DEFINER` function and backfills under each tenant's forced row-level
security. It never changes role membership, membership options, business-table
policies, or the function's owner or `PUBLIC` privileges. Migration and backfill
are transactional; there is no destructive downgrade or startup repair. Follow
the [upgrade procedure](../operations/upgrades.md) before changing the running
version.

## Runs with unavailable legacy evidence

Some runs created before the current admission policy cannot be shown safely.

- **Reads.** Normal reads of such uncertain legacy runs return HTTP 409
  `WV-LEGACY-UNAVAILABLE` with a safe run ID, status, and omission metadata for
  `/state`; no fake redacted state is returned. New runs carry the server-owned
  `admission_policy: classified-v1`, which records policy provenance, never caller
  identity or authorization. Older unmarked artifacts stay compatible.
- **Cancellation still works.** It replaces only the mutable execution snapshot
  with an explicit `unavailable` terminal state, using the kernel's existing
  cancellation and revocation. The acknowledgment contains the ID, the cancelled
  status, the accepted sequence, the unavailable omissions, and
  `external_effects_may_continue`, and no activation, request, source, or
  payload. Repeating it returns the same acknowledgment. Cancellation never parses
  legacy activation, request, or artifact metadata, so malformed data cannot block
  it. Earlier history stays untouched, so replay reports incomplete evidence. An
  unavailable state cannot continue normally.
- **Deadlines still apply.** Persisted overall timeouts stay enforceable using
  database time and their issued deadline. Structurally verified signal deadlines
  can also end the run when no receipt was accepted strictly before them; an
  earlier receipt never causes unsafe continuation. A bounded structural check
  records `terminal_signals_verified`. Unverifiable artifacts support only overall
  timeout and cancellation. External effects may continue after these controls,
  and no historical payload is migrated or deleted.
- **Every access re-checks the artifact.** The pinned artifact is validated
  against the current structural and classification policy before the provenance
  marker is trusted, so the marker cannot bypass corrected admission rules.
  Invalid retained artifacts follow the unavailable, policy-block, and safe
  terminal-control paths even when an earlier build marked them.

## Next steps

- [Recorded history and offline replay](history-and-replay.md): read what
  happened before you decide.
- [Implement and operate a worker](../guides/workers.md): leases, attempts, and
  why an outcome can be uncertain.
- [Manage executions and business cases](../guides/execution-management.md):
  pause, resume, archive, and purge runs.
- [Troubleshooting](../operations/troubleshooting.md): locate the failing stage
  first.

## Troubleshooting

| What you see | Why | What to do |
| --- | --- | --- |
| HTTP 409 `WV-RUNTIME-RECONCILIATION_REQUIRED` | `retry_safe` was used for an action that is not safe to repeat, the incident is not tied to an action (only `terminate` works), a reconciled result lacks `output` or `evidence_reference`, or `accept_reconciled_failure` was used for a step without an On error setting, without `evidence_reference`, for a call, or for a transaction in doubt other than `WV-TXN-PIVOT-UNKNOWN` | Reconcile externally and use `accept_reconciled_result` with both fields, or `terminate` |
| HTTP 409 `WV-RUNTIME-RECONCILIATION_REQUIRED` on `retry_safe`, `accept_reconciled_result` or `accept_reconciled_failure` at an AI agent's own key | The agent never sent a turn, or it stopped for good, so a retry would run nothing, a result has no turn to fit, and no outcome is unknown; only a budget stop takes `retry_safe` there. The message names the decisions that apply and what to do instead | For a budget stop, use `retry_safe` for one final turn without tools, or `terminate`. Otherwise use `terminate`, fix what the message names, then start a linked retry of the run |
| HTTP 409 `WV-RUNTIME-RECONCILIATION_REQUIRED` on `retry_safe` or `accept_reconciled_result` at a call step that started no child run | The call's input failed before the call asked for a child run, so a retry would start nothing and no child result exists. The message says what to do instead | Use `terminate`, fix the call's input, then start a linked retry of the run |
| HTTP 409 `WV-INCIDENT-REVISION` | Another decision changed the incident since you read it, or its transaction changed | Read the incident again; decide only if it is still active |
| HTTP 422 `WV-TXN-RECONCILE-INCOMPLETE` | The record leaves out a step whose end isn't known | Check the steps it names and add them; see [what Mark as reconciled must name](#what-mark-as-reconciled-must-name) |
| A task incident keyed `send[2]:0` | A task failed in iteration 2 of a loop; the other iterations' results wait behind the incident | Decide it like any task incident; `retry_safe` retries only that iteration |
| An incident at `support#2` or `support#2.1` | A turn or a tool call of the AI agent step `support` failed, and the agent waits behind the incident | See [AI agent incidents](#ai-agent-incidents) |
| `WV-RUNTIME-LOOP-ITEMS`, `WV-RUNTIME-LOOP-LIMIT`, or `WV-RUNTIME-LOOP-OUTPUT` | A loop's list was not a list, was longer than `maxItems`, or its results exceeded the payload limit; see [loops at run time](compiler.md#loops-at-run-time) | Only `terminate` applies; fix the workflow and start a new run |
| HTTP 409 `WV-RUNTIME-STATE` | The incident is no longer active, or no failed task matches it | Read the run and its incidents again |
| `WV-CALL-START`, `WV-CALL-DEPTH` or `WV-CALL-INTERRUPTED` on a call step | A waiting call could not start its child, or its child was cancelled or timed out while the call stops on failure | `retry_safe` starts a new child run (the next generation of the call); `accept_reconciled_result` needs the called workflow's output (or the whole `{status, runId, output, error}` envelope when the call continues on failure) and an `evidence_reference`; `terminate` ends the run |
| HTTP 409 `WV-RUNTIME-STATE` on a call incident | The call's child run has not ended yet | Wait for the child, or cancel it, and decide again |
| HTTP 409 `WV-RUNTIME-DEADLINE` on `retry_safe` | The action's original deadline has passed | Use `terminate`, then start a linked retry of the whole run |
| HTTP 422 `WV-RUNTIME-OUTPUT` | The reconciled `output` does not match the action's pinned output schema or exceeds the payload limit, or an `output` was sent with `retry_safe` or `terminate` | Fix the output to match that schema; leave `output` out for the other decisions |
| HTTP 409 `WV-INCIDENT-RECEIPT-CONFLICT` | You reused a `receipt_id` with a different body or revision, another person used it, or another incident of the run was decided with it | Resend the original request unchanged, or generate a new `receipt_id` for a new decision |
| The run stays suspended after a resolution | Another incident is still active, or a deadline applies | List the run's incidents again and resolve each active one |
| `retry` is rejected, for example with HTTP 409 `WV-RUNTIME-STATE` | The parent run has not finished, or the start request is invalid | Wait for the run to finish, or cancel it first; check the input |
| `external_effects_may_continue: true` after cancel | Work was already sent to another system | Check that system and compensate there if needed |
| HTTP 409 `WV-LEGACY-UNAVAILABLE` | An older run's state cannot be shown safely | Cancel it if needed; replay reports its evidence as incomplete |
