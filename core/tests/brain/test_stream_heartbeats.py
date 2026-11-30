import httpx
import pytest

from raphael_core.brain import streams
from raphael_core.brain.openrouter import OpenRouterClient, OpenRouterError
from raphael_core.brain.providers.clients import CompatibleProvider
from raphael_core.failures import classify

from .wire_kit import chunk, data_line, plan_provider

MESSAGES = [{"role": "system", "content": "Work."}, {"role": "user", "content": "tea?"}]
COMMENT = b": keep-alive\n\n"
SILENCE_S = 1800


class Clock:
    def __init__(self):
        self.now = 0.0

    def __call__(self):
        return self.now


@pytest.fixture
def clock(monkeypatch):
    fake = Clock()
    monkeypatch.setattr(streams, "monotonic", fake, raising=False)
    return fake


def timed(clock, steps, *, then=()):
    async def body():
        for passed, part in steps:
            clock.now += passed
            yield part
        for part in then:
            yield part

    return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=body())


def beats(every, count, part=COMMENT):
    return [(every, part)] * count


def reasoning(kind):
    if kind == "plan":
        return data_line({"type": "response.reasoning_summary_text.delta", "delta": "hm"})
    return data_line(chunk({"reasoning": "hm"}))


def answer(kind):
    if kind == "plan":
        return data_line({"type": "response.output_text.delta", "delta": "The answer"})
    return data_line(chunk({"content": "The answer"}))


def finish(kind):
    if kind == "plan":
        done = {"type": "response.completed", "response": {"status": "completed", "model": "m", "output": [
            {"type": "message", "id": "m", "role": "assistant", "status": "completed",
             "content": [{"type": "output_text", "text": "Done."}]}], "usage": {"input_tokens": 1, "output_tokens": 1}}}
        return data_line(done)
    return data_line(chunk({"content": " is here."}, "stop")) + b"data: [DONE]\n\n"


async def ask(kind, response):
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda request: response)) as http:
        if kind == "plan":
            return await plan_provider(http).chat_tools(model="plan-model", messages=[{"role": "user", "content": "tea?"}],
                                                        tools=[], timeout_s=SILENCE_S, max_tokens=50)
        if kind == "compatible":
            client = CompatibleProvider("openai", "https://api.openai.com/v1", lambda: "sk-test", http=http)
        else:
            client = OpenRouterClient(lambda: "sk-or-v1-test", http=http)
        return await client.chat_tools(model="gpt-4.1", fallbacks=[], messages=MESSAGES, tools=[], timeout_s=SILENCE_S, max_tokens=100)


KINDS = ["openrouter", "compatible", "plan"]
WORDS = {"openrouter": "The stream went quiet", "compatible": "Provider request timed out", "plan": "ChatGPT response timed out"}


async def assert_timeout(kind, response):
    with pytest.raises(OpenRouterError) as error:
        await ask(kind, response)
    assert (error.value.kind, str(error.value)) == ("timeout", WORDS[kind]), "ended as " + error.value.kind
    assert classify(error.value).transient


@pytest.mark.parametrize("kind", KINDS)
async def test_a_stream_of_nothing_but_keep_alives_runs_into_the_silence_limit(kind, clock):
    await assert_timeout(kind, timed(clock, beats(100, 60), then=[finish(kind)]))


@pytest.mark.parametrize("kind", KINDS)
async def test_keep_alives_after_the_last_packet_do_not_restart_the_wait(kind, clock):
    await assert_timeout(kind, timed(clock, [(10, reasoning(kind)), *beats(100, 60)], then=[finish(kind)]))


@pytest.mark.parametrize("kind", KINDS)
async def test_once_the_answer_flows_keep_alives_do_not_hold_off_the_stall_limit(kind, clock):
    await assert_timeout(kind, timed(clock, [(10, answer(kind)), *beats(100, 30)], then=[finish(kind)]))


@pytest.mark.parametrize("kind", ["openrouter", "plan"])
async def test_heartbeat_packets_are_not_traffic_either(kind, clock):
    ping = data_line({"type": "ping"})
    await assert_timeout(kind, timed(clock, beats(100, 60, ping), then=[finish(kind)]))


def argument(kind):
    if kind == "plan":
        return data_line({"type": "response.function_call_arguments.delta", "delta": "{"})
    return data_line(chunk({"tool_calls": [{"index": 0, "function": {"arguments": "{"}}]}))


@pytest.mark.parametrize(("kind", "packet"), [
    ("openrouter", chunk({})), ("openrouter", {}), ("compatible", chunk({})), ("compatible", {}),
    ("plan", {}), ("plan", {"type": "response.in_progress"}), ("plan", {"type": "response.output_text.annotation.added"})],
    ids=["openrouter-empty-delta", "openrouter-empty", "compatible-empty-delta", "compatible-empty", "plan-empty",
         "plan-progress", "plan-annotation"])
async def test_a_packet_that_carries_nothing_is_not_traffic(kind, packet, clock):
    await assert_timeout(kind, timed(clock, beats(100, 60, data_line(packet)), then=[finish(kind)]))


@pytest.mark.parametrize("kind", KINDS)
@pytest.mark.parametrize("carrying", [reasoning, argument], ids=["reasoning", "arguments"])
async def test_reasoning_and_tool_arguments_alone_keep_a_stream_open(kind, carrying, clock):
    turn = await ask(kind, timed(clock, [(100, carrying(kind))] * 30, then=[finish(kind)]))
    assert turn.content.endswith(("Done.", " is here."))
    assert clock.now == 3000


@pytest.mark.parametrize("kind", KINDS)
async def test_a_model_that_thinks_in_packets_is_waited_for_whatever_beside_them(kind, clock):
    steps = [*beats(100, 9), (100, reasoning(kind))] * 4
    turn = await ask(kind, timed(clock, steps, then=[answer(kind), finish(kind)]))
    assert turn.content.endswith(("Done.", " is here."))
    assert clock.now == 4000


@pytest.mark.parametrize("kind", KINDS)
async def test_a_stream_that_answers_and_keeps_its_pace_is_never_cut(kind, clock):
    steps = [(10, answer(kind)), *[(500, COMMENT), (50, answer(kind))] * 3]
    turn = await ask(kind, timed(clock, steps, then=[finish(kind)]))
    assert turn.content.endswith(("Done.", " is here."))
