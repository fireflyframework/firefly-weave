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

"""Drafts are checked in a worker thread beside other requests, and a page or an export shares one total of time."""

import asyncio
import threading
from collections.abc import Awaitable, Callable
from functools import partial
from typing import Any
from uuid import uuid4

import pytest
import test_definitions
from httpx import Response

from firefly_weave.compiler import admission
from firefly_weave.compiler.schema_profile import SchemaLimits

pytestmark = pytest.mark.integration
author = test_definitions.author
publication_request = test_definitions.publication_request
store_revision = test_definitions.store_revision
work = test_definitions.work


def costly() -> dict[str, Any]:
    """A draft that an earlier platform stored: reading it takes seconds, far past the short total these tests set."""
    schema = {"patternProperties": {chr(0x4E00 + index): True for index in range(1100)}}
    return {
        "apiVersion": "weave/v1alpha1",
        "kind": "DecisionTable",
        "metadata": {"name": "rules", "version": "1.0.0"},
        "spec": {
            "outputSchema": schema,
            "hitPolicy": "first",
            "rules": [{"output": {"literal": {"k": rule}}} for rule in range(600)],
        },
    }


@pytest.fixture
def short_total(monkeypatch):
    """Half a second of CPU for the checks of one definition, so the costly draft reaches it."""
    monkeypatch.setattr(admission, "SchemaLimits", partial(SchemaLimits, max_compile_cpu_seconds=0.5))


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


@pytest.mark.parametrize("path", ["", "/export"])
async def test_a_draft_is_read_beside_another_request(answered, author, headers, project_url, path):
    url = f"{project_url}/drafts/{uuid4()}"
    assert (await author[0].put(url, headers=headers, json={"document": {"stage": 1}})).status_code == 201
    read, meanwhile, threads = await answered(
        lambda: author[0].get(url + path, headers=headers),
        lambda: author[0].get(f"{project_url}/drafts/{uuid4()}", headers=headers),
    )
    assert (read.status_code, meanwhile.status_code) == (200, 404), (read.text, meanwhile.text)
    assert set(threads) == {"weave-pure"}


async def test_a_page_of_drafts_is_read_beside_another_request(answered, author, headers, project_url):
    for stage in range(2):
        url = f"{project_url}/drafts/{uuid4()}"
        assert (await author[0].put(url, headers=headers, json={"document": {"stage": stage}})).status_code == 201
    listed, meanwhile, threads = await answered(
        lambda: author[0].get(project_url + "/drafts", headers=headers),
        lambda: author[0].get(f"{project_url}/drafts/{uuid4()}", headers=headers),
    )
    assert (listed.status_code, meanwhile.status_code) == (200, 404), (listed.text, meanwhile.text)
    assert sorted(item["document"]["stage"] for item in listed.json()["items"]) == [0, 1]
    assert set(threads) == {"weave-pure"}


async def test_the_drafts_of_a_page_after_its_total_are_unavailable(
    author, headers, project_url, access_db, short_total
):
    first, reaching, after = sorted(uuid4() for _ in range(3))
    await store_revision(access_db, author[2], first, 1, {"stage": 1})
    await store_revision(access_db, author[2], reaching, 1, costly())
    await store_revision(access_db, author[2], after, 1, {"stage": 3})
    listed = await author[0].get(project_url + "/drafts", headers=headers)
    assert listed.status_code == 200, listed.text
    assert [(item["id"], item.get("unavailable"), item.get("document")) for item in listed.json()["items"]] == [
        (str(first), None, {"stage": 1}),
        (str(reaching), True, None),
        (str(after), True, None),
    ]
    # A page that starts after it reads that draft with a total of its own.
    later = await author[0].get(f"{project_url}/drafts?cursor={reaching}", headers=headers)
    assert [(item["id"], item.get("document")) for item in later.json()["items"]] == [(str(after), {"stage": 3})]


async def test_the_older_revisions_of_an_export_after_its_total_are_unavailable(
    author, headers, project_url, access_db, short_total
):
    identifier = uuid4()
    url = f"{project_url}/drafts/{identifier}"
    for revision, document in ((1, {"stage": 1}), (2, costly()), (3, {"stage": 3})):
        await store_revision(access_db, author[2], identifier, revision, document)
    exported = await author[0].get(url + "/export", headers=headers)
    assert exported.status_code == 200, exported.text
    assert [
        (revision["revision"], revision.get("unavailable"), revision.get("document"))
        for revision in exported.json()["revisions"]
    ] == [(3, None, {"stage": 3}), (2, True, None), (1, True, None)]
    read = await author[0].get(url, headers=headers)
    assert (read.status_code, read.json()["document"]) == (200, {"stage": 3})


async def test_an_export_whose_newest_revision_cant_be_read_reads_no_older_one(
    author, headers, project_url, access_db, work
):
    identifier = uuid4()
    for revision, document in ((1, {"stage": 1}), (2, {"stage": 2}), (3, test_definitions.REFUSED)):
        await store_revision(access_db, author[2], identifier, revision, document)
    exported = await author[0].get(f"{project_url}/drafts/{identifier}/export", headers=headers)
    assert (exported.status_code, exported.json()["code"]) == (409, "WV-LEGACY-UNAVAILABLE"), exported.text
    assert exported.json()["result"]["revision"] == 3
    # The answer comes from the newest revision alone.
    assert work[1] == [test_definitions.REFUSED]


@pytest.mark.parametrize("path", ["", "/{id}", "/{id}/export", "replay"])
async def test_a_published_definition_is_imported_in_a_worker_thread(
    author, headers, project_url, publication_request, monkeypatch, path
):
    from held_checks import held

    from firefly_weave.definitions import service

    published = await test_definitions.publish(author, headers, project_url, publication_request)
    assert published.status_code == 201, published.text
    if path == "replay":
        request = lambda: test_definitions.publish(author, headers, project_url, publication_request)  # noqa: E731
    else:
        url = project_url + "/workflows" + path.format(id=published.json()["id"])
        request = lambda: author[0].get(url, headers=headers)  # noqa: E731
    answered, threads, meanwhile = await held(
        monkeypatch,
        service,
        "import_artifact",
        request,
        lambda: author[0].get(f"{project_url}/drafts/{uuid4()}", headers=headers),
    )
    assert (answered.status_code, meanwhile.status_code) == (201 if path == "replay" else 200, 404), answered.text
    assert threads and set(threads) == {"weave-pure"}
