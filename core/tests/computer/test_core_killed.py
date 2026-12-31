import asyncio
import os
import signal
import subprocess
import sys
from contextlib import closing

import pytest

from agent.test_cli_brains import alive
from raphael_core.brain.db import connect
from raphael_core.computer.local_host import LocalHost
from raphael_core.computer.local_tools import LocalTools
from .test_vm import EmptyHub

pytestmark = pytest.mark.skipif(sys.platform != "darwin", reason="macOS local commands")

CORE = """
import asyncio, sys
from pathlib import Path
from raphael_core.brain.db import connect
from raphael_core.computer.local_tools import LocalTools, command_scope

async def main(folder, command):
    hub = LocalTools(None, connect(folder / "core.sqlite3"))
    with command_scope((("chat", 0, 1), False, True, "s1", False, 0, 7)):
        answer = await hub.call("mcp:local/local_exec", {"command": command, "cwd": str(folder), "background": True}, approver="user")
    assert answer.ok, answer
    await asyncio.to_thread(sys.stdin.read)
    await hub.aclose()

asyncio.run(main(Path(sys.argv[1]), sys.argv[2]))
"""
KILLED_BEFORE_GUARD = """
import asyncio, os, signal, sys
from raphael_core.computer.local_host import LocalHost

spawn = asyncio.create_subprocess_exec

async def start(*argv, **kwargs):
    if argv[0] == "/bin/sh":
        os.kill(os.getpid(), signal.SIGKILL)
    process = await spawn(*argv, **kwargs)
    print(process.pid, flush=True)
    return process

asyncio.create_subprocess_exec = start
asyncio.run(LocalHost().execute(sys.argv[2], cwd=sys.argv[1]))
"""
COMMAND = "echo $$ > pid; mv pid started; read line < go; printf done > result.txt"


async def until(predicate, seconds):
    async with asyncio.timeout(seconds):
        while not predicate():
            await asyncio.sleep(.02)


async def file_written_after(tmp_path, end):
    started, go, result = (tmp_path / name for name in ("started", "go", "result.txt"))
    os.mkfifo(go)
    core = subprocess.Popen([sys.executable, "-B", "-c", CORE, str(tmp_path), COMMAND], stdin=subprocess.PIPE,
                            env={**os.environ, "HOME": str(tmp_path)})
    command = None
    try:
        await until(lambda: started.exists() or core.poll() is not None, 20)
        command = int(started.read_text())
        assert alive(command) and os.getpgid(command) == command != core.pid
        end(core)
        await until(lambda: core.poll() is not None, 10)
        with closing(connect(tmp_path / "core.sqlite3")) as conn:
            replacement = LocalTools(EmptyHub(), conn)
            replacement.stop_session("s1")
            await replacement.aclose()
        try:
            await until(lambda: not alive(command), 3)
        except TimeoutError:
            with open(os.open(go, os.O_WRONLY | os.O_NONBLOCK), "w") as line:
                line.write("go\n")
            await until(lambda: not alive(command), 5)
        return result.exists()
    finally:
        core.stdin.close()
        core.kill()
        core.wait(10)
        if command is not None and alive(command):
            os.killpg(command, signal.SIGKILL)


async def test_a_command_ends_with_a_core_that_is_killed(tmp_path):
    assert not await file_written_after(tmp_path, lambda core: core.send_signal(signal.SIGKILL))


async def test_a_command_does_no_work_if_the_core_dies_before_its_guard_starts(tmp_path):
    started = tmp_path / "started"
    os.mkfifo(tmp_path / "go")
    core = subprocess.run([sys.executable, "-B", "-c", KILLED_BEFORE_GUARD, str(tmp_path), COMMAND],
                          stdout=subprocess.PIPE, env={**os.environ, "HOME": str(tmp_path)}, timeout=20)
    command = int(core.stdout)
    try:
        assert core.returncode == -signal.SIGKILL
        await until(lambda: started.exists() or not alive(command), 3)
        assert (started.exists(), alive(command)) == (False, False)
    finally:
        if alive(command):
            os.killpg(command, signal.SIGKILL)
            await until(lambda: not alive(command), 3)


async def test_a_command_does_no_work_if_its_guard_cannot_start(tmp_path, monkeypatch):
    spawn = asyncio.create_subprocess_exec
    shell = None

    async def start(*argv, **kwargs):
        nonlocal shell
        if argv[0] == "/bin/sh":
            raise OSError("guard unavailable")
        shell = await spawn(*argv, **kwargs)
        return shell

    monkeypatch.setattr(asyncio, "create_subprocess_exec", start)
    try:
        with pytest.raises(OSError, match="guard unavailable"):
            await asyncio.wait_for(LocalHost().execute("echo ran > started", cwd=str(tmp_path)), 5)
        assert not (tmp_path / "started").exists()
        assert shell.stdin.is_closing() and shell.returncode is not None and not alive(shell.pid)
    finally:
        if shell is not None and shell.returncode is None:
            shell.kill()
            await shell.wait()


async def test_a_command_ends_with_a_core_that_closes(tmp_path):
    assert not await file_written_after(tmp_path, lambda core: core.stdin.close())


async def test_what_a_finished_command_left_running_is_left_alone(tmp_path):
    left = tmp_path / "left"
    host = LocalHost()
    result = await host.execute(f"sleep 30 & echo $! > {left}", cwd=str(tmp_path))
    process = int(left.read_text())
    try:
        assert result["exit_code"] == 0 and alive(process)
        await asyncio.sleep(.2)
        assert alive(process)
    finally:
        os.kill(process, signal.SIGKILL)
