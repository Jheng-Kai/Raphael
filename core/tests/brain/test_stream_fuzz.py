import json
import random

import httpx
import pytest

from raphael_core.brain import streams
from raphael_core.brain.meter import Usage
from raphael_core.brain.openrouter import OpenRouterClient, OpenRouterError
from raphael_core.brain.providers.clients import CompatibleProvider

from .wire_kit import chunk, event_stream, plan_provider

PIECES = ["Hello", " wor", "ld", " é", " 漢字", " 😀", " ", "\x85", "  x", "\\", '"', "\n", "\t", "👩‍💻", "ß", ","]
LINE_ENDS = ["\n", "\r\n", "\r"]
NOISE = [": keep-alive", ":", ": OPENROUTER PROCESSING", "event: ping", "event: x-unknown", "id: 41", "retry: 3000", "x-field: 1"]
MESSAGES = [{"role": "system", "content": "Work."}, {"role": "user", "content": "tea?"}]
TOOLS = [{"type": "function", "function": {"name": "Notes__look", "description": "d", "parameters": {"type": "object"}}}]
BAD_CHOICES = [
    {"choices": 5},
    {"choices": True},
    {"choices": 1.5},
    {"choices": "text"},
    {"choices": {"delta": {"content": "lost"}}},
    {"choices": [None, 3, "s", [], {"delta": "x"}, {"delta": {"content": 5, "tool_calls": 7}}]},
    {"choices": [{"delta": {"tool_calls": 7}}]},
    {"choices": [{"delta": {"tool_calls": {"a": 1}}}]},
    {"choices": [{"delta": {"tool_calls": [None, "x", 3, {"index": "z"}, {"function": 4}, {"id": 5}]}}]},
    {"choices": [{}]},
    {"choices": []},
    {"choices": None},
    {"model": 7, "usage": 5},
]
BAD_EVENTS = [{"type": 5}, {"type": None}, {}, {"type": "response.output_text.delta"}, {"type": "response.unknown", "response": "x"},
              {"type": "response.output_item.added", "item": 5}, {"type": "response.future.delta", "delta": 5}]



def frame(rng, packet, ensure_ascii):
    text = json.dumps(packet, ensure_ascii=ensure_ascii, separators=(",\n", ": ") if rng.random() < 0.3 else (", ", ": "))
    lines = ["data: " + line for line in text.split("\n")]
    if rng.random() < 0.3:
        lines.insert(0, rng.choice(["event: message", "event: x-future"]))
    if rng.random() < 0.2:
        lines.insert(len(lines) // 2 + 1, rng.choice(NOISE[:3]))
    return lines


def wire_of(rng, packets, *, bad, done, filler):
    ensure_ascii = rng.random() < 0.4
    ending = rng.choice(LINE_ENDS)
    events = []
    for packet in packets:
        for _ in range(rng.randint(0, filler)):
            events.append([rng.choice(NOISE)])
        if bad and rng.random() < 0.15 * filler:
            events.append(frame(rng, rng.choice(bad), ensure_ascii))
        events.append(frame(rng, packet, ensure_ascii))
    for _ in range(filler):
        events.insert(rng.randrange(len(events) + 1), frame(rng, rng.choice(bad), ensure_ascii) if bad else [": late"])
    if done:
        events.append(["data: [DONE]"])
    wire = "".join(ending.join(lines) + ending + ending for lines in events)
    if not done and rng.random() < 0.5:
        wire = wire[:-len(ending)]
    return wire.encode("utf-8")


def script(rng, size):
    texts = ["Hello", "é漢😀 ", *(rng.choice(PIECES) for _ in range(size))]
    arguments = {"topic": "".join(rng.choice(PIECES) for _ in range(3)), "n": rng.randint(0, 9)}
    raw = json.dumps(arguments, ensure_ascii=rng.random() < 0.5)
    first, second = sorted(rng.sample(range(1, len(raw)), 2))
    return texts, arguments, [raw[:first], raw[first:second], raw[second:]], raw


def chat_packets(texts, pieces):
    return [
        chunk({"role": "assistant", "content": ""}),
        chunk({"reasoning": "never published"}),
        *(chunk({"content": text}) for text in texts),
        chunk({"tool_calls": [{"index": 0, "id": "call_1", "type": "function", "function": {"name": "Notes__look", "arguments": ""}}]}),
        *(chunk({"tool_calls": [{"index": 0, "function": {"arguments": piece}}]}) for piece in pieces),
        chunk({}, "tool_calls"),
        chunk(usage={"prompt_tokens": 120, "completion_tokens": 30, "cost": 0.0004,
                     "prompt_tokens_details": {"cached_tokens": 40, "cache_write_tokens": 10}}) | {"choices": []},
    ]


def plan_packets(texts, raw):
    message = {"type": "message", "id": "msg", "role": "assistant", "status": "completed",
               "content": [{"type": "output_text", "text": "".join(texts)}]}
    call = {"type": "function_call", "call_id": "call_1", "name": "Notes__look", "namespace": "raphael", "arguments": raw}
    usage = {"input_tokens": 120, "output_tokens": 30, "input_tokens_details": {"cached_tokens": 40, "cache_write_tokens": 10}}
    return [
        {"type": "response.created", "response": {"status": "in_progress"}},
        {"type": "response.reasoning_summary_text.delta", "delta": "never published"},
        *({"type": "response.output_text.delta", "delta": text} for text in texts),
        {"type": "response.output_item.done", "item": message},
        {"type": "response.output_item.done", "item": call},
        {"type": "response.completed", "response": {"status": "completed", "model": "plan-model", "output": [], "usage": usage}},
    ]


def splits(rng, wire, exhaustive):
    yield "whole", [wire]
    if exhaustive:
        for index in range(1, len(wire)):
            yield f"cut at byte {index}", [wire[:index], wire[index:]]
    yield "one byte at a time", [wire[i:i + 1] for i in range(len(wire))]
    for attempt in range(12):
        cuts = sorted(rng.sample(range(1, len(wire)), rng.randint(2, 9)))
        yield f"random cuts {attempt}", [wire[a:b] for a, b in zip([0, *cuts], [*cuts, len(wire)])]


def seen(turn):
    return (turn.content, [(call.id, call.name, call.arguments) for call in turn.calls],
            turn.prompt_tokens, turn.completion_tokens, turn.usage)


async def chat_turn(http, kind):
    if kind == "openrouter":
        client = OpenRouterClient(lambda: "sk-or-v1-test", http=http)
    else:
        client = CompatibleProvider("openai", "https://api.openai.com/v1", lambda: "sk-test", http=http)
    return await client.chat_tools(model="gpt-4.1", fallbacks=[], messages=MESSAGES, tools=TOOLS, timeout_s=5, max_tokens=100)


async def plan_turn(http):
    return await plan_provider(http).chat_tools(model="plan-model", messages=[{"role": "user", "content": "tea?"}],
                                                tools=[], timeout_s=5, max_tokens=50)


async def every_split(rng, wire, turn, expected, exhaustive):
    current = []

    def handler(request):
        return event_stream(current[0])

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        for label, parts in splits(rng, wire, exhaustive):
            current[:] = [parts]
            try:
                got = seen(await turn(http))
            except Exception as error:
                pytest.fail(f"{label}: {type(error).__name__}: {error}")
            assert got == expected, label


@pytest.mark.parametrize("kind,seed,exhaustive", [("openrouter", 11, True), ("openrouter", 23, False), ("openrouter", 47, False),
                                                  ("compatible", 23, False)])
async def test_a_chat_stream_reads_the_same_wherever_the_network_cuts_it(kind, seed, exhaustive):
    rng = random.Random(seed)
    texts, arguments, pieces, raw = script(rng, 0 if exhaustive else 3)
    expected = ("".join(texts), [("call_1", "Notes__look", arguments)], 120, 30,
                Usage(input=70, cache_read=40, cache_write=10, output=30, reported_cost=0.0004))
    wire = wire_of(rng, chat_packets(texts, pieces), bad=BAD_CHOICES, done=seed % 2 == 1, filler=1 if exhaustive else 2)
    await every_split(rng, wire, lambda http: chat_turn(http, kind), expected, exhaustive)


@pytest.mark.parametrize("seed,exhaustive", [(11, True), (23, False)])
async def test_a_plan_stream_reads_the_same_wherever_the_network_cuts_it(seed, exhaustive):
    rng = random.Random(seed)
    texts, arguments, pieces, raw = script(rng, 0 if exhaustive else 3)
    expected = ("".join(texts), [("call_1", "Notes__look", arguments)], 120, 30,
                Usage(input=70, cache_read=40, cache_write=10, output=30))
    wire = wire_of(rng, plan_packets(texts, raw), bad=BAD_EVENTS, done=False, filler=1 if exhaustive else 2)
    await every_split(rng, wire, plan_turn, expected, exhaustive)


def chat_body(*events):
    return ("".join("data: " + json.dumps(event, ensure_ascii=False) + "\n\n" for event in events) + "data: [DONE]\n\n").encode()


async def answered(body, kind):
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda request: event_stream([body]))) as http:
        return await (plan_turn(http) if kind == "plan" else chat_turn(http, kind))


