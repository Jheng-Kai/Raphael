import asyncio
import contextlib
import sqlite3
from types import SimpleNamespace

import httpx
import pytest

from raphael_core.agent.history import AgentHistory
from raphael_core.agent.ledger import Ledger
from raphael_core.agent.service import _Ask
from raphael_core.agent import receipts as receipt_module
from raphael_core.agent.receipts import ChannelReceipts, channel_key
from raphael_core.app import App, EchoClient
from raphael_core.background.service import BackgroundService
from raphael_core.brain import db
from raphael_core.messaging.channels import discord, slack, telegram
from raphael_core.messaging.channels.telegram_format import telegram_messages
from raphael_core.messaging.channels.base import Attachment, ChannelError, ChannelType, Identity, Incoming
from raphael_core.messaging.config import AllowedUser
from raphael_core.messaging.core import Answer, Switchboard
from raphael_core.messaging.service import secret_name


class Crash(BaseException):
    pass


class CountingModel(EchoClient):
    def __init__(self):
        super().__init__()
        self.invocations = 0
        self.hold = None

    async def _enter(self):
        self.invocations += 1
        if self.hold is not None:
            await self.hold.wait()

    async def complete_json(self, **kwargs):
        await self._enter()
        return await super().complete_json(**kwargs)

    async def decide(self, **kwargs):
        await self._enter()
        return await super().decide(**kwargs)

    async def plan_tools(self, **kwargs):
        await self._enter()
        return await super().plan_tools(**kwargs)

    async def chat_tools(self, **kwargs):
        await self._enter()
        return await super().chat_tools(**kwargs)

    async def chat_text(self, **kwargs):
        await self._enter()
        return await super().chat_text(**kwargs)


class FakeChannel:
    error = None
    retries_rate_limits = True

    def __init__(self, kind, sent, fault):
        self.kind, self.sent, self.fault = kind, sent, fault

    async def run(self, deliver):
        await self.fault.get("stop", asyncio.Event()).wait()

    async def send(self, chat, text):
        if self.fault.get("hold"):
            await self.fault["hold"].wait()
        if self.fault["send"] and self.fault["send"] in (True, text):
            self.fault.setdefault("failed", []).append(text)
            raise ChannelError(self.fault.get("kind", "network"))
        self.sent.append((chat, text))
        if self.fault["crash"]:
            raise Crash()

    async def send_attachment(self, chat, file):
        return True

    @contextlib.asynccontextmanager
    async def busy(self, chat):
        yield

    async def fetch(self, attachment, limit):
        if attachment.kind == "voice":
            return b"voice-bytes"
        return b"\xff\xd8\xff\xe0" + b"\x00" * 32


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


def type_of(kind, channel, identity):
    async def check(secrets, http):
        return Identity(identity["id"], identity["id"])

    return ChannelType(kind, ("token",), lambda params: {"token": "secret-token"}, check, lambda secrets, http: channel)


