import asyncio

import pytest

from raphael_core.agent.speaker import RAPHAEL

from .conftest import call, report, turn
from .test_alarm import pair
from .test_handoff import WRITTEN_REPORT, args


@pytest.mark.parametrize("intervening", [False, True])
async def test_answer_reaches_both_sides_of_a_handoff_after_a_question(pair, intervening):
    rig, agent, members, _ = pair
    members.register(rig.rpc)
    writer = members.store.create_member(name="Writer", role="Editor")
    source = agent.seed("Have Writer check the date", "", status="running")
    rig.client.replies = [turn(calls=[call("ask_owner", {"question": "Which day?"})])]
    accepted = rig.service.handoff(RAPHAEL, args(writer, request="Check the date"),
                                   source_turn_id=source, language="en")
    task = accepted.data["task_id"]
    original = rig.task(task).turn_id
    exchange = rig.service._store.exchange_turn_id(task)
    await asyncio.wait_for(rig.service._active[task][0], 5)
    [question] = rig.service.owner_questions.for_turn(original)
    if intervening:
        routine = (await rig.rpc.call("routines.create", {"member_id": writer.id, "title": "Daily",
            "prompt": "Summarize the news", "schedule": {"kind": "every", "hours": 1}}))["routine"]
        rig.client.replies.append(report("News summary."))
        rig.wall.now = routine["next_run"]
        assert members.tick() == [routine["id"]]
        [daily] = rig.service._active
        await asyncio.wait_for(rig.service._active[daily][0], 5)
        assert rig.task(daily).state == "done"
    rig.client.replies.append(report(WRITTEN_REPORT + "\n<handback>Tuesday is confirmed.</handback>"))
    await rig.rpc.call("owner_questions.answer", {"id": question["id"], "answer": "Tuesday"})
    await asyncio.wait_for(rig.service._active[task][0], 5)
    assert rig.task(task).state == "done" and (rig.task(task).turn_id != original) == intervening, rig.task(task).reason
    assert rig.conn.execute("SELECT disposition FROM task_outbox WHERE task_id=? AND type='result'", (task,)).fetchone()[0] == "delivered"
    received = next(t for t in await agent.turns(member_id=writer.id) if t["id"] == exchange)
    sent = next(t for t in await agent.turns(member_id=0) if t["id"] == source)
    states = [(h["mode"], h["state"]) for h in sent["handoffs"]]
    assert (received["status"], received["text"], states) == ("done", "Tuesday is confirmed.", [("work", "done")])
    work = rig.service._history.get(rig.task(task).turn_id)
    assert rig.service._store.exchange_turn_id(task) == exchange
    if intervening:
        assert rig.service._history.get(original).status != "running"
        position = rig.conn.execute("SELECT turn_id,after_turn_id,after_message_seq FROM owner_questions WHERE id=?",
                                    (question["id"],)).fetchone()
        assert tuple(position) == (work.id, work.id, -1)
    assert (work.source_turn_id, work.peer_id) == (source, RAPHAEL.id)
