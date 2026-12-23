import asyncio

import pytest

from .test_narration import chat, typed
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
