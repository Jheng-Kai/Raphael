import asyncio
import uuid

import pytest

from members.test_answering import Team
from raphael_core.agent import narration
from raphael_core.brain.openrouter import OpenRouterError
from raphael_core.members.capabilities import SLASH_SKILL
from raphael_core.protocol import INVALID_PARAMS, RpcError
from raphael_core.retry_utils import Outage
from raphael_core.services.attachment_store import AttachmentStore

from .conftest import prediction_delivery, prediction_reply
from .test_narration import chat, send, typed
from .test_rewind import rewind
from .test_plugins import plugins
from .test_service import make_rig, until
from .test_side_chat import busy, read, settled, side, stop, wires

SHEET = ("sheet.txt", "text/plain", b"abc")


def held(client, *after):
    started, release = asyncio.Event(), asyncio.Event()

    async def hold(**kwargs):
        started.set()
        await release.wait()
        return chat("", send("First answer."))

    client.chats = [hold, *after]
    return started, release


def words(request):
    return str(request["messages"])


async def start(rig, question, **values):
    return await side(rig, "ask", question=question, **values)


async def answered(rig, question, **values):
    opened = await start(rig, question, **values)
    await settled(rig, opened["chat_id"])
    return opened


async def take_back(rig, opened):
    return await rig.call("agent.history.retract", {"member_id": 0, "session_id": opened["session_id"],
                                                    "turn_id": opened["turn_id"]})


async def test_words_sent_while_a_side_answer_runs_join_it_and_a_file_waits_in_that_chats_queue(make_rig, client, conn, tmp_path):
    rig = make_rig(attachment_store=AttachmentStore(tmp_path, conn))
    started, release = held(client, chat("", send("With the addition.")), chat(""), chat("", send("About the file.")), chat(""))
    first = await start(rig, "First")
    key = first["chat_id"]
    await started.wait()
    joined = await start(rig, "Also this", chat_id=key)
    queued = await start(rig, "Read this", chat_id=key, attachments=wires(SHEET))
    waiting = await read(rig, key)
    assert [entry["state"] for entry in waiting] == ["running", "done", "running"]
    assert waiting[1]["turn"]["steering"] and waiting[2]["turn"]["status"] == "queued" and waiting[2]["turn"]["queue_seq"]
    release.set()
    await settled(rig, key)
    entries = await read(rig, key)
    assert rig.service._inbox.get(joined["turn_id"])["steered_into"] == first["turn_id"]
    assert rig.service._inbox.get(queued["turn_id"])["outcome"] == "completed"
    assert entries[1]["turn"]["route"] == "owner_input" and entries[2]["answer"] == "About the file."
    assert "This is a side question" not in client.chat_calls[1]["messages"][-1]["content"]
    assert "Also this" in words(client.chat_calls[1])
    assert words(client.chat_calls[-1]).count("Also this") == 1 and not await rig.turns()


async def test_a_side_chat_file_waits_for_its_own_permission_card(make_rig, client, conn, tmp_path, plugins):
    from .test_narration import use

    await plugins.connect(note="T2")
    rig = make_rig(plugins=plugins.hub, attachment_store=AttachmentStore(tmp_path, conn))
    rig.settings.set("action_mode", "ask")
    client.chats = [chat("", use("Notes__note", {"text": "Maps"})), chat("Read the file.")]
    first = await start(rig, "Save a note")
    await until(lambda: not rig.service._drains)
    queued = await start(rig, "Read this", chat_id=first["chat_id"], attachments=wires(SHEET))
    await until(lambda: not rig.service._drains)
    assert rig.history.get(first["turn_id"]).status == "confirm"
    assert rig.history.get(queued["turn_id"]).status == "queued"
    assert len(client.chat_calls) == 1


