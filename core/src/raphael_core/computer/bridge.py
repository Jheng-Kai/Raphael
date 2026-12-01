import asyncio
import logging
import re
import uuid
from collections.abc import Callable
from typing import Any

from ..protocol import invalid_params
from ..router import Router

logger = logging.getLogger(__name__)

REQUEST = "computer.request"
STATE = "computer.state"
REPLY = "computer.reply"
INTERRUPT = "computer.interrupt"

UNAVAILABLE = "unavailable"
REVOKED = "stopped"
HANDOFF = "handoff"
KINDS = frozenset(
    {
        "gone",
        "stale",
        "password",
        "elevated",
        "refused_app",
        "own_window",
        "bad_request",
        "failed",
        "keys_not_allowed",
        "focus",
        "unconfirmed",
        "watch",
        "closes",
        REVOKED,
        HANDOFF,
        UNAVAILABLE,
    }
)
_ID = re.compile(r"[0-9a-f]{32}")
PHASES = ("begin", "step", "pause", "end")


class BridgeError(Exception):
    def __init__(self, kind: str) -> None:
        super().__init__(kind)
        self.kind = kind if kind in KINDS else "failed"


class ShellBridge:
    def __init__(self, notify: Callable[[str, dict], None] | None) -> None:
        self._notify = notify
        self._waiting: dict[str, asyncio.Future[dict]] = {}
        self.interrupted: Callable[[], None] = lambda: None

    def register(self, router: Router) -> None:
        router.register(REPLY, self._reply)
        router.register(INTERRUPT, self._interrupt)

    @property
    def waiting(self) -> int:
        return len(self._waiting)

    async def request(
        self, op: str, args: dict[str, Any], timeout_s: float, *, run: str | None = None
    ) -> dict:
        if self._notify is None:
            raise BridgeError(UNAVAILABLE)
        request_id = uuid.uuid4().hex
        future: asyncio.Future[dict] = asyncio.get_running_loop().create_future()
        self._waiting[request_id] = future
        try:
            self._notify(REQUEST, {"id": request_id, "op": op, "args": args, "run": run})
            return await asyncio.wait_for(future, timeout_s)
        except TimeoutError:
            logger.warning("The shell did not answer a computer request (%s) in time", op)
            raise BridgeError(UNAVAILABLE) from None
        finally:
            self._waiting.pop(request_id, None)

    def state(self, phase: str, line: str | None = None, *, run: str | None = None) -> None:
        if self._notify is None or phase not in PHASES:
            return
        try:
            self._notify(STATE, {"phase": phase, "line": line, "run": run})
        except Exception as exc:
            logger.warning("Could not tell the shell where the run is: %s", type(exc).__name__)

    async def _reply(self, params: dict) -> dict:
        request_id = params.get("id")
        if not isinstance(request_id, str) or not _ID.fullmatch(request_id):
            raise invalid_params("id must be the id of a request")
        ok = params.get("ok")
        if type(ok) is not bool:
            raise invalid_params("ok must be true or false")
        future = self._waiting.get(request_id)
        if future is None or future.done():
            return {}
        if ok:
            result = params.get("result")
            future.set_result(result if isinstance(result, dict) else {})
        else:
            error = params.get("error")
            future.set_exception(BridgeError(error if isinstance(error, str) else "failed"))
        return {}

    async def _interrupt(self, params: dict) -> dict:
        try:
            self.interrupted()
        except Exception as exc:
            logger.warning("Stopping the run for the owner's input failed: %s", type(exc).__name__)
        return {}
