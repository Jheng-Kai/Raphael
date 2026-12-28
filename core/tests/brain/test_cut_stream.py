import httpx
import pytest

from raphael_core.agent import narration
from raphael_core.agent.failure import AgentFailure
from raphael_core.agent.ledger import Ledger
from raphael_core.agent.narration import NarratedLoop
from raphael_core.brain.openrouter import OpenRouterClient, OpenRouterError
from raphael_core.brain.providers.clients import CompatibleProvider
from raphael_core.brain.spend import SpendTracker
from raphael_core.worker.loop import ToolOutcome

from .wire_kit import chunk, data_line, event_stream, plan_provider

TOOLS = [{"type": "function", "function": {"name": "calendar_read", "description": "d", "parameters": {"type": "object"}}}]
SAID = "I will check the calendar"
KINDS = ["openrouter", "compatible", "plan"]


def cut_stream(kind, *, text=SAID, call=True):
    if kind == "plan":
        events = [{"type": "response.created", "response": {"status": "in_progress"}},
                  {"type": "response.reasoning_summary_text.delta", "delta": "hidden"}]
        events += [{"type": "response.output_text.delta", "delta": piece} for piece in (text[:7], text[7:])] if text else []
        if call:
            events.append({"type": "response.function_call_arguments.delta", "delta": '{"top'})
    else:
        events = [chunk({"reasoning": "hidden"})]
        events += [chunk({"content": piece}) for piece in (text[:7], text[7:])] if text else []
        if call:
            events += [chunk({"tool_calls": [{"index": 0, "id": "call_1", "type": "function",
                                              "function": {"name": "calendar_read", "arguments": ""}}]}),
                       chunk({"tool_calls": [{"index": 0, "function": {"arguments": '{"top'}}]})]
    return event_stream([data_line(event) for event in events])


def whole_stream(kind, *, text=None, call=False):
    if kind == "plan":
        items = []
        if text:
            items.append({"type": "message", "id": "m", "role": "assistant", "status": "completed",
                          "content": [{"type": "output_text", "text": text}]})
        if call:
            items.append({"type": "function_call", "call_id": "call_1", "name": "calendar_read", "namespace": "raphael",
                          "arguments": "{}"})
        done = {"type": "response.completed", "response": {"status": "completed", "model": "plan-model", "output": [],
                                                           "usage": {"input_tokens": 5, "output_tokens": 2}}}
        return event_stream([data_line({"type": "response.output_item.done", "item": item}) for item in items] + [data_line(done)])
    events = []
    if text:
        events.append(chunk({"content": text}))
    if call:
        events.append(chunk({"tool_calls": [{"index": 0, "id": "call_1", "type": "function",
                                             "function": {"name": "calendar_read", "arguments": "{}"}}]}))
    events.append(chunk({}, "tool_calls" if call else "stop", usage={"prompt_tokens": 5, "completion_tokens": 2}))
    return event_stream([data_line(event) for event in events] + [b"data: [DONE]\n\n"])


class Turn:
    def __init__(self, conn, kind, responses):
        self.kind, self.responses = kind, list(responses)
        self.requests, self.executed, self.progress, self.replies = 0, [], [], []
        self.http = httpx.AsyncClient(transport=httpx.MockTransport(self.answer))
        if kind == "plan":
            provider, model = plan_provider(self.http), "plan-model"
        elif kind == "compatible":
            provider, model = CompatibleProvider("openai", "https://api.openai.com/v1", lambda: "sk-test", http=self.http), "gpt-4.1"
        else:
            provider, model = OpenRouterClient(lambda: "sk-or-v1-test", http=self.http), "openai/gpt-6-luna"
        self.loop = NarratedLoop(client=provider, model=model, ledger=Ledger(SpendTracker(conn)), language="en", plain=True,
                                 system="Answer safely.", user="Check my calendar.", tools=TOOLS,
                                 progress=self.progress.append, execute=self.execute, reply=self.replies.append)

    def answer(self, request):
        self.requests += 1
        return self.responses[min(self.requests, len(self.responses)) - 1]()

    async def execute(self, call_id, name, arguments):
        self.executed.append((call_id, name, arguments))
        return ToolOutcome(True, content="Dentist at ten")

    def shown(self):
        return [*self.progress, *(reply.text for reply in self.replies)]


