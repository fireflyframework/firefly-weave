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
// Plain-language explanations of compiler diagnostics. Rows show `text`
// (and `hint`); the stable code and the compiler's own message stay
// available as secondary detail for support.
import { blocksOf } from "../editor/step-blocks";
import { readable } from "../errors";
import { formatPointer } from "../forms/core/json";
import type { Step } from "../model";

export type Severity = "error" | "warning" | "info";

export interface DiagnosticView {
  severity: Severity;
  /** What is wrong, in the author's terms. */
  text: string;
  /** What to do next: the compiler's hint when it gives one. */
  hint?: string;
  /** Stable support code, e.g. `WV-COMP-TYPE_MISMATCH`; "" when absent. */
  code: string;
  /** The compiler's original message, for a "Details" disclosure. */
  technical: string;
}

interface Copy {
  text: string;
  hint?: string;
}

const compiler: Record<string, Copy> = {
  LLM_PROFILE: {
    text: "This AI profile is missing or invalid.",
    hint: "Choose a workflow AI profile, or configure its model and result fields.",
  },
  LLM_ACTION: {
    text: "This action does not provide the required AI worker contract.",
    hint: "Choose the published weave-agentic-generate action and its required connection.",
  },
  DECISION_EMPTY_OUTPUT: {
    text: "A Collect table must allow an empty list as its result.",
    hint: "Remove a minimum item count or another constraint that rejects no matches.",
  },
  UNAVAILABLE_REFERENCE: {
    text: "This uses data from a step that hasn't finished at this point in the workflow.",
    hint: "Use the workflow input or a step that runs earlier on the same path.",
  },
  MISSING_REFERENCE: {
    text: "This refers to a field that the data doesn't have.",
    hint: "Check the field name, or pick the field from the suggestions.",
  },
  REFERENCE_PRESENCE: {
    text: "This field might be missing when the workflow runs, and the run would stop here.",
    hint: "Make the field required where it comes from, or provide a fallback value.",
  },
  INCOMPLETE_BRANCH_OUTPUT: {
    text: "Not every path of the decision produces this field, so it may be missing here.",
    hint: "Set the field in the output of every case and the default.",
  },
  TYPE_MISMATCH: {
    text: "This value's type doesn't match what the field expects.",
    hint: "Choose data of the expected type, or convert it in a Transform step first.",
  },
  UNKNOWN_COMPATIBILITY: {
    text: "Studio can't confirm that this value fits the field. It's checked again when the workflow runs.",
  },
  UNKNOWN_ACTION: {
    text: "This action isn't published in the project.",
    hint: "Check its name and version, or publish the action first.",
  },
  UNKNOWN_CONNECTOR: {
    text: "This connector isn't available in the project yet.",
    hint: "Ask an operator to publish the connector for this project.",
  },
  UNKNOWN_TASK: {
    text: "No worker task with this type and version is registered in the project.",
  },
  UNKNOWN_ADAPTER: {
    text: "The connector's adapter isn't installed on this platform.",
    hint: "Ask an operator to install the connector package.",
  },
  UNKNOWN_CONNECTOR_ACTION: {
    text: "The connector doesn't offer this operation.",
  },
  UNKNOWN_RESOURCE: {
    text: "Something this definition depends on isn't in the project catalog.",
  },
  UNKNOWN_WORKFLOW: {
    text: "This workflow version isn't published in the project.",
    hint: "Check its name and version, or publish that workflow first.",
  },
  CALL_NOT_CALLABLE: {
    text: "That workflow version doesn't accept calls from this workflow.",
    hint: "Publish a new version of it with the Called by a workflow trigger that allows this workflow.",
  },
  CALL_RECURSION: {
    text: "This call would end up calling this workflow again.",
    hint: "Call a workflow that doesn't lead back to this one.",
  },
  CALL_DEPTH: {
    text: "Workflows would call each other more levels deep than the platform allows.",
    hint: "Call a workflow that starts fewer workflows of its own.",
  },
  CALL_MODE: {
    text: "This step can continue after the called run fails only when it waits for the called workflow's result.",
    hint: "Set When it runs to Wait for its result, or clear If it fails.",
  },
  TXN_ORDER: {
    text: "This step can be undone, but it runs after a step that can't. Steps that can't be undone must come last in a transaction.",
    hint: "Move the step that can't be undone to the end of the transaction.",
  },
  TXN_PIVOT_PLACEMENT: {
    text: "The step that decides the transaction, the first that can't be undone, can't be inside a loop or next to parallel steps that change data.",
    hint: "Move it out of the loop or the parallel step.",
  },
  TXN_AFTER_PIVOT_UNSAFE: {
    text: "Nothing can be undone after the step that can't be undone, so this step must be safe to retry.",
    hint: "Move it after the transaction, or use an action that is safe to retry.",
  },
  TXN_AFTER_PIVOT_PURE: {
    text: "After the step that can't be undone, nothing can be undone, so if this step fails, or is a Fail step, the transaction is left in doubt.",
    hint: "Consider moving it after the transaction.",
  },
  TXN_AFTER_PIVOT_WAIT: {
    text: "This step waits after the step that can't be undone; if nobody answers in time, the transaction is left in doubt.",
    hint: "Consider moving it after the transaction.",
  },
  TXN_UNDO_SIDE_EFFECT: {
    text: "Weave retries undo steps until they succeed, so this action must be safe to retry.",
    hint: "Choose an action that is safe to retry.",
  },
  TXN_RESERVE_PAIR: {
    text: "A step that reserves needs both Confirm with and Release with.",
    hint: "Set both, or choose another way to undo the step.",
  },
  TXN_UNDO_FORMS: {
    text: "A step can be undone in only one way.",
    hint: "Keep one choice under How it's undone.",
  },
  TXN_CANCEL_OUTPUT: {
    text: "Release must work even if the hold didn't go through, so it can't use the step's result.",
    hint: "Use the step's operation key or your own reference.",
  },
  TXN_OUTSIDE: {
    text: "How a step is undone applies only to steps inside a transaction.",
    hint: "Move the step into a transaction, or clear How it's undone.",
  },
  TXN_NESTED: {
    text: "A transaction can't contain another transaction.",
    hint: "Call a workflow that has its own transaction instead.",
  },
  TXN_DETACH: {
    text: "A workflow called inside a transaction must be waited for.",
    hint: "Set When it runs to Wait for its result.",
  },
  TXN_AGENT: {
    text: "An AI agent can't run inside a transaction.",
    hint: "Move the agent before or after the transaction.",
  },
  AGENT_PROFILE: {
    text: "This AI agent can't use these model settings: they have a reasoning pattern or allow too many model calls.",
    hint: "Choose the model again on this agent, so it gets settings of its own.",
  },
  AGENT_TOOL_NAME: {
    text: "This tool's name can't be used.",
    hint: "Use up to 64 letters, numbers, _ and -, starting with a letter. Give each tool a different name, other than final_result.",
  },
  AGENT_TOOL_TARGET: {
    text: "This tool must run one action or workflow, or ask a person.",
    hint: "Remove it and add the tool again from Add a tool.",
  },
  AGENT_TOOL_SCHEMA: {
    text: "This tool's fields use more than 16 KiB, the most a tool can have.",
    hint: "Set some of its fields to Fixed, or choose an action or workflow with fewer fields.",
  },
  AGENT_TOOL_FIXED: {
    text: "This fixed value doesn't fit the tool: its field is gone, or the value has another type.",
    // Each fixed field chooses The model decides or Fixed in the tool's details.
    hint: "Choose another value, or set the field to The model decides.",
  },
  AGENT_UNREVIEWED_EFFECT: {
    text: "This tool changes data but is set to run without a review.",
    hint: "Turn on Ask a person to review each call in the tool's details.",
  },
  AGENT_REVIEW: {
    text: "Choose who reviews this tool's calls.",
    hint: "Set Who reviews in the tool's details, or add Reviewers from Add option for all the agent's tools.",
  },
  AI_SECRET_INPUT: {
    text: "This value is marked secret, so it can't reach the model. Choose another field.",
  },
  AGENT_MEMORY: {
    text: "This agent's memory has a setting its option doesn't use.",
    hint: "Open Memory and choose the option again.",
  },
  AGENT_LIMITS: {
    text: "This agent runs out of tokens before it can use all its turns.",
    hint: "Raise Tokens in all, or lower Turns or Answer tokens per turn.",
  },
  AGENT_STATE: {
    text: "This loop runs too many AI agents at once: their turns could fill the space a run keeps for its data.",
    hint: "Lower At a time on the loop.",
  },
  AGENT_ACTION: {
    text: "Only an AI agent step can run the platform's model turn, and an action step or undo action can't run an AI model.",
    hint: "Use an AI step or an AI agent step, or choose another action.",
  },
  TXN_UNDECLARED: {
    text: "This step changes data. Choose how it's undone.",
    hint: "Pick Reserve, then confirm, An action that reverses it, or Can't be undone.",
  },
  TXN_HOLD_WAIT: {
    text: "This step can wait longer than reservations are held.",
    hint: "Shorten the wait, or hold the reservations longer.",
  },
  TXN_SIZE: {
    text: "Loops inside this transaction could make it include too many steps that change data.",
    hint: "Lower Up to on a loop inside the transaction.",
  },
  TXN_NOTHING_TO_UNDO: {
    text: "Nothing in this transaction can be undone.",
  },
  TXN_CALL_TIMEOUT: {
    text: "Called workflows inside a transaction need a time limit.",
    hint: "Publish a version of the called workflow with a time limit.",
  },
  TXN_HOLD_PIVOT: {
    text: "Reservations aren't held long enough for the step that can't be undone to finish.",
    hint: "Set Hold for to at least the suggested time.",
  },
  TXN_SCOPE: {
    text: "A step's operation key and the transaction's details are available only while confirming, releasing or reversing that step.",
  },
  ACTION_DEFINITE_TRANSIENT: {
    text: "A temporary failure can't mean that nothing was applied.",
    hint: "Remove temporary failure codes from the definite failures.",
  },
  ERROR_PATH: {
    text: "A step has an error path only when its On error setting is Continue with error output.",
    hint: "Set On error to Continue with error output, or remove the error path.",
  },
  ERROR_PATH_OUTPUT: {
    text: "Inside its own error path, this step has no output.",
    hint: "Read the step's error instead.",
  },
  ERROR_REFERENCE: {
    text: "That step records an error only when its On error setting is Continue or Continue with error output.",
    hint: "Set its On error setting, or read its output instead.",
  },
  ON_ERROR_AMBIGUOUS: {
    text: "This step changes data and is never retried, so if its outcome is unknown, the run still stops with an incident until someone checks it.",
  },
  CATALOG_PENDING: {
    text: "This is checked against the project catalog when you validate while connected to a platform.",
  },
  RESERVED_SCHEMA: {
    text: "The platform provides a schema with this name, so the catalog can't bring its own.",
    hint: "Rename the catalog's schema, or use the platform's.",
  },
  CONNECTION: {
    text: "This step's connection doesn't match what the action needs.",
    hint: "Choose a connection slot that uses the action's connector.",
  },
  DUPLICATE_ID: {
    text: "Another step already uses this ID.",
    hint: "Give each step a unique ID.",
  },
  DUPLICATE_SIGNAL: {
    text: "Another step already waits for a signal with this name.",
    hint: "Give each signal step a unique signal name.",
  },
  IMMUTABLE_VERSION: {
    text: "This version is already published with different content.",
    hint: "Change the version number before publishing.",
  },
  STEP_LIMIT: { text: "The workflow has more steps than the platform allows." },
  DEPTH_LIMIT: {
    text: "Branches are nested deeper than the platform allows.",
  },
  CONCURRENCY_LIMIT: {
    text: "More steps would run at the same time than the platform allows.",
  },
  BRANCH_NAME: {
    text: "A branch name of this parallel step is longer than 64 characters.",
    hint: "Shorten the branch name.",
  },
  LOOP_ITEMS: {
    text: "A loop needs a list to go through.",
    hint: "Choose a list, such as the rows an earlier step returns.",
  },
  LOOP_SCOPE: {
    text: "This uses a loop's current item outside that loop.",
    hint: "Use the current item only in the loop's own steps, or choose a loop that contains this step.",
  },
  LOOP_SIGNAL: {
    text: "A loop can't wait for a signal.",
    hint: "Move the wait before or after the loop.",
  },
  LOOP_BODY_INCOMPLETE: {
    text: "The steps inside this loop never finish, so the run would stop at the first item.",
    hint: "Finish the loop's steps with a result for each item.",
  },
  LOOP_DEPTH: {
    text: "Loops are nested deeper than the platform allows.",
    hint: "Put fewer loops inside one another.",
  },
  LOOP_MAX_ITEMS: {
    text: "This loop accepts more items than the platform allows.",
    hint: "Lower the number of items in Up to.",
  },
  LOOP_BUDGET: {
    text: "These loops together could go through more items than one run allows.",
    hint: "Lower Up to on an inner loop.",
  },
  LOOP_FANOUT: {
    text: "These nested loops could start more than 1,000 tasks at once, so the work is spread over time.",
    hint: "Lower At a time on one of the loops if the tasks must start together.",
  },
  RESOURCE_LIMIT: {
    text: "This part of the definition is too large or complex to check.",
    hint: "Split it into smaller steps or simplify the schema.",
  },
  ARTIFACT_LIMIT: {
    text: "The compiled workflow is larger than the platform allows.",
  },
  DIAGNOSTICS_TRUNCATED: {
    text: "There are more problems than can be listed.",
    hint: "Fix the problems shown, then validate again.",
  },
  CONFIG_CONTRACT: {
    text: "The action's connector settings don't match what the connector accepts.",
  },
  SIDE_EFFECT_CONTRACT: {
    text: "The action's side effect doesn't match its connector operation.",
  },
  TIMEOUT_CONTRACT: {
    text: "The timeout is longer than the connector allows.",
  },
  INPUT_CONTRACT: {
    text: "The action's input fields don't match its connector operation.",
  },
  OUTPUT_CONTRACT: {
    text: "The action's result fields don't match its connector operation.",
  },
  ROUTING_CONTRACT: {
    text: "The worker routing doesn't match the action's task.",
  },
  UNUSED: {
    text: "Nothing reads this step's output.",
    hint: "Use it in a later step or the workflow result, or delete the step.",
  },
  UNSUPPORTED_FEATURE: {
    text: "This version of Weave doesn't support this step or formula yet.",
    hint: "Keep the workflow for a later version, or use the steps and formulas this version offers.",
  },
};

