import json

import pytest

from raphael_core.agent.history import AgentHistory
from raphael_core.brain.clis import CLI_IDS
from raphael_core.messaging.words import plain_replies
from .conftest import call, say, turn


def bodies(rig, turn_id):
    return plain_replies([row[0] for row in rig.conn.execute(
        "SELECT text FROM agent_messages WHERE turn_id=? AND kind='reply' ORDER BY seq", (turn_id,))])


@pytest.mark.parametrize("brain", ["codex", "claude", "gemini"])
async def test_cli_provider_error_packets_never_become_background_replies(make_rig, monkeypatch, tmp_path, brain):
    from agent.test_cli_context import recorded_error_packets
    from raphael_core.agent.cli.discovery import CliBrains
    from raphael_core.agent.cli.drivers import Driver
    from .conftest import until

    rig = make_rig()
    brains = CliBrains(home=tmp_path, environ={})
    monkeypatch.setattr(brains, "command", lambda name: ["fake"])
    monkeypatch.setattr(brains, "available", lambda *args, **kwargs: True)
    monkeypatch.setattr(Driver, "run", recorded_error_packets)
    rig.service.use_cli(brains)
    history = AgentHistory(rig.conn)
    turn_id = history.add(session_id="error-packet", question="Check a synthetic outline", route="delegate",
                          prefix="", text="", status="running")
    task_id = rig.service.submit(session_id="error-packet", language="en", text="Check a synthetic outline", model=f"cli:{brain}:fake")
    rig.service.attach_turn(task_id, turn_id)
    try:
        await until(lambda: rig.task(task_id).state in ("done", "failed"), timeout=15)
        assert rig.task(task_id).state == "failed"
        assert history.get(turn_id).status == "error"
        assert all("Prompt is too long" not in message for message in bodies(rig, turn_id))
    finally:
        await brains.aclose()


@pytest.mark.parametrize("routine", [False, True])
async def test_background_replies_arrive_before_each_tool_and_do_not_repeat_at_the_end(make_rig, routine):
    rig = make_rig()
    history = AgentHistory(rig.conn)
    turn_id = history.add(session_id="live", question="Prepare it", route="routine" if routine else "delegate",
                          prefix="", text="", status="running")
    words = ["I will prepare the template.", "I found one reusable memory.", "The template is ready."]
    seen = []
    states = []
    original = rig.service._notify
    def notify(method, data):
        original(method, data)
        if method == "agent.turn" and data["turn_id"] == turn_id:
            current = bodies(rig, turn_id)
            if current and (not seen or seen[-1] != current):
                states.append(history.get(turn_id).status)
                seen.append(current)
    rig.service._notify = notify
    async def second(**kwargs):
        assert bodies(rig, turn_id) == words[:1]
        return turn("Private.", [say(words[1], "update"), call("local_time", {}, "two")])
    async def final(**kwargs):
        assert bodies(rig, turn_id) == words[:2]
        return turn("", [say(words[2], "result")])
    rig.client.replies = [turn("Private.", [say(words[0], "start"), call("local_time", {}, "one")]),
                          second, final, turn("Private.")]
    from raphael_core.members.store import MemberStore
    routine_id = MemberStore(rig.conn, rig.wall).create_routine(
        member_id=0, title="Prepare", prompt="Prepare it", schedule={"kind": "every", "hours": 1},
        next_run_ms=rig.wall.now).id if routine else None
    task_id = rig.service.submit(session_id="live", language="en", text="Prepare it", model="fake/model", routine_id=routine_id)
    rig.service.attach_turn(task_id, turn_id)
    from .conftest import until
    await until(lambda: rig.task(task_id).state in ("done", "failed"), timeout=15)
    assert rig.task(task_id).state == "done"
    assert bodies(rig, turn_id) == words
    assert seen == [words[:1], words[:2], words]
    assert states == ["running"] * 3
    assert rig.task(task_id).report_text == "\n\n".join(words)
    assert rig.service.final_words(task_id) == words


async def test_a_failed_tool_keeps_the_first_message(make_rig, monkeypatch):
    rig = make_rig()
    history = AgentHistory(rig.conn)
    turn_id = history.add(session_id="fail", question="Check", route="delegate", prefix="", text="", status="running")
    async def fail(run, params):
        if params["name"] == "send_message":
            return await original(run, params)
        assert bodies(rig, turn_id) == ["I will check it."]
        return {"ok": False, "kind": "tool_broken", "content": "RAW PRIVATE TOOL FAILURE"}
    from raphael_core.background.run import TaskRun
    original = TaskRun.tool
    monkeypatch.setattr(TaskRun, "tool", fail)
    rig.client.replies = [turn("", [say("I will check it.", "start"), call("local_time", {}, "one")]),
                          turn("The check failed."), turn("The check failed.")]
    task_id = rig.service.submit(session_id="fail", language="en", text="Check", model="fake/model")
    rig.service.attach_turn(task_id, turn_id)
    await rig.wait_for_reports(timeout=15)
    assert bodies(rig, turn_id)[0] == "I will check it."
    assert "RAW PRIVATE TOOL FAILURE" not in " ".join(bodies(rig, turn_id))


