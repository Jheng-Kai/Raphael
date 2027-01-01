import json

import pytest

from harness_kit import cli_send
from raphael_core.agent.cli.drivers import Event
from raphael_core.agent.cli.loop import Sessions
from raphael_core.agent.history import AgentHistory
from raphael_core.background.cli import RoomCliSessions, room_conversation
from .conftest import until
from .test_room_cli import Brains
from .test_room_meeting import meeting  # noqa: F401


async def ask(rooms, room, text, key):
    await rooms._send({"room_id": room["id"], "text": text, "request_id": key, "ui_language": "en"})
    await until(lambda: rooms._exchanges.latest(room["id"])["state"] == "done")


def play(monkeypatch, calls, window=None, used=0, session="native-1"):
    async def run(driver, **kwargs):
        calls.append(kwargs)
        yield Event("session", kwargs.get("session") or session)
        if window:
            yield Event("usage", data={"input_tokens": used, "context_window": window})
        if not kwargs.get("compact"):
            await cli_send(kwargs, f"Answer {len(calls)}.")
        yield Event("final", "Private.")
    monkeypatch.setattr("raphael_core.agent.cli.loop.Driver.run", run)


async def test_a_cli_member_resumes_its_session_and_is_sent_only_what_is_new(meeting, monkeypatch, tmp_path):
    rig, members, rooms, room, alice = meeting
    members.store.update_member(alice.id, model="cli:claude")
    rig.service.use_cli(Brains(tmp_path))
    calls = []
    play(monkeypatch, calls)
    await ask(rooms, room, "@Alice FIRST-QUESTION about the plan", "one")
    await ask(rooms, room, "@Alice SECOND-QUESTION about the budget", "two")
    first, second = calls
    assert first["session"] is None and "FIRST-QUESTION" in first["user"]
    assert second["session"] == "native-1"
    assert "SECOND-QUESTION" in second["user"] and "FIRST-QUESTION" not in second["user"]
    assert "Answer 1." in second["user"]
    assert "Room team" not in second["user"] and "TeamContextSnapshot" in first["user"]
    [row] = rig.conn.execute("SELECT room_id, member_id, brain, session_id FROM room_cli_sessions").fetchall()
    assert tuple(row) == (room["id"], alice.id, "cli:claude", "native-1")


async def test_the_session_is_the_members_own_in_that_thread_and_in_no_other(meeting, monkeypatch, tmp_path):
    rig, members, rooms, room, alice = meeting
    members.store.update_member(alice.id, model="cli:claude")
    rig.service.use_cli(Brains(tmp_path))
    calls = []
    play(monkeypatch, calls)
    await ask(rooms, room, "@Alice in the main room", "main")
    message = rig.conn.execute("SELECT id FROM room_messages WHERE member_id IS NULL").fetchone()[0]
    thread = (await rooms._thread_open({"room_id": room["id"], "message_id": message}))["thread_id"]
    await rooms._send({"room_id": room["id"], "thread_id": thread, "text": "@Alice in the side thread", "request_id": "side", "ui_language": "en"})
    await until(lambda: rooms._exchanges.latest(room["id"], thread)["state"] == "done")
    assert calls[1]["session"] is None
    rows = rig.conn.execute("SELECT thread_id FROM room_cli_sessions ORDER BY thread_id").fetchall()
    assert len(rows) == 2 and rows[0][0] != rows[1][0]


async def test_another_model_never_resumes_a_session_it_did_not_make(meeting, monkeypatch, tmp_path):
    rig, members, rooms, room, alice = meeting
    members.store.update_member(alice.id, model="cli:claude:one")
    rig.service.use_cli(Brains(tmp_path))
    calls = []
    play(monkeypatch, calls)
    await ask(rooms, room, "@Alice first", "one")
    members.store.update_member(alice.id, model="cli:claude:two")
    await ask(rooms, room, "@Alice second", "two")
    assert calls[1]["session"] is None


async def test_a_session_the_cli_could_not_summarize_is_renewed_with_the_summary_and_the_newest_messages(meeting, monkeypatch, tmp_path):
    rig, members, rooms, room, alice = meeting
    members.store.update_member(alice.id, model="cli:claude")
    rig.service.use_cli(Brains(tmp_path))
    calls = []
    play(monkeypatch, calls, window=100_000, used=96_000)
    await ask(rooms, room, "@Alice FIRST-QUESTION", "one")
    thread = rig.conn.execute("SELECT thread_id FROM room_messages WHERE member_id IS NULL").fetchone()[0]
    rooms.summaries._save(room["id"], thread, "Decisions:\n- the plan has three parts", 1)
    await ask(rooms, room, "@Alice SECOND-QUESTION", "two")
    asked, second = calls[1:]
    assert (asked["user"], asked["session"], asked["compact"]) == ("/compact", "native-1", True)
    assert second["session"] is None
    assert "Decisions:\n- the plan has three parts" in second["user"]
    assert "SECOND-QUESTION" in second["user"] and "TeamContextSnapshot" in second["user"]
    assert second["user"].index("Decisions:") < second["user"].index("SECOND-QUESTION")


