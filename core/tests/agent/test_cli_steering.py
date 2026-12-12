import asyncio
from types import SimpleNamespace

import pytest

from raphael_core.agent.cli import loop as cli
from raphael_core.agent.cli.drivers import Event
from raphael_core.background.cli import RoomCliSessions


async def test_native_steer_waits_for_tool_boundary(monkeypatch, tmp_path):
    from .test_cli_recovery import recovery_rig

    started, release, delivered = (asyncio.Event() for _ in range(3))
    events = []

    async def play(loop, attempt):
        async def send(text):
            events.append(text)
            delivered.set()
            return True

        loop.driver.steer = send
        yield Event("turn", "turn-1")
        yield Event("tool_start", data={"id": "command", "name": "commandExecution"})
        started.set()
        await release.wait()
        events.append("tool result")
        yield Event("tool_end", data={"id": "command", "ok": True})
        await asyncio.wait_for(delivered.wait(), 2)
        yield Event("final", "Done")

    rig = recovery_rig(monkeypatch, tmp_path, play)
    running = asyncio.create_task(rig.loop.run())
    try:
        await asyncio.wait_for(started.wait(), 2)
        assert await rig.loop.steer("Use the new date.", ticket=1)
        assert events == []
        release.set()
        assert (await running).final == "Done"
        assert events == ["tool result", "Use the new date."]
        assert rig.loop.owner_input.consumed(1)
    finally:
        release.set()
        await asyncio.gather(running, return_exceptions=True)


async def test_cli_first_answer_is_published_and_unread_input_stays_for_the_next_turn(monkeypatch, tmp_path):
    started, release = asyncio.Event(), asyncio.Event()
    calls = []

    class Driver:
        def __init__(self, *args, **kwargs):
            pass

        async def interrupt(self):
            pass

        async def run(self, **kwargs):
            calls.append(kwargs)
            if len(calls) == 1:
                yield Event("session", "existing-session")
                yield Event("tool_start", data={"id": "one", "name": "local_time"})
                started.set()
                await release.wait()
                yield Event("tool_end", data={"id": "one", "ok": True})
                yield Event("final", "Original result")
            else:
                yield Event("final", "Result with the owner's addition")

    monkeypatch.setattr(cli, "Driver", Driver)
    brains = SimpleNamespace(environ={}, home=tmp_path, command=lambda name: ["fake"], available=lambda *args, **kwargs: True)
    loop = cli.CliLoop(brains=brains, sessions=RoomCliSessions(), member_id=1, conversation_id=11,
                      model="cli:codex:fake", ledger=SimpleNamespace(add=lambda **kwargs: None), language="en", plain=True,
                      system="", user="Original request", tools=[], progress=lambda text: None,
                      thinking=lambda text: None, event=lambda text: None, execute=None)
    running = asyncio.create_task(loop.run())
    await asyncio.wait_for(started.wait(), 2)
    assert loop.owner_input.add("The owner's new condition", ticket="next")
    assert not running.done()
    release.set()
    assert (await running).final == "Original result"
    assert len(calls) == 1
    assert loop.owner_input.leftover() == ["next"]
    assert not loop.owner_input.add("After completion")


def test_cli_handoff_keeps_accepted_owner_input_in_the_saved_continuation(tmp_path):
    loop = cli.CliLoop(brains=SimpleNamespace(environ={}, home=tmp_path), sessions=RoomCliSessions(), member_id=1,
                      conversation_id=11, model="cli:codex:fake", ledger=SimpleNamespace(add=lambda **kwargs: None),
                      language="en", plain=True, system="", user="Work", tools=[], progress=lambda text: None,
                      thinking=lambda text: None, event=lambda text: None, execute=None)
    loop._handoff_pending = True
    assert loop.owner_input.add("Keep the prices in the final report")
    assert loop._handed_off()
    assert loop.tool_messages[-1] == {"role": "user", "content": "Keep the prices in the final report"}
    assert not loop.owner_input.add("After handoff")


async def test_private_cli_waits_for_the_existing_native_session_instead_of_failing_busy(monkeypatch, tmp_path):
    from .test_cli_recovery import recovery_rig

    async def play(loop, attempt):
        yield Event("final", "Next answer")

    rig = recovery_rig(monkeypatch, tmp_path, play)
    lock = rig.loop.sessions.locks[(5, 7)] = asyncio.Lock()
    await lock.acquire()
    running = asyncio.create_task(rig.loop.run())
    try:
        await asyncio.sleep(.02)
        assert not running.done()
        assert rig.calls == []
        lock.release()
        assert (await running).final == "Next answer"
    finally:
        if lock.locked():
            lock.release()
        await rig.loop.aclose()


