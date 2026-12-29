import asyncio
import dataclasses
import json
import logging
import sqlite3
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import httpx
import pytest

from raphael_core.agent import service
from raphael_core.agent.history import VOICE, AgentHistory
from raphael_core.agent.policy import Tier
from raphael_core.agent.service import AgentService
from raphael_core.failures import Failure, Missing
from raphael_core.brain.openrouter import ChatToolCall, ChatTurn, OpenRouterError, TextCompletion
from raphael_core.brain.secrets import MemoryKeyStore
from raphael_core.brain.settings import SettingsStore
from raphael_core.brain.spend import SpendTracker
from raphael_core.protocol import INVALID_PARAMS, RpcError
from raphael_core.router import Router as RpcRouter

from .conftest import FakeBackground, chat, prediction_args, prediction_delivery, prediction_reply, unseen_run

KEY = "sk-or-v1-test"
NOW_MS = int(datetime(2026, 10, 20, 6, 5, tzinfo=timezone.utc).timestamp() * 1000)
LOCAL_NOW = datetime(2026, 10, 20, 14, 5, 9, tzinfo=timezone(timedelta(hours=8)))
METHODS = [
    "agent.ask",
    "agent.cancel",
    "agent.confirm",
    "agent.history.clear",
    "agent.history.delete",
    "agent.history.list",
    "agent.history.retract", "agent.history.rewind",
    "agent.history.search",
    "agent.history.send_now",
    "agent.history.sent",
    *("agent.history.side." + name for name in ("ask", "delete", "list", "read", "stop")), "agent.history.stop",
    "agent.history.version",
    "agent.permission_input", "agent.predict_next",
    "agent.react",
    "brains.cli",
    "brains.cli_disconnect",
    "brains.cli_login",
    "conversations.clear",
    "conversations.list",
    "messages.search",
    "pages.export", "pages.file_frame",
    "pages.open",
    "pages.state",
    "pages.tool_call",
    "pages.video_base",
    "pages.viewing",
    "quota.list",
    "usage.allowances",
]
GEOCODING = {
    "results": [
        {"name": "Taipei", "latitude": 25.04776, "longitude": 121.53185, "country": "Taiwan"}
    ]
}
FORECAST = {
    "current": {"temperature_2m": 24.1, "weather_code": 2},
    "daily": {
        "temperature_2m_max": [27.3, 26.0],
        "temperature_2m_min": [21.0, 20.5],
        "precipitation_probability_max": [40, 70],
        "weather_code": [3, 61],
    },
}


async def until(predicate, timeout=5.0):
    deadline = asyncio.get_running_loop().time() + timeout
    while not predicate():
        assert asyncio.get_running_loop().time() < deadline, "timed out waiting for a condition"
        await asyncio.sleep(0.005)


class Clock:
    def __init__(self, now=1000.0):
        self.now = now

    def __call__(self):
        return self.now


def spoken(prefix="答", text="台北現在 24 度，多雲。", detail="", cost=0.0009):
    return dataclasses.replace(chat(json.dumps({"prefix": prefix, "text": text, "detail": detail})), cost_usd=cost)


def found(text="明天台北有雨。", cost=0.012, sources=()):
    return TextCompletion(
        text=text, model="openai/gpt-6-luna", cost_usd=cost, prompt_tokens=800,
        completion_tokens=40, latency_ms=1800, sources=list(sources),
    )  # fmt: skip


class Meteo:
    def __init__(self):
        self.requests: list[httpx.Request] = []
        self.on_request = None
        self.down = False
        self.http = httpx.AsyncClient(transport=httpx.MockTransport(self._handle))

    async def _handle(self, request):
        self.requests.append(request)
        if self.on_request is not None:
            await self.on_request(request)
        if self.down:
            raise httpx.ConnectError("no route")
        body = GEOCODING if request.url.host.startswith("geocoding") else FORECAST
        return httpx.Response(200, json=body)


class Rig:
    def __init__(self, conn, client, **service_kwargs):
        self.conn = conn
        self.client = client
        self.keys = MemoryKeyStore()
        self.keys.set(KEY)
        self.wall = Clock(NOW_MS)
        self.clock = Clock()
        self.meteo = Meteo()
        self.settings = SettingsStore(conn)
        if not self.settings.chosen("agent_model"):
            self.settings.set("agent_model", "openai/gpt-6-luna")
        self.history = AgentHistory(conn, self.wall)
        self.spend = SpendTracker(conn, now_ms=self.wall, tz=timezone.utc)
        kwargs = {
            "now_ms": self.wall,
            "tz": timezone.utc,
            "clock": self.clock,
            "http": self.meteo.http,
            "now": lambda: LOCAL_NOW,
            "background": FakeBackground(),
        }
        if "gate" not in service_kwargs:
            from harness_kit import offline_gate
            kwargs["gate"] = offline_gate(conn, service_kwargs.get("plugins"), now_ms=self.wall)
        self.service = AgentService(conn, client, self.keys, **{**kwargs, **service_kwargs})
        self.rpc = RpcRouter()
        self.service.register(self.rpc)

    async def call(self, method, params=None):
        return await self.rpc.call(method, params)

    async def ask(self, text, *, session="s1", language="zh-TW", target_app=None):
        return await self.call(
            "agent.ask",
            {"session_id": session, "text": text, "ui_language": language, "target_app": target_app,
             "source": "voice"},
        )

    async def confirm(self, confirm_id, approved=True):
        return await self.call("agent.confirm", {"id": confirm_id, "approved": approved})

    async def turns(self, **params):
        return (await self.call("agent.history.list", params))["turns"]

    def spent(self):
        return [tuple(r) for r in self.conn.execute("SELECT purpose, model, cost_usd FROM spend")]

    def seed(self, question, text, *, detail=None, route="answer", prefix="答", status="done", conversation_id=None):
        return self.history.add(
            session_id="old", question=question, route=route, prefix=prefix, text=text,
            detail=detail, status=status,
            conversation_id=conversation_id or self.service.conversations.main(0),
        )  # fmt: skip

    async def aclose(self):
        await self.service.aclose()
        await self.meteo.http.aclose()


@pytest.fixture
async def make_rig(conn, client):
    rigs = []

    def make(**service_kwargs):
        rig = Rig(conn, client, **service_kwargs)
        rigs.append(rig)
        return rig

    yield make
    for rig in rigs:
        await rig.aclose()


@pytest.fixture
def rig(make_rig):
    return make_rig()


def test_the_assistant_and_cli_brain_methods_are_registered(rig):
    assert rig.rpc.methods() == METHODS


def seed_prediction_turn(rig, question="Draft an outline", text="The outline is ready.", **options):
    return rig.history.add(**{
        "session_id": "prediction", "question": question, "route": "answer", "prefix": "", "text": text,
        "status": "done", "source": service.TYPED, "conversation_id": rig.service.conversations.main(0),
        **options,
    })