async def test_a_typed_side_question_may_be_as_long_as_a_main_message(make_rig, client):
    rig = make_rig()
    rig.settings.set("next_message_prediction", False)
    client.chats = [chat("", send("Read it.")), chat("")]
    longest = ("word " * 20_000)[:-1] + "s"
    opened = await answered(rig, longest)
    assert longest in words(client.chat_calls[0])
    assert (await read(rig, opened["chat_id"]))[0]["question"] == longest
    with pytest.raises(RpcError) as refused:
        await start(rig, longest + "a", chat_id=opened["chat_id"])
    assert refused.value.code == INVALID_PARAMS


async def test_main_and_side_run_at_once_with_separate_queues_and_neither_joins_the_other(make_rig, client):
    rig = make_rig()
    gates = [asyncio.Event(), asyncio.Event()]

    async def hold_main(**kwargs):
        await gates[0].wait()
        return chat("", send("Main done."))

    async def hold_side(**kwargs):
        await gates[1].wait()
        return chat("", send("Side done."))

    client.chats = [hold_main, hold_side]
    main = asyncio.create_task(typed(rig, "Main work"))
    await until(lambda: client.chat_calls)
    opened = await start(rig, "Side work")
    await until(lambda: len(client.chat_calls) == 2)
    cid = rig.service.conversations.main()
    assert rig.service._owner_loops.keys() == {(0, cid), (0, cid, opened["chat_id"])}
    assert not rig.service._inbox.get(opened["turn_id"])["steered_into"]
    assert rig.service._inbox.get(opened["turn_id"])["state"] == "started"
    client.chats += [chat(""), chat("")]
    gates[1].set()
    await settled(rig, opened["chat_id"])
    assert not main.done() and (await read(rig, opened["chat_id"]))[0]["answer"] == "Side done."
    gates[0].set()
    assert (await main)["text"] == "Main done."
    assert "Side work" not in str(await rig.turns())


async def test_editing_a_running_side_message_replaces_it_without_touching_main(make_rig, client):
    rig = make_rig()
    started, release = held(client, chat("", send("Edited answer.")), chat(""))
    first = await start(rig, "Old words")
    await started.wait()
    edited = await start(rig, "New words", chat_id=first["chat_id"], replace_turn_id=first["turn_id"])
    await settled(rig, first["chat_id"])
    [entry] = await read(rig, first["chat_id"])
    assert entry["question"] == "New words" and entry["answer"] == "Edited answer."
    assert entry["turn"]["id"] == edited["turn_id"] and entry["turn"]["scope"] == "side"
    assert not await rig.turns()


async def test_editing_an_answered_side_message_keeps_the_old_version_to_page_through(make_rig, client):
    rig = make_rig()
    client.chats = [chat("", send("Old answer.")), chat(""), chat("", send("New answer.")), chat("")]
    first = await answered(rig, "Old words")
    key = first["chat_id"]
    await answered(rig, "New words", chat_id=key, replace_turn_id=first["turn_id"])
    [entry] = await read(rig, key)
    assert (entry["question"], entry["answer"]) == ("New words", "New answer.")
    assert entry["turn"]["versions"] == entry["turn"]["version"] == 2 and entry["turn"]["rewind_candidate"]
    assert "Old words" not in words(client.chat_calls[2])
    old = await rig.call("agent.history.version", {"member_id": 0, "conversation_id": rig.service.conversations.main(),
                                                   "turn_id": entry["turn"]["id"], "version": 1})
    assert (old["turn"]["question"], old["turn"]["text"], old["turn"]["scope"]) == ("Old words", "Old answer.", "side")


async def test_taking_back_a_side_message_before_its_answer_returns_it_and_keeps_its_chat_usable(make_rig, client):
    rig = make_rig()
    started, release = held(client, chat("", send("Again.")), chat(""))
    first = await start(rig, "Take me back")
    await started.wait()
    assert await take_back(rig, first) == {"deleted": 1}
    assert await read(rig, first["chat_id"]) == [] and (await side(rig, "list"))["chats"] == []
    assert not rig.history.get(first["turn_id"])
    again = await answered(rig, "Changed", chat_id=first["chat_id"])
    assert again["chat_id"] == first["chat_id"]
    assert [entry["answer"] for entry in await read(rig, first["chat_id"])] == ["Again."]


