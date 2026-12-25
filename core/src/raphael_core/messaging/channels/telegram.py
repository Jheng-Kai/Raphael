# Adapted from NousResearch/hermes-agent (MIT).

import asyncio
import contextlib
import logging
import re
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

import httpx

from ...services.attachments import IMAGE_TYPES, PDF_TYPE
from .base import (
    Attachment,
    ChannelError,
    ChannelType,
    Deliver,
    Identity,
    Incoming,
    check_delivery,
    send_through_rate_limits,
)
from .telegram_format import plain_text, telegram_messages

logger = logging.getLogger(__name__)

KIND = "telegram"
API_ROOT = "https://api.telegram.org"
POLL_SECONDS = 30
REQUEST_SLACK_SECONDS = 15
MAX_MESSAGE_UNITS = 4096
TYPING_REPEAT_SECONDS = 4.0
MAX_BACKOFF_SECONDS = 60.0
_TOKEN_SHAPE = re.compile(r"\d{3,}:[A-Za-z0-9_-]{20,}")
_VOICE_MIMES = ("audio/ogg", "audio/opus", "application/ogg")
_OTHER_FILES = ("video", "video_note", "animation")
PHOTO_NAME = "photo.jpg"


class _KeepTokensOutOfTheLog(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        return "api.telegram.org" not in record.getMessage()


logging.getLogger("httpx").addFilter(_KeepTokensOutOfTheLog())


def looks_like_token(value: str) -> bool:
    return _TOKEN_SHAPE.fullmatch(value) is not None


def _units(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2


def split_message(text: str, limit: int = MAX_MESSAGE_UNITS) -> list[str]:
    pieces: list[str] = []
    rest = text
    while rest:
        if _units(rest) <= limit:
            pieces.append(rest)
            break
        cut = min(len(rest), limit)
        while _units(rest[:cut]) > limit:
            cut -= 1
        window = rest[:cut]
        for mark in ("\n\n", "\n", " "):
            at = window.rfind(mark)
            if at >= cut // 2:
                cut = at + len(mark)
                break
        pieces.append(rest[:cut])
        rest = rest[cut:]
    return pieces


class TelegramApi:
    def __init__(self, token: str, http: httpx.AsyncClient) -> None:
        self._token = token
        self._http = http

    async def _call(self, method: str, payload: dict | None = None, *, wait: float = 0, files=None) -> Any:
        url = f"{API_ROOT}/bot{self._token}/{method}"
        try:
            response = await self._http.post(
                url, **({"data": payload or {}, "files": files} if files else {"json": payload or {}}),
                timeout=httpx.Timeout(60.0 if files else 10.0 + wait, connect=10.0)
            )
        except httpx.HTTPError:
            raise ChannelError("network") from None
        try:
            body = response.json()
        except ValueError:
            body = None
        if isinstance(body, dict) and body.get("ok") is True:
            return body.get("result")
        code = response.status_code
        parameters = body.get("parameters") if isinstance(body, dict) else None
        retry = parameters.get("retry_after") if isinstance(parameters, dict) else None
        if code in (401, 404):
            raise ChannelError("unauthorized")
        if code == 403:
            raise ChannelError("forbidden")
        if code in (400, 413) and files:
            raise ChannelError("file_refused")
        if code == 409:
            raise ChannelError("conflict")
        if code == 429:
            raise ChannelError("rate_limited", float(retry) if isinstance(retry, int) else 5.0)
        if code >= 500:
            raise ChannelError("network")
        raise ChannelError("bad_request")

    async def get_me(self) -> dict:
        me = await self._call("getMe")
        if not isinstance(me, dict) or type(me.get("id")) is not int:
            raise ChannelError("bad_request")
        return me

    async def get_updates(self, offset: int | None, timeout: int = POLL_SECONDS) -> list[dict]:
        payload: dict[str, Any] = {"timeout": timeout, "allowed_updates": ["message"]}
        if offset is not None:
            payload["offset"] = offset
        result = await self._call("getUpdates", payload, wait=timeout + REQUEST_SLACK_SECONDS)
        return [u for u in result if isinstance(u, dict)] if isinstance(result, list) else []

    async def send_message(self, chat_id: int, text: str, *, parse_mode: str | None = None) -> None:
        payload: dict[str, Any] = {"chat_id": chat_id, "text": text}
        if parse_mode:
            payload["parse_mode"] = parse_mode
        await self._call("sendMessage", payload)

    async def send_file(self, chat_id: int, file) -> bool:
        if len(file.data) > 50 * 1024 * 1024:
            return False
        field, method = "document", "sendDocument"
        if file.mime in ("image/png", "image/jpeg") and len(file.data) <= 10 * 1024 * 1024:
            field, method = "photo", "sendPhoto"
        elif file.mime in ("audio/mpeg", "audio/mp4"):
            field, method = "audio", "sendAudio"
        upload = (file.name, file.data, file.mime)
        try:
            await self._call(method, {"chat_id": str(chat_id)}, files={field: upload})
        except ChannelError as error:
            if field != "photo" or error.kind != "file_refused":
                raise
            check_delivery()
            await self._call("sendDocument", {"chat_id": str(chat_id)}, files={"document": upload})
        return True

    async def send_chat_action(self, chat_id: int, action: str = "typing") -> None:
        await self._call("sendChatAction", {"chat_id": chat_id, "action": action})

    async def download(self, file_id: str, limit: int) -> bytes:
        info = await self._call("getFile", {"file_id": file_id})
        path = info.get("file_path") if isinstance(info, dict) else None
        size = info.get("file_size") if isinstance(info, dict) else None
        if not isinstance(path, str) or (type(size) is int and size > limit):
            raise ChannelError("bad_request")
        url = f"{API_ROOT}/file/bot{self._token}/{path}"
        data = bytearray()
        try:
            async with self._http.stream("GET", url, timeout=httpx.Timeout(60.0, connect=10.0)) as response:
                if response.status_code != 200:
                    raise ChannelError("network" if response.status_code >= 500 else "bad_request")
                async for chunk in response.aiter_bytes():
                    data += chunk
                    if len(data) > limit:
                        raise ChannelError("bad_request")
        except httpx.HTTPError:
            raise ChannelError("network") from None
        return bytes(data)


def _incoming(update: dict) -> Incoming | None:
    message = update.get("message")
    if not isinstance(message, dict):
        return None
    chat, sender = message.get("chat"), message.get("from")
    if not isinstance(chat, dict) or not isinstance(sender, dict) or sender.get("is_bot") is True:
        return None
    user_id, chat_id = sender.get("id"), chat.get("id")
    if type(user_id) is not int or type(chat_id) is not int:
        return None
    name = " ".join(
        part for part in (sender.get("first_name"), sender.get("last_name")) if isinstance(part, str)
    ) or (sender.get("username") if isinstance(sender.get("username"), str) else "")
    text = message.get("text")
    attachments: list[Attachment] = []
    for field_name in ("voice", "audio"):
        item = message.get(field_name)
        if not isinstance(item, dict) or not isinstance(item.get("file_id"), str):
            continue
        mime = item.get("mime_type") if isinstance(item.get("mime_type"), str) else None
        is_voice = field_name == "voice" or (mime is not None and mime.lower() in _VOICE_MIMES)
        size = item.get("file_size")
        attachments.append(
            Attachment(
                "voice" if is_voice else "other",
                item["file_id"],
                mime,
                size if type(size) is int else None,
            )
        )
    photo = _largest_photo(message.get("photo"))
    if photo is not None:
        attachments.append(photo)
    document = message.get("document")
    if isinstance(document, dict) and isinstance(document.get("file_id"), str):
        attachments.append(_document(document))
    for field_name in _OTHER_FILES:
        item = message.get(field_name)
        if isinstance(item, dict) and isinstance(item.get("file_id"), str):
            attachments.append(Attachment("other", item["file_id"]))
    caption, group, message_id = message.get("caption"), message.get("media_group_id"), message.get("message_id")
    return Incoming(
        chat=str(chat_id),
        user=str(user_id),
        name=name,
        private=chat.get("type") == "private" and user_id == chat_id,
        text=text if isinstance(text, str) else None,
        attachments=attachments,
        caption=caption if isinstance(caption, str) else None,
        group=group if isinstance(group, str) and group else None,
        message_id=str(message_id) if type(message_id) is int else None,
    )


def _size(item: dict) -> int | None:
    size = item.get("file_size")
    return size if type(size) is int else None


def _largest_photo(sizes: Any) -> Attachment | None:
    if not isinstance(sizes, list):
        return None
    offered = [s for s in sizes if isinstance(s, dict) and isinstance(s.get("file_id"), str)]
    if not offered:
        return None

    def area(size: dict) -> tuple[int, int]:
        width, height = size.get("width"), size.get("height")
        pixels = width * height if type(width) is int and type(height) is int else 0
        return pixels, _size(size) or 0

    best = max(offered, key=area)
    return Attachment("image", best["file_id"], "image/jpeg", _size(best), PHOTO_NAME)


def _document(document: dict) -> Attachment:
    mime = document.get("mime_type")
    mime = mime.strip().lower() if isinstance(mime, str) else ""
    if mime == "image/jpg":
        mime = "image/jpeg"
    name = document.get("file_name")
    if mime == PDF_TYPE:
        kind, fallback = "pdf", "document.pdf"
    elif mime in IMAGE_TYPES:
        kind, fallback = "image", "image." + mime.partition("/")[2]
    else:
        kind, fallback = "other", "file"
    return Attachment(
        kind,
        document["file_id"],
        mime or None,
        _size(document),
        name if isinstance(name, str) and name.strip() else fallback,
    )


class TelegramChannel:
    kind = KIND

    def __init__(
        self,
        api: TelegramApi,
        *,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._api = api
        self._sleep = sleep
        self._offset: int | None = None
        self.error: str | None = None

    async def run(self, deliver: Deliver) -> None:
        delay = 1.0
        logger.info("Telegram polling started")
        while True:
            try:
                updates = await self._api.get_updates(self._offset)
            except ChannelError as error:
                self.error = error.kind
                if error.kind == "unauthorized":
                    logger.warning("Telegram refused the token; polling stopped")
                    return
                wait = max(delay, error.retry_after)
                logger.warning("Telegram poll failed: kind=%s retry_in=%.0fs", error.kind, wait)
                await self._sleep(wait)
                delay = min(delay * 2, MAX_BACKOFF_SECONDS)
                continue
            self.error = None
            delay = 1.0
            if updates:
                logger.info("Telegram: %d update(s)", len(updates))
            for update in updates:
                update_id = update.get("update_id")
                message = _incoming(update)
                if message is not None and deliver(message) is False:
                    await self._sleep(1)
                    break
                if type(update_id) is int:
                    self._offset = update_id + 1

    retries_rate_limits = True

    def pieces(self, text: str) -> list[str]:
        return telegram_messages(text)

    async def send_piece(self, chat: str, piece: str) -> None:
        await self._send_piece(int(chat), piece)

    async def send(self, chat: str, text: str) -> None:
        pieces = self.pieces(text)
        for piece in pieces:
            await self.send_piece(chat, piece)
        logger.info("Telegram: sent %d message(s)", len(pieces))

    async def _send_piece(self, chat_id: int, piece: str) -> None:
        async def as_html() -> None:
            await self._api.send_message(chat_id, piece, parse_mode="HTML")

        try:
            await send_through_rate_limits(as_html, self._sleep)
        except ChannelError as error:
            if error.kind != "bad_request":
                raise
            for plain in split_message(plain_text(piece)):
                async def as_text(plain: str = plain) -> None:
                    await self._api.send_message(chat_id, plain)

                await send_through_rate_limits(as_text, self._sleep)

    async def send_attachment(self, chat: str, file) -> bool:
        return await self._api.send_file(int(chat), file)

    @contextlib.asynccontextmanager
    async def busy(self, chat: str) -> AsyncIterator[None]:
        typing = asyncio.ensure_future(self._typing(int(chat)))
        try:
            yield
        finally:
            typing.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await typing

    async def _typing(self, chat_id: int) -> None:
        while True:
            try:
                await self._api.send_chat_action(chat_id)
            except ChannelError:
                pass
            await asyncio.sleep(TYPING_REPEAT_SECONDS)

    async def fetch(self, attachment: Attachment, limit: int) -> bytes:
        return await self._api.download(attachment.ref, limit)


def _read_secrets(params: dict) -> dict[str, str] | None:
    token = params.get("token")
    if not isinstance(token, str):
        raise ValueError("token must be a string")
    if not looks_like_token(token.strip()):
        return None
    return {"bot_token": token.strip()}


async def _check(secrets: dict[str, str], http: httpx.AsyncClient) -> Identity:
    me = await TelegramApi(secrets["bot_token"], http).get_me()
    username = me.get("username")
    return Identity(str(me["id"]), username if isinstance(username, str) else None)


def _make(secrets: dict[str, str], http: httpx.AsyncClient) -> TelegramChannel:
    return TelegramChannel(TelegramApi(secrets["bot_token"], http))


TELEGRAM = ChannelType(
    kind=KIND, secrets=("bot_token",), read_secrets=_read_secrets, check=_check, make=_make
)
