import asyncio
import sqlite3
from contextlib import closing
from dataclasses import replace

import pytest

from harness_kit import CrashPoint, InjectedCrash
from raphael_core.agent.owner_questions import OWNER
from raphael_core.brain.db import connect
from raphael_core.background.snapshot import take_snapshot
from raphael_core.agent.history import AgentHistory
from raphael_core.agent.tools import ToolResult

from .conftest import Plugins, Rig, call, report, turn, until


def test_background_offers_owner_cards_without_desktop_tools():
    snapshot = take_snapshot(None)
    names = set(snapshot.refs)
    assert {"find_app", "ask_owner", "connect_app", "connect_messaging", "request_secret", "email_draft", "show_page", "update_page", "routine_list", "routine_create"} <= names
    assert not (names | set(snapshot.work)) & {"computer", "open", "copy_text", "launch_app"}


@pytest.mark.parametrize("member", [False, True])
def test_every_worker_persona_can_discover_apps_and_wait_for_owner_sign_in(member):
    from raphael_core.agent.persona import worker_system_prompt, member_worker_system_prompt
    prompt = (member_worker_system_prompt(name="Reviewer", role="Review", instructions="Review reports",
              model_calls=100, tool_calls=100) if member else worker_system_prompt(model_calls=100, tool_calls=100))
    from raphael_core.agent.speaker import Speaker

    offered = take_snapshot(None, speaker=Speaker(id=int(member))).catalog()
    assert {"find_app", "connect_app", "ask_owner"} <= offered.keys()
    assert "connect_app" in offered["find_app"]["function"]["description"]
    assert "Only the owner signs in, even in full-permission mode" in offered["connect_app"]["function"]["description"]
    assert "You cannot ask the user anything" not in prompt


@pytest.mark.parametrize("routine", [False, True])
@pytest.mark.parametrize("answer", ["Tuesday", None])
async def test_question_wait_releases_slot_and_resumes_once(make_rig, routine, answer):
    rig = make_rig()
    assert hasattr(rig.service, "owner_questions")
    history = AgentHistory(rig.conn, rig.wall)
    turn_id = history.add(session_id="s1", question="Schedule it", route="routine" if routine else "delegate",
                          prefix="", text="", status="running", source="routine" if routine else "app")
    rig.client.replies = [turn("Which day?", [call("ask_owner", {"question": "Which day?", "options": ["Monday", "Tuesday"]}, "ask1")])]
    task_id = rig.service.submit(session_id="s1", text="Schedule it", language="en", model="fake/model", routine_id=1 if routine else None)
    rig.service.attach_turn(task_id, turn_id)
    if routine:
        from .test_members import ended
        rig.client.replies.append(report("Going on without a date."))
        task = await ended(rig, task_id)
        assert "Asking a question needs your approval" in task.full_report and "ask_owner" not in task.full_report
        assert not rig.service.owner_questions.for_turn(turn_id)
        return
    await until(lambda: rig.task(task_id).state == "waiting")
    await until(lambda: task_id not in rig.service._active)
    [question] = rig.service.owner_questions.for_turn(turn_id)
    assert question["task_id"] == task_id
    assert rig.task(task_id).continuation
    assert rig.service.waiting_members() == {0}
    rig.client.replies = [report("Other work done.")]
    rig.submit("Other work")
    await rig.wait_for_reports()
    rig.client.replies = [report("Answered." if answer else "Cancelled; no guess made.")]
    params = {"id": question["id"], "answer": answer}
    await rig.rpc.call("owner_questions.answer", params)
    await until(lambda: rig.task(task_id).state == "done")
    result = rig.client.chat_calls[-1]["messages"][-1]
    assert result["role"] == "tool" and result["tool_call_id"] == "ask1"
    assert (answer or "cancelled") in result["content"]
    count = len(rig.client.chat_calls)
    await rig.rpc.call("owner_questions.answer", params)
    assert len(rig.client.chat_calls) == count


