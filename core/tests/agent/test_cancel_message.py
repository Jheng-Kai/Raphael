import asyncio
import base64
import json
from contextlib import asynccontextmanager

import pytest

from raphael_core.members.library import snapshot

from .test_edit_versions import listed, said, version
from .test_inbox import blocked_cli
from .test_message_edits import say, team_rig  # noqa: F401
from .test_narration import chat, typed
from .test_service import make_rig, until  # noqa: F401


@asynccontextmanager
async def thinking(client, request):
    entered = asyncio.Event()

    async def wait(**kwargs):
        entered.set()
        await asyncio.Event().wait()

    client.chats.append(wait)
    task = asyncio.create_task(request)
    try:
        await asyncio.wait_for(entered.wait(), 5)
        yield
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


def cancel(rig, turn_id, session, member=0):
    return rig.call("agent.history.retract", {"session_id": session, "member_id": member, "turn_id": turn_id})


@pytest.mark.parametrize("known", [True, False])
async def test_cancelling_an_unanswered_edit_puts_the_version_before_it_back(team_rig, client, known):
    rig = team_rig
    turn_id = (await say(rig, client, "one", "First question", "First answer"))["turn_id"]
    await say(rig, client, "two", "Second question", "Second answer", replace_turn_id=turn_id)
    edit = rig.call("agent.ask", {"session_id": "three", "text": "Third question", "ui_language": "en", "source": "app",
                                  "member_id": rig.member, "conversation_id": rig.conversation, "replace_turn_id": turn_id})
    async with thinking(client, edit):
        assert await cancel(rig, turn_id if known else None, "three", rig.member) == {"deleted": 1}
        [current] = (await listed(rig))["turns"]
        assert (current["id"], current["version"], current["question"], said(current)) == (turn_id, 2, "Second question", ["Second answer"])
        assert said((await version(rig, turn_id, 1))["turn"]) == ["First answer"]


async def test_cancelling_an_edit_that_waits_in_the_queue_puts_the_version_before_it_back(make_rig, monkeypatch, tmp_path):
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path)
    try:
        earlier = rig.history.add(session_id="one", question="First question", route="answer", prefix="", text="First answer",
                                  status="done", source="app", conversation_id=rig.service.conversations.main())
        edited = await rig.service.ask("two", "Second question", "en", "app", place=(earlier, 1), replacing_session="one",
                                       attachments=[])
        assert (edited["status"], edited["turn_id"]) == ("queued", earlier)
        assert await cancel(rig, earlier, "two") == {"deleted": 1}
        turn = rig.history.get(earlier)
        assert (turn.question, turn.text, turn.status) == ("First question", "First answer", "done")
        release.set()
        await first
        await until(lambda: not rig.service._drains)
        assert len(calls) == 1
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


@pytest.mark.parametrize("given", ["reply", "media", "page"])
async def test_cancel_only_stops_a_message_its_member_already_gave_something_for(make_rig, monkeypatch, tmp_path, given):
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path)
    try:
        [running] = await rig.turns()
        if given == "page":
            page = rig.service.pages.store.write(turn_id=running["id"], member_id=0, conversation_id=running["conversation_id"],
                                                 title="Plan", html="<p>Plan</p>")
        else:
            file = {"attachment": {"id": "a" * 32 + ".pdf", "name": "plan.pdf", "mime": "application/pdf"}}
            rig.history.add_message(running["id"], given, json.dumps(file) if given == "media" else "Here is the first part.")
        assert await cancel(rig, running["id"], running["session_id"]) == {"deleted": 0}
        await asyncio.gather(first, return_exceptions=True)
        [kept] = await rig.turns()
        assert (kept["id"], kept["question"], kept["status"]) == (running["id"], "Request A", "cancelled")
        assert (kept["prefix"], kept["text"]) == ("", "Here is the first part." if given == "reply" else "")
        assert [line["kind"] for line in kept["messages"]] == ([] if given == "page" else [given])
        if given == "page":
            assert [shown["id"] for shown in kept["pages"]] == [page["id"]] == [item["id"] for item in snapshot(rig.conn, 0)["files"]]
        assert len(calls) == 1
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


async def test_cancel_pressed_as_the_answer_lands_keeps_the_answer(make_rig, client):
    rig = make_rig()
    client.chats = [chat("The answer.")]
    answered = await typed(rig, "The question")
    [turn] = await rig.turns()
    assert await cancel(rig, answered["turn_id"], turn["session_id"]) == {"deleted": 0}
    [kept] = await rig.turns()
    assert (kept["question"], said(kept), kept["status"]) == ("The question", said(turn), "done")


async def test_a_message_that_had_joined_a_cancelled_one_is_answered_next_and_alone(make_rig, client):
    rig = make_rig()
    looking, look, reading = asyncio.Event(), asyncio.Event(), asyncio.Event()

    async def tool_turn(**kwargs):
        looking.set()
        await look.wait()
        return chat("", ("local_time", {}))

    async def joined(**kwargs):
        if "Message B" in str(kwargs["messages"]):
            reading.set()
        await asyncio.Event().wait()

    client.chats = [tool_turn, joined, chat("The answer to B."), chat("The answer to C.")]
    first = asyncio.create_task(typed(rig, "Message A"))
    await looking.wait()
    await typed(rig, "Message B")
    look.set()
    await asyncio.wait_for(reading.wait(), 5)
    await rig.call("agent.ask", {"session_id": "c", "source": "app", "text": "Message C", "ui_language": "en", "attachments": [
        {"name": "note.txt", "mime": "text/plain", "data": base64.b64encode(b"note").decode()}]})
    turn = next(turn for turn in await rig.turns() if turn["question"] == "Message A")
    assert await cancel(rig, turn["id"], turn["session_id"]) == {"deleted": 1}
    await asyncio.gather(first, return_exceptions=True)
    await until(lambda: not rig.service._drains and not rig.service._inflight)
    turns = sorted(await rig.turns(), key=lambda turn: turn["id"])
    assert [(turn["question"], said(turn)[0].count(answer)) for turn, answer in zip(turns, ("The answer to B.", "The answer to C."))] == [
        ("Message B", 1), ("Message C", 1)]
    [answer_b, answer_c] = [str(call["messages"]) for call in client.chat_calls[2:]]
    assert "Message B" in answer_b and "Message C" not in answer_b and "Message C" in answer_c
    assert "Message A" not in answer_b + answer_c
