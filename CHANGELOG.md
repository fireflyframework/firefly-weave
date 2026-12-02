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

# Changelog

## Unreleased

### Workflow language

- Document every step kind, language feature and compiler diagnostic, with a
  table of the release that first ran each language feature and what an older
  platform does with a workflow that needs it.
- Add the guides "Loop over a list" and "Build text with templates" and a
  reference page for platform-event triggers, with a complete example of a
  workflow that reacts to transaction events.
- The unit tests now check that every complete workflow definition in the
  documentation validates, and compile the language examples that need no
  published action.
- The language manifest marks the `agent` step ready for Studio. Studio adds
  AI agents only on a platform that marks it so: on 0.1.0a18 to 0.1.0a20,
  **Add a step** says "Studio can't add AI agents yet."

### Operations

- A request whose time for computing ran out refuses its next computation as
  too long, with `Retry-After: 30`, instead of as busy with no time to wait.

### AI and connections

- A refused decision on an AI agent stopped by its token budget names
  `retry_safe`, which grants one final turn, and a call step whose input failed
  before it started a child run is refused with what to do instead, not as an
  unclassified incident.
- When Weave is too busy to check a native connector's input, the attempt now
  fails with `TRANSIENT` and the outcome `not_started`: nothing was sent, so it
  can be tried again. Before, the HTTP connector reported `HANDLER_FAILED` with
  the outcome `unknown`, and the HTTP profile, Kafka, PostgreSQL, Telegram, and
  WhatsApp connectors reported an input, configuration, or failure code.
- When Weave is too busy to check the answer to a request it sent, the HTTP,
  HTTP profile, Telegram, and WhatsApp connectors check the answer again within
  the attempt's deadline and never send the request again. Before, they
  reported the delivered request or message as failed with the outcome
  `unknown`.
- The HTTP connector reports a destination that its destination policy refuses
  before the request is written as `HTTP_DESTINATION` with the outcome
  `not_started`, instead of `unknown`. A refusal after the request was written,
  or after an earlier redirect was answered, stays `unknown`: the request may
  have reached the destination.
- A retry of an incident whose step has nothing left to run (an AI agent that
  never sent a turn or stopped for good, or a step whose input couldn't be
  evaluated) is refused and the incident stays open, instead of leaving the run
  waiting with nothing to run. At an AI agent's own key, the refusal says what
  to do instead.
- An AI agent whose conversation key is empty, blank or made only of
  characters that draw nothing, too long, or not text fails with
  `WV-AGENT-CONVERSATION-KEY` instead of `WV-SCHEMA-INVALID_INSTANCE` or
  loading a conversation. Replay of a 0.1.0a20 run whose agent hit such a key
  now reports `WV-REPLAY-TRANSITION` at that event; runs with a usable key
  replay unchanged. A fixed key like that is refused when the workflow
  compiles, with `WV-COMP-AGENT_MEMORY`, and Studio's Memory blocks it. When
  the key reads an input field whose value shows nothing, the run's banner
  names the field as blank.
- An AI agent's review of a workflow tool names the workflow version its call
  runs (`workflow` in the review task's context, added when the platform
  stores the task), and Studio's review card leads with it, for example "Runs
  the workflow notify-team 1.2.0."; without the field the card shows the
  tool's description.
- A tool's name in the agent log writes format characters (direction marks
  and zero-width characters included) as `\uXXXX` instead of dropping them,
  and does the same for lone surrogates and characters that draw nothing
  (variation selectors, fillers, the Braille blank), so a name the model wrote
  can't hide text or read as another tool's name. At most two combining marks
  stay on one character; every later one is written as `\uXXXX`, so stacked
  marks can't draw over the text around the name.
- When the platform stores an AI agent's review or question task, its context
  lists the fields the platform hid whole (`hidden`), hid in part
  (`partlyHidden`), and that the tool's input schema doesn't name
  (`undeclared`). Studio's review card marks a field hidden only from these
  lists, so a `[redacted]` the model wrote shows as written.
- Saved test data checks an AI agent's call result, a pin under a call key such
  as `support#1.1`, against the result schemas of the agent's tools: a value
  any of them marks secret is refused, and so is a call result of an agent
  without tools. Saved turns whose calls, arguments, or remembered messages no
  schema reads are refused with `WV-SCHEMA-CLASSIFICATION`.

### Studio, desktop app, and CLI

- Studio has one editor. The classic designer, with its step palette,
  inspector, step picker and **Simulate**, is gone, and so is the **Use the new
  editor** switch in **Settings › Preferences**. Studio deletes a stored choice
  when it starts, and `?editor=` in an address changes nothing. `.layout.json`
  files and workflows kept on this computer still open: Studio keeps their view
  and lays the steps out itself. Working locally, **Settings** shows
  **Platforms** alone.
- When the editor's code can't load, Studio says "Studio couldn't load what the
  editor needs. Check that Weave Studio is still running, then try again." with
  **Try again**, instead of showing "Opening the designer…" forever. **Try
  again** reloads Studio once it answers, because a browser may keep a failed
  load of that code.
- A change request's page no longer goes back to "Making the plan" when an
  older read answers after **Plan this change**.
- A problem in the workflow's result opens End's step details on its result
  fields, and a problem in its input fields opens the trigger's.
- The view tabs sit level with the workflow's name, and the editor bar is
  shorter.
- Pasting or moving an AI agent, or a loop that holds one, into a transaction
  is refused with "An AI agent can't run inside a transaction."
- Enter or a double-click on a Runs tile while the chosen run loads opens that
  run's step once it loads, not the draft. Escape, another tile, another run,
  or leaving the tab ends the wait.
- Words on the canvas keep their spaces below 100% zoom on Linux.
- The Manual form trigger shows the platform-event note instead of warning
  "This schema uses $ref" about a platform-event input.
- Leaving an ID field, such as **Error code**, without typing in it keeps the
  stored value.
- Invalid selects and pickers show the red edge, the selected step details tab
  shows in forced colors, field menus take taps on touch screens, an AI
  agent's tool rows keep their words apart for screen readers, and opening an
  AI task or AI agent from the keyboard puts focus inside step details.
- A called step's run output in a workflow's test data is kept on this
  computer only once Studio has read the published workflows and knows the
  step isn't an AI agent; until then it lasts for the session.
- An edit of run output through a step's data port is refused like any other
  edit of run-made output.
- The runs list no longer shows an earlier search's results after you type new
  keys.
- The editor's tab is named **Canvas**, Studio says "Opening the editor…" while
  it loads, and the leave dialog asks "Leave the editor?".
- After an edit of a published or active version is saved, the bar says
  **Saved** and offers **Publish…**, and **More** refuses **Activate…** with
  "Publish this version before activating it." and **Start run…** until the
  changed version is published and activated.
- When Studio pairs again without a platform, the open workflow is kept on
  this computer right away, so a reload keeps the edits.
- **Group** in a transaction refuses a run of steps that holds an AI agent, like
  paste and move.
- The **Action** field says why it has nothing to choose from: the published
  actions are loading, couldn't be loaded (with the platform's message, its
  support code and **Try again**), can't be read without `catalog.read`, or
  aren't there yet.
- Focus stays in step details after **Paths** or **Path result** adds a field.
- **Wait for** keeps the unit you chose after an amount it refuses, so 90
  seconds is no longer stored as 90 minutes.
- At 320 px the editor toolbar fits: **Execute workflow** moves into **More**
  below 360 px.
- When Execute in an environment stops while publishing a step's actions, the
  dialog says "The step didn't run." instead of "The simulation didn't start."
- **Add a step** says when the account can't read the published actions,
  without **Try again**, instead of reporting a failed read. Inside a
  transaction, the **AI agent** entry says why it can't be added there.
- Studio builds AI agents. **Add a step › AI › AI agent** draws a wide tile
  whose **Model**, **Memory**, **Tools**, and **Output** chips show what it
  holds and open that part of step details. Step details set the model (a
  model that can't call tools can't be chosen), the instructions, the prompt
  and context, the tools, the memory, the output, the limits, and the
  reviewers. See "Add an AI agent" in the Studio guide.
- **Add a tool** lists the project's published actions and workflows, each
  with what it does to data, and **Ask a person**; an entry that can't be a
  tool says why. A tool's details set its name, description, connection, and
  fixed fields. Three kinds of tool always wait for a person's review: one
  that changes data, a workflow, and an action that doesn't say what it does
  to data. A read-only action waits for one only when **Ask a person to review
  each call** is on. **Reviewers** sets who reviews every tool of the agent,
  and a tool can have its own.
- An agent remembers for this step only, within the run, or across runs under
  a **Conversation key**. A key that reads a field of the run's input, or a
  model's output, gets a warning, and a note says who can read the
  conversation and that it has no owner. Studio neither reads nor deletes
  stored conversations; `weave agent-conversations` does.
- **Execute step** replays an AI agent's **Test answer**: its turns, each
  call's result, the remembered messages a conversation starts from, and
  **Approve reviews in simulated runs**. **Generate a sample** writes one turn
  per tool and a final answer. When the test answer doesn't cover a turn, a
  call, a review or a question, Execute stops there, with one action that
  opens the row to fill in.
- **Execute in *environment*** runs an AI agent once for real, as a test run,
  when every tool is a read-only action that nobody reviews; until then the
  menu entry says which tool keeps it from running. Studio asks every time,
  naming the model, each tool with its connection, who can read the test run,
  the limits the test runs with, and that it starts with an empty
  conversation. The result names its run and counts turns, tool calls, tokens,
  and time. An empty **Test answer** offers the same test.
- **Keep as test data** on an agent's real result keeps the answer, the turns,
  and each call's result as its test answer, and offers **Add turn N** for a
  turn it left out. Test answer then lists what it left out under "Left out
  when kept from run …", with **Add turn N** and **Dismiss**, as it does after
  **Debug in editor**. Without permission to read runs, **Keep the answer only**
  keeps the answer until you close or reload Studio.
  Opening Test answer closes Keep's message, and Keep leaves what an earlier
  copy left out of other agents.
- An agent's Output pane has an **Agent log** view: what the agent did, turn
  by turn, after Execute step, after a test run, and for a recorded run on the
  Runs tab, which needs permission to read runs.
- When an AI agent failed in a run, its Output on the Runs tab says what
  happened, why, and the code, with one action that opens the place to fix
  it, such as **Open Limits**, **Open turn 2**, **Open Memory**, **Open
  Model**, or **Open connection**.
- **Debug in editor** and **Copy to editor** copy an agent's turns and tool
  results from its agent log into its test answer, never the messages a run
  loaded from a conversation, and list what they left out. A value that looks
  like a key or a token is left out: the local host refuses such an entry from
  a run or a test call with `WV-STUDIO-TESTDATA-PATTERN`.
- The activation dialog names each agent's AI model, the connection its tools
  use, and the people its reviews and questions go to, and never chooses those
  people for you. It names the workflow version an agent's tool calls and
  waits until that version is active, warns when you would be the only
  reviewer of reviews that need a different person, and says "You can't
  assign people in development. Ask an administrator." when your account
  can't list assignment bindings.
- My tasks shows an agent's call for review: what it does to data first, then
  the tool, the arguments the model wrote, and the ones the workflow fixed.
  A line under the arguments counts the ones the platform hid and the ones that
  aren't fields of the tool, and a value longer than six lines offers **Show
  all N characters**. The line under **Approve** says "exactly these
  arguments" only when every value shows in full. Otherwise it says
  "including the parts you can't see" or, for a task without the platform's
  record of what it hid, "including any parts the platform hid" instead.
  **Reject** tells the agent, with your comment. When Studio doesn't know
  whether an answer arrived, it says so and reads the task again; it never
  sends the answer twice by itself.
- Copying an agent carries its AI settings and its tools' connection slots; a
  pasted slot whose name binds another kind of connection here gets a new
  name. Removing a connection slot names the agents that use it.
- The **Model** field of AI tasks and agents shows the model, its connection
  and its provider on one row.
- A Weave AI proposal whose only errors are AI steps without a model can be
  applied: "Choose its model after you apply it."
- This computer's copy of a platform draft's test data never holds data from a
  run or a test call, and Studio keeps no last result made from such data.
  Notices say which test data lasts only until you close or reload Studio, a
  reload asks first while there is some, and the desktop app's session-ended
  message says how to keep it.
- On a short screen, a chosen run's canvas on the Runs tab keeps at least
  240 px, and the run's column scrolls instead.

### Development and testing

- A failed release preparation in an acceptance run names the step that failed
  and why, with the last lines of that step's log and secrets hidden.

## 0.1.0a20

### Workflow language

- A workflow whose input is `{$ref: weave.platform-event-v1}` reads the event's
  fields without presence warnings: a field every event carries, such as
  `/input/transaction/business_key`, is present, while `cause`, `incident_id`,
  and the lists under `steps` still warn `WV-COMP-REFERENCE_PRESENCE` unless
  read with `coalesce` or `exists`, and a field the event doesn't have is
  `WV-COMP-MISSING_REFERENCE`. The compiled bytes of event-triggered workflows
  published on 0.1.0a19 change, so publishing one again gives a new artifact;
  published artifacts keep running as they are, and workflows that don't
  reference a platform schema keep their bytes.
- Weave no longer refuses a valid document, run input, or worker output with
  `WV-SCHEMA-RESOURCE_LIMIT` because other work keeps the processor busy: the
  time that schema patterns may take is now the CPU time of the thread that
  validates (10 ms a match, 100 ms a validation, as before), and a match that
  stops before it spends that time is tried again, up to 8 times. A match that
  still can't finish, such as one on a long string in a process that is busy
  running Python, is refused as before. A runaway pattern is still refused, with
  the same code and message.
- Two schema limits are new: the size of one match, which is the length of its
  pattern times the length of its string (`max_pattern_search`, 67,108,864), and
  the CPU time of all the matches of one compile (`max_compile_regex_seconds`). A
  match over the size isn't started; a string of at most 10,922 characters is
  always within it. One compile, saved draft, or debug request has a budget of
  one second, and a payload's secret check and schema check share one budget of
  100 ms. A check that reaches a limit answers `WV-SCHEMA-RESOURCE_LIMIT`, as
  before, and a type check that reaches one while it checks a value is the error
  `WV-COMP-RESOURCE_LIMIT`. Published versions load without the budget of a
  compile. The values that they check have the size limit too, so a large one can
  be refused.
- A page of drafts and a draft's export share one CPU time,
  `max_compile_cpu_seconds`, for all the drafts or revisions they read. The
  drafts of a page after it is spent are listed as unavailable, and so are the
  older revisions of an export. A page that starts after them, or a read of the
  draft, reads them with a time of its own.
- A diagnostic's path has at most 1,024 characters; a longer one names the
  nearest place above it.
- Parsing keeps less memory for each node of a document, which reduces memory
  use when reading documents.
- In Python, `ParsedSource.locations` is a read-only mapping.

### Runs, incidents, and workers

- A loop of a few thousand items that runs after a wait now finishes in the
  recovery cycle that resumes it. Writing a transition's steps charged usage
  once for each step, and each step fact also refreshed its run's reservation,
  so a 2,000-item loop spent 7 to 15 s in PostgreSQL, past the 5 s a recovery
  scan may take. A transition's steps are now written and charged once per
  statement, and the same loop's writes take under 0.5 s. The usage charged and
  the refusals stay the same, except that a write whose rows both grow and
  shrink is checked against the usage limit with its net total.
- Two step tests one person starts at the same time in one environment wait for
  each other, up to 2 s, instead of the second being refused for capacity
  (`WV-OPERATION-CAPACITY`) while the first is written and started. The second
  is then counted and refused as `WV-STEPTEST-BUSY` when the person's limit is
  reached.
- Undoing a transaction with **Continue** whose block can never complete,
  because every way through it reaches a Fail step, now fails the run with
  `WV-TXN-ROLLED-BACK`, as without the setting. Continue has nothing to go on
  to, even when a step is written after the block; Continue with error output
  does go on. After the upgrade, a run that is already being undone ends the same
  way when its undo is done, at recovery's next scan or the worker's next report,
  and no recorded history changes. Marking such a transaction as reconciled with
  `completed` answers HTTP 422 `WV-RUNTIME-OUTPUT` instead of HTTP 500 while the
  run would go on after the block, and says to use Force end unless everything
  was undone; `compensated` and Force end work as before.
- Recovery works on each run, call, and event-triggered start on its own. When
  the work of one raises an unexpected error or its write is refused, recovery
  records nothing for it, logs its ID and environment with the error's type,
  code, and line, counts it in the new `weave.recovery_failures` metric, and
  tries it again after 5 seconds, doubling up to 5 minutes. The loop's health
  doesn't show these failures, so alert on the metric.
- Run input, signal payloads, webhook payloads, and a worker's result and lease
  are checked in a worker thread, and so are the schemas of a new webhook
  trigger, Kafka trigger, or worker release. Another request that changes the
  same project while a check runs waits up to 250 ms, then answers HTTP 429
  `WV-OPERATION-CAPACITY`, and can be sent again.
- These now run their checks and their JSON work in a worker thread: draft
  saves, reads, lists and exports; a project's catalog; published definitions;
  step tests; schedules; human task decisions; incident resolutions; provider
  and Kafka events; trigger and source changes; connection checks; the native
  connectors' payload checks; the reads of a run in requests and in recovery;
  and what a transition writes.
- Two decisions sent at once on one incident no longer answer HTTP 429
  `WV-OPERATION-CAPACITY` when the first takes more than 250 ms: the later one
  waits up to 2 seconds for it, then answers HTTP 409 `WV-INCIDENT-REVISION`. A
  caller without `incident.resolve` is refused with 403 before it waits.
- Purging a run also removes what its platform events left for event triggers:
  the stored event and the trigger start records that no longer name a kept run.
  A start record of a kept run stays, with its event emptied, until that run is
  purged too. A purge answers `409 WV-RUN-PURGE-BLOCKED`, naming the waiting
  start, while a trigger start still waits to run with one of the run's events;
  such a start runs or expires within a day.
- Workers and native connectors write log entries about the tasks they run.
  In a handler, `task_log().info("Checked the order", code="ORDER.CHECKED",
  items=3)` (from `firefly_weave.sdk.task_log`) writes an entry; the SDK
  redacts it, including the credential values the task leased, sends entries
  in batches of 50, every 2 seconds and before the task completes or fails,
  and never fails a task because a send failed. Native HTTP calls write one
  `HTTP.RESPONSE` entry with the method, host, status and duration, never the
  path, query, headers or body.
- `tasks.log` (`POST {environment}/tasks/logs`, capability `task.log`, which the
  `worker` role now holds) stores up to 50 entries only while the worker holds
  the task's current lease, and answers `409 WV-LOG-LEASE` otherwise. The
  platform takes the run, step and attempt from the lease, redacts every entry
  again by pattern (it never holds leased values, so workers hide those, as the
  SDK does), leaves out fields past 8 KiB an entry, and keeps 200 entries or
  64 KiB per attempt, 2,000 entries or 1 MiB per run, and
  `WEAVE_EXECUTION_LOG_DAILY_ENTRIES` (200,000) per environment a day; a spent
  quota answers `429 WV-LOG-QUOTA`.
- Triggers move to new versions of their workflow. `POST …/retarget` on a
  webhook, Kafka trigger, app event source, email source or platform-event
  trigger moves it to another activation of the same workflow, with the
  revision it read in `If-Match`; a webhook keeps its URL. The trigger then
  runs as the person who moved it, who needs every capability creating it
  needs, and the new version must take what the trigger delivers (`409
  WV-TRIGGER-SCHEMA-CHANGED` otherwise). Kafka triggers and app event sources
  get a new source binding and the old one is revoked.
- Email sources can be listed and read with `email.read`
  (`GET …/email/sources`), without mail, policy or mailbox positions.
- Draft test activations run a whole saved draft for real as test runs:
  `POST …/test-activations` (`step.test`, test calls on, the draft's side
  effect acknowledged), then `…/runs`, `…/listen` for a signed test URL
  (`trigger.manage`), and `DELETE` to retire it. Only its creator can use it,
  it expires within an hour, no list finds it, and turning test calls off
  stops it at once.
- Systems that take part in transactions can now prove they are safe to undo.
  `weave transactions conformance WORKFLOW --step ID` sends a step's own
  requests, as Weave builds them, in every order Weave can deliver them (a
  repeat, a cancel of a step that never ran, a step that arrives after its
  cancel) to an SDK worker or a PostgreSQL step, and reports each check without
  business values. SDK workers get `firefly_weave.sdk.participants.Fence`, which
  records each request in the worker's own PostgreSQL transaction. The built-in
  PostgreSQL connector now records a cancel or undo of an `idempotent-command`
  step, so a request for that step that arrives later fails `SQL_ALREADY_UNDONE`
  and changes nothing; the operation table keeps its shape.
- Stopping a platform-event trigger (`POST …/event-triggers/{identifier}/disable`)
  accepts an optional `If-Match`: a stop sent with an older revision answers
  `409 WV-REVISION` and leaves the trigger running, and the answer carries the
  stopped trigger's revision as its `ETag`. A stop without `If-Match` works as
  before.