@pytest.mark.parametrize("brain", ["codex", "claude", "gemini"])
async def test_background_cli_publishes_each_complete_message(make_rig, monkeypatch, tmp_path, brain):
    from raphael_core.agent.cli.discovery import CliBrains
    from raphael_core.agent.cli.drivers import Driver, Event
    from .conftest import until
    rig = make_rig()
    brains = CliBrains(home=tmp_path, environ={})
    monkeypatch.setattr(brains, "command", lambda name: ["fake"])
    monkeypatch.setattr(brains, "available", lambda *args, **kwargs: True)
    rig.service.use_cli(brains)
    history = AgentHistory(rig.conn)
    turn_id = history.add(session_id="cli", question="Prepare", route="delegate", prefix="", text="", status="running")
    words = ["I will prepare it.", "I found the reusable part.", "It is ready."]
    async def run(driver, **kwargs):
        for index, word in enumerate(words):
            yield Event("text_delta", word)
            yield Event("message", word, data={"id": str(index), "final": True})
            assert bodies(rig, turn_id) == words[:index]
            from harness_kit import cli_send
            await cli_send(kwargs, word)
            assert bodies(rig, turn_id) == words[:index + 1]
            assert history.get(turn_id).status == "running"
            if index < 2:
                yield Event("tool_start", data={"id": str(index), "name": "local_time"})
                yield Event("tool_end", data={"id": str(index), "ok": True})
        yield Event("final", words[-1])
    monkeypatch.setattr(Driver, "run", run)
    task_id = rig.service.submit(session_id="cli", language="en", text="Prepare", model=f"cli:{brain}:fake")
    rig.service.attach_turn(task_id, turn_id)
    try:
        await until(lambda: rig.task(task_id).state in ("done", "failed"), timeout=15)
        assert rig.task(task_id).state == "done"
        assert bodies(rig, turn_id) == words
    finally:
        await brains.aclose()


@pytest.mark.parametrize("reason", ["cancelled", "invalidated", "cleared"])
async def test_a_late_background_reply_cannot_revive_a_stopped_generation(make_rig, reason):
    from raphael_core.agent.answers import Reply
    rig = make_rig()
    history = AgentHistory(rig.conn)
    turn_id = history.add(session_id="late", question="Check", route="delegate", prefix="", text="", status="running")
    task_id = rig.service.submit(session_id="late", language="en", text="Check", model="fake/model")
    rig.service.attach_turn(task_id, turn_id)
    task = rig.task(task_id)
    rig.service._reply(task, Reply("Notice", "Already sent.", None))
    assert bodies(rig, turn_id) == ["Already sent."]
    if reason == "cancelled":
        await rig.service.cancel_session("late")
    elif reason == "invalidated":
        rig.service._store.invalidate_tree(task_id)
    else:
        history.delete(turn_id)
    rig.service._reply(task, Reply("Notice", "LATE", None))
    assert "LATE" not in " ".join(bodies(rig, turn_id))


async def test_five_private_tool_notes_stay_out_of_progress_and_explicit_background_messages(make_rig):
    rig = make_rig()
    history = AgentHistory(rig.conn)
    turn_id = history.add(session_id="quiet", question="Check sources", route="delegate", prefix="", text="", status="running")
    async def progress(**kwargs):
        assert bodies(rig, turn_id) == []
        return turn("Checking and routing around a file error.", [call("local_time", {"round": len(rig.client.chat_calls)}, str(len(rig.client.chat_calls)))])
    async def message(**kwargs):
        assert bodies(rig, turn_id) == []
        return turn("", [say("The deadline is confirmed.", "deadline"), call("local_time", {}, "last")])
    async def final(**kwargs):
        assert bodies(rig, turn_id) == ["The deadline is confirmed."]
        return turn("", [say("The result is ready.", "answer")])
    rig.client.replies = [progress] * 5 + [message, final, turn("Private.")]
    task_id = rig.service.submit(session_id="quiet", language="en", text="Check sources", model="fake/model")
    rig.service.attach_turn(task_id, turn_id)
    await rig.wait_for_reports(timeout=15)
    assert rig.task(task_id).state == "done"
    assert bodies(rig, turn_id) == ["The deadline is confirmed.", "The result is ready."]
    assert all("routing around" not in str(data) for method, data in rig.notifications)
    assert len(rig.client.chat_calls) == 8 and not rig.client.reminders.calls


