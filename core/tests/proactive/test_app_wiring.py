import asyncio
import json
import sqlite3
from contextlib import closing
from types import SimpleNamespace

import pytest

from raphael_core.app import CONNECTING, App
from raphael_core.background.service import SIGNIN_REASONS
from raphael_core.background.tasks import FINAL_STATES
from raphael_core.brain.clis import CLI_IDS
from raphael_core.proactive.planning import FIRST_LOOK, NOTHING_NEW, PATROL_PROMPT, opening

from background.conftest import call, report, turn, use
from harness_kit import ScriptedModel

from .proactive_kit import STEPS

NEW = [{"goal": "Check the sample contract", "new_member": {"name": "Sample Counsel", "role": "contract review"}}]


@pytest.fixture
async def app(tmp_path):
    made = App(data_dir=tmp_path, fake_llm=True, load_kit=lambda: SimpleNamespace())
    await made.call("settings.set", {"key": "agent_model", "value": "openai/gpt-6-luna"})
    made.members.store.create_member(name="Sample Researcher", role="market research, prices")
    made.members.store.create_member(name="Sample Writer", role="copy and wording")
    yield made
    await made.aclose()


async def started(app, steps=STEPS, title="Compare sample prices"):
    proposal, _ = app.proactive.propose(kind="task", title=title, reason="Two lists changed", steps=steps, source="patrol")
    return (await app.call("proactive.proposal_start", {"id": proposal.id}))["task"]


async def until(done, timeout=90.0):
    deadline = asyncio.get_running_loop().time() + timeout
    while True:
        found = await done()
        if found:
            return found
        assert asyncio.get_running_loop().time() < deadline
        await asyncio.sleep(0.05)


async def settled(app, task, past=("running",)):
    async def read():
        view = (await app.call("proactive.task", {"task_id": task["id"]}))["task"]
        return view if view["state"] not in past else None

    return await until(read)


async def test_the_background_engine_runs_each_step_as_its_member_and_raphael_writes_the_result(app):
    notes = []
    app.set_notifier(lambda method, params: notes.append((method, params)))
    main = app.agent.conversations.main(0)
    task = await started(app)
    assert task["state"] == "running"
    done = await settled(app, task)
    assert done["state"] == "review" and done["done"] == done["total"] == 2
    assert [(step["state"], step["member_name"]) for step in done["steps"]] == [
        ("done", "Sample Researcher"), ("done", "Sample Writer")]
    assert all(step["result"] for step in done["steps"])
    assert [tuple(row) for row in app._conn.execute("SELECT member_id = 0, state FROM worker_tasks ORDER BY id")] == [
        (0, "done"), (0, "done"), (1, "done")]
    told = app._conn.execute("SELECT text, source, status FROM agent_turns WHERE conversation_id = ? ORDER BY id DESC LIMIT 1",
                             (task["conversation_id"],)).fetchone()
    assert told[0] and tuple(told)[1:] == ("proactive", "done")
    assert app._conn.execute("SELECT COUNT(*) FROM pages").fetchone()[0] == 0
    overview = await app.call("proactive.overview")
    assert overview["counts"] == {"proposals": 0, "active": 1, "waiting": 0} and overview["ended"] == []
    news = lambda: [thread for _member, thread, _first in app.members.store.unread_threads()]
    assert news() == [task["conversation_id"]]
    assert overview["active"][0]["status"] == opening(told[0])
    assert (await app.call("proactive.task_finish", {"task_id": task["id"]}))["task"]["state"] == "done"
    assert not news()
    assert ("proactive.changed", {"task_id": task["id"], "conversation_id": task["conversation_id"]}) in notes
    [feed] = app._conn.execute("SELECT text, question FROM agent_turns WHERE conversation_id = ?", (main,))
    assert tuple(feed) == ("", "")


