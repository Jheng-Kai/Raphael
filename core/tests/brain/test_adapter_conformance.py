import base64
import json
import sys

import httpx
import pytest

from raphael_core.agent.cli.drivers import Driver
from raphael_core.agent.ledger import Ledger
from raphael_core.agent.narration import NarratedLoop
from raphael_core.brain.meter import Usage
from raphael_core.brain.openrouter import OpenRouterClient
from raphael_core.brain.providers.bedrock import BedrockProvider
from raphael_core.brain.providers.clients import AnthropicProvider, CompatibleProvider
from raphael_core.brain.providers.vertex import VertexProvider
from raphael_core.brain.spend import SpendTracker
from raphael_core.worker.loop import ToolOutcome

from agent.test_cli_recovery import recovery_rig
from .test_providers_more import service_account
from .wire_kit import chunk, data_line, event_stream, plan_provider

SAID = "I will check the calendar."
ANSWER = "Dentist at ten."
RESULT = "Dentist at ten"
FINAL = json.dumps({"text": ANSWER, "detail": ""})
ARGUMENTS = {"day": "today"}
TOOLS = [{"type": "function", "function": {"name": "calendar_read", "description": "d", "parameters": {"type": "object"}}}]

STORY = [("said", SAID), ("call",), ("final", ANSWER)]
TOTAL = Usage(input=110, cache_read=150, cache_write=50, output=28)

API = ["openrouter", "compatible", "vertex", "anthropic", "bedrock", "plan"]
CLI = ["claude", "codex", "antigravity", "cursor", "copilot"]


