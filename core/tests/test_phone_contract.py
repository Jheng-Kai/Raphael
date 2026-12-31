import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from agent.test_service import until
from raphael_core.agent.ledger import Ledger
from raphael_core.app import App
from raphael_core.phone_rooms import listed_room
from raphael_core.phone_views import member_view, members_view, message_view, turn_view
from raphael_core.protocol import RpcError
from raphael_core.services.attachments import Attachment

ROOT = Path(__file__).resolve().parents[2]
CONTRACT = ROOT / "app/src-tauri/link/contract"


def sample(name):
    return json.loads((CONTRACT / (name + ".json")).read_text(encoding="utf-8"))


def test_phone_receives_the_stored_avatar_and_localizes_its_own_activity():
    member = dict(id=7, name="Mira \U0001f3a8", avatar="slime:horn-lavender", role="Route planner",
                  blurb="Plan a journey", pinned=True, hidden=False, chief=False, group_id=4, position=2,
                  preview="Friday \u2014 Start at the pier", last_at=1900000000000, unread=True, unread_kind="message",
                  waiting=False, activity="working", activity_label="Checking departures", main_conversation_id=42,
                  instructions="private", tools=["hidden"], unread_from=91,
                  unread_threads=[{"conversation_id": 42, "from": 91, "kind": "message", "internal": 1}])
    other = dict(member, id=8, name="Kai", avatar="file:local.png", avatar_rev="rev-2", role="", blurb="",
                 pinned=False, group_id=None, position=3, preview="", last_at=None, unread=False, unread_kind=None,
                 activity="idle", activity_label="", main_conversation_id=43, unread_from=None, unread_threads=[])
    groups = [dict(id=4, name="Journeys", position=0, sources=["private"], instructions="private"),
              dict(id=3, name="Maps", position=1, mention="private")]
    result = members_view(dict(members=[member, other], groups=groups, team_context={"apps": ["private"]}))
    assert result == sample("members.list")["result"]
    assert member_view({"id": 0, "avatar": ""}) == {"id": 0, "avatar": ""}


def test_the_room_list_shares_pin_and_visibility_only_when_present():
    room = dict(id=5, name="Ferry & rail", member_ids=[7, 8], is_team=0, membership_state="ready",
                preview="Try the night ferry.", preview_member_id=7, last_at=1900000000099, unread=True,
                unread_kind="message", waiting=False, first_unread_id=72, read_message_id=70, roles={"7": "private"})
    assert "pinned" not in listed_room(room, 8) and "hidden" not in listed_room(room, 8)
    result = listed_room(dict(room, pinned=1, hidden=0), 8)
    assert {"rooms": [result]} == sample("rooms.list")["result"]
    assert result["pinned"] is True and result["hidden"] is False


def test_the_phone_gets_no_step_that_the_window_keeps_out_of_the_chat():
    def view(route=None, **event):
        return message_view({"kind": "event", "seq": 1, "at_ms": 1, "text": json.dumps(event)}, route)

    for event in ("action", "subagent", "skill_unavailable", "next_step", "later"):
        assert view(type=event, state="running", present="Make a folder") is None
    assert view(type="context_compacted") is None
    assert view("compact", type="context_compacted")["title_key"] == "event.compacted"
    assert view(type="renamed", name="Kai")["params"] == {"p0": "Kai"}


def itinerary():
    return 'A <note> & "example"\n\n' + "The ferry leaves before dawn. " * 26 + "\n\n| Pier | Time |\n| --- | --- |\n| North | 05:00 |\n\n~~~text\none < two\n~~~\n\U0001f30a"


def test_private_turn_matches_the_contract_without_internal_card_fields():
    example = sample("agent.history.list")
    turn, failed = example["result"]["turns"]
    stamp = 1900000000000
    file = dict(sample("attachments.upload")["params"])
    file.pop("action")
    file["id"] = "c" * 32 + ".bin"
    picture = dict(name="Sunset.png", mime="image/png", id="d"*32+".png", size=68)
    body = itinerary()
    source = dict(id=91, member_id=7, session_id="session-91", conversation_id=42, created_at_ms=stamp,
                  question="Plan a day trip", status="done", source="app", text="Ready.", prefix="Desktop",
                  connectors=[{"secret": "hidden"}], detail="private", model="private", attachments=[file],
                  quote=sample("agent_ask_text")["params"]["quote"], reactions={"2": ["\u2764\ufe0f"]},
                  member_reactions=[dict(member_id=7, name="Mira", emoji="\U0001f44d")])
    source["messages"] = [dict(kind=kind, text=text, seq=i, at_ms=stamp+i) for i, (kind, text) in enumerate([
        ("progress", "Checking departures"), ("reply", body), ("media", json.dumps({"attachment": picture})),
        ("media", json.dumps({"attachment": file})), ("event", json.dumps({"type": "context_compacted"}))], 1)]
    source["steps"] = [dict(kind="tool", tool="web_search", outcome="ok", ms=147, at_ms=stamp+1),
                       dict(kind="tool", server="Library", tool="retrieve", outcome="error", ms=500, reason="timeout", at_ms=stamp+2)]
    source["drafts"] = [dict(kind="email", id="b"*16, state="draft", version=2, digest="f"*64, mode="card",
                             to="reader@example.com", cc="", subject="Tickets for Friday", body=body, author_name="Mira",
                             senders=[{"key": "hidden"}], **{"from": {"key": "work", "name": "Sender <sender@example.com>"}})]
    source["owner_questions"] = [sample("background.waiting.list")["result"]["waiting"][0]]
    failed_source = dict(id=90, member_id=7, conversation_id=42, session_id="session-90", created_at_ms=stamp-10000,
                         question="Check the connection", status="error", source="phone", text="Desktop error",
                         failure={"kind": "network", "provider": "private"}, messages=[], attachments=[])
    gate = SimpleNamespace(call_kind=lambda server, tool: "read")
    assert [turn_view(source, gate), turn_view(failed_source)] == example["result"]["turns"]
    assert example["fallback_keys"] == {"title_key": "cards.waiting", "step_title_key": "agent.working", "reason_key": "agent.reason.error"}


