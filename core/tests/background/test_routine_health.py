import json

import pytest

from raphael_core.agent.history import AgentHistory
from raphael_core.agent.policy import Tier
from raphael_core.agent.team_admin import TEAM_READS
from raphael_core.agent.tools import ToolResult
from raphael_core.background.routine_outcome import REFUSED_KINDS, failure
from raphael_core.background.snapshot import _native_tool, take_snapshot
from raphael_core.management import READS

from .conftest import call, report, turn, use
from .test_members import Team, ended


def routine_run(rig, text="Check the team", *, member_id=0, routine_id=1):
    return rig.service.submit(session_id=f"routine:{routine_id}", text=text, language="en", model="fake/model",
                              member_id=member_id, routine_id=routine_id)


def test_a_routines_run_lists_the_team_reads_and_other_background_work_finds_them():
    routine = take_snapshot(None, routine=True)
    assert TEAM_READS <= set(routine.refs) and TEAM_READS <= routine.listed()
    other = take_snapshot(None)
    assert not TEAM_READS & set(other.refs) and TEAM_READS <= set(other.work)


def test_a_routine_has_every_read_only_tool_its_member_has_in_the_conversation():
    conversation = take_snapshot(None, interactive=True, memory=True, max_tier=Tier.T3)
    routine = take_snapshot(None, routine=True, memory=True, background_management=True)

    def reads(snapshot):
        names = set(snapshot.refs) | set(snapshot.work) | set(snapshot.management)
        return {name for name in names if name in READS or name in snapshot.refs and snapshot.refs[name].tier == Tier.T0
                or name in snapshot.work and _native_tool(name).tier == Tier.T0}

    needs_the_owner_at_the_screen = {"show", "computer", "task_plan"}
    assert reads(conversation) - needs_the_owner_at_the_screen <= reads(routine) | set(routine.refs)


async def test_a_routine_calls_the_team_reads_through_the_owner_tools(make_rig, conn):
    rig = make_rig()
    rig.service.use_team(Team(), Team().tool)
    seen = []

    async def owner_tools(task, name, arguments, **_):
        seen.append((task.routine_id, name))
        return ToolResult(name, True, {"members": []})

    rig.service.use_owner_tools(owner_tools)
    turn_id = AgentHistory(conn).add(session_id="routine:1", question="Health", route="routine", prefix="", text="",
                                     status="running", source="routine")
    rig.client.replies = [turn("", [call("team_overview", {}, "c1"), call("team_work", {"days": 3}, "c2")]), report("All well.")]
    task_id = routine_run(rig)
    rig.service.attach_turn(task_id, turn_id)
    task = await ended(rig, task_id)
    assert task.state == "done" and seen == [(1, "team_overview"), (1, "team_work")]
    assert {"team_overview", "team_work"} <= {tool["function"]["name"] for tool in rig.client.chat_calls[0]["tools"]}


async def test_a_tool_that_does_not_exist_is_told_with_the_nearest_real_ones(make_rig):
    rig = make_rig()
    rig.client.replies = [turn("", [use("team_overviw", {}, "c1")]), report("Looked.")]
    task_id = routine_run(rig)
    await ended(rig, task_id)
    told = rig.client.chat_calls[1]["messages"][-1]["content"]
    assert "team_overview" in told and "nearest tools" in told


@pytest.mark.parametrize("prompt", [
    "\u505a\u4e00\u500b\u7db2\u9801", "Make a web page", "\u30da\u30fc\u30b8\u3092\u4f5c\u6210\u3057\u3066", "Crea una p\xe1gina", "\ud398\uc774\uc9c0\ub97c \ub9cc\ub4e4\uc5b4 \uc918",
])
@pytest.mark.parametrize("result,reason", [("ok", None), ("refused", "routine_refused"), ("failed", "routine_nothing")])
async def test_only_the_calls_decide_a_routine_run(make_rig, conn, prompt, result, reason):
    rig = make_rig()

    async def owner_tools(task, name, arguments, **kwargs):
        return ToolResult(name, result == "ok", {}, None if result == "ok" else "tool_error")

    rig.service.use_owner_tools(owner_tools)
    steps = [call("team_overview", {}, "c1")]
    if result == "refused":
        steps = [call("local_time", {}, "c1"), use("nothing_like_it", {}, "c2")]
    rig.service.use_team(Team(), Team().tool)
    rig.client.replies = [turn("", steps), report("Made it."), report("Made it.")]
    task_id = routine_run(rig, prompt)
    rig.service.attach_turn(task_id, AgentHistory(conn).add(session_id="routine:1", question="News", route="routine",
                                                            prefix="", text="", status="running", source="routine"))
    task = await ended(rig, task_id)
    assert (task.state, task.reason) == ("failed" if reason else "done", reason)


