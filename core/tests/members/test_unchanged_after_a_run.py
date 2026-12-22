import asyncio

import pytest

from raphael_core.agent.gate import ToolGate
from raphael_core.agent.tools import Tools
from raphael_core.background import service as background
from raphael_core.background.service import BackgroundService

from .test_routine_precheck import DAY, Connection, make
from .test_routine_recovery import CATCH_UP_MS, open_scheduler
from .test_routines import HOUR


async def next_slot(rig, routine):
    rig.wall.now = rig.service.store.routine(routine["id"]).next_run_ms
    rig.service.tick()
    await asyncio.gather(*rig.service._prechecks)


def run_turns(rig):
    return [row[0] for row in rig.conn.execute("SELECT turn_id FROM routine_runs ORDER BY id")]


@pytest.mark.parametrize(("ended", "made"), [("done", 1), ("error", 2), ("expired", 2), ("denied", 1)])
async def test_an_unchanged_result_skips_a_run_only_after_one_that_did_not_fail(rig, ended, made):
    _, routine = await make(rig)
    await next_slot(rig, routine)
    [turn] = run_turns(rig)
    rig.service._history.resolve(turn, prefix="", text="Two new mails.", status=ended)
    rig.conn.execute("UPDATE worker_tasks SET state='done'")
    rig.service._finish_run(turn)
    await next_slot(rig, routine)
    assert len(rig.background.submitted) == made


async def test_a_run_that_was_queued_and_never_began_does_not_silence_the_ones_after_it(tmp_path, monkeypatch):
    monkeypatch.setattr(background, "ROUTINE_PARALLEL", 0)
    async with open_scheduler(tmp_path) as rig:
        worker = rig.service._background = BackgroundService(rig.conn, None, ToolGate(), Tools(None), now_ms=rig.wall, notify=lambda *_: None)
        try:
            _, routine = await make(rig)
            await next_slot(rig, routine)
            slot = rig.wall.now
            assert [row[0] for row in rig.conn.execute("SELECT state FROM worker_tasks")] == ["queued"]
        finally:
            await worker.aclose()
    async with open_scheduler(tmp_path, slot + CATCH_UP_MS + HOUR) as rig:
        worker = rig.service._background = BackgroundService(rig.conn, None, ToolGate(), Tools(None), now_ms=rig.wall, notify=lambda *_: None)
        try:
            rig.service.use_event_tools(ToolGate(Connection(), conn=rig.conn))
            worker.use_team(rig.service, None)
            rig.service.tick()
            assert [tuple(row) for row in rig.conn.execute("SELECT state, reason FROM worker_tasks")] == [("cancelled", "outside_window")]
            rig.wall.now = slot + DAY
            rig.service.tick()
            await asyncio.gather(*rig.service._prechecks)
            assert [row[0] for row in rig.conn.execute("SELECT state FROM worker_tasks ORDER BY id")] == ["cancelled", "queued"]
        finally:
            await worker.aclose()