async def test_private_file_ranges_and_delta_match_real_history(tmp_path):
    app = App(data_dir=tmp_path / "data", memory_dir=tmp_path / "memory", fake_llm=True)
    async def call(method, **params):
        return await app.call("remote.call", {"peer": "example", "method": method, "params": params})
    try:
        upload = sample("attachments.upload")
        token = (await call(upload["method"], **upload["params"]))["token"]
        append, finish, abort = upload["examples"]
        assert await call(upload["method"], **dict(append["params"], token=token)) == append["result"]
        with pytest.raises(RpcError):
            await app.call("remote.call", {"peer": "other", "method": upload["method"], "params": dict(finish["params"], token=token)})
        stored = await call(upload["method"], **dict(finish["params"], token=token))
        key = stored["stored_id"]
        assert stored == dict(finish["result"], stored_id=key)
        with pytest.raises(RpcError):
            await call("attachments.info", id=key)
        request = dict(sample("agent_ask_text")["params"], member_id=0, conversation_id=app.agent.conversations.main(), attachments=[stored])
        result = await call("agent_ask_text", **request)
        identifier = result["turn_id"]
        assert result == dict(sample("agent_ask_text")["result"], turn_id=identifier, conversation_id=request["conversation_id"])
        assert await call("agent_ask_text", **request) == dict(result, redelivered=True)
        assert await call("attachments.info", id=key) == dict(sample("attachments.info")["result"], stored_id=key)
        assert await call("attachments.get", id=key, offset=2, length=3) == sample("attachments.get")["result"]
        assert await call("attachments.get", id=key) == sample("attachments.get")["examples"][0]["result"]
        assert (await call("attachments.get", id=key, offset=5, length=5))["data"] == "BQ=="
        with pytest.raises(RpcError):
            await call("attachments.get", id=key, offset=7, length=1)
        delta = await call("agent.history.list", member_id=0, after_id=identifier, turn_ids=[identifier, identifier+100])
        assert delta["removed_ids"] == [identifier+100] and delta["next_after_id"] == identifier
        assert delta["turns"][0]["quote"] == request["quote"]
        assert delta.keys() == sample("agent.history.list")["examples"][0]["result"].keys()
        for scope in ("owner", "conversation:999", "room:2:3", "version:1", "task:999"):
            stored = app.attachment_store.save(Attachment("notes.dat", "application/octet-stream", b"private"), ownership=scope)
            with pytest.raises(RpcError):
                await call("attachments.get", id=stored.stored_id, offset=0, length=1)
        token = (await call(upload["method"], **upload["params"]))["token"]
        assert await call(upload["method"], **dict(abort["params"], token=token)) == abort["result"]
        transferred = app.attachment_store.save(Attachment("report.dat", "application/octet-stream", b"shared"), ownership="task:777")
        entry = transferred.metadata()
        with app._conn:
            app.attachment_store.share([entry], f"turn:{identifier}")
        with pytest.raises(RpcError):
            await call("attachments.info", id=entry["id"])
        app.agent._history.add_message(identifier, "media", json.dumps({"attachment": entry}))
        assert (await call("attachments.info", id=entry["id"]))["name"] == "report.dat"
        with app._conn:
            app._conn.execute("DELETE FROM attachment_shares WHERE id=?", (entry["id"],))
        with pytest.raises(RpcError):
            await call("attachments.get", id=entry["id"], offset=0, length=2)
    finally:
        await app.aclose()


@pytest.fixture
async def phone(tmp_path):
    app = App(data_dir=tmp_path / "data", memory_dir=tmp_path / "memory", fake_llm=True)

    async def call(method, *, peer="example", connection=None, **params):
        request = {"peer": peer, "connection": connection, "method": method, "params": params}
        return await app.call("remote.call", request)

    try:
        yield app, call
    finally:
        await app.aclose()


async def test_team_changes_refresh_the_phone_roster_in_owner_order(phone):
    app, call = phone
    changes = []
    app.set_notifier(lambda method, params: changes.append((method, params)))

    async def change(method, **params):
        changes.clear()
        reply = await app.call(method, params)
        assert ("members.changed", {}) in changes
        return reply

    assert (await call("members.list"))["groups"] == []
    first = (await change("groups.create", name="Maps"))["group"]["id"]
    second = (await change("groups.create", name="Trips"))["group"]["id"]
    await change("groups.update", id=second, name="Journeys", sources=[{"kind": "github", "ref": "sample/routes"}])
    await change("groups.update", id=second, position=0)
    member = (await change("members.create", name="Planner", instructions="Private", group_id=first))["member"]["id"]
    await change("members.update", id=member, group_id=second, position=0)
    roster = await call("members.list")
    assert roster["groups"] == [dict(id=second, name="Journeys", position=0), dict(id=first, name="Maps", position=1)]
    assert roster["members"][0]["group_id"] is None
    person = next(row for row in roster["members"] if row["id"] == member)
    assert person["group_id"] == second and "instructions" not in person
    await change("groups.delete", id=second)
    roster = await call("members.list")
    assert [row["id"] for row in roster["groups"]] == [first]
    assert next(row for row in roster["members"] if row["id"] == member)["group_id"] is None


async def test_search_returns_only_visible_messages_in_their_conversation(phone):
    app, call = phone
    history = app.agent._history
    conversation = app.agent.conversations.main()
    fields = dict(question="Where is the ferry?", text="At the north pier.", status="done",
                  prefix="", route="answer", conversation_id=conversation)
    turn = history.add(session_id="trip", source="app", **fields)
    hidden = history.add(session_id="panel", source="panel", **fields)
    history.add(session_id="side", source="side", **fields)
    history.add(session_id="gone", source="app", **dict(fields, status="withdrawn"))
    sample_search = sample("messages.search")
    expected = sample_search["result"]["hits"][1]
    assert await call("messages.search", **sample_search["params"]) == {
        "hits": [dict(expected, member_id=0, conversation_id=conversation, turn_id=turn, at_ms=history.get(turn).created_at_ms)]}
    page = await call("agent.history.list", member_id=0, conversation_id=conversation, around_id=turn)
    assert [row["id"] for row in page["turns"]] == [turn] and page["oldest"]
    with pytest.raises(RpcError):
        await call("agent.history.list", member_id=0, conversation_id=conversation, around_id=hidden)


