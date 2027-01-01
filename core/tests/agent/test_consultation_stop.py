import asyncio
from types import SimpleNamespace

import pytest

from raphael_core.members.service import MembersService
from raphael_core.protocol import RpcError

from .test_narration import chat, send, typed, use
from .test_service import make_rig


@pytest.fixture
async def team(make_rig, conn, tmp_path):
    notices = []
    changes = []

    def notice(method, data):
        if method == "member.notice":
            notices.append(data["kind"])

    members = MembersService(conn, tmp_path, background=SimpleNamespace(), notify=notice)

    def changed(method, data):
        if method == "agent.turn" and not data.get("activity_only"):
            members.turn_arrived(data["turn_id"])
            changes.append((data["turn_id"], data["member_id"]))

    rig = make_rig(team=members, notify=changed)
    members.register(rig.rpc)
    rig.reader = members.store.create_member(name="Reader", role="Research").id
    rig.notices = notices
    rig.changes = changes
    yield rig
    await members.aclose()


async def consult(rig, client, replied):
    started, ended = asyncio.Event(), asyncio.Event()

    async def colleague(**kwargs):
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            ended.set()

    opening = [send("The first section is complete.")] if replied else []
    client.chats = [chat("", *opening, use("ask_member", dict(member="Reader", request="Check the conclusion"))), colleague]
    first = asyncio.create_task(typed(rig, "Review the report with Reader"))
    try:
        await asyncio.wait_for(started.wait(), 5)
        [parent] = await rig.turns()
        [handoff] = parent["handoffs"]
        assert handoff["state"] == "running" and rig.history.answered(parent["id"]) == replied
        rig.changes.clear()
        await rig.call("agent.history.stop", dict(session_id="live", turn_id=parent["id"], member_id=0))
        await asyncio.wait_for(ended.wait(), 5)
    finally:
        await asyncio.wait_for(asyncio.gather(first, return_exceptions=True), 5)
    assert (handoff["work_turn_id"], rig.reader) in rig.changes
    assert (parent["id"], 0) in rig.changes
    assert "finished" not in rig.notices
    if replied:
        [stopped] = await rig.turns()
        assert stopped["status"] == "cancelled"
        assert stopped["handoffs"][0]["state"] == "cancelled"
    else:
        assert rig.history.get(parent["id"]) is None
    return handoff["work_turn_id"]


async def rewind_reader(rig, client):
    client.chats = [chat("First answer."), chat("Second answer.")]
    earlier = await typed(rig, "First question", rig.reader)
    last = await typed(rig, "Second question", rig.reader)
    tail = rig.history.get(last["turn_id"])
    try:
        result = await rig.call("agent.history.rewind", dict(member_id=rig.reader, conversation_id=tail.conversation_id,
            turn_id=earlier["turn_id"], expected_last_turn_id=tail.id, expected_last_position=tail.read_id or tail.id))
        return result["draft"]["text"]
    except RpcError as error:
        return error.message


async def check_consultation(rig, client, replied):
    exchange_id = await consult(rig, client, replied)
    rewind = await rewind_reader(rig, client)
    exchange = rig.history.get(exchange_id)
    open_work = [h["state"] for t in await rig.turns() for h in t.get("handoffs", []) if h["state"] == "running"]
    assert (exchange.status, open_work, rewind) == ("cancelled", [], "First question")


async def test_stop_settles_the_consultation_after_an_intermediate_reply(team, client):
    await check_consultation(team, client, True)


async def test_stop_settles_the_consultation_before_an_intermediate_reply(team, client):
    await check_consultation(team, client, False)
