import asyncio
import base64
import json

import pytest

from raphael_core.background.tasks import TaskStore
from raphael_core.protocol import RpcError
from raphael_core.services.attachment_store import AttachmentStore, attachment_access, turn_scope
from raphael_core.services.attachments import Attachment
from .conftest import FakeActions, FakeOpenRouter
from .test_service import Rig, make_rig  # noqa: F401
from .test_narration import chat


@pytest.fixture
async def rig(conn):
    made = Rig(conn, FakeOpenRouter(), FakeActions())
    yield made
    await made.aclose()


async def test_retraction_cancels_a_running_request_and_removes_it_after_reload(rig):
    entered = asyncio.Event()

    async def waiting(**kwargs):
        entered.set()
        await asyncio.Event().wait()

    rig.client.chat_tools = waiting
    request = asyncio.create_task(rig.call("agent.ask", {
        "session_id": "draft-1", "text": "Typo", "ui_language": "en", "source": "app",
    }))
    await entered.wait()
    [turn] = (await rig.call("agent.history.list", {}))["turns"]
    assert turn["status"] == "running"
    rig.history.add_message(turn["id"], "reply", "Partial answer")
    result = await rig.call("agent.history.retract", {"session_id": "draft-1", "member_id": 0})
    assert result["deleted"] == 1
    await request
    assert (await rig.call("agent.history.list", {}))["turns"] == []
    assert (await rig.call("agent.history.search", {"query": "Typo"}))["turns"] == []
    assert rig.history.messages([turn["id"]]) == {}


async def test_retraction_before_delivery_prevents_a_late_request(rig):
    await rig.call("agent.history.retract", {"session_id": "late", "member_id": 0})
    await rig.call("agent.ask", {"session_id": "late", "text": "Never sent", "ui_language": "en", "source": "app"})
    assert (await rig.call("agent.history.list", {}))["turns"] == []
    assert rig.client.chat_calls == []


async def test_an_edit_replaces_the_old_turn_only_when_the_new_request_is_sent(rig):
    rig.client.chats.append(chat('{"prefix":"答","text":"Original answer","detail":"","memory":[]}'))
    old = await rig.call("agent.ask", {"session_id": "old", "text": "Original", "ui_language": "en", "source": "app"})
    assert len((await rig.call("agent.history.list", {}))["turns"]) == 1
    rig.client.chats.append(chat('{"prefix":"答","text":"Corrected answer","detail":"","memory":[]}'))
    await rig.call("agent.ask", {
        "session_id": "new", "text": "Corrected", "ui_language": "en", "source": "app",
        "replace_turn_id": old["turn_id"],
    })
    [turn] = (await rig.call("agent.history.list", {}))["turns"]
    assert turn["question"] == "Corrected" and turn["text"] == "Corrected answer"
    assert (await rig.call("agent.history.search", {"query": "Original"}))["turns"] == []


async def test_replaced_and_deleted_turns_hide_generated_media_but_owner_can_preview_the_version(rig, tmp_path):
    store = AttachmentStore(tmp_path, rig.history._conn)
    rig.service._attachment_store = store
    conversation = rig.service.conversations.main()
    old_id = rig.history.add(session_id="original", question="Draw it", route="answer", prefix="", text="Done",
                             source="app", status="done", conversation_id=conversation)
    old = rig.history.get(old_id)
    with attachment_access(turn_scope(old), old.id):
        file = store.save(Attachment("picture.png", "image/png", b"picture"))
    rig.history.add_message(old_id, "media", json.dumps({"attachment": file.metadata()}))
    rig.client.chats.append(chat('{"text":"Done","detail":""}'))
    await rig.call("agent.ask", {"session_id": "edit", "text": "Draw something else", "ui_language": "en",
                                 "source": "app", "replace_turn_id": old_id})
    replacement = rig.history.get(old_id)
    assert replacement.session_id == "edit"
    assert file.stored_id not in str(rig.client.chat_calls[-1]["messages"])
    with pytest.raises(RpcError, match="unavailable"):
        store.owned_path(file.stored_id, turn_scope(replacement), turn_id=replacement.id)
    view = await rig.call("agent.history.version", {"turn_id": old_id, "version": 1})
    assert file.stored_id in json.dumps(view)
    assert base64.b64decode((await store.get({"id": file.stored_id}))["data"]) == b"picture"
    with attachment_access(turn_scope(replacement), replacement.id):
        second = store.save(Attachment("second.png", "image/png", b"second"))
    assert (await rig.call("agent.history.delete", {"turn_id": old_id}))["deleted"] == 1
    with pytest.raises(RpcError, match="unavailable"):
        store.owned_path(second.stored_id, turn_scope(replacement))


