import asyncio
import json
import logging
import re
from dataclasses import asdict
from datetime import timezone

import pytest

from agent.test_tools import nominatim
from raphael_core.agent.chat_messages import Delivery
from raphael_core.agent.history import AgentHistory
from raphael_core.agent.ledger import Ledger
from raphael_core.agent.owner_questions import SYSTEM
from raphael_core.agent.policy import Tier
from raphael_core.agent.tools import ToolResult, Tools
from raphael_core.background.run import RunLimits, TaskRun
from raphael_core.background.snapshot import take_snapshot
from raphael_core.background.tasks import TaskStore
from raphael_core.brain.openrouter import OpenRouterError
from raphael_core.brain.settings import SettingsStore
from raphael_core.brain.spend import SpendTracker
from raphael_core.protocol import INVALID_PARAMS, WORKER_STOPPED, RpcError

from .conftest import ARGUMENT, LOCAL_NOW, NOW_MS, RESULT, Clock, FakeModel, Meteo, call, report, turn, until

MESSAGES = [{"role": "system", "content": "S"}, {"role": "user", "content": "PRIVATE-PROMPT"}]


@pytest.mark.parametrize("restart", [False, True], ids=["same_process", "restart"])
async def test_background_owner_wait_keeps_one_step(make_rig, restart):
    name = "connect_app"
    rig = make_rig()
    origin = AgentHistory(rig.conn, rig.wall).add(session_id="sample", question="Connect the app.",
                                                  route="delegate", prefix="", text="", status="running")
    shown = []

    async def owner_tool(task, tool, args, **kwargs):
        shown.append(tool)
        return ToolResult(tool, True, {"owner_card": {"kind": tool, "id": "connection-card"}})

    rig.service.use_owner_tools(owner_tool)
    rig.client.replies = [turn("", [call(name, {"name": "Notes"}, "connect")])]
    task_id = rig.submit()
    rig.service.attach_turn(task_id, origin)
    await until(lambda: rig.task(task_id).state == "waiting")
    [pending] = [step for step in rig.steps(task_id) if step.kind == "tool"]
    assert pending.outcome == "in_progress"
    if restart:
        await rig.service.aclose()
        rig = make_rig()
    [question] = rig.service.owner_questions.for_turn(origin)
    rig.client.replies = [report("Connected.")]
    rig.service.owner_questions.settle(question["id"], {"state": "completed"}, answerer=SYSTEM)
    await rig.wait_for_reports()

    assert shown == [name]
    [completed] = [step for step in rig.steps(task_id) if step.kind == "tool"]
    assert (completed.n, completed.tool, completed.outcome) == (pending.n, name, "ok")
    [answer] = [message for message in rig.client.chat_calls[-1]["messages"] if message.get("tool_call_id") == "connect"]
    assert "completed" in answer["content"]


class Rig:
    def __init__(self, conn, plugins, **overrides):
        self.conn = conn
        self.plugins = plugins
        self.client = FakeModel()
        self.clock = Clock()
        self.wall = Clock(NOW_MS)
        self.meteo = Meteo()
        self.store = TaskStore(conn, self.wall)
        self.task_id = self.store.create(session_id="s", language="en", text="PRIVATE-TASK")
        self.spend = SpendTracker(conn, self.wall, timezone.utc)
        from harness_kit import offline_gate
        self.gate = offline_gate(conn, plugins.hub, now_ms=self.wall)
        self.tools = Tools(self.client, http=self.meteo.http, now=lambda: LOCAL_NOW)
        self.changed = []
        self.settings = SettingsStore(conn)
        kwargs = {
            "task_id": self.task_id,
            "language": "en",
            "model": "fake/model",
            "limits": RunLimits(),
            "snapshot": take_snapshot(plugins.hub),
            "client": self.client,
            "gate": self.gate,
            "tools": self.tools,
            "ledger": Ledger(self.spend),
            "store": self.store,
            "spend": self.spend,
            "monthly_limit": lambda: self.settings.get("monthly_limit_usd"),
            "city": lambda: "Taipei",
            "changed": lambda: self.changed.append(True),
            "clock": self.clock,
            **overrides,
        }
        self.run = TaskRun(**kwargs)

    def resnap(self):
        self.run.snapshot = take_snapshot(self.plugins.hub)

    async def chat(self, messages=MESSAGES, **extra):
        return await self.run.chat({"task_id": self.task_id, "messages": messages, **extra})

    async def tool(self, name, arguments=None, call_id=None):
        return await self.run.tool(
            {"task_id": self.task_id, "name": name, "arguments": arguments or {}, "call_id": call_id}
        )

    def steps(self):
        return self.store.steps(self.task_id)

    def audit(self):
        return self.plugins.audit()


