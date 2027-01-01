import asyncio
import json
import logging
from collections.abc import Awaitable, Callable
from typing import Any

from .protocol import INTERNAL_ERROR, INVALID_PARAMS, METHOD_NOT_FOUND, RpcError

logger = logging.getLogger(__name__)

Handler = Callable[[dict], Awaitable[Any]]
Notifier = Callable[[str, dict], None]

_NOT_JSON = (TypeError, ValueError, RecursionError)


def _through_json(value: Any) -> Any:
    return json.loads(json.dumps(value, allow_nan=False))


class Router:
    def __init__(self) -> None:
        self._handlers: dict[str, Handler] = {}
        self._notifier: Notifier | None = None

    def register(self, method: str, handler: Handler) -> None:
        if method in self._handlers:
            raise ValueError(f"method already registered: {method}")
        self._handlers[method] = handler

    def methods(self) -> list[str]:
        return sorted(self._handlers)

    async def call(self, method: str, params: dict | None = None) -> Any:
        handler = self._handlers.get(method)
        if handler is None:
            raise RpcError(METHOD_NOT_FOUND, f"Method not found: {method}")
        try:
            wire_params = _through_json({} if params is None else params)
        except _NOT_JSON as exc:
            raise RpcError(INVALID_PARAMS, f"Invalid params: {exc}") from exc
        if not isinstance(wire_params, dict):
            raise RpcError(INVALID_PARAMS, "Invalid params: expected a JSON object")
        try:
            result = await handler(wire_params)
        except RpcError:
            raise
        except asyncio.CancelledError as exc:
            task = asyncio.current_task()
            if task is None or task.cancelling():
                raise
            logger.warning("%s was cancelled from outside", method)
            raise RpcError(INTERNAL_ERROR, f"{method} was cancelled") from exc
        except Exception as exc:
            if method == "integrations.card_save" or method == "remote.call" and wire_params.get("method") == "secrets.save":
                logger.error("%s failed: %s", method, type(exc).__name__)
                raise RpcError(INTERNAL_ERROR, "Could not save the secret") from None
            logger.exception("Handler for %s failed", method)
            raise RpcError(INTERNAL_ERROR, str(exc) or type(exc).__name__) from exc
        try:
            return _through_json(result)
        except _NOT_JSON as exc:
            logger.exception("Result of %s is not JSON", method)
            raise RpcError(INTERNAL_ERROR, f"Result of {method} is not JSON: {exc}") from exc

    def set_notifier(self, fn: Notifier | None) -> None:
        self._notifier = fn

    def notify(self, method: str, params: dict) -> None:
        notifier = self._notifier
        if notifier is None:
            return
        try:
            notifier(method, _through_json(params))
        except Exception:
            logger.exception("Dropped notification %s", method)
