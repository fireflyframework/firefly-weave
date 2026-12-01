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

"""Connector modules import without SQLAlchemy, as the agentic worker loads them.

The agentic worker installs firefly-weave without the server's database stack and imports the HTTP connector. A
connector module that reaches server code (the settings, persistence, operations health checks) pulls SQLAlchemy in
and stops the worker at import, while every test run with all extras installed still passes. Each check starts a
fresh interpreter that refuses SQLAlchemy, because this process has usually imported it already.
"""

import json
import pkgutil
import subprocess
import sys

import firefly_weave.connectors as package

# Connector modules that run only on the server, where SQLAlchemy is installed: they reach persistence or the access
# repositories. Every other module under firefly_weave.connectors, new ones included, must import without it.
SERVER_ONLY = frozenset(
    f"{package.__name__}.{name}" for name in ("dispatcher", "execution", "teams", "telegram", "whatsapp")
)

# Refuses SQLAlchemy, imports each module named on the command line, and prints the refused ones with the module
# whose import failed.
PROBE = """
import importlib
import importlib.abc
import json
import sys


class NoSqlAlchemy(importlib.abc.MetaPathFinder):
    def find_spec(self, name, path, target=None):
        if name == "sqlalchemy" or name.startswith("sqlalchemy."):
            raise ModuleNotFoundError(f"{name} is not installed in the agentic worker", name=name)
        return None


sys.meta_path.insert(0, NoSqlAlchemy())
refused = {}
for module in sys.argv[1:]:
    try:
        importlib.import_module(module)
    except ImportError as error:
        refused[module] = error.name
print(json.dumps(refused))
"""


def connector_modules() -> list[str]:
    return sorted(module.name for module in pkgutil.iter_modules(package.__path__, f"{package.__name__}."))


def refused_without_sqlalchemy(modules: list[str]) -> dict[str, str]:
    done = subprocess.run(
        [sys.executable, "-c", PROBE, *modules], capture_output=True, text=True, timeout=120, check=True
    )
    refused: dict[str, str] = json.loads(done.stdout)
    return refused


def test_every_connector_module_but_the_server_ones_imports_without_sqlalchemy() -> None:
    worker_safe = [module for module in connector_modules() if module not in SERVER_ONLY]

    assert {f"{package.__name__}.http", f"{package.__name__}.checks"} <= set(worker_safe)
    assert refused_without_sqlalchemy([package.__name__, *worker_safe]) == {}


def test_each_server_only_connector_module_still_needs_sqlalchemy() -> None:
    # A module listed here that no longer needs SQLAlchemy belongs with the others, under the import check above.
    assert set(connector_modules()) >= SERVER_ONLY
    refused = refused_without_sqlalchemy(sorted(SERVER_ONLY))

    assert sorted(refused) == sorted(SERVER_ONLY)
    assert all(missing.partition(".")[0] == "sqlalchemy" for missing in refused.values())
