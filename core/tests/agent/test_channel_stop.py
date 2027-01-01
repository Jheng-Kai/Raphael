import asyncio
import sqlite3

import pytest

from raphael_core.agent.receipts import channel_key

from .test_narration import chat, use
from .test_plugins import calls, plugins  # noqa: F401
from .test_service import make_rig  # noqa: F401


def telegram(rig, number, words):
    return rig.call("agent.ask", dict(session_id="telegram:42", ui_language="en", source="telegram",
                                      channel_message=f"bot#{number}", text=words))


async def redeliver(make_rig, plugins, client, calls, desktop):
    await plugins.connect(note="T2")
    rig = make_rig(plugins=plugins.hub)
    rig.settings.set("action_mode", "direct")
    entered, release = asyncio.Event(), asyncio.Event()

    async def waiting(**kwargs):
        entered.set()
        await release.wait()
        return chat("Finished.")

    write = chat("", use("Notes__note", {"text": "Mileage"}))
    client.chats = [write, waiting]
    task = asyncio.create_task(telegram(rig, 7, "Append Mileage to my notes"))
    try:
        await asyncio.wait_for(entered.wait(), 5)
        [turn] = await rig.turns()
        assert calls == ["note"] and not rig.history.answered(turn["id"])
        assert rig.service.channel_receipts.of_turn(turn["id"]) is not None
        if desktop:
            stopped = await rig.call("agent.history.stop", dict(session_id=turn["session_id"], member_id=0, turn_id=turn["id"]))
            assert [item["text"] for item in stopped["returned"]] == ["Append Mileage to my notes"]
            assert rig.history.get(turn["id"]) is None
        else:
            assert rig.service.stop_session(turn["session_id"])
        await asyncio.wait_for(task, 5)
    finally:
        release.set()
        await asyncio.gather(task, return_exceptions=True)
    await rig.aclose()
    restarted = make_rig(plugins=plugins.hub)
    before = len(client.chat_calls)
    client.chats = [write, chat("Saved.")]
    repeated = await telegram(restarted, 7, "Append Mileage to my notes")
    assert repeated["status"] == "duplicate"
    assert (calls, len(client.chat_calls) - before) == (["note"], 0)


async def test_stopping_a_telegram_message_on_the_desktop_prevents_a_second_write(make_rig, plugins, client, calls):
    await redeliver(make_rig, plugins, client, calls, True)


async def test_stopping_a_telegram_message_in_chat_prevents_a_second_write(make_rig, plugins, client, calls):
    await redeliver(make_rig, plugins, client, calls, False)


async def test_editing_a_channel_message_does_not_admit_the_original_again(make_rig, client):
    rig = make_rig()
    client.chats = [chat("First answer."), chat("Updated answer."), chat("Next answer.")]
    original = await telegram(rig, 7, "First request")
    edited = await rig.call("agent.ask", dict(session_id="edit", text="Edited request", source="app", ui_language="en",
                                               replace_turn_id=original["turn_id"]))
    assert edited["text"] == "Updated answer."
    assert (await telegram(rig, 7, "First request"))["status"] == "duplicate"
    assert (await telegram(rig, 8, "Next request"))["text"] == "Next answer."
    assert len(client.chat_calls) == 3


def channel_turn(rig, member, source):
    session = f"{source}:42"
    if member:
        session = f"member:{member}:{session}"
    turn = rig.history.add(session_id=session, member_id=member, question="Make a note", source=source,
                           route="answer", prefix="", text="", status="running")
    key = channel_key(session, "bot#7")
    with rig.conn:
        rig.service.channel_receipts.claim(key, turn)
    return turn, key


async def test_clearing_history_forgets_only_its_own_stopped_channel_messages(make_rig):
    rig = make_rig()
    receipts = rig.service.channel_receipts
    keys = []
    for member, source in [(0, "telegram"), (1, "slack"), (10, "discord")]:
        turn, key = channel_turn(rig, member, source)
        keys.append(key)
        assert rig.history.restore_previous(turn, take_back=True)
        assert receipts.of_turn(turn) is None
    assert all(rig.service.redelivered(key)["status"] == "duplicate" for key in keys)
    assert not receipts.unsent(rig.wall(), 0)
    rig.history.clear_member(1)
    assert [receipts.find(key) is not None for key in keys] == [True, False, True]
    rig.history.clear_member(0)
    assert [receipts.find(key) is not None for key in keys] == [False, False, True]
    rig.history.clear()
    assert all(receipts.find(key) is None for key in keys)


async def test_a_failed_withdrawal_keeps_the_receipt_with_its_turn(make_rig):
    rig = make_rig()
    turn, key = channel_turn(rig, 0, "telegram")
    rig.conn.execute("CREATE TEMP TRIGGER reject_removal BEFORE DELETE ON agent_turns BEGIN SELECT RAISE(ABORT, 'busy'); END")
    with pytest.raises(sqlite3.IntegrityError, match="busy"):
        rig.history.restore_previous(turn, take_back=True)
    receipt = rig.service.channel_receipts.find(key)
    assert (receipt["turn_id"], receipt["state"]) == (turn, "pending")
    assert rig.history.get(turn).question == "Make a note"
