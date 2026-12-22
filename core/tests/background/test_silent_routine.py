import asyncio
import json

import pytest

from raphael_core.agent.history import AgentHistory
from raphael_core.background.final import ends_silent
from raphael_core.background.service import ROUTINE_REPORT, ROUTINE_SILENT

from .conftest import report, turn, until, use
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
    assert (task.state, task.report_text, said.status, said.text, said.detail) == ("done", "", "withdrawn", "", None)
    assert said.cost_usd > 0 and patrol.shown() == [] and patrol.rig.reports() == []
    assert patrol.rig.service._store.for_brief(0, 5) == []


async def test_a_silent_run_with_something_new_is_shown(patrol):
    task, said = await patrol.runs(report("Two lists changed."))
    assert (task.state, said.status, said.text) == ("done", "done", "Two lists changed.") and patrol.shown() == [said.id]
    assert ROUTINE_SILENT in patrol.told() and ROUTINE_REPORT not in patrol.told()


async def test_a_run_that_is_not_silent_is_asked_for_its_report_and_always_shown(patrol):
    _, said = await patrol.runs(report("(pass)"), silent=False)
    assert said.status == "done" and patrol.shown() == [said.id]
    assert ROUTINE_REPORT in patrol.told() and ROUTINE_SILENT not in patrol.told()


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
    assert task.state == "done" and patrol.shown() == [] and patrol.history.get(task.turn_id).status == "withdrawn"


async def test_a_run_after_silent_ones_is_told_what_the_last_one_that_spoke_said(patrol):
    async def told(words):
        await patrol.runs(report(words))
        return json.loads(patrol.told().split("<routine_last_run>")[1].split("</routine_last_run>")[0])

    assert (await told("Two lists changed."))["last_run"] is None
    after_news, after_silence = await told("(pass)"), await told("(pass)")
    assert "Two lists changed." in after_news["last_run"]["report"] and "last_report" not in after_news
    assert after_silence["last_run"]["report"] == "(pass)" and "Two lists changed." in after_silence["last_report"]["report"]
