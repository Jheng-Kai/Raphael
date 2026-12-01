"""Deterministic doubles at the core's model, clock and HTTP boundaries."""

import asyncio
import inspect
import json
from collections import deque
from copy import deepcopy

import httpx

from raphael_core.brain.meter import Usage
from raphael_core.brain.openrouter import ChatTurn, OpenRouterError


def reply(content="", *, calls=(), model="test/model", reasoning="", usage=Usage(),
          finish_reason="", responses_output=()):
    return ChatTurn(
        content, list(calls), model, usage.reported_cost or 0.0, usage.prompt, usage.output, 0,
        usage_known=usage.reported_cost is not None, reasoning=reasoning, usage=usage,
        finish_reason=finish_reason, responses_output=list(responses_output),
    )


def provider_error(status, kind, message, *, retry_after=None):
    error = OpenRouterError(status, kind, message)
    error.retry_after = retry_after
    return error


class Wait:
    """Pause a scripted request until the test has observed and released it."""

    def __init__(self, result):
        self.entered = asyncio.Event()
        self._released = asyncio.Event()
        self._result = result

    async def __call__(self, **_):
        self.entered.set()
        await self._released.wait()
        return self._result

    def release(self):
        self._released.set()


class ScriptedModel:
    """Queue real provider return values, exceptions or functions per method."""

    def __init__(self, *turns, text=(), json_replies=()):
        self.replies = list(turns)
        self.text_replies = list(text)
        self.json_replies = list(json_replies)
        self.chat_calls = []
        self.text_calls = []
        self.json_calls = []

    async def _answer(self, method, queue, recorded, kwargs):
        recorded.append(deepcopy(kwargs))
        assert queue, f"an unexpected {method} call"
        answer = queue.pop(0)
        if callable(answer):
            answer = answer(**kwargs)
            if inspect.isawaitable(answer):
                answer = await answer
        if isinstance(answer, BaseException):
            raise answer
        return answer

    async def chat_tools(self, **kwargs):
        return await self._answer("chat_tools", self.replies, self.chat_calls, kwargs)

    async def chat_text(self, **kwargs):
        return await self._answer("chat_text", self.text_replies, self.text_calls, kwargs)

    async def complete_json(self, **kwargs):
        return await self._answer("complete_json", self.json_replies, self.json_calls, kwargs)


class Clock:
    """A manually advanced callable for the existing clock and now_ms arguments."""

    def __init__(self, now=1000.0):
        self.now = now

    def __call__(self):
        return self.now

    def advance(self, amount):
        self.now += amount


class InjectedCrash(BaseException):
    """Interrupt a flow before its ordinary exception handlers can recover it."""


class CrashPoint:
    def __init__(self, name):
        self.name = name
        self._armed = True

    def __call__(self, point):
        if self._armed and point == self.name:
            self._armed = False
            raise InjectedCrash(point)

    def after(self, point, operation, *args, **kwargs):
        result = operation(*args, **kwargs)
        self(point)
        return result


def sse(*packets):
    """Build a response for the real adapter's SSE parser."""
    parts = [packet if isinstance(packet, str) else json.dumps(packet, separators=(",", ":"))
             for packet in packets]
    return httpx.Response(200, headers={"content-type": "text/event-stream"},
                          text="".join(f"data: {part}\n\n" for part in parts))


class HttpRecorder:
    """Keep the request, including its serialized bytes, before serving a response."""

    def __init__(self, *responses):
        self.requests = []
        self.responses = deque(responses)
        self.transport = httpx.MockTransport(self._record)

    async def _record(self, request):
        await request.aread()
        self.requests.append(request)
        assert self.responses, f"an unexpected {request.method} request to {request.url}"
        return self.responses.popleft()
