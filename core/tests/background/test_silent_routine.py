import asyncio
import json

import pytest

from raphael_core.agent.history import AgentHistory
from raphael_core.background.final import ends_silent
from raphael_core.background.service import ROUTINE_REPORT, ROUTINE_SILENT

from .conftest import call, report, turn, until, use
from .test_members import ended
from .test_room_cli import scripted_cli
from .test_routine_places import EXPIRED, claude_brains, cleaned, reruns


@pytest.mark.parametrize("text,silent", [
    ("(pass)", True), ("**(PASS)**", True), ("（pass）。", True), ("pass", True), ("", True),
    ("Checked three lists.\n\n(pass)", True), ("(pass)\nNothing moved.", True),
    ("All three tests finished (pass)", False), ("The check says (pass), and one list changed.", False), ("Two lists changed.", False),
])
def test_a_run_ends_silent_only_on_the_marker_itself(text, silent):
    assert ends_silent(text) is silent


class Patrol:
    def __init__(self, rig, conn):
        self.rig, self.conn, self.history = rig, conn, AgentHistory(conn, rig.wall)
        with conn:
            self.id = conn.execute("INSERT INTO routines(member_id,title,prompt,schedule,created_at_ms)"
                                   " VALUES (0,'Patrol','Look around','{}',0)").lastrowid

    def starts(self, *replies, silent=True, model="fake/model"):
        self.rig.client.replies = list(replies)
        shown = self.history.add(session_id=f"routine:{self.id}", question="Patrol", route="routine", prefix="", text="",
                                 status="running", source="routine")
        with self.conn:
            self.conn.execute("INSERT INTO routine_runs(routine_id,started,status,turn_id,trigger_json) VALUES (?,?,'running',?,?)",
                              (self.id, self.rig.wall(), shown, json.dumps({"id": self.id})))
        task_id = self.rig.service.submit(session_id=f"routine:{self.id}", text="Look around", language="en", model=model,
                                          routine_id=self.id, silent=silent)
        self.rig.service.attach_turn(task_id, shown)
        return task_id, shown

    async def runs(self, *replies, **how):
        task_id, shown = self.starts(*replies, **how)
        task = await ended(self.rig, task_id)
        with self.conn:
            self.conn.execute("UPDATE routine_runs SET finished=?, status=? WHERE turn_id=?", (self.rig.wall(), task.state, shown))
        return task, self.history.get(shown)

    def shown(self):
        return [turn.id for turn in self.history.list(member_id=0)]

    def told(self):
        return self.rig.client.chat_calls[-1]["messages"][1]["content"]


@pytest.fixture
def patrol(make_rig, conn):
    return Patrol(make_rig(), conn)


@pytest.mark.parametrize("words", ["(pass)", "Checked three lists.\n\n(pass)"])
async def test_a_silent_run_with_nothing_new_leaves_only_its_cost(patrol, words):
    task, said = await patrol.runs(report(words))
    assert (task.state, task.report_text, said.status, said.text, said.detail) == ("done", "", "done", "", None)
    assert patrol.history.silent(said.id)
    assert said.cost_usd > 0 and patrol.shown() == [] and patrol.rig.reports() == []
    assert patrol.rig.service._store.for_brief(0, 5) == []


async def test_a_silent_run_with_something_new_is_shown(patrol):
    task, said = await patrol.runs(report("Two lists changed."))
    assert (task.state, said.status, said.text) == ("done", "done", "Two lists changed.") and patrol.shown() == [said.id]
    assert ROUTINE_SILENT in patrol.told() and ROUTINE_REPORT not in patrol.told()


async def test_a_run_that_is_not_silent_is_asked_for_its_report_and_always_shown(patrol):
    _, said = await patrol.runs(report("Nothing changed."), silent=False)
    assert said.status == "done" and patrol.shown() == [said.id] and said.text == "Nothing changed."
    assert ROUTINE_REPORT in patrol.told() and ROUTINE_SILENT not in patrol.told()


async def test_a_pass_is_never_spoken_even_when_the_report_was_requested(patrol):
    task, said = await patrol.runs(report("(pass)"), silent=False)
    assert task.state == "done" and not task.full_report
    assert said.status == "done" and not said.text and not patrol.shown() and not patrol.rig.reports()


