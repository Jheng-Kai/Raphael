import json
import sys

import pytest

from raphael_core.agent.cli.drivers import Driver, Event
from raphael_core.agent.ledger import Ledger
from raphael_core.brain.meter import Usage
from raphael_core.brain.spend import SpendTracker

from .test_cli_recovery import recovery_rig

OPUS, HAIKU = "claude-opus-5-5", "claude-haiku-5-5"
SPLIT = ("model, prompt_tokens, cache_read_tokens, cache_write_tokens, completion_tokens, cost_usd, reported_cost_usd,"
         " job, grain, context_window, billing")


def ledger_for(conn):
    ledger = Ledger(SpendTracker(conn, now_ms=lambda: 1_800_000_000_000))
    ledger.job, ledger.member_id, ledger.conversation_id, ledger.turn_id = "chat", 5, 7, 11
    return ledger


def rows(conn, columns=SPLIT):
    return [tuple(row) for row in conn.execute(f"SELECT {columns} FROM spend ORDER BY id")]


def made_of(conn):
    return [json.loads(text) if text else None for (text,) in rows(conn, "makeup")]


def total(makeup):
    return sum(sum(value.values()) if isinstance(value, dict) else value
               for key, value in makeup.items() if key != "estimated")


def message(identifier, model, usage, sidechain=False):
    return Event("request", data={"id": identifier, "model": model, "usage": usage, "sidechain": sidechain})


async def test_accounting_claude_code_hands_over_each_message_usage_by_its_id(tmp_path):
    script = tmp_path / "claude.py"
    script.write_text("""import json, sys
json.loads(sys.stdin.readline())
def send(value): print(json.dumps(value), flush=True)
send({'type': 'stream_event', 'parent_tool_use_id': None, 'event': {'type': 'message_start', 'message': {
    'id': 'm1', 'model': 'claude-opus-5-5', 'usage': {'input_tokens': 5, 'cache_read_input_tokens': 900, 'output_tokens': 1}}}})
send({'type': 'stream_event', 'parent_tool_use_id': None, 'event': {'type': 'message_delta', 'usage': {'output_tokens': 40}}})
send({'type': 'assistant', 'parent_tool_use_id': 'toolu_1', 'message': {'id': 's1', 'model': 'claude-haiku-5-5',
    'content': [], 'usage': {'input_tokens': 50, 'output_tokens': 10}}})
send({'type': 'result', 'subtype': 'success', 'result': 'Finished', 'session_id': 's', 'usage': {'input_tokens': 5}})
""", encoding="utf-8")
    events = [event async for event in Driver("claude", [sys.executable, str(script)]).run(
        user="Count", system="Fake", endpoint="http://127.0.0.1:1/mcp", token="fake", permission=None)]
    heard = [(event.data["id"], event.data["model"], event.data["usage"].get("output_tokens"), event.data["sidechain"])
             for event in events if event.kind == "request"]
    assert heard == [("m1", OPUS, 1, False), ("m1", "", 40, False), ("s1", HAIKU, 10, True)]


MEASURED = {"categories": [{"id": "system_prompt", "name": "System prompt", "tokens": 300, "kind": "used"},
                           {"id": "mcp_tools", "name": "MCP tools", "tokens": 200, "kind": "used"},
                           {"id": "messages", "name": "Messages", "tokens": 703, "kind": "used"},
                           {"id": "free_space", "name": "Free space", "tokens": 198_797, "kind": "free"}],
            "messageBreakdown": {"toolResultTokens": 300, "assistantMessageTokens": 100, "userMessageTokens": 200,
                                 "toolCallsByType": [{"name": "mcp__raphael__web_fetch", "resultTokens": 300}]}}