async def predict(rig, turn_id):
    return await rig.call("agent.predict_next", {"turn_id": turn_id})


async def prediction_ask(rig, *, session="outline", source=service.TYPED):
    return await rig.service.ask(session, "Draft an outline", "en", source=source)


async def test_next_prediction_reuses_the_last_request_and_records_its_usage(rig, client):
    from raphael_core.agent import prediction

    first = prediction_reply("", cache_read=0, calls=[ChatToolCall("list", "find_tools", {"query": "calendar"}, json.dumps({"query": "calendar"}))])
    sent, final = prediction_delivery()
    final.responses_output = [{"type": "message", "content": [{"type": "output_text", "text": final.content}]}]
    client.chats.extend([first, sent, final, prediction_reply("Write the first section")])
    turn = await prediction_ask(rig, source=VOICE)
    await until(lambda: len(client.chat_calls) == 4)
    assert await predict(rig, turn["turn_id"]) == {"text": "Write the first section"}
    assert await predict(rig, turn["turn_id"]) == {"text": ""}
    _, _, last, suggestion = client.chat_calls
    assert [m["role"] for m in last["messages"]] == ["system", "user", "assistant", "tool", "assistant", "tool"]
    assert suggestion["messages"] == [
        *last["messages"], {"role": "assistant", "content": final.content, "responses_output": final.responses_output},
        {"role": "user", "content": prediction.INSTRUCTION},
    ]
    assert last["tools"] and suggestion["tools"] == last["tools"]
    system = last["messages"][0]["content"]
    assert "send_message" in system
    assert "your usual JSON object" in prediction.INSTRUCTION and '"text"' in prediction.INSTRUCTION
    for option in ("model", "session", "cache_ttl", "reasoning_effort", "tool_choice"):
        assert suggestion.get(option) == last.get(option)
    assert 0 < suggestion["max_tokens"] <= 96
    assert suggestion["timeout_s"] <= 15
    assert rig.conn.execute(
        "SELECT turn_id, cache_read_tokens, cache_write_tokens, completion_tokens FROM spend WHERE job=?",
        ("next_message_prediction",),
    ).fetchall()[0][:] == (turn["turn_id"], 300, 7, 8)
    assert all("Write the first section" not in item["text"]
               for item in rig.history.messages([turn["turn_id"]])[turn["turn_id"]])


@pytest.mark.parametrize("source, enabled, cache_read", [
    (service.TYPED, True, 0), (service.TYPED, False, 30), ("routine", True, 30),
])
async def test_next_prediction_skips_cold_disabled_and_background_turns(rig, client, source, enabled, cache_read):
    rig.settings.set("next_message_prediction", enabled)
    client.chats.extend(prediction_delivery(cache_read))
    turn = await prediction_ask(rig, source=source)
    assert rig.service.turn(turn["turn_id"]).status == "done"
    assert await predict(rig, turn["turn_id"]) == {"text": ""}
    assert len(client.chat_calls) == 2 and not client.text_calls


@pytest.mark.parametrize("stop", [False, True])
async def test_next_prediction_skips_turns_that_did_not_finish_normally(rig, client, stop):
    entered = asyncio.Event()

    async def interrupted(**kwargs):
        entered.set()
        if stop:
            await asyncio.Future()
        raise OpenRouterError(401, "auth", "")

    client.chats.append(interrupted)
    ask = asyncio.create_task(prediction_ask(rig))
    await asyncio.wait_for(entered.wait(), 2)
    turn_id = rig.history.for_session("outline")[0].id
    if stop:
        assert await predict(rig, turn_id) == {"text": ""}
        await rig.call("agent.cancel", {"session_id": "outline"})
    await ask
    assert rig.service.turn(turn_id).status == ("cancelled" if stop else "error")
    assert await predict(rig, turn_id) == {"text": ""}
    assert len(client.chat_calls) == 1 and not client.text_calls


@pytest.mark.parametrize("cached_final", [False, True])
async def test_next_prediction_skips_a_cold_final_request_or_a_queued_turn(rig, client, cached_final):
    first = prediction_reply("", cache_read=300, calls=[
        ChatToolCall("lookup", "find_tools", {"query": "calendar"}, json.dumps({"query": "calendar"})),
    ])
    client.chats.extend([first, *prediction_delivery(300 if cached_final else 0)])
    if cached_final:
        seed_prediction_turn(rig, status="queued")
    turn = await prediction_ask(rig)
    assert rig.service.turn(turn["turn_id"]).status == "done"
    assert await predict(rig, turn["turn_id"]) == {"text": ""}
    assert len(client.chat_calls) == 3 and not client.text_calls


async def test_next_prediction_goes_on_beside_a_routine_run_the_owner_is_shown_nothing_of(rig, client):
    quiet = seed_prediction_turn(rig, "Patrol", "", session_id="routine:1", route="routine", source="routine", status="running")
    unseen_run(rig.conn, quiet)
    client.chats.extend([*prediction_delivery(), prediction_reply("Write the first section")])
    turn = await prediction_ask(rig)
    assert await predict(rig, turn["turn_id"]) == {"text": "Write the first section"}


@pytest.mark.parametrize("change", ["edited", "queue", "disabled"])
async def test_next_prediction_rechecks_the_turn_and_queue_after_waiting(rig, client, change):
    release = asyncio.Event()

    async def delayed(**kwargs):
        await release.wait()
        return prediction_reply("Write the first section")

    client.chats.extend([*prediction_delivery(), delayed])
    turn = await prediction_ask(rig)
    waiting = asyncio.create_task(predict(rig, turn["turn_id"]))
    await asyncio.sleep(0)
    assert not waiting.done()
    if change == "edited":
        with rig.conn:
            rig.conn.execute("UPDATE agent_turns SET text=? WHERE id=?", ("An edited answer.", turn["turn_id"]))
    elif change == "queue":
        seed_prediction_turn(rig, status="queued")
    else:
        rig.settings.set("next_message_prediction", False)
    release.set()
    assert await waiting == {"text": ""}
    assert await predict(rig, turn["turn_id"]) == {"text": ""}


@pytest.mark.parametrize("answer, shown", [
    ('{"text":"甚麼安全限制？我不是都開了嗎？","messages":["甚麼安全限制？我不是都開了嗎？"],"memory":[],"need":{}}',
     "甚麼安全限制？我不是都開了嗎？"),
    ('{"prefix":"","text":"Write the first section","detail":""}', "Write the first section"),
    ('{"messages":["Write the first section"],"memory":[],"need":{}}', "Write the first section"),
    ('{"text":"Write the first', ""),
    ('{"text":"","messages":[],"memory":[],"need":{}}', ""),
    ('{"text":"' + "x" * 81 + '"}', ""),
])
async def test_next_prediction_reads_the_words_of_an_answer_in_the_reply_format(rig, client, answer, shown):
    client.chats.extend([*prediction_delivery(), prediction_reply(answer)])
    turn = await prediction_ask(rig)
    assert await predict(rig, turn["turn_id"]) == {"text": shown}


