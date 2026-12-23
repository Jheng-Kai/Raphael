from raphael_core.agent import narration
from raphael_core.agent.cli import drivers
from raphael_core.agent.interruption import RESUME_NOTE
from raphael_core.brain.openrouter import OpenRouterError
from raphael_core.retry_utils import Outage

from .test_cli_recovery import recovery_rig
from .test_narration import chat, typed
from .test_service import claude_child, make_rig, prediction_cli, rig
from .test_unfinished_turn import retry


async def retry_clock(rig, monkeypatch, child, fail_start):
    model, sent = "cli:codex:test-model", []

    async def send(process, message):
        method, params = message["method"], message["params"]
        if method == "initialize" and fail_start and len(child.commands) == 2:
            child.packet(id=message["id"], error={"code": -32600, "message": "Invalid Request"})
        elif method in ("thread/start", "thread/resume"):
            thread = params.get("threadId", "clock" if sent else "outline")
            child.packet(id=message["id"], result={"thread": {"id": thread}})
        elif method == "turn/start":
            sent.append((params["threadId"], params["input"][0]["text"]))
            child.packet(method="item/completed", params={"item": {"type": "agentMessage", "text": "Done."}})
            child.packet(method="turn/completed", params={"turn": {"status": "completed"}})
        elif "id" in message:
            child.packet(id=message["id"], result={})

    monkeypatch.setattr(drivers.Child, "cwd", str(rig.service._cli_brains.home), raising=False)
    monkeypatch.setattr(drivers.Child, "send", send)
    rig.settings.set("agent_model", model)
    await typed(rig, "Draft an outline.")
    assert sent[0][0] == "outline"
    rig.settings.set("agent_model", "openai/gpt-6-luna")
    monkeypatch.setattr(narration, "Outage", lambda *a, **kw: Outage((), (), patient_ok=False))
    rig.client.chats = [chat("Checking.", ("local_time", {})), OpenRouterError(503, "server", "Service unavailable")]
    failed = await typed(rig, "Check the clock.")
    assert (await rig.turns())[0]["unfinished_cause"] == "service"
    rig.settings.set("agent_model", model)
    again = await retry(rig, failed["turn_id"])
    if fail_start:
        assert rig.history.get(again["turn_id"]).status == "error" and len(sent) == 1
        await retry(rig, again["turn_id"], session_id="retry-clock")
    assert len(sent) == 2
    return sent[-1]


async def test_a_second_retry_after_a_brain_switch_keeps_the_task_and_result(rig, monkeypatch, prediction_cli, claude_child):
    thread, prompt = await retry_clock(rig, monkeypatch, claude_child, True)
    assert "Check the clock." in prompt and "local_time" in prompt and "date" in prompt, thread


async def test_a_retry_after_a_brain_switch_keeps_the_task_and_result(rig, monkeypatch, prediction_cli, claude_child):
    thread, prompt = await retry_clock(rig, monkeypatch, claude_child, False)
    assert thread == "clock" and "Check the clock." in prompt and "local_time" in prompt and "date" in prompt


async def test_a_session_that_called_a_tool_before_the_stream_reported_it_continues_in_place(monkeypatch, tmp_path):
    async def work(loop, attempt):
        yield drivers.Event("session", "clock")
        await loop._tool("clock-1", "local_time", {})
        yield drivers.Event("error", "invalid_request")

    async def finish(loop, attempt):
        yield drivers.Event("final", "Done.")

    first = recovery_rig(monkeypatch, tmp_path, work, turn_id=7, resume_user="Check the clock.")
    await first.loop.run()
    again = recovery_rig(monkeypatch, tmp_path, finish, sessions=first.loop.sessions, turn_id=8,
                         resume_user="Check the clock.", interrupted_turn=7, tool_conversation=first.loop.tool_messages)
    await again.loop.run()
    assert again.calls[0]["session"] == "clock" and again.calls[0]["user"] == RESUME_NOTE
