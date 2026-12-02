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

# AI agent steps

This page lists the fields of the `agent` step, its limits, how its tool calls are reviewed, and how it fails. An agent
step lets a model work in turns: each turn, the model answers or calls the tools the step declares, and the platform
runs those calls as durable work before the next turn.

The step needs the `ai.agent` language feature, which the platform advertises in its capabilities. Conversation
memory also needs `ai.memory`; see [Conversation memory](#conversation-memory).

## Step fields

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | Yes | The step's ID. |
| `kind` | Yes | `agent`. |
| `uses` | Yes | `weave-agentic-turn@1.0.0`, the platform's model turn. No other Action can run a turn. |
| `profile` | Yes | The name of an entry in the workflow's `llmProfiles`: provider, model, options and `outputSchema`. |
| `connection` | Yes | The AI connection the turns run on. |
| `instructions` | Yes | An expression for the model's instructions. |
| `prompt` | Yes | An expression for the request the model answers. |
| `context` | No | An expression for data the model reads as context. |
| `tools` | No | Up to 32 tools; see [Tools](#tools). |
| `review` | No | The default reviewer for tools that change data; see [Reviews](#reviews). |
| `memory` | No | What the agent remembers; see [Memory](#memory). |
| `limits` | No | Budgets and the deadline; see [Limits](#limits). |
| `onError`, `errorPath` | No | What a failure of the agent does, as for any step that handles its errors. |

A value marked secret (`x-secret` or `writeOnly`) can't reach the model: the compiler refuses an `instructions`,
`prompt`, `context` or fixed tool value that reads one (`WV-COMP-AI_SECRET_INPUT`).

## Tools

Each tool has a `name`, a `description` the model reads, and exactly one target:

| Target | Field | Runs |
| --- | --- | --- |
| Action | `action` (with `connection` when the Action needs one) | A published Action, as a task |
| Workflow | `workflow` | A callable workflow, as a child run the agent waits for |
| Person | `human` (`questionSchema`, `formSchema`, `assignment`) | A human task that asks a person |

A tool can also set how its calls are reviewed:

| Field | Default | Meaning |
| --- | --- | --- |
| `approval` | `auto` for a read-only Action and for a question to a person; `required` for every other tool | `required` makes each call wait for a person's review. `auto` on a tool that changes data is refused (`WV-COMP-AGENT_UNREVIEWED_EFFECT`). |
| `review` | The step's `review` | Who reviews this tool's calls: `assignment`, `expirySeconds` and `distinctReviewer`, as in [Reviews](#reviews). A tool whose calls are reviewed needs a `review` on the tool or on the step (`WV-COMP-AGENT_REVIEW`). |

`fixed` sets arguments the model can't change: they are merged last and always win. The model sees only the other
arguments. A tool result is redacted by the tool's output schema and by the secret patterns before the model reads it.

## Reviews

Every tool that changes data waits for a person's review before it runs: any Action that isn't `read_only`, and every
workflow tool. Read-only Actions and questions to a person run directly. A tool that changes data can't skip its
review (`WV-COMP-AGENT_UNREVIEWED_EFFECT`).

The model decides what each call sends, and read-only Actions may still send data to the systems they call. A tool
result can tell the model what to send to another tool. If a tool reaches a system that must not receive your prompt or
context, fix that field, or have a person review each call.

| Field | Default | Meaning |
| --- | --- | --- |
| `assignment` | — | Who reviews the call, from the activation's assignment bindings. |
| `expirySeconds` | 86,400 (at most 604,800) | When the review expires; it never outlives the agent's own deadline. |
| `distinctReviewer` | `false` | Excludes the person who started the run. |

The reviewer sees the side effect first, then the tool, its description, the arguments classified by the target's
input schema, which arguments the workflow fixed, and a mark that the model wrote them. A workflow tool's review task
also names the workflow version the call runs, as `name@version` in the `workflow` field of the task's context: the
platform adds it when it stores the task, from the version the run's workflow pinned. The field can be missing: a
review in a debug run and a review stored by an earlier platform version have none, and other reviews and questions
never have it. Read the tool's `description` when it is missing. Reviewers approve or reject, with an
optional comment the model reads after a rejection. An approval runs exactly the input the review showed. An
expired review tells the model `{"status": "expired"}`.

A model can write `[redacted]` itself, so only the platform says what it hid. When it stores a review or a question
of an agent, it adds three lists of JSON pointers into the shown `arguments` (or `question`) to the task's context,
one pointer per top-level field, `""` for the whole value:

| Field | Lists |
| --- | --- |
| `hidden` | Fields the platform replaced whole with `[redacted]`: a field marked `x-secret` or `writeOnly`, a value it can't classify field by field, or text that is all secret-shaped. |
| `partlyHidden` | Fields with something hidden inside them: a nested secret field, or text with a secret-shaped part. |
| `undeclared` | Fields the tool's input schema doesn't name in its `properties`, such as a look-alike of a real field's name. Missing when the schema isn't a plain object schema the redaction follows field by field. |

A task stored by an earlier platform version, a review in a debug run and the task of a run the platform can't read
have none of these lists: a `[redacted]` field there may be the platform's or the model's.

With `distinctReviewer: true`, the run's starter gets `403 WV-REVIEW-DISTINCT` when they read, claim, complete or
reassign the review, even when they manage human tasks, and the review doesn't appear in their task list. For a run
started by an API key, a trigger or a schedule, `distinctReviewer` excludes that service principal, which can't complete
tasks anyway, so any assigned person may review.

## Memory

| Field | Default | Meaning |
| --- | --- | --- |
| `scope` | `step` | `step` (one activation), `run` (shared by activations with the same `key`) or `conversation` (kept across runs under an expression's value). |
| `key` | — | The run memory's name for `run`; an expression for `conversation`. |
| `window` | 24 (2 to 200) | How many messages are kept and loaded. |
| `ttlSeconds` | 2,592,000 (3,600 to 31,536,000) | For `conversation` only: how long a conversation is kept after its last exchange. |
| `contextTokens` | 8,192 (512 to 262,144) | The context the turns fit, capped by the AI policy. |

### Conversation memory

With `scope: conversation`, an agent remembers a conversation across runs. Each run evaluates `key`, for example
`{"ref": "/input/customerId"}`, and loads what earlier runs with the same key remembered before its first turn. When
the agent completes, its prompt and final answer are appended to the conversation. It needs the `ai.memory` language
feature.

```json
"memory": {"scope": "conversation", "key": {"ref": "/input/customerId"}, "window": 24, "ttlSeconds": 86400}
```

- **The key.** It must evaluate to text of 1 to 256 characters (`WV-COMP-AGENT_MEMORY` when it can't, and
  `WV-AGENT-CONVERSATION-KEY` at run time, which fails the agent before it loads anything). At run time, at least
  one of its characters must draw: a key of only spaces, separators, control or format characters, or characters
  that draw nothing (such as a zero-width space) is refused with `WV-AGENT-CONVERSATION-KEY`, since every run with
  such a key would share one conversation. A fixed key (`literal`) like that is refused when the workflow compiles,
  with `WV-COMP-AGENT_MEMORY`. It can't read a value marked secret
  (`WV-COMP-AI_SECRET_INPUT`). The platform never stores or sends the key: it keeps the SHA-256 of the workflow's
  name, a zero byte and the key's value. The hash is pseudonymous, not anonymous: anyone who can guess a key can
  compute its hash.
- **One conversation per workflow and key** in an environment. Another workflow, or the same workflow renamed,
  starts its own conversation for the same key. Another environment never sees it.
- **What is kept.** For each completed run: the prompt, after the secret patterns (bearer tokens, JWT-shaped
  strings, PEM blocks, `sk-`, `AKIA` and `ghp_` keys, user information in URLs) are replaced with `[redacted]`, and
  the final answer, redacted by the step's output schema (`x-secret`, `writeOnly`) and the same patterns. Nothing
  else is kept: not the instructions, the context, tool calls and results, reviews, or intermediate turns. Ordinary
  personal data in a prompt, such as a name, is kept as written.
- **Only completed agents remember.** An agent that fails, times out, is cancelled, or whose answer its output
  schema refuses adds nothing.
- **What the model sees.** The newest `window` messages, as whole exchanges, go first as one data message under the
  data notice, before the prompt. They are data, never instructions: they change no tools, budgets, reviews or fixed
  values, and a changing tool's calls still wait for a person. When a turn doesn't fit its context, remembered
  exchanges are dropped first, oldest first.
- **Waiting for the conversation.** The platform loads the conversation within about a second (the next recovery
  scan), and the agent's `timeoutSeconds` already counts.
- **Lifetime.** Each append keeps the conversation for `ttlSeconds` more. An expired conversation is never loaded,
  listed or read; it loads as empty, and the next append starts it over. See [Retention](../operations/retention.md).
- **Test runs** (step tests, draft test activations and the workflows they call) neither load nor remember: their
  agents start with an empty conversation. To test with memory, use a seed in the saved turns; see
  [Simulation](simulation.md).

!!! warning "Take the key from a verified identity"
    Anyone who can start a run with a given key reads that conversation through the agent's answers and adds to it.
    Take the key from something the trigger verified, such as a signed webhook's field or an authenticated
    principal's data, never from free text a caller controls.

A conversation has no owner: anyone who can start the workflow with its key gets its memory, and people with `run.read`
list and read conversations. People with `run.purge` delete one or purge a workflow's, with the
[API](api.md), the SDK, or the CLI:

```sh
printf '%s\n' "$KEY" | weave agent-conversations delete --workflow support-chat --key-stdin
```

Runs that loaded a conversation keep a copy until they are purged, so erasing one also means purging the runs the
delete lists in `loaded_by`; [Retention](../operations/retention.md#ai-agent-conversations) has the steps. Studio
neither reads nor deletes conversations.

## Limits

| Field | Default | Maximum |
| --- | --- | --- |
| `maxIterations` | 6 | 32 |
| `maxToolCalls` | 12 | 64 |
| `parallelToolCalls` | 4 | 8 |
| `maxTotalTokens` | 60,000 | 2,000,000 |
| `timeoutSeconds` | 900 | 604,800 |
| `onToolError` | `return_to_model` | `incident` stops the agent at a tool failure |

A run spends at most 2,000,000 tokens across all its agents.

## Diagnostics

The compiler checks an agent step before the workflow publishes. Each problem is a diagnostic at the field it names;
the warnings don't stop the workflow from compiling.

| Code | Severity | Raised when |
| --- | --- | --- |
| `WV-COMP-AGENT_PROFILE` | Error | `profile` names no entry of `llmProfiles`, or the profile sets a reasoning `pattern` other than `none` or allows more than 8 requests (`maxCalls`): each turn is one request, two when the answer is formatted. |
| `WV-COMP-AGENT_ACTION` | Error | `uses` isn't `weave-agentic-turn@1.0.0`, or an action step or an undo action would run an AI model; see [Activation](#activation). |
| `WV-COMP-AGENT_TOOL_NAME` | Error | A tool's `name` doesn't start with a letter, uses characters other than letters, digits, `_`, and `-`, is longer than 64 characters, repeats another tool's name, or is `final_result`. |
| `WV-COMP-AGENT_TOOL_TARGET` | Error | A tool sets none, or more than one, of `action`, `workflow`, and `human`; the catalog doesn't hold its action or workflow; the action runs an AI model or takes input that isn't an object; or the workflow's input or the person's `questionSchema` isn't an object. |
| `WV-COMP-AGENT_TOOL_SCHEMA` | Error | One tool's parameters take more than 16 KiB, all the step's tools take more than 64 KiB, or a tool's parameters refer to another schema document. The model reads them on every turn. |
| `WV-COMP-AGENT_TOOL_FIXED` | Error | A `fixed` value names a field the tool's input doesn't have, or doesn't fit that field. |
| `WV-COMP-AGENT_UNREVIEWED_EFFECT` | Error | A tool that changes data sets `approval: auto`. |
| `WV-COMP-AGENT_REVIEW` | Error | A tool whose calls are reviewed has no `review` on the tool or the step. |
| `WV-COMP-AGENT_MEMORY` | Error or warning | A memory setting doesn't fit its scope (a `key` with `step`, a key that isn't text with `run`, a key that isn't an expression with `conversation`, or `ttlSeconds` without `conversation`); a conversation's key can't be text of 1 to 256 characters; or a fixed key draws nothing. It is a warning when agents that share memory can run at the same time: in a loop that runs more than one item at once, or in parallel branches with the same run memory `key`. |
| `WV-COMP-AI_SECRET_INPUT` | Error | `instructions`, `prompt`, `context`, or a fixed tool value reads a value marked secret. |
| `WV-COMP-TXN_AGENT` | Error | The agent sits inside a transaction: its tool calls aren't known before it runs, so they can't be undone. |
| `WV-COMP-AGENT_LIMITS` | Warning | `maxIterations` times the profile's `options.max_tokens` is more than `maxTotalTokens`, so the budget can run out before the agent uses all its turns. |
| `WV-COMP-AGENT_STATE` | Warning | The loops around the agent run more than 32 of its activations at once, so their transcripts can fill the run's state. Lower the loop's `concurrency`. |

## Failures

| Code | Raised when |
| --- | --- |
| `WV-AGENT-ITERATIONS` | The agent used its turns without a final answer. |
| `WV-AGENT-BUDGET` | A turn crossed the step's or the run's token budget. Retry grants one forced final turn. |
| `WV-AGENT-TIMEOUT` | The agent's deadline passed. |
| `WV-AGENT-TOOL-FAILED` | A tool failed with `onToolError: incident`. |
| `WV-AGENT-CONVERSATION-KEY` | The conversation's key was empty, blank or drew nothing, longer than 256 characters, or not text. |
| `WV-TASK-AMBIGUOUS` | A call that changes data and is never retried may have applied. |

`onError` takes the agent's failure, like any step's. A call that changes data and is never retried, still running when
the agent fails, is different: it may have applied. It keeps its own key and task under `WV-TASK-AMBIGUOUS`, whatever
`onToolError` and `onError` say. Once a person reconciles it in Operate, the agent's failure goes to `onError`.
[AI agent incidents](incident-operations.md#ai-agent-incidents) lists the decisions for each code and key.

## Activation

Activation checks an agent like an AI task: its connection must use the profile's provider
(`WV-ACTIVATION-AI-PROVIDER`), and the AI policy must approve the model for the connection's endpoint
(`WV-ACTIVATION-AI-MODEL`). Activation also refuses any step other than an agent that would run the model turn, an
action step that runs a model task, an agent whose turn action isn't the platform's, an agent tool whose action runs a
model task, and an undo action of a transaction step (`confirm`, `cancel` or `compensate`) that runs a model task
(`WV-ACTIVATION-AI-RESERVED`). An action step has no AI profile, so the AI policy could never check its model, and an
undo runs with none of an agent's guards, so the compiler refuses that action step and that undo action too
(`WV-COMP-AGENT_ACTION` at its `uses`): an AI model runs in an AI step or an AI agent step. A workflow version that
pins a document it doesn't carry is refused with the same code, as what that runs can't be checked.

## In Studio

Studio's step details edit every field of an agent; [Add an AI agent](../guides/studio.md#add-an-ai-agent) shows the
whole path.

| Field | Where Studio shows it |
| --- | --- |
| `profile`, `connection`, `uses` | **Model**, and the **Model** chip on the canvas: choosing a model writes all three |
| `instructions`, `prompt` | **Instructions** and **Prompt** |
| `context` | **Add option › Context** |
| `tools` | **Tools**, and the **Tools** chip: **Add a tool**, then each tool's **Name**, **Description**, **Connection**, and **Fixed fields** |
| `tools[].approval` | The tool's review: **Ask a person to review each call** on a read-only Action, and a sentence with no switch on every tool that is always reviewed |
| `tools[].human` | An **Ask a person** tool's **What the model asks**, **What the person answers**, and **Who answers** |
| `review`, `tools[].review` | **Add option › Reviewers**, or a tool's own reviewers: **Who reviews**, **Expires after**, **Require a different reviewer** |
| `memory` | **Memory**, and the **Memory** chip: **This step only**, **Share within this run** (`run`) or **Remember across runs** (`conversation`), with **Conversation key**, **Forget after**, and **Messages to keep**. `contextTokens` has no field, and Studio keeps what the definition says |
| `limits` | **Add option › Limits**: **Turns**, **Tool calls**, **Calls at once**, **Tokens in all**, **Timeout**, **When a tool fails** |
| The profile's `outputSchema` | **Output**, and the **Output** chip |
| The profile's `options.max_tokens` and `options.temperature` | **Add option › Answer tokens per turn** and **Temperature** |
| `onError`, `errorPath` | **Settings › On error** |
| The agent log | The **Agent log** view of Output, for Execute step, a test run in an environment, or a run on the Runs tab |

## Agent log

The agent log shows what an agent did, turn by turn: each turn's tokens and time, the tool calls the model asked for,
how each call ended, and the final answer. Read it with `run.read`:

- API: `GET …/runs/{identifier}/agents/{key}/log`; see the [API reference](api.md).
- SDK: `await client.read_agent_log(run_id, "support")`.
- CLI: `weave runs agent-log <run-id> --key support`.

`key` is the agent step's ID, which pages through its activations in iteration order (20 at most per page), or one
activation's key, such as `support[2]` inside a loop.

| Field | Meaning |
| --- | --- |
| `status` | `running`, `waiting` (a review or a person must act), `succeeded`, `failed`, `cancelled` or `timed_out`. |
| `stop` | `final` or `forced_final` for an agent that answered; otherwise null. |
| `error` | The code of a failed agent, such as `WV-AGENT-BUDGET`. |
| `memory` | The memory `scope` and how many remembered messages the first turn `loaded`. With conversation memory, `conversation` has the `key_hash`, the `version` loaded, whether it had `expired`, and `test` for a test run. |
| `turns` | Each turn: `turn`, `forced` (the forced final turn), `input_tokens`, `output_tokens`, `started_at`, `ended_at`, `final` (the answer of the turn that answered), `calls`, `dropped_tool_calls` and `error`: a turn the model couldn't run names the model's own code, such as `LLM_NO_TOOL_SUPPORT`. |
| `totals` | `turns`, `tool_calls`, `input_tokens`, `output_tokens` and `duration_ms` (null while the agent runs). |

Each call has its `instance_key` (`support#1.2`), the `name` the model wrote, its `target`, `status`, times,
`arguments`, `output`, `error`, `review` and, for a workflow tool, the `child_run_id`. The `target` is the tool's
`kind` (`action`, `workflow` or `human`) and the pinned action's or workflow's `reference`; it's null when the name
matches none of the step's tools. Treat `kind` as text: a new kind of tool can appear, and you can show it by its
reference.

| Call `status` | Meaning |
| --- | --- |
| `queued` | Accepted; waits for room among the parallel calls. |
| `review` | Waits for a person's review. |
| `running` | Sent to its target. |
| `succeeded`, `failed` | How the target answered, as the model read it; `error.code` names a failure. A call still running when the run timed out is `failed` with `TIMEOUT`. |
| `refused` | The platform refused the call and nothing ran: `UNKNOWN_TOOL`, `INVALID_ARGUMENTS`, `REPEATED_CALL` or `TOOL_BUDGET_EXHAUSTED`. |
| `rejected`, `expired` | The review said no, or nobody answered in time; `review` holds the decision and comment. |
| `not_run` | The agent stopped before the call could run. |
| `cancelled` | The call was sent, then closed when the agent ended or the run was cancelled. |

Values follow the run views' rules. `arguments` are classified by the parameters the model saw, `output` by the
tool's output schema and `final` by the step's result schema. A value that can't be shown is left out with its
reason: an output with a field marked `x-secret` has `available: false` and the omission `classified_secret`, and a
value that doesn't fit in the page's 8 MiB has the omission `resource_limit`. The
`name` is the model's own text, so it's shown escaped: control and format characters (direction marks and zero-width
characters included), lone surrogates, line separators and characters that draw nothing (variation selectors,
fillers, the Braille blank) are written as `\uXXXX` (`\u{XXXXX}` past U+FFFF), so a name never shows as another
tool's; a backslash is written as `\\`; at most two combining marks stay on one character, as in a Vietnamese vowel,
and every later one is written as `\uXXXX`, so marks never draw over the text around the name; and it's cut at 256
characters, never inside an escape.

See also: [history and replay](history-and-replay.md), [incident operations](incident-operations.md),
[simulating an agent](simulation.md#simulate-ai-agents), and the [worker protocol](worker-protocol.md).
