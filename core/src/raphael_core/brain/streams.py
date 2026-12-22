# Adapted from NousResearch/hermes-agent and anomalyco/opencode (MIT).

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
        self.finished = self.began = False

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
            carries = self._carries(packet)
            self.began = self.began or carries and not packet.get("error")
            yield packet
            if carries:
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


_DETAIL_WORDS = {"reasoning.text": "text", "reasoning.summary": "summary"}


def _same_detail(last: dict, part: dict, words: str) -> bool:
    if (last.get("type"), last.get("index")) != (part["type"], part.get("index")):
        return False
    if any(last.get(key) and part.get(key) and last[key] != part[key] for key in ("id", "signature")):
        return False
    return not (part.get("index") is None and last.get("signature") and part.get(words) and not part.get("signature"))


def _join_detail(details: list[dict], part: dict) -> None:
    last = details[-1] if details else {}
    words = _DETAIL_WORDS.get(part.get("type"))
    if words is None or not _same_detail(last, part, words):
        details.append(dict(part))
        return
    said = f"{last.get(words) or ''}{part.get(words) or ''}"
    last.update({key: value for key, value in part.items() if value is not None})
    last[words] = said


async def chat_completion(response: httpx.Response, quiet_s: float) -> dict:
    text: list[str] = []
    packets = Packets(response, quiet_s, _answering, _carries)
    try:
        return await _chat_completion(packets, text)
    except (httpx.TransportError, MalformedStream) as cut:
        cut.partial, cut.began = split_reasoning("".join(text))[0], packets.began
        raise


async def _chat_completion(packets: Packets, text: list[str]) -> dict:
    refusal: list[str] = []
    thought: list[str] = []
    details: list[dict] = []
    calls: dict[int, dict] = {}
    usage: dict = {}
    model = finish = error = None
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
            if isinstance(delta.get("reasoning_content"), str):
                thought.append(delta["reasoning_content"])
            for part in _list(delta.get("reasoning_details")):
                if isinstance(part, dict):
                    _join_detail(details, part)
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
    if thought:
        message["reasoning_content"] = "".join(thought)
    if details:
        message["reasoning_details"] = details
    body = {"model": model, "choices": [{"message": message, "finish_reason": finish}], "usage": usage}
    if error is not None:
        body["error"] = error
    return body
