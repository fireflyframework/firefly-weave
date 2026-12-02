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

# Compile workflows and read the results

The **compiler** checks a workflow, action, or connector definition and turns it
into a fixed execution plan called an **artifact**. It never runs anything: no
application startup, provider lookup, credential, database, network, or worker
discovery. The same compiler runs in the CLI, in Studio's local host, and on the
platform when you publish.

**Who it is for.** Anyone who needs to understand a compile result or a
diagnostic, and integrators who embed the compiler in an editor, a pipeline, or a
runtime. **What you need.** The echo file from
[workflow authoring](../guides/workflow-authoring.md) for the examples, and a
source checkout to run the Python one. Allow 10 minutes. For durable runs, follow
the [standalone tutorial](../guides/standalone.md) or the
[local platform guide](../guides/local-platform.md).

![Compiler checks and the source correction loop](../diagrams/authoring-diagnostic-loop.svg)

Start at the editable source and read down. The partial check establishes shape
and schema validity; full compilation adds an explicit catalog and can produce an
executable. The last card shows how an error code and its path lead you back to a
source edit.
[Open diagram at full size](../diagrams/authoring-diagnostic-loop.svg)

## Choose the right check

| Entry point | Who calls it | Catalog | Produces an artifact | Use it to |
| --- | --- | --- | --- | --- |
| `validate_source` | `weave workflow validate`, the API's `compiler.validate` | None | Never | Check shape and schemas while a definition is incomplete |
| `validate_authoring` | Studio's live check, and **Validate** when Studio cannot compile on a platform | None (references stay pending) | Never | Also check data flow and types before actions are available |
| `compile_source` | `weave workflow compile` and `explain`, the API's `compiler.compile`, publication | Explicit `CatalogSnapshot` | Yes, when there are no errors | Produce the executable you simulate, publish, and activate |
| `import_artifact` | The simulator, replay, and runtime consumers | Locks inside the artifact | Returns the checked artifact | Re-check an artifact before trusting it |

**`validate_authoring` is new in 0.1.0a7.** An alpha6 or earlier Studio uses
`validate_source`.

## Compile the tutorial file

1. **Validate without a catalog.** This is the quickest check and needs no
   dependencies:

    ```sh
    # Check shape and schemas only; no dependencies are resolved.
    weave workflow validate .local/tutorial/echo.workflow.yaml --output json
    ```

    Expected: exit code `0`, `validationOk: true`, `partial: true`, `ok: false`,
    and `artifact: null`. `ok: false` means only that no executable was
    produced.

2. **Compile with an explicit catalog.** Echo calls no action, so the empty
   catalog from the authoring guide is enough:

    ```sh
    # Resolve dependencies, check types, and print the graph the runtime will follow.
    weave workflow explain .local/tutorial/echo.workflow.yaml \
      --catalog .local/tutorial/empty-catalog.json
    ```

    Expected: `Compilation passed:` followed by a 64-character digest, then the
    `@start`, `echo`, and `@end` nodes with their source positions and edges.

3. **Do the same from Python.** Embedders call the same functions. From the
   checkout root, save this as `compile_echo.py` and run
   `uv run python compile_echo.py`:

    ```python
    from pathlib import Path
    from firefly_weave.compiler.api import compile_source, validate_source
    from firefly_weave.compiler.catalog import CatalogSnapshot

    path = Path(".local/tutorial/echo.workflow.yaml")
    source = path.read_text()
    partial = validate_source(source, format="yaml", filename=str(path))
    print(partial.validation_ok, partial.partial, partial.ok)

    result = compile_source(source, format="yaml", filename=str(path),
                            catalog=CatalogSnapshot.empty(), strict=True)
    for diagnostic in result.diagnostics:
        print(diagnostic.code, diagnostic.path, diagnostic.source)
    assert result.ok and result.artifact is not None
    print(result.artifact.digest)
    ```

    Expected: `True True False`, then a 64-character digest. The first line says
    the source checks passed but produced no executable; the digest identifies
    the compiled executable.

