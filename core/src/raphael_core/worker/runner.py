"""The worker process: `raphael-core.exe --worker` (`python -m raphael_core --worker`).

It speaks JSON-RPC with the core that started it, on stdin and stdout, and ends when stdin closes:
a core that is gone leaves it nothing to do. The core calls:

- `worker.hello {}`: answered with the protocol version and the process id (the start-up handshake);
- `task.run {task_id, system, user, tools, limits, context_window}`: carry the task out
  (`loop.run_task`) and answer with how it ended. Tasks run side by side, one per id. A task that goes
  on after the owner answered its question is given `messages` (the whole conversation, as it was given
  back) in place of `system` and `user`; a task that pauses for a question answers with the conversation
  as it stands (`messages`) and the id of the call that waits (`waiting_call`). Words of the owner the
  task was handed and had not read when it paused come again with it (`owner_input`, each `{text, ticket}`);
- `task.cancel {task_id}` (a notification): stop the task at once;
- `task.steer {task_id, text, ticket}`: words of the owner for the task's model at its next step, answered
  with whether the task took them. `ticket` (optional) is their message's turn id;
- `task.withdraw {task_id, ticket}`: take those words back before the model reads them, answered with
  whether they were still unread (sent as a notification, it is not answered).

and, while a task runs, the worker calls the core's `host.chat {task_id, messages, tools}` for a
reply of the model (with `room`, how many times the usual limit on a reply, when it asks again for a
call that the limit cut off; the reply says `finish_reason: "length"` when it was cut off),
`host.tool {task_id, call_id, name, arguments}` for the result of a tool (with `note`, a line of the core's that
goes after it) and
`host.summarize {task_id, system, user, max_tokens}` for the checkpoint of a long task. A refusal of
any comes as an error whose data says `stop`, and the loop ends with it. A task here has nobody in it
to read a note about a call that repeats itself, so the loop ends it (`tool_guardrails`). It tells the core
`host.read {task_id, ticket}` (a notification) the moment the model is given words of the owner that came
with a ticket, before the request that gives them: the core settles that message then (R-QUEUE-11).

stdout is claimed for the protocol before anything else is done (`stdio_server.claim_stdout`). This
module imports the loop and the channel and nothing of the core's other side: no keys, no database,
no plugins (see the package docstring). Nothing here logs a task, a prompt, an argument or a result.
"""

import asyncio
import contextlib
import logging
import os
import sys
import threading
from collections.abc import AsyncIterator, Sequence
from typing import Any

from raphael_core.protocol import BUSY, PROTOCOL_VERSION, WORKER_STOPPED, RpcError, invalid_params
from raphael_core.stdio_server import _decoded_lines, claim_stdout

from .channel import Peer
from .loop import Call, Limits, Outcome, Stop, ToolOutcome, Turn, run_task
from .context import CONTEXT_OVERFLOW
from .stall_guards import LENGTH, PAUSE
from .tool_guardrails import ToolGuardrails

logger = logging.getLogger(__name__)


