# Copyright 2026 Firefly Software Foundation.
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.
# Author: Firefly Software Foundation
# SPDX-License-Identifier: Apache-2.0

"""Semgrep findings that were reviewed and accepted, each with its reason.

A security scan that runs Semgrep's p/default rules reads REVIEWED_DISPOSITIONS from this file as committed, without
running it, and lists a matching finding as reviewed instead of failing on it. An entry matches one finding only: the
rule, the file, a context that occurs exactly once in that file, and an expression at exactly the finding's span inside
that context. Any edit to the reviewed line makes the finding new again.
"""

MUTABLE_ACTION_TAG = "yaml.github-actions.security.github-actions-mutable-action-tag.github-actions-mutable-action-tag"

# The rule is written for GitHub Actions, where a tag such as v4 can be moved to other code. It matches any YAML step
# with a `uses: name@version` key, and these are Firefly Weave workflow steps. A Weave version is immutable: publishing
# the same version with other content is refused (WV-VERSION-CONFLICT), and an activation records the digest of every
# action, connector and called workflow it binds. Weave has no digest form for `uses`, so there is nothing to pin.
WEAVE_VERSION_REASON = (
    "A Firefly Weave step, not a GitHub Action: Weave versions are immutable once published, and an activation pins "
    "the digest of what each version resolves to."
)

REVIEWED_DISPOSITIONS = (
    {
        "rule": MUTABLE_ACTION_TAG,
        "path": "examples/definitions/customer-onboarding.workflow.yaml",
        "context": "uses: onboarding.check-customer@1.0.0",
        "expressions": ("uses: onboarding.check-customer@1.0.0",),
        "reason": WEAVE_VERSION_REASON,
    },
    {
        "rule": MUTABLE_ACTION_TAG,
        "path": "examples/language/move-between-systems.workflow.yaml",
        "context": "uses: source-system.hold-quantity@1.0.0",
        "expressions": ("uses: source-system.hold-quantity@1.0.0",),
        "reason": WEAVE_VERSION_REASON,
    },
    {
        "rule": MUTABLE_ACTION_TAG,
        "path": "examples/language/move-between-systems.workflow.yaml",
        "context": "uses: source-system.confirm-hold@1.0.0",
        "expressions": ("uses: source-system.confirm-hold@1.0.0",),
        "reason": WEAVE_VERSION_REASON,
    },
    {
        "rule": MUTABLE_ACTION_TAG,
        "path": "examples/language/move-between-systems.workflow.yaml",
        "context": "uses: source-system.release-hold@1.0.0",
        "expressions": ("uses: source-system.release-hold@1.0.0",),
        "reason": WEAVE_VERSION_REASON,
    },
    {
        "rule": MUTABLE_ACTION_TAG,
        "path": "examples/language/move-between-systems.workflow.yaml",
        "context": "uses: target-system.add-quantity@1.0.0",
        "expressions": ("uses: target-system.add-quantity@1.0.0",),
        "reason": WEAVE_VERSION_REASON,
    },
    {
        "rule": MUTABLE_ACTION_TAG,
        "path": "examples/language/move-between-systems.workflow.yaml",
        "context": "uses: reverse-target-addition@1.0.0",
        "expressions": ("uses: reverse-target-addition@1.0.0",),
        "reason": WEAVE_VERSION_REASON,
    },
    {
        "rule": MUTABLE_ACTION_TAG,
        "path": "examples/language/move-between-systems.workflow.yaml",
        "context": "uses: orders.submit-order@1.0.0",
        "expressions": ("uses: orders.submit-order@1.0.0",),
        "reason": WEAVE_VERSION_REASON,
    },
    {
        "rule": MUTABLE_ACTION_TAG,
        "path": "examples/language/notify-overdue.workflow.yaml",
        "context": "uses: mail.send-reminder@1.0.0",
        "expressions": ("uses: mail.send-reminder@1.0.0",),
        "reason": WEAVE_VERSION_REASON,
    },
    {
        "rule": MUTABLE_ACTION_TAG,
        "path": "examples/language/order-intake.workflow.yaml",
        "context": "- id: notify\n      kind: callWorkflow\n      uses: notify-customer@1.0.0",
        "expressions": ("uses: notify-customer@1.0.0",),
        "reason": WEAVE_VERSION_REASON,
    },
    {
        "rule": MUTABLE_ACTION_TAG,
        "path": "examples/language/order-intake.workflow.yaml",
        "context": "- id: audit\n      kind: callWorkflow\n      uses: notify-customer@1.0.0",
        "expressions": ("uses: notify-customer@1.0.0",),
        "reason": WEAVE_VERSION_REASON,
    },
    {
        "rule": MUTABLE_ACTION_TAG,
        "path": "examples/language/step-errors.workflow.yaml",
        "context": "- id: lookup\n      kind: action\n      uses: records.lookup-record@1.0.0",
        "expressions": ("uses: records.lookup-record@1.0.0",),
        "reason": WEAVE_VERSION_REASON,
    },
    {
        "rule": MUTABLE_ACTION_TAG,
        "path": "examples/language/step-errors.workflow.yaml",
        "context": "uses: requests.submit-request@1.0.0",
        "expressions": ("uses: requests.submit-request@1.0.0",),
        "reason": WEAVE_VERSION_REASON,
    },
    {
        "rule": MUTABLE_ACTION_TAG,
        "path": "examples/language/step-errors.workflow.yaml",
        "context": "uses: team.notify-team@1.0.0",
        "expressions": ("uses: team.notify-team@1.0.0",),
        "reason": WEAVE_VERSION_REASON,
    },
    {
        "rule": MUTABLE_ACTION_TAG,
        "path": "examples/language/step-errors.workflow.yaml",
        "context": "- id: verify\n            kind: action\n            uses: records.lookup-record@1.0.0",
        "expressions": ("uses: records.lookup-record@1.0.0",),
        "reason": WEAVE_VERSION_REASON,
    },
    {
        "rule": MUTABLE_ACTION_TAG,
        "path": "examples/teams/reply.workflow.yaml",
        "context": "uses: teams-reply@1.0.0",
        "expressions": ("uses: teams-reply@1.0.0",),
        "reason": WEAVE_VERSION_REASON,
    },
)
