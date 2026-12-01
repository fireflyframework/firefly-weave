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

"""A connector checks its payloads in a worker thread; a check refused for capacity ran nothing.

``capacity_rejected`` also matches ComputedTooLong, which has the same 429 code: a request whose limited pure calls
used up their time. It can't reach these checks today. They run without ``limited``, so only the lease of a debug
session would time them, and a debug session runs no connector. If one did, ``check_output`` would check again until
the deadline, and ``check_input`` would report a transient failure for computation that takes as long when tried
again.
"""

import asyncio
from collections.abc import Callable

from firefly_weave.contracts.connectors import ConnectorFailure
from firefly_weave.definitions.models import capacity_rejected
from firefly_weave.operations.execution import execute_pure

# The SDK's copy, not operations.loop_health's: that module loads the server settings, and the agentic worker imports
# the HTTP connector in an environment without the server's dependencies.
from firefly_weave.sdk._retry import raise_if_cancelled


async def check_input[Result](check: Callable[[], Result]) -> Result:
    """Run the check of a call's input, before the call sends anything.

    Refused for capacity, the check ran nothing and the call sent nothing, so the attempt fails as a transient
    failure that did not start, which may be tried again. It is neither a fault of the input nor a failure whose
    effect is unknown.
    """
    try:
        return await execute_pure(check)
    except Exception as error:
        if capacity_rejected(error):
            raise ConnectorFailure("TRANSIENT", "not_started") from None
        raise


async def check_output[Result](check: Callable[[], Result]) -> Result:
    """Run the check of what a sent request got back; the request is never sent again.

    Refused for capacity, the check ran nothing, so it runs again after a short pause, until a slot frees. The caller
    runs it inside the attempt's deadline: if the deadline passes first, the attempt ends as one that timed out after
    it sent its request. Only that cancellation ends the loop, so an error that hid it still ends the loop, before the
    pause, as the cancellation it hid.
    """
    retry = 0
    while True:
        try:
            return await execute_pure(check)
        except Exception as error:
            raise_if_cancelled(error)
            if not capacity_rejected(error):
                raise
        await asyncio.sleep(min(0.05 * 2 ** min(retry, 3), 0.25))
        retry += 1
