import asyncio
from datetime import datetime, timezone

import pytest

from raphael_core.agent.owner_questions import OWNER
from raphael_core.agent.history import AgentHistory
from raphael_core.members.events import LIMITED_ONCE, MISSED_ONCE, SKIPPED_ONCE
from raphael_core.members.service import CATCH_UP_MS, TICK_S
from raphael_core.protocol import RpcError
from raphael_core.ui_languages import LANGUAGES

HOUR = 3_600_000
ONCE = {"kind": "once", "start_date": "2026-10-23", "time": "09:00"}


async def test_routine_after_fold_appends_to_the_same_main_with_existing_turns(tmp_path, monkeypatch):
    from second_conversation import main_conversation
    from raphael_core.brain import db
    from .conftest import Rig

    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 67)
        connection = db.connect(tmp_path / "routine-fold.db")
    member_id = connection.execute(
        "INSERT INTO members(name,position,created_at_ms) VALUES('Researcher',0,1)"
    ).lastrowid
    main = main_conversation(connection, member_id)
    extra = connection.execute("INSERT INTO conversations(member_id,title,created_at_ms,updated_at_ms) VALUES(?,'Old',1,2)", (member_id,)).lastrowid
    history = AgentHistory(connection)
    with connection:
        previous = connection.execute(
            "INSERT INTO agent_turns(created_at_ms,session_id,question,route,source,prefix,text,status,member_id,conversation_id)"
            " VALUES(1,'previous-routine','Previous routine','routine','routine','','Saved report','done',?,?)",
            (member_id, extra),
        ).lastrowid
        history._index(previous, "Previous routine", "Saved report", None)
    connection.commit()
    db.migrate(connection)
    rig = Rig(connection, tmp_path)
    try:
        routine = await make(rig, member_id=member_id, schedule={"kind": "every", "hours": 2})
        rig.wall.now += 2 * HOUR
        assert rig.service.tick() == [routine["id"]]
        turns = history.list(member_id=member_id)
        assert len(turns) == 2 and {t.conversation_id for t in turns} == {main}
        assert history.get(previous).text == "Saved report"
    finally:
        await rig.close()
        connection.close()


async def make(rig, member_id=None, schedule=None, **fields):
    if member_id is None:
        member_id = (await rig.call("members.create", {"name": "A", "model": "own/model"}))["member"]["id"]
    params = {
        "member_id": member_id, "title": "晨報", "prompt": "PRIVATE-PROMPT 看今天的進度",
        "schedule": schedule or {"kind": "daily", "time": "09:00"}, **fields,
    }  # fmt: skip
    return (await rig.call("routines.create", params))["routine"]


@pytest.mark.parametrize(("schedule", "reason"), [
    ({"kind": "once", "start_date": "2026-10-23", "time": "08:57"}, "has passed"),
    ({"kind": "once", "start_date": "2027-03-14", "time": "02:30", "timezone": "America/New_York"}, "does not exist"),
], ids=["past", "gap"])
async def test_an_invalid_once_time_is_refused_before_saving(rig, schedule, reason):
    rig.wall.now += 1
    with pytest.raises(RpcError, match=f"{reason}.*future"):
        await make(rig, member_id=0, schedule=schedule)
    assert (await rig.call("routines.list"))["routines"] == []
    routine = await make(rig, member_id=0)
    with pytest.raises(RpcError, match=f"{reason}.*future"):
        await rig.service.routine_tool(0, "routine_update", {"id": routine["id"], "schedule": schedule, "enabled": False})
    assert (await rig.call("routines.list"))["routines"] == [routine]


async def test_a_once_time_exactly_two_minutes_ago_runs_at_the_original_slot(rig):
    routine = await make(rig, schedule={"kind": "once", "start_date": "2026-10-23", "time": "08:57"})
    assert routine["next_run"] == rig.wall.now - 120_000
    assert rig.service.tick() == [routine["id"]]
    assert rig.service.tick() == []
    [run] = (await rig.call("routines.runs", {"routine_id": routine["id"]}))["runs"]
    assert run["scheduled"] == rig.wall.now - 120_000