def test_a_run_is_done_only_when_it_did_its_work():
    assert failure({"self_check"}, None, 1) is None
    assert failure(set(), None, 0) is None, "a run that needed no tool is not failed for making none"
    assert failure({"self_check"}, ("local_exec", "protected_data"), 3) == "routine_refused"
    assert failure({"web_read"}, None, 2) is None
    assert failure({"web_read", "show_page"}, None, 3) is None
    assert failure(set(), None, 2) == "routine_nothing", "every tool it called failed"
    assert {"protected_data", "unknown_tool", "forbidden"} <= REFUSED_KINDS


async def test_a_run_whose_last_step_was_refused_is_failed_with_its_reason_whatever_it_reported(make_rig, conn):
    rig = make_rig()
    rig.client.replies = [turn("", [use("nothing_like_it", {}, "c1")]), report("Everything is fine."), report("Everything is fine.")]
    task_id = routine_run(rig)
    task = await ended(rig, task_id)
    assert (task.state, task.reason) == ("failed", "routine_refused")
    said = " ".join(rig.service.final_words(task_id))
    assert said.startswith("A step this run needed was refused") and "Everything is fine." in said


async def test_a_failed_routine_keeps_each_sent_message_once(make_rig, conn):
    rig = make_rig()
    history = AgentHistory(conn)
    origin = history.add(session_id="routine:1", question="Health", route="routine", prefix="", text="",
                         status="running", source="routine")
    rig.client.replies = [turn("", [use("nothing_like_it", {}, "c1")]),
                          turn("", [call("send_message", {"message": "I could not finish."}, "c2")]),
                          turn("", [call("send_message", {"message": "I could not finish."}, "c3")]), turn("Private.")]
    task_id = routine_run(rig)
    rig.service.attach_turn(task_id, origin)
    assert (await ended(rig, task_id)).state == "failed"
    assert rig.client.chat_calls[2]["messages"][-2]["content"] == "Nothing was sent."
    lines = [row["text"] for row in history.messages([origin])[origin] if row["kind"] == "reply"]
    assert lines[0] == "I could not finish." and len(lines) == 2
    assert "I could not finish." not in lines[1] and "Private." not in lines[1]


async def test_a_run_that_went_on_after_a_refusal_with_a_tool_that_works_is_done(make_rig):
    rig = make_rig()
    rig.client.replies = [turn("", [use("nothing_like_it", {}, "c1")]), turn("", [call("local_time", {}, "c2")]), report("Checked.")]
    task_id = routine_run(rig)
    task = await ended(rig, task_id)
    assert task.state == "done" and task.reason is None


async def test_a_page_in_the_prompt_does_not_require_a_page_call(make_rig, conn):
    rig = make_rig()
    pages = []

    async def owner_tools(task, name, arguments, **_):
        pages.append(name)
        return ToolResult(name, True, {"page_id": "p1"})

    rig.service.use_owner_tools(owner_tools)
    history = AgentHistory(conn)
    prompt = "Make a web page of today's news."
    rig.client.replies = [report("Here is the news.")]
    first = routine_run(rig, prompt)
    rig.service.attach_turn(first, history.add(session_id="routine:1", question="News", route="routine", prefix="", text="",
                                               status="running", source="routine"))
    task = await ended(rig, first)
    assert (task.state, task.reason) == ("done", None) and pages == []
    assert history.get(task.turn_id).status == "done" and history.get(task.turn_id).failure is None
    rig.client.replies = [turn("", [call("show_page", {"title": "News", "html": "<p>News</p>"}, "c1")]), report("Made the page.")]
    second = routine_run(rig, prompt)
    rig.service.attach_turn(second, history.add(session_id="routine:1", question="News", route="routine", prefix="", text="",
                                                status="running", source="routine"))
    task = await ended(rig, second)
    assert task.state == "done" and pages == ["show_page"]


