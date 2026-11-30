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

"""Run explicit local and release gates, retaining bounded private stage evidence."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import runpy
import signal
import sys
import sysconfig
import time
from datetime import UTC, datetime
from itertools import takewhile
from pathlib import Path
from uuid import uuid4

from firefly_weave.sdk.deployment import real_path, run_command

RELEASE_TESTS = (
    "tests/e2e/test_packaging.py",
    "tests/e2e/test_recovery_matrix.py",
    "tests/e2e/test_restore.py",
    "tests/e2e/test_worker_shutdown.py",
    "tests/benchmarks/test_queue_load.py",
)

# A unit or contract test that takes longer, setup and teardown included, counts as hung. The slowest takes 135 s on a
# busy machine, and a property test that fails may spend another 300 s shrinking its example before it says so.
TEST_TIMEOUT_SECONDS = 600

# Where pytest finds the unit and contract tests, and its default python_files patterns, which this project keeps.
UNIT_PATHS = ("tests/unit", "tests/contracts")
UNIT_FILES = ("test_*.py", "*_test.py")
# About 13,600 tests: 44 to 60 minutes on one worker of a shared CI runner, so the limit leaves room for a slow
# runner and then for one hung test to reach its own limit.
UNIT_SECONDS = 5400


def unit_files(root: Path) -> list[str]:
    """Every unit and contract test file, as pytest's default file patterns find them."""
    return sorted(
        {
            path.relative_to(root).as_posix()
            for directory in UNIT_PATHS
            for pattern in UNIT_FILES
            for path in (root / directory).rglob(pattern)
            if path.is_file()
        }
    )


def unit_parts(root: Path, count: int) -> list[list[str]]:
    """Split the test files into parts by a hash of each file's path, the same way on every machine.

    A file goes whole to one part, so its tests keep their order and its module's setup runs once. Its part depends on
    its path alone: editing, adding or removing another file moves no file, so a part's command runs the same tests
    after a local edit. A split by file size balanced the parts' times no better, since a file's size says little about
    how long its tests take, and an edit to one file moved two thirds of the others.
    """
    parts: list[list[str]] = [[] for _ in range(count)]
    for name in unit_files(root):
        parts[int.from_bytes(hashlib.sha256(name.encode()).digest()[:8], "big") % count].append(name)
    return parts


def unit_limit(count: int) -> int:
    """A part's stage limit in seconds: twice its share of the whole suite's, for an uneven split or a slow runner,
    and never less than two hung tests' own limits."""
    if count == 1:
        return UNIT_SECONDS
    return 60 * math.ceil(max(2 * UNIT_SECONDS / count, 2 * TEST_TIMEOUT_SECONDS) / 60)


def unit_stage(root: Path, python: str, part: tuple[int, int]) -> tuple[str, list[str], int]:
    """The unit and contract test stage, or one part of it: pytest skips the other parts' files.

    A file that pytest collects but the split does not know, such as one a changed python_files setting adds, is
    skipped by no part: every part runs it rather than none."""
    number, count = part
    parts = unit_parts(root, count) if count > 1 else []
    others = [name for index, files in enumerate(parts, 1) if index != number for name in files]
    return (
        "unit-contracts",
        [
            *(python, "-m", "pytest", *UNIT_PATHS, "-q", "--tb=short", "--show-capture=no"),
            *(f"--ignore={name}" for name in others),
            # One xdist worker: when it exits at the limit, pytest is still there to name the test it was
            # running. PYTEST_ADDOPTS="-n 4" starts more. The first hung test ends the run.
            *("--dist", "load", "--tx", "popen", "--max-worker-restart", "0"),
            *("-o", f"faulthandler_timeout={TEST_TIMEOUT_SECONDS}", "-o", "faulthandler_exit_on_timeout=true"),
        ],
        unit_limit(count),
    )


