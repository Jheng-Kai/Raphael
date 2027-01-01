import asyncio
import json
import re
from types import SimpleNamespace

import pytest

from harness_kit import CrashPoint, InjectedCrash, message_args
from raphael_core.agent.cli import loop as cli
from raphael_core.agent.cli.drivers import Event
from raphael_core.agent.service import _Ask
from raphael_core.brain.settings import SettingsStore
from raphael_core.worker.loop import ToolOutcome

from .test_service import make_rig, until  # noqa: F401
from .test_narration import chat, typed, use
from .test_plugins import plugins, calls  # noqa: F401
from .test_send_now import ask_with_file, send_now


def answer(text):
    return chat(json.dumps({"prefix": "", "text": text, "detail": ""}))


def settled(rig, turn_id):
    return rig.service._inbox.get(turn_id)["state"] == "terminal"


def question(call):
    return re.findall(r"<question>\n(.*?)\n</question>", call["user"], re.S)[-1]


def use_fake_cli(rig, monkeypatch, tmp_path):
    rig.service._cli_brains.home = tmp_path
    monkeypatch.setattr(rig.service._cli_brains, "command", lambda name: ["fake"])
    monkeypatch.setattr(rig.service._cli_brains, "available", lambda *a, **k: True)
    SettingsStore(rig.conn).set("agent_model", "cli:claude:fake")


def working_cli(make_rig, monkeypatch, tmp_path, way="answered", rig=None):
    rig = rig or make_rig()
    state = SimpleNamespace(calls=[], started=asyncio.Event(), release=asyncio.Event())

    class Driver:
        def __init__(self, *args, **kwargs):
            pass

        async def interrupt(self):
            pass

        async def run(self, **kwargs):
            state.calls.append(kwargs)
            if len(state.calls) > 1:
                [loop] = rig.service._cli_loops
                await loop._tool("answer", "send_message", message_args(f"Answer {len(state.calls)}"))
                yield Event("final", "Private.")
                return
            loop = next(iter(rig.service._owner_loops.values()))
            if way == "handed off":
                async def handoff(identifier, name, arguments):
                    return ToolOutcome(True, "handoff", json.dumps({"task_id": 1, "state": "queued"}))
                loop.execute = handoff
                await loop._tool("h1", "handoff", {"member_id": 1, "request": "Draft the poster", "stage_id": "poster",
                                                   "done_when": "A draft exists"})
            state.started.set()
            await state.release.wait()
            if way == "asked the owner":
                await loop._tool("q1", "ask_owner", {"question": "Which day?", "options": ["Monday", "Tuesday"]})
            elif way == "failed":
                yield Event("error", "invalid_request", data={"reason": "The request was refused"})
            else:
                loop.delivery.send("answer", message_args("Answer 1"))
                yield Event("final", "Private.")

    monkeypatch.setattr(cli, "Driver", Driver)
    use_fake_cli(rig, monkeypatch, tmp_path)
    return rig, state


async def listed(rig, turn_id):
    return next(turn for turn in (await rig.call("agent.history.list"))["turns"] if turn["id"] == turn_id)


async def test_the_app_marks_words_handed_to_running_work_until_its_model_reads_them(make_rig, monkeypatch, tmp_path):
    rig, state = working_cli(make_rig, monkeypatch, tmp_path)
    first = asyncio.create_task(typed(rig, "Request A"))
    try:
        await asyncio.wait_for(state.started.wait(), 2)
        said = await asyncio.wait_for(typed(rig, "Request B"), .5)
        assert said["steered"] is True
        turns = (await rig.call("agent.history.list"))["turns"]
        assert [(turn["question"], turn.get("steering", False)) for turn in turns] == [("Request B", True), ("Request A", False)]
        state.release.set()
        await first
        await until(lambda: len(state.calls) == 2 and not rig.service._drains)
        assert "steering" not in await listed(rig, said["turn_id"])
    finally:
        state.release.set()
        await asyncio.gather(first, return_exceptions=True)