@pytest.mark.parametrize("steps", [STEPS[:1], STEPS])
async def test_an_intentionally_silent_task_report_creates_no_replacement_message_or_feed_entry(app, steps):
    replies = [report("Step finished.") for _ in steps] if len(steps) > 1 else []
    app.background._client = ScriptedModel(*replies, turn("(pass)"))
    task = await started(app, steps=steps)
    done = await settled(app, task)
    assert done["state"] == "review" and done["done"] == len(steps)
    report_id = app.proactive.store.job(task["id"]).report_turn_id
    record = app.agent._history.get(report_id)
    assert record.status == "done" and not record.text and app.agent._history.silent(report_id)
    assert all(turn.id != report_id for turn in app.agent._history.search("sample", member_id=record.member_id))
    assert app._conn.execute("SELECT 1 FROM agent_turns WHERE session_id LIKE ?",
                             (f"proactive:{task['id']}:feed:review:%",)).fetchone() is None
    assert not any(thread == task["conversation_id"] and first == report_id
                   for _, thread, first in app.members.store.unread_threads())


async def test_the_main_conversation_and_a_spoken_question_are_as_before_beside_a_task(app):
    main = app.agent.conversations.main(0)
    task = await started(app)
    assert [row["id"] for row in (await app.call("conversations.list", {"member_id": 0}))["conversations"]] == [main]
    listed = (await app.call("conversations.list", {"member_id": 0, "tasks": True}))["conversations"]
    assert {main, task["conversation_id"]} <= {row["id"] for row in listed}
    asked = await app.call("agent.ask", {"session_id": "spoken", "text": "Hello there", "ui_language": "en", "target_app": None,
                                         "source": "voice"})
    assert asked["status"] == "done"
    last = app._conn.execute("SELECT conversation_id, question FROM agent_turns WHERE question = 'Hello there'").fetchone()
    assert tuple(last) == (main, "Hello there")
    assert app.agent.conversations.main(0) == main
    assert (await app.call("proactive.task", {"task_id": task["id"]}))["task"]["state"] in ("running", "review")


async def test_a_spoken_question_ends_with_one_state_that_names_the_open_conversation(app):
    told, system = [], []
    app.set_notifier(lambda method, params: {"agent.spoken": told, "member.notice": system}.get(method, []).append(params))
    await app.call("settings.set", {"key": "raphael_notify", "value": True})
    main = app.agent.conversations.main(0)

    async def ask(session, **place):
        await app.call("agent.ask", {"session_id": session, "text": "Hello there", "ui_language": "en", "source": "voice", **place})
        await asyncio.sleep(0.05)

    await ask("shortcut")
    assert (await raphael(app))["unread"] and system == []
    await app.call("members.viewing", {"id": 0, "conversation_id": main})
    await ask("shortcut-open")
    await ask("composer", conversation_id=main)
    assert [notice["kind"] for notice in system] == ["finished"]
    await app.call("members.viewing", {"id": None})
    await ask("shortcut-closed")
    assert [(data["state"], data["open"]) for data in told] == [("answered", False), ("answered", True), ("answered", False)]


async def test_every_read_of_a_tasks_conversation_brings_its_plan_and_no_other_conversation_has_one(app):
    task = await settled(app, await started(app))
    place = {"member_id": 0, "conversation_id": task["conversation_id"]}
    whole = await app.call("agent.history.list", place)
    newest = whole["turns"][0]["id"]
    assert whole["plan"] == task
    assert (await app.call("agent.history.list", {**place, "limit": 1, "before_id": newest}))["plan"] == task
    fresh = await app.call("agent.history.list", {**place, "after_id": newest, "turn_ids": [newest]})
    assert fresh["delta"] is True and fresh["plan"] == task
    main = await app.call("agent.history.list", {"member_id": 0, "conversation_id": app.agent.conversations.main(0)})
    assert "plan" not in main and not any("plan" in turn for turn in (*whole["turns"], *main["turns"]))
    assert [turn["task_step"]["member_id"] for turn in reversed(whole["turns"]) if "task_step" in turn] == [
        step["member_id"] for step in task["steps"]]


