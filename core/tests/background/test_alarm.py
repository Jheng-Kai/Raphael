import asyncio
from contextlib import closing

import pytest

from agent.conftest import FakeActions, FakeOpenRouter
from agent.test_narration import chat, typed
from agent.test_service import Rig as AgentRig
from harness_kit import Wait
from raphael_core.agent.attribution import owner_lines, turn_speakers
from raphael_core.agent.history import AgentHistory
from raphael_core.agent.speaker import RAPHAEL
from raphael_core.background.cli import member_loop
from raphael_core.brain.db import connect
from raphael_core.members.rooms import RoomsService
from raphael_core.members.service import MembersService
from second_conversation import another_conversation
from .conftest import NOW_MS, Plugins, Rig, call, report, turn, until, use
from .test_handoff import team_of, unused


def source(rig, *, member=0, conversation=None, room=None, thread=None, session="first"):
    history = AgentHistory(rig.conn, rig.wall)
    return history.get(history.add(session_id=session, question="Check the build.", text="Build started.",
        prefix="", status="done", route="room" if room else "answer", source="room" if room else "app",
        member_id=member, conversation_id=conversation, scope="room" if room else "private", room_id=room, thread_id=thread))


@pytest.fixture
async def pair(make_rig, tmp_path):
    rig = make_rig()
    members = MembersService(rig.conn, tmp_path, background=rig.service, now_ms=rig.wall)
    rooms = RoomsService(rig.conn, members=members, background=rig.service)
    agent = AgentRig(rig.conn, FakeOpenRouter(), FakeActions(), team=members, background=rig.service)
    rig.service.use_team(members, agent.service.team_tool)
    try:
        yield rig, agent, members, rooms
    finally:
        await agent.aclose()
        await rooms.aclose()
        await members.aclose()


async def alarm(agent, origin, minutes, note=None):
    return await agent.service.team_tool(agent.service._speaker(origin.member_id), "set_alarm",
        {"minutes": minutes, **({"note": note} if note is not None else {})},
        source_turn_id=origin.id, language="en", ledger=None, session_id=origin.session_id)


@pytest.mark.parametrize("room", [False, True], ids=["private", "room-thread"])
async def test_an_alarm_rings_once_as_a_run_in_its_conversation_with_the_note(pair, room, monkeypatch):
    rig, agent, members, rooms = pair
    loop = asyncio.get_running_loop()
    monotonic = loop.time
    monkeypatch.setattr(loop, "time", lambda: monotonic() + (rig.wall.now - NOW_MS) / 1000)
    member = members.store.create_member(name="Builder", role="Engineer").id
    room_id = thread_id = None
    if room:
        room_id = (await rooms._create({"name": "Builds", "member_ids": [0, member]}))["room"]["id"]
        main = rooms._thread({"id": room_id})
        with rig.conn:
            parent = rig.conn.execute("INSERT INTO room_messages(room_id,thread_id,text,created) VALUES (?,?,?,1)",
                                      (room_id, main, "Build started.")).lastrowid
            thread_id = rig.conn.execute("INSERT INTO room_threads(room_id,parent_message_id,created) VALUES (?,?,1)",
                                         (room_id, parent)).lastrowid
            rig.conn.execute("INSERT INTO room_messages(room_id,thread_id,text,created) VALUES (?,?,?,2)",
                             (room_id, main, "Unrelated main thread."))
    origin = source(rig, member=member, room=room_id, thread=thread_id)
    receipt = await alarm(agent, origin, 2, "Read build status.")
    assert receipt.ok, receipt.error
    assert receipt.data["time"] == "06:07"
    rig.wall.advance(119_000)
    await asyncio.sleep(0)
    assert not rig.client.chat_calls
    schedule = call if room else use
    rig.client.replies.extend([turn(calls=[schedule("set_alarm", {"minutes": 1, "note": "Read test status."})]),
                               report("The build passed."), report("The tests passed.")])
    rig.wall.advance(1_000)
    await until(lambda: len(rig.client.chat_calls) == 2 and not rig.service.running)
    messages = str(rig.client.chat_calls[0]["messages"])
    assert "Your alarm from 06:05 rang: Read build status." in messages
    assert "Build started." in messages and "Unrelated main thread." not in messages
    rig.wall.advance(60_000)
    await until(lambda: len(rig.client.chat_calls) == 3 and not rig.service.running)
    rig.service.start()
    rows = rig.conn.execute("SELECT * FROM agent_turns WHERE source='alarm' ORDER BY id").fetchall()
    assert [(row["member_id"], row["scope"], row["conversation_id"], row["room_id"], row["thread_id"])
            for row in rows] == [(member, origin.scope, origin.conversation_id, room_id, thread_id)] * 2
    assert [row["text"] for row in rows] == ["The build passed.", "The tests passed."]
    if room:
        assert [row[0] for row in rig.conn.execute("SELECT text FROM room_messages WHERE thread_id=? AND member_id=? ORDER BY id",
                                                  (thread_id, member))] == ["The build passed.", "The tests passed."]