async def test_a_silent_run_that_is_stopped_leaves_nothing(patrol):
    async def waits(**_):
        await asyncio.Event().wait()

    task_id, shown = patrol.starts(waits)
    await until(lambda: patrol.rig.client.chat_calls)
    assert (await patrol.rig.service._cancel({"task_id": task_id}))["cancelled"]
    assert (await ended(patrol.rig, task_id)).state == "cancelled"
    assert patrol.history.get(shown).status == "withdrawn" and patrol.shown() == []


async def test_a_silent_run_the_closing_app_cuts_off_leaves_nothing(patrol):
    async def waits(**_):
        await asyncio.Event().wait()

    task_id, shown = patrol.starts(waits)
    await until(lambda: patrol.rig.client.chat_calls)
    await patrol.rig.service.aclose()
    assert patrol.rig.task(task_id).state == "interrupted"
    assert patrol.history.get(shown).status == "withdrawn" and patrol.shown() == []


async def test_a_silent_run_that_failed_is_shown_and_so_is_running_it_again(patrol):
    refused = turn("", [use("nothing_like_it", {}, "c1")])
    task, said = await patrol.runs(refused, report("(pass)"), report("(pass)"))
    assert (task.state, said.status, patrol.shown()) == ("failed", "error", [said.id])
    assert said.text and "(pass)" not in said.text + (said.detail or "")
    patrol.rig.client.replies = [report("Nothing new.")]
    again = patrol.rig.task((await patrol.rig.service._rerun({"task_id": task.id}))["task_id"])
    assert patrol.shown() == [again.turn_id]
    await ended(patrol.rig, again.id)
    assert patrol.history.get(again.turn_id).text == "Nothing new." and ROUTINE_REPORT in patrol.told()


async def test_a_silent_run_a_sign_in_refused_runs_again_in_silence_once_the_sign_in_is_back(patrol, monkeypatch, tmp_path):
    brains = claude_brains(tmp_path)
    patrol.rig.service.use_cli(brains)
    scripted_cli(monkeypatch, EXPIRED)
    _, said = await patrol.runs(model="cli:claude")
    assert said.status == "error" and patrol.shown() == [said.id]
    patrol.rig.client.replies = [report("(pass)")]
    brains.sign_in_back("claude")
    await cleaned(patrol.rig)
    assert patrol.shown() == []
    [again] = reruns(patrol.rig).values()
    task = await ended(patrol.rig, again)
    assert task.state == "done" and patrol.shown() == [] and patrol.history.get(task.turn_id).status == "done" and patrol.history.silent(task.turn_id)


async def test_a_run_after_silent_ones_is_told_what_the_last_one_that_spoke_said(patrol):
    async def told(words):
        await patrol.runs(report(words))
        return json.loads(patrol.told().split("<routine_last_run>")[1].split("</routine_last_run>")[0])

    assert (await told("Two lists changed."))["last_run"] is None
    after_news, after_silence = await told("(pass)"), await told("(pass)")
    assert "Two lists changed." in after_news["last_run"]["report"] and "last_report" not in after_news
    assert after_silence["last_run"]["report"] == "(pass)" and "Two lists changed." in after_silence["last_report"]["report"]


@pytest.mark.parametrize("refused", [True, False])
async def test_personal_runs_can_withhold_only_complete_automatic_checks(patrol, refused):
    await personal_check(patrol, False, refused)


@pytest.mark.parametrize("refused", [True, False])
async def test_a_manual_run_is_asked_to_report_but_never_publishes_the_marker(patrol, refused):
    from raphael_core.background.routine_outcome import MANUAL
    await personal_check(patrol, True, refused)
    assert MANUAL in patrol.told()


