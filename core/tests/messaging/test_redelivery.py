import asyncio
import contextlib
from types import SimpleNamespace

import pytest

from raphael_core.agent.history import AgentHistory
from raphael_core.agent.receipts import ChannelReceipts
from raphael_core.app import App, EchoClient
from raphael_core.brain import db
from raphael_core.messaging.channels import discord, slack, telegram
from raphael_core.messaging.channels.base import ChannelError, ChannelType, Identity
from raphael_core.messaging.config import AllowedUser
from raphael_core.messaging.core import Switchboard
from raphael_core.messaging.service import secret_name


class Crash(BaseException):
    pass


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
        if self.fault["send"] and self.fault["send"] in (True, text):
            raise ChannelError("network")
        self.sent.append((chat, text))
        if self.fault["crash"]:
            raise Crash()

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
PEOPLE = {"telegram": ("42", "42"), "slack": ("U42", "D42"), "discord": ("U42", "900")}
KINDS = list(MAKE)


def type_of(kind, channel):
    async def check(secrets, http):
        return Identity("bot", "bot")

    return ChannelType(kind, ("token",), lambda params: {"token": "secret-token"}, check, lambda secrets, http: channel)


class Chat:
    def __init__(self, directory, kind):
        self.directory, self.kind, self.make = directory, kind, MAKE[kind]
        self.model = CountingModel()
        self.sent = []
        self.fault = {"send": False, "crash": False}
        self.app = None

    async def start(self):
        self.app = App(data_dir=self.directory, fake_llm=True, model_client=self.model, load_kit=lambda: SimpleNamespace())
        service = self.app.messaging
        channel = FakeChannel(self.kind, self.sent, self.fault)
        service._base_types = {self.kind: type_of(self.kind, channel)}
        service._types = dict(service._base_types)
        user, chat = PEOPLE[self.kind]
        config = service._config.channel(self.kind)
        config.enabled, config.bot_id, config.allowed = True, "bot", [AllowedUser(user, "Ann", chat)]
        service._vault.set(secret_name(self.kind, "token"), "secret-token")
        service.start()

    @property
    def board(self):
        return self.app.messaging._running[self.kind].switchboard

    async def deliver(self, message_id, text):
        board = self.board
        assert board._deliver(self.make(message_id, text)) is True
        await asyncio.gather(*board._tasks)

    async def restart(self):
        await self.stop()
        await self.start()

    async def stop(self):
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
    keys = []

    async def ask(session, text, language, source, /, *, attachments=(), message=None):
        keys.append(message)
        return ""

    async def stop(session):
        return False

    async def fetch(attachment, limit):
        return b"\xff\xd8\xff\xe0" + b"\x00" * 32

    channel = FakeChannel("telegram", [], {"send": False, "crash": False})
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


@pytest.mark.parametrize("kind", KINDS)
async def test_a_reply_that_failed_to_send_goes_out_when_the_message_comes_again(chat_of, kind):
    chat = await chat_of(kind)
    chat.fault["send"] = True
    await chat.deliver(7, "hello there")
    calls = chat.model.invocations
    assert chat.sent == [] and len(await chat.turns()) == 1 and calls >= 1
    chat.fault["send"] = False
    await chat.restart()
    await chat.deliver(7, "hello there")
    assert len(chat.sent) == 1
    assert len(await chat.turns()) == 1 and chat.model.invocations == calls
    await chat.deliver(7, "hello there")
    await chat.restart()
    await chat.deliver(7, "hello there")
    assert len(chat.sent) == 1 and chat.model.invocations == calls


@pytest.mark.parametrize("kind", KINDS)
async def test_a_reply_that_failed_to_send_is_retried_without_the_message_coming_again(chat_of, kind):
    chat = await chat_of(kind)
    chat.fault["send"] = True
    await chat.deliver(7, "hello there")
    calls = chat.model.invocations
    assert chat.sent == []
    chat.fault["send"] = False
    await chat.app.messaging.resend_unsent(kind, settle=0)
    assert len(chat.sent) == 1 and chat.model.invocations == calls and len(await chat.turns()) == 1
    await chat.app.messaging.resend_unsent(kind, settle=0)
    await chat.deliver(7, "hello there")
    assert len(chat.sent) == 1


async def test_a_reply_that_is_still_being_sent_is_not_sent_again_by_the_retry(chat_of):
    chat = await chat_of("telegram")
    chat.fault["send"] = True
    await chat.deliver(7, "hello there")
    chat.fault["send"] = False
    turn = (await chat.turns())[0]["id"]
    chat.board._telling.add(turn)
    await chat.app.messaging.resend_unsent("telegram", settle=0)
    assert chat.sent == []
    chat.board._telling.discard(turn)
    await chat.app.messaging.resend_unsent("telegram", settle=0)
    assert len(chat.sent) == 1


async def test_a_reply_sent_just_before_the_core_stopped_is_sent_again_rather_than_lost(chat_of):
    chat = await chat_of("telegram")
    chat.fault["crash"] = True
    with pytest.raises(Crash):
        await chat.deliver(7, "hello there")
    calls = chat.model.invocations
    assert len(chat.sent) == 1
    chat.fault["crash"] = False
    await chat.restart()
    await chat.deliver(7, "hello there")
    assert len(chat.sent) == 2 and chat.sent[0] == chat.sent[1]
    assert len(await chat.turns()) == 1 and chat.model.invocations == calls
    await chat.restart()
    await chat.deliver(7, "hello there")
    assert len(chat.sent) == 2


async def test_a_message_whose_turn_was_cut_short_by_a_stop_is_answered_when_it_comes_again(chat_of):
    chat = await chat_of("telegram")
    chat.fault["send"] = True
    await chat.deliver(7, "hello there")
    calls = chat.model.invocations
    chat.fault["send"] = False
    with chat.app._conn:
        chat.app._conn.execute("UPDATE agent_turns SET status='expired', text='', prefix=''")
    await chat.restart()
    await chat.deliver(7, "hello there")
    assert len(chat.sent) == 1 and chat.model.invocations > calls


def a_turn():
    conn = db.connect(":memory:")
    turn = AgentHistory(conn).add(session_id="telegram:42", question="hi", route="answer", prefix="", text="a", status="done")
    receipts = ChannelReceipts(conn, lambda: 1)
    receipts.claim("telegram:42#7", turn)
    return receipts, turn


async def test_a_reply_of_several_messages_is_resumed_where_a_failed_send_stopped():
    receipts, turn = a_turn()
    sent, fault = [], {"send": "two", "crash": False}
    board = Switchboard(FakeChannel("telegram", sent, fault), ask=None, stop=None, is_allowed=lambda user: True,
                        chat_allowed=lambda chat: True, language=lambda: "en", receipts=receipts)
    assert await board.tell("42", ["one", "two", "three"], turn=turn) is False
    assert [text for _, text in sent] == ["one"]
    fault["send"] = False
    assert await board.tell("42", ["one", "two", "three"], turn=turn) is True
    assert [text for _, text in sent] == ["one", "two", "three"]
    assert await board.tell("42", ["one", "two", "three"], turn=turn) is True
    assert [text for _, text in sent] == ["one", "two", "three"]
    assert receipts.find("telegram:42#7")["state"] == "sent"