async def test_a_live_once_run_stays_until_the_owner_question_is_settled_and_the_run_ends(rig, conn):
    from raphael_core.agent.owner_questions import OwnerQuestions

    routine = await make(rig, schedule=ONCE, title="Review reminder")
    rig.wall.now = routine["next_run"]
    assert rig.service.tick() == [routine["id"]]
    [(task, turn)] = rig.background.attached
    store = rig.background.store
    questions = OwnerQuestions(conn)
    for state in ("queued", "running", "waiting"):
        store.set_state(task, state)
        if state == "waiting":
            card = questions.open(store.get(task), "ask_owner", {"question": "Which report?", "options": [], "free_text": True})
        assert rig.service.tick() == []
        [listed] = (await rig.call("routines.list"))["routines"]
        assert listed["id"] == routine["id"] and listed["enabled"] and "finished" not in listed
    questions.settle(card["id"], {"state": "answered", "answer": "Weekly"}, answerer=OWNER)
    store.finish(task, "failed", prefix="", text="Request expired.", detail=None, reason="expired")
    AgentHistory(conn).resolve(turn, prefix="", text="Request expired.", status="expired")
    rig.notes.clear()
    rig.service.turn_arrived(turn)
    assert (await rig.call("routines.list"))["routines"] == []
    assert ("routines.changed", {"member_id": routine["member_id"]}) in rig.notes
    [saved] = AgentHistory(conn).list(member_id=routine["member_id"])
    assert (saved.id, saved.text) == (turn, "Request expired.")
    [found] = rig.memory.search("reminder", member_id=routine["member_id"]).data["turns"]
    assert found["turn"] == turn and "Request expired." in found["answer"]
    for name in ("routine_update", "routine_delete"):
        with pytest.raises(RpcError, match="no such routine"):
            await rig.service.routine_tool(routine["member_id"], name, {"id": routine["id"]})


async def test_a_refused_once_run_finishes_without_losing_the_reason(rig, conn):
    from raphael_core.agent.persona import phrase

    routine = await make(rig, schedule=ONCE)
    rig.background.refuse = "worker_busy"
    rig.wall.now = routine["next_run"]
    rig.service.tick()
    assert (await rig.call("routines.list"))["routines"] == []
    [notice] = AgentHistory(conn).list(member_id=routine["member_id"])
    assert (notice.status, notice.text) == ("error", phrase(rig.language, "worker_busy"))


@pytest.mark.parametrize("legacy", [False, True])
async def test_the_hourly_cap_counts_a_removed_once_run_and_explains_the_next_skip(rig, conn, legacy):
    rig.language = "en"
    if legacy:
        from .test_routine_guards import history
        previous = await make(rig, member_id=0, enabled=False)
        history(conn, previous["id"], rig.wall.now, 199)
    else:
        rig.service._settings.set("routine_run_window", [[0, rig.wall.now]] * 199)
    first = await make(rig, member_id=0, schedule=ONCE, title="First")
    await make(rig, member_id=0, schedule={**ONCE, "time": "09:01"}, title="Second")
    rig.wall.now = first["next_run"]
    assert rig.service.tick() == [first["id"]]
    [(task, turn)] = rig.background.attached
    rig.background.store.finish(task, "done", prefix="", text="Sent.", detail=None, reason=None)
    AgentHistory(conn).resolve(turn, prefix="", text="Sent.", status="done")
    rig.service.turn_arrived(turn)
    if legacy:
        await rig.call("routines.delete", {"id": previous["id"]})
    rig.wall.now += 60_000
    assert rig.service.tick() == []
    assert rig.service.tick() == []
    [notice, report] = AgentHistory(conn).list(member_id=0)
    assert (report.question, report.text) == ("First", "Sent.")
    assert (notice.question, notice.text) == ("Second", LIMITED_ONCE["en"])
    assert (await rig.call("routines.list"))["routines"] == []


@pytest.mark.parametrize("language", LANGUAGES)
def test_a_skipped_once_run_says_why_in_the_owners_language(rig, language):
    rig.language = language
    words = [rig.service._skip_reason(reason) for reason in ("outside_window", "refused", "budget", "busy")]
    assert len(set(words)) == 4
    assert language == "en" or not {table["en"] for table in (MISSED_ONCE, LIMITED_ONCE, SKIPPED_ONCE)}.intersection(words)


async def test_a_manual_test_does_not_use_the_future_once_slot(rig, conn):
    routine = await make(rig, schedule=ONCE)
    result = await rig.call("routines.run", {"id": routine["id"]})
    [(task, turn)] = rig.background.attached
    assert result["turn_id"] == turn
    rig.background.store.finish(task, "done", prefix="", text="Tested.", detail=None, reason=None)
    AgentHistory(conn).resolve(turn, prefix="", text="Tested.", status="done")
    rig.service.turn_arrived(turn)
    assert (await rig.call("routines.list"))["routines"] == [routine]
    rig.wall.now = routine["next_run"]
    assert rig.service.tick() == [routine["id"]]


