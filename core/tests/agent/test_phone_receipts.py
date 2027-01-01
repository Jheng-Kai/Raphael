import asyncio

from types import SimpleNamespace

import pytest

from background.conftest import plugins, report
from raphael_core.agent.inbox import AgentInbox
from raphael_core.agent.permissions import PermissionCards
from raphael_core.remote import Remote
from .test_inbox import blocked_cli
from .test_local_commands import OPENS, local_hub
from .test_owner_questions import wired
from .test_narration import chat, typed
from .test_service import make_rig, until
from .test_side_chat import forward, read, settled


async def test_phone_repeats_share_the_first_turn_across_admission_completion_and_restart(make_rig, monkeypatch, tmp_path):
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path)
    agent = rig.service

    async def send():
        return await agent.ask("phone-123", "One message", "en", "phone", channel_message="123")

    try:
        initial, other = await asyncio.wait_for(asyncio.gather(send(), send()), 2)
        turn = initial["turn_id"]
        assert turn and other == {"turn_id": turn, "status": "duplicate", "redelivered": True}
        assert await send() == other
        release.set()
        await first
        await until(lambda: agent._inbox.get(turn)["state"] == "terminal")
        assert await send() == other
        agent._inbox = AgentInbox(rig.conn, agent._history, agent._now_ms)
        assert await send() == other
        assert rig.conn.execute("SELECT count(*) FROM agent_turns WHERE session_id='phone-123'").fetchone()[0] == 1
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


async def test_an_owner_question_closes_for_both_readers_when_the_phone_answers(wired, client):
    agent, background = wired
    client.chats = [chat("Choose a date.", ("ask_owner", {"question": "Which day?", "options": ["Monday", "Tuesday"]}))]
    await typed(agent, "Arrange a visit")
    remote = Remote(SimpleNamespace(agent=agent.service, background=background.service,
                                    call=background.rpc.call, register=background.rpc.register))

    async def waiting():
        return (await remote.call({"peer": "one", "method": "background.waiting.list", "params": {}}))["waiting"]

    [question] = await waiting()
    assert question["options"] == ["Monday", "Tuesday"]
    assert question["conversation_id"] == agent.service.turn(question["turn_id"]).conversation_id
    background.client.replies = [report("Scheduled.")]
    phone = remote.call({"peer": "one", "method": "owner_questions.answer", "params": {"id": question["id"], "answer": "Monday"}})
    window = background.rpc.call("owner_questions.answer", {"id": question["id"], "answer": "Tuesday"})
    first, second = await asyncio.gather(phone, window)
    assert first["accepted"] and not second["accepted"]
    assert not await waiting()
    assert (await background.rpc.call("background.waiting.list"))["waiting"] == []
    await until(lambda: background.task(question["task_id"]).state == "done")


def phone_of(rig):
    remote = Remote(SimpleNamespace(agent=rig.service, call=rig.call, register=lambda *_: None, _conn=rig.conn))
    scope = dict(member_id=0, conversation_id=rig.service.conversations.main())

    async def ask(method, **params):
        return await remote.call({"peer": "one", "method": method, "params": {**scope, **params}})
    return ask


async def test_a_side_question_sent_again_by_the_phone_is_answered_once_and_can_ask_the_main_chat(make_rig, client):
    rig = make_rig()
    call = phone_of(rig)
    client.chats = [forward(), chat("Source verified."), chat("It checks out."), chat("Tomorrow.")]
    first = dict(question="Is the draft reliable?", request_id="side-1")
    sent, again = await asyncio.gather(call("agent.history.side.ask", **first), call("agent.history.side.ask", **first))
    assert sent == again
    await settled(rig, sent["chat_id"])
    rig.service._inbox = AgentInbox(rig.conn, rig.history, rig.service._now_ms)
    assert await call("agent.history.side.ask", **first) == sent
    [entry] = await read(rig, sent["chat_id"])
    assert entry["answer"] == "It checks out." and entry["handoffs"]
    side = await call("agent.history.side.read", chat_id=sent["chat_id"])
    assert "Check the source" not in str(side) and "Source verified." not in str(side)
    hand, = side["messages"][0]["handoffs"]
    assert hand["source"] == "side"
    turn, = await rig.turns()
    reply, = [m["text"] for m in turn["messages"] if m["kind"] == "reply"]
    assert "Source verified." in reply
    assert await call("exchanges.read", turn_ids=[hand["work_turn_id"]]) == {
        "exchanges": [dict(work_turn_id=hand["work_turn_id"], request="Check the source", result=reply.strip(), files=[])]}
    later = await call("agent.history.side.ask", question="When?", request_id="side-2", chat_id=sent["chat_id"])
    await settled(rig, sent["chat_id"])
    assert later["chat_id"] == sent["chat_id"] and later["id"] > sent["id"]
    assert [item["answer"] for item in await read(rig, sent["chat_id"])] == ["It checks out.", "Tomorrow."]
    assert not rig.service.channel_receipts.unsent(rig.service._now_ms(), 0)


@pytest.mark.parametrize("method, words", [("agent_ask_text", "text"), ("agent.history.side.ask", "question")])
async def test_a_message_from_the_paired_phone_opens_nothing_on_the_computers_screen(make_rig, client, conn, method, words):
    hub, host = local_hub(conn)
    rig = make_rig(plugins=hub, permissions=PermissionCards(conn))
    rig.settings.set("action_mode", "bypass")
    client.chats = [chat("Opening it.", ("local__local_exec", {"command": OPENS})), chat("Nobody is there to see it."),
                    chat("I left it closed.")]
    await phone_of(rig)(method, request_id="open", **{words: "Open it on my computer"})
    await until(lambda: len(client.chat_calls) == 3)
    host.execute.assert_not_awaited()
    [told] = [message["content"] for message in client.chat_calls[1]["messages"] if message["role"] == "tool"]
    assert f"`{OPENS}` was not run" in told


async def test_stop_on_the_phone_returns_withdrawn_words_and_quotes(make_rig, monkeypatch, tmp_path):
    from raphael_core.services.attachment_store import AttachmentStore

    store = AttachmentStore(tmp_path / "files")
    rig, first, release, _ = await blocked_cli(make_rig, monkeypatch, tmp_path, attachment_store=store)
    try:
        call = phone_of(rig)
        quote = {"text": "First ferry", "author": "Tide"}
        queued = await call("agent_ask_text", text="Check tomorrow too", quote=quote, request_id="second")
        file = {"name": "map.txt", "mime": "text/plain", "data": "bWFw"}
        attached = await rig.call("agent.ask", {"session_id": "map", "source": "app", "text": "Use this map",
                                                  "ui_language": "en", "attachments": [file]})
        running = next(t for t in await rig.turns() if t["status"] == "running")
        result = await call("agent.history.stop", session_id=running["session_id"], turn_id=running["id"])
        assert result["stopped"]
        assert result["returned"] == [
            {"turn_id": running["id"], "text": "Request A"},
            {"turn_id": queued["turn_id"], "text": "Check tomorrow too", "quote": quote},
            {"turn_id": attached["turn_id"], "text": "Use this map", "attachments": [{"name": "map.txt", "mime": "text/plain"}]},
        ]
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)