const expression: Record<string, Copy> = {
  INVALID: { text: "This expression isn't valid." },
  TYPE: {
    text: "An operation in this expression gets a value of the wrong type.",
  },
  ARITY: { text: "An operation has the wrong number of arguments." },
  MISSING: { text: "This expression refers to data that doesn't exist." },
  INVALID_JSON: { text: "This value isn't valid JSON data." },
  RESOURCE_LIMIT: { text: "This expression is too large." },
};

const schema: Record<string, Copy> = {
  INVALID_INSTANCE: {
    text: "This value doesn't have the expected format.",
  },
  INVALID_SCHEMA: { text: "This schema isn't valid." },
  INVALID_FORMAT: { text: "This value doesn't match its declared format." },
  UNSUPPORTED_KEYWORD: {
    text: "This schema uses a keyword that Weave doesn't support.",
  },
  UNSUPPORTED_FORMAT: {
    text: "This schema uses a format that Weave doesn't support.",
  },
  UNSUPPORTED_PATTERN: {
    text: "This pattern uses regular-expression features that Weave doesn't support.",
  },
  UNSUPPORTED_DIALECT: {
    text: "This schema uses a JSON Schema version that Weave doesn't support.",
  },
  INVALID_REF: {
    text: "This schema points to a definition that doesn't exist.",
  },
  RECURSIVE_REF: { text: "Schemas can't refer to themselves." },
  SECRET_VALUE: {
    text: "Secret values can't be stored in a workflow.",
    hint: "Leave secrets to the connection's credentials.",
  },
  CLASSIFICATION: {
    text: "This field's data classification isn't allowed here.",
  },
  RESOURCE_LIMIT: { text: "This schema is too large or complex to check." },
  DIAGNOSTICS_TRUNCATED: {
    text: "There are more schema problems than can be listed.",
  },
};

