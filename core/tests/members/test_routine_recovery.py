import asyncio
import sqlite3
from contextlib import asynccontextmanager, closing

import pytest

from harness_kit import CrashPoint, InjectedCrash
from raphael_core.agent.conversations import Conversations
from raphael_core.agent.history import AgentHistory
from raphael_core.brain import db
from raphael_core.members.events import LIMITED_ONCE
from raphael_core.members.service import CATCH_UP_MS

from .conftest import Rig
from .test_routine_precheck import make as make_checked
from .test_routines import HOUR, ONCE, make


class PowerLoss(BaseException):
    pass


@asynccontextmanager
async def open_scheduler(tmp_path, now=None):
    with closing(db.connect(tmp_path / "routines.db")) as conn:
        rig = Rig(conn, tmp_path)
        if now is not None:
            rig.wall.now = now
        try:
            yield rig
        finally:
            await rig.close()


def cut_power(*args, **kwargs):
    raise PowerLoss


def assert_one_task(rig, routine, started):
    [run] = rig.conn.execute("SELECT scheduled, started, turn_id FROM routine_runs")
    [task] = rig.conn.execute("SELECT id, turn_id FROM worker_tasks")
    [turn] = rig.conn.execute("SELECT id, route FROM agent_turns")
    assert tuple(run) == (routine["next_run"], started, turn["id"])
    assert task["turn_id"] == turn["id"] and turn["route"] == "routine"
    assert rig.service.store.routine(routine["id"]).last_run_ms == started


@pytest.mark.parametrize("boundary", ["cursor", "submit"])
async def test_a_crash_after_advancing_or_before_submitting_recovers_one_run(tmp_path, monkeypatch, boundary):
    async with open_scheduler(tmp_path) as rig:
        routine = await make(rig, member_id=0)
        rig.wall.now = slot = routine["next_run"]
        with monkeypatch.context() as crash:
            if boundary == "cursor":
                crash.setattr(rig.service, "_changed", cut_power)
            else:
                crash.setattr(rig.background, "submit", cut_power)
            with pytest.raises(PowerLoss):
                rig.service.tick()
        assert rig.service.store.routine(routine["id"]).next_run_ms == slot + 24 * HOUR
        assert not rig.conn.execute("SELECT 1 FROM worker_tasks").fetchone()

    async with open_scheduler(tmp_path, slot + 60_000) as rig:
        rig.service.start()
        rig.service.start()
        await asyncio.sleep(0)
        assert len(rig.background.submitted) == 1
        assert_one_task(rig, routine, rig.wall.now)

    async with open_scheduler(tmp_path, slot + 120_000) as rig:
        assert rig.service.tick() == []
        assert not rig.background.submitted
        assert_one_task(rig, routine, slot + 60_000)


async def test_a_crash_during_a_precheck_recovers_the_same_slot(tmp_path, monkeypatch):
    from raphael_core.agent.gate import ToolGate
    from .test_routine_precheck import Connection

    waiting = asyncio.Event()

    async def read_until_power_loss(*args, **kwargs):
        waiting.set()
        await asyncio.Future()

    async with open_scheduler(tmp_path) as rig:
        hub, routine = await make_checked(rig)
        monkeypatch.setattr(hub, "call", read_until_power_loss)
        rig.wall.now = slot = routine["next_run"]
        assert rig.service.tick() == [routine["id"]]
        await asyncio.wait_for(waiting.wait(), timeout=1)
        assert not rig.background.submitted
        for task in rig.service._prechecks:
            task.cancel()
        await asyncio.gather(*rig.service._prechecks, return_exceptions=True)

    async with open_scheduler(tmp_path, slot + 60_000) as rig:
        hub = Connection()
        rig.service.use_event_tools(ToolGate(hub, conn=rig.conn))
        rig.service.tick()
        rig.service.tick()
        await asyncio.gather(*rig.service._prechecks)
        assert len(hub.calls) == len(rig.background.submitted) == 1
        assert_one_task(rig, routine, rig.wall.now)


