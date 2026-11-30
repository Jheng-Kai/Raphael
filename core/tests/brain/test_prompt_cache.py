"""A conversation's prefix stays cached where its next turn goes."""

import json

import httpx
import pytest

from raphael_core.brain import prompt_cache
from raphael_core.brain.meter import Usage
from raphael_core.brain.openrouter import OpenRouterClient
from raphael_core.brain.providers.clients import AnthropicProvider

from .test_openrouter_chat_tools import MESSAGES, TOOLS, reply

HOUR = {"type": "ephemeral", "ttl": "1h"}
FIVE_MINUTES = {"type": "ephemeral"}  # the marker without a lifetime


def test_breakpoints_close_the_system_prompt_and_the_last_three_messages_that_can_carry_one():
    messages = [*MESSAGES, {"role": "user", "content": "And the oolong?"}]
    marked = prompt_cache.mark(messages, TOOLS, "1h")
    assert marked[0]["content"] == [{"type": "text", "text": "Work.", "cache_control": HOUR}]
    # The assistant turn that only calls a tool has no content to carry a marker; the three after the system do.
    assert marked[2] == MESSAGES[2]
    # Only the system prompt is read again after minutes: the messages are read by the same turn's next call and
    # written anew by the next turn, so an hour for them would cost twice the input for nothing. The longer
    # lifetime comes first, as Anthropic requires.
    assert [message["content"][-1]["cache_control"] for message in (marked[1], marked[3], marked[4])] == [FIVE_MINUTES] * 3
    # The caller's conversation is never changed.
    assert messages[0]["content"] == "Work." and messages[4]["content"] == "And the oolong?"
    assert prompt_cache.mark(messages, TOOLS, "5m")[0]["content"][0]["cache_control"] == FIVE_MINUTES


def test_a_one_shot_request_writes_nothing_nobody_would_read():
    once = [{"role": "system", "content": "Summarise."}, {"role": "user", "content": "The text."}]
    assert prompt_cache.mark(once, [], "1h") == once
    assert prompt_cache.cache_options(None, None) == {}
    assert prompt_cache.cache_options("raphael-5-7", "1h") == {"session": "raphael-5-7", "cache_ttl": "1h"}


async def call(**options):
    seen = []

    def handler(request):
        seen.append(request)
        return reply("done")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        await OpenRouterClient(lambda: "sk-or-v1-test", http=http).chat_tools(
            messages=MESSAGES, tools=TOOLS, timeout_s=8, max_tokens=900, fallbacks=[], **options)
    return seen[0], json.loads(seen[0].content)


async def test_a_named_conversation_stays_on_one_upstream_and_an_anthropic_prompt_is_marked():
    request, body = await call(model="anthropic/claude-sonnet-5.5", session="raphael-5-7", cache_ttl="1h")
    assert request.headers["x-session-id"] == "raphael-5-7"
    # The fastest upstream of the moment would hold no cache: a named conversation is not sorted by speed.
    assert body["provider"] == {"require_parameters": True, "data_collection": "deny"}
    assert body["messages"][0]["content"][0]["cache_control"] == HOUR
    # Other models cache by themselves; they get the same upstream and no markers.
    request, body = await call(model="openai/gpt-6-luna", session="raphael-5-7", cache_ttl="1h")
    assert body["messages"] == MESSAGES and request.headers["x-session-id"] == "raphael-5-7"
    # A call that names no conversation is routed as before.
    request, body = await call(model="openai/gpt-6-luna")
    assert "x-session-id" not in request.headers and body["provider"]["sort"] == "latency"


async def direct_anthropic(messages, tools, **options):
    requests = []

    def handler(request):
        assert request.method == "POST" and request.url.path == "/v1/messages"
        requests.append(json.loads(request.content))
        return httpx.Response(200, json={
            "content": [{"type": "text", "text": "Done."}],
            "usage": {"input_tokens": 12, "cache_read_input_tokens": 9000,
                      "cache_creation_input_tokens": 700, "output_tokens": 40,
                      "cache_creation": {"ephemeral_5m_input_tokens": 200, "ephemeral_1h_input_tokens": 500}},
        })

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        turn = await AnthropicProvider("anthropic", "https://example.com", lambda: "test-key", http=http).chat_tools(
            model="claude-test", messages=messages, tools=tools, timeout_s=8, max_tokens=900, fallbacks=[], **options)
    body, = requests
    assert body["model"] == "claude-test"
    return body, turn.usage


@pytest.mark.parametrize(("ttl", "system_mark"), [("1h", HOUR), ("5m", FIVE_MINUTES)], ids=["conversation", "background"])
async def test_direct_anthropic_keeps_system_and_history_markers(ttl, system_mark):
    messages = [{"role": "system", "content": [{"type": "text", "text": "Rules."},
                                               {"type": "text", "text": "Work."}]}, *MESSAGES[1:],
                {"role": "user", "content": [{"type": "image_url", "image_url": {"url": "https://example.com/tea.png"}}]}]
    body, _ = await direct_anthropic(messages, TOOLS, session="test-session", cache_ttl=ttl)
    assert body["system"] == [{"type": "text", "text": "Rules."},
                              {"type": "text", "text": "Work.", "cache_control": system_mark}]
    ask, call_tool, results = body["messages"]
    assert ask["content"][-1]["cache_control"] == FIVE_MINUTES
    assert "cache_control" not in call_tool["content"][-1]
    result, image = results["content"]
    assert result["type"] == "tool_result" and result["cache_control"] == FIVE_MINUTES
    assert image == {"type": "image", "source": {"type": "url", "url": "https://example.com/tea.png"},
                     "cache_control": FIVE_MINUTES}
    assert json.dumps(body).count('"cache_control"') == 4


async def test_direct_anthropic_counts_marked_tools_in_the_same_budget():
    tool = {**TOOLS[0], "cache_control": HOUR}
    messages = [*MESSAGES, {"role": "user", "content": "And the oolong?"}]
    body, _ = await direct_anthropic(messages, [tool], session="test-session", cache_ttl="1h")
    assert body["tools"][0]["cache_control"] == HOUR
    assert body["system"][-1]["cache_control"] == HOUR
    assert "cache_control" not in body["messages"][0]["content"][-1]
    assert [block["cache_control"] for block in body["messages"][-1]["content"]] == [FIVE_MINUTES] * 2
    assert json.dumps(body).count('"cache_control"') == 4


async def test_direct_anthropic_one_shot_sends_no_markers():
    body, _ = await direct_anthropic(MESSAGES[:2], [], cache_ttl="1h")
    assert body["system"] == "Work."
    assert "cache_control" not in json.dumps(body)


async def test_direct_anthropic_meters_cache_reads_and_both_write_lifetimes():
    _, usage = await direct_anthropic(MESSAGES, TOOLS, session="test-session", cache_ttl="1h")
    assert usage == Usage(input=12, cache_read=9000, cache_write=200, cache_write_long=500, output=40)