async def test_stale_replacement_leaves_the_upload_staged_for_a_valid_send(rig, monkeypatch, tmp_path):
    conn = rig.history._conn
    store = AttachmentStore(tmp_path, conn)
    rig.service._attachment_store = store
    token = (await store.upload({"action": "begin", "name": "notes.txt", "mime": "text/plain", "size": 3}))["token"]
    await store.upload({"action": "append", "token": token, "offset": 0, "data": "YWJj"})
    file = await store.upload({"action": "finish", "token": token})
    old = rig.history.add(session_id="original", question="Old", route="answer", prefix="", text="Done",
                          status="done", source="app", conversation_id=rig.service.conversations.main())
    original_ask = rig.service.ask

    async def changed(*args, **kwargs):
        with conn:
            conn.execute("UPDATE agent_turns SET session_id='changed' WHERE id=?", (old,))
        return await original_ask(*args, **kwargs)

    request = {"session_id": "fresh", "text": "Read this", "ui_language": "en", "source": "app",
               "attachments": [file]}
    with monkeypatch.context() as patch:
        patch.setattr(rig.service, "ask", changed)
        with pytest.raises(RpcError, match="message being edited has changed"):
            await rig.call("agent.ask", {**request, "replace_turn_id": old})
    key = file["stored_id"]
    assert conn.execute("SELECT scope FROM attachment_owners WHERE id=?", (key,)).fetchone()[0] == "upload"
    scope = turn_scope(rig.history.get(old))
    with pytest.raises(RpcError, match="unavailable"):
        store.owned_path(key, scope)
    with pytest.raises(RpcError, match="unavailable"):
        await store.get({"id": key})
    rig.client.chats.append(chat('{"text":"Done","detail":""}'))
    await rig.call("agent.ask", request)
    assert store.owned_path(key, scope).read_bytes() == b"abc"


async def test_retraction_cannot_target_a_different_thread_or_session(rig):
    turn = rig.history.add(session_id="kept", question="Keep", route="chat", prefix="", text="Answer", status="done")
    with pytest.raises(RpcError) as error:
        await rig.call("agent.history.retract", {"session_id": "other", "turn_id": turn, "member_id": 0})
    assert error.value.code == -32602
    assert len((await rig.call("agent.history.list", {}))["turns"]) == 1


async def test_retraction_detaches_old_worker_history_before_an_id_is_reused(rig, conn):
    old = rig.history.add(session_id="old", question="Old", route="delegate", prefix="", text="Done", status="done")
    created_at_ms = rig.history.get(old).created_at_ms
    tasks = TaskStore(conn)
    task = tasks.create(session_id="old", text="Old task", language="en")
    tasks.attach_turn(task, old)
    await rig.call("agent.history.retract", {"session_id": "old", "turn_id": old, "member_id": 0})
    new = rig.history.add(session_id="new", question="New", route="chat", prefix="", text="New answer", status="done",
                          place=(old, created_at_ms))
    assert new == old
    assert tasks.for_turns([new]) == {}


@pytest.fixture
async def team_rig(make_rig, conn, tmp_path):
    from types import SimpleNamespace
    from raphael_core.members.service import MembersService

    notes = []
    members = MembersService(conn, tmp_path, background=SimpleNamespace(), notify=lambda method, data: notes.append((method, data)))
    member = members.store.create_member(name="PM", role="Project manager")
    rig = make_rig(team=members, notify=lambda method, data: notes.append((method, data)))
    members.register(rig.rpc)
    rig.member, rig.notes, rig.members = member.id, notes, members
    rig.conversation = rig.service.conversations.main(member.id)
    yield rig
    await members.aclose()