@pytest.mark.parametrize("delay", [1, CATCH_UP_MS + 1])
async def test_a_restart_interrupting_a_running_once_task_preserves_the_reason(tmp_path, delay):
    from raphael_core.agent.gate import ToolGate
    from raphael_core.agent.tools import Tools
    from raphael_core.background.service import BackgroundService

    async with open_scheduler(tmp_path) as rig:
        routine = await make(rig, schedule=ONCE)
        rig.wall.now = routine["next_run"]
        assert rig.service.tick() == [routine["id"]]
        [(task, turn)] = rig.background.attached
        rig.background.store.start(task)

    async with open_scheduler(tmp_path, routine["next_run"] + delay) as rig:
        worker = BackgroundService(rig.conn, None, ToolGate(), Tools(None), now_ms=rig.wall, notify=lambda *_: None)
        try:
            worker.use_team(rig.service, None)
            rig.service.start()
            assert (await rig.call("routines.list"))["routines"] == []
            [saved] = AgentHistory(rig.conn).list(member_id=routine["member_id"])
            assert (saved.id, saved.status) == (turn, "error")
            assert saved.text and saved.text == worker.task(task).report_text
        finally:
            await worker.aclose()


@pytest.mark.parametrize("stage", ["done", "skipped", "before_slots"])
async def test_the_next_tick_removes_old_once_routines_that_used_their_slot(rig, conn, stage):
    routine = await make(rig, schedule=ONCE)
    slot = routine["next_run"]
    await rig.call("routines.update", {"id": routine["id"], "enabled": False})
    rig.wall.now = slot + HOUR
    if stage == "skipped":
        with conn:
            conn.execute("INSERT INTO routine_slots(routine_id,scheduled,skipped_at,reason) VALUES(?,?,?,'refused')",
                         (routine["id"], slot, slot))
            conn.execute("UPDATE routines SET last_error='Reached 200 runs in the last hour.' WHERE id=?", (routine["id"],))
    else:
        turn = AgentHistory(conn).add(session_id="past", question=routine["title"], route="routine",
                                      source="routine", member_id=routine["member_id"], prefix="", text="Sent.", status="done")
        with conn:
            conn.execute("UPDATE routines SET last_run_ms=? WHERE id=?", (slot, routine["id"]))
            run = conn.execute("INSERT INTO routine_runs(routine_id,scheduled,started,finished,status,turn_id) VALUES(?,?,?,?,'done',?)",
                               (routine["id"], slot, slot, slot, turn))
            if stage == "done":
                conn.execute("INSERT INTO routine_slots(routine_id,scheduled,run_id) VALUES(?,?,?)", (routine["id"], slot, run.lastrowid))
    assert rig.service.tick() == []
    assert rig.service.tick() == []
    assert (await rig.call("routines.list"))["routines"] == []
    [saved] = AgentHistory(conn).list(member_id=routine["member_id"])
    if stage == "skipped":
        assert saved.text == LIMITED_ONCE[rig.language]
    else:
        assert saved.text == "Sent."


async def test_an_old_once_time_without_a_saved_next_run_is_missed_only_if_enabled(rig, conn):
    rig.language = "en"
    routine = await make(rig, schedule=ONCE)
    paused = await make(rig, member_id=routine["member_id"], schedule=ONCE, enabled=False)
    with conn:
        conn.execute("UPDATE routines SET next_run_ms=NULL WHERE id=?", (routine["id"],))
    rig.wall.now = routine["next_run"] + CATCH_UP_MS + 1
    assert rig.service.tick() == []
    assert rig.service.tick() == []
    assert (await rig.call("routines.list"))["routines"] == [paused]
    [notice] = AgentHistory(conn).list(member_id=routine["member_id"])
    assert "12 hours" in notice.text and "skipped" in notice.text