@pytest.mark.parametrize("when", ["answer", "result", "after"])
async def test_accounting_claude_code_is_asked_what_its_context_holds_once_the_turn_is_done(tmp_path, when):
    script = tmp_path / "claude.py"
    script.write_text("""import json, os, sys, threading
WHEN = %r
threading.Timer(20, lambda: os._exit(3)).start()
def send(value): print(json.dumps(value), flush=True)
def answer():
    asked = json.loads(sys.stdin.readline())
    assert asked['type'] == 'control_request' and asked['request'] == {'subtype': 'get_context_usage'}
    if WHEN == 'result': send(suggestion)
    send({'type': 'control_response', 'response': {'subtype': 'success', 'request_id': asked['request_id'],
          'response': {'categories': [], 'totalTokens': 5}}})
    assert sys.stdin.read() == ''
result = {'type': 'result', 'subtype': 'success', 'result': 'Finished', 'session_id': 's', 'usage': {'input_tokens': 5}}
suggestion = {'type': 'prompt_suggestion', 'session_id': 's', 'suggestion': 'And tomorrow?'}
json.loads(sys.stdin.readline())
def ended(parent): send({'type': 'stream_event', 'parent_tool_use_id': parent, 'event': {
    'type': 'message_delta', 'delta': {'stop_reason': 'end_turn'}, 'usage': {'output_tokens': 3}}})
ended('toolu_1')
if WHEN == 'answer':
    ended(None)
    answer()
    send(result)
else:
    send(result)
    answer()
if WHEN != 'result': send(suggestion)
os._exit(0)
""" % when, encoding="utf-8")
    events = [event async for event in Driver("claude", [sys.executable, str(script)]).run(
        user="Count", system="Fake", endpoint="http://127.0.0.1:1/mcp", token="fake", permission=None,
        prompt_suggestions=True)]
    kinds = [event.kind for event in events]
    assert kinds.index("context") < kinds.index("final") < kinds.index("prompt_suggestion")
    assert events[kinds.index("context")].data == {"categories": [], "totalTokens": 5}
    assert events[kinds.index("prompt_suggestion")].text == "And tomorrow?"


@pytest.mark.parametrize("call", [{"no_tools": True}, {"compact": True}])
async def test_accounting_a_claude_code_call_without_tools_or_a_compact_is_not_asked_about_its_context(tmp_path, call):
    script = tmp_path / "claude.py"
    script.write_text("""import json, os, sys, threading
threading.Timer(20, lambda: os._exit(3)).start()
json.loads(sys.stdin.readline())
closed = sys.stdin.readline() == ''
print(json.dumps({'type': 'result', 'subtype': 'success', 'result': 'closed' if closed else 'open', 'session_id': 's'}), flush=True)
os._exit(0)
""", encoding="utf-8")
    events = [event async for event in Driver("claude", [sys.executable, str(script)]).run(
        user="Name it", system="Fake", endpoint="http://127.0.0.1:1/mcp", token="fake", permission=None, **call)]
    assert [(event.kind, event.text) for event in events if event.kind in ("context", "final")] == [("final", "closed")]


