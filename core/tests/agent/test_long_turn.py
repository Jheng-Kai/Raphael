import asyncio
import json
from types import SimpleNamespace

import pytest

from raphael_core.agent import narration
from raphael_core.agent.cli import loop as cli
from raphael_core.agent.cli.drivers import Event
from raphael_core.agent.ledger import Ledger
from raphael_core.agent.persona import phrase
from raphael_core.background.run import estimate_cost
from raphael_core.brain.openrouter import ChatToolCall, ChatTurn, OpenRouterError
from raphael_core.brain.spend import SpendTracker
from .conftest import decision
from .test_service import make_rig  # noqa: F401
from .test_narration import chat, typed

HOURS = 3600.0
FINAL = json.dumps({"prefix": "Answer", "text": "Done.", "detail": ""})


@pytest.fixture
def skip_time(monkeypatch):
    def install():
        loop = asyncio.get_running_loop()
        skipped = [0.0]
        real_time, real_select = loop.time, loop._selector.select

        def select(timeout=None):
            if timeout is None or timeout <= 30:
                return real_select(timeout)
            events = real_select(0)
            if not events:
                skipped[0] += timeout
            return events

        monkeypatch.setattr(loop, "time", lambda: real_time() + skipped[0])
        monkeypatch.setattr(loop._selector, "select", select)

    return install


@pytest.fixture
def no_waits(monkeypatch):
    monkeypatch.setattr(narration, "RETRY_WAITS", (0.0, 0.0, 0.0))
    monkeypatch.setattr(narration, "PATIENT_WAITS", (0.0,))


async def test_a_model_may_think_for_hours(make_rig, client, skip_time):
    rig = make_rig()
    client.decisions.append(decision("answer"))

    async def thinks(**kwargs):
        await asyncio.sleep(2 * HOURS)
        return chat(FINAL)

    client.chats = [thinks]
    skip_time()
    result = await typed(rig)
    assert result["text"] == "Done."
    assert (await rig.turns())[0]["status"] == "done"


async def test_a_job_goes_on_past_any_count_of_steps(make_rig, client):
    rig = make_rig()
    client.decisions.append(decision("answer"))
    rounds = [chat("I will go on.", *[("local_time", {"step": f"{n}-{m}"}) for m in range(3)]) for n in range(85)]
    client.chats = [*rounds, chat(FINAL)]
    result = await typed(rig)
    assert result["text"] == "Done."
    assert len(client.chat_calls) == 86


async def test_a_failed_call_after_work_is_made_again_and_the_work_goes_on(make_rig, client, no_waits):
    rig = make_rig()
    client.decisions.append(decision("answer"))
    client.chats = [
        chat("I will check the time.", ("local_time", {})),
        OpenRouterError(0, "timeout", "no answer"), OpenRouterError(503, "server", "down"),
        chat(FINAL),
    ]
    result = await typed(rig)
    assert result["text"] == "Done."
    assert (await rig.turns())[0]["status"] == "done"
    assert client.chat_calls[1]["messages"] == client.chat_calls[3]["messages"]


async def test_a_turn_is_kept_inside_the_window_the_catalog_gives_its_model(make_rig, client):
    from dataclasses import replace

    from raphael_core.brain.openrouter import ChatToolCall, ChatTurn, TextCompletion
    from raphael_core.brain.windows import use_catalog
    from .test_plugin_model import llm

    entry = replace(llm("openai/small"), context_length=24_000)
    rig = make_rig(models=lambda: [entry])
    use_catalog(lambda: [entry])
    rig.settings.set("agent_model", entry.id)
    client.decisions.append(decision("answer"))
    checkpoint = "## Goal\nThe time.\n## Completed actions\n1. READ the time — ten o'clock"
    client.texts.extend(TextCompletion(checkpoint, entry.id, 0.01, 10, 10, 1, []) for _ in range(3))
    rounds = []
    for n in range(6):
        args = {"step": n, "detail": "minute " * 400}
        call = ChatToolCall(f"c{n}", "local_time", args, json.dumps(args))
        prompt_tokens = 15_900 if n < 3 else 14_000
        rounds.append(ChatTurn("I will go on.", [call], entry.id, 0.0, prompt_tokens, 10, 1))
    client.chats = [*rounds, chat(FINAL)]
    result = await typed(rig)
    assert result["text"] == "Done."
    assert client.chat_calls[0]["max_tokens"] == 6_000
    last = client.chat_calls[-1]["messages"]
    assert last[1]["content"].endswith("</context_summary>") and "READ the time" in last[1]["content"]
    assert client.text_calls[0]["model"] == entry.id


