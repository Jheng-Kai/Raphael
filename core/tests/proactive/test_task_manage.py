import json
from types import SimpleNamespace

import pytest

from raphael_core.app import App
from raphael_core.management import ORIGIN_TURN
from raphael_core.protocol import RpcError

from background.conftest import call, turn, use
from harness_kit import ScriptedModel

from .proactive_kit import STEPS, Desk


@pytest.fixture
def desk(rig, conn):
    found = Desk(rig, conn)
    found.settings.set("action_mode", "bypass")
    return found


@pytest.fixture
async def app(tmp_path):
    made = App(data_dir=tmp_path, fake_llm=True, load_kit=lambda: SimpleNamespace())
    for key, value in (("agent_model", "openai/gpt-6-luna"), ("quick_model", "openai/gpt-6-luna")):
        await made.call("settings.set", {"key": key, "value": value})
    yield made
    await made.aclose()


def idea(service, title, **fields):
    return service.propose(kind="task", title=title, source="brief", **{"steps": STEPS, **fields})[0]


async def ask(desk, slime, action, **arguments):
    origin = desk.history.add(session_id="chat", question="Please", route="answer", prefix="", text="", status="running",
                              source="app", member_id=slime, conversation_id=desk.conversations.main(slime))
    token = ORIGIN_TURN.set(origin)
    try:
        return await desk.rig.service.admin_tool(slime, "task_manage", {"action": action, "arguments": arguments}, interactive=True)
    finally:
        ORIGIN_TURN.reset(token)


@pytest.mark.parametrize("raphael", [True, False])
async def test_any_slime_does_for_the_owner_what_the_ideas_and_tasks_lists_can(desk, raphael):
    researcher, writer = desk.team()
    slime = 0 if raphael else writer
    stale, wanted, unwanted = (idea(desk.service, title) for title in ("Stale sample", "Compare sample prices", "Unwanted sample"))
    board = await ask(desk, slime, "task_board")
    assert sorted((item["id"], item["title"]) for item in board["ideas"]) == [
        (stale.id, "Stale sample"), (wanted.id, "Compare sample prices"), (unwanted.id, "Unwanted sample")]
    assert board["tasks"] == [] and all(item["made"] == board["now"] for item in board["ideas"])
    assert await ask(desk, slime, "idea_skip", id=stale.id) == {"skipped": True}
    assert await ask(desk, slime, "idea_dismiss", id=unwanted.id) == {"dismissed": True}
    assert (await ask(desk, slime, "idea_like", id=wanted.id, liked=True))["proposal"]["liked"] is True
    ledger = desk.service.ledger()
    assert "[skipped] Stale sample" in ledger and "[not_wanted] Unwanted sample" in ledger

    feed = len(desk.turns(desk.conversations.main(0)))
    task = (await ask(desk, slime, "idea_start", id=wanted.id))["task"]
    assert task["state"] == "running" and [item["member_id"] for item in desk.work()] == [researcher]
    [card] = [line for line in desk.turns(desk.conversations.main(0))[feed:] if line["source"] == "proactive"]
    assert not card["question"] and not card["text"] and desk.events(card["id"])[0]["task_id"] == task["id"]
    for _ in range(3):
        desk.end(desk.worker(task, 1), "failed")
    stuck = (await ask(desk, slime, "task_read", task_id=task["id"]))["task"]
    assert stuck["state"] == "needs"
    given = await ask(desk, slime, "task_hand_on", task_id=task["id"], step_id=stuck["steps"][0]["id"], member_id=writer)
    assert given["status"] == "assigned" and desk.work()[-1]["member_id"] == writer

    looked = await desk.finished(title="Another sample task")
    assert (await ask(desk, slime, "task_finish", task_id=looked["id"]))["task"]["state"] == "done"
    board = await ask(desk, slime, "task_board")
    assert [(item["task_id"], item["state"], item["steps_done"]) for item in board["tasks"]] == [
        (task["id"], "running", "0/2"), (looked["id"], "done", "2/2")]
    assert await ask(desk, slime, "task_delete", task_id=task["id"]) == {"deleted": True}
    assert [item["task_id"] for item in (await ask(desk, slime, "task_board"))["tasks"]] == [looked["id"]]


async def test_a_new_slime_an_idea_needs_is_still_the_owners_card_when_a_slime_starts_it(desk):
    desk.settings.set("action_mode", "ask")
    desk.team()
    found = idea(desk.service, "Check the sample contract",
                 steps=[{"goal": "Check it", "new_member": {"name": "Sample Counsel", "role": "contract review"}}])
    task = (await ask(desk, 0, "idea_start", id=found.id))["task"]
    assert task["state"] == "needs" and task["waiting"]["kind"] == "create_member"
    assert desk.rig.service.find("Sample Counsel") is None


async def test_a_task_is_not_deleted_from_its_own_conversation_by_a_slime(desk):
    desk.team()
    task = await desk.task()
    token = ORIGIN_TURN.set(task["run_turn_id"])
    try:
        with pytest.raises(RpcError) as own:
            await desk.rig.service.admin_tool(0, "task_manage", {"action": "task_delete", "arguments": {"task_id": task["id"]}}, interactive=True)
    finally:
        ORIGIN_TURN.reset(token)
    assert own.value.data == {"kind": "own_conversation"} and (await desk.view(task))["state"] == "running"
    assert await desk.rig.call("proactive.task_delete", {"task_id": task["id"]}) == {"deleted": True}


async def test_a_slime_asked_to_clear_stale_ideas_finds_the_tool_and_clears_them(app):
    writer = app.members.store.create_member(name="Sample Writer", role="copy and wording")
    stale, fresh = (idea(app.proactive, title, steps=[{"goal": "Look"}]) for title in ("Stale sample", "Fresh sample"))
    app.agent._client = model = ScriptedModel(
        turn(calls=[call("find_tools", {"query": "skip ideas"})]),
        turn(calls=[use("task_manage", {"action": "task_board", "arguments": {}})]),
        turn(calls=[use("task_manage", {"action": "idea_skip", "arguments": {"id": stale.id}})]),
        turn(json.dumps({"text": "One stale idea is gone.", "detail": "", "memory": []})))
    done = await app.call("agent.ask", {"session_id": "chat", "text": "Clear the stale ideas", "ui_language": "en",
                                        "source": "app", "member_id": writer.id})
    assert done["status"] == "done" and done["text"] == "One stale idea is gone."
    results = [str(message.get("content")) for message in model.chat_calls[-1]["messages"] if message.get("role") == "tool"]
    assert "idea_skip" in results[0] and "Stale sample" in results[1] and "skipped" in results[2]
    assert [item["id"] for item in (await app.call("proactive.overview"))["proposals"]] == [fresh.id]