async def test_member_page_limits_routines_and_capabilities_to_display_fields(phone, monkeypatch):
    app, call = phone
    created = await call("routines.create", **dict(sample("routines.create")["params"], member_id=0))
    routine = created["routine"]
    identifier = routine["id"]
    expected = dict(sample("routines.create")["result"]["routine"], member_id=0, id=identifier, next_run=routine["next_run"])
    assert routine == expected
    assert await call("routines.list", member_id=0) == {"routines": [expected]}
    paused = await call("routines.update", id=identifier, enabled=False)
    assert paused["routine"] == dict(sample("routines.update")["result"]["routine"], member_id=0, id=identifier)
    update = sample("routines.update")["examples"][0]
    changed = await call("routines.update", **dict(update["params"], id=identifier))
    assert changed["routine"]["title"] == update["result"]["routine"]["title"]
    assert changed["routine"]["schedule"] == update["result"]["routine"]["schedule"]
    run = await call("routines.run", id=identifier)
    assert run.keys() == sample("routines.run")["result"].keys()
    assert app.agent.turn(run["turn_id"]).scope == "private"
    assert not app.members.store.routine(identifier).enabled
    monkeypatch.setattr(app.members, "routine_busy", lambda _: True)
    assert await call("routines.run", id=identifier) == sample("routines.run")["examples"][0]["result"]
    command, = sample("members.skills.list")["result"]["commands"]
    await app.call("members.commands.save", dict(command, member_id=0, template="Look up {input}"))
    skills = await call("members.skills.list", member_id=0)
    assert skills["commands"] == [command]
    assert skills.keys() == sample("members.skills.list")["result"].keys()
    assert all(set(row) <= {"name", "description"} for row in skills["skills"])
    assert "web_search" in skills["tools"]


async def test_library_ranges_require_current_private_delivery(phone, tmp_path, monkeypatch):
    app, call = phone
    folder = tmp_path / "files"
    folder.mkdir()
    (folder / "report.md").write_bytes(b"Ferry\n")
    monkeypatch.setattr(app.members, "panel_workspaces", lambda _: [("team", folder)], raising=False)
    history = app.agent._history
    fields = dict(question="Deliver", route="answer", prefix="", text="[First ferry.md](report.md)", status="done")
    hidden = history.add(session_id="side", source="side", **fields)
    assert (await call("members.library", member_id=0))["files"] == []
    turn = history.add(session_id="visible", source="app", **fields)
    result = await call("members.library", member_id=0)
    item, = result["files"]
    expected = sample("members.library")["result"]["files"][0]
    assert item == dict(expected, id=item["id"], at_ms=history.get(turn).created_at_ms, turn_id=turn,
                        conversation_id=history.get(turn).conversation_id)
    params = dict(member_id=0, id=item["id"], offset=0, length=6)
    assert await call("members.library_file", **params) == sample("members.library_file")["result"]
    with pytest.raises(RpcError):
        await call("members.library_file", **dict(params, id=str(folder / "report.md")))
    with app._conn:
        app._conn.execute("UPDATE agent_turns SET status='withdrawn' WHERE id IN (?,?)", (turn, hidden))
    with pytest.raises(RpcError):
        await call("members.library_file", **params)


async def test_room_membership_threads_redelivery_and_file_access(phone, monkeypatch):
    app, call = phone
    ids = [app.members.primary_id()]
    for name in ("Mira", "Kai"):
        ids.append((await app.call("members.create", {"name": name}))["member"]["id"])
    request = dict(sample("rooms.create")["params"], member_ids=ids[:2])
    joined = await call("rooms.create", **request)
    room = joined["room"]
    room_id = room["id"]
    assert room == dict(sample("rooms.create")["result"]["room"], id=room_id, member_ids=ids[:2])
    assert await call("rooms.create", **request) == joined
    updated = await call("rooms.update", room_id=room_id, member_ids=ids, name="North pier")
    assert updated["room"] == dict(room, member_ids=ids, name="North pier")
    await app.call("rooms.update", {"room_id": room_id, "hidden": True, "pinned": True})
    row = next(row for row in (await call("rooms.list"))["rooms"] if row["id"] == room_id)
    assert row["pinned"] is True and row["hidden"] is True
    thread = app.rooms._thread(room)

    async def no_replies(*args):
        pass

    monkeypatch.setattr(app.rooms._exchanges, "start", no_replies)
    upload = sample("attachments.upload")
    token = (await call(upload["method"], **upload["params"]))["token"]
    for part in upload["examples"][:2]:
        stored = await call(upload["method"], **dict(part["params"], token=token))
    send = dict(room_id=room_id, text="Try the night ferry.", attachments=[stored], request_id="boat")
    with pytest.raises(RpcError):
        await call("rooms.send", peer="other", **send)
    first = await call("rooms.send", **send)
    key = stored["stored_id"]
    assert await call("rooms.send", **send) == dict(first, duplicate=True)
    assert await call("attachments.get", id=key, offset=2, length=3) == sample("attachments.get")["result"]
    message_id = first["message_id"]
    reference = dict(room_id=room_id, message_id=message_id)
    assert await call("rooms.react", **reference, active=True, emoji="\U0001f44d") == {"ok": True}
    result = await call("rooms.messages", room_id=room_id, around_id=message_id)
    row, = result["messages"]
    assert row["reactions"] == ["\U0001f44d"] and row["attachments"][0]["id"] == key
    expected = sample("messages.search")["result"]["hits"][0]
    assert await call("messages.search", query="FERRY") == {
        "hits": [dict(expected, **reference, member_id=None, thread_id=thread, at_ms=row["created"])]}
    side = (await call("rooms.thread_open", **reference))["thread_id"]
    with pytest.raises(RpcError):
        await call("rooms.messages", room_id=room_id, thread_id=side, around_id=message_id)
    await call("rooms.send", room_id=room_id, thread_id=side, request_id="side", text="When?")
    result = await call("rooms.messages", room_id=room_id, thread_id=side)
    assert result["parent"]["id"] == message_id and result["messages"][0]["text"] == "When?"
    quote = {"message_id": message_id, "text": "night ferry", "author": "Mira"}
    await call("rooms.send", room_id=room_id, thread_id=side, request_id="quote", text="Tomorrow?", quote=quote)
    reply = (await call("rooms.messages", room_id=room_id, thread_id=side))["messages"][-1]
    assert reply["reply_reference"] == {"message_id": message_id, "passage": {"text": "night ferry", "author": "Mira"}}
    assert await call("rooms.stop", room_id=room_id, thread_id=side) == {"stopped": True}
    with app._conn:
        app._conn.execute("UPDATE attachment_owners SET scope='room:999:888' WHERE id=?", (key,))
    with pytest.raises(RpcError):
        await call("attachments.info", id=key)


