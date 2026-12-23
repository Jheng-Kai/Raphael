import asyncio

from .test_narration import chat, typed
from .test_service import make_rig, until  # noqa: F401


def shown(rig):
    turns = [turn for turn in rig.history.list(limit=50) if turn.status != "withdrawn"]
    messages = rig.history.messages(turn.id for turn in turns)
    lines = []
    for turn in turns:
        lines.append((turn.read_id or turn.id, 0, turn.question))
        for line in messages.get(turn.id, []):
            if line["kind"] == "reply":
                lines.append((line.get("after_turn_id") or turn.id, 1, line["text"].removeprefix("\u300aAnswer. ").removesuffix("\u300b")))
    return [text for _, _, text in sorted(lines, key=lambda item: item[:2])]


async def test_an_answer_written_before_a_message_was_read_stays_above_it(make_rig, client):
    rig = make_rig()
    writing, go = asyncio.Event(), asyncio.Event()

    async def first(**kwargs):
        writing.set()
        await go.wait()
        return chat("The answer to A.")

    client.chats = [first, chat("The answer to B.")]
    task = asyncio.create_task(typed(rig, "Message A"))
    await asyncio.wait_for(writing.wait(), 2)
    await typed(rig, "Message B")
    go.set()
    await task
    await until(lambda: not rig.service._drains)
    assert "Message B" not in str(client.chat_calls[0]["messages"])
    assert shown(rig) == ["Message A", "The answer to A.", "Message B", "The answer to B."]


async def test_words_sent_between_answers_keep_their_order(make_rig, client):
    rig = make_rig()
    client.chats = [chat("The answer to A."), chat("The answer to B.")]
    await typed(rig, "Message A")
    await until(lambda: not rig.service._drains)
    await typed(rig, "Message B")
    await until(lambda: not rig.service._drains)
    assert shown(rig) == ["Message A", "The answer to A.", "Message B", "The answer to B."]