class Chat:
    def __init__(self, directory, kind, member=False):
        self.directory, self.kind, self.make = directory, kind, MAKE[kind]
        self.member, self.member_id, self.account = member, 0, kind
        self.model = CountingModel()
        self.sent = []
        self.fault = {"send": False, "crash": False, "stop": asyncio.Event()}
        self.identity = {"id": "bot"}
        self.heard = 0
        self.app = None

    async def _hear(self, data, language):
        self.heard += 1
        return "hello voice"

    async def start(self):
        self.app = App(data_dir=self.directory, fake_llm=True, model_client=self.model, load_kit=lambda: SimpleNamespace())
        service = self.app.messaging
        channel = FakeChannel(self.kind, self.sent, self.fault)
        service._base_types = {self.kind: type_of(self.kind, channel, self.identity)}
        service._transcribe = self._hear
        service._types = dict(service._base_types)
        if self.member:
            self.member_id = self.member_id or self.app.members.store.create_member(name="Ada").id
            self.account = f"member:{self.member_id}:{self.kind}"
            service._member_type(self.member_id, self.kind)
        user, chat = PEOPLE[self.kind]
        config = service._config.channel(self.account)
        config.enabled, config.bot_id, config.allowed = True, self.identity["id"], [AllowedUser(user, "Ann", chat)]
        service._vault.set(secret_name(self.account, "token"), "secret-token")
        service.start()

    @property
    def board(self):
        return self.app.messaging._running[self.account].switchboard

    async def deliver(self, message_id, text):
        await self.deliver_incoming(self.make(message_id, text))

    async def deliver_incoming(self, message):
        board = self.board
        assert board._deliver(message) is True
        await asyncio.sleep(0)
        await asyncio.gather(*board._tasks)

    def later(self, seconds):
        receipts = self.app.agent.channel_receipts
        now = receipts.now_ms
        receipts.now_ms = lambda: now() + int(seconds * 1000)

    async def restart(self):
        await self.stop()
        await self.start()

    async def stop(self):
        await self.app.aclose()

    async def turns(self):
        return (await self.app.call("agent.history.list", {"member_id": self.member_id}))["turns"]


@pytest.fixture
async def chat_of(tmp_path):
    made = []

    async def build(kind, member=False):
        chat = Chat(tmp_path, kind, member)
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
    chat.later(3600)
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
    chat.later(3600)
    chat.fault["hold"] = asyncio.Event()
    first = asyncio.ensure_future(chat.app.messaging.resend_unsent("telegram", settle=0))
    await asyncio.sleep(0.05)
    assert chat.board.telling((await chat.turns())[0]["id"])
    await chat.app.messaging.resend_unsent("telegram", settle=0)
    assert chat.sent == []
    chat.fault["hold"].set()
    await first
    assert len(chat.sent) == 1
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


async def test_a_message_whose_turn_the_core_lost_in_a_crash_is_answered_when_it_comes_again(chat_of, monkeypatch):
    chat = await chat_of("telegram")
    chat.model.hold = asyncio.Event()
    assert chat.board._deliver(chat.make(7, "hello there")) is True
    while not chat.model.invocations:
        await asyncio.sleep(0.01)
    calls = chat.model.invocations
    monkeypatch.setattr(chat.app.agent, "_finish", lambda *args, **kwargs: None)
    await chat.stop()
    chat.model.hold = None
    await chat.start()
    assert chat.app._conn.execute("SELECT status FROM agent_turns").fetchone()[0] == "expired"
    await chat.deliver(7, "hello there")
    assert len(chat.sent) == 1 and chat.model.invocations > calls


async def test_a_message_whose_turn_was_cut_short_by_a_stop_is_answered_when_it_comes_again(chat_of):
    chat = await chat_of("telegram")
    chat.model.hold = asyncio.Event()
    assert chat.board._deliver(chat.make(7, "hello there")) is True
    while not chat.model.invocations:
        await asyncio.sleep(0.01)
    calls = chat.model.invocations
    await chat.stop()
    chat.model.hold = None
    await chat.start()
    assert chat.app._conn.execute("SELECT status FROM agent_turns").fetchone()[0] == "expired"
    assert chat.sent == []
    await chat.deliver(7, "hello there")
    assert len(chat.sent) == 1 and chat.model.invocations > calls
    await chat.deliver(7, "hello there")
    assert len(chat.sent) == 1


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


async def test_a_message_id_an_earlier_bot_used_is_answered_by_the_new_bot(chat_of):
    chat = await chat_of("telegram")
    await chat.deliver(7, "to the old bot")
    chat.identity["id"] = "other-bot"
    await chat.app.messaging._connect("telegram", {})
    user, where = PEOPLE["telegram"]
    chat.app.messaging._config.channel("telegram").allowed = [AllowedUser(user, "Ann", where)]
    await chat.deliver(7, "to the new bot")
    assert sorted(turn["question"] for turn in await chat.turns()) == ["to the new bot", "to the old bot"]
    assert len(chat.sent) == 2
    await chat.deliver(7, "to the new bot")
    assert len(chat.sent) == 2 and len(await chat.turns()) == 2