async def in_chat(app, title):
    made = app.proactive.model_tool("task_plan", {"title": title, "steps": NEW, "start": True})
    return (await app.call("proactive.task", {"task_id": made["task"]["id"]}))["task"]


async def test_a_new_member_is_made_only_on_the_owners_yes_and_then_does_its_step(app):
    waiting = await in_chat(app, "Review the sample contract")
    assert waiting["state"] == "needs" and waiting["waiting"]["kind"] == "create_member"
    assert app.members.find("Sample Counsel") is None
    no = await app.call("proactive.step_answer", {"task_id": waiting["id"], "step_id": waiting["steps"][0]["id"], "approved": False})
    assert no["status"] == "denied" and no["task"]["state"] == "needs" and app.members.find("Sample Counsel") is None
    assert app._conn.execute("SELECT COUNT(*) FROM worker_tasks").fetchone()[0] == 0

    agreed = await in_chat(app, "Review the sample contract again")
    yes = await app.call("proactive.step_answer", {"task_id": agreed["id"], "step_id": agreed["steps"][0]["id"], "approved": True})
    made = app.members.find("Sample Counsel")
    assert yes["status"] == "approved" and made is not None
    done = await settled(app, agreed)
    assert done["state"] == "review" and [step["member_id"] for step in done["steps"]] == [made.id, made.id]
    assert [tuple(row) for row in app._conn.execute("SELECT member_id, state FROM worker_tasks ORDER BY id")] == [(made.id, "done")]


async def test_a_step_waiting_on_its_card_says_so_and_goes_on_once_it_is_answered(app):
    app.background._client = ScriptedModel(
        turn("", [use("ask_owner", {"question": "Which sample list first?", "options": ["The first", "The second"]}, "c1")]),
        report("Three lists collected."), report("The copy is written."), report("Both steps are finished."))
    task = await settled(app, await started(app))
    assert task["state"] == "needs" and [step["state"] for step in task["steps"]] == ["wait", "todo"]
    assert (task["waiting"]["kind"], task["waiting"]["member_name"]) == ("card", "Sample Researcher")
    assert "ask_owner" in {item["function"]["name"] for item in app.background._client.chat_calls[0]["tools"]}
    [asked] = app.background.owner_questions.pending()
    await app.call("owner_questions.answer", {"id": asked["id"], "answer": "The first"})
    done = await settled(app, task, past=("needs", "running"))
    assert done["state"] == "review" and [step["state"] for step in done["steps"]] == ["done", "done"]
    assert done["steps"][0]["id"] == task["steps"][0]["id"] and done["steps"][0]["attempts"] == 1


@pytest.mark.parametrize("brain", CLI_IDS)
async def test_each_cli_step_offers_ask_owner_and_resumes_the_same_step_after_an_answer(app, monkeypatch, tmp_path, brain):
    from raphael_core.agent.cli.drivers import Event
    from background.test_room_cli import Brains

    offered = []

    async def run(driver, **kwargs):
        [loop] = app.background._cli_loops.values()
        offered.append({item["function"]["name"] for item in loop._mcp_tools()})
        if len(offered) == 1:
            await loop._tool("choice", "ask_owner", {"question": "Which sample list first?"})
        else:
            await loop._tool("report", "send_message", {"message": "Three lists collected."})
            yield Event("final", "Private.")

    monkeypatch.setattr("raphael_core.agent.cli.loop.Driver.run", run)
    app.background.use_cli(Brains(tmp_path))
    app.members.store.update_member(app.members.find("Sample Researcher").id, model=f"cli:{brain}")
    task = await settled(app, await started(app, steps=STEPS[:1]))
    assert "ask_owner" in offered[0] and task["state"] == "needs"
    [asked] = app.background.owner_questions.pending()
    await app.call("owner_questions.answer", {"id": asked["id"], "answer": "The first"})
    done = await settled(app, task, past=("needs", "running"))
    assert done["state"] == "review" and len(offered) == 2
    [step] = done["steps"]
    assert step["id"] == task["steps"][0]["id"] and step["attempts"] == 1 and step["result"] == "Three lists collected."


