import asyncio
import contextlib
from types import SimpleNamespace

import pytest

from raphael_core.app import App, EchoClient
from raphael_core.messaging.channels import discord, slack, telegram
from raphael_core.messaging.channels.base import ChannelError
from raphael_core.messaging.core import Switchboard


class CountingModel(EchoClient):
    def __init__(self):
        super().__init__()
        self.invocations = 0

    async def complete_json(self, **kwargs):
        self.invocations += 1
        return await super().complete_json(**kwargs)

    async def decide(self, **kwargs):
        self.invocations += 1
        return await super().decide(**kwargs)

    async def plan_tools(self, **kwargs):
        self.invocations += 1
        return await super().plan_tools(**kwargs)

    async def chat_tools(self, **kwargs):
        self.invocations += 1
        return await super().chat_tools(**kwargs)

    async def chat_text(self, **kwargs):
        self.invocations += 1
        return await super().chat_text(**kwargs)


class FakeChannel:
    error = None
    retries_rate_limits = True

    def __init__(self, kind, sent, fault):
        self.kind, self.sent, self.fault = kind, sent, fault

    async def run(self, deliver):
        await asyncio.Event().wait()

    async def send(self, chat, text):
        if self.fault["send"]:
            raise ChannelError("network")
        self.sent.append((chat, text))

    async def send_attachment(self, chat, file):
        return True

    @contextlib.asynccontextmanager
    async def busy(self, chat):
        yield

    async def fetch(self, attachment, limit):
        raise AssertionError("no attachment expected")


def telegram_message(message_id, text, chat=42):
    return telegram._incoming({
        "update_id": message_id,
        "message": {
            "message_id": message_id,
            "chat": {"id": chat, "type": "private"},
            "from": {"id": chat, "is_bot": False, "first_name": "Ann"},
            "text": text,
        },
    })


def slack_message(message_id, text, chat="D42"):
    return slack.incoming({
        "type": "message", "channel_type": "im", "channel": chat, "user": "U42", "text": text,
        "ts": f"1700000000.{message_id:06d}",
    })


def discord_message(message_id, text, chat="900"):
    return discord.incoming({
        "id": str(1000 + message_id), "channel_id": chat, "author": {"id": "U42", "username": "ann"}, "content": text,
    })


MAKE = {"telegram": telegram_message, "slack": slack_message, "discord": discord_message}
KINDS = list(MAKE)


class Chat:

    def __init__(self, directory, kind):
        self.directory, self.kind, self.make = directory, kind, MAKE[kind]
        self.model = CountingModel()
        self.sent = []
        self.fault = {"send": False}
        self.app = self.board = None

    async def start(self):
        self.app = App(data_dir=self.directory, fake_llm=True, model_client=self.model, load_kit=lambda: SimpleNamespace())
        self.board = Switchboard(
            FakeChannel(self.kind, self.sent, self.fault),
            ask=self.app._ask_from_messaging,
            stop=self.app._stop_from_messaging,
            is_allowed=lambda user: True,
            chat_allowed=lambda chat: True,
            language=lambda: "en",
        )

    async def deliver(self, message_id, text):
        assert self.board._deliver(self.make(message_id, text)) is True
        await asyncio.gather(*self.board._tasks)

    async def restart(self):
        await self.stop()
        await self.start()

    async def stop(self):
        await self.board.aclose()
        await self.app.aclose()

    async def turns(self):
        return (await self.app.call("agent.history.list", {}))["turns"]


@pytest.fixture
async def chat_of(tmp_path):
    made = []

    async def build(kind):
        chat = Chat(tmp_path, kind)
        await chat.start()
        made.append(chat)
        return chat

    yield build
    for chat in made:
        await chat.stop()


@pytest.mark.parametrize("kind", KINDS)
async def test_a_message_delivered_again_is_one_turn_and_one_model_call(chat_of, kind):
    chat = await chat_of(kind)
    await chat.deliver(7, "hello there")
    calls = chat.model.invocations
    assert len(await chat.turns()) == 1 and calls >= 1 and len(chat.sent) == 1
    await chat.deliver(7, "hello there")
    await chat.restart()
    await chat.deliver(7, "hello there")
    assert len(await chat.turns()) == 1
    assert chat.model.invocations == calls
    assert len(chat.sent) == 1


@pytest.mark.parametrize("kind", KINDS)
async def test_other_messages_of_the_same_chat_are_still_answered(chat_of, kind):
    chat = await chat_of(kind)
    await chat.deliver(7, "first")
    await chat.deliver(8, "second")
    assert sorted(turn["question"] for turn in await chat.turns()) == ["first", "second"]
    assert len(chat.sent) == 2


async def test_the_same_message_id_in_another_chat_is_another_message(chat_of):
    chat = await chat_of("telegram")
    assert chat.board._deliver(telegram_message(7, "same id", chat=42)) is True
    assert chat.board._deliver(telegram_message(7, "same id", chat=43)) is True
    await asyncio.gather(*chat.board._tasks)
    assert len(await chat.turns()) == 2


async def test_an_album_delivered_again_is_asked_under_the_same_key():
    from raphael_core.messaging.core import Switchboard

    keys = []

    async def ask(session, text, language, source, /, *, attachments=(), message=None):
        keys.append(message)
        return ""

    async def stop(session):
        return False

    async def fetch(attachment, limit):
        return b"\xff\xd8\xff\xe0" + b"\x00" * 32

    channel = FakeChannel("telegram", [], {"send": False})
    channel.fetch = fetch
    board = Switchboard(channel, ask=ask, stop=stop, is_allowed=lambda user: True, chat_allowed=lambda chat: True,
                        language=lambda: "en", album_wait=0)

    def photo(number):
        return telegram._incoming({
            "update_id": number,
            "message": {
                "message_id": number, "media_group_id": "album",
                "chat": {"id": 42, "type": "private"}, "from": {"id": 42, "is_bot": False},
                "photo": [{"file_id": f"file{number}", "width": 10, "height": 10}],
            },
        })

    for order in ((11, 12), (12, 11)):
        for number in order:
            board._deliver(photo(number))
        while board._tasks:
            await asyncio.sleep(0.01)
    assert keys == ["11,12", "11,12"]