def voice_message(message_id, chat="42"):
    return Incoming(chat, "42", "Ann", attachments=[Attachment("voice", "ref", "audio/ogg", 10)], message_id=str(message_id))


async def test_a_voice_message_delivered_again_is_neither_heard_nor_echoed_again(chat_of):
    chat = await chat_of("telegram")
    await chat.deliver_incoming(voice_message(9))
    calls = chat.model.invocations
    assert chat.heard == 1 and len(chat.sent) == 1 and "hello voice" in chat.sent[0][1]
    await chat.deliver_incoming(voice_message(9))
    await chat.restart()
    await chat.deliver_incoming(voice_message(9))
    assert chat.heard == 1 and len(chat.sent) == 1
    assert len(await chat.turns()) == 1 and chat.model.invocations == calls


async def test_a_voice_message_whose_reply_failed_is_answered_from_the_stored_reply(chat_of):
    chat = await chat_of("telegram")
    chat.fault["send"] = True
    await chat.deliver_incoming(voice_message(9))
    calls = chat.model.invocations
    assert chat.heard == 1 and chat.sent == []
    chat.fault["send"] = False
    await chat.deliver_incoming(voice_message(9))
    assert chat.heard == 1 and len(chat.sent) == 1
    assert len(await chat.turns()) == 1 and chat.model.invocations == calls


async def test_an_album_of_many_files_delivered_again_says_nothing_the_second_time():
    answers = [Answer("first answer"), Answer("", redelivered=True)]
    sent = []

    async def ask(session, text, language, source, /, *, attachments=(), message=None):
        return answers.pop(0)

    async def stop(session):
        return False

    channel = FakeChannel("telegram", sent, {"send": False, "crash": False})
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

    for _ in range(2):
        for number in range(11, 16):
            board._deliver(photo(number))
        while board._tasks:
            await asyncio.sleep(0.01)
    assert len(sent) == 1 and "first answer" in sent[0][1]


async def test_a_reply_that_answers_a_waiting_question_is_admitted_with_its_receipt_or_not_at_all(chat_of, monkeypatch):
    chat = await chat_of("telegram")
    monkeypatch.setattr(chat.app.agent._background.owner_questions, "close_for_message", lambda **kwargs: True)

    def refused(self, key, turn_id):
        raise sqlite3.OperationalError("disk full")

    monkeypatch.setattr(ChannelReceipts, "claim", refused)
    await chat.deliver(7, "the answer")
    assert chat.app._conn.execute("SELECT count(*) FROM agent_turns").fetchone()[0] == 0


class Posts:
    def __init__(self, fail_at=None):
        self.calls, self.posted, self.fail_at = 0, [], fail_at

    async def post(self, text):
        self.calls += 1
        if self.calls == self.fail_at:
            raise ChannelError("network")
        self.posted.append(text)


def discord_channel(posts):
    channel = discord.DiscordChannel("token", None)

    async def api(method, path, **kwargs):
        await posts.post(kwargs["json"]["content"])
        return {}

    channel.api = api
    return channel, "x" * 2000 + "y" * 1000, ["x" * 2000, "y" * 1000]


def slack_channel(posts):
    channel = slack.SlackChannel("token", None)

    async def api(method, **params):
        await posts.post(params["text"])
        return {"ok": True}

    channel.api = api
    return channel, "x" * 40000 + "y" * 1000, ["x" * 40000, "y" * 1000]


def telegram_channel(posts):
    async def send_message(chat_id, text, *, parse_mode=None):
        await posts.post(text)

    channel = telegram.TelegramChannel(SimpleNamespace(send_message=send_message))
    text = " ".join(f"word{number:05d}" for number in range(700))
    return channel, text, telegram_messages(text)


