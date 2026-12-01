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

# Export metrics and traces

Use this page to send Weave's metrics and traces to an OpenTelemetry collector
and to read what arrives. It is written for operators. You need a running Weave
API that you start yourself (from the [standalone walkthrough](../guides/standalone.md)
or a [deployment](deployment.md)) and a collector that accepts OTLP over
HTTP/protobuf. Setting it up takes about 15 minutes.

**Export is off by default, and only `WEAVE_TELEMETRY` turns it on.** Weave owns
its OpenTelemetry providers inside each API process. Starting the compiler,
using the SDK, or setting the usual `OTEL_EXPORTER_*` variables does not enable
Weave exports, and no provider is registered as a process global.

**The local platform does not export telemetry.** `weave platform start`
ignores `WEAVE_*` variables from your shell, so it never receives
`WEAVE_TELEMETRY`; see [configuration](configuration.md#the-local-platform-manages-its-own-settings).
Use the standalone walkthrough or a deployment to try export.

![Diagnostic stages and the evidence appropriate to each boundary](../diagrams/operations-evidence.svg)

Read the five cards from top to bottom: dependencies, readiness, authorization,
what Weave recorded, and what happened outside Weave. The cream box below them
is telemetry: a parallel channel of observations. Use the stored run and
independent receipts to establish an outcome, even when export is incomplete.

[Open diagram at full size](../diagrams/operations-evidence.svg)

## Choose the evidence you need

| Question | Start here | What it can establish |
| --- | --- | --- |
| Is this replica's compatibility monitor still progressing? | `/health/live` | The monitor is running and has completed a scan within its allowed time |
| Can this replica accept work? | `/health/ready` and the scoped compatibility report | Runtime readiness and blocking requirements |
| How is the service behaving over time? | Collector metrics and traces | Bounded operational observations, subject to export loss |
| Did a run or effect complete? | Authorized run history and receiver or provider receipts | Durable recorded outcome and external acceptance evidence |
| Why was access allowed or denied? | Protected authorization logs and access audit | Authorization decision context, subject to configured log retention |

Metrics and traces complement the stored execution history. They help with
trends, queue age, and failure investigation, but a missing span does not prove
that an operation never happened. See
[local runtime](../reference/local-runtime.md#telemetry-and-authorization-audit)
for authorization logging and [history and replay](../reference/history-and-replay.md)
for run evidence.

### Read liveness and readiness together

Configure your container platform's liveness probe against `/health/live` and
its readiness probe against `/health/ready`. They answer different operational
questions:

| Liveness | Readiness | What to do |
| --- | --- | --- |
| HTTP 200 | HTTP 200 | The monitor is progressing and this replica can accept work. |
| HTTP 200 | HTTP 503 | The monitor is progressing but found a blocking requirement. Inspect the scoped compatibility report and resolve that requirement. |
| HTTP 503 | HTTP 503 | The monitor stopped or has not completed its work within the allowed time. The container platform can replace the unhealthy process according to its probe policy. |

The completion allowance includes the scan interval, database scan and cleanup,
and the configured time needed to shut down or initialize runtime effects. A
scan counts as completed only after its callbacks finish. This prevents a stuck
callback from indefinitely reporting a live replica. The watchdog does not
start a second set of runtime effects inside the same process.

After a replacement, verify that readiness returns to HTTP 200 and the
compatibility report's `checked_at` advances. Inspect affected runs and external
receipts before retrying uncertain work; a process restart alone does not
establish whether an external action finished.

## Enable export to a collector

The repository's Compose files do not start a collector; bring your own and
confirm that its OTLP HTTP/protobuf receiver is enabled. The example assumes it
listens on the API host's loopback port 4318.

### 1. Write the configuration

`WEAVE_TELEMETRY` is one JSON object. Weave never appends paths or discovers a
collector, so give the exact signal URLs:

```sh
# Send traces and metrics to a collector on the same host as the API.
export WEAVE_TELEMETRY='{"enabled":true,"traces_endpoint":"http://127.0.0.1:4318/v1/traces","metrics_endpoint":"http://127.0.0.1:4318/v1/metrics","timeout_seconds":5,"metrics_interval_seconds":30}'
```

Expected: no output. Set the variable in the shell that starts the API (in the
standalone walkthrough, terminal 2 after you stop the API with Ctrl-C), or in the
API's protected environment configuration for a managed deployment. An `export`
in another terminal does not change an API that is already running, in that
terminal or in a container.

### 2. Restart the API

Start the API with its normal startup command. Expected: the API starts and
`/health/ready` answers HTTP 200. An invalid value stops startup with
`Invalid WEAVE_TELEMETRY configuration`.

### 3. Generate traffic and check the collector

Run an authorized request, for example reading the first run through the CLI.
Wait at least `metrics_interval_seconds` (30 seconds here) before you look for
metrics. Expected: the collector shows data with the resource
`service.name=firefly-weave`, the instrumentation scope `firefly.weave`, and the
fixed `weave.*` metric and span names listed in
[What is exported](#what-is-exported).

### 4. Check that export actually arrived

A ready API is not proof that the collector received data. Check both sides
independently:

1. Confirm that the collector sees traffic from the correct API process or
   container. Check its OTLP receiver status separately from any dashboard.
2. Find the service resource and the instrumentation scope above. Filter by a
   fixed `operation` or `status` attribute; there is no run ID label.
3. Compare the request you made with the matching operation observation. For a
   workflow transition, also confirm the run's durable state through the API.
4. If nothing arrives, use the [troubleshooting table](#disable-or-troubleshoot)
   before you increase logging. Export is best effort and never retries a failed
   request.

Export failure never changes workflow state or grants execution authority.

### Configuration fields

| Field | Default | Rule |
| --- | --- | --- |
| `enabled` | `false` | JSON `true` or `false`; at least one endpoint is required when `true` |
| `traces_endpoint`, `metrics_endpoint` | Absent | Exact `http` or `https` URL, at most 2048 characters, whose host name has at most 253 characters; `http` only for `localhost`, `127.0.0.1`, or `::1`; no user name, password, query, or fragment. Either may be omitted |
| `authorization` | Absent | The complete `Authorization` header value the collector expects, 1 to 4096 printable ASCII characters |
| `timeout_seconds` | `5` | Greater than 0 and at most 5 |
| `metrics_interval_seconds` | `30` | From 5 to 300 |

The whole value may be at most 32 KiB, and unknown fields are rejected.

**Loopback means the API's own host or container.** The example works when the
collector runs on the same host as an API started in a shell. Inside a container,
`127.0.0.1` is that container. For any other topology, use explicit HTTPS
collector URLs.

**Keep the collector credential private.** Supply `authorization` through a
protected deployment secret or environment file, never a command argument,
source file, URL, or workflow definition, and never print the configuration.
Ambient OTLP headers, proxy settings, resource detectors, and credential-provider
hooks are not used by Weave's exporters.

## What is exported

Every instrument has a fixed name. Durations and queue age are histograms in
seconds.

| Type | Instruments |
| --- | --- |
| Counters | `weave.requests`, `weave.transitions`, `weave.recoveries`, `weave.recovery_failures`, `weave.provider_events`, `weave.outbox_deliveries`, `weave.secret_capacity`, `weave.compatibility`, `weave.retention`, `weave.loop_iterations`, `weave.loop_yields`, `weave.calls`, `weave.telemetry_dropped`, `weave.queue_unknown` |
| Histograms | `weave.duration`, `weave.queue_age` |
| Gauges | `weave.inventory`, `weave.inventory_freshness` |

**Loops.** `weave.loop_iterations` counts finished loop iterations with
`operation: loop`: `status: ok` for each result a loop collected, and `status:
cancelled` for each iteration still running when its run ended, however it
ended: failed (the iteration holding the failing step included), canceled, or
timed out, through ordinary terminal control or the reduced terminal control of
an unavailable or oversized run. The failure itself is counted once, as the
run's outcome. `weave.loop_yields` counts the times a loop paused to continue
in a later event.

**Recovery failures.** `weave.recovery_failures` counts the work recovery put
off because it raised an unexpected error, its own write was refused, or its
computation did not end within its scan: operation `recovery.deadline`,
`recovery.cancel`, `recovery.expired`, `recovery.retry`, `recovery.dispatch`,
`recovery.event_start`, or `recovery.schedule`. Status `rejected` is a retry, an
unclaimed task, or a schedule that PostgreSQL refuses for now, because a byte
quota or the run's reserve is spent or a record is busy; every other failure is
`failed`. Nothing of that work is recorded, and the rest of the environment goes
on.

- **Alert on it.** The recovery loop stays healthy, so its health doesn't show
  these failures, except work that takes too long. In your monitoring system,
  alert on status `failed`: a steady count means that a run is stuck on a defect
  or on data that Weave refuses. A `rejected` count that stays for more than a
  few minutes means that a quota must be raised or a run canceled.
- **Find the run.** Each failure is logged once, with the environment, the run,
  the error's type and code, and the file and line in Weave that raised it,
  never its message or a value. A called run is logged with the run that called
  it, an event-triggered start with its trigger, and a schedule with its ID.
- **Work that takes too long.** A scan of an environment takes at most 5 seconds.
  Work still reading or computing a run then is logged as `Recovery was cut`,
  with its kind, its run, and the environment. That scan ends as failed, which
  the recovery loop's health shows, and the next one goes on with other work.
- **Expect delays.** The work is tried again at the first scan after 5 seconds,
  then 10, doubling up to 5 minutes. A failing run's time limits, timers, and
  retries can therefore be noticed up to 5 minutes late, and a raised quota too.
  Each replica keeps its own waits in memory.
- **Cancel the run.** Canceling it ends its failures only when the cancel itself
  succeeds. A refused cancel answers the refusal's own status. One that raises
  an unexpected error answers HTTP 500, records nothing, and leaves the run as
  it was: report it with the log line. A run undoes its open transactions before
  it ends, and that work can fail too. Canceling a calling run ends the failures
  of a call it waits for, and disabling a trigger or a schedule ends those of its
  starts.

Failures of the database or of the platform itself show in the recovery loop's
health.

**Workflow calls.** `weave.calls` counts each call's outcome once, with
`operation: call.wait` or `call.detach` and `status: ok`, `failed`,
`cancelled`, `timed_out`, or `rejected` (a child that could not start). A
result its caller can no longer use, because the caller already ended, counts
as `cancelled`. `weave.queue_age` gains two operations: `call.dispatch`, the
time from a call's request to its child's start, and `call.delivery`, the time
from the child's end to the caller's receipt of its result. A growing
`call.dispatch` age is the sign of a call backlog; there is no separate gauge
of pending calls.

**Recovery.** `weave.recoveries` counts, with `operation: recovery.retired` and
`status: cancelled`, each attempt that recovery retires because its run no longer
waits for the step. A steady count without transactions that a person ended needs
a look.

**Only three attributes.** Metrics carry `operation`, `status`, and
`error_code`. Operations come from the public operation manifest plus a few fixed
internal names; statuses and error codes come from short allowlists, and any
other value becomes `other`. Tenant, principal, workflow, run, task, connection,
source, and message identifiers are never labels. Request paths, queries, phone
numbers, payloads, credentials, and exception messages are excluded.

**Bounded series.** Each instrument keeps at most 256 attribute combinations;
further combinations are added to a fixed `other` series.

**How to read inventory.** Queued work whose legacy enqueue time is unknown is
counted in `weave.queue_unknown` instead of being given the migration time. An
incomplete inventory sweep does not replace the last complete `weave.inventory`
value. Read inventory together with `weave.inventory_freshness`, and use **max**,
not sum, when several replicas report the same global inventory.

**Counts follow commits.** Transition counters are queued inside the owning
transaction and emitted only after it commits; a rollback discards them. A full
callback buffer drops telemetry, never business state. These counters are
best-effort observations; durable receipts and audit records remain the
authoritative evidence.

**Traces.** Spans use fixed operation names and do not record exception events
or raw exception descriptions. Only a valid W3C version-00 `traceparent` is
propagated; baggage and `tracestate` are discarded. Native durable boundaries can
link up to eight validated parent contexts. Remote worker-v1 leases carry no
tracing context, so server claim and completion observations do not give
end-to-end remote-worker trace continuity.

**Export limits.** The trace queue holds at most 256 waiting spans and sends at
most 64 per request, from one exporter thread per enabled trace provider. A full
queue drops new spans and increases `weave.telemetry_dropped`; there is no retry
spool. Each export request is at most 1 MiB, uses the configured timeout (at most
five seconds), and follows no redirects; response bodies are not kept. A slow
collector therefore causes telemetry loss, not API delays. Stopping the API
closes its providers, and spans still queued may be counted as dropped instead of
delaying shutdown.

## Disable or troubleshoot

To turn export off, set `WEAVE_TELEMETRY='{"enabled":false}'` (or remove the
variable) and restart the API. This does not disable authorization audit records
or delete workflow history. Stop only the API and collector services you own; no
volume needs to be deleted.

| What you see | Why | What to do |
| --- | --- | --- |
| No export traffic at all | The API process never received `WEAVE_TELEMETRY` with `"enabled": true`, or it runs under `weave platform start` | Restart or redeploy the API with the explicit value; `OTEL_*` variables are not enough |
| The API stops with `Invalid WEAVE_TELEMETRY configuration` | The JSON is malformed, has an unknown field, an `http` URL to a non-loopback host, a URL with credentials or a query, a host name longer than 253 characters, or a value out of range | Compare each field with the table above |
| Connection refused | The collector is not listening where the API looks | A loopback URL works only for an API on the same host; use a reachable trusted URL for a container API |
| The collector rejects requests | Receiver type, exact `/v1/traces` or `/v1/metrics` path, TLS, or authorization | Correct the receiver or the configuration; never put credentials in the URL |
| Metrics look doubled | Several replicas report the same global inventory | Use max for duplicate inventory observations and check freshness |
| `weave.telemetry_dropped` increases | Collector latency or queue pressure | Repair the export path; durable workflow state is never dropped with telemetry |
| A run ID is not in any label | Attributes are deliberately bounded | Inspect the run through its authorized history instead |

If exports stay absent, verify the exact endpoint, TLS trust, HTTP/protobuf
support, the private authorization value, and network reachability from the
API's own network namespace. Do not enable raw HTTP request logging or attach
payloads to spans to diagnose a credentialed connection. Generic PyFly request
logging, global tracing filters, and generic server metrics stay disabled in
Weave's packaged configuration so they cannot bypass the attribute policy.

## Operational reads at scale

Studio's Overview, Runs, Incidents and Workers pages read the platform summary
and the operational lists, not run payloads. The server targets these p95
latencies for a single read, measured on PostgreSQL:

| Operation | Page | Target |
| --- | --- | --- |
| `run_summaries.list`, with any single filter | 50 runs | 120 ms |
| `runs.steps`, without outputs | 200 steps | 120 ms |
| `operations_summary.read` | one environment | 200 ms |
| `workers.list` | 100 workers | 100 ms |
| `incidents.list` | 50 incidents | 100 ms |

`tests/benchmarks/test_operations_reads.py` checks them against one environment
holding 1,000,000 runs, 50,000 incidents, 500 workers, 10,000 ready tasks and
1,000 stored deployment observations of about 250 KB. That is far more than a
project retains under the default operation policy, which the benchmark raises
for its own database only. On an Apple silicon development machine with
PostgreSQL 17 in a 4-CPU, 8 GiB virtual machine and default PostgreSQL memory
settings, the p95 of each read was below 60 ms (the summary was the slowest, at
about 52 ms). These are measurements of that environment, not a guarantee for
yours: rehearse with your own data and hardware before relying on them.

`tests/integration/test_operations_query_plans.py` checks the plans behind
these reads on 200,000 runs: every chronological page walks a scoped index
without sorting the environment, and no listing statement reads run payloads,
events or step outputs. Studio's real-platform suite checks that Overview shows
live figures within one second of opening it once Home has finished its own reads,
and that every scheduled refresh of Overview, Runs, Workers and Incidents transfers
less than 50,000 bytes. Opened while Home was still reading, Overview took about two
seconds in the same run (1.9 s), because both pages' reads share the Studio host;
that case is recorded, not held to the one-second target.

Background loop health in the summary counts a loop as `degraded` after 3
failed cycles in a row or 3 among its last 20 (see the
[API reference](../reference/api.md)). A failure that returns less often than
that, for example once every 10 cycles, leaves the loop `ok`; its
`recent_failures` still shows it.

## Alerts

An alert rule compares one signal of an environment with a threshold. The
scheduler starts an evaluation cycle every 30 seconds and reports as
`alert_evaluator` in health. It reads the signals without holding up the
project's own changes, such as run starts. People with the `alert_manager` role
create rules, email channels and recipients' opt-ins; the
[API reference](../reference/api.md) lists the operations and every capability
each one needs.

- **Operations figures.** A rule's values and its alerts are operations
  figures, so saving or previewing a rule also needs `status.read`. A rule on
  open incidents (`incidents.active`) also needs `incident.read`, because the
  environment summary shows incidents only to people who may read them, and a
  rule on either signal about transactions also needs `run.read`. A rule
  on every target needs at least one target its author may read; otherwise
  saving it fails with `WV-ALERT-SIGNAL`, since it would always read zero.
  Switching a rule off needs neither, so anyone who manages alerts can silence
  a noisy rule someone else saved; changing anything else on it needs them. A
  rule is read only while the person who last saved it still holds these and
  may read the targets it watches; otherwise it shows `unauthorized` and sends
  nothing until that access returns.

- **Signals.** Run signals (`run.failure_rate`, `run.failures`,
  `run.duration_p95`) count the runs that ended in the rule's window of 1, 5,
  15, or 60 minutes, read from the runs themselves up to 10,000 runs and from
  the five-minute run statistics beyond that. Test runs never count. Queue,
  worker, outbox, incident, target, and platform health signals read the
  current value, as the environment summary shows it.
- **Transactions.** `transactions.in_doubt` counts the transactions that wait
  for a person, and `transactions.undo_age_seconds` reads how long ago the
  oldest transaction still being undone opened; it has no data while nothing is
  being undone. Both count the whole environment, with no
  workflow to choose. They leave out test runs, and the records that an
  earlier version left unsettled in ended runs
  ([Records of transactions in loops](upgrades.md#records-of-transactions-in-loops)).
  [See and resolve transactions in Operations](../guides/transactions.md#see-and-resolve-transactions-in-operations)
  says what to do about them.
- **For and resolving.** A rule fires once its condition has held for its For
  time (at once when it is 0) and resolves only after it has been clear for
  its For time or a minute, whichever is longer. With no data, the condition
  isn't met: the rule doesn't fire, and a firing alert resolves. A failed read
  changes nothing, and the first reading after a gap of more than five minutes
  starts both waits again.
- **Scale.** At the 30-second cadence, the scheduler comes back to every
  environment within five minutes for about 160 tenants, or about 80 when
  tenants have nine or more environments. Beyond that, revisits come more than
  five minutes apart, so both waits start over at every reading, and the server
  logs a warning that starts with `Alert evaluation is behind`. After the
  evaluator has been stopped for more than five minutes, for example during an
  upgrade, each environment logs that warning once on its first visit; that
  isn't a capacity problem.
- **Repeats.** A firing alert notifies again after its repeat interval (at
  least 15 minutes) until someone acknowledges it. An acknowledgement made
  while that cycle is being evaluated can still let one repeat through.
- **Email.** A channel sends as the person who last saved it, one message per
  recipient. Recipients are project members, at the address each one saved for
  themselves, or outside addresses whose domain an administrator allowed and
  whose opt-in an administrator recorded. Every recipient must also be on the
  email connection's own list of allowed recipients; an address that isn't is
  refused and shows `recipient_not_allowed`. All of this is checked again at
  every send. The text is fixed, with no link, and shows the value the alert
  had when the message was queued. A person's saved address is deleted once
  they hold no role in the tenant other than the machine roles `worker` and
  `deployment_runner`.
- **Budgets.** At most one alert message per rule and channel every 15 minutes,
  40 messages per rule and 60 per environment an hour, and 20 per recipient an
  hour, counted per recipient. A channel takes at most 3 test messages an hour,
  and test messages never count toward the budgets of alert messages. A
  message over a budget is skipped and shows `skipped_limit`. A message whose
  outcome is unclear is never sent again, and a retry goes only to the
  recipients the earlier attempts didn't reach.
- **Presets.** Every environment gets two rules once: "A platform component is
  degraded" (warning, after 5 minutes) and "Transactions in doubt" (critical, at
  once). Deleting one doesn't bring it back. Six suggested rules are offered to
  start from, "A transaction has been undoing over 1 hour" among them.
- **Webhooks.** Signed subscriptions to `alert.transition` receive each firing
  and resolve; see [integration events](../reference/integration-events.md).
- **Retention.** Alert history and resolved alerts are kept 30 days, and at
  most 200,000 history events per environment.

## Run logs

A run's log shows what the engine did and what its workers and connectors
wrote while they ran its steps. Both reads need `run.read`; the
[API reference](../reference/api.md) has the rules for each.

- **Engine entries** come from the run's own record and are never stored: one
  per run event in the run's log (started, a step finished or failed, retried,
  paused, canceled, and so on), and, in the log across runs, one for each run
  that failed, timed out or was canceled and each step that failed or timed out.
  They name the step and an error code, never a value, an input, or the reason a
  person typed.
- **Worker entries** come from `task_log()` in a worker or a native connector
  (see the [SDK reference](../reference/sdk.md#task-logs)). The platform stores
  one only while the worker holds the task's current lease, redacts it again by
  pattern (leased credential values are hidden by the worker, since the
  platform never holds them), and takes the run, step, and attempt from the
  lease. Native HTTP calls write
  one entry each with the method, the host, the status, and the duration.
- **Quotas.** 200 entries or 64 KiB per attempt, 2,000 entries or 1 MiB per run,
  and `WEAVE_EXECUTION_LOG_DAILY_ENTRIES` (200,000) per environment a UTC day.
  Entries over a quota are dropped and counted.
- **Reading.** The log across runs reads the last hour by default, at most 7
  days, or 6 hours when it searches messages; a read that takes longer than 2
  seconds stops with `503` `WV-UNAVAILABLE` and asks for a narrower range or
  filter. Test runs are left out unless asked for. An entry of a run whose details are withheld shows as a row
  without text.
- **Retention.** Entries are kept `WEAVE_EXECUTION_LOG_RETENTION_DAYS` (7 by
  default, at most 30). The operations loop prunes older ones in batches of
  5,000 within its quarter-second upkeep budget per environment visit, and
  purging a run removes its entries with it. Log entries never count toward a
  project's usage.
- **Privacy.** Logs never reach exported telemetry, alert payloads, integration
  events, or Weave AI. Workers should log identifiers and counts, never
  payloads, addresses, or names.

## Container logs

Container logs show what a target's worker containers printed, including a
worker that crashed or failed to sign in before it claimed a task, which no run
log can show. They are snapshots: Weave never streams them and never stores
them past an hour.

- **Who.** Asking for and reading a snapshot needs `deployment_log.read` (the
  `deployment_log_reader` role) and `deployment.read` on the target. A grant
  limited to some targets reads only those targets' logs.
- **How.** In **Operate › Logs › Container logs**, choose a target, a worker
  component, up to five members, how far back (5 minutes to 24 hours), and how
  many lines (1 to 1,000), then **Fetch logs**. The target's runner reads the
  lines with a fixed command (see
  [Read container logs](operations-runner.md#read-container-logs)) and reports
  them; a snapshot usually arrives within 10 seconds. On Kubernetes, a pod
  whose container restarted also shows what its previous container printed
  before it stopped. **Follow** asks for a new snapshot every 10 seconds while
  the page is open. **Copy** and **Download** give each member's lines as plain
  text.
- **When it can't.** A target or runner without `read_logs` can't fetch logs; a
  runner that hasn't been in touch for 90 seconds can't either, and the page
  says how long it has been. A target takes at most 10 requests a minute; when
  it refuses one, Follow waits as long as the platform says before it asks
  again. A runner that doesn't answer within 2 minutes leaves the request
  failed.
- **Bounds.** Each line keeps 2 KiB and each snapshot the newest 256 KiB; the
  page says when lines were cut or left out.
- **Privacy.** The runner redacts every line before it leaves the target, and
  the platform redacts it again by pattern. A snapshot expires one hour after
  the request, and the operations loop then deletes it. Neither the runner nor
  the platform writes a line it read to its own log, and container logs never
  reach exported telemetry, alerts, integration events, or Weave AI.

## Next steps

- Look up the other server settings in [configuration](configuration.md).
- Follow a failure from dependencies to external effects in
  [troubleshooting](troubleshooting.md).
- Inspect and resolve stuck runs with [incident operations](../reference/incident-operations.md).
