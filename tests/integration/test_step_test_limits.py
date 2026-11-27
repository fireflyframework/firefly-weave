# Copyright 2026 Firefly Software Foundation.
# Author: Firefly Software Foundation
# SPDX-License-Identifier: Apache-2.0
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
"""A person runs at most four step tests at once per environment, counted under a lock so racing starts count."""

import asyncio
from uuid import uuid4

import pytest
from test_step_test_run import make_step_tests

from firefly_weave.definitions.models import CatalogError

pytestmark = pytest.mark.integration


@pytest.fixture
async def step_tests(services, access_db, provisioned, worker_setup, worker_runtime_fixture):
    return await make_step_tests(services, access_db, provisioned, worker_setup, worker_runtime_fixture)


async def test_a_fifth_running_step_test_waits(step_tests):
    for click in range(4):
        await step_tests.start(step_tests.tester, key=f"click-{click}")
    with pytest.raises(CatalogError) as busy:
        await step_tests.start(step_tests.tester, key="click-4")
    assert (busy.value.status, busy.value.code) == (429, "WV-STEPTEST-BUSY")
    assert busy.value.retry_after is not None and busy.value.retry_after >= 1
    assert await step_tests.scalar("SELECT count(*) FROM test_activation_details") == 4


async def test_limits_count_per_person(step_tests):
    for click in range(4):
        await step_tests.start(step_tests.tester, key=f"click-{click}")
    other = await step_tests.person("step_tester", "developer")
    accepted = await step_tests.start(other, key="other-1")
    assert accepted.status == "running"


async def test_two_starts_at_once_count_each_other(step_tests):
    for click in range(3):
        await step_tests.start(step_tests.tester, key=f"click-{click}")
    results = await asyncio.gather(
        step_tests.start(step_tests.tester, key="race-a"),
        step_tests.start(step_tests.tester, key="race-b"),
        return_exceptions=True,
    )
    refused = [result for result in results if isinstance(result, CatalogError)]
    assert len(refused) == 1 and refused[0].code == "WV-STEPTEST-BUSY", results
    assert await step_tests.scalar("SELECT count(*) FROM test_activation_details") == 4


def compiles(monkeypatch, module):
    """Every compile the module runs, with whether its transaction held the project's lock when it ran."""
    import firefly_weave.persistence.uow as uow

    seen: list[bool] = []
    # One entry per open transaction: whether it took the project's lock.
    held: list[bool] = []
    real = module.compile_source
    opened = uow.UnitOfWork.open

    def open_recorded(self, scope, *, mutation=True, admission=True, resource=None):
        context = opened(self, scope, mutation=mutation, admission=admission, resource=resource)

        class Recorded:
            async def __aenter__(self):
                tx = await context.__aenter__()
                held.append(mutation and admission and scope.project_id is not None)
                return tx

            async def __aexit__(self, *error):
                held.pop()
                return await context.__aexit__(*error)

        return Recorded()

    def recorded(*args, **kwargs):
        seen.append(any(held))
        return real(*args, **kwargs)

    monkeypatch.setattr(uow.UnitOfWork, "open", open_recorded)
    monkeypatch.setattr(module, "compile_source", recorded)
    return seen


async def test_a_step_test_compiles_before_it_takes_the_projects_lock(step_tests, monkeypatch):
    from firefly_weave.step_tests import service

    seen = compiles(monkeypatch, service)
    accepted = await step_tests.start(step_tests.tester, key="click-lock")
    assert accepted.status == "running"
    assert seen == [False]


async def test_the_limit_is_checked_before_the_draft_is_read(step_tests):
    for click in range(4):
        await step_tests.start(step_tests.tester, key=f"click-{click}")
    missing = step_tests.request(draft_id=str(uuid4()))
    with pytest.raises(CatalogError) as busy:
        await step_tests.start(step_tests.tester, missing, key="click-missing")
    assert (busy.value.status, busy.value.code) == (429, "WV-STEPTEST-BUSY")


async def test_refused_starts_count_toward_the_minute_and_the_next_waits_before_it_compiles(step_tests, monkeypatch):
    from firefly_weave.step_tests import service

    for click in range(30):
        with pytest.raises(CatalogError) as refused:
            await step_tests.start(step_tests.tester, step_tests.request(step_id="nowhere"), key=f"miss-{click}")
        assert refused.value.code == "WV-NOT-FOUND"
    seen = compiles(monkeypatch, service)
    with pytest.raises(CatalogError) as busy:
        await step_tests.start(step_tests.tester, key="after")
    assert (busy.value.status, busy.value.code) == (429, "WV-STEPTEST-BUSY") and seen == []
    assert await step_tests.scalar("SELECT count(*) FROM test_activation_details") == 0
    # Another person isn't held back by them.
    other = await step_tests.person("step_tester", "developer")
    assert (await step_tests.start(other, key="other")).status == "running"