@pytest.mark.parametrize("response", [
    prediction_reply(""), prediction_reply("First line\nSecond line"), prediction_reply("x" * 81),
    prediction_reply(" " + "x" * 80),
    prediction_reply("Run it", calls=[ChatToolCall("unused", "connections_list", {}, "{}")]),
    OpenRouterError(503, "error", ""),
])
async def test_next_prediction_discards_unusable_answers_without_publishing_or_running_tools(rig, client, response):
    client.chats.extend([*prediction_delivery(), response])
    turn = await prediction_ask(rig)
    messages = rig.history.messages([turn["turn_id"]])
    assert await predict(rig, turn["turn_id"]) == {"text": ""}
    assert len(client.chat_calls) == 3 and not client.text_calls
    assert rig.history.messages([turn["turn_id"]]) == messages
    assert all(step.kind != "tool" for step in rig.history.steps([turn["turn_id"]]).get(turn["turn_id"], []))


@pytest.mark.parametrize("moved", [False, True])
async def test_next_prediction_waits_for_the_reply_and_drops_it_when_a_new_turn_starts(rig, client, moved):
    started, release, stopped = asyncio.Event(), asyncio.Event(), asyncio.Event()

    async def delayed(**kwargs):
        started.set()
        try:
            await release.wait()
        finally:
            stopped.set()
        return prediction_reply("Write the first section")

    client.chats.extend([*prediction_delivery(), delayed])
    turn = await prediction_ask(rig)
    await asyncio.wait_for(started.wait(), 1)
    waiting = asyncio.create_task(predict(rig, turn["turn_id"]))
    await asyncio.sleep(0)
    assert not waiting.done()
    if moved:
        client.chats.extend(prediction_delivery(0))
        await prediction_ask(rig, session="new-outline")
        await asyncio.wait_for(stopped.wait(), 1)
    release.set()
    assert await waiting == {"text": "" if moved else "Write the first section"}


async def test_next_prediction_cuts_a_provider_request_at_the_deadline(rig, client, monkeypatch):
    from raphael_core.agent import prediction

    cancelled = asyncio.Event()

    async def slow(**kwargs):
        try:
            await asyncio.Future()
        finally:
            cancelled.set()

    monkeypatch.setattr(prediction, "TIMEOUT_S", 0.05)
    client.chats.extend([*prediction_delivery(), slow])
    turn = await prediction_ask(rig)
    await asyncio.wait_for(cancelled.wait(), 1)
    assert await predict(rig, turn["turn_id"]) == {"text": ""}
    assert rig.conn.execute("SELECT estimated FROM spend WHERE job='next_message_prediction'").fetchone()[0] == 1


@pytest.fixture
def prediction_cli(rig, monkeypatch):
    from raphael_core.agent.cli import loop as cli

    @asynccontextmanager
    async def mcp(tools, execute):
        yield SimpleNamespace(url="unused", token="unused", computer_url=None, new_run=lambda: None)

    monkeypatch.setattr(cli, "RaphaelMcp", mcp)
    monkeypatch.setattr(rig.service._cli_brains, "command", lambda name: ["fake"])
    monkeypatch.setattr(rig.service._cli_brains, "available", lambda *args, **kwargs: True)
    return cli


@pytest.fixture
def claude_child(monkeypatch, request):
    from raphael_core.agent.cli import drivers

    packets = asyncio.StreamReader()
    closed = asyncio.Event()
    commands, environs = [], []
    killing, release = asyncio.Event(), asyncio.Event()
    release.set()

    def packet(**fields):
        packets.feed_data((json.dumps(fields) + "\n").encode())

    class Child:
        stderr_tail = None

        def __init__(self, command, **options):
            commands.append(command)
            environs.append(options.get("environ") or {})
            self.process = SimpleNamespace(returncode=None, stdout=packets, stdin=SimpleNamespace(close=lambda: None, is_closing=lambda: False))

        async def start(self):
            pass

        async def send(self, message):
            if message.get("type") == "control_request":
                packet(type="control_response", response={"subtype": "error", "request_id": message["request_id"],
                                                           "error": "Unsupported control request"})
            else:
                for loop in request.getfixturevalue("rig").service._cli_loops:
                    await loop._tool("answer", "send_message", prediction_args())
                packet(type="result", subtype="success", result="Private.", session_id="native")

        async def kill(self):
            killing.set()
            await release.wait()
            self.process.returncode = 0
            closed.set()

    monkeypatch.setattr(drivers, "Child", Child)
    return SimpleNamespace(packet=packet, packets=packets, closed=closed, commands=commands, environs=environs,
                           killing=killing, release=release)


@pytest.mark.parametrize("ending", ["suggestion", "new_turn", "stop", "timeout", "disabled", "eof", "stop_during_cleanup"])
async def test_next_prediction_claude_drains_after_the_result(rig, client, prediction_cli, claude_child, monkeypatch, ending):
    from raphael_core.agent import prediction

    closed = claude_child.closed
    if ending == "timeout":
        monkeypatch.setattr(prediction, "TIMEOUT_S", 0.2)
    rig.settings.set("next_message_prediction", ending != "disabled")
    rig.settings.set("agent_model", "cli:claude:test-model")
    turn = await asyncio.wait_for(prediction_ask(rig), 4)
    assert turn["text"] == "The outline is ready."
    [command] = claude_child.commands
    if ending == "disabled":
        assert "--prompt-suggestions" not in command and closed.is_set()
    else:
        index = command.index("--prompt-suggestions")
        assert command[index + 1] == "true" and not closed.is_set()
    if ending == "new_turn":
        rig.settings.set("agent_model", "openai/gpt-6-luna")
        client.chats.extend(prediction_delivery(0))
        await prediction_ask(rig, session="new-outline")
    elif ending == "stop":
        await rig.call("agent.history.stop", {"session_id": "outline"})
    elif ending == "suggestion":
        claude_child.packet(type="prompt_suggestion", suggestion="Wrong conversation", session_id="different")
        claude_child.packet(type="prompt_suggestion", suggestion="Write the first section", uuid="one", session_id="native")
    elif ending == "eof":
        claude_child.packets.feed_eof()
    elif ending == "stop_during_cleanup":
        claude_child.release.clear()
        claude_child.packet(type="prompt_suggestion", suggestion="Write the first section", session_id="native")
        await asyncio.wait_for(claude_child.killing.wait(), 1)
        await rig.call("agent.cancel", {"session_id": "outline"})
        claude_child.release.set()
    await asyncio.wait_for(closed.wait(), 1)
    assert await predict(rig, turn["turn_id"]) == {"text": "Write the first section" if ending == "suggestion" else ""}


