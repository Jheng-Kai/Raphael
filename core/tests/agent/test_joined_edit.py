import asyncio

import pytest
from harness_kit import message_args

from raphael_core.agent.chat_messages import REMINDER
from raphael_core.agent.cli import loop as cli
from raphael_core.agent.cli.drivers import Event
from raphael_core.brain.clis import CLI_IDS
from raphael_core.messaging.words import plain_replies

from .test_narration import chat, send, typed
from .test_send_message import cli_brain
from .test_service import make_rig, until

FIRST = "Is the table ready?"
READY = "The table is ready."
OLD = "Choose the red cup."
RED = "I chose red."
NEW = "Choose the blue cup."
BLUE = "I chose blue."
LATER = "Which cup did you choose?"


def conversation(rig):
    turns = [turn for turn in rig.history.list(limit=40) if turn.status != "withdrawn"]
    messages = rig.history.messages(turn.id for turn in turns)
    rows = []
    for turn in turns:
        rows.append((turn.read_id or turn.id, 0, turn.question))
        for item in messages.get(turn.id, []):
            if item["kind"] == "reply":
                rows.append((item.get("after_turn_id") or turn.id, 1, plain_replies([item["text"]])[0]))
    return [words for _, _, words in sorted(rows, key=lambda row: row[:2])]


async def replace(rig, turn_id):
    result = await rig.call("agent.ask", dict(session_id="edit", text=NEW, ui_language="en", source="app",
                                              member_id=0, replace_turn_id=turn_id))
    assert result["status"] == "done"


async def restart(make_rig, rig):
    await rig.aclose()
    opened = make_rig()
    opened.service.start()
    await until(lambda: not opened.service._drains)
    opened.typed_count = 10
    return opened


@pytest.mark.parametrize("sent", [True, False])
@pytest.mark.parametrize("when", ["ordinary", "running", "finished", "reopened"])
async def test_edit_keeps_only_the_answers_to_unchanged_messages(make_rig, client, sent, when):
    rig = make_rig()
    start, proceed, read, finish = [asyncio.Event() for _ in range(4)]
    prompts = []

    async def answer(**kwargs):
        if kwargs["messages"][-1]["role"] == "tool":
            return chat("")
        prompt = str(kwargs["messages"])
        prompts.append(prompt)
        if LATER in prompt:
            body = "The blue one."
        elif NEW in prompt:
            body = BLUE
        elif OLD in prompt:
            read.set()
            await finish.wait()
            body = RED
        else:
            assert FIRST in prompt
            start.set()
            await proceed.wait()
            body = READY
        return chat("", send(body)) if sent else chat(body)

    client.chats = [answer] * 12
    ordinary = when == "ordinary"
    task = asyncio.create_task(typed(rig, OLD if ordinary else FIRST))
    try:
        if not ordinary:
            await asyncio.wait_for(start.wait(), 3)
            turn = (await typed(rig, OLD))["turn_id"]
            proceed.set()
        await asyncio.wait_for(read.wait(), 3)
        if ordinary:
            turn = next(row.id for row in rig.history.list(limit=5) if row.question == OLD)
        if when in ("finished", "reopened"):
            finish.set()
            await task
            await until(lambda: not rig.service._drains)
            assert conversation(rig) == [FIRST, READY, OLD, RED]
            if when == "reopened":
                rig = await restart(make_rig, rig)
        await asyncio.wait_for(replace(rig, turn), 4)
    finally:
        finish.set()
        proceed.set()
        await asyncio.gather(task, return_exceptions=True)
    await until(lambda: not rig.service._drains)
    expected = [NEW, BLUE] if ordinary else [FIRST, READY, NEW, BLUE]
    assert conversation(rig) == expected
    assert OLD not in prompts[-1] and RED not in prompts[-1]
    rig = await restart(make_rig, rig)
    assert conversation(rig) == expected
    await typed(rig, LATER)
    assert all(item in prompts[-1] for item in [*expected, LATER])
    assert RED not in prompts[-1] and OLD not in prompts[-1]
    assert prompts[-1].count(BLUE) == 1


