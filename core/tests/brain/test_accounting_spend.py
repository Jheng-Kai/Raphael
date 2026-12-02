import json
from contextlib import closing
from datetime import UTC, datetime, timedelta, timezone

import pytest

from raphael_core.brain import db
from raphael_core.brain.meter import Usage
from raphael_core.brain.secrets import MemoryKeyStore
from raphael_core.brain.service import Brain
from raphael_core.brain.spend import SpendTracker
from raphael_core.protocol import INVALID_PARAMS, RpcError
from raphael_core.router import Router

NOW = int(datetime(2026, 10, 23, 12, tzinfo=UTC).timestamp() * 1000)
WORK = "member_id, conversation_id, turn_id, task_id, job, context_window, makeup, grain, estimated"


def router_for(conn):
    router = Router()
    Brain(conn, object(), MemoryKeyStore(), now_ms=lambda: NOW, tz=timezone(timedelta(hours=8))).register(router)
    return router


def charge(spend, *, at=None, model="vendor/model", cost=0.0, usage=Usage(input=10, output=2), job="chat", purpose="agent",
           conversation=7, turn=11, makeup=None, grain="request", estimated=False, window=200_000):
    if at is not None:
        spend._now_ms = lambda: at
    spend.record(purpose=purpose, model=model, cost_usd=cost, prompt_tokens=usage.prompt, completion_tokens=usage.output,
                 usage=usage, job=job, member_id=3, conversation_id=conversation, turn_id=turn, context_window=window,
                 makeup=makeup, grain=grain, estimated=estimated)


def rows(conn, columns=WORK):
    return [tuple(row) for row in conn.execute(f"SELECT {columns} FROM spend ORDER BY id")]


def test_accounting_a_row_names_its_work_its_window_its_makeup_and_its_grain(conn):
    spend = SpendTracker(conn, now_ms=lambda: NOW)
    makeup = {"estimated": True, "system": 900, "messages": 170}
    charge(spend, usage=Usage(input=100, cache_read=900, cache_write=50, cache_write_long=20, output=30, reasoning=5),
           makeup=makeup)
    spend.record(purpose="agent", model="vendor/model", cost_usd=0.0, prompt_tokens=5, completion_tokens=1, task_id=4,
                 job="task", grain="turn")
    assert rows(conn) == [(3, 7, 11, None, "chat", 200_000, json.dumps(makeup, separators=(",", ":")), "request", 0),
                          (None, None, None, 4, "task", None, None, "turn", 0)]
    assert rows(conn, "prompt_tokens, cache_read_tokens, cache_write_tokens, cache_write_long_tokens")[0] == (1070, 900, 50, 20)


def test_accounting_a_request_cut_by_a_crash_is_posted_once_with_its_work(conn):
    spend = SpendTracker(conn, now_ms=lambda: NOW)
    request = spend.begin(purpose="agent", model="vendor/model", cost_usd=0.02, job="chat", billing="api", member_id=3,
                          conversation_id=7, turn_id=11, task_id=None, context_window=128_000)
    spend.sent(request)
    spend.reconcile()
    spend.reconcile()
    assert rows(conn) == [(3, 7, 11, None, "chat", 128_000, None, "request", 1)]


def test_accounting_rows_and_estimates_from_before_the_upgrade_stay_readable(monkeypatch, tmp_path):
    path = tmp_path / "spend-v114.db"
    estimate = ["agent", "fake/model", 0.02, 0, 0, "chat", "api", 0, 0, 0, 0, None, 3, 1, "cut", None, None]
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 114)
        with closing(db.connect(path)) as conn, conn:
            conn.execute("INSERT INTO spend (created_at_ms, purpose, model, cost_usd, prompt_tokens, completion_tokens,"
                         " job, member_id) VALUES (50, 'agent', 'old/model', 0.5, 10, 2, 'chat', 3)")
            conn.execute("INSERT INTO pending_spend (request_id, created_at_ms, estimate, sent) VALUES ('left', 100, ?, 1)",
                         (json.dumps(estimate),))
    with closing(db.connect(path, reconcile_spend=True)) as conn:
        assert rows(conn, "model, cost_usd, " + WORK) == [
            ("old/model", 0.5, 3, None, None, None, "chat", None, None, None, 0),
            ("fake/model", 0.02, 3, None, None, None, "chat", None, None, "request", 1)]


