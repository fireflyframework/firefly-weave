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

# Upgrade a platform safely

Use this page to move a running Weave platform to a new server artifact: migrate
its database, check that retained work is still supported, and reopen traffic
only after a real run succeeds. It is written for operators. You need a
maintenance window, a verified recovery copy of the database, explicit migration
credentials, and the exact new artifact. Plan for the downtime of your slowest
step, usually the backup.

**Starting an API never migrates its database.** Weave uses explicit forward
migrations, and it checks persisted requirements before it admits
effect-producing work. Both Alembic's revision and Weave's own schema marker
must match the installed artifact. Installing or upgrading the CLI, Studio, or
the desktop app never migrates a platform.

| Version | Schema revision | What the upgrade involves |
| --- | --- | --- |
| alpha4 | `0021_operations` | Earlier baseline |
| alpha5 | `0025_run_lifecycle` | New migrations for human tasks, email, run filters, and execution lifecycle state |
| alpha6 | `0025_run_lifecycle` | macOS packaging correction; no new migration |
| alpha7 | `0025_run_lifecycle` | No new migration; adds optional server settings for [published sign-in](#after-the-upgrade-clients-and-sign-in) and the executor `build` field, whose default `image` keeps existing executor configuration valid |
| alpha8 | `0028_files` | Adds decision-table artifacts, separate Weave AI configuration, file metadata/chunks/retention, and new scoped file and assistant roles. Existing grants do not automatically gain these roles. |
| alpha9 | `0028_files` | No new schema migration. Adds guided AI configuration and renewable worker OAuth2 authentication. |
| alpha10 | `0028_files` | No new schema migration. Restores Weave AI access through the Studio host; explicit selection supersedes pending canvas fitting, and initial empty fields no longer steal focus. |
| alpha11 | `0028_files` | Studio AI setup wizards and explicit same-execution shared AI context; no server behavior or schema change. Updating the local Studio host and assets does not require redeploying an alpha10 server. |
| alpha12 | `0030_worker_presence` | Adds scoped deployment Operations persistence, runner fencing and reconciliation, and worker presence/drain state. Explicitly migrate the server before using Operations; new roles are never granted automatically. Provider credentials stay on separately operated runners. |
| alpha13 | `0030_worker_presence` | No new schema migration. Workers retry explicit capacity rejections while they read task context or credentials, and an Agentic preparation timeout before provider execution counts as not started. Upgrade the Agentic and Files workers to 0.1.5 together with the server. |
| alpha14 | `0030_worker_presence` | No new schema migration. Adds the detached Docker development platform (`weave platform up`); existing foreground installations keep working and are never converted. The Agentic and Files workers 0.1.6 pin this server version. |
| alpha15 | `0030_worker_presence` | No new schema migration and no role change. Upgrade CLIs and SDKs together with the server, review native executor `capacity` and the legacy private-network settings before restarting, and finish runs that use text templates before any rollback to alpha14; see [what changes in alpha15](#what-changes-in-alpha15). The Agentic and Files workers 0.1.7 pin this server version. |
| alpha16 | `0033_language_workflow_calls` | Three new migrations, no role change. `0031_operations_key_collation` only replaces two internal accounting functions. `0032_operations_facts` adds [scoped operational fact storage](#operational-fact-storage) with a bounded historical backfill; it holds its locks until it commits (17 s for 10,000 retained runs and 32 s for 50,000 in a rehearsal), so stop every writer first. `0033_language_workflow_calls` adds two empty tables and takes well under a second whatever the number of retained runs (under 0.15 s in every measurement on 10,000 and 50,000 runs). Explicitly migrate the server before restarting it. Upgrade CLIs and SDKs together with the server, upgrade the server before its deployment runners, and finish or cancel runs that use loops or call other workflows before any rollback; see [what changes in alpha16](#what-changes-in-alpha16). `weave platform up --username` grants new local accounts the local owner roles (developer, deployer, operator, viewer, task_participant, tenant_admin, lumi_manager, execution_manager, worker_operator, deployment_reader, deployment_planner, deployment_approver, deployment_operator); existing accounts keep their roles until `weave platform user grant` adds more. `weave platform user` is now a command group; `weave platform user --username` works as before. The Agentic and Files workers 0.1.8 pin this server version. |
| alpha17 | `0038_operations_statistics` | Five new migrations and one new role; see [what changes in alpha17](#what-changes-in-alpha17) for the measured upgrade times. `0034_operations_change_requests` adds the empty `deployment_change_requests` table and two nullable columns on `deployment_plans` (who made a plan, and the change request it was made for); `0035_principal_idempotency` adds the empty `principal_idempotency` table, so a repeated `Idempotency-Key` on principal creation answers the principal it created, in its current state, for seven days; the next keyed creation by the same administrator removes older keys. These two take constant time. Every existing target now needs a second approver: plans made before the upgrade must be planned again on such targets, and an environment manager can turn the rule off per target; see [change request compatibility](#change-request-compatibility). Upgrade the server first, then its deployment runners: an upgraded runner registers adapter version 2, which an earlier server refuses. `0036_editor_studio_documents` adds the empty `studio_documents` table (a platform draft's canvas and test data, the latest two revisions of each), its tenant policy and its usage accounting; it takes well under a second. Explicitly migrate the server before restarting it, and upgrade Studio together with the server: Studio saves a platform draft's canvas and test data through the new `studio_documents` operations. `0037_language_transactions` adds the empty `run_transactions` and `worker_release_awareness` tables, a `settlement` column on task and call rows, an `effect` column on call rows, a `transaction_aware` column on task leases and a `transaction_state` column on run facts; every new column has a constant default or none, and the checks on two of them apply to new rows only, so adding them changes only the catalog. The upgrade still reads `task_intents` once to build two partial indexes, and task writes wait while they build. The upgrade took 0.07 s with 10,000 and 0.07 s with 50,000 retained runs. Purge refuses a run whose transaction is not settled. It adds the `transaction_reconciler` role, which no existing account gains. Workers that send `worker` on their claims must send the release they registered with. `0038_operations_statistics` adds three empty tables for [run metrics](metrics.md) (statistics buckets, capacity samples and rollup cursors) and the functions that count and add their duration histograms; it takes constant time and backfills nothing, so figures start at the upgrade. The environment summary gains an optional `runs_24h` section, and the `run_statistics.series`, `.workflows` and `.steps` reads need `status.read`. The Agentic and Files workers 0.1.9 pin this server version. |
| alpha18 | `0040_editor_step_tests` | Two new migrations and one new role; see [what changes in alpha18](#what-changes-in-alpha18) for the upgrade order and what to check. `0040_editor_step_tests` adds a `test` column (constant default `false`) to workflow versions and activations, two partial indexes for normal reads, the empty `test_activation_details` and `environment_test_policies` tables with their row-level security, the `weave_purge_test_activation` function and the `step_tester` role (capability `step.test`, which grants nothing else). The new columns cost nothing toward usage while they hold their default, and nothing is backfilled; the indexes are built once over the version and activation tables, so writes to them wait while they build. No existing account gains the role; `weave platform up` gives it to the local owner in the demo environment only and turns that environment's test calls on, while every other environment keeps them off until an administrator saves its test policy. Bindable connection items now name an HTTP connection's origin in their existing `endpoint_origin` field, and any request may carry `X-Weave-Principal` (a mismatch answers 409 `WV-PRINCIPAL-CHANGED`); older clients are unaffected by both. A failed test of a `weave-http@2` connection now answers with a `reason`, which an earlier CLI or SDK refuses with `WV-WIRE`. Step error handling (`flow.onError`) adds no migration: it uses the existing `handled_errors` run-fact column and the task status `handled`. Upgrade clients with the server: an older client refuses the `accept_reconciled_failure` resolution kind. `0039_transactions_reserve` adds a column with no default to `run_transactions` (the latest in-doubt incident of each transaction) and one with a constant default to the internal control context, lets the app update a task's payload (a retried undo gets a new deadline), lets settlement work spend a run's control reserve, and counts transactions in doubt and undoing in the compatibility inventory; it changes only the catalog and function definitions, so it takes constant time. Explicitly migrate the server before restarting it. This version runs workflow transactions (it lists `flow.transaction`): upgrade CLIs, SDKs and Studio together with the server, because older clients refuse the `transaction.*` event types and the run-view step kind `transaction`, and finish or cancel runs that use transactions, step error handling or AI agent steps before any rollback, because alpha17 lists none of `flow.transaction`, `flow.onError` and `ai.agent` and leaves such runs waiting. A client of this release stores credentials with the time their tokens were obtained, which an earlier client cannot read: it reports `WV-AUTH-STORE` until `weave auth login` signs in again. Kubernetes deployment runners of this release register adapter version 2, so they take scale-downs, which remove exactly the reviewed pods, and restart jobs (`restart_workers`). Upgrade the server first, then grant each Kubernetes runner `get`, `list` and `patch` on its worker pods, then upgrade the runner; without that grant every scale-down it takes fails before any change. The runner image now includes kubectl v1.37.2, pinned by checksum, and `deploy/kubernetes/worker.yaml` gains the `__WEAVE_WORKER_CONFIGURATION__` placeholder for the `firefly.weave/configuration` annotation, which the runner compares with its policy. A local platform still has [no in-place upgrade](#a-local-platform-has-no-in-place-upgrade); set up this release in a new directory, whose `weave platform up` lets the API accept the sign-in clients of up to eight local cluster targets, so connecting a cluster later never restarts the API. AI readiness and AI setup's **Publish** now need the Agentic worker's model turn task (`weave-agentic.turn`): upgrade the Agentic worker to 0.1.10 together with the server, or AI readiness reports `worker_missing` and Publish answers 422 `WV-AI-WORKER-MISSING`. The Agentic and Files workers 0.1.10 pin this server version. |
| alpha19 | `0042_operations_alerts` | Two new migrations and one new role; see [what changes in alpha19](#what-changes-in-alpha19) for the measured upgrade times and what to check. `0041_language_event_triggers` adds the platform-event trigger tables and builds the platform task index, which reads `task_intents` under a SHARE lock, so writes to it wait for the build: 0.004 s at 10,000 retained runs and 0.027 s at 50,000 with one task per run, in the repository's benchmark. In a rehearsal, the whole migration took 0.12 s at 10,000 and 0.10 s at 50,000 retained runs. Its two new run columns cost nothing while a run is in no chain, and nothing is backfilled. Before you upgrade, rename any catalog schema of your own named `weave.platform-event-v1`: the name is now the platform's, and while a catalog has its own schema under it, compiles against that catalog fail with `WV-COMP-RESERVED_SCHEMA`. `0042_operations_alerts` adds empty tables for alert rules and their state, alerts and their history, email channels, outside recipients' opt-ins, each person's own alert address, a per-tenant key that hashes addresses in audit records, notifications and their messages, alert settings, installed presets, and the evaluator's schedule, all with row-level security, plus the `weave_alert_tenants` function for the scheduler. Of the existing tables it changes only `role_bindings`: it adds the role check again, which reads every grant once, and a trigger that forgets a person's alert address once they hold no role in the tenant other than the machine roles `worker` and `deployment_runner`. In the same rehearsal, with 10,000 grants, it took 0.22 s at 10,000 and 0.18 s at 50,000 retained runs. The `alert_manager` role (`alert.read`, `alert.manage`) grants nothing else, and no existing account gains it; `weave platform up` gives the local owner `alert_manager` and `email_sender`, so the owner can set up alert email. After the upgrade, the scheduler installs the rule "A platform component is degraded" in every environment once; deleting it doesn't bring it back. Health's `alert_evaluator` component, which earlier releases list as `disabled`, now runs wherever the scheduler runs. Explicitly migrate the server before restarting it. Upgrade CLIs and SDKs with the server: run views gain the origin `event`, and the environment summary gains an `alerts` section and the attention kind `alert`, which earlier clients refuse with `502 WV-WIRE`. Integration events gain the type `alert.transition`, which older subscribers never receive unless they subscribe to it. Workers built with this SDK and the operations runner keep claiming while the API restarts, and workers that local operations deploy start again when they stop on their own. The Agentic and Files workers 0.1.11 pin this server version. |
| alpha20 | `0050_usage_charge_per_statement` | Eight new migrations and one new role. `0043_operations_logs` adds the empty `execution_logs` and `execution_log_days` tables for [run logs](observability.md#run-logs), with row-level security, three indexes and a foreign key to `runs`; nothing is backfilled and neither table counts toward usage. Of the existing tables it changes only `role_bindings`: it adds the role check again with the same roles, which reads every grant once. The `worker` role gains `task.log`, so existing workers may write log entries about the tasks they hold without a new grant. `runs.logs` now answers instead of `501 WV-UNAVAILABLE`, and the new `execution_logs.list` reads entries across runs. Explicitly migrate the server before restarting it. Upgrade CLIs and SDKs with the server: `operations_retention.read` gains the record `execution_logs`, which earlier clients refuse with `502 WV-WIRE`. Workers built with this SDK send `task_log()` entries to `/tasks/logs`; against an earlier server those sends fail, the entries count as dropped, and the tasks run as before. `0044_editor_trigger_retarget` adds a `revision` to webhooks, Kafka triggers, app event sources and email sources so they can move to a new version of their workflow; see [trigger revisions and retarget](#trigger-revisions-and-retarget) for what changes and what to check. `0045_ai_agent_conversations` adds the empty `agent_conversations` and `agent_memory_loads` tables for AI agents' conversation memory, with row-level security. `0046_operations_log_requests` adds the empty `deployment_log_requests` and `deployment_log_snapshots` tables for [container logs](observability.md#container-logs), with row-level security; nothing is backfilled, neither table counts toward usage, and the operations loop deletes each request and its snapshot an hour after it was made. Of the existing tables it changes only `role_bindings`: it adds the role check again with the new `deployment_log_reader` role (`deployment_log.read`, which grants nothing else), which reads every grant once. No existing account gains the role; `weave platform up` gives it to the local owner. Deployment targets and runner policies gain the capability `read_logs`, which earlier runners and clients refuse: upgrade the server first, then the runners and CLIs. A local-docker target gains `read_logs` on the next `weave platform up`; for any other target, add `read_logs` to the target and its runner's policy, and give a Kubernetes runner `get` on `pods/log` in its workers namespace. A runner of this release whose target lacks `read_logs` registers without it and keeps running its jobs. `0047_event_trigger_purge` makes a purge also remove what the run's platform events left for event triggers: the stored event and the trigger start records that no longer name a kept run. A start record of a kept run stays, with its event emptied, until you purge that run. The upgrade removes the same rows once for the runs you purged before it, except an event whose trigger start is still waiting to run. It adds two indexes, on `event_trigger_payloads(source_run_id)` and `event_trigger_starts(event_id)`, and a purge now answers `409 WV-RUN-PURGE-BLOCKED` while one of the run's events has a trigger start still waiting to run. Such a start runs or expires within a day. `0048_operations_step_fact_keys` adds a partial index on `step_facts` that holds only agent and transaction phase keys, which the agent log reads as key ranges instead of every fact of the step in the run. `0049_unsettled_transactions` adds a partial index on `run_transactions` that holds only the unsettled records. The operations loop uses it to find the records it repairs. Transactions in loops now send their events, so triggers start for them. See [records of transactions in loops](#records-of-transactions-in-loops) for what to check before the upgrade and what the server repairs after it. A transaction in doubt behind more than one incident can now be decided, and a reconciliation that leaves a step out is refused with `WV-TXN-RECONCILE-INCOMPLETE`; see [transactions with more than one incident](#transactions-with-more-than-one-incident). `0050_usage_charge_per_statement` charges the usage of `step_instances` and `step_facts` once per statement instead of once per row; no row or counter changes. The usage charged and the refusals stay the same, except that a write whose rows both grow and shrink is checked against the usage limit with its net total. An update that changes a step row's key is charged as the row deleted under its old key and inserted under its new one, and releases an allocation kept under the old key, which the row charge left in place. Each index build takes a SHARE lock that lasts until the upgrade commits, so writes to the locked table wait, and an API change that waits more than 250 ms answers `429 WV-OPERATION-CAPACITY`. `0047`'s two builds lock the trigger tables, so platform events offered to triggers and trigger starts wait. `0048`'s build locks `step_facts`, so step fact writes and the run transitions that make them wait. `0049`'s build locks `run_transactions`, so transaction record writes and the run transitions that make them wait. `0050` replaces the triggers of `step_instances` and `step_facts`, which locks both tables against reads and writes until the upgrade commits, so step reads and writes and the run transitions that make them wait. In each project that holds rows of runs purged before the upgrade, `0047` also holds the project's operations lock until the upgrade commits, so every change in that project waits. On a copy with 50,000 retained runs and 1,000,000 step facts, `0047` took 0.13 s and `0048` 0.39 s, and the new index used 14 MB; `0048`'s time grows about 0.4 s per million step facts. `0049`'s index took 0.05 s to build over 400,000 transaction records, 500 of them unsettled, and used 48 kB. On a copy with 1,000,000 step facts and 200,000 step instances, `0050` took 0.15 to 0.32 s. Rows left by earlier purges make `0047` take longer, and its time grows faster than their number: it took 3 s with 5,800 such rows from 1,200 events, and 2 minutes with 58,000 rows from 12,000 events. |

![Schema, compatibility and execution acceptance gates](../diagrams/operations-upgrade.svg)

Read the three gates from top to bottom. Each left card says what to verify; the
card on its right says what to do when it fails. A completed migration passes
only the first gate: retained requirements and a real authorized run still need
evidence before you reopen writers.

[Open diagram at full size](../diagrams/operations-upgrade.svg)

## A local platform has no in-place upgrade

**A local platform from `weave platform` has no in-place upgrade.** It records
the CLI version and the checkout that created it. Every `weave platform`
command refuses another version with `Use this installation's original
directory and matching CLI version.`, and a modified checkout with `The source
checkout has changed. Restore its original content before resuming this
installation.` Keep using the CLI and checkout that created it, or clone the new
release into a new directory and run `weave platform setup` there. That creates
a separate installation with its own data. The rest of this page applies to the
[manual local installation](../guides/standalone.md) and to deployments.

## Understand the upgrade boundary

An upgrade has three independent checks:

1. **Schema.** The new artifact can read the database schema.
2. **Retained requirements.** Its installed capabilities satisfy every retained
   execution requirement. Workflows may still reference an older admitted worker
   release or connector version that the new deployment must keep supporting.
3. **Execution.** Real work runs successfully after the restart.

A completed migration proves only the first. Use a maintenance window for the
whole procedure. The local walkthrough can rehearse these steps, but its guarded
restore helper is not a production backup system. For production, use a verified
environment-specific backup and restore procedure, and account for external
effects that happened after the backup.

## Prepare the upgrade

1. **Record what runs today.** Note the running wheel hash, dependency lock,
   image identities, schema revision, and private configuration locations. Keep
   the previous artifact.
2. **Stop every writer.** Inventory APIs with schedulers, native executors,
   remote workers, provider dispatchers, broker consumers, and outbox
   dispatchers. Stop admission and fence them before database maintenance. For
   the manual local installation, follow
   [step 1 of backup and restore](backup-restore.md#1-stop-and-fence-all-source-writers);
   on Kubernetes, [maintain the deployment deliberately](kubernetes.md#8-maintain-the-deployment-deliberately).
3. **Make a recoverable copy.** For the owned standalone installation, follow
   [backup and restore](backup-restore.md). For other deployments, use the
   environment-specific verified recovery procedure. Preserve the source database
   and external effect receipts.
4. **Rehearse.** Install the exact new artifact in a separate environment and
   rehearse the migration against a restored copy, with the same connector
   packages and operational policy as the target deployment.
5. **Provide explicit migration authority.** Runtime application and scheduler
   credentials are separate nonowner identities and cannot replace it. The
   operations migration provisions narrowly privileged function ownership and
   rejects an unrecognized or privileged existing owner role.

Never run mixed schema versions against the same mutable database. The server
performs exact schema checks, not rolling schema negotiation.

## Apply packaged migrations

Run this stage in the operator terminal while writers are stopped. Select the new
installed interpreter, not whichever `python` or source checkout happens to be on
`PATH`. On a restored local rehearsal, the target URLs are in that attempt's
`target.env`; the original `runtime.env` still refers to the fenced source.
Confirm which database you selected before you migrate.

Load `WEAVE_MIGRATION_DATABASE_URL` from protected deployment configuration;
never print it or pass it to runtime containers. Then run:

```sh
# Apply the packaged migrations with the new artifact's own interpreter.
"$WEAVE_PYTHON" -I -m firefly_weave.persistence.migrations
```

Expected: `Weave schema is current`, printed only after both schema markers were
checked. `WEAVE_PYTHON` is the Python executable of the new installed
environment; `"$WEAVE_PYTHON" -I -m firefly_weave.cli.main admin migrate` runs
the same migration. Without `WEAVE_MIGRATION_DATABASE_URL`, or on any failure,
the command stops with `Migration failed; verify PostgreSQL connectivity and
schema compatibility`.

If you lower operational quotas at the initial migration, supply the same
`WEAVE_OPERATIONS_POLICY` JSON to the migration and to every runtime process.

**Migrations are transactional and serialized.** Investigate a failure against
the retained database and protected logs; never change version rows to bypass
it. Destructive downgrades are unsupported. Returning to an older runtime needs a
compatible, separately restored database and reconciliation of any external
effects since its backup.

**The operational policy has a persisted fingerprint.** Every replica must use
the same policy as the database. Rerunning an already-current migration is not a
policy update, and this release has no in-place policy-change operation: a
mismatch leaves the runtime restricted. Never rewrite the fingerprint or counters
by hand to force readiness.

## Run list and timeline compatibility

The server now serves run summaries and step timelines. `runs.list` changes its
default to `started_desc`, with `started_asc` and `updated_desc` also available.
Clients that continue a legacy v1 cursor must send `order=id` and retain its
original filters. New filters bind ID cursors to the normalized query; time
orders use v2 cursors. Restart pagination after changing filters or order.
The `weave runs list` command does not send `order=id` yet, so it cannot
continue a cursor saved before the upgrade; start such a listing again.

`runs.list` also changes how it reads requests:

- It accepts the run summary filters and leaves out test runs unless the
  request sends `include_test=true`.
- It rejects unknown query parameters with `422 WV-VALIDATION`; the earlier
  route ignored them.
- A `limit` outside 1 to 100 answers `422 WV-VALIDATION` instead of
  `422 WV-PAGE`.
- An older server reads only `limit`, `cursor`, `business_key`,
  `correlation_key`, a single `status` and `include_archived`. It ignores the
  other filters, and it keeps only the last of several `status` values. Upgrade
  servers before relying on the new filters.

The Python SDK's `list_runs` takes either a `query` or the keyword filters;
passing both raises `ValueError` instead of silently dropping the keywords.

Request telemetry records an authorized `501 WV-UNAVAILABLE` answer, such as
`runs.logs`, with the status `unavailable` instead of `failed`. Alerts that
count `weave.requests` with `status=failed` no longer include these answers.

The update-time order is a live view: a later update can move an item between
pages. Refresh from the first page to see the latest ordering. Unknown historical
times sort last and are never replaced by the fact projection's creation date.
Restored runs reappear even though their archive lifecycle record is retained.

Old runs may have incomplete timelines. The server reads their missing author
step metadata in batches of 500, retaining only the requested page candidates.
A request stops after 100,000 keys or two seconds with `429 WV-RUNTIME-LIMIT`;
the time budget can be reached first. Synthetic control instances do not count
toward completeness or the key cap. Step outputs remain optional and classified.
`runs.logs` still answers authorized requests with `501 WV-UNAVAILABLE`.

## Incident list compatibility

`incidents.list` and the paged `incidents.run_list` now read incident facts
instead of loading each incident's run. Their default order changes to
`opened_desc`, newest opened first, with `opened_asc` also available; incidents
whose opening time is unknown come last. Clients that continue a cursor saved
before the upgrade must send `order=id` without filters. The
`weave runs incidents list` and `run-list` commands do not send `order=id` yet,
so they cannot continue such a cursor; start the listing again.

The incident lists also change how they read requests:

- They accept `status` (repeatable), `code`, `workflow`, `node_id`, an opening
  time range, and `include_test`. Without `status` they still list every
  status.
- Incidents of test runs are left out unless the request sends
  `include_test=true`.
- They reject unknown query parameters with `422 WV-VALIDATION`; the earlier
  routes ignored them. A `limit` outside 1 to 100 answers `422 WV-VALIDATION`
  instead of `422 WV-PAGE`.
- An older server ignores the filters and the order and lists every incident in
  ID order. Upgrade servers before relying on them.
- They accept `priority`, which servers 0.1.0a16 to 0.1.0a19 refuse with
  `422 WV-VALIDATION` and older ones ignore. On such a server, Studio's
  Incidents page shows one list, without a **High priority** band.

Incident views gain optional fields that are left out while unknown, false, or
empty. **Upgrade CLIs and SDKs with the server.** Earlier releases reject the
new fields: `weave runs incidents list` and `run-list`, and the Python SDK's
`list_incidents` and `run_incidents`, fail with `502 WV-WIRE` on the first page
that lists an available incident. Stored resolution receipts and
`incidents.resolve` answers keep their bytes, and so does the earlier plain
array of a run's incidents. A resolve answer is the incident as stored, so read
it again with `incidents.read` to show it as the lists do.

For an incident of a repeated step instance, `node_id` becomes the static step
ID and `instance_key` carries the full key; other incidents, including those on
a switch or parallel branch output or a join, keep the same `node_id`. Whether
an incident is withheld now comes from its run's metadata, its policy blocks,
and whether its step matches its incident facts, so a list never loads runs.
The new `incidents.read` operation serves direct links and sends the revision
as `ETag`. The Python SDK adds `read_incident`, and `list_incidents` and
`run_incidents` take either a `query` or the keyword arguments; passing both
raises `ValueError`.

Historical opening times come from each incident's opening event. When that
event was not retained, the upgrade used the run's last recorded event and
marks the time `opened_at_estimated`; without either, the opening time stays
unknown.

## Worker identity compatibility

Workers can now report where they run when they register, and worker reads
return it. Deployment observations can also list the containers or pods of a
worker component. Both changes cross versions:

- **New workers, older server.** The Agentic and Files workers and the Python
  SDK's `register_worker` send an `identity`. A server without it refuses the
  field with `422 WV-VALIDATION`; the worker then registers exactly once more
  without it, on the same connection and credentials. Other failures are not
  retried. Upgrade servers first to keep the identity. Native executors register
  inside the API process, so they always use a server of their own version.
- **Older clients, new server.** Worker reads, lists, and drain or resume
  answers add `identity` and `registered_at` when they are known. **Upgrade
  CLIs and SDKs with the server.** Earlier releases reject the new fields:
  `weave workers list`, `read`, `drain`, and `resume`, and the Python SDK's
  `read_worker`, `list_workers`, `drain_worker`, and `resume_worker`, fail with
  `502 WV-WIRE` for a worker registered after the upgrade. A drain or resume is
  still applied; read the worker again with an upgraded client. Workers
  registered before the upgrade, the registration answer, and stored worker
  records keep their earlier shape.
- **Labels.** `WEAVE_WORKER_LABELS` is read only from the worker's own
  environment. An invalid label stops the worker before it registers, so check
  the setting before rolling out new worker images. With native executors
  configured, an invalid label on the API's own environment stops the API from
  starting.

**Upgrade the server before its runners.** An upgraded runner reports
`members` for worker components, and an older server refuses them: the runner's
observe jobs fail, and an apply that touches a worker component ends
`reconciliation_required` with an ambiguous receipt, even though the change
was applied. Upgrade the API first, then each runner.

- **Older clients, observations with members.** Observations that an upgraded
  runner recorded with `members` fail with `502 WV-WIRE` in earlier releases:
  `weave operations observations read` and `list`, and the Python SDK's
  `invoke("deployment_observations.read")` and
  `invoke("deployment_observations.list")`. Upgrade CLIs and SDKs with the
  server before upgrading runners.
- **Unchanged.** Observations without members, their digests, plans reviewed
  against them, and Compose and Kubernetes resource versions keep their bytes.
- **Members are placement only.** They list live containers or pods: stopped,
  terminating, finished, failed, and evicted ones are left out. When a worker
  component has more than 100 live members, or the runner cannot list them all,
  `members` is left out and placement is unknown; the observation itself still
  succeeds.
- **Kubernetes.** After upgrading the server, and before upgrading a Kubernetes
  runner, grant it `list` on `pods` in the namespace. Without that permission
  the runner leaves `members` out. See
  [the runner guide](operations-runner.md#kubernetes).

## Worker fleet compatibility

`workers.list` now reads each page with one query and changes what it lists by
default:

- **Current workers only.** Without `state=all`, it leaves out revoked workers
  and workers neither seen nor registered in the last hour. Workers registered
  before the upgrade that were never seen are listed only with `state=all`.
- **Newest contact first.** The default order is `last_seen_desc`;
  `registered_desc` is also available, and unknown times come last.
- **Cursors.** Cursors issued before the upgrade are refused with
  `422 WV-VALIDATION`; start the listing again. `weave workers list` sends only
  `limit` and `cursor`, so it lists current workers.
- **Requests.** Unknown query parameters are refused with `422 WV-VALIDATION`
  instead of being ignored, and a `limit` outside 1 to 100 answers
  `422 WV-VALIDATION` instead of `422 WV-PAGE`. An older server ignores the new
  filters and lists every worker in ID order, so upgrade servers before relying
  on them.
- **Earlier Studio hosts and desktop apps.** The Studio bridge forwards answers
  unchanged, so an earlier Studio host or desktop app gets this reduced default
  list from an upgraded server. Its Workers page lists only current workers,
  **Show revoked workers** shows none, and rows reorder as workers check in.
  Upgrade Studio and the desktop app with the server. Until then, the Python
  SDK's `list_workers(query=WorkerListQuery(state="all"))` lists every worker.
  The upgraded Studio asks the platform for current workers and turns on
  `state=all` with **Show retired workers**; against an older server its filters
  are ignored and it lists every worker.

Worker reads and lists add optional `placement` and `drained_at`, and drain and
resume answers add `drained_at`. **Upgrade CLIs and SDKs with the server.**
Earlier releases reject these fields: `weave workers list`, `read`, `drain`, and
`resume`, and the Python SDK's `read_worker`, `list_workers`, `drain_worker`,
and `resume_worker`, fail with `502 WV-WIRE` for a worker that is placed, or
drained since the upgrade. A drain or resume is still applied. Stored worker records and the registration
answer keep their bytes, and workers drained before the upgrade show no drain
time.

Two operations are new: `workers.retire_stale` (`weave workers retire-stale`,
SDK `retire_stale_workers`) revokes up to 100 offline workers without active
leases per command, and `releases.usage` (`weave workers releases usage`, SDK
`release_usage`) reports where a release runs. Neither changes an existing
answer. Earlier servers do not serve them and answer `404` or `405`.

## Environment summary and telemetry settings

Two reads are new, and neither changes an existing answer:

- `operations_summary.read` (`weave operations summary`) answers an
  environment's health, load, workers, targets, incidents and the items that
  need attention. It needs `status.read`; each section beyond health, load and
  workers needs its own capability, and a section you may not read answers
  `{"state": "forbidden"}` instead of zeros. Run figures leave out test runs.
- `operations_telemetry.read` (`weave operations telemetry`) answers whether
  telemetry export is on and which collector hosts it uses. It needs
  `status.read` granted for the project, not only for an environment, and
  never returns endpoint paths, credentials or headers.

Earlier servers do not serve them and answer `404` or `405`. For the first 24
hours after the upgrade, `opened_24h` leaves out incidents whose opening time
the upgrade could only estimate. A `WEAVE_TELEMETRY` collector URL whose host
name is longer than 253 characters, which no DNS name is, now stops startup with
`Invalid WEAVE_TELEMETRY configuration`. Loop health is
measured in each API process and starts again when the process restarts, so a
freshly started process reads `degraded` until each loop completes a cycle. An
answer from an API-only replica reports every scheduler loop as `disabled`; the
summary's `instance` ID tells you which process answered. The reference explains
how each state is decided; see
[Discovery, debugging, and history](../reference/api.md#discovery-debugging-and-history).

The Studio host bridge now forwards both reads and `releases.usage`. An earlier
Studio host or desktop app refuses them with `404`, so upgrade Studio and the
desktop app with the server before relying on the pages that use them.

## Operational fact storage

The `0032_operations_facts` migration adds five scoped operational projections
and the operations loop's bounded traversal cursors: one for tenants, one per
tenant for environments, and one per environment for re-checking stored listing
decisions. The scheduler login reaches tenants through the new execute-only
`weave_operations_tenants(integer)`, granted to `weave_scheduler`, so it never
moves the recovery traversal's cursors. The migration does not add columns to
stored runs or events. Apply it explicitly with all writers stopped, using the procedure above.

The migration runs in one transaction and reads retained runs in UUID order, at
most 10,000 IDs per batch. It validates each run's state, activation and request,
classifies each distinct stored artifact once, and aggregates event timestamps per
batch. The indexes it adds to existing tables (`run_deadlines`, `event_deliveries`
and `incidents`) are built inside that transaction, so their locks last until the
whole migration commits: the maintenance window is the migration's duration, which
is one more reason to stop every writer first. The foreign keys of the new fact
tables likewise lock `runs`, `task_intents`, `incidents`, `worker_instances`,
`environments` and `tenants` against writes until the migration commits. Allow temporary disk space for all
five projections, their indexes, and transaction/WAL overhead.

Rehearse against a restored copy to measure your maintenance window. On a
development machine (PostgreSQL 17 in a 4-CPU, 8 GiB virtual machine with default
memory settings, upgrading from `0031_operations_key_collation`), the migration
took 17 seconds for 10,000 retained runs and 32 seconds for 50,000, and the
database grew by 1.4 to 1.6 KB per retained run (16 MB and 70 MB). Usage counters
equaled an independent recomputation afterwards in both. Larger sizes were not
measured: if the time keeps growing linearly, 1,000,000 runs would take roughly 10
to 15 minutes on similar hardware, but treat that as an estimate, not a
measurement.

Historical run times come from accepted events. Missing, malformed or oversized
evidence remains unavailable, and malformed lifecycle values remain unknown
instead of being labeled as queued. A run requiring an unsupported IR version or
language feature keeps that separate classification. Historical origins remain
unknown unless an explicit start, retry or matching start receipt proves them.
Signal delivery receipts do not establish how a run started. Historical step
and task times are not invented, and worker instances registered before the
upgrade keep an unknown registration time and no identity; a worker reports its
identity when it next registers. Each run projection records when its coverage
began.

The new facts count toward ordinary storage usage. Near a quota ceiling, this
means a claim or completion that an earlier server accepted can be refused with
the usual capacity answer, and it changes nothing when it is refused. Active executions reserve
additional capacity for bounded terminal fact updates, including allocation
provenance. Backfill inventories retained data without granting extra admission
capacity: a platform already above a quota can still migrate, but new work must
satisfy the unchanged quotas. Purging an authorized archived run also removes
its run, step, task and incident facts; deleting a worker removes its facts.
The cursor tables hold a single row for tenants, one row per tenant for
environments, and one row per environment for re-checks. They have no business
payload or retained history.

## Start and inspect compatibility

Remove the migration credentials from the runtime environment, then start the
new artifact with its application and execute-only catalog and scheduler
identities. The startup inventory needs catalog authority even when
`WEAVE_SCHEDULER_ENABLED=false`.

**The application and catalog URLs must name the same database.** They need the
same driver, host, port, database, and query options; only their credentials
differ. Use the same host spelling in both, even when several DNS aliases reach
the same server. The catalog login keeps its execute-only scheduler authority,
without business-table or column grants.

Compatibility checks examine retained runs, activations, worker releases,
connector requirements, provider requirements, and the operational policy. Exact
persisted versions and pins matter: an online worker is not a substitute for a
compatible admitted release. Missing authority or an incomplete inventory never
counts as a successful check.

**Read the report from the CLI.** Compatibility is a project-level operation, so
it uses the tenant and project of your [saved platform's](../guides/connect-to-api.md)
workspace and ignores the environment. Reading needs `status.read` (the `viewer`
role) and a fresh scan needs `compatibility.check` (the `operator` role), granted
on the project or tenant; an environment-level grant does not cover them. The
`viewer` and `operator` grants that `weave platform user` and the first-run
helper create are on the environment, so ask a
[tenant administrator](../guides/people-and-access.md) for a project grant
first.

```sh
# Read the current report for the project of your saved workspace.
weave compatibility read --output json
# Ask the server for a fresh scan of the same project.
weave compatibility check --output json
```

Expected: one JSON report with `policy`, `mode`, `complete`, `inspected`,
`checked_at`, `findings`, and `findings_truncated`. A healthy upgrade reports
`"mode": "ready"`, `"complete": true`, and no findings. In a script, use
[explicit mode](../guides/connect-to-api.md#scripts-and-ci-explicit-mode)
instead: `--base-url` with the restarted API origin, `--tenant` and `--project`,
and a current `WEAVE_ACCESS_TOKEN`. For a standalone rehearsal, take the scope
IDs from `first-run.json`; never invent IDs or reuse an expired token.

Findings are filtered to the authorized project, with safe global inventory
conditions retained; no other project's resource identifiers appear. A
truncated or incomplete report is not evidence of full compatibility.

**The server also rescans by itself.** Each process requests a compatibility
rescan every 60 seconds. Automatic and explicit scans share one reservation, so
an automatic scan that would overlap is skipped instead of queued. A scan
classifies retained items in its own reserved execution slot, so a burst of API
requests cannot make it fail. A failed scan leaves the process restricted until
a later scan succeeds, and catalog cleanup must succeed before readiness
returns. A rescan that confirms a ready process keeps it ready while it releases
its catalog connection; if that cleanup fails, readiness is withdrawn. While the
process is restricted, refused changes answer HTTP 503 `WV-COMPATIBILITY` with
`Retry-After` set to the seconds until the next automatic rescan.

When a rescan withdraws readiness, the server logs the warning `Compatibility
rescan withdrew readiness` with the finding kinds and codes and the class of
any error the scan caught, such as `CatalogError WV-OPERATION-CAPACITY`. The
warning never includes error messages or connection details.

The capabilities response also reports the effective policy, fixed server
ceilings, the supported worker convention, and a small readiness projection. An
older server may omit this declaration; omission does not imply readiness.

| Finding | What to do |
| --- | --- |
| `authority_missing`, `inventory_incomplete` | Repair catalog connectivity or authority and rerun the scan |
| `policy_mismatch` | Restore the policy matching the database; never edit counters or fingerprints |
| `ir_unsupported`, `artifact_invalid` | Inspect the pinned definition and select a compatible artifact; preserve historical bytes. `ir_unsupported` also covers language features the server does not list in `language_features`, for example `text.concat` after a rollback: upgrade the server instead of editing the artifact. Runs in progress that use such a feature [wait for a server that runs it](#runs-that-need-a-newer-server), unless the server predates language features. |
| `action_unavailable`, `connector_unsupported`, `provider_requirement_unsupported` | Restore the exact required release or package, or use an explicit supported migration |
| `worker_protocol_unsupported` | Use a compatible worker and server convention; never relabel an existing release |
| `legacy_policy_blocked` | Inspect historical classification limits; preserve withheld evidence instead of bypassing policy |
| `operational_capacity_blocked`, `capacity_absent` | Inspect retained usage and admission requirements; use authorized maintenance where supported |

**Restricted mode keeps the platform inspectable.** Health and authorized
inspection stay available while new effect-producing work is blocked. Issued
terminal controls remain available within their reserved authority and capacity.
Restricted mode never permits arbitrary execution, and you must not rewrite
retained definitions to silence findings. See
[incident operations](../reference/incident-operations.md) and
[retention](retention.md) for the supported controls.

### Runs that need a newer server

A server that lists `language_features` in its capabilities, but not a feature
that a run in progress uses, cannot run that run. This happens, for example,
after you roll back from a release that added `flow.forEach` to one that did
not. The server leaves the run waiting and records nothing about it:

- It never offers the run's tasks to workers, applies its deadlines, or retries
  its attempts, and it never blocks the run. The run does not hold back the
  deadlines of other runs.
- Compatibility reports the run as `ir_unsupported`, so the server stays
  restricted while the run is in progress. Other runs then advance only through
  cancellation and terminal deadlines, such as overall timeouts, and workers
  cannot claim tasks, renew leases, or report results.
- Reading the run, sending it a signal, or reporting a task result for it
  answers HTTP 422 `WV-IR-UNSUPPORTED` with `result.missing_features`, and run
  lists show it, and incident lists its incidents, as unavailable. Reading its
  pinned definition version answers the same way, and catalog lists show that
  version as an unavailable item with `reason: ir_unsupported` and the same
  `missing_features`. Runs with unavailable legacy evidence still answer HTTP
  409 `WV-LEGACY-UNAVAILABLE`.

Upgrade the server again to resume the run. Deadlines that passed in the
meantime apply then, and an expired lease is recovered like any lost attempt:
an action that is safe to repeat is retried while it has attempts and time
left, and otherwise an incident opens for you to reconcile. Cancelling the run
on the older server records only the cancellation, as for
[runs with unavailable legacy evidence](../reference/incident-operations.md#runs-with-unavailable-legacy-evidence),
and its state stays withheld after you upgrade. To keep a run's full record,
let it finish or cancel it before you roll back.

After the upgrade, `runs.read` serves the run at once, but run summaries, step
timelines and incident lists keep withholding it until the scheduler re-checks
its stored listing decision; its timeline answers `422 WV-IR-UNSUPPORTED`
meanwhile. The scheduler does this in the background: each minute it visits up
to 16 tenants, gives each one's next environment up to one second of database
work, and re-checks at most 100 runs there, fewer when the second runs out
first. A tenant's environments take turns, one per minute. In an installation
with one tenant and one environment, 10,000 waiting runs take at least 100
minutes, and a million about a week. More environments in a tenant, or more
than 16 tenants, make each environment wait longer.

Runs recorded under an earlier classification policy are re-checked the same
way, and their timelines answer `409 WV-LEGACY-UNAVAILABLE` meanwhile. A policy
change re-checks available and unsupported decisions only: unavailable ones,
such as runs whose history the upgrade could not trust, stay unavailable. API
replicas that disable the scheduler rely on the scheduler replica for this. A
run whose re-check fails, for example because its record cannot be locked in
time or ordinary storage is full, stays withheld, is logged by error class, and
is tried again on a later pass while the others continue.

**A server whose capabilities do not list `language_features` predates
language features.** It cannot recognize such a run, treats it as legacy
evidence, and can block it permanently; a blocked run's tasks are never offered
to workers again, even after you upgrade. Before you roll back to such a
server, let every run that uses a language feature finish, or cancel it.

## Language manifest compatibility

The releases from 0.1.0a15 to 0.1.0a20 added nine language features, and the
language version did not change. Before you upgrade, note what that means for
your workflows and clients:

- **Your workflow documents need no change.** They keep
  `apiVersion: weave/v1alpha1`, the manifest stays
  `weave/language-manifest-v1`, and a workflow that uses no new construct keeps
  its IR version and executable digest.
  [Language versions and features](../contracts.md#language-versions-and-features)
  lists the release that first ran each feature.
- **A platform without a feature refuses the workflows that need it.** It
  answers `WV-IR-UNSUPPORTED` with `result.missing_features` when you publish,
  import, or activate such a workflow, or a compile diagnostic when its
  compiler doesn't know the construct yet. Keep the workflow as a draft until
  that platform is upgraded. A run in progress that needs the feature waits, as
  [Runs that need a newer server](#runs-that-need-a-newer-server) explains.
- **Upgrade the server, and every CLI and SDK with it.** The language manifest
  (`language.read`, `weave remote language`, and the Python SDK's `language()`)
  and the capabilities response gain feature names, and the manifest gains a
  `step_fields` list. Clients read both strictly.

How clients and servers of different releases read each other:

- **Older clients, new server.** An earlier CLI or SDK refuses this server's
  manifest because of the new list and feature names, so upgrade it as soon
  as the server is upgraded.
- **New clients, older server.** This CLI or SDK reads an earlier server's
  manifest; a server without the list reports no step fields. You can upgrade
  clients before the server.

Studio reads `step_fields` as optional and works with both. Worker payloads
are unaffected: a failure's `effect` and a claim's `worker` are left out unless
a worker sends them, so existing workers keep working unchanged.

## Change request compatibility

Servers with change requests (migration `0034_operations_change_requests`) keep
what runners, CLIs and SDKs of the previous release read:

- **Plans read as before.** A plan does not carry who made it or which workers a
  scale-down removes. The server keeps the planner beside the plan, and the
  members a scale-down removes follow from the plan's own observation by a fixed
  rule (Compose: exited containers first, then the highest container numbers),
  which the server and an upgraded runner both apply. Plan digests are
  unchanged.
- **Leases carry only what the runner registered.** A lease's target lists the
  capabilities the claiming runner registered and no approval policy, so a runner
  of the previous release keeps claiming observe, deploy, update and scale jobs.
- **A second approver is required.** Every target registered before the upgrade
  needs a second person to approve its plans. A plan made before the upgrade does
  not record its planner, so on such a target it must be planned again before it
  can be approved or applied (409 `WV-PLAN-STALE`). The rule compares accounts:
  see [Who counts as a second approver](cluster-management.md#who-counts-as-a-second-approver).

Upgrade runners soon after the server anyway: a runner of the previous release
cannot run restart jobs (it never registers `restart_workers`, so it never claims
them), and it is never offered a scale-down that removes workers, because it would
let Compose choose the containers instead of removing the reviewed members.
**Scale-downs wait until the target's runner is upgraded**: an upgraded Compose
runner registers adapter version 2, which promises to remove exactly the reviewed
members, and only such a runner claims a scale-down's apply job. Any plan that
lowers a worker component's replicas is a scale-down, whether it scales, updates
or deploys. From alpha18, Kubernetes runners register version 2
too and take scale-downs; grant them `get`, `list` and `patch` on the worker pods
before you upgrade them, as
[Install an Operations runner](operations-runner.md#1-choose-where-the-runner-will-live)
explains. Container Apps runners register version 1 until their adapter removes
the reviewed members too, so they do not take scale-downs yet. A
job nobody claims is cancelled at its deadline, the workers its change drained go
back to work, and the change request can be planned again. CLIs and SDKs of the previous release cannot read
a restart plan, a target that offers `restart_workers`, or a target whose
environment manager turned off the second approver; upgrade them with the server.

## Trigger revisions and retarget

Servers that move triggers between versions (migration
`0044_editor_trigger_retarget`) change what trigger reads answer and who a
trigger can run as:

- **The migration is quick.** It adds `revision` to webhooks, Kafka triggers,
  app event sources and email sources with a constant default, which changes
  only the catalog, and backfills nothing. Existing triggers read revision 1,
  which costs nothing toward usage. It replaces the unique constraint on
  connection source bindings with an index over live bindings only, built from
  that small table.
- **Reads answer a revision.** `triggers`, `broker_triggers` and
  `provider_sources` reads, lists and creates add `revision`, and their reads,
  like `event_triggers.read`, send it as the `ETag`. **Upgrade CLIs and SDKs
  with the server.** Earlier releases read these answers strictly and refuse
  the new field, so `weave triggers`, `weave broker-triggers` and the Python
  SDK's trigger and provider source reads fail against an upgraded server.
- **Disabling moves the revision.** A disabled webhook, Kafka trigger or app
  event source reads revision 2, as a disabled platform-event trigger already
  did.
- **A trigger can run as someone else.** A retarget makes the person who moves
  a trigger its principal. Audits name the old and new principal
  (`trigger.retarget`, `broker.retarget`, `provider.source.retarget`,
  `email.source.retarget`, `event_trigger.retarget`); review them where you
  review grants. See
  [Move a trigger to another version](../reference/api.md#move-a-trigger-to-another-version).

The same servers serve draft test activations (`test_activations.*`), which
Execute workflow in an environment uses; they need test calls turned on, as step
tests do. The Studio host bridge now forwards them, the webhook, schedule, Kafka
trigger and app event source operations, and the new retarget and email source
reads. An earlier
Studio host or desktop app refuses them with `404`, so upgrade Studio and the
desktop app with the server.

## Records of transactions in loops

Earlier versions lost how a transaction ended when it ended together with its
loop iteration. Its record stayed open, committing, compensating, or in doubt,
its event was never sent, and a purge refused its run. This version records the
ending and sends the event.

**Before you upgrade, check your platform-event triggers.** A transaction in a
loop now sends `transaction.completed`, `transaction.compensated` or any other
[transaction event](../reference/integration-events.md), and each event starts
the workflows bound to it. A loop of 300 transactions that each open and end in
one event sends 300 events. Earlier versions sent none.

After the upgrade, the operations loop repairs the records that earlier versions
left in ended runs, without any action from you:

- **A repair uses the run's own history.** The server computes the event that
  ended the transaction again. It writes the record only when the result equals
  what the run stored and matches the digest it recorded.
- **A repair sends no event and counts no outcome**, because the transaction
  ended long ago. No trigger starts for it.
- **It works in the background.** The loop visits one environment per tenant
  each minute and starts new reads there for a quarter of a second. Large events
  go one per visit: in a rehearsal on a busy machine, a visit took 0.7 to 1.1 s
  with stored transitions of 4.5 MB, and 0.9 to 3 s with 8 MB.
- **Replicas of an earlier version leave more such records** while they still
  run. The next pass, an hour after the last one ended, repairs those too.
- **A purge settles its own run first**, so you don't have to wait for the loop.
  See [what blocks a purge](../guides/execution-management.md#5-permanently-delete-an-archived-run).
- **Some records stay unchanged.** The server log names them once, with the
  reason: `Transaction records of run … stay as they are`. `too_slow` is a run
  with an event that took more than 2.5 s to read and check. A statement that
  took more than 1 s, or a database that didn't answer in time, counts too. The
  loop leaves the rest of that run as well, and a restarted server tries it
  again. `too_large` is an event over 8 MB, which only a purge reads. The other
  reasons (`unavailable`, `no_event`, `no_evidence`, `differs` and
  `not_released`) say that the history can't show how the transaction ended.
- **The upgrade adds no missing records.** A transaction that opened and ended in
  one event on an earlier version has none, and gets none. Such a transaction
  never blocked the purge of its run.

## Transactions with more than one incident

A transaction can have two incidents, such as two confirms that can't finish.
Earlier versions could decide only one of them, and the run then stayed suspended
for good. This version lets a person decide each incident, or all of them at
once. A run that starts after the upgrade follows this version's transaction
rules. A run in flight keeps the earlier ones until a person resolves one of its
incidents, and then follows this version's. Histories recorded before the upgrade
replay to the same bytes.

**What changes for API clients:**

- **A reconciliation that leaves a step out is refused**, on every run, with HTTP
  422 `WV-TXN-RECONCILE-INCOMPLETE`. See
  [what Mark as reconciled must name](../reference/incident-operations.md#what-mark-as-reconciled-must-name).
- **An incident's revision rises with its transaction.** A decision made on an
  older view answers HTTP 409 `WV-INCIDENT-REVISION`.
- **Mark as reconciled no longer waits** for a failure that recovery is still
  handling, which answered HTTP 409 `WV-RUNTIME-STATE`.
- **A cancel without undoing is refused** (HTTP 409 `WV-TXN-IN-DOUBT`) while the
  run has an open transaction and any incident in doubt is open, or the run is
  held for its size. Use Force end on the incident, or Retry on one that an earlier
  decision left.
- **A receipt decides one incident of its run.** A `receipt_id` that another
  decision of the run has answers HTTP 409 `WV-INCIDENT-RECEIPT-CONFLICT`.
- **A page of incidents can hold fewer than `limit`** and still have a
  `next_cursor`: it ends before 8 MiB, where a larger page answered HTTP 429.
- **New fields**, left out when they don't apply: `leftover` in a resolution,
  `stuck_steps` in an incident's `transaction`, and `transaction_rules` in a run's
  state and events. Upgrade CLIs, SDKs, and Studio with the server: an earlier
  client refuses them.

**Runs that earlier versions left suspended:**

| What you see | What to do |
| --- | --- |
| An active incident of a transaction in doubt that took no decision | Decide it: every decision works now |
| An active incident of a transaction that is already `reconciled` or `force_ended`, or of a step the run no longer waits for | `retry_safe` runs nothing again, closes it, and the run goes on |
| `suspended` with no active incident | Pause the run: its incident becomes active again and takes a decision |
| `waiting` with nothing active and a transaction that stays `committing` | Cancel the run without undoing it. A plain cancel leaves it waiting |
| An active `WV-RUNTIME-JOIN` or `WV-RUNTIME-ACTIVATION` incident after a resume, with another transaction that went back | `terminate`. A person decided the run while it was paused, and an earlier version then ran the end of that transaction too early, or twice |

The fourth row covers three cases of earlier versions: a step lost behind a second
incident after the point of no return, a read that failed beside the step that
can't be undone (also after a decision moved the run to this version's rules),
and a run that failed in the moment another of its transactions finished.

On an earlier version, if every decision on such an incident answers HTTP 409
`WV-RUNTIME-RESOLUTION`, pause the run, use Force end, and resume it.

**Before a rollback**, finish or cancel the runs that use transactions: an
earlier server refuses the state of a run that follows this version's rules.

## Studio has one editor

Studio now has one editor: the canvas, **Add a step**, and step details. The
classic designer, with its step palette, inspector, step picker and
**Simulate**, is gone, and so is the **Use the new editor** switch in
**Settings › Preferences**. Nothing changes on the server: workflows, drafts,
published versions and their test data stay as they are.

- **A stored choice is ignored.** When Studio starts, in a browser or in the
  desktop app, it deletes the choice an earlier Studio stored for this switch
  (the `ui:weave.editorNext` key) and opens every workflow on the canvas. An
  address with `?editor=classic` or `?editor=next` opens the canvas too, and
  keeps nothing.
- **Layout files still import.** Choose a `.layout.json` file that the classic
  designer saved together with its workflow in **Import workflow**. Studio
  checks it as it checks a `.canvas.json` file, keeps its view, and lays the
  steps out itself, because the canvas places every step. Workflows an earlier
  Studio kept on this computer open the same way.
- **Testing a workflow runs on this computer.** **Execute workflow** replaces
  **Simulate**: it needs no platform and no `simulate` permission, and
  publishes nothing. `weave workflow simulate` and the platform's
  [debug sessions](../reference/simulation.md) are unchanged.
- **Preferences needs a platform.** Working locally, **Settings** shows
  **Platforms** alone, and `/settings/preferences` opens **Platforms**.

## Verify before admitting traffic

Perform these checks in order for each project and execution path:

1. **Readiness.** `/health/ready` answers HTTP 200 on the replica that receives
   traffic. If it fails, keep effect-producing admission stopped and read the
   compatibility findings.
2. **Compatibility.** A complete report with `"mode": "ready"`, and a policy in
   the capabilities response that matches the intended deployment. A report
   truncated for response size cannot prove that every requirement was reviewed.
3. **History.** A known historical run and its durable output can still be read.
4. **Execution.** Start the required admitted executor or worker and run a small
   authorized workflow. The [deployment exercises](deployment.md) show concrete
   remote and native checks for the local installation.
5. **External effects.** Verify receiver or provider receipts and telemetry
   through their own interfaces, then reenable the remaining writers deliberately
   and watch recovery.

Do not infer provider delivery from API readiness alone. Keep the prior artifact,
the source database, the backup, and protected migration evidence until the
upgraded deployment and its recovery procedure have been verified.

## What changes in alpha15

Alpha15 adds no schema migration: the head stays `0030_worker_presence`, as in
alpha12 to alpha14, and no role is added or changed. Follow the procedure above
as usual; the migration command reports the schema as current. Then check these
changes before you reopen traffic:

- **Upgrade CLIs and SDKs with the server.** Connection test answers carry a new
  `encrypted` field, `false` for an `http://` connection. CLIs and SDKs from
  alpha14 or earlier cannot read `weave connections test` answers for HTTP
  connections from an alpha15 server. Catalog list pages can also contain a new
  item for a version the server does not run (`unavailable: true`,
  `reason: ir_unsupported`, `missing_features`), and older SDKs and CLIs reject
  such a page.
- **Reads of versions and runs the server cannot run answer 422.** Reading a
  definition version that needs a language feature the server does not list, or
  repeating the publish request that created it, answers HTTP 422
  `WV-IR-UNSUPPORTED` with `result.missing_features` instead of HTTP 409
  `WV-LEGACY-UNAVAILABLE`. Reading a run that waits for an upgrade, sending it a
  signal, or reporting a task result for it answers the same way. Runs with
  unavailable legacy evidence still answer HTTP 409 `WV-LEGACY-UNAVAILABLE`.
  Treat the 422 as "this server is too old," not as lost data.
- **`email_receipts.dispatch` can answer 429.** When Weave refuses the dispatch
  for capacity, the operation answers HTTP 429 (`WV-OPERATION-CAPACITY` or
  `WV-REQUEST-CAPACITY`) with `Retry-After`, where it used to answer HTTP 200
  with state `blocked`. The receipt keeps its state, and the next pending scan
  dispatches it. A script that read `blocked` from that answer should retry the
  429 instead.
- **Native executors run up to their configured capacity.** In-process native
  connector calls no longer share the two execution work slots of API requests.
  Each `WEAVE_NATIVE_EXECUTORS` entry now runs up to its `capacity` at once,
  where before a third concurrent call failed. Before you restart, check that
  each entry's `capacity` is what the connector's destinations can take.
- **Runs wait after a rollback instead of being blocked.** An alpha15 server that
  does not list a language feature that a run in progress uses leaves the run
  waiting until a server that runs it takes over; see
  [runs that need a newer server](#runs-that-need-a-newer-server). Alpha14 and
  earlier predate language features and block such runs permanently. Before you
  roll back from alpha15 to alpha14, let every run that uses `concat` or `join`
  finish, or cancel it.
- **Legacy private-network settings map into the private-origin policy.**
  `WEAVE_HTTP_PRIVATE_NETWORKS`, `WEAVE_MAIL_PRIVATE_NETWORKS`, and
  `WEAVE_POSTGRES_PRIVATE_NETWORKS` (with `WEAVE_POSTGRES_PLAINTEXT_NETWORKS`)
  keep their reach. At startup the API maps each one that is set to "Legacy
  setting" entries of the same policy that a `WEAVE_PRIVATE_ORIGINS_FILE` feeds,
  and logs a `private_origins.legacy` warning that names the setting. Keep using
  these settings in deployments; the private-origin file is what
  `weave platform up --allow-private-origin` writes for the Docker development
  platform. All four are now parsed strictly: a CIDR with host bits set, such as
  `10.0.0.1/8` instead of `10.0.0.0/8`, or more than 128 networks stops the API
  at startup, so check their values before you restart.
- **IR `weave/ir-v1alpha4` appears only with text operators.** A workflow that
  uses `concat` or `join` compiles to `weave/ir-v1alpha4` with a `features`
  list. Every other workflow keeps its IR version and digest, so existing
  activations and pinned artifacts are unaffected. Alpha14 and earlier servers
  refuse v1alpha4 artifacts: publish and activate such workflows only once every
  server that runs them is on alpha15. The capabilities response lists
  `weave/ir-v1alpha4` in `ir_versions` and the features in `language_features`.
- **Compatibility refusals say when to retry.** `503 WV-COMPATIBILITY` answers
  now carry `Retry-After` with the seconds until the next automatic rescan.
- **Workers and local platforms.** The Agentic and Files workers 0.1.7 pin core
  0.1.0a15. A local platform still has [no in-place upgrade](#a-local-platform-has-no-in-place-upgrade):
  set up alpha15 from its own checkout in a new directory.

## What changes in alpha16

Alpha16 adds three schema migrations (the head becomes
`0033_language_workflow_calls`), no role, and no change to definition schemas or
the stored digests of the built-in AI Connector, Action and task. Follow the
procedure above and migrate explicitly before you restart the server; a server
that includes them refuses to start on the previous schema.

- **Allow for the migration time.** `0031_operations_key_collation` replaces two
  internal accounting functions in place and changes no table, data or role.
  `0032_operations_facts` backfills [operational facts](#operational-fact-storage)
  from every retained run in one transaction and holds its locks until it
  commits: in a rehearsal on PostgreSQL 17 (4 CPUs, 8 GiB), it took 17 seconds
  for 10,000 retained runs and 32 seconds for 50,000, and the database grew by
  1.4 to 1.6 KB per retained run. Rehearse it on a restored copy to measure your
  window. `0033_language_workflow_calls` adds the empty `run_calls` and
  `run_call_links` tables, their indexes and scope policies, the call rules for
  run purging, and room in each run's reserved control capacity for the call
  rows its cancellation or timeout changes. It changes no existing row and took
  under 0.15 seconds in every measurement, on 10,000 and on 50,000 retained runs.
- **Upgrade CLIs and SDKs together with the server.** Workflow calls add the
  `call_completed` history event and the `caller` field of runs, loops add the
  human task `instance_key` and `iteration` fields and new capability fields,
  and incident, worker and observation answers gain optional fields. Alpha15 and
  earlier CLIs and SDKs check every answer against the fields and event types
  they know, so they fail with `WV-WIRE` on these answers. The items below and
  the compatibility sections above name each case.
- **Upgrade the server before its deployment runners**, as described in
  [worker identity compatibility](#worker-identity-compatibility).
- **Finish or cancel runs that use calls or loops before any rollback.** Alpha15
  lists neither `flow.callWorkflow` nor `flow.forEach`, so such runs wait until a
  server that runs them takes over; see
  [runs that need a newer server](#runs-that-need-a-newer-server). Rolling back
  the database also means restoring the backup taken before the migration, as
  [if the upgrade fails](#if-the-upgrade-fails) explains.
- **Workers and local platforms.** The Agentic and Files workers 0.1.8 pin core
  0.1.0a16. A local platform still has [no in-place upgrade](#a-local-platform-has-no-in-place-upgrade):
  set up alpha16 from its own checkout in a new directory.
- **Contributors.** The `Acceptance` workflow now runs Studio and security
  journeys against a real platform on every pull request. Run the same `pr`
  profile locally before you open one, as `tests/acceptance/README.md` in the
  repository explains. Operators need no change for it.

Check these changes before you reopen traffic:

- **New AI operations are additive.** `ai_endpoints.list`, `ai_models.list`,
  `ai_readiness.read`, `ai_setup.publish`, `ai_setup.grant` and
  `bindable_connections.list` are new; see
  [AI discovery, readiness and setup](../reference/api.md#ai-discovery-readiness-and-setup).
  Omitted optional fields keep their defaults (`refresh=false`, `limit=50`,
  `probe_tools=true`). Studio reaches them through its host bridge; the server
  still checks each caller's grants. Existing operations also change in the four
  ways described next, so clients that never call the new operations can still
  see different answers.
- **Saving an AI connection runs discovery before it answers.** After an AI
  connection is saved, `connections.create` refreshes its model list and answers
  only then, so the 201 can take up to about 20 seconds. When the policy approves
  the connection's endpoint and the AI gateway is configured, the refresh uses the
  connection's credential, if it has one, contacts the provider through the
  gateway and spends one of the six AI test admissions per person per minute.
  Replaying the save with its `Idempotency-Key` spends another, and a refresh
  that cannot call the gateway spends none. A script that saves several AI
  connections and then tests them within a minute can get 429
  `WV-AI-RATE-LIMITED`. A failed refresh never undoes the save.
- **AI connection tests run discovery afterwards.** `ai_connections.test` and
  `connections.test` of an AI connection refresh the model list after the test,
  within the test's admission. Both answer later and send one more request
  through the AI gateway, still within their bounds of 130 seconds for
  `ai_connections.test` and 30 seconds for `connections.test`.
- **`connections.test` stops when the client disconnects.** For every connector
  type, a test whose client disconnects is cancelled. Its
  `connection.test.requested` audit remains, but no result is stored and no
  `connection.test.completed` audit is written. Before, the test always ran to
  completion.
- **Activation bindings check `connection.bind` for each revision.** A new
  activation requires `connection.bind` for each bound connection revision, on
  both the request's token and the caller's stored grants. A token whose stored
  grant was removed gets 403, and a `connection.bind` grant limited to specific
  revisions now binds exactly those revisions, where before it bound none.
- **Mount the AI policy on the API to check AI activations.** With
  `WEAVE_AI_POLICY_FILE` set, a new activation of a workflow with AI task (`llm`)
  steps answers 422 `WV-ACTIVATION-AI-PROVIDER` or `WV-ACTIVATION-AI-MODEL`
  instead of creating an activation whose runs would fail with `LLM_CONNECTION`
  or `LLM_POLICY`. While the mounted file cannot be read, activations with AI task
  steps answer 503 `WV-AI-POLICY`; other activations are not affected. Without the
  setting, activation behaves as before. Activations that already exist are not
  checked again.
- **Activation replays need current authority.** Replaying an activation
  `Idempotency-Key` now requires the caller's current `release.activate` grant.
  A caller whose grant was revoked gets 403 (or 401) instead of the stored 201
  answer. Scripts that retry activations with a token whose grant was removed
  must get the grant back first.
- **Starting a run no longer slows down as executions accumulate.** Migration
  `0031_operations_key_collation` fixes the usage accounting that runs on
  every run start and every change to quota-counted records: it now finds its
  reservation and allocation entries by primary key instead of reading every
  reservation in the database, which grew with each run ever started. Usage
  figures and limits are unchanged. Apply the migration before you restart the
  server; a server that includes it refuses to start on the previous schema.
- **Loops run; upgrade CLIs and SDKs with the server.** The server lists
  `flow.forEach` in its language manifest and capabilities and runs workflows
  with **Loop over items** (`forEach`) steps. The capabilities response gains
  `operations.runtime.loop_units_per_turn`, and human tasks inside a loop
  answer with `instance_key` and `iteration`. CLIs and SDKs check every answer
  against the fields they know, so alpha15 and earlier clients fail
  `capabilities.read` (`weave remote capabilities`, `capabilities()` in the SDK)
  with `WV-WIRE` against such a server. Upgrade them together with the server. Before
  you roll back to alpha15, let every run that uses a loop finish, or cancel it:
  alpha15 does not list `flow.forEach`, so such runs wait until a server that
  runs loops takes over, as described in
  [runs that need a newer server](#runs-that-need-a-newer-server).
- **Workflows call workflows; upgrade CLIs and SDKs with the server.** The
  server lists `flow.callWorkflow` and runs **Call a workflow** steps (see
  [Call another workflow](../guides/call-workflows.md)). A child run answers
  with a `caller` field, and a caller's history holds `call_completed` events.
  Alpha15 and earlier CLIs and SDKs check every answer against the fields and
  event types they know, so they fail with `WV-WIRE` when they read such a run
  or its history; `weave runs calls`, `run_calls()` and
  `--pin-current-calls` need the new CLI or SDK. Upgrade them together with the
  server. Before you roll back to alpha15, let every run that calls another
  workflow finish, or cancel it: alpha15 does not list `flow.callWorkflow`, so
  a calling run waits until a server that runs calls takes over, as described
  in [runs that need a newer server](#runs-that-need-a-newer-server). Its child
  runs are ordinary runs and keep going, and a detached call that has not
  started its child yet waits too.
- **AI test times use the database clock.** A recorded AI connection test is
  dated with the database's clock, the same clock readiness uses to measure its
  age. Tests recorded by an earlier server keep their API-host timestamps.

## What changes in alpha17

Alpha17 adds five schema migrations (the head becomes
`0038_operations_statistics`) and one role, `transaction_reconciler`, which no
existing account gains. Follow the procedure above and migrate explicitly before
you restart the server; a server that includes them refuses to start on the
previous schema.

- **Allow for the migration time.** The five migrations add empty tables,
  nullable columns or columns with a constant default, indexes, policies and
  functions; none of them backfills retained runs. `0037_language_transactions`
  reads `task_intents` once to build two partial indexes, and task writes wait
  while they build. `0038_operations_statistics` backfills nothing, so run
  metrics start at the upgrade. In a rehearsal on PostgreSQL 17 (4 CPUs, 8 GiB),
  each migration took:

  | Migration | 10,000 retained runs | 50,000 retained runs |
  | --- | --- | --- |
  | `0034_operations_change_requests` | 0.03 s | 0.03 s |
  | `0035_principal_idempotency` | 0.01 s | 0.01 s |
  | `0036_editor_studio_documents` | 0.02 s | 0.02 s |
  | `0037_language_transactions` | 0.07 s | 0.07 s |
  | `0038_operations_statistics` | 0.05 s | 0.06 s |

  Rehearse the upgrade on a restored copy to measure your own window.
- **Upgrade CLIs, SDKs and Studio together with the server.** Earlier CLIs and
  SDKs refuse this server's language manifest
  ([language manifest compatibility](#language-manifest-compatibility)), cannot
  read debug views that ran a called workflow (they gain `frames`,
  `selected_frame` and a boundary's `frame`), and reject Weave AI answers that
  carry `diagnostics` when they check answers strictly. Studio saves a platform
  draft's canvas and test data through the new `studio_documents` operations.
- **Upgrade the server before its deployment runners**, and the runners soon
  after it: an upgraded runner registers adapter version 2, which an earlier
  server refuses, and scale-downs wait until the target's runner is upgraded.
  [Change request compatibility](#change-request-compatibility) has the details.
- **Every existing target needs a second approver.** A plan made before the
  upgrade must be planned again on such a target (409 `WV-PLAN-STALE`); an
  environment manager can turn the rule off per target.
- **Before any rollback**, plan to restore the backup taken before the migration,
  as [if the upgrade fails](#if-the-upgrade-fails) explains. Change requests,
  platform drafts saved on the platform, and run metrics recorded since the
  upgrade are not kept by that restore.
- **Workers and local platforms.** The Agentic and Files workers 0.1.9 pin core
  0.1.0a17. A worker that sends `worker` on its claims must send the release it
  registered with (409 `WV-WORKER-RELEASE`); workers that do not send it keep
  working unchanged. A local platform still has
  [no in-place upgrade](#a-local-platform-has-no-in-place-upgrade): set up
  alpha17 from its own checkout in a new directory. Its `weave platform up` now
  also starts a local registry, the sleep fixture worker and a deployment runner
  for the target `local-docker` (`--no-operations` skips them), and it runs
  Ollama 0.40.6.

Check these changes before you reopen traffic:

- **AI tasks whose result is plain text are asked for text**, in published
  workflows too. Steps still receive a string, but a model is more likely to
  wrap an answer asked for as JSON in a code fence, so a later step that parses
  JSON from it may need a structured result instead. An answer cut off at the
  output token limit fails with `LLM_LIMIT` instead of being returned.
- **Weave AI model failures have their own problem codes**:
  `WV-LUMI-MODEL-NOT-FOUND`, `WV-LUMI-UNREACHABLE`, `WV-LUMI-CONTEXT-LIMIT`,
  `WV-LUMI-OUTPUT`, `WV-LUMI-TIMEOUT` and `WV-LUMI-CAPACITY` replace
  `WV-LUMI-UNAVAILABLE` for those cases. Scripts that match the old code need
  the new ones.
- **Principal creation replays answer the principal it created.** For seven
  days, a repeated `Idempotency-Key` on principal creation answers that
  principal in its current state.
- **Run metrics are new reads.** `run_statistics.series`, `.workflows` and
  `.steps` need `status.read`, and the environment summary gains the optional
  `runs_24h` section.
- **Transactions are not offered yet.** Publishing, importing or activating a
  workflow with a `transaction` step answers 422 `WV-IR-UNSUPPORTED`; keep such
  workflows as drafts.

## What changes in alpha18

Alpha18 adds two schema migrations (the head becomes `0040_editor_step_tests`)
and one role, `step_tester`, which no existing account gains. Follow the
procedure above and migrate explicitly before you restart the server; a server
that includes them refuses to start on the previous schema.

- **Allow for the migration time.** `0039_transactions_reserve` changes only the
  catalog and function definitions, so it takes constant time.
  `0040_editor_step_tests` adds a `test` column with the constant default
  `false` to workflow versions and activations, two empty tables with their
  row-level security, and a function, and backfills nothing. It builds two
  partial indexes over the version and activation tables, and writes to those
  tables wait while they build. In a rehearsal on PostgreSQL 17 (4 CPUs, 8 GiB),
  with one workflow version and one activation per retained run, each migration
  took:

  | Migration | 10,000 retained runs | 50,000 retained runs |
  | --- | --- | --- |
  | `0039_transactions_reserve` | 0.03 s | 0.04 s |
  | `0040_editor_step_tests` | 0.09 s | 0.22 s |

  Rehearse the upgrade on a restored copy to measure your own window.
- **Upgrade CLIs, SDKs and Studio together with the server.** This version runs
  workflow transactions and step error handling: earlier clients refuse the
  `transaction.*` event types, the run-view step kind `transaction` and the
  `accept_reconciled_failure` resolution kind. A failed test of a
  `weave-http@2` connection now answers with a `reason`, which an earlier CLI
  or SDK refuses with `WV-WIRE`. A client of this release stores credentials with the time
  their tokens were obtained: an earlier client on the same computer cannot
  read them and reports `WV-AUTH-STORE` until `weave auth login` signs in
  again.
- **Upgrade the Agentic worker to 0.1.10 together with the server, and admit
  its release.** AI readiness and AI setup's **Publish** now need the model turn
  task (`weave-agentic.turn`) as well as the generate task
  (`weave-agentic.generate`), and 0.1.10 is the first Agentic worker that serves
  both. While the project's admitted Agentic releases serve only the generate
  task, AI readiness reports `worker_missing` and Publish answers 422
  `WV-AI-WORKER-MISSING`. The Agentic and Files workers 0.1.10 pin core
  0.1.0a18.
- **Upgrade the server before its Kubernetes deployment runners.** Kubernetes
  runners of this release register adapter version 2, so they take scale-downs,
  which remove exactly the reviewed pods, and restart jobs. After the server
  upgrade, grant each Kubernetes runner `get`, `list` and `patch` on pods in its
  target's namespace, as
  [Install an Operations runner](operations-runner.md#1-choose-where-the-runner-will-live)
  explains, then upgrade the runner. Without that grant, every scale-down the
  runner takes fails before any change. When you render
  `deploy/kubernetes/worker.yaml`, replace its new
  `__WEAVE_WORKER_CONFIGURATION__` placeholder with the configuration your
  runner's policy binds the worker component to: the runner refuses a worker
  unless its `firefly.weave/configuration` annotation names that configuration.
- **Before any rollback**, finish or cancel every run that uses a transaction,
  step error handling or an AI agent step. Alpha17 lists none of
  `flow.transaction`, `flow.onError` and `ai.agent`, so such runs wait until a
  server that runs them takes over; see
  [runs that need a newer server](#runs-that-need-a-newer-server). Let open
  transactions settle first: rolling back the database means restoring the
  backup taken before the migration, as
  [if the upgrade fails](#if-the-upgrade-fails) explains, and that restore
  removes a transaction's record but not what it did in other systems.
  Environment test policies and step test runs made since the upgrade are not
  kept by that restore either.
- **Local platforms.** A local platform still has
  [no in-place upgrade](#a-local-platform-has-no-in-place-upgrade): set up
  alpha18 from its own checkout in a new directory. Its `weave platform up`
  turns step tests on in the demo environment, gives the local owner the
  `step_tester` role there, and lets the API accept the sign-in clients of up
  to eight local cluster targets, so connecting a cluster later never restarts
  the API. To try a Kubernetes runner, see
  [Connect a kind or k3d cluster on this computer](cluster-management.md#connect-a-kind-or-k3d-cluster-on-this-computer).

Check these changes before you reopen traffic:

- **Step tests stay off** in every environment but the local demo one until an
  administrator saves its test policy (`PUT {environment}/test-policy`, which
  needs `environment.manage`).
- **Testing an HTTP connection contacts its host.** Testing a `weave-http@2`
  connection now sends one `HEAD` request to its base URL with the connection's
  sign-in, through the same egress rules as its actions.
- **Requests wait briefly for a busy slot.** A request that finds every slot of
  its kind busy now waits, in arrival order, up to 250 ms before the API refuses
  it with 429 `WV-OPERATION-CAPACITY` and `Retry-After`.
- **A request can name its principal.** A request whose `X-Weave-Principal`
  names someone other than the token's owner answers 409
  `WV-PRINCIPAL-CHANGED` before anything runs; requests without the header are
  unchanged.
- **Studio opens the new editor by default.** In alpha18 to alpha20, turning
  it off in **Settings › Preferences** shows the classic designer; later
  versions have [one editor](#studio-has-one-editor).

## What changes in alpha19

Alpha19 adds two schema migrations (the head becomes `0042_operations_alerts`)
and one role, `alert_manager`, which no existing account gains. Follow the
procedure above and migrate explicitly before you restart the server; a server
that includes them refuses to start on the previous schema.

- **Allow for the migration time.** Neither migration backfills retained runs.
  `0041_language_event_triggers` adds the empty platform-event trigger tables,
  two run columns that cost nothing while a run is in no chain, and checks that
  skip the rows already there. It builds the platform task index, which reads
  `task_intents` under a SHARE lock, so task writes wait while it builds.
  `0042_operations_alerts` adds empty alert tables with their row-level
  security and a function for the alert scheduler. Of the existing tables it
  changes only `role_bindings`: it adds the role check again, which reads every
  grant once, and a trigger that forgets a person's alert address once they
  hold no role in the tenant other than the machine roles `worker` and
  `deployment_runner`. In a rehearsal on PostgreSQL 17 (4 CPUs,
  8 GiB), with one task per retained run and 10,000 role grants, each migration
  took:

  | Migration | 10,000 retained runs | 50,000 retained runs |
  | --- | --- | --- |
  | `0041_language_event_triggers` | 0.12 s | 0.10 s |
  | `0042_operations_alerts` | 0.22 s | 0.18 s |

  The repository's own benchmark measured `0041_language_event_triggers` at
  0.086 s and 0.144 s, of which building the platform task index took 0.004 s
  and 0.027 s. Rehearse the upgrade on a restored copy to measure your own
  window.
- **Rename a catalog schema named `weave.platform-event-v1` first.** The name is
  now the platform's: while a catalog has its own schema under that name,
  compiles against that catalog fail with `WV-COMP-RESERVED_SCHEMA`, even for
  workflows that don't use it, until the schema is renamed.
- **Upgrade CLIs and SDKs together with the server.** The environment summary
  gains an `alerts` section and the attention kind `alert`, which earlier
  clients refuse with `502 WV-WIRE`, and run views gain the origin `event` for
  runs that platform events start, so clients that read run origins strictly
  need this release. Integration events gain the type `alert.transition`, which
  an existing subscriber receives only once it subscribes to it.
- **Upgrade workers and the operations runner to keep them running through an
  API restart.** Workers built with this release's SDK, and the operations
  runner, claim again after a wait that doubles up to 10 seconds when a claim
  can't reach the platform, instead of stopping; a 401 or 403 answer, a refused
  release, a server certificate they can't verify, and other refusals still
  stop them. The Agentic and Files workers 0.1.11 pin core 0.1.0a19 and have no other
  change.
- **Before any rollback**, plan to restore the backup taken before the
  migration, as [if the upgrade fails](#if-the-upgrade-fails) explains. That
  restore doesn't keep what was made since the upgrade: event triggers and the
  record of what each event started, alert rules, alerts, channels, recorded
  opt-ins, and the alert addresses people saved.
- **Local platforms.** A local platform still has
  [no in-place upgrade](#a-local-platform-has-no-in-place-upgrade): set up
  alpha19 from its own checkout in a new directory. Its `weave platform up`
  gives the local owner `alert_manager` and `email_sender`, so the owner needs no
  other role to set up alert email; a channel still needs an email connection,
  which the local platform doesn't create. Workers that its local operations
  deploy now start again when they stop on their own
  (`restart: unless-stopped`); one that `weave platform stop` or a change
  request stopped stays stopped.

Check these changes before you reopen traffic:

- **Every environment gets one alert rule.** After the upgrade, the scheduler
  installs the rule "A platform component is degraded" in every environment
  once; deleting it doesn't bring it back. Health's `alert_evaluator`
  component, which earlier releases list as `disabled`, now runs wherever the
  scheduler runs. Creating rules and email channels needs the
  `alert_manager` role, which no existing account has; a rule also needs
  `status.read`, and a channel `email.send`, because mail goes out as whoever
  last saved it.
- **Platform events can start workflows.** Binding a trigger
  (`weave triggers events create`) needs `trigger.manage`, `run.start`, and
  `run.read`; each event starts each matching trigger's workflow once, as the
  trigger's owner, and disabling a trigger stops its starts at once.
- **The operations runner reports why it stopped.** `weave operations runner
  run` now reports `WV-RUNNER-STOPPED` and exits with 3 (the API couldn't be
  reached or failed) or 1, instead of `WV-CLI-USAGE: Invalid invocation` with 2.
  Scripts that check its exit code need the new values.
- **Connectors report a name that doesn't resolve as not started.** The HTTP
  connector now reports a destination name that doesn't resolve as
  `UNAVAILABLE` with the outcome `not_started`, instead of `HTTP_FAILED` with
  the outcome `unknown`.

## After the upgrade: clients and sign-in

Saved platforms, `weave auth setup`, and published sign-in settings arrived in
0.1.0a7. Upgrading a server from alpha5 or alpha6 to 0.1.0a7 adds no migration:
the schema stays at `0025_run_lifecycle`. After the upgrade, check these points:

- **Publish sign-in settings** with `WEAVE_CLIENT_SIGN_IN` and, optionally,
  `WEAVE_DISPLAY_NAME`, so people can connect by typing the server address; see
  [publish sign-in settings](identity-and-secrets.md#3-publish-sign-in-settings-for-people).
  Without them, clients report `WV-CONNECT-NO-SIGN-IN`.
- **Older connection files keep working.** `--auth-config FILE` still works for
  sign-in and remote commands, and `weave auth setup --auth-config FILE` turns a
  file into a saved platform; see
  [older connection files](configuration.md#older-connection-files).
- **A server that predates published sign-in settings** is reported to current
  clients as `WV-CONNECT-INCOMPATIBLE` when someone connects by address; people
  can still use a connection file until you upgrade it.
- **Saved platforms keep what each person reviewed.** If you change the issuer
  or login client, people review the platform again, as described in
  [What clients read from the server](identity-and-secrets.md#what-clients-read-from-the-server).
- **Signing keys without `alg` are now accepted by key type.** The built-in
  verifier uses a JWKS key that omits `alg`, as Microsoft Entra ID publishes
  them, only for the allowed algorithm of its key type: an RSA key for `RS256`,
  a P-256 key for `ES256`. Keys that declare `alg` are checked as before. Unit
  tests cover Entra-shaped keys, and Azure preproduction checks have verified
  real Entra application tokens. Human sign-in remains unverified, as
  [Microsoft Entra ID](identity-and-secrets.md#microsoft-entra-id-human-sign-in-not-verified)
  explains.
- **Local Keycloak realms accept any loopback port.** A local platform still has
  [no in-place upgrade](#a-local-platform-has-no-in-place-upgrade), so set up
  alpha7 from its own checkout. Its realm registers the port-free loopback
  callbacks, and `weave platform start` adds them to a retained realm that lacks
  them, printing `Updated the local Keycloak login client so browser sign-in
  accepts any loopback port.`; see
  [Browser sign-in is refused](../guides/local-platform.md#browser-sign-in-is-refused).

Upgrading the CLI or Studio never rewrites saved platforms it cannot read; such a
file is reported as `WV-PROFILE-STORE`.

## If the upgrade fails

Keep the failed deployment's evidence and stop its writers before you choose a
recovery path. A schema failure belongs to migration diagnosis; a compatibility
finding belongs to the missing authority, policy, or pinned capability that the
report names. Neither is repaired by editing version rows or weakening grants.

**Starting the old wheel against a newly migrated database is not a supported
rollback.** Recover the old artifact with a separately restored compatible
database, choose one active deployment, and reconcile effects that occurred after
that backup before you resume work. See
[incident operations](../reference/incident-operations.md) for ambiguous effects
and [backup and restore](backup-restore.md) for the local source fencing
behavior.

## Next steps

- Make the recovery copy first with [backup and restore](backup-restore.md).
- Check the server variables in [configuration](configuration.md).
- Watch the upgraded platform with [observability](observability.md).