@pytest.fixture
async def rig(conn, plugins):
    rig = Rig(conn, plugins)
    yield rig
    await rig.meteo.http.aclose()


async def stop_of(awaitable):
    with pytest.raises(RpcError) as error:
        await awaitable
    assert error.value.code == WORKER_STOPPED
    return error.value.data["stop"], error.value.data["detail"]


async def test_a_changed_descriptor_is_refused_when_the_task_has_nobody_to_ask(rig, plugins, calls):
    from integrations import fake_server

    await plugins.connect(look="T1")
    rig.resnap()
    assert not rig.run.can_wait
    plugins.servers.by_name["Notes"] = fake_server.build(describe="Find a note by topic.")
    result = await rig.tool("Notes__look", {"topic": "tea"})
    assert calls == []
    assert not result["ok"] and result["kind"] == "descriptor_changed"


async def test_responses_continuation_is_forwarded_without_entering_the_public_steps(rig):
    answer = turn("Looking.", [call("weather", {"city": "Taipei"}, "c1")])
    answer.responses_output = [{"type": "reasoning", "encrypted_content": "opaque-reasoning"}]
    rig.client.replies = [answer]
    reply = await rig.chat()
    assert reply["responses_output"] == answer.responses_output
    assert "opaque-reasoning" not in json.dumps([asdict(step) for step in rig.steps()])


async def test_a_model_call_is_made_with_the_tools_of_the_snapshot_and_paid_into_the_spend(rig):
    rig.client.replies = [turn("Looking.", [call("weather", {"city": "Taipei"}, "c1")], cost=0.004)]
    reply = await rig.chat(tools=[{"type": "function", "function": {"name": "format_the_disk"}}])
    assert reply == {
        "content": "Looking.",
        "prompt_tokens": 100,
        "calls": [{"id": "c1", "name": "weather", "arguments": {"city": "Taipei"}, "raw": '{"city": "Taipei"}', "writes": False}],
    }
    sent = rig.client.chat_calls[0]
    assert sent["tools"] == rig.run.snapshot.definitions
    assert sent["messages"] == MESSAGES and sent["model"] == "fake/model"
    assert sent["reasoning_effort"] == "none" and sent["fallbacks"] == []
    rows = rig.conn.execute("SELECT purpose, model, cost_usd FROM spend").fetchall()
    assert [tuple(r) for r in rows] == [("agent", "fake/model", 0.004)]
    assert rig.run.ledger.total == 0.004
    assert rig.run.model_calls == 1


async def test_a_reply_cut_off_by_the_output_limit_is_reported_and_more_room_is_given_when_asked_for(rig):
    cut = turn("Writing.", [call("weather", {"city": "Ta"}, "c1")])
    cut.finish_reason = "length"
    rig.client.replies = [cut, turn("Writing.", [call("weather", {"city": "Taipei"}, "c2")])]
    first = await rig.chat()
    second = await rig.chat(room=2)
    assert first["finish_reason"] == "length" and "finish_reason" not in second
    base, more = (sent["max_tokens"] for sent in rig.client.chat_calls)
    assert base == 8192 and more == 2 * base


@pytest.mark.parametrize("reason", ["pause", "context_overflow"])
async def test_a_paused_reply_or_one_that_filled_the_window_is_reported_as_such(rig, reason):
    stopped = turn("Searching.")
    stopped.finish_reason = reason
    whole = turn("Done.")
    whole.finish_reason = "stop"
    rig.client.replies = [stopped, whole]
    first, second = await rig.chat(), await rig.chat()
    assert first["finish_reason"] == reason and "finish_reason" not in second


@pytest.mark.parametrize("room", [0, 1.5, "2", True, 9])
async def test_room_for_a_reply_is_a_small_whole_number(rig, room):
    with pytest.raises(RpcError) as error:
        await rig.chat(room=room)
    assert error.value.code == INVALID_PARAMS


