import asyncio
import json
from dataclasses import replace

import httpx
import pytest

from agent.test_narration import chat, use
from brain.test_openrouter_chat_tools import reply as http_reply, tool_call
from raphael_core.brain.openrouter import OpenRouterClient

from .conftest import FakeModel, call, drive, reply
from .rig import decision
from .test_handback import Desktop, hands_over
from .test_operate import PRESS_SEVEN, operating, shell  # noqa: F401
from .test_run import LOOK_AND_PRESS_SEVEN, answering

HOUR = {"type": "ephemeral", "ttl": "1h"}


def cached(calls):
    return [(call.get("session"), call.get("cache_ttl")) for call in calls]


def unmarked(message):
    content = message.get("content")
    if isinstance(content, list) and len(content) == 1 and "cache_control" in content[0]:
        return {**message, "content": content[0]["text"]}
    return message


async def test_every_step_of_a_run_names_one_cache_and_keeps_it_for_an_hour(make_run, shell):
    answering(shell)
    model = FakeModel(*LOOK_AND_PRESS_SEVEN)
    run = make_run(model)
    _, final = await drive(run, [(True, False)])
    assert final.status == "done"
    assert cached(model.calls) == [(f"raphael-computer-0-{run.run_id}", "1h")] * len(LOOK_AND_PRESS_SEVEN)


async def test_a_run_the_owner_gave_the_computer_back_to_reads_the_same_cache(make_run, shell):
    desktop = Desktop(shell)
    model = FakeModel(*hands_over([reply(content="已上傳。")]))
    run = make_run(model, handback=True)
    run.start()
    await asyncio.wait_for(run.next_event(), 5)
    before = len(model.calls)
    desktop.signed_in = True
    assert run.give_back()
    final = await asyncio.wait_for(run.next_event(), 5)
    assert final.status == "done" and len(model.calls) > before
    assert cached(model.calls) == [(f"raphael-computer-0-{run.run_id}", "1h")] * len(model.calls)


async def test_a_run_begun_in_a_typed_quick_conversation_is_named_after_it(operating, client):
    client.chats.extend([
        chat("", use("computer", {"request": "在小算盤按七"})),
        *PRESS_SEVEN,
        chat(json.dumps({"prefix": "Answer", "text": "已按下「七」。", "detail": ""})),
    ])  # fmt: skip
    main = operating.service.conversations.main(0)
    asked = await operating.call("agent.ask", {"session_id": "s1", "text": "在小算盤按七", "ui_language": "zh-TW",
                                               "source": "app", "destination": "quick", "conversation_id": main})  # fmt: skip
    assert asked["status"] == "confirm"
    step = await operating.confirm(asked["confirm"]["id"])
    done = await operating.confirm(step["confirm"]["id"])
    assert done["status"] == "done"
    calls = cached(client.chat_calls)
    assert calls[0] == (f"raphael-0-{main}", "1h")
    assert calls[1:1 + len(PRESS_SEVEN)] == [(f"raphael-computer-0-{main}", "1h")] * len(PRESS_SEVEN)


async def test_a_spoken_quick_request_names_the_quick_conversation(operating, client):
    client.decisions.append(decision("operate"))
    client.chats.extend(PRESS_SEVEN)
    asked = await operating.ask("在小算盤按七")
    step = await operating.confirm(asked["confirm"]["id"])
    done = await operating.confirm(step["confirm"]["id"])
    assert done["status"] == "done"
    quick = operating.service.conversations.main(0)
    assert cached(client.chat_calls) == [(f"raphael-computer-0-{quick}", "1h")] * len(PRESS_SEVEN)


async def test_desktop_tool_continuation_carries_both_native_outputs(make_run, shell):
    answering(shell)
    step, *rest = LOOK_AND_PRESS_SEVEN
    tool = step.calls[0]
    thinking = [{"type": "thinking", "thinking": "Check the display.", "signature": "fixture-signature"},
                {"type": "tool_use", "id": tool.id, "name": tool.name, "input": tool.arguments}]
    responses = [
        {"type": "reasoning", "id": "rs_fixture", "encrypted_content": "fixture-reasoning"},
        {"type": "function_call", "id": "fc_fixture", "call_id": tool.id, "name": tool.name,
         "arguments": tool.raw_arguments},
    ]
    model = FakeModel(replace(step, anthropic_output=thinking, responses_output=responses), *rest)
    _, final = await drive(make_run(model), [(True, False)])

    assert final.status == "done"
    sent = next(message for message in model.calls[1]["messages"] if message.get("tool_calls"))
    assert sent["responses_output"] == responses
    assert sent.get("anthropic_output") == thinking
    previous, current = (call["messages"] for call in model.calls[1:3])
    assert json.dumps(current[:len(previous)], ensure_ascii=False) == json.dumps(previous, ensure_ascii=False)