@pytest.mark.parametrize("first", ["Part one. ", '```json\n{"text": "Part one. '])
async def test_a_background_report_still_cut_off_after_the_last_continuation_is_kept_and_says_that_it_is_incomplete(make_rig, first):
    from raphael_core.agent.persona import phrase

    def cut(text):
        part = turn(text)
        part.finish_reason = "length"
        return part

    rig = make_rig()
    rig.client.replies = [cut(first), *(cut(f"Part {n}. ") for n in ("two", "three", "four")), cut("Part five, and")]
    task_id = rig.service.submit(session_id="long", language="en", text="Explain it", model="fake/model")
    await rig.wait_for_reports(timeout=15)
    task = rig.task(task_id)
    assert task.state == "done"
    assert task.report_text == "Part one. Part two. Part three. Part four. Part five, and\n\n" + phrase("en", "reply_incomplete")


@pytest.mark.parametrize("failure", ["network", "rate_limit", "timeout", "cost", "model", "stop"])
async def test_a_background_reminder_failure_keeps_the_report_once_unless_stopped(make_rig, failure):
    import asyncio

    from harness_kit import provider_error
    from raphael_core.background.run import RunLimits, stopped

    rig = make_rig(limits=RunLimits(model_calls=1 if failure == "model" else 10))
    entered = asyncio.Event()

    async def unavailable(**kwargs):
        entered.set()
        if failure == "stop":
            await asyncio.Event().wait()
        if failure == "cost":
            raise stopped("limit_cost")
        if failure == "timeout":
            raise TimeoutError
        raise provider_error(429 if failure == "rate_limit" else 0, failure, "Unavailable", retry_after=60)

    history = AgentHistory(rig.conn)
    base = history.add(session_id="s1", question="Check", route="delegate", prefix="", text="", status="running")
    rig.client.replies = [turn("The report is ready.")]
    rig.client.reminders.replies = [unavailable]
    task = rig.submit()
    rig.service.attach_turn(task, base)
    if failure == "stop":
        await asyncio.wait_for(entered.wait(), 3)
        from .conftest import until
        assert await rig.service.cancel_session("s1", turn_id=base)
        await until(lambda: rig.task(task).state == "cancelled")
        assert bodies(rig, base) == []
    else:
        await rig.wait_for_reports(timeout=3)
        assert rig.task(task).state == "done"
        assert bodies(rig, base) == ["The report is ready."]
        assert rig.service.final_words(task) == ["The report is ready."]
    assert len(rig.client.chat_calls) == 1 and len(rig.client.reminders.calls) == int(failure != "model")


@pytest.mark.parametrize("completed", [False, True])
async def test_a_failed_report_reminder_after_an_update_recovers_the_unsent_result(make_rig, completed):
    from harness_kit import provider_error
    rig = make_rig()
    history = AgentHistory(rig.conn)
    base = history.add(session_id="s1", question="Check", route="delegate", prefix="", text="", status="running")
    first, last = "Checking the time.", "Leave at nine."
    rig.client.replies = [turn("", [say(first, "first"), call("local_time", {}, "clock")]), turn(last)]
    rig.client.reminders.replies = [turn("") if completed else provider_error(0, "network", "Unavailable")]
    task = rig.submit()
    rig.service.attach_turn(task, base)
    await rig.wait_for_reports(timeout=3)
    expected = [first] if completed else [first, last]
    assert rig.task(task).state == "done" and len(rig.client.reminders.calls) == 1
    assert bodies(rig, base) == expected
    assert rig.service.final_words(task) == expected


@pytest.mark.parametrize("brain", CLI_IDS)
@pytest.mark.parametrize("completed", [False, True])
async def test_a_background_program_keeps_the_answer_only_when_the_reminder_breaks(make_rig, tmp_path, monkeypatch, brain, completed):
    from harness_kit import cli_send
    from raphael_core.agent.cli.discovery import CliBrains
    from raphael_core.agent.cli.drivers import Driver, Event

    rig = make_rig()
    brains = CliBrains(home=tmp_path, environ={})
    monkeypatch.setattr(brains, "command", lambda name: ["fake"])
    monkeypatch.setattr(brains, "available", lambda *args, **kwargs: True)
    rig.service.use_cli(brains)
    first, last = "Checking the time.", "Leave at nine."
    calls = []

    async def run(driver, **kwargs):
        calls.append(kwargs)
        if len(calls) == 1:
            await cli_send(kwargs, first)
            yield Event("tool_start", data={"id": "clock", "name": "local_time"})
            yield Event("tool_end", data={"id": "clock", "ok": True})
            yield Event("final", last)
        elif completed:
            yield Event("final", "")
        else:
            yield Event("error", "network")

    monkeypatch.setattr(Driver, "run", run)
    history = AgentHistory(rig.conn)
    shown = history.add(session_id="check", question="Check", route="delegate", prefix="", text="", status="running")
    task = rig.service.submit(session_id="check", language="en", text="Check", model=f"cli:{brain}:fake")
    rig.service.attach_turn(task, shown)
    try:
        await rig.wait_for_reports(timeout=3)
        expected = [first] if completed else [first, last]
        assert rig.task(task).state == "done" and len(calls) == 2
        assert bodies(rig, shown) == expected
        assert rig.service.final_words(task) == expected
    finally:
        await brains.aclose()
