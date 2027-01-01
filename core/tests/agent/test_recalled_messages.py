import asyncio

import pytest

from .test_narration import chat, send, typed
from .test_service import make_rig, until  # noqa: F401


def prompt(call):
    return str(call["messages"])


@pytest.mark.parametrize("joins", [True, False])
async def test_a_later_request_remembers_the_passage_quoted_during_or_between_turns(make_rig, client, joins):
    rig = make_rig()
    writing, go = asyncio.Event(), asyncio.Event()

    async def slow(**kwargs):
        writing.set()
        await go.wait()
        return chat("Checking", ("local_time", {}))

    client.chats = [slow, chat("Noted."), *([] if joins else [chat("Noted too.")]), chat("You chose it.")]
    first = asyncio.create_task(typed(rig, "Give me two plans"))
    await asyncio.wait_for(writing.wait(), 5)
    if not joins:
        go.set()
        await first
        await until(lambda: not rig.service._drains)
    quote = {"text": "Plan B: take the night train", "author": "Raphael"}
    await rig.call("agent.ask", {"session_id": "quoted", "source": "app", "text": "Use this one", "ui_language": "en", "quote": quote})
    go.set()
    await first
    await until(lambda: not rig.service._drains)
    assert "night train" in "".join(prompt(call) for call in client.chat_calls)
    await typed(rig, "Which plan did I choose?")
    last = prompt(client.chat_calls[-1])
    assert "Use this one" in last
    assert "night train" in last


async def stopped_work(make_rig, client, stop):
    rig = make_rig()
    looking = asyncio.Event()

    async def never(**kwargs):
        looking.set()
        await asyncio.Event().wait()

    client.chats = [chat("", send("I will sort the wiki now."), ("local_time", {})), *([never] if stop else [chat("", send("Sorted.")), chat("")]), chat("You stopped it.")]
    task = asyncio.create_task(typed(rig, "Sort the wiki"))
    if stop:
        await asyncio.wait_for(looking.wait(), 2)
        turn = rig.history.list(limit=1)[0]
        await rig.call("agent.history.stop", {"session_id": turn.session_id, "member_id": 0, "turn_id": turn.id})
    await asyncio.gather(task, return_exceptions=True)
    await until(lambda: not rig.service._drains)
    await typed(rig, "Why did the work end?")
    return prompt(client.chat_calls[-1])


async def test_a_later_request_distinguishes_stopped_work_from_a_failure(make_rig, client):
    told = await stopped_work(make_rig, client, True)
    assert "Sort the wiki" in told and "I will sort the wiki now." in told
    assert "it was stopped" in told and "it failed" not in told


async def test_a_later_request_keeps_finished_work_complete(make_rig, client):
    told = await stopped_work(make_rig, client, False)
    assert "Sorted." in told and "it was stopped" not in told and "it failed" not in told