@pytest.mark.parametrize("make", [discord_channel, slack_channel, telegram_channel])
async def test_the_pieces_of_one_message_that_went_out_are_not_sent_again_when_a_later_piece_fails(make):
    receipts, turn = a_turn()
    posts = Posts(fail_at=2)
    channel, text, expected = make(posts)
    assert len(expected) == 2
    board = Switchboard(channel, ask=None, stop=None, is_allowed=lambda user: True, chat_allowed=lambda chat: True,
                        language=lambda: "en", receipts=receipts)
    assert await board.tell("42", [text], turn=turn) is False
    assert posts.posted == expected[:1]
    assert await board.tell("42", [text], turn=turn) is True
    assert posts.posted == expected
    assert await board.tell("42", [text], turn=turn) is True
    assert posts.posted == expected


def failing_turn(clock):
    conn = db.connect(":memory:")
    turn = AgentHistory(conn).add(session_id="telegram:42", question="hi", route="answer", prefix="", text="a", status="done")
    receipts = ChannelReceipts(conn, lambda: clock[0])
    receipts.claim("telegram:42#7", turn)
    return receipts, turn


def test_a_reply_that_keeps_failing_is_retried_later_each_time_and_then_given_up():
    clock = [1_000_000]
    receipts, turn = failing_turn(clock)
    gaps, attempts = [], 0
    while True:
        attempts += 1
        receipts.failed(turn, "network")
        row = receipts.find("telegram:42#7")
        if row["state"] == "given_up":
            break
        assert receipts.unsent(clock[0], 0) == []
        gaps.append(row["retry_at_ms"] - clock[0])
        clock[0] = row["retry_at_ms"]
        assert len(receipts.unsent(clock[0], 0)) == 1
    assert attempts == receipt_module.MAX_ATTEMPTS and gaps == sorted(gaps) and gaps[0] < gaps[-1]
    clock[0] += 10**9
    assert receipts.unsent(clock[0], 0) == []


def test_a_rate_limit_is_waited_out_for_as_long_as_the_app_asked():
    clock = [1_000_000]
    receipts, turn = failing_turn(clock)
    receipts.failed(turn, "rate_limited", 900.0)
    assert receipts.find("telegram:42#7")["retry_at_ms"] >= clock[0] + 900_000


@pytest.mark.parametrize("failure", ["bad_request", "unauthorized", "conflict"])
def test_a_reply_the_app_refused_for_good_is_given_up_at_once(failure):
    clock = [1_000_000]
    receipts, turn = failing_turn(clock)
    receipts.failed(turn, failure)
    assert receipts.find("telegram:42#7")["state"] == "given_up"
    assert receipts.unsent(clock[0] + 10**9, 0) == []


@pytest.mark.parametrize("failure", ["bad_request", "unauthorized"])
async def test_a_reply_the_app_refused_for_good_is_neither_retried_nor_sent_when_the_message_comes_again(chat_of, failure):
    chat = await chat_of("telegram")
    chat.fault.update(send=True, kind=failure)
    await chat.deliver(7, "hello there")
    calls = chat.model.invocations
    chat.fault["send"] = False
    chat.later(3600)
    await chat.app.messaging.resend_unsent("telegram", settle=0)
    await chat.deliver(7, "hello there")
    await chat.restart()
    await chat.deliver(7, "hello there")
    assert chat.sent == [] and chat.model.invocations == calls and len(await chat.turns()) == 1
    row = chat.app.agent.channel_receipts.find(channel_key("telegram:42", "bot#7"))
    assert row["state"] == "given_up"


@pytest.mark.parametrize("failure", ["network", "rate_limited"])
async def test_a_reply_that_could_not_get_there_is_retried_after_a_wait_and_not_at_once(chat_of, failure):
    chat = await chat_of("telegram")
    chat.fault.update(send=True, kind=failure)
    await chat.deliver(7, "hello there")
    chat.fault["send"] = False
    await chat.app.messaging.resend_unsent("telegram", settle=0)
    assert chat.sent == []
    chat.later(3600)
    await chat.app.messaging.resend_unsent("telegram", settle=0)
    assert len(chat.sent) == 1