async def test_a_queued_side_message_is_withdrawn_and_a_read_one_cannot_be_taken_back(make_rig, client, conn, tmp_path):
    rig = make_rig(attachment_store=AttachmentStore(tmp_path, conn))
    started, release = held(client, chat("", send("With the addition.")), chat(""))
    first = await start(rig, "First")
    key = first["chat_id"]
    await started.wait()
    queued = await start(rig, "Withdrawn words", chat_id=key, attachments=wires(SHEET))
    assert await take_back(rig, queued) == {"deleted": 1}
    assert [entry["question"] for entry in await read(rig, key)] == ["First"]
    joined = await start(rig, "Also this", chat_id=key)
    release.set()
    await settled(rig, key)
    assert await take_back(rig, joined) == {"deleted": 0, "read": True}
    assert "Withdrawn words" not in words(client.chat_calls[-1])


async def test_stopping_a_side_answer_returns_the_unread_words_of_that_chat_only(make_rig, client, conn, tmp_path):
    rig = make_rig(attachment_store=AttachmentStore(tmp_path, conn))
    started, release = held(client)
    first = await start(rig, "First")
    key = first["chat_id"]
    await started.wait()
    await start(rig, "Unread", chat_id=key, attachments=wires(SHEET))
    result = await rig.call("agent.history.stop", {"member_id": 0, "session_id": first["session_id"],
                                                   "turn_id": first["turn_id"]})
    assert result["stopped"] and [item["text"] for item in result["returned"]] == ["First", "Unread"]
    await settled(rig, key)
    assert await read(rig, key) == []


async def test_send_now_runs_a_queued_side_message_and_leaves_main_work_alone(make_rig, client, conn, tmp_path):
    rig = make_rig(attachment_store=AttachmentStore(tmp_path, conn))
    release = asyncio.Event()

    async def hold_main(**kwargs):
        await release.wait()
        return chat("", send("Main done."))

    async def hold_side(**kwargs):
        await asyncio.Event().wait()

    client.chats = [hold_main, hold_side]
    main = asyncio.create_task(typed(rig, "Main work"))
    await until(lambda: client.chat_calls)
    first = await start(rig, "First")
    key = first["chat_id"]
    await until(lambda: len(client.chat_calls) == 2)
    urgent = await start(rig, "Urgent", chat_id=key, attachments=wires(SHEET))
    client.chats = [chat("", send("Urgent done.")), chat("")]
    sent = await rig.call("agent.history.send_now", {"member_id": 0, "session_id": urgent["session_id"],
                                                     "turn_id": urgent["turn_id"]})
    assert sent == {"sent": True, "stopped": True}
    await settled(rig, key)
    assert (await read(rig, key))[-1]["answer"] == "Urgent done." and not main.done()
    client.chats = [chat("")]
    release.set()
    assert (await main)["text"] == "Main done."


async def test_an_interrupted_side_answer_is_continued_in_its_chat(make_rig, client, conn):
    rig = make_rig()
    started, release = held(client)
    first = await start(rig, "Finish this")
    key = first["chat_id"]
    await started.wait()
    await rig.service.aclose()
    rig = make_rig()
    [entry] = await read(rig, key)
    assert entry["turn"]["unfinished_cause"] == "closed"
    client.chats = [chat("", send("Finished.")), chat("")]
    await answered(rig, "", chat_id=key, resume_turn_id=first["turn_id"])
    interrupted, continued = await read(rig, key)
    assert continued["question"] == continued["turn"]["question"] == "" and continued["answer"] == "Finished."
    assert "Finish this" in words(client.chat_calls[-1]) and "rewind_candidate" not in continued["turn"]
    assert not await rig.turns()