async def test_work_under_way_keeps_trying_for_as_long_as_it_takes_and_says_so_once(make_rig, client, no_waits):
    rig = make_rig()
    client.decisions.append(decision("answer"))
    client.chats = [
        chat("I will check the time.", ("local_time", {})),
        *[OpenRouterError(429, "rate_limit", "slow down") for _ in range(12)],
        chat(FINAL),
    ]
    result = await typed(rig)
    assert result["text"] == "Done."
    [turn] = await rig.turns()
    said = [m["text"] for m in turn["messages"] if m["kind"] == "progress" and "try" in m["text"]]
    assert len(said) == 1


async def test_a_question_nothing_was_done_for_still_says_so_in_seconds(make_rig, client, no_waits):
    rig = make_rig()
    client.decisions.append(decision("answer"))
    client.chats = [OpenRouterError(503, "server", "down") for _ in range(4)]
    await typed(rig)
    assert (await rig.turns())[0]["status"] == "error"
    assert len(client.chat_calls) == 4


async def test_the_owner_can_stop_a_turn_waiting_to_try_again(make_rig, client, monkeypatch):
    monkeypatch.setattr(narration, "RETRY_WAITS", (0.0,))
    monkeypatch.setattr(narration, "PATIENT_WAITS", (HOURS,))
    rig = make_rig()
    client.decisions.append(decision("answer"))
    client.chats = [
        chat("I will check the time.", ("local_time", {})),
        OpenRouterError(503, "server", "down"), OpenRouterError(503, "server", "down"),
    ]
    task = asyncio.create_task(typed(rig))
    async with asyncio.timeout(5):
        while len(client.chat_calls) < 3:
            await asyncio.sleep(0.01)
    await asyncio.sleep(0.01)
    await rig.call("agent.cancel", {"session_id": "live"})
    await asyncio.wait_for(task, 5)
    assert (await rig.turns())[0]["status"] == "cancelled"


def test_a_call_given_up_on_costs_nothing_on_the_owners_plan():
    assert estimate_cost("@chatgpt:gpt-6-sol?effort=max", 5000) == 0


async def test_a_cli_brain_may_work_for_hours(monkeypatch, tmp_path, skip_time):
    class FakeDriver:
        def __init__(self, *args, **kwargs):
            pass

        async def interrupt(self):
            pass

        async def run(self, **kwargs):
            await asyncio.sleep(2 * HOURS)
            yield Event("final", "Finished.")

    monkeypatch.setattr(cli, "Driver", FakeDriver)
    loop = cli.CliLoop(
        brains=SimpleNamespace(environ={}, home=tmp_path, command=lambda name: ["fake"], available=lambda name, command=None: True),
        sessions=SimpleNamespace(locks={}, get=lambda *args: None, put=lambda *args: None, conversations=SimpleNamespace(resolve=lambda member, conversation: conversation)),
        member_id=5, model="cli:codex:fake", ledger=SimpleNamespace(add=lambda **kwargs: None), language="en", plain=True,
        system="", user="", tools=[], progress=lambda text: None, thinking=lambda text: None,
        event=lambda text: None, execute=None, conversation_id=7)
    skip_time()
    await loop._work()
    assert loop.failure is None
    assert loop._queue.get_nowait().final == "Finished."


async def test_a_call_repeated_with_the_same_result_is_noted_to_the_model_and_still_made(make_rig, client):
    rig = make_rig()
    client.decisions.append(decision("answer"))
    client.chats = [chat("I will check the time.", ("local_time", {})) for _ in range(3)] + [chat(FINAL)]
    result = await typed(rig)
    assert result["text"] == "Done."
    results = [m["content"] for m in client.chat_calls[3]["messages"] if m["role"] == "tool"]
    assert len(results) == 3 and ["harness_note" in text for text in results] == [False, False, True]