async def test_room_cards_require_a_matching_room_and_hide_computer_only_content(phone):
    app, call = phone
    member_id = (await app.call("members.create", {"name": "Mira"}))["member"]["id"]
    room = (await call("rooms.create", member_ids=[0, member_id], request_id="pair"))["room"]
    thread = app.rooms._thread(room)
    turn = app.agent._history.add(session_id="plans", question="", route="exchange", prefix="", text="", status="running",
                                  member_id=member_id, scope="room", room_id=room["id"], thread_id=thread)
    store = app.background._store
    task = store.create(session_id="plans", language="en", text="Which days?")
    with app._conn:
        app._conn.execute("UPDATE worker_tasks SET turn_id=?,member_id=?,scope='room',room_id=?,thread_id=? WHERE id=?",
                          (turn, member_id, room["id"], thread, task))
    questions = app.background.owner_questions
    card = questions.open(store.get(task), "ask_owner", {"question": "Which days?", "options": ["Friday", "Tuesday"]})
    visible, = (await call("background.waiting.list"))["waiting"]
    assert visible["id"] == card["id"] and visible["room_id"] == room["id"] and visible["thread_id"] == thread
    with app._conn:
        app._conn.execute("UPDATE worker_tasks SET room_id=999 WHERE id=?", (task,))
    assert await call("background.waiting.list") == {"waiting": []}
    with pytest.raises(RpcError):
        await call("owner_questions.answer", id=card["id"], answer="Friday")
    with app._conn:
        app._conn.execute("UPDATE worker_tasks SET room_id=? WHERE id=?", (room["id"], task))
    await call("owner_questions.answer", id=card["id"], answer="Friday")
    assert await call("background.waiting.list") == {"waiting": []}
    questions.open(store.get(task), "connect_app", {"question": "private service details"})
    closed, = (await call("background.waiting.list"))["waiting"]
    assert closed["open_computer"] and "question" not in closed and "id" not in closed


async def test_a_dropped_connection_gives_back_its_unfinished_uploads(phone):
    app, call = phone
    begin = dict(action="begin", name="face.png", mime="image/png", size=72)
    lost = [(await call("attachments.upload", connection=3, **begin))["token"] for _ in range(19)]
    kept = (await call("attachments.upload", connection=4, **begin))["token"]
    with pytest.raises(RpcError):
        await call("attachments.upload", connection=4, **begin)
    app.attachment_store.uploads.pop(lost[0])
    await call("link.closed", connection=3)
    assert app.attachment_store.uploads.keys() == {kept}
    assert len(list(app.attachment_store.root.glob("*.part"))) == 2
    with pytest.raises(RpcError):
        await call("attachments.upload", connection=3, action="finish", token=kept)
    await call("attachments.upload", connection=4, **begin)


async def test_member_changes_use_only_the_paired_phones_picture_and_private_reactions(phone):
    import base64

    app, call = phone
    result = await call("members.create", **sample("members.create")["params"])
    identifier = result["member"]["id"]
    assert result["member"] == dict(sample("members.create")["result"]["member"], id=identifier)
    result = await call("members.update", **dict(sample("members.update")["params"], id=identifier))
    assert result["member"] == dict(sample("members.update")["result"]["member"], id=identifier)
    assert (await call("members.update", id=identifier, hidden=True))["member"]["hidden"]
    assert await call("members.unread", id=identifier) == {}
    assert await call("members.read", id=identifier) == {}
    data = b"\x89PNG\r\n\x1a\n" + b"0" * 64
    token = (await call("attachments.upload", action="begin", name="face.png", mime="image/png", size=len(data)))["token"]
    await call("attachments.upload", action="append", token=token, offset=0, data=base64.b64encode(data).decode())
    stored = (await call("attachments.upload", action="finish", token=token))["stored_id"]
    with pytest.raises(RpcError):
        await call("members.set_avatar", peer="other", id=identifier, stored_id=stored)
    with pytest.raises(RpcError):
        app.attachment_store.owned_path(stored, "owner")
    changed = await call("members.set_avatar", id=identifier, stored_id=stored)
    assert app.attachment_store.owned_path(stored, "owner").read_bytes() == data
    with pytest.raises(RpcError):
        await call("attachments.info", id=stored)
    assert changed["member"].keys() == sample("members.set_avatar")["result"]["member"].keys()
    assert changed["member"]["avatar"].startswith("file:")
    with pytest.raises(RpcError):
        await call("members.set_avatar", id=identifier, stored_id=stored)
    fields = dict(session_id="trip", question="Trip", status="done", text="North pier", prefix="", route="answer")
    turn = app.agent._history.add(source="app", **fields)
    params = dict(sample("agent.react")["params"], member_id=0, conversation_id=app.agent.conversations.main(), turn_id=turn)
    assert await call("agent.react", **params) == sample("agent.react")["result"]
    hidden = app.agent._history.add(source="side", **fields)
    with pytest.raises(RpcError):
        await call("agent.react", **dict(params, turn_id=hidden))


async def test_recording_uses_dictation_once_without_sending_or_retaining_sound(phone, monkeypatch):
    from concurrent.futures import Future

    app, call = phone
    sample_voice = sample("voice.transcribe")
    append, finish, cancel, absent, status, restart = sample_voice["examples"]
    method = sample_voice["method"]
    assert await call(method, **absent["params"]) == absent["result"]
    observed = []

    class Segmenter:
        speech_seconds = 1.0
        silence_seconds = 0.0

        def __init__(self, path, max_segment_s):
            pass

        def accept(self, samples):
            return [samples]

        def flush(self):
            return []

    def hear(samples, hints):
        observed.append((samples.tolist(), hints))
        return "Check the north peer"

    app._kit = Future()
    app._kit.set_result(SimpleNamespace(Segmenter=Segmenter))
    monkeypatch.setattr(app._speech, "require_models", lambda **kw: None)
    monkeypatch.setattr(app, "_dictation_engine", lambda: SimpleNamespace(transcribe=hear))
    await app.call("dictionary.add", {"word": "pier", "misheard": ["peer"]})
    token = (await call(method, **sample_voice["params"]))["token"]
    with pytest.raises(RpcError):
        await call(method, action="finish", token=token)
    with pytest.raises(RpcError):
        await call(method, peer="other", action="cancel", token=token)
    assert await call(method, **dict(append["params"], token=token)) == append["result"]
    assert await call(method, **dict(cancel["params"], token=token)) == cancel["result"]
    with pytest.raises(RpcError):
        await call(method, action="finish", token=token)
    assert await call(method, action="status", token=token) == restart["result"]
    observed.clear()
    token = (await call(method, **sample_voice["params"]))["token"]
    for _ in range(2):
        assert await call(method, **dict(append["params"], token=token)) == append["result"]
    assert await call(method, action="status", token=token) == status["result"]
    from agent.test_service import until
    await until(lambda: observed)
    result = await call(method, **dict(finish["params"], token=token))
    assert result["text"].rstrip(".") == finish["result"]["text"].rstrip(".")
    assert observed == [([0, 1 / 32768, 3 / 32768], ["pier"])]
    with pytest.raises(RpcError):
        await call(method, action="finish", size=6, token=token)
    assert not (await call("agent.history.list", member_id=0))["turns"]
    assert (await app.call("history.latest"))["item"] is None