const parse: Record<string, Copy> = {
  ALIAS: { text: "YAML aliases aren't allowed in definitions." },
  MERGE_KEY: { text: "YAML merge keys aren't allowed in definitions." },
  TAG: { text: "Custom YAML tags aren't allowed in definitions." },
  EXTRA_DOCUMENT: {
    text: "The source contains more than one document.",
  },
  ROOT: { text: "The source must be a single object." },
  NON_STRING_KEY: { text: "Every key must be text." },
  SOURCE_LIMIT: { text: "The source is too large." },
  DEPTH_LIMIT: { text: "The source is nested too deeply." },
  NODE_LIMIT: { text: "The source has too many values." },
  BOM: { text: "Remove the byte-order mark at the start of the source." },
  ENCODING: { text: "The source must be UTF-8 text." },
};

const families: Record<string, { copy: Record<string, Copy>; fallback: Copy }> =
  {
    COMP: {
      copy: compiler,
      fallback: { text: "Something in this definition needs attention." },
    },
    EXPR: {
      copy: expression,
      fallback: { text: "This expression can't be evaluated." },
    },
    DECISION: {
      copy: {
        REFERENCE: {
          text: "A decision rule can only read the table input.",
          hint: "Pass workflow data into the table, then choose it from Input data.",
        },
        MULTIPLE_MATCHES: {
          text: "More than one rule matched a Unique table.",
          hint: "Make the rules mutually exclusive, or choose First or Collect.",
        },
        NO_MATCH: {
          text: "No decision rule matched and there is no default result.",
          hint: "Add a default result or a rule for this input.",
        },
        OPERATOR: {
          text: "Decision rules can't combine or join text yet.",
          hint: "Build the text in a Transform step before the table and pass it in as input.",
        },
        PREDICATE: { text: "A rule condition must produce true or false." },
        INPUT: {
          text: "The data passed to this table does not match its input fields.",
        },
        OUTPUT: {
          text: "The decision result does not match its declared output fields.",
        },
        CONTRACT: { text: "The decision table is incomplete or invalid." },
        RESOURCE_LIMIT: {
          text: "The decision table exceeds an evaluation limit.",
        },
      },
      fallback: { text: "This decision table could not be evaluated." },
    },
    SCHEMA: {
      copy: schema,
      fallback: {
        text: "This value or schema doesn't fit the expected schema.",
      },
    },
    PARSE: {
      copy: parse,
      fallback: {
        text: "The source can't be read. Check the YAML or JSON syntax.",
      },
    },
  };

