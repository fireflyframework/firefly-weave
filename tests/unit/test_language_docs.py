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

"""The language reference names every construct and diagnostic the language has, and its complete examples validate."""

import ast
import re
from pathlib import Path

import pytest

from firefly_weave.compiler import agents, analyzer, calls, step_errors, transactions
from firefly_weave.compiler.action_config import ACTION_CONFIG_CODES
from firefly_weave.compiler.api import validate_authoring
from firefly_weave.contracts.language import language_manifest
from firefly_weave.contracts.language_features import ERROR_FIELDS, LANGUAGE_FEATURES, UNDO_FIELDS

ROOT = Path(__file__).parents[2]
DOCS = ROOT / "docs"
CONTRACTS = DOCS / "contracts.md"
COMPILER = ROOT / "src/firefly_weave/compiler"
# The parser reports WV-PARSE- codes through its own issue method; every other compiler module reports WV-COMP- codes.
PARSER = COMPILER / "parser.py"
# The analyzer reports this step-error message key under a shorter code. Conversation message keys are not codes:
# each of them is reported as AGENT_MEMORY.
ERROR_REPORTED_AS = {"ERROR_CALL_MODE": "CALL_MODE"}
_FENCE = re.compile(r"^(?P<indent>[ \t]*)```yaml[ \t]*$")
_FULL_CODE = re.compile(r"WV-COMP-[A-Z][A-Z0-9_]*$")
_BACKTICKED = re.compile(r"`([^`]+)`")


def table_column(page: Path, heading: str) -> list[str]:
    """The backticked values of the first column of the first table under the line `heading`."""
    lines = page.read_text().splitlines()
    rows: list[str] = []
    for line in lines[lines.index(heading) + 1 :]:
        if line.startswith("|"):
            rows.append(line)
        elif rows or line.startswith("#"):
            break
    # The first row is the header and the second the delimiter row.
    cells = (row.strip().strip("|").split("|")[0] for row in rows[2:])
    return [match.group(1) for match in map(_BACKTICKED.search, cells) if match]


def fenced_definitions(root: Path = DOCS, base: Path = ROOT) -> list[tuple[str, int, str]]:
    """`(page, line, text)` for each YAML document under `root` that starts with `apiVersion:`.

    Comment and blank lines before `apiVersion:` are allowed. `page` is relative to the repository root, and `line`
    is the fence, or the `---` separator before a later document.
    """
    found: list[tuple[str, int, str]] = []
    for page in sorted(root.rglob("*.md")):
        lines = page.read_text().splitlines()
        index = 0
        while index < len(lines):
            fence = _FENCE.match(lines[index])
            if fence is None:
                index += 1
                continue
            indent = fence.group("indent")
            body_start = index + 1
            end = body_start
            while end < len(lines) and lines[end].strip() != "```":
                end += 1
            body = [line[len(indent) :] if line.startswith(indent) else line.lstrip() for line in lines[body_start:end]]
            document: list[str] = []
            document_line = body_start  # the fence, 1-based
            for offset, line in enumerate([*body, "---"]):
                if line.strip() == "---":
                    text = "\n".join(document) + "\n"
                    first = next((x for x in document if x.strip() and not x.lstrip().startswith("#")), "")
                    if first.startswith("apiVersion:"):
                        found.append((page.relative_to(base).as_posix(), document_line, text))
                    document = []
                    document_line = body_start + offset + 1  # the separator, 1-based
                else:
                    document.append(line)
            index = end + 1
    return found


def _issued(expression: ast.expr) -> set[str]:
    """The codes an issue call's first argument can give: a string, or either string of a conditional."""
    if isinstance(expression, ast.Constant) and isinstance(expression.value, str):
        return {expression.value}
    if isinstance(expression, ast.IfExp):
        return _issued(expression.body) | _issued(expression.orelse)
    return set()


def compiler_codes(root: Path = COMPILER) -> set[str]:
    """Every WV-COMP- code the compiler can report.

    It reads the written-out codes of the issue call sites and of full `WV-COMP-` strings, and the tables that hold the
    codes the compiler reports through a variable: the transaction rule codes, the unknown-reference codes, the
    action configuration codes and the message tables. A code reported through a variable that none of these tables
    holds is not found.
    """
    names: set[str] = set()
    full: set[str] = set()
    for path in sorted(root.glob("*.py")):
        tree = ast.parse(path.read_text())
        for node in ast.walk(tree):
            if isinstance(node, ast.Constant) and isinstance(node.value, str) and _FULL_CODE.match(node.value):
                full.add(node.value)
            if (
                path.name != PARSER.name
                and isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and node.func.attr == "issue"
                and node.args
            ):
                names |= _issued(node.args[0])
    names |= set(transactions.RULE_CODES.values())
    names |= set(analyzer.UNKNOWN_REFERENCE_CODES.values()) | {analyzer.UNKNOWN_RESOURCE}
    names |= set(ACTION_CONFIG_CODES)
    names |= set(agents.MESSAGES) | set(calls.CALL_MESSAGES)
    names |= {ERROR_REPORTED_AS.get(key, key) for key in step_errors.ERROR_MESSAGES}
    return full | {"WV-COMP-" + name for name in names}


def _docs_text() -> str:
    return "\n".join(page.read_text() for page in sorted(DOCS.rglob("*.md")))


def test_the_steps_table_lists_every_step_kind():
    assert sorted(table_column(CONTRACTS, "## Steps")) == sorted(k.kind for k in language_manifest().step_kinds)


def test_the_versions_table_lists_every_language_feature():
    assert "## Language versions and features" in CONTRACTS.read_text().splitlines()
    assert table_column(CONTRACTS, "## Language versions and features") == sorted(LANGUAGE_FEATURES)


_MANIFEST = language_manifest()


@pytest.mark.parametrize(
    "name",
    sorted(
        {entry.name for entry in _MANIFEST.operators}
        | {entry.name for entry in _MANIFEST.workflow_fields}
        | set(UNDO_FIELDS)
        | set(ERROR_FIELDS)
    ),
)
def test_every_operator_and_field_is_named(name):
    assert re.search(rf"`{re.escape(name)}[`:]", CONTRACTS.read_text()), name


@pytest.mark.parametrize("code", sorted(compiler_codes()))
def test_every_compiler_code_is_documented(code):
    # A whole code only: WV-COMP-UNKNOWN_CONNECTOR mustn't pass because WV-COMP-UNKNOWN_CONNECTOR_ACTION is named.
    if not re.search(re.escape(code) + r"(?![A-Z0-9_])", _docs_text()):
        pytest.fail(f"{code} is named on no page under docs/")


def test_the_docs_hold_complete_definitions_to_validate():
    # 13 complete definitions today; a path or fence change that finds none would skip the check below silently.
    assert len(fenced_definitions()) >= 13


def test_a_complete_definition_may_start_with_comments(tmp_path):
    page = tmp_path / "docs" / "page.md"
    page.parent.mkdir()
    page.write_text("```yaml\n# a comment\n\napiVersion: weave/v1alpha1\nkind: Workflow\n```\n")
    assert [(line, text.splitlines()[-1]) for _, line, text in fenced_definitions(page.parent, base=tmp_path)] == [
        (1, "kind: Workflow")
    ]


@pytest.mark.parametrize(
    "page,line,text", [pytest.param(*entry, id=f"{entry[0]}:{entry[1]}") for entry in fenced_definitions()]
)
def test_every_complete_definition_in_the_docs_validates(page, line, text):
    result = validate_authoring(text, format="yaml", filename=f"{page}:{line}")
    assert [d.code for d in result.diagnostics if d.severity == "error"] == []