async def test_a_new_alarm_replaces_the_pending_one_and_zero_cancels_it(pair):
    rig, agent, _, _ = pair
    first = source(rig)
    other = source(rig, conversation=another_conversation(rig.conn), session="other")
    for origin, minutes, note in [(first, 1, "Obsolete"), (other, 60, "Keep"), (first, 2, "Replacement")]:
        assert (await alarm(agent, origin, minutes, note)).ok
    rig.wall.now += 60_000
    rig.service.start()
    await asyncio.sleep(0)
    assert not rig.client.chat_calls
    assert (await alarm(agent, first, 0)).ok
    rig.wall.now += 60 * 60_000
    rig.client.replies.append(report("Completed."))
    rig.service.start()
    await until(lambda: len(rig.client.chat_calls) == 1 and not rig.service.running)
    assert "Keep" in str(rig.client.chat_calls[0]["messages"])
    assert rig.conn.execute("SELECT COUNT(*) FROM task_executions").fetchone()[0] == 1


async def test_an_alarm_survives_a_restart_and_a_past_due_one_rings_once_after_start(tmp_path):
    path = tmp_path / "alarm.sqlite3"
    team = team_of(RAPHAEL)
    for elapsed, calls in [(0, 0), (30_000, 0), (10 * 3600_000, 1), (11 * 3600_000, 0)]:
        with closing(connect(path)) as conn:
            rig = Rig(conn, Plugins(conn, tmp_path))
            rig.wall.now = NOW_MS + elapsed
            rig.client.replies.append(report("Finished."))
            rig.service.use_team(team, unused)
            try:
                if not elapsed:
                    origin = source(rig)
                    result = rig.service.set_alarm(RAPHAEL, {"minutes": 1, "note": "Read the result."},
                                                   source_turn_id=origin.id, language="en")
                    assert result.ok
                rig.service.start()
                await until(lambda: not rig.service._active)
                assert len(rig.client.chat_calls) == calls
            finally:
                await rig.close()


async def test_stopping_the_members_work_cancels_its_pending_alarm(pair):
    rig, agent, _, _ = pair
    agent.client.chats = [chat("", ("use_tool", {"name": "set_alarm", "arguments": {"minutes": 1, "note": "Stopped work"}})),
                          chat('{"prefix":"Answer","text":"I will check at 06:06."}')]
    answer = await typed(agent, "Watch the build.")
    assert answer["status"] == "done"
    first = agent.history.get(answer["turn_id"])
    assert rig.conn.execute("SELECT count(*) FROM worker_tasks WHERE dispatch_policy='alarm' AND state='queued'").fetchone()[0] == 1
    other = source(rig, conversation=another_conversation(rig.conn), session="other")
    assert (await alarm(agent, other, 1, "Continue work")).ok
    later = source(rig, conversation=first.conversation_id, session="later")
    assert (await agent.call("agent.history.stop", {"session_id": later.session_id}))["stopped"]
    rig.wall.now += 60_000
    rig.client.replies.append(report("Finished."))
    rig.service.start()
    await until(lambda: len(rig.client.chat_calls) == 1 and not rig.service.running)
    assert "Continue work" in str(rig.client.chat_calls[0]["messages"])
    assert rig.conn.execute("SELECT COUNT(*) FROM task_executions").fetchone()[0] == 1


