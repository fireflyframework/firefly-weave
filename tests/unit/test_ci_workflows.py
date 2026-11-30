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

"""CI pins its Linux image and its actions, and runs a cross-platform tier on macOS and Windows (acceptance spec §4)."""

import datetime
import hashlib
import importlib.util
import math
import os
import re
import runpy
import shutil
import subprocess
import sys
import tarfile
import tomllib
from pathlib import Path
from types import SimpleNamespace

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github/workflows"
USES = re.compile(r"^\s*(?:-\s+)?uses:\s*(.*?)\s*$")
# owner/repo[/path]@<full commit SHA> # <version>: the comment is what Dependabot reads and moves with the SHA.
PINNED_ACTION = re.compile(r"[\w.-]+/[\w.-]+(?:/[\w./-]+)?@[0-9a-f]{40} # v?\d+(?:\.\d+)*")
# An action Dependabot never moves is pinned by hand, and its comment names the branch its SHA was taken from.
HAND_PINNED_ACTION = re.compile(r"(?P<action>[\w.-]+/[\w.-]+)@[0-9a-f]{40} # [\w.-]+")
XPLAT_SPECS = (
    "shell.spec.ts",
    "shell-navigation.spec.ts",
    "designer-canvas.spec.ts",
    "designer-inspector.spec.ts",
    "inspector-fields.spec.ts",
    "local-drafts.spec.ts",
    "real-host.spec.ts",
)


def jobs(name):
    return yaml.safe_load((WORKFLOWS / name).read_text(encoding="utf-8"))["jobs"]


def runs(job):
    return [step.get("run", "") for step in job["steps"]]


def test_no_workflow_uses_a_floating_ubuntu_image():
    for path in sorted(WORKFLOWS.glob("*.yml")):
        assert "ubuntu-latest" not in path.read_text(encoding="utf-8"), path.name


def actions_dependabot_ignores():
    config = yaml.safe_load((ROOT / ".github/dependabot.yml").read_text(encoding="utf-8"))
    return {
        rule["dependency-name"]
        for update in config["updates"]
        if update["package-ecosystem"] == "github-actions"
        for rule in update.get("ignore", [])
    }


def test_every_action_is_pinned_to_a_full_commit_with_its_version():
    # A tag can be moved to other code; a full commit SHA cannot. Actions in this repository (./) need no pin.
    references = [
        (path.name, number, match[1])
        for path in sorted(WORKFLOWS.glob("*.yml"))
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1)
        if (match := USES.match(line)) and not match[1].startswith("./")
    ]
    assert references
    by_hand = actions_dependabot_ignores()

    def pinned(reference):
        hand = HAND_PINNED_ACTION.fullmatch(reference)
        return bool(PINNED_ACTION.fullmatch(reference) or (hand and hand["action"] in by_hand))

    assert [reference for reference in references if not pinned(reference[2])] == []


def test_every_rust_toolchain_step_installs_the_same_exact_release():
    # The action's master branch installs only the toolchain its input names, and fails without one.
    steps = [
        (path.name, step)
        for path in sorted(WORKFLOWS.glob("*.yml"))
        for job in jobs(path.name).values()
        for step in job.get("steps", [])
        if step.get("uses", "").startswith("dtolnay/rust-toolchain@")
    ]
    assert {name for name, _ in steps} == {"desktop.yml", "desktop-notarized.yml"}
    toolchains = {str(step.get("with", {}).get("toolchain")) for _, step in steps}
    assert len(toolchains) == 1
    assert re.fullmatch(r"\d+\.\d+\.\d+", toolchains.pop())


def test_linux_check_and_documentation_jobs_run_on_ubuntu_24_04():
    checks = jobs("ci.yml")
    linux = ("offline", "offline-checks", "unit-tests", "studio")
    assert {checks[name]["runs-on"] for name in linux} == {"ubuntu-24.04"}
    assert {job["runs-on"] for job in jobs("docs.yml").values()} == {"ubuntu-24.04"}


def test_the_cross_platform_tier_runs_vitest_xplat_and_portable_python():
    job = jobs("ci.yml")["xplat"]
    assert job["strategy"]["matrix"]["os"] == ["macos-15", "windows-2022"]
    assert job["runs-on"] == "${{ matrix.os }}" and job["defaults"]["run"]["shell"] == "bash"
    commands = runs(job)
    uses = [step.get("uses", "") for step in job["steps"]]
    checkout = next(index for index, ref in enumerate(uses) if ref.startswith("actions/checkout@"))
    assert commands.index("git config --global core.autocrlf false") < checkout
    assert "npm test && npm run build" in commands
    assert "npx playwright test --grep @xplat" in commands
    (pytest_line,) = [command for command in commands if "-m pytest" in command]
    paths = [word for word in pytest_line.split() if word.startswith("tests/")]
    assert len(paths) >= 10 and all((ROOT / path).exists() for path in paths)


def workflow(name):
    document = yaml.safe_load((WORKFLOWS / name).read_text(encoding="utf-8"))
    # PyYAML reads the bare key `on` as the boolean True.
    document["on"] = document.pop(True)
    return document


def test_checks_run_once_per_pull_request_commit_and_never_cancel_main():
    document = workflow("ci.yml")
    assert document["on"]["push"] == {"branches": ["main"], "tags": ["v*"]}
    assert "pull_request" in document["on"] and "workflow_dispatch" in document["on"]
    concurrency = document["concurrency"]
    assert concurrency["cancel-in-progress"] == "${{ github.event_name == 'pull_request' }}"
    assert "format('pr-{0}', github.event.pull_request.number) || github.run_id" in concurrency["group"]


def test_desktop_installers_cancel_only_a_pull_requests_older_run():
    # A group per ref would let a newer push to main replace a main build still waiting to start.
    assert workflow("desktop.yml")["concurrency"] == workflow("ci.yml")["concurrency"]


# The only jobs whose token may write, and what it writes: the documentation site goes to GitHub Pages, which
# takes it with the job's OIDC token.
WRITERS = {("docs.yml", "deploy"): {"pages": "write", "id-token": "write"}}


def test_every_token_starts_with_no_permission_and_each_job_asks_only_for_what_it_uses():
    # A job added without a permissions block gets a token that can do nothing; a job that checks out the repository
    # reads it, and no other job asks for more unless WRITERS names it.
    granted = {}
    for path in sorted(WORKFLOWS.glob("*.yml")):
        document = workflow(path.name)
        assert document["permissions"] == {}, path.name
        for name, job in document["jobs"].items():
            checks_out = any(step.get("uses", "").startswith("actions/checkout@") for step in job.get("steps", []))
            expected = WRITERS.get((path.name, name), {"contents": "read"} if checks_out else {})
            if job.get("permissions") != expected:
                granted[(path.name, name)] = job.get("permissions")
    assert granted == {}


def self_hosted_jobs():
    found = []
    for path in sorted(WORKFLOWS.glob("*.yml")):
        for name, job in jobs(path.name).items():
            labels = job["runs-on"] if isinstance(job["runs-on"], list) else [job["runs-on"]]
            if "self-hosted" in labels:
                found.append((path.name, name))
    return found


