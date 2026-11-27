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
"""Refused step test starts count toward the per-minute limit in the process that refused them, within bounds."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from firefly_weave.definitions.models import CatalogError
from firefly_weave.step_tests.admission import MAX_IN_FLIGHT, MAX_PER_MINUTE, RefusalWindow, busy_refusal

NOW = datetime(2026, 11, 26, 9, 0, tzinfo=UTC)


def test_refusals_of_the_last_minute_count_and_older_ones_leave():
    window, person, environment = RefusalWindow(), uuid4(), uuid4()
    window.record(person, environment, NOW - timedelta(seconds=61))
    window.record(person, environment, NOW - timedelta(seconds=30))
    window.record(person, environment, NOW)
    assert window.recent(person, environment, NOW) == [NOW - timedelta(seconds=30), NOW]
    assert window.recent(uuid4(), environment, NOW) == [] and window.recent(person, uuid4(), NOW) == []


def test_a_minute_of_refusals_makes_the_next_start_wait():
    window, person, environment = RefusalWindow(), uuid4(), uuid4()
    for second in range(MAX_PER_MINUTE):
        window.record(person, environment, NOW - timedelta(seconds=second))
    busy = busy_refusal([], window.recent(person, environment, NOW), NOW)
    assert busy is not None and (busy.status, busy.code) == (429, "WV-STEPTEST-BUSY")
    assert busy.retry_after == 31


def test_a_person_keeps_at_most_a_limits_worth_of_refusals():
    window, person, environment = RefusalWindow(), uuid4(), uuid4()
    for index in range(10_000):
        window.record(person, environment, NOW + timedelta(microseconds=index))
    assert len(window.recent(person, environment, NOW + timedelta(seconds=1))) == MAX_PER_MINUTE


def test_the_window_keeps_at_most_its_number_of_people_dropping_the_longest_quiet():
    window = RefusalWindow(people=3)
    environment = uuid4()
    people = [uuid4() for _ in range(5)]
    for index, person in enumerate(people):
        window.record(person, environment, NOW + timedelta(seconds=index))
    later = NOW + timedelta(seconds=10)
    assert [len(window.recent(person, environment, later)) for person in people] == [0, 0, 1, 1, 1]


def test_a_reservation_counts_until_it_is_settled_and_only_a_refused_one_stays():
    window, person, environment = RefusalWindow(), uuid4(), uuid4()
    started = [NOW - timedelta(seconds=second) for second in range(MAX_PER_MINUTE - 2)]
    accepted = window.reserve(person, environment, NOW, [], started)
    refused = window.reserve(person, environment, NOW, [], started)
    with pytest.raises(CatalogError) as busy:
        window.reserve(person, environment, NOW, [], started)
    assert (busy.value.status, busy.value.code) == (429, "WV-STEPTEST-BUSY")
    accepted.release()
    refused.refuse()
    refused.release()
    assert window.recent(person, environment, NOW) == [NOW]
    window.reserve(person, environment, NOW, [], started[:-1])


def test_a_person_has_at_most_a_few_reservations_at_once_and_others_are_not_held_back():
    window, person, environment = RefusalWindow(), uuid4(), uuid4()
    held = [window.reserve(person, environment, NOW, [], []) for _ in range(MAX_IN_FLIGHT)]
    with pytest.raises(CatalogError) as busy:
        window.reserve(person, environment, NOW, [], [])
    assert (busy.value.status, busy.value.code, busy.value.retry_after) == (429, "WV-STEPTEST-BUSY", 1)
    window.reserve(uuid4(), environment, NOW, [], [])
    window.reserve(person, uuid4(), NOW, [], [])
    held[0].release()
    window.reserve(person, environment, NOW, [], [])
    assert window.recent(person, environment, NOW) == []
