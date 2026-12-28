import asyncio
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace

from agent.test_service import claude_child  # noqa: F401
from cli_signin_kit import access, command
from harness_kit import Wait
from raphael_core.agent.cli import drivers, loop as cli

from .test_alarm import pair  # noqa: F401
from .test_room_cli import progress


async def run_task(pair, child, monkeypatch, disconnect):
    rig, agent, members, _ = pair
    member = members.store.create_member(name="Alice", model="cli:codex")
    brains = agent.service._cli_brains
    brains.home.mkdir(parents=True, exist_ok=True)
    brains.commands, brains.environ = {"codex": command(brains.home, "codex")}, {}
    rig.service.use_cli(brains, agent.service.quotas.record)
    server = SimpleNamespace(url="unused", token="unused", computer_url=None, new_run=lambda: None)
    monkeypatch.setattr(cli, "RaphaelMcp", lambda *_: nullcontext(server))
    submitted, waiting = [], Wait(None)

    async def send(process, message):
        method = message["method"]
        if method == "initialize":
            child.packet(id=message["id"], result={})
        elif method == "account/login/start":
            assert message["params"] == {"type": "chatgptAuthTokens", "accessToken": access(), "chatgptAccountId": "test-account"}
            child.packet(id=message["id"], result={})
        elif method in ("thread/start", "thread/resume"):
            child.packet(id=message["id"], result={"thread": {"id": "review"}})
        elif method == "turn/start":
            private = Path(child.environs[-1]["CODEX_HOME"]) / "auth.json"
            assert not private.exists()
            submitted.append(message["params"]["input"][0]["text"])
            if len(submitted) == 1:
                child.packet(method="error", params={"error": {"message": "stream error: connection reset"}})
            else:
                loop = rig.service._cli_loops[task]
                assert loop.delivery.send("report", {"message": "Reviewed."}).ok
                child.packet(method="item/completed", params={"item": {"type": "agentMessage", "text": "Reviewed."}})
                child.packet(method="turn/completed", params={"turn": {"status": "completed"}})

    monkeypatch.setattr(drivers.Child, "cwd", str(brains.home), raising=False)
    monkeypatch.setattr(drivers.Child, "send", send)
    sleep = asyncio.sleep

    async def hold_retry(delay, *args, **kwargs):
        if delay >= 20 and asyncio.current_task() is rig.service._cli_loops[task].task:
            return await waiting()
        return await sleep(delay, *args, **kwargs)

    monkeypatch.setattr(asyncio, "sleep", hold_retry)
    task = rig.service.submit(session_id="review", text="Review the draft.", language="en", model="api/global", member_id=member.id)
    turn = agent.history.add(session_id="review", question="Review the draft.", member_id=member.id,
                             route="background", prefix="", text="", status="running", source="app")
    rig.service.attach_turn(task, turn)
    await asyncio.wait_for(waiting.entered.wait(), 5)
    carrying = rig.service._active[task][0]
    assert progress(rig, task) and len(submitted) == 1
    if disconnect:
        await agent.call("brains.cli_disconnect", {"id": "codex"})
        assert not brains.available("codex")
    waiting.release()
    await asyncio.wait_for(carrying, 5)
    return len(child.commands), len(submitted), rig.task(task).state


async def test_disconnecting_a_cli_ends_a_task_that_waits_to_retry(pair, claude_child, monkeypatch):
    launches, submissions, state = await run_task(pair, claude_child, monkeypatch, True)
    assert (launches, submissions) == (1, 1)
    assert state in ("failed", "cancelled")


async def test_a_task_retries_while_its_cli_stays_connected(pair, claude_child, monkeypatch):
    assert await run_task(pair, claude_child, monkeypatch, False) == (2, 2, "done")
