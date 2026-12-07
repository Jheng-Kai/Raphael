# Adapted from NousResearch/hermes-agent and anomalyco/opencode (MIT); see core/packaging/licenses/NOTICES.md.

import asyncio
import json
import re
from collections.abc import AsyncIterator, Callable
from time import monotonic

import httpx

from .. import retry_utils
from .reasoning import split_reasoning

_LINE_BREAK = re.compile(r"\r\n|\n|\r")


async def _lines(response: httpx.Response) -> AsyncIterator[str]:
    parts: list[str] = []
    skip_feed = False
    async for chunk in response.aiter_text():
        if skip_feed and chunk:
            skip_feed = False
            chunk = chunk.removeprefix("\n")
        start = 0
        for match in _LINE_BREAK.finditer(chunk):
            yield "".join(parts) + chunk[start:match.start()]
            parts.clear()
            start = match.end()
            skip_feed = match.group() == "\r" and start == len(chunk)
        if start < len(chunk):
            parts.append(chunk[start:])
    if parts:
        yield "".join(parts)


def _list(value: object) -> list:
    return value if isinstance(value, list) else []


class MalformedStream(ValueError):
    pass


def _packet(payload: str) -> dict:
    try:
        packet = json.loads(payload)
    except ValueError:
        raise MalformedStream("A packet of the stream is not JSON") from None
    if not isinstance(packet, dict):
        raise MalformedStream("A packet of the stream is not an object")
    return packet


class Packets:
    def __init__(self, response: httpx.Response, quiet_s: float, answering: Callable[[dict], bool],
                 carries: Callable[[dict], bool]) -> None:
        self._response, self._quiet_s, self._answering, self._carries = response, quiet_s, answering, carries
        self.finished = False

    async def __aiter__(self) -> AsyncIterator[dict]:
        lines = _lines(self._response).__aiter__()
        limit, data, last = self._quiet_s, [], monotonic()
        while True:
            remaining = last + limit - monotonic()
            if remaining <= 0:
                raise httpx.ReadTimeout("The stream went quiet")
            try:
                line = await asyncio.wait_for(lines.__anext__(), remaining)
            except StopAsyncIteration:
                break
            except TimeoutError:
                raise httpx.ReadTimeout("The stream went quiet") from None
            if line.startswith("data:"):
                data.append(line[5:].lstrip())
            if line or not data:
                continue
            payload, data = "\n".join(data), []
            if payload == "[DONE]":
                self.finished = True
                return
            if not payload:
                continue
            packet = _packet(payload)
            yield packet
            if self._carries(packet):
                last = monotonic()
            if limit == self._quiet_s and self._answering(packet):
                limit = min(self._quiet_s, retry_utils.STREAM_STALL_S)
        if (payload := "\n".join(data)) == "[DONE]":
            self.finished = True
        elif payload:
            yield _packet(payload)


def _answering(packet: dict) -> bool:
    for choice in _list(packet.get("choices")):
        delta = choice.get("delta") if isinstance(choice, dict) else None
        if isinstance(delta, dict) and (delta.get("content") or delta.get("tool_calls")):
            return True
    return False


_REASONING_FIELDS = ("reasoning", "reasoning_content", "reasoning_details")


def _carries(packet: dict) -> bool:
    if packet.get("error") or packet.get("usage"):
        return True
    for choice in _list(packet.get("choices")):
        if not isinstance(choice, dict):
            continue
        if choice.get("finish_reason"):
            return True
        delta = choice.get("delta")
        if isinstance(delta, dict) and (delta.get("content") or delta.get("refusal") or delta.get("tool_calls")
                                        or any(delta.get(field) for field in _REASONING_FIELDS)):
            return True
    return False


async def chat_completion(response: httpx.Response, quiet_s: float) -> dict:
    text: list[str] = []
    try:
        return await _chat_completion(response, quiet_s, text)
    except httpx.TransportError as cut:
        cut.partial = split_reasoning("".join(text))[0]
        raise


async def _chat_completion(response: httpx.Response, quiet_s: float, text: list[str]) -> dict:
    refusal: list[str] = []
    calls: dict[int, dict] = {}
    usage: dict = {}
    model = finish = error = None
    packets = Packets(response, quiet_s, _answering, _carries)
    async for packet in packets:
        if isinstance(packet.get("error"), dict):
            error = packet["error"]
        if isinstance(packet.get("usage"), dict):
            usage = packet["usage"]
        if isinstance(packet.get("model"), str) and packet["model"]:
            model = packet["model"]
        for choice in _list(packet.get("choices")):
            if not isinstance(choice, dict):
                continue
            finish = choice.get("finish_reason") or finish
            delta = choice.get("delta")
            if not isinstance(delta, dict):
                continue
            if isinstance(delta.get("content"), str):
                text.append(delta["content"])
            if isinstance(delta.get("refusal"), str):
                refusal.append(delta["refusal"])
            for part in _list(delta.get("tool_calls")):
                if not isinstance(part, dict):
                    continue
                function = part.get("function") if isinstance(part.get("function"), dict) else {}
                if not any(isinstance(value, str) for value in (part.get("id"), function.get("name"), function.get("arguments"))):
                    continue
                call = calls.setdefault(part["index"] if type(part.get("index")) is int else len(calls),
                                        {"type": "function", "function": {"name": "", "arguments": ""}})
                if isinstance(part.get("id"), str) and part["id"]:
                    call["id"] = part["id"]
                for field in ("name", "arguments"):
                    if isinstance(function.get(field), str):
                        call["function"][field] += function[field]
    if finish is None and error is None and not packets.finished:
        raise httpx.RemoteProtocolError("The stream ended before the answer was complete")
    message = {"role": "assistant", "content": "".join(text), "tool_calls": [calls[i] for i in sorted(calls)]}
    if refusal:
        message["refusal"] = "".join(refusal)
    body = {"model": model, "choices": [{"message": message, "finish_reason": finish}], "usage": usage}
    if error is not None:
        body["error"] = error
    return body
