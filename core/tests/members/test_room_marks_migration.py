import json
import sqlite3
from contextlib import closing

import pytest

from raphael_core.agent.cli.context import record_hashes, resumed_user
from raphael_core.agent.history import AgentHistory
from raphael_core.background.cli import RoomCliSessions, room_conversation
from raphael_core.brain import db
from raphael_core.members.rooms import RoomsService

from .conftest import Rig
from .test_exchanges import send, team


def message(conn, room, text):
    return conn.execute("INSERT INTO room_messages(room_id,text,created) VALUES (?,?,1)", (room, text)).lastrowid


def begin_reply(conn, room, thread, member, origin, mark, received):
    question = "Room messages\n" + json.dumps(received)
    turn = AgentHistory(conn).add(session_id=f"speech-{member}", question=question, route="room", prefix="", text="",
                                  status="running", member_id=member, source="room", scope="room", room_id=room, thread_id=thread)
    reply = conn.execute("INSERT INTO room_messages(room_id,member_id,turn_id,origin_message_id,text,created,seen_through) "
                         "VALUES (?,?,?,?,'',1,?)", (room, member, turn, origin, mark)).lastrowid
    conn.execute("INSERT INTO room_exchange_turns(origin_message_id,turn_id,member_id,round,seen_through) VALUES (?,?,?,1,?)",
                 (origin, turn, member, mark))
    return reply, turn


async def save_rooms(conn, tmp_path, marked_pending):
    rig = Rig(conn, tmp_path)
    rooms = RoomsService(conn, members=rig.service, background=rig.background)
    rooms.register(rig.rpc)
    try:
        plans, (alice, bob) = await team(rig)
        room = plans["id"]
        other = (await rig.call("rooms.create", {"name": "Travel", "member_ids": plans["member_ids"]}))["room"]
        thread, travel = rooms._thread(plans), rooms._thread(other)
        agenda = message(conn, room, "Check the schedule")
        conn.execute("INSERT INTO room_exchanges(origin_message_id,room_id,state,language) VALUES (?,?,'done','en')", (agenda, room))
        pending, first = begin_reply(conn, room, thread, alice, agenda, agenda, [{"id": agenda}])
        ready, second = begin_reply(conn, room, thread, bob, agenda, agenda, [{"id": agenda}])
        mark = ready
        if marked_pending:
            ready, pending = pending, ready
            first, second = second, first
        AgentHistory(conn).resolve(second, prefix="", text="The hall is free.", status="done")
        sent = rooms._exchanges.transcript(plans, thread)
        _, lead = begin_reply(conn, room, thread, rig.lead, agenda, mark, sent)
        key = room_conversation(room, thread)
        sessions = RoomCliSessions(conn)
        sessions.put(rig.lead, "cli:claude", "plans", key)
        records = [(m["id"], json.dumps(m, ensure_ascii=False)) for m in sent]
        sessions.put_context(rig.lead, "cli:claude", "plans", {"turn": mark, "tokens": 123, **record_hashes(records, "")}, key)
        rooms.summaries._save(room, thread, "The venue is available.", ready)
        AgentHistory(conn).resolve(first, prefix="", text="Thursday works.", status="done")
        AgentHistory(conn).resolve(lead, prefix="", text="Agreed.", status="done")
        conn.execute("UPDATE room_exchange_turns SET state='done'")
        message(conn, other["id"], "Tickets booked")
        deleted = message(conn, other["id"], "Removed")
        conn.executemany("INSERT INTO room_member_cursor VALUES (?,?,?,?)", [
            (room, thread, alice, agenda), (room, thread, bob, agenda), (room, thread, rig.lead, mark),
            (other["id"], travel, rig.lead, deleted), (other["id"], travel, bob, 0)])
        conn.execute("DELETE FROM room_messages WHERE id=?", (deleted,))
        message(conn, other["id"], "Train at noon")
        message(conn, room, "Book the hall")
        conn.commit()
        return plans, other, thread, rig.lead, mark, ready, pending
    finally:
        await rooms.aclose()
        await rig.close()