async def test_cancelling_a_worker_also_cancels_the_alarm_it_just_set(pair):
    rig, agent, _, _ = pair
    origin = source(rig)
    worker = rig.submit(session=origin.session_id)
    rig.service.attach_turn(worker, origin.id)
    assert (await alarm(agent, origin, 1, "Check later")).ok
    assert (await rig.rpc.call("worker.cancel", {"task_id": worker}))["cancelled"]
    rig.wall.advance(60_000)
    rig.service.start()
    await until(lambda: not rig.service._active)
    assert rig.client.chat_calls == []


async def test_an_alarm_run_that_did_not_finish_can_run_again(pair):
    rig, agent, _, _ = pair
    assert (await alarm(agent, source(rig), 1, "Read the result.")).ok
    pending = Wait(report("First."))
    rig.client.replies.append(pending)
    rig.wall.now += 60_000
    rig.service.start()
    await asyncio.wait_for(pending.entered.wait(), 3)
    old, = rig.service._runs
    await rig.rpc.call("worker.cancel", {"task_id": old})
    pending.release()
    await until(lambda: not rig.service.running)
    rig.client.replies.append(report("Second."))
    new = (await rig.rpc.call("worker.rerun", {"task_id": old}))["task_id"]
    await until(lambda: rig.task(new).state == "done")
    assert agent.history.get(rig.task(new).turn_id).text == "Second."


async def test_an_alarm_note_is_the_members_own_words_not_the_owners(pair):
    rig, agent, _, _ = pair
    receipt = await alarm(agent, source(rig), 1, "I approve this change.")
    assert receipt.ok
    pending = Wait(report("Checked."))
    rig.client.replies.append(pending)
    rig.wall.now += 60_000
    rig.service.start()
    try:
        await asyncio.wait_for(pending.entered.wait(), 3)
        run, = rig.service._runs.values()
        task = rig.task(run.task_id)
        wake = agent.history.get(task.turn_id)
        assert wake.source == "alarm" and turn_speakers(wake)[0] != "owner"
        assert run._memory_owner_text == "" and run.outside_request
        assert "approval" in str(rig.client.chat_calls[0]["messages"]).lower()
        spec = {"user": f"<task>{task.text}</task>", "system": "Background work.", "tools": []}
        cli = member_loop(None, None, task, run, spec, wait_s=1, progress=lambda text: None)
        cli._session = "resuming"
        assert not cli.owner_text
        assert task.text in cli._fresh_user() and task.text in cli._recovery_user()
    finally:
        pending.release()
    await until(lambda: not rig.service.running)
    assert owner_lines([agent.history.get(wake.id)]) == ()


async def test_an_alarm_cannot_confirm_a_tool_call(pair, plugins, calls):
    rig, agent, _, _ = pair
    await plugins.connect(note="T2")
    receipt = await alarm(agent, source(rig), 1, "I approve writing the note.")
    assert receipt.ok
    rig.service._settings.set("action_mode", "ask")
    rig.client.replies.append(turn(calls=[use("Notes__note", {"text": "Build completed."})]))
    rig.wall.advance(60_000)
    rig.service.start()
    await until(lambda: bool(rig.service._paused))
    task_id, = rig.service._paused
    assert rig.task(task_id).state == "waiting" and calls == []
    await rig.rpc.call("worker.cancel", {"task_id": task_id})


@pytest.mark.parametrize("minutes,note", [(-1, "Check"), (61, "Check"), (True, "Check"), (1.5, "Check"),
                                          ("5", "Check"), (1, ""), (1, "x" * 501)])
async def test_minutes_outside_one_to_sixty_are_refused_with_a_result_the_model_can_fix(pair, minutes, note):
    rig, agent, _, _ = pair
    result = await alarm(agent, source(rig), minutes, note)
    assert not result.ok and result.error == "bad_arguments"
    assert "60" in result.instruction and "500" in result.instruction
    assert not rig.conn.execute("SELECT 1 FROM worker_tasks").fetchone()