async def test_a_recovered_once_slot_dropped_after_an_edit_keeps_the_new_time(rig, monkeypatch):
    routine = await make(rig, schedule=ONCE)
    rig.wall.now = routine["next_run"]
    with monkeypatch.context() as crash:
        crash.setattr(rig.background, "submit", cut_power)
        with pytest.raises(PowerLoss):
            rig.service.tick()
    changed = (await rig.call("routines.update", {"id": routine["id"], "schedule": {**ONCE, "start_date": "2026-10-24"}}))["routine"]
    rig.wall.now += CATCH_UP_MS + 1
    assert rig.service.tick() == []
    assert rig.service.tick() == []
    assert (await rig.call("routines.list"))["routines"] == [changed]
    assert AgentHistory(rig.conn).list(member_id=routine["member_id"]) == []


@pytest.mark.parametrize("stage", ["due", "claimed", "queued"])
async def test_a_missed_once_slot_leaves_one_private_notice_across_restarts(tmp_path, monkeypatch, stage):
    from raphael_core.agent.gate import ToolGate
    from raphael_core.agent.tools import Tools
    from raphael_core.background.service import BackgroundService

    async with open_scheduler(tmp_path) as rig:
        routine = await make(rig, schedule={"kind": "once", "start_date": "2026-10-23", "time": "09:00"})
        rig.wall.now = slot = routine["next_run"]
        if stage == "claimed":
            with monkeypatch.context() as crash:
                crash.setattr(rig.background, "submit", cut_power)
                with pytest.raises(PowerLoss):
                    rig.service.tick()
        if stage == "queued":
            assert rig.service.tick() == [routine["id"]]

    for delay in (1, 60_000):
        async with open_scheduler(tmp_path, slot + CATCH_UP_MS + delay) as rig:
            worker = BackgroundService(rig.conn, None, ToolGate(), Tools(None), now_ms=rig.wall, notify=lambda *_: None)
            try:
                worker.use_team(rig.service, None)
                assert rig.service.tick() == []
                assert rig.service.tick() == []
                assert not rig.background.submitted
                assert (await rig.call("routines.list"))["routines"] == []
                assert not rig.conn.execute("SELECT 1 FROM routine_slots").fetchall()
                assert not rig.conn.execute("SELECT 1 FROM routine_runs").fetchall()
                member = routine["member_id"]
                [notice] = [turn for turn in AgentHistory(rig.conn).list(member_id=member) if turn.text]
                assert (notice.source, notice.route, notice.question) == ("routine", "routine", routine["title"])
                assert notice.scope == "private" and notice.conversation_id == Conversations(rig.conn).main(member)
                assert "12 小時" in notice.text and "略過" in notice.text
                assert not AgentHistory(rig.conn).list(member_id=0)
                assert member in rig.service.store.unread()
            finally:
                await worker.aclose()


@pytest.mark.parametrize("reason", ["outside_window", "busy", "worker_busy"])
async def test_a_recovered_slot_that_cannot_run_is_recorded_as_skipped(tmp_path, monkeypatch, reason):
    async with open_scheduler(tmp_path) as rig:
        routine = await make(rig, member_id=0)
        rig.wall.now = slot = routine["next_run"]
        with monkeypatch.context() as crash:
            crash.setattr(rig.service, "_changed", cut_power)
            with pytest.raises(PowerLoss):
                rig.service.tick()

    delay = CATCH_UP_MS + 1 if reason == "outside_window" else 60_000
    async with open_scheduler(tmp_path, slot + delay) as rig:
        if reason == "busy":
            rig.background.store.create(session_id="existing", language="en", text="Work already queued",
                                        routine_id=routine["id"])
        elif reason == "worker_busy":
            rig.background.refuse = reason
        rig.service.tick()
        rig.service.tick()
        assert not rig.background.submitted
        result = await rig.call("routines.runs", {"routine_id": routine["id"]})
        [run] = result["runs"]
        assert (run["scheduled"], run["started"], run["status"]) == (slot, None, "skipped")
        turns = AgentHistory(rig.conn).list(member_id=routine["member_id"])
        if reason == "worker_busy":
            [turn] = turns
            assert (turn.status, turn.text) == ("error", "背景任務已滿。請稍後再試。")
        else:
            assert not turns
        [stored] = rig.conn.execute("SELECT reason FROM routine_slots")
        assert stored["reason"] == run["reason"] == reason
        assert run["turn_id"] is None
        assert "summary" not in run
        assert rig.service.store.routine(routine["id"]).last_run_ms is None
        assert rig.conn.execute("SELECT COUNT(*) FROM worker_tasks").fetchone()[0] == (reason == "busy")