def duration(seconds: int) -> str:
    minutes, rest = divmod(seconds, 60)
    if rest or not minutes:
        return f"{seconds} second" + "s" * (seconds != 1)
    return f"{minutes} minute" + "s" * (minutes != 1)


def worker_stages() -> list[tuple[str, list[str], int]]:
    stages = []
    for worker, version in (("agentic", "3.13"), ("files", "3.12")):
        project = f"workers/{worker}"
        # The worker installs firefly-weave from its path as a copy: rebuild it, or an environment made before the
        # latest merge checks the worker against the old core, as CI's fresh environment never does.
        command = ["uv", "run", "--locked", "--project", project, "--python", version]
        command += ["--reinstall-package", "firefly-weave"]
        for gate, arguments in (
            ("tests", ["pytest", f"{project}/tests", "-q", "--tb=short", "--show-capture=no"]),
            ("lint", ["ruff", "check", f"{project}/src", f"{project}/tests"]),
            (
                "format",
                [
                    "ruff",
                    "format",
                    "--check",
                    f"{project}/src",
                    f"{project}/tests",
                ],
            ),
            ("types", ["mypy", "--config-file", f"{project}/pyproject.toml", f"{project}/src"]),
        ):
            stages.append((f"worker-{worker}-{gate}", [*command, *arguments], 600))
    return stages


# What run_command keeps of a stage's output.
LOG_BYTES = 4 * 1024 * 1024
# Only the outcome and node id of pytest's short summary lines; the " - message" part may carry output.
SUMMARY_LINE = re.compile(r"^(FAILED|ERROR) ([\x21-\x7e](?:[\x20-\x7e]*?[\x21-\x7e])?)(?: - |$)")
SUMMARY_MAX_LINES = 50
SUMMARY_MAX_LENGTH = 300
# A test, or a test file that can't be imported. On CI pytest prints an assertion message whole, so a line of it can
# look like a summary line: a name counts only when its file exists.
NODE_ID = re.compile(r"((?:workers/\w+/)?tests/(?:[\w-]+/)*\w+\.py)(?:(?:::\w+)+(?:\[.*)?)?", re.ASCII)
# One thread's stack as faulthandler writes it: files, lines and function names, never values or output.
STACK = re.compile(r"^(?:Thread|Current thread) 0x[0-9a-f]+ .*\n((?:  File .*\n)+)", re.MULTILINE)
FRAME = re.compile(r'  File "([\x20-\x7e]{1,300})", line \d+ in (?:\w+|<\w+>)', re.ASCII)
FROZEN = re.compile(r"<frozen ([\w.]+)>", re.ASCII)
HARNESS = ("/_pytest/", "/execnet/")
# pytest's report, which starts after every dumped stack, holds assertion messages: any text a test chooses.
REPORT = re.compile(r"^=+ (?:FAILURES|ERRORS|warnings summary|short test summary info) =+$", re.MULTILINE)
# The counts that end pytest's output, such as "12265 passed, 3 warnings in 1843.06s (0:30:43)".
PASSED = re.compile(r"^(?:=+ )?(?:\d+ \w+, )*\d+ passed\b.* in \d", re.MULTILINE)
# pytest writes its progress dots, then this, on one line.
WORKER_STOPPED = re.compile(r"\[[^\]\n]+\] node down: ")


def log_text(log: Path) -> str:
    try:
        with log.open("rb") as stream:
            text = stream.read(LOG_BYTES).decode("utf-8", "replace")
    except OSError:
        return ""
    return re.sub(r"\x1b\[[0-9;]*m", "", text)


def in_source_file(line: str) -> bool:
    """Code made at run time can have any text as its file name: such a frame is not shown."""
    frame = FRAME.fullmatch(line)
    if frame is None:
        return False
    frozen = FROZEN.fullmatch(frame[1])
    if frozen:
        return os.path.isfile(os.path.join(sysconfig.get_path("stdlib"), *frozen[1].split(".")) + ".py")
    return os.path.isfile(frame[1])


