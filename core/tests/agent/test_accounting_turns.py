import json

from raphael_core.agent.ledger import Ledger
from raphael_core.agent.narration import NarratedLoop
from raphael_core.brain.meter import Usage
from raphael_core.brain.openrouter import ChatToolCall, ChatTurn
from raphael_core.brain.spend import SpendTracker
from raphael_core.worker.makeup import text_parts

from .conftest import FakeOpenRouter
from .test_service import make_rig  # noqa: F401

NOW = 1_800_000_000_000
WORK = "job, member_id, conversation_id, turn_id, task_id, context_window, grain, estimated"


def rows(conn, columns=WORK):
    return [tuple(row) for row in conn.execute(f"SELECT {columns} FROM spend ORDER BY id")]


def total(makeup):
    return sum(sum(value.values()) if isinstance(value, dict) else value
               for key, value in makeup.items() if key != "estimated")


def worked(conn):
    ledger = Ledger(SpendTracker(conn, now_ms=lambda: NOW))
    ledger.job, ledger.member_id, ledger.conversation_id, ledger.turn_id = "chat", 3, 7, 11
    ledger.window_of = {"vendor/model": 128_000}.get
    return ledger


def test_accounting_the_ledger_keeps_the_whole_split_of_each_call(conn):
    ledger = worked(conn)
    ledger.add(model="vendor/model", cost_usd=0.01,
               usage=Usage(input=20, cache_read=900, cache_write=100, cache_write_long=400, output=50, reasoning=10))
    ledger.add(model="vendor/model", cost_usd=0.0, prompt_tokens=30, completion_tokens=4)
    split = [{key: call[key] for key in ("tokens", "input", "cache_read", "cache_write", "cache_write_long", "output",
                                         "reasoning")} for call in ledger.calls]
    assert split == [{"tokens": 1470, "input": 20, "cache_read": 900, "cache_write": 100, "cache_write_long": 400,
                      "output": 50, "reasoning": 10},
                     {"tokens": 34, "input": 30, "cache_read": 0, "cache_write": 0, "cache_write_long": 0,
                      "output": 4, "reasoning": 0}]


def test_accounting_a_row_carries_its_work_its_window_and_a_makeup_that_adds_up(conn):
    ledger = worked(conn)
    ledger.add(model="vendor/model", cost_usd=0.01, usage=Usage(input=700, cache_read=5000, output=9),
               prompt=text_parts("Rules." * 50, "A question."), job="route")
    ledger.add(model="other/model", cost_usd=0.0, prompt_tokens=10, window=32_000)
    assert rows(conn) == [("route", 3, 7, 11, None, 128_000, "request", 0), ("chat", 3, 7, 11, None, 32_000, "request", 0)]
    makeup, none = (json.loads(text) if text else None for (text,) in rows(conn, "makeup"))
    assert makeup["estimated"] is True and total(makeup) == 5700 and makeup["system"] > makeup["messages"] > 0
    assert none is None


def test_accounting_a_cut_request_is_recorded_once_with_its_work(conn):
    ledger = worked(conn)
    request = ledger.request("vendor/model", 0.02, job="summary")
    request.sent()
    request.cut()
    request.cut()
    SpendTracker(conn).reconcile()
    assert rows(conn) == [("summary", 3, 7, 11, None, 128_000, "request", 1)]
    assert conn.execute("SELECT COUNT(*) FROM pending_spend").fetchone()[0] == 0


async def test_accounting_an_api_loop_request_records_its_window_and_what_its_prompt_was_made_of(conn):
    client = FakeOpenRouter()
    client.chats = [ChatTurn('{"prefix": "Answer", "text": "Noon."}', [], "vendor/model", 0.01, 0, 0, 1,
                             usage=Usage(input=1500, cache_read=2500, output=12))]
    loop = NarratedLoop(client=client, model="vendor/model", ledger=worked(conn), language="en", plain=False,
                        system="Rules.", user="Time?", tools=[], progress=lambda text: None, execute=None,
                        context_window=64_000)
    loop.sections = {"memory": "<memory>tea</memory>"}
    await loop.chat([{"role": "system", "content": "Rules." * 30},
                     {"role": "user", "content": "Time? <memory>tea</memory>"}], [])
    [(window, text)] = rows(conn, "context_window, makeup")
    makeup = json.loads(text)
    assert window == 64_000 and total(makeup) == 4000 and makeup["memory"] > 0 and makeup["system"] > 0


async def test_accounting_an_owner_turn_names_its_conversation_and_turn(make_rig, client, conn):
    rig = make_rig()
    client.chats = [ChatTurn("", [ChatToolCall("t1", "local_time", {}, "{}")], "fake/model", 0.2, 0, 0, 1,
                             usage=Usage(input=900, cache_read=100, output=5)),
                    ChatTurn('{"prefix": "Answer", "text": "It is noon."}', [], "fake/model", 0.3, 0, 0, 1,
                             usage=Usage(input=1000, cache_read=900, output=8))]
    result = await rig.call("agent.ask", {"session_id": "s", "text": "What time is it?", "ui_language": "en",
                                          "source": "app", "member_id": 0})
    main = rig.service.conversations.main(0)
    assert rows(conn, "job, member_id, conversation_id, turn_id, grain") == [("chat", 0, main, result["turn_id"], "request")] * 3
    assert len(client.chat_calls) == 2 and len(client.reminders.calls) == 1
    first, second, reminder = (json.loads(text) if text else None for (text,) in rows(conn, "makeup"))
    assert reminder is None and rows(conn, "cost_usd") == [(0.2,), (0.3,), (0.0,)]
    assert total(first) == 1000 and total(second) == 1900
    assert list(second["tool_results"]) == ["local_time"] and second["tool_results"]["local_time"] > 0
    assert second["system"] > 0 and second["messages"] > 0 and second["tools"]["builtin"] > 0