async def test_deleting_a_started_task_stops_its_work_and_removes_it(app):
    task = await started(app)
    assert await app.call("proactive.task_delete", {"task_id": task["id"]}) == {"deleted": True}

    async def ended():
        states = [row[0] for row in app._conn.execute("SELECT state FROM worker_tasks")]
        return states if all(state in FINAL_STATES for state in states) else None

    assert len(await until(ended)) == 1
    await asyncio.sleep(0.2)
    assert app._conn.execute("SELECT COUNT(*) FROM worker_tasks").fetchone()[0] == 1
    assert app._conn.execute("SELECT COUNT(*) FROM proactive_tasks WHERE id = ?", (task["id"],)).fetchone()[0] == 0
    assert (await app.call("proactive.overview"))["active"] == []


async def held(app, nth):
    reached, run, runs = asyncio.Event(), app.background._host.run, []

    async def hold(current, spec):
        runs.append(current.task_id)
        if len(runs) < nth:
            return await run(current, spec)
        reached.set()
        await asyncio.Event().wait()

    app.background._host.run = hold
    return reached


@pytest.mark.parametrize("nth", [1, 3], ids=["a step", "the result"])
async def test_closing_the_app_in_the_middle_of_a_task_goes_on_with_that_run_alone(app, tmp_path, nth):
    reached = await held(app, nth)
    task = await started(app)
    await asyncio.wait_for(reached.wait(), 90)
    later = tmp_path / "later"
    later.mkdir()
    with closing(sqlite3.connect(later / "raphael.db")) as left:
        app._conn.backup(left)
    again = App(data_dir=later, fake_llm=True, load_kit=lambda: SimpleNamespace())
    try:
        again.background.start()
        await again.call("proactive.overview")
        done = await settled(again, task)
        assert (done["state"], [step["attempts"] for step in done["steps"]]) == ("review", [1, 1])
        runs = [tuple(row) for row in again._conn.execute("SELECT member_id, state FROM worker_tasks ORDER BY id")]
        researcher, writer = (step["member_id"] for step in done["steps"])
        assert runs == ([(researcher, "interrupted"), (researcher, "done"), (writer, "done"), (0, "done")] if nth == 1 else
                        [(researcher, "done"), (writer, "done"), (0, "interrupted"), (0, "done")])
        told = (await again.call("agent.history.list", {"member_id": 0, "conversation_id": task["conversation_id"]}))["turns"]
        assert [(turn["task_step"]["member_id"] if "task_step" in turn else 0, turn["status"], bool(turn["text"]))
                for turn in reversed(told) if turn["id"] != task["run_turn_id"]] == [
                    (researcher, "done", True), (writer, "done", True), (0, "done", True)]
        assert (await again.call("agent.history.list", {"member_id": researcher}))["turns"] == []
    finally:
        await again.aclose()


async def test_signing_in_again_runs_only_a_stuck_steps_last_attempt_and_the_task_goes_on(app):
    run = app.background._host.run
    reached = await held(app, 1)
    task = await started(app)
    await asyncio.wait_for(reached.wait(), 90)
    refused = {"status": "failed", "kind": "error", "reason": SIGNIN_REASONS[0]}
    for _ in range(2):
        step = app.proactive.store.steps(task["id"])[0]
        app.background._store.finish(step.worker_task_id, "failed", prefix="", text="Signed out.", detail=None, reason=refused["reason"])
        app.proactive.worker_changed(step.worker_task_id, "failed")
    stuck = (await app.call("proactive.task", {"task_id": task["id"]}))["task"]
    assert (stuck["state"], stuck["waiting"]["kind"]) == ("needs", "stuck")
    app.background._host.run = run
    app.background._cli_of = lambda *_: "sample"
    await app.background._clean_sign_in_failures("sample")
    done = await settled(app, task, ("needs", "running"))
    assert done["state"] == "review" and all(step["result"] for step in done["steps"])
    assert app._conn.execute("SELECT COUNT(*) FROM worker_tasks").fetchone()[0] == 5
    assert done["steps"][0]["member_id"] == 0
    turns = (await app.call("agent.history.list", {"conversation_id": task["conversation_id"]}))["turns"]
    assert [turn["task_step"]["task_id"] for turn in turns if turn["question"] == STEPS[0]["goal"]] == [task["id"]]


