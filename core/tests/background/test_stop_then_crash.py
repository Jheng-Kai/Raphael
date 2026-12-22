import asyncio
import sqlite3
from contextlib import closing

import pytest

from harness_kit import Wait
from raphael_core.background.tasks import TaskStore
from raphael_core.brain.db import connect
from .conftest import Plugins, Rig, report, until
from .test_alarm import pair  # noqa: F401


async def tray(rig, agent, task):
    return await rig.rpc.call("worker.cancel", {})


async def task_line(rig, agent, task):
    return await rig.rpc.call("worker.cancel", {"task_id": task})


async def composer(rig, agent, task):
    return await agent.call("agent.history.stop", {"session_id": "s1", "member_id": 0})


async def after_a_crash(pair, tmp_path, stop, *, settled=False):
    rig, agent, _, _ = pair
    working = Wait(report("Compared."))
    rig.client.replies.append(working)
    task = rig.submit("Compare the offers")
    rig.service.attach_turn(task, agent.history.add(session_id="s1", question="Compare the offers", route="delegate", prefix="",
                                                    text="", status="running", source="app"))
    await asyncio.wait_for(working.entered.wait(), 5)
    carrying = rig.service._active[task][0]
    answer = await stop(rig, agent, task)
    assert answer.get("cancelled") or answer.get("stopped")
    if settled:
        await asyncio.wait({carrying}, timeout=5)
    path = tmp_path / "at-the-crash.sqlite3"
    with closing(sqlite3.connect(path)) as disk:
        rig.conn.backup(disk)
    with closing(connect(path, reconcile_spend=True)) as conn:
        later = Rig(conn, Plugins(conn, tmp_path))
        later.client.replies.append(report("Compared again."))
        try:
            later.service.start()
            await until(lambda: not later.service._active and not later.service._queue)
            tasks = conn.execute("SELECT state FROM worker_tasks ORDER BY id").fetchall()
            return [row[0] for row in tasks], len(later.client.chat_calls)
        finally:
            await later.close()


@pytest.mark.parametrize("stop", [tray, task_line])
async def test_work_stopped_just_before_a_crash_does_not_start_again(pair, tmp_path, stop):
    assert await after_a_crash(pair, tmp_path, stop) == (["cancelled"], 0)


async def test_work_stopped_in_the_composer_just_before_a_crash_does_not_start_again(pair, tmp_path):
    assert await after_a_crash(pair, tmp_path, composer) == (["cancelled"], 0)


async def test_work_whose_stop_had_ended_before_the_crash_does_not_start_again(pair, tmp_path):
    assert await after_a_crash(pair, tmp_path, tray, settled=True) == (["cancelled"], 0)


async def test_a_room_marks_all_its_work_stopped_before_it_waits_for_any(conn, tmp_path):
    rig = Rig(conn, Plugins(conn, tmp_path))
    try:
        working = Wait(report("Compared."))
        rig.client.replies.append(working)
        first = rig.submit("Compare the offers")
        await asyncio.wait_for(working.entered.wait(), 5)
        second = TaskStore(conn).create(session_id="s2", text="Write the summary", language="en")
        with conn:
            conn.execute("UPDATE worker_tasks SET room_id=7")
        marked = []
        hub = rig.gate.plugins
        hub.stop_task = lambda task: marked.append([row[0] for row in conn.execute("SELECT reason FROM worker_tasks ORDER BY id")]) or asyncio.sleep(0)
        await rig.service.cancel_room(7)
        assert first != second and marked[0] == ["stopping", "stopping"]
    finally:
        await rig.close()
