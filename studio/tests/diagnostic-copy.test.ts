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
import { execFileSync } from "node:child_process";
import { delimiter, resolve } from "node:path";
import { python, pythonAvailable } from "./python-path";
import { describe, expect, it } from "vitest";
import {
  describeDiagnostic,
  fieldSentence,
  plainCopyCodes,
} from "../src/app/designer/diagnostic-copy";

const compilerCodes = [
  "UNAVAILABLE_REFERENCE",
  "MISSING_REFERENCE",
  "REFERENCE_PRESENCE",
  "INCOMPLETE_BRANCH_OUTPUT",
  "TYPE_MISMATCH",
  "UNKNOWN_COMPATIBILITY",
  "UNKNOWN_ACTION",
  "UNKNOWN_CONNECTOR",
  "UNKNOWN_TASK",
  "UNKNOWN_ADAPTER",
  "UNKNOWN_CONNECTOR_ACTION",
  "UNKNOWN_RESOURCE",
  "CATALOG_PENDING",
  "CONNECTION",
  "DUPLICATE_ID",
  "DUPLICATE_SIGNAL",
  "IMMUTABLE_VERSION",
  "RESERVED_SCHEMA",
  "STEP_LIMIT",
  "DEPTH_LIMIT",
  "CONCURRENCY_LIMIT",
  "RESOURCE_LIMIT",
  "ARTIFACT_LIMIT",
  "DIAGNOSTICS_TRUNCATED",
  "CONFIG_CONTRACT",
  "SIDE_EFFECT_CONTRACT",
  "TIMEOUT_CONTRACT",
  "INPUT_CONTRACT",
  "OUTPUT_CONTRACT",
  "ROUTING_CONTRACT",
  "LOOP_ITEMS",
  "LOOP_SCOPE",
  "LOOP_SIGNAL",
  "LOOP_BODY_INCOMPLETE",
  "LOOP_DEPTH",
  "LOOP_MAX_ITEMS",
  "LOOP_BUDGET",
  "LOOP_FANOUT",
  "UNKNOWN_WORKFLOW",
  "CALL_NOT_CALLABLE",
  "CALL_RECURSION",
  "CALL_DEPTH",
  "CALL_MODE",
  "TXN_ORDER",
  "TXN_PIVOT_PLACEMENT",
  "TXN_AFTER_PIVOT_UNSAFE",
  "TXN_AFTER_PIVOT_PURE",
  "TXN_AFTER_PIVOT_WAIT",
  "TXN_UNDO_SIDE_EFFECT",
  "TXN_RESERVE_PAIR",
  "TXN_UNDO_FORMS",
  "TXN_CANCEL_OUTPUT",
  "TXN_OUTSIDE",
  "TXN_NESTED",
  "TXN_DETACH",
  "TXN_AGENT",
  "AGENT_PROFILE",
  "AGENT_ACTION",
  "AGENT_TOOL_NAME",
  "AGENT_TOOL_TARGET",
  "AGENT_TOOL_SCHEMA",
  "AGENT_TOOL_FIXED",
  "AGENT_UNREVIEWED_EFFECT",
  "AGENT_REVIEW",
  "AI_SECRET_INPUT",
  "AGENT_MEMORY",
  "AGENT_LIMITS",
  "AGENT_STATE",
  "TXN_UNDECLARED",
  "TXN_HOLD_WAIT",
  "TXN_SIZE",
  "TXN_NOTHING_TO_UNDO",
  "TXN_CALL_TIMEOUT",
  "TXN_HOLD_PIVOT",
  "TXN_SCOPE",
  "ACTION_DEFINITE_TRANSIENT",
  "ERROR_PATH",
  "ERROR_PATH_OUTPUT",
  "ERROR_REFERENCE",
  "ON_ERROR_AMBIGUOUS",
].map((code) => `WV-COMP-${code}`);

