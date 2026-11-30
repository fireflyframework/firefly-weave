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

"""Drafts are checked in a worker thread beside other requests."""

import asyncio
import threading
from collections.abc import Awaitable, Callable
from typing import Any
from uuid import uuid4

import pytest
import test_definitions
from httpx import Response

from firefly_weave.compiler import admission

pytestmark = pytest.mark.integration
author = test_definitions.author
store_revision = test_definitions.store_revision


@pytest.fixture
def answered(monkeypatch):
    """Send a request whose draft check waits until another request was answered."""

    async def send(
        request: Callable[[], Awaitable[Response]], other: Callable[[], Awaitable[Response]]
    ) -> tuple[Response, Response, list[str]]:
        checking, served, real = threading.Event(), threading.Event(), admission.admit_authoring
        threads: list[str] = []

        def check(*args: Any, **options: Any) -> Any:
            threads.append(threading.current_thread().name)
            checking.set()
            assert served.wait(20), "the check was not released"
            return real(*args, **options)

        monkeypatch.setattr(admission, "admit_authoring", check)
        pending = asyncio.ensure_future(request())
        assert await asyncio.to_thread(checking.wait, 20)
        meanwhile = await other()
        assert not pending.done()
        served.set()
        first = await pending
        monkeypatch.setattr(admission, "admit_authoring", real)
        return first, meanwhile, threads

    return send


async def test_a_draft_is_saved_beside_another_request(answered, author, headers, project_url):
    url = f"{project_url}/drafts/{uuid4()}"
    saved, meanwhile, threads = await answered(
        lambda: author[0].put(url, headers=headers, json={"document": {"stage": 1}}),
        lambda: author[0].get(f"{project_url}/drafts/{uuid4()}", headers=headers),
    )
    assert (saved.status_code, meanwhile.status_code) == (201, 404), (saved.text, meanwhile.text)
    assert set(threads) == {"weave-pure"}
    read = await author[0].get(url, headers=headers)
    assert (read.status_code, read.json()["document"]) == (200, {"stage": 1})
