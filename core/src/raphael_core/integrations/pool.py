import asyncio
import contextlib
from collections.abc import Awaitable, Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from typing import Any

import anyio

from .client import McpFailure

_IDLE = object()
_STOP = object()

STOP_WAIT_S = 10.0

OpenClient = Callable[[], AbstractAsyncContextManager[Any]]
Request = Callable[[Any], Awaitable[Any]]


@dataclass(eq=False)
class _Call:
    request: Request
    future: "asyncio.Future[Any]"


class _Connection:
    def __init__(
        self,
        open_client: OpenClient,
        idle_s: float | None,
        on_end: Callable[["_Connection"], None],
    ) -> None:
        loop = asyncio.get_running_loop()
        self._open = open_client
        self._idle_s = idle_s
        self._on_end = on_end
        self.inbox: asyncio.Queue[Any] = asyncio.Queue()
        self.ready: asyncio.Future[None] = loop.create_future()
        self.ready.add_done_callback(lambda f: f.cancelled() or f.exception())
        self.closed = False
        self._calls: set[_Call] = set()
        self._scope: anyio.CancelScope | None = None
        self._stop_asked = False
        self.task = asyncio.ensure_future(self._own())
        self.task.add_done_callback(lambda _task: self._settle())

    async def _own(self) -> None:
        try:
            with anyio.CancelScope() as self._scope:
                if self._stop_asked:
                    return
                await self._serve()
        except asyncio.CancelledError:
            raise
        except BaseException as error:
            if not self.ready.done():
                self.ready.set_exception(error)
        finally:
            self._settle()

    async def _serve(self) -> None:
        loop = asyncio.get_running_loop()
        async with self._open() as client:
            self.ready.set_result(None)
            making: set[asyncio.Task[None]] = set()
            try:
                while True:
                    timer = None
                    if self._idle_s is not None:
                        timer = loop.call_later(self._idle_s, self.inbox.put_nowait, _IDLE)
                    try:
                        item = await self.inbox.get()
                    finally:
                        if timer is not None:
                            timer.cancel()
                    if item is _STOP:
                        break
                    if item is _IDLE:
                        if making or not self.inbox.empty():
                            continue
                        self.closed = True
                        break
                    if item.future.done():
                        continue
                    self._calls.add(item)
                    made = asyncio.ensure_future(self._make(client, item))
                    making.add(made)
                    made.add_done_callback(making.discard)
            finally:
                for made in list(making):
                    made.cancel()
                if making:
                    with anyio.CancelScope(shield=True):
                        await asyncio.wait(making)

    async def _make(self, client: Any, item: _Call) -> None:
        try:
            if item.future.done():
                return
            result = await item.request(client)
        except asyncio.CancelledError:
            if not item.future.done():
                item.future.set_exception(McpFailure("cancelled"))
            raise
        except Exception as error:
            self.closed = True
            if not item.future.done():
                item.future.set_exception(error)
            self.inbox.put_nowait(_STOP)
        else:
            if not item.future.done():
                item.future.set_result(result)
        finally:
            self._calls.discard(item)

    def _settle(self) -> None:
        self.closed = True
        self._on_end(self)
        if not self.ready.done():
            self.ready.set_exception(McpFailure("gone"))
        for item in list(self._calls):
            if not item.future.done():
                item.future.set_exception(McpFailure("cancelled"))
        while not self.inbox.empty():
            item = self.inbox.get_nowait()
            if item is not _IDLE and item is not _STOP and not item.future.done():
                item.future.set_exception(McpFailure("gone"))

    def close(self) -> None:
        self.closed = True
        self._stop_asked = True
        if self._scope is not None:
            self._scope.cancel()


class McpPool:
    def __init__(self, *, idle_s: float | None = None) -> None:
        self._idle_s = idle_s
        self._connections: dict[str, _Connection] = {}
        self._tasks: set[asyncio.Task[Any]] = set()
        self._closed = False

    @property
    def open_count(self) -> int:
        return sum(1 for c in self._connections.values() if not c.closed)

    def evict(self, key: str) -> None:
        connection = self._connections.get(key)
        if connection is not None:
            connection.close()

    def _ended(self, connection: _Connection) -> None:
        for key, held in list(self._connections.items()):
            if held is connection:
                del self._connections[key]

    def _connection(self, key: str, open_client: OpenClient) -> _Connection:
        held = self._connections.get(key)
        if held is None or held.closed:
            held = _Connection(open_client, self._idle_s, self._ended)
            self._connections[key] = held
            self._tasks.add(held.task)
            held.task.add_done_callback(self._tasks.discard)
        return held

    def has_connection(self, key: str) -> bool:
        held = self._connections.get(key)
        return held is not None and not held.closed

    async def run(self, key: str, open_client: OpenClient, request: Request) -> Any:
        if self._closed:
            raise McpFailure("gone")
        connection = self._connection(key, open_client)
        try:
            await asyncio.shield(connection.ready)
            future: asyncio.Future[Any] = asyncio.get_running_loop().create_future()
            connection.inbox.put_nowait(_Call(request, future))
            return await future
        except asyncio.CancelledError:
            connection.close()
            with contextlib.suppress(Exception, asyncio.CancelledError):
                await asyncio.wait({connection.task})
            raise

    async def aclose(self) -> None:
        self._closed = True
        for connection in list(self._connections.values()):
            connection.close()
        loop = asyncio.get_running_loop()
        deadline = loop.time() + STOP_WAIT_S
        pending = {task for task in self._tasks if not task.done()}
        interrupted: asyncio.CancelledError | None = None
        while pending and (left := deadline - loop.time()) > 0:
            try:
                _, pending = await asyncio.wait(pending, timeout=left)
            except asyncio.CancelledError as cancel:
                interrupted = cancel
        if interrupted is not None:
            raise interrupted
