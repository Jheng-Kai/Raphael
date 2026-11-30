import asyncio
import json

import pytest

from raphael_core.brain.meter import Usage
from raphael_core.brain.openrouter import ChatToolCall, Completion, OpenRouterError, TextCompletion


async def test_model_scripts_results_and_snapshots_the_request():
    from harness_kit import ScriptedModel, reply

    usage = Usage(input=5, cache_read=7, cache_write=11, cache_write_long=13, output=19)
    call = ChatToolCall("call-1", "look", {"name": "book"}, '{"name":"book"}')
    answer = reply("Found it", calls=[call], reasoning="Check the result", usage=usage)
    text = TextCompletion("Summary", "test/model", 0.0, 5, 2, 0, [], usage=usage)
    structured = Completion({"ok": True}, "test/model", 0.0, 5, 2, 0, usage=usage)
    model = ScriptedModel(answer, text=[text], json_replies=[structured])
    messages = [{"role": "system", "content": [{"type": "text", "text": "Rules",
                 "cache_control": {"type": "ephemeral"}}]}]
    tools = [{"function": {"name": "look"}}]
    request = dict(messages=messages, tools=tools, model="test/model",
                   reasoning_effort="low", max_tokens=100)
    original = json.dumps(request).encode()

    result = await model.chat_tools(**request)
    messages[0]["content"][0]["text"] = "Changed"
    tools[0]["function"]["name"] = "Changed"
    assert json.dumps(model.chat_calls[0]).encode() == original
    assert (result.content, result.reasoning, result.calls, result.usage) == (
        "Found it", "Check the result", [call], usage,
    )
    assert (result.prompt_tokens, result.completion_tokens) == (36, 19)
    assert await model.chat_text(model="test/model", user="Summarize") == text
    assert await model.complete_json(model="test/model", user="Check") == structured
    with pytest.raises(AssertionError, match="unexpected chat_tools"):
        await model.chat_tools(**request)


async def test_model_raises_provider_errors_and_can_wait_before_cut_output():
    from harness_kit import ScriptedModel, Wait, provider_error, reply

    errors = [
        provider_error(429, "rate_limit", "Slow down", retry_after=2),
        provider_error(0, "timeout", "Timed out"),
        provider_error(400, "content_policy", "Refused"),
        provider_error(400, "context_overflow", "Too long"),
    ]
    wait = Wait(reply("Cut", finish_reason="length"))
    model = ScriptedModel(*errors, wait)
    for error in errors:
        with pytest.raises(OpenRouterError) as failed:
            await model.chat_tools()
        assert failed.value is error
    assert errors[0].retry_after == 2

    pending = asyncio.create_task(model.chat_tools())
    await asyncio.wait_for(wait.entered.wait(), timeout=1)
    assert not pending.done()
    wait.release()
    assert (await pending).finish_reason == "length"


def test_manual_clock_and_named_one_shot_crash():
    from harness_kit import Clock, CrashPoint, InjectedCrash

    clock = Clock(2.5)
    assert clock() == 2.5
    clock.advance(0.25)
    assert clock() == 2.75
    crash = CrashPoint("saved")
    crash("received")
    with pytest.raises(InjectedCrash, match="saved"):
        crash("saved")
    crash("saved")


async def test_http_recorder_keeps_raw_payload_and_serves_stream_packets():
    import httpx

    from harness_kit import HttpRecorder, sse

    recorder = HttpRecorder(sse({"type": "response.output_text.delta", "delta": "Hello"}, "[DONE]"))
    payload = b'{"input":[{"role":"user","content":"hello"}]}'
    async with httpx.AsyncClient(transport=recorder.transport) as client:
        response = await client.post("https://example.com/responses", content=payload)
    assert recorder.requests[0].content == payload
    assert response.headers["content-type"] == "text/event-stream"
    assert response.text.splitlines() == [
        'data: {"type":"response.output_text.delta","delta":"Hello"}', "", "data: [DONE]", "",
    ]
