import asyncio

from background.conftest import plugins, report  # noqa: F401

from .test_narration import chat, typed
from .test_owner_questions import wired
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