@pytest.mark.parametrize("manual", [False, True])
async def test_a_quiet_result_that_needed_no_call_finishes_normally(patrol, manual):
    task, shown = patrol.starts(report("(pass)"), silent=False)
    with patrol.conn:
        patrol.conn.execute("UPDATE routine_runs SET trigger_json=? WHERE turn_id=?", (json.dumps({"manual": manual}), shown))
    work = await ended(patrol.rig, task)
    assert work.state == "done" and not work.full_report
    assert patrol.history.get(shown).status == "done" and patrol.history.silent(shown)
    assert not patrol.shown() and not patrol.rig.reports()


async def personal_check(patrol, manual, refused):
    quiet = not refused
    steps = [turn('', [use('nothing_like_it', {}, 'c0')])] if refused else []
    task, shown = patrol.starts(*steps, turn('', [call('local_time', {}, 'c1')]), report('(pass)'), silent=False)
    with patrol.conn:
        patrol.conn.execute('UPDATE routine_runs SET trigger_json=? WHERE turn_id=?', (json.dumps(dict(manual=manual)), shown))
    work = await ended(patrol.rig, task)
    said = patrol.history.get(shown)
    assert said.status == ("done" if quiet else "error")
    assert patrol.history.silent(shown) == quiet
    assert (work.state == 'done') == quiet
    assert bool(said.text) != quiet and '(pass)' not in said.text
    assert bool(patrol.shown()) != quiet


@pytest.mark.parametrize("corrected", [True, False])
async def test_a_check_needs_only_the_last_result_of_each_step(patrol, corrected, monkeypatch):
    from .conftest import call
    from raphael_core.background.run import TaskRun
    monkeypatch.setattr(TaskRun, "_writes", lambda *args: True)
    steps = [turn("", [call("local_time", {"wrong": "x" * 150000}, "bad")])]
    if corrected:
        steps.append(turn("", [call("local_time", {}, "fixed")]))
    task, shown = patrol.starts(*steps, report("(pass)"), report("(pass)"), silent=False)
    with patrol.conn:
        patrol.conn.execute("UPDATE routine_runs SET trigger_json=? WHERE turn_id=?", (json.dumps(dict(manual=False)), shown))
    work = await ended(patrol.rig, task)
    said = patrol.history.get(shown)
    assert said.status == ("done" if corrected else "error")
    assert patrol.history.silent(shown) == corrected
    assert (work.state == "done") == corrected
    if not corrected:
        from raphael_core.background.routine_words import INCOMPLETE
        assert INCOMPLETE["en"][0] in said.text and "local_time" not in said.text


@pytest.mark.parametrize("recovered", [True, False])
async def test_a_failed_check_can_recover_only_on_the_same_tool(patrol, recovered):
    from unittest.mock import AsyncMock
    from raphael_core.agent.tools import ToolResult
    from raphael_core.brain.settings import SettingsStore
    from .conftest import call
    SettingsStore(patrol.conn).set("action_mode", "direct")
    failed = ToolResult("web_search", False, None, "network")
    succeeded = ToolResult("web_search", True, {"text": "Checked"})
    lookup = patrol.rig.tools.web_search = AsyncMock(side_effect=[failed, succeeded])
    first = turn("", [call("web_search", {"query": "updates"}, "first")])
    last = turn("", [call("web_search", {"query": "updates today"}, "last") if recovered else call("local_time", {}, "clock")])
    task, shown = patrol.starts(first, last, report("(pass)"), report("(pass)"), silent=False)
    with patrol.conn:
        patrol.conn.execute("UPDATE routine_runs SET trigger_json=? WHERE turn_id=?", (json.dumps(dict(manual=False)), shown))
    result = await ended(patrol.rig, task)
    assert lookup.await_count == (2 if recovered else 1)
    assert (result.state == "done") == recovered
    assert patrol.history.get(shown).status == ("done" if recovered else "error")
    assert patrol.history.silent(shown) == recovered


async def test_a_sent_report_stands_once_and_the_routines_final_text_stays_private(patrol):
    first = turn("Hidden", [call("send_message", {"message": "Two lists changed."})])
    task, shown = await patrol.runs(first, turn("Private note."))
    assert shown.text == task.report_text == "Two lists changed."
    assert [m["text"] for m in patrol.history.messages([shown.id])[shown.id] if m["kind"] == "reply"] == [shown.text]
    assert task.tool_calls == 0
