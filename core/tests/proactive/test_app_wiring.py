import asyncio
from types import SimpleNamespace

import pytest

from raphael_core.app import App
from raphael_core.background.tasks import FINAL_STATES
from raphael_core.proactive.planning import PATROL_PROMPT

from .proactive_kit import STEPS

NEW = [{"goal": "Check the sample contract", "new_member": {"name": "Sample Counsel", "role": "contract review"}}]


@pytest.fixture
async def app(tmp_path):
    made = App(data_dir=tmp_path, fake_llm=True, load_kit=lambda: SimpleNamespace())
    for key in ("agent_model", "quick_model"):
        await made.call("settings.set", {"key": key, "value": "openai/gpt-6-luna"})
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


async def settled(app, task):
    async def read():
        view = (await app.call("proactive.task", {"task_id": task["id"]}))["task"]
        return view if view["state"] != "running" else None

    return await until(read)


async def test_the_background_engine_runs_each_step_as_its_member_and_the_result_is_filed(app):
    notes = []
    app.set_notifier(lambda method, params: notes.append((method, params)))
    main = app.agent.conversations.main(0)
    task = await started(app)
    assert task["state"] == "running"
    done = await settled(app, task)
    assert done["state"] == "done" and done["done"] == done["total"] == 2 and done["page_id"]
    assert [(step["state"], step["member_name"]) for step in done["steps"]] == [
        ("done", "Sample Researcher"), ("done", "Sample Writer")]
    assert all(step["result"] for step in done["steps"])
    assert [row[0] for row in app._conn.execute("SELECT state FROM worker_tasks ORDER BY id")] == ["done", "done"]
    overview = await app.call("proactive.overview")
    assert overview["counts"] == {"proposals": 0, "active": 0, "waiting": 0}
    assert [item["id"] for item in overview["ended"]] == [task["id"]]
    assert [item["page_id"] for item in overview["pages"]] == [done["page_id"]]
    assert ("proactive.changed", {"task_id": task["id"], "conversation_id": task["conversation_id"]}) in notes
    feed = app._conn.execute("SELECT text FROM agent_turns WHERE conversation_id = ? ORDER BY id DESC LIMIT 1", (main,)).fetchone()
    assert feed[0].endswith("Compare sample prices") and feed[0] != "Compare sample prices"


async def test_the_main_conversation_and_a_quick_question_are_as_before_beside_a_task(app):
    main = app.agent.conversations.main(0)
    task = await started(app)
    assert [row["id"] for row in (await app.call("conversations.list", {"member_id": 0}))["conversations"]] == [main]
    listed = (await app.call("conversations.list", {"member_id": 0, "tasks": True}))["conversations"]
    assert {main, task["conversation_id"]} <= {row["id"] for row in listed}
    asked = await app.call("agent.ask", {"session_id": "quick", "text": "Hello there", "ui_language": "en", "target_app": None,
                                         "destination": "quick"})
    assert asked["status"] == "done"
    last = app._conn.execute("SELECT conversation_id, question FROM agent_turns WHERE question = 'Hello there'").fetchone()
    assert tuple(last) == (main, "Hello there")
    assert app.agent.conversations.main(0) == main
    assert (await app.call("proactive.task", {"task_id": task["id"]}))["task"]["state"] in ("running", "done")


async def test_a_new_member_is_made_only_on_the_owners_yes_and_then_does_its_step(app):
    waiting = await started(app, NEW, "Review the sample contract")
    assert waiting["state"] == "needs" and waiting["waiting"]["kind"] == "create_member"
    assert app.members.find("Sample Counsel") is None
    no = await app.call("proactive.step_answer", {"task_id": waiting["id"], "step_id": waiting["steps"][0]["id"], "approved": False})
    assert no["status"] == "denied" and no["task"]["state"] == "stopped" and app.members.find("Sample Counsel") is None
    assert app._conn.execute("SELECT COUNT(*) FROM worker_tasks").fetchone()[0] == 0

    agreed = await started(app, NEW, "Review the sample contract again")
    yes = await app.call("proactive.step_answer", {"task_id": agreed["id"], "step_id": agreed["steps"][0]["id"], "approved": True})
    made = app.members.find("Sample Counsel")
    assert yes["status"] == "approved" and made is not None
    done = await settled(app, agreed)
    assert done["state"] == "done" and [step["member_id"] for step in done["steps"]] == [made.id, made.id]
    assert [tuple(row) for row in app._conn.execute("SELECT member_id, state FROM worker_tasks")] == [(made.id, "done")]


async def test_stopping_a_started_task_cancels_its_work_and_no_later_step_starts(app):
    task = await started(app)
    stopped = (await app.call("proactive.task_stop", {"task_id": task["id"]}))["task"]
    assert stopped["state"] == "stopped"

    async def ended():
        states = [row[0] for row in app._conn.execute("SELECT state FROM worker_tasks")]
        return states if all(state in FINAL_STATES for state in states) else None

    assert len(await until(ended)) == 1
    await asyncio.sleep(0.2)
    after = (await app.call("proactive.task", {"task_id": task["id"]}))["task"]
    assert after["state"] == "stopped" and after["steps"][1]["state"] == "todo"
    assert app._conn.execute("SELECT COUNT(*) FROM worker_tasks").fetchone()[0] == 1


async def test_a_new_install_starts_with_the_brief_and_the_patrol_on_and_nothing_proposed(app):
    app.proactive.start_routines()
    app.proactive.start_routines()
    await app.proactive._starting
    overview = await app.call("proactive.overview")
    assert [(item["key"], item["enabled"]) for item in overview["builtin"]] == [("brief", True), ("patrol", True)]
    routines = (await app.call("routines.list", {"member_id": 0}))["routines"]
    assert sorted(item["id"] for item in routines) == sorted(item["routine_id"] for item in overview["builtin"])
    assert all(item["enabled"] and item["next_run"] for item in routines)
    assert overview["proposals"] == [] and overview["active"] == [] and overview["ended"] == []
    assert await app.call("proactive.checkin") == {"started": False}
    app.proactive.propose(kind="task", title="Review sample request", steps=STEPS, source="brief")
    patrol = next(item["routine_id"] for item in overview["builtin"] if item["key"] == "patrol")
    assert "turn_id" in await app.call("routines.run", {"id": patrol})
    text = app._conn.execute("SELECT text FROM worker_tasks ORDER BY id DESC LIMIT 1").fetchone()[0]
    assert text.startswith(PATROL_PROMPT) and "- [waiting] Review sample request" in text