async def test_restart_keeps_question_and_never_runs_until_answered(make_rig):
    rig = make_rig()
    assert hasattr(rig.service, "owner_questions")
    history = AgentHistory(rig.conn, rig.wall)
    origin = history.add(session_id="s1", question="Choose", route="delegate", prefix="", text="", status="running")
    rig.client.replies = [turn("Your choice?", [call("ask_owner", {"question": "Which?"}, "a")])]
    task_id = rig.submit()
    rig.service.attach_turn(task_id, origin)
    await until(lambda: rig.task(task_id).state == "waiting")
    await rig.service.aclose()
    restarted = make_rig()
    assert restarted.task(task_id).state == "waiting"
    restarted.service.recover_owner_waits()
    assert restarted.task(task_id).state == "waiting" and not restarted.client.chat_calls
    [question] = restarted.service.owner_questions.for_turn(origin)
    restarted.client.replies = [report("Continued after restart.")]
    await restarted.rpc.call("owner_questions.answer", {"id": question["id"], "answer": "Blue"})
    await restarted.wait_for_reports()
    assert "Blue" in restarted.client.chat_calls[-1]["messages"][-1]["content"]


async def test_answer_survives_clear_before_worker_dispatch(tmp_path, monkeypatch):
    path = tmp_path / "question.sqlite3"
    interrupted = tmp_path / "interrupted.sqlite3"
    crash = CrashPoint("before_worker_dispatch")
    with closing(connect(path)) as conn:
        rig = Rig(conn, Plugins(conn, tmp_path))
        try:
            origin = AgentHistory(conn, rig.wall).add(session_id="choice", question="Choose a date",
                route="delegate", prefix="", text="", status="running", source="app")
            rig.client.replies = [turn("Which date?", [call("ask_owner", {"question": "Which date?"}, "original-call")])]
            task_id = rig.submit(session="choice")
            rig.service.attach_turn(task_id, origin)
            await until(lambda: rig.task(task_id).state == "waiting" and task_id not in rig.service._active)
            [question] = rig.service.owner_questions.for_turn(origin)

            async def dispatch(*args):
                with closing(sqlite3.connect(interrupted)) as snapshot:
                    conn.backup(snapshot)
                crash("before_worker_dispatch")

            with monkeypatch.context() as fault:
                fault.setattr(rig.host, "run", dispatch)
                await rig.rpc.call("owner_questions.answer", {"id": question["id"], "answer": "Tuesday"})
                carrying = rig.service._active[task_id][0]
                with pytest.raises(InjectedCrash, match="before_worker_dispatch"):
                    await asyncio.wait_for(carrying, 3)
            assert len(rig.client.chat_calls) == 1

            with closing(connect(interrupted)) as reopened:
                restarted = Rig(reopened, Plugins(reopened, tmp_path))
                try:
                    restarted.client.replies = [report("Tuesday confirmed.")]
                    restarted.service.use_team(None, None)
                    await until(lambda: restarted.task(task_id).state in ("interrupted", "done"))
                    resumed = restarted.task(task_id)
                    assert (resumed.state, resumed.turn_id) == ("done", origin)
                    assert resumed.continuation is None
                    [request] = restarted.client.chat_calls
                    [answer] = [message for message in request["messages"] if message.get("role") == "tool"]
                    assert answer["tool_call_id"] == "original-call"
                    assert '"answer": "Tuesday"' in answer["content"]
                    await restarted.rpc.call("owner_questions.answer", {"id": question["id"], "answer": "Wednesday"})
                    assert len(restarted.client.chat_calls) == 1
                finally:
                    await restarted.close()
        finally:
            await rig.close()


@pytest.mark.parametrize("name", ["connect_app", "connect_messaging", "request_secret", "email_draft", "show_page"])
async def test_existing_background_card_waits_for_its_real_outcome(make_rig, name):
    rig = make_rig()
    assert hasattr(rig.service, "use_owner_tools")
    origin = AgentHistory(rig.conn, rig.wall).add(session_id="s1", question="Do it", route="delegate", prefix="", text="", status="running")
    shown = []

    async def owner_tool(task, tool, args):
        shown.append((task.turn_id, task.member_id, tool))
        return ToolResult(tool, True, {"owner_card": {"kind": tool, "id": "existing-card"}})

    rig.service.use_owner_tools(owner_tool)
    rig.client.replies = [turn("Please finish the card.", [call(name, {}, "card1")])]
    task_id = rig.submit()
    rig.service.attach_turn(task_id, origin)
    await until(lambda: rig.task(task_id).state == "waiting")
    assert shown == [(origin, 0, name)]
    [wait] = rig.service.owner_questions.for_turn(origin)
    rig.client.replies = [report("The owner finished.")]
    rig.service.owner_questions.settle(wait["id"], {"state": "completed"}, answerer=OWNER)
    await rig.wait_for_reports()
    assert "completed" in rig.client.chat_calls[-1]["messages"][-1]["content"]