async def test_a_new_install_starts_with_the_patrol_on_the_brief_off_and_nothing_proposed(app):
    app.proactive.start_routines()
    app.proactive.start_routines()
    await app.proactive._starting
    overview = await app.call("proactive.overview")
    assert [(item["key"], item["enabled"]) for item in overview["builtin"]] == [("brief", False), ("patrol", True)]
    routines = (await app.call("routines.list", {"member_id": 0}))["routines"]
    assert sorted(item["id"] for item in routines) == sorted(item["routine_id"] for item in overview["builtin"])
    assert all(item["enabled"] == bool(item["next_run"]) for item in routines)
    assert overview["proposals"] == [] and overview["active"] == [] and overview["ended"] == []
    app._conn.execute("UPDATE routines SET next_run_ms = ?", (app.members._now_ms(),))
    app.members.tick()
    assert app._conn.execute("SELECT COUNT(*) FROM routine_slots WHERE reason = 'held'").fetchone()[0] == 1
    assert app._conn.execute("SELECT COUNT(*) FROM agent_turns").fetchone()[0] == 0
    app.proactive.propose(kind="task", title="Review sample request", steps=STEPS, source="brief")
    patrol = next(item["routine_id"] for item in overview["builtin"] if item["key"] == "patrol")
    assert "turn_id" in await app.call("routines.run", {"id": patrol})
    text = app._conn.execute("SELECT text FROM worker_tasks ORDER BY id DESC LIMIT 1").fetchone()[0]
    assert text.startswith(PATROL_PROMPT.removesuffix(NOTHING_NEW)) and FIRST_LOOK in text and NOTHING_NEW not in text
    assert "- [waiting] Review sample request" in text


async def with_a_patrol(app):
    app.proactive.start_routines()
    await app.proactive._starting
    app.proactive._history.add(session_id="s0", question="Hello", route="answer", prefix="", text="Hi", status="done", source="app",
                               member_id=0, conversation_id=app.agent.conversations.main(0))
    return app.proactive._settings.get("proactive_routines")["patrol"]


def patrol_starts(app, routine_id, *replies):
    app.background._client = ScriptedModel(*replies)
    with app._conn:
        app._conn.execute("UPDATE routines SET next_run_ms = ? WHERE id = ?", (app.members._now_ms(), routine_id))
    assert app.members.tick() == [routine_id]
    return app._conn.execute("SELECT turn_id FROM routine_runs ORDER BY id DESC LIMIT 1").fetchone()[0]


async def run_ends(app, turn_id):
    async def read():
        return app._conn.execute("SELECT status FROM routine_runs WHERE turn_id = ? AND finished IS NOT NULL", (turn_id,)).fetchone()

    return (await until(read))[0]


async def shown(app):
    return (await app.call("agent.history.list"))["turns"]


async def found_nothing(app, routine_id):
    listed = (await app.call("routines.list", {"member_id": 0}))["routines"]
    return next(row for row in listed if row["id"] == routine_id).get("last_found_nothing", False)


async def raphael(app):
    return next(row for row in (await app.call("members.list", {"ui_language": "en"}))["members"] if row["id"] == 0)


