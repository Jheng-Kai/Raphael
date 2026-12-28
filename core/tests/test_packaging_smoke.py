import csv
import importlib.util
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

CORE = Path(__file__).resolve().parents[1]

pytestmark = pytest.mark.skipif(
    sys.platform not in {"win32", "darwin"}, reason="the smoke test starts the Windows or macOS executable"
)


@pytest.fixture(scope="module")
def smoke():
    spec = importlib.util.spec_from_file_location(
        "raphael_packaging_smoke", CORE / "packaging" / "smoke.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="module")
def launcher(tmp_path_factory):
    if not sys.executable.isascii():
        pytest.skip("a batch file cannot name a Python in a non-ASCII path")
    folder = tmp_path_factory.mktemp("launcher")
    if sys.platform == "win32":
        path = folder / "raphael-core.cmd"
        path.write_text(f'@echo off\r\n"{sys.executable}" -m raphael_core %*\r\n', encoding="ascii")
    else:
        path = folder / "raphael-core"
        path.write_text(f'#!/bin/sh\nexec "{sys.executable}" -m raphael_core "$@"\n', encoding="ascii")
        path.chmod(0o755)
    return path


@pytest.fixture(scope="module")
def report(smoke, launcher):
    return smoke.smoke(launcher)


def process_is_running(pid):
    if sys.platform == "win32":
        listed = subprocess.run(
            ["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"],
            capture_output=True, text=True, errors="replace", timeout=5, check=True,
        ).stdout
        return any(row[1:2] == [str(pid)] for row in csv.reader(listed.splitlines()))
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def test_rpc_close_kills_the_launched_process_tree(smoke, launcher, tmp_path):
    package = tmp_path / "raphael_core"
    package.mkdir()
    (package / "__init__.py").touch()
    stop = package / "stop-child"
    child_code = (
        "import os, sys, time\n"
        "from pathlib import Path\n"
        "stop = Path(sys.argv[1])\n"
        "print(os.getpid(), flush=True)\n"
        "for _ in range(600):\n"
        "    if stop.exists():\n"
        "        break\n"
        "    time.sleep(0.1)\n"
    )
    (package / "__main__.py").write_text(
        "import json, os, subprocess, sys\n"
        "from pathlib import Path\n"
        "child = subprocess.Popen(\n"
        f"    [sys.executable, '-c', {child_code!r}, str(Path(__file__).with_name('stop-child'))],\n"
        "    stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,\n"
        ")\n"
        "pid = int(child.stdout.readline())\n"
        "print(json.dumps({'jsonrpc': '2.0', 'method': 'ready', 'params': {'pid': pid}}), flush=True)\n"
        "sys.stdin.buffer.read()\n"
        "os._exit(0)\n",
        encoding="ascii",
    )
    rpc = smoke.RpcProcess(launcher, tmp_path, {"PYTHONPATH": str(tmp_path)})
    try:
        try:
            pid = rpc.wait_for_notification("ready", timeout=10)["pid"]
        finally:
            rpc.close()
        deadline = time.monotonic() + 3
        while process_is_running(pid):
            assert time.monotonic() < deadline, f"Child process {pid} survived RpcProcess.close()"
            time.sleep(0.05)
    finally:
        stop.touch()


def test_both_passes_pass_on_the_development_core(report):
    assert report["passed"] is True and report["paid_api_called"] is False
    assert report["keyring_backend"] == "keyring.backends.fail.Keyring"
    cleanup = report["cleanup_pass"]
    assert cleanup["passed"] is True and cleanup["fake_llm"] is True and cleanup["cleaned"] is True
    assert cleanup["languages"] == ["zh-TW", "zh-HK", "zh-CN"]
    assert cleanup["exit_code"] == 0 and report["exit_code"] == 0


def test_the_second_pass_dictates_with_cleanup_and_the_first_without(smoke, report):
    dictations = [
        call["response"]["result"]
        for call in report["calls"]
        if call["method"] == "brain.finalize_dictation"
    ]
    first, *cleaned = dictations
    assert first["cleaned"] is False and first["fallback_reason"] == "no_model"
    assert [item["cleaned"] for item in cleaned] == [True, True, True]
    assert [item["text"] for item in cleaned] == [
        expected for _, _, expected in smoke.CLEANED_VARIANTS
    ]


def test_the_second_pass_fails_when_the_prompt_is_missing_from_the_core(
    smoke, launcher, tmp_path, monkeypatch
):
    shadow = tmp_path / "shadow"
    shutil.copytree(
        CORE / "src" / "raphael_core",
        shadow / "raphael_core",
        ignore=shutil.ignore_patterns("__pycache__", "cleanup_system.md"),
    )
    original = smoke.RpcProcess

    class Shadowed(original):
        def __init__(self, executable, root, extra_environment=None):
            extra = {**(extra_environment or {}), "PYTHONPATH": str(shadow)}
            super().__init__(executable, root, extra)

    monkeypatch.setattr(smoke, "RpcProcess", Shadowed)
    with pytest.raises(RuntimeError, match="was not cleaned"):
        smoke.smoke_with_the_fake_llm(launcher)


def test_the_second_pass_hands_a_task_to_a_worker_the_core_starts(report):
    cleanup = report["cleanup_pass"]
    assert cleanup["background_task"] is True
    asked = [c for c in report["calls"] if c["method"] == "agent.ask"]
    handed = [c["response"]["result"] for c in asked if "Handed" in str(c["response"])]
    assert [h["text"] for h in handed] == ["Handed to the background."]
    histories = [c["response"]["result"] for c in report["calls"] if c["method"] == "agent.history.list"]
    [delegated] = [t for t in histories[-1]["turns"] if t["route"] == "delegate"]
    assert [s["kind"] for s in delegated["steps"]] == ["model", "tool", "model", "model"]


def test_the_third_pass_starts_the_worker_by_itself_and_it_ends_with_its_stdin(report):
    worker = report["worker_pass"]
    assert worker["passed"] is True and worker["exit_code"] == 0
    assert 0 < worker["start_seconds"] < 20


def test_the_smoke_fails_when_the_bundle_cannot_start_a_worker(smoke, launcher, tmp_path, monkeypatch):
    shadow = tmp_path / "shadow"
    shutil.copytree(
        CORE / "src" / "raphael_core",
        shadow / "raphael_core",
        ignore=shutil.ignore_patterns("__pycache__"),
    )
    (shadow / "raphael_core" / "worker" / "runner.py").unlink()
    original = smoke.RpcProcess

    class Shadowed(original):
        def __init__(self, executable, root, extra_environment=None):
            extra = {**(extra_environment or {}), "PYTHONPATH": str(shadow)}
            super().__init__(executable, root, extra)

    monkeypatch.setattr(smoke, "RpcProcess", Shadowed)
    with pytest.raises(RuntimeError, match="did not carry the task out"):
        smoke.smoke_with_the_fake_llm(launcher)
    with pytest.raises(RuntimeError, match="The worker"):
        smoke.smoke_the_worker(launcher, {"PYTHONPATH": str(shadow)})


def test_the_voice_pass_decodes_an_opus_clip(report):
    assert report["voice_pass"]["passed"] is True


def test_the_voice_pass_fails_when_the_decoder_does_not_work(smoke, tmp_path):
    if sys.platform == "win32":
        broken = tmp_path / "broken-core.cmd"
        broken.write_text("@echo off\r\necho voice decoder failed\r\nexit /b 1\r\n", encoding="ascii")
    else:
        broken = tmp_path / "broken-core"
        broken.write_text("#!/bin/sh\necho voice decoder failed\nexit 1\n", encoding="ascii")
        broken.chmod(0o755)
    with pytest.raises(RuntimeError, match="audio decoder"):
        smoke.smoke_the_voice_decoder(broken)


def test_the_guest_pass_reads_the_programs_the_core_runs_inside_a_computer(report):
    assert report["guest_pass"]["passed"] is True


def test_the_guest_pass_fails_when_a_program_is_missing_from_the_build(smoke, tmp_path):
    if sys.platform == "win32":
        broken = tmp_path / "broken-core.cmd"
        broken.write_text("@echo off\r\necho guest program files_guest unreadable: OSError\r\nexit /b 1\r\n", encoding="ascii")
    else:
        broken = tmp_path / "broken-core"
        broken.write_text("#!/bin/sh\necho guest program files_guest unreadable: OSError\nexit 1\n", encoding="ascii")
        broken.chmod(0o755)
    with pytest.raises(RuntimeError, match="inside a computer"):
        smoke.smoke_the_guest_programs(broken)
