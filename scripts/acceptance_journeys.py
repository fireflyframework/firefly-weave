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

"""Step enablement for acceptance journeys (tests/acceptance/journeys.toml) and pinned versions.

A step such as J0.3, or a check inside it such as J0.3/owner-roles, runs only when every
requirement holds. A requirement names a product capability ("compose-operations") or
alternatives ("ai-models-screen|compose-operations"), and holds once that capability has
landed. A step that does not run reports skipped with its missing capabilities, never passed.
"""

from __future__ import annotations

import re
import tomllib
from dataclasses import dataclass
from pathlib import Path
from typing import Any

PROFILES = ("pr", "ai", "cluster", "k3d", "nightly", "release", "docs-shots")
JOURNEYS = tuple(f"J{number}" for number in range(16))
# Where a journey's steps are recorded. Studio journeys run at 1440x900, and J1, J3 and J7 also at
# 600x500 in every profile; nightly and release runs record every Studio journey at both sizes.
CLI_JOURNEYS = frozenset({"J0", "J13", "J15"})
DESKTOP_JOURNEYS = frozenset({"J11"})
COMPACT_IN_EVERY_PROFILE = frozenset({"J1", "J3", "J7"})
FULL_SIZE = "1440x900"
COMPACT = "600x500"
# Steps a later stage records; every other step is recorded by up (J0) or run.
STEP_STAGES = {"J9.4": "scan"}
# The product capabilities a journey step can wait for, one entry each in [capabilities].
CAPABILITIES = (
    # Brand
    "studio-brand",
    "brand-assets",
    "docs-brand",
    # Workflow editor
    "editor-contracts",
    "editor-canvas",
    "add-step-panel",
    "step-details",
    "formula-editor",
    "test-data",
    "step-execution",
    "decision-table-editor",
    "editor-runs",
    "step-tests",
    "activation-dialog",
    "text-templates",
    "loops",
    "sub-workflows",
    "editor-hardening",
    # Workflow language
    "language-contracts",
    "text-operators",
    "instance-keys",
    "loop-compiler",
    "loop-runtime",
    "loop-simulation",
    "workflow-call-compiler",
    "workflow-call-runtime",
    "workflow-call-simulation",
    "workflow-call-fast-path",
    "workflow-transaction-runtime",
    "language-docs",
    "step-error-handling",
    # AI
    "ai-gateway",
    "ai-setup",
    "ai-models-screen",
    "ai-task",
    "weave-ai-ollama",
    "agents",
    "agent-editor",
    "agent-step-tests",
    "ai-acceptance",
    "agent-memory",
    # Operations
    "run-view-contracts",
    "operations-studio",
    "run-views",
    "compose-operations",
    "kubernetes-operations",
    "metrics",
    "logs",
    "container-logs",
    "alerts",
    "operations-explanations",
    # Acceptance and release
    "acceptance-foundations",
    "real-platform-journeys",
    "ai-and-cluster-profiles",
    "quality-gates",
    "release-verification",
)
CAPABILITY = re.compile(r"[a-z][a-z0-9]*(?:-[a-z0-9]+)*")
STEP = re.compile(r"(J(?:[0-9]|1[0-5]))\.([1-9][0-9]?)")
CHECK = re.compile(r"(J(?:[0-9]|1[0-5])\.[1-9][0-9]?)/[a-z0-9]+(?:-[a-z0-9]+)*")
CRITERION = re.compile(r"SC[1-7]")
IMAGE = re.compile(r"[a-z0-9][a-z0-9._/-]*:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}")
_TABLES = {"capabilities", "profiles", "criteria", "steps", "step_profiles"}
_REQUIRED = {"capabilities", "profiles", "criteria", "steps"}


class JourneysInvalid(ValueError):
    """journeys.toml or versions.toml breaks a rule; the message names the entry."""