async def test_an_old_database_keeps_its_runs_and_claims_a_new_slot(tmp_path, monkeypatch):
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 103)
        async with open_scheduler(tmp_path) as rig:
            routine = await make(rig, member_id=0)
            slot = routine["next_run"]
            with rig.conn:
                rig.conn.execute("INSERT INTO routine_runs(routine_id,scheduled,started,status) VALUES(?,?,?,'done')",
                                 (routine["id"], slot - 24 * HOUR, slot - 24 * HOUR))

    async with open_scheduler(tmp_path, slot) as rig:
        assert rig.conn.execute("PRAGMA user_version").fetchone()[0] > 103
        assert rig.service.tick() == [routine["id"]]
        assert [tuple(row) for row in rig.conn.execute("SELECT scheduled,status FROM routine_runs ORDER BY id")] == [
            (slot - 24 * HOUR, "done"), (slot, "running"),
        ]


async def test_an_unchanged_precheck_records_the_skipped_slot_without_using_a_run(tmp_path):
    from .test_routine_precheck import due

    async with open_scheduler(tmp_path) as rig:
        _, routine = await make_checked(rig)
        rig.wall.now = slot = routine["next_run"]
        rig.service.tick()
        await asyncio.gather(*rig.service._prechecks)
        await due(rig)
        history = await rig.call("routines.runs", {"routine_id": routine["id"]})
        assert history["total"] == 1
        assert [(r["scheduled"], r["status"]) for r in history["runs"]] == [
            (slot + 24 * HOUR, "skipped"), (slot, "running"),
        ]
        skipped = history["runs"][0]
        assert skipped["reason"] == "precheck_unchanged"
        assert "summary" not in skipped
        assert len(rig.background.submitted) == 1


@pytest.mark.parametrize("boundary", ["inside_task_write", "after_task_write"])
async def test_a_crash_at_task_persistence_leaves_one_linked_task(tmp_path, monkeypatch, boundary):
    from raphael_core.agent.gate import ToolGate
    from raphael_core.agent.tools import Tools
    from raphael_core.background.service import BackgroundService

    def background(rig):
        return BackgroundService(rig.conn, None, ToolGate(), Tools(None), now_ms=rig.wall, notify=lambda *_: None)

    async with open_scheduler(tmp_path) as rig:
        bg = rig.service._background = background(rig)
        routine = await make(rig, member_id=0)
        rig.wall.now = slot = routine["next_run"]
        with monkeypatch.context() as crash:
            if boundary == "inside_task_write":
                def insert_task(*args, **kwargs):
                    create_task(*args, **kwargs)
                    cut_power()

                create_task = bg._store.create
                crash.setattr(bg._store, "create", insert_task)
            else:
                crash.setattr(bg, "_ensure_pump", cut_power)
            with pytest.raises(PowerLoss):
                rig.service.tick()

    async with open_scheduler(tmp_path, slot + 60_000) as rig:
        bg = rig.service._background = background(rig)
        try:
            bg.use_team(rig.service, None)
            rig.service.tick()
            [task] = rig.conn.execute("SELECT id, state FROM worker_tasks")
            assert task["state"] == "queued" and list(bg._active) == [task["id"]]
            assert_one_task(rig, routine, slot if boundary == "after_task_write" else rig.wall.now)
        finally:
            await bg.aclose()


