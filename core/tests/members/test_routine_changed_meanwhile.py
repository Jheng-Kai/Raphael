import asyncio
from datetime import datetime, timedelta

import pytest

from raphael_core.agent.history import AgentHistory
from raphael_core.agent.plugins import PluginResult

from .test_routine_precheck import make
from .test_routines import ONCE


async def changed_while_it_looks(rig, change, *, answers):
    hub, routine = await make(rig)
    looking, go_on = asyncio.Event(), asyncio.Event()
    read = hub.call

    async def slow(key, arguments, **scope):
        looking.set()
        await go_on.wait()
        return await read(key, arguments, **scope) if answers else PluginResult(False, "network", "")

    hub.call = slow
    rig.wall.now = rig.service.store.routine(routine["id"]).next_run_ms
    rig.service.tick()
    await asyncio.wait_for(looking.wait(), 5)
    await rig.call("routines.update", {"id": routine["id"], **change(rig)})
    go_on.set()
    await asyncio.gather(*rig.service._prechecks)
    return routine["id"], len(rig.background.submitted)


def once_in_two_hours(rig):
    later = datetime.fromtimestamp(rig.wall.now / 1000, rig.service._tz) + timedelta(hours=2)
    return {"prompt": "Send the announcement", "schedule": {"kind": "once", "start_date": f"{later:%Y-%m-%d}", "time": f"{later:%H:%M}"}}


@pytest.mark.parametrize("answers", [True, False], ids=["the app answers", "the app cannot be read"])
@pytest.mark.parametrize("change", [once_in_two_hours, lambda rig: {"schedule": {"kind": "daily", "time": "23:30"}}], ids=["once, later", "daily, later"])
async def test_a_routine_moved_to_another_time_while_it_looks_does_not_run_at_the_old_one(rig, change, answers):
    routine, at_the_old_time = await changed_while_it_looks(rig, change, answers=answers)
    assert at_the_old_time == 0
    rig.wall.now = rig.service.store.routine(routine).next_run_ms
    rig.service.tick()
    await asyncio.gather(*rig.service._prechecks)
    assert len(rig.background.submitted) == 1


async def test_new_words_for_the_same_time_are_the_ones_it_runs_with(rig):
    _, at_the_time = await changed_while_it_looks(rig, lambda rig: {"prompt": "Look at old mail"}, answers=True)
    assert at_the_time == 1 and rig.background.submitted[0]["text"] == "Look at old mail"


@pytest.mark.parametrize("move", [False, True], ids=["same time", "new time"])
async def test_a_one_time_routine_paused_during_its_check_runs_once_when_enabled_again(rig, move):
    hub, routine = await make(rig, schedule=ONCE)
    read = hub.call

    async def pause(*args, **kwargs):
        await rig.call("routines.update", {"id": routine["id"], "enabled": False})
        return await read(*args, **kwargs)

    hub.call = pause
    rig.wall.now = routine["next_run"]
    assert rig.service.tick() == [routine["id"]]
    await asyncio.gather(*rig.service._prechecks)
    assert not rig.background.submitted
    hub.call = read
    rig.wall.now += 30_000
    params = {"id": routine["id"], "enabled": True}
    if move:
        params["schedule"] = {**ONCE, "time": "09:01"}
    enabled = (await rig.call("routines.update", params))["routine"]
    assert enabled["enabled"]
    if move:
        assert rig.service.tick() == []
    rig.wall.now = max(rig.wall.now, enabled["next_run"])
    for _ in range(2):
        rig.service.tick()
        await asyncio.gather(*rig.service._prechecks)
    [(task, turn)] = rig.background.attached
    assert len(rig.background.submitted) == 1
    rig.background.store.start(task)
    rig.background.store.finish(task, "done", prefix="", text="Sent.", detail=None, reason=None)
    AgentHistory(rig.conn).resolve(turn, prefix="", text="Sent.", status="done")
    rig.service.turn_arrived(turn)
    assert not (await rig.call("routines.list"))["routines"]


async def test_switching_a_one_time_routine_back_on_does_not_repeat_a_started_run(rig):
    _, routine = await make(rig, schedule=ONCE)
    rig.wall.now = routine["next_run"]
    assert rig.service.tick() == [routine["id"]]
    await asyncio.gather(*rig.service._prechecks)
    for enabled in (False, True):
        await rig.call("routines.update", {"id": routine["id"], "enabled": enabled})
    assert rig.service.tick() == []
    assert len(rig.background.submitted) == 1
    [run] = (await rig.call("routines.runs", {"routine_id": routine["id"]}))["runs"]
    assert run["scheduled"] == routine["next_run"]
