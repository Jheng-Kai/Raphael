from contextlib import asynccontextmanager
from datetime import datetime, timezone
import json
import time

import httpx
import pytest

from harness_kit import Clock, HttpRecorder, ScriptedModel, provider_error, reply, sse
from raphael_core.brain.openrouter import ChatToolCall, OpenRouterClient
from raphael_core.brain.providers.chatgpt_auth import PLAN_SCOPE
from raphael_core.brain.settings import SettingsStore
from raphael_core.evaluate.guardian import Budget
from raphael_core.evaluate.guardian_driver import RpcDriver


ANTHROPIC = "anthropic/claude-test"
DIRECT = "claude-test"
CHATGPT = "@chatgpt:plan-test"
COMPATIBLE = "gpt-test"
ADDED = {DIRECT: ("anthropic", "Claude Test"), COMPATIBLE: ("openai", "GPT Test")}
ANSWER = '{"prefix":"Answer","text":"Completed.","detail":""}'


def response(model):
    if model == DIRECT:
        return httpx.Response(200, json={"model": DIRECT, "content": [{"type": "text", "text": ANSWER}],
                                         "stop_reason": "end_turn", "usage": {"input_tokens": 10, "output_tokens": 3}})
    if model == CHATGPT:
        return plan_response()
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


@asynccontextmanager
async def recorded_conversation(directory, model, clock, *replies):
    if model in ADDED:
        replies = (httpx.Response(200, json={"data": [{"id": model, "display_name": ADDED[model][1]}]}), *replies)
    recorder = HttpRecorder(*replies, reminder=lambda: response(model))
    async with httpx.AsyncClient(transport=recorder.transport) as http:
        legacy = OpenRouterClient(lambda: "test", http=http) if model == ANTHROPIC else ScriptedModel()
        driver = RpcDriver(directory, model if model not in ADDED else ANTHROPIC, legacy, Budget(12))
        try:
            driver.app.agent._tools._now = lambda: datetime.fromtimestamp(clock(), timezone.utc)
            if model == CHATGPT:
                auth = driver.app.providers.chatgpt.auth
                auth._http = http
                auth._save({"active": "test", "accounts": {"test": {"plan_scope": True}},
                            "host_id": "harness-cache-test"})
                auth._store("test", {"access_token": "test", "refresh_token": "test",
                                     "scope": PLAN_SCOPE, "expires_at": time.time() + 600})
            elif model in ADDED:
                driver.app.providers._http = http
                result = await driver.app.call("providers.add", {"kind": ADDED[model][0], "key": "test"})
                driver.model = f"@{result['provider']['id']}:{model}"
                SettingsStore(driver.app._conn).set("agent_model", driver.model)
                assert [request.url.path for request in recorder.requests] == ["/v1/models"]
                recorder.requests.clear()
            yield driver, recorder.requests
            assert len(recorder.reminders) == len(recorder.requests) - len(driver.traces)
            for request in recorder.reminders:
                body = json.loads(request.content)
                assert len(markers(body)) <= 4
                assert wire(body["tools"]) == wire(json.loads(recorder.requests[0].content)["tools"])
        finally:
            await driver.aclose()


@pytest.fixture(params=[ANTHROPIC, CHATGPT])
async def conversation_requests(request, tmp_path):
    model = request.param
    replies = [response(model) for _ in range(3)]
    replies.insert(1, tool_response(model))
    clock = Clock(1_800_000_000)
    async with recorded_conversation(tmp_path, model, clock, *replies) as (driver, requests):
        for index in range(3):
            result = await driver.ask(f"Give a short response to item {index}.", session=str(index))
            assert result["text"] == "Completed.", result
            clock.advance(60)
        assert [(trace["name"], trace["outcome"]) for trace in driver.traces] == [("local_time", "ok")]
        assert len(requests) == 4
        yield model, requests


def markers(body):
    return [(index, part) for index, message in enumerate(body.get("messages", []))
            if isinstance(message.get("content"), list)
            for part in message["content"] if "cache_control" in part]


