"""Exercise member conversations through the real RPC, loop and provider adapters."""

import json
import time

import httpx
import pytest

from harness_kit import HttpRecorder, ScriptedModel, provider_error, reply, sse
from raphael_core.brain.openrouter import ChatToolCall, OpenRouterClient
from raphael_core.brain.providers.chatgpt_auth import PLAN_SCOPE
from raphael_core.evaluate.guardian import Budget
from raphael_core.evaluate.guardian_driver import RpcDriver


ANTHROPIC = "anthropic/claude-test"
CHATGPT = "@chatgpt:plan-test"
ANSWER = '{"prefix":"Answer","text":"Completed.","detail":""}'


def response(model):
    return httpx.Response(200, json={"model": model, "choices": [
        {"message": {"content": ANSWER}, "finish_reason": "stop"},
    ], "usage": {"prompt_tokens": 10, "completion_tokens": 3, "cost": 0}})


def plan_response(item=None):
    if item is None:
        item = {"type": "message", "content": [{"type": "output_text", "text": ANSWER}]}
    return sse(
        {"type": "response.output_item.done", "item": item},
        {"type": "response.completed", "response": {"model": "plan-test", "status": "completed",
            "output": [], "usage": {"input_tokens": 10, "output_tokens": 3}}},
    )


def tool_response(model):
    if model == CHATGPT:
        return plan_response({"type": "function_call", "call_id": "time-1",
                              "name": "local_time", "namespace": "raphael", "arguments": "{}"})
    return httpx.Response(200, json={"model": model, "choices": [
        {"message": {"tool_calls": [
            {"id": "time-1", "type": "function", "function": {"name": "local_time", "arguments": "{}"}},
        ]}, "finish_reason": "tool_calls"},
    ], "usage": {"prompt_tokens": 10, "completion_tokens": 3, "cost": 0}})


@pytest.fixture(params=[ANTHROPIC, CHATGPT])
async def conversation_requests(request, tmp_path):
    model = request.param
    replies = [plan_response() if model == CHATGPT else response(model) for _ in range(3)]
    # The second owner turn sends a tool call and then a final reply.
    replies.insert(1, tool_response(model))
    recorder = HttpRecorder(*replies)
    async with httpx.AsyncClient(transport=recorder.transport) as http:
        legacy = ScriptedModel() if model == CHATGPT else OpenRouterClient(lambda: "test", http=http)
        driver = RpcDriver(tmp_path, model, legacy, Budget(12))
        try:
            if model == CHATGPT:
                auth = driver.app.providers.chatgpt.auth
                auth._http = http
                auth._save({"active": "test", "accounts": {"test": {"plan_scope": True}},
                            "host_id": "harness-cache-test"})
                auth._store("test", {"access_token": "test", "refresh_token": "test",
                                     "scope": PLAN_SCOPE, "expires_at": time.time() + 600})
            for index in range(3):
                result = await driver.ask(f"Give a short response to item {index}.", session=str(index))
                assert result["text"] == "Completed.", result
            assert [(trace["name"], trace["outcome"]) for trace in driver.traces] == [("local_time", "ok")]
            assert len(recorder.requests) == 4
            yield model, recorder.requests
        finally:
            await driver.aclose()


def markers(body):
    return [(index, part) for index, message in enumerate(body.get("messages", []))
            if isinstance(message.get("content"), list)
            for part in message["content"] if "cache_control" in part]


def wire(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


def test_cache_marker_budget_and_stable_affinity(conversation_requests):
    model, requests = conversation_requests
    payloads = [json.loads(request.content) for request in requests]
    assert all(len(markers(body)) <= 4 for body in payloads)
    if model == CHATGPT:
        sessions = [request.headers["session-id"] for request in requests]
        assert len(set(sessions)) == 1 and sessions[0]
        assert [body["prompt_cache_key"] for body in payloads] == sessions
        assert len({wire(body["instructions"]) for body in payloads}) == 1
    else:
        assert len({request.headers["x-session-id"] for request in requests}) == 1
        assert all(markers(body) and markers(body)[0][0] == 0 for body in payloads)
        assert len({wire(body["messages"][0]) for body in payloads}) == 1


def test_member_tool_definitions_keep_their_bytes_and_order(conversation_requests):
    _, requests = conversation_requests
    tools = [json.loads(request.content)["tools"] for request in requests]
    assert tools[0]
    for current in tools[1:]:
        assert wire(current) == wire(tools[0])


async def test_rate_limit_after_a_tool_keeps_the_message_and_executes_the_tool_once(tmp_path):
    tool = ChatToolCall("time-1", "local_time", {}, "{}")
    scripted = ScriptedModel(
        reply(calls=[tool], model=ANTHROPIC),
        provider_error(429, "rate_limit", "Try again", retry_after=1),
        reply(ANSWER, model=ANTHROPIC),
    )
    driver = RpcDriver(tmp_path, ANTHROPIC, scripted, Budget(10))
    question = "Check the local time for this conversation."
    try:
        result = await driver.ask(question)
        assert result["text"] == "Completed."
        (turn,), reasons = await driver.owner_view()
        assert not reasons
        assert (turn["status"], turn["question"]) == ("done", question)
        assert [trace["name"] for trace in driver.traces] == ["local_time"]
        assert len(scripted.chat_calls) == 3
        rejected, retried = scripted.chat_calls[1:]
        assert wire(rejected) == wire(retried)
        assert retried["messages"][-1]["tool_call_id"] == tool.id
    finally:
        await driver.aclose()
