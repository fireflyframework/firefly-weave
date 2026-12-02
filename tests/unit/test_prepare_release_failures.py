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

"""A failed release preparation says which step failed and why, with secrets redacted."""

import importlib.util
import sys
import tarfile
import time
import tomllib
from pathlib import Path

import pytest

from firefly_weave.sdk.deployment import DeploymentError

ROOT = Path(__file__).resolve().parents[2]
VERSION = tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]["version"]
# A GitHub token's shape: ghp_ and at least 36 letters and digits.
TOKEN = "ghp_" + "A1b2C3d4" * 5


def script(name, module_name):
    spec = importlib.util.spec_from_file_location(module_name, ROOT / "scripts" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module


def failed_build(tmp_path, monkeypatch, capsys, lines):
    """What the preparation prints when uv build fails after printing ``lines``."""
    module = script("prepare_release", "weave_prepare_release")

    def command(argv, *, log_path, **kwargs):
        # As run_command does: the command's output goes to its log, and the error it raises is value-free.
        assert "build" in argv
        log_path.write_text("\n".join(lines) + "\n")
        raise DeploymentError("Worker operation failed; check inputs and prerequisites.")

    monkeypatch.setattr(module, "run_command", command)
    assert module.main(["--root", str(ROOT), "--output", str(tmp_path / "release")]) == 1
    out, err = capsys.readouterr()
    assert out == ""
    return err


def test_a_failed_uv_build_names_its_step_and_ends_with_its_log_redacted(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("https_proxy", "http://builder:s3%40lt@proxy.example:3128")
    monkeypatch.setenv("WEAVE_INDEX_TOKEN", "index-secret-value")
    lines = [f"Resolving step {n}" for n in range(50)]
    lines += [
        f"error: the index refused {TOKEN}",
        "via http://builder:s3%40lt@proxy.example:3128 as builder:s3@lt",
        "with index-secret-value",
    ]
    err = failed_build(tmp_path, monkeypatch, capsys, lines)
    shown = err.splitlines()
    assert shown[:2] == [
        "Release preparation failed at uv build: "
        "DeploymentError: Worker operation failed; check inputs and prerequisites.",
        f"The last lines of {tmp_path / 'release' / 'build.log'}:",
    ]
    assert shown[2:] == [
        *[f"Resolving step {n}" for n in range(23, 50)],
        "error: the index refused [redacted]",
        "via http://[redacted]@proxy.example:3128 as [redacted]",
        "with [redacted]",
    ]
    # The acceptance harness shows the last 40 lines of a failed command's error output.
    assert len(shown) <= 40
    for secret in (TOKEN, "s3%40lt", "s3@lt", "index-secret-value"):
        assert secret not in err


def test_each_line_of_a_secret_that_spans_lines_is_redacted(tmp_path, monkeypatch, capsys):
    secret = ["first-line-of-the-secret", "second-line-of-the-secret", "third-line-of-the-secret"]
    monkeypatch.setenv("DEPLOY_SECRET", "\n".join(secret))
    # The log prints the lines apart, so no line holds the whole value.
    err = failed_build(tmp_path, monkeypatch, capsys, ["Building", *(f"read {line}" for line in secret), "done"])
    assert err.splitlines()[-5:] == ["Building", "read [redacted]", "read [redacted]", "read [redacted]", "done"]
    for line in secret:
        assert line not in err


def test_a_private_key_block_that_starts_above_the_shown_lines_is_redacted(tmp_path, monkeypatch, capsys):
    body = [f"MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC{n:02d}" for n in range(40)]
    key = ["-----BEGIN PRIVATE KEY-----", *body, "-----END PRIVATE KEY-----"]
    lines = [f"Resolving step {n}" for n in range(5)] + key + ["error: the build backend failed"]
    err = failed_build(tmp_path, monkeypatch, capsys, lines)
    # The last 30 lines start inside the key, below its BEGIN line.
    assert "BEGIN PRIVATE KEY" not in err
    assert err.splitlines()[-1] == "error: the build backend failed"
    for line in body:
        assert line not in err


def test_the_failed_step_is_named_whole_even_when_a_secret_shares_its_words(tmp_path, monkeypatch, capsys):
    # A secret-named variable whose value is a word of the step's name hides that word in the log, not in the name.
    monkeypatch.setenv("SSH_AUTH_SOCK", "build")
    err = failed_build(tmp_path, monkeypatch, capsys, ["build backend: build failed"])
    assert err.splitlines()[0].startswith("Release preparation failed at uv build: DeploymentError: ")
    assert err.splitlines()[-1] == "[redacted] backend: [redacted] failed"


def test_the_credentials_of_every_url_in_a_variable_are_redacted(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv(
        "UV_EXTRA_INDEX_URL", "https://alice:first-pass@one.example/simple https://bob:second-pass@two.example/simple"
    )
    err = failed_build(tmp_path, monkeypatch, capsys, ["signed in as alice:first-pass", "signed in as bob:second-pass"])
    assert err.splitlines()[-2:] == ["signed in as [redacted]", "signed in as [redacted]"]


def test_a_missing_input_file_names_the_file_the_preparation_could_not_read(tmp_path, monkeypatch, capsys):
    module = script("prepare_release", "weave_prepare_release")
    source = tmp_path / "source"
    for relative in ("Dockerfile", "docker/worker.Dockerfile", "scripts/image_identity.py", "examples/worker/main.py"):
        (source / relative).parent.mkdir(parents=True, exist_ok=True)
        (source / relative).write_text("present\n")
    (source / "examples/worker/manifest.json").write_text("{}\n")
    # The fixture worker's folder is there, its main.py isn't.
    (source / "tests/fixtures/operations-worker").mkdir(parents=True)

    def command(argv, **kwargs):
        artifacts = Path(argv[argv.index("--out-dir") + 1])
        artifacts.mkdir()
        (artifacts / f"firefly_weave-{VERSION}-py3-none-any.whl").write_bytes(b"exact wheel bytes")
        with tarfile.open(artifacts / f"firefly_weave-{VERSION}.tar.gz", "w:gz"):
            pass
        return b"built"

    monkeypatch.setattr(module, "run_command", command)
    assert module.main(["--root", str(source), "--output", str(tmp_path / "release")]) == 1
    out, err = capsys.readouterr()
    assert out == ""
    assert err == (
        "Release preparation failed at read tests/fixtures/operations-worker/main.py: "
        "FileNotFoundError: [Errno 2] No such file or directory: 'main.py'\n"
    )


def test_the_acceptance_job_log_shows_why_release_preparation_failed(tmp_path):
    # The harness's prepare stage runs the script as here and shows its error output; this output directory exists.
    acceptance = script("acceptance", "weave_acceptance_prepare_release")
    private = tmp_path / "private"
    private.mkdir(mode=0o700)
    recorder = acceptance.Recorder(deadline=time.monotonic() + 60, private=private, stage="prepare")
    release = private / "prepare-release"
    release.mkdir()
    argv = [sys.executable, str(ROOT / "scripts/prepare_release.py"), "--root", str(ROOT), "--output", str(release)]
    with pytest.raises(acceptance.StageFailed) as failed:
        recorder.run(argv, show_error=True)
    assert str(failed.value).splitlines()[-2:] == [
        "The last lines of its error output:",
        "Release preparation failed at create the output directory: "
        "ValueError: Release destination must be new with an existing parent",
    ]
