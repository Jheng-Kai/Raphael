import asyncio
import json
import re

import pytest

from agent.test_local_commands import local_hub
from computer.test_vm import Bridge, EmptyHub, Runtime, container
from harness_kit import Wait
from raphael_core.agent.gate import ToolGate
from raphael_core.brain.settings import SettingsStore
from raphael_core.computer.local_tools import LocalTools, command_scope
from raphael_core.computer.vm import LocalVm, Result
from raphael_core.computer.vm_tools import VmTools, vm_scope
from raphael_core.services.attachment_store import AttachmentStore
from .test_narration import chat, typed
from .test_service import make_rig, until

COMMAND = "sleep 30 && printf done > result.txt"


class Engine(Runtime):
    def __init__(self):
        super().__init__()
        self.running = {}

    async def __call__(self, args, **kwargs):
        line = " ".join(args)
        if args[0] == "exec" and "kill" in line and COMMAND not in line:
            for name in [name for name in self.running if name in line]:
                self.running.pop(name).set()
        elif args[0] in ("stop", "restart", "kill", "rm"):
            for ended in self.running.values():
                ended.set()
            self.running.clear()
        elif args[0] == "exec" and COMMAND in line:
            name = re.search(r"\.raphael-jobs/([0-9a-f]+)\.log|raphael-exec-([0-9a-f]+)\.pid", line)
            ended = self.running[name[1] or name[2]] = asyncio.Event()
            if "-d" in args:
                self.calls.append((args, kwargs))
                return Result(0)
            await ended.wait()
        return await super().__call__(args, **kwargs)


@pytest.fixture
async def engine(conn, tmp_path):
    settings, runtime = SettingsStore(conn), Engine()
    settings.set("computer_vm_mode", "shared")
    settings.set("action_mode", "bypass")
    vm = LocalVm(tmp_path, settings=settings, runner=runtime, conn=conn, clock=lambda: 0)
    runtime.raw = container(vm, await vm.seat(0), runtime)
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), conn=conn, bridge=Bridge)
    await hub.prepare()
    runtime.hub = hub
    yield runtime
    await hub.aclose()


async def stop_the_turn(rig, client, engine, *, background, stop=True):
    thinking = Wait(chat('{"text":"Started."}'))
    client.chats = [chat("", ("computer__vm_exec", {"command": COMMAND, **({"background": True} if background else {})})), thinking]
    asked = asyncio.create_task(typed(rig, "Make the result file"))
    await until(lambda: engine.running)
    if background:
        await asyncio.wait_for(thinking.entered.wait(), 5)
    [turn] = await rig.turns()
    if stop:
        assert (await rig.call("agent.history.stop", {"session_id": "live", "member_id": 0, "turn_id": turn["id"]}))["stopped"]
    else:
        thinking.release()
    await asyncio.wait_for(asked, 5)
    assert not rig.service._inflight
    return len(engine.running)


async def test_stop_ends_a_background_command_of_the_turn(engine, conn, make_rig, client):
    rig = make_rig(plugins=engine.hub, gate=ToolGate(engine.hub, conn=conn))
    assert await stop_the_turn(rig, client, engine, background=True) == 0


async def test_stop_ends_a_foreground_command_of_the_turn(engine, conn, make_rig, client):
    rig = make_rig(plugins=engine.hub, gate=ToolGate(engine.hub, conn=conn))
    assert await stop_the_turn(rig, client, engine, background=False) == 0


async def test_a_background_command_outlives_a_turn_that_ends_by_itself(engine, conn, make_rig, client):
    rig = make_rig(plugins=engine.hub, gate=ToolGate(engine.hub, conn=conn))
    assert await stop_the_turn(rig, client, engine, background=True, stop=False) == 1


async def test_stop_ends_the_same_background_command_on_this_pc(conn, make_rig, client):
    hub, host = local_hub(conn)
    started, ended = asyncio.Event(), asyncio.Event()

    async def execute(command, **_):
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            ended.set()

    host.execute.side_effect = execute
    hub.settings.set("action_mode", "bypass")
    rig = make_rig(plugins=hub, gate=ToolGate(hub, conn=conn))
    thinking = Wait(chat('{"text":"Started."}'))
    client.chats = [chat("", ("local__local_exec", {"command": "Get-Process", "background": True})), thinking]
    asked = asyncio.create_task(typed(rig, "Look at the processes"))
    await asyncio.wait_for(thinking.entered.wait(), 5)
    await asyncio.wait_for(started.wait(), 5)
    [turn] = await rig.turns()
    await rig.call("agent.history.stop", {"session_id": "live", "member_id": 0, "turn_id": turn["id"]})
    await asyncio.wait_for(asked, 5)
    await asyncio.wait_for(ended.wait(), 5)
    await hub.aclose()


async def test_stop_selects_a_single_turn_or_task_on_a_shared_computer(engine, conn):
    hub = LocalTools(engine.hub, conn)
    tool = next(item for item in hub.offered() if item.name == "vm_exec")

    async def start(session, turn, owner):
        with command_scope((owner, False, True, session, False, 0, turn)), vm_scope(owner, turn_id=turn):
            result = await hub.call(tool.key, {"command": COMMAND, "background": True}, approver="auto")
        assert result.ok
        return json.loads(result.text)["job"]

    first = await start("one", 7, ("turn", 0, 1))
    second = await start("one", 8, ("turn", 0, 1))
    other = await start("two", 9, ("turn", 0, 2))
    task = await start("", 0, ("task", 11))
    assert set(engine.running) == {first, second, other, task}
    hub.stop_session("one", turn_id=7)
    await until(lambda: first not in engine.running)
    assert set(engine.running) == {second, other, task}
    await hub.stop_task(11)
    assert set(engine.running) == {second, other}
    hub.stop_session("one")
    await until(lambda: second not in engine.running)
    assert set(engine.running) == {other}
    assert not any(args[0] in ("stop", "restart", "kill", "rm") for args, _ in engine.calls)
    await hub.aclose()


async def test_stop_during_detached_launch_still_ends_the_job(engine, monkeypatch):
    hub = engine.hub
    tool = next(item for item in hub.offered() if item.name == "vm_exec")
    started = asyncio.Event()

    async def launch(args, **kwargs):
        result = await engine(args, **kwargs)
        if "-d" in args and COMMAND in " ".join(args):
            started.set()
            await asyncio.Event().wait()
        return result

    monkeypatch.setattr(hub.vm, "run", launch)
    with vm_scope(("turn", 0, 1), turn_id=7):
        call = asyncio.create_task(hub.call(tool.key, {"command": COMMAND, "background": True}, approver="auto"))
    await asyncio.wait_for(started.wait(), 5)
    call.cancel()
    with pytest.raises(asyncio.CancelledError):
        await call
    assert not engine.running