async def test_a_patrol_that_finds_nothing_new_is_never_seen_and_holds_nothing_up(app):
    patrol, notes, looking, release = await with_a_patrol(app), [], asyncio.Event(), asyncio.Event()
    app.set_notifier(lambda method, params: notes.append(method))

    async def looks(**_):
        looking.set()
        await release.wait()
        return report("(pass)")

    turn_id = patrol_starts(app, patrol, looks)
    await asyncio.wait_for(looking.wait(), 90)
    [hello] = await shown(app)
    fresh = await app.call("agent.history.list", {"after_id": hello["id"], "turn_ids": [turn_id]})
    assert fresh["turns"] == [] and fresh["removed_ids"] == [turn_id]
    now = await raphael(app)
    assert (now["activity"], now["unread"], now["preview"]) == ("idle", False, "Hi")
    asked = await app.call("agent.ask", {"session_id": "s1", "text": "What is new?", "ui_language": "en", "source": "app"})
    assert asked["status"] == "done"
    await app.call("members.read", {"id": 0})
    notes.clear()
    release.set()
    assert await run_ends(app, turn_id) == "done" and await found_nothing(app, patrol)
    assert [turn["question"] for turn in await shown(app)] == ["What is new?", "Hello"]
    assert not (await raphael(app))["unread"] and not {"member.notice", "worker.report"} & set(notes)
    assert app._conn.execute("SELECT cost FROM routine_runs WHERE turn_id = ?", (turn_id,)).fetchone()[0] > 0


@pytest.mark.parametrize("replies,status", [
    ([report("A review from Sample waits.")], "done"),
    ([turn("", [use("nothing_like_it", {}, "c1")]), report("(pass)"), report("(pass)")], "error"),
], ids=["news", "a failure"])
async def test_a_patrol_with_news_or_a_failure_is_shown(app, replies, status):
    patrol = await with_a_patrol(app)
    turn_id = patrol_starts(app, patrol, *replies)
    assert await run_ends(app, turn_id) == status and not await found_nothing(app, patrol)
    said = (await shown(app))[0]
    assert (said["id"], said["status"]) == (turn_id, status) and said["text"] and "(pass)" not in json.dumps(said)
    assert status == "error" or said["text"] == "A review from Sample waits."
    assert (await raphael(app))["unread"]


def next_look(app):
    return app.members.store.routine(app.proactive._settings.get("proactive_routines")["patrol"]).next_run_ms


async def looks_soon(app):
    await asyncio.sleep(0)
    return 0 < next_look(app) - app.members._now_ms() <= 60_000


async def test_raphael_first_looks_around_a_minute_after_a_conversation_and_from_then_on_at_its_own_times(app):
    patrol = await with_a_patrol(app)
    assert await looks_soon(app)
    app.members.store.advance(patrol, next_run_ms=app.members._now_ms() + 3_600_000, ran_at_ms=None)
    talked = {"turn_id": app._conn.execute("SELECT MAX(id) FROM agent_turns").fetchone()[0], "member_id": 0}
    app._agent_notice("agent.turn", {**talked, "activity_only": True})
    assert not await looks_soon(app)
    app._agent_notice("agent.turn", talked)
    assert await looks_soon(app)
    assert await run_ends(app, patrol_starts(app, patrol, report("(pass)"))) == "done"
    regular = next_look(app)
    app._agent_notice("agent.turn", talked)
    assert not await looks_soon(app) and next_look(app) == regular


@pytest.mark.parametrize("method", sorted(CONNECTING))
async def test_an_app_connected_from_anywhere_is_looked_at_a_minute_later(app, method):
    patrol = await with_a_patrol(app)
    assert await run_ends(app, patrol_starts(app, patrol, report("(pass)"))) == "done"
    assert method in app.methods()

    async def connects(params):
        return {"connected": params["works"]}

    app._handlers[method] = connects
    await app.call(method, {"works": False})
    assert not await looks_soon(app)
    await app.call(method, {"works": True})
    assert await looks_soon(app)


