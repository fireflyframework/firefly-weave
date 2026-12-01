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

"""Build once and export independent locked closures without invoking Docker."""

from __future__ import annotations

import argparse
import contextlib
import hashlib
import json
import os
import sys
import tomllib
from collections.abc import Iterator, Mapping, Sequence
from pathlib import Path
from urllib.parse import unquote, urlsplit

from firefly_weave.operations.log_redaction import SECRET_NAME, redact_text
from firefly_weave.redaction_patterns import PATTERN_SETS, REDACTED
from firefly_weave.sdk.deployment import read_file, real_path, requirements_bytes, run_command

CLOSURES = {
    "base": (),
    "worker": ("worker",),
    "server": ("server",),
    "teams": ("server", "teams"),
    "kafka": ("server", "kafka"),
}
# The most a command may print; its log keeps all of it.
OUTPUT_LIMIT = 4 * 1024 * 1024
# The image context's inputs besides the wheel, by their name there and their path in the source tree.
SOURCES = {
    "Dockerfile": "Dockerfile",
    "worker.Dockerfile": "docker/worker.Dockerfile",
    "image_identity.py": "scripts/image_identity.py",
    "main.py": "examples/worker/main.py",
    "manifest.json": "examples/worker/manifest.json",
    "operations-worker.py": "tests/fixtures/operations-worker/main.py",
    "operations-worker-manifest.json": "tests/fixtures/operations-worker/manifest.json",
    "LICENSE": "LICENSE",
    "NOTICE": "NOTICE",
}
# How many lines of a failed command's log the failure report ends with. The acceptance harness shows the last 40
# lines of the error output in the job log, so the failed step and its cause stay in view above them.
LOG_LINES = 30
# The proxy settings a failed command can print, with the user and password their URL may hold; the acceptance
# harness hides the same ones in the output it shows.
PROXY_VARIABLES = ("http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY", "all_proxy", "ALL_PROXY")
# A line of a secret that spans lines is hidden on its own only from this length on: shorter lines, such as a brace
# or a dashed rule, are common text that would be hidden everywhere.
SECRET_LINE_MINIMUM = 8


class PreparationFailed(Exception):
    """A step of the preparation failed; ``log`` is the output of the command it ran, if it ran one."""

    def __init__(self, step: str, log: Path | None = None) -> None:
        super().__init__(step)
        self.step = step
        self.log = log


@contextlib.contextmanager
def step(name: str, log: Path | None = None) -> Iterator[None]:
    try:
        yield
    except Exception as error:
        raise PreparationFailed(name, log) from error


def prepare(root: Path, destination: Path) -> dict:
    with step("create the output directory"):
        root = real_path(root)
        destination = real_path(destination)
        if destination.exists() or not destination.parent.is_dir():
            raise ValueError("Release destination must be new with an existing parent")
        destination.mkdir(mode=0o700)
    artifacts = destination / "artifacts"
    with step("uv build", destination / "build.log"):
        run_command(
            ["uv", "build", "--project", str(root), "--out-dir", str(artifacts)],
            timeout=180,
            limit=OUTPUT_LIMIT,
            log_path=destination / "build.log",
        )
    with step("check the built wheel and sdist"):
        wheels = list(artifacts.glob("*.whl"))
        sdists = list(artifacts.glob("*.tar.gz"))
        if len(wheels) != 1 or len(sdists) != 1:
            raise ValueError("Exactly one wheel and sdist required")
    with step("create the image context"):
        context = destination / "images"
        context.mkdir(mode=0o700)
    with step(f"read {wheels[0].name}"):
        inputs = {wheels[0].name: read_file(wheels[0], 64 * 1024 * 1024)}
    for name, relative in SOURCES.items():
        with step(f"read {relative}"):
            inputs[name] = read_file(root / relative, 1024 * 1024)
    for name, extras in CLOSURES.items():
        command = [
            "uv",
            "export",
            "--quiet",
            "--project",
            str(root),
            "--locked",
            "--no-dev",
            "--no-emit-project",
            "--no-header",
            "--no-annotate",
        ]
        for extra in extras:
            command.extend(["--extra", extra])
        log = destination / (name + "-export.log")
        with step(f"uv export of the {name} requirements", log):
            inputs[name + "-requirements.txt"] = requirements_bytes(
                run_command(command, timeout=60, limit=OUTPUT_LIMIT, log_path=log)
            )
    wheel_hash = hashlib.sha256(inputs[wheels[0].name]).hexdigest()
    # The CLI is a client tool: keep its closure independent of server and worker images.
    with step("uv export of the CLI requirements", destination / "cli-export.log"):
        cli_requirements = requirements_bytes(
            run_command(
                [
                    "uv",
                    "export",
                    "--quiet",
                    "--project",
                    str(root),
                    "--locked",
                    "--no-dev",
                    "--no-emit-project",
                    "--no-header",
                    "--no-annotate",
                    "--extra",
                    "client",
                    "--extra",
                    "openapi",
                    "--extra",
                    "studio",
                ],
                timeout=60,
                limit=OUTPUT_LIMIT,
                log_path=destination / "cli-export.log",
            )
        )
    with step("write the CLI installer files"):
        installer = {
            "schema_version": 1,
            "version": tomllib.loads(read_file(root / "pyproject.toml", 1024 * 1024).decode())["project"]["version"],
            "wheel": wheels[0].name,
            "wheel_sha256": wheel_hash,
            "requirements": "cli-requirements.txt",
            "requirements_sha256": hashlib.sha256(cli_requirements).hexdigest(),
        }
        for name, data in {
            "cli-requirements.txt": cli_requirements,
            "cli-install.json": (json.dumps(installer, sort_keys=True, indent=2) + "\n").encode(),
            "install.sh": read_file(root / "install.sh", 1024 * 1024),
        }.items():
            with (artifacts / name).open("xb") as stream:
                stream.write(data)
    with step("prepare the worker releases", destination / "workers-prepare.log"):
        run_command(
            [
                sys.executable,
                str(root / "scripts/release_workers.py"),
                "prepare",
                "--root",
                str(root),
                "--release",
                str(destination),
                "--core-wheel",
                wheels[0].name,
            ],
            timeout=300,
            limit=OUTPUT_LIMIT,
            log_path=destination / "workers-prepare.log",
        )
    with step("write SHA256SUMS"):
        workers = json.loads(read_file(destination / "workers.json", 1024 * 1024))
        with (artifacts / "SHA256SUMS").open("x") as stream:
            # uv adds a private .gitignore to its output; publish only named release assets.
            names = [wheels[0].name, sdists[0].name, "cli-install.json", "cli-requirements.txt", "install.sh"]
            names.extend(record[key] for record in workers.values() for key in ("wheel", "sdist", "requirements"))
            for name in sorted(names):
                digest = hashlib.sha256(read_file(artifacts / name, 64 * 1024 * 1024)).hexdigest()
                stream.write(f"{digest}  {name}\n")
    with step("write the image context and release.json"):
        value = {
            "complete": True,
            "wheel": wheels[0].name,
            "wheel_sha256": wheel_hash,
            "sdist": sdists[0].name,
            "sdist_sha256": hashlib.sha256(read_file(sdists[0], 64 * 1024 * 1024)).hexdigest(),
            "inputs": {name: hashlib.sha256(data).hexdigest() for name, data in inputs.items()},
            "workers": workers,
        }
        for name, data in inputs.items():
            with (context / name).open("xb") as stream:
                stream.write(data)
        with (context / ".dockerignore").open("xb") as stream:
            stream.write(read_file(root / ".dockerignore", 1024 * 1024))
        for target in (context / "release.json", destination / "release.json"):
            with target.open("x") as stream:
                json.dump(value, stream, sort_keys=True, indent=2)
                stream.write("\n")
    return value