async def test_a_failed_side_answer_keeps_what_it_did_when_continued(make_rig, client, monkeypatch):
    monkeypatch.setattr(narration, "Outage", lambda *args, **kwargs: Outage((0,), (), patient_ok=False))
    rig = make_rig()
    client.chats = [chat("Checking.", ("local_time", {}))]
    chat_tools = client.chat_tools

    async def fail_after_tool(**kwargs):
        if client.chats:
            return await chat_tools(**kwargs)
        raise OpenRouterError(503, "server", "Service unavailable")

    with monkeypatch.context() as outage:
        outage.setattr(client, "chat_tools", fail_after_tool)
        first = await answered(rig, "Check the clock.")
    key = first["chat_id"]
    [entry] = await read(rig, key)
    assert entry["turn"]["unfinished_cause"] == "service"
    client.chats = [chat("", send("Confirmed.")), chat("")]
    await answered(rig, "", chat_id=key, resume_turn_id=first["turn_id"])
    sent = client.chat_calls[-1]["messages"]
    assert any(message["role"] == "tool" and "date" in message["content"] for message in sent)
    assert (await read(rig, key))[-1]["answer"] == "Confirmed."


async def test_going_back_in_a_side_chat_leaves_the_main_conversation_and_other_chats_alone(make_rig, client):
    events = []
    rig = make_rig(notify=lambda *args: events.append(args))
    rig.settings.set("next_message_prediction", False)
    kept = rig.seed("Main question", "Main answer")
    client.chats = [chat("", send(f"Answer {n}.")) if n % 2 else chat("") for n in range(1, 9)]
    one = await answered(rig, "One")
    key = one["chat_id"]
    two = await answered(rig, "Two", chat_id=key)
    three = await answered(rig, "Three", chat_id=key)
    other = await answered(rig, "Elsewhere")
    events.clear()
    last = (await read(rig, key))[-1]["turn"]
    result = await rewind(rig, two["turn_id"], three["turn_id"], last["read_id"])
    assert result["draft"]["text"] == "Two"
    assert [entry["question"] for entry in await read(rig, key)] == ["One"]
    assert [entry["question"] for entry in await read(rig, other["chat_id"])] == ["Elsewhere"]
    assert rig.history.get(kept) and {event[1]["chat_id"] for event in events} == {key}
    with pytest.raises(RpcError) as refused:
        await rewind(rig, one["turn_id"], one["turn_id"])
    assert refused.value.code == INVALID_PARAMS


async def test_going_back_to_the_first_side_message_empties_its_chat(make_rig, client):
    rig = make_rig()
    rig.settings.set("next_message_prediction", False)
    client.chats = [chat("", send("A.")), chat(""), chat("", send("B.")), chat("")]
    one = await answered(rig, "One")
    two = await answered(rig, "Two", chat_id=one["chat_id"])
    last = (await read(rig, one["chat_id"]))[-1]["turn"]
    await rewind(rig, one["turn_id"], two["turn_id"], last["read_id"])
    assert await read(rig, one["chat_id"]) == [] and (await side(rig, "list"))["chats"] == []


async def test_going_back_waits_for_that_chats_own_work(make_rig, client, conn, tmp_path):
    rig = make_rig(attachment_store=AttachmentStore(tmp_path, conn))
    rig.settings.set("next_message_prediction", False)
    client.chats = [chat("", send("A.")), chat("")]
    one = await answered(rig, "One")
    key = one["chat_id"]
    started, release = held(client, chat(""))
    two = await start(rig, "Two", chat_id=key)
    await started.wait()
    with pytest.raises(RpcError) as refused:
        await rewind(rig, one["turn_id"], two["turn_id"], two["turn_id"])
    assert refused.value.data == {"reason": "running"}
    release.set()
    await settled(rig, key)


async def test_a_queued_side_message_is_answered_after_a_restart(make_rig, client, conn):
    rig = make_rig()
    rig.service.activity.turns_allowed.clear()
    opened = await start(rig, "Wait for me")
    assert (await read(rig, opened["chat_id"]))[0]["turn"]["status"] == "queued"
    await rig.service.aclose()
    client.chats = [chat("", send("Here now.")), chat("")]
    rig = make_rig()
    rig.service.activity.turns_allowed.set()
    rig.service.start()
    await settled(rig, opened["chat_id"])
    [entry] = await read(rig, opened["chat_id"])
    assert entry["answer"] == "Here now." and "This is a side question" in words(client.chat_calls[-1])