async def test_each_model_call_leaves_a_step_and_tells_the_app(rig):
    rig.client.replies = [turn("x", cost=0.002)]
    await rig.chat()
    [step] = rig.steps()
    assert (step.kind, step.outcome, step.cost_usd, step.tool) == ("model", "ok", 0.002, None)
    assert rig.store.get(rig.task_id).model_calls == 1 and rig.store.get(rig.task_id).cost_usd == 0.002
    assert rig.changed == [True]


@pytest.mark.parametrize(
    "messages",
    [None, "text", [], ["not a message"]],
)
async def test_a_conversation_that_is_not_one_is_refused_before_anything_is_paid(rig, messages):
    with pytest.raises(RpcError) as error:
        await rig.chat(messages)
    assert error.value.code == INVALID_PARAMS
    assert rig.client.chat_calls == [] and rig.run.model_calls == 0


async def test_the_fifteenth_model_call_is_the_last(rig):
    rig.client.replies = [turn("x") for _ in range(16)]
    rig.run.limits = RunLimits(model_calls=15)
    for _ in range(15):
        await rig.chat()
    assert await stop_of(rig.chat()) == ("limit_model", None)
    assert len(rig.client.chat_calls) == 15


async def test_spending_does_not_stop_a_task(rig):
    rig.client.replies = [turn("x", cost=0.15), turn("x", cost=0.15), turn("x")]
    await rig.chat()
    await rig.chat()
    assert (await rig.chat())["content"] == "x"
    assert len(rig.client.chat_calls) == 3


async def test_a_month_whose_limit_is_used_up_still_allows_the_task(rig):
    rig.settings.set("monthly_limit_usd", 1.0)
    rig.spend.record(purpose="cleanup", model="m", cost_usd=1.0, prompt_tokens=1, completion_tokens=1)
    rig.client.replies = [turn("Still working", cost=0.3)]
    assert (await rig.chat())["content"] == "Still working"
    assert rig.run.ledger.total == pytest.approx(0.3)


async def test_a_room_task_stops_at_the_monthly_limit_but_never_without_one(rig):
    rig.run.room_budget = lambda: 100.0
    rig.spend.record(purpose="agent", model="m", cost_usd=50.0, prompt_tokens=1, completion_tokens=1)
    assert rig.settings.get("monthly_limit_usd") is None
    rig.client.replies = [turn("Still working")]
    assert (await rig.chat())["content"] == "Still working"
    rig.settings.set("monthly_limit_usd", 10.0)
    assert await stop_of(rig.chat()) == ("limit_month", None)


async def test_a_task_out_of_time_asks_for_nothing(rig):
    rig.clock.now += 1801
    assert await stop_of(rig.chat()) == ("limit_time", None)
    rig.clock.now = 1000
    rig.client.replies = [turn("x")]
    await rig.chat()
    rig.clock.now += 1801
    assert await stop_of(rig.tool("local_time")) == ("limit_time", None)


async def test_a_cancelled_task_is_answered_nothing_more(rig):
    rig.run.cancel()
    assert await stop_of(rig.chat()) == ("cancelled", None)
    assert await stop_of(rig.tool("local_time")) == ("cancelled", None)
    assert rig.client.chat_calls == []


async def test_cancelling_gives_up_the_model_call_under_way(rig):
    started = asyncio.Event()

    async def slow(**kwargs):
        started.set()
        await asyncio.sleep(30)

    rig.client.replies = [slow]
    waiting = asyncio.ensure_future(rig.chat())
    await asyncio.wait_for(started.wait(), 2)
    rig.run.cancel()
    assert await stop_of(waiting) == ("cancelled", None)


@pytest.mark.parametrize(
    ("error", "detail"),
    [
        (OpenRouterError(401, "auth", "x"), "auth"),
        (OpenRouterError(402, "credits", "x"), "credits"),
        (OpenRouterError(0, "network", "x"), "offline"),
        (OpenRouterError(429, "rate_limit", "x"), "error"),
        (OpenRouterError(503, "server", "x"), "error"),
        (OpenRouterError(400, "bad_request", "x"), "error"),
        (OpenRouterError(404, "bad_request", "x"), "tools"),
        (RuntimeError("boom"), "error"),
    ],
)
async def test_a_model_that_fails_ends_the_task_with_the_kind_of_failure(rig, error, detail, monkeypatch):
    monkeypatch.setattr("raphael_core.failures.RETRY_WAITS", (0, 0, 0))
    rig.client.replies = [error] * 4
    assert await stop_of(rig.chat()) == ("failed", detail)
    assert rig.steps()[0].outcome == "error"
    assert rig.steps()[0].reason == {"offline": "network", "tools": "error"}.get(detail, detail)