async def test_cancelling_a_recording_during_recognition_discards_the_reply(phone, monkeypatch):
    import asyncio
    from concurrent.futures import Future
    from threading import Event

    app, call = phone
    app._kit = Future()
    app._kit.set_result(None)
    started, released = Event(), Event()
    def delayed(samples, hints):
        started.set()
        released.wait(5)
        return "Discard this"

    monkeypatch.setattr(app._speech, "require_models", lambda **kw: None)
    monkeypatch.setattr(app, "_dictation_engine", lambda: SimpleNamespace(transcribe=delayed))
    monkeypatch.setattr(app, "recording_segmenter", lambda: SimpleNamespace(
        accept=lambda frames: [frames], flush=lambda: [], speech_seconds=1.0, silence_seconds=0.0))
    voice = sample("voice.transcribe")
    method = voice["method"]
    token = (await call(method, **voice["params"]))["token"]
    await call(method, **dict(voice["examples"][0]["params"], token=token))
    assert await asyncio.to_thread(started.wait, 5)
    finishing = asyncio.create_task(call(method, action="finish", token=token, size=6))
    await asyncio.sleep(0)
    await call("link.closed")
    released.set()
    with pytest.raises(RpcError):
        await finishing
    assert await call(method, action="status", token=token) == {"offset": 0, "restart": True}
    assert not app.remote.recordings.active
    assert (await app.call("history.list"))["items"] == []


def approvals():
    from raphael_core.agent.card_facts import card_facts
    from raphael_core.agent.gate import ToolGate
    from raphael_core.agent.phone_questions import permission
    from raphael_core.agent.policy import Action, Confirmations, Tier
    from raphael_core.members.service import MembersService

    team = SimpleNamespace(TRADITIONAL=MembersService.TRADITIONAL, name_of={7: "Mira", 8: "Kai"}.get,
                           readable_values=lambda *args, **kwargs: [])
    gate = ToolGate()

    def card(letter, tool, args, **options):
        facts = card_facts(tool, args, gate=gate, team=team, **options)
        pending = Confirmations().open("example", 91, Action(tool, args), Tier.T3, "en")
        pending.id = letter * 24
        row = dict(id=pending.id, digest=pending.digest, source="ask", kind="tool", state="pending", facts=facts,
                   after_seq=0, expires_at_ms=0, tool=tool.split("/")[-1], always=True, summary="old")
        return permission(row, pending)

    def update(person, role):
        return {"name": "member_update", "arguments": {"id": person, "role": role}}

    folder = "/workspace/June reports"
    yield card("a", "mcp:local/local_exec", dict(command='list-files "June reports"', cwd=folder, description="Count the reports"))
    yield card("b", "mcp:computer/write_file", dict(path=folder + "/Times.md", content="Friday\n\nPier 2"))
    yield card("f", "mcp:Mail/send_message", dict(to="reader@example.com", subject="Tickets for Friday",
               body=itinerary(), priority="normal"), reason="Send the itinerary")
    yield card("c", "management_batch", dict(operations=[update(7, "Draft proposals"), update(8, "Check facts")]))
    create = {"name": "member_create", "arguments": {"name": "Ada", "role": "Editor"}}
    yield card("e", "management_batch", dict(operations=[create, update(8, "Reviewer")]))
    yield card("d", "mcp:local/local_exec", dict(command="rm -rf build/cache build/tmp && build --mode production",
               cwd=folder, description="Rebuild the reports"))


def test_phone_approvals_match_the_shared_facts_and_complete_action_digests():
    examples = sample("agent_question_open")
    expected = [example["result"]["permission"] for example in [examples, *examples["examples"]]
                if (example["result"] or {}).get("permission")]
    assert list(approvals()) == expected
    assert sample("agent_question_answer")["params"]["digest"] == expected[0]["digest"]
    background = sample("background.waiting.list")["result"]["waiting"][1]["permission"]
    mail = dict(expected[2], source="background", task_id=25, expires_at_ms=1900001800000)
    del mail["after_seq"]
    assert mail == background and sample("background.answer")["params"]["digest"] == mail["digest"]
    assert sample("rooms.messages")["examples"][-1]["result"]["messages"][0]["permissions"] == [mail]


async def test_phone_history_keeps_settled_facts_in_place_and_drops_cancellations(phone):
    from raphael_core.agent.permissions import PermissionCardStore

    app, call = phone
    history = app.agent._history
    conversation = app.agent.conversations.main()
    turn = history.add(session_id="session-91", source="phone", route="answer", prefix="", text="At the north pier.",
                       status="confirm", question="Where is the ferry?", conversation_id=conversation)
    cards = app.agent._confirmation_cards
    command, file, _, batch, _, warning = approvals()

    def add(card, state, context=False):
        cards.open(card_id=card["id"], turn_id=turn, member_id=0, conversation_id=conversation, source="ask",
                   kind="tool", service="Private", tool="change", summary="private", reason="internal",
                   digest=card["digest"], always=True, language="en", wait_ms=0, facts=card["facts"], context_only=context)
        if state:
            cards.move(card["id"], state)

    add(file, "allowed")
    history.add_message(turn, "reply", "I found the timetable.")
    add(warning, "denied")
    add(batch, None, context=True)
    add(command, "cancelled")
    app.agent._confirmation_cards = PermissionCardStore(app._conn)
    page = await call("agent.history.list", member_id=0, conversation_id=conversation, after_id=turn, turn_ids=[turn])
    expected = sample("agent.history.list")["examples"][-2]["result"]["turns"][0]["permissions"]
    assert page["turns"][0]["permissions"] == expected
    assert not page["turns"][0].get("cards")


async def test_search_finds_separate_and_unspaced_words_in_short_passages(phone):
    app, call = phone
    conversation = app.agent.conversations.main()
    text = ("An old timetable. " * 2500) + "The pier is closed until the next ferry. " + "\u660e\u5929\u78bc\u982d\u898b"
    turn = app.agent._history.add(session_id="trip", source="app", route="answer", status="done",
                                  prefix="", conversation_id=conversation, question="Travel", text=text)
    for query in ("pier ferry", "\u78bc\u982d"):
        hit, = (await call("messages.search", query=query))["hits"]
        assert hit["turn_id"] == turn and len(hit["text"]) < 300
        assert all(word in hit["text"] for word in query.split())
    assert await call("cache.removed", turn_ids=[turn, turn + 1], member_ids=[0, 999],
                      conversation_ids=[conversation, conversation+1]) == {
        "turn_ids": [turn+1], "member_ids": [999], "conversation_ids": [conversation+1]}
    with app._conn:
        app._conn.execute("UPDATE agent_turns SET status='withdrawn' WHERE id=?", (turn,))
    assert await call("cache.removed", turn_ids=[turn]) == {"turn_ids": [turn]}