def environment_secrets(environ: Mapping[str, str]) -> frozenset[str]:
    """The values a failure report must not show: each secret-named variable's value, and also each of its lines when
    it spans lines, since the log is redacted line by line; and the user information of every URL in the environment
    (a variable can list several, apart by spaces; a proxy counts also without a scheme, as curl and pip accept it),
    as written and decoded."""
    found: set[str] = set()
    for name, value in environ.items():
        if SECRET_NAME.search(name):
            found.add(value)
            found.update(line.strip() for line in value.splitlines() if len(line.strip()) >= SECRET_LINE_MINIMUM)
        proxy = name in PROXY_VARIABLES
        for part in value.split():
            if "://" not in part and not proxy:
                continue
            try:
                userinfo = urlsplit(part if "://" in part else "//" + part).netloc.rpartition("@")[0]
            except ValueError:
                # A part that isn't a URL can't be split into its parts; hide all of it.
                found.add(part)
                continue
            if userinfo:
                found |= {userinfo, unquote(userinfo)}
    return frozenset(found)


def failure_report(error: Exception, environ: Mapping[str, str]) -> str:
    """Why the preparation failed, for a log others read: the step, its exception's type and message, and the last
    lines of the step's command log. Every line is redacted of the environment's secrets and of secret-shaped text."""
    known = environment_secrets(environ)

    def safe(text: str) -> str:
        return redact_text(text, known=known).text

    step_name, log, cause = "release preparation", None, error
    if isinstance(error, PreparationFailed) and isinstance(error.__cause__, Exception):
        step_name, log, cause = error.step, error.log, error.__cause__
    message = str(cause)
    # The step's name is the script's own text, so only the cause goes through redaction.
    lines = [
        f"Release preparation failed at {step_name}: "
        + safe(type(cause).__name__ + (f": {message}" if message else ""))
    ]
    if log is None:
        return "\n".join(lines)
    try:
        text = read_file(log, OUTPUT_LIMIT).decode("utf-8", "replace")
    except Exception as unreadable:
        lines.append(safe(f"Its log, {log}, could not be read: {type(unreadable).__name__}"))
        return "\n".join(lines)
    # A secret printed across lines, such as a private key block, is hidden whole before the lines are cut.
    for pattern in PATTERN_SETS[1]:
        text = pattern.sub(REDACTED, text)
    tail = text.splitlines()[-LOG_LINES:]
    if not tail:
        lines.append(safe(f"Its log, {log}, is empty."))
    else:
        lines.append(safe(f"The last lines of {log}:"))
        lines.extend(safe(line) for line in tail)
    return "\n".join(lines)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        result = prepare(args.root, args.output)
    except Exception as error:
        print(failure_report(error, os.environ), file=sys.stderr)
        return 1
    print(json.dumps({"wheel_sha256": result["wheel_sha256"], "sdist_sha256": result["sdist_sha256"]}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