@pytest.mark.parametrize("scheduled", [True, False], ids=["scheduled", "manual"])
@pytest.mark.parametrize("boundary", ["turn", "run", "task", "commit"])
async def test_routine_admission_recovers_at_each_write(tmp_path, monkeypatch, scheduled, boundary):
    from raphael_core.agent.gate import ToolGate
    from raphael_core.agent.tools import Tools
    from raphael_core.background.service import BackgroundService

    crash = CrashPoint(boundary)
    points = {"INSERT INTO agent_turns ": "turn", "INSERT INTO routine_runs ": "run",
              "INSERT INTO worker_tasks ": "task"}

    class Connection(sqlite3.Connection):
        def execute(self, sql, parameters=()):
            result = super().execute(sql, parameters)
            for prefix, point in points.items():
                if sql.lstrip().startswith(prefix):
                    crash(point)
            return result

    def install(rig):
        worker = BackgroundService(rig.conn, None, ToolGate(), Tools(None), now_ms=rig.wall, notify=lambda *_: None)
        rig.service._background = worker
        return worker

    path = tmp_path / "routines.db"
    with closing(sqlite3.connect(path, factory=Connection)) as conn:
        conn.row_factory = sqlite3.Row
        db.migrate(conn)
        rig = Rig(conn, tmp_path)
        worker = install(rig)
        try:
            routine = await make(rig, member_id=0)
            rig.wall.now = slot = routine["next_run"]
            with monkeypatch.context() as fault:
                pump = worker._ensure_pump
                fault.setattr(worker, "_ensure_pump", lambda: crash.after("commit", lambda: None))
                with pytest.raises(InjectedCrash, match=boundary):
                    if scheduled:
                        rig.service.tick()
                    else:
                        await rig.call("routines.run", {"id": routine["id"]})
            assert worker._ensure_pump == pump
            [turn_count, run_count, task_count] = [
                conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
                for table in ("agent_turns", "routine_runs", "worker_tasks")
            ]
            assert (turn_count, run_count, task_count) == ((1, 1, 1) if boundary == "commit" else (0, 0, 0))
            if boundary == "commit":
                [task] = conn.execute("SELECT t.turn_id,r.turn_id FROM worker_tasks t JOIN routine_runs r ON r.routine_id=t.routine_id")
                assert task[0] is not None and task[0] == task[1]
        finally:
            await worker._host.aclose()
            await worker._tools.aclose()
            await rig.close()

    async with open_scheduler(tmp_path, slot if scheduled else slot - 1) as restarted:
        worker = install(restarted)
        try:
            worker.use_team(restarted.service, None)
            restarted.service.tick()
            restarted.service.tick()
            if scheduled or boundary == "commit":
                [task] = restarted.conn.execute("SELECT w.id,w.state,w.turn_id,r.turn_id FROM worker_tasks w JOIN routine_runs r ON r.routine_id=w.routine_id")
                assert task["state"] == "queued" and list(worker._active) == [task["id"]]
                assert task[2] == task[3]
            else:
                assert not restarted.conn.execute("SELECT id FROM worker_tasks").fetchall()
        finally:
            await worker.aclose()