async def test_the_retry_of_a_channel_ends_when_the_channel_ends(chat_of):
    chat = await chat_of("telegram")
    running = chat.app.messaging._running["telegram"]
    assert not running.resender.done()
    chat.fault["stop"].set()
    await asyncio.wait({running.resender}, timeout=5)
    assert running.resender.done()


async def test_the_retry_of_an_ended_channel_does_not_outlive_the_channel_that_replaces_it(chat_of):
    chat = await chat_of("telegram")
    old = chat.app.messaging._running["telegram"].resender
    chat.fault["stop"].set()
    await asyncio.sleep(0.05)
    chat.fault["stop"] = asyncio.Event()
    await chat.app.messaging._set_enabled("telegram", {"enabled": True})
    assert old.done()
    assert not chat.app.messaging._running["telegram"].resender.done()


async def test_a_message_to_a_member_is_answered_once_and_its_failed_reply_is_resent(chat_of):
    chat = await chat_of("telegram", member=True)
    chat.fault["send"] = True
    await chat.deliver(7, "hello there")
    calls = chat.model.invocations
    turns = await chat.turns()
    assert len(turns) == 1 and turns[0]["session_id"] == f"member:{chat.member_id}:telegram:42"
    chat.fault["send"] = False
    chat.later(3600)
    await chat.app.messaging.resend_unsent(chat.account, settle=0)
    assert len(chat.sent) == 1
    await chat.deliver(7, "hello there")
    await chat.restart()
    await chat.deliver(7, "hello there")
    assert len(chat.sent) == 1 and chat.model.invocations == calls and len(await chat.turns()) == 1


async def test_background_channel_result_retries_without_run(chat_of, monkeypatch):
    runs, finish = [], asyncio.Event()

    async def carry_out(self, task_id):
        runs.append(task_id)
        await finish.wait()
        self._conclude_task(self._store.get(task_id), None, "done", "", "The report of the work", None, None)

    async def tried():
        while not chat.fault.get("failed"):
            await asyncio.sleep(0.01)

    monkeypatch.setattr(BackgroundService, "_carry_out", carry_out)
    chat = await chat_of("telegram")
    await chat.deliver(7, "look into it")
    [turn] = await chat.turns()
    background = chat.app.background
    background.attach_turn(background.submit(session_id="telegram:42", text="look into it", language="en", model="m"),
                           turn["id"])
    chat.fault["send"] = True
    finish.set()
    await asyncio.wait_for(tried(), 5)
    calls = chat.model.invocations
    assert chat.fault["failed"] == ["The report of the work"] and len(chat.sent) == 1 and len(runs) == 1
    chat.fault["send"] = False
    await chat.restart()
    chat.later(3600)
    await chat.app.messaging.resend_unsent("telegram", settle=0)
    await chat.app.messaging.resend_unsent("telegram", settle=0)
    await chat.deliver(7, "look into it")
    assert chat.sent[1:] == [("42", "The report of the work")]
    assert chat.model.invocations == calls and len(runs) == 1 and len(await chat.turns()) == 1
    stored = chat.app._conn.execute("SELECT state, report_text FROM worker_tasks").fetchall()
    assert [tuple(row) for row in stored] == [("done", "The report of the work")]


async def test_a_reply_is_not_resent_after_its_channel_is_disconnected(chat_of):
    chat = await chat_of("telegram")
    chat.fault["send"] = True
    await chat.deliver(7, "hello there")
    chat.fault["send"] = False
    chat.later(3600)
    await chat.app.call("messaging.telegram.disconnect", {})
    await chat.app.messaging.resend_unsent("telegram", settle=0)
    assert chat.sent == []


