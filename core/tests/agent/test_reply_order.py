import asyncio

import pytest

from .test_narration import chat, typed
from .test_service import make_rig, until  # noqa: F401


def shown(rig):
    turns = [turn for turn in rig.history.list(limit=50) if turn.status != "withdrawn"]
    messages = rig.history.messages(turn.id for turn in turns)
    lines = []
    for turn in turns:
        lines.append((turn.read_id or turn.id, 0, turn.question))
        for line in messages.get(turn.id, []):
            if line["kind"] == "reply":
                lines.append((line.get("after_turn_id") or turn.id, 1, line["text"].removeprefix("\u300aAnswer. ").removesuffix("\u300b")))
    return [text for _, _, text in sorted(lines, key=lambda item: item[:2])]


async def test_an_answer_written_before_a_message_was_read_stays_above_it(make_rig, client):
    rig = make_rig()
    writing, go = asyncio.Event(), asyncio.Event()

    async def first(**kwargs):
        writing.set()
        await go.wait()
        return chat("The answer to A.")

    client.chats = [first, chat("The answer to B.")]
    task = asyncio.create_task(typed(rig, "Message A"))
    await asyncio.wait_for(writing.wait(), 2)
    await typed(rig, "Message B")
    go.set()
    await task
    await until(lambda: not rig.service._drains)
    assert "Message B" not in str(client.chat_calls[0]["messages"])
    assert shown(rig) == ["Message A", "The answer to A.", "Message B", "The answer to B."]


async def test_words_sent_between_answers_keep_their_order(make_rig, client):
    rig = make_rig()
    client.chats = [chat("The answer to A."), chat("The answer to B.")]
    await typed(rig, "Message A")
    await until(lambda: not rig.service._drains)
    await typed(rig, "Message B")
    await until(lambda: not rig.service._drains)
    assert shown(rig) == ["Message A", "The answer to A.", "Message B", "The answer to B."]


async def test_stop_gives_back_a_message_the_answer_never_saw(make_rig, client):
    rig = make_rig()
    writing, go, again = asyncio.Event(), asyncio.Event(), asyncio.Event()

    async def first(**kwargs):
        writing.set()
        await go.wait()
        return chat("The answer to A.")

    async def second(**kwargs):
        again.set()
        await asyncio.Event().wait()

    client.chats = [first, second]
    task = asyncio.create_task(typed(rig, "Message A"))
    await asyncio.wait_for(writing.wait(), 2)
    await typed(rig, "Message B")
    go.set()
    await asyncio.wait_for(again.wait(), 2)
    turn = next(t for t in rig.history.list(limit=9) if t.question == "Message A")
    result = await rig.call("agent.history.stop", {"session_id": turn.session_id, "member_id": 0, "turn_id": turn.id})
    await asyncio.gather(task, return_exceptions=True)
    assert [item["text"] for item in result.get("returned", [])] == ["Message B"], shown(rig)
    assert shown(rig) == ["Message A", "The answer to A."]
    assert "Message B" in str(client.chat_calls[1]["messages"])


@pytest.mark.parametrize("restart", [False, True])
async def test_an_edit_sent_as_the_answer_lands_is_still_answered(make_rig, client, monkeypatch, restart):
    rig = make_rig()
    run = rig.service._run_ask

    async def edit_on_return(ask):
        result = await run(ask)
        if ask.session_id == "live":
            if restart:
                rig.service.activity.turns_allowed.clear()
            edit = await rig.call("agent.ask", dict(session_id="edit", text="Edited", ui_language="en",
                                                   source="app", member_id=0, replace_turn_id=ask.turn_id))
            assert edit == {"status": "queued", "turn_id": ask.turn_id}
        return result

    monkeypatch.setattr(rig.service, "_run_ask", edit_on_return)
    client.chats = [chat("The first answer."), chat("The answer to the edit.")]
    original = await asyncio.wait_for(typed(rig, "Original"), 3)
    if restart:
        await rig.aclose()
        rig = make_rig()
        rig.service.start()
    await until(lambda: not rig.service._drains)
    turn = rig.history.get(original["turn_id"])
    assert (turn.question, turn.status, turn.text) == ("Edited", "done", "The answer to the edit.")
    assert len(client.chat_calls) == 2
    assert [version["question"] for version in rig.history.versions(turn.id)] == ["Original"]