async def test_accounting_the_current_context_is_the_latest_chat_request_of_the_conversation(conn):
    spend = SpendTracker(conn, now_ms=lambda: NOW)
    makeup = {"estimated": True, "system": 1000, "tool_results": {"web_search": 400}}
    charge(spend, at=NOW - 5000, usage=Usage(input=900, cache_read=500, cache_write=100, output=40, reasoning=10),
           makeup=makeup, turn=11)
    charge(spend, at=NOW - 4000, usage=Usage(input=50, output=1), job="route", turn=12)
    charge(spend, at=NOW - 3000, usage=Usage(input=3, output=1), grain="reconcile", turn=12)
    charge(spend, at=NOW - 2000, usage=Usage(input=9000), estimated=True, turn=12)
    charge(spend, at=NOW - 1000, usage=Usage(input=7000, output=3), conversation=8, turn=13)
    result = await router_for(conn).call("usage.context", {"conversation_id": 7})
    assert result == {"conversation_id": 7, "request": {
        "at_ms": NOW - 5000, "model": "vendor/model", "turn_id": 11, "prompt": 1500, "used": 1540, "window": 200_000,
        "input": 900, "cache_read": 500, "cache_write": 100, "cache_write_long": 0, "output": 40, "reasoning": 10,
        "makeup": makeup}}


async def test_accounting_a_conversation_without_a_request_has_no_current_context(conn):
    router = router_for(conn)
    assert await router.call("usage.context", {"conversation_id": 9}) == {"conversation_id": 9, "request": None}
    for params in ({}, {"conversation_id": 0}, {"conversation_id": "7"}, {"conversation_id": True}):
        with pytest.raises(RpcError) as error:
            await router.call("usage.context", params)
        assert error.value.code == INVALID_PARAMS


async def test_accounting_spend_by_tool_shares_prompt_cost_by_tokens_and_output_cost_to_output(conn):
    spend = SpendTracker(conn, now_ms=lambda: NOW)
    makeup = {"estimated": True, "system": 600, "tools": {"builtin": 0, "connected": 0},
              "tool_results": {"web_search": 400}, "harness": 0}
    charge(spend, at=NOW - 1000, cost=0.002, usage=Usage(input=1000, output=200), makeup=makeup)
    charge(spend, at=NOW - 900, cost=0.001, usage=Usage(input=100), job="route")
    charge(spend, at=NOW - 8 * 86_400_000, cost=5.0, usage=Usage(input=100), makeup=makeup)
    result = await router_for(conn).call("usage.by_tool", {"range": "7d"})
    parts = [(entry["part"], entry["name"], entry["tokens"], round(entry["cost_usd"], 9)) for entry in result["parts"]]
    assert parts == [("output", None, 200, 0.001), ("unknown", None, 100, 0.001), ("system", None, 600, 0.0006),
                     ("tool_results", "web_search", 400, 0.0004)]
    assert result["start_day"] == "2026-10-17" and result["end_day"] == "2026-10-23"


async def test_accounting_spend_by_tool_weighs_cache_reads_and_writes_by_their_list_price(conn):
    spend = SpendTracker(conn, now_ms=lambda: NOW)
    makeup = {"estimated": True, "messages": 2000}
    charge(spend, at=NOW - 1000, cost=0.0, usage=Usage(cache_read=1000, cache_write=400, cache_write_long=50, input=0,
                                                       output=20, reported_cost=0.8), makeup=makeup)
    result = await router_for(conn).call("usage.by_tool", {"range": "7d"})
    reported = {entry["part"]: round(entry["reported_cost_usd"], 9) for entry in result["parts"]}
    assert reported == {"messages": 0.7, "output": 0.1}
    with pytest.raises(RpcError) as error:
        await router_for(conn).call("usage.by_tool", {"range": "year"})
    assert error.value.code == INVALID_PARAMS