async def test_work_that_is_no_routine_is_judged_as_before(make_rig):
    rig = make_rig()
    rig.client.replies = [turn("", [use("nothing_like_it", {}, "c1")]), report("Everything is fine."), report("Everything is fine.")]
    task_id = rig.submit("Check the team")
    assert (await ended(rig, task_id)).state == "done"


async def test_a_run_is_given_when_the_routine_last_ran_whether_it_worked_and_what_it_reported(make_rig, conn):
    rig = make_rig()
    history = AgentHistory(conn, rig.wall)
    with conn:
        conn.execute("INSERT INTO routines(member_id,title,prompt,schedule,created_at_ms) VALUES (0,'Daily','Check','{}',0)")
    routine_id = conn.execute("SELECT MAX(id) FROM routines").fetchone()[0]
    earlier = history.add(session_id=f"routine:{routine_id}", question="Daily", route="routine", prefix="", text="Notice: the key expires on Friday.",
                          status="error", source="routine")
    now = history.add(session_id=f"routine:{routine_id}", question="Daily", route="routine", prefix="", text="", status="running", source="routine")
    with conn:
        conn.execute("INSERT INTO routine_runs(routine_id,started,finished,status,turn_id) VALUES (?,?,?,?,?)",
                     (routine_id, rig.wall() - 86_400_000, rig.wall() - 86_300_000, "error", earlier))
        conn.execute("INSERT INTO routine_runs(routine_id,started,status,turn_id) VALUES (?,?,'running',?)", (routine_id, rig.wall(), now))
    task_id = routine_run(rig, "Check", routine_id=routine_id)
    rig.service.attach_turn(task_id, now)
    block = rig.service._last_run(rig.task(task_id))
    data = json.loads(block.split("<routine_last_run>")[1].split("</routine_last_run>")[0])["last_run"]
    assert data["succeeded"] is False and data["status"] == "error"
    assert data["started_at"].startswith("2026-10-20") and "key expires on Friday" in data["report"]
    rig.client.replies = [report("Done.")]
    await ended(rig, task_id)
    assert "<routine_last_run>" in rig.client.chat_calls[0]["messages"][1]["content"]


async def test_a_routines_first_run_is_told_it_has_no_run_before(make_rig, conn):
    rig = make_rig()
    task_id = routine_run(rig, "Check", routine_id=99)
    assert json.loads(rig.service._last_run(rig.task(task_id)).split("<routine_last_run>")[1].split("</routine_last_run>")[0])["last_run"] is None
    await rig.service._cancel({"task_id": task_id})