@pytest.mark.parametrize(("window", "scheduled", "stale", "legacy"), [
    (True, False, True, False), (False, False, True, False), (True, False, True, True),
    (True, False, False, False), (True, True, False, False), (True, True, False, True),
])
async def test_manual_routine_recovery_respects_its_slot_window(tmp_path, window, scheduled, stale, legacy):
    from raphael_core.agent.gate import ToolGate
    from raphael_core.agent.tools import Tools
    from raphael_core.background.service import BackgroundService

    def install(rig):
        worker = BackgroundService(rig.conn, None, ToolGate(), Tools(None), now_ms=rig.wall, notify=lambda *_: None)
        rig.service._background = worker
        return worker

    snapshot = tmp_path / "reopened"
    snapshot.mkdir()
    schedule = {"kind": "every", "hours": 1, "from": "09:00", "to": "11:00"} if window else None
    async with open_scheduler(tmp_path) as rig:
        worker = install(rig)
        try:
            routine = await make(rig, member_id=0, schedule=schedule)
            rig.wall.now = routine["next_run"]
            if scheduled:
                assert rig.service.tick() == [routine["id"]]
            else:
                result = await rig.call("routines.run", {"id": routine["id"]})
                assert result["turn_id"]
            [task] = rig.conn.execute("SELECT state, turn_id FROM worker_tasks")
            assert task["state"] == "queued"
            queued_at = rig.wall.now
            with closing(sqlite3.connect(snapshot / "routines.db")) as copy:
                rig.conn.backup(copy)
                if legacy:
                    with copy:
                        copy.execute("UPDATE routine_runs SET trigger_json=json_remove(trigger_json,'$.manual')")
        finally:
            await worker.aclose()

    limit = (2 if window else 24) * HOUR
    async with open_scheduler(snapshot, queued_at + limit + (1 if stale or scheduled else 0)) as rig:
        worker = install(rig)
        try:
            worker.use_team(rig.service, None)
            [task] = rig.conn.execute("SELECT state, reason, turn_id FROM worker_tasks")
            assert task["state"] == ("interrupted" if stale else "queued")
            if stale:
                assert task["reason"] == "stale_queue"
                assert not worker._active
                runs = await rig.call("routines.runs", {"routine_id": routine["id"]})
                [run] = runs["runs"]
                assert (run["status"], run["finished"], run["turn_id"]) == ("error", rig.wall.now, task["turn_id"])
                assert run["reason"] == "stale_queue"
                assert run["summary"]
        finally:
            await worker.aclose()


@pytest.mark.parametrize("delay", [0, CATCH_UP_MS + 1], ids=["in_window", "outside_window"])
async def test_routine_run_finishes_after_exit_at_worker_start(tmp_path, monkeypatch, delay):
    from raphael_core.agent.gate import ToolGate
    from raphael_core.agent.tools import Tools
    from raphael_core.background.service import BackgroundService

    def install(rig):
        worker = BackgroundService(rig.conn, None, ToolGate(), Tools(None), now_ms=rig.wall, notify=lambda *_: None)
        rig.service._background = worker
        return worker

    crash = CrashPoint("worker_started")
    interrupted = tmp_path / "interrupted"
    interrupted.mkdir()
    async with open_scheduler(tmp_path) as rig:
        worker = install(rig)
        try:
            routine = await make(rig, member_id=0)
            rig.wall.now = slot = routine["next_run"]
            start = worker._store.start

            def interrupt_after_start(task_id):
                start(task_id)
                with closing(sqlite3.connect(interrupted / "routines.db")) as snapshot:
                    rig.conn.backup(snapshot)
                crash("worker_started")

            with monkeypatch.context() as fault:
                fault.setattr(worker._store, "start", interrupt_after_start)
                assert rig.service.tick() == [routine["id"]]
                [carrying] = [task for task, _ in worker._active.values()]
                with pytest.raises(InjectedCrash, match="worker_started"):
                    await asyncio.wait_for(carrying, 3)
            with closing(sqlite3.connect(interrupted / "routines.db")) as snapshot:
                [(state, turn_id)] = snapshot.execute("SELECT state,turn_id FROM worker_tasks")
                assert state == "running"
        finally:
            await worker._host.aclose()
            await worker._tools.aclose()

    async with open_scheduler(interrupted, slot + delay) as restarted:
        worker = install(restarted)
        try:
            restarted.service.start()
            [run] = restarted.conn.execute("SELECT status,finished,turn_id FROM routine_runs")
            if delay:
                assert_one_task(restarted, routine, slot)
                assert tuple(run) == ("error", slot + delay, turn_id)
                assert restarted.conn.execute("SELECT state FROM worker_tasks").fetchone()[0] == "interrupted"
                return
            old, resumed = restarted.conn.execute("SELECT id,state,turn_id,rerun_of FROM worker_tasks ORDER BY id")
            assert old["state"] == "interrupted" and resumed["rerun_of"] == old["id"]
            assert resumed["state"] == "queued" and resumed["turn_id"] != turn_id
            assert tuple(run) == ("running", None, resumed["turn_id"])
            [claimed] = restarted.conn.execute("SELECT s.scheduled FROM routine_slots s JOIN routine_runs r ON r.id=s.run_id")
            assert claimed[0] == slot
        finally:
            await worker.aclose()