async def test_only_the_current_once_slot_can_end_a_routine(rig, conn):
    paused = await make(rig, member_id=0, schedule=ONCE, enabled=False)
    future = await make(rig, member_id=0, schedule={**ONCE, "time": "10:00"})
    moved = await make(rig, member_id=0, schedule=ONCE)
    assert rig.service.tick() == []
    assert {item["id"] for item in (await rig.call("routines.list"))["routines"]} == {paused["id"], future["id"], moved["id"]}
    rig.wall.now = moved["next_run"]
    assert rig.service.tick() == [moved["id"]]
    [(task, turn)] = rig.background.attached
    changed = (await rig.call("routines.update", {"id": moved["id"], "schedule": {**ONCE, "time": "11:00"}}))["routine"]
    rig.background.store.finish(task, "done", prefix="", text="Sent.", detail=None, reason=None)
    AgentHistory(conn).resolve(turn, prefix="", text="Sent.", status="done")
    rig.service.turn_arrived(turn)
    rig.wall.now += 60_000
    assert rig.service.tick() == []
    listed = {item["id"]: item for item in (await rig.call("routines.list"))["routines"]}
    assert listed == {item["id"]: item for item in (paused, future, changed)}


@pytest.mark.parametrize("limit", [None, 1])
async def test_repeating_routines_keep_their_completed_runs(rig, conn, limit):
    plan = {"kind": "daily", "time": "09:00"}
    if limit:
        plan["max_runs"] = limit
    routine = await make(rig, schedule=plan)
    rig.wall.now = routine["next_run"]
    assert rig.service.tick() == [routine["id"]]
    [(task, turn)] = rig.background.attached
    rig.background.store.finish(task, "done", prefix="", text="Sent.", detail=None, reason=None)
    AgentHistory(conn).resolve(turn, prefix="", text="Sent.", status="done")
    rig.service.turn_arrived(turn)
    assert rig.service.tick() == []
    [listed] = (await rig.call("routines.list"))["routines"]
    assert listed["enabled"] and listed["next_run"] == (None if limit else rig.wall.now + 24 * HOUR)
    [run] = (await rig.call("routines.runs", {"routine_id": routine["id"]}))["runs"]
    assert (run["status"], run["summary"]) == ("done", "Sent.")


async def test_a_due_routine_runs_once_as_a_task_of_its_member_and_is_moved_on_first(rig, conn):
    routine = await make(rig)
    member_id = routine["member_id"]
    assert rig.service.tick() == []
    rig.wall.now += 60_000
    assert rig.service.tick() == [routine["id"]]
    assert rig.service.tick() == []
    (task,) = rig.background.submitted
    assert task == {
        "session_id": f"routine:{routine['id']}", "text": "PRIVATE-PROMPT 看今天的進度",
        "language": "zh-TW", "model": "own/model", "member_id": member_id, "routine_id": routine["id"],
    }  # fmt: skip
    moved = rig.service.store.routine(routine["id"])
    assert moved.last_run_ms == rig.wall.now
    assert moved.next_run_ms == rig.wall.now + 24 * HOUR
    (turn,) = AgentHistory(conn).list(member_id=member_id)
    assert (turn.route, turn.source, turn.question, turn.status) == ("routine", "routine", "晨報", "running")
    (attached,) = rig.background.attached
    assert attached[1] == turn.id
    assert ("agent.turn", {"turn_id": turn.id, "member_id": member_id}) in rig.notes
    listed = {m["id"]: m for m in (await rig.call("members.list"))["members"]}
    assert not listed[member_id]["unread"] and listed[member_id]["preview"] == "晨報"
    AgentHistory(conn).resolve(turn.id, prefix="", text="今天的進度", status="done")
    rig.service.turn_arrived(turn.id)
    listed = {m["id"]: m for m in (await rig.call("members.list"))["members"]}
    assert listed[member_id]["unread"] and listed[member_id]["unread_kind"] == "done"


