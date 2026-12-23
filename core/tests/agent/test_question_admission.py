import asyncio

import pytest

from background.conftest import plugins, report  # noqa: F401
from raphael_core.agent.owner_questions import closed_by_message
from raphael_core.protocol import RpcError

from .test_narration import chat, typed
from .test_owner_questions import wired
from .test_send_now import FILE
from .test_service import make_rig  # noqa: F401


async def waiting(wired, client):
    agent, background = wired
    client.chats = [chat("", ("ask_owner", {"question": "How many guests?"}))]
    await typed(agent, "Prepare a dinner menu")
    [turn] = await agent.turns()
    [question] = turn["owner_questions"]
    assert question["state"] == "asked"
    assert background.task(question["task_id"]).state == "waiting"
    resumed = asyncio.Event()

    def resume(**kwargs):
        resumed.set()
        return report("Understood.")

    background.client.replies = [resume]
    return turn, question, resumed


async def test_editing_the_request_replaces_it_without_answering_its_question(wired, client):
    agent, background = wired
    turn, question, resumed = await waiting(wired, client)
    words = "Prepare a travel itinerary"
    client.chats = [chat("Here is the itinerary.")]
    edit = await agent.call("agent.ask", dict(session_id="edit", text=words, source="app", ui_language="en",
                                              conversation_id=turn["conversation_id"], replace_turn_id=turn["id"]))
    saved = background.service.owner_questions.get(question["id"])
    original = agent.history.get(turn["id"])
    assert (edit["turn_id"], original.question, resumed.is_set()) == (turn["id"], words, False)
    assert background.task(question["task_id"]).state == "cancelled"
    assert not saved or saved["state"] != "answered"


async def test_a_new_message_answers_the_question_without_replacing_the_request(wired, client):
    agent, background = wired
    turn, question, resumed = await waiting(wired, client)
    assert (await typed(agent, "Four"))["steered"]
    await asyncio.wait_for(resumed.wait(), 5)
    assert background.service.owner_questions.get(question["id"])["result"]["answer"] == "Four"
    assert agent.history.get(turn["id"]).question == turn["question"]


async def send_file(agent):
    return await agent.call("agent.ask", dict(session_id="file", source="app", ui_language="en",
                                              text="Read this instead", attachments=[FILE]))


@pytest.mark.parametrize("file", [True, False])
async def test_a_refused_message_leaves_the_question_waiting(wired, client, conn, file):
    agent, background = wired
    _, question, resumed = await waiting(wired, client)
    table = "agent_inbox" if file else "agent_turns"
    conn.execute(f"CREATE TEMP TRIGGER reject_message BEFORE INSERT ON {table} BEGIN SELECT RAISE(ABORT, 'full'); END")
    with pytest.raises(RpcError) as error:
        await (send_file(agent) if file else typed(agent, "Four"))
    assert error.value.data["admitted"] is False
    assert not agent.history.for_session("file" if file else "live-2")
    saved = background.service.owner_questions.get(question["id"])
    assert (saved["state"], background.task(question["task_id"]).state, resumed.is_set()) == ("asked", "waiting", False)


async def test_an_accepted_file_closes_the_question_after_the_message_is_saved(wired, client, conn, monkeypatch):
    agent, background = wired
    _, question, resumed = await waiting(wired, client)
    questions = background.service.owner_questions
    notify = questions.changed
    observed = []

    def changed(task_id):
        observed.append((conn.in_transaction, bool(agent.history.for_session("file"))))
        notify(task_id)

    monkeypatch.setattr(questions, "changed", changed)
    client.chats = [chat("File received.")]
    sent = await send_file(agent)
    assert observed == [(False, True)]
    await asyncio.wait_for(resumed.wait(), 5)
    assert agent.history.get(sent["turn_id"]).question == "Read this instead"
    assert background.service.owner_questions.get(question["id"])["result"] == closed_by_message("Read this instead")


@pytest.mark.parametrize("file", [True, False])
async def test_a_refused_question_update_rolls_back_the_whole_message(wired, client, conn, file):
    agent, background = wired
    _, question, resumed = await waiting(wired, client)
    conn.execute("CREATE TEMP TRIGGER leave_open BEFORE UPDATE OF result ON owner_questions BEGIN SELECT RAISE(ABORT, 'full'); END")
    with pytest.raises(RpcError) as error:
        await (send_file(agent) if file else typed(agent, "Four"))
    assert error.value.data["admitted"] is False
    assert not agent.history.for_session("file" if file else "live-2")
    assert background.service.owner_questions.get(question["id"])["state"] == "asked"
    assert background.task(question["task_id"]).state == "waiting"
    assert not resumed.is_set()