async def test_a_cli_brain_that_repeats_a_call_is_noted_after_the_result_and_never_refused():
    from raphael_core.worker.loop import ToolOutcome

    ran = []

    async def execute(identifier, name, args):
        ran.append(args)
        return ToolOutcome(True, None, "same")

    loop = cli.CliLoop(
        brains=SimpleNamespace(environ={}, home=None, command=lambda name: ["fake"], available=lambda name, command=None: True),
        sessions=SimpleNamespace(locks={}, get=lambda *args: None, put=lambda *args: None, conversations=SimpleNamespace(resolve=lambda member, conversation: conversation)),
        member_id=5, model="cli:codex:fake", ledger=SimpleNamespace(add=lambda **kwargs: None), language="en", plain=True,
        system="", user="", tools=[], progress=lambda text: None, thinking=lambda text: None,
        event=lambda text: None, execute=execute, conversation_id=7)
    shown = [await loop._tool(str(n), "Notes__look", {"topic": "tea"}) for n in range(3)]
    assert len(ran) == 3 and all(outcome.ok for outcome in shown)
    assert ["harness_note" in outcome.content for outcome in shown] == [False, False, True]


async def test_a_paused_reply_is_continued_and_the_owner_gets_the_continued_answer(make_rig, client):
    rig = make_rig()
    client.decisions.append(decision("answer"))
    blocks = [{"type": "server_tool_use", "id": "srvtoolu_1", "name": "web_search", "input": {"query": "time"}}]
    paused = ChatTurn(FINAL[:20], [], "fake/model", 0.3, 10, 10, 1, finish_reason="pause", anthropic_output=blocks)
    client.chats = [paused, chat(FINAL[20:])]
    result = await typed(rig)
    assert result["text"] == "Done."
    assert client.chat_calls[1]["messages"][-1] == {"role": "assistant", "content": FINAL[:20], "anthropic_output": blocks}


async def test_a_turn_whose_provider_pauses_for_ever_fails_and_shows_no_half_answer(make_rig, client):
    rig = make_rig()
    client.decisions.append(decision("answer"))
    client.chats = [ChatTurn(f"Half {n}.", [], "fake/model", 0.3, 10, 10, 1, finish_reason="pause") for n in range(10)]
    result = await typed(rig)
    assert (await rig.turns())[0]["status"] == "error" and "gave no answer" in result["text"]
    assert len(client.chat_calls) == 5 and "Half" not in json.dumps(result)


async def test_successive_lower_output_hints_are_bounded(make_rig, client):
    def less(**kwargs):
        asked = kwargs["max_tokens"]
        return OpenRouterError(400, "bad_request", f"max_tokens: {asked} > {asked - 500}, which is the maximum allowed number of output tokens")

    rig = make_rig()
    client.decisions.append(decision("answer"))
    client.chats = [less] * 20
    result = await typed(rig)
    [turn] = await rig.turns()
    assert [sent["max_tokens"] for sent in client.chat_calls] == [8192, 7628, 7064, 6500]
    assert turn["status"] == "error" and turn["failure"]["kind"] == "invalid_request"
    assert "Update Raphael" in result["text"]


async def test_a_call_cut_off_by_the_output_limit_is_asked_again_with_more_room(make_rig, client):
    rig = make_rig()
    client.decisions.append(decision("answer"))
    cut = ChatTurn("I will write it.", [ChatToolCall("0", "local_time", None, '{"city": "Ta')], "fake/model", 0.3, 10, 10, 1,
                   finish_reason="length")
    client.chats = [cut, chat("I will check the time.", ("local_time", {})), chat(FINAL)]
    result = await typed(rig)
    assert result["text"] == "Done."
    first, second, third = (sent["max_tokens"] for sent in client.chat_calls)
    assert first == 8192 and second == 2 * first and third == first
    assert "not a JSON object" not in json.dumps(client.chat_calls[2]["messages"])


def narrated(client, conn, *, plain=False):
    return narration.NarratedLoop(
        client=client, model="fake/model", ledger=Ledger(SpendTracker(conn)), language="en", plain=plain, system="Answer.", user="Explain.",
        tools=[], progress=lambda text: None, execute=None)