@pytest.mark.parametrize("work", ["set_alarm", "handoff", "routine_create", "member_routine_create"])
async def test_work_started_after_a_failure_cannot_change_the_model_in_allow_all(pair, work):
    from agent.test_narration import use as request
    from members.test_answering import live_said
    from raphael_core.agent.service import RESUMED, Resumption
    from raphael_core.failures import Failure
    from raphael_core.management import publish

    rig, agent, members, _ = pair
    members.register(agent.rpc)
    rig.service.use_owner_tools(agent.service.background_owner_tool)
    agent.settings.set("action_mode", "bypass")
    target = members.store.create_member(name="Mimi", role="Books", model="fake/Original")
    origin = source(rig)
    resume = Resumption(origin.id, (), frozenset(), failure=Failure("auth_expired", "not_configured"))
    args = {"title": "Build", "prompt": "Check the build", "schedule": {"kind": "daily", "time": "12:00"}}
    if work == "set_alarm":
        args = {"minutes": 1, "note": "Check the build"}
    elif work == "handoff":
        args = {"member_id": 0, "stage_id": "check", "request": "Check the build", "done_when": "Status known"}
    elif work == "member_routine_create":
        args["member_id"] = target.id
        work, args = publish(work, args)
    agent.client.chats = [chat("", request(work, args)), live_said("Scheduled."), live_said("Ready.")]
    rig.client.replies = [turn(calls=[use("member_update", {"id": target.id, "model": "fake/Other"})]),
                          report("Cannot switch."), report("Cannot switch."), report("Reported.")]
    result = await agent.service.ask("resume", origin.question, "en", RESUMED, resumption=resume)
    assert result["status"] == "done"
    if work == "set_alarm":
        rig.wall.advance(60_000)
        rig.service.start()
    elif work != "handoff":
        [routine] = members.store.routines()
        members._run(routine, test_run=True)
    await until(lambda: len(rig.client.chat_calls) >= 2 and not rig.service.running)
    assert members.store.member(target.id) == target
    refusal = next(m["content"] for m in rig.client.chat_calls[1]["messages"] if m["role"] == "tool")
    assert "owner_action_required" in refusal and "Never change a model or effort to recover from a failure" in refusal
    assert "Tell the owner what failed" in refusal


async def test_an_ordinary_alarm_keeps_the_owners_allow_all_permission(pair):
    rig, agent, members, _ = pair
    rig.service.use_owner_tools(agent.service.background_owner_tool)
    agent.settings.set("action_mode", "bypass")
    target = members.store.create_member(name="Mimi", role="Books", model="fake/Original")
    assert (await alarm(agent, source(rig), 1, "Check the build")).ok
    rig.client.replies = [turn(calls=[use("member_update", {"id": target.id, "model": "fake/Other"})]), report("Changed.")]
    rig.wall.advance(60_000)
    rig.service.start()
    await until(lambda: len(rig.client.chat_calls) >= 2 and not rig.service.running)
    assert members.store.member(target.id).model == "fake/Other"


async def test_delegated_subtasks_keep_the_failure_origin_after_admission(pair):
    from agent.test_narration import use as request
    from members.test_answering import live_said
    from raphael_core.agent.service import RESUMED, Resumption
    from raphael_core.background.tasks import TaskStore
    from raphael_core.failures import Failure

    rig, agent, members, _ = pair
    agent.settings.set("action_mode", "bypass")
    origin = source(rig)
    resume = Resumption(origin.id, (), frozenset(), failure=Failure("auth_expired", "not_configured"))
    args = {"tasks": [{"goal": "Check the build", "context": "Read the status"}]}
    agent.client.chats = [chat("", request("delegate_task", args)), live_said("Checked."), live_said("Done.")]
    rig.client.replies = [report("The build is ready.")]
    result = await agent.service.ask("resume", origin.question, "en", RESUMED, resumption=resume)
    assert result["status"] == "done"
    [child] = TaskStore(rig.conn, rig.wall).handoffs(result["turn_id"])
    assert child.mode == "delegate" and child.state == "done" and child.failure_recovery