@pytest.mark.parametrize("way", ["answered", "handed off", "cancelled", "failed"])
async def test_unread_words_become_their_own_turn_however_the_work_ends(make_rig, monkeypatch, tmp_path, way):
    rig, state = working_cli(make_rig, monkeypatch, tmp_path, way)
    first = asyncio.create_task(typed(rig, "Request A"))
    await asyncio.wait_for(state.started.wait(), 2)
    said = await asyncio.wait_for(typed(rig, "Request B"), .5)
    assert said["steered"] is True
    queued = await ask_with_file(rig, "with-file", "Request C")
    assert queued["status"] == "queued"
    if way == "cancelled":
        await rig.call("agent.cancel", {"session_id": "live"})
    else:
        state.release.set()
    await asyncio.gather(first, return_exceptions=True)
    await until(lambda: len(state.calls) == 3 and not rig.service._drains)
    assert [question(call) for call in state.calls] == ["Request A", "Request B", "Request C"]
    for turn_id in (said["turn_id"], queued["turn_id"]):
        assert rig.service._inbox.get(turn_id)["outcome"] == "completed"
    turn = rig.service.turn(said["turn_id"])
    assert (turn.status, turn.route, turn.text) == ("done", "answer", "Answer 2")


async def test_a_spoken_question_that_joins_running_work_is_ticketed_and_becomes_its_own_turn_when_unread(make_rig, monkeypatch, tmp_path):
    rig, state = working_cli(make_rig, monkeypatch, tmp_path)
    first = asyncio.create_task(typed(rig, "Request A"))
    await asyncio.wait_for(state.started.wait(), 2)
    said = await asyncio.wait_for(rig.call("agent.ask", {"session_id": "spoken", "source": "voice", "text": "Request B",
                                                          "ui_language": "en"}), .5)
    assert said["steered"] is True
    assert rig.service._inbox.get(said["turn_id"])["state"] == "steering"
    state.release.set()
    await first
    await until(lambda: settled(rig, said["turn_id"]) and not rig.service._drains)
    assert rig.service._inbox.get(said["turn_id"])["outcome"] == "completed"
    assert rig.service.turn(said["turn_id"]).text == "Answer 2"
    assert [question(call) for call in state.calls] == ["Request A", "Request B"]


async def test_unread_words_become_their_own_turn_when_the_owner_says_no_to_the_card_the_work_waits_on(make_rig, plugins, calls, client):
    await plugins.connect(note="T2")
    rig = make_rig(plugins=plugins.hub)
    rig.settings.set("action_mode", "ask")
    asking, release = asyncio.Event(), asyncio.Event()

    async def save(**kwargs):
        asking.set()
        await release.wait()
        return chat("I will save the example.", use("Notes__note", {"text": "example"}))

    client.chats = [save, answer("Answer to B")]
    first = asyncio.create_task(typed(rig, "Save an example"))
    await asyncio.wait_for(asking.wait(), 2)
    said = await asyncio.wait_for(typed(rig, "Request B"), .5)
    assert said["steered"] is True
    release.set()
    asked = await first
    assert asked["status"] == "confirm"
    assert rig.service._inbox.get(said["turn_id"])["state"] == "steering"
    await rig.confirm(asked["confirm"]["id"], approved=False)
    await until(lambda: settled(rig, said["turn_id"]) and not rig.service._drains)
    assert calls == []
    assert "Request B" in str(client.chat_calls[-1]["messages"])
    assert rig.service._inbox.get(said["turn_id"])["outcome"] == "completed"
    assert rig.service.turn(said["turn_id"]).text == "Answer to B"