async def test_room_search_projects_only_candidates_and_checks_old_pages(phone, monkeypatch):
    app, call = phone
    member = (await app.call("members.create", {"name": "Mira"}))["member"]["id"]
    room = (await call("rooms.create", member_ids=[0, member], request_id="team"))["room"]
    thread = app.rooms._thread(room)
    with app._conn:
        app._conn.executemany("INSERT INTO room_messages(room_id,thread_id,text,created) VALUES(?,?,?,1)",
                              [(room["id"], thread, "unrelated")]*100)
        message = app._conn.execute("INSERT INTO room_messages(room_id,thread_id,text,created) VALUES(?,?,?,1)",
                                    (room["id"], thread, "The ferry stops at the pier.")).lastrowid
    original = app.rooms._message
    calls = []
    def visible(row):
        calls.append(row["id"])
        return original(row)
    monkeypatch.setattr(app.rooms, "_message", visible)
    hit, = (await call("messages.search", query="ferry pier"))["hits"]
    assert hit["message_id"] == message and calls == [message]
    assert (await call("rooms.list"))["rooms"][0]["root_thread_id"] == thread
    assert await call("cache.removed", thread_ids=[thread, 999]) == {"thread_ids": [999]}
    page = await call("rooms.messages", room_id=room["id"])
    assert not page["oldest"] and len(page["messages"]) == 100
    previous = await call("rooms.messages", room_id=room["id"], before=page["messages"][0]["id"])
    assert previous["oldest"] and len(previous["messages"]) == 1
    assert await call("cache.removed", room_ids=[room["id"]], message_ids=[message]) == {"room_ids": [], "message_ids": []}
    with app._conn:
        app._conn.execute("DELETE FROM room_messages WHERE id=?", (message,))
    assert await call("cache.removed", room_ids=[999], message_ids=[message]) == {"room_ids": [999], "message_ids": [message]}


async def test_phone_pages_reach_the_previous_visible_turn_across_gaps(phone):
    app, call = phone
    conversation = app.agent.conversations.main()
    fields = dict(question="Hello", text="Hi", status="done", prefix="", route="answer", conversation_id=conversation)
    history = app.agent._history
    first = history.add(session_id="one", source="app", **fields)
    history.add(session_id="two", source="panel", **fields)
    history.add(session_id="three", source="app", **fields)
    params = dict(member_id=0, conversation_id=conversation, limit=1)
    latest = await call("agent.history.list", **params)
    assert not latest["oldest"]
    before = await call("agent.history.list", **params, before_id=latest["next_before_id"])
    assert before["oldest"] and [row["id"] for row in before["turns"]] == [first]


def test_each_core_setting_has_a_place_and_only_seven_are_shared():
    from raphael_core.brain.settings import DEFAULTS
    from raphael_core.remote import SETTINGS, SHARED

    assert SETTINGS["core"].keys() == DEFAULTS.keys()
    assert set(SETTINGS["core"].values()) == {"computer", "device", "shared"}
    assert SHARED == {"owner_name", "owner_about", "owner_photo", "languages", "routine_timezone",
                      "memory_background", "next_message_prediction"}


async def test_phone_and_window_change_the_same_settings_and_reconnect(phone, monkeypatch):
    from raphael_core.remote import SETTINGS

    app, call = phone
    changes = []
    app.set_notifier(lambda method, params: changes.append(params) if method == "settings.changed" else None)
    snapshot = sample("settings.get")["result"]
    for key, value in snapshot["settings"].items():
        await app.call("settings.set", {"key": key, "value": value})
    monkeypatch.setattr("platform.node", lambda: "Studio.local")
    assert await call("settings.get") == snapshot
    write = sample("settings.set")
    for example in [write, *write["examples"]]:
        reply = await call("settings.set", **example["params"])
        assert reply["settings"][example["params"]["key"]] == example["result"]["settings"][example["params"]["key"]]
    assert all(item == {} for item in changes)
    changes.clear()
    await call("settings.set", key="owner_name", value=" Phone ")
    assert (await app.call("settings.get"))["settings"]["owner_name"] == "Phone"
    await app.call("settings.set", {"key": "owner_name", "value": "Window"})
    assert (await call("settings.get"))["settings"]["owner_name"] == "Window"
    await call("link.closed")
    await app.members._management_rpc("settings.set", {"key": "owner_name", "value": "Away"})
    assert (await call("settings.get", peer="again"))["settings"]["owner_name"] == "Away"
    assert changes == [{}, {}, {}]
    for key in [*SETTINGS["window"], *[k for k, place in SETTINGS["core"].items() if place != "shared"], "new_key"]:
        with pytest.raises(RpcError):
            await call("settings.set", key=key, value=False)
    for key, value in (("owner_name", "m"*101), ("languages", []), ("routine_timezone", "../here")):
        with pytest.raises(RpcError):
            await call("settings.set", key=key, value=value)
    with pytest.raises(RpcError):
        await call("settings.get", key="history_retention_days")
    assert changes == [{}, {}, {}]


async def test_phone_model_choices_follow_the_composer_and_reject_unlisted_references(phone, monkeypatch):
    app, call = phone
    member = (await app.call("members.create", {"name": "Mira"}))["member"]["id"]
    original = app.call
    provider = dict(id="studio", kind="openai", name="Studio", enabled=True, has_key=True,
                    key="never forwarded", base_url="https://example.org")
    enabled = dict(id="atlas", name="Atlas", provider_id="studio", reasoning_efforts=["medium", "low", "high"],
                   default_effort="medium", roles={"answer": {"usable": True}})
    disabled = dict(id="brush", name="Brush", provider_id="studio", roles={"answer": {"usable": False}})
    cli = dict(id="codex", available=False, installed=False, login_command="never forwarded", models=[])
    async def services(method, params):
        if method == "providers.list":
            return {"providers": [provider]}
        if method == "models.catalog":
            return {"llm": [disabled, enabled]}
        if method == "brains.cli":
            return {"clis": [cli]}
        if method == "chatgpt.status":
            return {"signed_in": False, "email": "never forwarded"}
        return await original(method, params)

    monkeypatch.setattr(app, "call", services)
    expected = sample("members.set_model")
    picked = await call("members.set_model", member_id=member, model=expected["params"]["model"])
    assert picked == dict(expected["result"], member_id=member)
    assert app.members.speaker(member).model == picked["current"]
    assert await call("members.models", member_id=member) == dict(sample("members.models")["result"], member_id=member)
    for ref in ("@studio:brush", "@studio:atlas?effort=max", "@unknown:new", "cli:codex:atlas"):
        with pytest.raises(RpcError):
            await call("members.set_model", member_id=member, model=ref)
    provider["has_key"] = False
    with pytest.raises(RpcError):
        await call("members.set_model", member_id=member, model="@studio:atlas")
    assert not (await call("members.models", member_id=member))["sources"][0]["available"]
    app.agent._settings.set("agent_model", "cli:codex:atlas")
    assert await call("members.models", member_id=0) == sample("members.models")["examples"][0]["result"]
    cli.update(available=True, installed=True, models=[dict(id="atlas", name="Atlas", reasoning_efforts=["high"],
                                                           effort_models={"high": "cli:codex:alternate"})])
    selected = await call("members.set_model", member_id=0, model="cli:codex:alternate")
    assert selected["model"] == "cli:codex:atlas" and selected["effort"] == "high"
    assert app.agent._settings.get("agent_model") == "cli:codex:alternate"