- A transaction inside a Loop over items records how it ended, also when it ends
  together with its item, debug sessions list it, and its run can be purged.
  **Behavior change:** such a transaction now sends `transaction.completed`,
  `transaction.compensated`, `transaction.cancelled` or `transaction.reconciled`,
  once per item, so event subscriptions receive it and the workflows whose event
  trigger listens to it start. `transaction.in_doubt` and
  `transaction.force_ended` were already sent. The server repairs the records
  that earlier versions left open, without sending their events.
- A purge that Weave refuses because it had no time to read how every transaction
  of the run ended keeps whole records or none, and its
  `WV-RUN-PURGE-BLOCKED` says which: purge the run again, or make room first when
  the project's storage is full. It also names a transaction whose outcome the
  run's history doesn't show. A run too large to load is no longer kept from
  stopping by a record of an ended transaction.
- Marking a transaction as reconciled, or force ending it, while another of its
  steps or confirms is queued or claimed no longer suspends the run with
  `WV-RUNTIME-EVENT` or stops the environment's recovery. That work is canceled,
  its lease is revoked, a late report answers `409 WV-LEASE`, and the run goes on
  or ends as decided. Environments an earlier version left stuck recover by
  themselves.
- A transaction in doubt behind more than one incident can be decided: each
  incident takes a decision, Mark as reconciled and Force end close all of them,
  and the person is recorded on each. A run an earlier version left suspended
  goes on from its incident (`retry_safe` closes one with nothing left to decide,
  recorded as `leftover`), and pausing a suspended run that shows no incident
  brings it back. An incident can open again under the same ID.
- A decision is checked against the deadlines and called runs that fell due
  before it: one taken on an older view answers `409 WV-INCIDENT-REVISION` and
  changes nothing. A `receipt_id` already used in the run answers
  `409 WV-INCIDENT-RECEIPT-CONFLICT`. A decision is no longer refused when, in
  the same event, another transaction finished its block. Force end applies only
  what ends the run, and it works at a full byte quota and for a run held for
  its size. The `run.cancel` audit row lists the incidents it closed in
  `closed`.
- **Behavior change:** `incidents.resolve` answers
  `422 WV-TXN-RECONCILE-INCOMPLETE` when a record leaves out a step whose end
  Weave doesn't know; an incident's revision rises with its transaction; a
  cancel with `skip_undo` answers `409 WV-TXN-IN-DOUBT` while the run has an
  open transaction and any incident in doubt is open. `transaction.in_doubt` is
  sent again when another incident holds the transaction. Upgrade CLIs, SDKs,
  and Studio with the server.
- A page of incidents ends before 8 MiB with a `next_cursor`, where it used to
  answer `429`, so a page can hold fewer than `limit` incidents and still have
  more after it.
- A step that fails for good beside the one that can't be undone is no longer
  lost: it goes back with the transaction, or waits for a person once that one
  went through.
- It happened works after a called step's time is up, also when its run ended
  badly, and a run that fails as one of its transactions finishes ends.
- A simulated cancel while a transaction is in doubt answers `WV-DEBUG-STATE`,
  as a platform does.
- Incident lists filter by `priority` (`high` for transactions in doubt,
  `normal` for every other incident), each with its own cursor.
- A settle timeout names the in-doubt incidents of the called runs it waits for
  (`waits_on`), and they name it (`held_by`). Called transaction steps name
  their run (`child_run_id`).
- The environment summary counts the transactions in doubt and those being
  undone, and incidents of transactions in doubt lead **Needs attention**.
- Alert rules can watch `transactions.in_doubt` and
  `transactions.undo_age_seconds`; a rule on either needs `run.read`. Every
  environment gets the rule "Transactions in doubt" (critical), an existing one
  at the alert evaluator's next visit, and "A transaction has been undoing over
  1 hour" is suggested.
- A run's transactions name the workflow run that resolved them: a
  `runs.transactions` resolution applied by a workflow run's resolve step
  carries `workflow_run_id`, as the incident's resolution does; a resolution by
  a person leaves it out.
- Webhooks check a route's `max_body_bytes` after the signature and before
  reading the body.

### Operations

- `runs.logs` now answers: a run's log merges the engine's entries, worded from
  its events (the step and an error code only), with what its workers and
  connectors wrote. The new `execution_logs.list` reads entries across runs,
  newest first, with failed, timed-out and canceled runs and failed steps as
  engine entries, filters by time, workflow, level, code, step and message
  text, and leaves test runs out unless asked. Both need `run.read`; an entry
  of a run whose details are withheld is a row without text.
- Log entries are kept `WEAVE_EXECUTION_LOG_RETENTION_DAYS` (7 by default, 1 to
  30), go with their run when it is purged, and count toward no usage;
  `operations_retention.read` lists their period.
- Container logs: a person with the new `deployment_log_reader` role and
  `deployment.read` on a target asks for a snapshot of what its worker
  containers printed (`deployment_log_requests.create`, `POST
  {environment}/deployment-log-requests`, with an `Idempotency-Key`), up to 5
  members, from 60 seconds to 24 hours back and 1 to 1,000 lines each, and
  reads it with `deployment_log_requests.read`. The local owner gets
  `deployment_log_reader`. The target's runner claims the request beside its
  jobs (`deployment_runners.claim_logs`, `deployment_runners.report_logs`),
  reads only worker containers or pods it observed itself with a fixed
  `docker logs` or `kubectl logs` argument list (with `--previous` too for a
  pod whose container restarted; each member says how often it restarted and
  how many of its lines came from the previous container), and redacts and
  cuts each line to 2 KiB and the snapshot to 256 KiB; the platform redacts
  every line again. A target takes 10 requests a minute (`429 WV-LOG-RATE`), a
  runner out of touch for 90 seconds answers `409 WV-RUNNER-OFFLINE`, a
  request no runner answered within 2 minutes reads failed, and a request and
  its snapshot are deleted an hour after it was made.
- Deployment targets and runner policies gain the capability `read_logs`
  (Compose and Kubernetes). local-docker and connected cluster targets hold it;
  an existing local-docker target gains it on the next `weave platform up`, and
  a cluster runner's Role may `get` `pods/log` in its workers namespace. A
  runner whose target lacks `read_logs` registers without it and keeps running
  its jobs.

### AI and connections

- Weave AI reads every attachment of a question as the principal of the
  credential that asked, so each owning service checks and audits that
  credential; it no longer substitutes the principal reloaded from storage,
  whose authorization records named no identity.
- Weave AI discards a reply when a run attachment's run becomes classified,
  blocked by policy or purged between the read sent to the model and the read
  after the reply.
- Configuring Weave AI reads the provider connection and writes the
  `lumi.configure` audit record as the credential that asked, so the
  connection's owning check and the audit name that credential.
- AI agents can remember a conversation across runs. With
  `memory: {scope: conversation, key: <expression>}`, each run loads what earlier
  runs with the same key remembered (the newest `window` messages, as one data
  message before the prompt) and appends its prompt and final answer when the
  agent completes. Prompts are scrubbed of secret patterns and answers redacted
  by the step's output schema before they are kept. The key must read as text of
  1 to 256 characters and never a secret; the platform stores only the SHA-256 of
  the workflow's name and the key. A conversation is kept `ttlSeconds` (30 days
  by default, 1 hour to 365 days) after its last exchange, and the operations
  loop deletes expired ones. Test runs, and the workflows they call, neither load
  nor remember. The platform now advertises the `ai.memory` language feature.
- `agent_conversations.list` and `.read` (`run.read`) and
  `agent_conversations.delete` and `.purge_workflow` (`run.purge`, audited) list,
  read and delete conversations by workflow and key hash; the SDK
  (`list_agent_conversations`, `read_agent_conversation`,
  `delete_agent_conversation`, `purge_workflow_conversations`) and
  `weave agent-conversations` hash a key on the client. A delete names up to 100
  runs that loaded the conversation.
- Runs record a `memory_loaded` event with the loaded messages; history, export
  and replay read it, and replay checks it against its receipt
  (`WV-REPLAY-MEMORY`, `WV-REPLAY-MEMORY-PROVENANCE`). The run log says a step
  loaded its conversation, and the agent log's memory row names the
  conversation's key hash, version and expiry.
- The simulator answers a conversation load from the `memory` seed of the
  agent's saved turns, and never reads a stored conversation.
- The compiler refuses an action step whose Action runs an AI model, such as
  `weave-agentic-generate` (`WV-COMP-AGENT_ACTION`), as it already refused the
  AI agent turn: an action step has no AI profile, so activation could never
  check its model against the AI policy. Activation now refuses a workflow
  version compiled before this fix (`WV-ACTIVATION-AI-RESERVED`). Activations
  made earlier keep starting runs, and their action step runs the model without
  an AI step's guards until it is moved into an AI step and the workflow is
  activated again; the worker still refuses a model the AI policy doesn't
  approve (`LLM_POLICY`).
- An AI agent turn or AI step that fails for good because of its model names
  the model's own code, such as `LLM_NO_TOOL_SUPPORT`, `LLM_CONTEXT_LIMIT` or
  `LLM_UNREACHABLE`: it is the incident's `origin_code` ("First reported as" in
  Studio) and the turn's `error` in the Agent log. The incident's `code` is
  unchanged.
- A connection secret whose value has no printable character other than white
  space counts as missing.

### Studio, desktop app, and CLI

- After a step test, Execute no longer reuses the output it returned; pin the
  output to use it in Execute. Editing a pinned output keeps the run it came
  from.
- Studio shows a Text template step as "Text template" with a text cursor icon
  on its tile, in the step details header, the run log, the data pickers, the
  Input pane and the transaction group dialog. An empty Text field says how to
  add data from earlier steps.
- The output of a text template or a joined list shows as Text, not Yes/No, in
  the data picker and in formula checks.
- On a platform without text templates, a field that takes templates says why
  `{{` stays as typed and why a saved template shows no result, with an Update
  the platform link.
- On the Runs tab, step details show a step's fields and Settings as the version
  the run used set them, including a transaction's hold and undo settings. For a
  step that version doesn't have, or a run whose version Studio can't read, they
  show the draft's values, and the note above them says so.
- A run's header caption wraps between its parts instead of cutting them. A
  failed run's step and code, when it started, and how long it took stay whole
  on a desktop and a phone.
- A run on hold says how long it has been on hold ("on hold for 12 min 1 s")
  instead of "running for".
- A toast over the canvas, such as "Loaded the test data", sits 16 px above the
  zoom and Fit view tools instead of covering them.
- On a canvas under 768 px, a recorded run whose transaction ends the workflow
  opens without empty room after it, and a tall workflow that fits across opens
  centered.
- A call step's business key, like a transaction's, never shows what it resolves
  to with test data or in a recorded run.
- Studio lets a refusal stand, instead of sending the request again, when its
  `Retry-After` asks for more than 5 seconds or can't be read (an HTTP date, an
  empty value, or a negative number), as the SDK does.
- Studio builds transactions. **Add a step › Flow › Transaction** draws a frame
  where the platform lists `flow.transaction`, and **Group in a transaction**
  turns steps next to each other into one in one undo step, after listing the
  later reads that would break. The transaction's step details set its result,
  business key, how long it holds reservations, its undo retries, when Weave
  gives up undoing, and On error.
- Each step of a transaction says how it is undone in **How it's undone**:
  reserve then confirm, an action or workflow that reverses it, or can't be
  undone. The undo pickers list published actions and workflows with whether
  each reads or changes data, and say why one can't be used; inside an undo step
  the data picker starts with **This step's undo**. A dashed **Point of no
  return** follows the step that can't be undone. Diagnostics and step details
  fix a transaction's problems in one click, such as **Move to end**, **Move
  out** and **Set Hold for**, and **Publish** lists the problems that remain.
- **Simulate a failure** fails a step or its undo, release or confirm inside a
  transaction, and **Execute workflow** plays the undo steps in the order Weave
  runs them. The run summary says whether the transaction was undone, canceled
  or left in doubt. Execute step on a step inside a transaction leaves the
  transaction open unless the step comes after the one that can't be undone.
- Execute, and Continue in the run log, move the clock to the waits inside
  called workflows, so a **Call a workflow** step whose workflow waits runs to
  its end. Execute stops a simulated run just before its 30-second limit and
  says so, and loops with waits simulate in time proportional to their items.
- The Runs tab shows a recorded run's transactions: the frame's state, each
  step's word, and a run in doubt's caption, with **Open in Operate**. On a
  phone, a run opens with how its transaction stands in view. **Debug in
  editor** copies the failure that undid a transaction; for a stuck undo,
  release or confirm, it names the **Simulate a failure…** choice that
  reproduces it.
- Studio shows the platform's sentences for `WV-TXN-RECONCILE-INCOMPLETE` and
  `WV-TXN-RUN-OVERSIZED`. A number or duration box keeps what is typed until it
  is left, and a dialog that scrolls, such as Publish on a phone, shows the focus
  ring when the keyboard reaches it.
- The Studio guide describes running steps as a transaction, and the
  simulation reference describes how Studio executes them.
- Studio builds workflows that start from platform events, for example to tell a
  team that a transaction needs attention. **+ › Triggers › Platform event** adds
  the trigger; its step details choose the events and the workflows, check the
  workflow's input, and generate or paste a sample event for test runs. Activating
  the workflow creates the trigger, moves it to the new version, or replaces it
  when the version reacts to other events or workflows: the dialog shows what
  reacts now beside what will, asks before a stop that skips waiting events, names
  the events a stop ends when the two triggers share none, and offers a stop it still
  owes at the next activation.
  The **Starts** tab shows what the trigger started, why an event started nothing,
  **Open run**, and **Stop it** for a second trigger that still reacts. Diagnostics
  opens the trigger on what fixes it. See "React to a transaction" in the Studio
  guide.
- Studio activates a later version of a workflow on a platform: it names the
  activation it replaces, says when someone activated the workflow meanwhile, and
  activates only in the environment, and as the person, its dialog opened with.
  Before, the platform refused every activation after the first. Each trigger's
  result after an activation has an icon.
- Test data, pasted or loaded from a file, no longer keeps a real platform event's
  event, run, and incident IDs.
- In step details, a field's name shows whole beside its test value, and **Docs**
  is no longer one of the tabs for screen readers.
- Studio handles step errors. A step's **On error** setting (stop the run,
  continue, or continue with error output) and its **Result on error** are in
  step details; the canvas draws an error path under the step with its Success
  and Error outputs, and **Add a step** builds it. Later steps and formulas
  read a step's error (`steps.<id>.error`) where it can fail, and the data
  picker and the formula preview show it.