@pytest.mark.parametrize("mode", ["member", "no_tools", "structured", "compact"])
async def test_next_prediction_claude_asks_for_a_suggestion_only_on_an_ordinary_turn(rig, prediction_cli, claude_child, mode):
    if mode == "compact":
        from raphael_core.agent.cli.drivers import Driver

        driver = Driver("claude", ["fake"])
        events = [event async for event in driver.run(user="/compact", system="", endpoint="unused", token="unused",
                                                      permission=None, compact=True)]
        assert events[-1].kind == "final"
    else:
        loop = prediction_cli.CliLoop(
            brains=rig.service._cli_brains, sessions=rig.service._cli_sessions, member_id=0, model="cli:claude:test-model",
            ledger=service.Ledger(rig.spend), language="en", plain=mode == "member", system="", user="Draft an outline",
            tools=[], progress=lambda _: None, thinking=lambda _: None, event=lambda _: None, execute=None,
            no_tools=mode == "no_tools", structured={} if mode == "structured" else None,
        )
        loop.prompt_suggestions = True
        assert (await loop.run()).status == "done"
        if mode == "member":
            claude_child.packet(type="prompt_suggestion", suggestion="Write the first section", session_id="native")
            assert await asyncio.wait_for(loop.prediction, 1) == "Write the first section"
    [command] = claude_child.commands
    assert ("--prompt-suggestions" in command) == (mode == "member")
    [environ] = claude_child.environs
    assert environ.get("CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION") == ("true" if mode == "member" else None)
    assert claude_child.closed.is_set()


@pytest.mark.parametrize("brain", ["codex", "gemini", "cursor", "copilot"])
async def test_next_prediction_other_clis_make_no_extra_request(rig, prediction_cli, monkeypatch, brain):
    from raphael_core.agent.cli.drivers import Event

    launches = []

    class Driver:
        def __init__(self, name, command, **kwargs):
            launches.append(name)

        async def run(self, **options):
            assert not options.get("prompt_suggestions")
            await next(iter(rig.service._cli_loops))._tool("answer", "send_message", prediction_args())
            yield Event("final", "Private.")

        async def interrupt(self):
            pass

    monkeypatch.setattr(prediction_cli, "Driver", Driver)
    rig.settings.set("agent_model", f"cli:{brain}:test-model")
    turn = await prediction_ask(rig)
    assert turn["text"] == "The outline is ready."
    assert await predict(rig, turn["turn_id"]) == {"text": ""}
    assert launches == [brain]


@pytest.mark.parametrize(
    "params",
    [
        {},
        {"session_id": "s", "text": "x"},
        {"session_id": "", "text": "x", "ui_language": "en"},
        {"session_id": 5, "text": "x", "ui_language": "en"},
        {"session_id": "s", "text": 5, "ui_language": "en"},
        {"session_id": "s", "text": None, "ui_language": "en"},
        {"session_id": "s", "text": "x", "ui_language": 5},
        {"session_id": "s", "text": "x", "ui_language": "en", "target_app": 5},
    ],
)
async def test_ask_checks_its_params(rig, client, params):
    with pytest.raises(RpcError) as e:
        await rig.call("agent.ask", params)
    assert e.value.code == INVALID_PARAMS
    assert client.calls == 0


@pytest.mark.parametrize(
    ("method", "params"),
    [
        ("agent.confirm", {}),
        ("agent.confirm", {"id": "x"}),
        ("agent.confirm", {"approved": True}),
        ("agent.confirm", {"id": 5, "approved": True}),
        ("agent.confirm", {"id": "x", "approved": "yes"}),
        ("agent.confirm", {"id": "x", "approved": 1}),
        ("agent.cancel", {}),
        ("agent.cancel", {"session_id": ""}),
        ("agent.cancel", {"session_id": 5}),
        ("agent.history.list", {"limit": "5"}),
        ("agent.history.list", {"limit": True}),
        ("agent.history.list", {"limit": 2.5}),
        ("agent.history.list", {"before_id": "5"}),
    ],
)
async def test_the_other_methods_check_their_params(rig, method, params):
    with pytest.raises(RpcError) as e:
        await rig.call(method, params)
    assert e.value.code == INVALID_PARAMS


async def test_an_answer_follows_owner_words_instead_of_the_ui_language(rig, client):
    client.chats.append(spoken("Answer", "It is 14:05.", ""))
    result = await rig.ask("what time is it", language="ja")
    assert result["prefix"] == "解" and result["text"] == "It is 14:05."
    system = client.chat_calls[0]["messages"][0]["content"]
    assert "Reply ONLY in" not in system
    assert "Otherwise answer in the language of the owner's latest message, not a lesson's" in system
    assert "Without one, use the interface language." in system


@pytest.mark.parametrize("ui", ["zh-TW", "en", "ja"])
@pytest.mark.parametrize(("variant", "authored", "expected"), [
    ("zh-TW", "软件资料已检查。", "軟體資料已檢查。"),
    ("zh-HK", "软件资料已检查。", "軟件資料已檢查。"),
    ("zh-CN", "資料已檢查。", "资料已检查。"),
    ("zh-TW", "日本の学校へ行きます。", "日本の学校へ行きます。"),
])
async def test_structured_api_answer_uses_owner_script_independently_of_ui(rig, client, ui, variant, authored, expected):
    rig.settings.set("languages", [variant])
    client.chats.append(spoken("Answer", authored, authored))
    result = await rig.ask("Please explain", language=ui)
    assert len(client.chat_calls) == 1
    saved = rig.history.get(result["turn_id"])
    assert result["text"] == saved.text == expected


async def test_an_answer_keeps_complete_history_below_half_window(rig, client):
    for n in range(8):
        rig.seed(f"question {n}", f"answer {n}")
    client.chats.append(spoken())
    await rig.ask("那明天呢")
    user = str(client.chat_calls[0]["messages"][1:])
    assert all(f"question {n}" in user for n in range(8))


async def test_small_talk_is_a_short_reply_from_the_model(rig, client):
    client.chats.append(spoken("答", "不客氣。"))
    result = await rig.ask("謝謝")
    assert (result["prefix"], result["text"]) == ("答", "不客氣。")
    assert len(client.chat_calls) == 1 and not client.json_calls


