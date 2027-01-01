import asyncio

from harness_kit import message_args
from raphael_core.agent import narration
from raphael_core.agent.cli import drivers
from raphael_core.agent.interruption import RESUME_NOTE
from raphael_core.brain.openrouter import OpenRouterError
from raphael_core.retry_utils import Outage

from .test_cli_meter import OPUS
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
            loop = next(iter(rig.service._cli_loops))
            loop.driver.message_turns.setdefault("Done.", asyncio.Queue()).put_nowait(None)
            result = await loop._tool("answer", "send_message", message_args("Done."))
            assert result.ok, result
            sent.append((params["threadId"], params["input"][0]["text"]))
            child.packet(method="item/completed", params={"item": {"type": "agentMessage", "text": "Done."}})
            child.packet(method="turn/completed", params={"turn": {"status": "completed"}})
        elif "id" in message:
            child.packet(id=message["id"], result={})

    monkeypatch.setattr(drivers.Child, "cwd", str(rig.service._cli_brains.home), raising=False)
    monkeypatch.setattr(drivers.Child, "send", send)
    rig.settings.set("agent_model", model)
    rig.settings.set("next_message_prediction", False)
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


async def count_tokens(rig, monkeypatch, cli, child, retry_first):
    send = drivers.Child.send
    totals = iter([(10, 10), (2, 12), (3, 15)] if retry_first else [(12, 12), (3, 15)])

    async def report(process, message):
        if message["type"] != "user":
            return await send(process, message)
        new, total = next(totals)
        if total != 10:
            await next(iter(rig.service._cli_loops))._tool("answer", "send_message", message_args("Done."))
        child.packet(type="result", subtype="success", is_error=total == 10, session_id="native",
                     result="Network connection reset" if total == 10 else "Done.",
                     usage={"input_tokens": new}, modelUsage={OPUS: {"inputTokens": total}})

    monkeypatch.setattr(drivers.Child, "send", report)
    monkeypatch.setattr(cli, "RATE_LIMIT_WAITS_S", (0,))
    rig.settings.set("agent_model", f"cli:claude:{OPUS}")
    rig.settings.set("next_message_prediction", False)
    await typed(rig, "Draft an outline.")
    await typed(rig, "Suggest a title.")
    assert len(child.commands) == 2 + retry_first
    assert all(cmd[cmd.index("--resume") + 1] == "native" for cmd in child.commands[1:])
    return [row[0] for row in rig.conn.execute("SELECT prompt_tokens FROM spend WHERE billing='subscription' ORDER BY id")]


async def test_the_next_claude_turn_after_a_retry_counts_only_new_tokens(rig, monkeypatch, prediction_cli, claude_child):
    assert await count_tokens(rig, monkeypatch, prediction_cli, claude_child, True) == [10, 2, 3]


async def test_the_next_claude_turn_after_success_counts_only_new_tokens(rig, monkeypatch, prediction_cli, claude_child):
    assert await count_tokens(rig, monkeypatch, prediction_cli, claude_child, False) == [12, 3]


async def test_metering_a_failed_resume_keeps_the_last_successful_turn(monkeypatch, tmp_path):
    async def play(loop, attempt):
        yield drivers.Event("usage", data={"input_tokens": 2, "model_usage": {OPUS: {"inputTokens": 12}}})
        yield drivers.Event("error", "invalid_request")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="claude", turn_id=9, resume_user="Go on.")
    sessions, model = rig.loop.sessions, rig.loop.model
    sessions.put(5, model, "kept", 7)
    previous = {"turn": 8, "checkpoint": {"turn": 8, "marker": "before"}, "estimated_tokens": 500}
    sessions.put_context(5, model, "kept", previous, 7)
    await rig.loop.run()
    assert rig.loop.failure == "invalid_request"
    saved = dict(sessions.get_context(5, model, "kept", 7))
    assert saved.pop("model_usage")[OPUS]["input"] == 12
    assert saved == previous
