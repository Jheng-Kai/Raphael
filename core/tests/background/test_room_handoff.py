import asyncio

from harness_kit import Wait
from raphael_core.agent.speaker import RAPHAEL
from members.test_exchanges import send, team

from .conftest import call, report, turn
from .test_alarm import pair
from .test_handoff import WRITTEN_REPORT, args, colleague, setup


async def test_a_speaker_removed_during_a_reply_cannot_hand_on_room_work(pair):
    rig, _, members, rooms = pair
    members.register(rig.rpc)
    rooms.register(rig.rpc)
    rig.call = rig.rpc.call
    room, (alice, bob) = await team(rig)
    pending = Wait(turn(calls=[call("handoff", args(members.speaker(bob)))]))
    rig.client.replies = [pending, report("No assignment was made."), report(WRITTEN_REPORT)]
    await send(rig, room, "@Alice ask Bob to prepare the report")
    await asyncio.wait_for(pending.entered.wait(), 5)
    [speech] = rig.service._active
    try:
        updated = await rig.call("rooms.update", {"room_id": room["id"], "member_ids": [rig.lead, bob]})
        assert alice not in updated["room"]["member_ids"]
    finally:
        pending.release()
    await asyncio.wait_for(rig.service._active[speech][0], 5)
    await asyncio.gather(*(job for job, _ in rig.service._active.values()))
    [step] = [s for s in rig.steps(speech) if s.tool == "handoff"]
    assert step.outcome != "ok"
    assert not rig.conn.execute("SELECT 1 FROM worker_tasks WHERE mode='work'").fetchone()


async def test_a_removed_member_cannot_pass_on_private_work_from_the_room(make_rig, monkeypatch):
    rig = make_rig()
    writer, source = setup(rig)
    editor = colleague(rig, source, writer, "Editor")
    monkeypatch.setattr(rig.service, "_ensure_pump", lambda: None)
    first = rig.service.handoff(RAPHAEL, args(editor), source_turn_id=source.id, language="en")
    assert first.ok
    with rig.conn:
        rig.conn.execute("DELETE FROM room_members WHERE room_id=? AND member_id=?", (source.room_id, editor.id))
    result = rig.service.handoff(editor, args(writer, stage_id="write"), source_turn_id=first.data["work_turn_id"], language="en")
    assert not result.ok and result.error == "member_removed_from_room"
    assert not rig.service._store.handoffs(first.data["work_turn_id"])