async def test_phone_tasks_use_the_board_and_the_tasks_own_conversation(phone):
    from raphael_core.phone_tasks import proposal_view, task_view, waiting_view

    app, call = phone
    example = sample("proactive.overview")["result"]
    for row in example["proposals"]:
        assert proposal_view(dict(row, internal=True)) == row
    for row in example["active"] + example["ended"]:
        assert task_view(dict(row, status="translated")) == row
    question = sample("proactive.task")["examples"][0]["result"]["task"]["waiting"]
    card = sample("background.waiting.list")["result"]["waiting"][1]
    tied = dict(question, question=card)
    assert waiting_view(tied, [card]) == question
    assert waiting_view(tied, [])["open_computer"]
    for item in sample("agent.history.list")["examples"][-1]["result"]["turns"][0]["messages"]:
        key = next(key for key in item if key.endswith("_card"))
        data = dict(item[key], type=key, internal=True)
        assert message_view(dict(item, text=json.dumps(data))) == item

    def idea(title):
        steps = [{"goal": "Check the crossing", "new_member": {"name": "Kai", "role": "Planner"}}]
        return app.proactive.propose(kind="task", title=title, steps=steps)[0].id

    assert await call("proactive.proposal_skip", id=idea("One")) == {"skipped": True}
    assert await call("proactive.proposal_dismiss", id=idea("Two")) == {"dismissed": True}
    identifier = idea("Three")
    assert (await call("proactive.proposal_like", id=identifier, liked=True))["proposal"]["liked"]
    assert (await call("proactive.overview"))["proposals"][0]["id"] == identifier
    task = (await call("proactive.proposal_start", id=identifier))["task"]
    assert task["waiting"]["fields"]["name"] == "Kai"
    assert task == (await call("proactive.task", task_id=task["id"]))["task"]
    assert (await call("proactive.overview"))["counts"]["waiting"] == 1
    page = await call("agent.history.list", member_id=0, conversation_id=task["conversation_id"])
    assert task["run_turn_id"] in [turn["id"] for turn in page["turns"]]
    page = await call("agent.history.list", member_id=0, conversation_id=app.agent.conversations.main())
    assert any(item.get("task_card", {}).get("task_id") == task["id"] for turn in page["turns"] for item in turn["messages"])
    step = dict(task_id=task["id"], step_id=task["waiting"]["step_id"])
    with pytest.raises(RpcError):
        await call("proactive.step_assign", **step, member_id=0)
    assert (await call("proactive.step_answer", **step, approved=False))["status"] == "denied"
    with pytest.raises(RpcError):
        await call("proactive.step_answer", **step, approved=True)
    with pytest.raises(RpcError):
        await call("proactive.task_delete", task_id=task["id"])


async def test_first_phone_message_returns_the_new_conversation_and_reuses_it(phone):
    app, call = phone
    member = (await call("members.create", name="Timetable"))["member"]["id"]
    row = next(row for row in (await call("members.list"))["members"] if row["id"] == member)
    assert row["main_conversation_id"] is None
    first = dict(sample("agent_ask_text")["examples"][1]["params"], member_id=member)
    sent = await call("agent_ask_text", **first)
    conversation = sent["conversation_id"]
    assert conversation and conversation == app.agent.turn(sent["turn_id"]).conversation_id
    assert await call("agent_ask_text", **first) == dict(sent, redelivered=True)
    again = await call("agent_ask_text", member_id=member, request_id="second", text="When?", conversation_id=conversation)
    assert again["conversation_id"] == conversation


async def test_phone_instructions_and_unread_boundaries_use_the_existing_member_and_room(phone):
    app, call = phone
    member = (await call("members.create", name="Tide"))["member"]["id"]
    await call("members.update", id=member, instructions="Study the forecast.")
    assert (await call("members.skills.list", member_id=member))["instructions"] == "Study the forecast."
    room = (await call("rooms.create", request_id="tides", member_ids=[0, member]))["room"]
    room_id, thread = room["id"], app.rooms._thread(room)

    async def current():
        return next(row for row in (await call("rooms.list"))["rooms"] if row["id"] == room_id)

    ids = []
    for i in range(2):
        turn = app.agent._history.add(session_id=f"forecast{i}", question="", route="exchange", prefix="", text="High tide.",
                                      status="done", member_id=member, scope="room", room_id=room_id, thread_id=thread)
        with app._conn:
            ids.append(app._conn.execute(
                "INSERT INTO room_messages(room_id,thread_id,member_id,turn_id,text,created) VALUES(?,?,?,?,?,1)",
                (room_id, thread, member, turn, "High tide.")).lastrowid)
    assert (await current())["first_unread_id"] == ids[0]
    await call("rooms.update", room_id=room_id, unread=True)
    assert (await current())["first_unread_id"] == ids[0]
    await app.call("rooms.update", {"room_id": room_id, "read": True})
    assert (await current())["first_unread_id"] is None
    await call("rooms.update", room_id=room_id, unread=True)
    assert (await current())["first_unread_id"] == ids[-1]
    page = await call("rooms.messages", room_id=room_id)
    assert (await current())["read_message_id"] == page["messages"][-1]["arrival_id"] - 1