async def test_a_reply_is_not_resent_after_its_member_is_removed(chat_of):
    chat = await chat_of("telegram", member=True)
    chat.fault["send"] = True
    await chat.deliver(7, "hello there")
    chat.fault["send"] = False
    chat.later(3600)
    await chat.app.messaging.remove_member(chat.member_id)
    await chat.app.messaging.resend_unsent(chat.account, settle=0)
    assert chat.sent == []


@pytest.mark.parametrize(("hours", "sent"), [(23, 1), (25, 0)])
async def test_a_reply_is_resent_for_a_day_after_the_message_came(chat_of, hours, sent):
    chat = await chat_of("telegram")
    chat.fault["send"] = True
    await chat.deliver(7, "hello there")
    chat.fault["send"] = False
    chat.later(hours * 3600)
    await chat.app.messaging.resend_unsent("telegram", settle=0)
    assert len(chat.sent) == sent


async def test_an_old_reply_is_resumed_only_after_the_answer_being_made_for_the_chat():
    receipts, turn = a_turn()
    sent, release = [], asyncio.Event()

    async def ask(session, text, language, source, /, *, attachments=(), message=None):
        await release.wait()
        return "new answer"

    async def stop(session):
        return False

    board = Switchboard(FakeChannel("telegram", sent, {"send": False, "crash": False}), ask=ask, stop=stop,
                        is_allowed=lambda user: True, chat_allowed=lambda chat: True, language=lambda: "en",
                        receipts=receipts)
    assert board._deliver(telegram_message(8, "newer")) is True
    await asyncio.sleep(0.05)
    assert await asyncio.wait_for(board.resume("42", ["old reply"], turn=turn), 1) is False
    assert sent == []
    release.set()
    await asyncio.gather(*board._tasks)
    assert await board.resume("42", ["old reply"], turn=turn) is True
    assert [text for _, text in sent] == ["new answer", "old reply"]


def slack_over(error):
    async def handler(request):
        return httpx.Response(200, json={"ok": False, "error": error})

    return slack.SlackChannel("token", httpx.AsyncClient(transport=httpx.MockTransport(handler)))


@pytest.mark.parametrize(("error", "kind"), [
    ("service_unavailable", "network"), ("internal_error", "network"), ("fatal_error", "network"),
    ("request_timeout", "network"), ("ratelimited", "rate_limited"), ("channel_not_found", "bad_request"),
    ("invalid_auth", "unauthorized"),
])
async def test_slack_names_what_it_refused_for_good_and_what_may_pass(error, kind):
    channel = slack_over(error)
    with pytest.raises(ChannelError) as raised:
        await channel.api("chat.postMessage", channel="D42", text="hi")
    assert raised.value.kind == kind


async def test_a_reply_that_met_a_slack_outage_stays_pending_to_be_tried_again():
    clock = [1_000_000]
    receipts, turn = failing_turn(clock)
    channel = slack_over("service_unavailable")
    channel.retries_rate_limits = True
    board = Switchboard(channel, ask=None, stop=None, is_allowed=lambda user: True, chat_allowed=lambda chat: True,
                        language=lambda: "en", receipts=receipts)
    assert await board.tell("D42", ["hello"], turn=turn) is False
    row = receipts.find("telegram:42#7")
    assert row["state"] == "pending" and row["attempts"] == 1 and row["retry_at_ms"] > clock[0]


async def two_pending_chats(chat):
    chat.app.messaging._config.channel("telegram").allowed.append(AllowedUser("43", "Bob", "43"))
    chat.fault["send"] = True
    await chat.deliver_incoming(telegram_message(7, "from the first", chat=42))
    await chat.deliver_incoming(telegram_message(8, "from the second", chat=43))
    assert chat.sent == []
    chat.fault["send"] = False
    chat.later(3600)