@pytest.mark.parametrize("action", ["stop", "retract"])
@pytest.mark.parametrize("queued", [False, True])
async def test_a_stopped_edit_puts_the_earlier_message_back_in_its_place(make_rig, client, action, queued):
    rig = make_rig()
    writing, go, editing = asyncio.Event(), asyncio.Event(), asyncio.Event()

    async def tool_turn(**kwargs):
        writing.set()
        await go.wait()
        return chat("Looking.", ("local_time", {}))

    async def never(**kwargs):
        editing.set()
        await asyncio.Event().wait()

    client.chats = [tool_turn, chat("The answer to A, B and C."), chat("The answer to the new C."), never]
    task = asyncio.create_task(typed(rig, "Message A"))
    await asyncio.wait_for(writing.wait(), 3)
    await typed(rig, "Message B")
    last = await typed(rig, "Message C")
    go.set()
    await task
    await until(lambda: not rig.service._drains)

    async def edit(text, session):
        return await rig.call("agent.ask", {"session_id": session, "text": text, "ui_language": "en", "source": "app",
                                            "member_id": 0, "replace_turn_id": last["turn_id"]})

    await edit("New message C", "edit-1")
    await until(lambda: not rig.service._drains)
    turn_id = last["turn_id"]
    position = rig.history.get(turn_id).read_id
    before = shown(rig)
    assert before.index("Message A") < before.index("Message B") < before.index("New message C")
    if queued:
        rig.service.activity.turns_allowed.clear()
    second = asyncio.create_task(edit("Third message C", "edit-2"))
    try:
        if queued:
            assert (await second)["status"] == "queued"
        else:
            await asyncio.wait_for(editing.wait(), 3)
        await rig.call("agent.history." + action, {"session_id": "edit-2", "member_id": 0, "turn_id": turn_id})
    finally:
        second.cancel()
        await asyncio.gather(second, return_exceptions=True)
    assert shown(rig) == before
    assert rig.history.get(turn_id).read_id == position
    await rig.aclose()
    restarted = make_rig()
    restarted.service.start()
    await until(lambda: not restarted.service._drains)
    assert shown(restarted) == before
    assert len(client.chat_calls) == (3 if queued else 4)


async def test_editing_a_message_already_read_by_running_work_answers_the_edit_once(make_rig, client):
    rig = make_rig()
    writing, read, finish = asyncio.Event(), asyncio.Event(), asyncio.Event()

    async def first(**kwargs):
        writing.set()
        await read.wait()
        return chat("First answer.")

    async def second(**kwargs):
        await finish.wait()
        return chat("Second answer.")

    client.chats = [first, second, chat("Updated answer."), chat("Another answer.")]
    work = asyncio.create_task(typed(rig, "First question"))
    try:
        await asyncio.wait_for(writing.wait(), 3)
        extra = await typed(rig, "Original follow-up")
        read.set()
        await until(lambda: len(client.chat_calls) == 2)
        turn_id = extra["turn_id"]
        position = rig.history.get(turn_id).read_id
        await rig.call("agent.ask", dict(session_id="edit", text="Updated follow-up", ui_language="en",
                                        source="app", member_id=0, replace_turn_id=turn_id))
    finally:
        read.set()
        finish.set()
        await work
    await until(lambda: not rig.service._drains)
    assert len(client.chat_calls) == 3
    assert "Updated follow-up" in str(client.chat_calls[-1]["messages"])
    turn = rig.history.get(turn_id)
    assert (turn.question, turn.text, turn.read_id) == ("Updated follow-up", "Updated answer.", position)