def test_only_a_manual_run_of_the_release_gate_reaches_the_owned_self_hosted_runner():
    # Its workflow has no pull request, push or tag trigger, so no change to another job's condition can send a
    # pull request's code to that runner through it.
    assert self_hosted_jobs() == [("release-gate.yml", "release")]
    document = workflow("release-gate.yml")
    assert list(document["on"]) == ["workflow_dispatch"]
    job = document["jobs"]["release"]
    assert job["runs-on"] == ["self-hosted", "weave-owned-release"]
    assert job["environment"] == "weave-owned-release"
    (checkout,) = [step for step in job["steps"] if step.get("uses", "").startswith("actions/checkout@")]
    assert checkout["with"]["persist-credentials"] is False
    assert [step["run"] for step in job["steps"] if "run" in step] == [
        "uv run --locked --no-editable --reinstall-package firefly-weave --all-extras --group docs python "
        "scripts/check.py --release --docker-context colima-weave-tests"
    ]


def test_the_accepted_self_hosted_runner_finding_names_the_line_the_runner_is_on():
    # zizmor ignores a finding by file and line: once the job moves, a stale entry ignores nothing and the reviewed
    # finding comes back in every auditor run, so the entry must follow the runs-on line.
    config = yaml.safe_load((ROOT / ".github/zizmor.yml").read_text(encoding="utf-8"))
    lines = (WORKFLOWS / "release-gate.yml").read_text(encoding="utf-8").splitlines()
    (number,) = [
        index
        for index, line in enumerate(lines, start=1)
        if line.strip().startswith("runs-on:") and "self-hosted" in line
    ]
    assert config["rules"]["self-hosted-runner"]["ignore"] == [f"release-gate.yml:{number}"]


def test_every_job_has_a_timeout_below_githubs_six_hour_default():
    missing = [
        (path.name, name)
        for path in sorted(WORKFLOWS.glob("*.yml"))
        for name, job in jobs(path.name).items()
        if not isinstance(job.get("timeout-minutes"), int) or not 0 < job["timeout-minutes"] < 360
    ]
    assert missing == []


# The one condition a job checks to skip a draft. Pushes and manual runs have no pull request, and GitHub compares
# the missing value equal to false, so they still run.
NOT_A_DRAFT = "github.event.pull_request.draft == false"


@pytest.mark.parametrize(
    ("name", "gated"),
    [("acceptance.yml", {"pr", "changes"}), ("desktop.yml", {"installer"})],
)
def test_long_workflows_skip_drafts_and_run_once_a_draft_is_marked_ready(name, gated):
    document = workflow(name)
    types = document["on"]["pull_request"]["types"]
    assert set(types) == {"opened", "synchronize", "reopened", "ready_for_review"}
    # Every other job needs a gated one: it skips with it, or, as the cluster job does on a pull request, runs only
    # on an output that a skipped job leaves empty (test_the_cluster_job_runs_for_cluster_changes_...).
    for job_name, job in document["jobs"].items():
        if job_name in gated:
            assert NOT_A_DRAFT in job["if"], (name, job_name)
        else:
            assert set([job["needs"]] if isinstance(job["needs"], str) else job["needs"]) <= gated, (name, job_name)


SETUP_UV = "astral-sh/setup-uv@"
SETUP_NODE = "actions/setup-node@"
# `${{ [!]startsWith(github.ref, 'refs/tags/') && '<then>' || '<else>' }}`, the one shape the cache inputs use.
TAG_SWITCH = re.compile(
    r"\$\{\{\s*(?P<negated>!?)startsWith\(github\.ref,\s*'refs/tags/'\)\s*&&\s*'(?P<then>[^']*)'\s*"
    r"\|\|\s*'(?P<otherwise>[^']*)'\s*\}\}"
)


def setup_steps(*actions):
    """(workflow file, its document, job id, job, step) for every step that uses one of the actions."""
    found = []
    for path in sorted(WORKFLOWS.glob("*.yml")):
        document = workflow(path.name)
        for name, job in document["jobs"].items():
            for step in job.get("steps", []):
                if step.get("uses", "").startswith(actions):
                    found.append((path.name, document, name, job, step))
    return found


def runs_for_a_tag(document, job):
    """Whether the job can run for a tag: its workflow runs on tag pushes or releases, or the job checks for a tag.

    A manual run (`workflow_dispatch`) can also start on a tag ref, but it is not counted: the workflows that only a
    manual run puts on a tag (acceptance and docs) publish nothing from a tag, and a tag run reads only caches that its
    own ref or the default branch wrote."""
    triggers = document["on"]
    if isinstance(triggers, (str, list)):
        triggers = dict.fromkeys([triggers] if isinstance(triggers, str) else triggers)
    if "release" in triggers or "create" in triggers or "refs/tags/" in str(job.get("if", "")):
        return True
    if "push" not in triggers:
        return False
    push = triggers["push"] or {}
    # A push filter that names branches but no tags runs for no tag.
    return "tags" in push or "tags-ignore" in push or not ("branches" in push or "branches-ignore" in push)


def on_a_tag(value):
    """An input's value on a tag run. GitHub's `a && b || c` gives c when b is empty, so
    `startsWith(github.ref, 'refs/tags/') && '' || 'npm'` is still 'npm' on a tag."""
    if not isinstance(value, str) or "${{" not in value:
        return value
    switch = TAG_SWITCH.fullmatch(value.strip())
    assert switch, f"cannot tell what {value!r} is on a tag run"
    if not switch["negated"] and switch["then"]:
        return switch["then"]
    return switch["otherwise"]


def test_setup_node_never_turns_an_npm_cache_on_by_itself():
    # Since setup-node 5 a packageManager field in package.json turns an npm cache on when no cache input is set.
    steps = setup_steps(SETUP_NODE)
    assert steps
    automatic = [
        (file, name)
        for file, _, name, _, step in steps
        if step.get("with", {}).get("package-manager-cache") is not False
    ]
    assert automatic == []


def test_tag_runs_restore_no_uv_or_npm_cache():
    # What a tag checks, builds or signs installs from the lockfiles alone, never from a cache another run wrote.
    reached, caching = set(), []
    for file, document, name, job, step in setup_steps(SETUP_UV, SETUP_NODE):
        if not runs_for_a_tag(document, job):
            continue
        reached.add(file)
        inputs = step.get("with", {})
        if step["uses"].startswith(SETUP_UV):
            # enable-cache defaults to auto, which turns the cache on on GitHub's runners.
            cache_on = on_a_tag(inputs.get("enable-cache", "auto")) not in (False, "false")
        else:
            cache_on = on_a_tag(inputs.get("cache", "")) != "" or inputs.get("package-manager-cache") is not False
        if cache_on:
            caching.append((file, name, step["uses"].split("@")[0]))
    assert {"ci.yml", "desktop.yml", "desktop-notarized.yml"} <= reached
    assert caching == []


def test_functional_browser_tests_are_sharded_after_a_fresh_production_build():
    job = jobs("ci.yml")["studio-browser"]
    assert job["runs-on"] == "ubuntu-24.04"
    assert job["strategy"]["fail-fast"] is False
    shards = job["strategy"]["matrix"]["shard"]
    assert shards == list(range(1, len(shards) + 1)) and len(shards) >= 2
    commands = runs(job)
    functional = f'npm run test:browser -- --grep-invert @performance --shard="$SHARD/{len(shards)}"'
    assert functional in commands
    (step,) = [step for step in job["steps"] if step.get("run") == functional]
    assert step["env"] == {"SHARD": "${{ matrix.shard }}"}
    # real-host.spec.ts serves studio/dist, so every shard builds before testing.
    assert commands.index("npm run build") < commands.index(functional)