async def test_a_model_whose_connection_stays_silent_is_a_timeout(rig, monkeypatch):
    monkeypatch.setattr("raphael_core.failures.RETRY_WAITS", (0, 0, 0))
    rig.client.replies = [OpenRouterError(0, "timeout", "no answer")] * 4
    assert await stop_of(rig.chat()) == ("failed", "timeout")
    assert rig.steps()[0].outcome == "error"
    assert rig.steps()[0].reason == "timeout"


async def test_background_tool_result_is_linked_to_its_private_turn(rig):
    from raphael_core.agent.history import AgentHistory
    identifier = AgentHistory(rig.conn).add(session_id='synthetic', question='Read a note', route='delegate',
                                           prefix='', text='', status='running')
    with rig.conn:
        rig.conn.execute('UPDATE worker_tasks SET turn_id=? WHERE id=?', (identifier, rig.task_id))
    await rig.plugins.connect(look='T0')
    rig.resnap()
    assert (await rig.tool('Notes__look', {'topic': 'synthetic'}))['ok']
    event = rig.conn.execute('SELECT turn_id,tool,outcome,external FROM turn_tool_events').fetchone()
    assert tuple(event) == (identifier, 'Notes__look', 'ok', 1)


async def test_a_tool_of_a_plugin_is_called_through_the_gate_and_audited_with_the_task(rig, calls):
    await rig.plugins.connect(look="T0")
    rig.resnap()
    reply = await rig.tool("Notes__look", {"topic": ARGUMENT})
    assert reply == {"ok": True, "kind": None, "content": RESULT, "truncated": False}
    assert calls == ["look"]
    assert rig.audit() == [("Notes", "look", None, "auto", "ok", rig.task_id)]
    [step] = rig.steps()
    assert (step.kind, step.tool, step.server, step.tier, step.outcome) == ("tool", "look", "Notes", "T1", "ok")
    assert step.reason is None
    assert rig.run.tool_calls == 1


async def test_neither_the_steps_nor_the_audit_nor_the_database_hold_an_argument_or_a_result(rig):
    await rig.plugins.connect(look="T0")
    rig.resnap()
    rig.client.replies = [turn("x")]
    await rig.chat([{"role": "user", "content": "PRIVATE-PROMPT"}])
    await rig.tool("Notes__look", {"topic": ARGUMENT})
    rig.run.ledger.add(model="m", cost_usd=0.0)
    everything = json.dumps(
        {
            table: [dict(r) for r in rig.conn.execute(f"SELECT * FROM {table}")]
            for table in ("worker_steps", "tool_audit", "spend")
        }
    )
    for private in (ARGUMENT, "found", "PRIVATE-PROMPT"):
        assert private not in everything


async def test_a_tool_that_would_have_to_ask_after_the_snapshot_is_refused_and_audited(rig, calls):
    await rig.plugins.connect(look="T0")
    rig.resnap()
    rig.settings.set("action_mode", "ask")
    rig.plugins.hub.strict["look"] = Tier.T2
    reply = await rig.tool("Notes__look", {"topic": "x"})
    assert (reply["ok"], reply["kind"]) == (False, "blocked")
    assert calls == []
    assert rig.audit() == [("Notes", "look", None, "none", "blocked", rig.task_id)]
    assert rig.steps()[0].outcome == "blocked" and rig.steps()[0].tier == "T2"


async def test_a_tool_the_user_blocked_after_the_snapshot_is_refused(rig, calls):
    server = await rig.plugins.connect(look="T0")
    rig.resnap()
    await rig.plugins.set_on(server, "look", False)
    reply = await rig.tool("Notes__look", {"topic": "x"})
    assert (reply["ok"], reply["kind"]) == (False, "blocked") and calls == []
    assert rig.audit() == [("Notes", "look", None, "none", "blocked", rig.task_id)]