/** Every code with specific (not fallback) copy. */
export const plainCopyCodes: ReadonlySet<string> = new Set(
  Object.entries(families).flatMap(([family, { copy }]) =>
    Object.keys(copy).map((code) => `WV-${family}-${code}`),
  ),
);

const text = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : "";

/** Words for a schema bound: "at least", "at most", "more than", "less than". */
const bounds: [RegExp, string][] = [
  [/must be greater than or equal to/i, "must be at least"],
  [/must be less than or equal to/i, "must be at most"],
  [/must be greater than/i, "must be more than"],
  [/must be less than/i, "must be less than"],
];

/**
 * A compiler sentence about one field in the author's words:
 * "durationSeconds must be greater than or equal to 1." becomes "Duration
 * must be at least 1 second." `label` names a field key ("" when unknown).
 */
export function fieldSentence(
  message: string,
  label: (key: string) => string = () => "",
): string {
  const match = /^([A-Za-z_$][\w$]*)\s+(.+?)\.?$/.exec(message.trim());
  if (!match) return message;
  const [, key, rest] = match;
  const name = label(key);
  if (!name) return message;
  let tail = rest;
  for (const [pattern, words] of bounds) tail = tail.replace(pattern, words);
  // Duration fields store seconds: name the unit.
  const amount =
    /^(must be (?:at least|at most|more than|less than)) (-?\d+(?:\.\d+)?)$/.exec(
      tail,
    );
  if (amount && /Seconds$/.test(key)) {
    const n = Number(amount[2]);
    tail = `${amount[1]} ${amount[2]} ${n === 1 ? "second" : "seconds"}`;
  }
  return `${name} ${tail}.`;
}