def test_studio_static_checks_unit_tests_and_build_run_once():
    assert "npm run check && npm run format:check && npm test && npm run build" in runs(jobs("ci.yml")["studio-checks"])


def test_canvas_measurements_run_on_their_own_runner_without_competing_workers_or_retries():
    checks = jobs("ci.yml")
    measurement = (
        "npm run test:browser -- --grep @performance --workers=1 --retries=0 --output=test-results/performance"
    )
    assert measurement in runs(checks["studio-performance"])
    for name, job in checks.items():
        if name != "studio-performance":
            assert not any("--grep @performance" in command for command in runs(job)), name


# `playwright install --with-deps` also fetches about 32 MB of fonts and graphics packages from the runner's Ubuntu
# mirror. In the Checks runs of 16 to 19 November 2026, about one studio job in five got them at 60 to 75 kB/s, and the
# slowest install took 611 s; the browser downloads themselves took under 10 s.
SLOWEST_PLAYWRIGHT_INSTALL_SECONDS = 611


def test_every_job_that_installs_playwrights_os_packages_outlasts_a_slow_mirror():
    # A timeout is about 1.5 times the slowest run, rounded up to 5 minutes; the install alone sets this floor.
    floor = 5 * math.ceil(1.5 * SLOWEST_PLAYWRIGHT_INSTALL_SECONDS / 60 / 5)
    installing = {
        (path.name, name): job["timeout-minutes"]
        for path in sorted(WORKFLOWS.glob("*.yml"))
        for name, job in jobs(path.name).items()
        if any("playwright install --with-deps" in step.get("run", "") for step in job.get("steps", []))
    }
    assert ("ci.yml", "studio-performance") in installing
    assert {job: minutes for job, minutes in installing.items() if minutes < floor} == {}


def test_the_studio_check_fails_unless_every_studio_job_passed():
    job = jobs("ci.yml")["studio"]
    assert job["if"] == "always()"
    assert job["needs"] == ["studio-checks", "studio-browser", "studio-performance"]
    (step,) = job["steps"]
    assert step["env"]["RESULTS"] == "${{ join(needs.*.result, ' ') }}"
    assert '[ "$result" = success ] || exit 1' in step["run"]


CHECK = (
    "uv run --locked --no-editable --reinstall-package firefly-weave --all-extras --group docs python scripts/check.py"
)


