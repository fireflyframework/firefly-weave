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

"""Hold one check of a service until the test has done something else meanwhile, and record its threads."""

import asyncio
import threading
from collections.abc import Awaitable, Callable
from typing import Any


async def held(
    monkeypatch: Any,
    module: Any,
    name: str,
    call: Callable[[], Awaitable[Any]],
    meanwhile: Callable[[], Awaitable[Any]] | None = None,
    threads: list[str] | None = None,
) -> tuple[Any, list[str], Any]:
    """Run ``call`` while ``module.name`` waits for ``meanwhile`` to end; its result, the check's threads and theirs.

    The threads are also added to ``threads``, so a call that raises still shows where its check ran.

    The check waits in its own thread only when it runs in a worker: on the event loop it would stop the loop, the wait
    would end the call with an error, and the call would be done before ``meanwhile`` ran.
    """
    checking, served, real = threading.Event(), threading.Event(), getattr(module, name)
    threads = [] if threads is None else threads

    def check(*args: Any, **options: Any) -> Any:
        threads.append(threading.current_thread().name)
        checking.set()
        assert served.wait(20), "the check was not released"
        return real(*args, **options)

    monkeypatch.setattr(module, name, check)
    try:
        pending = asyncio.ensure_future(call())
        assert await asyncio.to_thread(checking.wait, 20)
        other = await meanwhile() if meanwhile is not None else None
        assert not pending.done()
        served.set()
        return await pending, threads, other
    finally:
        served.set()
        monkeypatch.setattr(module, name, real)