async def test_phone_side_chats_keep_private_scope_and_count_each_reply_once(phone, monkeypatch):
    app, call = phone

    async def answer(ask):
        return app.agent._finish(ask, "answer", "", "At 20:30.", Ledger(app.agent._spend))

    async def answered(row):
        await until(lambda: app._conn.execute(
            "SELECT t.status FROM agent_turns t JOIN agent_side_chat s ON s.turn_id=t.id WHERE s.id=?", (row,)).fetchone()[0] == "done")

    monkeypatch.setattr(app.agent, "_run_ask", answer)
    scope = dict(member_id=0, conversation_id=app.agent.conversations.main())
    first = dict(sample("agent.history.side.ask")["params"], **scope)
    sent = await call("agent.history.side.ask", **first)
    assert await call("agent.history.side.ask", **first) == sent
    await answered(sent["id"])
    assert await call("agent.history.side.ask", **first) == sent
    row, = (await call("agent.history.side.list", **scope))["chats"]
    assert row == dict(sample("agent.history.side.list")["result"]["chats"][0], chat_id=sent["chat_id"], at_ms=sent["at_ms"])
    target = dict(scope, chat_id=sent["chat_id"])
    reply = await call("agent.history.side.read", **target)
    expected = sample("agent.history.side.read")["result"]
    expected["messages"][0].update(id=sent["id"], at_ms=sent["at_ms"])
    assert reply == expected
    second = await call("agent.history.side.ask", **target, question="And tomorrow?", request_id="side-2")
    await answered(second["id"])
    assert (await call("agent.history.side.read", **target))["reply_count"] == 2
    assert (await app.call("agent.history.side.read", target))["messages"][1]["question"] == "And tomorrow?"
    with pytest.raises(RpcError):
        await call("agent.history.side.read", **dict(target, conversation_id=app.agent.conversations.create_task("Other")))
    with pytest.raises(RpcError):
        await call("agent.history.side.delete", **target)


async def test_library_pages_and_search_share_only_visible_deliveries_and_routines(phone, tmp_path, monkeypatch):
    app, call = phone
    folder = tmp_path / "reports"
    folder.mkdir()
    monkeypatch.setattr(app.members, "panel_workspaces", lambda _: [("team", folder)], raising=False)
    for index in range(102):
        name = f"ferry-{index}.md"
        (folder / name).write_bytes(b"Ferry\n")
        app.agent._history.add(session_id=f"file-{index}", source="panel" if index == 101 else "app", question="File",
                               route="answer", prefix="", text=f"[{name}]({name})", status="done")
    first = await call("members.library", member_id=0, limit=100)
    assert first["has_more"] and first["next_offset"] == len(first["files"]) == 100
    second = await call("members.library", member_id=0, offset=first["next_offset"], limit=100)
    last, = second["files"]
    assert not second["has_more"] and last not in first["files"]
    assert await call("members.library_file", member_id=0, id=last["id"], length=6, offset=0) == sample("members.library_file")["result"]
    created = await call("routines.create", **dict(sample("routines.create")["params"], member_id=0))
    found = await call("messages.search", query="ferry")
    hits = found["hits"]
    while "next_offset" in found:
        found = await call("messages.search", query="ferry", offset=found["next_offset"])
        hits.extend(found["hits"])
    files = [row["file"] for row in hits if row["kind"] == "file"]
    assert files == first["files"] + [last]
    assert "ferry-101.md" not in str(hits)
    routine, = [row for row in hits if row["kind"] == "routine"]
    assert routine == dict(sample("messages.search")["examples"][-1]["result"]["hits"][1],
                           member_id=0, routine=created["routine"], at_ms=app.members.store.routine(created["routine"]["id"]).created_at_ms)


def test_phone_composer_resolves_defaults_and_orders_favorites_current_and_unavailable_models():
    from raphael_core.phone_models import choices, selection

    provider = dict(id="studio", kind="openai", name="Studio", enabled=True, has_key=True)
    rows = [dict(id=name, name=name, roles={"answer": {"usable": name != "paint"}}, provider_id="studio",
                 created_at_ms=index, aliases=[name + "-old"]) for index, name in enumerate(("first", "paint", "next", "last"))]
    cli = dict(id="codex", available=True, installed=True, models=[
        dict(id="one", name="One", created_at_ms=1), dict(id="two", name="Two", created_at_ms=2, is_default=True)])
    sources, aliases = choices("studio:paint-old", ["studio:first-old"], {"llm": rows}, [provider], [cli], {})
    assert [item["name"] for item in sources[1]["models"]] == ["first", "paint", "last", "next"]
    assert selection(7, "studio:paint-old", sources, aliases)["model"] == "@studio:paint"
    assert [item["id"] for item in sources[0]["models"]] == ["cli:codex:one", "cli:codex:two"]
    assert selection(7, "cli:codex", sources, aliases)["model"] == "cli:codex:two"


async def test_newest_phone_page_never_ends_at_only_computer_turns(phone):
    app, call = phone
    conversation = app.agent.conversations.main()
    fields = dict(question="Trip", text="Plan", status="done", prefix="", route="answer", conversation_id=conversation)
    history = app.agent._history
    visible = history.add(session_id="visible", source="app", **fields)
    for index in range(4):
        history.add(session_id=f"panel-{index}", source="panel", **fields)
    page = await call("agent.history.list", member_id=0, conversation_id=conversation, limit=2)
    assert [row["id"] for row in page["turns"]] == [visible]
    assert page["oldest"]


async def test_a_question_closed_by_a_typed_reply_is_not_drawn_twice(phone):
    app, call = phone
    conversation = app.agent.conversations.main()
    history = app.agent._history
    turn = history.add(session_id="trip", source="app", question="Trip", route="answer", prefix="", text="When?",
                       status="done", conversation_id=conversation)
    history.add_message(turn, "reply", "When?")
    store = app.background._store
    task = store.create(session_id="trip", language="en", text="Plan a trip")
    with app._conn:
        app._conn.execute("UPDATE worker_tasks SET turn_id=?,member_id=0 WHERE id=?", (turn, task))
    questions = app.background.owner_questions
    card = questions.open(store.get(task), "ask_owner", {"question": "When?", "options": ["Friday", "Tuesday"]})
    before = await call("agent.history.list", member_id=0, conversation_id=conversation)
    projected, = before["turns"][0]["owner_questions"]
    assert projected["created_at_ms"] == questions.for_turn(turn)[0]["created_at_ms"]
    assert questions.close_for_message(said="Friday", member_id=0, conversation_id=conversation, source="app")
    assert questions.get(card["id"])["result"]["by"] == "message"
    page = await call("agent.history.list", member_id=0, conversation_id=conversation)
    row, = page["turns"]
    assert not row.get("owner_questions")
    assert row["messages"][0]["text"] == "When?"