async def test_a_message_typed_while_a_card_waits_says_no_to_it_and_the_work_goes_on_with_the_message(make_rig, plugins, calls, client):
    await plugins.connect(note="T2")
    rig = make_rig(plugins=plugins.hub)
    rig.settings.set("action_mode", "ask")
    client.chats = [chat("I will save the example.", use("Notes__note", {"text": "example"})),
                    answer("Nothing saved; I will use the other notebook")]
    asked = await typed(rig, "Save an example")
    assert asked["status"] == "confirm"
    said = await asyncio.wait_for(typed(rig, "Use the other notebook instead"), .5)
    assert said["steered"] is True
    await until(lambda: settled(rig, said["turn_id"]) and rig.service.turn(asked["turn_id"]).status == "done"
                and not rig.service._inflight)
    assert calls == []
    assert rig.service._confirmation_cards.get(asked["confirm"]["id"]).state == "denied"
    assert rig.service._inbox.get(said["turn_id"])["outcome"] == "steered"
    assert rig.service.turn(asked["turn_id"]).text == "Nothing saved; I will use the other notebook"
    *_, denial, note, words = client.chat_calls[-1]["messages"]
    assert cli.HANDOVER in note["content"]
    assert denial["role"] == "tool" and "new message" in denial["content"]
    assert words == {"role": "user", "content": "Use the other notebook instead"}


@pytest.mark.parametrize("brain", ["claude", "gemini", "codex"])
async def test_a_message_typed_while_a_cli_card_waits_says_no_to_it_and_reaches_the_model_with_the_refusal(make_rig, plugins, calls, monkeypatch, tmp_path, brain):
    await plugins.connect(note="T2")
    rig = make_rig(plugins=plugins.hub)
    rig.settings.set("action_mode", "ask")
    results, sent, waiting = [], [], asyncio.Event()

    class Driver:
        def __init__(self, *args, **kwargs):
            pass

        async def interrupt(self):
            pass

        async def steer(self, text, *, queued=None, identifier=None):
            sent.append(text)
            if queued is not None:
                queued.set_result(None)
            return True

        async def run(self, **kwargs):
            if brain == "codex":
                yield Event("turn", "turn-1")
            loop = next(iter(rig.service._owner_loops.values()))
            asking = asyncio.create_task(loop._tool("n1", "use_tool", {"name": "Notes__note", "arguments": {"text": "example"}}))
            waiting.set()
            results.append(await asking)
            await loop._tool("answer", "send_message", message_args("Used the other notebook"))
            yield Event("final", "Private.")

    monkeypatch.setattr(cli, "Driver", Driver)
    use_fake_cli(rig, monkeypatch, tmp_path)
    SettingsStore(rig.conn).set("agent_model", f"cli:{brain}:fake")
    first = asyncio.create_task(typed(rig, "Save an example"))
    await asyncio.wait_for(waiting.wait(), 2)
    asked = await asyncio.wait_for(first, 2)
    assert asked["status"] == "confirm"
    said = await asyncio.wait_for(typed(rig, "Use the other notebook instead"), .5)
    assert said["steered"] is True
    await until(lambda: settled(rig, said["turn_id"]) and rig.service.turn(asked["turn_id"]).status == "done"
                and not rig.service._inflight)
    assert calls == []
    assert rig.service._confirmation_cards.get(asked["confirm"]["id"]).state == "denied"
    [result] = results
    assert not result.ok and "new message" in result.content
    if brain in ("claude", "codex"):
        assert sent == [f"{cli.APP_NOW}\n{cli.HANDOVER}\n\n{cli.OWNER_NOW}\nUse the other notebook instead"]
        assert cli.OWNER_NOW not in result.content
    else:
        assert sent == [] and result.content.endswith(f"{cli.OWNER_NOW}\nUse the other notebook instead\n</owner_message>")
    assert rig.service._inbox.get(said["turn_id"])["outcome"] == "steered"