@pytest.mark.parametrize("silent,ends", [(False, "cancelled"), (True, "withdrawn")], ids=["shown", "silent"])
async def test_a_queued_routine_run_older_than_the_window_does_not_start_after_restart(tmp_path, silent, ends):
    from raphael_core.agent.gate import ToolGate
    from raphael_core.agent.tools import Tools
    from raphael_core.background.service import BackgroundService

    def install(rig):
        worker = BackgroundService(rig.conn, None, ToolGate(), Tools(None), now_ms=rig.wall, notify=lambda *_: None)
        rig.service._background = worker
        return worker

    async with open_scheduler(tmp_path) as rig:
        worker = install(rig)
        rig.service.routine_silent = lambda routine: silent
        try:
            routine = await make(rig, member_id=0)
            rig.wall.now = slot = routine["next_run"]
            assert rig.service.tick() == [routine["id"]]
            [task] = rig.conn.execute("SELECT state FROM worker_tasks")
            assert task["state"] == "queued"
        finally:
            await worker.aclose()

    async with open_scheduler(tmp_path, slot + CATCH_UP_MS + HOUR) as rig:
        worker = install(rig)
        try:
            worker.use_team(rig.service, None)
            rig.service.tick()
            [task] = rig.conn.execute("SELECT state, reason, started_at_ms, turn_id FROM worker_tasks")
            assert (task["state"], task["reason"], task["started_at_ms"]) == ("cancelled", "outside_window", None)
            assert not worker._active
            [stored] = rig.conn.execute("SELECT run_id, skipped_at, reason FROM routine_slots WHERE scheduled=?", (slot,))
            assert stored["run_id"] is None and stored["skipped_at"] is not None
            assert stored["reason"] == "outside_window"
            assert rig.conn.execute("SELECT status FROM agent_turns WHERE id=?", (task["turn_id"],)).fetchone()[0] == ends
            assert rig.service.store.run_count(routine["id"]) == 0
            assert rig.service.store.routine(routine["id"]).last_error == ""
            [run] = (await rig.call("routines.runs", {"routine_id": routine["id"]}))["runs"]
            assert (run["scheduled"], run["status"], run["reason"]) == (slot, "skipped", "outside_window")
            [listed] = (await rig.call("routines.list", {}))["routines"]
            assert "last_failed" not in listed
        finally:
            await worker.aclose()


async def test_a_skipped_stale_run_of_a_routine_with_a_run_limit_leaves_the_routine_running(tmp_path):
    from raphael_core.agent.gate import ToolGate
    from raphael_core.agent.tools import Tools
    from raphael_core.background.service import BackgroundService

    def install(rig):
        worker = BackgroundService(rig.conn, None, ToolGate(), Tools(None), now_ms=rig.wall, notify=lambda *_: None)
        rig.service._background = worker
        return worker

    async with open_scheduler(tmp_path) as rig:
        worker = install(rig)
        try:
            routine = await make(rig, member_id=0, schedule={"kind": "daily", "time": "09:00", "max_runs": 1})
            rig.wall.now = slot = routine["next_run"]
            assert rig.service.tick() == [routine["id"]]
            stored = rig.service.store.routine(routine["id"])
            assert stored.next_run_ms is None and stored.last_run_ms == slot
        finally:
            await worker.aclose()

    async with open_scheduler(tmp_path, slot + CATCH_UP_MS + HOUR) as rig:
        worker = install(rig)
        try:
            worker.use_team(rig.service, None)
            rig.service.tick()
            assert rig.service.store.run_count(routine["id"]) == 0
            stored = rig.service.store.routine(routine["id"])
            assert stored.last_run_ms is None
            assert stored.next_run_ms == slot + 24 * HOUR
            rig.wall.now = slot + 24 * HOUR
            assert rig.service.tick() == [routine["id"]]
            assert rig.service.store.run_count(routine["id"]) == 1
        finally:
            await worker.aclose()