An empty catalog works because echo only transforms data. A workflow that calls
an action needs that action's exact contract in the catalog; see the onboarding
example in [workflow authoring](../guides/workflow-authoring.md#read-an-external-action-example-next).

## Read a compile result

`CompileResult` exposes `diagnostics`, `artifact`, `ok`, `validation_ok`,
`partial`, `error_count`, `omitted_count`, `schema_truncated`, and `truncated`.
The CLI's `--output json` and the API return the same envelope with camelCase
names (`validationOk`, `errorCount`, `omittedCount`, `schemaTruncated`).

| Result | What it means | What an editor or script should do |
| --- | --- | --- |
| `validation_ok=True`, `partial=True` | The available checks passed; no artifact exists | Show that the source checks passed; compilation is still required |
| `ok=True`, artifact present | Complete compilation produced an executable without errors | Allow simulation, or submit the source for publication |
| Error diagnostics | At least one check failed | Show each `code`, `path`, and `source`; keep the user's source editable |
| `truncated=True` | More diagnostics existed than the limit allows | Say that more problems exist; never present the list as complete |

**`ok` is not readiness.** It does not establish a live worker, a ready
connection, a compatible release, or permission to deploy.

**Keep both locations.** `path` is a JSON Pointer into the parsed definition,
such as `/spec/output`; `source` is the file line and column. Editors need the
source range; JSON-based tools need the path. Each diagnostic field is described
in [definition contracts](../contracts.md#diagnostics).

**Strict mode turns warnings into errors.** With `strict=True` (CLI `--strict`),
complete-analysis warnings such as `WV-COMP-UNKNOWN_COMPATIBILITY` (schema
compatibility could not be proved) and `WV-COMP-REFERENCE_PRESENCE` (a referenced
value might be missing) become errors. Strict mode does not add work to partial
validation.

`to_bytes()` serializes every retained diagnostic and the truncation metadata,
even when no artifact is produced.

## How Studio checks your workflow as you edit

Studio's local host calls `validate_authoring` shortly after each change, and
when you select **Validate** without a platform connection that lets you compile.
It runs every `validate_source`
check, then data-flow, dominance, operand, and type analysis against an absent
catalog:

- Each reference to an action, connector, task capability, or adapter reports
  `WV-COMP-CATALOG_PENDING` at `info` severity instead of an unknown-resource
  error. Studio shows these as notes, not failures.
- The output of a pending reference stays unconstrained, so reading it raises no
  error or uncertainty warning, and `coalesce` fallbacks after such a read are
  left to complete compilation.
- Definite problems are still errors: `WV-COMP-UNAVAILABLE_REFERENCE` (a step
  reads a step that has not run yet in its scope), `WV-COMP-TYPE_MISMATCH`, and
  `WV-COMP-CONNECTION` for a step that names an undeclared connection slot.
- A loop whose `items` read a pending output leaves `/item` unconstrained in the
  same way.
- Pending notes only use diagnostic capacity that real findings leave free.

**Data suggestions.** For a field Studio is editing, the host answers
`POST /studio/local/scope` with `{source, format, path}`, where `path` is the
JSON Pointer of an expression in the definition. It returns
`firefly_weave.compiler.scope.scope_at(document, path, *, catalog=None)`: `found`
(false when the path is not inside an expression the compiler analyzes, or the
document stops before flow analysis), `evaluated` (false when every path to it
fails), `truncated`, and `entries`. Entries list the workflow input, then the
current loop's item (`/item`, `source: item`) and position (`/index`, `source:
index`), then enclosing loops by ID (`/loops/<id>/item`), then, inside a step's
`confirm`, `cancel` or `compensate`, the step's operation key and outcome and its
transaction (`/participant/operationKey`, `/participant/outcome`,
`/transaction/id`, `/transaction/businessKey`, `source: undo`), then the visible
step outputs in run order (the entries leave out the step's own output inside a
`cancel` and mark it optional inside a `compensate`, because the step's outcome
may be unknown), each followed by its fields up to four levels deep and at
most 200 entries in all. Each entry carries `ref`, `source`, `loop` or `stepId`
and `stepKind`, `path`, `label`, `breadcrumb`, `schema`, `types`, `typeLabel`, and
`optional`. Without a catalog, outputs of actions and decision tables stay
unconstrained, as in offline validation.

The result is always `partial=True`, `artifact=None`, and `ok=False`;
`validation_ok` counts error-severity findings only. When Studio is connected and
your account may compile, **Validate** compiles against the project catalog
instead. `validate_source`, the API's `compiler.validate`, and
`weave workflow validate` keep their partial behavior unchanged.

## Entry point signatures

```text
compile_source(source, *, format, catalog, filename=None, strict=False, ...) -> CompileResult
validate_source(source, *, format, filename=None, ...) -> CompileResult
validate_authoring(source, *, format, filename=None, ...) -> CompileResult
import_artifact(source, *, limits=ArtifactLimits()) -> CompiledArtifact
```

`source` is `str`, `bytes`, or a JSON object, and `format` is `yaml`, `json`, or
`object`. Workflow, action, and connector definitions use the same entry points.
`compile_source` requires an explicit immutable `CatalogSnapshot`; it raises
`TypeError` without one. The optional keywords are the separate resource policies
described in [Limits](#limits). `compile_source` also accepts
`action_validators`: trusted checks keyed by the exact digest of an installed
connector manifest. The platform passes them when it compiles and publishes, so an
action that uses an installed connector, such as `weave-http@2.0.0`, gets that connector's
configuration checks (`WV-COMP-CONFIG_CONTRACT` and related codes). Tenant data can
never select or replace a check. `action_validators` is new in 0.1.0a7; alpha6
and earlier releases do not have it.

Partial validation cannot establish dependency resolution, type and dominance
analysis, or local schema references that need an absent catalog. Neither missing
dependencies nor a successful partial result produces an artifact.

## Executable and source envelope

A `CompiledArtifact` owns canonical, immutable bytes. Its `executable` and
`source_map` accessors return fresh copies.

- **`digest`** is the SHA-256 of the executable's RFC 8785 canonical bytes. It is
  the executable's identity.
- **`source_hash`** identifies the original parsed source bytes, or the canonical
  object input. Comments, filenames, and formatting never change the digest.
- **The source map** maps JSON Pointers to source ranges. Diagnostics and their
  original locations live in the same envelope, outside executable identity.

**IR version.** Executables use `irVersion: weave/ir-v1alpha1`, or
`weave/ir-v1alpha2` when the workflow contains a human task. Workflows using
`contains`, `notContains`, `in`, `notIn`, `startsWith`, or `endsWith`, a
decision table step, or an AI task select `weave/ir-v1alpha3`, including
workflows that also contain human tasks. Feature selection reads expression
syntax, never operator-shaped literal data. Existing workflows retain their
prior IR version and executable digest. Readers that do not support v1alpha3
reject these artifacts; upgrade runtime readers before activating them. The
capabilities response advertises accepted IR versions.

Executables also define a sorted `features` list of the language features their
graph needs. It is omitted when empty, so existing digests do not change. Each
construct adds its feature:

| Construct in the workflow | Feature in `features` |
| --- | --- |
| `concat` or `join` in any expression | `text.concat`, `text.join`, or both |
| A `forEach` step | `flow.forEach` |
| A `callWorkflow` step, or an AI agent tool whose target is a `workflow` | `flow.callWorkflow` |
| A `transaction` step, or an undo field (`confirm`, `cancel`, `compensate`, `irreversible`) on a step inside one | `flow.transaction` |
| `onError: continue` or `onError: errorOutput`; an explicit `stop` adds nothing | `flow.onError` |
| An `agent` step | `ai.agent` |
| An `agent` step with `memory.scope: conversation` | `ai.memory` |

The workflow fields `callable` and `eventTrigger` are not part of the graph:
the compiler needs `flow.callWorkflow` and `flow.eventTrigger` for them, but the
executable doesn't list them. Any listed feature selects `weave/ir-v1alpha4`;
v1alpha4 always has a non-empty list, and the validator recomputes the version
and the list from the graph. The version is the highest level any construct
needs, so a workflow with a human task and `join` is v1alpha4, not v1alpha2. A
platform imports and activates such an artifact only when its capabilities list
every feature in `language_features`; otherwise it answers `ir_unsupported`.
[Language versions and features](../contracts.md#language-versions-and-features)
lists the release that first ran each feature.

`ir.py` defines every node, edge, control, join, guard, dependency, and
executable field as a
strict Pydantic model, and `export_schemas()` publishes `executable` and
`compiled-artifact` with the other contracts.

Every executable carries its kind, source-free metadata, API and IR versions,
guards, a schema table indexed by canonical SHA-256, and sorted exact dependency
locks:

- Each lock has a kind, reference, digest, and one canonical normalized document.
- Action nodes refer to the action's digest. Implementation, retry, timeout,
  routing, connection, and side-effect policy stay in that locked document.
- Every resolved identity is kept, including task capabilities, adapters, and
  bundled schema resources. Adapter locks identify declarations, not installed
  code.
- Schema guards and signal nodes reference interned schemas instead of copying
  them into every step.
- A `callWorkflow` node refers to its called workflow's digest, locked as a
  `Workflow` dependency whose document is that version's definition. The caller
  uses only its `inputSchema`, `outputSchema`, and the named schemas they
  reference: import never rechecks the called workflow's steps, and its actions
  and connections are not dependencies of the caller. The node carries `with`,
  `mode` (`wait` or `detach`), and, when set, `onFailure` and `businessKey`; the
  guards `call_input` (at `…/with`) and `call_output` (at the step) hold the
  called version's schemas, and a called version must allow the caller by name.

Action and connector executables keep their strict manifest spec and
dependencies; they have no workflow graph.

## Workflow graph contract for runtime consumers

`weave workflow explain` prints the graph the runtime follows. Save this
workflow, whose only step is a **Decision** (`switch`) with one case and a
default, as `route.workflow.yaml`:

```yaml
apiVersion: weave/v1alpha1
kind: Workflow
metadata:
  name: route
  version: "1.0.0"
spec:
  inputSchema:
    type: object
    required: [urgent]
    additionalProperties: false
    properties:
      urgent: {type: boolean}
  outputSchema: {type: string}
  steps:
    - id: route
      kind: switch
      cases:
        - when: {ref: /input/urgent}
          steps: []
          output: {literal: fast}
      default:
        steps: []
        output: {literal: normal}
  output: {ref: /steps/route/output}
```

```sh
# Compile the decision workflow and print its nodes, source positions, and edges.
weave workflow explain route.workflow.yaml --catalog .local/tutorial/empty-catalog.json
```

Expected (the digest is shortened here, and the `Runtime guards:` lines that
follow the edges are omitted):

```text
Compilation passed: dfd61f4d…
Resolved dependencies:
Flow and source positions:
  @start (start) route.workflow.yaml:7:3
  @end (end) route.workflow.yaml:24:11
    reads /steps/route/output
  @branch:route:0 (branch-output) route.workflow.yaml:20:19
  @branch:route:1 (branch-output) route.workflow.yaml:23:17
  @join:route (join) route.workflow.yaml:15:7
  route (switch) route.workflow.yaml:15:7
    reads /input/urgent
  @branch:route:0 -> @join:route (join branch=case:0)
  route -> @branch:route:0 (case branch=case:0)
  @branch:route:1 -> @join:route (join branch=default)
  route -> @branch:route:1 (default branch=default)
  @join:route -> @end (next)
  @start -> route (next)
```

`Resolved dependencies:` is empty because the workflow calls no action. Read the
flow as: start, decide, take one branch, join, end. The rules behind it:

- **Entry and exit.** `@start` enters the first step, or `@end` for an empty
  workflow. `@end` evaluates the workflow output. Sequential edges have
  `kind: next` and `branch: null`.
- **IDs.** Your step IDs stay stable. Synthetic IDs start with `@`, which step IDs
  cannot contain: `@join:ID` and `@branch:ID:INDEX`.
- **Decisions.** Cases keep their declared order; the first true case wins,
  otherwise the default runs. `case` and `default` edges name their branch. A
  decision's join uses `mode: selected` and forwards that branch's output.
- **Parallel.** Branches are sorted by name, whatever their order in the source.
  `fork` edges name the branches, `concurrency` carries the declared cap, and the
  join uses `mode: all`, collecting every named branch output into the step's
  output object.
- **Loops.** A `forEach` node carries `items`, `concurrency`, `maxItems`, and
  `collect` (defaults written out), its `target`, and its `join`. Its only edge is
  an `each` edge with branch `body` to `target`: the first body step, or the
  body's `branch-output` node when the body is empty. Body nodes have the scope
  `[<loop id>, body]` after the loop's own scope. The body's `branch-output`
  (`@branch:<loop id>:0`) runs `body.output` and always completes into the join
  `@join:<loop id>`, which uses `mode: each` and continues with a `next` edge.
  The graph stays acyclic: the runtime enters the body once per element. A
  `loop_items` guard on `<step path>/items` (schema `{"type": "array"}`) is added
  only when the compiler cannot prove that `items` is a list.
- **Branch outputs.** Every branch has a `branch-output` node, even an empty one.
  Its output expression runs in the branch's scope; an empty branch enters it
  directly.
- **Scope.** A scope is an ordered list of owner and branch pairs. Values inside a
  branch stay private; a join publishes only the enclosing step's output.
- **Ends that do not complete.** A `fail` node has no success edge. A branch that
  cannot complete has no edge to its join, and a join that cannot complete has no
  successor. Unreachable steps after a failure can remain in the node list, so
  **follow the edges; never execute the node array in order**.
- **Node payloads.** Wait nodes carry the duration; signal nodes carry the name,
  timeout, and schema reference; transform and action nodes carry their
  expressions.
- **Guards.** Each guard keeps its semantic path and purpose. Consumers match a
  node `path`, the input, a branch output, or the workflow output, and validate it
  against `schemaRef` using the locked schema resources as the local bundle.

### Instance keys

A node can run more than once in one run: once per loop iteration, or once per
agent turn or tool call. Each run of a node has an **instance key**: the node ID,
then one `[index]` per enclosing loop (outer loop first), then optional
`#`-separated activation segments, then an optional `~count` for a loop's yield:

```text
instance-key = node-id *("[" index "]") ["#" seg *("." seg)] ["~" count]
index        = "0" / (%x31-39 *DIGIT)     ; loop iteration, from 0
count        = %x31-39 *DIGIT             ; yield count, from 1
seg          = 1*(ALPHA / DIGIT)          ; turn, tool call, or review
```

Examples: `send` (no loop), `send[3]`, `send[3][0]`, `support#2.1`,
`support[3]#2.1.review`, and `notify[1]~2`. Indexes and counts have no leading
zeros and are at most 2^53 − 1. Node IDs never contain `[`, `]`, `#`, or `~`.
A node ID is a step ID or a synthetic ID (`@run`, `@start`, `@end`, `@legacy`,
`@join:<id>`, `@branch:<id>:<n>`): an optional leading `@`, then an ASCII letter
or digit, then ASCII letters, digits, `_`, `.`, `:`, `@` and `-` only. So
`firefly_weave.contracts.instance_keys.node_of(key)` returns the node ID by
cutting at the first separator; `split_instance` parses a whole key and
`format_instance` writes it back, and both reject any other spelling. API views
show `node_id` (the node ID), `instance_key` (the full key, or `""` when it equals
the node ID), and `iteration` (the loop indexes); `instance_view(key)` returns all
three. `INSTANCE_KEY_PATTERN` is the same grammar as an unanchored regular
expression. Python checks a key with `re.fullmatch(INSTANCE_KEY_PATTERN, key)`;
JavaScript (with the `u` flag) and JSON Schema `pattern` use the anchored form
`^(?:...)$`. API models declare key fields as `InstanceKeyText` (or
`InstanceKeyTextOrEmpty` where `""` is allowed).

At run time the run state, history events, step results, tasks, deadlines, and
incidents name each run of a step by its instance key. Outside loops and repeated
activations that key is the step ID, so existing workflows store exactly what they
stored before. A connector's idempotency key is `{run_id}:{instance key}`: retries
of one run of a step share it, and two runs of a step never do. Expressions still
read a step's output as `/steps/<step ID>`. A branch frame is keyed by its owner
step, its block name, and the loop indexes of the steps it holds: `checks/credit`
outside loops, `checks/credit[3]` in iteration 3.

### Loops at run time

A `forEach` step evaluates `items` once. A value that is not a list opens the
incident `WV-RUNTIME-LOOP-ITEMS`, and more elements than `maxItems` open
`WV-RUNTIME-LOOP-LIMIT`; either way the event's work is rolled back and the run
waits behind the incident, which an operator can only end with `terminate`. An
empty list completes the loop at once with the output `[]`.

- **Iterations.** Iteration `i` runs the body for element `i` in the frame
  `<loop id>/body[i]`, with `/item`, `/index`, and `/loops/<id>/…` bound to the
  current elements. The loop starts iterations in element order, never more than
  `concurrency` at a time, and starts the next one as each finishes. Each step of
  iteration `i` runs under the instance key `<step id>[i]`, so tasks, human tasks,
  waits, and incidents of different iterations never share state.
- **Results.** The body's output for element `i` is kept at position `i`; when
  all iterations finish, the loop's output lists them in element order, whatever
  order they finished in, without the `null` results under `collect: nonNull`.
  The collected output is checked against the 1 MiB payload limit as each
  iteration finishes, and `WV-RUNTIME-LOOP-OUTPUT` opens as soon as it would be
  exceeded.
- **Cleanup.** A finished iteration's frame, and every frame, join, and loop its
  body created, are removed from the run state, so state does not grow with the
  number of elements. Blocks of sibling loops with the same position are kept.
- **Failures.** Retries belong to each action, per iteration, and keep the
  iteration's connector idempotency key `{run_id}:<step id>[i]`. A task incident
  in one iteration suspends the whole run; results of other iterations are kept
  and applied after the incident is resolved. A `fail` step in any iteration
  fails the run and cancels the other iterations, as in a parallel branch.
  Canceling the run, or a run or human-task timeout, ends its loops the same way.
- **Work per event.** One event starts at most 4,000 units of loop work: each
  iteration costs one unit plus one per node of its body. A loop also stops
  starting iterations once those started in the event could issue half of the
  1,000 tasks and deadlines one event may hold. A loop that must stop with
  iterations left **yields**: it registers a zero-duration wait under the key
  `<loop instance>~<n>` (`notify~2`) that the deadline scanner wakes in a later
  event, about one scanner poll later. While a yield is pending the loop starts
  no other iterations, and the first iteration a loop starts in an event is
  always allowed, so every loop progresses. The capabilities response reports the
  budget as `operations.runtime.loop_units_per_turn`.
- **History.** Loop commands carry the element position (`index`) on
  `spawn_branch` and `accept_output`; yields appear as `wait_elapsed` events for
  the yield key. Nothing new is stored for loops: iterations use the same run
  state, step results, tasks, human tasks, and deadlines as other steps.

### Transactions in the graph

A `transaction` step lowers like a block: a `transaction` node with `policy`
(the defaults written out), an optional `businessKey`, a `transaction` edge
(branch `body`) into its first step, and a branch output that joins
`@join:<id>` with `mode: transaction`. Each step inside it that changes data
carries `txn: {owner, mode, pivot?, holdSeconds?, phases}`; each phase
(`confirm`, `cancel`, `compensate`) names the exact action or workflow
dependency it uses, its `with`, and for an action the connection slot. Phases
are not nodes and never sit on an edge. `pivot: true` marks the step that can't
be undone, and the transaction's `afterPivot` lists the steps reached only after
it. Undo inputs are guarded with `undo_input` (actions) and `call_input`
(workflows). Importing an artifact checks the ordering, placement, undo and hold
rules again, so an artifact that moves a step out of order is refused; the
size limit and what undo steps may read are checked when the workflow compiles. A transaction needs
`flow.transaction`, and a runtime that does not run it opens
`WV-RUNTIME-ARTIFACT` at the transaction instead of running its steps.

### Error paths in the graph

A step with `onError` carries it on its node; an explicit `stop` is omitted and
lowers to the same graph as no setting. With `errorOutput`, the node also has
`errorTarget` (the first node of its error path) and `errorJoin`: an `error`
edge leads from the step into the path, the path ends in a branch output
`@branch:<id>:<n>`, and both the path and the step's success meet at the join
`@join:<id>` with `mode: error` (`@join:<id>:errorPath` for a transaction,
whose own join is `@join:<id>`). On success the join forwards without changing
anything. A workflow with `onError` needs `flow.onError`.

## Import an artifact

`import_artifact(bytes_or_text_or_object, *, limits=ArtifactLimits(), features=None)`
re-checks an artifact before you trust it:

- Input size, and an IR version and language features the platform runs.
  `features` defaults to the features this platform advertises, all nine in
  this version (see
  [Language versions and features](../contracts.md#language-versions-and-features)).
  Anything else, including an unknown feature name, raises
  `UnsupportedIR` (a `ValueError` whose `missing` names the missing features and
  is empty when the IR version itself is unknown). Activation and catalog reads
  answer it as `WV-IR-UNSUPPORTED`, and compatibility scans as `ir_unsupported`.
  A platform that lists language features leaves runs in progress that need
  one it does not list waiting, never blocked, until a platform that runs it
  picks them up again. Meanwhile, reading such a run, signalling it, or
  reporting a task result for it also answers `WV-IR-UNSUPPORTED`.
- Strict model and schema invariants, and the executable, dependency, and schema
  hashes.
- Unique IDs, referenced nodes, edge kinds, joins, lexical scopes, branch
  completion, and acyclic control flow. A join accepts only its own branch-output
  edges; no other node merges predecessors. Unreachable tails after a failure may
  have zero predecessors.
- Reference closure: task capabilities, connectors, adapters, connection slots,
  connector descriptors, and named schema resources must all resolve to the
  supplied locks. Reference-shaped `const`, `default`, `enum`, or example data is
  left alone.

A malformed import raises `ValueError` (including `ParseFailure` and Pydantic
validation errors). **Import does not authenticate an artifact.** It proves neither
who produced it nor that its source envelope is true, and it does not discover
providers or claim activation readiness. Publication always recompiles the
submitted source against the server's own catalog; a matching hash is not
authorization.

## Limits

Each kind of input has its own policy, passed as a separate keyword:

| Policy | Governs | Defaults |
| --- | --- | --- |
| `Limits` | Source, expressions, and runtime payloads | 1 MiB source and payload, 1,000 steps; see [definition contracts](../contracts.md#values-and-budgets) |
| `SchemaLimits` | Author schemas | See [schema profile limits](schema-profile.md#limits) |
| `DEFAULT_CONTRACT_LIMITS` | Weave's generated outer contracts | Author limits with a larger work budget |
| `ArtifactLimits` | The compiled artifact and its import | 33,554,432 bytes (32 MiB), 2,000,000 JSON value nodes, depth 128 |
| `max_parallel_concurrency` | The largest `concurrency` a parallel or `forEach` step may declare | 1,000 |

Limits are strict positive integers that source cannot raise. Artifact
construction charges each fragment before adding it, then measures the whole
envelope, including source maps and diagnostics, before serializing it. Shared
schemas are interned, and each resolved dependency document appears once.

Import uses the same artifact policy, independently of the 1 MiB source limit, so
a multi-megabyte source map remains importable. If you compile with larger
artifact limits, import with the same ones. Workflows at the default 1,000 steps,
and with 9,991 expressions spread across them, compile and round-trip. Canonical
fixture bytes live in `tests/fixtures/canonical/`. These bounds do not promise
that every source under 1 MiB fits every downstream policy.

## CLI and published catalog contract

The [offline CLI commands](cli.md) call these entry points directly; workflow
command JSON is the canonical `CompileResult` envelope, not a second compiler.
`CatalogLock` in `compiler.catalog` publishes the strict lock shape and keeps
snapshot identity and digest validation; `export_schemas()` includes it as
`catalog-lock`.

**Expressions.** The supported forms are `literal`, `ref`, `object`, `array`, and
`op`. Operators are `eq`, `ne`, `lt`, `lte`, `gt`, `gte`, `and`, `or`, `not`,
`exists`, `coalesce`, `contains`, `notContains`, `in`, `notIn`, `startsWith`,
`endsWith`, `concat`, and `join`. Function calls, code, imports, secret or
environment access, and remote references are not supported.

| Operators | Operands | Evaluation |
| --- | --- | --- |
| `eq`, `ne`, `lt`, `lte`, `gt`, `gte` | Exactly two | Numeric comparisons never convert strings or Booleans |
| `contains`, `notContains` | Exactly two | Text substring search, or structural membership in the left-hand array |
| `in`, `notIn` | Exactly two | Structural membership in the right-hand array; a text container is invalid |
| `startsWith`, `endsWith` | Exactly two strings | Case-sensitive prefix or suffix match |
| `not` | Exactly one | Boolean negation |
| `exists` | Exactly one direct `ref` | True when the referenced value is present |
| `and`, `or` | At least one | Lazy; keeps the difference between missing and `null` |
| `coalesce` | At least one | Returns the first present, non-null operand; `null` when all are exhausted |
| `concat` | At least one string, number, or Boolean | Returns the operands' text joined with nothing between them |
| `join` | Exactly two: a list of strings, numbers, or Booleans, then a string separator | Returns the items' text with the separator between them; an empty list gives `""` |

**Text operators.** `concat` and `join` write strings unchanged, Booleans as
`true` and `false`, and numbers as JavaScript's `String(x)` does (the RFC 8785
number form of canonical JSON): `2.0` is `2`, `0.1` is `0.1`, `-0.0` is `0`, and
`1e21` is `1e+21`. They apply no locale and no Unicode normalization. Any other
value (`null`, an object, or a list inside `concat`) fails with `WV-EXPR-TYPE`,
and a missing reference with `WV-EXPR-MISSING`; use `coalesce` for a default.
The compiler reports an operand that can never be text as
`WV-COMP-TYPE_MISMATCH` at that operand, and an operand that may not be text
(for example a nullable field, or a list whose item type is unknown) as
`WV-COMP-UNKNOWN_COMPATIBILITY` with an `operator_operands` runtime guard. The
produced text counts toward `max_payload_bytes` (`WV-EXPR-RESOURCE_LIMIT`).
Decision table rules cannot use either operator yet (`WV-DECISION-OPERATOR`).
`concat` never evaluates its result: do not build SQL, HTML, or URLs with it;
pass values to a connector as separate parameters instead.

Text matching is case-sensitive and performs no Unicode normalization. Empty
text matches every string; membership in an empty array is false. Array
membership uses JSON structural equality: object key order does not matter,
`1` equals `1.0`, and Booleans never equal numbers. A membership needle or array
element may be `null`; a null container or text operand fails with
`WV-EXPR-TYPE`. Missing references retain `WV-EXPR-MISSING`. Negated operators
negate a successful result, never an operand error.

The compiler rejects provably invalid operand types. Uncertain schema unions
produce `WV-COMP-UNKNOWN_COMPATIBILITY` and an `operator_operands` runtime guard;
strict compilation promotes that diagnostic to an error. All six operators
return a Boolean and accept exactly two operands. Evaluation shares a cumulative
work budget: structural membership comparisons charge `max_document_nodes`,
and compared string characters and object keys charge `max_payload_bytes`.
These additional work charges apply to the new operators; existing operator
limits and evaluation semantics remain unchanged. Exhaustion fails with
`WV-EXPR-RESOURCE_LIMIT`, including repeated searches of the same reference.

Numbers must be finite IEEE-754 values, and integers must stay within
±9,007,199,254,740,991. Validate exact decimal business amounts as strings.
Schema number rules are in the [schema profile](schema-profile.md).

## Drafts, secrets, and incomplete edits

Publication and artifact import enforce the secret rules of the
[schema profile](schema-profile.md#durable-secret-classification); complete
compilation stays offline.

**Drafts may be incomplete.** A saved draft can contain unfinished graph or
metadata edits, schema references that only declare a target, and bindings made
only of references that would fail compilation. It does not need to be
executable.

**Drafts may not hold classified literals.** A binding that mixes in a concrete
literal still needs classification:

- A literal or configuration binding whose target cannot be resolved yet is
  rejected with `WV-DRAFT-CLASSIFICATION`. Keep editing it locally until the
  authorized catalog contract is available.
- Known secret-marked literals and bindings are rejected by the same classifier
  that execution uses.
- Visible literal alternatives and operands are classified wherever they appear,
  including `coalesce` fallbacks nested in objects or arrays. The check evaluates
  no references and executes no operators.

A reference-only draft stays editable, while an embedded classified literal can
never be saved, published, or imported in an artifact. Arbitrary unannotated text
is not classified. Safe ordinary artifacts keep their canonical digests.

## Next steps

- [Simulate a run](simulation.md): execute the artifact with mocks and a virtual
  clock.
- [Author a workflow](../guides/workflow-authoring.md): make a type error on
  purpose and repair it.
- [CLI reference](cli.md): every offline workflow command and its exit codes.
- [Embed the compiler or services](embedding.md): use these functions in your own
  application.

## Troubleshooting

| What you see | Why | What to do |
| --- | --- | --- |
| `ok: false` after `weave workflow validate` with `validationOk: true` | Partial validation never produces an artifact | Compile with `--catalog` |
| `WV-COMP-TYPE_MISMATCH` at `/spec/output` | An expression's type cannot satisfy the target schema | Change the expression or the schema; the authoring guide shows an example |
| `WV-COMP-UNAVAILABLE_REFERENCE` | An expression reads a step that has not run yet in its scope, or a value private to another branch | Read the step only after it runs, or read the decision or parallel step's output |
| `WV-COMP-MISSING_REFERENCE` | An expression reads a field that its schema proves is never there, such as a property that a closed `inputSchema` doesn't declare | Read a field the schema declares, or add the field to the schema |
| `WV-COMP-INCOMPLETE_BRANCH_OUTPUT` | An expression reads a field of a decision or parallel step's output that the `output` of at least one path doesn't produce | Produce the field on every path, or read it with `coalesce` |
| `WV-COMP-DUPLICATE_ID` at `…/id` | Two steps share an ID; `related` points at the first one. Step IDs are unique in the whole workflow; steps in branches and loop bodies count too | Rename one of the steps |
| `WV-COMP-DUPLICATE_SIGNAL` at `…/name` | Two **Wait for signal** steps wait for the same signal `name`; `related` points at the first one | Give each wait its own signal name |
| `WV-COMP-STEP_LIMIT`, `WV-COMP-DEPTH_LIMIT` | The definition has more than 1,000 steps (`max_steps`), or nests steps more than 32 deep (`max_depth`). The parser reports deep source nesting first, as `WV-PARSE-DEPTH_LIMIT` | Move part of the steps into a workflow you call, or flatten the nesting |
| `WV-COMP-ARTIFACT_LIMIT` | The compiled artifact would exceed the artifact limits: 32 MiB, 2,000,000 JSON values, or depth 128 | Move part of the workflow into a workflow you call, or compile and import with larger `ArtifactLimits` |
| `WV-COMP-DIAGNOSTICS_TRUNCATED` | The compiler found more problems than `max_diagnostics` (100) returns; the message says how many it left out. It is an error when any reported diagnostic is an error, otherwise a warning | Fix the reported problems and compile again |
| `WV-COMP-IMMUTABLE_VERSION` at `/metadata/version` | The catalog already holds this name and version with a different definition; a published version never changes | Give the changed definition a new `metadata.version` |
| Incident `WV-RUNTIME-LOOP-ITEMS` on a loop | `items` was not a list when the loop started | Terminate the run, then fix the step that produces the list or point `items` at a list |
| Incident `WV-RUNTIME-LOOP-LIMIT` on a loop | `items` had more elements than the loop's `maxItems` | Terminate the run; raise `maxItems` (at most 10,000) or split the list before the loop |
| Incident `WV-RUNTIME-LOOP-OUTPUT` on a loop | The collected results would exceed the 1 MiB payload limit | Terminate the run; return only what later steps need from the body, or use `collect: nonNull` to drop empty results |
| `WV-COMP-UNKNOWN_ACTION`, `WV-COMP-UNKNOWN_CONNECTOR`, `WV-COMP-UNKNOWN_TASK` or `WV-COMP-UNKNOWN_ADAPTER` | The catalog does not contain that exact reference | Add the exact version to the catalog, or fix the reference |
| `WV-COMP-UNKNOWN_RESOURCE` at `…/uses` | A decision table step names a decision table version that the catalog does not contain | Publish that decision table version first, or fix the reference |
| `WV-COMP-UNKNOWN_CONNECTOR_ACTION` at `…/implementation/action` | An action's connector implementation names an action that the connector's manifest doesn't list | Use an action name from the connector's `actions` |
| `WV-COMP-ROUTING_CONTRACT` at `…/routing` | An action with a connector implementation sets `routing`; a queue routes only worker tasks | Remove `routing`, or use a worker implementation |
| `WV-COMP-TIMEOUT_CONTRACT` at `…/timeoutSeconds` | An action's `timeoutSeconds` is longer than its task's or connector action's, or a connector action's is longer than its manifest's `limits.maxTimeoutSeconds` | Lower `timeoutSeconds` to the limit |
| `WV-COMP-DECISION_EMPTY_OUTPUT` at `…/outputSchema` | A decision table with `hitPolicy: collect` has an output schema that refuses `[]`, which it returns when no row matches | Let the schema accept an empty list, for example by removing `minItems` |
| `WV-COMP-LLM_PROFILE` at `…/profile` | An AI task names a profile that the workflow's `llmProfiles` doesn't define | Add the profile to `spec.llmProfiles`, or fix the name |
| `WV-COMP-LLM_ACTION` at `…/uses` | An AI task's action doesn't fit its profile: it must run the worker task `weave-agentic.generate@1.0.0`, be `non_idempotent` with one attempt, require its connection, and allow from the profile's `timeoutSeconds` up to 600 seconds | Use `weave-agentic-generate@1.0.0`, or an action that follows the same rules; see [Run AI steps](../guides/ai-workers.md#author-your-first-ai-task) |
| `WV-COMP-UNSUPPORTED_FEATURE` | The workflow uses a construct whose language feature this compiler does not compile; the message names the feature | Upgrade the CLI or SDK that compiles it, or use the steps and operators this version compiles |
| `WV-COMP-UNKNOWN_WORKFLOW` at `…/uses` | The catalog does not contain the exact workflow version a call names | Publish that version first, or fix the reference |
| `WV-COMP-CALL_NOT_CALLABLE` at `…/uses` | The called version has no `spec.callable`, or its `allowedCallers` does not name this workflow | Publish a new version of the called workflow whose `callable` allows this workflow |
| `WV-COMP-CALL_RECURSION` at `…/uses` | Following the calls of the called version leads back to this exact version | Call a workflow that does not lead back to this one |
| `WV-COMP-CALL_DEPTH` at `…/uses` | The chain of calls this call starts is deeper than 8 (`max_call_depth`), or never ends | Call a workflow that starts fewer calls of its own |
| `WV-COMP-CALL_MODE` at `…/onFailure` | `onFailure` is set on a call with `mode: detach` | Remove `onFailure`, or set `mode: wait` |
| `WV-COMP-CALL_MODE` at `…/onError` | "onError applies only when the call waits for its result." | Remove `onError`, or set `mode: wait` |
| `WV-COMP-ERROR_PATH` at `…/errorPath` | "errorPath goes with onError: errorOutput." | Set `onError: errorOutput`, or remove `errorPath` |
| `WV-COMP-ERROR_PATH_OUTPUT` at a reference inside an error path | "STEP has no output on its error path; read /steps/STEP/error instead." | Read `/steps/<id>/error` inside the path |
| `WV-COMP-ERROR_REFERENCE` at a reference to `/steps/<id>/error` | "STEP records an error only when its On error setting is Continue or Continue with error output." | Set `onError` on that step, or read its output |
| `WV-COMP-ON_ERROR_AMBIGUOUS` (info) at `…/onError` | The action changes data and is never retried; if its outcome is unknown, the run still stops with an incident until someone checks it | Nothing to fix; see [Handle step errors](../guides/handle-step-errors.md#when-the-outcome-is-unknown) |
| `WV-COMP-REFERENCE_PRESENCE` reading `/steps/<call>/output/output` | A call with `onFailure: continue` has a child output only when the child succeeded | Read it with `coalesce`, or branch on `/steps/<call>/output/status` first |
| `WV-COMP-TXN_UNDECLARED` at a step | A step inside a transaction changes data and does not say how it is undone | Add `confirm` and `cancel`, `compensate`, or `irreversible: true` (the suggested edit); a `read_only` action needs none |
| `WV-COMP-TXN_ORDER` at `…/compensate` or `…/confirm` | A step that can be undone runs after one that can't, on some path | Apply the suggested edit, which moves the step that can't be undone to the end of the transaction |
| `WV-COMP-TXN_PIVOT_PLACEMENT` | The step that decides the transaction (the first that can't be undone) sits in a loop, or in a parallel branch beside branches that change data; after it, such steps may repeat or run side by side | Move it out of the loop or the parallel step |
| `WV-COMP-TXN_AFTER_PIVOT_UNSAFE` | An action after the step that can't be undone is `non_idempotent` | Move it after the transaction, or use an action that is safe to retry |
| `WV-COMP-TXN_AFTER_PIVOT_PURE` (info), `WV-COMP-TXN_AFTER_PIVOT_WAIT` (warning) | A step after the point of no return can fail or is a **Stop with error** step, or waits for a signal or a person (a timer always resumes, so it gets no note), with nothing left to undo | Nothing to fix; consider moving the step after the transaction |
| `WV-COMP-TXN_UNDO_SIDE_EFFECT` at `…/uses` | A confirm, cancel or compensate action is not `idempotent` or `idempotency_key` | Use an action that is safe to retry |
| `WV-COMP-TXN_CALL_TIMEOUT` at `…/uses` | A workflow called inside a transaction has no `spec.timeoutSeconds` | Publish a version of that workflow with `timeoutSeconds` |
| `WV-COMP-TXN_HOLD_PIVOT` at `…/holdSeconds` | A reservation is held for less than the step that can't be undone may take, plus 30 seconds | Apply the suggested `holdSeconds` |
| `WV-COMP-TXN_HOLD_WAIT` (warning) | A wait, signal or human task before the point of no return can outlast the shortest reservation | Shorten the wait, or hold the reservations longer |
| `WV-COMP-TXN_CANCEL_OUTPUT` at `…/ref` | A `cancel` reads its own step's output, which is missing when the reservation never went through | Identify the reservation by the step's inputs or `/participant/operationKey` |
| `WV-COMP-TXN_RESERVE_PAIR`, `WV-COMP-TXN_UNDO_FORMS` | `confirm` without `cancel` (or the reverse), `holdSeconds` without them, or two ways of undoing one step | Keep exactly one choice |
| `WV-COMP-TXN_OUTSIDE` | A step outside a transaction has `confirm`, `cancel`, `compensate`, `irreversible`, or `holdSeconds` | Move the step into a transaction, or remove the undo fields |
| `WV-COMP-TXN_NESTED` at `…/kind` | A transaction contains another transaction | Call a workflow that has its own transaction instead |
| `WV-COMP-TXN_DETACH` at `…/mode` | A call inside a transaction has `mode: detach`; a call that runs on its own can't be undone | Set `mode: wait`, or move the call after the transaction |
| `WV-COMP-TXN_SCOPE` at `…/ref` | An expression outside a step's `confirm`, `cancel`, and `compensate` reads `/participant` or `/transaction` | Read them only in an undo's `with` |
| `WV-COMP-TXN_AGENT` | An AI agent step sits inside a transaction; its tool calls aren't known before it runs, so they can't be undone | Move the agent before or after the transaction |
| `WV-COMP-TXN_SIZE` | Loops inside the transaction could make it include more than 1,000 steps that change data | Apply the suggested `maxItems` |
| `WV-COMP-TXN_NOTHING_TO_UNDO` (warning) | No step in the transaction can be undone | Nothing to fix if that is intended |
| `WV-COMP-ACTION_DEFINITE_TRANSIENT` at `…/definiteFailures/N` | An action lists a temporary failure code as definite | Remove the code; temporary failures never prove that nothing was applied |
| `WV-COMP-LOOP_ITEMS` at `…/items` | A loop's `items` can never be a list | Point `items` at a list, such as an array field of the input or of a step's output |
| `WV-COMP-UNKNOWN_COMPATIBILITY` at `…/items` | The compiler cannot prove that `items` is a list; the run checks it | Declare the field as an array where it comes from |
| `WV-COMP-LOOP_SCOPE` at `…/ref` | `/item`, `/index`, or `/loops/<id>` is read outside a loop body, in the loop's own `items`, or names a loop that does not enclose the expression | Read loop data only inside the loop's body; use `/loops/<id>/item` for an enclosing loop |
| `WV-COMP-LOOP_SIGNAL` | A loop body contains a **Wait for signal** step | Move the wait before or after the loop |
| `WV-COMP-LOOP_BODY_INCOMPLETE` at `…/body` | Every path through the body ends in **Stop with error** | Let the body finish with a result for each element |
| `WV-COMP-LOOP_DEPTH` | A loop is nested more than three deep | Flatten the inner loops |
| `WV-COMP-LOOP_MAX_ITEMS` at `…/maxItems` | `maxItems` is above the platform's 10,000 | Lower `maxItems` |
| `WV-COMP-LOOP_BUDGET` | All loops together, each multiplied by the `maxItems` of the loops around it, could need more than 100,000 iterations in one run | Apply the suggested edit, which lowers the inner loop's `maxItems`, or lower another loop's |
| `WV-COMP-CONCURRENCY_LIMIT` at `…/concurrency` | A loop or parallel step runs more at a time than the platform allows (1,000) | Lower `concurrency` |
| `WV-COMP-BRANCH_NAME` at `…/branches` | A parallel step has a branch whose name is longer than 64 characters | Shorten the branch name |
| `WV-COMP-LOOP_FANOUT` (warning) | Nested loops together could start more than 1,000 tasks at once | Nothing to fix; the run spreads the work over several turns. Lower `concurrency` if the tasks must start together |
| `WV-DECISION-OPERATOR` | A decision table rule uses `concat` or `join` | Build the text in a Transform step and pass it to the table as input |
| `UnsupportedIR` on import, `WV-IR-UNSUPPORTED` on activation, a catalog read, or a run read | The artifact needs an IR version or language feature this platform does not list; `missing` names the missing features and is empty when the IR version itself is unknown. A run that needs it waits for an upgrade, and signals and task results for it answer the same way | Upgrade the platform, or use an artifact without that feature |
| `WV-COMP-CATALOG_PENDING` notes in Studio | Studio works without the catalog and checks references later | Nothing; connect and **Validate** against the project catalog |
| `WV-COMP-CONNECTION` | A step names a connection slot the workflow does not declare, omits a slot its action requires, or uses a slot declared for a different connector | Declare the slot in `spec.connections` with the action's exact connector, or fix the step's `connection` |
| `WV-COMP-CONFIG_CONTRACT` | An action's `config` does not fit its connector | Fix the configuration; [HTTP profiles](../connectors/http-profiles.md) lists the built-in HTTP rules |
| `WV-DRAFT-CLASSIFICATION` when saving a draft | A literal binding cannot be classified yet, or the schemas and bindings exceed the [limits of one compile](schema-profile.md#limits) | Remove the literal or wait until its target contract is available; split a definition that exceeds the limits |
| `WV-CLI-EXPORT` on `compile --directory` | Export refuses to overwrite files | Choose a new directory, or add `--force` deliberately |