@pytest.mark.parametrize("kind", ["openrouter", "compatible", "plan"])
async def test_a_separator_that_is_not_a_line_end_stays_inside_its_packet(kind):
    text = "one two\x85three four"
    if kind == "plan":
        message = {"type": "message", "id": "m", "role": "assistant", "status": "completed",
                   "content": [{"type": "output_text", "text": text}]}
        body = chat_body({"type": "response.output_item.done", "item": message},
                         {"type": "response.completed", "response": {"status": "completed", "output": [], "usage": {}}})
    else:
        body = chat_body(chunk({"content": text}, "stop"))
    assert (await answered(body, kind)).content == text


async def test_a_very_long_line_is_scanned_for_its_end_once(monkeypatch):
    scanned = []
    real = streams._LINE_BREAK

    class Counting:
        def finditer(self, text):
            scanned.append(len(text))
            return real.finditer(text)

    monkeypatch.setattr(streams, "_LINE_BREAK", Counting())
    words = "x" * 1_000_000
    wire = chat_body(chunk({"content": words}, "stop"))
    pieces = [wire[i:i + 1000] for i in range(0, len(wire), 1000)]
    assert (await answered_in(pieces)).content == words
    assert sum(scanned) <= 2 * len(wire)


@pytest.mark.parametrize("event", [{"type": "response.output_item.done", "item": 5}, {"type": "response.output_item.done"}])
async def test_a_malformed_item_that_carries_the_final_message_still_fails_the_plan_reply(event):
    done = {"type": "response.completed", "response": {"status": "completed", "output": [], "usage": {}}}
    with pytest.raises(OpenRouterError) as error:
        await answered(chat_body(event, done), "plan")
    assert error.value.kind == "invalid_request"


async def answered_in(pieces):
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda request: event_stream(pieces))) as http:
        return await chat_turn(http, "openrouter")


@pytest.mark.parametrize("bad", BAD_CHOICES, ids=lambda bad: json.dumps(bad)[:40])
async def test_a_packet_with_choices_in_a_shape_nobody_sends_is_skipped(bad):
    body = chat_body(bad, chunk({"content": "Hi."}), bad, chunk({}, "stop"))
    assert (await answered(body, "openrouter")).content == "Hi."