async def test_an_idea_a_quiet_patrol_leaves_waits_in_the_list_of_ideas(app):
    patrol, notes = await with_a_patrol(app), []
    app.set_notifier(lambda method, params: notes.append(method))
    turn_id = patrol_starts(app, patrol, turn("", [use("proposal_create", {
        "kind": "task", "title": "Review sample request", "reason": "A review waits", "steps": STEPS}, "c1")]), report("(pass)"))
    assert await run_ends(app, turn_id) == "done" and [turn["question"] for turn in await shown(app)] == ["Hello"]
    assert [idea["title"] for idea in (await app.call("proactive.overview"))["proposals"]] == ["Review sample request"]
    assert "proactive.changed" in notes


async def test_a_patrol_the_owner_starts_is_shown_and_ends_with_its_line(app):
    patrol = await with_a_patrol(app)
    app.background._client = ScriptedModel(report("Nothing new."))
    turn_id = (await app.call("routines.run", {"id": patrol}))["turn_id"]
    assert (await shown(app))[0]["id"] == turn_id
    assert await run_ends(app, turn_id) == "done" and (await shown(app))[0]["text"] == "Nothing new."


async def all_quiet(app):
    async def read():
        return app._conn.execute("SELECT 1 FROM worker_tasks WHERE state IN ('queued', 'running', 'waiting')").fetchone() is None

    await until(read)


async def test_a_patrol_due_with_the_brief_leaves_the_word_to_it_and_the_next_one_runs(app):
    patrol = await with_a_patrol(app)
    await app.call("proactive.builtin_set", {"key": "brief", "enabled": True})
    brief = app.proactive._settings.get("proactive_routines")["brief"]

    def due(*routines):
        with app._conn:
            app._conn.execute(f"UPDATE routines SET next_run_ms = ? WHERE id IN ({','.join('?' * len(routines))})",
                              (app.members._now_ms(), *routines))

    app.background._client = ScriptedModel(*[report("A review from Sample waits.")] * 2)
    due(brief, patrol)
    app.members.tick()
    await all_quiet(app)
    assert [turn["text"] for turn in await shown(app)] == ["A review from Sample waits.", "Hi"]
    due(patrol)
    assert app.members.tick() == [patrol]
    await all_quiet(app)
    assert [run["status"] for run in (await app.call("routines.runs", {"routine_id": patrol}))["runs"]] == ["done", "skipped"]


async def test_a_patrol_deleted_while_it_looks_still_ends_unseen(app):
    patrol, looking, release = await with_a_patrol(app), asyncio.Event(), asyncio.Event()

    async def looks(**_):
        looking.set()
        await release.wait()
        return report("(pass)")

    patrol_starts(app, patrol, looks)
    await asyncio.wait_for(looking.wait(), 90)
    assert (await app.call("routines.delete", {"id": patrol}))["deleted"]
    release.set()
    await all_quiet(app)
    assert [turn["question"] for turn in await shown(app)] == ["Hello"]


async def test_a_patrol_cut_off_by_closing_the_app_goes_on_unseen(app, tmp_path):
    patrol, reached = await with_a_patrol(app), await held(app, 1)
    patrol_starts(app, patrol)
    await asyncio.wait_for(reached.wait(), 90)
    later = tmp_path / "later"
    later.mkdir()
    with closing(sqlite3.connect(later / "raphael.db")) as left:
        app._conn.backup(left)
    again = App(data_dir=later, fake_llm=True, load_kit=lambda: SimpleNamespace())
    try:
        again.background._client = ScriptedModel(report("(pass)"))
        again.background.start()
        [turn_id] = [row[0] for row in again._conn.execute("SELECT turn_id FROM routine_runs")]
        assert [turn["question"] for turn in await shown(again)] == ["Hello"]
        assert await run_ends(again, turn_id) == "done"
        assert [turn["question"] for turn in await shown(again)] == ["Hello"]
        assert not (await raphael(again))["unread"]
    finally:
        await again.aclose()
