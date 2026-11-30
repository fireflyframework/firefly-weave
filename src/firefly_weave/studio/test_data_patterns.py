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

"""Which test data recorded from a run holds text shaped like a key or a token.

A schema marks the secrets Weave knows about; a tool's result, a model's arguments or answer and a run's input can
still hold a bearer token or an API key in a field nobody marked. Studio copies a run's data into test data without a
person reading it first, so the Studio host's check names every such entry and Studio leaves it out. The pattern set
is the platform's own (``redaction_patterns``), the newest one. Values a builder typed are theirs to keep.
"""

from collections.abc import Sequence
from typing import Any, Final, Literal

from firefly_weave.compiler.test_data import CheckCode
from firefly_weave.contracts.studio_documents import StudioTestData
from firefly_weave.contracts.values import JsonValue
from firefly_weave.redaction_patterns import PATTERN_SETS, scrub

PATTERN: Final = "WV-STUDIO-TESTDATA-PATTERN"
type Verdict = CheckCode | Literal["WV-STUDIO-TESTDATA-PATTERN"] | None
_SET: Final = max(PATTERN_SETS)
_RUN_SOURCES: Final = frozenset({"run", "test-call"})


def _escape(segment: str) -> str:
    return segment.replace("~", "~0").replace("/", "~1")


def _from_run(entry: dict[str, Any]) -> bool:
    """Data recorded from a run or a test call: it names that run (as Studio's ``runDerived``)."""
    return entry.get("source") in _RUN_SOURCES or entry.get("runId") is not None


def _shaped(value: JsonValue) -> bool:
    return scrub(value, _SET)[1] > 0


def _turns(entry: dict[str, Any]) -> tuple[int, ...] | None:
    """The turns whose arguments or answer hold such text, from 0; None when a remembered message does, which the
    whole entry answers for."""
    if any(_shaped(message) for message in entry.get("memory") or []):
        return None
    return tuple(index for index, turn in enumerate(entry["turns"]) if _shaped(turn))


def secret_shaped(data: StudioTestData) -> dict[str, tuple[int, ...] | None]:
    """Every entry recorded from a run whose value holds text shaped like a key or a token, by pointer. For an AI
    agent's saved turns, the turns that hold it; None for every other entry, which goes whole."""
    document = data.model_dump(mode="json", by_alias=True, exclude_none=True)
    found: dict[str, tuple[int, ...] | None] = {}
    values: list[tuple[str, dict[str, Any], JsonValue]] = []
    if "input" in document:
        values.append(("/input", document["input"], document["input"].get("value")))
    for key, pin in document.get("pins", {}).items():
        values.append((f"/pins/{_escape(key)}", pin, pin.get("output")))
    for key, signal in document.get("signals", {}).items():
        values.append((f"/signals/{_escape(key)}", signal, signal.get("payload")))
    for key, answer in document.get("humans", {}).items():
        values.append((f"/humans/{_escape(key)}", answer, answer.get("data")))
    for reference, callee in document.get("workflows", {}).items():
        for key, mock in callee["mocks"].items():
            values.append((f"/workflows/{_escape(reference)}/mocks/{_escape(key)}", mock, mock.get("output")))
    for path, entry, value in values:
        if _from_run(entry) and _shaped(value):
            found[path] = None
    for key, entry in document.get("aiTurns", {}).items():
        if not _from_run(entry):
            continue
        turns = _turns(entry)
        if turns is None or turns:
            found[f"/aiTurns/{_escape(key)}"] = turns
    return found


def with_patterns(
    verdicts: Sequence[tuple[str, CheckCode | None]], data: StudioTestData
) -> list[tuple[str, Verdict, tuple[int, ...] | None]]:
    """The schema check's verdicts, with every entry it accepts that holds such text refused as ``PATTERN``, and the
    turns of an agent's that do. A schema's own refusal comes first."""
    shaped = secret_shaped(data)
    return [
        (path, PATTERN, shaped[path]) if code is None and path in shaped else (path, code, None)
        for path, code in verdicts
    ]