async def test_read_words_are_settled_as_they_are_read_and_a_restart_runs_only_the_unread_ones_once(make_rig, monkeypatch, tmp_path):
    rig = make_rig()
    state = SimpleNamespace(calls=[], started=asyncio.Event(), read=asyncio.Event(), was_read=asyncio.Event(),
                            release=asyncio.Event(), sent=[])

    class Driver:
        def __init__(self, *args, **kwargs):
            pass

        async def interrupt(self):
            pass

        async def steer(self, text, *, queued=None, identifier=None):
            state.sent.append(text)
            if queued is not None:
                queued.set_result(None)
            return True

        async def run(self, **kwargs):
            state.calls.append(kwargs)
            if len(state.calls) > 1:
                [loop] = restarted.service._cli_loops
                await loop._tool("answer", "send_message", message_args(f"Answer {len(state.calls)}"))
                yield Event("final", "Private.")
                return
            loop = next(iter(rig.service._owner_loops.values()))

            async def execute(identifier, name, arguments):
                return ToolOutcome(True, content="12:00")
            loop.execute = execute
            state.started.set()
            await state.read.wait()
            await loop._tool("t1", "local_time", {})
            await loop.finish_steering()
            await loop._tool("answer", "send_message", message_args("Answer 1"))
            state.was_read.set()
            await state.release.wait()
            yield Event("final", "Private.")

    monkeypatch.setattr(cli, "Driver", Driver)
    use_fake_cli(rig, monkeypatch, tmp_path)
    first = asyncio.create_task(typed(rig, "Request A"))
    try:
        await asyncio.wait_for(state.started.wait(), 2)
        read = await asyncio.wait_for(typed(rig, "Request R"), .5)
        state.read.set()
        await asyncio.wait_for(state.was_read.wait(), 2)
        assert state.sent == [f"{cli.APP_NOW}\n{cli.HANDOVER}\n\n{cli.OWNER_NOW}\nRequest R"]
        assert "steering" not in await listed(rig, read["turn_id"])
        assert (rig.service._inbox.get(read["turn_id"])["state"], rig.service._inbox.get(read["turn_id"])["outcome"]) == ("terminal", "steered")
        unread = await asyncio.wait_for(typed(rig, "Request U"), .5)
        assert unread["steered"] is True
        [drain] = rig.service._drains.values()
        crash = CrashPoint("before_next_claim")
        with monkeypatch.context() as fault:
            fault.setattr(rig.service._inbox, "claim", lambda *a, **kw: crash("before_next_claim"))
            state.release.set()
            with pytest.raises(InjectedCrash, match="before_next_claim"):
                await asyncio.wait_for(drain, 2)
        assert (await first)["text"] == "Answer 1"
        restarted = make_rig()
        use_fake_cli(restarted, monkeypatch, tmp_path)
        row = restarted.service._inbox.get(unread["turn_id"])
        assert row["state"] == "queued"
        assert (restarted.service.turn(unread["turn_id"]).status, restarted.service.turn(unread["turn_id"]).route) == ("queued", "answer")
        assert restarted.service._inbox.get(read["turn_id"])["outcome"] == "steered"
        restarted.service.start()
        await until(lambda: settled(restarted, unread["turn_id"]) and not restarted.service._drains)
        assert [question(call) for call in state.calls] == ["Request A", "Request U"]
        assert restarted.service._inbox.get(unread["turn_id"])["outcome"] == "completed"
    finally:
        state.read.set()
        state.release.set()
        await asyncio.gather(first, return_exceptions=True)


def left_steering(rig, session, text):
    conversation = rig.service.conversations.main(0)
    ask = _Ask(session_id=session, text=text, language="en", source="app", conversation_id=conversation)
    row, _ = rig.service._inbox.admit(ask, dict(text=text, language="en", source="app", attachments=[]))
    rig.service._inbox.transfer(row["turn_id"])
    return row["turn_id"]


async def test_send_now_reads_a_message_that_no_work_holds_any_more(make_rig, client):
    rig = make_rig()
    client.chats = [answer("Answer to the left message")]
    left = left_steering(rig, "left", "Left with ended work")
    sent = await rig.call("agent.history.send_now", {"session_id": "left", "member_id": 0, "turn_id": left})
    assert sent == {"sent": True, "stopped": False}
    await until(lambda: settled(rig, left) and not rig.service._drains)
    assert rig.service._inbox.get(left)["outcome"] == "completed"
    assert rig.service.turn(left).text == "Answer to the left message"
    assert "Left with ended work" in str(client.chat_calls[0]["messages"])


