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

"""How a computation learns that nobody waits for its result any more.

Asking can only end a computation without a result. It never chooses one, so what is recorded stays the same whoever
asks, however often, and whatever the answer was before.
"""

from collections.abc import Callable
from contextvars import ContextVar


class ExecutionAbandoned(Exception):
    """Nobody waits for this computation, so it ends without a result.

    It is neither a ValueError nor a KernelError, so nothing takes it for a failure of the work it ends.
    """


# None: nobody can leave this computation, so there is nothing to ask.
abandoned: ContextVar[Callable[[], bool] | None] = ContextVar("weave_abandoned", default=None)


def stop_if_abandoned() -> None:
    asked = abandoned.get()
    if asked is not None and asked():
        raise ExecutionAbandoned()