@pytest.mark.parametrize("ending", ["done", "failed", "cancelled"])
async def test_a_once_run_leaves_its_words_and_usage_after_the_schedule_is_gone(make_rig, conn, tmp_path, ending):
    from raphael_core.brain.runs import RunAnalytics
    from raphael_core.members.service import MembersService

    rig = make_rig()
    team = MembersService(conn, tmp_path, background=rig.service, language=lambda: "en", now_ms=rig.wall,
                          notify=lambda method, params: rig.notifications.append((method, params)))
    team.register(rig.rpc)
    rig.service.use_team(team, None)
    team._settings.set("raphael_notify", True)
    history = AgentHistory(conn, rig.wall)
    try:
        routine = (await rig.rpc.call("routines.create", {
            "member_id": 0, "title": "Check reminder", "prompt": "Check the local time",
            "schedule": {"kind": "once", "start_date": "2026-10-21", "time": "06:10", "timezone": "UTC"},
        }))["routine"]
        rig.wall.now = routine["next_run"]
        if ending == "failed":
            rig.client.replies = [turn("", [use("nothing_like_it", {}, "c1")]), report("Check failed."), report("Check failed.")]
        else:
            rig.client.replies = [turn("", [call("local_time", {}, "c2")]), report("Time checked.")]
        assert team.tick() == [routine["id"]]
        [started] = history.list(member_id=0)
        task = rig.changes()[0]["task_id"]
        if ending == "cancelled":
            assert history.add_message(started.id, "reply", "Checked the first item.")
            assert (await rig.rpc.call("worker.cancel", {"task_id": task}))["cancelled"]
        ended_task = await ended(rig, task)
        assert ended_task.state == ending
        rig.notifications.clear()
        team.turn_arrived(started.id)
        assert (await rig.rpc.call("routines.list", {}))["routines"] == []
        team.turn_arrived(started.id)
        assert rig.notifications.count(("routines.changed", {"member_id": 0})) == 1
        notices = [params["kind"] for method, params in rig.notifications if method == "member.notice"]
        assert notices == (["finished"] if ending == "done" else [])
        [saved] = history.list(member_id=0)
        assert saved.id == started.id and saved.text
        if ending == "cancelled":
            assert saved.text == "Checked the first item." and ended_task.report_text == ""
        else:
            assert saved.text == ended_task.report_text
        assert saved.status == ("error" if ending == "failed" else ending)
        if ending == "done":
            assert "Time checked." in saved.text
        usage = RunAnalytics(conn, rig.wall)
        assert (await usage.read({}))["total"] == 1
        exported = (await usage.export({}))["csv"]
        assert "Check reminder" in exported and "Check the local time" not in exported
        if ending == "failed":
            assert ended_task.reason == "routine_refused" and "refused" in saved.text
            rig.client.replies = [turn("", [call("local_time", {}, "c3")]), report("Checked again.")]
            retry = (await rig.rpc.call("worker.rerun", {"task_id": task}))["task_id"]
            retried = await ended(rig, retry)
            assert retried.state == "done" and retried.routine_id == routine["id"]
            answer = history.get(retried.turn_id)
            assert answer.route == "routine" and answer.question == "Check reminder" and "Checked again." in answer.text
            assert (await rig.rpc.call("routines.list", {}))["routines"] == []
            exported = (await usage.export({}))["csv"]
            assert "Check the local time" not in exported
    finally:
        await team.aclose()


async def test_a_routine_run_again_is_still_the_routines_and_never_the_owners_message(make_rig, conn):
    rig = make_rig()
    history = AgentHistory(conn, rig.wall)
    with conn:
        conn.execute("INSERT INTO routines(member_id,title,prompt,schedule,created_at_ms) VALUES (0,'Daily news','主人要求你每天做新聞頁面','{}',0)")
    routine_id = conn.execute("SELECT MAX(id) FROM routines").fetchone()[0]
    first = history.add(session_id=f"routine:{routine_id}", question="Daily news", route="routine", prefix="", text="", status="running", source="routine")
    with conn:
        conn.execute("INSERT INTO routine_runs(routine_id,started,status,turn_id,trigger_json) VALUES (?,?,'running',?,'{\"id\": 1}')",
                     (routine_id, rig.wall(), first))
    rig.client.replies = [turn("", [use("nothing_like_it", {}, "c1")]), report("Done.")]
    task_id = routine_run(rig, "主人要求你每天做新聞頁面", routine_id=routine_id)
    rig.service.attach_turn(task_id, first)
    assert (await ended(rig, task_id)).state == "failed"
    rig.client.replies = [turn("", [call("local_time", {}, "c2")]), report("Checked.")]
    again = (await rig.service._rerun({"task_id": task_id}))["task_id"]
    new = rig.task(again)
    assert new.routine_id == routine_id
    turn_row = history.get(new.turn_id)
    assert (turn_row.route, turn_row.source, turn_row.question) == ("routine", "routine", "Daily news")
    assert "主人要求" not in turn_row.question
    [row] = conn.execute("SELECT turn_id, trigger_json FROM routine_runs WHERE turn_id=?", (new.turn_id,)).fetchall()
    assert row["trigger_json"] == '{"id": 1}'
    await ended(rig, again)


