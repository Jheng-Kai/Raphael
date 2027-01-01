from raphael_core.ui_words import ui_word, with_ui_words
import asyncio
import hashlib
import logging
import re
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from typing import Protocol

from ..services.attachments import (
    MAX_IMAGE_BYTES,
    MAX_PDF_BYTES,
    MAX_FILE_BYTES,
    AttachmentError,
    checked,
)
from ..services.attachments import Attachment as File
from .channels.base import Attachment, Channel, ChannelError, Incoming, delivery_allowed, send_through_rate_limits
from .links import DELIVERY_TURN, deliverable
from .pairing import Pairing
from .waiting import WaitingMessages
from .words import heard, words

logger = logging.getLogger(__name__)

MAX_PENDING_MESSAGES = 64
MAX_VOICE_BYTES = 20 * 1024 * 1024
FILE_KINDS = ("image", "pdf")
ALBUM_WAIT_SECONDS = 1.5
MAX_ALBUM_ITEMS = 10
MAX_ALBUM_FILES = 4
_MB = 1024 * 1024
_MEMBER_LINK = re.compile(r"\[([^\]\n]+)\]\(member:\d+\)", re.I)


class Ask(Protocol):
    def __call__(
        self,
        session_id: str,
        text: str,
        language: str,
        source: str,
        /,
        *,
        attachments: Sequence[File] = (),
        message: str | None = None,
    ) -> Awaitable[str]: ...


Stop = Callable[[str], Awaitable[bool]]
Transcribe = Callable[[bytes, str], Awaitable[str]]
FindLinked = Callable[[int | None, str, str], Awaitable[File | None]]


class Answer(str):
    def __new__(
        cls, text: str, files: Sequence[File] = (), parts: Sequence[str] = (), turn: int | None = None,
        redelivered: bool = False,
    ):
        value = super().__new__(cls, text)
        value.text, value.files, value.turn, value.redelivered = text, list(files), turn, redelivered
        value.parts = [part for part in parts if part.strip()] or [text]
        return value


@dataclass
class _Album:
    language: str
    attachments: list[Attachment] = field(default_factory=list)
    caption: str | None = None
    timer: "asyncio.Task[None] | None" = None
    messages: list[str] = field(default_factory=list)


class VoiceTooLarge(Exception):
    pass


def session_id(kind: str, chat: str) -> str:
    return f"{kind}:{chat}"


def split_session(session: str) -> tuple[str, str] | None:
    kind, colon, chat = session.partition(":")
    return (kind, chat) if colon and kind and chat else None


def session_target(session: str) -> tuple[int, str, str] | None:
    if session.startswith("member:"):
        parts = session.split(":", 3)
        if (len(parts) != 4 or not parts[1].isascii() or not parts[1].isdigit()
                or len(parts[1]) > 20 or parts[1].startswith("0") or parts[2] not in ("telegram", "slack", "discord") or not parts[3]):
            return None
        return int(parts[1]), parts[2], parts[3]
    parts = split_session(session)
    return (0, *parts) if parts else None


def chat_hash(chat: str) -> str:
    return hashlib.sha256(chat.encode()).hexdigest()[:8]


class _Say(Exception):
    pass


class _Again(Exception):
    def __init__(self, answer: "Answer") -> None:
        super().__init__()
        self.answer = answer