async def test_a_skill_named_in_a_side_chat_loads_as_in_the_main_conversation(make_rig, client, conn, tmp_path, monkeypatch):
    team = Team(conn, tmp_path)
    loaded = f"Do it{SLASH_SKILL}" + '{"name": "notes", "document": "Write short notes."}'

    async def resolve(member_id, text, *, on_failure=None):
        return (loaded, True) if text.startswith("/notes") else (text, False)

    monkeypatch.setattr(team.members, "resolve_slash_async", resolve)
    rig = make_rig(team=team.members)
    try:
        client.chats = [chat("", send("Noted.")), chat(""), chat("", send("Plain.")), chat("")]
        first = await answered(rig, "/notes please")
        [entry] = await read(rig, first["chat_id"])
        assert entry["question"] == entry["turn"]["question"] == "/notes please"
        assert "Write short notes." in words(client.chat_calls[0])
        assert conn.execute("SELECT tool FROM turn_tool_events WHERE turn_id=? AND call_id='slash'",
                            (first["turn_id"],)).fetchone()
        await answered(rig, "/compact", chat_id=first["chat_id"])
        assert (await read(rig, first["chat_id"]))[-1]["answer"] == "Plain."
    finally:
        await team.memory.aclose()


async def test_the_last_side_answer_gets_a_suggestion_and_only_its_own_chat_drops_it(make_rig, client):
    rig = make_rig()
    client.chats = [*prediction_delivery(), prediction_reply("Ask for more"), chat("", send("Main done.")), chat(""),
                    prediction_reply("Main next")]
    first = await answered(rig, "Outline this")
    await until(lambda: rig.service._predictions)
    await typed(rig, "Main work")
    assert await rig.call("agent.predict_next", {"turn_id": first["turn_id"]}) == {"text": "Ask for more"}


async def test_a_side_turn_is_reached_only_through_its_own_chat(make_rig, client):
    rig = make_rig()
    rig.settings.set("next_message_prediction", False)
    client.chats = [chat("", send("A.")), chat(""), chat("", send("Main.")), chat(""), chat("", send("B.")), chat("")]
    first = await answered(rig, "Side one")
    main = await typed(rig, "Main work")
    other = await answered(rig, "Side two")
    cid = rig.service.conversations.main()
    session = rig.history.get(main["turn_id"]).session_id
    refused = [
        rig.call("agent.ask", {"session_id": "edit", "text": "x", "ui_language": "en", "source": "app",
                               "replace_turn_id": first["turn_id"]}),
        side(rig, "ask", question="x", chat_id=first["chat_id"], replace_turn_id=main["turn_id"]),
        side(rig, "ask", question="x", chat_id=first["chat_id"], replace_turn_id=other["turn_id"]),
        side(rig, "ask", question="", chat_id=first["chat_id"], resume_turn_id=main["turn_id"]),
        rig.call("agent.history.delete", {"member_id": 0, "conversation_id": cid, "turn_id": first["turn_id"]}),
        rig.call("agent.history.retract", {"member_id": 0, "session_id": first["session_id"], "turn_id": main["turn_id"]}),
        rig.call("agent.history.retract", {"member_id": 0, "session_id": session, "turn_id": first["turn_id"]}),
        rig.call("agent.history.send_now", {"member_id": 0, "session_id": session, "turn_id": first["turn_id"]}),
    ]
    for call in refused:
        with pytest.raises(RpcError):
            await call
    assert await rig.call("agent.history.stop", {"member_id": 0, "session_id": session,
                                                 "turn_id": first["turn_id"]}) == {"stopped": True}
    assert [entry["answer"] for entry in await read(rig, first["chat_id"])] == ["A."]
    assert rig.history.get(main["turn_id"]).text == "Main."