def dumped_stacks(log: Path) -> list[str]:
    """The innermost frames, down to pytest's own, of each thread that faulthandler dumped in a stage log."""
    lines: list[str] = []
    for stack in STACK.finditer(REPORT.split(log_text(log), maxsplit=1)[0]):
        frames = takewhile(lambda frame: not any(part in frame for part in HARNESS), stack[1].splitlines())
        shown = list(filter(in_source_file, frames))
        if shown:
            lines += ["Thread (most recent call first):", *shown]
    # The main thread, which runs the tests, comes last.
    return lines[-SUMMARY_MAX_LINES:]


def every_test_ran(log: Path) -> bool:
    """Whether pytest passed tests and lost no worker: without restarts it drops a lost worker's tests and exits 0."""
    text = log_text(log)
    return PASSED.search(text) is not None and WORKER_STOPPED.search(text) is None


def failing_tests(log: Path, root: Path) -> list[str]:
    """Name the failing tests from pytest's summary in a stage log, never their output."""
    _, header, summary = log_text(log).rpartition("short test summary info")
    names = []
    for line in summary.splitlines()[1:] if header else ():
        # pytest closes its summary with a "==== 1 failed in 3.00s ====" line; later output is not its summary.
        if line.startswith("="):
            break
        match = SUMMARY_LINE.match(line)
        node = NODE_ID.fullmatch(match[2]) if match else None
        if match and node and len(match[2]) <= SUMMARY_MAX_LENGTH and os.path.isfile(root / node[1]):
            names.append(match[1] + " " + match[2])
    return list(dict.fromkeys(names))[:SUMMARY_MAX_LINES]


def release_prerequisites(root: Path, context: str | None) -> None:
    if context != "colima-weave-tests" or os.environ.get("WEAVE_TEST_DOCKER_CONTEXT") != context:
        raise ValueError("An explicit owned release Docker context is required")
    required = (
        "WEAVE_TEST_DATABASE_URL",
        "WEAVE_KC_ADMIN_SECRET",
        "WEAVE_HOST_SECRET",
        "WEAVE_WORKER_SECRET",
        "WEAVE_DENIED_SECRET",
        "WEAVE_TEST_KAFKA_IMAGE",
        "WEAVE_TEST_POSTGRES_CONTAINER",
        "WEAVE_PREDECESSOR_PYTHON",
        "WEAVE_PREDECESSOR_WHEEL",
        "WEAVE_PREDECESSOR_WHEEL_SHA256",
    )
    if any(not os.environ.get(name) for name in required):
        raise ValueError("Required real release dependencies are not configured")
    backends = runpy.run_path(str(root / "scripts/release_backends.py"))
    backends["keycloak_endpoint"]()
    backends["postgres_endpoint"](os.environ["WEAVE_TEST_DATABASE_URL"], legacy_ports=(55433,))
    if any(not (root / path).is_file() for path in RELEASE_TESTS):
        raise ValueError("Every required release gate must exist")