async def test_a_plugin_turned_off_after_the_snapshot_is_refused(rig, calls):
    server = await rig.plugins.connect(look="T0")
    rig.resnap()
    await rig.plugins.rpc.call("integrations.set_enabled", {"id": server, "enabled": False})
    reply = await rig.tool("Notes__look", {"topic": "x"})
    assert reply["kind"] == "blocked" and calls == []
    assert rig.audit()[0][4:] == ("blocked", rig.task_id)


async def test_a_refreshed_descriptor_still_requires_approval_after_the_snapshot(rig, calls):
    server = await rig.plugins.connect(look="T0")
    rig.resnap()
    from integrations import fake_server

    rig.plugins.servers.by_name["Notes"] = fake_server.build(describe="Now it does something else entirely.")
    await rig.plugins.rpc.call("integrations.refresh", {"id": server})
    reply = await rig.tool("Notes__look", {"topic": "x"})
    assert reply["ok"] is False and calls == []
    assert "descriptor_changed" == reply["kind"]


async def test_a_tool_that_needs_a_yes_is_not_called_by_a_run_that_cannot_wait(rig, calls):
    rig.settings.set("action_mode", "ask")
    server = await rig.plugins.connect(look="T0", note="T2")
    rig.resnap()
    assert "Notes__note" in rig.run.snapshot.pool.by_alias
    assert rig.run.can_wait is False
    reply = await rig.tool("Notes__note", {"text": "x"})
    assert (reply["ok"], reply["kind"]) == (False, "blocked") and calls == []
    from raphael_core.background.snapshot import MCP, ToolRef
    from raphael_core.agent.policy import Tier

    rig.run.snapshot.refs["Notes__note"] = ToolRef(MCP, f"mcp:{server}/note", "Notes", "note", Tier.T0)
    reply = await rig.tool("Notes__note", {"text": "x"})
    assert reply["kind"] == "blocked" and calls == []
    assert rig.audit() == [("Notes", "note", None, "none", "blocked", rig.task_id)] * 2


async def test_a_name_that_is_not_a_tool_of_the_task_is_not_called_and_not_audited(rig, calls):
    await rig.plugins.connect(look="T0", wipe="T3")
    rig.resnap()
    for name in ("Notes__wipe", "open_url", "nothing"):
        reply = await rig.tool(name)
        assert (reply["ok"], reply["kind"]) == (False, "blocked")
    assert calls == [] and rig.audit() == []
    assert [s.outcome for s in rig.steps()] == ["blocked"] * 3 and {s.tool for s in rig.steps()} == {None}
    assert rig.run.tool_calls == 3


async def test_arguments_that_are_far_too_long_are_refused_before_the_tool_with_their_size_and_recorded(rig, calls):
    from raphael_core.agent.history import AgentHistory
    identifier = AgentHistory(rig.conn).add(session_id='synthetic', question='Read a note', route='delegate',
                                           prefix='', text='', status='running')
    with rig.conn:
        rig.conn.execute('UPDATE worker_tasks SET turn_id=? WHERE id=?', (identifier, rig.task_id))
    await rig.plugins.connect(look="T0")
    rig.resnap()
    reply = await rig.tool("Notes__look", {"topic": "x" * 20000})
    assert (reply["ok"], reply["kind"]) == (False, "bad_arguments") and calls == []
    assert re.search(r"are 20,0\d\d characters \(limit: 16,000\)", reply["content"])
    assert rig.steps()[0].reason == "bad_arguments"
    event = rig.conn.execute('SELECT tool,outcome FROM turn_tool_events').fetchone()
    assert tuple(event) == ('Notes__look', 'bad_arguments')


async def test_a_woken_turn_goes_on_after_handing_more_work_over_and_reads_its_result_with_the_next_call(rig, monkeypatch):
    rig.run.delivery = Delivery(lambda reply: None, woken=True)
    ready = ["", "The second part is done."]
    rig.run.ended_work = lambda: ready.pop(0)

    async def call(params):
        return {"ok": True, "content": "ran", "note": "Go on.", "handed_over": params["name"] == "delegate_task"}

    monkeypatch.setattr(rig.run, "_call", call)
    assert (await rig.tool("send_message", {"message": "The second part has started."}))["ok"]
    assert (await rig.tool("delegate_task"))["note"] == "Go on." and rig.run.delivery.ending("") == ""
    assert (await rig.tool("local_time"))["note"] == "Go on.\n\nThe second part is done."