async def test_claude_and_antigravity_take_the_owner_words_at_their_next_step_and_codex_keeps_turn_steer(monkeypatch, tmp_path):
    from raphael_core.worker.loop import ToolOutcome
    from .test_cli_recovery import recovery_rig

    for brain in ("claude", "gemini", "codex"):
        sent, results = [], []
        released = asyncio.Event()

        async def play(loop, attempt):
            async def steer(text):
                sent.append(text)
                return True
            loop.driver.steer = steer
            yield Event("turn", "turn-1")
            assert await loop.steer("Sign me in first", ticket="one")
            await loop._tool("a", "save_draft", {})
            assert await loop.steer("And then check the time", ticket="two")
            results.append(await loop._tool("b", "save_draft", {}))
            released.set()
            yield Event("final", "Done")

        rig = recovery_rig(monkeypatch, tmp_path, play, brain=brain)
        assert (await rig.loop.run()).final == "Done"
        if brain == "codex":
            assert sent == ["Sign me in first", "And then check the time"]
            assert cli.OWNER_NOW not in results[0].content
            assert rig.loop.owner_input.consumed("one") and rig.loop.owner_input.consumed("two")
        else:
            assert sent == []
            assert results[0].content.endswith(f"{cli.OWNER_NOW}\nAnd then check the time")
            assert "Sign me in first" not in results[0].content
            assert [m["content"] for m in rig.loop.tool_messages if m["role"] == "user"] == ["Sign me in first", "And then check the time"]
            assert rig.loop.owner_input.consumed("one") and rig.loop.owner_input.consumed("two")
        assert len(rig.calls) == 1


@pytest.mark.parametrize("brain", ["claude", "gemini", "codex"])
async def test_words_said_before_the_cli_turn_starts_reach_its_first_prompt(monkeypatch, tmp_path, brain):
    from .test_cli_recovery import recovery_rig

    async def play(loop, attempt):
        yield Event("final", "Done")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain=brain)
    assert await rig.loop.steer("Use the 2026 numbers", ticket="early")
    assert (await rig.loop.run()).final == "Done"
    assert rig.calls[0]["user"].endswith("Use the 2026 numbers")
    assert rig.loop.owner_input.consumed("early") and not rig.loop.owner_input.leftover()


async def test_codex_holds_words_said_before_its_turn_is_ready_and_steers_them_once_it_is(monkeypatch, tmp_path):
    from .test_cli_recovery import recovery_rig

    sent, delivered = [], asyncio.Event()

    async def play(loop, attempt):
        async def steer(text):
            sent.append(text)
            delivered.set()
            return True

        loop.driver.steer = steer
        yield Event("session", "thread-1")
        assert await loop.steer("Use the new date.", ticket="held")
        assert sent == []
        yield Event("turn", "turn-1")
        await asyncio.wait_for(delivered.wait(), 2)
        yield Event("final", "Done")

    rig = recovery_rig(monkeypatch, tmp_path, play)
    assert (await rig.loop.run()).final == "Done"
    assert sent == ["Use the new date."]
    assert rig.loop.owner_input.consumed("held") and "Use the new date." not in rig.calls[0]["user"]


async def test_a_native_permission_said_no_to_by_a_new_message_carries_the_message_in_its_refusal(monkeypatch, tmp_path):
    import json

    from raphael_core.worker.loop import Stop, ToolOutcome, WAITING
    from .test_cli_recovery import recovery_rig

    async def execute(identifier, name, arguments):
        raise Stop(WAITING)

    async def play(loop, attempt):
        yield Event("final", "Done")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="claude")
    rig.loop.execute = execute
    asking = asyncio.create_task(rig.loop._tool("one", "approve", {"tool_name": "Write", "input": {"path": "lesson.txt"}}))
    await asyncio.wait_for(rig.loop._queue.get(), 2)
    assert await rig.loop.steer("Write it to notes.txt instead", ticket="instead")
    rig.loop.continue_with(ToolOutcome(False, "denied"))
    answer = json.loads((await asyncio.wait_for(asking, 2)).content)
    assert answer["behavior"] == "deny"
    assert answer["message"].endswith(f"{cli.OWNER_NOW}\nWrite it to notes.txt instead")
    assert rig.loop.owner_input.consumed("instead")


async def test_a_turn_with_no_tools_takes_no_owner_words_and_a_finished_one_takes_none(monkeypatch, tmp_path):
    from .test_cli_recovery import recovery_rig

    async def play(loop, attempt):
        yield Event("final", "Done")

    async def said_mid_turn(loop, attempt):
        assert await loop.steer("Said before it ends", ticket="a")
        yield Event("final", "Done")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="claude", no_tools=True)
    assert not await rig.loop.steer("Too late for a turn that calls nothing")
    rig = recovery_rig(monkeypatch, tmp_path, said_mid_turn, brain="claude")
    await rig.loop.run()
    assert not await rig.loop.steer("Said after it ended", ticket="b")
    assert rig.loop.owner_input.leftover() == ["a"]


@pytest.mark.parametrize("more_calls", [True, False])
async def test_words_never_ride_on_a_call_the_cli_gave_up_on(monkeypatch, tmp_path, more_calls):
    from .test_cli_recovery import recovery_rig

    results = []

    async def play(loop, attempt):
        yield Event("turn", "turn-1")
        assert await loop.steer("Answer my question too", ticket="one")
        loop._abandoned.add("a")
        results.append(await loop._tool("a", "save_draft", {}))
        assert not loop.owner_input.consumed("one")
        if more_calls:
            results.append(await loop._tool("b", "save_draft", {}))
        yield Event("final", "Done")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="claude")
    assert (await rig.loop.run()).final == "Done"
    assert cli.OWNER_NOW not in results[0].content
    if more_calls:
        assert results[1].content.endswith(f"{cli.OWNER_NOW}\nAnswer my question too")
        assert rig.loop.owner_input.consumed("one")
    else:
        assert not rig.loop.owner_input.consumed("one")
        assert rig.loop.owner_input.leftover() == ["one"]