async def test_send_now_behind_a_message_left_with_ended_work_takes_both_in_order(make_rig, client):
    rig = make_rig()
    client.chats = [answer("Answer to both messages")]
    left = left_steering(rig, "left", "Left with ended work")
    conversation = rig.service.conversations.main(0)
    ask = _Ask(session_id="next", text="The next message", language="en", source="app", conversation_id=conversation)
    queued, _ = rig.service._inbox.admit(ask, dict(text=ask.text, language="en", source="app", attachments=[]))
    sent = await rig.call("agent.history.send_now", {"session_id": "next", "member_id": 0, "turn_id": queued["turn_id"]})
    assert sent == {"sent": True, "stopped": False}
    await until(lambda: settled(rig, queued["turn_id"]) and not rig.service._drains)
    [call] = client.chat_calls
    assert str(call["messages"]).index("Left with ended work") < str(call["messages"]).index("The next message")
    assert [rig.service._inbox.get(turn_id)["outcome"] for turn_id in (left, queued["turn_id"])] == ["completed", "steered"]


async def test_a_new_message_behind_one_left_with_ended_work_joins_it_when_it_starts(make_rig, client):
    rig = make_rig()
    client.chats = [answer("Answer to both messages")]
    left = left_steering(rig, "left", "Left with ended work")
    queued = await asyncio.wait_for(typed(rig, "The next message"), 2)
    assert queued["status"] == "queued"
    await until(lambda: settled(rig, queued["turn_id"]) and not rig.service._drains)
    assert rig.service.turn(left).text == "Answer to both messages"
    assert rig.service._inbox.get(queued["turn_id"])["steered_into"] == left
    assert "The next message" in str(client.chat_calls[0]["messages"])


@pytest.mark.parametrize("native", [False, True])
async def test_a_wait_started_after_input_only_yields_until_it_is_read(make_rig, client, monkeypatch, tmp_path, native):
    if native:
        rig, state = working_cli(make_rig, monkeypatch, tmp_path)
    else:
        rig = make_rig()
        state = SimpleNamespace(started=asyncio.Event(), release=asyncio.Event())

        async def choosing(**kwargs):
            state.started.set()
            await state.release.wait()
            return answer("Finished")

        client.chats = [choosing, answer("Finished")]
    first = asyncio.create_task(typed(rig, "Request A"))
    work = asyncio.get_running_loop().create_future()
    try:
        await asyncio.wait_for(state.started.wait(), 2)
        assert (await typed(rig, "Request B"))["steered"]
        loop = next(iter(rig.service._owner_loops.values()))
        assert await asyncio.wait_for(loop.waits.wait(work), .5)
        assert loop.owner_input.drain()
        later = asyncio.create_task(loop.waits.wait(work))
        await asyncio.sleep(0)
        assert not later.done()
        work.set_result(True)
        assert not await later
    finally:
        state.release.set()
        await first


@pytest.mark.parametrize("action", ["decline", "send now", "compact"])
async def test_files_and_compaction_wait_for_permission_unless_sent_now(make_rig, plugins, client, calls, action):
    await plugins.connect(note="T2")
    rig = make_rig(plugins=plugins.hub)
    rig.settings.set("action_mode", "ask")
    client.chats = [chat("Saving.", use("Notes__note", {"text": "Mileage"})), chat("Read the file.")]
    asked = await typed(rig, "Save a note")
    assert asked["status"] == "confirm"
    card = asked["confirm"]["id"]
    assert rig.service._confirmation_cards.get(card).state == "pending"
    if action != "compact":
        reply = await ask_with_file(rig, "file", "Read this")
    else:
        reply = await typed(rig, "/compact")
    state = rig.service._confirmation_cards.get(card).state
    assert (reply["status"], state, len(client.chat_calls)) == ("queued", "pending", 1)
    if action == "send now":
        assert (await send_now(rig, reply, "file"))["sent"]
    else:
        await rig.call("agent.confirm", {"id": card, "approved": False})
    await until(lambda: rig.history.get(reply["turn_id"]).status == "done")
    assert not calls
    assert rig.service._confirmation_cards.get(card).state == ("cancelled" if action == "send now" else "denied")
    if action != "compact":
        assert rig.history.get(reply["turn_id"]).text == "Read the file."