/**
 * Copy for a code at one field, where one code names two settings: a call's
 * CALL_MODE at `/onError` is about On error, not If it fails.
 */
const atField: Record<string, Record<string, Copy>> = {
  "WV-COMP-CALL_MODE": {
    onError: {
      text: "On error applies only when the call waits for its result.",
      hint: "Set When it runs to Wait for its result, or set On error to Stop the run.",
    },
  },
};

/**
 * Copy for a code at a pointer that ends this way: the same code says
 * different things about a tool's action, its workflow, its question, the
 * whole tool list, a conversation key and a tool's fixed value.
 */
const atPathEnd: Record<string, [string, Copy][]> = {
  // Every new Ask a person tool starts without Who answers.
  "WV-SCHEMA-INVALID_INSTANCE": [
    [
      "/human/assignment",
      {
        text: "Choose who answers.",
        hint: "Set Who answers in the tool's details.",
      },
    ],
  ],
  "WV-COMP-AI_SECRET_INPUT": [
    [
      "/memory/key",
      {
        text: "This value is marked secret, so it can't be the key. Choose another field.",
      },
    ],
    [
      "/fixed",
      {
        text: "A tool's fixed value can't be marked secret.",
        hint: "Choose another field. A secret the action or workflow needs comes from its connections.",
      },
    ],
  ],
  "WV-COMP-AGENT_TOOL_TARGET": [
    [
      "/action",
      {
        text: "This tool's action can't be used as a tool.",
        hint: "Choose a published action that takes fields and doesn't run an AI model.",
      },
    ],
    [
      "/workflow",
      {
        text: "This tool's workflow can't be used as a tool.",
        hint: "Choose a published workflow that takes fields.",
      },
    ],
    [
      "/questionSchema",
      {
        text: "What the model asks must be a set of fields.",
        hint: "Add fields under What the model asks.",
      },
    ],
  ],
  "WV-COMP-AGENT_TOOL_SCHEMA": [
    [
      "/tools",
      {
        text: "The tools' fields use more than 64 KiB, the most an agent can have.",
        hint: "Remove a tool, or set some fields to Fixed.",
      },
    ],
  ],
};