async def test_room_consultation_never_reads_private_turns(make_rig):
    rig = make_rig()
    AgentHistory(rig.conn, rig.wall).add(session_id="private", question="A private fact", route="answer",
                                      prefix="", text="Private answer", status="done")
    rig.client.replies = [report("Finished.")]
    task_id = rig.submit()
    task = replace(rig.task(task_id), scope="room", mode="consult")
    assert rig.service._context(task) == []
    await rig.wait_for_reports()


async def test_private_lane_question_never_projects_into_the_room(make_rig):
    from .test_handoff import setup, args
    from raphael_core.agent.speaker import RAPHAEL
    rig = make_rig()
    target, source = setup(rig)
    rig.client.replies = [turn("A decision is needed.", [call("ask_owner", {"question": "Which day?"}, "room-q")])]
    accepted = rig.service.handoff(RAPHAEL, args(target, mode="consult"), source_turn_id=source.id, language="en")
    task_id = accepted.data["task_id"]
    await until(lambda: rig.task(task_id).state == "waiting")
    task = rig.task(task_id)
    row = rig.conn.execute("SELECT * FROM room_messages WHERE turn_id=?", (task.turn_id,)).fetchone()
    assert row is None
    assert task.scope == "private" and task.report_room_id == source.room_id
    [question] = rig.service.owner_questions.for_turn(task.turn_id)
    rig.client.replies = [report("Tuesday confirmed.")]
    await rig.rpc.call("owner_questions.answer", {"id": question["id"], "answer": "Tuesday"})
    await until(lambda: rig.task(task_id).state == "done")
    rows = rig.conn.execute("SELECT * FROM room_messages WHERE report_task_id=?", (task_id,)).fetchall()
    assert len(rows) == 1 and rows[0]["text"] == "Tuesday confirmed."
    assert rows[0]["turn_id"] == task.turn_id and rows[0]["kind"] == "report"


async def test_only_one_pending_question_and_stop_never_resumes_it(make_rig):
    rig = make_rig()
    origin = AgentHistory(rig.conn).add(session_id="s1", question="Choose", route="delegate", prefix="", text="", status="running")
    rig.client.replies = [turn("Choose.", [call("ask_owner", {"question": "Which?"}, "a")])]
    task_id = rig.submit()
    rig.service.attach_turn(task_id, origin)
    await until(lambda: rig.task(task_id).state == "waiting")
    [first] = rig.service.owner_questions.for_turn(origin)
    second = rig.service.owner_questions.open(rig.task(task_id), "ask_owner", {"question": "Another?"})
    assert second["id"] == first["id"]
    await rig.service._cancel({"task_id": task_id})
    assert rig.task(task_id).state == "cancelled"
    assert rig.service.owner_questions.get(first["id"])["state"] == "cancelled"
    await rig.rpc.call("owner_questions.answer", {"id": first["id"], "answer": "late"})
    assert rig.task(task_id).state == "cancelled" and len(rig.client.chat_calls) == 1


@pytest.mark.parametrize("remove", ["task", "turn"])
async def test_deleting_task_or_turn_removes_its_question_payload(make_rig, remove):
    rig = make_rig()
    origin = AgentHistory(rig.conn).add(session_id="s1", question="Choose", route="delegate", prefix="", text="", status="running")
    rig.client.replies = [turn("Choose.", [call("ask_owner", {"question": "Owner-only detail"}, "a")])]
    task_id = rig.submit()
    rig.service.attach_turn(task_id, origin)
    await until(lambda: rig.task(task_id).state == "waiting")
    [question] = rig.service.owner_questions.for_turn(origin)
    if remove == "task":
        rig.service._store.delete(task_id)
    else:
        AgentHistory(rig.conn).delete(origin)
    assert rig.service.owner_questions.get(question["id"]) is None


