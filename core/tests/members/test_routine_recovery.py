"""Reopen the scheduler's database at the boundaries of a scheduled run."""

import asyncio
from contextlib import asynccontextmanager, closing

import pytest

from raphael_core.agent.history import AgentHistory
from raphael_core.brain import db
from raphael_core.members.service import CATCH_UP_MS

from .conftest import Rig
from .test_routine_precheck import make as make_checked
from .test_routines import HOUR, make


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
        # The provider reply cannot reach the old process.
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
        [stored] = rig.conn.execute("SELECT reason,summary FROM routine_slots")
        assert tuple(stored) == (reason, "")
        assert (run["reason"], run["summary"], run["turn_id"]) == (reason, "", None)
        assert rig.service.store.routine(routine["id"]).last_run_ms is None
        assert rig.conn.execute("SELECT COUNT(*) FROM worker_tasks").fetchone()[0] == (reason == "busy")


@pytest.mark.parametrize(("saved", "code"), [
    ("run limit reached", "run_limit"),
    ("outside the catch-up window", "outside_window"),
    ("admission refused", "refused"),
    ("routine changed", "routine_changed"),
    ("precheck unchanged", "precheck_unchanged"),
    ("member unavailable", "member_unavailable"),
    ("busy", "busy"),
    ("paused", "paused"),
    ("worker_disabled", "worker_disabled"),
    ("future_reason", "future_reason"),
])
async def test_an_existing_skipped_slot_keeps_its_history_and_projects_a_reason_code(rig, conn, saved, code):
    routine = await make(rig, member_id=0)
    slot = routine["next_run"]
    summary = "A saved explanation."
    with conn:
        conn.execute("INSERT INTO routine_slots(routine_id,scheduled,skipped_at,reason,summary) VALUES(?,?,?,?,?)",
                     (routine["id"], slot, slot + 60_000, saved, summary))

    history = await rig.call("routines.runs", {"routine_id": routine["id"]})
    assert history["total"] == 0
    [run] = history["runs"]
    assert (run["scheduled"], run["finished"], run["status"]) == (slot, slot + 60_000, "skipped")
    assert (run["reason"], run["summary"]) == (code, "")
    assert tuple(conn.execute("SELECT reason,summary FROM routine_slots").fetchone()) == (saved, summary)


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
        assert (history["runs"][0]["reason"], history["runs"][0]["summary"]) == ("precheck_unchanged", "")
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