class Switchboard:
    def __init__(
        self,
        channel: Channel,
        *,
        ask: Ask,
        stop: Stop,
        is_allowed: Callable[[str], bool],
        chat_allowed: Callable[[str], bool],
        language: Callable[[], str],
        transcribe: Transcribe | None = None,
        pairing: Pairing | None = None,
        album_wait: float = ALBUM_WAIT_SECONDS,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        find: FindLinked | None = None,
        receipts=None,
        receipt_key=None,
        redelivered: Callable[[str, str], Awaitable["Answer | None"]] | None = None,
        waiting: WaitingMessages | None = None,
        account: str = "",
    ) -> None:
        self._waiting, self._account = waiting, account or channel.kind
        self._left = [] if waiting is None else waiting.after_a_start(self._account)
        self._receipts = receipts
        self._receipt_key = receipt_key
        self._redelivered = redelivered
        self._telling: set[int] = set()
        self._sleep = sleep
        self._find = find
        self._channel = channel
        self._ask = ask
        self._stop = stop
        self._is_allowed = is_allowed
        self._chat_allowed = chat_allowed
        self._language = language
        self._transcribe = transcribe
        self._album_wait = album_wait
        self.pairing = pairing if pairing is not None else Pairing()
        self._tasks: set[asyncio.Task[None]] = set()
        self._locks: dict[str, asyncio.Lock] = {}
        self._pending_chats = {}
        self._queue_notices = set()
        self._albums: dict[tuple[str, str], _Album] = {}

    @property
    def error(self) -> str | None:
        return self._channel.error

    async def run(self) -> None:
        for message in self._left:
            self._take(message)
        try:
            await self._channel.run(self._deliver)
        finally:
            await self.aclose()

    def _deliver(self, message: Incoming) -> bool:
        if len(self._tasks) >= MAX_PENDING_MESSAGES:
            return False
        if self._waiting is not None and self._to_answer(message) and not self._waiting.keep(self._account, message):
            return True
        self._take(message)
        return True

    def _to_answer(self, message: Incoming) -> bool:
        return (message.private and message.message_id is not None and self._is_allowed(message.user)
                and not (message.text or "").startswith("/"))

    def _take(self, message: Incoming) -> None:
        in_album = message.text is None and message.group is not None and bool(message.attachments) and self._is_allowed(message.user)
        self._spawn(lambda: self._route(message), None if in_album else lambda: self._settle(message.chat, [message.message_id]))

    def _settle(self, chat: str, messages: Sequence[str | None]) -> None:
        if self._waiting is not None:
            self._waiting.drop(self._account, chat, [message for message in messages if message is not None])

    def _spawn(self, work: Callable[[], Awaitable[None]], settled: Callable[[], None] | None = None) -> asyncio.Task[None]:
        task = asyncio.ensure_future(self._handle(work, settled))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return task

    async def aclose(self) -> None:
        tasks = list(self._tasks)
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._albums.clear()

    async def _handle(self, work: Callable[[], Awaitable[None]], settled: Callable[[], None] | None) -> None:
        kind = self._channel.kind
        try:
            await work()
        except asyncio.CancelledError:
            raise
        except ChannelError as error:
            logger.warning("%s: could not answer (%s)", kind, error.kind)
        except Exception as exc:
            logger.warning("%s: a message failed (%s)", kind, type(exc).__name__)
        if settled is not None:
            settled()

    async def _route(self, message: Incoming) -> None:
        if not message.private:
            return
        language = self._language()
        if not self._is_allowed(message.user):
            await self._meet_stranger(message, language)
            return
        text = message.text
        if text is None:
            if message.group is not None and message.attachments:
                self._gather(message, language)
                return
            voice = next((a for a in message.attachments if a.kind == "voice"), None)
            if voice is not None and self._transcribe is not None:
                await self._converse(message.chat, language, voice=voice, message=message.message_id)
            else:
                await self._take_files(
                    message.chat, language, message.attachments, message.caption, message.message_id
                )
            return
        if text.startswith("/"):
            await self._command(message.chat, text, language)
            return
        await self._converse(message.chat, language, text=text, message=message.message_id)

    async def _take_files(
        self, chat: str, language: str, attachments: list[Attachment], caption: str | None, message: str | None = None
    ) -> None:
        files = [a for a in attachments if a.kind in FILE_KINDS or
                 self._channel.kind in ("slack", "discord") and a.kind == "other"]
        if files:
            await self._converse(
                chat, language, text=caption or "", files=files, message=message
            )
        elif attachments:
            logger.info(
                "%s: an attachment was declined, chat=%s", self._channel.kind, chat_hash(chat)
            )
            await self._reply(chat, words(language, "unsupported"))

    def _gather(self, message: Incoming, language: str) -> None:
        assert message.group is not None
        key = (message.chat, message.group)
        album = self._albums.get(key)
        if album is None:
            album = self._albums[key] = _Album(language)
        room = MAX_ALBUM_ITEMS - len(album.attachments)
        album.attachments.extend(message.attachments[: max(room, 0)])
        if album.caption is None and message.caption:
            album.caption = message.caption
        if message.message_id is not None:
            album.messages.append(message.message_id)
        if album.timer is not None:
            album.timer.cancel()
        album.timer = self._spawn(lambda: self._end_album(key), lambda: self._settle(message.chat, album.messages))

    async def _end_album(self, key: tuple[str, str]) -> None:
        await asyncio.sleep(self._album_wait)
        album = self._albums.pop(key, None)
        if album is not None:
            await self._take_files(
                key[0], album.language, album.attachments, album.caption, ",".join(sorted(set(album.messages))) or None
            )

    async def _meet_stranger(self, message: Incoming, language: str) -> None:
        code = self.pairing.issue(message.user, message.chat, message.name)
        logger.info(
            "%s: a stranger %s, chat=%s",
            self._channel.kind,
            "was given a code" if code else "was ignored",
            chat_hash(message.chat),
        )
        if code is not None:
            await self._channel.send(message.chat, words(language, "pair", code=code))

    async def _command(self, chat: str, text: str, language: str) -> None:
        command = text.split(maxsplit=1)[0].split("@", 1)[0].lower()
        if command == "/stop":
            stopped = await self._stop(session_id(self._channel.kind, chat))
            await self._reply(chat, words(language, "stopped" if stopped else "nothing"))
        else:
            await self._reply(chat, words(language, "intro"))

    async def _converse(
        self, chat, language, *, text=None, voice=None, files=(), message=None,
    ):
        if voice is None and not files and not (text or "").strip():
            return
        pending = self._pending_chats.get(chat, 0)
        self._pending_chats[chat] = pending + 1
        if pending and self._channel.kind == "telegram" and chat not in self._queue_notices:
            self._queue_notices.add(chat)
            self._spawn(lambda: self._reply(chat, words(language, "queued")))
        try:
            await self._converse_in_order(chat, language, text=text, voice=voice, files=files, message=message)
        finally:
            remaining = self._pending_chats[chat] - 1
            if remaining:
                self._pending_chats[chat] = remaining
            else:
                self._pending_chats.pop(chat, None)
                self._queue_notices.discard(chat)

    async def _converse_in_order(
        self,
        chat: str,
        language: str,
        *,
        text: str | None = None,
        voice: Attachment | None = None,
        files: Sequence[Attachment] = (),
        message: str | None = None,
    ) -> None:
        if voice is None and not files and not (text or "").strip():
            return
        asked = {} if message is None else {"message": message}
        lock = self._locks.setdefault(chat, asyncio.Lock())
        async with lock:
            if not self._chat_allowed(chat):
                return
            prefix = ""
            try:
                async with self._channel.busy(chat):
                    session, source = session_id(self._channel.kind, chat), self._channel.kind
                    if voice is not None and message is not None and self._redelivered is not None:
                        if (again := await self._redelivered(session, message)) is not None:
                            raise _Again(again)
                    if voice is not None:
                        text = await self._hear(voice, language)
                        prefix = heard(language, text) + "\n\n"
                    if files:
                        if len(files) > MAX_ALBUM_FILES:
                            count = str(MAX_ALBUM_FILES)
                            prefix = words(language, "files_first", count=count) + "\n\n"
                        taken = await self._fetch_files(files[:MAX_ALBUM_FILES], language)
                        logger.info(
                            "%s: a request with %d file(s), chat=%s",
                            source,
                            len(taken),
                            chat_hash(chat),
                        )
                        asked["attachments"] = taken
                    if not self._chat_allowed(chat):
                        return
                    key = self._receipt_key(session, message) if message is not None and self._receipt_key and self._receipts else None
                    answer = await self._answer(chat, prefix, key, session, text or "", language, source, **asked)
                    if answer is None:
                        return
            except asyncio.CancelledError:
                raise
            except _Again as again:
                prefix, answer = "", again.answer
            except _Say as say:
                prefix, answer = "", str(say)
            except Exception as exc:
                logger.warning("%s: the assistant failed (%s)", self._channel.kind, type(exc).__name__)
                prefix, answer = "", words(language, "failed")
            if isinstance(answer, Answer):
                if answer.redelivered:
                    prefix = ""
                await self.tell(chat, [prefix + answer.parts[0], *answer.parts[1:]], files=answer.files, turn=answer.turn)
            else:
                await self.tell(chat, prefix + answer)

    async def _answer(self, chat, prefix, key, *args, **options):
        if key is None:
            return await self._ask(*args, **options)
        from ..answer_forms import forms_plain_text
        from .words import plain_replies
        parts = []
        sending = None

        def publish(turn, text):
            nonlocal sending
            parts.append(text)
            sending = asyncio.create_task(deliver(sending, turn, parts.copy()))

        async def deliver(previous, turn, lines):
            if previous and not await previous:
                return False
            messages = [forms_plain_text(line) for line in plain_replies(lines)]
            messages[0] = prefix + messages[0]
            return await self.tell(chat, messages, turn=turn, partial=True)

        self._receipts.listeners[key] = publish
        try:
            answer = await self._ask(*args, **options)
        finally:
            self._receipts.listeners.pop(key, None)
            delivered = sending is None or await sending
        return answer if delivered else None

    async def _hear(self, voice: Attachment, language: str) -> str:
        assert self._transcribe is not None
        too_large = words(language, "voice_large", mb=str(MAX_VOICE_BYTES // (1024 * 1024)))
        if (voice.size or 0) > MAX_VOICE_BYTES:
            raise _Say(too_large)
        data = await self._channel.fetch(voice, MAX_VOICE_BYTES)
        try:
            transcript = await self._transcribe(data, language)
        except VoiceTooLarge:
            raise _Say(too_large) from None
        finally:
            del data
        if not transcript.strip():
            raise _Say(words(language, "voice_empty"))
        return transcript.strip()

    async def _fetch_files(self, files: Sequence[Attachment], language: str) -> list[File]:
        limits = [MAX_PDF_BYTES if f.kind == "pdf" else MAX_IMAGE_BYTES if f.kind == "image" else MAX_FILE_BYTES for f in files]

        def too_large(limit: int) -> _Say:
            return _Say(words(language, "file_large", mb=str(limit // _MB)))

        for item, limit in zip(files, limits, strict=True):
            if (item.size or 0) > limit:
                raise too_large(limit)
        taken: list[File] = []
        for item, limit in zip(files, limits, strict=True):
            try:
                data = await self._channel.fetch(item, limit)
            except ChannelError as error:
                if error.kind == "bad_request":
                    raise too_large(limit) from None
                raise
            try:
                taken.append(checked(item.name or "file", item.mime or "", data, max_bytes=limit))
            except AttachmentError as error:
                if error.kind == "size":
                    raise too_large(limit) from None
                raise _Say(words(language, "unsupported")) from None
            finally:
                del data
        return taken

    async def _reply(self, chat: str, text: str) -> None:
        with delivery_allowed(lambda: self._chat_allowed(chat)):
            await self._channel.send(chat, text)

    async def _send(self, chat: str, text: str) -> None:
        send = getattr(self._channel, "send_piece", None) or self._channel.send
        if getattr(self._channel, "retries_rate_limits", False):
            await send(chat, text)
        else:
            await send_through_rate_limits(lambda: send(chat, text), self._sleep)

    def _pieces(self, message: str) -> list[str]:
        pieces = getattr(self._channel, "pieces", None)
        return [piece for piece in ([message] if pieces is None else pieces(message)) if piece.strip()]

    def telling(self, turn: int) -> bool:
        return turn in self._telling

    def _advance(self, turn: int | None, units: int) -> None:
        if self._receipts is not None and turn:
            self._receipts.advance(turn, units)

    async def tell(
        self, chat: str, text: str | Sequence[str], *, files: Sequence[File] = (), member: int | None = None,
        turn: int | None = None, file_turn: int | None = None, partial: bool = False,
    ) -> bool:
        kept = self._receipts is not None and bool(turn)
        if not self._chat_allowed(chat):
            if kept:
                self._receipts.failed(turn, "forbidden")
            return False
        if turn and turn in self._telling:
            return False
        if kept and self._receipts.is_sent(turn):
            return True
        if turn:
            self._telling.add(turn)
        try:
            messages = [_MEMBER_LINK.sub(r"\1", message) for message in ([text] if isinstance(text, str) else text)]
            find = None if self._find is None else (lambda kind, target: self._find(member, kind, target))
            token = DELIVERY_TURN.set(file_turn or turn)
            try:
                messages, linked = await deliverable(messages, find, self._language(), sent=files)
            finally:
                DELIVERY_TURN.reset(token)
            files = [] if partial else [*files, *linked]
            done = self._receipts.units(turn) if kept else 0
            step = 0
            for message in messages:
                for piece in self._pieces(message):
                    step += 1
                    if step > done:
                        with delivery_allowed(lambda: self._chat_allowed(chat)):
                            await self._send(chat, piece)
                        self._advance(turn, step)
            for file in files:
                step += 1
                if step <= done:
                    continue
                try:
                    with delivery_allowed(lambda: self._chat_allowed(chat)):
                        sent = await self._channel.send_attachment(chat, file)
                except ChannelError as error:
                    if error.kind != "file_refused":
                        raise
                    note = with_ui_words({
                        "zh-TW": "Telegram 無法接收「{name}」，請在 Raphael 的原對話中開啟附件。",
                        "ja": "Telegram で「{name}」を送信できませんでした。Raphael の元の会話で添付ファイルを開いてください。",
                        "en": 'Telegram could not accept "{name}". Open the attachment in the original conversation in Raphael.'})
                    await self._reply(chat, note.get(self._language(), note["en"]).format(name=file.name))
                else:
                    if not sent:
                        language = self._language()
                        note = with_ui_words({"zh-TW": f"「{file.name}」超過 Telegram 的檔案大小限制，請在 Raphael 的原對話中開啟附件。",
                                "ja": f"「{file.name}」は Telegram のサイズ制限を超えています。Raphael の元の会話で添付ファイルを開いてください。",
                                "en": f'"{file.name}" exceeds Telegram’s file size limit. Open the attachment in the original conversation in Raphael.'}, lambda _ui_language: ui_word('"{p0}" exceeds Telegram’s file size limit. Open the attachment in the original conversation in Raphael.', _ui_language).format(p0=file.name))
                        await self._reply(chat, note.get(language, note["en"]).replace("Telegram", self._channel.kind.title()))
                self._advance(turn, step)
        except ChannelError as error:
            logger.warning("%s: could not send a report (%s)", self._channel.kind, error.kind)
            if kept:
                self._receipts.failed(turn, error.kind, error.retry_after)
            return False
        finally:
            self._telling.discard(turn)
        if kept and not partial:
            self._receipts.finish(turn)
        return True

    async def resume(
        self, chat: str, text: str | Sequence[str], *, files: Sequence[File] = (), turn: int,
    ) -> bool:
        lock = self._locks.setdefault(chat, asyncio.Lock())
        if lock.locked():
            return False
        async with lock:
            return await self.tell(chat, text, files=files, turn=turn)

    async def welcome(self, chat: str) -> None:
        try:
            await self._reply(chat, words(self._language(), "paired"))
        except ChannelError as error:
            logger.warning("%s: could not confirm a pairing (%s)", self._channel.kind, error.kind)
