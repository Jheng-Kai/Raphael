import asyncio
import contextlib
import json
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

from raphael_core.protocol import (
    INTERNAL_ERROR,
    INVALID_PARAMS,
    METHOD_NOT_FOUND,
    RpcError,
    error_response,
    notification,
    parse_message,
    peek_id,
    request,
    response,
)

logger = logging.getLogger(__name__)

Handler = Callable[[dict], Awaitable[Any]]


class PeerClosed(Exception):
    pass


def encode(message: dict) -> str:
    return json.dumps(message, separators=(",", ":"), allow_nan=False)


class Peer:
    def __init__(self, write: Callable[[str], None]) -> None:
        self._write = write
        self._handlers: dict[str, Handler] = {}
        self._pending: dict[int, asyncio.Future[Any]] = {}
        self._running: set[asyncio.Task[None]] = set()
        self._next_id = 0
        self._closed = False

    def register(self, method: str, handler: Handler) -> None:
        if method in self._handlers:
            raise ValueError(f"method already registered: {method}")
        self._handlers[method] = handler

    @property
    def closed(self) -> bool:
        return self._closed

    def _send(self, message: dict) -> None:
        if self._closed:
            raise PeerClosed
        try:
            line = encode(message)
        except (TypeError, ValueError):
            if "id" in message and "method" not in message:
                line = encode(
                    error_response(message["id"], RpcError(INTERNAL_ERROR, "Reply is not JSON"))
                )
            else:
                raise
        try:
            self._write(line)
        except (OSError, ValueError) as exc:
            raise PeerClosed from exc

    async def request(self, method: str, params: dict | None = None) -> Any:
        if self._closed:
            raise PeerClosed
        self._next_id += 1
        request_id = self._next_id
        future: asyncio.Future[Any] = asyncio.get_running_loop().create_future()
        self._pending[request_id] = future
        try:
            self._send(request(request_id, method, params))
            return await future
        finally:
            self._pending.pop(request_id, None)

    def notify(self, method: str, params: dict) -> None:
        with contextlib.suppress(PeerClosed):
            self._send(notification(method, params))

    async def serve(self, lines: AsyncIterator[str]) -> None:
        try:
            async for line in lines:
                if line.strip():
                    self._dispatch(line)
        finally:
            self.close()
            running = list(self._running)
            for task in running:
                task.cancel()
            if running:
                await asyncio.gather(*running, return_exceptions=True)

    def close(self) -> None:
        self._closed = True
        for future in list(self._pending.values()):
            if not future.done():
                future.set_exception(PeerClosed())

    def _dispatch(self, line: str) -> None:
        try:
            msg = parse_message(line)
        except RpcError as err:
            with contextlib.suppress(PeerClosed):
                self._send(error_response(peek_id(line), err))
            return
        if "method" in msg:
            task = asyncio.ensure_future(self._handle(msg))
            self._running.add(task)
            task.add_done_callback(self._running.discard)
            return
        future = self._pending.get(msg.get("id"))  # type: ignore[arg-type]
        if future is None or future.done():
            return
        if "error" in msg and isinstance(msg["error"], dict):
            error = msg["error"]
            code = error.get("code")
            message = error.get("message")
            future.set_exception(
                RpcError(
                    code if isinstance(code, int) else INTERNAL_ERROR,
                    message if isinstance(message, str) else "Error",
                    error.get("data"),
                )
            )
        else:
            future.set_result(msg.get("result"))

    async def _handle(self, msg: dict) -> None:
        method = msg["method"]
        handler = self._handlers.get(method)
        params = msg.get("params")
        try:
            if handler is None:
                raise RpcError(METHOD_NOT_FOUND, f"Method not found: {method}")
            if params is None:
                params = {}
            if not isinstance(params, dict):
                raise RpcError(INVALID_PARAMS, "Invalid params: expected a JSON object")
            result = await handler(params)
        except RpcError as err:
            self._reply(msg, error_response(msg.get("id"), err))
            return
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("The handler of %s failed: %s", method, type(exc).__name__)
            self._reply(msg, error_response(msg.get("id"), RpcError(INTERNAL_ERROR, "Failed")))
            return
        self._reply(msg, response(msg.get("id"), result))

    def _reply(self, msg: dict, reply: dict) -> None:
        if "id" not in msg:
            return
        with contextlib.suppress(PeerClosed):
            self._send(reply)