async def test_raphael_has_routines_too_run_on_the_answer_model(rig, conn):
    rig.service._settings.set("agent_model", "fake/routine")
    routine = await make(rig, member_id=0, schedule={"kind": "every", "hours": 2})
    rig.wall.now += 2 * HOUR
    assert rig.service.tick() == [routine["id"]]
    (task,) = rig.background.submitted
    assert task["member_id"] == 0 and task["model"] == "fake/routine"


async def test_an_unfinished_routine_run_exposes_its_real_owner_question_status(rig, conn):
    routine = await make(rig, member_id=0)
    turn = AgentHistory(conn).add(session_id="sample-question", question="Review samples", route="routine", prefix="", text="Choose a sample", status="confirm", member_id=0)
    conn.execute("INSERT INTO routine_runs(routine_id,started,status,turn_id) VALUES(?,1,'running',?)", (routine["id"],turn))
    conn.commit()
    result = await rig.call("routines.runs", {"routine_id":routine["id"]})
    assert result["runs"][0]["status"] == "confirm"
    assert result["runs"][0]["finished"] is None


@pytest.mark.parametrize("kind", ["ask_owner", "permission", "children"])
async def test_routine_waiting_status_comes_from_its_real_background_question_store(rig, conn, kind):
    from raphael_core.agent.owner_questions import OwnerQuestions
    from raphael_core.background.tasks import Question
    routine = await make(rig, member_id=0, schedule={"kind":"every", "hours":3, "from":"08:00", "to":"23:00"})
    rig.wall.now = routine["next_run"]
    rig.service.tick()
    store = rig.background.store
    task_id, turn_id = rig.background.attached[0]
    store.set_state(task_id, "waiting")
    questions = OwnerQuestions(conn)
    if kind == "ask_owner":
        card = questions.open(store.get(task_id), "ask_owner", {"question":"Choose a sample", "options":[], "free_text":True})
    elif kind == "permission":
        store.add_question(Question("sample-permission", task_id, 0, "", "Allow sample read", "T2", rig.wall.now, rig.wall.now+60000, 60, "waiting"))
    assert AgentHistory(conn).get(turn_id).status == "running"
    result = await rig.call("routines.runs", {"routine_id":routine["id"]})
    assert result["runs"][0]["status"] == ("running" if kind == "children" else "confirm")
    if kind == "ask_owner":
        questions.settle(card["id"], {"state":"answered", "answer":"Sample A"}, answerer=OWNER)
    elif kind == "permission":
        store.close_question("sample-permission", "approved")
    assert (await rig.call("routines.runs", {"routine_id":routine["id"]}))["runs"][0]["status"] == "running"


async def test_an_interval_on_working_days_starts_nothing_on_the_weekend(rig):
    from .conftest import TZ
    routine = await make(rig, schedule={"kind": "every", "hours": 4, "days": [5, 1, 2, 3, 4], "from": "09:00", "to": "16:00"})
    assert routine["schedule"]["days"] == [1, 2, 3, 4, 5]
    ran = []
    for _ in range(4 * 24):
        if rig.service.tick():
            ran.append(datetime.fromtimestamp(rig.wall.now / 1000, TZ).strftime("%a %H"))
            rig.background.store.finish(rig.background.attached[-1][0], "done", prefix="", text="Done", detail=None, reason=None)
        rig.wall.now += HOUR
    assert ran == ["Fri 09", "Fri 13", "Mon 09", "Mon 13"]


async def test_a_routine_missed_while_the_core_was_off_runs_once_within_twelve_hours(rig):
    hourly = await make(rig, schedule={"kind": "every", "hours": 1})
    rig.wall.now += 5 * HOUR
    assert rig.service.tick() == [hourly["id"]]
    assert rig.service.store.routine(hourly["id"]).next_run_ms == rig.wall.now + HOUR
    assert len(rig.background.submitted) == 1


async def test_a_routine_missed_longer_ago_is_not_run_only_moved_on(rig):
    daily = await make(rig)
    rig.wall.now += 60_000 + CATCH_UP_MS + 60_000
    assert rig.service.tick() == []
    assert rig.background.submitted == []
    moved = rig.service.store.routine(daily["id"])
    assert moved.last_run_ms is None and moved.next_run_ms > rig.wall.now
    assert [tuple(row) for row in rig.conn.execute(
        "SELECT run_id, skipped_at IS NOT NULL, reason FROM routine_slots WHERE routine_id=?", (daily["id"],))] == [
        (None, 1, "outside_window")]


