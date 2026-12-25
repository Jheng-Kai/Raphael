import struct

import httpx
import pytest

from raphael_core.messaging.channels.telegram import TelegramApi, TelegramChannel
from raphael_core.messaging.core import Switchboard
from raphael_core.services.attachments import Attachment

SIGNATURE = b"\x89PNG\r\n\x1a\n"
REPORT = Attachment("report.pdf", "application/pdf", b"%PDF-1.7 report")


def picture(name, width, height):
    return Attachment(name, "image/png", SIGNATURE + struct.pack(">I4sII", 13, b"IHDR", width, height) + bytes(32))


class Telegram:
    def __init__(self):
        self.taken = []

    def __call__(self, request):
        method = request.url.path.rsplit("/", 1)[-1]
        if method == "sendPhoto":
            start = request.content.index(SIGNATURE) + 16
            width, height = struct.unpack(">II", request.content[start:start + 8])
            if width + height > 10_000 or max(width, height) > 20 * min(width, height):
                return httpx.Response(400, json={"ok": False, "error_code": 400,
                                                 "description": "Bad Request: PHOTO_INVALID_DIMENSIONS"})
        self.taken.append(request.content)
        return httpx.Response(200, json={"ok": True, "result": {}})

    def knows(self, name):
        return any(name.encode() in content for content in self.taken)


@pytest.fixture
async def chat():
    telegram = Telegram()
    async with httpx.AsyncClient(transport=httpx.MockTransport(telegram)) as http:
        board = Switchboard(TelegramChannel(TelegramApi("123:fake", http)), ask=None, stop=None, language=lambda: "en",
                            is_allowed=lambda user: True, chat_allowed=lambda chat: True)
        yield telegram, board


async def test_an_ordinary_picture_and_the_report_after_it_arrive(chat):
    telegram, board = chat
    await board.tell("42", "The page and the report.", files=[picture("page.png", 1280, 2000), REPORT])
    assert telegram.knows("page.png") and telegram.knows("report.pdf")


async def test_a_long_screenshot_and_the_report_after_it_arrive_or_the_chat_is_told(chat):
    telegram, board = chat
    await board.tell("42", "The page and the report.", files=[picture("page.png", 1280, 9000), REPORT])
    missing = [name for name in ("page.png", "report.pdf") if not telegram.knows(name)]
    assert not missing, f"the chat got the words and never hears of {missing}"


@pytest.mark.parametrize("status", [400, 403, 429, 503])
async def test_only_a_definite_file_refusal_falls_back_and_continues(status):
    import json
    methods, notes = [], []

    def respond(request):
        method = request.url.path.rsplit("/", 1)[-1]
        methods.append(method)
        if b"page.png" in request.content and method != "sendMessage":
            return httpx.Response(status, json={"ok": False})
        if method == "sendMessage":
            notes.append(json.loads(request.content)["text"])
        return httpx.Response(200, json={"ok": True})

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as http:
        board = Switchboard(TelegramChannel(TelegramApi("123:fake", http)), ask=None, stop=None, language=lambda: "en",
                            is_allowed=lambda user: True, chat_allowed=lambda chat: True)
        sent = await board.tell("42", "", files=[picture("page.png", 1280, 9000), REPORT])
    if status == 400:
        assert sent and methods == ["sendPhoto", "sendDocument", "sendMessage", "sendDocument"]
        assert len(notes) == 1 and "page.png" in notes[0] and "Raphael" in notes[0] and "size" not in notes[0]
    else:
        assert not sent and methods == ["sendPhoto"]