FINAL = '{"text":"Dentist at ten.","detail":""}'


def paid_stream():
    usage = {"prompt_tokens": 20, "completion_tokens": 10, "cost": .01}
    return event_stream([data_line(chunk({"content": FINAL})), data_line(chunk({}, "stop", usage=usage)), b"data: [DONE]\n\n"])


def garbled_stream():
    return event_stream([data_line(chunk({"content": SAID})), b"data: {not json\n\n"])


BEGUN = {"words": lambda: cut_stream("openrouter", call=False), "a call": lambda: cut_stream("openrouter", text=""),
         "thinking": lambda: cut_stream("openrouter", text="", call=False)}


@pytest.fixture
async def make_turn(conn, monkeypatch):
    monkeypatch.setattr(narration, "RETRY_WAITS", (0.0, 0.0, 0.0))
    monkeypatch.setattr(narration, "PATIENT_WAITS", (0.0,))
    made = []

    def make(kind, responses):
        made.append(Turn(conn, kind, responses))
        return made[-1]

    yield make
    for turn in made:
        await turn.http.aclose()


@pytest.mark.parametrize("kind", KINDS)
async def test_a_stream_cut_beside_a_call_retries_once_and_only_the_answer_is_public(make_turn, kind):
    turn = make_turn(kind, [lambda: cut_stream(kind), lambda: whole_stream(kind, text=SAID, call=True),
                            lambda: whole_stream(kind, text=FINAL)])
    outcome = await turn.loop.run()
    assert outcome.status == "done" and turn.loop.reply(outcome).text == "Dentist at ten."
    assert turn.executed == [("call_1", "calendar_read", {})]
    assert turn.shown() == [] and SAID not in turn.loop.reply(outcome).text
    assert turn.requests == 4


@pytest.mark.parametrize("kind", KINDS)
async def test_a_stream_that_stays_cut_keeps_what_it_said_marked_and_makes_no_call(make_turn, kind):
    turn = make_turn(kind, [lambda: cut_stream(kind)])
    outcome = await turn.loop.run()
    with pytest.raises(AgentFailure) as failure:
        turn.loop.reply(outcome)
    assert failure.value.kind in ("network", "offline")
    assert turn.executed == []
    assert turn.progress == []
    assert [reply.text for reply in turn.replies] == [SAID + "…"]


@pytest.mark.parametrize("kind", KINDS)
async def test_a_stream_cut_before_it_said_anything_has_nothing_to_keep(make_turn, kind):
    turn = make_turn(kind, [lambda: cut_stream(kind, text="", call=True)])
    outcome = await turn.loop.run()
    with pytest.raises(AgentFailure):
        turn.loop.reply(outcome)
    assert turn.executed == [] and turn.shown() == []


@pytest.mark.parametrize("kind", KINDS)
async def test_the_words_of_a_cut_stream_are_on_the_error_and_a_call_never_is(kind):
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda request: cut_stream(kind))) as http:
        if kind == "plan":
            ask = plan_provider(http).chat_tools
            arguments = {"model": "plan-model", "messages": [{"role": "user", "content": "hi"}]}
        else:
            ask = (OpenRouterClient(lambda: "sk-or-v1-test", http=http) if kind == "openrouter" else
                   CompatibleProvider("openai", "https://api.openai.com/v1", lambda: "sk-test", http=http)).chat_tools
            arguments = {"model": "gpt-4.1", "fallbacks": [], "messages": [{"role": "user", "content": "hi"}]}
        with pytest.raises(OpenRouterError) as error:
            await ask(tools=TOOLS, timeout_s=5, max_tokens=50, **arguments)
    assert error.value.partial == SAID