/**
 * Copy for a code by the compiler's own sentence, where one code at one
 * place has several causes (an agent's memory key). The sentences are the
 * compiler's (`CONVERSATION_MESSAGES` and `MESSAGES` in its agent checks),
 * pinned by a test; any other sentence falls back to the code's copy. A row
 * with a severity is for that severity only: the compiler's memory shape
 * errors reuse the run memory warning's sentence.
 */
const byMessage: Record<string, [string, Copy, Severity?][]> = {
  "WV-COMP-AGENT_MEMORY": [
    [
      "A conversation's key must be text of 1 to 256 characters.",
      {
        text: "The key must be text of 1 to 256 characters.",
        hint: "Choose a field that holds text, such as a sender's ID.",
      },
    ],
    [
      "A conversation's key must show at least one character; this one is blank or draws nothing.",
      {
        text: "The key must show at least one character, and this one is blank.",
        hint: "Choose a field that identifies the conversation, such as a sender's ID.",
      },
    ],
    [
      "Items of this loop run at the same time, so two of them with one key remember in the order they finish.",
      {
        text: "Items of this loop run at the same time, so two with the same key may save their turns out of order.",
        hint: "Set At a time to 1 on the loop if items can share a key.",
      },
    ],
    [
      "Agents that share run memory while they run at the same time remember in the order they finish.",
      {
        text: "Agents that share this run's memory may run at the same time, so they remember in the order they finish.",
        hint: "Give the agents different names, or run them one after another.",
      },
      "warning",
    ],
  ],
};