class CoreHost:
    """The core, as the loop's `Host`: every call is a request to it."""

    def __init__(self, peer: Peer, task_id: int) -> None:
        self._peer = peer
        self._task_id = task_id

    async def _ask(self, method: str, params: dict) -> Any:
        try:
            return await self._peer.request(method, {"task_id": self._task_id, **params})
        except RpcError as error:
            data = error.data if isinstance(error.data, dict) else {}
            if error.code == WORKER_STOPPED and isinstance(data.get("stop"), str):
                detail, window = data.get("detail"), data.get("window")
                raise Stop(data["stop"], detail if isinstance(detail, str) else None,
                           window=window if type(window) is int else None, not_sent=data.get("not_sent") is True) from None
            raise

    async def chat(self, messages: Sequence[dict], tools: Sequence[dict], room: int = 1, *, max_tokens: int | None = None) -> Turn:
        reply = await self._ask(
            "host.chat", {"messages": list(messages), "tools": list(tools), **({"room": room} if room > 1 else {}),
                          **({"max_tokens": max_tokens} if max_tokens is not None else {})},
        )
        calls = [
            Call(
                id=str(call.get("id", "")),
                name=str(call.get("name", "")),
                arguments=call.get("arguments"),
                raw=str(call.get("raw", "")),
                writes=call.get("writes"),
            )
            for call in reply.get("calls", [])
            if isinstance(call, dict)
        ]
        content, prompt_tokens = reply.get("content"), reply.get("prompt_tokens")
        return Turn(content if isinstance(content, str) else "", calls,
                    responses_output=reply.get("responses_output", []),
                    anthropic_output=reply.get("anthropic_output", []),
                    finish_reason=reply["finish_reason"] if reply.get("finish_reason") in (LENGTH, PAUSE, CONTEXT_OVERFLOW) else "",
                    prompt_tokens=prompt_tokens if type(prompt_tokens) is int else 0,
                    tools=[item for item in reply["tools"] if _is_tool(item)] if isinstance(reply.get("tools"), list) else None)

    async def summarize(self, system: str, user: str, max_tokens: int) -> str:
        reply = await self._ask("host.summarize", {"system": system, "user": user, "max_tokens": max_tokens})
        return reply["text"]

    async def tool(self, call_id: str, name: str, arguments: dict) -> ToolOutcome:
        reply = await self._ask(
            "host.tool", {"call_id": call_id, "name": name, "arguments": arguments}
        )
        content = reply.get("content")
        kind = reply.get("kind")
        instruction = reply.get("instruction")
        note = reply.get("note")
        return ToolOutcome(
            ok=reply.get("ok") is True,
            kind=kind if isinstance(kind, str) else None,
            content=content if isinstance(content, str) else "",
            truncated=reply.get("truncated") is True,
            tools=[t for t in (reply.get("tools") or []) if _is_tool(t)],
            instruction=instruction if isinstance(instruction, str) else "",
            blocks=reply.get("blocks") or [],
            replace_tools=reply.get("replace_tools") is True,
            note=note if isinstance(note, str) else "",
            result_class=reply.get("result_class"),
            effect_tool=reply.get("effect_tool", ""),
            stop_after=reply.get("stop_after"),
        )


def _limits(params: Any) -> Limits:
    if not isinstance(params, dict):
        return Limits()
    defaults = Limits()

    def number(name: str, default: float) -> float:
        value = params.get(name)
        ok = isinstance(value, int | float) and not isinstance(value, bool) and value > 0
        return float(value) if ok else default

    return Limits(
        model_calls=int(number("model_calls", defaults.model_calls)),
        tool_calls=int(number("tool_calls", defaults.tool_calls)),
        seconds=number("seconds", defaults.seconds),
    )


def _result(outcome: Outcome) -> dict:
    return {
        "status": outcome.status,
        "final": outcome.final,
        "kind": outcome.kind,
        "detail": outcome.detail,
        "model_calls": outcome.model_calls,
        "tool_calls": outcome.tool_calls,
        **(
            {"messages": outcome.messages, "waiting_call": outcome.waiting_call}
            if outcome.messages is not None
            else {}
        ),
    }