- **Simulate a failure** gives a step a failure in test data: its code, for
  one loop item or every item, and an outcome for steps that act outside the
  run (a Transform or a Decision table fails as Didn't start). Execute step
  and Execute workflow then mark the step **Failed, continued**, the run log
  says **Succeeded with errors** and lists the error path under its step, and a
  loop's handled items let it finish. Execute leaves out a simulated failure
  its step can no longer take, and says why.
- The Runs tab shows runs that went on after a step failed: "Succeeded with
  errors" in the list and header, a **With handled errors** filter, the step's
  code and the way taken on the canvas, and the error banner in step details.
  **Debug in editor** copies each handled failure (code, outcome and attempts,
  never the message) as a simulated failure, and a wait that timed out or a
  human task that expired as its Time out or Expire answer.
- On touch screens and below 768 px, a step's Success and Error outputs and an
  empty error path's **Add a step** slot take a 44 px tap.
- The Python SDK and the typed CLI send a request again when the platform
  refused it before admitting it (HTTP 429 `WV-OPERATION-CAPACITY` or
  `WV-REQUEST-CAPACITY`): a `GET`, or a change that carries an idempotency key,
  with the same body, key, and token. Each pause lasts at least `Retry-After`
  and grows from half a second to 5 seconds; the client stops after 4 sends or
  15 seconds, and lets the refusal stand at once when `Retry-After` asks for
  more than 5 seconds or can't be read as whole seconds. A change without a key
  is never sent again, and a client closed during a pause sends nothing more.
  `WeaveClient(..., resend=None)` turns this off, and `WeaveError.retry_after`
  gives the refusal's `Retry-After` in seconds. The `weave platform cluster`
  commands keep their 60-second window on the same policy.
- The Studio host bridge forwards webhooks, schedules, Kafka triggers, app
  event sources and draft test activations; every operation is still
  authorized by the server.
- Step details list the connections you can use in the environment Studio is
  connected to, test them, and keep your choice on this computer; Create
  connection and Edit open the API connection form in a side sheet.
- Execute in *environment* in step details runs one step of the saved draft for
  real as a test run, asking first for steps that change data; its output shows
  the run it came from, and Pin output keeps it as test data from that run.
- File references in step data show as files, with Download for files a real run
  returned.
- Every change Studio sends names the signed-in person, so a change never runs as
  someone else after a sign-in elsewhere.
- The Studio guide no longer says that testing an HTTP connection sends no
  request.
- A run's page in Operate › Runs has a **Logs** section after **Steps**: the
  run's log entries oldest first, each with its time, level, source, step and
  message, how many values the platform hid, whether a long message was
  shortened, and a worker's code and fields; **Level** and **Step** narrow it,
  and while the run is still going new entries arrive at the bottom every 5
  seconds.
- **Operate › Logs** (needs `run.read`) searches log entries across the
  environment's runs: the last hour from Warning up by default, filters for
  time (up to 7 days), level, workflow, step, code, message text (6 hours at
  most) and test runs, **Follow** every 10 seconds, and **Load older
  entries**. Every filter but the message is kept in the address; the message
  never leaves the page.
- The activation dialog checks that the platform runs the workflow's language
  features, chooses each required connection from this computer's dev binding
  or the only one you may bind (an optional one only from a dev binding), pins
  each called workflow's current activation, and says what activating does to
  each trigger: create it, move it with the same URL, or leave an earlier
  version's running with **Stop it**. After the activation it sets the
  triggers up row by row and names each one it created, moved or stopped; a
  row that fails says why with **Retry** and never undoes the activation.
- Trigger step details: a webhook's name, secret and separate test secret,
  with its production URL after activation; a schedule's calendar with its
  next five times; a Kafka trigger's cluster and topic; an email trigger's
  input; an app event source's app and event. **Listen for test event** gives
  a webhook a test URL and a signed cURL that reads the test secret from your
  shell, never from its command line, and the request's payload becomes the
  workflow's test input.
- **Execute workflow in *environment*** runs the saved draft for real as a
  test run, asks first when steps change data there, and follows the run in
  the Runs tab. The test activation behind it is retired when the draft
  changes, the editor closes, or you switch account or environment.
- Publish… in the More menu is disabled with its reason when your account
  can't publish.
- Studio has a **Call a workflow** step: choose a callable version from the
  project's published workflows or a draft on this computer, map its input,
  choose whether to wait for the result and what happens if it fails, and open
  the called workflow. The **Called by a workflow** trigger says who can call a
  workflow, its interface, and which published workflows call it, with Allow it.
- Execute workflow runs the called workflows kept on this computer; the run log
  shows their steps under each call, and test output can be set for a step
  inside one. A step inside a called workflow that needs test data now stops
  there instead of failing the test with a server error.
- On the Runs tab, a call step's Output names the run it started, says how it
  went, and opens it.
- Studio guides connecting a local kind or k3d cluster. **Operate › Clusters ›
  Add target › Connect a cluster** shows the `weave platform cluster create`
  and `weave platform cluster connect` commands for the provider, cluster name
  and namespace you choose, with **Copy** and what each command changes, and
  refuses the names the command line refuses. While the wizard stays open,
  Studio checks every 5 seconds and shows **Cluster connected** once the new
  target's runner is online, with **Open target** and **New change request**;
  it also says when the target is registered but its runner hasn't made
  contact, when it is already connected, or when another target has the name.
  It only reads targets, runners and observations. **Register a cluster** is
  no longer under Kubernetes: to register a cluster that isn't on this
  computer, use **Add target › Other** and **Register target**. See [Connect a
  kind or k3d cluster on this
  computer](docs/operations/cluster-management.md#connect-a-kind-or-k3d-cluster-on-this-computer).
- In Settings, changing *When Studio opens* quickly with the arrow keys no
  longer loses the last choice: an earlier save's answer no longer checks the
  choice you just left.
- Operate › Logs has two tabs, Run logs and Container logs. Container logs
  chooses a target, a worker component, up to five members, Since and Last
  lines; **Fetch logs** shows each member's lines with **Copy** and
  **Download** (plain text), marks a restarted pod's previous lines, and says
  which chosen member couldn't be read; **Follow** asks quietly for a new
  snapshot every 10 seconds while the page is open.
- Studio edits loops (Loop over items): a loop draws as a frame around the steps it repeats, with its list and
  limits (At a time, Up to, Results, Result per item) in step details. Inside a loop, one item picker chooses the
  item that the Input and Output panes, previews, pins and Execute step use; Pin for every item pins one output
  that every item without a pin of its own uses. Execute workflow follows the items on the frame and lists each
  item in the run log, the failed one open on its steps and error, and a list longer than Up to fails the loop as
  a real run does. On the Runs tab, a recorded loop has an item chip, failed items first, and step details open on
  the same item. Execute workflow also stops at any step where a real run would stop on an incident.
- An AI task can be tried in step details. Generate sample keeps a sample
  answer as the task's saved turn, and Keep as test data on a real answer
  keeps that answer with the run it came from; Execute step replays the saved
  turn without calling a model. The keep button stays pressed while the
  answer shown is the kept one, and a second click removes it with Undo.
  The Output pane shows a text answer in full (eight lines, then Show all)
  and the model requests and tokens ("1 request · 812 in · 64 out tokens",
  or "No model call · replayed the saved answer").
- Execute in an environment runs an AI task as a step test, with its prompt,
  context and AI settings, on the connection chosen with its model; choosing a
  model now keeps that connection as the slot's binding on this computer. A
  local connection runs at once; any other asks first and names the cost
  ("This calls qwen3:4b on OpenAI (openai-prod) and may incur cost.").
- A step test of an AI task checks the step's inputs like a compile: it starts
  only when what its prompt and context read in the saved draft was checked
  (`WV-STEPTEST-DRAFT` otherwise), and when its model and connection pass the
  AI policy, as for an activation. Steps the prompt and context don't read
  needn't be finished.
- Studio's data scope lists the platform event's fields under `/input`, the
  local host serves the event's schema at `GET /studio/contracts/platform-event`,
  and Execute and saved test data accept a sample platform event as input. A
  project catalog that brings its own schema under that name is still refused
  when the workflow compiles.
- Studio's first page is smaller: the Operate pages, Settings and the record
  lists load through one shared page area, and another page opens at the top.
- **Operate › Alerts** (needs `alert.read`) shows the alerts firing now, with
  each channel's notification status and **Acknowledge**, and the alerts
  resolved in the last 7 days; **Rules** shows where each rule stands, with an
  editor that previews a rule before saving and **Suggested rules**; **Channels**
  shows who each email channel reaches and who it can't. Acknowledging and
  changing rules and channels need `alert.manage`. The navigation entry counts
  firing alerts and turns red while one is critical.
- **Settings › Administration** (needs `status.read`) shows the platform's
  version and uptime, compatibility with **Run check**, allowed alert email
  domains and recorded opt-ins, approval notification channels, retention plans
  with **Apply**, telemetry export, and how long operations data is kept; each
  section says what access it needs when you lack it. **Settings › Preferences**
  adds **My alert address**.
- **Operate › Runs** shows the state of each run's worst transaction in a
  **Transaction** column, and **Needs attention** and **More filters ›
  Transaction** filter on it. A run's detail has a **Transactions** section with
  each transaction's steps, how each is undone, its operation keys, and how it
  was resolved. From there, **Cancel run** undoes a run's unfinished
  transactions before it ends, and **Cancel without undoing** lists what stays
  done in other systems and asks for a reason and the run's short ID.
- **Operate › Overview** counts the transactions in doubt and those being
  undone, and links to the runs that need attention. The alert rule editor says
  that the two signals about transactions count the whole environment.
- **Operate › Incidents** lists transactions in doubt first, under **High
  priority**, and groups a caller's settle timeout with the called run's
  incident to resolve first. The drawer of a transaction in doubt shows its
  record, what stays applied, its business key, and the related incidents. An
  incident of a transaction in a loop names its iteration, such as `hold[3]`, in
  its row, its drawer, and its case.
- For a transaction in doubt, **Operate › Incidents** offers the decisions that
  fit it and the person: retry the undo, release, confirm, or step, **Wait
  again**, **Mark as reconciled** with a checklist of every step whose end Weave
  doesn't know, **It happened** or **It didn't happen** for the step that can't
  be undone, and **Force end**.
- Mark as reconciled asks about every step after the point of no return that
  failed behind its own open incident, whichever incident it is opened from. A
  record the platform refuses for a step it leaves out
  (`WV-TXN-RECONCILE-INCOMPLETE`) is read again and shown under the checklist.
- An incident whose transaction a person already ended offers only **Continue
  the run**, which closes it, and **Force end**.
- A typed result is refused when a number or a repeated key would be sent as
  another value, in **Resolve incident** too.
- **Cancel without undoing** is offered for a run the platform can't read, too
  large or withheld, as its way out; its dialog says Studio can't list what
  stays done.
- For a withheld run, the **Cancel without undoing** dialog says that Weave
  won't undo the steps already done and that Studio can't list them, so check
  the other systems after the run ends. It says that the run's transactions end
  **Force ended** only for a run too large to read.
- On a run with more than 500 transactions, **Cancel without undoing** still
  says when one of them is in doubt.
- Studio's Incidents page works with earlier platforms: 0.1.0a16 to 0.1.0a19,
  which refuse `priority`, and older ones, which ignore it, show one list
  without a **High priority** band.
- A refresh of the Incidents page keeps the keyboard focus on its incident's
  row, in one list, in the bands, and in a case. When an incident leaves the
  list, the focus goes to the next row, and it stays on **Try again** when an
  incident fails in another way. Closing the drawer returns the focus to the row
  that opened it, or to the list when the drawer sits beside it.
- An incident that can't be found or is refused offers **Try again**, and
  **Open** on a case member that isn't in the list reads it again. An incident
  still being read doesn't open after the address stops naming it, and a
  decided incident's drawer keeps when it opened and its workflow.

### Development and testing

- CI runs the unit and contract tests in four parts, each on its own runner
  with one pytest worker, and the other offline checks on a fifth; the
  `offline` check passes only when all five pass. `scripts/check.py
  --unit-part N/4` runs one part and `--skip-unit-tests` the rest, and a stage
  that runs past its time limit now says so: "Stage <name> failed: it reached
  its limit of <time> and was stopped."
- A unit or contract test that hangs ends the local gate and CI after 10 minutes,
  named as `FAILED`, with the files, lines, and functions where its threads wait,
  instead of holding the stage for an hour without a name. The stage also fails
  when a pytest worker stops early or no test passes.
- Studio's tests no longer fail on a busy machine: page clocks advance with
  `runFor` instead of `fastForward` in the approvals, connect wizard and
  incidents specs, canvas tidy is bounded by the work it does instead of
  wall-clock time, step details and loop data wait for the state they check
  instead of sleeping, and browser workers answer scope questions from one
  Python process each.
- Studio's timed browser tests pause the page clock, so only the test moves
  it: the approvals countdown, the connect wizard's polls and the incidents
  reload are checked to the interval, and a reload every 20 s no longer
  passes a check of every 15 s. A scope process that answers with a line that
  isn't an answer (not JSON, or JSON without a scope or an error) fails that
  one question instead of every later one, and a scope process that ends
  quotes the end of its stderr.
- CI has a manual job that runs the PostgreSQL integration tests against
  PostgreSQL 17; it moves to every pull request once the tests that depend on
  timing pass on a hosted runner. The tests that need Kafka, Keycloak, a built
  image, or the owned Docker context run in the release gate.
- Every workflow job has a timeout, and Acceptance and Desktop installers wait
  for a draft pull request to be marked ready.
- The fixture worker writes a log entry for each task, and a warning with a
  test-only `note` input, which the acceptance journeys and
  `tests/e2e/test_operations_logs.py` use to prove a planted secret never
  reaches log answers or stored entries.
- The `ai` acceptance profile runs an AI task of a saved draft for real as a
  step test (J4.16), with a text and a structured result, checking structure
  only and recording requests, tokens and times.
- The `cluster` and `k3d` acceptance profiles run
  `tests/browser/cluster-connect-real.spec.ts`: Studio copies the connect
  command for a namespace of the run's cluster, the command runs as copied,
  and Studio must show **Cluster connected** within 15 seconds of its end.
- A Security scans workflow runs on pull requests and on `main`: gitleaks over
  the files and the new commits, and trivy over the lockfiles (development
  dependencies included), Dockerfiles and Kubernetes manifests, both pinned to
  checksummed releases. A high or critical finding fails it; the reviewed false
  positives are listed in `.gitleaks.toml` at the repository root, each anchored
  to its exact block, so local scans and pre-commit hooks read them too.
- Every third-party action is pinned by commit, each job gets only the token
  permissions it needs, and the release gate runs in its own workflow, started by
  hand.
- The desktop installer jobs fetch crates again when crates.io breaks off a
  download.

### Versions and schema

- Bump the Python package and browser Studio bundle to `0.1.0a20` and the
  desktop product to `0.1.0-alpha.20`; the native internal installer counter is
  `0.1.20`.
- Pin the Agentic and Files 0.1.12 packages to core 0.1.0a20.
- Schema revision becomes `0050_usage_charge_per_statement`, with eight new
  migrations, `0043_operations_logs` to `0050_usage_charge_per_statement`. One
  role is added, `deployment_log_reader`, which `weave platform up` grants to
  the local owner and no existing account gains. See
  [upgrade a platform safely](docs/operations/upgrades.md) for what the upgrade
  involves and the behavior changes to check.
- `0050_usage_charge_per_statement` charges the usage of `step_instances` and
  `step_facts` once per statement instead of once per row. No row or counter
  changes. Replacing the two tables' triggers locks them against reads and
  writes until the upgrade commits; on a copy with 1,000,000 step facts and
  200,000 step instances it took 0.15 to 0.32 s.
- `0047_event_trigger_purge` adds indexes on
  `event_trigger_payloads(source_run_id)` and `event_trigger_starts(event_id)`
  and removes, once, the trigger rows left by runs purged before it; like
  earlier backfills it needs explicit `EXECUTE` on `weave_tenant_ids()`. See the
  upgrade guide for its locks and run time.
- `0048_operations_step_fact_keys` adds a partial index on `step_facts` for agent
  and transaction phase keys, which the agent log reads as key ranges.
- `0049_unsettled_transactions` adds a partial index on `run_transactions` that
  holds only the unsettled records, which the operations loop repairs. A server
  of an earlier version can't read a debug session that holds ended transactions
  of a loop. See the upgrade guide for what to check first and what the repair
  does.
- `0043_operations_logs` adds the empty `execution_logs` and
  `execution_log_days` tables and adds the role check again with the same
  roles; see the upgrade guide. Upgrade CLIs and SDKs with the server:
  `operations_retention.read` gains the record `execution_logs`, which earlier
  clients refuse with `502 WV-WIRE`. A worker built with this SDK against an
  earlier server drops its log entries and runs its tasks as before.
- `0044_editor_trigger_retarget` adds `revision` to webhooks, Kafka triggers,
  app event sources and email sources, lets a source get a new binding once
  its old one is revoked, and lets the test activation purge remove listen
  routes. Webhook, Kafka trigger and app event source answers add `revision`,
  which earlier CLIs and SDKs refuse: upgrade them with the server.
- `0045_ai_agent_conversations` adds `agent_conversations` and
  `agent_memory_loads`, scoped by row-level security and charged to usage.
  Purging a run deletes its loads and keeps the conversation; deleting an
  environment deletes both.
- `0046_operations_log_requests` adds the empty `deployment_log_requests` and
  `deployment_log_snapshots` tables with row-level security and adds the role
  check again with `deployment_log_reader`. Upgrade the server before runners
  and CLIs: earlier ones refuse the `read_logs` capability.
- Security: Studio's development tools update `@angular/cli` and
  `@angular/build` to 22.2.5, which bring the Angular CLI's MCP server to
  2.3.1 (GHSA-46jr-4wx8-v453, GHSA-f897-62hf-6gxq, GHSA-jm63-cq47-j5jp,
  GHSA-rvq5-wwqv-78pq), zod to 4.6.6 (GHSA-mrhx-c7xc-m3w5) and the Vite
  development server to 8.3.5 (GHSA-587h-7wmj-h5pm, GHSA-698v-4r3x-3vcv,
  GHSA-9jrq-w75r-8gcw, GHSA-r825-w8mm-5pxw, GHSA-rq7h-c2jc-7f22,
  GHSA-vfpm-58rq-9qcg); Vitest goes to 4.1.12 (GHSA-qxg6-89mg-rqv8,
  GHSA-xp26-3454-mjgp) and fast-uri to 3.1.9 (GHSA-333x-w4r6-6crp,
  GHSA-w74x-v6f9-j3xg, GHSA-wjr9-j795-jxcr, GHSA-xhq7-xmqj-769h). None of
  them is in the Studio bundle. An npm override in `studio/package.json`
  keeps the Angular builder's own rolldown at 1.2.8: from 1.2.9, rolldown
  keeps `/* @__PURE__ */` comments in the chunks Angular's chunk optimizer
  writes, which made Studio's first page 2,438 bytes larger. Vite keeps
  rolldown 1.2.15. The override goes once Angular's chunk optimizer passes a
  comments option to rolldown, or rolldown stops keeping those comments.
- Security: opentelemetry-api is updated to 1.45.2 (GHSA-mf5v-w3w3-f6cg,
  GHSA-xcq7-p3pf-p88h) in the server and both workers. The Agentic worker
  also updates joserfc to 1.7.6 (GHSA-9pg5-8c7x-5hfx), fastmcp-slim to 4.1.2
  (GHSA-7xgj-8392-5q4r, GHSA-vqqp-x5qm-5qp4) and logfire to 5.2.0, the first
  release that accepts OpenTelemetry 1.45.
- Security: the desktop app updates tokio to 1.53.3 (RUSTSEC-2026-0386).
- Security: the desktop app updates url to 2.5.9 (RUSTSEC-2026-0592). On Windows
  and Linux, a nested `blob:` link could crash the app or be accepted as one of
  its own pages; the app now refuses it.
- Security: the desktop app updates cookie to 0.18.3 (RUSTSEC-2026-0594). The app
  doesn't use private cookies and wasn't affected.

Verified on macOS (Apple silicon) on 2026-11-30, before the release pull
request: the full local check gate (17 stages, including the unit and contract
tests, the Agentic and Files worker suites, and building, installing, and
checking the core and worker packages); the PostgreSQL
integration tests that CI's integration job runs; the integration tests that
need Keycloak, Kafka, or the release images, against those real services; the
release acceptance profile against a real Docker platform with PostgreSQL 17
and Keycloak 26.7.4, in a complete run with every stage passed; and Studio's
browser tests. The desktop installers on Windows and Linux beyond their CI
builds, Developer ID signing, and Apple notarization are **not verified** for
this release. macOS installers remain ad-hoc signed and not notarized, and
Windows installers remain unsigned.

## 0.1.0a19

### Workflow language

- Workflows can start from platform events. Declare `eventTrigger` with the
  transaction events a workflow accepts and give it
  `inputSchema: {$ref: weave.platform-event-v1}`, then bind it with
  `weave triggers events create`, which needs `trigger.manage`, `run.start`,
  and `run.read`. Each event starts each matching trigger's workflow once, as
  the trigger's owner; a chain of reactions stops at three deep and at 64
  starts per first event, and runs started this way show the origin
  **Platform event**. Disabling a trigger stops its starts at once.
  `weave triggers events starts` lists what each event started or why it
  started nothing, `weave.event_starts` counts the starts, and the platform
  lists `flow.eventTrigger`. Migration `0041_language_event_triggers` adds the
  trigger tables.
- Before you upgrade, note that the schema name `weave.platform-event-v1` is now
  the platform's: while a catalog has its own schema under that name, compiles
  against it fail with `WV-COMP-RESERVED_SCHEMA`, even for workflows that don't
  use it, until the schema is renamed. Run views gain the origin `event`, so
  clients that read run origins strictly need the new value.

### Runs, incidents, and workers

- A worker keeps running when the platform's API restarts, for example after
  `weave platform ai enable`, and claims again once the API answers. When a
  claim can't reach the platform (the connection is refused, drops, or times
  out, or the API answers 429, 502, 503, or 504), the SDK's `Worker` claims
  again after a wait that doubles up to 10 seconds, each a random time in its
  upper half, so the first is 0.25 to 0.5 seconds (`claim_retry_seconds`,
  `max_claim_retry_seconds`, at most 300 seconds), and `stop()` ends the wait
  at once; 401, 403, a refused release, a server certificate it can't verify,
  and every other failed claim still stop it with that error. Workers that
  local operations deploy now start again when they stop on their own
  (`restart: unless-stopped`); one that `weave platform stop` or a change
  request stopped stays stopped.

### Operations

- Alerts on operations signals. People with the new `alert_manager` role
  create alert rules on a fixed list of signals (run failure rate, failed runs,
  run duration, waiting tasks, event and provider backlogs, open incidents,
  workers, offline runners, deployments that need reconciling, degraded
  platform components), preview a rule's current value, and acknowledge firing
  alerts. The scheduler evaluates each environment's rules every 30 seconds, or
  less often in an installation with many tenants or environments; a rule
  fires once its condition has held for its For time and resolves once it has
  been clear for its For time or a minute, whichever is longer. The
  environment summary counts firing alerts for alert readers, and only
  critical ones show under **Needs attention**, ahead of every other item.
  Signed webhook subscribers to the new `alert.transition` event receive each
  firing and resolve, without the rule's name or any recipient. Every
  environment gets the rule "A platform component is degraded" once. Upgrade
  CLIs and SDKs with the server: the environment summary gains an `alerts`
  section and the attention kind `alert`, which earlier clients refuse with
  `502 WV-WIRE`.
- Alert email. A channel sends as the person who last saved it, one message per
  recipient, to project members at the address each member saved for
  themselves, or to outside addresses whose domain an administrator allowed and
  whose opt-in an administrator recorded; both are checked again at every send.
  Mail has fixed text and no link, is budgeted (one message per rule and
  channel every 15 minutes; 40 per rule, 60 per environment, and 20 per
  recipient an hour), and is never sent twice. A channel takes three test
  messages an hour, which never spend alert mail's budget. Change requests
  awaiting approval can be mailed to approval channels, naming the target, the
  change, and its expiry, never the reason. Migration `0042_operations_alerts`
  adds the alert tables.
- `weave platform up` gives the local owner `alert_manager` and `email_sender`,
  so the owner needs no other role to set up alert email; a channel still
  needs an email connection, which the local platform doesn't create.
- The retention periods of operations records can be read
  (`operations_retention.read`).
- The operations runner keeps claiming jobs while the API restarts, instead of
  stopping and waiting for its restart policy: a claim that can't reach the API
  is made again after the same doubling wait as a worker's, and 401, 403, a
  redirect, a certificate it can't verify, an answer outside the API contract,
  and other refusals still stop it. When it stops, `weave operations runner
  run` reports `WV-RUNNER-STOPPED` with the failure's kind, its code, and the
  type of the error it came from, never its text, and exits with 3 (the API
  couldn't be reached or failed) or 1, instead of `WV-CLI-USAGE: Invalid
  invocation` with 2. A code the platform doesn't mint is printed as
  `WV-HTTP`.
- `scripts/restore_database.py` restores databases whose CHECK constraints
  combine `BETWEEN` with another `AND`, as the event trigger and alert tables
  do. It compares CHECK constraints as PostgreSQL parses them on the restored
  database, so restoring these tables isn't refused because PostgreSQL prints
  the same constraint differently after the restore; any real difference
  still refuses it. The restore's role needs the `TEMP` privilege on the target
  database, which every role has by default.

### AI and connections

- The pinned HTTP client that connectors use raises a destination name that
  doesn't resolve as `httpcore.ConnectError`, and a connection that doesn't open
  within the client's connect timeout as `httpcore.ConnectTimeout`, as it
  already did for a refused connection, instead of `socket.gaierror` and
  `TimeoutError`. The HTTP connector therefore reports a name that doesn't
  resolve as `UNAVAILABLE` with the outcome `not_started`, instead of
  `HTTP_FAILED` with the outcome `unknown`: the lookup fails before the request
  is sent. A connection that never opens is unchanged for the HTTP, HTTP
  profile, Telegram, and WhatsApp connectors: each gives the client its whole
  remaining deadline, so its own deadline ends first and it still reports a
  timeout with the outcome `unknown`. Only a client whose connect timeout is
  shorter than the deadline now reports it as `UNAVAILABLE` with
  `not_started`. In a cluster, the operations runner keeps claiming while the
  API's name doesn't resolve or its connection times out, as it does while the
  API restarts.

### Studio, desktop app, and CLI

- Studio says why it has no account, and keeps it true: the Runs tab, the
  banner, and the top bar read the same reason (session expired, account not
  recognized, platform unreachable, credential store locked, or a Studio window
  that needs a reload or was opened at another address). When a background
  sign-in is declined or canceled, the banner now says so and names the account
  you're still signed in with, instead of disappearing.
- When a background sign-in finishes as another person, a bulk action on
  Workers and the resend of a change refused for capacity now wait for Studio
  to check the new account, so nothing more goes out for the previous person's
  selection with the new person's credential.
- `WeaveClient` raises a redirect from the API as `ContractError`, with the same
  code (`WV-HTTP`) and status (502) as before, because the API never redirects;
  Studio's connection check now reports it as `WV-STUDIO-IDENTITY`.

### Development and testing

- The local check gate (`scripts/check.py`) rebuilds the core package in each
  worker suite's environment, so the Agentic and Files worker suites always
  test against the core in the checkout, as CI's fresh environments do.

### Versions and schema

- Bump the Python package and browser Studio bundle to `0.1.0a19` and the
  desktop product to `0.1.0-alpha.19`; the native internal installer counter is
  `0.1.19`.
- Pin the Agentic and Files 0.1.11 packages to core 0.1.0a19. Neither worker
  has another change.
- Schema revision becomes `0042_operations_alerts`, with two new migrations:
  `0041_language_event_triggers` and `0042_operations_alerts`. One role is
  added, `alert_manager`, which `weave platform up` grants to the local owner
  and no existing account gains. See
  [upgrade a platform safely](docs/operations/upgrades.md#what-changes-in-alpha19)
  for what the upgrade involves and the behavior changes to check.

Verified on macOS (Apple silicon) before the release pull request: the full
local check gate (17 stages, including the unit and contract tests, the Agentic
and Files worker suites, and building, installing, and checking the 0.1.0a19
core and 0.1.11 worker packages). The release gate on the merge commit
(integration tests against a real PostgreSQL 17 with Kafka, the release images,
the process end-to-end tests, and the queue measurement) and the release
acceptance profile against a real Docker platform run before the tag, and the
release notes say what they verified. The desktop installers on Windows and
Linux beyond their CI builds, Developer ID signing, and Apple notarization are
**not verified** for this release. macOS installers remain ad-hoc signed and not
notarized, and Windows installers remain unsigned.

## 0.1.0a18

### Workflow language

- Workflow transactions run. A `transaction` step confirms its reservations
  once it goes ahead and undoes what went through, newest first, when a step
  fails, the run is canceled or it times out; the platform lists
  `flow.transaction`. When Weave can't tell what happened, the run stops behind
  a high-priority in-doubt incident that carries the transaction, and only a
  person's decision moves it: **Retry the undo** (the same operation key, a
  fresh time limit), **Mark as reconciled** with a record of how it ended (and
  the block's output when it completed), **It happened** or **It didn't happen**
  (`accept_reconciled_failure`) for the step that can't be undone, or **Force
  end**. Every decision but Retry needs the `transaction_reconciler` role, a
  reason and evidence. A cancel can skip undoing (`skip_undo`, for
  reconcilers), undoing finishes at a full byte quota, and retiring an
  activation a running transaction may need is refused
  (`WV-TXN-UNDO-PINNED`) unless forced. `runs.transactions` (`weave runs
  transactions`, `run_transactions()`) lists a run's transactions, run
  summaries carry and filter `transaction_state`, six `transaction.*` events
  leave through the outbox (subscriptions now select up to 12 types), and
  `weave.transactions` and `weave.transaction_phases` count them. Histories
  with transactions export and replay. Weave AI's guide names the
  `transaction` step. Migration `0039_transactions_reserve` changes only the
  catalog.
- Debug sessions and `weave workflow simulate` run transactions. Confirms,
  cancels and undos take their own mocks, and a phase without one completes
  with `{}` when its output allows it. Scripted failures take an `effect`,
  `pending` keys (`--pending KEY`) never answer, and the `resolve` and
  `cancel` commands apply a person's resolution and a run cancel to the
  session only (`WV-DEBUG-INCIDENT` when one doesn't apply). The view lists
  each transaction under `transactions`. A transaction no longer stops a
  session at its first step. Older clients ignore `transactions`; an older
  server answers 422 to `resolve`, `cancel` and requests with `pending`.
- Steps can handle their own failures with the On error setting: `onError:
  continue` goes on with a `null` output, and `onError: errorOutput` runs the
  step's `errorPath`, whose output becomes the step's output. Actions, AI tasks,
  transforms, decision tables, human tasks, signals, transactions and waiting
  calls accept it; the platform lists `flow.onError`. A handled failure is read
  at `/steps/<id>/error` as `{code, message, outcome, attempts, instanceKey,
  childRunId?}`, opens no incident, records a `step_failed` event and a `failed`
  step change, counts in run facts (`handled_errors`) and in
  `weave.step_errors`, and exports and replays. Retries come first, and an
  unknown outcome of an action that changes data and is never retried still
  stops the run until a person resolves it, now also with Confirm it had no
  effect (`accept_reconciled_failure`, evidence required). Debug sessions and
  `weave workflow simulate --error KEY=CODE` make steps fail on purpose. The
  compiler reports `WV-COMP-ERROR_PATH`, `WV-COMP-ERROR_PATH_OUTPUT`,
  `WV-COMP-ERROR_REFERENCE`, `WV-COMP-ON_ERROR_AMBIGUOUS` and
  `WV-COMP-CALL_MODE` for `onError`. No migration. See
  [Handle step errors](docs/guides/handle-step-errors.md).

### Runs, incidents, and workers

- Steps can run for real in an environment. `POST {environment}/step-tests`
  runs one step of a saved draft, an action or an AI task, as a test run of the
  normal runtime. Only its creator can read or cancel it with the step test API;
  its run is a test run that `run.read` and `run.cancel` reach like any other.
  The server checks, before anything is written, the new `step_tester` role
  (`step.test`), catalog read on the project, the environment's test policy,
  `connection.bind` on each connection, the step's side effect (steps that
  change data need `acknowledged_side_effect`, every time), the input and the
  releases; a person runs at most 4 at once and starts 30 a minute per
  environment. Test versions and activations never appear in a list, lookup or
  compile catalog, expire with their run's timeout, and are purged once no run
  uses them. Each environment's test policy (`GET`/`PUT
  {environment}/test-policy`) is off until an administrator turns it on;
  `weave platform up` turns it on in the local demo environment and gives the
  local owner the role there. Migration `0040_editor_step_tests`.
- A call step that waits for a workflow whose output is `null` now gets that
  `null` and goes on. Before, the platform read the `null` as a failed child
  and failed while delivering the result, so the calling run never moved on,
  and Studio stopped a simulated run at the call step and refused a `null`
  test output for a call step with a 422. A result an operator accepts for a
  call incident may be `null` too.
- Two changes to the same project at once, such as a failing parallel branch
  and its sibling completing together, no longer answer 429
  `WV-OPERATION-CAPACITY`. A change used to check its run's stored workflow
  artifact again for every check while it held the project's operation lock.
  Weave now keeps each checked artifact for the process (at most 64, and
  64 MiB) and reuses it only for the same content, limits and language
  features. A task completion holds the lock about 76 ms instead of 220–330 ms
  on an idle host.
- An operator's command, such as resuming a drained worker, no longer answers
  429 `WV-OPERATION-CAPACITY` at once while worker and runner claim polls hold
  both of the API's slots for changes. A request that finds every slot of its
  kind busy now waits, in arrival order, up to 250 ms for one to free before it
  is refused, with the same code and `Retry-After`; reads, such as the
  readiness probe, wait the same way for theirs.

### Operations

- A local platform connects a kind or k3d cluster on this computer as a
  Kubernetes target. `weave platform cluster create --provider kind|k3d --name
  NAME` makes a single-node cluster on a Docker network of its own, from the
  chosen provider's pinned tool (kind or k3d) and kubectl, which it downloads
  into the installation directory and checks by SHA-256, and connects its
  `weave-workers` namespace (`--no-connect` skips that). `weave platform cluster connect` connects any namespace of such a
  cluster, up to eight targets per installation: it joins the platform to the
  cluster's network, points the nodes at the platform registry, applies objects
  rendered from code (Pod Security `restricted`, NetworkPolicies in
  `weave-system` and the connected namespace that let only Weave's runner and
  workers there reach the platform, and no pod there reach the registry, a
  runner account limited to what its commands need, client secrets in
  owner-read-only files), proves the network rules with test pods before it
  registers anything, and starts a runner in the cluster. Pods in the cluster's
  other namespaces aren't restricted and can reach the platform's API, sign-in
  and registry, so don't run workloads you don't trust in a connected cluster. The worker Deployment
  starts at 0 replicas and then changes only through reviewed change requests.
  `cluster list` shows each cluster, target and runner, and `--check` names
  drifted objects by kind and name without their values; `cluster disconnect`
  revokes and removes a target, `cluster delete` deletes a test cluster,
  `doctor --cluster` reports the pinned tools, and `up` points connected
  clusters at the platform's current addresses. Connecting a namespace again
  after `cluster disconnect` enables the target it had, with its approval
  policy, and names that target in a progress line and as `enabled_again` in
  JSON output. Connect, disconnect and list resend a request for up to 60 s when
  the platform answers that it is busy. `up` prints a `Clusters:` line with
  each connected cluster's state and, for an `unreachable` one, its reason
  (JSON: `reason`), and when `up` or `connect` can't apply the platform's new
  addresses to a cluster, the platform leaves that cluster's network until a
  later `up` or `connect` succeeds. `weave platform status` shows a namespace
  whose connect stopped as `pending`; its JSON `clusters` maps each namespace to
  its state. See
  [Connect a kind or k3d cluster on this computer](docs/operations/cluster-management.md#connect-a-kind-or-k3d-cluster-on-this-computer).
- Kubernetes runners restart workers and take scale-downs, which remove exactly
  the reviewed pods. Before it lowers the replicas, the runner gives each
  reviewed pod the lowest `controller.kubernetes.io/pod-deletion-cost` and
  clears it from the pods it keeps; the receipt warns with `WV-DRAIN-VICTIMS`
  when a reviewed pod is still there. A restart (`restart_workers`) sets
  `firefly.weave/restarted-at` on the pod template and succeeds when every pod
  is new and ready with the same image. Kubernetes runners now register adapter
  version 2, and a cluster runner may read, list, and patch the worker pods it
  marks for removal: grant `get`, `list`, and `patch` on pods before you upgrade
  one. The runner image includes kubectl v1.37.2, pinned by checksum. A runner
  may reach the API over plain HTTP outside loopback when the private-origin
  policy allows its `runner` purpose for that address, and signs in through a
  loopback token relay (`WEAVE_TOKEN_RELAY`). `deploy/kubernetes/worker.yaml`
  gains the `__WEAVE_WORKER_CONFIGURATION__` annotation placeholder and reports
  its pod's namespace and node. See the upgrade notes.

### AI and connections

- Weave AI explains workers, incidents, platform health and change requests
  through the API and the SDK: attach a `worker`, `incident`, `environment` or
  `change-request` to a question. Each needs `lumi.use` and the record's own
  read, is read again after the reply, and sends only allowlisted facts; logs,
  host names, people, record IDs and what runs carry never reach the model, and
  the answer carries no proposals. Deployment explanations now send each record
  by its position instead of its ID, and the gateway request no longer lists
  attachment IDs.
- Email whose text or HTML isn't ASCII, such as a name with an accent, is sent;
  it failed before it was queued.
- Workflows can run AI agents. An `agent` step lets a model work in turns:
  each turn it answers or calls the step's tools, up to 32 of them, each an
  Action, a callable workflow (run as a child run) or a question to a person,
  and the platform runs those calls as durable work before the next turn. It
  needs the `ai.agent` language feature, which the platform now advertises in
  its capabilities. Every call that changes data waits for a person's review;
  `approval: auto` on such a tool is refused (`WV-COMP-AGENT_UNREVIEWED_EFFECT`).
  With `distinctReviewer: true`, the run's starter gets `403 WV-REVIEW-DISTINCT`
  when they read, claim, complete or reassign that review. Fixed arguments
  always win, a value marked secret can't reach the model
  (`WV-COMP-AI_SECRET_INPUT`), and tool results are redacted by their schemas
  before the model reads them. Limits bound each agent's turns, tool calls and
  tokens, and a run spends at most 2,000,000 tokens across its agents; an agent
  that runs out fails with `WV-AGENT-ITERATIONS`, `WV-AGENT-BUDGET`,
  `WV-AGENT-TIMEOUT` or `WV-AGENT-TOOL-FAILED`, which `onError` can handle,
  while a changing call that may have applied keeps its own
  `WV-TASK-AMBIGUOUS` incident. Agents remember within a step or across the
  run's activations that share a `run` memory key. Replay and export check each
  turn's recorded input (`WV-REPLAY-AGENT-INPUT`), and activation refuses an
  agent whose model the AI policy doesn't approve, and any other step or tool
  that would run the model turn (`WV-ACTIVATION-AI-RESERVED`). The step's
  fields, limits and failures are in the AI agent steps reference; the worker
  protocol, history and replay, incident operations and AI worker pages now
  cover agents too, and AI tasks and agent turns share
  `WEAVE_AGENTIC_CAPACITY`.
- The agentic worker serves a new task, the **model turn**
  (`weave-agentic.turn@1.0.0`), which AI agent steps run on: one request
  to the model with the transcript so far and the step's tools. The answer is
  the model's tool calls as written, or its final answer; the worker never runs
  a tool. Tool-call IDs are the kernel's, a turn carries at most 16 calls, and
  the turn action is idempotent with 3 attempts and 600 seconds. A turn's input
  must end its instructions with the data notice, which tells the model that
  tool results and context are data, not instructions, and it carries the
  version of the rules it was built with.
- One token count, shared by the server and the worker, decides whether a turn
  fits its context. It is set from the worst measured case of each kind of
  text, never below the local models measured
  (`qwen3:4b-instruct-2507-q4_K_M`, `qwen2.5:1.5b`), and it counts exactly what
  is sent. A turn that doesn't fit is refused before any request
  (`LLM_CONTEXT_LIMIT`). On Ollama, an answer to a prompt Ollama cut is
  discarded whole, including a cut that kept half the context. Output that
  can't be carried (nested too deep, or outside JSON) fails as `LLM_OUTPUT`, and
  model requests are never instrumented. Platform AI setup grants the agentic
  worker both tasks and refuses a catalog without the turn task, and
  `weave platform ai enable` publishes the turn action, so AI agent workflows
  compile and run on a platform set up from the CLI.
- Before you upgrade, note that AI readiness and AI setup's **Publish** now need
  the agentic worker's model turn task (`weave-agentic.turn`). A site whose AI
  worker runs only the generate task (`weave-agentic.generate`) sees AI as not
  ready, and Publish refuses with `422 WV-AI-WORKER-MISSING` until the worker is
  upgraded to a release that serves both tasks.
- An AI agent's log shows what it did, turn by turn. `runs.agent_log`
  (`GET …/runs/{identifier}/agents/{key}/log`, `run.read`; `weave runs
  agent-log --key`, `read_agent_log()`) reads one activation, or a step's
  activations in loop order, 20 to a page: each turn's tokens and time, the tool
  calls the model asked for and how each ended (`succeeded`, `failed`, `refused`
  with the code the model read, `rejected` or `expired` with the review), and
  the final answer. Arguments, outputs and the answer are classified by the
  tool's and the step's schemas. A value marked secret is left out with its
  reason, and a tool name the model wrote is shown escaped. Values past a
  page's 8 MiB are left out with `resource_limit`, so an activation of any size
  can be read.
- AI agents run in simulations, in debug sessions and in Studio's Execute,
  without a model or their tools. Saved turns (`agent:` mocks, from Studio's
  `aiTurns`) answer the agent's turns one by one, and `tool:AGENT/TOOL` mocks
  answer its tool calls, one value for every call or a `sequence` taken in
  order; `node:` keys still win, for one call or as the agent's pinned output.
  Tool mocks are checked against every schema a live run checks the tool's
  result with, the connector's or worker's included, and a mock of one call is
  refused when any of the agent's tools marks a value in it secret. Turns that
  call a tool the agent doesn't declare, or with arguments that don't fit, and
  call keys past the agent's limits, are refused before the simulation starts
  (`WV-DEBUG-MOCK-OUTPUT`, `WV-DEBUG-MOCK-KEY`), and turns that run out stop it
  on that turn (`WV-DEBUG-MISSING_MOCK`). A call that
  needs a review waits until `human_decision` answers its review key, such as
  `support#1.1.review`, unless the saved turns say `autoApprove`. Studio's
  Execute ships the agent's turn action, asks for each unanswered review or
  question by its title, and refuses a value marked secret in a tool mock or a
  saved call's arguments. Live runs never read saved turns, tool mocks or
  `autoApprove`.
- An AI agent tool of a kind the platform doesn't know is refused when an
  artifact is loaded, even when it carries a person's forms.
- When Weave AI proposes a change to an existing AI agent step, it keeps every
  safeguard the proposal leaves out, also when the proposal renames the step or
  a tool, moves a tool to another agent, or points a tool at another version of
  its action or another connection to the same connector: a tool's fixed
  arguments, approval and person, the review the tool really gets (its own or
  its step's), and the step's limits, memory and error handling. A tool that
  keeps its name but runs another action is also held to the draft's tools of
  that action, so swapping two tools' names keeps the stricter safeguards on
  each. Weave AI never loosens a safeguard: a tool failure that stops the agent
  stays; memory keeps the draft's scope unless the proposal narrows it, and the
  draft's key unless the scope becomes `step`; and its window and context size
  keep the lower value. A change that would loosen one is not applied and the
  answer says so. A proposal Weave AI withholds, and a
  draft whose safeguards it can't read, are named first in the answer. Weave AI
  can also ask that a different person than the run's starter approves an
  agent's data-changing calls (`distinctReviewer`).
- A transaction step's undo action (`confirm`, `cancel` or `compensate`) can't
  run an AI model: the compiler refuses one that does
  (`WV-COMP-AGENT_ACTION` at its `uses`), and activation refuses it too
  (`WV-ACTIVATION-AI-RESERVED`), since an undo has none of an AI step's guards.
- Testing a `weave-http@2` connection now sends one `HEAD` request to its base
  URL with the connection's sign-in, through the same egress rules as its
  actions, and says why it failed (`reason`); bindable connection items name an
  HTTP connection's origin. In Studio, the button is now **Test connection**,
  names the host it calls, and says whether the host was unreachable, not
  allowed, refused the sign-in or answered with an error.

### Studio, desktop app, and CLI

- Studio's editor has a Runs tab: a workflow's runs in the environment you work
  in, the chosen run drawn on its canvas, and each step's recorded data in
  read-only step details.
- Debug in editor and Copy to editor turn a run's data into the draft's test
  data and execute the workflow with it, stopping where the run failed; values
  marked secret are left out and named. Operate's run detail opens a run in its
  workflow's newest draft, and offers to create one when there is none.
- At 767 px and below, the editor's four views (Designer, Source, Outline and
  Runs) fold into one view switcher on the workflow name's row, so the name and
  the 44 px settings gear keep their room on phones and small tablets; from
  768 px up the views stay tabs.
- The new editor is now on by default; turn it off in Settings › Preferences to
  use the classic designer.
- Decision tables open in a spreadsheet grid that fills the step's Parameters
  card, with a short cell language, keyboard editing and pasting from
  spreadsheets. Try an input uses the step's Input and Output panes: as you
  type test values in Input, the grid marks the rules that match and Output
  shows the result, checked by Weave on the Studio host
  (`POST /studio/local/decision/evaluate`), with no platform needed.
- Table drafts are kept on this computer until you publish them with Publish
  table; a workflow that uses one waits for it.
- Published actions offer Change in a new version for retry, timeout and the
  request.
- Weave clients no longer present a refresh token within two seconds of
  obtaining it, so Keycloak's whole-second stale-token check refuses every
  replaced refresh token. Credential records now keep when their tokens were
  obtained; an earlier client cannot read such a record and reports
  `WV-AUTH-STORE` until `weave auth login` signs in again.
- A request can name the person it was made for in `X-Weave-Principal`; when
  the token now belongs to someone else, the platform refuses it with 409
  `WV-PRINCIPAL-CHANGED` before anything runs.

### Development and testing

- Acceptance runs in the `cluster` and `k3d` profiles make their own
  single-node kind or k3d cluster, `weave-acc-RUN_ID`, with `weave platform
  cluster create --no-connect` and a private kubeconfig, and delete it before
  the platform; these profiles need a run ID of at most 22 characters. The
  bring-up journey checks the pinned kubectl and cluster tool, collect keeps the
  cluster's objects and runner logs (redacted), `--block-egress` limits the
  nodes to their own network, and the evidence records the tool and Kubernetes
  versions (k3d joins kind). `pytest -m real_operations
  tests/e2e/test_operations_cluster.py` on a kept `cluster` or `k3d` run proves
  connect, scale with drain, restart, network reach, the runner's permissions,
  two namespaces, reconnect and the client-secret scan. A new `cluster` CI job
  runs them on pull requests that change the operations, deployment, worker or
  runner code, migrations, the platform SDK or CLI, the Studio operations pages,
  the cluster journeys, the Dockerfile or the pinned tool versions, and on a
  manual run with the `cluster` or `k3d` profile.
- Every workflow action is pinned to a full commit, and six actions move to
  their current major releases. Tag builds of Checks and Desktop installers
  restore no caches, and the desktop installers build with the pinned Rust
  1.96.0 toolchain.

### Versions and schema

- Bump the Python package and browser Studio bundle to `0.1.0a18` and the
  desktop product to `0.1.0-alpha.18`; the native internal installer counter is
  `0.1.18`.
- Pin the Agentic and Files 0.1.10 packages to core 0.1.0a18. The Agentic
  worker also adds the model turn task and the shared token count; the Files
  worker has no other change.
- Security: aiohttp is updated to 3.14.4 (CVE-2026-111064, CVE-2026-111066,
  CVE-2026-123817) in the Teams extra and the Agentic worker.
- Security: the Agentic worker updates dnspython to 2.9.2 (CVE-2026-114605,
  CVE-2026-128089), filelock to 4.2.1 (CVE-2026-112940) and pyasn1 to 0.6.5
  (CVE-2026-119194 to CVE-2026-119197).
- Security: the Agentic worker updates temporalio to 1.35.0, whose bundled Rust
  extension no longer includes zip 8.6.0 (CVE-2026-115905, CVE-2026-115907 to
  CVE-2026-115909); the worker never loaded that code.
- Schema revision becomes `0040_editor_step_tests`, with two new migrations:
  `0039_transactions_reserve` and `0040_editor_step_tests`. One role is added,
  `step_tester`, which `weave platform up` grants to the local owner in the
  demo environment only and no existing account gains. See
  [upgrade a platform safely](docs/operations/upgrades.md#what-changes-in-alpha18)
  for what the upgrade involves, the behavior changes to check, and what to do
  before a rollback.

Verified on macOS (Apple silicon) before the release pull request: the full
local check gate (17 stages, including the unit and contract tests, the Agentic
and Files worker suites, and building, installing, and checking the 0.1.0a18
core and 0.1.10 worker packages). The release gate on the merge commit
(integration tests against a real PostgreSQL 17 with Kafka, the release images,
the process end-to-end tests, and the queue measurement) and the release
acceptance profile against a real Docker platform run before the tag, and the
release notes say what they verified. The desktop installers on Windows and
Linux beyond their CI builds, Developer ID signing, and Apple notarization are
**not verified** for this release. macOS installers remain ad-hoc signed and not
notarized, and Windows installers remain unsigned.

## 0.1.0a17

### Workflow language

- The workflow language gains **transactions**. A `transaction` step groups
  steps that change other systems, and each of them says how it is undone:
  `confirm` and `cancel` (reserve, then confirm), `compensate` (an action or a
  called workflow that reverses it), or `irreversible: true`. The compiler checks
  every path before publishing: a step that changes data must say how it is
  undone (`WV-COMP-TXN_UNDECLARED`), nothing that can be undone may follow a step
  that can't (`WV-COMP-TXN_ORDER`, with a suggested edit), undo actions must be
  safe to retry, called workflows need `timeoutSeconds`, and reservations must
  outlast the step that can't be undone (`WV-COMP-TXN_HOLD_PIVOT`), among other
  `WV-COMP-TXN_*` rules; importing an artifact checks the ordering, placement,
  undo and hold rules again. Undo steps read
  `/participant/operationKey`, `/participant/outcome`, `/transaction/id` and
  `/transaction/businessKey`. Transactions compile to the `flow.transaction`
  feature, which this platform does not offer yet: it refuses to publish, import
  or activate a workflow with a transaction (`WV-IR-UNSUPPORTED`), and workflows
  without one compile to the same bytes as before. Also new: actions may declare
  `definiteFailures` (codes that mean nothing was applied) and
  `transactionAware`; a worker failure may report `effect: none`, and
  `effect: none` with `outcome: unknown` is refused (`422 WV-COMPLETION-EFFECT`);
  claims accept `worker: {release, transaction_aware}`; workflows may declare
  `spec.eventTrigger`, which this version defines but does not compile yet; and
  `weave schema export` writes `platform-event-v1`. `weave workflow explain` and
  `weave workflow graph` show transactions. The language manifest gains
  `step_fields` and new feature names, so upgrade CLIs and SDKs together with
  the server: an earlier CLI or SDK can't read this server's manifest, while
  this CLI or SDK still reads an earlier server's (see
  [language manifest compatibility](docs/operations/upgrades.md#language-manifest-compatibility)).
- Simulations and debug sessions run workflow calls. A waiting **Call a
  workflow** step takes a mock for its whole result under `node:CALL_ID` (or
  `node:notify[2]` for one iteration): the called workflow's output, or the
  `{status, runId, output, error}` envelope with `onFailure: continue`. Without
  a mock, a request whose new `workflows` field gives the called version's
  artifact runs that workflow in a frame with its own mocks, and its outcome
  reaches the caller as in a real run; a detached call's frame runs too, or is
  listed as `not_simulated`. The debugger view adds `frames` and
  `selected_frame`, boundaries inside a called workflow carry `frame`, and all
  three are omitted when no call ran. `next` steps into called workflows, a
  breakpoint such as `notify/record` stops inside one, the new `step_out`
  command returns to the caller, and `signal` and `human_decision` take a
  `frame`. Server sessions accept `"resolve_workflows": true` to load published
  versions (with `catalog.read`), and `weave workflow simulate` takes
  `--workflow REF=ARTIFACT.json` and prints one line per called workflow. New
  codes: `WV-DEBUG-WORKFLOW` and `WV-DEBUG-FRAME`. A waiting call without a mock
  or its workflow still answers `WV-DEBUG-MISSING_MOCK`, now with a hint.
  Upgrade the SDK together with the server to read debug views with frames.

### Runs, incidents, and workers

- Workers declare per release whether they report failures that applied
  nothing: the first claim that sends `worker: {release, transaction_aware}`
  fixes the answer for that release, and a claim naming another release than
  the one the worker registered with, or changing the answer, is refused
  (`409 WV-WORKER-RELEASE`). Leases of tasks that belong to a workflow
  transaction carry `transaction` (its ID, the operation key of the step, the
  phase and how the step is undone). The runtime that runs transactions is in
  place: it confirms or cancels reservations, undoes finished steps after a
  failure, and keeps a run open until its transaction is settled. This platform
  does not offer `flow.transaction` yet, so workflows with a `transaction` step
  still cannot be published. Migration `0037_language_transactions` adds the
  storage transactions use and the `transaction_reconciler` role, granted to
  the local owner and to no existing account.

### Operations

- Operations work out of the box on the local Docker platform, and every
  infrastructure change can go through a reviewed **change request**. `weave
  platform up` starts a local registry, admits the sleep fixture worker
  `example-sleep@1.0.0`, writes a workers project with `fixture-worker` at 0
  replicas and starts a hardened runner for the target `local-docker`
  (`--no-operations` skips it; `doctor` explains that the runner controls the
  Docker engine). A change request observes the target, plans, waits for an
  approval, lets the workers it removes or restarts finish their tasks, applies
  and follows the runner; an expired or stale one is re-observed and re-planned
  in one step, and ended ones are kept 90 days. New: the
  `deployment_change_requests` operations, `weave operations change-requests`,
  the `restart_workers` intent, the `change_request.transition` event, and
  Studio's change request wizard, progress view, approvals inbox with
  countdowns, Clusters badge and notice. Targets need a second approver unless
  an environment manager turns it off (`local-docker` turns it off); the
  requester and the planner get `WV-APPROVAL-SELF`. Any plan that lowers worker
  replicas removes exactly the reviewed workers, and only Compose runners of
  this release take such plans. Removing or restarting workers that no
  registered worker matches (`WV-DRAIN-UNKNOWN`) needs an audited reason. For
  seven days, a repeated `Idempotency-Key` on principal creation answers the
  principal it created, as it is now. Migrations
  `0034_operations_change_requests` and `0035_principal_idempotency` add empty
  tables; see the upgrade notes for the approval change and the runner upgrade.
- Run metrics: **Operate › Metrics** in Studio shows runs started, success and
  failure rates, p50 and p95 run duration and the oldest ready task for a
  range (1 hour to 30 days) and optionally one workflow, with charts of
  throughput, failure rate, durations, ready tasks by task type, outbox backlog
  and worker utilization, a table of workflows with their steps, table views of
  every chart and CSV export. Overview gains a line for the last hour under
  each Load figure and a **Last 24 h** band. The platform keeps the figures
  itself: the operations loop rolls finished runs and steps into 5-minute,
  hourly and daily histograms and samples shared capacity every minute; test
  runs never count. New reads `run_statistics.series`, `.workflows` and
  `.steps` (`status.read`; `weave operations statistics`), errors
  `WV-STATS-RANGE` and `WV-STATS-SERIES`, and the summary's optional
  `runs_24h`. Migration `0038_operations_statistics`.
- The server always finishes shutting down. Sometimes a cancellation reached a
  background loop while one of its database statements was running. The
  driver's error for the interrupted connection could then replace the
  cancellation, the loop went on polling, and shutdown waited forever. This
  showed up after a restart under load. Every background loop now stops at a
  pending cancellation. This also covers the provider scan, recovery, and
  compatibility refresh, which no longer count a shutdown as a provider
  failure. Each close waits at most `shutdown_timeout_seconds` (10 seconds by
  default), then reports the loop that did not stop.

### AI and connections

- Weave AI runs on a local Ollama model. It works on a keyless connection such as
  `ollama-local`, sending no credential, and `weave platform ai enable` turns it
  on with the tested model unless Weave AI is already set up. Each request is
  sized to the model's context: compact (under 16k tokens) sends a short guide,
  the draft whole when it fits (otherwise an outline with the selected step
  whole) and the last four messages in at most 4,096 tokens; standard and full
  send more. **Context size** on the Weave AI card overrides the choice. On
  Ollama, which cuts a long prompt silently, Weave AI counts each request
  conservatively (identifiers, digits and text outside ASCII densely) and refuses
  one that may not fit before the model with `WV-LUMI-CONTEXT-LIMIT`; on Ollama
  0.40 or later an answer whose prompt count shows the model saw only part of
  the request is not used either.
- A run attached to a Weave AI question carries only its run facts (workflow,
  status, times, failed steps with error codes, open incidents and the last five
  steps), never its input, outputs or logs.
- Weave AI's proposals are checked on the server; `lumi.ask` returns each with
  `diagnostics`, its error count, and Studio offers **Ask Weave AI to fix**.
  Clients that validate answers strictly must be upgraded with the server.
- Asking Weave AI answers model failures with their own problem codes:
  `WV-LUMI-MODEL-NOT-FOUND`, `WV-LUMI-UNREACHABLE`, `WV-LUMI-CONTEXT-LIMIT`,
  `WV-LUMI-OUTPUT` and `WV-LUMI-TIMEOUT`, with `WV-LUMI-CAPACITY` for busy and
  rate-limited providers, instead of `WV-LUMI-UNAVAILABLE` for all of them.
- The local platform runs Ollama 0.40.6 (was 0.12.3). Weave AI asks thinking
  models such as `qwen3` to answer without thinking only on Ollama 0.40 or later,
  since Ollama 0.12.3 refuses that setting for every model; on an older Ollama a
  thinking model that cannot answer says to upgrade Ollama.
- On Ollama, which cuts a long prompt silently, AI tasks count identifiers,
  digits and text outside ASCII (such as Chinese or emoji) conservatively when
  they check that a prompt fits the model's context, and an answer whose prompt
  count is below what the whole prompt can count fails with `LLM_CONTEXT_LIMIT`
  instead of being returned. The check covers the task's first model call; the
  later calls of a reasoning pattern or of the retry with the format in the
  prompt are not checked again. Other endpoints refuse an oversized prompt
  themselves and keep the earlier count.
- Weave AI keeps small local models from looping: compact requests answer in at
  most 512 tokens, the instructions ask for a brief answer, Ollama endpoints get
  a frequency penalty, and an answer that starts repeating itself is stopped
  early with `WV-LUMI-OUTPUT` and advice to use a larger model or less history.
- The AI task in step details takes its model connection first. **Model** lists
  the approved models of every AI connection you may use, grouped by connection;
  choosing one writes the step's own AI settings, the `ai` connection slot and
  the built-in action in one change. A new AI task answers in text with up to
  1,024 output tokens, and the canvas card asks for a model instead of listing
  errors until one is chosen. Structured results, output tokens, temperature,
  reasoning and shared settings are under **Add option**; the timeout is on
  **Settings**.
- AI tasks whose result is plain text are asked for text, with no output tool or
  response format, which small local models answer more reliably. This applies
  to published workflows too: the answer is the model's own text with leading
  and trailing whitespace removed, closed `<think>…</think>` reasoning blocks
  are removed wherever they appear, and an answer cut off at the output token
  limit fails with `LLM_LIMIT` instead of being returned. Steps still receive a
  string, but models are more likely to wrap an answer asked for as JSON in a
  code fence, so a later step that parses JSON from it may need a structured
  result instead. When an endpoint refuses a native response format, the worker
  asks once more with the format in the prompt; that refused request counts as
  one of the step's model calls.

### Studio, desktop app, and CLI

- Studio keeps test data for each workflow: the trigger's test input and
  pinned output on steps. Step details offer **Pin output**, **Edit output**
  (a JSON editor), **Unpin** with Undo and **Generate sample**; the Input pane
  shows values beside each field; formula previews read pinned output; tiles
  and the Output pane mark pinned output that may be out of date, with **Keep
  pinned**. **P** pins or unpins in step details and on the canvas. Pinned
  output follows copy and paste, renames and deletions, and the simulation
  starts from it. **Save to file** adds `<name>.testdata.json`, asking first
  about data recorded from runs.
- Platform drafts save themselves and keep their canvas and test data on the
  platform (`studio_documents.read`, `.save` and `.delete`). Test data recorded
  from runs needs `run.read` in each environment it came from, and secret
  values are refused with document pointers only. Migration
  `0036_editor_studio_documents`.
- The desktop app keeps local drafts and their test data in a private store,
  so they survive quitting.
- Studio keeps everything it stores on this computer under account, local or
  preference prefixes, and deletes a platform's keys when you sign out of it
  or remove it. Remembered run-form values from earlier versions are removed.
- With **Try the new editor** on, **Execute step**, **Execute previous steps**
  and **Execute workflow** simulate in Studio, on this computer, without a
  platform: step details, the trigger's button, the editor bar and
  **Ctrl+Enter** / **Cmd+Enter**. They use pinned output, the last results, the
  test input (or a sample of the input fields) and saved AI turns; actions
  nobody has run on stubs. The canvas plays the run back, finished steps show a
  line such as "3 fields," the Output and Input panes show what each step
  returned and received (Schema, Table and JSON), and a decision lists its paths
  as taken, not taken or not checked. Last results stay on this computer under
  your account and are marked out of date when the step changes. The Studio
  host serves `POST /studio/local/debug/execute` and step-through sessions under
  `/studio/local/debug/sessions`, behind its session and CSRF checks.
- The run log replaces the simulation panel in the new editor: it lists what
  ran, opens each step, marks results out of date, asks for a signal or a
  decision the test data doesn't answer, and steps through breakpoints set with
  **F9**. **L** shows or hides it; **I** and **O** open an entry's data; **?**
  in step details lists the keys.
- Test answers for signals and human tasks: a payload (and when it arrives), a
  decision and its data, or letting the step time out or expire.
- Executing no longer publishes a workflow's own actions first; their
  documents go to the Studio host instead.
- A simulated run whose deadline passes now fails at the step that waited, and
  a call to another workflow without test data stops for test data.
- Recorded AI turns in Studio test data follow a published schema,
  `urn:firefly-weave:schema:studio-ai-turns:v1`, and a simulated AI task replays
  its saved final turn, with no usage, unless the step is pinned.

### Development and testing

- `make check` allows its unit and contract stage 60 minutes, for about 8,700
  tests.
- The release acceptance profile builds the operations runner and the sleep
  fixture worker from the prepared release inputs, as `weave platform up` does,
  and removes only the images its own platform built, by ID. The workflow call
  simulation, Compose operations and metrics journey steps now run, and the
  grants journey covers the operations added in this release.
- The Agentic worker's test that a pre-provider timeout never settles after its
  authority ends starts the short lease when execution starts and counts expiry
  from the observed capacity retry, so slow machines no longer time it out.

### Versions and schema

- Bump the Python package and browser Studio bundle to `0.1.0a17` and the
  desktop product to `0.1.0-alpha.17`; the native internal installer counter is
  `0.1.17`.
- Pin the Agentic and Files 0.1.9 packages to core 0.1.0a17. The Agentic worker
  also adds the AI changes above; the Files worker has no other change.
- Update certifi to 2026.10.23 in the core package and both workers, which
  removes root certificates whose intermediate keys were compromised
  (GHSA-6q48-6c7w-9gw2), and authlib to 1.9.1 in the Agentic worker, which no
  longer accepts a JWS JSON object without signatures as verified
  (GHSA-6v38-4h7w-rj9h).
- Schema revision becomes `0038_operations_statistics`, with five new
  migrations: `0034_operations_change_requests`, `0035_principal_idempotency`,
  `0036_editor_studio_documents`, `0037_language_transactions` and
  `0038_operations_statistics`. One role is added, `transaction_reconciler`,
  which new local installations grant to the local owner and no existing
  account gains. See
  [upgrade a platform safely](docs/operations/upgrades.md#what-changes-in-alpha17)
  for the upgrade times, the behavior changes to check, and what to do before a
  rollback.

Verified on macOS (Apple silicon) before tagging: the full local check gate (17
stages, including 8,947 unit and contract tests, the Agentic and Files worker
suites, and building, installing, and checking the 0.1.0a17 core and 0.1.9
worker packages); Studio's type check, 2,687 unit tests, and production build;
1,174 integration tests against a real PostgreSQL 17 (three of them on a second
run, after the first test server ran out of disk); the migration rehearsal in
the upgrade notes; and the release acceptance profile against a real Docker
platform with PostgreSQL 17 and Keycloak 26.7.4, where J0, J1, J5, J8, and J9
steps passed (20 in full and 8 with checks for later capabilities skipped), the
Operate checks against the real platform passed, the secret scan found nothing,
and no container, network, or volume was left behind. The first acceptance run
failed one Operate check, which expects the newest run first after **Refresh**,
while the host was under heavy load; the second run passed it. Integration
tests that need Kafka, an owned PostgreSQL connector target, CLI identity
against Keycloak, or built release images did not run, and three
timing-sensitive tests (concurrent publication, the due-scan refresh budget,
and two simultaneous incident resolutions) passed only some of the time under
the host's load. The release gate with real Kafka and release images, the
acceptance journeys beyond those steps, the desktop installers on Windows and
Linux beyond their CI builds, Developer ID signing, and Apple notarization are
**not verified** for this release. macOS installers remain ad-hoc signed and not
notarized, and Windows installers remain unsigned.

## 0.1.0a16

### Workflow language

- The compiler checks and compiles **Call a workflow** (`callWorkflow`) against
  the exact published version it calls: that version must opt in with
  `spec.callable` (any workflow, or only `allowedCallers`), `with` is checked
  against its input schema, a `businessKey` must be text of 1 to 200 characters,
  and the step returns the called workflow's output, a `{status, runId, output,
  error}` envelope with `onFailure: continue`, or `null` with `mode: detach`. New
  diagnostics `WV-COMP-UNKNOWN_WORKFLOW`, `CALL_NOT_CALLABLE`, `CALL_RECURSION`,
  `CALL_DEPTH` (more than 8 calls deep, the new compiler limit
  `max_call_depth`), and `CALL_MODE` point at the field to fix. The called
  version is locked as an interface dependency: the caller's artifact carries
  that version's definition, so its digest matches the published one, but
  compiling, importing, and activating the caller read only its input and output
  schemas. Activation takes `workflow_activation_ids`, one live
  activation of each called version in the same environment, and refuses wrong
  or missing pins with `422 WV-READINESS-CALL`. Workflows without calls compile to
  the same bytes as before. `weave workflow explain` and `weave workflow graph` show calls,
  and the SDK's `WorkflowBuilder.with_callable()` writes `spec.callable`.
- Workflows can call other workflows. A **Call a workflow** step starts the
  exact version it names as a separate child run of the pinned activation, under
  the calling run's principal, which must still hold `run.start`. A waiting call
  returns the child's output, or with `onFailure: continue` a
  `{status, runId, output, error}` envelope; with `stop`, a failed child fails the
  caller with the child's code, and a cancelled or timed-out child opens
  `WV-CALL-INTERRUPTED`. A call that cannot start opens `WV-CALL-START` (or
  `WV-CALL-DEPTH`); `retry_safe` starts a new child, and only the newest child's
  result is used. Cancelling a caller cancels its waiting children and theirs;
  detached children keep running, also after their caller finished. The platform
  now lists `flow.callWorkflow` and `callWorkflow`, publishes, imports and
  activates workflows that call others, and records `call_completed` events that
  replay from the caller's own history. New: `RunView.caller`,
  `GET …/runs/{id}/calls` (`weave runs calls`, `run_calls()` in the SDK),
  `weave definitions activations create --pin-current-calls`, the `weave.calls`
  counter with `call.dispatch` and `call.delivery` queue ages, and the "Call
  another workflow" guide. Migration `0033_language_workflow_calls` adds two empty
  tables and changes no existing row; it adds the call rules to run purging and
  charges call rows to each run's reserved control capacity, so cancelling or
  timing out a run that takes part in a call still works at a full byte quota,
  as for any other run. A run cannot be purged while its calls run or before its result
  reached its caller (`WV-RUN-PURGE-BLOCKED`). Upgrade CLIs and SDKs together
  with the server: older clients reject the new `call_completed` event type and
  `caller` field when they validate history and runs.
- The compiler checks and compiles **Loop over items** (`forEach`): `/item`,
  `/index`, and `/loops/<id>/…` inside a loop body, a typed list of results after
  it, `WV-COMP-LOOP_*` diagnostics for wrong items, scope, nesting, limits, and
  signals in a body (with a suggested `maxItems` for a loop budget that is too
  high), and an IR `forEach` node with an `each` edge and an `each` join that
  requires the `flow.forEach` feature. A platform that does not list the
  feature refuses to publish, import, or activate such a workflow with
  `WV-IR-UNSUPPORTED`; workflows without loops compile to the same bytes as
  before. The compiler limits add `max_loop_items`, `max_loop_depth`, and
  `max_run_iterations`. Studio's local host answers `POST /studio/local/scope`
  with the data a field may use, including the current loop item and position.
- Loops run. A **Loop over items** (`forEach`) step runs its body once per
  element, `concurrency` at a time, in one run, and its output lists one result
  per element in element order, whatever order the iterations finish in. Each
  iteration's steps, tasks, human tasks, waits, and incidents use their own
  instance key (`send[2]`); a task incident in one iteration suspends the run, a
  `fail` step in one fails it, and canceling ends every iteration. Finished
  iterations are removed from the run state. An `items` value that is not a list,
  more elements than `maxItems`, or results over the 1 MiB payload limit open
  `WV-RUNTIME-LOOP-ITEMS`, `WV-RUNTIME-LOOP-LIMIT`, or `WV-RUNTIME-LOOP-OUTPUT`.
  A long loop yields after 4,000 units of work in one event and continues about
  one scanner poll later; the capabilities response reports the budget as
  `operations.runtime.loop_units_per_turn`. The platform now lists
  `flow.forEach` and `forEach` in its language manifest and capabilities, so it
  publishes, imports, and activates workflows with loops. Debug sessions run
  loops with the same reducer. New counters `weave.loop_iterations` (`status:
  ok` for each collected result, `cancelled` for each iteration still running
  when its run ends) and `weave.loop_yields`. Upgrade the CLI and SDK together with the server: older
  clients do not know the human task `instance_key` and `iteration` fields or
  the new capability fields.
- Evaluating an expression inside a loop body and admitting a long event no
  longer walk data that has not changed since the event started, so a loop's
  cost grows linearly with its number of elements.
- Run state, history, tasks, deadlines, and incidents name each run of a step by
  its instance key, which equals the step ID outside loops, so existing workflows
  keep byte-identical transitions and history. Deadline scans, incident
  resolution, replay, exported history, and debug sessions find the step behind
  any instance key.
- Human task views add `instance_key` and `iteration` for tasks created inside a
  loop iteration; both are omitted for every other task.
- The capacity check of one event's work runs at its end and after every 64
  steps or 1 MiB of new step output, instead of after every step. Work over
  capacity is still refused, but the refusal can happen at a later step of the
  same event, and when a later step of that event fails, the run opens that
  step's incident instead.
- Simulations and debug sessions address loop iterations. A mock under
  `node:send[2]` answers iteration 2 of `send` only and wins over `node:send`,
  which wins over `action:` mocks; a breakpoint on `send[2]` stops before that
  iteration only, while `send` still stops every iteration. Keys must give one
  position per enclosing loop, below its `maxItems` (`WV-DEBUG-MOCK-KEY`,
  `WV-DEBUG-BREAKPOINT`). The debugger view adds `loops` (each loop instance's
  `count`, `completed`, `running`, `next_index`, and `status`) and
  `selected_scope` (the `item`, `index`, and `loops` values the selected step
  reads); both are omitted for workflows without loops. `WV-DEBUG-MISSING_MOCK`
  now hints at the keys that would answer the step, and `weave workflow simulate`
  prints one progress line per loop. A long simulation checks its session size
  every 64 boundaries or 1 MiB of new output instead of after every boundary, so
  a 2,000-element loop simulates in seconds instead of a minute. A debug session
  or `weave workflow simulate` for a workflow whose language features this
  version does not run now answers `WV-IR-UNSUPPORTED` naming the missing
  features, as publishing does, instead of a generic validation error: a server
  lists them in `result.missing_features` when a session is created, read or
  sent a command, and the CLI lists them in its message. Upgrade the SDK
  together with the server to read debug views of workflows with loops.

### Runs, incidents, and workers

- Serve bounded run summaries and classified step timelines with fresh scoped
  authorization. Timeline output remains optional; legacy timings stay unknown.
  Logs remain unavailable with HTTP 501.
- Change `runs.list` to newest-started-first order. Existing v1 cursors remain
  supported with explicit `order=id`; chronological orders use v2 cursors.
  Update-time pagination is a live view and may require a refresh after changes.
  Restored executions reappear in every order.
- `runs.list` accepts the run summary filters and leaves out test runs unless
  `include_test=true`. It rejects unknown query parameters, and an out-of-range
  `limit` answers `WV-VALIDATION` instead of `WV-PAGE`. Pages stay limited to
  8 MiB of retained run data.
- Step timeline outputs are limited to 8 MiB per page (`429 WV-PAGE-LIMIT`).
  Outputs of agent, tool or yield instance keys stay withheld until they have
  their own schemas. A run waiting for a platform that runs it answers
  `422 WV-IR-UNSUPPORTED` as `runs.read` does.
- The scheduler re-checks stored run listing decisions in the background: runs
  recorded while this platform could not run them, which it now runs, and
  available or unsupported decisions recorded under an earlier classification
  policy. Unavailable decisions stay unavailable. Each minute it visits up to 16
  tenants and gives one environment of each up to one second of database work
  and at most 100 runs. Until a run is re-checked, run summaries, step timelines
  and incident lists keep withholding it, even when `runs.read` serves it again:
  its timeline answers `422 WV-IR-UNSUPPORTED` when this platform runs it again,
  and `409 WV-LEGACY-UNAVAILABLE` when it was recorded under an earlier policy.
  A retained run larger than 128 MiB is recorded as unavailable without being
  read.
- The Python SDK's `list_runs` rejects a `query` combined with keyword filters.
- Request telemetry records authorized `501 WV-UNAVAILABLE` answers with the
  status `unavailable` instead of `failed`.
- A new run's `started` history event records how the run started as `origin`,
  the value run summaries report. History pages and exports include it, and
  replay accepts it.
- Serve incident lists from incident facts without loading runs, newest opened
  first. They filter by status, code, workflow, step, opening time, and test
  runs (left out unless `include_test=true`). Explicit `order=id` continues
  earlier cursors. Unknown query parameters are rejected, and an out-of-range
  `limit` answers `WV-VALIDATION` instead of `WV-PAGE`.
- New operation `incidents.read` (`weave runs incidents read`, SDK
  `read_incident`) serves direct incident links and sends the revision as `ETag`.
- Incident views add optional `opened_at`, `opened_at_estimated`, `updated_at`,
  `workflow`, `run_status`, `test`, and `instance_key`; for a repeated step
  instance, `node_id` is the static step ID. Upgrade CLIs and SDKs with the
  server: earlier releases reject the new fields and fail with `502 WV-WIRE` on
  incident lists. Resolution receipts, `incidents.resolve` answers, and the
  earlier plain array of a run's incidents keep their bytes. A resolve answer is
  the incident as stored, so read it again with `incidents.read`.
- An incident on a switch or parallel branch output or a join keeps its
  control-step `node_id` in incident lists and reads. An incident whose step
  does not match its incident facts is withheld as unavailable.
- The Python SDK's `list_incidents` and `run_incidents` accept a typed `query`
  and reject one combined with keyword arguments.
- Workers report where they run when they register: an optional, bounded
  `identity` with host, runtime, versions, platform, Kubernetes namespace and
  node, and up to 8 labels from `WEAVE_WORKER_LABELS`
  (`WEAVE_WORKER_REPORT_HOST=false` leaves out the host). The Agentic and Files
  workers and the SDK's `register_worker` send it and retry once without it when
  an older server answers `422 WV-VALIDATION`; native executors send it inside
  the API process. With native executors configured, an invalid
  `WEAVE_WORKER_LABELS` stops the API from starting. New SDK helpers:
  `worker_identity` and `register_worker_http`.
- Worker reads, lists, and drain or resume answers add optional `identity` and
  `registered_at`. Upgrade CLIs and SDKs with the server: earlier releases fail
  with `502 WV-WIRE` on workers registered after the upgrade. The registration
  answer and stored worker records keep their bytes, and a worker cannot report
  a placement.
- Deployment observations list up to 100 live `members` of each worker
  component: running or starting Compose containers and Kubernetes pods, with
  host, ordinal, state, readiness, start time, restarts and node. Stopped,
  terminating, finished, failed and evicted ones are left out. With more than 100
  live members, or when the runner cannot list them all, `members` is left out
  (placement unknown) and the observation still succeeds. Kubernetes runners
  read members through the deployment's selector, including set-based
  `matchExpressions`, and need `list` on the namespace's pods. Observations
  without members keep their bytes and digests.
- Upgrade the server before its deployment runners: an older server refuses the
  `members` an upgraded runner reports, so observe jobs fail and applies end
  `reconciliation_required`. Earlier CLIs and SDKs fail with `502 WV-WIRE` on
  observation reads and lists that carry members.
- `workers.list` reads each page with one query and lists current workers by
  default: not revoked, and seen (or, never seen, registered) in the last hour;
  `state=all` lists every worker. It filters by `presence`, `draining`,
  `release_id`, `task_type`, `target_id` and `host_prefix` (a literal,
  case-sensitive prefix) and orders by `last_seen_desc` (default) or
  `registered_desc`, unknown times last. Cursors issued before the upgrade are
  refused, unknown query parameters are rejected, and an out-of-range `limit`
  answers `WV-VALIDATION` instead of `WV-PAGE`. Pages stay limited to 8 MiB.
- Worker reads and lists add optional `placement` (target, deployment and
  component), matched from the latest complete, unexpired observation of the
  targets the reader may read, and `drained_at`, when the worker started
  draining; drain and resume answers add `drained_at`. Upgrade CLIs and SDKs
  with the server: earlier releases fail with `502 WV-WIRE` on placed workers
  and on workers drained since the upgrade.
- New operation `workers.retire_stale` (`weave workers retire-stale`, SDK
  `retire_stale_workers`) revokes up to 100 workers per command that hold no
  active lease and were last seen, or registered if never seen, longer ago than
  `older_than_seconds` (one hour to 30 days), oldest first. `dry_run` previews
  the same batch, and `matched` counts every eligible worker.
- New operation `releases.usage` (`weave workers releases usage`, SDK
  `release_usage`) counts a release's online, offline, draining and revoked
  workers and the activations that pin it, and pages the deployment components
  that run it on targets the reader may read; `deployments_hidden: true` says the
  reader may read no target.
- The Python SDK's `list_workers` accepts a typed `query` and rejects one
  combined with keyword arguments.
- Kubernetes runners no longer read a pod's free-text status reason, and a pod
  whose readiness is unknown is listed as a member that is not ready.
- New operation `operations_summary.read` (`weave operations summary`) answers
  an environment's health, load, workers, targets, incidents and up to 20 items
  that need attention, in one read that reloads the caller's grants. Each
  section and item needs its own capability; one the caller may not read is
  `{"state": "forbidden"}` without running its queries or recording a denial,
  and one whose queries use up its two seconds of database time between them
  is `{"state": "unavailable"}` while the rest are still served. Run figures
  leave out test runs, and opening times the upgrade estimated are not counted.
  Telemetry export health is degraded while exports are being dropped.
- New operation `operations_telemetry.read` (`weave operations telemetry`)
  answers whether telemetry export is on, the collector host names, the
  metrics interval and how many items were dropped, never endpoint paths,
  credentials or headers. It needs `status.read` for the project.
  `WEAVE_TELEMETRY` now refuses a collector host name longer than 253
  characters.
- Background loop health, which the summary reports, ages successes with a
  monotonic clock, counts a cycle still within its loop's budget as on time,
  and reads degraded after 3 failed cycles in a row or among the last 20. An
  outbox cycle that cannot start a delivery, because the platform is not ready
  or no delivery slot is free, is neither a success nor a failure.

### AI and connections

- Run AI tasks on a local Ollama model: `weave platform ai enable --ollama auto|host|container`
  (or `--ollama-url URL`) sets up the AI gateway, the Agentic worker, a version 2 AI
  policy, development-only private-origin entries and a keyless `ollama-local`
  connection, and tests a real model call; `ai status`, `ai disable` and `ai models`
  complete it.
- Model endpoints accept plain HTTP only through private-origin entries with
  `purpose: model` that send no credential. The reserved secret handle
  `no-credential` marks such connections and is never resolved; operator grants
  under that name are ignored with a warning, and `weave platform secret set`
  refuses it.
- New operation `ai_connections.test`; `weave connections test` on an AI connection
  now calls the model through the AI gateway instead of always reporting failure.
  AI connection tests, dedicated or generic, share a limit of six per minute per
  person and answer 429 `WV-AI-RATE-LIMITED` beyond it.
- The AI gateway gains `POST /v1/test` and `POST /v1/models`, and the API accepts a
  plain HTTP gateway endpoint on a loopback address that a private-origin `model`
  entry with loopback credentials lists. An endpoint with a trailing slash is refused.
- The Agentic worker reports `LLM_MODEL_NOT_FOUND`, `LLM_UNREACHABLE`, `LLM_AUTH`,
  `LLM_RATE_LIMITED`, `LLM_CONTEXT_LIMIT` and `LLM_NO_TOOL_SUPPORT` instead of
  `LLM_PROVIDER`, accepts `WEAVE_AGENTIC_CAPACITY`, and signs in and calls the API
  over plain HTTP only through `worker-auth` and `platform-api` private-origin entries.
- The worker and the AI gateway read version 2 AI policies; version 1 files keep
  working with a warning to migrate.
- New AI operations, each in one environment and rechecking the caller's current
  grants: `ai_endpoints.list` and `ai_models.list` (`catalog.read`) return the
  approved endpoints and cached model metadata, with tool support as Ollama
  reports it; `refresh=true` asks the AI gateway again and needs
  `connection.manage`. `ai_readiness.read` returns eight ordered setup checks from
  stored records, without calling a provider. `ai_setup.publish` publishes the
  built-in AI Connector and Action (`definition.publish`), and `ai_setup.grant`
  authorizes admitted Agentic releases for a connection (`connection.manage`);
  repeating either changes nothing. `bindable_connections.list`
  (`connection.bind`) lists only the connection revisions the caller may bind,
  without configuration or secret handles. Discovery never pulls a model.
- With an AI policy mounted on the API (`WEAVE_AI_POLICY_FILE`), new activations
  of workflows with AI task (`llm`) steps answer 422 `WV-ACTIVATION-AI-PROVIDER`
  when a step's provider differs from its connection's, and 422
  `WV-ACTIVATION-AI-MODEL` when the policy does not approve the model for the
  connection's endpoint. An unreadable policy answers 503 `WV-AI-POLICY` for
  activations with AI task steps only. Without a policy, activation is unchanged.
- Saving an AI connection now refreshes its model list before `connections.create`
  answers, which can take up to about 20 seconds. When the policy approves the
  connection's endpoint and the AI gateway is configured, the refresh contacts the
  provider through the gateway and spends one of the six AI test admissions per
  person per minute; a refresh that cannot call the gateway spends none.
- `ai_connections.test` and `connections.test` of an AI connection refresh the
  model list after the test, within the test's admission, so they answer later.
- `connections.test` is cancelled when its client disconnects, for every connector
  type: the result and the `connection.test.completed` audit are not written.
- AI connection tests are dated with the database clock, which readiness also
  uses, so a test that just passed reads as healthy on every API process.
- A new activation checks `connection.bind` for each bound connection revision on
  both the request's token and the caller's stored grants. A token whose stored
  grant was removed gets 403, and grants limited to specific revisions now bind
  exactly those revisions.
- Replaying an activation `Idempotency-Key` now requires the caller's current
  `release.activate` grant: a caller whose grant was revoked gets 403 (or 401)
  instead of the stored 201 answer.

### Reliability under load

- Starting a run no longer slows down as executions accumulate. The usage accounting that runs on every run start
  and every change to quota-counted records read every reservation in the database, one per run ever started, and
  now finds its reservation and allocation entries by primary key. Usage figures and limits are unchanged. New
  migration `0031_operations_key_collation` replaces the two internal accounting functions in place and changes no
  table, data or role; migrate the server explicitly before restarting it.
- Event delivery keeps working after the platform becomes ready or withdraws
  readiness. Before, each delivery turn that the outbox started while the
  platform was not ready kept one of the process's four delivery slots. That
  happened while the platform opened its background work, at startup and when a
  compatibility rescan restored readiness, and while it closed that work after
  readiness was withdrawn, which can last up to the shutdown timeout (10 seconds
  by default) while native connector calls finish. Once all four slots were
  lost, scheduled deliveries and manual retries delivered nothing until the
  process restarted, and nothing reported it. A turn cancelled before it
  starts, as when the event loop shuts down, also gives its slot back now.
- While the platform is not ready, the outbox waits for readiness instead of
  starting a delivery turn every second that is refused and logged as
  `Outbox turn failed` at ERROR.

### Studio, desktop app, and CLI

- Studio has an Operate area. The sidebar lists Home, then Build (Workflows,
  Connections), Work (My tasks, Email) and Operate (Runs, Incidents, Workers,
  Clusters), with Settings at the bottom. An Operate entry shows only when you
  hold its capability in the workspace or on one of its resources, and the
  server still authorizes every request. Operate pages live under `/operate/…`;
  `/runs`, `/workers` and `/operations` redirect. **Clusters** (formerly
  Operations) has Targets, Approvals, Jobs and Runners tabs, and its approvals
  inbox counts down to each plan's expiry. **Resolve incident** offers Retry the
  step, Accept a verified result or End the run. A run's detail can cancel the
  run, retry it on the same version or a verified newer active version, send the
  signal its waiting step expects, and export the first 1,000 events of its
  history. Operate pages refresh only while visible and back off after failures.
- Studio's Operate area opens on a new Overview page. It shows the health of
  the API, the database, the scheduler, the outbox, compatibility and
  telemetry export, each with its details; the current load; workers,
  clusters and incidents; and up to 20 items that need attention, most of
  them linking to their record. It reads the summary every 15 seconds while
  visible. A section you may not read names the permission it needs instead
  of showing zeros.
- Operate › Runs reads run summaries, newest first, with time range, workflow,
  version, origin, status, test, handled-error, incident, top-level and
  archive filters. The address keeps every filter except the business and
  correlation keys. Load more continues the same list, Auto-refresh reads the
  first page every 10 seconds, and up to 50 selected runs can be canceled or
  retried together. A run's detail draws its steps with queue wait and run
  time, groups loop iterations, links to called runs, shows a step's output
  on request and follows a running run every 2 seconds. Starting, canceling,
  retrying, archiving or restoring a run, or deleting its data, from the page
  reads the list again at once, and a run started there shows first while
  the list puts new runs first (with Oldest first it waits for its place).
  The line under the title names the order in use.
- Operate › Incidents filters on the platform by status, code, workflow,
  step, opening range and test runs, with a choice of order, so a match
  beyond the loaded pages shows. The address keeps the filters and the open
  incident (`?incident=ID`), which opens from `incidents.read` even when no
  loaded page lists it. The drawer shows the workflow, the full step instance,
  the run's status and when the incident opened, marked estimated when the
  upgrade inferred it and Unknown when it isn't known; Refresh incident reads
  the incident itself.
- Operate › Workers has Fleet and Releases tabs. Fleet filters on the platform
  by status, draining, release, task type, target and host prefix (kept on the
  page, never in the address) with a choice of order, shows each worker's
  host, placement, versions and registration time, drains, resumes or revokes
  up to 50 selected workers one by one, and **Retire offline workers…**
  previews and then revokes offline workers that hold no work, 100 at a time.
  Releases lists the admitted releases and, for one, its workers by state, the
  activations that pin it and the deployments on targets you may read; it shows
  the CLI command that admits a release and never admits one itself. On a narrow
  screen both pages fold their filters behind **Filters (n)**, and every filter
  checkbox is a 36 px target with a mouse and 44 px on touch.
  A retirement whose answer arrives after its dialog closed, or after the
  workspace or person changed, says what happened in a notice; a bulk action
  stops sending when the person changes, and the host prefix is cleared for the
  next person.
- Studio's Workers page asks the platform for current workers, last contact
  first, and for every worker with **Show retired workers**. Earlier Studio
  hosts and desktop apps get the
  reduced default list from an upgraded server, because the Studio bridge
  forwards answers unchanged: their Workers page lists only current workers, and
  **Show revoked workers** shows none. Upgrade Studio and the desktop app with
  the server.
- Studio's host bridge forwards the environment summary, the telemetry
  settings and `releases.usage`.
- Add a left-to-right workflow canvas to Studio's new editor (**Settings →
  Preferences → Try the new editor**, off by default), where the trigger,
  actions, decisions, parallel paths and End each have their own shape. Insert a
  step at a **+**, on an edge or on an empty path; select several steps by
  clicking, with a selection box or with the keyboard; duplicate or delete them
  in one Undo step; and pan, zoom, fit the view and use the minimap with the
  mouse or the keyboard. Moving around the canvas never rewrites the workflow's
  exported coordinates. Settings tabs have their own addresses.
- Add step details to Studio's new editor (**Settings → Preferences → Try the
  new editor**, off by default). Double-click a step, or focus it and press
  Enter, to configure it over the canvas with **Input**, **Parameters** and
  **Output** panes, **Fixed | Mapped** fields, drag to map, **Settings** with
  retries, timeouts and notes, and issues under the field they concern. The
  trigger and End open their own details, and the gear opens **Workflow
  settings**. **Add a step** lists **Call an API**, email and file steps under
  **Action in an app**; each gets an action of its own, which **Publish…** and
  **Simulate** publish first, after you confirm. A draft saved on a platform
  keeps those actions' settings and step notes in this browser for your
  account, and **Save draft** says so. With the new editor off, Studio keeps
  the inspector.
- Studio's new editor gains **Add a step**: a panel on the right (the whole
  window below 768 pixels) that every **+**, a dragged handle, N, / and the
  toolbar open at that place. It starts with **What triggers this workflow?**
  on an empty workflow and **What happens next?** afterwards, searches by
  everyday words, opens apps on their actions and triggers, and keeps entries
  the platform can't run visible with the reason. The new canvas also gets
  trigger choices that are set up when you activate the workflow, copy and
  paste of steps as YAML between workflows, sticky notes with Markdown, **Tidy
  layout**, a step toolbar above the step, and a `.canvas.json` file that
  **Save to file** writes and **Import workflow** reads. A draft on a platform
  keeps its notes and trigger choices in this browser for your account.
- With the new editor, Mapped values in step details are **formulas** such as
  `input.amount > 1000 and exists(input.email)`: suggestions from the data the
  field can read, references as pills, plain-word messages that never block
  typing (text that doesn't parse shows **Not applied** and keeps the last
  formula), a standard form on blur, **Edit formula** beside the input's
  fields, and drops at the pointer. Templates take any formula between
  `{{ }}`. Under a Mapped field, `= value` and the **Result** panel show what it
  gives with the trigger's test input, computed in the browser with the
  platform's rules (held to them by `scripts/studio_expression_corpus.py`);
  formulas reading secret values are never previewed, and previews send
  nothing. **Call an API** shows the full address of its request. Studio now
  includes CodeMirror (`@codemirror/state`, `@codemirror/view`, MIT), loaded
  with the first formula field. See `docs/reference/formulas.md`.
- Publish… and Simulate show why they stopped (for example, an account that
  can't publish actions) as soon as Studio has loaded the code that publishes
  the workflow's own actions, instead of waiting for another change on the
  page.
- With the new editor on or off, **Import workflow** starts a fresh Undo history
  (opening a file is no longer a step you can undo, which emptied the canvas),
  and a `.canvas.json` file chosen on its own is refused with a sentence that
  asks for the workflow file too.
- Studio's API builder measures pasted samples in bytes, so a large sample in a
  script that takes several bytes per character gets the size message instead
  of a request error.
- Going Back to a workflow that was opened from a file and left unchanged now
  says that Studio didn't keep a copy and how to open the file again, instead
  of saying that the workflow may have been deleted.
- Leaving **Source** with text you typed but haven't applied now asks **Apply
  changes**, **Discard changes** or **Keep editing**, with the new editor on or
  off: switching tabs, opening a step, running a command, going to another page,
  browser Back, Undo and Redo, and a toast's **Undo** all ask first. Closing the
  window uses the browser's own prompt.
- Studio dialogs and toasts fit touch screens better: close and toast buttons
  are at least 44 pixels on touch, dialog footers stack on narrow screens and
  stay clear of the focused field, dialog headings line up with their close
  button, and toasts no longer cover the page header or step details' top bars.
- Studio loads the Clusters page, and the code behind **Publish…** and
  **Simulate**, only when it is first used, so its first download is smaller.
- The Studio host adds `GET /studio/contracts/connector-actions`, which returns
  the built-in email and file connector actions, as Action documents, that
  Studio's email and file steps copy into actions of their own. Its API action
  builder (`POST /studio/local/http-action`) refuses a request larger than
  1 MiB with 413 `WV-STUDIO-REQUEST`.
- Studio has one place to set up AI: **Settings › AI models**. It shows provider cards, your AI connections, a
  readiness checklist with **Publish**, **Authorize** and **Test connection**, and the Weave AI card. The AI
  connection side sheet is the only AI connection form; it also opens from Build › Connections, an AI task and
  Home's **Connect a model**. It offers plain HTTP only for endpoints a platform operator approved, asks for a secret
  handle (never a key), lists the approved models the provider serves, and tests a model through the AI gateway with
  tool support. The old AI setup wizard and the Weave AI settings in the Ask Weave AI panel are gone.
- Studio waits up to 140 seconds for an AI connection test, so a local model loading for the first time no longer
  fails the test early; canceling the test in Studio stops it on the platform.
- `weave platform up --username` grants the new account the local owner roles, and
  `weave platform user grant --username NAME --role ROLE` adds roles to an account the local platform created.
- Keep typing in the selected form field when deferred row autofocus completes.
  Rapid row additions focus the newest item without overriding a later choice.
- Update Studio's YAML parser to 2.8.3 so deeply nested documents produce a
  parser diagnostic instead of an unexpected stack-overflow exception. Update
  Vitest to 4.1.11 to include fixes for its development-server security advisories.
- `weave workflow graph` draws decision table steps as **Apply a decision
  table**. Before, it stopped with `KeyError: 'decisionTable'` on any workflow
  with a decision table.
- Studio sends a change that the platform refused for capacity again only when
  the same person is still signed in to the same workspace. It first waits for
  a sign-in check still out. Before, a change refused just as another person
  signed in could be sent again as that person.
- `weave platform user` grants `viewer` on the demo project instead of the demo
  environment, so a person created with roles such as `operator` or
  `deployment_approver` plus `viewer` can read the project's published
  workflows.

### Development and testing

- Run the PostgreSQL integration suite in parallel
  (`pytest tests/integration -n 4 --dist loadfile`): each test still gets its own
  database, now cloned from a template migrated once.
- Run Checks once per pull request commit and cancel a pull request's superseded
  runs. Studio's browser tests run in five shards, with the performance tests on
  their own runner.
- The real-platform browser journeys no longer delete sign-ins they did not
  create when their setup fails before reading the system credential store.
- The real-platform Operate checks wait past the capacity refusals Studio sends
  again, and the formula preview check measures its 50 ms budget the same way
  on every runner.
- Run Studio and security journeys against the real platform on every pull
  request and every push to `main`: Studio sign-in and brand at 1440x900 and
  600x500, brand and naming in Studio, the CLI, the docs site and the
  repository, every operation added since 0.1.0a14 answered by each person's
  grants (`tests/acceptance/authorization.toml`), Activate and Publish refused
  for a viewer, revocation, private-origin refusals, and a secret scan that
  includes browser storage. Journeys sign people in through the real Studio
  host and identity provider pages, and checks both before and during a run
  refuse mocks, intercepted requests and injected state. Journey steps that
  wait for later capabilities are reported as skipped, never as passed. The
  `Acceptance` workflow stays fork-safe: read-only contents, no checkout
  credentials and no secrets. `tests/acceptance/README.md` explains how to run
  and write journeys.
- The Acme test service refuses odd `Content-Length` values and deeply nested
  JSON instead of dropping the connection.
- The local platform guide, the configuration reference and two diagrams now
  say that `--allow-private-origin` approves only the exact DNS-name origin of a
  test service on the installation's egress network (addresses and `localhost`
  are refused), and that an invalid mail or PostgreSQL private-network setting
  stops startup.
- When `make check` fails, it prints the failing stage and the node ids of the
  failing tests from pytest's short summary. Test output stays in the private
  stage logs.

### Versions and schema

- Bump the Python package and browser Studio bundle to `0.1.0a16` and the
  desktop product to `0.1.0-alpha.16`; the native internal installer counter is
  `0.1.16`.
- Pin the Agentic and Files 0.1.8 packages to core 0.1.0a16. Both report where
  they run when they register; the Agentic worker also adds the AI changes
  above.
- Schema revision becomes `0033_language_workflow_calls`, with three new
  migrations: `0031_operations_key_collation`, `0032_operations_facts` and
  `0033_language_workflow_calls`. No role is added or changed. See
  [upgrade a platform safely](docs/operations/upgrades.md#what-changes-in-alpha16)
  for the upgrade times, the behavior changes to check, and what to do before a
  rollback.

Verified on macOS (Apple silicon) before tagging: the full local check gate (17
stages, including 7,761 unit and contract tests, the Agentic and Files worker
suites, and building, installing, and checking the 0.1.0a16 core and 0.1.8
worker packages); Studio's type check, 2,394 unit tests, and production build;
941 integration tests against a real PostgreSQL 17; and the release acceptance
profile against a real Docker platform with PostgreSQL 17 and Keycloak 26.7.4,
where J0, J1, J5, J8, and J9 steps passed (15 in full and 8 with checks for
later capabilities skipped), the secret scan found nothing, and no container,
network, or volume was left behind. Integration tests that need Kafka, an owned
PostgreSQL connector target, CLI identity against Keycloak, or built release
images did not run, and one timing-sensitive test of two replicas joining a
parallel step did not pass under the host's load at the time. The release
gate with real Kafka and release images, the acceptance journeys beyond those
steps, the desktop installers on Windows and Linux beyond their CI builds,
Developer ID signing, and Apple notarization are **not verified** for this
release. macOS installers remain ad-hoc signed and not notarized, and Windows
installers remain unsigned.

## 0.1.0a15

### Workflow language

- Build text in expressions with `concat`, which joins one or more strings,
  numbers, or Booleans, and `join`, which joins a list of them with a separator.
  Numbers are written as JavaScript writes them (`2.0` becomes `2`). The compiler
  reports an operand that can never be text as `WV-COMP-TYPE_MISMATCH` and guards
  one that might not be at run time. Decision table rules cannot use either
  operator yet (`WV-DECISION-OPERATOR`), and Studio does not edit them yet.
- Compile a workflow that uses `concat` or `join` to `weave/ir-v1alpha4`, with
  `text.concat`, `text.join`, or both in the executable's new `features` list.
  Every other workflow keeps its IR version and digest.
- List the language features a platform runs in `language_features` in the
  capabilities response, and add `weave/ir-v1alpha4` to `ir_versions`. An older
  platform omits `language_features`, which means none. Activating a workflow
  that needs a feature the platform does not list answers HTTP 422
  `WV-IR-UNSUPPORTED` with `result.missing_features`; artifact import and the
  compatibility report call it `ir_unsupported`.
- Add the language manifest, which lists the step kinds, operators, workflow
  fields, language features, and limits a platform supports:
  `GET /api/v1/tenants/{tenant}/projects/{project}/language` (`catalog.read`),
  `weave remote language`, `WeaveClient.language()`, the Studio host, and
  `language-manifest.schema.json` from `weave schema export`. The capabilities
  response now lists all ten runnable step kinds in `step_kinds`.
- Accept `forEach`, `callWorkflow`, and `spec.callable` in workflow definitions
  and the workflow schema, so documents can be prepared for loops and workflow
  calls. The compiler refuses `forEach` and `callWorkflow` with
  `WV-COMP-UNSUPPORTED_FEATURE` until a release runs them; `callable` only
  declares an interface and compiles. Existing documents and artifacts keep
  their bytes and digests.
- Runs in progress whose workflow uses a language feature the server does not
  run, for example after rolling back to an earlier release that lists fewer
  language features, now wait for an upgrade instead of being blocked for good.
  The server offers none of their tasks to workers, leaves their deadlines and
  expired attempts pending, records nothing about them, and does not let them
  hold back other runs. After the upgrade they continue, and deadlines that
  passed in the meantime apply then. A server that predates language features,
  such as 0.1.0a14, still blocks such runs permanently, so finish or cancel them
  before rolling back that far.
- Reading such a run, sending it a signal, or reporting a task result for it
  answers HTTP 422 `WV-IR-UNSUPPORTED` with `result.missing_features` instead of
  HTTP 409 `WV-LEGACY-UNAVAILABLE`. Reading a definition version the server does
  not run, or repeating the publish request that created it, answers the same
  way. Run and incident lists still show such runs as unavailable, and runs with
  unavailable legacy evidence still answer `WV-LEGACY-UNAVAILABLE`.
- Catalog list pages can contain a new kind of item for a version the server
  does not run: `unavailable: true`, `reason: ir_unsupported`, and
  `missing_features`. SDKs and CLIs older than this release reject such a page;
  upgrade them together with the server.

### Connections and private networks

- Accept `http://` base URLs in no-code HTTP connections, as HTTP connector
  actions already do, and never send plain text silently: `weave connections
  create`, `read`, and `test` and `weave connector import-openapi --target
  builtin` print a "Not encrypted" warning on standard error, and Studio's
  connection form shows a **Not encrypted** notice. Private, loopback, and CGNAT
  addresses still need an approved entry, and machine-token endpoints stay
  HTTPS-only.
- Connection test answers carry a new `encrypted` field. CLIs and SDKs older
  than this release cannot read `weave connections test` answers for HTTP
  connections from an upgraded server; upgrade the CLI and SDK together with the
  server.
- Add development-only private origins to the Docker development platform:
  `weave platform up --allow-private-origin ORIGIN` (repeatable) lets HTTP
  connector actions and signed webhooks reach a local `http://` test service at
  that exact origin on the installation's own egress network. The API reads the
  approved entries from the read-only file named by `WEAVE_PRIVATE_ORIGINS_FILE`
  and refuses to start when that file is malformed, a symbolic link, or writable
  by other users. Requests to an approved origin never follow redirects, and
  Weave refuses the connection when it cannot tell whether the address belongs
  to the platform itself.
- Map `WEAVE_HTTP_PRIVATE_NETWORKS`, `WEAVE_MAIL_PRIVATE_NETWORKS`, and
  `WEAVE_POSTGRES_PRIVATE_NETWORKS` at startup to "Legacy setting" entries of
  the same private-origin policy, with a `private_origins.legacy` warning and
  unchanged reach.
- Parse `WEAVE_HTTP_PRIVATE_NETWORKS`, `WEAVE_MAIL_PRIVATE_NETWORKS`, and the
  PostgreSQL private and plaintext network settings strictly at startup: a CIDR
  with host bits set, or more than 128 networks, in any of them stops the API.
  Before, the HTTP and mail settings accepted a CIDR with host bits set and
  failed the requests that used it, and the HTTP and PostgreSQL settings had no
  limit. Reach is otherwise unchanged.

### Reliability under load

- Keep a platform ready when a compatibility rescan confirms it. A burst of API
  requests no longer makes the periodic rescan restrict the platform until the
  next one, and changes are no longer refused for a moment while a confirming
  rescan cleans up. `503 WV-COMPATIBILITY` answers carry `Retry-After`, the
  seconds until the next automatic rescan, and a rescan that withdraws readiness
  logs `Compatibility rescan withdrew readiness` with the finding kinds and codes.
- Retry a Studio read, or a change that carries an idempotency key, after
  `503 WV-COMPATIBILITY` when `Retry-After` is 5 seconds or less, within the
  existing limit of four attempts.
- Background work that starts when a compatibility check makes the platform
  ready, such as event delivery, native connectors, broker and provider inboxes,
  and recovery, no longer keeps failing with `WV-OPERATION-CAPACITY` after the
  check's response ends, and no longer carries that request's identity.
- Give recovery, the provider and email inboxes, and Kafka consumers their own
  execution capacity, so a burst of API requests no longer refuses their work.
  Recovery and schedule scan failures now log the error class and code, for
  example `Tenant recovery scan failed (CatalogError WV-OPERATION-CAPACITY)`.
- Native connector calls no longer share the two execution work slots of API
  requests, so a burst of requests no longer refuses them. They run up to the
  `capacity` configured for each `WEAVE_NATIVE_EXECUTORS` entry.
- Native connector tasks no longer fail with `HANDLER_FAILED` when Weave refuses
  one of their platform calls for capacity (`WV-OPERATION-CAPACITY` or
  `WV-REQUEST-CAPACITY`). The invocation check before the connector starts is
  sent again while the task's lease is valid; authority and credential checks
  made while the connector runs get up to three attempts within one second.
- A schedule whose run start is refused for capacity stays enabled and fires the
  same occurrence, with the same key, on the next scan, instead of being blocked
  with `WV-SCHEDULE-READINESS`. An occurrence still refused when its minute ends
  is skipped like any other missed minute.
- Provider receipts refused for capacity stay `pending` with the reason
  `transient_failure` and the usual cooldown instead of being blocked.
- `email_receipts.dispatch` answers HTTP 429 (`WV-OPERATION-CAPACITY` or
  `WV-REQUEST-CAPACITY`) when Weave refuses the dispatch for capacity, where it
  used to answer HTTP 200 with state `blocked`. The receipt keeps its state, and
  the next pending scan dispatches it.
- Keep an integration event delivery recoverable when Weave refuses one of its
  database transactions for capacity (`WV-OPERATION-CAPACITY`). The delivery
  stays `leased` instead of moving to `retry` with `DELIVERY_FAILED` or to an
  `AUTHORITY_REVOKED` incident. When the lease expires, the attempt is recorded
  as `ACK_UNKNOWN` and the same event ID is delivered again. The attempt still
  counts, so a delivery refused on every attempt ends in a `DELIVERY_EXHAUSTED`
  incident.

### API

- Publish the run summary, step, and log operations (`run_summaries.list`,
  `runs.steps`, and `runs.logs`) and their schemas so clients can build against
  them. They require `run.read` and validate their queries and cursors; this
  release answers an authorized, valid request with HTTP 501 `WV-UNAVAILABLE`.

### Studio, desktop app, and CLI

- Give Studio one dark theme built from design tokens, the self-hosted Manrope
  typeface, and Lucide icons. The sidebar and pairing pages show the Firefly
  Weave logo; the collapsed sidebar and narrow windows show the Firefly mark,
  and the browser tab the Firefly favicon.
- Remove the Lumi mascot from Studio, the API explorer, exported workflow
  graphs, the README, and the documentation diagrams.
- Say Weave AI throughout Studio: **Ask Weave AI**, **Weave AI settings**,
  **Explain with Weave AI**, the **AI models** settings card, and the role labels
  **Weave AI user** and **Weave AI manager**. Show the product name, Firefly
  Weave, at the top of CLI help instead of ASCII logo art, and say Weave AI in
  CLI prompts and in server and worker messages. API paths, permissions, roles,
  storage names, and error codes keep `lumi`.
- Draw "weave" in the Firefly Weave logo as a wordmark whose w is woven from two
  strands, one amber, instead of typed text, in Studio, on the desktop launch
  page and installer, and in the README banner and social preview.
- Give the desktop app the Firefly icon, a charcoal DMG background as tall as
  the installer window, and a charcoal launch page in a charcoal window that
  opens without a white flash, and draw exported workflow graphs, the API
  explorer, the README banner, shields, and badges with the Firefly identity.
- Keep the values typed into a **Call an action** step's input fields when you
  switch to **Write one expression for the whole input**. Before, the expression
  opened on the input as it was when the step was selected, and the first edit
  replaced the typed values. Switching back to field-by-field input while the
  expression is invalid keeps it in view with the usual message.
- Studio no longer marks a workflow it just opened or created as Unsaved before
  any edit when it is not connected to a platform.
- NOTICE states that the Firefly name, logo, and icon are trademarks of Firefly
  Software Solutions Inc., used with permission and not licensed under the
  Apache License 2.0, and that the Weave name and logo are trademarks of the
  Firefly Software Foundation. It adds the Manrope and Lucide notices.

### Documentation

- Restyle the documentation site in one dark scheme with the Firefly Weave logo,
  the Firefly favicon, and self-hosted Manrope, and recolor every diagram to the
  Firefly light palette on paper panels.
- Call the Studio assistant Weave AI throughout the documentation. Its guide is
  now [Use Weave AI](docs/guides/weave-ai.md); [the previous guide](docs/guides/lumi.md)
  points to it. API paths, permissions, and role names keep `lumi`.
- Add the [Studio editor contracts](docs/reference/studio-editor-contracts.md)
  reference for the step details registry, the test data schema, and the step
  execution bodies that the next Studio editor builds on. Studio does not use
  them yet.

### Development and testing

- Run Studio's unit tests, a cross-platform browser subset, and a portable
  Python subset on macOS and Windows in CI, next to the Linux checks.
- Add acceptance journeys against a real Docker platform with its PostgreSQL and
  Keycloak, the Acme API fixture, and the Studio host (`scripts/acceptance.py`).
  The `Acceptance` workflow runs the `pr` profile on Linux with container egress
  blocked.
- Fail the checks when the Python package, the worker packages, the desktop app,
  the documented install pins, and the upgrade table do not name one release.
- Replay a recorded corpus of compiled artifacts and kernel transitions for
  every example workflow, so a change that alters an existing digest fails the
  checks.

### Versions and schema

- Bump the Python package and browser Studio bundle to `0.1.0a15` and the
  desktop product to `0.1.0-alpha.15`; the native internal installer counter is
  `0.1.15`.
- Pin the Agentic and Files 0.1.7 packages to core 0.1.0a15. The Agentic Weave
  AI gateway now introduces the assistant as Weave AI; Files has a dependency
  update only.
- Schema revision remains `0030_worker_presence`; no new database migration is
  added, and no role is added or changed. See [upgrade a platform safely](docs/operations/upgrades.md#what-changes-in-alpha15)
  for the behavior changes to check.

Verified on macOS (Apple silicon) before tagging: the full local check gate (17
stages, including 5,070 unit and contract tests, the Agentic and Files worker
suites, and building, installing, and checking the 0.1.0a15 core and 0.1.7
worker packages); Studio's type check, 793 unit tests, production build, and
browser suite (934 passed and 6 environment-gated tests skipped; one test that
timed out under full parallel load passed ten times on rerun); 612 integration
tests against a real PostgreSQL 17; and the release acceptance profile against
a real Docker platform with PostgreSQL 17 and Keycloak 26.7.4, where every
enabled bring-up step passed, the secret scan found nothing, and no container,
network, or volume was left behind. The release gate (22 stages) also passed on
the release commit with real Kafka and Keycloak: 646 integration tests, built
release images, 69 process tests including recovery and a restore from a
0.1.0a14 installation, and the queue-load measurements. The acceptance journeys
beyond bring-up, the desktop installers on Windows and Linux, Weave AI and AI
workflows, Developer ID signing, and Apple notarization are **not verified** for
this release. macOS installers remain ad-hoc signed and not notarized, and
Windows installers remain unsigned.

## 0.1.0a14

- Add a detached Docker development platform through `weave platform up`,
  reusing owned databases, identity setup, workspace creation, and user roles.
  Keep the foreground API mode available for existing installations.
- Prepare an explicit Developer ID signing and notarization path for macOS
  releases. Apple credentials are required; ordinary builds remain ad-hoc signed.
- Pin the Agentic and Files 0.1.6 packages to core 0.1.0a14 without changing their
  execution behavior or the database schema.

## 0.1.0a13

- Retry explicit platform capacity rejections while a worker reads its task
  context or credentials, using the current validated lease. Reject late
  responses after cancellation, renewal failure, or expiry; unrelated HTTP
  errors and ambiguous network failures are not replayed.
- Classify an Agentic preparation timeout as not started when its own time
  budget expires before provider execution. Failures after provider execution
  begins retain their ambiguous outcome classification.
- Publish Agentic and Files worker packages 0.1.5 pinned to core 0.1.0a13.
  Files has a dependency update only. The worker protocol and database schema
  remain unchanged from alpha12 (`0030_worker_presence`).

## 0.1.0a12

- Add environment-scoped deployment targets, desired state, observations,
  immutable approval plans, fenced runner jobs, and explicit reconciliation
  for uncertain external effects. Provider credentials remain on an outbound
  runner with local destination and image allowlists.
- Add Operations in Studio and the CLI for reviewed container deployment
  changes. Support trusted Compose deployment and bounded existing Kubernetes
  and Azure Container Apps changes; provisioning cloud clusters is separate.
- Report dated worker contact and capacity, with revision-checked drain and
  resume controls that preserve active leases.
- Let Lumi explain explicitly selected Operations records using bounded,
  permission-checked context. Deployment changes retain their separate plan,
  approval, and application process.
- Reject unsupported component and destination changes before plan approval.
  Mark stopped or stalled compatibility monitors unhealthy so container
  supervisors can replace the affected API process.
- Guide target registration with named application accounts, downloadable
  nonsecret runner setup, observed-resource import, explicit resource capacity,
  and admitted worker release selection.
- Allow reviewed Compose plans to restart stopped workers, checking readiness
  after the restart instead of during the dry run.
- Keep worker lease renewal retrying explicit capacity rejections while the
  current lease remains valid, including while a completed task awaits its
  acknowledgment. Ambiguous transport failures never replay the task handler.
- Keep invalid inspector edits and unapplied AI profile changes visible before
  saving, publishing, or switching views. Edit workflow AI profiles in a dialog,
  with multiline prompts and direct connection-slot selection.
- Organize editor commands into aligned rows and step settings into purposeful
  sections. Keep palette search visible and explain data sources through
  keyboard-accessible information controls. Filter source modes and formulas
  by the receiving field's type while preserving imported expressions for repair.
- Separate reusable project actions from creating a new API action, with a
  direct connection entry point and contextual guidance for local authoring.
- Keep Studio pages and editor assets loading while platform requests are busy,
  and retry temporary session-read capacity rejections within a bounded budget.
- Use standard OpenAI and Anthropic endpoints automatically, retain explicit
  Azure configuration, and group advanced model settings separately. Check
  model-setting combinations with the canonical local validator before applying
  them; configuration validation does not claim live provider readiness.
- Add migrations `0029_deployments` and `0030_worker_presence`, with explicit
  scoped Operations roles. Existing workflow roles gain no deployment authority.
- Publish worker packages 0.1.4 pinned to core 0.1.0a12 and desktop alpha12.
  Keep the verified alpha10 Azure acceptance history separate from this release.

## 0.1.0a11

- Guide AI provider connections, Lumi settings, and workflow AI profiles through
  focused steps with review before creation or application. Keep unfinished
  profile changes local and apply the profile and connection slot atomically.
- Let authors explicitly pass available earlier AI results as structured context
  within one workflow execution, using existing compiler-checked expressions.
- Document the verified alpha10 Azure application-token, AI workflow, Lumi, and
  HTTP acceptance separately from unverified interactive Entra sign-in.
- Correct browser selection tests to wait for the insertion reveal before
  checking pointer reachability.
- Publish worker packages 0.1.3 pinned to core 0.1.0a11. No server behavior or
  database migration changes; the schema remains `0028_files`.

## 0.1.0a10

- Expose Lumi configuration through the paired Studio host and clarify the
  separate administrator, worker-admission, and deployment responsibilities.
- Let explicit canvas selection and structural edits supersede pending initial
  fitting. Keep automatically added empty fields from stealing keyboard focus.
- Use the Lumi mascot in Studio and the illustrated documentation.
- Make compiler scope-parity tests reject inconclusive resource-limit results
  and isolate their timing allowance from production validation budgets.
- Publish worker packages 0.1.2 pinned to core 0.1.0a10. No database migration is
  added; the server still requires schema `0028_files`.

## 0.1.0a9

- Add guided Studio setup for AI provider connections, named connection selection
  for Lumi, and independent workflow model profiles. Keep model credentials in
  operator-managed secret storage and show scoped setup permissions explicitly.
- Keep incomplete LLM profile edits open until required properties are present.
- Add renewable OAuth2 client credentials for independently deployed Agentic
  workers, with bounded token acquisition, expiration-aware caching, scoped API
  origins, cancellation cleanup, and mounted-secret rotation.
- Explain AI workflow execution, Lumi proposal review, and configuration roles
  with step-by-step guides and accessible SVG diagrams.
- Publish worker packages 0.1.1 pinned to core 0.1.0a9. No database migration is
  added; the server still requires schema `0028_files`.

## 0.1.0a8

- Add verified file references, resumable bounded transfers, scoped file roles,
  CLI upload/download commands, Python SDK streaming helpers, worker lease
  checks, and human-task attachments with current claimant/revision checks.
  PostgreSQL stores file chunks separately from run history; retained runs pin
  their files until the run is purged.
- Add independently deployed FTP, FTPS, SFTP, SharePoint/OneDrive and Google
  Drive workers for list, metadata, download, write, move and delete operations.
  Cloud account acceptance remains environment-specific; change-feed triggers
  are not included.
  FTP/FTPS/SFTP require a server-isolated account root. FTP/FTPS write and move
  are disabled by default because the protocol cannot guarantee atomic refusal
  to replace a concurrently created destination; enabling them requires an
  explicit connection policy and a separate worker policy.
- Add contains/not-contains and membership comparisons, versioned decision
  tables, and schema-guided Studio editors for rules and AI steps.
- Add workflow `llmProfiles` and Agentic workers with explicit provider, model,
  reasoning pattern, endpoint policy and budgets. Pin the profile into compiled
  execution, enforce output guards, and reject classified results before values
  or their hashes enter durable state, simulation or reconciliation.
- Add Lumi as a separate environment-configured assistant, using an authenticated
  private gateway. Studio shares only selected context, validates proposed
  definitions, and requires explicit Apply with stale-draft protection and Undo.
- Improve Studio's step configuration, input mapping and human-task authoring;
  render decisions and parallel branches as separate lanes; apply valid field
  edits immediately; keep invalid drafts local; add semantic drag/drop and
  reachable node actions.
- Add schema revisions `0026_decision_tables`, `0027_lumi_configuration`, and
  `0028_files`. Upgrade through the documented maintenance procedure before
  starting the new server. Older grants do not automatically grant file or Lumi
  access.
- Package independent workers separately so Agentic's Python 3.13 requirement
  does not change the server's Python 3.12 support.
- Keep worker completion and failure retries alive after explicit capacity
  rejections while the lease and task deadline remain valid. Direct transport
  calls retain bounded retries; ambiguous outcomes are never retried automatically.

## 0.1.0a7

- Add saved platforms shared by the CLI, Studio, and desktop app: a non-secret
  `profiles.json` in the system configuration folder (`WEAVE_CONFIG_HOME`
  overrides it), written atomically with private permissions. Tokens stay in the
  system credential store, or in an explicit private file.
- Add `weave auth setup SERVER`. It checks the server, shows its sign-in settings
  for review, signs you in through the system browser (PKCE with a loopback
  callback) or a device code, lets you choose a workspace, and says what was
  saved and which command to run next. Explicit flags, `--yes`, and
  `--output json` keep it usable in scripts without prompts.
- Add `weave auth profiles`, `use`, `remove`, `workspace`, and
  `login --switch-account`. `weave auth status` exits 1 when you are not signed in.
- Add the public `GET /api/v1/client-configuration` endpoint, configured with
  `WEAVE_CLIENT_SIGN_IN` and `WEAVE_DISPLAY_NAME`. Clients treat it as a
  proposal: you review it once, the issuer, client, and endpoint origins are
  pinned, and a later change is refused with `WV-PROFILE-CHANGED`.
- Check server addresses before connecting: HTTPS except on loopback, no
  redirects, bounded responses, and no link-local, metadata, NAT64, or 6to4
  destinations.
- Rebuild the Studio connection wizard: work locally or connect to a platform,
  pick a saved platform, check the connection, review the sign-in settings, sign
  in through the system browser or a device code, and choose a workspace. Studio
  reconnects on reopen and never asks for your identity-provider password.
  Local authoring still needs no sign-in.
- Keep desktop pairing across restarts and save Studio exports through the
  system download handler.
- Add no-code REST integrations on the built-in `weave-http@2.0.0` connector:
  `weave connector http-action`, `weave connector import-openapi --target builtin`,
  guided `weave connections create` flags, connector descriptors, and the
  Studio **New API action** builder and OpenAPI import. Publishing now rejects an
  HTTP action whose configuration contradicts its method, with a pointer to
  `/spec/implementation/config`.
- Add `weave platform integrations` and `weave platform secret` so a local
  platform can run built-in HTTP actions with secrets stored by handle.
- Make the **Call an action** step usable end to end in Studio: choose an
  action and a connection, fill inputs through generated forms, map data,
  validate without a platform, save, reopen, and import or export YAML and JSON.
- Redesign the Studio editor: one primary command that follows the lifecycle,
  readable zoom with **Fit all** and **Tidy layout**, Delete with Undo, Decision
  conditions as rule rows with **Otherwise**, problems shown on the steps, an
  inspector with **Apply changes** and **Discard**, and a docked simulation that
  highlights the live path.
- Rework the Studio shell: **Build** and **Operate** navigation, a Home page
  that leads with what needs you, toasts with Undo, drafts kept on this computer
  with autosave, a run detail page for operators, consistent status names, and
  accessibility fixes for contrast, focus, and side panels at narrow widths.
- Register port-free loopback callbacks for the local Keycloak `weave-cli`
  client, and repair existing local platforms on `weave platform start`, so
  browser sign-in works on any loopback port.
- Keep in-process native workers running when they claim work while the
  platform is still opening effects; the dispatcher restarts a failed worker with
  backoff and reports not ready after three consecutive failures.
- Replay in-process native worker claims, renewals, and settlements that the
  platform rejects for capacity, with the same policy as remote workers, so a
  busy database no longer exhausts a task's retries.
- Accept JWKS signing keys that omit `alg`, as Microsoft Entra ID publishes them,
  for the allowed algorithm of their key type only (RSA for `RS256`, P-256 for
  `ES256`).
- Retry Studio reads, and changes that carry an idempotency key, when the
  platform turns them away for capacity (`WV-OPERATION-CAPACITY`,
  `WV-REQUEST-CAPACITY`), honoring `Retry-After` for up to four attempts.
- Show only the logo in the CLI help banner.
- Bump the Python package and browser Studio bundle to `0.1.0a7` and the desktop
  product to `0.1.0-alpha.7`; the native internal installer counter is `0.1.7`.
- Rewrite the documentation around four learning paths, with new guides for
  signing in, no-code REST integrations, and readers coming from BPM tools.

Verified on macOS against a real local Keycloak 26.7.4: CLI sign-in and
workspace selection with a private credential file, a no-code HTTP action
running on a local platform, the Studio sign-in journeys with the macOS
Keychain, and sign-in with a code, reconnection after a restart, and export in
a locally built macOS desktop app. In the desktop app, drafts kept on this
computer last only until the app quits; use **Save to file** to keep a copy.
Microsoft Entra ID and other OpenID
Connect providers are supported through configuration but **not verified**;
Entra-shaped keys are covered by unit tests only.
Credential storage on Windows and Linux is **not verified**. Existing
`--auth-config` connection files keep working. Schema revision remains
`0025_run_lifecycle`; no new database migration is added.

## 0.1.0a6

- Fix the macOS desktop outer application resource seal with explicit ad-hoc
  signing, replacing the damaged alpha5 macOS installers.
- Add strict `codesign` verification of the outer bundle, native executable, and
  frozen host, then repeat it against the application inside the read-only DMG
  before collecting release assets.
- Keep hardened runtime with the PyInstaller library-validation entitlement and
  smoke-test the host after signing, before collecting installers.
- Bump the matching Python host/browser bundle to `0.1.0a6` and desktop product
  to `0.1.0-alpha.6`; the native internal installer counter is `0.1.6`.
- Update installation guidance to use matching alpha6 artifacts and retain the
  browser fallback. Do not use the alpha5 macOS downloads.

macOS bundles are ad-hoc signed, **not Developer ID signed and not notarized**.
Resource-integrity verification does not establish Gatekeeper acceptance or
publisher trust. Manual approval may still be required by macOS and must comply
with local policy; no quarantine-removal workaround is recommended. Windows
publisher signing is also not provided. Schema revision remains
`0025_run_lifecycle`, as introduced by alpha5; no new database migration is added.

## 0.1.0a5

- Add the local Angular Studio with a branded workflow editor, structured canvas,
  source editing, API profiles, run inspection, human tasks, and email conversations.
- Add `weave studio`, browser pairing, a same-origin API bridge, and a versioned,
  checksummed optional asset bundle that runs without Node.js.
- Include the Studio host in the CLI installer's verified dependency closure;
  install the matching browser bundle separately with its published checksum.
- Add native human tasks with scoped assignments, schema-driven decisions, durable
  waits, and explicit operator pause/resume controls.
- Add generic SMTP/IMAP email integration, conversation replies, fenced submissions,
  inbound receipts, and authorized correlation to workflow runs.
- Add identity/workspace discovery and separate task and email permissions.
- Add exact business/correlation-key and status searches across independent runs,
  terminal-run archive/restore, and separately authorized permanent deletion with
  dependency checks, audit receipts, and protection against idempotent recreation.
- Add a guided Studio connection setup with reviewed CIAM configuration, cancellable
  device/PKCE sign-in, connection checks, and authorized workspace selection.
- Add scoped people/access administration through the API, SDK, CLI, and Studio,
  keeping CIAM account management separate from Weave identity links and grants.
- Add typed configuration for every workflow step, recursive expression editing,
  integration action discovery, workflow settings, and a centered Start/End canvas.
- Add a Tauri desktop wrapper, branded drag-to-Applications macOS disk image,
  and native installer build matrix. Desktop artifacts are unsigned.

These changes require the matching server, migrations through 0025, CLI, and Studio
build. Back up the database and follow the upgrade guide. This remains an alpha;
desktop signing/notarization and live CIAM/mail/cloud validation are separate
deployment acceptance steps. Native human tasks use IR v1alpha2; workflows that
do not use them retain the prior IR. The earlier intermittent queue timeout is
not claimed fixed by this release.

## 0.1.0a4

- Add `weave platform` commands for an owned local developer installation:
  prerequisite checks, setup, foreground startup, readiness, first run, token
  refresh, and stop/resume with retained data.
- Show stage progress and terminal-only animation during setup; keep JSON output
  clean and offer `WEAVE_NO_ANIMATION=1` for plain terminal messages.
- Introduce Lumi, the firefly guide, in ASCII CLI help and editable documentation SVGs.
- Export compiled workflow graphs as terminal text, Mermaid, or standalone SVG.
- Add opt-in same-origin Swagger UI at `/docs` and the actual contract at
  `/openapi.json`; authenticated operations retain their existing grants.
- Generate the complete public API reference from the same OpenAPI contract.
- Add step-by-step SDK, YAML/Python workflow, custom inbound/outbound connector,
  API playground, local platform, and remote deployment tutorials.
- Redesign the documentation diagrams with human labels, vector icons, and
  explicit flow explanations; annotate deployment command blocks with their purpose.

This remains an alpha. The local stack is a developer installation, not a
production availability claim. Cloud and live-provider validation remain
specific to the target environment. The earlier intermittent queue timeout
remains unresolved; no retry or runtime scheduling policy is changed here.

## 0.1.0a3

- Render the official woven-W logo as plain ASCII in CLI help, with a compact
  layout for narrow terminals and clean machine-readable output.
- Add `weave init DIRECTORY` for a validated offline starter with a runnable
  simulation and instructions for editing, recompiling, and simulating again.
- Add `weave docs [TOPIC]` and clearer help linking authoring, platform startup,
  worker deployment, and configuration to their guides.
- Publish branded, searchable MkDocs documentation on GitHub Pages with light
  and dark appearances, copyable commands, and complete task-based navigation.
- Explain the platform startup path, service responsibilities, readiness checks,
  first use, shutdown, and restart; distinguish optional container stages.
- Check the documentation site in CI and retain source attribution in stylesheets.

No runtime engine, database migration, authentication, or worker retry policy
changes are introduced. The intermittent queue timeout recorded in 0.1.0a2's
release notes remains an unresolved observation; this release does not claim to fix it.

## 0.1.0a2

- Add a user-local CLI installer with verified release assets, hash-locked client
  dependencies, isolated environments, safe upgrades, and managed uninstall.
- Add ASCII branding, grouped plain-language help, nested command help, and
  `weave --version`, while preserving machine-readable command output.
- Reorganize onboarding around local authoring, an existing API, and running the
  platform; explain authentication, scope, expected results, and recovery steps.
- Add illustrated CLI, Kubernetes, AWS, Azure, and Google Cloud deployment guides.
- Include installer assets, deployment templates, and the complete public
  documentation in the source distribution; verify installation during checks.

No database migrations or workflow-language changes are introduced in this release.

## 0.1.0a1

- Typed workflow schemas, expressions, bounded compilation and canonical artifacts.
- Draft/publication/activation lifecycle, durable PostgreSQL runtime, workers,
  waits, signals, schedules, simulation, history/replay and incident controls.
- Native PyFly API, Python SDK/CLI, provider-neutral identity boundaries and local grants.
- HTTP/webhooks, PostgreSQL, Kafka, integration outbox, connector authoring and provider inbox.
- Teams personal-bot text, WhatsApp Cloud API text/template/status scope, and
  Telegram webhook text integration with local fixture/backend verification.
- OpenAPI 3.1 connector generation with bounded HTTP profiles and offline diagnostics.
- Operational capacity policies, compatibility checks, retention controls and optional telemetry.
- Container packaging, remote worker deployment, and backup/restore guides.
- Editable SVG diagrams and Apache 2.0 source attribution.

See [current capabilities](docs/capabilities.md) for integration scope and
verification boundaries. Messaging connectors have local protocol verification;
live provider account provisioning and message delivery require separate validation.
