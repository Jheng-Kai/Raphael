from collections.abc import Awaitable, Callable
from contextlib import AbstractAsyncContextManager, contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Protocol

import httpx


class ChannelError(Exception):
    def __init__(self, kind: str, retry_after: float = 0.0) -> None:
        super().__init__(kind)
        self.kind = kind
        self.retry_after = retry_after


_ALLOWED = ContextVar("channel_delivery_allowed", default=None)


def check_delivery():
    allowed = _ALLOWED.get()
    if allowed is not None and not allowed():
        raise ChannelError("forbidden")


@contextmanager
def delivery_allowed(allowed):
    token = _ALLOWED.set(allowed)
    try:
        check_delivery()
        yield
    finally:
        _ALLOWED.reset(token)


RATE_LIMIT_TRIES = 3
RATE_LIMIT_MAX_WAIT_SECONDS = 30.0


async def send_through_rate_limits(
    send: Callable[[], Awaitable[None]], sleep: Callable[[float], Awaitable[None]]
) -> None:
    waited = 0.0
    for attempt in range(1, RATE_LIMIT_TRIES + 1):
        try:
            check_delivery()
            await send()
            return
        except ChannelError as error:
            pause = max(error.retry_after, 0.0)
            if (
                error.kind != "rate_limited"
                or attempt == RATE_LIMIT_TRIES
                or waited + pause > RATE_LIMIT_MAX_WAIT_SECONDS
            ):
                raise
            waited += pause
            await sleep(pause)


@dataclass
class Attachment:
    kind: str
    ref: str
    mime: str | None = None
    size: int | None = None
    name: str | None = None


@dataclass
class Incoming:
    chat: str
    user: str
    name: str = ""
    private: bool = True
    text: str | None = None
    attachments: list[Attachment] = field(default_factory=list)
    caption: str | None = None
    group: str | None = None
    message_id: str | None = None


Deliver = Callable[[Incoming], bool]


class Channel(Protocol):
    kind: str
    error: str | None

    async def run(self, deliver: Deliver) -> None:
        ...

    async def send(self, chat: str, text: str) -> None:
        ...

    async def send_attachment(self, chat: str, file) -> bool:
        ...

    def busy(self, chat: str) -> AbstractAsyncContextManager[None]:
        ...

    async def fetch(self, attachment: Attachment, limit: int) -> bytes:
        ...


@dataclass(frozen=True)
class Identity:
    id: str
    name: str | None


@dataclass(frozen=True)
class ChannelType:
    kind: str
    secrets: tuple[str, ...]
    read_secrets: Callable[[dict], dict[str, str] | None]
    check: Callable[[dict[str, str], httpx.AsyncClient], Awaitable[Identity]]
    make: Callable[[dict[str, str], httpx.AsyncClient], Channel]
