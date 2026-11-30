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

"""A project's catalog is read from the database in the request and built from its documents in a worker thread."""

import asyncio
import threading
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest

from firefly_weave.compiler.catalog import CatalogSnapshot, FrozenDocument
from firefly_weave.contracts.access import Scope
from firefly_weave.definitions import repository as definitions
from firefly_weave.definitions.models import CatalogError

DOCUMENTS = [
    {"kind": "Schema", "name": "order", "version": "1.0.0", "document": {"type": "object"}},
    {"kind": "Schema", "name": "line", "version": "2.0.0", "document": {"type": "integer"}},
]


class Session:
    """The two reads of a catalog: the count and size of the project's definitions, then their documents."""

    def __init__(self, rows: list[dict[str, Any]], count: int | None = None) -> None:
        self.rows, self.count = rows, len(rows) if count is None else count
        self.reads: list[str] = []

    async def execute(self, statement: Any, values: dict[str, Any]) -> Any:
        sql = str(statement)
        self.reads.append(threading.current_thread().name)
        if "count(*)" in sql:
            return SimpleNamespace(one=lambda: (self.count, 10))
        return SimpleNamespace(mappings=lambda: [dict(row) for row in self.rows])


def repository(session: Session) -> definitions.DefinitionRepository:
    scope = Scope(tenant_id=uuid4(), project_id=uuid4())
    return definitions.DefinitionRepository(SimpleNamespace(scope=scope, session=session))  # type: ignore[arg-type]


@pytest.fixture
def built(monkeypatch) -> list[str]:
    """The thread that reads each document into the catalog."""
    threads: list[str] = []
    real = FrozenDocument.from_value

    class Recorded:
        @staticmethod
        def from_value(value: Any) -> FrozenDocument:
            threads.append(threading.current_thread().name)
            return real(value)

    monkeypatch.setattr(definitions, "FrozenDocument", Recorded)
    return threads


async def test_a_catalog_is_built_in_a_worker_thread_after_its_reads(built):
    session = Session(DOCUMENTS)
    catalog = await repository(session).snapshot(CatalogSnapshot.empty())
    assert session.reads == ["MainThread", "MainThread"]
    assert built == ["weave-pure", "weave-pure"]
    assert catalog.resolve("Schema", "order@1.0.0").definition.value == {"type": "object"}
    assert catalog.resolve("Schema", "line@2.0.0").definition.value == {"type": "integer"}


async def test_a_catalog_beside_another_task_of_the_process(monkeypatch):
    building, served = threading.Event(), threading.Event()
    real = FrozenDocument.from_value

    class Held:
        @staticmethod
        def from_value(value: Any) -> FrozenDocument:
            building.set()
            assert served.wait(5), "the catalog was not released"
            return real(value)

    monkeypatch.setattr(definitions, "FrozenDocument", Held)
    pending = asyncio.create_task(repository(Session(DOCUMENTS[:1])).snapshot(CatalogSnapshot.empty()))
    assert await asyncio.to_thread(building.wait, 5)
    assert not pending.done()
    served.set()
    assert (await pending).resolve("Schema", "order@1.0.0") is not None


async def test_a_catalog_identity_conflict_is_refused_as_before(built):
    conflicting = [DOCUMENTS[0], {**DOCUMENTS[0], "document": {"type": "string"}}]
    with pytest.raises(CatalogError) as refused:
        await repository(Session(conflicting)).snapshot(CatalogSnapshot.empty())
    assert (refused.value.status, refused.value.code) == (409, "WV-CATALOG-CONFLICT")


async def test_a_catalog_over_its_fetch_budget_reads_no_document(built):
    session = Session(DOCUMENTS, count=10_001)
    with pytest.raises(CatalogError) as refused:
        await repository(session).snapshot(CatalogSnapshot.empty())
    assert (refused.value.status, refused.value.code) == (429, "WV-PAGE-LIMIT")
    assert (session.reads, built) == (["MainThread"], [])