async def say(rig, client, session, words, reply, **more):
    client.chats.append(chat('{"prefix":"答","text":"%s","detail":"","memory":[]}' % reply))
    rig.wall.now += 1000
    return await rig.call("agent.ask", {"session_id": session, "text": words, "ui_language": "en", "source": "app",
                                        "member_id": rig.member, "conversation_id": rig.conversation, **more})


def routine(rig, session, text):
    rig.wall.now += 1000
    return rig.history.add(session_id=session, question=session, route="answer", prefix="", text=text, status="done",
                           source="routine", member_id=rig.member, conversation_id=rig.conversation)


async def thread(rig):
    turns = (await rig.call("agent.history.list", {"member_id": rig.member, "conversation_id": rig.conversation}))["turns"]
    return [(turn["id"], turn["question"], turn["text"]) for turn in turns]


async def test_an_edited_message_stands_where_it_stood_among_the_routine_turns_that_came_after_it(team_rig, client):
    rig = team_rig
    first = await say(rig, client, "one", "first", "A1")
    second = await say(rig, client, "two", "second", "B1")
    seven, eight = routine(rig, "r7", "seven o'clock"), routine(rig, "r8", "eight o'clock")
    stood = rig.history.get(second["turn_id"]).created_at_ms
    rig.wall.now += 60_000
    edited = await say(rig, client, "two-edited", "second, said better", "B2", replace_turn_id=second["turn_id"])
    assert edited["turn_id"] == second["turn_id"] and edited["text"] == "B2"
    assert await thread(rig) == [(eight, "r8", "eight o'clock"), (seven, "r7", "seven o'clock"),
                                 (second["turn_id"], "second, said better", "B2"), (first["turn_id"], "first", "A1")]
    turn = rig.history.get(second["turn_id"])
    assert (turn.created_at_ms, turn.session_id, turn.status) == (stood, "two-edited", "done")
    assert [found["question"] for found in (await rig.call("agent.history.search", {"query": "second", "member_id": rig.member}))["turns"]] == ["second, said better"]
    assert (await rig.call("agent.history.search", {"query": "B1", "member_id": rig.member}))["turns"] == []


async def test_the_app_hears_of_the_removed_message_and_of_the_one_in_its_place(team_rig, client):
    rig = team_rig
    first = await say(rig, client, "one", "first", "A1")
    routine(rig, "r7", "seven o'clock")
    rig.notes.clear()
    await say(rig, client, "one-edited", "first, said better", "A2", replace_turn_id=first["turn_id"])
    told = [data["turn_id"] for method, data in rig.notes if method == "agent.turn" and data["member_id"] == rig.member]
    assert len(told) >= 2 and set(told) == {first["turn_id"]}


async def test_an_edit_of_the_newest_message_is_told_as_finished_again(team_rig, client):
    rig = team_rig
    await say(rig, client, "one", "first", "A1")
    last = await say(rig, client, "two", "second", "B1")
    rig.members._deliver_turn(rig.history.get(last["turn_id"]))
    assert [key for key in rig.members._delivered if key[0] == last["turn_id"]]
    edited = await say(rig, client, "two-edited", "second, said better", "B2", replace_turn_id=last["turn_id"])
    assert edited["turn_id"] == last["turn_id"]
    assert not [key for key in rig.members._delivered if key[0] == last["turn_id"]]
    rig.members._deliver_turn(rig.history.get(edited["turn_id"]))
    assert [key for key in rig.members._delivered if key[0] == last["turn_id"]]