async def test_sessions_go_with_their_room_their_member_and_the_clear_all_paths(meeting, monkeypatch, tmp_path):
    rig, members, rooms, room, alice = meeting
    members.store.update_member(alice.id, model="cli:claude")
    rig.service.use_cli(Brains(tmp_path))
    play(monkeypatch, [])
    await ask(rooms, room, "@Alice hello", "one")
    count = lambda: rig.conn.execute("SELECT COUNT(*) FROM room_cli_sessions").fetchone()[0]
    assert count() == 1
    sessions = Sessions(rig.conn)
    sessions.clear_member(alice.id + 1)
    assert count() == 1
    sessions.clear_member(alice.id)
    assert count() == 0
    await ask(rooms, room, "@Alice again", "two")
    assert count() == 1
    sessions.clear()
    assert count() == 0
    await ask(rooms, room, "@Alice and again", "three")
    rooms.summaries._save(room["id"], 1, "kept", 1)
    await rooms._delete({"room_id": room["id"]})
    assert count() == 0 and not rig.conn.execute("SELECT 1 FROM room_thread_summaries").fetchone()


async def test_a_member_who_leaves_the_room_takes_its_sessions_with_it(meeting, monkeypatch, tmp_path):
    rig, members, rooms, room, alice = meeting
    members.store.update_member(alice.id, model="cli:claude")
    rig.service.use_cli(Brains(tmp_path))
    play(monkeypatch, [])
    await ask(rooms, room, "@Alice hello", "one")
    bob = members.store.create_member(name="Bob", role="CTO")
    members.store.set_primary(bob.id)
    await rooms._update({"room_id": room["id"], "member_ids": [0, bob.id]})
    assert rig.conn.execute("SELECT COUNT(*) FROM room_cli_sessions").fetchone()[0] == 0


async def test_a_session_of_a_deleted_room_is_not_revived_by_a_late_notification(meeting):
    rig, members, rooms, room, alice = meeting
    store = RoomCliSessions(rig.conn)
    thread = rig.conn.execute("SELECT id FROM room_threads WHERE room_id=?", (room["id"],)).fetchone()[0]
    key = room_conversation(room["id"], thread)
    store.put(alice.id, "cli:claude", "native-1", key)
    store.put_context(alice.id, "cli:claude", "native-1", {"turn": 4}, key)
    assert store.get(alice.id, "cli:claude", key) == "native-1" and store.get_context(alice.id, "cli:claude", "native-1", key) == {"turn": 4}
    assert store.get_context(alice.id, "cli:claude", "other", key) is None
    store.put(alice.id, "cli:claude", "native-2", key)
    assert store.get_context(alice.id, "cli:claude", "native-2", key) is None
    await rooms._delete({"room_id": room["id"]})
    store.put(alice.id, "cli:claude", "late", key)
    assert store.get(alice.id, "cli:claude", key) is None
    store.put(alice.id, "cli:claude", "task-session", "room-task-9")
    assert store.get(alice.id, "cli:claude", "room-task-9") == "task-session"
    assert rig.conn.execute("SELECT COUNT(*) FROM room_cli_sessions").fetchone()[0] == 0


async def test_a_room_session_saved_for_one_effort_is_found_for_another_and_then_kept_for_all(meeting):
    rig, members, rooms, room, alice = meeting
    store = RoomCliSessions(rig.conn)
    thread = rig.conn.execute("SELECT id FROM room_threads WHERE room_id=?", (room["id"],)).fetchone()[0]
    key = room_conversation(room["id"], thread)
    for effort, at in (("low", 2), ("medium", 1)):
        rig.conn.execute("INSERT INTO room_cli_sessions(room_id,thread_id,member_id,brain,session_id,state,updated_at_ms) VALUES (?,?,?,?,?,?,?)",
                         (room["id"], thread, alice.id, f"cli:claude:model?effort={effort}", effort, json.dumps({"turn": at}), at))
    high = "cli:claude:model?effort=high"
    assert store.get(alice.id, high, key) == "low" and store.get_context(alice.id, high, "low", key) == {"turn": 2}
    store.put(alice.id, high, "low", key)
    assert store.get_context(alice.id, high, "low", key) == {"turn": 2}
    rows = rig.conn.execute("SELECT brain, session_id FROM room_cli_sessions").fetchall()
    assert [tuple(row) for row in rows] == [("cli:claude:model", "low")]
    store.forget(alice.id, high, key)
    assert store.get(alice.id, high, key) is None


