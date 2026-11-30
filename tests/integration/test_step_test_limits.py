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


async def test_a_start_waits_for_the_same_persons_start_in_progress_and_counts_it(step_tests, monkeypatch):
    """A start that holds the project longer than its lock's 250 ms wait still meets the next one: they queue."""
    for click in range(3):
        await step_tests.start(step_tests.tester, key=f"click-{click}")
    held, release = asyncio.Event(), asyncio.Event()
    admit = step_tests.service.admit

    async def hold_first(*args, **options):
        admitted = await admit(*args, **options)
        if not held.is_set():
            held.set()
            await release.wait()
        return admitted

    monkeypatch.setattr(step_tests.service, "admit", hold_first)
    first = asyncio.create_task(step_tests.start(step_tests.tester, key="held"))
    await held.wait()
    second = asyncio.create_task(step_tests.start(step_tests.tester, key="next"))
    waiting = (
        "SELECT count(*) FROM pg_stat_activity"
        " WHERE wait_event_type='Lock' AND wait_event='advisory' AND datname = current_database()"
    )
    # Until the second start waits on a lock in this test's database, for at most 10 s.
    deadline = asyncio.get_running_loop().time() + 10
    while not await step_tests.scalar(waiting):
        assert not second.done(), second
        assert asyncio.get_running_loop().time() < deadline, "the second start never waited on a lock"
        await asyncio.sleep(0.01)
    # Three times the project lock's wait: a start that only met there has been refused for capacity by now.
    await asyncio.wait({second}, timeout=0.75)
    release.set()
    accepted = await first
    with pytest.raises(CatalogError) as busy:
        await second
    assert accepted.status == "running"
    assert (busy.value.status, busy.value.code) == (429, "WV-STEPTEST-BUSY")
    assert await step_tests.scalar("SELECT count(*) FROM test_activation_details") == 4
