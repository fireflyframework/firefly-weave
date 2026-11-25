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

"""A secret is resolved for its scope and handle, and never to a blank value."""

from uuid import uuid4

import pytest

from firefly_weave.connections.secrets import (
    EnvironmentSecretProvider,
    MountedFileSecretProvider,
    ScopedSecrets,
    SecretGrant,
    SecretUnavailable,
)
from firefly_weave.contracts.access import Scope
from firefly_weave.contracts.connectors import ResolvedSecret

SCOPE = Scope(tenant_id=uuid4(), project_id=uuid4(), environment_id=uuid4())
VARIABLE = "WEAVE_CONNECTION_SECRET_TEST"


def secrets(provider, locator):
    return ScopedSecrets({"p": provider}, (SecretGrant(SCOPE, "handle", "p", locator),))


@pytest.fixture(params=["env", "file", "other"])
def resolve(request, monkeypatch, tmp_path):
    """Resolve a handle whose provider holds a value."""

    def call(value):
        if request.param == "env":
            monkeypatch.setenv(VARIABLE, value)
            held = secrets(EnvironmentSecretProvider(), VARIABLE)
        elif request.param == "file":
            root = tmp_path.resolve()
            (root / "held").write_bytes(value.encode())
            held = secrets(MountedFileSecretProvider(root), "held")
        else:

            class Provider:
                def resolve(self, handle):
                    return ResolvedSecret(value=value)

            held = secrets(Provider(), "held")
        return held.resolve(SCOPE, "handle")

    return call


def test_a_blank_value_is_an_unavailable_secret(resolve):
    for value in ("", " ", "\n", "\t \r\n"):
        with pytest.raises(SecretUnavailable):
            resolve(value)
    # Every other value is the secret as it is, with the space around it.
    assert resolve(" key\n").value == " key\n"