def check_runner():
    spec = importlib.util.spec_from_file_location("workflow_check_runner", ROOT / "scripts/check.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_offline_checks_run_every_stage_but_the_unit_tests_on_one_runner():
    assert runs(jobs("ci.yml")["offline-checks"])[-1] == f"{CHECK} --skip-unit-tests"


def test_check_py_stops_any_offline_checks_stage_before_github_stops_the_job(monkeypatch, tmp_path):
    # A stage that runs too long reaches check.py's limit, which names the stage and why it stopped, at least five
    # minutes before the job's own timeout, which says only that the job was cancelled.
    runner = check_runner()
    limits = {}

    def command(argv, *, timeout, log_path, **kwargs):
        limits[log_path.stem] = timeout

    monkeypatch.setattr(runner, "run_command", command)
    assert runner.run(ROOT, tmp_path / "checks", release=False, context=None, skip_unit=True) == 0
    assert "installed-artifacts" in limits and "unit-contracts" not in limits
    assert jobs("ci.yml")["offline-checks"]["timeout-minutes"] * 60 >= max(limits.values()) + 5 * 60


def test_the_unit_and_contract_tests_run_in_parts_that_check_py_stops_before_github_does():
    job = jobs("ci.yml")["unit-tests"]
    assert job["strategy"]["fail-fast"] is False
    # No include or exclude: either could add a part or drop one, whose tests would then run nowhere.
    assert set(job["strategy"]["matrix"]) == {"part"}
    parts = job["strategy"]["matrix"]["part"]
    assert parts == list(range(1, len(parts) + 1)) and len(parts) >= 2
    assert job["name"] == f"unit and contract tests (${{{{ matrix.part }}}}/{len(parts)})"
    step = job["steps"][-1]
    assert step["env"] == {"PART": f"${{{{ matrix.part }}}}/{len(parts)}"}
    assert step["run"] == f'{CHECK} --unit-part "$PART"'
    # A part that runs too long reaches check.py's limit, which names the stage and why it stopped, at least five
    # minutes before the job's own timeout, which says only that the job was cancelled.
    assert job["timeout-minutes"] * 60 >= check_runner().unit_limit(len(parts)) + 5 * 60


def test_the_offline_check_fails_unless_every_job_that_runs_check_py_passed():
    checks = jobs("ci.yml")
    job = checks["offline"]
    assert job["if"] == "always()"
    # Every job that runs a part of the offline checks, so none can fail, be cancelled or be skipped unnoticed.
    assert set(job["needs"]) == {
        name for name, other in checks.items() if any("scripts/check.py" in c for c in runs(other))
    }
    (step,) = job["steps"]
    assert step["env"]["RESULTS"] == "${{ join(needs.*.result, ' ') }}"
    assert '[ "$result" = success ] || exit 1' in step["run"]


def test_each_cross_platform_area_has_tagged_tests():
    for name in XPLAT_SPECS:
        assert 'tag: "@xplat"' in (ROOT / "studio/tests/browser" / name).read_text(encoding="utf-8"), name


def integration_command():
    """The parallel run of the suite; test_restore_manifest.py gets a step of its own."""
    (command,) = [
        command for command in runs(jobs("ci.yml")["integration"]) if "-m pytest tests/integration -n" in command
    ]
    return command


def test_the_integration_job_runs_on_the_compose_postgresql_image_with_its_data_on_tmpfs():
    job = jobs("ci.yml")["integration"]
    (service,) = job["services"].values()
    compose = yaml.safe_load((ROOT / "compose.yaml").read_text(encoding="utf-8"))["services"]["postgres"]
    # The same PostgreSQL 17 image, pinned by digest, and the same owner and control database as compose.yaml.
    assert service["image"] == compose["image"] and "@sha256:" in service["image"]
    assert service["env"]["POSTGRES_USER"] == compose["environment"]["POSTGRES_USER"]
    assert service["env"]["POSTGRES_DB"] == compose["environment"]["POSTGRES_DB"]
    assert "--tmpfs /var/lib/postgresql/data" in service["options"]
    assert "--health-cmd" in service["options"]


def test_the_integration_job_points_the_fixtures_at_its_service_on_the_release_gates_port():
    from sqlalchemy import make_url

    job = jobs("ci.yml")["integration"]
    (service,) = job["services"].values()
    (mapping,) = service["ports"]
    host_port, container_port = (int(port) for port in str(mapping).split(":"))
    url = make_url(job["env"]["WEAVE_TEST_DATABASE_URL"])
    # What tests/integration/conftest.py accepts, on the port the release gate's PostgreSQL uses, which the
    # connector tests in tests/integration/connectors/test_postgresql.py also require.
    assert (url.drivername, url.host, url.port, container_port) == ("postgresql+asyncpg", "127.0.0.1", 55433, 5432)
    assert host_port == url.port
    assert (url.username, url.password, url.database) == (
        service["env"]["POSTGRES_USER"],
        service["env"]["POSTGRES_PASSWORD"],
        service["env"]["POSTGRES_DB"],
    )


def test_the_integration_job_marks_its_service_and_installs_the_gates_test_fixture_before_the_tests():
    job = jobs("ci.yml")["integration"]
    commands = runs(job)
    (marker,) = [step for step in job["steps"] if "infra/postgres/init.sql" in step.get("run", "")]
    # The fixtures refuse a database without the marker that infra/postgres/init.sql writes.
    assert "firefly-weave-b1-local-integration" in (ROOT / "infra/postgres/init.sql").read_text(encoding="utf-8")
    assert marker["env"] == {"POSTGRES_CONTAINER": "${{ job.services.postgres.id }}"}
    assert "${{" not in marker["run"] and "-v ON_ERROR_STOP=1" in marker["run"]
    # The release gate installs the same test-only connector package before its integration stage.
    fixture = "uv pip install --no-deps ./tests/fixtures/e2-provider"
    assert '"tests/fixtures/e2-provider"' in (ROOT / "scripts/check.py").read_text(encoding="utf-8")
    pytest_line = integration_command()
    assert commands.index(marker["run"]) < commands.index(fixture) < commands.index(pytest_line)


def test_the_integration_job_runs_the_whole_suite_on_a_manual_run():
    # Off pull requests and main until its timing-dependent tests pass on a hosted runner.
    job = jobs("ci.yml")["integration"]
    assert job["if"] == "github.event_name == 'workflow_dispatch'" and job["runs-on"] == "ubuntu-24.04"
    words = integration_command().split()
    start = words.index("pytest")
    assert " ".join(words[start - 2 : start + 6]) == "python -m pytest tests/integration -n 4 --dist loadfile"
    # The whole suite runs: nothing stops it at the first failure or runs only the last failures.
    assert not {"--maxfail", "-x", "--lf", "--last-failed"} & set(words)


def test_the_restore_manifest_tests_run_once_alone_after_the_parallel_run():
    # They compare every weave_ role on the server between two moments, and the parallel workers create and drop
    # their own login roles throughout the run.
    steps = jobs("ci.yml")["integration"]["steps"]
    path = "tests/integration/test_restore_manifest.py"
    assert f"--deselect {path}" in integration_command()
    parallel = next(index for index, step in enumerate(steps) if step.get("run") == integration_command())
    (alone,) = [index for index, step in enumerate(steps) if f"-m pytest {path}" in step.get("run", "")]
    assert alone > parallel
    assert steps[alone]["if"] == "${{ !cancelled() }}"
    assert " -n " not in steps[alone]["run"] and "--dist" not in steps[alone]["run"]


def test_every_test_the_integration_job_deselects_still_exists():
    # pytest ignores a --deselect that matches nothing: after a rename, the stale entry would go unnoticed and the
    # renamed test would run here without the service it needs.
    words = integration_command().split()
    # A parametrized id is quoted, so that the shell never reads its brackets as a pattern.
    targets = [words[index + 1].strip("'") for index, word in enumerate(words) if word == "--deselect"]
    assert targets
    missing = []
    for target in targets:
        path, _, name = target.partition("::")
        source = ROOT / path
        if not source.is_file() or (name and f"def {name.split('[')[0]}(" not in source.read_text(encoding="utf-8")):
            missing.append(target)
    assert missing == []


def test_the_integration_job_deselects_exactly_the_tests_that_need_what_it_lacks():
    # Pinned so a test can't be skipped on pull requests by adding one more --deselect: every entry here needs a
    # reason, and the release gate still runs all of them.
    words = integration_command().split()
    targets = sorted(words[index + 1].strip("'") for index, word in enumerate(words) if word == "--deselect")
    assert targets == [
        # Kafka, which the job doesn't start.
        "tests/integration/connectors/test_kafka.py",
        "tests/integration/connectors/test_kafka_api.py",
        "tests/integration/connectors/test_kafka_native.py",
        "tests/integration/connectors/test_kafka_tls.py::test_real_sasl_tls_ack_wrong_ca_identity_and_max_value",
        # A locally built native image.
        "tests/integration/connectors/test_postgresql_native.py::test_built_native_sql_executor[image]",
        # The owned Docker context the TLS proof starts its server in.
        "tests/integration/connectors/test_postgresql_tls.py",
        # Keycloak.
        "tests/integration/test_cli_identity.py",
        "tests/integration/test_keycloak.py",
        # A locally built image.
        "tests/integration/test_native_image.py",
        # Failed on a busy runner: it expects the cache to be revalidated within a time a loaded runner can overrun.
        "tests/integration/test_operations_cache_refresh.py::test_policy_change_withholds_until_cache_is_revalidated",
        # Sleeps 1.1 s and expects the overall timeout not to have fired yet, which a busy runner can overrun.
        "tests/integration/test_parallel.py::"
        "test_timely_signal_survives_sibling_suspension_until_recovery_or_overall_timeout[mixed_signal_overall]",
        # Simultaneous completions that can meet the 250 ms lock timeout on a busy runner.
        "tests/integration/test_parallel.py::test_two_replicas_join_once",
        # Runs in a step of its own: it compares every role on the server, which parallel workers create and drop.
        "tests/integration/test_restore_manifest.py",
        # Fails when the held run's random ID sorts late; quarantined here until the test sizes its scan rounds.
        "tests/integration/test_transaction_runtime.py::test_a_held_run_never_stops_the_timeouts_of_runs_after_it",
    ]


def acceptance_harness():
    """scripts/acceptance.py, loaded by path: its stage budgets set the acceptance jobs' timeouts."""
    import importlib.util
    import sys

    spec = importlib.util.spec_from_file_location("weave_acceptance_ci", ROOT / "scripts/acceptance.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def test_the_acceptance_pr_job_runs_on_ubuntu_24_04_with_egress_blocked_and_the_stage_budget():
    module = acceptance_harness()
    job = jobs("acceptance.yml")["pr"]
    assert job["runs-on"] == "ubuntu-24.04"
    assert job["timeout-minutes"] == sum(module.stage_minutes("pr").values())
    command = next(line for line in runs(job) if "scripts/acceptance.py" in line)
    assert "--profile pr" in command and "--block-egress" in command and "dbus-run-session" in command
    (upload,) = [step for step in job["steps"] if step.get("uses", "").startswith("actions/upload-artifact")]
    assert upload["if"] == "always() && steps.acceptance.outputs.scan == 'passed'"
    assert upload["with"]["retention-days"] == 30


def test_the_acceptance_pr_profile_runs_on_every_pull_request_and_push_to_main():
    document = workflow("acceptance.yml")
    triggers = document["on"]
    assert triggers["pull_request"] is None or "paths" not in triggers["pull_request"]
    assert triggers["push"] == {"branches": ["main"]}
    assert "workflow_dispatch" in triggers
    # Like Checks: one run per pull request commit, and every push to main keeps its own run.
    concurrency = document["concurrency"]
    assert concurrency["cancel-in-progress"] == "${{ github.event_name == 'pull_request' }}"
    assert concurrency["group"] == workflow("ci.yml")["concurrency"]["group"]


def test_the_acceptance_workflow_reads_only_and_never_keeps_or_names_credentials():
    # It runs for fork pull requests, so it gets no write token, keeps no checkout credentials and uses no secret.
    text = (WORKFLOWS / "acceptance.yml").read_text(encoding="utf-8")
    document = workflow("acceptance.yml")
    assert document["permissions"] == {}
    assert [job["permissions"] for job in document["jobs"].values()] == [{"contents": "read"}] * len(document["jobs"])
    assert "pull_request_target" not in document["on"]
    checkouts = {
        name: [step for step in job["steps"] if step.get("uses", "").startswith("actions/checkout")]
        for name, job in document["jobs"].items()
    }
    assert set(checkouts) == {"pr", "changes", "cluster"}
    for name, steps in checkouts.items():
        (checkout,) = steps
        assert checkout["with"]["persist-credentials"] is False, name
    assert "secrets." not in text


# Changes that must run the cluster job: the code it proves and the tooling that makes its cluster.
CLUSTER_CHANGES = (
    "src/firefly_weave/deployment_runner/__init__.py",
    "src/firefly_weave/deployments/__init__.py",
    "src/firefly_weave/workers/__init__.py",
    "src/firefly_weave/operations/__init__.py",
    "migrations/env.py",
    "src/firefly_weave/sdk/platform.py",
    "src/firefly_weave/sdk/platform_clusters.py",
    "src/firefly_weave/sdk/client.py",
    "src/firefly_weave/sdk/token_relay.py",
    "src/firefly_weave/sdk/worker_auth.py",
    "src/firefly_weave/private_origins.py",
    "src/firefly_weave/cli/platform.py",
    "src/firefly_weave/cli/cluster_operations.py",
    "studio/src/app/operate/clusters/approvals-inbox.ts",
    "tests/e2e/test_operations_cluster.py",
    "tests/fixtures/operations-worker/main.py",
    "Dockerfile",
    "tests/acceptance/versions.toml",
)
# Changes that must not: the harness changes on most pull requests, and look-alike paths.
OTHER_CHANGES = (
    "scripts/acceptance.py",
    "docs/operations/kubernetes.md",
    "tests/e2e/test_operations_compose.py",
    "workers/files/Dockerfile",
    "tests/acceptance/fixtures/acme_api/Dockerfile",
    "src/firefly_weave/workers_extra/pool.py",
    "src/firefly_weave/sdk/platform/nested.py",
    "src/firefly_weave/cli/platform_extra.py",
    "src/firefly_weave/sdk/clients/session.py",
    "tests/unit/test_private_origins.py",
    "tests/fixtures/operations-worker-legacy/main.py",
    "studio/src/app/operations/page.ts",
    "tests/unit/migrations/test_example.py",
)


def changes_step():
    (step,) = [step for step in jobs("acceptance.yml")["changes"]["steps"] if step.get("id") == "paths"]
    return step


def test_the_changes_job_reads_only_and_diffs_the_pull_request_commits_through_the_environment():
    job = jobs("acceptance.yml")["changes"]
    # A draft skips it, and with it the cluster job, which reads its output.
    assert job["if"] == "github.event_name == 'pull_request' && github.event.pull_request.draft == false"
    assert job["permissions"] == {"contents": "read"}
    (checkout,) = [step for step in job["steps"] if step.get("uses", "").startswith("actions/checkout")]
    # The whole history, so the merge base of both commits is there.
    assert checkout["with"] == {"fetch-depth": 0, "persist-credentials": False}
    step = changes_step()
    assert step["env"]["BASE"] == "${{ github.event.pull_request.base.sha }}"
    assert step["env"]["HEAD"] == "${{ github.event.pull_request.head.sha }}"
    # Nothing from the event is pasted into the script; a moved file counts on both sides.
    assert "${{" not in step["run"]
    assert 'git diff --name-only --no-renames "$BASE...$HEAD"' in step["run"]


def test_the_changes_job_tells_the_cluster_job_whether_to_run():
    job = jobs("acceptance.yml")["changes"]
    assert job["outputs"] == {"cluster": "${{ steps.paths.outputs.cluster }}"}
    script = changes_step()["run"]
    assert "then cluster=true; else cluster=false; fi" in script
    assert 'echo "cluster=$cluster" >> "$GITHUB_OUTPUT"' in script


# The changes job runs on Linux, and Windows has no POSIX bash of its own: its bash.exe may start WSL instead.
POSIX_ONLY = pytest.mark.skipif(sys.platform == "win32", reason="needs a POSIX bash, which the changes job has")


# A fake git for the changes script: it records its arguments and prints $CHANGED as `git diff --name-only` would.
LISTING_GIT = 'git() { printf "%s\\n" "$*" >> "$GIT_ARGS"; printf "%s" "$CHANGED"; }'


def run_changes_script(tmp_path, git, changed=""):
    """The changes job's own script, run as GitHub runs a bash step (bash -eo pipefail), with `git` defined as a
    shell function so that no PATH lookup reaches the real one. Returns the process and the output file."""
    step = changes_step()
    output = tmp_path / "github-output"
    env = {
        "PATH": os.environ["PATH"],
        "BASE": "1111111",
        "HEAD": "2222222",
        "CLUSTER_PATHS": step["env"]["CLUSTER_PATHS"],
        "GITHUB_OUTPUT": output.as_posix(),
        "GIT_ARGS": (tmp_path / "git-args").as_posix(),
        "CHANGED": changed,
    }
    bash = shutil.which("bash")
    assert bash is not None
    script = git + "\n" + step["run"]
    process = subprocess.run(
        [bash, "--noprofile", "--norc", "-eo", "pipefail", "-c", script], env=env, capture_output=True, text=True
    )
    return process, output


@POSIX_ONLY
@pytest.mark.parametrize(
    ("changed", "count", "cluster"),
    [
        ("", 0, "false"),
        ("docs/operations/kubernetes.md\nsrc/firefly_weave/sdk/platform_clusters.py\nDockerfile\n", 2, "true"),
        ("scripts/acceptance.py\ndocs/operations/kubernetes.md\n", 0, "false"),
    ],
    ids=["empty", "matching", "non-matching"],
)
def test_the_changes_script_tells_the_cluster_job_to_run_only_for_changes_on_the_cluster_path(
    tmp_path, changed, count, cluster
):
    process, output = run_changes_script(tmp_path, LISTING_GIT, changed)
    assert process.returncode == 0, process.stderr
    assert (tmp_path / "git-args").read_text() == "diff --name-only --no-renames 1111111...2222222\n"
    assert output.read_text() == f"cluster={cluster}\n"
    assert process.stdout == f"{count} changed file(s) on the cluster path: cluster={cluster}\n"


@POSIX_ONLY
def test_the_changes_script_fails_instead_of_skipping_the_cluster_job_when_git_cannot_list_the_changes(tmp_path):
    process, output = run_changes_script(tmp_path, 'git() { echo "fatal: bad revision" >&2; return 128; }')
    assert process.returncode == 128
    assert "fatal: bad revision" in process.stderr
    assert not output.exists()


def test_the_cluster_path_covers_the_code_and_tooling_the_cluster_job_proves():
    pattern = re.compile(changes_step()["env"]["CLUSTER_PATHS"])
    assert [path for path in CLUSTER_CHANGES if not (ROOT / path).is_file()] == []
    assert [path for path in CLUSTER_CHANGES if not pattern.search(path)] == []
    assert [path for path in OTHER_CHANGES if pattern.search(path)] == []


def test_the_cluster_job_runs_for_cluster_changes_and_manual_runs_unless_cancelled():
    document = workflow("acceptance.yml")
    job = document["jobs"]["cluster"]
    assert job["needs"] == "changes"
    # Manual runs skip the changes job, and a skipped need skips this job unless its condition checks the run's
    # status itself.
    assert job["if"] == (
        "${{ !cancelled() && (github.event_name == 'workflow_dispatch' || needs.changes.outputs.cluster == 'true') }}"
    )
    assert job["runs-on"] == "ubuntu-24.04"
    profile = document["on"]["workflow_dispatch"]["inputs"]["profile"]
    assert (profile["type"], profile["options"], profile["default"]) == ("choice", ["cluster", "k3d"], "cluster")


def test_the_cluster_job_has_the_cluster_stage_budget_plus_the_journeys():
    job = jobs("acceptance.yml")["cluster"]
    journeys = 30
    assert job["timeout-minutes"] == sum(acceptance_harness().stage_minutes("cluster").values()) + journeys


def test_the_cluster_job_reads_only_and_takes_the_profile_and_run_from_the_environment():
    job = jobs("acceptance.yml")["cluster"]
    assert job["permissions"] == {"contents": "read"}
    assert job["env"]["ACCEPTANCE_PROFILE"] == "${{ inputs.profile || 'cluster' }}"
    harness = [command for command in runs(job) if "scripts/acceptance.py" in command]
    assert len(harness) == 2
    for command in harness:
        assert '--profile "$ACCEPTANCE_PROFILE" --run-id "$ACCEPTANCE_RUN_ID" --docker-context default' in command
    assert [command for command in runs(job) if "${{" in command] == []


def test_the_cluster_job_keeps_the_run_for_the_journeys_then_always_tears_it_down():
    steps = jobs("acceptance.yml")["cluster"]["steps"]

    def find(text):
        (index,) = [index for index, item in enumerate(steps) if text in item.get("run", "")]
        return index

    first = find("--stages prepare,up,run")
    journeys = find("-m real_operations")
    last = find("--stages collect,scan,down")
    assert first < journeys < last
    assert "--block-egress --keep" in steps[first]["run"] and "dbus-run-session" in steps[first]["run"]
    assert 'WEAVE_ACC_RUN_DIR="$GITHUB_WORKSPACE/build/acceptance/$ACCEPTANCE_RUN_ID"' in steps[journeys]["run"]
    assert "tests/e2e/test_operations_cluster.py" in steps[journeys]["run"]
    # down removes everything only without --keep, and runs after any failure.
    assert steps[last]["if"] == "always()" and "--keep" not in steps[last]["run"]
    assert steps[last]["id"] == "acceptance"
    (upload,) = [step for step in steps if step.get("uses", "").startswith("actions/upload-artifact")]
    assert upload["if"] == "always() && steps.acceptance.outputs.scan == 'passed'"


def test_only_the_cluster_jobs_journeys_must_find_a_cluster():
    """There a run without a cluster fails the journeys instead of skipping them, so the job can't pass having proven
    nothing; a developer's run without one still skips them."""
    steps = jobs("acceptance.yml")["cluster"]["steps"]
    (journeys,) = [step for step in steps if "-m real_operations" in step.get("run", "")]
    assert journeys["env"] == {"WEAVE_ACC_CLUSTER_REQUIRED": "true"}
    texts = [path.read_text(encoding="utf-8") for path in sorted(WORKFLOWS.glob("*.yml"))]
    assert sum(text.count("WEAVE_ACC_CLUSTER_REQUIRED") for text in texts) == 1


def cluster_journeys():
    """tests/e2e/test_operations_cluster.py, loaded by path as the acceptance harness is."""
    import importlib.util

    spec = importlib.util.spec_from_file_location(
        "weave_cluster_journeys_ci", ROOT / "tests/e2e/test_operations_cluster.py"
    )
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def journeys_outcome(journeys):
    """How the journeys' run ends without a cluster: pytest's Skipped or Failed, and its message. pytest.raises
    can't tell them apart here, since a Skipped it doesn't expect would only skip this test."""
    try:
        journeys.prepared_run()
    except (pytest.skip.Exception, pytest.fail.Exception) as ended:
        return type(ended), str(ended)
    raise AssertionError("the journeys found a run")


@pytest.mark.skipif(sys.platform == "win32", reason="the cluster journeys run only on Linux and macOS")
@pytest.mark.parametrize(("required", "outcome"), [("true", pytest.fail.Exception), (None, pytest.skip.Exception)])
def test_the_cluster_journeys_fail_without_a_cluster_only_where_one_is_required(monkeypatch, required, outcome):
    journeys = cluster_journeys()
    if required is None:
        monkeypatch.delenv("WEAVE_ACC_CLUSTER_REQUIRED", raising=False)
    else:
        monkeypatch.setenv("WEAVE_ACC_CLUSTER_REQUIRED", required)
    monkeypatch.delenv("WEAVE_ACC_RUN_DIR", raising=False)
    ended, message = journeys_outcome(journeys)
    assert ended is outcome and message.startswith("Set WEAVE_ACC_RUN_DIR to a kept acceptance run")
    # A kept run whose prepare stage made no cluster: the pr profile's.
    monkeypatch.setenv("WEAVE_ACC_RUN_DIR", str(ROOT / "build/acceptance/run-without-cluster"))
    found = SimpleNamespace(context="colima-weave-tests", config={})
    monkeypatch.setattr(journeys, "_harness", lambda: SimpleNamespace(Run=lambda path: found))
    ended, message = journeys_outcome(journeys)
    assert ended is outcome and message.startswith("The run has no cluster")


def test_the_changes_and_cluster_jobs_use_only_the_actions_the_pr_job_pins():
    acceptance = jobs("acceptance.yml")
    pinned = {step["uses"] for step in acceptance["pr"]["steps"] if "uses" in step}
    for name in ("changes", "cluster"):
        used = {step["uses"] for step in acceptance[name]["steps"] if "uses" in step}
        assert used and used <= pinned, name


SCANS = "security-scans.yml"
# Each scan job, the tool it installs, and where that tool's releases are published.
SCANNERS = {
    "secrets": ("gitleaks", "https://github.com/gitleaks/gitleaks/releases/download/"),
    "files": ("trivy", "https://github.com/aquasecurity/trivy/releases/download/"),
}


def install_step(job_name):
    (step,) = [step for step in jobs(SCANS)[job_name]["steps"] if step.get("name", "").startswith("Install ")]
    return step


def test_the_security_scans_run_for_every_pull_request_and_push_to_main_with_no_secret():
    # Fork pull requests run them too: the jobs read only, keep no checkout credentials and name no secret, and no
    # trigger that runs with the repository's secrets (pull_request_target, workflow_run) starts them.
    document = workflow(SCANS)
    assert document["on"] == {"pull_request": None, "push": {"branches": ["main"]}, "workflow_dispatch": None}
    assert "secrets." not in (WORKFLOWS / SCANS).read_text(encoding="utf-8")
    assert set(document["jobs"]) == set(SCANNERS)
    for name, job in document["jobs"].items():
        assert job["runs-on"] == "ubuntu-24.04", name
        (checkout,) = [step for step in job["steps"] if step.get("uses", "").startswith("actions/checkout@")]
        assert checkout["with"]["persist-credentials"] is False, name


# Stands in for curl: copies $RELEASE to the --output path and records the URL it was asked for.
FAKE_CURL = """#!/usr/bin/env bash
while [ $# -gt 0 ]; do
  case "$1" in
    --output) output=$2; shift 2 ;;
    https://*) echo "$1" >> "$URLS"; shift ;;
    *) shift ;;
  esac
done
cp "$RELEASE" "$output"
"""


def run_install(tmp_path, job_name, pinned=None):
    """The job's install step, as GitHub's bash runs it, against a release archive holding a stand-in for the tool.
    Only curl is stubbed: sha256sum, cut and tar are the real ones. Without `pinned`, the step's SHA-256 is the
    archive's own."""
    tool, _ = SCANNERS[job_name]
    step = install_step(job_name)
    staging, tools, runner = tmp_path / "staging", tmp_path / "bin", tmp_path / "runner"
    for folder in (staging, tools, runner):
        folder.mkdir()
    (staging / tool).write_text(f'#!/usr/bin/env bash\necho "{tool} ran: $*"\n', encoding="utf-8")
    (staging / "LICENSE").write_text("license\n", encoding="utf-8")
    (staging / tool).chmod(0o755)
    archive = tmp_path / "release.tar.gz"
    with tarfile.open(archive, "w:gz") as bundle:
        for name in ("LICENSE", tool):
            bundle.add(staging / name, arcname=name)
    (tools / "curl").write_text(FAKE_CURL, encoding="utf-8")
    (tools / "curl").chmod(0o755)
    environment = {
        "PATH": f"{tools}{os.pathsep}{os.environ['PATH']}",
        "RUNNER_TEMP": runner.as_posix(),
        "RELEASE": archive.as_posix(),
        "URLS": (tmp_path / "urls").as_posix(),
        "VERSION": step["env"]["VERSION"],
        "SHA256": pinned or hashlib.sha256(archive.read_bytes()).hexdigest(),
    }
    bash = shutil.which("bash")
    assert bash is not None
    process = subprocess.run(
        [bash, "--noprofile", "--norc", "-eo", "pipefail", "-c", step["run"]],
        env=environment,
        capture_output=True,
        text=True,
    )
    urls = (tmp_path / "urls").read_text(encoding="utf-8").splitlines() if (tmp_path / "urls").exists() else []
    return process, runner / tool / tool, urls


@pytest.mark.parametrize("job_name", sorted(SCANNERS))
def test_each_scanner_is_one_pinned_release_with_its_sha256(job_name):
    step = install_step(job_name)
    assert re.fullmatch(r"\d+\.\d+\.\d+", step["env"]["VERSION"])
    assert re.fullmatch(r"[0-9a-f]{64}", step["env"]["SHA256"])


@POSIX_ONLY
@pytest.mark.parametrize("job_name", sorted(SCANNERS))
def test_a_scanner_whose_download_matches_its_pinned_sha256_is_installed_and_run(tmp_path, job_name):
    tool, releases = SCANNERS[job_name]
    process, binary, urls = run_install(tmp_path, job_name)
    assert process.returncode == 0, process.stderr
    assert binary.is_file() and f"{tool} ran:" in process.stdout
    (url,) = urls
    assert url.startswith(f"{releases}v{install_step(job_name)['env']['VERSION']}/")


@POSIX_ONLY
@pytest.mark.parametrize("job_name", sorted(SCANNERS))
def test_a_scanner_whose_download_differs_from_its_pinned_sha256_is_never_unpacked(tmp_path, job_name):
    tool, _ = SCANNERS[job_name]
    process, binary, _ = run_install(tmp_path, job_name, pinned="0" * 64)
    assert process.returncode != 0
    assert not binary.exists() and f"{tool} ran:" not in process.stdout
    assert "not the pinned" in process.stdout


def test_the_secret_scan_checks_the_files_and_each_new_commit_against_the_reviewed_baseline():
    job = jobs(SCANS)["secrets"]
    (checkout,) = [step for step in job["steps"] if step.get("uses", "").startswith("actions/checkout@")]
    # The whole history, so that both ends of a pull request's or a push's commits are there.
    assert checkout["with"]["fetch-depth"] == 0
    (files,) = [step for step in job["steps"] if '/gitleaks" dir ' in step.get("run", "")]
    (commits,) = [step for step in job["steps"] if '/gitleaks" git ' in step.get("run", "")]
    for step in (files, commits):
        assert "--config .gitleaks.toml" in step["run"] and "--redact" in step["run"]
    assert commits["if"] == "github.event_name != 'workflow_dispatch'"
    pull_request = "${{ github.event_name == 'pull_request' && github.event.pull_request"
    assert commits["env"] == {
        "BASE": f"{pull_request}.base.sha || github.event.before }}}}",
        "HEAD": f"{pull_request}.head.sha || github.sha }}}}",
    }
    # The commits reach the script through the environment, never pasted into it.
    assert '--log-opts="$BASE..$HEAD"' in commits["run"] and "${{" not in commits["run"]


def run_commit_scan(tmp_path, base=None, head=None):
    """The commit scan step, as GitHub's bash runs it, in a repository of three commits and with a stand-in gitleaks
    that records its arguments. Without `base` and `head`, it scans the last two commits."""
    (step,) = [step for step in jobs(SCANS)["secrets"]["steps"] if '/gitleaks" git ' in step.get("run", "")]
    repo, runner = tmp_path / "repo", tmp_path / "runner"
    repo.mkdir()
    (runner / "gitleaks").mkdir(parents=True)
    (runner / "gitleaks/gitleaks").write_text('#!/usr/bin/env bash\necho "$*" >> "$CALLS"\n', encoding="utf-8")
    (runner / "gitleaks/gitleaks").chmod(0o755)

    def git(*args):
        command = ["git", "-c", "user.name=Scan", "-c", "user.email=scan@example.com", *args]
        return subprocess.run(command, cwd=repo, check=True, capture_output=True, text=True).stdout.strip()

    git("init", "-q")
    for number in range(3):
        (repo / "file.txt").write_text(f"{number}\n", encoding="utf-8")
        git("add", "file.txt")
        git("commit", "-q", "-m", f"commit {number}")
    environment = {
        "PATH": os.environ["PATH"],
        "HOME": tmp_path.as_posix(),
        "RUNNER_TEMP": runner.as_posix(),
        "CALLS": (tmp_path / "calls").as_posix(),
        "BASE": base or git("rev-parse", "HEAD~2"),
        "HEAD": head or git("rev-parse", "HEAD"),
    }
    bash = shutil.which("bash")
    assert bash is not None
    process = subprocess.run(
        [bash, "--noprofile", "--norc", "-eo", "pipefail", "-c", step["run"]],
        cwd=repo,
        env=environment,
        capture_output=True,
        text=True,
    )
    calls = (tmp_path / "calls").read_text(encoding="utf-8").splitlines() if (tmp_path / "calls").exists() else []
    return process, calls, environment


@POSIX_ONLY
def test_the_commit_scan_scans_exactly_the_new_commits(tmp_path):
    process, calls, environment = run_commit_scan(tmp_path)
    assert process.returncode == 0, process.stderr
    assert "2 new commit(s) to scan" in process.stdout
    (call,) = calls
    assert call.endswith(f"--log-opts={environment['BASE']}..{environment['HEAD']}")


@POSIX_ONLY
@pytest.mark.parametrize("missing", ["BASE", "HEAD"])
def test_the_commit_scan_fails_when_either_end_is_not_in_the_checkout(tmp_path, missing):
    # gitleaks scans nothing and still passes when git cannot read the range, as with a base commit the checkout lacks.
    unknown = "0123456789abcdef0123456789abcdef01234567"
    process, calls, _ = run_commit_scan(tmp_path, **{missing.lower(): unknown})
    assert process.returncode != 0
    assert calls == []
    assert f"::error::The {missing.lower()} commit {unknown} is not in the checkout" in process.stdout


def test_every_accepted_secret_finding_names_its_rule_its_files_its_exact_value_and_why():
    # An entry that left out the value would accept any secret in the file; one that left out the file would accept
    # the value anywhere.
    config = tomllib.loads((ROOT / ".gitleaks.toml").read_text(encoding="utf-8"))
    assert config["extend"] == {"useDefault": True}
    assert set(config) == {"title", "extend", "allowlists"}
    for entry in config["allowlists"]:
        assert set(entry) == {"description", "targetRules", "condition", "paths", "regexes"}, entry
        assert entry["description"].strip() and entry["targetRules"] and entry["condition"] == "AND"
        assert all(path.startswith("^") and path.endswith("$") for path in entry["paths"]), entry["paths"]
        assert all(regex.startswith("^") and regex.endswith("$") for regex in entry["regexes"]), entry["regexes"]


def test_the_reviewed_secret_findings_are_where_gitleaks_reads_them_without_a_config_flag():
    # gitleaks reads <source>/.gitleaks.toml when no --config names another file. A copy anywhere else would hold the
    # reviewed findings for the workflow only, and a scan or pre-commit hook on a contributor's machine would report
    # them again.
    assert (ROOT / ".gitleaks.toml").is_file()
    assert sorted(path.name for path in (ROOT / ".github").rglob("*gitleaks*.toml")) == []


def test_each_accepted_secret_finding_names_its_file_whether_the_scan_path_is_relative_or_absolute():
    # gitleaks matches an accepted path against the file's path as the scan names it: `dir .` in the workflow gives
    # docs/..., a scan given the checkout's full path gives /home/runner/work/.../docs/.... Both must name the file,
    # and only that file: a path that merely ends or starts with the same characters (xdocs/..., ....md.orig) is
    # another file, where the reviewed value is not known to be harmless.
    config = tomllib.loads((ROOT / ".gitleaks.toml").read_text(encoding="utf-8"))
    tracked = (
        subprocess.run(["git", "ls-files", "-z"], cwd=ROOT, capture_output=True, check=True).stdout.decode().split("\0")
    )
    for entry in config["allowlists"]:
        for pattern in entry["paths"]:
            named = [name for name in tracked if re.search(pattern, name)]
            assert named, pattern
            for name in named:
                assert re.search(pattern, f"/home/runner/work/firefly-weave/firefly-weave/{name}"), (pattern, name)
                for near_miss in (f"x{name}", f"/checkout/x{name}", f"{name}.orig", f"{name}/x"):
                    assert re.search(pattern, near_miss) is None, (pattern, near_miss)


def test_every_ignored_dependency_advisory_names_why_and_expires():
    # osv-scanner reads osv-scanner.toml next to each lockfile. An entry without a date would hide the advisory for
    # good, and so would a date years away; one with the deprecated ignoreUntil key is read by older releases only.
    # An ignore lasts at most 120 days, about one quarter plus a month to land the upgrade, so each advisory is
    # reviewed again at least that often. The bound only loosens as days pass, so a date that passes once keeps
    # passing; after it, osv-scanner itself reports the advisory again.
    latest_expiry = datetime.date.today() + datetime.timedelta(days=120)
    config = tomllib.loads((ROOT / "desktop/src-tauri/osv-scanner.toml").read_text(encoding="utf-8"))
    assert set(config) == {"IgnoredVulns"}
    assert config["IgnoredVulns"]
    for entry in config["IgnoredVulns"]:
        assert set(entry) == {"id", "effectiveUntil", "reason"}, entry
        assert re.fullmatch(r"(?:RUSTSEC-\d{4}-\d{4}|GHSA(?:-[0-9a-z]{4}){3})", entry["id"]), entry["id"]
        assert type(entry["effectiveUntil"]) is datetime.date, entry
        assert entry["effectiveUntil"] <= latest_expiry, entry
        assert len(entry["reason"].split()) >= 10, entry


def test_each_reviewed_semgrep_finding_names_one_weave_step_and_never_a_github_workflow():
    # A scan accepts a finding only where the context occurs once and the expression sits inside it. The review of the
    # mutable-tag rule holds for Weave steps only: a GitHub workflow's tag can move, so it must never be accepted there.
    reviewed = runpy.run_path(str(ROOT / "scripts/security_corpus.py"))["REVIEWED_DISPOSITIONS"]
    assert reviewed
    for entry in reviewed:
        assert set(entry) == {"rule", "path", "context", "expressions", "reason"}, entry
        assert entry["reason"].strip() and entry["expressions"]
        text = (ROOT / entry["path"]).read_text(encoding="utf-8")
        assert text.count(entry["context"]) == 1, entry
        assert all(expression in entry["context"] for expression in entry["expressions"]), entry
        if entry["rule"].endswith("github-actions-mutable-action-tag"):
            assert entry["path"].endswith(".workflow.yaml") and not entry["path"].startswith(".github/"), entry
            assert entry["context"].count("uses:") == 1, entry
            assert all(
                re.fullmatch(r"uses: [a-z][a-z0-9.-]*@\d+\.\d+\.\d+", expression) for expression in entry["expressions"]
            ), entry


def test_no_run_script_pastes_an_expression_into_the_shell():
    # GitHub expands ${{ }} into the script text before the shell starts, so a value reaches the shell as code. Each
    # step passes its values through env instead, which also keeps every script plain shell that a scanner parses.
    pasted = [
        (path.name, name, step.get("name") or step["run"].splitlines()[0])
        for path in sorted((ROOT / ".github/workflows").glob("*.yml"))
        for name, job in yaml.safe_load(path.read_text(encoding="utf-8"))["jobs"].items()
        for step in job.get("steps", [])
        if "${{" in step.get("run", "")
    ]
    assert pasted == []


def test_the_file_scan_fails_on_high_and_critical_findings_with_its_releases_own_checks():
    (scan,) = [step for step in jobs(SCANS)["files"]["steps"] if '/trivy" fs ' in step.get("run", "")]
    words = scan["run"].split()
    for flag, value in (("--scanners", "vuln,misconfig"), ("--severity", "HIGH,CRITICAL"), ("--exit-code", "1")):
        assert words[words.index(flag) + 1] == value, flag
    # The infrastructure checks built into the pinned release, not the newest ones it would download.
    assert "--skip-check-update" in words