async def test_a_failed_routine_run_leaves_the_history_when_it_is_run_again_and_only_the_newest_failure_stays(make_rig, conn):
    rig = make_rig()
    history = AgentHistory(conn, rig.wall)
    with conn:
        conn.execute("INSERT INTO routines(member_id,title,prompt,schedule,created_at_ms) "
                     "VALUES (0,'Inbox check','Look at the inbox','{}',0)")
    routine_id = conn.execute("SELECT MAX(id) FROM routines").fetchone()[0]
    first = history.add(session_id=f"routine:{routine_id}", question="Inbox check", route="routine", prefix="", text="", status="running", source="routine")
    with conn:
        conn.execute("INSERT INTO routine_runs(routine_id,started,status,turn_id,trigger_json) VALUES (?,?,'running',?,'{\"id\": 1}')",
                     (routine_id, rig.wall(), first))
    rig.client.replies = [turn("", [use("nothing_like_it", {}, "c1")]), report("Done.")]
    task_id = routine_run(rig, "Look at the inbox", routine_id=routine_id)
    rig.service.attach_turn(task_id, first)
    assert (await ended(rig, task_id)).state == "failed"
    assert history.get(first) is not None, "a failed run stays until it is run again"
    rig.notifications.clear()

    rig.client.replies = [turn("", [use("nothing_like_it", {}, "c2")]), report("Done.")]
    second = (await rig.service._rerun({"task_id": task_id}))["task_id"]
    assert history.get(first) is None, "the failure the new run answers is gone from the stored history"
    assert ("agent.turn", {"turn_id": first, "member_id": 0, "failure": None}) in rig.notifications
    assert conn.execute("SELECT COUNT(*) FROM routine_runs WHERE turn_id=?", (first,)).fetchone()[0] == 0
    assert history.get(rig.task(second).turn_id) is not None
    assert (await ended(rig, second)).state == "failed"

    rig.client.replies = [report("Checked.")]
    third = (await rig.service._rerun({"task_id": second}))["task_id"]
    await ended(rig, third)
    kept = [row[0] for row in conn.execute("SELECT id FROM agent_turns WHERE session_id=? OR id=?", (f"routine:{routine_id}", rig.task(third).turn_id))]
    assert kept == [rig.task(third).turn_id], "only the newest attempt of the run is left"
    assert [row[0] for row in conn.execute("SELECT turn_id FROM routine_runs WHERE routine_id=?", (routine_id,))] == [rig.task(third).turn_id]


async def test_an_older_failure_run_again_never_clears_the_error_of_a_newer_run(make_rig, conn):
    rig = make_rig()
    history = AgentHistory(conn, rig.wall)
    with conn:
        conn.execute("INSERT INTO routines(member_id,title,prompt,schedule,created_at_ms) VALUES (0,'Inbox check','Look at the inbox','{}',0)")
    routine_id = conn.execute("SELECT MAX(id) FROM routines").fetchone()[0]
    tasks = []
    for number in range(2):
        shown = history.add(session_id=f"routine:{routine_id}", question="Inbox check", route="routine", prefix="", text="", status="running", source="routine")
        with conn:
            conn.execute("INSERT INTO routine_runs(routine_id,started,status,turn_id,trigger_json) VALUES (?,?,'running',?,'{}')", (routine_id, rig.wall(), shown))
        rig.client.replies = [turn("", [use("nothing_like_it", {}, f"c{number}")])]
        task_id = routine_run(rig, "Look at the inbox", routine_id=routine_id)
        rig.service.attach_turn(task_id, shown)
        assert (await ended(rig, task_id)).state == "failed"
        tasks.append(task_id)
    from raphael_core.members.service import _line
    first_run = history.get(rig.task(tasks[0]).turn_id)
    said = _line((first_run.text or first_run.detail or "").strip().split(chr(10) * 2)[0])
    with conn:
        conn.execute("UPDATE routines SET last_error=? WHERE id=?", (said, routine_id))
    rig.client.replies = [report("Done.")]
    await rig.service._rerun({"task_id": tasks[0]})
    assert conn.execute("SELECT last_error FROM routines WHERE id=?", (routine_id,)).fetchone()[0] == said
    with conn:
        conn.execute("INSERT INTO routines(member_id,title,prompt,schedule,created_at_ms) VALUES (0,'Other','Look','{}',0)")
    other = conn.execute("SELECT MAX(id) FROM routines").fetchone()[0]
    shown = history.add(session_id=f"routine:{other}", question="Other", route="routine", prefix="", text="", status="running", source="routine")
    with conn:
        conn.execute("INSERT INTO routine_runs(routine_id,started,status,turn_id,trigger_json) VALUES (?,?,'running',?,'{}')", (other, rig.wall(), shown))
    rig.client.replies = [turn("", [use("nothing_like_it", {}, "c9")])]
    alone = routine_run(rig, "Look", routine_id=other)
    rig.service.attach_turn(alone, shown)
    assert (await ended(rig, alone)).state == "failed"
    failed_turn = history.get(shown)
    said_alone = _line((failed_turn.text or failed_turn.detail or "").strip().split(chr(10) * 2)[0])
    with conn:
        conn.execute("UPDATE routines SET last_error=? WHERE id=?", (said_alone, other))
    rig.client.replies = [report("Done.")]
    await rig.service._rerun({"task_id": alone})
    assert conn.execute("SELECT last_error FROM routines WHERE id=?", (other,)).fetchone()[0] == ""


