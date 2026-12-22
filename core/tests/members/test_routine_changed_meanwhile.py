import asyncio
from datetime import datetime, timedelta

import pytest

from raphael_core.agent.plugins import PluginResult

from .test_routine_precheck import make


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
