import pytest

from raphael_core.computer.vm_tools import VmTools, vm_scope
from raphael_core.services.attachment_store import AttachmentStore

from .test_vm import Bridge, EmptyHub, desktop


async def idle_with_job(desktop, tmp_path, background):
    vm, target, runtime = desktop
    now = [0.0]
    vm.clock = lambda: now[0]
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=Bridge)
    await hub.prepare()
    tool = next(item for item in hub.offered() if item.name == "vm_exec")
    with vm_scope(("turn", 0, 7), turn_id=7):
        arguments = {"command": "render"} | ({"background": True, "timeout_seconds": 3600} if background else {})
        assert (await hub.call(tool.key, arguments, approver="auto")).ok
    now[0] = 15 * 60 + 1
    await vm.sweep()
    return runtime.raw["State"]["Running"]


async def test_an_idle_computer_with_a_running_job_stays_on(desktop, tmp_path):
    assert await idle_with_job(desktop, tmp_path, True)


async def test_an_idle_computer_without_a_job_stops(desktop, tmp_path):
    assert not await idle_with_job(desktop, tmp_path, False)


@pytest.mark.parametrize("finished", [True, False])
async def test_a_shared_job_blocks_eviction_until_its_exit_or_deadline(desktop, finished):
    vm, target, runtime = desktop
    second = await vm.seat(2)
    job = await vm.execute(second, "render", 3600, background=True, member_workspace=True)
    assert any("-d" in args and job["log"] in args for args, _ in runtime.calls)
    assert vm.unit_busy(target)
    if finished:
        receipt = vm.member_workspace(second) / ".raphael-jobs" / (job["job"] + ".exit")
        receipt.parent.mkdir(parents=True)
        receipt.write_text("0")
    else:
        vm.clock = lambda: 3610
    assert not vm.unit_busy(target)


def test_guest_stop_selects_only_the_matching_timeout_group(tmp_path, monkeypatch):
    import os
    import signal
    import sys
    from raphael_core.computer.vm_jobs import STOP

    marker = tmp_path / "stop"
    for pid, program, token in ((61, "timeout", marker), (62, "timeout", tmp_path / "other"), (63, "sh", marker)):
        folder = tmp_path / str(pid)
        folder.mkdir()
        (folder / "cmdline").write_bytes(b"\0".join([program.encode(), b"30", os.fsencode(token), b""]))
    stopped = []
    monkeypatch.setattr(sys, "argv", ["stop", str(marker)])
    monkeypatch.setattr(os, "getpgid", lambda pid: pid, raising=False)
    monkeypatch.setattr(os, "killpg", lambda pid, sig: stopped.append((pid, sig)), raising=False)
    monkeypatch.setattr(signal, "SIGKILL", 9, raising=False)
    exec(STOP.replace('"/proc"', repr(str(tmp_path))), {})
    assert stopped == [(61, 9)] and marker.exists()