@pytest.mark.parametrize("brain", CLI_IDS)
@pytest.mark.parametrize("sent", [False, True])
@pytest.mark.parametrize("when", ["running", "finished", "reopened"])
async def test_edit_of_read_input_rebuilds_the_native_session_without_its_answer(make_rig, monkeypatch, brain, sent, when):
    rig = make_rig()
    ready, resume, read, finish = [asyncio.Event() for _ in range(4)]
    calls, steered, reminders = [], [], []

    async def steer(driver, text, **kwargs):
        steered.append(text)
        if queued := kwargs.get("queued"):
            queued.set_result(None)
        return True

    async def run(driver, **kwargs):
        if kwargs["user"].startswith(REMINDER):
            reminders.append(kwargs["session"])
            yield Event("final", "")
            return
        calls.append(kwargs)
        loop = next(iter(rig.service._owner_loops.values()))
        yield Event("session", kwargs["session"] or f"thread-{len(calls)}")
        yield Event("turn", "active")
        if len(calls) == 1:
            await loop._tool("ready", "send_message", message_args(READY))
            ready.set()
            await resume.wait()
            if brain != "codex":
                if words := await loop._words_meanwhile("work"):
                    steered.append(words)
                await until(lambda: loop._responding)
            read.set()
            await finish.wait()
            body = RED
        elif NEW in kwargs["user"]:
            body = BLUE
        else:
            body = "The blue one."
        if sent:
            await loop._tool("answer", "send_message", message_args(body))
            yield Event("final", "Private.")
        else:
            yield Event("final", body)

    def connect():
        cli_brain(rig, monkeypatch, brain, run)
        monkeypatch.setattr(cli.Driver, "steer", steer)

    connect()
    task = asyncio.create_task(typed(rig, FIRST))
    try:
        await asyncio.wait_for(ready.wait(), 4)
        turn = (await typed(rig, OLD))["turn_id"]
        resume.set()
        await asyncio.wait_for(read.wait(), 4)
        assert len(steered) == 1 and OLD in steered[0]
        if when != "running":
            finish.set()
            await task
            await until(lambda: not rig.service._drains)
            assert conversation(rig) == [FIRST, READY, OLD, RED]
            if when == "reopened":
                rig = await restart(make_rig, rig)
                connect()
        await asyncio.wait_for(replace(rig, turn), 4)
    finally:
        resume.set()
        finish.set()
        await asyncio.gather(task, return_exceptions=True)
    await until(lambda: not rig.service._drains)
    assert conversation(rig) == [FIRST, READY, NEW, BLUE]
    assert len(calls) == 2 and not calls[1]["session"]
    assert reminders == ([] if sent else ["thread-2"] if when == "running" else ["thread-1", "thread-2"])
    assert all(text in calls[1]["user"] for text in (FIRST, READY, NEW))
    assert OLD not in calls[1]["user"] and RED not in calls[1]["user"]
    rig = await restart(make_rig, rig)
    connect()
    assert conversation(rig) == [FIRST, READY, NEW, BLUE]
    await typed(rig, LATER)
    assert calls[-1]["session"] == "thread-2"
    assert LATER in calls[-1]["user"] and OLD not in calls[-1]["user"] and RED not in calls[-1]["user"]


async def test_editing_one_of_two_additions_keeps_the_answer_to_the_other(make_rig, client):
    rig = make_rig()
    start, proceed, read, finish = [asyncio.Event() for _ in range(4)]
    other, other_reply = "Also bring a plate.", "Here is the plate."

    async def original(**kwargs):
        start.set()
        await proceed.wait()
        return chat("", send(READY))

    async def first(**kwargs):
        read.set()
        await finish.wait()
        return chat("", send(RED))

    client.chats = [original, first, chat("", send(other_reply)), chat("Private."),
                    chat("", send(BLUE)), chat("Private."), chat("Noted.")]
    task = asyncio.create_task(typed(rig, FIRST))
    try:
        await asyncio.wait_for(start.wait(), 3)
        old = (await typed(rig, OLD))["turn_id"]
        proceed.set()
        await asyncio.wait_for(read.wait(), 3)
        await typed(rig, other)
    finally:
        proceed.set()
        finish.set()
        await task
    await until(lambda: not rig.service._drains)
    assert conversation(rig) == [FIRST, READY, OLD, RED, other, other_reply]
    await replace(rig, old)
    expected = [FIRST, READY, other, other_reply, NEW, BLUE]
    assert conversation(rig) == expected
    await typed(rig, LATER)
    history = str(client.chat_calls[-1]["messages"])
    assert all(history.count(text) == 1 for text in expected)
    assert OLD not in history and RED not in history
