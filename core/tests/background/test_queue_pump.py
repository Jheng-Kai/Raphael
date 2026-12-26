import asyncio
from dataclasses import replace

import pytest

from raphael_core.agent.history import AgentHistory
from raphael_core.background import service as service_module
from raphael_core.background.tasks import Question, TaskStore
from raphael_core.members.store import MemberStore
from .conftest import NOW_MS, Rig, report, until
from .test_handoff import args, setup, team_of, unused

HOUR_MS = 60 * 60 * 1000
JOB = "The completed review documents the design, verified behavior and remaining acceptance boundaries. " * 5


def own_work(rig, target, *, stage="own-work", asked="Do the long job."):
    history = AgentHistory(rig.conn, rig.wall)
    source = history.get(history.add(session_id=f"turn-{stage}", question=asked, route="answer", prefix="", text="",
                                     status="running", member_id=target.id))
    receipt = rig.service.handoff(target, args(target, stage_id=stage, request=asked), source_turn_id=source.id, language="en")
    assert receipt.ok, receipt.error
    history.resolve(source.id, prefix="", text="On it.", status="done")
    rig.service.settle_asker(source.id, answered=True)
    child = rig.task(receipt.data["task_id"])
    parent = rig.task(child.parent_task_id)
    assert (parent.state, child.state) == ("waiting", "queued")
    return parent.id, child.id


def left_by_the_last_run(conn, plugins, monkeypatch, *, queued_at_ms=NOW_MS, stages=("own-work",)):
    first = Rig(conn, plugins)
    monkeypatch.setattr(first.service, "_ensure_pump", lambda: None)
    first.wall.now = queued_at_ms
    target, _ = setup(first, room=False)
    ids = [own_work(first, target, stage=stage) for stage in stages]
    return target, ids


def restart(conn, plugins, target):
    nowhere = asyncio.new_event_loop()
    asyncio.set_event_loop(nowhere)
    try:
        second = Rig(conn, plugins)
        second.service.use_team(team_of(target), unused)
        return second, nowhere
    except BaseException:
        asyncio.set_event_loop(None)
        nowhere.close()
        raise


def test_start_up_parks_nothing_on_a_loop_that_never_runs(conn, plugins, monkeypatch):
    target, [(parent, child)] = left_by_the_last_run(conn, plugins, monkeypatch)
    second, nowhere = restart(conn, plugins, target)
    try:
        assert not second.service._active
        assert list(second.service._queue) == [child]
        assert second.task(child).state == "queued"
    finally:
        asyncio.set_event_loop(None)
        nowhere.close()

    async def go():
        second.client.replies.extend([report(JOB), report(JOB)])
        second.service.start()
        await until(lambda: second.task(parent).state == "done")
        assert second.task(child).state == "done" and not second.service._active
        second.client.replies.extend([report(JOB), report(JOB)])
        again_parent, again_child = own_work_started(second, target, "again")
        await until(lambda: second.task(again_parent).state == "done" and second.task(again_child).state == "done")
        await until(lambda: not second.service._active)
        await second.close()

    asyncio.run(go())


def test_work_queued_before_the_loop_runs_one_after_the_other_for_one_member(conn, plugins, monkeypatch):
    target, ids = left_by_the_last_run(conn, plugins, monkeypatch, stages=("one", "two"))
    second, nowhere = restart(conn, plugins, target)
    try:
        assert not second.service._active
    finally:
        asyncio.set_event_loop(None)
        nowhere.close()

    async def go():
        second.client.replies.extend([report(JOB)] * 8)
        second.service.start()
        await until(lambda: all(second.task(i).state == "done" for pair in ids for i in pair), timeout=10)
        await until(lambda: not second.service._active)
        await second.close()

    asyncio.run(go())


@pytest.mark.parametrize("waited_ms,kept", [(10 * 60 * 1000, True), (3 * HOUR_MS, False)])
def test_a_hand_off_that_waited_for_hours_ends_with_its_reason_and_wakes_its_parent(conn, plugins, monkeypatch, waited_ms, kept):
    target, [(parent, child)] = left_by_the_last_run(conn, plugins, monkeypatch, queued_at_ms=NOW_MS - waited_ms)
    second, nowhere = restart(conn, plugins, target)
    try:
        assert (second.task(child).state == "queued") is kept
    finally:
        asyncio.set_event_loop(None)
        nowhere.close()

    async def go():
        second.client.replies.extend([report(JOB), report(JOB)] if kept else [report(JOB)])
        second.service.start()
        await until(lambda: second.task(parent).state == "done")
        ended = second.task(child)
        if kept:
            assert ended.state == "done"
        else:
            assert ended.state == "interrupted" and ended.reason == "stale_queue"
            assert ended.finished_at_ms is not None and ended.report_text == "" and ended.announced == 1
            turn = second.conn.execute("SELECT status, text FROM agent_turns WHERE id=?", (ended.turn_id,)).fetchone()
            assert (turn[0], turn[1]) == ("cancelled", "")
            assert second.conn.execute("SELECT state FROM task_stage_owners WHERE owner_task_id=?", (child,)).fetchone()[0] == "blocked"
            assert len(second.client.chat_calls) == 1
        await until(lambda: not second.service._active)
        assert not second.service._queue
        await second.close()

    asyncio.run(go())