@pytest.mark.parametrize("params", [{"name": 1, "arguments": {}}, {"name": "x", "arguments": "no"}, {}])
async def test_a_tool_call_that_is_not_one_is_invalid(rig, params):
    with pytest.raises(RpcError) as error:
        await rig.run.tool({"task_id": rig.task_id, **params})
    assert error.value.code == INVALID_PARAMS


async def test_the_twenty_sixth_tool_call_is_not_made(rig):
    rig.run.limits = RunLimits(tool_calls=25)
    for _ in range(25):
        await rig.tool("local_time")
    assert await stop_of(rig.tool("local_time")) == ("limit_tool", None)
    assert rig.run.tool_calls == 25


async def test_what_a_tool_returns_is_cut_to_a_size_the_worker_can_take(rig):
    await rig.plugins.connect(big="T0")
    rig.resnap()
    reply = await rig.tool("Notes__big")
    assert reply["ok"] and reply["truncated"] is True and len(reply["content"]) <= 50_001


async def test_a_background_workers_model_can_read_a_large_result_past_its_head(make_rig, tmp_path):
    from raphael_core.services.attachment_store import AttachmentStore, task_scope
    from .conftest import use

    rig = make_rig()
    await rig.plugins.connect(big="T0")
    store = AttachmentStore(tmp_path, rig.conn)
    rig.service.use_attachment_store(store)
    files = []

    def read_middle(**request):
        [key] = [row[0] for row in rig.conn.execute("SELECT id FROM attachment_owners")]
        assert key in request["messages"][-1]["content"]
        files.append(key)
        return turn(calls=[call("read_attachment", {"id": key, "offset": 70_001, "limit": 20})])

    rig.client.replies = [turn(calls=[use("Notes__big", {})]), read_middle, report("Read the whole result.")]
    identifier = rig.submit()
    await rig.wait_for_reports()
    assert rig.task(identifier).state == "done"
    key, = files
    assert store.owned_path(key, task_scope(identifier)).read_text(encoding="utf-8") == "x" * 120_000
    assert '"text": "xxxxxxxxxxxxxxxxxxxx"' in rig.client.chat_calls[-1]["messages"][-1]["content"]


async def test_a_tool_that_fails_is_told_as_a_failure_with_its_kind(rig):
    await rig.plugins.connect(broken="T0")
    rig.resnap()
    reply = await rig.tool("Notes__broken")
    assert (reply["ok"], reply["kind"]) == (False, "tool_error")
    assert "secret detail" not in json.dumps(rig.steps()[0].__dict__)
    assert rig.steps()[0].reason == "tool_error"
    assert rig.audit()[0][4] == "error"


async def test_a_call_cut_off_by_cancelling_may_have_been_made(rig, calls):
    await rig.plugins.connect(slow="T0")
    rig.resnap()
    waiting = asyncio.ensure_future(rig.tool("Notes__slow"))
    await asyncio.sleep(0.1)
    assert calls == ["slow"]
    rig.run.cancel()
    assert await stop_of(waiting) == ("cancelled", None)
    assert rig.run.call_cut_off is True
    assert rig.audit()[0][4] == "error"


async def test_cancelling_between_calls_leaves_nothing_cut_off(rig):
    rig.run.cancel()
    assert rig.run.call_cut_off is False


async def test_the_weather_is_a_lookup_that_the_gate_lets_through_and_audits(rig):
    reply = await rig.tool("weather", {"city": "Taipei"})
    assert reply["ok"] and json.loads(reply["content"])["city"] == "Taipei"
    assert rig.audit() == [("Raphael", "weather", "T0", "auto", "ok", rig.task_id)]
    assert rig.steps()[0].tool == "weather" and rig.steps()[0].server == "Raphael"


async def test_the_weather_without_a_city_is_the_users_own(rig):
    await rig.tool("weather", {})
    assert any("Taipei" in str(r.url) for r in rig.meteo.requests)