async def test_the_context_holds_what_was_answered_and_what_did_not_finish(rig, client):
    rig.seed("kept", "kept answer")
    rig.seed("refused", "the stored no", status="denied")
    rig.seed("failed", "the stored apology", status="error")
    rig.seed("waiting", "ask", status="confirm")
    client.chats.append(spoken())
    await rig.ask("continue")
    user = str(client.chat_calls[0]["messages"][1:])
    assert "kept answer" in user
    assert "refused" in user and "failed" in user
    assert user.count("did not finish") == 2
    assert "Raphael: the stored no" not in user and "Raphael: the stored apology" not in user
    assert "waiting" not in user


async def test_an_unclear_request_is_answered_by_the_harness(rig, client):
    client.chats.append(ChatTurn('{"prefix":"Question","text":"Which example should I explain?"}', [], "fake/model", 0, 0, 0, 0))
    result = await rig.ask("An unclear example", language="en")
    assert (result["prefix"], result["text"]) == ("Question", "Which example should I explain?")
    assert client.json_calls == []
    assert (await rig.turns())[0]["route"] == "answer"



@pytest.mark.parametrize("text", ["", "   ", "\n"])
async def test_an_empty_request_is_not_understood_and_costs_nothing(rig, client, text):
    result = await rig.ask(text)
    assert (result["prefix"], result["text"]) == ("否", "無法辨識指示。請再說一次。")
    assert client.calls == 0


async def test_the_model_of_the_settings_answers(rig, client):
    rig.settings.set("agent_model", "anthropic/claude-haiku-5.5")
    client.chats.append(spoken())
    await rig.ask("你好")
    assert client.chat_calls[0]["model"] == "anthropic/claude-haiku-5.5"


@pytest.mark.parametrize(
    ("key", "saved"),
    [("agent_model", '"  "'), ("agent_city", '""')],
)
async def test_a_saved_setting_that_is_not_valid_reads_as_its_default(rig, client, key, saved):
    rig.conn.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", (key, saved))
    if key == "agent_model":
        assert rig.service._read_settings().model == ""
        return
    client.chats.append(spoken())
    await rig.ask("天氣")
    assert client.chat_calls[0]["model"] == "openai/gpt-6-luna"
    assert rig.meteo.requests == []
    assert not rig.service._read_settings().city
    assert len(client.chat_calls) == 1


async def test_without_a_key_every_voice_request_is_refused_with_the_reason(
    rig, client
):
    rig.keys.clear()
    command = await rig.ask("mute")
    result = await rig.ask("weather")
    assert command["text"] == result["text"]
    assert (result["prefix"], result["text"]) == ("否", "回答用的模型目前連不上，換一個模型就好。")
    assert client.calls == 0 and rig.meteo.requests == []
    assert [t["status"] for t in await rig.turns()] == ["error", "error"]


async def test_over_the_monthly_limit_spoken_requests_are_blocked(
    rig, client
):
    rig.settings.set("monthly_limit_usd", 1)
    rig.spend.record(purpose="cleanup", model="m", cost_usd=1.0, prompt_tokens=1, completion_tokens=1)
    command = await rig.ask("open example.com", language="en")
    result = await rig.ask("hello", language="en")
    assert command["text"] == result["text"]
    assert rig.history.get(result["turn_id"]).status == "error" and "monthly spending limit of US$1" in result["text"]
    assert "Settings > Usage" in result["text"]
    assert client.calls == 0


async def test_offline_every_voice_request_is_refused_with_the_reason(
    rig, client, monkeypatch
):
    async def no_wait(_):
        pass
    monkeypatch.setattr("raphael_core.agent.narration.asyncio.sleep", no_wait)
    network = OpenRouterError(0, "network", "offline")
    client.chats.extend([network] * 8)
    command = await rig.ask("打開 youtube.com")
    result = await rig.ask("台北天氣如何")
    assert command["text"] == result["text"]
    assert (result["prefix"], result["text"]) == ("否", Failure("network", "").sentence("openai/gpt-6-luna", "zh-TW"))


async def test_a_key_store_that_fails_is_a_key_that_does_not_work(rig, client, caplog):
    class Broken:
        def get(self):
            raise RuntimeError(f"vault locked: {KEY}")

    rig.service._keys = Broken()
    with caplog.at_level(logging.DEBUG):
        result = await rig.ask("你好")
    assert (result["prefix"], result["text"]) == ("否", "回答用的模型目前連不上，換一個模型就好。")
    assert client.calls == 0 and KEY not in caplog.text


async def test_a_key_openrouter_refuses_is_still_auth_after_the_harness_attempt(rig, client):
    client.chats.append(OpenRouterError(401, "auth", "bad key"))
    result = await rig.ask("你好")
    assert result["text"] == "回答用的模型目前連不上，換一個模型就好。" and client.json_calls == []
    (turn,) = await rig.turns()
    assert turn["steps"][-1]["missing"] == Missing("openrouter", "provider", "broken", "models").wire()
    assert turn["failure"] == {"kind": "auth_expired", "provider": "openrouter", "resets_at": None}


async def test_every_failure_is_an_answer_never_an_rpc_error(rig, client):
    client.chats.append(RuntimeError("failed"))
    result = await rig.ask("你好")
    assert result["status"] == "done" and result["prefix"] == "否"


async def test_an_id_nobody_issued_is_a_refusal(rig):
    done = await rig.confirm("00000000-0000-0000-0000-000000000000", True)
    assert done["status"] == "done" and done["prefix"] == "否" and done["turn_id"] == 0


async def test_the_refusal_for_an_unknown_id_is_in_the_language_last_spoken(rig, client):
    client.chats.append(spoken("Answer", "Hello."))
    await rig.ask("hi", language="en")
    done = await rig.confirm("nope", True)
    assert (done["prefix"], done["text"]) == ("Negative", "No response in time. Nothing was executed.")


async def test_cancelling_a_request_that_is_still_thinking_ends_it_and_nothing_is_done(
    make_rig, client
):
    notices = []
    rig = make_rig(notify=lambda method, params: notices.append((method, params)))

    async def hang(**kwargs):
        await asyncio.sleep(30)

    client.chats.append(hang)
    asking = asyncio.ensure_future(rig.ask("打開 YouTube"))
    await until(lambda: client.chat_calls)
    [pending] = await rig.turns()
    assert pending["status"] == "running"
    notices.clear()
    assert await rig.call("agent.cancel", {"session_id": "s1"}) == {}
    result = await asyncio.wait_for(asking, 2)
    assert result == {"status": "done", "turn_id": 0, "prefix": "了", "text": "已取消。"}
    [cancelled] = await rig.turns()
    assert cancelled["status"] == "cancelled" and not cancelled["messages"] and not client.json_calls
    assert ("agent.turn", {"turn_id": pending["id"], "member_id": 0, "failure": None}) in notices