describe("plain-language diagnostic copy", () => {
  it("has specific copy for every compiler code, never the raw code", () => {
    expect(compilerCodes.length).toBeGreaterThanOrEqual(12);
    for (const code of compilerCodes) {
      const view = describeDiagnostic({
        code,
        message: "Definition violates the contract.",
      });
      expect(plainCopyCodes.has(code), code).toBe(true);
      expect(view.text, code).not.toMatch(/WV-|_[A-Z]|violates/);
      expect(view.text, code).toMatch(/^[A-Z].*\.$/);
      expect(view.code).toBe(code);
      expect(view.technical).toBe("Definition violates the contract.");
    }
  });
  it("says a secret value can't reach the model, in the field's words", () => {
    const view = describeDiagnostic({
      code: "WV-COMP-AI_SECRET_INPUT",
      severity: "error",
      message:
        "A value marked secret can't reach an AI model; read the fields the model needs instead.",
    });
    expect(view.text).toBe(
      "This value is marked secret, so it can't reach the model. Choose another field.",
    );
  });
  describe("an AI agent's findings, by cause", () => {
    const view = (code: string, path = "/spec/steps/0", message = "") =>
      describeDiagnostic({
        code: `WV-COMP-${code}`,
        severity: "error",
        path,
        message,
      });
    const copy = (code: string, path?: string, message?: string) => {
      const { text, hint } = view(code, path, message);
      return [text, hint];
    };
    it("says what to do about the model settings, the limits and a loop's agents", () => {
      expect(copy("AGENT_PROFILE", "/spec/steps/0/profile")).toEqual([
        "This AI agent can't use these model settings: they have a reasoning pattern or allow too many model calls.",
        "Choose the model again on this agent, so it gets settings of its own.",
      ]);
      expect(copy("AGENT_LIMITS")).toEqual([
        "This agent runs out of tokens before it can use all its turns.",
        "Raise Tokens in all, or lower Turns or Answer tokens per turn.",
      ]);
      expect(copy("AGENT_STATE")).toEqual([
        "This loop runs too many AI agents at once: their turns could fill the space a run keeps for its data.",
        "Lower At a time on the loop.",
      ]);
    });
    it("names a tool's problem by where it is", () => {
      const tool = "/spec/steps/0/tools/1";
      expect(copy("AGENT_TOOL_NAME", `${tool}/name`)).toEqual([
        "This tool's name can't be used.",
        "Use up to 64 letters, numbers, _ and -, starting with a letter. Give each tool a different name, other than final_result.",
      ]);
      expect(copy("AGENT_TOOL_TARGET", `${tool}/action`)).toEqual([
        "This tool's action can't be used as a tool.",
        "Choose a published action that takes fields and doesn't run an AI model.",
      ]);
      expect(copy("AGENT_TOOL_TARGET", `${tool}/workflow`)).toEqual([
        "This tool's workflow can't be used as a tool.",
        "Choose a published workflow that takes fields.",
      ]);
      expect(copy("AGENT_TOOL_TARGET", `${tool}/human/questionSchema`)).toEqual(
        [
          "What the model asks must be a set of fields.",
          "Add fields under What the model asks.",
        ],
      );
      expect(copy("AGENT_TOOL_TARGET", tool)).toEqual([
        "This tool must run one action or workflow, or ask a person.",
        "Remove it and add the tool again from Add a tool.",
      ]);
      expect(copy("AGENT_TOOL_SCHEMA", "/spec/steps/0/tools")).toEqual([
        "The tools' fields use more than 64 KiB, the most an agent can have.",
        "Remove a tool, or set some fields to Fixed.",
      ]);
      expect(copy("AGENT_TOOL_SCHEMA", tool)).toEqual([
        "This tool's fields use more than 16 KiB, the most a tool can have.",
        "Set some of its fields to Fixed, or choose an action or workflow with fewer fields.",
      ]);
      expect(copy("AGENT_TOOL_FIXED", `${tool}/fixed/object/id`)).toEqual([
        "This fixed value doesn't fit the tool: its field is gone, or the value has another type.",
        "Choose another value, or set the field to The model decides.",
      ]);
      expect(copy("AGENT_UNREVIEWED_EFFECT", `${tool}/approval`)).toEqual([
        "This tool changes data but is set to run without a review.",
        "Turn on Ask a person to review each call in the tool's details.",
      ]);
      expect(copy("AGENT_REVIEW", tool)).toEqual([
        "Choose who reviews this tool's calls.",
        "Set Who reviews in the tool's details, or add Reviewers from Add option for all the agent's tools.",
      ]);
    });
    it("says a secret can't be the key or a fixed value, and can't reach the model elsewhere", () => {
      expect(copy("AI_SECRET_INPUT", "/spec/steps/0/memory/key")).toEqual([
        "This value is marked secret, so it can't be the key. Choose another field.",
        undefined,
      ]);
      expect(copy("AI_SECRET_INPUT", "/spec/steps/0/tools/0/fixed")).toEqual([
        "A tool's fixed value can't be marked secret.",
        "Choose another field. A secret the action or workflow needs comes from its connections.",
      ]);
      for (const field of ["instructions", "prompt", "context"])
        expect(copy("AI_SECRET_INPUT", `/spec/steps/0/${field}`)).toEqual([
          "This value is marked secret, so it can't reach the model. Choose another field.",
          undefined,
        ]);
    });
  });
  it("reads correctly for a Fail step and for a step that can fail after the point of no return", () => {
    const view = describeDiagnostic({
      code: "WV-COMP-TXN_AFTER_PIVOT_PURE",
      severity: "info",
      message: "stop fails the transaction after submit.",
    });
    expect(view.text).toBe(
      "After the step that can't be undone, nothing can be undone, so if this step fails, or is a Fail step, the transaction is left in doubt.",
    );
  });
  it("names the call settings by their Studio labels for CALL_MODE", () => {
    const view = describeDiagnostic({
      code: "WV-COMP-CALL_MODE",
      severity: "error",
      message: "onFailure applies only to mode wait.",
    });
    expect(view.text).toBe(
      "This step can continue after the called run fails only when it waits for the called workflow's result.",
    );
    expect(view.hint).toBe(
      "Set When it runs to Wait for its result, or clear If it fails.",
    );
  });
  it("explains the dominance error in the author's terms", () => {
    const view = describeDiagnostic({
      code: "WV-COMP-UNAVAILABLE_REFERENCE",
      severity: "error",
      message:
        "Referenced step does not dominate this expression in its lexical scope.",
    });
    expect(view.text).toContain("hasn't finished");
    expect(view.severity).toBe("error");
    expect(view.hint).toMatch(/workflow input/);
  });
  it("prefers the server hint and keeps the severity it reports", () => {
    const view = describeDiagnostic({
      code: "WV-COMP-REFERENCE_PRESENCE",
      severity: "warning",
      message:
        "Reference presence is unproved; runtime validation is required.",
      hint: "Mark customerId as required in the input schema.",
    });
    expect(view).toMatchObject({
      severity: "warning",
      hint: "Mark customerId as required in the input schema.",
    });
    const pending = describeDiagnostic({
      code: "WV-COMP-CATALOG_PENDING",
      severity: "info",
      message: "x",
    });
    expect(pending.severity).toBe("info");
    // Local checks report it whether or not a platform is connected.
    expect(pending.text).not.toMatch(/when you connect/);
    expect(
      describeDiagnostic({ code: "WV-COMP-TYPE_MISMATCH", severity: "fatal" })
        .severity,
    ).toBe("error");
  });
  it("says what UNUSED and SCHEMA mean, in the author's words", () => {
    const unused = describeDiagnostic({
      code: "WV-COMP-UNUSED",
      severity: "warning",
      message: "The output of this step is never read.",
    });
    expect(unused.text).toBe("Nothing reads this step's output.");
    expect(unused.hint).toBe(
      "Use it in a later step or the workflow result, or delete the step.",
    );
    const label = (key: string) =>
      ({ durationSeconds: "Duration", timeoutSeconds: "Timeout" })[key] ?? "";
    const schema = describeDiagnostic(
      {
        code: "WV-COMP-SCHEMA",
        message: "durationSeconds must be greater than or equal to 1.",
      },
      label,
    );
    expect(schema.text).toBe("Duration must be at least 1 second.");
    expect(schema.text).not.toBe(
      "Something in this definition needs attention.",
    );
    expect(schema.technical).toBe(
      "durationSeconds must be greater than or equal to 1.",
    );
    expect(
      fieldSentence(
        "timeoutSeconds must be less than or equal to 86400",
        label,
      ),
    ).toBe("Timeout must be at most 86400 seconds.");
    // A sentence about a field Studio doesn't name stays as it is.
    expect(fieldSentence("payload must be an object.", label)).toBe(
      "payload must be an object.",
    );
    // Markup or JSON is never a headline.
    expect(
      describeDiagnostic({ code: "WV-COMP-NEW", message: "{ bad: true }" })
        .text,
    ).toBe("Something in this definition needs attention.");
  });
  it("says an Ask a person tool's empty Who answers in the field's words, never the schema's", () => {
    const view = describeDiagnostic({
      code: "WV-SCHEMA-INVALID_INSTANCE",
      severity: "error",
      path: "/spec/steps/0/tools/1/human/assignment",
      message: "Value does not satisfy the declared contract.",
    });
    expect([view.text, view.hint]).toEqual([
      "Choose who answers.",
      "Set Who answers in the tool's details.",
    ]);
  });
  it("explains that decision rules cannot use text operators yet", () => {
    const copy = describeDiagnostic({ code: "WV-DECISION-OPERATOR" });
    expect(copy.text).toBe("Decision rules can't combine or join text yet.");
    expect(copy.hint).toMatch(/Transform step/);
  });
  it("covers expression, schema and parse families with a safe fallback", () => {
    expect(describeDiagnostic({ code: "WV-EXPR-ARITY" }).text).toMatch(
      /arguments/,
    );
    expect(describeDiagnostic({ code: "WV-SCHEMA-SECRET_VALUE" }).text).toMatch(
      /[Ss]ecret/,
    );
    expect(describeDiagnostic({ code: "WV-PARSE-ALIAS" }).text).toMatch(
      /alias/,
    );
    expect(describeDiagnostic({ code: "WV-PARSE-NEW_THING" }).text).toMatch(
      /YAML or JSON/,
    );
    expect(describeDiagnostic({ code: "WV-EXPR-NEW_THING" }).text).toMatch(
      /expression/,
    );
    expect(describeDiagnostic({ code: "WV-SCHEMA-NEW_THING" }).text).toMatch(
      /schema/,
    );
    const unknown = describeDiagnostic({
      code: "WV-OTHER-THING",
      message: "Server explanation.",
    });
    expect(unknown.text).toBe("Server explanation.");
    expect(describeDiagnostic({}).text).toBe(
      "Something in this definition needs attention.",
    );
    expect(describeDiagnostic({ code: 42, message: { x: 1 } })).toMatchObject({
      code: "",
      technical: "",
    });
  });
});

