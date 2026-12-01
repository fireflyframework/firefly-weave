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


def admissions(monkeypatch):
    """How many starts got past the limit to their checks, and the most that were in their checks at once."""
    from firefly_weave.step_tests.service import StepTestService

    seen = {"reached": 0, "now": 0, "peak": 0}
    real = StepTestService.admit

    async def counted(self, *args, **kwargs):
        seen["reached"] += 1
        seen["now"] += 1
        seen["peak"] = max(seen["peak"], seen["now"])
        try:
            return await real(self, *args, **kwargs)
        finally:
            seen["now"] -= 1

    monkeypatch.setattr(StepTestService, "admit", counted)
    return seen


def codes(results) -> list[str]:
    return [getattr(result, "code", type(result).__name__) for result in results]


async def test_a_burst_of_starts_checks_a_few_at_once_and_the_rest_wait(step_tests, monkeypatch):
    from firefly_weave.step_tests.admission import MAX_IN_FLIGHT, MAX_PER_MINUTE

    seen = admissions(monkeypatch)
    missing = step_tests.request(step_id="nowhere")
    results = await asyncio.gather(
        *(step_tests.start(step_tests.tester, missing, key=f"burst-{index}") for index in range(40)),
        return_exceptions=True,
    )
    answered = codes(results)
    assert seen["peak"] <= MAX_IN_FLIGHT and seen["reached"] <= MAX_PER_MINUTE, seen
    assert answered.count("WV-NOT-FOUND") == seen["reached"]
    assert answered.count("WV-STEPTEST-BUSY") == 40 - seen["reached"], answered
    assert await step_tests.nothing_written()


async def test_concurrent_starts_reach_their_checks_at_most_a_minutes_worth_of_times(step_tests, monkeypatch):
    from firefly_weave.step_tests.admission import MAX_PER_MINUTE

    seen = admissions(monkeypatch)
    missing = step_tests.request(step_id="nowhere")
    answered: list[str] = []
    for batch in range(10):
        answered += codes(
            await asyncio.gather(
                *(step_tests.start(step_tests.tester, missing, key=f"batch-{batch}-{index}") for index in range(4)),
                return_exceptions=True,
            )
        )
    assert seen["reached"] == MAX_PER_MINUTE
    assert (answered.count("WV-NOT-FOUND"), answered.count("WV-STEPTEST-BUSY")) == (MAX_PER_MINUTE, 10)


async def test_concurrent_starts_with_one_key_each_count_toward_the_minute(step_tests):
    from firefly_weave.step_tests.admission import MAX_PER_MINUTE

    # Each start compiles before it finds another's answer, so each counts, though only one writes.
    await asyncio.gather(*(step_tests.start(step_tests.tester, key="same") for _ in range(4)), return_exceptions=True)
    admitted = 0
    for index in range(MAX_PER_MINUTE + 1):
        with pytest.raises(CatalogError) as refused:
            await step_tests.start(step_tests.tester, step_tests.request(step_id="nowhere"), key=f"miss-{index}")
        if refused.value.code == "WV-STEPTEST-BUSY":
            break
        admitted += 1
    assert admitted == MAX_PER_MINUTE - 4
    assert await step_tests.scalar("SELECT count(*) FROM test_activation_details") == 1


async def test_a_start_that_fails_with_any_error_counts_toward_the_minute(step_tests, monkeypatch):
    from firefly_weave.runtime.capacity import RuntimeCapacityError
    from firefly_weave.step_tests import admission, service

    monkeypatch.setattr(admission, "MAX_PER_MINUTE", 2)

    def exhausted(*args, **kwargs):
        raise RuntimeCapacityError()

    monkeypatch.setattr(service, "compile_source", exhausted)
    for click in range(2):
        with pytest.raises(CatalogError) as exhausted_error:
            await step_tests.start(step_tests.tester, key=f"exhausted-{click}")
        assert exhausted_error.value.code == "WV-RUNTIME-LIMIT"
    with pytest.raises(CatalogError) as busy:
        await step_tests.start(step_tests.tester, key="after")
    assert (busy.value.status, busy.value.code) == (429, "WV-STEPTEST-BUSY")
    assert await step_tests.nothing_written()


async def test_a_start_waits_for_the_same_persons_start_in_progress_and_counts_it(step_tests, monkeypatch):
    """A start that holds the project longer than its lock's 250 ms wait still meets the next one: they queue."""
    for click in range(3):
        await step_tests.start(step_tests.tester, key=f"click-{click}")
    held, release = asyncio.Event(), asyncio.Event()
    # The limit's last check runs in the transaction that writes the start, while it holds the project's lock.
    limit = step_tests.service._limit

    async def hold_first(*args, **options):
        await limit(*args, **options)
        if not held.is_set():
            held.set()
            await release.wait()

    monkeypatch.setattr(step_tests.service, "_limit", hold_first)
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