async def test_a_request_that_arrives_after_its_cancel_is_cancelled_and_runs_nothing(
    rig, client
):
    assert await rig.call("agent.cancel", {"session_id": "s1"}) == {}
    result = await rig.ask("打開 YouTube")
    assert result == {"status": "done", "turn_id": 0, "prefix": "了", "text": "已取消。"}
    assert client.json_calls == [] and not client.chat_calls and await rig.turns() == []


async def test_a_cancel_holds_only_its_own_session_and_only_for_a_while(rig, client):
    await rig.call("agent.cancel", {"session_id": "s1"})
    client.chats.extend([spoken("答", "Yes."), spoken("答", "No.")])
    assert (await rig.ask("Allowed?", session="s2"))["text"] == "Yes."
    rig.clock.now += service.CANCELLED_MEMORY_S
    assert (await rig.ask("Allowed now?", session="s1"))["text"] == "No."
    assert len(client.chat_calls) == 2


async def test_cancelling_another_session_does_not_end_a_request(make_rig, client):
    rig = make_rig()
    gate = asyncio.Event()

    async def slow(**kwargs):
        await gate.wait()
        return spoken("答", "Ready.")

    client.chats.append(slow)
    asking = asyncio.ensure_future(rig.ask("Ready?"))
    await until(lambda: client.chat_calls)
    await rig.call("agent.cancel", {"session_id": "other"})
    gate.set()
    assert (await asyncio.wait_for(asking, 2))["text"] == "Ready."


async def test_cancelling_the_handler_itself_is_not_mistaken_for_a_cancel_request(
    make_rig, client
):
    rig = make_rig()

    async def hang(**kwargs):
        await asyncio.sleep(30)

    client.chats.append(hang)
    asking = asyncio.ensure_future(rig.ask("你好"))
    await until(lambda: client.chat_calls)
    asking.cancel()
    with pytest.raises(asyncio.CancelledError):
        await asking


async def test_a_long_question_is_taken_whole(rig, client):
    question = "請把聲音關掉，" + "因為我正在開一個很長的會議，" * 200
    assert len(question) > 2000
    client.chats.append(spoken())
    await rig.ask(question)
    assert [t["question"] for t in await rig.turns()] == [question]


async def test_the_history_lists_the_newest_turn_first_with_the_fields_the_app_reads(rig, client):
    for n in range(3):
        client.chats.append(spoken())
        await rig.ask(f"靜音 {n}")
    turns = await rig.turns()
    assert [t["question"] for t in turns] == ["靜音 2", "靜音 1", "靜音 0"]
    assert turns[0]["id"] > turns[1]["id"] > turns[2]["id"] > 0
    assert set(turns[0]) == {
        "id", "read_id", "created_at_ms", "question", "route", "prefix", "text", "detail", "status",
        "session_id", "source", "cost_usd", "model", "attachments", "steps", "task", "member_id",
        "peer_id", "messages", "conversation_id", "scope", "room_id", "thread_id", "pages",
        "reactions", "failure", "rewind_candidate",
    }  # fmt: skip


@pytest.mark.parametrize("when", [{"webhook":True}, {"app":"sample","event":{"tool":"mcp:sample/read","arguments":{},"items":"items","id":"id"},"filter":{"field":"label","equals":"review"}}])
async def test_routine_history_exposes_the_trigger_without_secret_or_prompt(rig, when):
    import json
    from raphael_core.members.store import MemberStore
    routine = MemberStore(rig.conn).create_routine(member_id=0,title="Sample",prompt="Private instructions",schedule={"kind":"daily","time":"09:00"},next_run_ms=1)
    turn = rig.history.add(session_id="sample-routine",question="Sample",route="routine",prefix="",text="Sample report",status="error",source="routine")
    snapshot = {"id":routine.id,"schedule":None,"when":when,"app_name":"Sample"}
    with rig.conn:
        rig.conn.execute("INSERT INTO routine_runs(routine_id,started,status,turn_id,trigger_json) VALUES(?,1,'error',?,?)", (routine.id,turn,json.dumps(snapshot)))
    views = await rig.turns()
    assert views[0]["routine"] == snapshot
    assert "Private instructions" not in json.dumps(views)


@pytest.mark.parametrize("mirrored", [True, False])
async def test_routine_history_shows_a_mirrored_worker_step_once(rig, monkeypatch, mirrored):
    from raphael_core.agent.steps import step_view
    from raphael_core.background.tasks import TaskStore
    turn = rig.history.add(session_id="sample-routine", question="Sample routine", route="routine",
                           prefix="", text="Sample report", status="error", source="routine")
    store = TaskStore(rig.conn)
    task = store.create(session_id="sample-routine", language="en", text="Check sample")
    store.attach_turn(task, turn)
    store.add_step(task, kind="tool", tool="local_exec", outcome="timeout", reason="timeout")
    if not mirrored:
        with rig.conn:
            rig.conn.execute("DELETE FROM agent_steps WHERE turn_id=?", (turn,))
    monkeypatch.setattr(rig.service._background, "tasks_for_turns", lambda ids: {
        turn: ({"id": task, "state": "error"}, [step_view(step) for step in store.steps(task)])})
    [view] = await rig.turns()
    [step] = view["steps"]
    assert step["tool"] == "local_exec" and step["reason"] == "timeout"


async def test_the_history_pages_by_limit_and_before_id(rig):
    for n in range(7):
        rig.seed(f"q{n}", "a")
    first = await rig.turns(limit=3)
    assert [t["question"] for t in first] == ["q6", "q5", "q4"]
    second = await rig.turns(limit=3, before_id=first[-1]["id"])
    assert [t["question"] for t in second] == ["q3", "q2", "q1"]
    assert [t["question"] for t in await rig.turns(before_id=second[-1]["id"])] == ["q0"]


async def test_history_changes_return_only_invalidated_turns_and_bounded_forward_pages(rig):
    ids = [rig.seed(f"delta-{index}", "Retained reply") for index in range(160)]
    conversation = rig.service.conversations.main(0)
    first = await rig.call("agent.history.list", {"conversation_id": conversation, "after_id": ids[149], "turn_ids": [ids[2], ids[-1]], "limit": 3})
    assert first["delta"] is True and first["has_more"] is True
    assert {turn["id"] for turn in first["turns"]} == {ids[2], ids[-1], *ids[150:153]}
    assert first["removed_ids"] == []
    assert first["next_after_id"] == ids[152]
    second = await rig.call("agent.history.list", {"conversation_id": conversation, "after_id": first["next_after_id"], "limit": 50})
    assert [turn["id"] for turn in second["turns"]] == list(reversed(ids[153:]))
    assert second["has_more"] is False
    foreign = rig.history.add(session_id="foreign-delta", question="Private words", route="answer", prefix="", text="Private reply", status="done", member_id=7)
    missing = await rig.call("agent.history.list", {"conversation_id": conversation, "after_id": ids[-1], "turn_ids": [foreign, ids[-1] + 1000]})
    assert missing["turns"] == [] and missing["removed_ids"] == [foreign, ids[-1] + 1000]