async def test_accounting_the_last_claude_code_request_keeps_the_make_up_claude_code_measured(monkeypatch, tmp_path, conn):
    async def play(loop, attempt):
        yield message("m1", OPUS, {"input_tokens": 3, "cache_read_input_tokens": 900, "output_tokens": 20})
        yield message("m2", OPUS, {"input_tokens": 3, "cache_read_input_tokens": 1200, "output_tokens": 20})
        yield Event("context", data=MEASURED)
        yield Event("final", "Done.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="claude")
    rig.loop.ledger = ledger_for(conn)
    assert (await rig.loop.run()).final == "Done."
    first, last = made_of(conn)
    assert first["estimated"] is True and first["harness"] > 0
    measured = 1203 - 300 - 200
    assert last["estimated"] is False and last["harness"] == 0 and total(last) == 1203
    assert (last["system"], last["tools"]["builtin"]) == (300, 200)
    assert last["tool_results"] == {"web_fetch": measured * 300 // 600}
    assert last["messages"] == measured - measured * 300 // 600


STARTED = {"input_tokens": 5, "cache_read_input_tokens": 1000, "cache_creation_input_tokens": 200, "output_tokens": 1}
TOTALS = {OPUS: {"inputTokens": 8, "cacheReadInputTokens": 2200, "cacheCreationInputTokens": 200, "outputTokens": 60,
                 "costUSD": 0.5, "contextWindow": 200_000},
          HAIKU: {"inputTokens": 70, "outputTokens": 12, "costUSD": 0.01, "contextWindow": 200_000}}
MAIN, SMALL = "cli:claude:fake", f"cli:claude:{HAIKU}"


async def three_messages(loop, attempt):
    yield message("m1", OPUS, STARTED)
    yield message("m1", "", {"output_tokens": 40})
    yield message("m1", OPUS, {**STARTED, "output_tokens": 40})
    yield message("m2", OPUS, {"input_tokens": 3, "cache_read_input_tokens": 1200, "output_tokens": 20})
    yield message("s1", HAIKU, {"input_tokens": 50, "output_tokens": 10}, sidechain=True)
    yield Event("usage", data={"input_tokens": 8, "output_tokens": 60, "model_usage": TOTALS})
    yield Event("final", "Done.")


async def test_accounting_each_claude_code_message_is_one_row_and_the_rows_equal_the_cli_totals(monkeypatch, tmp_path, conn):
    rig = recovery_rig(monkeypatch, tmp_path, three_messages, brain="claude")
    rig.loop.ledger = ledger_for(conn)
    assert (await rig.loop.run()).final == "Done."
    tokens = ("model, prompt_tokens, cache_read_tokens, cache_write_tokens, completion_tokens, cost_usd,"
              " job, grain, context_window, billing")
    assert rows(conn, tokens) == [
        (SMALL, 50, 0, 0, 10, 0.0, "subagent", "request", 200_000, "subscription"),
        (SMALL, 20, 0, 0, 2, 0.0, "chat", "reconcile", 200_000, "subscription"),
        (MAIN, 1205, 1000, 200, 40, 0.0, "chat", "request", 200_000, "subscription"),
        (MAIN, 1203, 1200, 0, 20, 0.0, "chat", "request", 200_000, "subscription")]
    for model, entry in TOTALS.items():
        label = MAIN if model == OPUS else SMALL
        assert sum(row[1] for row in rows(conn) if row[0] == label) == (
            entry["inputTokens"] + entry.get("cacheReadInputTokens", 0) + entry.get("cacheCreationInputTokens", 0))
        assert sum(row[4] for row in rows(conn) if row[0] == label) == entry["outputTokens"]
    first, second = made_of(conn)[2:4]
    assert total(first) == 1205 and total(second) == 1203 and first["harness"] > 0
    assert made_of(conn)[0] is None and rig.loop.ledger.model == MAIN


async def test_accounting_claude_code_spreads_each_model_cost_over_its_messages_by_price_weight(monkeypatch, tmp_path, conn):
    rig = recovery_rig(monkeypatch, tmp_path, three_messages, brain="claude")
    rig.loop.ledger = ledger_for(conn)
    assert (await rig.loop.run()).final == "Done."
    costs = rows(conn, "model, grain, reported_cost_usd")
    opus_first, opus_second = 5 + 1000 * 0.1 + 200 * 1.25 + 40 * 5, 3 + 1200 * 0.1 + 20 * 5
    haiku_message, haiku_rest = 50 + 10 * 5, 20 + 2 * 5
    assert [(model, grain) for model, grain, _ in costs] == [
        (SMALL, "request"), (SMALL, "reconcile"), (MAIN, "request"), (MAIN, "request")]
    assert [cost for _, _, cost in costs] == pytest.approx([
        0.01 * haiku_message / (haiku_message + haiku_rest), 0.01 * haiku_rest / (haiku_message + haiku_rest),
        0.5 * opus_first / (opus_first + opus_second), 0.5 * opus_second / (opus_first + opus_second)], abs=1e-12)
    for model, entry in TOTALS.items():
        label = MAIN if model == OPUS else SMALL
        assert sum(cost for name, _, cost in costs if name == label) == pytest.approx(entry["costUSD"], abs=1e-12)


async def test_accounting_a_claude_code_hour_cache_write_counts_once_when_its_delta_reports_no_split(monkeypatch, tmp_path, conn):
    counts = {"input_tokens": 2, "cache_read_input_tokens": 328_056, "cache_creation_input_tokens": 361}
    split = {"cache_creation": {"ephemeral_1h_input_tokens": 361, "ephemeral_5m_input_tokens": 0}}

    async def play(loop, attempt):
        yield message("m1", OPUS, {**counts, **split, "output_tokens": 1})
        yield message("m1", "", {**counts, "output_tokens": 1_126})
        yield message("m1", OPUS, {**counts, **split, "output_tokens": 1_126})
        yield Event("final", "Done.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="claude")
    rig.loop.ledger = ledger_for(conn)
    assert (await rig.loop.run()).final == "Done."
    assert rows(conn, "prompt_tokens, cache_read_tokens, cache_write_tokens, cache_write_long_tokens, completion_tokens, grain") == [
        (328_419, 328_056, 0, 361, 1_126, "request")]


async def test_accounting_a_claude_code_run_cut_before_its_result_still_records_each_message_once(monkeypatch, tmp_path, conn):
    async def play(loop, attempt):
        yield message("m1", OPUS, {"input_tokens": 4, "output_tokens": 9})
        if attempt == 1:
            yield Event("error", "network")
        else:
            yield message("m3", OPUS, {"input_tokens": 6, "output_tokens": 2})
            yield Event("final", "Done.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="claude")
    rig.loop.ledger = ledger_for(conn)
    assert (await rig.loop.run()).final == "Done." and len(rig.calls) == 2
    assert rows(conn, "model, prompt_tokens, completion_tokens, grain") == [
        ("cli:claude:fake", 4, 9, "request"), ("cli:claude:fake", 6, 2, "request")]


async def test_accounting_codex_hands_over_each_request_as_its_last_usage_with_the_window_it_reports(tmp_path):
    script = tmp_path / "codex.py"
    script.write_text("""import json, sys
def send(value): print(json.dumps(value), flush=True)
def usage(total, last):
    send({'method': 'thread/tokenUsage/updated', 'params': {'threadId': 'kept', 'turnId': 't', 'tokenUsage': {
        'total': total, 'last': last, 'modelContextWindow': 272000}}})
for line in sys.stdin:
    packet = json.loads(line)
    if packet.get('method') == 'initialize': send({'id': packet['id'], 'result': {}})
    elif packet.get('method') in ('thread/start', 'thread/resume'): send({'id': packet['id'], 'result': {'thread': {'id': 'kept'}}})
    elif packet.get('method') == 'turn/start':
        send({'method': 'turn/started', 'params': {'turn': {'id': 't'}}})
        usage({'totalTokens': 75000, 'inputTokens': 74000, 'cachedInputTokens': 70000, 'outputTokens': 1000},
              {'totalTokens': 14500, 'inputTokens': 14000, 'cachedInputTokens': 12000, 'outputTokens': 500})
        usage({'totalTokens': 95000, 'inputTokens': 93300, 'cachedInputTokens': 88000, 'outputTokens': 1700},
              {'totalTokens': 16000, 'inputTokens': 15500, 'cachedInputTokens': 15000, 'outputTokens': 500})
        send({'method': 'item/completed', 'params': {'item': {'type': 'agentMessage', 'text': 'Finished'}}})
        send({'method': 'turn/completed', 'params': {'turn': {'status': 'completed'}}})
        break
""", encoding="utf-8")
    events = [event async for event in Driver("codex", [sys.executable, str(script)]).run(
        user="Count", system="Fake", endpoint="http://127.0.0.1:1/mcp", token="fake", permission=None)]
    requests = [(Usage.from_dict(event.data["request"]), event.data["context_window"])
                for event in events if event.kind == "usage"]
    assert requests == [(Usage(input=2000, cache_read=12000, output=500), 272000),
                        (Usage(input=500, cache_read=15000, output=500), 272000)]


async def test_accounting_a_resumed_codex_thread_hands_over_no_request_for_the_usage_it_repeats_before_the_turn(tmp_path):
    script = tmp_path / "codex.py"
    script.write_text("""import json, sys
def send(value): print(json.dumps(value), flush=True)
def usage(total, last):
    send({'method': 'thread/tokenUsage/updated', 'params': {'threadId': 'kept', 'turnId': 't', 'tokenUsage': {
        'total': total, 'last': last, 'modelContextWindow': 272000}}})
for line in sys.stdin:
    packet = json.loads(line)
    if packet.get('method') == 'initialize': send({'id': packet['id'], 'result': {}})
    elif packet.get('method') == 'thread/resume':
        send({'id': packet['id'], 'result': {'thread': {'id': 'kept'}}})
        usage({'totalTokens': 75000, 'inputTokens': 74000, 'cachedInputTokens': 70000, 'outputTokens': 1000},
              {'totalTokens': 14500, 'inputTokens': 14000, 'cachedInputTokens': 12000, 'outputTokens': 500})
    elif packet.get('method') == 'turn/start':
        send({'method': 'turn/started', 'params': {'turn': {'id': 't'}}})
        usage({'totalTokens': 91000, 'inputTokens': 89500, 'cachedInputTokens': 85000, 'outputTokens': 1500},
              {'totalTokens': 16000, 'inputTokens': 15500, 'cachedInputTokens': 15000, 'outputTokens': 500})
        send({'method': 'item/completed', 'params': {'item': {'type': 'agentMessage', 'text': 'Finished'}}})
        send({'method': 'turn/completed', 'params': {'turn': {'status': 'completed'}}})
        break
""", encoding="utf-8")
    events = [event async for event in Driver("codex", [sys.executable, str(script)]).run(
        user="Count", system="Fake", endpoint="http://127.0.0.1:1/mcp", token="fake", permission=None,
        session="raphael-codex-v1:kept")]
    usages = [event.data for event in events if event.kind == "usage"]
    assert [Usage.from_dict(data.get("request")) for data in usages] == [None, Usage(input=500, cache_read=15000, output=500)]
    assert (usages[0]["context_tokens"], usages[0]["context_window"]) == (14500, 272000)
    assert Usage.from_dict(usages[-1]["meter"]) == Usage(input=500, cache_read=15000, output=500)


async def test_accounting_a_codex_turn_records_each_request_and_no_turn_row(monkeypatch, tmp_path, conn):
    async def play(loop, attempt):
        yield Event("model", "gpt-6")
        for request, meter in (({"input": 2000, "cache_read": 12000, "output": 500}, {"input": 2000}),
                               ({"input": 500, "cache_read": 15000, "output": 500}, {"input": 2500})):
            yield Event("usage", data={"context_window": 272_000, "request": request, "meter": meter})
        yield Event("final", "Done.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="codex")
    rig.loop.ledger = ledger_for(conn)
    assert (await rig.loop.run()).final == "Done."
    assert rows(conn, "model, prompt_tokens, completion_tokens, grain, context_window, billing") == [
        ("cli:codex:gpt-6", 14000, 500, "request", 272_000, "subscription"),
        ("cli:codex:gpt-6", 15500, 500, "request", 272_000, "subscription")]
    assert [total(makeup) for makeup in made_of(conn)] == [14000, 15500]


FIRST_STEP = {"input_tokens": 12361, "output_tokens": 279, "thinking_tokens": 189, "cache_read_tokens": 0, "total_tokens": 12640}
SECOND_STEP = {"input_tokens": 2430, "output_tokens": 49, "thinking_tokens": 47, "cache_read_tokens": 10304, "total_tokens": 2479}
RUN = {"input_tokens": 14791, "output_tokens": 328, "thinking_tokens": 236, "cache_read_tokens": 10304, "total_tokens": 15119}


async def test_accounting_antigravity_hands_over_the_usage_of_each_finished_response_step(tmp_path):
    script = tmp_path / "agy.py"
    script.write_text(f"""import json, sys
def send(value): print(json.dumps(value), flush=True)
def step(**fields): send({{'event': 'step_update', 'step_update': {{'conversation_id': 'c1', **fields}}}})
sys.stdin.readline()
send({{'event': 'init', 'conversation_id': 'c1', 'init': {{}}}})
step(step_index=1, step_type='agent_response', state='ACTIVE', text_delta='Reading')
step(step_index=1, step_type='agent_response', state='DONE', usage={FIRST_STEP!r})
step(step_index=2, step_type='tool', state='ACTIVE', tool_name='read_file')
step(step_index=2, step_type='tool', state='DONE', tool_name='read_file')
step(step_index=3, step_type='agent_response', state='DONE', text='blue', usage={SECOND_STEP!r})
send({{'event': 'result', 'result': {{'conversation_id': 'c1', 'status': 'SUCCESS', 'response': 'blue', 'usage': {RUN!r}}}}})
""", encoding="utf-8")
    events = [event async for event in Driver("gemini", [sys.executable, str(script)]).run(
        user="Count", system="Fake", endpoint="http://127.0.0.1:1/mcp", token="fake", permission=None)]
    usages = [event.data for event in events if event.kind == "usage"]
    assert [Usage.from_dict(data.get("request")) for data in usages] == [
        Usage(input=12361, output=279, reasoning=189), Usage(input=2430, cache_read=10304, output=49, reasoning=47), None]
    assert usages[-1] == {**RUN, "context_tokens": 2430 + 10304 + 49}


async def test_accounting_an_antigravity_turn_records_each_request_and_no_turn_row(monkeypatch, tmp_path, conn):
    async def play(loop, attempt):
        for step in (FIRST_STEP, SECOND_STEP):
            yield Event("usage", data={"request": {"input": step["input_tokens"], "cache_read": step["cache_read_tokens"],
                                                   "output": step["output_tokens"], "reasoning": step["thinking_tokens"]}})
        yield Event("usage", data=RUN)
        yield Event("final", "Done.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="gemini")
    rig.loop.ledger = ledger_for(conn)
    assert (await rig.loop.run()).final == "Done."
    assert rows(conn, "model, prompt_tokens, cache_read_tokens, completion_tokens, reasoning_tokens, grain, billing") == [
        ("cli:gemini:fake", 12361, 0, 279, 189, "request", "subscription"),
        ("cli:gemini:fake", 12734, 10304, 49, 47, "request", "subscription")]
    assert [total(makeup) for makeup in made_of(conn)] == [12361, 12734]


async def test_accounting_a_cursor_run_is_one_turn_row_with_its_cache_reads_and_writes(monkeypatch, tmp_path, conn):
    async def play(loop, attempt):
        yield Event("usage", data={"inputTokens": 1200, "outputTokens": 80, "cacheReadTokens": 9000,
                                   "cacheWriteTokens": 300, "reasoningTokens": 40})
        yield Event("final", "Done.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="cursor")
    rig.loop.ledger = ledger_for(conn)
    assert (await rig.loop.run()).final == "Done."
    assert rows(conn, "model, prompt_tokens, cache_read_tokens, cache_write_tokens, completion_tokens, reasoning_tokens,"
                      " grain, billing, context_window, makeup") == [
        ("cli:cursor:fake", 10500, 9000, 300, 80, 40, "turn", "subscription", None, None)]


async def test_accounting_a_copilot_run_is_one_turn_row_with_its_cache_reads_writes_and_window(monkeypatch, tmp_path, conn):
    async def play(loop, attempt):
        yield Event("usage", data={"totalTokens": 9620, "inputTokens": 1200, "cachedReadTokens": 8000, "cachedWriteTokens": 300,
                                   "outputTokens": 80, "thoughtTokens": 40, "context_tokens": 9580, "context_window": 200000})
        yield Event("final", "Done.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="copilot")
    rig.loop.ledger = ledger_for(conn)
    assert (await rig.loop.run()).final == "Done."
    assert rows(conn, "model, prompt_tokens, cache_read_tokens, cache_write_tokens, completion_tokens, reasoning_tokens,"
                      " grain, billing, context_window, makeup") == [
        ("cli:copilot:fake", 9500, 8000, 300, 80, 40, "turn", "subscription", 200000, None)]


async def test_accounting_an_antigravity_run_without_step_usage_is_one_turn_row_with_its_cache_reads(monkeypatch, tmp_path, conn):
    async def play(loop, attempt):
        yield Event("usage", data=SECOND_STEP)
        yield Event("final", "Done.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="gemini")
    rig.loop.ledger = ledger_for(conn)
    assert (await rig.loop.run()).final == "Done."
    assert rows(conn, "model, prompt_tokens, cache_read_tokens, completion_tokens, reasoning_tokens, grain, makeup") == [
        ("cli:gemini:fake", 12734, 10304, 49, 47, "turn", None)]