def wire(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


def anthropic_blocks(request):
    body = json.loads(request.content)
    blocks = [("tool", tool) for tool in body["tools"]]
    if "system" in body:
        blocks.extend(("system", part) for part in body["system"])
    for message in body["messages"]:
        content = message.get("content")
        if isinstance(content, str):
            content = [{"type": "text", "text": content}]
        blocks.extend((message["role"], part) for part in content or [])
    return blocks


def through_marker(request):
    blocks = anthropic_blocks(request)
    return max(index + 1 for index, (_, part) in enumerate(blocks) if "cache_control" in part)


def without_markers(blocks):
    return [(role, {key: value for key, value in part.items() if key != "cache_control"})
            for role, part in blocks]


def assert_marked_prefix(previous, current):
    end = through_marker(previous)
    old = wire(without_markers(anthropic_blocks(previous)[:end]))
    new = wire(without_markers(anthropic_blocks(current)[:end]))
    assert old == new, f"Cached prefix differs at byte {next((i for i, (a, b) in enumerate(zip(old, new)) if a != b), min(len(old), len(new)))}"


async def owner_requests(directory, model):
    clock = Clock(1_800_000_000)
    async with recorded_conversation(directory, model, clock, *(response(model) for _ in range(3))) as (driver, requests):
        for index in range(3):
            assert (await driver.ask(f"Check item {index}.", session=str(index)))["text"] == "Completed."
            clock.advance(60)
    return requests


async def test_openrouter_preserves_prefix_through_previous_cache_marker(tmp_path):
    first, second, third = await owner_requests(tmp_path, ANTHROPIC)
    assert_marked_prefix(first, second)
    assert_marked_prefix(second, third)
    role, part = anthropic_blocks(second)[through_marker(second) - 1]
    assert role == "user" and "Check item 0." in part["text"]


async def test_direct_anthropic_preserves_prefix_through_previous_cache_marker(tmp_path):
    first, second, third = await owner_requests(tmp_path, DIRECT)
    assert_marked_prefix(first, second)
    assert_marked_prefix(second, third)
    role, part = anthropic_blocks(second)[through_marker(second) - 1]
    assert role == "user" and "Check item 0." in part["text"]
    assert all(request.url.path == "/v1/messages" for request in (first, second, third))


async def test_compatible_provider_preserves_prefix_through_previous_history(tmp_path):
    requests = await owner_requests(tmp_path, COMPATIBLE)
    assert [request.url.path for request in requests] == ["/v1/chat/completions"] * 3
    bodies = [json.loads(request.content) for request in requests]
    assert not any(markers(body) for body in bodies)
    users = [body["messages"][1]["content"] for body in bodies]
    histories = [user[:user.index("\n\nCurrent date and time:")] if "\n\nCurrent date and time:" in user else "" for user in users]
    assert histories[0] == "" and "Check item 0." in histories[1] and "Check item 1." in histories[2]
    for previous, current, history, user in zip(bodies, bodies[1:], histories, users[1:]):
        assert wire(previous["tools"]) == wire(current["tools"])
        assert wire(previous["messages"][0]) == wire(current["messages"][0])
        assert user.encode().startswith(history.encode())


def assert_plan_prefix(previous, current):
    old, new = json.loads(previous.content), json.loads(current.content)
    assert wire(old["instructions"]) == wire(new["instructions"])
    assert wire(old["tools"]) == wire(new["tools"])
    assert wire(old["input"]) == wire(new["input"][:len(old["input"])])
    assert len(new["input"]) > len(old["input"])


async def test_chatgpt_plan_preserves_prefix_and_appends_input(tmp_path):
    first, second, third = await owner_requests(tmp_path, CHATGPT)
    assert_plan_prefix(first, second)
    assert_plan_prefix(second, third)
    assert b"Completed." in third.content and b"Check item 2." in third.content


async def test_history_and_clock_have_separate_cache_blocks(tmp_path):
    clock = Clock(1_800_000_000)
    async with recorded_conversation(tmp_path, ANTHROPIC, clock, response(ANTHROPIC), response(ANTHROPIC)) as (driver, requests):
        assert (await driver.ask("First owner question.", session="first"))["text"] == "Completed."
        result = await driver.app.call("agent.ask", {
            "source": "app", "session_id": "attachment", "text": "Read this note.",
            "ui_language": "en",
            "attachments": [{"name": "sample.txt", "mime": "text/plain", "data": "U2FtcGxlLg=="}],
        })
        assert result["text"] == "Completed."
    blocks = anthropic_blocks(requests[1])
    end = through_marker(requests[1])
    role, part = blocks[end - 1]
    assert role == "user" and "First owner question." in part["text"]
    assert "Current date and time:" not in part["text"]
    assert "sample.txt" not in part["text"]
    tail = wire(blocks[end:])
    assert b"Current date and time:" in tail and b"sample.txt" in tail


async def repeat_turn(directory, model, clock, *, restart):
    async with recorded_conversation(directory, model, clock, *(response(model) for _ in range(3))) as (driver, requests):
        assert (await driver.ask("Keep this earlier question.", session="first"))["text"] == "Completed."
        same = "Answer this second question."
        result = await driver.ask(same, session="second")
        assert result["text"] == "Completed."
        assert await driver.app.call("agent.history.delete", {"turn_id": result["turn_id"]}) == {"deleted": 1}
        first, before = requests
        if not restart:
            clock.advance(60)
            assert (await driver.ask(same, session="repeat"))["text"] == "Completed."
            return first, before, requests[-1]
    async with recorded_conversation(directory, model, clock, response(model)) as (driver, requests):
        assert (await driver.ask(same, session="restart"))["text"] == "Completed."
        return first, before, requests[0]


async def test_clock_change_leaves_marked_prefix_bytes_identical(tmp_path):
    _, before, after = await repeat_turn(tmp_path, ANTHROPIC, Clock(1_800_000_000), restart=False)
    assert_marked_prefix(before, after)
    assert before.content != after.content


async def test_permission_mode_flip_keeps_cached_prefix(tmp_path):
    clock = Clock(1_800_000_000)
    async with recorded_conversation(tmp_path, ANTHROPIC, clock, *(response(ANTHROPIC) for _ in range(3))) as (driver, requests):
        settings = SettingsStore(driver.app._conn)
        settings.set("action_mode", "bypass")
        assert (await driver.ask("First permission question.", session="first"))["text"] == "Completed."
        assert (await driver.ask("Second permission question.", session="second"))["text"] == "Completed."
        settings.set("action_mode", "plan")
        assert (await driver.ask("Third permission question.", session="third"))["text"] == "Completed."
    _, previous, current = requests
    assert_marked_prefix(previous, current)
    blocks = anthropic_blocks(current)
    assert b"<plan_mode>" in wire(blocks[through_marker(current):])
    assert b"<full_permission>" not in current.content


async def test_restart_rebuilds_the_same_request(tmp_path):
    first, before, after = await repeat_turn(tmp_path, CHATGPT, Clock(1_800_000_000), restart=True)
    assert before.content == after.content
    assert_plan_prefix(first, after)


async def test_restart_rebuilds_the_same_request_for_anthropic(tmp_path):
    first, before, after = await repeat_turn(tmp_path, ANTHROPIC, Clock(1_800_000_000), restart=True)
    assert before.content == after.content
    assert_marked_prefix(first, after)


async def test_deleting_a_turn_drops_later_plan_inputs_that_reference_it(tmp_path):
    clock = Clock(1_800_000_000)
    async with recorded_conversation(tmp_path, CHATGPT, clock, *(response(CHATGPT) for _ in range(3))) as (driver, requests):
        first = await driver.app.call("agent.ask", {
            "source": "app", "session_id": "attachment", "text": "Read this note.",
            "ui_language": "en",
            "attachments": [{"name": "sample.txt", "mime": "text/plain", "data": "U2FtcGxlLg=="}],
        })
        assert first["text"] == "Completed."
        assert (await driver.ask("Another question.", session="second"))["text"] == "Completed."
        assert b"Files attached earlier in this conversation" in requests[1].content
        assert await driver.app.call("agent.history.delete", {"turn_id": first["turn_id"]}) == {"deleted": 1}
        assert (await driver.ask("A third question.", session="third"))["text"] == "Completed."
    assert b"sample.txt" not in requests[2].content
    assert b"Another question." in requests[2].content


def test_cache_marker_budget_and_stable_affinity(conversation_requests):
    model, requests = conversation_requests
    payloads = [json.loads(request.content) for request in requests]
    assert all(len(markers(body)) <= 4 for body in payloads)
    if model == CHATGPT:
        sessions = [request.headers["session-id"] for request in requests]
        assert len(set(sessions)) == 1 and sessions[0]
        assert [body["prompt_cache_key"] for body in payloads] == sessions
        assert len({wire(body["instructions"]) for body in payloads}) == 1
        assert_plan_prefix(requests[1], requests[2])
    else:
        assert len({request.headers["x-session-id"] for request in requests}) == 1
        assert all(markers(body) and markers(body)[0][0] == 0 for body in payloads)
        assert len({wire(body["messages"][0]) for body in payloads}) == 1
        assert_marked_prefix(requests[1], requests[2])
        assert through_marker(requests[2]) > through_marker(requests[1])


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