@pytest.mark.parametrize("interrupted", [False, True])
@pytest.mark.parametrize("marked_pending", [False, True])
async def test_upgrade_keeps_each_members_unread_messages_in_arrival_order(tmp_path, monkeypatch, interrupted, marked_pending):
    path = tmp_path / "rooms.db"
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 132)
        with closing(db.connect(path)) as conn:
            plans, other, thread, lead, mark, ready, pending = await save_rooms(conn, tmp_path, marked_pending)
    if interrupted:
        with closing(sqlite3.connect(path)) as conn:
            def interrupt(action, name, value, *args):
                if action == sqlite3.SQLITE_PRAGMA and name == "user_version" and value == "134":
                    return sqlite3.SQLITE_DENY
                return sqlite3.SQLITE_OK

            conn.set_authorizer(interrupt)
            with pytest.raises(db.DatabaseRecoveryError, match="migration 134"):
                db.migrate(conn)
            assert conn.execute("PRAGMA user_version").fetchone()[0] == 133
            assert json.loads(conn.execute("SELECT state FROM room_cli_sessions").fetchone()[0])["turn"] == mark

    with closing(db.connect(path)) as conn:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == db.LATEST_VERSION
    with closing(db.connect(path)) as conn:
        rig = Rig(conn, tmp_path)
        rooms = RoomsService(conn, members=rig.service, background=rig.background)
        rooms.register(rig.rpc)
        try:
            key = room_conversation(plans["id"], thread)
            state = RoomCliSessions(conn).get_context(lead, "cli:claude", "plans", key)
            assert state["tokens"] == 123
            entries = rooms._exchanges.entries(plans, thread)
            turns = rooms._room_turns(entries, 100_000)
            prompt = resumed_user("Continue", {}, turns, state)
            assert "Check the schedule" not in prompt and "The hall is free." not in prompt
            assert prompt.index("Thursday works.") < prompt.index("Agreed.") < prompt.index("Book the hall")
            arrivals = {m["id"]: position for position, m in entries}
            assert arrivals[ready] < arrivals[pending] and state["turn"] == arrivals[ready]
            assert tuple(conn.execute("SELECT m.seen_through,x.seen_through FROM room_messages m JOIN room_exchange_turns x "
                                      "ON x.turn_id=m.turn_id WHERE m.member_id=?", (lead,)).fetchone()) == (state["turn"], state["turn"])
            assert str(state["turn"]) in state["records"]
            summary, position = rooms.summaries.get(plans["id"], thread)
            assert summary == "The venue is available."
            following = rooms._exchanges.summary_records(plans["id"], thread, position)
            assert [m["text"] for m in following] == ["Thursday works.", "Agreed.", "Book the hall"]

            async def ask(room, name, request):
                await send(rig, room, f"@{name} continue", request)
                return [m["text"] for m in json.loads(rig.background.submitted[-1]["text"].splitlines()[-1])[:-1]]

            assert await ask(plans, "Lead", "plans") == ["Thursday works.", "Agreed.", "Book the hall"]
            assert await ask(plans, "Bob", "hall") == ["The hall is free.", "Thursday works.", "Agreed.", "Book the hall", "@Lead continue"]
            assert await ask(other, "Lead", "travel") == ["Train at noon"]
            assert await ask(other, "Bob", "train") == ["Tickets booked", "Train at noon", "@Lead continue"]
            assert await ask(other, "Alice", "tickets") == ["Tickets booked", "Train at noon", "@Lead continue", "@Bob continue"]
        finally:
            await rooms.aclose()
            await rig.close()


async def test_legacy_program_and_summary_keep_both_answers_read_before_upgrade(tmp_path, monkeypatch):
    path = tmp_path / "legacy.db"
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 132)
        with closing(db.connect(path)) as conn:
            plans, _, thread, lead, mark, ready, pending = await save_rooms(conn, tmp_path, False)
            conn.execute("UPDATE room_cli_sessions SET state=?", (json.dumps({"turn": mark}),))
            sent = json.dumps([{"id": ready}, {"id": pending}])
            conn.execute("UPDATE agent_turns SET question=? WHERE member_id=? AND room_id=?", (sent, lead, plans["id"]))
            conn.execute("UPDATE room_thread_summaries SET updated_at_ms=(SELECT MAX(created_at_ms) FROM agent_turns)")
            conn.commit()
    with closing(db.connect(path)) as conn:
        last = conn.execute("SELECT arrival_id FROM room_messages WHERE id=?", (pending,)).fetchone()[0]
        assert json.loads(conn.execute("SELECT state FROM room_cli_sessions").fetchone()[0])["turn"] == last
        assert conn.execute("SELECT through_message_id FROM room_thread_summaries").fetchone()[0] == last
        room = plans["id"]
        alarm = AgentHistory(conn).add(session_id="alarm", question="Check", route="room", prefix="", text="",
                                        status="running", member_id=lead, source="alarm", scope="room", room_id=room, thread_id=thread)
        conn.execute("INSERT INTO room_messages(room_id,member_id,turn_id,kind,text,created) VALUES (?,?,?,'report','',1)",
                     (room, lead, alarm))
        later = message(conn, room, "While waiting")
        AgentHistory(conn).resolve(alarm, prefix="", text="Ready", status="done")
        assert conn.execute("SELECT arrival_id FROM room_messages WHERE turn_id=?", (alarm,)).fetchone()[0] > (
            conn.execute("SELECT arrival_id FROM room_messages WHERE id=?", (later,)).fetchone()[0])
