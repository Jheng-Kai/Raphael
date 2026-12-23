import os
import shutil
import subprocess
import time

import pytest

from raphael_core.computer.vm import GUEST, scratch_args

from .test_vm import desktop


@pytest.mark.skipif(shutil.which("sh") is None, reason="Requires a POSIX shell")
@pytest.mark.parametrize("shared", [True, False])
async def test_old_job_logs_are_cleaned(desktop, tmp_path, shared):
    vm, _, _ = desktop
    target = await vm.seat(1)
    guest = tmp_path / "guest"
    folder = (vm.guest_workspace(target) if shared else GUEST) + "/.raphael-jobs"
    log = guest / folder.lstrip("/") / "aaaa.log"
    log.parent.mkdir(parents=True)
    log.write_text("output")
    os.utime(log, (time.time() - 8 * 86_400,) * 2)
    other = guest / vm.guest_workspace(await vm.seat(2)).lstrip("/") / ".raphael-jobs"
    other.mkdir(parents=True)
    previous = other / "completed.exit"
    previous.write_text("0")
    os.utime(previous, (time.time() - 8 * 86_400,) * 2)
    recent = other / "current.log"
    recent.write_text("running")
    unrelated = other.parents[1] / "other" / ".raphael-jobs" / "personal.log"
    unrelated.parent.mkdir(parents=True)
    unrelated.write_text("notes")
    os.utime(unrelated, (time.time() - 8 * 86_400,) * 2)
    args = scratch_args(target)
    script = args[-3].replace("/tmp", str(tmp_path / "empty"))
    (tmp_path / "empty").mkdir()
    subprocess.run(["sh", "-c", script, "sh", str(guest / args[-1].lstrip("/"))], check=True, capture_output=True, timeout=10)
    assert not log.exists()
    assert not previous.exists()
    assert recent.exists() and unrelated.exists()