@pytest.mark.parametrize(("window", "measured", "shortened"), [
    (None, 1_000, False), (None, 200_000, True), (16_000, 1_000, False), (16_000, 14_000, True),
])
async def test_a_desktop_run_shortens_old_rounds_once_its_prompt_nears_the_model_window(
    make_run, shell, monkeypatch, window, measured, shortened,
):
    answering(shell)
    monkeypatch.setattr("raphael_core.computer.run.known_window", lambda model: window)
    looks = [replace(reply(call("computer_look", window=7)), prompt_tokens=measured) for _ in range(5)]
    model = FakeModel(reply(call("computer_apps")), *looks, reply(content="已看完。"))
    _, final = await drive(make_run(model), [(True, False)])

    assert final.status == "done"
    results = [message["content"] for message in model.calls[-1]["messages"] if message.get("role") == "tool"]
    assert len(results) == 6
    assert any("(shortened)" in result for result in results) is shortened
    assert "(shortened)" not in results[-1]


@pytest.mark.parametrize(("listed", "measured", "shortened"), [(400_000, 100_000, False), (16_000, 14_000, True)])
async def test_a_desktop_run_reads_its_window_from_the_live_catalog(make_run, shell, listed, measured, shortened):
    from raphael_core.brain.catalog import LLM, CatalogEntry, ModelPrice
    from raphael_core.brain.windows import use_catalog

    answering(shell)
    use_catalog(lambda: [CatalogEntry(id="openai/gpt-6-luna", kind=LLM, name="Luna", provider="OpenAI",
                                      price=ModelPrice(input_per_mtok=0.1, output_per_mtok=0.5), variable_price=False,
                                      context_length=listed, created_at_ms=None, capabilities=frozenset({"tool_calling"}))])
    looks = [replace(reply(call("computer_look", window=7)), prompt_tokens=measured) for _ in range(5)]
    model = FakeModel(reply(call("computer_apps")), *looks, reply(content="done"))
    _, final = await drive(make_run(model), [(True, False)])

    assert final.status == "done"
    results = [message["content"] for message in model.calls[-1]["messages"] if message.get("role") == "tool"]
    assert len(results) == 6
    assert any("(shortened)" in result for result in results) is shortened


async def test_each_request_of_a_run_begins_with_the_prefix_the_one_before_it_cached(make_run, shell):
    answering(shell)
    script = [
        http_reply(calls=[tool_call("computer_apps", "{}", "c1")], finish="tool_calls"),
        http_reply(calls=[tool_call("computer_look", json.dumps({"window": 7}), "c2")], finish="tool_calls"),
        http_reply(calls=[tool_call("computer_act", json.dumps({"window": 7, "element": 3, "action": "click",
                                                                "final": False}), "c3")], finish="tool_calls"),
        http_reply("已按下「七」。"),
    ]  # fmt: skip
    seen = []

    def handler(request):
        seen.append(request)
        return script.pop(0)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        run = make_run(OpenRouterClient(lambda: "sk-or-v1-test", http=http))
        run.model = "anthropic/claude-sonnet-5.5"
        _, final = await drive(run, [(True, False)])
    assert final.status == "done" and len(seen) == 4
    bodies = [json.loads(request.content) for request in seen]
    assert [request.headers["x-session-id"] for request in seen] == [f"raphael-computer-0-{run.run_id}"] * 4
    assert all(body["provider"] == {"require_parameters": True, "data_collection": "deny"} for body in bodies)
    for body in bodies:
        assert body["messages"][0]["content"][-1]["cache_control"] == HOUR
        assert "cache_control" in body["messages"][-1]["content"][-1]
    sent = [[unmarked(message) for message in body["messages"]] for body in bodies]
    for earlier, later in zip(sent, sent[1:]):
        assert later[:len(earlier)] == earlier
