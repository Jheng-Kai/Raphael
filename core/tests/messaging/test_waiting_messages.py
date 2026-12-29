import asyncio
import json

import pytest

from raphael_core.messaging.channels.base import Attachment, Incoming
from raphael_core.messaging.config import MessagingStore
from raphael_core.messaging.waiting import FILE_NAME, KEPT_SECONDS, MAX_STARTS, WaitingMessages

from .test_redelivery import KINDS, chat_of  # noqa: F401


async def quit_while_answering(chat, *messages):
    chat.model.hold = asyncio.Event()
    for number, text in enumerate(messages, 1):
        assert chat.board._deliver(chat.make(number, text)) is True
    async with asyncio.timeout(10):
        while not chat.model.invocations:
            await asyncio.sleep(0.01)
    await chat.stop()
    chat.model.hold = None


async def answered(chat):
    async with asyncio.timeout(10):
        await asyncio.sleep(0)
        await asyncio.gather(*chat.board._tasks)
    return sorted(turn["question"] for turn in await chat.turns() if turn["question"] and turn["status"] == "done")


@pytest.mark.parametrize("kind", KINDS)
async def test_messages_that_were_waiting_when_the_app_quit_are_answered_after_the_next_start(chat_of, kind):  # noqa: F811
    chat = await chat_of(kind)
    await quit_while_answering(chat, "first question", "second question")
    chat.sent.clear()
    await chat.start()
    questions = ["first question", "second question"]
    assert await answered(chat) == questions
    replies = list(chat.sent)
    for question in questions:
        assert sum(question in text for _, text in replies) == 1
    await chat.restart()
    assert await answered(chat) == questions
    assert chat.sent == replies


async def test_an_answered_message_and_a_command_are_not_kept(chat_of, tmp_path):  # noqa: F811
    chat = await chat_of("telegram")
    await chat.deliver(1, "hello there")
    await chat.deliver(2, "/stop")
    assert MessagingStore(tmp_path).waiting.after_a_start("telegram") == []


async def test_a_waiting_message_of_someone_who_is_no_longer_paired_is_not_answered(chat_of):  # noqa: F811
    chat = await chat_of("telegram")
    await quit_while_answering(chat, "first question", "second question")
    calls = chat.model.invocations
    await chat.start()
    chat.app.messaging._config.channel("telegram").allowed.clear()
    assert await answered(chat) == [] and chat.model.invocations == calls


async def test_disconnecting_an_account_forgets_what_waited_there(chat_of, tmp_path):  # noqa: F811
    chat = await chat_of("telegram")
    chat.model.hold = asyncio.Event()
    assert chat.board._deliver(chat.make(1, "hello there")) is True
    assert "hello there" in (tmp_path / FILE_NAME).read_text(encoding="utf-8")
    await chat.app.messaging._disconnect("telegram", {})
    assert "hello there" not in (tmp_path / FILE_NAME).read_text(encoding="utf-8")


def an_album(number):
    return Incoming("42", "42", "Ann", attachments=[Attachment("image", f"photo-{number}", "image/jpeg", 10, "photo.jpg")],
                    caption="Sort these" if number == 1 else None, group="album", message_id=str(number))


def test_a_message_is_kept_once_with_its_files_until_it_is_dropped(tmp_path):
    waiting = WaitingMessages(tmp_path)
    assert [waiting.keep("telegram", an_album(number)) for number in (1, 2, 1)] == [True, True, False]
    assert waiting.keep("member:3:telegram", an_album(1))
    assert WaitingMessages(tmp_path).after_a_start("telegram") == [an_album(1), an_album(2)]
    waiting.drop("telegram", "42", ["1", "2"])
    assert WaitingMessages(tmp_path).after_a_start("telegram") == []
    assert WaitingMessages(tmp_path).after_a_start("member:3:telegram") == [an_album(1)]


def test_a_message_is_not_taken_up_forever(tmp_path):
    now = [1_000_000.0]
    WaitingMessages(tmp_path, lambda: now[0]).keep("telegram", an_album(1))
    found = [len(WaitingMessages(tmp_path, lambda: now[0]).after_a_start("telegram")) for _ in range(MAX_STARTS + 1)]
    assert found == [1] * MAX_STARTS + [0]
    WaitingMessages(tmp_path, lambda: now[0]).keep("telegram", an_album(2))
    now[0] += KEPT_SECONDS + 1
    assert WaitingMessages(tmp_path, lambda: now[0]).after_a_start("telegram") == []


@pytest.mark.parametrize("content", ["", "{", "[1]", json.dumps([{"account": "telegram"}]), json.dumps({"a": 1})])
def test_a_damaged_file_stops_nothing(tmp_path, content):
    (tmp_path / FILE_NAME).write_text(content, encoding="utf-8")
    waiting = WaitingMessages(tmp_path)
    assert waiting.after_a_start("telegram") == [] and waiting.keep("telegram", an_album(1))