async def test_own_work_and_routines_keep_their_order_beside_steps_and_results(make_rig):
    rig = make_rig()
    rig.client.replies.extend([report(JOB)] * 5)

    def submit(session, routine=None):
        return rig.service.submit(session_id=session, text="Prepare the review", language="en", model="fake/model", routine_id=routine)

    step = submit("proactive:1:1:1:0")
    own = submit("own")
    routine = submit("routine:1", 1)
    another = submit("routine:2", 2)
    result = submit("proactive:2:report:0")
    assert set(rig.service._active) == {step, own, result}
    assert list(rig.service._queue) == [routine, another]
    await until(lambda: rig.task(another).state == "done")
    assert all(rig.task(identifier).state == "done" for identifier in (step, own, routine, result))


async def test_waiting_turns_hold_no_place_their_children_need(make_rig):
    rig = make_rig()
    first, _ = setup(rig, room=False)
    people = [first]
    for name in ("Editor", "Designer", "Analyst"):
        member = MemberStore(rig.conn).create_member(name=name, role=name)
        people.append(replace(first, id=member.id, name=name))
    rig.service.use_team(team_of(*people), unused)
    rig.client.replies.extend([report(JOB)] * 12)
    parents = []
    for person in people[:3]:
        parents.append(own_work_started(rig, person))
    plain = rig.service.submit(session_id="plain", text="A short question.", language="en", model="fake/model",
                               member_id=people[3].id)
    await until(lambda: all(rig.task(i).state == "done" for pair in parents for i in pair) and rig.task(plain).state == "done",
                timeout=10)
    await until(lambda: not rig.service._active)
    assert not rig.service._queue


def own_work_started(rig, target, stage=None):
    stage = stage or f"own-{target.id}"
    history = AgentHistory(rig.conn, rig.wall)
    source = history.get(history.add(session_id=f"turn-{stage}-{target.id}", question="Long job.", route="answer", prefix="",
                                     text="", status="running", member_id=target.id))
    receipt = rig.service.handoff(target, args(target, stage_id=stage, request="Long job."),
                                  source_turn_id=source.id, language="en")
    assert receipt.ok, receipt.error
    history.resolve(source.id, prefix="", text="On it.", status="done")
    rig.service.settle_asker(source.id, answered=True)
    child = rig.task(receipt.data["task_id"])
    return child.parent_task_id, child.id


async def test_a_pump_asked_before_any_loop_runs_does_not_start_anything(make_rig, monkeypatch):
    rig = make_rig()
    first, _ = setup(rig, room=False)
    with monkeypatch.context() as held:
        held.setattr(rig.service, "_ensure_pump", lambda: None)
        parent, child = own_work(rig, first)

    def no_loop():
        raise RuntimeError("no running event loop")

    with monkeypatch.context() as nowhere:
        nowhere.setattr(service_module.asyncio, "get_running_loop", no_loop)
        rig.service._ensure_pump()
        assert not rig.service._active and list(rig.service._queue) == [child]
    rig.client.replies.extend([report(JOB), report(JOB)])
    rig.service.start()
    await until(lambda: rig.task(parent).state == "done")


async def test_stop_ends_a_queued_task_that_nothing_carries_and_its_parent_hears(make_rig, monkeypatch):
    rig = make_rig()
    first, _ = setup(rig, room=False)
    with monkeypatch.context() as held:
        held.setattr(rig.service, "_ensure_pump", lambda: None)
        parent, child = own_work(rig, first)
    rig.service._queue.remove(child)
    assert child not in rig.service._active and child not in rig.service._queue
    rig.client.replies.extend([report(JOB)])
    assert (await rig.service._cancel({"task_id": child}))["cancelled"] is True
    assert rig.task(child).state == "cancelled"
    await until(lambda: rig.task(parent).state == "done")
    assert rig.conn.execute("SELECT status FROM agent_turns WHERE id=?", (rig.task(child).turn_id,)).fetchone()[0] == "cancelled"
    await until(lambda: not rig.service._active)
    await rig.close()


@pytest.mark.parametrize("left", ["running", "waiting for a yes"])
def test_a_child_the_restart_cut_off_wakes_its_waiting_parent_once(conn, plugins, monkeypatch, left):
    target, [(parent, child)] = left_by_the_last_run(conn, plugins, monkeypatch)
    with conn:
        conn.execute("UPDATE worker_tasks SET state=?, started_at_ms=? WHERE id=?",
                     ("running" if left == "running" else "waiting", NOW_MS, child))
    if left != "running":
        TaskStore(conn, lambda: NOW_MS).add_question(Question(id="q-left", task_id=child, member_id=target.id, prefix="", text="May I?",
                                                tier="T2", created_at_ms=NOW_MS, expires_at_ms=NOW_MS + HOUR_MS,
                                                remaining_s=60.0, state="waiting"))
    second, nowhere = restart(conn, plugins, target)
    try:
        ended = second.task(child)
        assert ended.state == "interrupted" and ended.reason == "restart" and ended.report_text
        assert second.task(parent).state == "queued" and list(second.service._queue) == [parent]
        if left != "running":
            assert second.service._store.question("q-left").state == "cancelled"
    finally:
        asyncio.set_event_loop(None)
        nowhere.close()

    async def go():
        second.client.replies.extend([report(JOB)])
        second.service.start()
        await until(lambda: second.task(parent).state == "done")
        await until(lambda: not second.service._active)
        assert len(second.client.chat_calls) == 1
        assert not second.service._queue and not second.service._store.resume_from_inbox(parent)
        assert conn.execute("SELECT COUNT(*) FROM task_inbox WHERE parent_task_id=? AND consumed_at_ms IS NOT NULL",
                            (parent,)).fetchone()[0] == 1
        await second.close()

    asyncio.run(go())