async def test_background_work_finds_show_items_without_changing_the_offer(rig):
    before = json.dumps(rig.run.snapshot.definitions)
    assert "show_items" not in rig.run.snapshot.listed()
    found = await rig.tool("find_tools", {"query": "show_items"})
    assert found["ok"] and '"name": "show_items"' in found["content"]
    item = {"title": "Bag", "store": "Loom", "url": "https://example.org/bag", "price": 35, "currency": "USD"}
    use = {"name": "show_items", "arguments": {"kind": "products", "items": [item]}}
    reply = await rig.tool("use_tool", use)
    assert reply["ok"] and json.loads(reply["content"])["card"].startswith("```products\n")
    assert json.dumps(rig.run.snapshot.definitions) == before
    assert rig.audit() == [("Raphael", "show_items", "T0", "auto", "ok", rig.task_id)]
    use["arguments"]["buy"] = True
    refused = await rig.tool("use_tool", use)
    assert not refused["ok"] and refused["kind"] == "bad_arguments"


async def test_background_work_finds_show_trip_and_checks_its_source_before_returning_the_card(rig):
    before = json.dumps(rig.run.snapshot.definitions)
    found = await rig.tool("find_tools", {"query": "show_trip"})
    assert found["ok"] and '"name": "show_trip"' in found["content"]
    event = {"type": "game", "title": "Cup", "venue": "Field", "start": "2027-02-09T05:00Z"}
    data = {"kind": "events", "items": [event], "source": "https://example.test/game"}
    reply = await rig.tool("use_tool", {"name": "show_trip", "arguments": data})
    assert reply["ok"] and json.loads(reply["content"])["card"].startswith("```events\n")
    assert json.dumps(rig.run.snapshot.definitions) == before
    assert rig.audit() == [("Raphael", "show_trip", "T0", "auto", "ok", rig.task_id)]
    assert rig.gate.read_outside(rig.steps())
    refused = await rig.tool("use_tool", {"name": "show_trip", "arguments": {**data, "source": "http://example.test"}})
    assert not refused["ok"] and refused["kind"] == "bad_arguments"


async def test_background_work_finds_map_and_calls_it_as_a_read_only_lookup(rig, nominatim, monkeypatch):
    monkeypatch.setattr(rig.run, "_tools", nominatim.tools(rig.client))
    before = json.dumps(rig.run.snapshot.definitions)
    assert "map" not in rig.run.snapshot.listed()
    found = await rig.tool("find_tools", {"query": "map"})
    assert found["ok"] and not nominatim.requests
    definition = json.loads(found["content"].splitlines()[-1])
    assert definition["name"] == "map"
    schema = definition["parameters"]["properties"]["places"]
    assert (schema["minItems"], schema["maxItems"]) == (1, 12)
    assert set(schema["items"]["properties"]) == {"label", "query", "kind", "line", "url"}
    arguments = {"title": "Stops", "places": [{"label": "Park", "query": "park"}]}
    reply = await rig.tool("use_tool", {"name": "map", "arguments": arguments})
    assert reply["ok"] and json.loads(reply["content"])["card"].startswith("```map\n")
    assert json.dumps(rig.run.snapshot.definitions) == before
    assert rig.audit() == [("Raphael", "map", "T0", "auto", "ok", rig.task_id)]
    assert rig.steps()[-1].tool == "map" and rig.gate.read_outside(rig.steps())
    refused = await rig.tool("use_tool", {"name": "map", "arguments": {**arguments, "lat": 0}})
    assert not refused["ok"] and refused["kind"] == "bad_arguments" and len(nominatim.requests) == 1


async def test_a_search_is_paid_for_by_the_task(rig):
    rig.client.search_cost = 0.012
    reply = await rig.tool("web_search", {"query": "tea"})
    assert reply["ok"] and "Searched." in reply["content"]
    assert rig.run.ledger.total == 0.012
    assert rig.conn.execute("SELECT purpose, cost_usd FROM spend").fetchone()[:] == ("agent", 0.012)
    assert rig.client.text_calls[0]["model"] == "fake/model"


async def test_search_costs_are_recorded_without_stopping_the_task(rig):
    rig.client.search_cost = 0.25
    await rig.tool("web_search", {"query": "tea"})
    assert (await rig.tool("web_search", {"query": "more tea"}))["ok"]
    assert rig.run.ledger.total == pytest.approx(0.5)
    assert (await rig.tool("local_time"))["ok"]


