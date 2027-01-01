import asyncio
import json

import httpx
import pytest

from raphael_core.agent.receipts import channel_key
from raphael_core.messaging.channels import discord
from . import test_redelivery as redelivery

WAIT_S = 10


class HeldWait:
    def __init__(self):
        self.entered, self.released = asyncio.Event(), asyncio.Event()

    def __getattr__(self, name):
        return getattr(asyncio, name)

    async def sleep(self, seconds):
        if seconds != WAIT_S:
            return await asyncio.sleep(seconds)
        self.entered.set()
        await self.released.wait()


class QuietGateway:
    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        pass

    async def recv(self):
        await asyncio.Event().wait()


async def answer_through_a_rate_limit(tmp_path, monkeypatch, *, remove):
    wait, posts = HeldWait(), []

    def server(request):
        if not request.url.path.endswith("/messages"):
            return httpx.Response(204)
        posts.append(json.loads(request.content)["content"])
        return httpx.Response(429, headers={"retry-after": str(WAIT_S)}) if len(posts) == 1 else httpx.Response(200, json={"id": "1"})

    monkeypatch.setattr(discord, "asyncio", wait)
    async with httpx.AsyncClient(transport=httpx.MockTransport(server)) as http:
        monkeypatch.setattr(redelivery, "FakeChannel",
                            lambda kind, sent, fault: discord.DiscordChannel("test-token", http, connect=QuietGateway))
        chat = redelivery.Chat(tmp_path, "discord")
        await chat.start()
        try:
            board = chat.board
            assert board._deliver(chat.make(7, "Where do I live?")) is True
            await asyncio.wait_for(wait.entered.wait(), 5)
            assert len(posts) == 1
            if remove:
                view = await chat.app.call("messaging.discord.remove_user", {"user_id": "U42"})
                assert view["allowed"] == []
            wait.released.set()
            await asyncio.gather(*board._tasks)
            receipt = chat.app.agent.channel_receipts.find(channel_key("discord:900", "bot#1007"))
            return len(posts), receipt["state"]
        finally:
            wait.released.set()
            await chat.stop()


async def test_a_user_removed_during_the_rate_limit_wait_gets_no_answer(tmp_path, monkeypatch):
    assert await answer_through_a_rate_limit(tmp_path, monkeypatch, remove=True) == (1, "given_up")


async def test_a_paired_user_gets_the_answer_after_the_wait(tmp_path, monkeypatch):
    assert await answer_through_a_rate_limit(tmp_path, monkeypatch, remove=False) == (2, "sent")


@pytest.mark.parametrize("remove", [True, False])
async def test_the_rest_of_a_long_answer_stops_with_the_removal(tmp_path, monkeypatch, remove):
    posts, first, go_on = [], asyncio.Event(), asyncio.Event()

    async def server(request):
        if not request.url.path.endswith("/messages"):
            return httpx.Response(204)
        posts.append(json.loads(request.content)["content"])
        if len(posts) == 1:
            first.set()
            await go_on.wait()
        return httpx.Response(200, json={"id": "1"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(server)) as http:
        monkeypatch.setattr(redelivery, "FakeChannel",
                            lambda kind, sent, fault: discord.DiscordChannel("test-token", http, connect=QuietGateway))
        chat = redelivery.Chat(tmp_path, "discord")
        await chat.start()
        try:
            board = chat.board
            telling = asyncio.create_task(chat.app.messaging.report("discord:900", "a" * 2000 + "b" * 2000 + "c"))
            await asyncio.wait_for(first.wait(), 5)
            if remove:
                await chat.app.call("messaging.discord.remove_user", {"user_id": "U42"})
            go_on.set()
            await telling
            assert board is chat.board
            assert len(posts) == (1 if remove else 3)
        finally:
            go_on.set()
            await chat.stop()


@pytest.mark.parametrize("remove_at", ["upload_url", "bytes"])
async def test_slack_stops_before_sharing_a_file_when_pairing_ends(remove_at):
    from raphael_core.messaging.channels.slack import SlackChannel
    from raphael_core.services.attachments import Attachment
    from .test_switchboard import make

    calls = []

    def respond(request):
        if request.url.path.endswith("getUploadURLExternal"):
            calls.append("upload_url")
            return httpx.Response(200, json={"ok": True, "upload_url": "https://files.slack.com/upload", "file_id": "id"})
        calls.append("bytes" if request.url.path == "/upload" else "share")
        return httpx.Response(200, json={"ok": True})

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as http:
        board = make(SlackChannel("key", http))
        board._chat_allowed = lambda chat: remove_at not in calls
        assert not await board.tell("D1", "", files=[Attachment("notes.txt", "text/plain", b"notes")])
    assert calls == (["upload_url"] if remove_at == "upload_url" else ["upload_url", "bytes"])


@pytest.mark.parametrize("first", ["sendMessage", "sendPhoto"])
async def test_telegram_does_not_send_a_fallback_to_a_removed_chat(first):
    from raphael_core.messaging.channels.telegram import TelegramApi, TelegramChannel
    from raphael_core.services.attachments import Attachment
    from .test_switchboard import make

    calls = []

    def respond(request):
        calls.append(request.url.path.rsplit("/", 1)[-1])
        return httpx.Response(400, json={"ok": False})

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as http:
        board = make(TelegramChannel(TelegramApi("123:fake", http)))
        board._chat_allowed = lambda chat: not calls
        assert not await board.tell("42", "hello" if first == "sendMessage" else "",
                                    files=[Attachment("page.png", "image/png", b"image")])
    assert calls == [first]
