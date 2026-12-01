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

"""The reviewed Semgrep findings accept exactly the findings they were reviewed for, and no new one."""

import runpy
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
FORMATTED_SQL = "python.lang.security.audit.formatted-sql-query.formatted-sql-query"
RAW_SQL = "python.sqlalchemy.security.sqlalchemy-execute-raw-query.sqlalchemy-execute-raw-query"
# The SQL findings Semgrep's p/default rules report in the migrations, as its JSON report gives them: the rule, the
# path, and the span's start and end as (line, column), 1-based with the end column exclusive. An applied migration
# never changes, so neither do these spans.
MIGRATION_SQL_FINDINGS = tuple(
    (rule, path, (line, 9), (line, end))
    for path, spans in (
        ("migrations/versions/0001_access.py", ((84, 69), (85, 68), (86, 102))),
        ("migrations/versions/0004_definitions.py", ((69, 69), (70, 68), (71, 106), (72, 67))),
    )
    for line, end in spans
    for rule in (FORMATTED_SQL, RAW_SQL)
)
DEFINITIONS = "migrations/versions/0004_definitions.py"
# The last statement of the definitions migration's upgrade, after the reviewed loop.
SCHEMA_VERSION = "    op.execute(\"UPDATE weave_schema_version SET version='0004_definitions'\")"


def reviews():
    return runpy.run_path(str(ROOT / "scripts/security_corpus.py"))["REVIEWED_DISPOSITIONS"]


def position(text, offset):
    """The 1-based (line, column) of a character offset in a text."""
    return text.count("\n", 0, offset) + 1, offset - text.rfind("\n", 0, offset)


def review_of(finding, text, reviewed):
    """The review that accepts a Semgrep finding in a file's text, by the scan's rule, or None: the review names the
    finding's rule and path, its context occurs exactly once in the text, and one of its expressions sits at exactly
    the finding's span inside that context."""
    rule, path, start, end = finding
    for review in reviewed:
        if (review["rule"], review["path"]) != (rule, path) or text.count(review["context"]) != 1:
            continue
        for expression in review["expressions"]:
            if expression in review["context"]:
                offset = text.index(review["context"]) + review["context"].index(expression)
                if (position(text, offset), position(text, offset + len(expression))) == (start, end):
                    return review
    return None


def test_each_sql_finding_semgrep_reports_in_the_migrations_is_reviewed():
    reviewed = reviews()
    for finding in MIGRATION_SQL_FINDINGS:
        text = (ROOT / finding[1]).read_text(encoding="utf-8")
        assert review_of(finding, text, reviewed), finding


@pytest.mark.parametrize("rule", (FORMATTED_SQL, RAW_SQL))
def test_a_new_statement_in_a_reviewed_migration_is_a_new_finding(rule):
    reviewed = reviews()
    text = (ROOT / DEFINITIONS).read_text(encoding="utf-8")
    statement = 'op.execute(f"DROP TABLE {name}")'
    added = text.replace(SCHEMA_VERSION, f"    {statement}\n{SCHEMA_VERSION}")
    line = text[: text.index(SCHEMA_VERSION)].count("\n") + 1

    assert review_of((rule, DEFINITIONS, (line, 5), (line, 5 + len(statement))), added, reviewed) is None
    # The reviewed statements before it keep their review.
    assert review_of((rule, DEFINITIONS, (69, 9), (69, 69)), added, reviewed)


@pytest.mark.parametrize("rule", (FORMATTED_SQL, RAW_SQL))
def test_an_edit_to_the_reviewed_loop_makes_its_findings_new_again(rule):
    # The review holds because the loop reads table names from a fixed tuple, once: a name from anywhere else in that
    # tuple, or a second copy of the loop, is code nobody reviewed.
    reviewed = reviews()
    text = (ROOT / DEFINITIONS).read_text(encoding="utf-8")
    finding = (rule, DEFINITIONS, (69, 9), (69, 69))
    widened = text.replace('        "mutation_idempotency",\n', '        "mutation_idempotency",\n        name,\n')
    loop = text[text.index("    for table in (") : text.index(SCHEMA_VERSION)]
    copied = text.replace(SCHEMA_VERSION, loop + SCHEMA_VERSION)

    assert review_of(finding, text, reviewed)
    assert widened != text
    # The added name moves the statement one line down.
    assert review_of((rule, DEFINITIONS, (70, 9), (70, 69)), widened, reviewed) is None
    assert review_of(finding, copied, reviewed) is None