class Worker:
    """What the process does with its peer: the methods the core calls. Tasks run side by side, each
    on its own id; the core decides how many."""

    def __init__(self, peer: Peer) -> None:
        self._peer = peer
        self._cancelled: dict[int, asyncio.Event] = {}
        self._owner_inputs = {}
        peer.register("task.steer", self._steer)
        peer.register("task.withdraw", self._withdraw)
        peer.register("worker.hello", self._hello)
        peer.register("task.run", self._run)
        peer.register("task.cancel", self._cancel)

    async def _hello(self, params: dict) -> dict:
        return {"protocol": PROTOCOL_VERSION, "pid": os.getpid()}

    async def _run(self, params: dict) -> dict:
        task_id, system, user = params.get("task_id"), params.get("system"), params.get("user")
        tools = params.get("tools")
        if type(task_id) is not int:
            raise invalid_params("task_id must be a whole number")
        messages = params.get("messages")
        if messages is not None and (
            not isinstance(messages, list)
            or not messages
            or not all(isinstance(m, dict) and isinstance(m.get("role"), str) for m in messages)
        ):
            raise invalid_params("messages must be a list of messages")
        if messages is None and (not isinstance(system, str) or not isinstance(user, str)):
            raise invalid_params("system and user must be strings")
        if not isinstance(tools, list) or not all(_is_tool(tool) for tool in tools):
            raise invalid_params("tools must be a list of tools in the chat format")
        unread = params.get("owner_input") or []
        if not isinstance(unread, list) or not all(isinstance(item, dict) and _owner_words(item.get("text"))
                                                   and type(item.get("ticket")) is int for item in unread):
            raise invalid_params("owner_input must be a list of the owner's words with their tickets")
        if task_id in self._cancelled:
            raise RpcError(BUSY, "That task is running")
        cancelled = self._cancelled[task_id] = asyncio.Event()
        from .owner_input import OwnerInput
        inbox = self._owner_inputs[task_id] = OwnerInput(record_tickets=True)
        for item in unread:
            inbox.add(item["text"], ticket=item["ticket"])
        window = params.get("context_window")
        try:
            outcome = await run_task(
                CoreHost(self._peer, task_id),
                owner_input=inbox,
                system=system if isinstance(system, str) else "",
                user=user if isinstance(user, str) else "",
                tools=tools,
                messages=messages,
                limits=_limits(params.get("limits")),
                cancelled=cancelled,
                guardrails=ToolGuardrails(hard_stop=True),  # nobody is in a background task to read a note
                # Nobody is there to say "try again" either: a run that ends on a failed call is told what failed and
                # what it has not tried, up to twice (R-PERSIST-03).
                corrective_rounds=2,
                context_window=window if type(window) is int else None,
            )
        finally:
            self._owner_inputs.pop(task_id, None)
            del self._cancelled[task_id]
        logger.info(
            "Task ended: status=%s kind=%s model_calls=%d tool_calls=%d",
            outcome.status,
            outcome.kind,
            outcome.model_calls,
            outcome.tool_calls,
        )
        return _result(outcome)

    async def _steer(self, params: dict) -> dict:
        task_id, text, ticket = params.get("task_id"), params.get("text"), params.get("ticket")
        if type(task_id) is not int or not _owner_words(text) or (ticket is not None and type(ticket) is not int):
            raise invalid_params("invalid owner input")
        inbox = self._owner_inputs.get(task_id)
        return {"accepted": bool(inbox and inbox.add(text, ticket=ticket, harness_note=params.get("harness_note") is True))}

    async def _withdraw(self, params: dict) -> dict:
        task_id, ticket = params.get("task_id"), params.get("ticket")
        if type(task_id) is not int or type(ticket) is not int:
            raise invalid_params("invalid owner input")
        inbox = self._owner_inputs.get(task_id)
        return {"withdrawn": bool(inbox and inbox.withdraw(ticket))}

    async def _cancel(self, params: dict) -> dict:
        task_id = params.get("task_id")
        for running, cancelled in self._cancelled.items():
            if task_id in (None, running):
                cancelled.set()
        return {}


def _owner_words(text: Any) -> bool:
    return isinstance(text, str) and bool(text.strip()) and len(text) <= 12000


def _is_tool(tool: Any) -> bool:
    function = tool.get("function") if isinstance(tool, dict) else None
    return isinstance(function, dict) and isinstance(function.get("name"), str)


async def _lines_from_stdin() -> AsyncIterator[str]:
    """The lines of stdin. A thread reads them (asyncio's pipe support for stdin is unreliable on
    Windows), as in `stdio_server`."""
    loop = asyncio.get_running_loop()
    inbox: asyncio.Queue[str | None] = asyncio.Queue()

    def post(item: str | None) -> None:
        try:
            loop.call_soon_threadsafe(inbox.put_nowait, item)
        except RuntimeError:  # the loop is closed: we are stopping
            pass

    def read() -> None:
        stdin = sys.stdin.buffer
        try:
            for line in _decoded_lines(getattr(stdin, "raw", stdin).read):
                post(line)
        finally:
            post(None)

    threading.Thread(target=read, name="stdin-reader", daemon=True).start()
    while (line := await inbox.get()) is not None:
        yield line


async def serve(output: Any) -> None:
    write_lock = threading.Lock()

    def write(line: str) -> None:
        data = line.encode("utf-8") + b"\n"
        with write_lock:
            output.write(data)
            output.flush()

    peer = Peer(write)
    Worker(peer)
    logger.info("The worker is serving on stdio")
    await peer.serve(_lines_from_stdin())
    logger.info("Input closed, stopping")


def main() -> None:
    """The entry point of `--worker`. Returns when the core closes our stdin."""
    logging.basicConfig(
        stream=sys.stderr, level=logging.INFO, format="%(levelname)s %(name)s: %(message)s"
    )
    output = claim_stdout()
    try:
        asyncio.run(serve(output))
    finally:
        with contextlib.suppress(OSError):
            output.close()