@dataclass(frozen=True)
class Enablement:
    capabilities: dict[str, bool]
    steps: dict[str, tuple[str, ...]]
    profiles: dict[str, tuple[str, ...]]
    step_profiles: dict[str, tuple[str, ...]]
    criteria: dict[str, tuple[str, ...]]

    @classmethod
    def load(cls, path: Path) -> Enablement:
        return cls.parse(path.read_text(encoding="utf-8"))

    @classmethod
    def parse(cls, text: str) -> Enablement:
        try:
            data = tomllib.loads(text)
        except tomllib.TOMLDecodeError as error:
            raise JourneysInvalid(f"journeys.toml is not valid TOML: {error}") from None
        if set(data) - _TABLES or _REQUIRED - set(data):
            raise JourneysInvalid(
                "journeys.toml has the tables capabilities, profiles, criteria, steps and step_profiles"
            )
        capabilities = data["capabilities"]
        if not isinstance(capabilities, dict):
            raise JourneysInvalid("[capabilities] is a table of capability names")
        unknown = sorted(set(capabilities) - set(CAPABILITIES))
        if unknown:
            raise JourneysInvalid(f"[capabilities] names unknown capabilities: {', '.join(unknown)}")
        if set(capabilities) != set(CAPABILITIES) or any(type(value) is not bool for value in capabilities.values()):
            raise JourneysInvalid("[capabilities] lists every capability once with true or false")
        steps: dict[str, tuple[str, ...]] = {}
        for key, requirements in data["steps"].items():
            if STEP.fullmatch(key) is None and CHECK.fullmatch(key) is None:
                raise JourneysInvalid(f"{key} is not a step (J3.5) or a check (J3.5/name)")
            if not isinstance(requirements, list) or not requirements:
                raise JourneysInvalid(f"{key} needs at least one capability")
            for requirement in requirements:
                if not isinstance(requirement, str) or any(part not in capabilities for part in requirement.split("|")):
                    raise JourneysInvalid(f"{key} names an unknown capability: {requirement}")
            steps[key] = tuple(requirements)
        for key in steps:
            parent = cls.parent(key)
            if parent is not None and parent not in steps:
                raise JourneysInvalid(f"{key} belongs to {parent}, which is not declared")
        profiles = data["profiles"]
        if set(profiles) != set(PROFILES) or any(
            not isinstance(value, list) or set(value) - set(JOURNEYS) for value in profiles.values()
        ):
            raise JourneysInvalid("[profiles] maps every profile to known journeys")
        step_profiles = data.get("step_profiles", {})
        for key, names in step_profiles.items():
            if key not in steps or not isinstance(names, list) or not names or set(names) - set(PROFILES):
                raise JourneysInvalid(f"[step_profiles] {key} must be a declared step with known profiles")
        criteria = data["criteria"]
        if set(criteria) != set(JOURNEYS) or any(
            not isinstance(value, list)
            or not value
            or any(not isinstance(item, str) or CRITERION.fullmatch(item) is None for item in value)
            for value in criteria.values()
        ):
            raise JourneysInvalid("[criteria] maps every journey to success criteria SC1 to SC7")
        return cls(
            dict(capabilities),
            steps,
            {key: tuple(value) for key, value in profiles.items()},
            {key: tuple(value) for key, value in step_profiles.items()},
            {key: tuple(value) for key, value in criteria.items()},
        )

    @staticmethod
    def parent(step_id: str) -> str | None:
        match = CHECK.fullmatch(step_id)
        return match[1] if match else None

    def missing(self, step_id: str) -> tuple[str, ...]:
        """Requirements that do not hold yet, the parent step's first for a check."""
        if step_id not in self.steps:
            raise KeyError(f"{step_id} is not declared in journeys.toml")
        parent = self.parent(step_id)
        inherited = self.missing(parent) if parent else ()
        own = tuple(
            requirement
            for requirement in self.steps[step_id]
            if not any(self.capabilities[part] for part in requirement.split("|"))
        )
        return tuple(dict.fromkeys((*inherited, *own)))

    def applies(self, step_id: str, profile: str) -> bool:
        parent = self.parent(step_id)
        if parent is not None and not self.applies(parent, profile):
            return False
        journey = (parent or step_id).split(".")[0]
        if journey not in self.profiles[profile]:
            return False
        limited = self.step_profiles.get(step_id)
        return limited is None or profile in limited

    def checks(self, step_id: str) -> tuple[str, ...]:
        return tuple(key for key in self.steps if self.parent(key) == step_id)

    def journey_steps(self, journey: str) -> tuple[str, ...]:
        found = [key for key in self.steps if (match := STEP.fullmatch(key)) and match[1] == journey]
        return tuple(sorted(found, key=lambda key: int(key.split(".")[1])))

    def viewports(self, profile: str, journey: str) -> tuple[str, ...]:
        return journey_viewports(profile, journey)

    def resolved(self, profile: str) -> dict[str, Any]:
        """Each step's applicability and missing capabilities in a profile, and each journey's viewports
        (the Studio harness reads this as RUN_DIR/enablement.json)."""
        return {
            "profile": profile,
            "steps": {
                key: {"applies": self.applies(key, profile), "missing": list(self.missing(key))} for key in self.steps
            },
            "viewports": {journey: list(self.viewports(profile, journey)) for journey in self.profiles[profile]},
            "stages": {key: step_stage(key) for key in self.steps},
        }


def journey_viewports(profile: str, journey: str) -> tuple[str, ...]:
    if journey in CLI_JOURNEYS:
        return ("cli",)
    if journey in DESKTOP_JOURNEYS:
        return ("desktop",)
    if profile in {"nightly", "release"} or journey in COMPACT_IN_EVERY_PROFILE:
        return (FULL_SIZE, COMPACT)
    return (FULL_SIZE,)


def step_stage(step_id: str) -> str:
    """The orchestrator stage whose tests record a step or check."""
    step = Enablement.parent(step_id) or step_id
    if step in STEP_STAGES:
        return STEP_STAGES[step]
    return "up" if step.startswith("J0.") else "run"


def load_versions(path: Path) -> dict[str, Any]:
    """Pinned tools and images (versions.toml); every image is pinned by tag and digest."""
    data = tomllib.loads(path.read_text(encoding="utf-8"))
    if data.get("version") != 1 or not {"version", "tools", "images"} <= set(data) <= {
        "version",
        "tools",
        "images",
        "cluster",
    }:
        raise JourneysInvalid("versions.toml has version = 1, the tables tools and images, and optionally cluster")
    # The cluster profiles' tools and node images; prepare pulls [images] on every profile, so these stay apart.
    cluster = data.get("cluster", {"tools": {}, "images": {}})
    if not isinstance(cluster, dict) or set(cluster) != {"tools", "images"}:
        raise JourneysInvalid("versions.toml cluster has exactly the tables cluster.tools and cluster.images")
    for name, ref in [*data["images"].items(), *cluster["images"].items()]:
        if not isinstance(ref, str) or IMAGE.fullmatch(ref) is None:
            raise JourneysInvalid(f"versions.toml image {name} must be pinned as name:tag@sha256:digest")
    if any(not isinstance(value, str) for value in data["tools"].values()):
        raise JourneysInvalid("versions.toml tool versions are strings")
    if any(not isinstance(value, str) for value in cluster["tools"].values()):
        raise JourneysInvalid("versions.toml cluster tool versions are strings")
    return data
