import json
from datetime import datetime

import pytest

from raphael_core.agent.gate import ToolGate
from raphael_core.agent.plugins import PluginResult
from raphael_core.members.events import LOOK_BACK_MS, OVERLAP_MS, POLL_MS

from .test_events import Connection

A_MINUTE, A_DAY = 60_000, 86_400_000


class Calendar(Connection):
    def __init__(self, wall):
        super().__init__()
        self.wall, self.items, self.since = wall, [], []

    def add(self, identifier):
        self.items.append({"id": identifier, "changed": self.wall.now})

    async def call(self, key, arguments, **scope):
        since = round(datetime.fromisoformat(arguments["updatedMin"]).timestamp() * 1000)
        self.since.append(since)
        return PluginResult(self.ok, None if self.ok else "network", json.dumps([item for item in self.items if item["changed"] >= since]))


@pytest.fixture
async def calendar(rig):
    hub = Calendar(rig.wall)
    rig.service.use_event_tools(ToolGate(hub, conn=rig.conn))
    event = {"tool": "mcp:srv-1/messages", "arguments": {}, "items": "", "id": "id", "since": {"arg": "updatedMin", "format": "iso"}}
    created = await rig.call("routines.create", {"member_id": 0, "title": "New events", "prompt": "Prepare for it",
                                                 "when": {"app": "srv-1", "event": event, "filter": {"field": "", "equals": ""}}})
    await rig.service.poll_events()
    return hub, created["routine"]["id"]


def started(rig):
    return [task["text"].count("\"id\": ") and json.loads(task["text"][task["text"].index("{"):task["text"].rindex("}") + 1])["id"] for task in rig.background.submitted]


@pytest.mark.parametrize("failures", [0, 1, 2, 5])
async def test_an_event_made_during_an_outage_starts_the_routine_once_when_the_app_answers_again(rig, calendar, failures):
    hub, routine = calendar
    before = rig.wall.now
    rig.wall.now += A_MINUTE
    hub.add("made-meanwhile")
    hub.ok = False
    for _ in range(failures):
        rig.wall.now = max(rig.wall.now + POLL_MS, rig.service.store.routine(routine).next_run_ms or 0)
        await rig.service.poll_events()
    assert rig.service.store.routine(routine).poll_failures == failures and started(rig) == []
    hub.ok = True
    for _ in range(3):
        rig.wall.now = max(rig.wall.now + POLL_MS, rig.service.store.routine(routine).next_run_ms)
        await rig.service.poll_events()
    assert started(rig) == ["made-meanwhile"]
    assert hub.since[failures + 1] == before - OVERLAP_MS
    assert rig.service.store.routine(routine).last_checked_ms == rig.wall.now


async def test_after_a_long_absence_it_looks_back_no_further_than_the_calendar_answers(rig, calendar):
    hub, _ = calendar
    rig.wall.now += 20 * A_DAY
    await rig.service.poll_events()
    assert hub.since[-1] == rig.wall.now - LOOK_BACK_MS