def failed_stream(kind, how):
    pieces = (SAID[:7], SAID[7:])
    if kind == "plan":
        events = [{"type": "response.output_text.delta", "delta": piece} for piece in pieces]
        events.append({"type": "response.failed", "response": {"status": "failed", "error": {"code": "server_error", "message": "boom"}}}
                      if how == "packet" else {"type": "error", "code": "server_error", "message": "boom"})
    else:
        events = [chunk({"content": piece}) for piece in pieces]
        events.append({"error": {"code": 500, "message": "boom"}} if how == "packet" else
                      {"error": {"code": 500, "message": "boom"}, **chunk({}, "error")})
    return event_stream([data_line(event) for event in events])


FAILURES = [(kind, how) for kind in KINDS for how in ("packet", "finish")]


@pytest.mark.parametrize(("kind", "how"), FAILURES)
async def test_a_reply_that_fails_after_it_began_keeps_what_it_said_marked_and_once(make_turn, kind, how):
    turn = make_turn(kind, [lambda: failed_stream(kind, how)])
    outcome = await turn.loop.run()
    with pytest.raises(AgentFailure):
        turn.loop.reply(outcome)
    assert turn.executed == [] and turn.progress == []
    assert [reply.text for reply in turn.replies] == [SAID + "…"]


@pytest.mark.parametrize(("kind", "how"), FAILURES)
async def test_the_words_of_a_reply_that_failed_after_it_began_are_on_the_error(kind, how):
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda request: failed_stream(kind, how))) as http:
        if kind == "plan":
            ask = plan_provider(http).chat_tools
            arguments = {"model": "plan-model", "messages": [{"role": "user", "content": "hi"}]}
        else:
            ask = (OpenRouterClient(lambda: "sk-or-v1-test", http=http) if kind == "openrouter" else
                   CompatibleProvider("openai", "https://api.openai.com/v1", lambda: "sk-test", http=http)).chat_tools
            arguments = {"model": "gpt-4.1", "fallbacks": [], "messages": [{"role": "user", "content": "hi"}]}
        with pytest.raises(OpenRouterError) as error:
            await ask(tools=TOOLS, timeout_s=5, max_tokens=50, **arguments)
    assert error.value.partial == SAID


@pytest.mark.parametrize("begun", BEGUN)
async def test_a_reply_cut_after_it_began_is_charged_beside_its_retry(conn, make_turn, begun):
    turn = make_turn("openrouter", [BEGUN[begun], paid_stream])
    outcome = await turn.loop.run()
    assert turn.loop.reply(outcome).text == "Dentist at ten." and turn.executed == [] and turn.shown() == []
    cut, paid, reminder = conn.execute("SELECT estimated, cost_usd, stop_reason, retry_of, request_id FROM spend ORDER BY id").fetchall()
    assert (reminder["estimated"], reminder["cost_usd"], reminder["stop_reason"], reminder["retry_of"]) == (0, .01, "stop", None)
    assert (cut["estimated"], cut["stop_reason"], cut["retry_of"]) == (1, "cut", None) and cut["cost_usd"] > 0
    assert (paid["estimated"], paid["cost_usd"], paid["stop_reason"], paid["retry_of"]) == (0, .01, "stop", cut["request_id"])


async def test_a_reply_with_a_packet_that_cannot_be_read_keeps_its_words_and_is_charged(conn, make_turn):
    turn = make_turn("openrouter", [garbled_stream])
    outcome = await turn.loop.run()
    with pytest.raises(AgentFailure):
        turn.loop.reply(outcome)
    assert [reply.text for reply in turn.replies] == [SAID + "…"]
    assert [row[0] for row in conn.execute("SELECT cost_usd > 0 FROM spend WHERE estimated AND stop_reason = 'cut'")] == [1]


async def test_a_reply_that_failed_before_it_began_is_not_charged(conn, make_turn):
    failed = event_stream([data_line({"error": {"code": 500, "message": "boom"}})])
    turn = make_turn("openrouter", [lambda: failed, paid_stream])
    await turn.loop.run()
    assert [tuple(row) for row in conn.execute("SELECT estimated, retry_of, cost_usd FROM spend")] == [(0, None, .01)] * 2
    assert turn.requests == 3