@pytest.mark.parametrize("plain", [False, True])
@pytest.mark.parametrize("parts,kept", [
    pytest.param(["First. ", "Second. ", "Third. ", "Fourth. ", "Fifth, and"], ["First. Second. Third. Fourth. Fifth, and"], id="words"),
    pytest.param(['{"text": "First. ', "Second. ", "Third. ", "Fourth. ", "Fifth, and\\"], ["First. Second. Third. Fourth. Fifth, and"], id="envelope"),
    pytest.param(['```json\n{"text": "First. ', "Second. ", "Third. ", "Fourth. ", "Fifth, and"], ["First. Second. Third. Fourth. Fifth, and"],
                 id="fenced envelope"),
    pytest.param(['{"messages": ["First.", ', '"Second. ', "Third. ", "Fourth. ", "Fifth, and"], ["First.", "Second. Third. Fourth. Fifth, and"],
                 id="messages"),
    pytest.param(["See:\n```py\na = 1\n", "b = 2\n", "c = 3\n", "d = 4\n", "e = 5"], ["See:\n```py\na = 1\nb = 2\nc = 3\nd = 4\ne = 5\n```"], id="code"),
])
async def test_an_answer_still_cut_off_after_the_last_continuation_is_kept_and_says_that_it_is_incomplete(client, conn, plain, parts, kept):
    client.chats = [ChatTurn(part, [], "fake/model", 0.3, 10, 10, 1, finish_reason="length") for part in parts]
    loop = narrated(client, conn, plain=plain)
    outcome = await loop.run()
    reply = loop.reply(outcome)
    assert reply.messages == [*kept, phrase("en", "reply_incomplete")]
    assert reply.text == "\n\n".join(reply.messages)


async def test_a_memory_or_a_search_that_was_cut_off_with_the_answer_is_not_taken(client, conn):
    parts = ['{"text": "Noted.", "need": {"search": "the door co', "de of", '"}, "memory": [{"action": "add", "target": "user", ', '"content": "The door code', " is 12"]
    client.chats = [ChatTurn(part, [], "fake/model", 0.3, 10, 10, 1, finish_reason="length") for part in parts]
    loop = narrated(client, conn)
    reply = loop.reply(await loop.run())
    assert (reply.memory, reply.search) == ([], "") and reply.messages[0] == "Noted."


@pytest.mark.parametrize("plain", [False, True])
@pytest.mark.parametrize("text", [
    '{"project":"alpha","count":3', '{"project":"alpha","na', '[{"a": 1}, {"b', '{"memory": 512, "cp', '{"search": "query", "detail": 3, "x',
    '{"messages":[{"role":"user","content":"Hi"', '```json\n{"project":"alpha","count":3', '```json\n{"text": "Hi", "project": "x',
    '```json\n{"messages":[{"role":"user","content":"Hi"', '```python\ndata = {"a": 1,', 'See:\n```json\n{"a": 1,',
])
def test_json_the_owner_asked_for_is_kept_as_it_was_when_it_is_cut_off(plain, text):
    from raphael_core.agent.answers import incomplete_reply

    reply = incomplete_reply(text, "en", plain=plain, long=True)
    assert reply.messages == [text + "\n```" * ("```" in text), phrase("en", "reply_incomplete")]


@pytest.mark.parametrize("plain", [False, True])
@pytest.mark.parametrize("text,kept", [
    ('{"text": "First. Se', ["First. Se"]), ('{"text": "First", "me', ["First"]), ('{"text": "First", "memory": tr', ["First"]),
    ('```json\n{"prefix": "Answer", "text": "First', ["First"]), ('{"messages": ["One.", "Two', ["One.", "Two"]),
])
def test_an_envelope_that_was_cut_off_gives_its_words(text, kept, plain):
    from raphael_core.agent.answers import incomplete_reply

    assert incomplete_reply(text, "en", plain=plain, long=True).messages == [*kept, phrase("en", "reply_incomplete")]


@pytest.mark.parametrize("plain", [False, True])
@pytest.mark.parametrize("text", ['{"thinking": "I should look first", "te', '```json\n{"thinking": "I should look'])
def test_an_envelope_that_was_cut_off_before_its_words_is_no_answer_and_never_shows_its_thinking(text, plain):
    from raphael_core.agent.answers import incomplete_reply
    from raphael_core.agent.failure import AgentFailure

    with pytest.raises(AgentFailure) as failure:
        incomplete_reply(text, "en", plain=plain, long=True)
    assert "look" not in str(failure.value)


@pytest.mark.parametrize("incomplete", [False, True])
async def test_words_shown_before_the_owners_next_message_is_read_say_when_they_were_cut_off(client, conn, incomplete):
    shown = []
    loop = narrated(client, conn)
    loop.publish_reply = shown.append
    await loop.answered("The garden is green, and", incomplete=incomplete)
    assert shown[0].messages == ["The garden is green, and", *[phrase("en", "reply_incomplete")] * incomplete]