async def test_a_resumed_room_session_is_told_project_rules_once_when_they_change_and_when_they_end(meeting, monkeypatch, tmp_path):
    rig, members, rooms, room, alice = meeting
    members.store.update_member(alice.id, model="cli:claude")
    rig.service.use_cli(Brains(tmp_path))
    project = tmp_path / "project"
    (project / ".git").mkdir(parents=True)
    rules = project / "AGENTS.md"
    rules.write_text("Use tabs.", encoding="utf-8")
    settings = members.capabilities.settings
    settings.set("project_folders", [str(project)])
    settings.set("member_work_folder", {str(alice.id): str(project)})
    calls = []
    play(monkeypatch, calls)
    await ask(rooms, room, "@Alice FIRST-QUESTION", "one")
    await ask(rooms, room, "@Alice SECOND-QUESTION", "two")
    rules.write_text("Use spaces.", encoding="utf-8")
    await ask(rooms, room, "@Alice THIRD-QUESTION", "three")
    rules.unlink()
    await ask(rooms, room, "@Alice FOURTH-QUESTION", "four")
    first, second, third, fourth = (call["user"] for call in calls)
    assert first.count("Use tabs.") == 1 and "Project rules" not in second
    assert third.count("Use spaces.") == 1 and "replaces any earlier copy" in third and "Use tabs." not in third
    assert "Project rules: none now." in fourth and "Use spaces." not in fourth


@pytest.mark.parametrize("fold", [False, True])
async def test_a_resumed_room_session_reads_a_late_reply_once_with_its_original_message_id(meeting, monkeypatch, tmp_path, fold):
    rig, members, rooms, room, alice = meeting
    members.store.update_member(alice.id, model="cli:claude")
    rig.service.use_cli(Brains(tmp_path))
    calls = []
    play(monkeypatch, calls)
    await ask(rooms, room, "@Alice open the agenda", "open")
    thread = rooms._thread(room)
    history = AgentHistory(rig.conn)
    turn = history.add(session_id="schedule", question="Choose a time", route="room", prefix="", text="",
                       status="running", source="room", scope="room", room_id=room["id"], thread_id=thread)
    with rig.conn:
        message = rig.conn.execute("INSERT INTO room_messages(room_id,thread_id,member_id,text,created,turn_id) "
                                   "VALUES (?,?,0,'',1,?)", (room["id"], thread, turn)).lastrowid
    await ask(rooms, room, "@Alice check the date", "date")
    if fold:
        through = rig.conn.execute("SELECT arrival_id FROM room_messages WHERE request_id='date'").fetchone()[0]
        rooms.summaries._save(room["id"], thread, "The date was checked.", through)
    history.resolve(turn, prefix="", text="Meet at noon.", status="done")
    await ask(rooms, room, "@Alice what time?", "time")
    await ask(rooms, room, "@Alice confirm", "confirm")
    assert [call["user"].count("Meet at noon.") for call in calls] == [0, 0, 1, 0]
    assert all(call["session"] == "native-1" for call in calls[1:])
    prompt = calls[2]["user"]
    assert prompt.index("Answer 2.") < prompt.index("Meet at noon.") < prompt.index("what time?")
    assert f'"id": {message}, "member_id": 0' in prompt and "check the date" not in prompt


async def test_a_late_cli_save_cannot_rewind_the_same_room_session(meeting):
    rig, _, rooms, room, alice = meeting
    sessions = RoomCliSessions(rig.conn)
    key = room_conversation(room["id"], rooms._thread(room))
    sessions.put(alice.id, "cli:claude", "current", key)
    sessions.put_context(alice.id, "cli:claude", "current", {"turn": 12, "tokens": 40}, key)
    sessions.put_context(alice.id, "cli:claude", "current", {"turn": 9, "tokens": 20}, key)
    assert sessions.get_context(alice.id, "cli:claude", "current", key) == {"turn": 12, "tokens": 40}
    sessions.put(alice.id, "cli:claude", "renewed", key)
    sessions.put_context(alice.id, "cli:claude", "renewed", {"turn": 9}, key)
    assert sessions.get_context(alice.id, "cli:claude", "renewed", key) == {"turn": 9}