// Every code the Python compiler can emit must have specific copy.
const root = resolve(import.meta.dirname, "../..");
describe.skipIf(!pythonAvailable())(
  "copy coverage of the Python compiler",
  () => {
    it("knows every WV-COMP code the analyzer and compiler register", () => {
      const codes: string[] = JSON.parse(
        execFileSync(
          python,
          [
            "-c",
            `
import inspect, json, re
from firefly_weave.compiler import analyzer, api, action_config, calls, step_errors
text = inspect.getsource(analyzer) + inspect.getsource(api) + inspect.getsource(calls)
codes = set(re.findall(r'(?:self\\.issue|issue)\\(\\s*"([A-Z_]+)"', text))
codes |= set(re.findall(r'"(UNKNOWN_[A-Z_]+)"', text))
codes |= set(re.findall(r'WV-COMP-([A-Z_]+)', text))
codes |= set(action_config.ACTION_CONFIG_CODES)
codes |= set(calls.CALL_MESSAGES)
codes |= set(step_errors.ERROR_MESSAGES) - {"ERROR_CALL_MODE"}
print(json.dumps(sorted("WV-COMP-" + c for c in codes)))
`,
          ],
          {
            cwd: root,
            encoding: "utf8",
            timeout: 180_000,
            env: {
              ...process.env,
              PYTHONPATH: [resolve(root, "src"), process.env.PYTHONPATH]
                .filter(Boolean)
                .join(delimiter),
            },
          },
        ),
      );
      expect(codes.length).toBeGreaterThanOrEqual(20);
      expect(codes.filter((code) => !plainCopyCodes.has(code))).toEqual([]);
    });
  },
);