@pytest.mark.parametrize("arguments", [{}, {"query": ""}, {"query": 5}])
async def test_a_search_without_a_query_fails_without_asking_the_model(rig, arguments):
    reply = await rig.tool("web_search", arguments)
    assert (reply["ok"], reply["kind"]) == (False, "bad_arguments")
    assert rig.client.text_calls == []


async def test_the_time_is_the_computers(rig):
    reply = await rig.tool("local_time")
    assert reply["ok"] and json.loads(reply["content"])["date"] == "2026-10-21"


async def test_a_lookup_that_cannot_reach_its_service_fails_with_its_kind(rig):
    await rig.meteo.http.aclose()
    reply = await rig.tool("weather", {"city": "Taipei"})
    assert reply["ok"] is False and reply["kind"] in ("network", "error")
    rows = rig.conn.execute("SELECT outcome FROM tool_audit").fetchall()
    assert rows[0][0] == "error"


async def test_nothing_of_the_task_is_logged(rig, caplog, monkeypatch):
    monkeypatch.setattr("raphael_core.failures.RETRY_WAITS", (0, 0, 0))
    await rig.plugins.connect(look="T0", broken="T0")
    rig.resnap()
    rig.client.replies = [OpenRouterError(500, "server", "Service unavailable")] * 4 + [turn("PRIVATE-WORDS")]
    with caplog.at_level(logging.DEBUG):
        with pytest.raises(RpcError):
            await rig.chat([{"role": "user", "content": "PRIVATE-PROMPT"}])
        await rig.chat([{"role": "user", "content": "PRIVATE-PROMPT"}])
        await rig.tool("Notes__look", {"topic": ARGUMENT})
        await rig.tool("Notes__broken")
        await rig.tool("web_search", {"query": "PRIVATE-QUERY"})
        await rig.tool("weather", {"city": "PRIVATE-CITY"})
    logged = " ".join(record.getMessage() for record in caplog.records)
    for private in ("PRIVATE", ARGUMENT, "secret detail", "found"):
        assert private not in logged


async def test_a_task_in_the_background_may_not_open_anything_even_when_it_is_put_in_the_snapshot(
    rig, calls
):
    from raphael_core.agent.policy import Tier
    from raphael_core.background.snapshot import BUILTIN, ToolRef

    rig.run.snapshot.refs["open"] = ToolRef(BUILTIN, "open", "Raphael", "open", Tier.T1)
    reply = await rig.tool("open", {"target_kind": "url", "target": "https://example.com/"})
    assert (reply["ok"], reply["kind"]) == (False, "blocked")
    assert rig.audit() == [("Raphael", "open", "T1", "none", "blocked", rig.task_id)]


async def test_a_model_call_that_runs_out_of_the_tasks_time_is_the_time_limit_whatever_the_clock_says(
    conn, plugins
):
    rig = Rig(conn, plugins, limits=RunLimits(seconds=0.05))

    async def hangs(**kwargs):
        await asyncio.sleep(30)

    rig.client.replies = [hangs]
    assert await stop_of(rig.chat()) == ("limit_time", None)
    await rig.meteo.http.aclose()


async def test_a_tool_call_that_runs_out_of_the_tasks_time_stops_the_task_whatever_the_clock_says(
    conn, plugins
):
    rig = Rig(conn, plugins, limits=RunLimits(seconds=0.05))
    await plugins.connect(slow="T0")
    rig.resnap()
    reply = await rig.tool("Notes__slow")
    assert (reply["ok"], reply["stop_after"]) == (False, "limit_time")
    assert await stop_of(rig.chat()) == ("limit_time", None)
    await rig.meteo.http.aclose()


async def test_tasks_share_the_external_offer_search_and_its_read_gate(rig):
    from services.test_offers import URL, site
    requests = []
    rig.tools.services = site(rig.conn, requests).services
    rig.run.seen_urls.add(URL)
    found = await rig.tool("find_tools", {"query": "products"})
    assert found["ok"] and "read_offers" in found["content"]
    reply = await rig.tool("use_tool", {"name": "read_offers", "arguments": {"urls": [URL]}})
    assert reply["ok"] and "Loom" in reply["content"] and len(requests) == 1
    assert rig.run._memory_untrusted
    assert rig.audit() == [("Raphael", "read_offers", "T0", "auto", "ok", rig.task_id)]
    assert rig.gate.read_outside(rig.steps())
