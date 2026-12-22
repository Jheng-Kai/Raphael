import asyncio

import pytest

from harness_kit import Wait
from raphael_core.background import run as run_module
from raphael_core.brain.openrouter import OpenRouterError
from .conftest import call, report, turn, until
from .test_room_meeting import meeting  # noqa: F401


class HeldRetry:
    def __init__(self):
        self.entered, self.released = asyncio.Event(), asyncio.Event()

    def __getattr__(self, name):
        return getattr(asyncio, name)

    async def sleep(self, seconds):
        self.entered.set()
        await self.released.wait()


async def requests_after(meeting, monkeypatch, method, *, outage):
    rig, _, rooms, room, alice = meeting
    if outage:
        held = HeldRetry()
        monkeypatch.setattr(run_module, "asyncio", held)
        rig.client.replies.append(OpenRouterError(503, "server", "Service unavailable"))
        entered, release = held.entered, held.released.set
    else:
        answering = Wait(turn(calls=[call("work_status", {})]))
        rig.client.replies.append(answering)
        entered, release = answering.entered, answering.release
    rig.client.replies.append(report("The plan is ready.", cost=0.25))
    await rig.rpc.call("rooms.send", {"room_id": room["id"], "text": "@Alice write the plan", "request_id": "plan", "ui_language": "en"})
    await asyncio.wait_for(entered.wait(), 5)
    [(task, (carrying, member))] = rig.service._active.items()
    assert len(rig.client.chat_calls) == 1 and rig.task(task).member_id == alice.id
    if method:
        await rig.rpc.call(method, {"room_id": room["id"]})
    release()
    await asyncio.wait({carrying}, timeout=5)
    assert carrying.done()
    spent = rig.conn.execute("SELECT COALESCE(SUM(cost_usd),0) FROM spend WHERE cost_usd >= 0.25").fetchone()[0]
    return len(rig.client.chat_calls), spent


@pytest.mark.parametrize("outage", [True, False], ids=["outage", "answering"])
async def test_a_deleted_room_starts_no_more_paid_requests(meeting, monkeypatch, outage):
    assert await requests_after(meeting, monkeypatch, "rooms.delete", outage=outage) == (1, 0)


@pytest.mark.parametrize("outage", [True, False], ids=["outage", "answering"])
async def test_a_stopped_room_starts_no_more_paid_requests(meeting, monkeypatch, outage):
    assert await requests_after(meeting, monkeypatch, "rooms.stop", outage=outage) == (1, 0)


@pytest.mark.parametrize("outage", [True, False], ids=["outage", "answering"])
async def test_a_kept_room_gets_its_answer(meeting, monkeypatch, outage):
    assert await requests_after(meeting, monkeypatch, None, outage=outage) == (2, 0.25)
    rig, _, rooms, room, alice = meeting
    messages = (await rig.rpc.call("rooms.messages", {"room_id": room["id"]}))["messages"]
    assert messages[-1]["text"] == "The plan is ready."