async def test_a_chat_busy_with_a_long_turn_does_not_hold_back_the_reply_of_another_chat(chat_of):
    chat = await chat_of("telegram")
    await two_pending_chats(chat)
    chat.model.hold = asyncio.Event()
    calls = chat.model.invocations
    assert chat.board._deliver(telegram_message(9, "a long one", chat=42)) is True
    while chat.model.invocations == calls:
        await asyncio.sleep(0.01)
    await asyncio.wait_for(chat.app.messaging.resend_unsent("telegram", settle=0), 3)
    assert [where for where, _ in chat.sent] == ["43"]
    chat.model.hold.set()
    await asyncio.gather(*chat.board._tasks)
    await chat.app.messaging.resend_unsent("telegram", settle=0)
    assert sorted(where for where, _ in chat.sent) == ["42", "42", "43"]


async def test_a_row_that_raises_does_not_starve_the_rows_after_it(chat_of, monkeypatch):
    from raphael_core.messaging import core as switchboard_core

    chat = await chat_of("telegram")
    await two_pending_chats(chat)
    real, calls = switchboard_core.deliverable, []

    async def deliverable(*args, **kwargs):
        calls.append(1)
        if len(calls) == 1:
            raise OSError("unreadable")
        return await real(*args, **kwargs)

    monkeypatch.setattr(switchboard_core, "deliverable", deliverable)
    await chat.app.messaging.resend_unsent("telegram", settle=0)
    receipts = chat.app.agent.channel_receipts
    rows = [receipts.find(channel_key(session, "bot#" + number)) for session, number in
            (("telegram:42", "7"), ("telegram:43", "8"))]
    assert len(chat.sent) == 1
    assert sorted(row["state"] for row in rows) == ["pending", "sent"]
    failed = next(row for row in rows if row["state"] == "pending")
    assert failed["attempts"] == 2 and failed["retry_at_ms"] > chat.app.agent.channel_receipts.now_ms()


async def test_a_member_voice_message_delivered_again_is_neither_heard_nor_echoed_again(chat_of):
    chat = await chat_of("telegram", member=True)
    await chat.deliver_incoming(voice_message(9))
    calls = chat.model.invocations
    assert chat.heard == 1 and len(chat.sent) == 1
    await chat.deliver_incoming(voice_message(9))
    await chat.restart()
    await chat.deliver_incoming(voice_message(9))
    assert chat.heard == 1 and len(chat.sent) == 1
    assert len(await chat.turns()) == 1 and chat.model.invocations == calls


async def test_a_reply_given_up_because_its_chat_was_removed_is_never_sent(chat_of):
    chat = await chat_of("telegram")
    chat.fault["send"] = True
    await chat.deliver(7, "hello there")
    chat.fault["send"] = False
    await chat.app.call("messaging.telegram.remove_user", {"user_id": "42"})
    chat.later(3600)
    await chat.app.messaging.resend_unsent("telegram", settle=0)
    assert chat.app.agent.channel_receipts.find(channel_key("telegram:42", "bot#7"))["state"] == "given_up"
    user, where = PEOPLE["telegram"]
    chat.app.messaging._config.channel("telegram").allowed = [AllowedUser(user, "Ann", where)]
    chat.later(3600)
    await chat.app.messaging.resend_unsent("telegram", settle=0)
    await chat.deliver(7, "hello there")
    assert chat.sent == []
    assert chat.app.agent.channel_receipts.find(channel_key("telegram:42", "bot#7"))["state"] == "given_up"


