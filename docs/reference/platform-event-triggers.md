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

# Platform-event triggers

A **platform-event trigger** starts a run of a workflow when a transaction in
another run ends or goes in doubt. This page lists the facts you need while you
build and run one: the `eventTrigger` field, the six events, the input a run
receives, the trigger and its start records, the limits, the codes, the
permissions, and the commands. To set one up step by step, follow
[React to a transaction](../guides/transactions.md#6-react-to-a-transaction), or
use the **Platform event** trigger in Studio
([React to a transaction in Studio](../guides/studio.md#react-to-a-transaction)).

Platform-event triggers need a platform whose language manifest lists
`flow.eventTrigger`, first in 0.1.0a19 (`weave remote capabilities` shows
`language_features`). The compiled executable doesn't list this feature, so the
feature check at publish doesn't catch it: check `language_features` before you
create a trigger. See [Language versions and features](../contracts.md#language-versions-and-features).

## The `eventTrigger` field

A workflow lets platform events start it with `spec.eventTrigger`. A trigger
then binds one of its activations to some or all of the events it declares.

| Field | Required | Meaning |
| --- | --- | --- |
| `events` | Yes | 1 to 12 unique types from [Events](#events) |
| `from` | No | 1 to 100 unique names of the source workflows whose transactions it reacts to. Omitted: any workflow except itself. A workflow reacts to its own events only when `from` names it |

The run's input is the platform event, so set `inputSchema` to
`{$ref: weave.platform-event-v1}`, a schema name the platform reserves and
supplies to every compile, or to a schema the event fits. The compiler checks
the input schema and every read of the event:

| What the compiler finds | Diagnostic |
| --- | --- |
| An input schema the event can't fill | Error `WV-COMP-TYPE_MISMATCH` at `/spec/inputSchema` |
| An input schema it can't prove the event fits | Warning `WV-COMP-UNKNOWN_COMPATIBILITY`; the run's input is checked when the run starts |
| A catalog schema of your own named `weave.platform-event-v1` | Error `WV-COMP-RESERVED_SCHEMA`, for every workflow compiled against that catalog |
| A plain read of a field the schema doesn't require (see [The event a run receives](#the-event-a-run-receives)) | Warning `WV-COMP-REFERENCE_PRESENCE`; read it with `coalesce`, or test it with `exists` first |

### Example

`examples/language/notify-team.workflow.yaml` reacts when a transaction of
`move-between-systems` goes in doubt or is undone, and builds what a team needs
to hear in one Transform step. Its declaration:

```yaml
inputSchema: {$ref: weave.platform-event-v1}
eventTrigger:
  events: [transaction.in_doubt, transaction.compensated]
  from: [move-between-systems]
```

It compiles against an empty catalog, because it calls no action. With
`.local/empty-catalog.json` holding
`{"definitions": [], "tasks": [], "adapters": [], "schemas": {}}`:

```sh
# Compile the example and print the graph and what each step reads.
weave workflow explain examples/language/notify-team.workflow.yaml --catalog .local/empty-catalog.json
```

Expected, after the digest:

```text
Resolved dependencies:
  Schema weave.platform-event-v1 sha256=c3aca992120f55f6e1ca7fb835b14a73b5fa26454567d90061658448adde9c84
Flow and source positions:
  @start (start) examples/language/notify-team.workflow.yaml:27:3
  @end (end) examples/language/notify-team.workflow.yaml:56:11
    reads /steps/summary/output
  summary (transform) examples/language/notify-team.workflow.yaml:41:7
    reads /input/transaction/business_key
    reads /input/transaction/cause/code
    reads /input/type
    reads /input/transaction/incident_id
    reads /input/transaction/run_id
    reads /input/transaction/workflow/name
    reads /input/type
```

Simulated with the [sample event](#sample-event) below, its output is:

```json
{"businessKey": "M-1042", "cause": "WV-TXN-UNDO-STUCK", "event": "transaction.in_doubt", "incident": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", "sourceRun": "0d9e8f7a-6b5c-4d3e-8f1a-2b3c4d5e6f70", "sourceWorkflow": "move-between-systems", "urgent": true}
```

A `transaction.compensated` event without a cause, an incident, or a business
key gives `""` for each of them and `"urgent": false`.

## Events

Weave sends one event each time a transaction reaches one of these states. A
transaction inside a Loop over items sends its own events, once per item.

| Event type | Sent when the transaction |
| --- | --- |
| `transaction.completed` | Went through: every step finished and its reservations were confirmed |
| `transaction.compensated` | Was undone, and the work of at least one step was reversed |
| `transaction.cancelled` | Was undone with nothing to reverse: only reservations were released, or nothing had gone through |
| `transaction.in_doubt` | Is in doubt and waits for a person's decision. A transaction that stays in doubt behind another of its incidents sends this event again, with that `incident_id` |
| `transaction.reconciled` | Was marked as reconciled by a person |
| `transaction.force_ended` | Was ended by force: by a person's Force end, or when a reconciler canceled the run without undoing it |

- **Test runs start nothing.** Events of a run from a test activation are
  offered to no trigger.
- **Each event is sent once.** Its ID comes from the run, the transaction, its
  state, and its revision, so a retried write never sends it twice.
- **Subscriptions receive the same events.** An
  [integration event subscription](integration-events.md#what-weave-sends)
  can deliver them to another system.

## The event a run receives

A run that a trigger starts receives the event as its input, in the shape of
the `weave.platform-event-v1` schema. It carries identifiers, states, and codes,
and never a step's input or output.

| Field | In every event | Meaning |
| --- | --- | --- |
| `version` | Yes | `weave/platform-event-v1` |
| `event_id` | Yes | The event's UUID |
| `type` | Yes | One of the six [event types](#events) |
| `emitted_at` | Yes | When the transaction reached the state, with its UTC offset |
| `transaction/workflow/name`, `transaction/workflow/version` | Yes | The source workflow and its version |
| `transaction/run_id` | Yes | The source run's UUID |
| `transaction/instance_key` | Yes | The transaction step's instance key, which keeps a loop's indexes |
| `transaction/business_key` | Yes, may be `null` | The transaction's business key, 1 to 200 characters. `null` when the transaction has none, or when the key reads an input marked secret |
| `transaction/state` | Yes | The state the event type names, such as `in_doubt` |
| `transaction/cause` | No | Why the transaction left its normal path: `code`, and when known the `step` and that step's own `origin_code` |
| `transaction/steps/done`, `undone`, `pending` | Yes, may be empty | The steps that went through, the ones undone or released, and the ones still waiting, at most 1,000 in each list. Each entry has `step`, `instance_key`, and `how` (`reserve`, `compensate`, or `irreversible`); waiting work in a phase also has `phase` (`confirm`, `cancel`, or `undo`) and, once tried, `attempts`. The schema doesn't require the lists, so a plain read of one warns `WV-COMP-REFERENCE_PRESENCE` |
| `transaction/incident_id` | No | The incident that holds a transaction in doubt; only in `transaction.in_doubt` |
| `transaction/test` | Yes | Whether the source run was a test run; always `false` in a run a trigger started |

The started run runs as the trigger's owner (`principal_id`), takes the
transaction's business key as its own, and shows the origin **Platform event**
(`event`). Its input is checked against the workflow's input schema when it
starts.

### Sample event

A `transaction.in_doubt` event of `move-between-systems`, whose undo of `add`
is stuck:

```json
{"version": "weave/platform-event-v1",
 "event_id": "5f0c2d8e-3b1a-4e6f-9c2d-7a8b9c0d1e2f",
 "type": "transaction.in_doubt",
 "emitted_at": "2026-01-01T09:30:00Z",
 "transaction": {
   "workflow": {"name": "move-between-systems", "version": "1.0.0"},
   "run_id": "0d9e8f7a-6b5c-4d3e-8f1a-2b3c4d5e6f70",
   "instance_key": "move",
   "business_key": "M-1042",
   "state": "in_doubt",
   "cause": {"code": "WV-TXN-UNDO-STUCK", "step": "add", "origin_code": "UNAVAILABLE"},
   "steps": {
     "done": [{"step": "hold", "instance_key": "hold", "how": "reserve"}],
     "undone": [],
     "pending": [{"step": "add", "instance_key": "add", "how": "compensate", "phase": "undo", "attempts": 10}]
   },
   "incident_id": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
   "test": false
 }}
```

## Triggers

### Create request

`weave triggers events create --request FILE` sends this body:

| Field | Required | Meaning |
| --- | --- | --- |
| `name` | Yes | A resource name, unique among the environment's enabled triggers |
| `activation_id` | Yes | The activation whose workflow starts. It must not be retired or a test activation, and it must pass the readiness checks a run start makes |
| `events` | Yes | 1 to 12 unique event types, all of them declared by the version's `eventTrigger` |
| `source_workflows` | No | 1 to 100 unique source workflow names, all of them in the version's `from` when it has one. It can name the workflow itself only when `from` does. Omitted: the version's `from`, or any workflow except itself when it has none |
| `may_reconcile` | No (default `false`) | Lets the trigger's runs resolve their transaction once workflows can resolve transactions; until then it has no effect. Setting it needs `transaction.reconcile` |

```json
{"name": "notify-on-doubt", "activation_id": "<activation id>",
 "events": ["transaction.in_doubt"], "source_workflows": ["move-between-systems"]}
```

### The trigger

Create, read, list, retarget, and disable (stop) answer with the trigger: the
request's fields, with `source_workflows` as the trigger applies them, and
these:

| Field | Meaning |
| --- | --- |
| `id` | The trigger's UUID |
| `workflow_name` | The bound activation's workflow |
| `principal_id` | Whose authority starts each run: the person who created the trigger or last moved it |
| `revision` | 1 when created, and one more for each retarget and for the stop. A read sends it as the `ETag` |
| `disabled` | `true` once the trigger is stopped; it never starts again |
| `created_at` | When it was created |

A trigger's events and sources never change. Reacting to other events takes a
new trigger; stop the old one first if it should no longer start runs. When you activate a new version of the
workflow, move the trigger to it with a retarget: the trigger keeps its events,
sources, and start records, and its later runs, including starts already
requested, run the new version as the person who moved it.

### Start records

Each event offered to a trigger leaves one start record, which
`weave triggers events starts ID` lists newest first. It never holds the
event's values.

| Field | Meaning |
| --- | --- |
| `id`, `trigger_id` | The record and its trigger |
| `event_id`, `event_type`, `source_run_id` | The event and the run whose transaction sent it |
| `root_event_id` | The event that began this chain of reactions; the event itself for a first reaction |
| `depth` | The started run's place in the chain: 1 for a run started by an event of a run that no event started |
| `status` | `requested` (waiting to start), `started`, `rejected`, or `skipped` |
| `code` | Why a `rejected` or `skipped` start started nothing; see [Codes](#codes) |
| `cause` | For `WV-TRIGGER-START`, the refusal's own code, such as `WV-FORBIDDEN` |
| `run_id` | The run it started; present exactly when `status` is `started` |
| `requested_at`, `started_at` | When the start was requested, and when its run started |

A refused start never suspends a run or opens an incident. The metric
`weave.event_starts` counts starts by outcome: `ok`, `rejected`, and `blocked`
for skipped ones.

Purging a source run removes the events it stored for triggers and the start
records that no longer name a kept run. A purge is refused with
`409 WV-RUN-PURGE-BLOCKED` while one of the run's events still has a start
waiting to run; see
[Permanently delete an archived run](../guides/execution-management.md#5-permanently-delete-an-archived-run).

## Limits

| Limit | Value | Past it |
| --- | --- | --- |
| Enabled triggers per environment | 64 | Create answers `409 WV-TRIGGER-LIMIT` |
| Event types in `eventTrigger` or a trigger | 1 to 12, unique | The definition or the request is invalid |
| Source workflow names in `from` or a trigger | 1 to 100, unique | The definition or the request is invalid |
| Depth of a chain of reactions | 3 | Events of a run three reactions deep start nothing (`WV-TRIGGER-EVENT-DEPTH`) |
| Starts per chain | 64 | Further starts are skipped (`WV-TRIGGER-CHAIN-BUDGET`) |
| Time for a start to begin its run | 24 hours after the event | The start is rejected (`WV-TRIGGER-START-EXPIRED`) |
| Triggers or start records per page | 1 to 100 (`--limit`), 50 by default | Read the next page with `--cursor` |

A reaction whose own transaction sends events can start more reactions, so
these rules bound each chain:

- **Depth.** A run that a platform event started is one reaction deep; a run it
  calls, or a retry of it, stays at that depth.
- **Budget.** A chain makes at most 64 starts in all. The budget belongs to the
  event that began the chain, so a run that sends E transaction events begins E
  chains and can cause up to 64 × E starts. A start counts while it waits and once it started its run. When an
  event would pass the budget, the triggers with the lowest IDs get the starts
  left and the rest are skipped.
- **Outside systems.** A reaction whose effect comes back through another
  system, as a webhook or a broker message, starts a new chain at depth 0 with a
  new budget.
- **Held starts.** A start the platform can't accept yet (a spent quota, a busy
  lock, capacity) keeps its place in the budget and is tried again for up to 24
  hours. While it waits, later events of the chain may be skipped once all 64
  places are taken, and a chain whose held starts expire can end with fewer than
  64 runs.

## Codes

| Code | Where | Meaning | What to do |
| --- | --- | --- | --- |
| `WV-TRIGGER-EVENTS` | `422` from create | The request asks for an event or a source workflow the version doesn't declare, or names the workflow itself when its `from` is omitted | Ask only for what `eventTrigger` declares, or publish a version that declares it |
| `WV-TRIGGER-LIMIT` | `409` from create | The environment already has 64 enabled triggers | Stop a trigger first |
| `WV-TRIGGER-CONFLICT` | `409` from create | Another enabled trigger has the name | Choose another name, or stop the other trigger |
| `WV-TRIGGER-SCHEMA-CHANGED` | `409` from retarget | The new version doesn't declare the trigger's events and sources | Create a new trigger for that version |
| `WV-TRIGGER-WORKFLOW` | `409` from retarget | The new activation belongs to another workflow | Retarget only to a version of the same workflow |
| `WV-TRIGGER-DISABLED` | `409` from retarget; a `skipped` start | The trigger is stopped: it can't move, and a start it requested before the stop starts nothing | Create a new trigger |
| `WV-TRIGGER-START` | A `rejected` start | The run couldn't start. `cause` says why: `WV-FORBIDDEN` (the owner lost `run.start` or `run.read`, or was deactivated), `WV-READINESS` (the activation was retired), or `WV-RUNTIME-INPUT` (the event doesn't fit the input schema), among others | Fix the cause; a retarget by someone who holds the capabilities makes them the owner |
| `WV-TRIGGER-EVENT-DEPTH` | A `skipped` start | The source run was three reactions deep | Nothing: the chain ends here by design |
| `WV-TRIGGER-CHAIN-BUDGET` | A `skipped` start | The chain already had 64 runs started or waiting to start | Check the chain for a loop of reactions |
| `WV-TRIGGER-START-EXPIRED` | A `rejected` start | The platform couldn't start the run within a day of the event | Check the project's quota and capacity |
| `WV-REVISION` | `409` from retarget or stop | The trigger changed since you read the revision you sent | Read the trigger again, then decide |
| `WV-ETAG` | `422` from retarget or stop | A retarget without `If-Match`, or a malformed `If-Match` | Send the revision the read answered |
| `WV-NOT-FOUND` | `404` | No such trigger, or a retarget to a test activation or one in another environment | Check the ID and the environment |

## Permissions

| What you do | Capabilities | Roles that grant them |
| --- | --- | --- |
| Create a trigger | `trigger.manage`, `run.start`, and `run.read`; also `transaction.reconcile` with `may_reconcile` | All three: `deployer` (`trigger.manage`), `operator` (`run.start`), and `viewer` (`run.read`); with `may_reconcile`, also `transaction_reconciler` |
| List or read triggers | `trigger.manage` | `deployer` |
| Stop a trigger | `trigger.manage` | `deployer` |
| Move a trigger to another version | Every capability creating it needs, as for create | As for create |
| Read a trigger's start records | `trigger.manage` and `run.read` | `deployer` and `viewer` |

Each run starts as the trigger's owner, who must still hold `run.start` and
`run.read` when the run starts. A stop works even when the project's quota is
spent, and no run starts after it returns. The audit records
`event_trigger.create`, `event_trigger.retarget`, and `event_trigger.disable`
with identities only. [People and access](../guides/people-and-access.md)
lists every role.

## Commands and API operations

Every command prints JSON and chooses its platform and workspace as other
remote commands do; see
[how remote commands choose a platform](../guides/connect-to-api.md#how-remote-commands-choose-a-platform).
The paths start with
`/api/v1/tenants/{tenant}/projects/{project}/environments/{environment}`.

| Command | Operation | Method and path | Notes |
| --- | --- | --- | --- |
| `weave triggers events create --request FILE` | `event_triggers.create` | `POST …/event-triggers` | Answers `201` with the trigger |
| `weave triggers events list` | `event_triggers.list` | `GET …/event-triggers` | `--limit` and `--cursor` |
| `weave triggers events read ID` | `event_triggers.read` | `GET …/event-triggers/{identifier}` | Sends the revision as the `ETag` |
| `weave triggers events disable ID` | `event_triggers.disable` | `POST …/event-triggers/{identifier}/disable` | `--revision N` sends `If-Match`, so the stop applies only to that revision |
| `weave triggers events retarget ID --request FILE --revision N` | `event_triggers.retarget` | `POST …/event-triggers/{identifier}/retarget` | The body is `{"activation_id": "<the new activation's ID>"}`; `If-Match` is required |
| `weave triggers events starts ID` | `event_triggers.starts` | `GET …/event-triggers/{identifier}/starts` | Newest first; `--limit` and `--cursor` |

`weave triggers events --help` lists the same commands:

```text
Commands:
  create    event_triggers.create: trigger.manage
  disable   event_triggers.disable: trigger.manage
  list      event_triggers.list: trigger.manage
  read      event_triggers.read: trigger.manage
  retarget  event_triggers.retarget: trigger.manage and run.start and...
  starts    event_triggers.starts: trigger.manage
```

The API reference has the
[operation inventory](api.md#operation-inventory) and the rules for
[moving a trigger to another version](api.md#move-a-trigger-to-another-version).

## See also

[React to a transaction](../guides/transactions.md#6-react-to-a-transaction) ·
[Integration events](integration-events.md) ·
[Definition contracts](../contracts.md#workflow-spec) ·
[Incident operations](incident-operations.md#transactions-in-doubt)
