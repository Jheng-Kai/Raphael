import json

import httpx
import pytest

from raphael_core.agent.ledger import Ledger
from raphael_core.agent.narration import NarratedLoop
from raphael_core.brain.openrouter import OpenRouterClient, OpenRouterError
from raphael_core.brain.providers.clients import AnthropicProvider, CompatibleProvider
from raphael_core.brain.providers.registry import ProviderRouter
from raphael_core.brain.spend import SpendTracker

from .test_provider_draft_test import SAVED, Harness
from .test_providers import reply


async def answer(model, *, limit=4096, window=128000):
    limits = []

    def endpoint(request):
        if request.method == "GET":
            return httpx.Response(200, json={"data": [{"id": model}]})
        body = json.loads(request.content)
        field = "max_completion_tokens" if model.startswith("gpt-5") else "max_tokens"
        limits.append(body[field])
        if limits[-1] > limit:
            return httpx.Response(400, json={"error": {"message": f"{field} is limited to {limit}"}})
        return reply("Ready.")

    async with Harness(endpoint) as h:
        provider = (await h.router.call("providers.add", {"kind": "openai", "key": SAVED}))["provider"]
        client = ProviderRouter(h.registry, h.registry.openrouter)
        loop = NarratedLoop(client=client, model=f"@{provider['id']}:{model}", ledger=Ledger(SpendTracker(h.conn)),
                            language="en", plain=True, system="Answer.", user="Are you ready?", tools=[],
                            context_window=window, progress=lambda text: None, execute=None)
        outcome = await loop.run()
        assert len(limits) == 2 and limits[0] > limit
        assert limits[1] <= limit and outcome.status == "done", (limits, outcome.status, outcome.detail)
        assert loop.reply(outcome).text == "Ready."


@pytest.mark.parametrize("limit,window", [(4096, 128000), (9000, 128000), (4096, None)])
async def test_reasoning_retry_respects_limit(limit, window):
    await answer("gpt-5.1", limit=limit, window=window)


async def test_standard_retry_respects_limit():
    await answer("gpt-4.1")


@pytest.mark.parametrize("kind,model,field,effort,expected", [
    ("openai", "gpt-5.1", "max_completion_tokens", "none", 9000),
    ("azure_openai", "gpt-5.1", "max_completion_tokens", "high", 9000),
    ("google", "gemini-2.5-pro", "max_tokens", "none", 9000),
    ("google", "gemini-2.5-flash", "max_tokens", "none", 8192),
    ("google", "gemini-3-pro", "max_tokens", "high", 9000),
    ("anthropic", "claude-sonnet-4-5", "max_tokens", "high", 9000),
    ("anthropic", "claude-sonnet-4-6", "max_tokens", "high", 9000),
    ("openrouter", "test/reasoner", "max_tokens", "high", 8192),
])
async def test_a_refusal_records_the_limit_sent_including_reasoning(kind, model, field, effort, expected):
    sent = []

    def endpoint(request):
        sent.append(json.loads(request.content))
        return httpx.Response(400, json={"error": {"message": f"{field} is limited to 4096"}})

    async with httpx.AsyncClient(transport=httpx.MockTransport(endpoint)) as http:
        if kind == "openrouter":
            client = OpenRouterClient(lambda: SAVED, http=http)
        else:
            provider = AnthropicProvider if kind == "anthropic" else CompatibleProvider
            client = provider(kind, "https://example.com", lambda: SAVED, http=http)
        with pytest.raises(OpenRouterError) as refused:
            await client.chat_tools(model=model, fallbacks=[], messages=[{"role": "user", "content": "Ready?"}],
                                    tools=[], timeout_s=1, max_tokens=8192, output_room=9000, reasoning_effort=effort)
    [body] = sent
    assert "output_room" not in body and "_output_room" not in body
    assert body[field] == expected
    assert refused.value.attempted_output == body[field]


async def test_openrouter_honors_a_smaller_output_room_without_sending_private_fields():
    async with Harness(lambda request: reply()) as h:
        h.keys.set(SAVED)
        client = ProviderRouter(h.registry, h.registry.openrouter)
        await client.chat_tools(model="test/reasoner?effort=high", fallbacks=[], messages=[], tools=[],
                                timeout_s=1, max_tokens=8192, output_room=3000)
        [sent] = h.requests
        body = json.loads(sent.content)
        assert body["max_tokens"] == 3000 and body["reasoning"] == {"effort": "high"}
        assert "output_room" not in body and "_output_room" not in body


@pytest.mark.parametrize("room", [1024, 1025, 4096])
async def test_manual_thinking_leaves_space_for_the_answer(room):
    sent = []

    def endpoint(request):
        sent.append(json.loads(request.content))
        return httpx.Response(200, json={"content": [{"type": "text", "text": "Ready."}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(endpoint)) as http:
        client = AnthropicProvider("anthropic", "https://example.com", lambda: SAVED, http=http)
        await client.chat_tools(model="claude-sonnet-4-5", fallbacks=[], messages=[{"role": "user", "content": "Ready?"}],
                                tools=[], timeout_s=1, max_tokens=8192, output_room=room, reasoning_effort="high")
    [body] = sent
    assert body["max_tokens"] == room
    if room <= 1024:
        assert "thinking" not in body
    else:
        assert 1024 <= body["thinking"]["budget_tokens"] < room
