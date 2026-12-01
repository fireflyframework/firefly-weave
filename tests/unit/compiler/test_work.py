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

"""A computation nobody waits for ends without a result, through every handler of its own errors."""

from contextvars import copy_context

import pytest

from firefly_weave.compiler.work import ExecutionAbandoned, abandoned, stop_if_abandoned


def asked(answer):
    context = copy_context()
    context.run(abandoned.set, answer)
    return context.run(stop_if_abandoned)


def test_only_a_computation_nobody_waits_for_stops():
    # Nothing to ask, and somebody still waits: the computation goes on.
    stop_if_abandoned()
    asked(lambda: False)
    with pytest.raises(ExecutionAbandoned) as stopped:
        asked(lambda: True)
    # The kernel reads these as failures of a step, and replay as failures of an event.
    assert not isinstance(stopped.value, (ValueError, KeyError, OverflowError))