describe.skipIf(!pythonAvailable())(
  "an AI agent's memory findings, by the compiler's own sentence",
  () => {
    // The compiler gives one code for four causes; its sentence says which.
    const sentences: Record<string, string> = JSON.parse(
      pythonAvailable()
        ? execFileSync(
            python,
            [
              "-c",
              `
import json
from firefly_weave.compiler.agents import CONVERSATION_MESSAGES, MESSAGES
print(json.dumps({**{"conversation_" + k: v for k, v in CONVERSATION_MESSAGES.items()}, "run": MESSAGES["AGENT_MEMORY"]}))
`,
            ],
            {
              cwd: root,
              encoding: "utf8",
              timeout: 180_000,
              env: {
                ...process.env,
                PYTHONPATH: [resolve(root, "src"), process.env.PYTHONPATH]
                  .filter(Boolean)
                  .join(delimiter),
              },
            },
          )
        : "{}",
    );
    const copy = (message: string, severity = "error") => {
      const view = describeDiagnostic({
        code: "WV-COMP-AGENT_MEMORY",
        severity,
        path: "/spec/steps/0/memory/key",
        message,
      });
      return [view.text, view.hint];
    };
    it("knows every sentence the compiler gives", () => {
      expect(Object.keys(sentences).sort()).toEqual([
        "conversation_blank",
        "conversation_key",
        "conversation_loop",
        "run",
      ]);
    });
    it("says a fixed key is blank and needs a character you can see", () => {
      expect(copy(sentences["conversation_blank"])).toEqual([
        "The key is blank: it needs at least one character you can see.",
        "Choose a field that identifies the conversation, such as a sender's ID.",
      ]);
    });
    it("says a key must be text", () => {
      expect(copy(sentences["conversation_key"])).toEqual([
        "The key must be text of 1 to 256 characters.",
        "Choose a field that holds text, such as a sender's ID.",
      ]);
    });
    it("says a loop's items may save their turns out of order", () => {
      expect(copy(sentences["conversation_loop"], "warning")).toEqual([
        "Items of this loop run at the same time, so two with the same key may save their turns out of order.",
        "Set At a time to 1 on the loop if items can share a key.",
      ]);
    });
    it("says agents sharing a run's memory remember in the order they finish", () => {
      expect(copy(sentences["run"], "warning")).toEqual([
        "Agents that share this run's memory may run at the same time, so they remember in the order they finish.",
        "Give the agents different names, or run them one after another.",
      ]);
    });
    it("says a setting the option doesn't use when the run memory sentence comes as an error", () => {
      // The compiler's memory shape errors (a key on step memory, ttlSeconds
      // on run memory) carry the run memory warning's sentence.
      expect(copy(sentences["run"], "error")).toEqual([
        "This agent's memory has a setting its option doesn't use.",
        "Open Memory and choose the option again.",
      ]);
    });
    it("says a setting the option doesn't use for any other sentence", () => {
      expect(copy("Definition violates the contract.")).toEqual([
        "This agent's memory has a setting its option doesn't use.",
        "Open Memory and choose the option again.",
      ]);
    });
  },
);