async def test_an_edit_forgets_the_brains_resume_session_and_the_summary_which_hold_the_old_words(team_rig, client, conn):
    rig = team_rig
    first = await say(rig, client, "one", "first", "A1")
    with conn:
        conn.execute("INSERT INTO agent_conversation_cli_sessions(conversation_id, brain, session_id) VALUES (?, 'codex', 'resume-1')", (rig.conversation,))
        conn.execute("INSERT INTO conversation_summaries(member_id, text, through_turn_id, updated_at_ms) VALUES (?, 'old summary', ?, 1)",
                     (rig.member, first["turn_id"]))
    await say(rig, client, "one-edited", "first, said better", "A2", replace_turn_id=first["turn_id"])
    assert conn.execute("SELECT COUNT(*) FROM agent_conversation_cli_sessions WHERE conversation_id=?", (rig.conversation,)).fetchone()[0] == 0
    assert conn.execute("SELECT COUNT(*) FROM conversation_summaries WHERE member_id=?", (rig.member,)).fetchone()[0] == 0


async def test_an_edit_in_a_members_conversation_leaves_raphaels_thread_alone(team_rig, client):
    rig = team_rig
    client.chats.append(chat('{"prefix":"答","text":"C1","detail":"","memory":[]}'))
    await rig.call("agent.ask", {"session_id": "chief", "text": "chief words", "ui_language": "en", "source": "app"})
    first = await say(rig, client, "one", "first", "A1")
    await say(rig, client, "one-edited", "first, said better", "A2", replace_turn_id=first["turn_id"])
    assert [turn["question"] for turn in (await rig.call("agent.history.list", {}))["turns"]] == ["chief words"]


async def test_a_message_still_waiting_to_be_answered_is_withdrawn_and_its_replacement_is_written_at_the_end(team_rig, client):
    from raphael_core.agent.service import _Ask
    rig = team_rig
    waiting = _Ask(session_id="waiting", text="waiting", language="en", source="app", speaker=rig.service._speaker(rig.member), conversation_id=rig.conversation)
    queued = rig.service._inbox.admit(waiting, dict(text="waiting", language="en", source="app", attachments=[]))[0]["turn_id"]
    routine(rig, "r7", "seven o'clock")
    edited = await say(rig, client, "waiting-edited", "waiting, said better", "B2", replace_turn_id=queued)
    assert edited["turn_id"] != queued and rig.history.get(queued).status == "withdrawn"


async def test_global_clear_stops_a_direct_voice_writer(rig):
    entered, release, stopped = asyncio.Event(), asyncio.Event(), asyncio.Event()

    from raphael_core.agent.ledger import Ledger
    captured = []

    async def answer(ask):
        captured.append(ask)
        ledger = Ledger(rig.service._spend)
        rig.service._record(ask, "answer", "", "", "running", None, ledger)
        entered.set()
        try:
            await release.wait()
        except asyncio.CancelledError:
            stopped.set()
        return rig.service._finish(ask, "answer", "understood", "Late answer", ledger)

    rig.service._answer = answer
    request = asyncio.create_task(rig.service.ask("voice-session", "Private question", "en",
                                                  conversation_id=rig.service.conversations.main(0)))
    await asyncio.wait_for(entered.wait(), 2)
    try:
        await rig.call("agent.history.clear", {})
    finally:
        release.set()
        await request
    assert stopped.is_set()
    rig.service._finish(captured[0], "answer", "understood", "Delayed", Ledger(rig.service._spend))
    assert (await rig.call("agent.history.list", {}))["turns"] == []


async def test_late_native_session_event_after_retraction_is_ignored(rig, monkeypatch, tmp_path):
    from raphael_core.agent.cli.drivers import Event
    from .test_cli_recovery import recovery_rig

    turn = rig.history.add(session_id="old", question="Private", route="chat", prefix="", text="OK",
                           detail=None, status="done")
    conversation = rig.history.get(turn).conversation_id
    sessions = rig.service._cli_sessions

    async def play(loop, attempt):
        await rig.call("agent.history.retract", {"session_id": "old", "turn_id": turn})
        assert sessions.get(0, loop.model, conversation) is None
        yield Event("session", "old-native")
        yield Event("final", "Done.")

    driver = recovery_rig(monkeypatch, tmp_path, play, brain="claude", sessions=sessions,
                          member_id=0, conversation_id=conversation)
    sessions.put(0, driver.loop.model, "old-native", conversation)
    await driver.loop.run()
    assert driver.calls[0]["session"] == "old-native"
    assert sessions.get(0, driver.loop.model, conversation) is None