@pytest.mark.parametrize(("schedule", "elapsed", "slot"), [
    ({"kind": "weekdays", "time": "09:00", "timezone": "Asia/Taipei"}, 72 * HOUR, 72 * HOUR),
    ({"kind": "weekly", "days": [1], "time": "08:49", "timezone": "Asia/Taipei"}, 169 * HOUR, 168 * HOUR),
    ({"kind": "every", "hours": 3}, 15 * HOUR, 3 * HOUR),
    ({"kind": "every", "hours": 24}, 25 * HOUR, 24 * HOUR),
    ({"kind": "daily", "time": "09:00", "until": "2026-10-23"}, 24 * HOUR, None),
])
async def test_a_stale_cursor_does_not_hide_a_recent_missed_slot(rig, conn, schedule, elapsed, slot):
    routine = await make(rig, schedule=schedule)
    first = routine["next_run"]
    rig.wall.now = first + elapsed

    assert rig.service.tick() == ([routine["id"]] if slot is not None else [])
    assert rig.service.tick() == []
    runs = conn.execute("SELECT scheduled, started FROM routine_runs WHERE routine_id=?", (routine["id"],)).fetchall()
    assert [tuple(row) for row in runs] == ([] if slot is None else [(first + slot, rig.wall.now)])
    moved = rig.service.store.routine(routine["id"])
    if slot is None:
        assert moved.last_run_ms is None and moved.next_run_ms is None
    else:
        assert moved.last_run_ms == rig.wall.now and moved.next_run_ms > rig.wall.now


async def test_a_weekly_routine_saves_and_runs_its_first_slot_in_the_saved_timezone(rig):
    rig.service._tz = timezone.utc
    routine = await make(rig, schedule={"kind": "weekly", "days": [1], "time": "08:49", "timezone": "Asia/Taipei"})
    first = int(datetime(2026, 10, 26, 0, 49, tzinfo=timezone.utc).timestamp() * 1000)
    assert routine["last_run"] is None and routine["next_run"] == first
    rig.wall.now = first - 1
    assert rig.service.tick() == []
    rig.wall.now = first
    assert rig.service.tick() == [routine["id"]]
    assert rig.service.store.routine(routine["id"]).next_run_ms == first + 7 * 24 * HOUR


async def test_auth_expired_finishes_the_run_and_the_next_slot_still_runs(rig, conn):
    routine = await make(rig)
    rig.wall.now = routine["next_run"]
    assert rig.service.tick() == [routine["id"]]
    task_id, turn_id = rig.background.attached[0]
    rig.background.store.finish(task_id, "failed", prefix="", text="Sign-in expired.", detail=None,
                                reason="auth_expired")
    history = AgentHistory(conn)
    history.resolve(turn_id, prefix="", text="Sign-in expired.", status="error",
                    failure={"kind": "auth_expired", "provider": "cli:claude"})
    rig.service.turn_arrived(turn_id)

    failed = rig.service.store.routine(routine["id"])
    assert history.get(turn_id).failure["kind"] == "auth_expired"
    assert failed.enabled and failed.last_error == "Sign-in expired."
    assert failed.next_run_ms == rig.wall.now + 24 * HOUR
    rig.wall.now = failed.next_run_ms
    assert rig.service.tick() == [routine["id"]]
    assert len(rig.background.attached) == 2


async def test_a_routine_that_is_off_never_runs(rig):
    await make(rig, enabled=False)
    rig.wall.now += 2 * HOUR
    assert rig.service.tick() == []


async def test_a_run_the_worker_cannot_take_ends_its_turn_with_the_reason(rig, conn):
    routine = await make(rig)
    rig.background.refuse = "worker_busy"
    rig.wall.now += 60_000
    assert rig.service.tick() == [routine["id"]]
    (turn,) = AgentHistory(conn).list(member_id=routine["member_id"])
    assert (turn.status, turn.text) == ("error", "背景任務已滿。請稍後再試。")
    assert rig.service.tick() == []


async def test_the_scheduler_ticks_while_the_core_runs_and_stops_with_it(rig, monkeypatch):
    routine = await make(rig)
    rig.wall.now += 60_000
    rig.service._tick_s = 0.01
    rig.service.start()
    rig.service.start()
    for _ in range(100):
        if rig.background.submitted:
            break
        await asyncio.sleep(0.01)
    assert [t["routine_id"] for t in rig.background.submitted] == [routine["id"]]
    await rig.service.aclose()
    assert TICK_S == 30.0