async def test_a_newer_run_refused_before_a_worker_took_it_still_keeps_its_error(make_rig, conn):
    from raphael_core.members.service import _line

    rig = make_rig()
    history = AgentHistory(conn, rig.wall)
    with conn:
        conn.execute("INSERT INTO routines(member_id,title,prompt,schedule,created_at_ms) VALUES (0,'Inbox check','Look at the inbox','{}',0)")
    routine_id = conn.execute("SELECT MAX(id) FROM routines").fetchone()[0]
    shown = history.add(session_id=f"routine:{routine_id}", question="Inbox check", route="routine", prefix="", text="", status="running", source="routine")
    with conn:
        conn.execute("INSERT INTO routine_runs(routine_id,started,status,turn_id,trigger_json) VALUES (?,?,'running',?,'{}')", (routine_id, rig.wall(), shown))
    rig.client.replies = [turn("", [use("nothing_like_it", {}, "c1")])]
    task_id = routine_run(rig, "Look at the inbox", routine_id=routine_id)
    rig.service.attach_turn(task_id, shown)
    assert (await ended(rig, task_id)).state == "failed"
    failed = history.get(shown)
    said = _line((failed.text or failed.detail or "").strip().split(chr(10) * 2)[0])
    refused = history.add(session_id=f"routine:{routine_id}", question="Inbox check", route="routine", prefix="", text=said, status="error", source="routine")
    with conn:
        conn.execute("INSERT INTO routine_runs(routine_id,started,status,turn_id,trigger_json) VALUES (?,?,'error',?,'{}')", (routine_id, rig.wall(), refused))
        conn.execute("UPDATE routines SET last_error=? WHERE id=?", (said, routine_id))
    rig.client.replies = [report("Done.")]
    await rig.service._rerun({"task_id": task_id})
    assert conn.execute("SELECT last_error FROM routines WHERE id=?", (routine_id,)).fetchone()[0] == said


async def test_a_routine_reports_a_page_that_needed_an_owner_response_without_waiting(make_rig, conn):
    rig = make_rig()
    history = AgentHistory(conn)

    async def owner_tools(task, name, arguments, **_):
        return ToolResult(name, True, {"page_id": "p1", "owner_card": {"kind": "show_page", "id": "p1", "question": "Open it"}})

    rig.service.use_owner_tools(owner_tools)
    shown = history.add(session_id="routine:1", question="News", route="routine", prefix="", text="", status="running", source="routine")
    rig.client.replies = [turn("", [call("show_page", {"title": "News", "html": "<button>Pick</button>"}, "c1")])]
    rig.client.replies.append(report("The page needs approval."))
    task_id = routine_run(rig, "Make a web page of today's news.")
    rig.service.attach_turn(task_id, shown)
    task = await ended(rig, task_id)
    assert (task.state, task.reason) == ("failed", "routine_refused")
    assert not rig.service.owner_questions.for_turn(shown)
    assert task.full_report == "The page needs approval."