const REVIEW_ON =
  "Turn on Ask a person to review each call in the tool's details.";
/**
 * Copy by the cause the caller reads from the definition, where one finding
 * at one path has several: an unreviewed tool says what its lock says, by its
 * target and the effect Studio reads for it. Without a cause, the code's own
 * copy (a tool that changes data) is used.
 */
const UNREAD_REVIEW =
  "Studio couldn't read this tool's action, so each call needs a review, and nobody reviews it.";
const UNREAD_AUTO =
  "Studio couldn't read this action, but this tool is set to run without a review.";
const MISSING_TOOL: Copy = {
  text: "This tool's version isn't in this project.",
  hint: "Remove the tool and add it again from Add a tool.",
};
const UNFOUND_TOOL: Copy = {
  text: "Studio couldn't find this tool's version in this project.",
  hint: "Validate checks it against the whole project.",
};
const byCause: Record<string, Record<string, Copy>> = {
  "WV-COMP-AGENT_UNREVIEWED_EFFECT": {
    workflow: {
      text: "This tool runs a workflow, which may change data, but is set to run without a review.",
      hint: REVIEW_ON,
    },
    unknown: {
      text: "Studio can't tell whether this action changes data, but this tool is set to run without a review.",
      hint: REVIEW_ON,
    },
    unreadable: {
      text: UNREAD_AUTO,
      hint: "Turn on Ask a person to review each call in the tool's details, or choose Try again there.",
    },
    "unreadable-final": { text: UNREAD_AUTO, hint: REVIEW_ON },
    missing: MISSING_TOOL,
    unfound: UNFOUND_TOOL,
  },
  "WV-COMP-AGENT_REVIEW": {
    added: {
      text: "Choose who reviews this tool's calls.",
      hint: "Set Who reviews in the tool's details, or in Reviewers for all the agent's tools.",
    },
    unreadable: {
      text: UNREAD_REVIEW,
      hint: "Set Who reviews in the tool's details, or choose Try again there.",
    },
    "unreadable-final": {
      text: UNREAD_REVIEW,
      hint: "Set Who reviews in the tool's details.",
    },
    missing: MISSING_TOOL,
    unfound: UNFOUND_TOOL,
  },
};

export function describeDiagnostic(
  diagnostic: {
    code?: unknown;
    message?: unknown;
    severity?: unknown;
    hint?: unknown;
    /** The pointer the diagnostic is at, when it has one. */
    path?: unknown;
  },
  /** The plain name of a field key, such as "Duration" for durationSeconds. */
  label?: (key: string) => string,
  /** Which of the finding's causes the definition shows ("workflow"), when the caller can tell. */
  cause?: string | null,
): DiagnosticView {
  const code = text(diagnostic.code);
  const technical = text(diagnostic.message);
  const severity: Severity =
    diagnostic.severity === "warning" || diagnostic.severity === "info"
      ? diagnostic.severity
      : "error";
  const match = /^WV-([A-Z0-9]+)-([A-Z0-9_]+)$/.exec(code);
  const family = match ? families[match[1]] : undefined;
  const field =
    typeof diagnostic.path === "string"
      ? diagnostic.path.slice(diagnostic.path.lastIndexOf("/") + 1)
      : "";
  const pointer = typeof diagnostic.path === "string" ? diagnostic.path : "";
  const specific =
    (cause ? byCause[code]?.[cause] : undefined) ??
    atField[code]?.[field] ??
    atPathEnd[code]?.find(([end]) => pointer.endsWith(end))?.[1] ??
    byMessage[code]?.find(
      ([sentence, , only]) =>
        sentence === technical && (!only || only === severity),
    )?.[1] ??
    (family ? family.copy[match![2]] : undefined);
  // Without specific copy, a readable compiler sentence says more than the
  // family's general line: it becomes the headline, in the author's words.
  const copy: Copy = specific
    ? specific
    : readable(technical)
      ? { text: fieldSentence(technical, label) }
      : (family?.fallback ?? {
          text: technical || "Something in this definition needs attention.",
        });
  const hint = text(diagnostic.hint) || copy.hint;
  return {
    severity,
    text: copy.text,
    code,
    technical,
    ...(hint ? { hint } : {}),
  };
}