@pytest.mark.parametrize("params", [
    {"after_id": -1}, {"after_id": True}, {"after_id": 0, "before_id": 1},
    {"after_id": 0, "around_id": 1}, {"turn_ids": [1]}, {"after_id": 0, "turn_ids": [True]},
    {"after_id": 0, "turn_ids": list(range(1, 52))}, {"after_id": 0, "turn_ids": "1"},
])
async def test_history_changes_reject_invalid_cursors_and_unbounded_ids(rig, params):
    with pytest.raises(RpcError) as error:
        await rig.call("agent.history.list", params)
    assert error.value.code == INVALID_PARAMS


async def test_the_history_gives_fifty_turns_by_default_and_at_most_two_hundred(rig):
    for n in range(210):
        rig.seed(f"q{n}", "a")
    assert len(await rig.turns()) == 50
    assert len(await rig.turns(limit=1000)) == 200
    assert len(await rig.turns(limit=0)) == 1
    assert len(await rig.turns(limit=-5)) == 1


async def test_the_history_search_finds_turns_of_the_whole_history_in_the_shape_of_the_list(rig):
    old = rig.seed("下週的出差行程", "排好了。")
    for n in range(80):
        rig.seed(f"q{n}", "a")
    rig.seed("出差要帶什麼", "護照。")
    conversation = rig.service.conversations.main(0)
    found = (await rig.call("agent.history.search", {"query": "出差", "limit": 100, "conversation_id": conversation}))["turns"]
    assert {t["question"] for t in found} == {"下週的出差行程", "出差要帶什麼"}
    assert old in {t["id"] for t in found}
    listed = (await rig.turns(limit=1))[0]
    assert set(found[0]) == set(listed)
    assert [t["id"] for t in (await rig.call("agent.history.search", {"query": "上次說的出差行程", "conversation_id": conversation}))["turns"]][:1] == [old]
    assert (await rig.call("agent.history.search", {"query": "找不到的字串", "conversation_id": conversation}))["turns"] == []


async def test_history_search_returns_all_matches_unless_the_caller_limits_them(rig):
    for n in range(120):
        rig.seed(f"會議 {n}", "好。")
    conversation = rig.service.conversations.main(0)
    assert len((await rig.call("agent.history.search", {"query": "會議", "conversation_id": conversation}))["turns"]) == 120
    assert len((await rig.call("agent.history.search", {"query": "會議", "limit": 110, "conversation_id": conversation}))["turns"]) == 110
    assert len((await rig.call("agent.history.search", {"query": "會議", "limit": 0, "conversation_id": conversation}))["turns"]) == 1


@pytest.mark.parametrize(
    "params",
    [{}, {"query": ""}, {"query": "   "}, {"query": 5},
     {"query": "會議", "limit": "5"}, {"query": "會議", "limit": True}, {"query": "會議", "limit": 2.5}],
)  # fmt: skip
async def test_the_history_search_checks_its_params(rig, params):
    with pytest.raises(RpcError) as e:
        await rig.call("agent.history.search", params)
    assert e.value.code == INVALID_PARAMS


async def test_clearing_the_history_deletes_every_turn_and_counts_them(rig):
    for n in range(4):
        rig.seed(f"q{n}", "a")
    assert await rig.call("agent.history.clear", {}) == {"deleted": 4}
    assert await rig.turns() == []
    assert await rig.call("agent.history.clear", {}) == {"deleted": 0}


async def test_a_cleared_history_is_no_context(rig, client):
    rig.seed("secret question", "secret answer")
    await rig.call("agent.history.clear", {})
    client.chats.append(spoken())
    await rig.ask("continue")
    assert "secret" not in str(client.chat_calls[0]["messages"][1:])


async def test_the_turns_are_kept_past_the_retention_of_the_dictations(rig, client):
    rig.settings.set("history_retention_days", 7)
    old = rig.seed("old", "a")
    rig.wall.now += 400 * 86_400_000
    fresh = rig.seed("fresh", "a")
    client.chats.append(spoken())
    await rig.ask("靜音")
    questions = [t["question"] for t in await rig.turns()]
    assert "old" in questions and "fresh" in questions and old != fresh


async def test_a_question_that_died_with_the_last_process_is_expired_when_the_core_starts(
    make_rig, conn
):
    seeded = AgentHistory(conn, Clock(NOW_MS))
    seeded.add(
        session_id="gone", question="q", route="command", prefix="問", text="?", status="confirm"
    )
    rig = make_rig()
    assert (await rig.turns())[0]["status"] == "expired"


async def test_a_history_that_cannot_be_written_does_not_lose_the_answer(rig, client, caplog, monkeypatch):
    client.chats.append(spoken("答", "你好。"))
    resolve = rig.service._history.resolve

    def fail_on_finish(*args, **kwargs):
        if kwargs.get("status") == "done":
            raise sqlite3.OperationalError("cannot write the answer")
        resolve(*args, **kwargs)

    monkeypatch.setattr(rig.service._history, "resolve", fail_on_finish)
    with caplog.at_level(logging.WARNING):
        result = await rig.ask("你好")
    assert result == {"status": "done", "turn_id": 0, "prefix": "答", "text": "你好。"}
    assert "OperationalError" in caplog.text


async def test_the_cost_of_a_turn_is_everything_it_spent(rig, client):
    client.chats.append(dataclasses.replace(chat("", ("local_time", {})), cost_usd=0.012))
    client.chats.append(spoken(cost=0.0009))
    await rig.ask("明天有雨嗎")
    row = rig.conn.execute("SELECT cost_usd FROM agent_turns").fetchone()
    assert row[0] == pytest.approx(0.012 + 0.0009)
    assert rig.spend.month_total() == pytest.approx(row[0])
    assert {purpose for purpose, _, _ in rig.spent()} == {"agent"}


async def test_no_question_or_answer_or_city_is_logged(rig, client, caplog):
    rig.settings.set("agent_city", "我家那條秘密巷子")
    rig.meteo.down = True
    client.texts.append(OpenRouterError(503, "server", "秘密 message"))
    client.chats.append(spoken("答", "這是秘密的答案。"))
    with caplog.at_level(logging.DEBUG):
        await rig.ask("我的秘密問題")
    assert "秘密" not in caplog.text and KEY not in caplog.text


async def pending_command(make_rig, client, conn):
    from .test_local_command_flow import rig_with_command, COMMAND

    rig, _, _ = rig_with_command(make_rig, conn)
    rig.settings.set("action_mode", "ask")
    client.chats.append(chat("", ("local__local_exec", {"command": COMMAND})))
    return rig, await rig.ask("Check the processes.")