def chat_round(number):
    if number == 1:
        events = [chunk({"content": SAID}),
                  chunk({"tool_calls": [{"index": 0, "id": "call_1", "type": "function",
                                         "function": {"name": "calendar_read", "arguments": ""}}]}),
                  chunk({"tool_calls": [{"index": 0, "function": {"arguments": json.dumps(ARGUMENTS)}}]}),
                  chunk({}, "tool_calls", usage={"prompt_tokens": 150, "completion_tokens": 20,
                                                 "prompt_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 50}})]
    else:
        events = [chunk({"content": FINAL}),
                  chunk({}, "stop", usage={"prompt_tokens": 160, "completion_tokens": 8,
                                           "prompt_tokens_details": {"cached_tokens": 150}})]
    return event_stream([data_line(event) for event in events] + [b"data: [DONE]\n\n"])


def whole_round(number):
    if number == 1:
        message = {"content": SAID, "tool_calls": [{"id": "call_1", "type": "function", "function": {
            "name": "calendar_read", "arguments": json.dumps(ARGUMENTS)}}]}
        usage = {"prompt_tokens": 150, "completion_tokens": 20, "prompt_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 50}}
        return httpx.Response(200, json={"choices": [{"finish_reason": "tool_calls", "message": message}], "usage": usage})
    usage = {"prompt_tokens": 160, "completion_tokens": 8, "prompt_tokens_details": {"cached_tokens": 150}}
    return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": FINAL}}], "usage": usage})


def plan_round(number):
    def message(text):
        return {"type": "message", "id": "m", "role": "assistant", "status": "completed",
                "content": [{"type": "output_text", "text": text}]}

    if number == 1:
        items = [message(SAID), {"type": "function_call", "call_id": "call_1", "name": "calendar_read",
                                 "namespace": "raphael", "arguments": json.dumps(ARGUMENTS)}]
        usage = {"input_tokens": 150, "output_tokens": 20, "input_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 50}}
    else:
        items = [message(FINAL)]
        usage = {"input_tokens": 160, "output_tokens": 8, "input_tokens_details": {"cached_tokens": 150}}
    done = {"type": "response.completed", "response": {"status": "completed", "model": "plan-model", "output": [], "usage": usage}}
    return event_stream([data_line({"type": "response.output_item.done", "item": item}) for item in items] + [data_line(done)])


def anthropic_round(number):
    if number == 1:
        return httpx.Response(200, json={"stop_reason": "tool_use", "content": [
            {"type": "text", "text": SAID},
            {"type": "tool_use", "id": "call_1", "name": "calendar_read", "input": ARGUMENTS}],
            "usage": {"input_tokens": 100, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 50, "output_tokens": 20}})
    return httpx.Response(200, json={"stop_reason": "end_turn", "content": [{"type": "text", "text": FINAL}],
                                     "usage": {"input_tokens": 10, "cache_read_input_tokens": 150, "output_tokens": 8}})


def bedrock_round(number):
    if number == 1:
        return httpx.Response(200, json={"stopReason": "tool_use", "output": {"message": {"role": "assistant", "content": [
            {"text": SAID}, {"toolUse": {"toolUseId": "call_1", "name": "calendar_read", "input": ARGUMENTS}}]}},
            "usage": {"inputTokens": 100, "outputTokens": 20, "cacheReadInputTokens": 0, "cacheWriteInputTokens": 50,
                      "totalTokens": 170}})
    return httpx.Response(200, json={"stopReason": "end_turn", "output": {"message": {"role": "assistant", "content": [{"text": FINAL}]}},
                                     "usage": {"inputTokens": 10, "outputTokens": 8, "cacheReadInputTokens": 150, "cacheWriteInputTokens": 0,
                                               "totalTokens": 168}})


WIRE = {"openrouter": chat_round, "compatible": chat_round, "vertex": whole_round,
        "anthropic": anthropic_round, "bedrock": bedrock_round, "plan": plan_round}


class Counting(Ledger):
    def __init__(self, *args):
        super().__init__(*args)
        self.used = []

    def add(self, **row):
        self.used.append(row.get("usage"))
        return super().add(**row)


class Told:
    def __init__(self, conn, kind):
        self.kind, self.sent, self.story, self.executed = kind, [], [], []
        self.http = httpx.AsyncClient(transport=httpx.MockTransport(self.answer))
        if kind == "plan":
            provider, model = plan_provider(self.http), "plan-model"
        elif kind == "compatible":
            provider, model = CompatibleProvider("openai", "https://api.openai.com/v1", lambda: "sk-test", http=self.http), "gpt-4.1"
        elif kind == "vertex":
            _, account = service_account()
            provider = VertexProvider("vertex", "https://us-central1-aiplatform.googleapis.com/v1/projects/test-project/locations/us-central1/endpoints/openapi",
                                      lambda: account, http=self.http, clock=lambda: 1000.0)
            model = "google/gemini-2.5-flash"
        elif kind == "anthropic":
            provider, model = AnthropicProvider("anthropic", "https://api.anthropic.com", lambda: "secret", http=self.http), "claude-test"
        elif kind == "bedrock":
            provider = BedrockProvider("bedrock", "https://bedrock-runtime.us-east-1.amazonaws.com",
                                       lambda: json.dumps({"key_id": "access", "secret": "secret"}), region="us-east-1", http=self.http)
            model = "anthropic.claude-test-v1:0"
        else:
            provider, model = OpenRouterClient(lambda: "sk-or-v1-test", http=self.http), "openai/gpt-6-luna"
        self.ledger = Counting(SpendTracker(conn))
        self.loop = NarratedLoop(client=provider, model=model, ledger=self.ledger, language="en", plain=True,
                                 system="Answer safely.", user="Check my calendar.", tools=TOOLS,
                                 progress=lambda text: self.story.append(("said", text)), execute=self.execute,
                                 reply=lambda reply: None)

    def answer(self, request):
        if request.url.host == "oauth2.googleapis.com":
            return httpx.Response(200, json={"access_token": "fake-token", "expires_in": 3600, "token_type": "Bearer"})
        self.sent.append(request.content.decode())
        return WIRE[self.kind](len(self.sent))

    async def execute(self, call_id, name, arguments):
        self.executed.append((call_id, name, arguments))
        self.story.append(("call",))
        return ToolOutcome(True, content=RESULT)

    async def run(self):
        outcome = await self.loop.run()
        self.story.append(("final", self.loop.reply(outcome).text))
        await self.http.aclose()


async def told_by_api(conn, kind):
    told = Told(conn, kind)
    await told.run()
    assert told.executed == [("call_1", "calendar_read", ARGUMENTS)]
    assert len(told.sent) == 2 and "calendar_read" in told.sent[0]
    assert "call_1" in told.sent[1] and RESULT in told.sent[1]
    return told.story, sum((usage for usage in told.ledger.used if usage), Usage())


SCRIPTS = {
    "claude": """
json.loads(sys.stdin.readline())
send({"type": "system", "subtype": "init", "session_id": "s1"})
send({"type": "assistant", "message": {"id": "m1", "stop_reason": "tool_use", "content": [
    {"type": "text", "text": F["said"]},
    {"type": "tool_use", "id": "call_1", "name": "mcp__raphael__calendar_read", "input": F["arguments"]}]}})
send({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "call_1", "content": F["result"]}]}})
send({"type": "assistant", "message": {"id": "m2", "stop_reason": "end_turn", "content": [{"type": "text", "text": F["answer"]}]}})
total = {"input_tokens": 110, "cache_read_input_tokens": 150, "cache_creation_input_tokens": 50, "output_tokens": 28}
send({"type": "result", "subtype": "success", "result": F["answer"], "session_id": "s1", "usage": total,
      "modelUsage": {"claude-opus-5-5": {"inputTokens": 110, "cacheReadInputTokens": 150, "cacheCreationInputTokens": 50,
                                          "outputTokens": 28}}})
""",
    "codex": """
def usage(total, last):
    send({"method": "thread/tokenUsage/updated", "params": {"threadId": "t1", "turnId": "u1",
          "tokenUsage": {"total": total, "last": last, "modelContextWindow": 272000}}})
first = {"inputTokens": 150, "cachedInputTokens": 0, "cacheWriteInputTokens": 50, "outputTokens": 20, "totalTokens": 170}
second = {"inputTokens": 160, "cachedInputTokens": 150, "cacheWriteInputTokens": 0, "outputTokens": 8, "totalTokens": 168}
total = {"inputTokens": 310, "cachedInputTokens": 150, "cacheWriteInputTokens": 50, "outputTokens": 28, "totalTokens": 338}
for line in sys.stdin:
    packet = json.loads(line)
    method = packet.get("method")
    if method == "initialize":
        send({"id": packet["id"], "result": {}})
    elif method == "thread/start":
        send({"id": packet["id"], "result": {"thread": {"id": "t1"}}})
    elif method == "turn/start":
        send({"id": packet["id"], "result": {"turn": {"id": "u1"}}})
        send({"method": "turn/started", "params": {"turn": {"id": "u1"}}})
        send({"method": "item/completed", "params": {"item": {"id": "a1", "type": "agentMessage", "phase": "commentary", "text": F["said"]}}})
        send({"method": "item/started", "params": {"item": {"id": "c1", "type": "mcpToolCall", "server": "raphael", "tool": F["call"]}}})
        usage(first, first)
        send({"method": "item/completed", "params": {"item": {"id": "c1", "type": "mcpToolCall", "server": "raphael",
                                                              "tool": F["call"], "status": "completed"}}})
        send({"method": "item/completed", "params": {"item": {"id": "a2", "type": "agentMessage", "phase": "final_answer", "text": F["answer"]}}})
        usage(total, second)
        send({"method": "turn/completed", "params": {"turn": {"status": "completed"}}})
        break
""",
    "antigravity": """
def step(**fields):
    send({"event": "step_update", "step_update": fields})
sys.stdin.readline()
send({"event": "init", "conversation_id": "c1", "init": {}})
step(step_type="agent_response", state="DONE", text=F["said"],
     usage={"input_tokens": 150, "cache_read_tokens": 0, "output_tokens": 20, "thinking_tokens": 0})
step(step_type="tool", state="ACTIVE", tool_name="call_mcp_tool")
step(step_type="tool", state="DONE", tool_name="call_mcp_tool")
step(step_type="agent_response", state="DONE", text=F["answer"],
     usage={"input_tokens": 10, "cache_read_tokens": 150, "output_tokens": 8, "thinking_tokens": 0})
send({"event": "result", "result": {"conversation_id": "c1", "status": "SUCCESS", "response": F["said"] + "\\n" + F["answer"],
      "usage": {"input_tokens": 160, "cache_read_tokens": 150, "output_tokens": 28, "thinking_tokens": 0}}})
""",
    "cursor": """
def say(text, **fields):
    send({"type": "assistant", "message": {"role": "assistant", "content": [{"type": "text", "text": text}]},
          "session_id": "s1", **fields})
def tool(subtype, **result):
    call = {"args": F["arguments"], "toolCallId": "call_1", "providerIdentifier": "raphael::mcpScope:project", "toolName": F["call"]}
    send({"type": "tool_call", "subtype": subtype, "call_id": "call_1", "tool_call": {"mcpToolCall": {"args": call, **result}},
          "session_id": "s1", "timestamp_ms": 1})
send({"type": "system", "subtype": "init", "session_id": "s1"})
say(F["said"], timestamp_ms=1)
say(F["said"], model_call_id="m1", timestamp_ms=2)
tool("started")
tool("completed", result={"success": {"content": [{"text": {"text": F["result"]}}], "isError": False}})
say(F["answer"], timestamp_ms=3)
say(F["answer"])
send({"type": "result", "subtype": "success", "is_error": False, "result": F["said"] + F["answer"], "session_id": "s1",
      "usage": {"inputTokens": 110, "cacheReadTokens": 150, "cacheWriteTokens": 50, "outputTokens": 28}})
""",
    "copilot": """
def reply(packet, result):
    send({"jsonrpc": "2.0", "id": packet["id"], "result": result})
def update(**fields):
    send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "s1", "update": fields}})
def text(value):
    return {"type": "text", "text": value}
reply(json.loads(sys.stdin.readline()), {"protocolVersion": 1, "agentCapabilities": {}})
reply(json.loads(sys.stdin.readline()), {"sessionId": "s1"})
prompt = json.loads(sys.stdin.readline())
update(sessionUpdate="agent_message_chunk", content=text(F["said"]), messageId="m1")
update(sessionUpdate="tool_call", toolCallId="call_1", title="raphael-" + F["call"], kind="other", status="in_progress",
       rawInput=F["arguments"])
update(sessionUpdate="tool_call_update", toolCallId="call_1", status="completed", content=[{"type": "content", "content": text(F["result"])}])
update(sessionUpdate="agent_message_chunk", content=text(F["answer"]), messageId="m2")
update(sessionUpdate="usage_update", used=338, size=200000)
reply(prompt, {"stopReason": "end_turn", "usage": {"totalTokens": 338, "inputTokens": 110, "cachedReadTokens": 150,
                                                   "cachedWriteTokens": 50, "outputTokens": 28}})
""",
}


def script_of(brain, folder):
    head = "import json, sys\nF = json.loads(%r)\n" % json.dumps({"said": SAID, "answer": ANSWER, "result": RESULT,
                                                                   "call": "calendar_read", "arguments": ARGUMENTS})
    head += "def send(value):\n    print(json.dumps(value), flush=True)\n"
    path = folder / (brain + ".py")
    path.write_text(head + SCRIPTS[brain], encoding="utf-8")
    return path


class Recorder:
    def __init__(self):
        self.rows = []
        self.model = None

    def add(self, **row):
        self.rows.append(row)
        self.model = row["model"]


async def told_by_cli(monkeypatch, tmp_path, kind):
    brain = "gemini" if kind == "antigravity" else kind
    script = script_of(kind, tmp_path)
    story, called = [], []

    async def play(loop, attempt):
        options = {"environ": {"USERPROFILE": str(tmp_path), "HOME": str(tmp_path)}, "home": tmp_path} if kind == "codex" else {}
        async for event in Driver(brain, [sys.executable, str(script)], **options).run(**rig.calls[-1]):
            if event.kind == "tool_start":
                called.append(event)
                story.append(("call",))
            elif event.kind == "message" and not called and not (event.data or {}).get("final"):
                story.append(("said", event.text))
            elif event.kind == "final":
                story.append(("final", event.text))
            yield event

    rig = recovery_rig(monkeypatch, tmp_path, play, brain=brain)
    recorder = rig.loop.ledger = Recorder()
    result = await rig.loop.run()
    assert result.final == ANSWER and not rig.events
    return story, sum((row["usage"] for row in recorder.rows if row.get("usage")), Usage())


async def told(conn, monkeypatch, tmp_path, kind):
    if kind in CLI:
        return await told_by_cli(monkeypatch, tmp_path, kind)
    return await told_by_api(conn, kind)


SCREEN = base64.b64encode(b"\x89PNG\r\n\x1a\nsynthetic screen").decode()
RESPONSES_ITEM_KEYS = {"message": {"role", "content"}, "function_call": {"type", "call_id", "name", "namespace", "arguments"},
                       "function_call_output": {"type", "call_id", "output"}}


async def test_anthropic_to_responses_normalizes_retained_items(conn):
    anthropic, responses = [], []

    def answer(request):
        if request.url.host == "api.anthropic.com":
            anthropic.append(json.loads(request.content))
            if len(anthropic) == 1:
                return httpx.Response(200, json={"stop_reason": "tool_use", "content": [
                    {"type": "thinking", "thinking": "Read the calendar first.", "signature": "sig-1"},
                    {"type": "text", "text": SAID},
                    {"type": "tool_use", "id": "call_1", "name": "calendar_read", "input": ARGUMENTS}],
                    "usage": {"input_tokens": 100, "output_tokens": 20}})
            return httpx.Response(200, json={"stop_reason": "end_turn", "content": [{"type": "text", "text": FINAL}],
                                             "usage": {"input_tokens": 10, "output_tokens": 8}})
        responses.append(json.loads(request.content))
        return plan_round(2)

    async def execute(call_id, name, arguments):
        return ToolOutcome(True, content=RESULT, blocks=[{"type": "image", "mimeType": "image/png", "data": SCREEN}])

    def loop(provider, model):
        return NarratedLoop(client=provider, model=model, ledger=Ledger(SpendTracker(conn)), language="en", plain=True,
                            system="Answer safely.", user="Check my calendar.", tools=TOOLS, progress=lambda text: None,
                            execute=execute, reply=lambda reply: None)

    async with httpx.AsyncClient(transport=httpx.MockTransport(answer)) as http:
        first = loop(AnthropicProvider("anthropic", "https://api.anthropic.com", lambda: "secret", http=http), "claude-test")
        assert (await first.run()).final == FINAL
        resent = [part for message in anthropic[1]["messages"] for part in message["content"]]
        assert {"type": "thinking", "thinking": "Read the calendar first.", "signature": "sig-1"} in resent
        assert {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": SCREEN}} in resent
        second = loop(plan_provider(http), "plan-model")
        second.messages = [*first.live, {"role": "user", "content": "And tomorrow?"}]
        assert (await second.run()).final == FINAL
    items = responses[0]["input"]
    for item in items:
        kind = item.get("type", "message")
        assert kind in RESPONSES_ITEM_KEYS and set(item) <= RESPONSES_ITEM_KEYS[kind] | ({"type"} if "type" in item else set()), item
        if isinstance(item.get("content"), list):
            assert all(part["type"] in ("input_text", "input_image") and set(part) <= {"type", "text", "image_url"}
                       for part in item["content"]), item
    wire = json.dumps(items)
    assert "sig-1" not in wire and "Read the calendar first." not in wire and "anthropic_output" not in wire
    calls = [index for index, item in enumerate(items) if item.get("type") == "function_call"]
    results = [index for index, item in enumerate(items) if item.get("type") == "function_call_output"]
    assert [items[index]["call_id"] for index in calls] == [items[index]["call_id"] for index in results] == ["call_1"]
    assert calls[0] < results[0] and RESULT in items[results[0]]["output"]
    assert {"type": "input_image", "image_url": f"data:image/png;base64,{SCREEN}"} in [
        part for item in items if isinstance(item.get("content"), list) for part in item["content"]]
    assert items[-1] == {"role": "user", "content": "And tomorrow?"}


@pytest.mark.parametrize("kind", [*API, *CLI])
async def test_every_adapter_tells_a_call_its_result_and_an_answer_the_same_way(conn, monkeypatch, tmp_path, kind):
    story, _ = await told(conn, monkeypatch, tmp_path, kind)
    assert story == STORY


@pytest.mark.parametrize("kind", [
    *API, "claude", "codex", "cursor", "copilot",
    pytest.param("antigravity", marks=pytest.mark.xfail(strict=True, raises=AssertionError, reason=(
        "Antigravity's result reports input, cached and output tokens and no count of the input written to the cache,"
        " so its cache writes are counted as full-price input")))])
async def test_every_adapter_counts_the_same_fresh_cached_and_written_input_and_output(conn, monkeypatch, tmp_path, kind):
    _, usage = await told(conn, monkeypatch, tmp_path, kind)
    assert usage == TOTAL