interface DiagnosticLike {
  code?: unknown;
  severity?: unknown;
  path?: unknown;
  message?: unknown;
}
interface ResultLike {
  diagnostics: readonly object[];
  errorCount?: number;
  validationOk?: boolean;
  ok?: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** A step of a step's undo that runs nothing yet. */
const unset = (operation: unknown): boolean =>
  isRecord(operation) && !operation["uses"];

/** What a step's undo lacks, with the field it is chosen in; null when it has all. */
function unsetUndo(
  step: Record<string, unknown>,
  inside: boolean,
): { field: string[]; code: string; message: string } | null {
  const pair = ["confirm", "cancel"].find((name) => unset(step[name]));
  const name = pair ?? (unset(step["compensate"]) ? "compensate" : null);
  if (!name) return null;
  if (!inside)
    return {
      field: [name],
      code: "WV-COMP-TXN_OUTSIDE",
      message: "It applies only to steps inside a transaction.",
    };
  return {
    field: [name, "uses"],
    ...(pair
      ? {
          code: "WV-COMP-TXN_RESERVE_PAIR",
          message: "A step that reserves needs both confirm and cancel.",
        }
      : {
          code: "WV-STUDIO-UNDO",
          message: "Choose what reverses this step.",
        }),
  };
}

/** What transactions and their steps lack, at any depth, with where each is. */
function unfinishedTransactions(
  definition: unknown,
): { path: string; code: string; message: string }[] {
  const found: ReturnType<typeof unfinishedTransactions> = [];
  const visit = (steps: unknown, at: (string | number)[], inside: boolean) => {
    if (!Array.isArray(steps)) return;
    steps.forEach((step: unknown, index) => {
      if (!isRecord(step)) return;
      const here = [...at, index];
      const transaction = step["kind"] === "transaction";
      const own = step["steps"];
      if (transaction && Array.isArray(own) && !own.length)
        found.push({
          path: formatPointer(here),
          code: "WV-STUDIO-TRANSACTION",
          message: "Add a step to the transaction.",
        });
      const lacks = unsetUndo(step, inside);
      if (lacks)
        found.push({
          path: formatPointer([...here, ...lacks.field]),
          code: lacks.code,
          message: lacks.message,
        });
      for (const block of blocksOf(step as Step))
        if (isRecord(block.branch))
          visit(
            block.branch["steps"],
            [...here, ...block.path, "steps"],
            transaction ? block.kind === "body" : inside,
          );
    });
  };
  if (isRecord(definition) && isRecord(definition["spec"]))
    visit(definition["spec"]["steps"], ["spec", "steps"], false);
  return found;
}

/**
 * A check result that says what each transaction lacks: "Add a step to the
 * transaction." on one without steps, and on a step what undoes it. The
 * platform answers those only with a general error, on the step of the main
 * sequence that holds them: that answer is replaced by the ones that say what
 * to do, where it is to be done.
 */
export function withEmptyTransactions<T extends ResultLike>(
  result: T,
  definition: unknown,
): T {
  const unfinished = unfinishedTransactions(definition);
  if (!unfinished.length || !Array.isArray(result.diagnostics)) return result;
  const all = result.diagnostics as DiagnosticLike[];
  const generic = (d: DiagnosticLike) =>
    text(d.code).startsWith("WV-SCHEMA-") &&
    d.severity !== "warning" &&
    d.severity !== "info" &&
    text(d.path).startsWith("/spec/steps/") &&
    unfinished.some(({ path }) => `${path}/`.startsWith(`${text(d.path)}/`));
  const kept = all.filter((d) => !generic(d));
  const added = unfinished.map(({ path, code, message }) => ({
    code,
    severity: "error",
    message,
    path,
  }));
  const replaced = all.length - kept.length;
  return {
    ...result,
    diagnostics: [...added, ...kept],
    errorCount: Math.max(0, (result.errorCount ?? 0) - replaced) + added.length,
    validationOk: false,
    ...(result.ok !== undefined ? { ok: false } : {}),
  };
}