def run(
    root: Path,
    evidence: Path,
    *,
    release: bool,
    context: str | None,
    integration: bool = False,
    unit_part: tuple[int, int] | None = None,
    skip_unit: bool = False,
) -> int:
    """Run the selected checks. ``unit_part`` (number, count) runs only that part of the unit and contract tests, and
    ``skip_unit`` every other offline check: CI runs them on separate runners."""
    if release and integration:
        raise ValueError("Select either integration or release checks")
    if (unit_part is not None or skip_unit) and (release or integration or (unit_part is not None and skip_unit)):
        raise ValueError("Select a part of the offline checks only for the offline checks")
    if unit_part is not None and not 1 <= unit_part[0] <= unit_part[1]:
        raise ValueError("Select a part from 1 to the number of parts")
    root, evidence = real_path(root), real_path(evidence)
    evidence.mkdir(mode=0o700)
    python = sys.executable
    # The fixture belongs only to the test interpreter, never an artifact closure.
    # Dependency resolution is forbidden: its framework pin must not replace the
    # corrected framework already selected by the locked project environment.
    integration_stages = [
        (
            "test-fixtures",
            ["uv", "pip", "install", "--python", python, "--no-deps", str(root / "tests/fixtures/e2-provider")],
            120,
        ),
        (
            "integration",
            [python, "-m", "pytest", "tests/integration", "-v", "--maxfail=1", "--tb=short", "--show-capture=no"],
            4800,
        ),
    ]
    unit = unit_stage(root, python, unit_part or (1, 1))
    stages = (
        integration_stages
        if integration
        else [unit]
        if unit_part is not None
        else [
            ("source", [python, "scripts/source_coverage.py", "--strict"], 60),
            ("docs", [python, "scripts/check_docs.py"], 60),
            ("docs-site", [python, "-m", "mkdocs", "build", "--strict"], 120),
            ("lint", [python, "-m", "ruff", "check", "src", "tests", "examples", "scripts", "desktop/scripts"], 60),
            (
                "format",
                [python, "-m", "ruff", "format", "--check", "src", "tests", "examples", "scripts", "desktop/scripts"],
                60,
            ),
            ("types", [python, "-m", "mypy"], 120),
            *([] if skip_unit else [unit]),
            *worker_stages(),
            ("prepare", [python, "scripts/prepare_release.py", "--output", str(evidence / "release")], 300),
            (
                "installed-artifacts",
                [
                    python,
                    "scripts/verify_artifacts.py",
                    "--release",
                    str(evidence / "release"),
                    "--output",
                    str(evidence / "installed"),
                ],
                1200,
            ),
        ]
    )
    if release:
        stages.extend(
            [
                (
                    "images",
                    [
                        python,
                        "scripts/build_release_images.py",
                        "--release",
                        str(evidence / "release"),
                        "--output",
                        str(evidence / "images"),
                        "--context",
                        str(context),
                    ],
                    4800,
                ),
                *integration_stages,
                ("process-e2e", [python, "-m", "pytest", "tests/e2e", "-q", "--tb=short", "--show-capture=no"], 2400),
                (
                    "queue-measurement",
                    [
                        python,
                        "-m",
                        "pytest",
                        "tests/benchmarks/test_queue_load.py",
                        "-q",
                        "--tb=short",
                        "--show-capture=no",
                    ],
                    1200,
                ),
            ]
        )
    results = {name: {"status": "not_run"} for name, _, _ in stages}
    failed = False
    try:
        if release or integration:
            os.environ["WEAVE_IMAGE_PROOF_PATH"] = str(evidence / "native-image.json")
        if release:
            release_prerequisites(root, context)
            os.environ["WEAVE_D5_EVIDENCE"] = str(evidence)
        for name, command, timeout in stages:
            which = f" (part {unit_part[0]} of {unit_part[1]})" if unit_part is not None else ""
            print("Running " + name + which, flush=True)
            started = time.monotonic()
            log = evidence / (name + ".log")
            try:
                run_command(command, timeout=timeout, limit=LOG_BYTES, log_path=log)
                if name == "unit-contracts" and not every_test_ran(log):
                    print("pytest exited 0, but a worker stopped early or no test passed.", flush=True)
                    raise RuntimeError("The unit and contract tests did not all run")
                if name == "images":
                    images = json.loads((evidence / "images/images.json").read_text())
                    prepared = json.loads((evidence / "release/release.json").read_text())
                    os.environ["WEAVE_E2E_PYTHON"] = str(evidence / "installed/server/bin/python")
                    os.environ["WEAVE_E2E_WORKER_PYTHON"] = str(evidence / "installed/worker/bin/python")
                    os.environ["WEAVE_E2E_TEAMS_PYTHON"] = str(evidence / "installed/teams/bin/python")
                    os.environ["WEAVE_E2E_WHEEL"] = str(evidence / "release/artifacts" / prepared["wheel"])
                    os.environ["WEAVE_E2E_WHEEL_SHA256"] = prepared["wheel_sha256"]
                    for closure, variable in (
                        ("server", "WEAVE_E2E_IMAGE_ID"),
                        ("server", "WEAVE_B8_IMAGE_ID"),
                        ("server", "WEAVE_D1_IMAGE_ID"),
                        ("kafka", "WEAVE_D2_IMAGE_ID"),
                        ("worker", "WEAVE_E2E_WORKER_IMAGE_ID"),
                        ("teams", "WEAVE_E2E_TEAMS_IMAGE_ID"),
                        ("kafka", "WEAVE_E2E_KAFKA_IMAGE_ID"),
                    ):
                        os.environ[variable] = images["images"][closure]
                results[name] = {"status": "passed", "seconds": round(time.monotonic() - started, 3)}
            except BaseException:
                seconds = time.monotonic() - started
                results[name] = {"status": "failed", "seconds": round(seconds, 3)}
                failed = True
                # run_command stops a stage at its limit with the same error as any other failure.
                reason = ""
                if seconds >= timeout:
                    results[name]["time_limit"] = timeout
                    reason = f": it reached its limit of {duration(timeout)} and was stopped"
                print(f"Stage {name} failed{reason}.", flush=True)
                stacks = dumped_stacks(log) if name == "unit-contracts" else []
                for line in (*failing_tests(log, root), *stacks):
                    print(line, flush=True)
                break
    except BaseException:
        failed = True
        results["prerequisites"] = {"status": "failed"}
    finally:
        with os.fdopen(os.open(evidence / "checks.json", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as stream:
            json.dump(
                {
                    "release": release,
                    "integration": integration,
                    "unit_part": None if unit_part is None else f"{unit_part[0]}/{unit_part[1]}",
                    "skip_unit_tests": skip_unit,
                    "complete": not failed,
                    "stages": results,
                },
                stream,
                indent=2,
                sort_keys=True,
            )
            stream.write("\n")
    print("Checks failed; inspect private evidence." if failed else "All requested checks passed.", flush=True)
    return int(failed)


def part(value: str) -> tuple[int, int]:
    """N/COUNT, such as 2/4: part N of COUNT, from 1."""
    match = re.fullmatch(r"([1-9]\d?)/([1-9]\d?)", value)
    if match is None or int(match[1]) > int(match[2]):
        raise argparse.ArgumentTypeError("expected N/COUNT with 1 <= N <= COUNT <= 99, such as 2/4")
    return int(match[1]), int(match[2])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--release", action="store_true")
    mode.add_argument("--integration", action="store_true", help="Prepare test-only fixtures and run integration")
    mode.add_argument(
        "--unit-part",
        type=part,
        metavar="N/COUNT",
        help="Run only part N of COUNT of the unit and contract tests, as one CI job does",
    )
    mode.add_argument(
        "--skip-unit-tests",
        action="store_true",
        help="Run every offline check but the unit and contract tests, which CI runs in parts",
    )
    parser.add_argument("--docker-context")
    parser.add_argument("--evidence", type=Path)
    args = parser.parse_args()

    def interrupted(signum, frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, interrupted)
    root = Path(__file__).resolve().parents[1]
    if args.evidence is None:
        parent = root / "build"
        parent.mkdir(exist_ok=True)
        args.evidence = parent / ("checks-" + datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ-") + uuid4().hex[:12])
    if Path.cwd().resolve() != root:
        parser.exit(2, "Run the check command from the project root.\n")
    try:
        raise SystemExit(
            run(
                root,
                args.evidence,
                release=args.release,
                context=args.docker_context,
                integration=args.integration,
                unit_part=args.unit_part,
                skip_unit=args.skip_unit_tests,
            )
        )
    except (OSError, ValueError):
        parser.exit(2, "Evidence directory must be new with an existing, nonsymlinked parent.\n")