CARD = {"question": "What first?", "subtitle": "Pick the one that matters most.", "multiple": True, "skip": True,
        "options": ["Mail", {"label": "Calendar", "description": "Today and this week"}, "Notes"]}


async def test_restart_keeps_the_whole_card_and_the_chosen_list_reaches_the_resumed_task(make_rig):
    rig = make_rig()
    origin = AgentHistory(rig.conn, rig.wall).add(session_id="s1", question="Set me up", route="delegate", prefix="", text="", status="running")
    rig.client.replies = [turn("What first?", [call("ask_owner", CARD, "a")])]
    task_id = rig.submit()
    rig.service.attach_turn(task_id, origin)
    await until(lambda: rig.task(task_id).state == "waiting")
    [before] = rig.service.owner_questions.for_turn(origin)
    await rig.service.aclose()
    restarted = make_rig()
    restarted.service.recover_owner_waits()
    [after] = restarted.service.owner_questions.for_turn(origin)
    assert after == before
    assert (after["subtitle"], after["descriptions"], after["multiple"], after["skip"]) == (
        "Pick the one that matters most.", ["", "Today and this week", ""], True, True)
    restarted.client.replies = [report("Mail and notes first.")]
    await restarted.rpc.call("owner_questions.answer", {"id": after["id"], "answer": ["Mail", "Notes"]})
    await restarted.wait_for_reports()
    assert '"answer": ["Mail", "Notes"]' in restarted.client.chat_calls[-1]["messages"][-1]["content"]


@pytest.mark.parametrize("routine", [False, True])
async def test_a_background_question_accepts_skip_and_a_routine_skips_it_automatically(make_rig, routine):
    rig = make_rig()
    turn_id = AgentHistory(rig.conn, rig.wall).add(session_id="s1", question="Set me up", route="routine" if routine else "delegate",
        prefix="", text="", status="running", source="routine" if routine else "app")
    rig.client.replies = [turn("What first?", [call("ask_owner", CARD, "ask1")])]
    task_id = rig.service.submit(session_id="s1", text="Set me up", language="en", model="fake/model", routine_id=1 if routine else None)
    rig.service.attach_turn(task_id, turn_id)
    if routine:
        from .test_members import ended
        rig.client.replies.append(report("Going on without it."))
        task = await ended(rig, task_id)
        assert "approval" in task.full_report and not rig.service.owner_questions.for_turn(turn_id)
        return
    await until(lambda: rig.task(task_id).state == "waiting")
    [question] = rig.service.owner_questions.for_turn(turn_id)
    rig.client.replies = [report("Going on without it.")]
    await rig.rpc.call("owner_questions.answer", {"id": question["id"], "skip": True})
    await until(lambda: rig.task(task_id).state == "done")
    told = rig.client.chat_calls[-1]["messages"][-1]["content"]
    assert '"skipped": true' in told and rig.service.owner_questions.get(question["id"])["state"] == "answered"


@pytest.mark.parametrize("first", ["Tuesday", None])
async def test_page_answer_reports_whether_the_stored_result_matches(make_rig, first):
    rig = make_rig()
    origin = AgentHistory(rig.conn).add(session_id="page", question="Choose", route="delegate", prefix="", text="", status="running")

    async def page(task, tool, args):
        return ToolResult(tool, True, {"owner_card": {"kind": tool, "id": "calendar"}})

    rig.service.use_owner_tools(page)
    rig.client.replies = [turn("A date?", [call("show_page", {}, "page")])]
    task_id = rig.submit(session="page")
    rig.service.attach_turn(task_id, origin)
    await until(lambda: rig.task(task_id).state == "waiting")
    [question] = rig.service.owner_questions.for_turn(origin)
    rig.client.replies = [report("Finished.")]

    async def answer(words):
        return await rig.rpc.call("owner_questions.answer", {"id": question["id"], "answer": words})

    status = "answered" if first else "cancelled"
    assert await answer(first) == {"status": status, "accepted": True}
    assert await answer("Wednesday") == {"status": status, "accepted": False}
    assert await answer(" Tuesday " if first else None) == {"status": status, "accepted": True}
    assert rig.service.owner_questions.get(question["id"])["result"].get("answer") == first
    await rig.wait_for_reports()