async def test_the_html_of_a_piece_that_telegram_refuses_goes_as_text_and_still_counts_as_one_piece():
    receipts, turn = a_turn()
    posted, state = [], {"calls": 0}

    async def send_message(chat_id, text, *, parse_mode=None):
        state["calls"] += 1
        if parse_mode == "HTML" and state["calls"] == 1:
            raise ChannelError("bad_request")
        if state["calls"] == 3:
            raise ChannelError("network")
        posted.append((parse_mode, text))

    channel = telegram.TelegramChannel(SimpleNamespace(send_message=send_message))
    text = " ".join(f"word{number:05d}" for number in range(700))
    expected = telegram_messages(text)
    assert len(expected) == 2
    board = Switchboard(channel, ask=None, stop=None, is_allowed=lambda user: True, chat_allowed=lambda chat: True,
                        language=lambda: "en", receipts=receipts)
    assert await board.tell("42", [text], turn=turn) is False
    assert [mode for mode, _ in posted] == [None]
    assert receipts.units(turn) == 1
    assert await board.tell("42", [text], turn=turn) is True
    assert [mode for mode, _ in posted] == [None, "HTML"] and posted[1][1] == expected[1]


async def test_a_message_the_owner_stopped_is_not_run_or_answered_when_it_comes_again(chat_of):
    chat = await chat_of("telegram")
    chat.model.hold = asyncio.Event()
    assert chat.board._deliver(chat.make(7, "a long one")) is True
    while not chat.model.invocations:
        await asyncio.sleep(0.01)
    await chat.deliver(8, "/stop")
    chat.model.hold.set()
    await asyncio.gather(*chat.board._tasks)
    calls, said, turns = chat.model.invocations, list(chat.sent), len(await chat.turns())
    assert chat.app._conn.execute("SELECT status FROM agent_turns").fetchone()[0] == "cancelled"
    await chat.deliver(7, "a long one")
    await chat.restart()
    await chat.deliver(7, "a long one")
    assert chat.sent == said and chat.model.invocations == calls and len(await chat.turns()) == turns


@pytest.mark.parametrize(("closing", "superseded", "status"), [
    (False, False, "cancelled"), (True, False, "expired"), (True, True, "cancelled"), (False, True, "cancelled"),
])
async def test_what_a_turn_cut_short_becomes_depends_on_a_shutdown_and_on_a_newer_message(chat_of, closing, superseded, status):
    agent = (await chat_of("telegram")).app.agent
    agent._closing = closing
    try:
        assert agent._cancel_status(SimpleNamespace(superseded=superseded)) == status
    finally:
        agent._closing = False


@pytest.mark.parametrize("status", ["cancelled", "expired"])
async def test_a_turn_cut_short_keeps_the_words_already_said(chat_of, status):
    agent = (await chat_of("telegram")).app.agent
    ask = _Ask(history_generation=agent._history_generation, session_id="telegram:42", text="hi", language="en",
               source="telegram", speaker=agent._speaker(0), conversation_id=agent.conversations.main(0))
    ask.replies = ["said before the stop"]
    turn = agent._record(ask, "answer", "", "", status, None, Ledger(agent._spend))
    assert agent._history.get(turn).text == "said before the stop"


@pytest.mark.parametrize("kind", KINDS)
async def test_send_message_reaches_the_channel_before_the_turn_ends_and_survives_redelivery(chat_of, kind):
    from agent.test_narration import chat as say, send
    chat = await chat_of(kind, member=True)
    release = asyncio.Event()
    checked = asyncio.Event()
    calls = []

    async def answer(**kwargs):
        calls.append(kwargs)
        if len(calls) == 1:
            return say("Private.", send("Checking."))
        if len(calls) == 2:
            checked.set()
            await release.wait()
            return say("", send("Ready."))
        return say("Private final.")

    chat.model.chat_tools = answer
    job = asyncio.create_task(chat.deliver(7, "Check for me"))
    try:
        async with asyncio.timeout(5):
            await checked.wait()
            while not chat.sent:
                await asyncio.sleep(0)
        assert [text for _, text in chat.sent] == ["Checking."] and not job.done()
    finally:
        release.set()
        await job
    await chat.restart()
    await chat.deliver(7, "Check for me")
    assert [text for _, text in chat.sent] == ["Checking.", "Ready."]
    [turn] = await chat.turns()
    assert chat.app.agent.channel_receipts.units(turn["id"]) == 2
    assert "Private" not in turn["text"]