async def test_a_message_from_a_messaging_app_leaves_the_question_at_the_computer_alone(
    make_rig, client, conn
):
    rig, asked = await pending_command(make_rig, client, conn)
    client.chats.append(spoken("答", "好。"))
    await rig.call(
        "agent.ask",
        {"session_id": "telegram:42", "text": "你好", "ui_language": "zh-TW", "source": "telegram",
         "conversation_id": rig.service.conversations.create_task("Other conversation")},
    )
    client.chats.append(spoken("了", "Done."))
    assert (await rig.confirm(asked["confirm"]["id"], True))["text"] == "Done."
    assert not any(t["status"] == "denied" for t in await rig.turns())


async def test_a_message_from_a_messaging_app_ends_its_own_chats_waiting_question(rig, client):
    from raphael_core.agent.policy import Action
    own = rig.service._confirmations.open("telegram:42", 0, Action("sample_tool"), Tier.T2, "zh-TW")
    client.chats.append(spoken("答", "好。"))
    await rig.call(
        "agent.ask",
        {"session_id": "telegram:42", "text": "你好", "ui_language": "zh-TW", "source": "telegram"},
    )
    assert own.id not in rig.service._confirmations._pending


async def test_a_typed_question_answers_the_card_a_spoken_request_left_waiting(
    make_rig, client, conn
):
    rig, asked = await pending_command(make_rig, client, conn)
    from .test_narration import chat
    client.chats.append(chat('{"prefix":"答","text":"好。","detail":""}'))
    reply = await rig.call(
        "agent.ask",
        {"session_id": "app-1", "text": "你好", "ui_language": "zh-TW", "source": "app"},
    )
    assert reply["steered"] is True
    await until(lambda: rig.history.get(asked["turn_id"]).status == "done")
    assert (await rig.confirm(asked["confirm"]["id"], True))["prefix"] == "否"
    assert rig.service._confirmation_cards.get(asked["confirm"]["id"]).state == "denied"
    assert rig.history.get(asked["turn_id"]).text == "好。"
    assert "你好" in str(client.chat_calls[-1]["messages"])


async def test_stopping_a_session_ends_its_request_and_denies_its_question_only(make_rig, client, conn):
    rig, asked = await pending_command(make_rig, client, conn)
    assert rig.service.stop_session("telegram:42") is False
    assert rig.service.stop_session("s1") is True
    assert (await rig.turns())[0]["status"] == "cancelled"
    assert (await rig.confirm(asked["confirm"]["id"], True))["prefix"] == "否"
    client.chats.append(spoken("答", "好。"))
    assert (await rig.ask("你好"))["text"] == "好。"


async def test_stop_keeps_history_and_cancels_only_the_named_session(rig):
    stopped=[]
    async def cancel_session(session):
        stopped.append(session)
    rig.service._background.cancel_session=cancel_session
    turn=rig.history.add(session_id='typed-stop',question='Work',route='answer',prefix='',text='Completed action',status='done',source='app')
    assert (await rig.call('agent.history.stop',{'session_id':'typed-stop','member_id':0}))['stopped']
    assert stopped==['typed-stop']
    assert rig.history.get(turn).text=='Completed action'
    assert rig.service._was_cancelled('typed-stop')


async def test_send_now_closes_a_waiting_confirmation_without_a_cancellation_reply(make_rig, client, conn):
    rig, pending = await pending_command(make_rig, client, conn)
    assert pending["status"] == "confirm"
    prior = rig.history.get(pending["turn_id"])
    messages = rig.history.messages([prior.id])
    ask = service._Ask("queued", "Tell me about this report", "en", source="app", conversation_id=prior.conversation_id)
    queued, _ = rig.service._inbox.admit(ask, dict(text=ask.text, language=ask.language, source=ask.source))
    client.chats = [chat("The report is ready.")]

    assert (await rig.call("agent.history.send_now", {
        "session_id": ask.session_id, "member_id": 0, "turn_id": queued["turn_id"],
    }))["sent"] is True
    await until(lambda: not rig.service._drains)
    assert rig.history.get(prior.id).status == "superseded"
    settled = rig.history.messages([prior.id])[prior.id]
    assert settled[:-1] == messages[prior.id] and settled[-1]["kind"] == "event"
    assert json.loads(settled[-1]["text"])["outcome"] == "blocked"
    assert rig.history.get(queued["turn_id"]).status == "done"
    assert (await rig.confirm(pending["confirm"]["id"], True))["prefix"] == "否"


async def test_stop_of_work_that_asked_a_colleague_is_not_refused_by_the_exchange_it_wrote(rig):
    stopped=[]
    async def cancel_session(session):
        stopped.append(session)
    rig.service._background.cancel_session=cancel_session
    rig.history.add(session_id='asked',question='Make v14',route='answer',prefix='',text='',status='error',source='app')
    rig.history.add(session_id='asked',question='Who uses the computer?',route='exchange',prefix='',text='Nobody',status='done',source='member',
                    scope='exchange',member_id=7)
    assert (await rig.call('agent.history.stop',{'session_id':'asked','member_id':0}))['stopped']
    assert stopped==['asked'] and rig.service._was_cancelled('asked')
    rig.history.add(session_id='theirs',question='Private',route='answer',prefix='',text='',status='running',source='app',member_id=7)
    with pytest.raises(RpcError):
        await rig.call('agent.history.stop',{'session_id':'theirs','member_id':0})
    assert not rig.service._was_cancelled('theirs')


async def test_private_stop_rejects_a_room_source(rig):
    with rig.conn:
        room=rig.conn.execute("INSERT INTO rooms(name,created) VALUES ('Stop scope',1)").lastrowid
    thread=rig.conn.execute('SELECT id FROM room_threads WHERE room_id=?',(room,)).fetchone()[0]
    rig.history.add(session_id='room-task',question='Work',route='room',prefix='',text='',status='running',scope='room',room_id=room,thread_id=thread)
    with pytest.raises(RpcError):
        await rig.call('agent.history.stop',{'session_id':'room-task','member_id':0})
    assert not rig.service._was_cancelled('room-task')


async def test_answer_without_a_model_names_the_feature_and_makes_no_call(rig, client):
    rig.settings.set("agent_model", "")
    reply = await rig.call("agent.ask", {"session_id": "empty", "text": "Hello", "source": "app", "ui_language": "zh-TW"})
    assert reply["text"] == "回答還沒選模型，按輸入框右下角的模型選一個就好。"
    assert not client.chat_calls and not client.json_calls
    [turn] = await rig.turns()
    assert turn["failure"]["kind"] == "no_model"
