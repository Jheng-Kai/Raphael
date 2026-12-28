import json
import os
import sys
from types import SimpleNamespace

import pytest

from raphael_core.agent.cli.brains import BRAINS, acp
from raphael_core.agent.cli.brains.acp import Acp, raphael_tool
from raphael_core.agent.cli.drivers import Driver, Event
from raphael_core.brain.meter import Usage, acp as acp_usage

ENDPOINT = "http://127.0.0.1:1/mcp"
COMPUTER = "http://127.0.0.1:2/mcp"
USAGE = {"totalTokens": 9580, "inputTokens": 1200, "cachedReadTokens": 8000, "cachedWriteTokens": 300,
         "outputTokens": 80, "thoughtTokens": 40}
NO_FILES = {"fs": {"readTextFile": False, "writeTextFile": False}, "terminal": False}

FAKE_AGENT = r'''import json, os, sys
from pathlib import Path
mode, record = sys.argv[1], Path(sys.argv[2])
rules = Path.cwd() / "AGENTS.md"
seen = {"args": sys.argv[3:], "cwd": os.getcwd(), "rules": rules.read_text(encoding="utf-8") if rules.exists() else None,
        "received": []}
def keep():
    record.write_text(json.dumps(seen), encoding="utf-8")
keep()
def send(value):
    print(json.dumps(value), flush=True)
def receive():
    line = sys.stdin.readline()
    if not line:
        sys.exit(0)
    seen["received"].append(json.loads(line))
    keep()
    return seen["received"][-1]
def reply(packet, result):
    send({"jsonrpc": "2.0", "id": packet["id"], "result": result})
def fail(packet, code, message):
    send({"jsonrpc": "2.0", "id": packet["id"], "error": {"code": code, "message": message}})
def update(session, **fields):
    send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": session, "update": fields}})
def text(value):
    return {"type": "text", "text": value}
OPTIONS = [{"optionId": "yes", "name": "Allow", "kind": "allow_once"},
           {"optionId": "always", "name": "Always allow", "kind": "allow_always"},
           {"optionId": "no", "name": "Reject", "kind": "reject_once"}]
def ask(identifier, method, params):
    send({"jsonrpc": "2.0", "id": identifier, "method": method, "params": params})
    return receive()
def permit(session, identifier, call, title, kind):
    return ask(identifier, "session/request_permission", {"sessionId": session, "options": OPTIONS,
               "toolCall": {"toolCallId": call, "title": title, "kind": kind}})
reply(receive(), {"protocolVersion": 1, "agentCapabilities": {"loadSession": mode != "unloadable",
      "mcpCapabilities": {"http": True}}, "authMethods": []})
opened = receive()
for _ in range({"passing": 1, "internal": 1, "broken": 3}.get(mode, 0)):
    fail(opened, -32603, "Internal error" if mode == "internal" else "connection reset by peer")
    opened = receive()
if opened["method"] == "session/load" and mode == "signed_out_loading":
    fail(opened, -32000, "Authentication required")
    sys.exit(0)
if opened["method"] == "session/load" and mode == "lost":
    fail(opened, -32002, "Resource not found")
    opened = receive()
if opened["method"] == "session/load":
    old = opened["params"]["sessionId"]
    update(old, sessionUpdate="user_message_chunk", content=text("OLD-QUESTION"))
    update(old, sessionUpdate="agent_message_chunk", content=text("OLD-ANSWER"))
    reply(opened, {})
elif mode == "signed_out":
    fail(opened, -32000, "Authentication required")
    sys.exit(0)
else:
    reply(opened, {"sessionId": "s2"})
prompt = receive()
session = prompt["params"]["sessionId"]
if mode == "refusal":
    reply(prompt, {"stopReason": "refusal"})
    sys.exit(0)
if mode != "answer":
    update(session, sessionUpdate="agent_message_chunk", content=text("ok"))
    reply(prompt, {"stopReason": "end_turn"})
    sys.exit(0)
update(session, sessionUpdate="agent_thought_chunk", content=text("PRIVATE-REASONING"))
update(session, sessionUpdate="agent_message_chunk", content=text("Let me "), messageId="m1")
update(session, sessionUpdate="agent_message_chunk", content=text("look."), messageId="m1")
update(session, sessionUpdate="tool_call", toolCallId="c1", title="raphael/routine_list", kind="other", status="pending")
permit(session, 7, "c1", "raphael/routine_list", "other")
update(session, sessionUpdate="tool_call_update", toolCallId="c1", status="completed",
       content=[{"type": "content", "content": text("[]")}])
update(session, sessionUpdate="tool_call", toolCallId="c2", title="rm notes.txt", kind="execute", status="pending")
permit(session, 8, "c2", "rm notes.txt", "execute")
update(session, sessionUpdate="tool_call_update", toolCallId="c2", status="failed")
ask(9, "fs/read_text_file", {"sessionId": session, "path": "notes.txt"})
ask(10, "terminal/create", {"sessionId": session, "command": "rm", "args": ["notes.txt"]})
update(session, sessionUpdate="agent_message_chunk", content=text("Done"), messageId="m2")
update(session, sessionUpdate="agent_message_chunk", content=text("."), messageId="m2")
update(session, sessionUpdate="usage_update", used=12000, size=200000)
reply(prompt, {"stopReason": "end_turn", "usage": %(usage)r})
''' % {"usage": USAGE}


class Fake(Acp):
    id = "acp_fake"
    executable = "fake-agent"


@pytest.fixture
def agent(tmp_path, monkeypatch):
    monkeypatch.setitem(BRAINS, Fake.id, Fake())
    script = tmp_path / "fake_agent.py"
    script.write_text(FAKE_AGENT, encoding="utf-8")
    record = tmp_path / "record.json"

    async def run(mode, **options):
        driver = Driver(Fake.id, [sys.executable, str(script), mode, str(record)], environ=dict(os.environ))
        driver.ephemeral = options.pop("ephemeral", False)
        values = {"user": "question", "system": "persona", "endpoint": ENDPOINT, "token": "ephemeral", "permission": None,
                  "cwd": str(tmp_path / "conversation" / Fake.id), **options}
        events = [event async for event in driver.run(**values)]
        return events, json.loads(record.read_text(encoding="utf-8"))

    return run


def sent(seen, method):
    return [packet for packet in seen["received"] if packet.get("method") == method]


def answered(seen, identifier):
    return next(packet for packet in seen["received"] if packet.get("id") == identifier and "method" not in packet)


async def test_an_acp_agent_is_offered_no_files_or_terminal_and_only_raphaels_servers(agent, tmp_path):
    workspace = tmp_path / "conversation" / Fake.id / "workspace"
    _, seen = await agent("answer", computer_endpoint=COMPUTER)
    assert os.path.realpath(seen["cwd"]) == os.path.realpath(workspace) and seen["rules"] == "persona"
    assert sent(seen, "initialize")[0]["params"] == {"protocolVersion": 1, "clientCapabilities": NO_FILES}
    bearer = [{"name": "Authorization", "value": "Bearer ephemeral"}]
    assert sent(seen, "session/new")[0]["params"] == {"cwd": str(workspace), "mcpServers": [
        {"type": "http", "name": "raphael", "url": ENDPOINT, "headers": bearer},
        {"type": "http", "name": "computer", "url": COMPUTER, "headers": bearer}]}
    assert sent(seen, "session/prompt")[0]["params"] == {"sessionId": "s2", "prompt": [{"type": "text", "text": "question"}]}


@pytest.mark.parametrize("no_tools", [True, False])
async def test_a_side_chat_may_use_only_the_raphael_tools_it_was_offered(agent, no_tools):
    _, seen = await agent("answer", ephemeral=True, no_tools=no_tools)
    servers = sent(seen, "session/new")[0]["params"]["mcpServers"]
    assert [server["name"] for server in servers] == ([] if no_tools else ["raphael"])
    for identifier, option in ((7, "no" if no_tools else "yes"), (8, "no")):
        assert answered(seen, identifier)["result"] == {"outcome": {"outcome": "selected", "optionId": option}}


async def test_an_acp_agent_may_run_raphaels_tools_and_nothing_else(agent):
    _, seen = await agent("answer")
    assert answered(seen, 7)["result"] == {"outcome": {"outcome": "selected", "optionId": "yes"}}
    assert answered(seen, 8)["result"] == {"outcome": {"outcome": "selected", "optionId": "no"}}
    assert answered(seen, 9)["error"]["code"] == answered(seen, 10)["error"]["code"] == -32601


@pytest.mark.parametrize("call,servers,tool", [
    ({"title": "raphael/routine_list", "kind": "other"}, ("raphael",), ("raphael", "routine_list")),
    ({"title": "mcp__raphael__routine_list"}, ("raphael",), ("raphael", "routine_list")),
    ({"title": "computer__screenshot", "kind": "other"}, ("raphael", "computer"), ("computer", "screenshot")),
    ({"title": "computer__screenshot", "kind": "other"}, ("raphael",), None),
    ({"title": "raphael/routine_list", "kind": "execute"}, ("raphael",), None),
    ({"title": "raphael/routine_list", "kind": "edit"}, ("raphael",), None),
    ({"title": "raphael/routine_list", "kind": "fetch"}, ("raphael",), None),
    ({"title": "Run raphael/routine_list"}, ("raphael",), None),
    ({"title": "raphael/routine_list; rm notes.txt"}, ("raphael",), None),
    ({"title": "other/routine_list"}, ("raphael",), None),
    ({}, ("raphael",), None),
])
def test_only_a_call_named_as_one_of_raphaels_servers_tools_is_raphaels(call, servers, tool):
    assert raphael_tool(call, servers) == tool


async def test_an_acp_agent_streams_its_words_tools_session_and_usage_like_every_brain(agent):
    events, _ = await agent("answer")
    assert [event.text for event in events if event.kind == "text_delta"] == ["Let me ", "look.", "Done", "."]
    assert [event.text for event in events if event.kind == "message"] == ["Let me look.", "Done."]
    assert [event.data for event in events if event.kind in ("tool_start", "tool_end")] == [
        {"id": "c1", "name": "routine_list", "server": "raphael"}, {"id": "c1", "name": "routine_list", "ok": True},
        {"id": "c2", "name": "execute", "server": ""}, {"id": "c2", "name": "execute", "ok": False}]
    assert [event.data for event in events if event.kind == "usage"] == [
        {**USAGE, "context_tokens": 12000, "context_window": 200000}]
    assert [event.text for event in events if event.kind == "session"] == ["s2"]
    assert events[-1] == Event("final", "Done.")
    assert not any(event.kind in ("thinking", "error") for event in events)
    assert all("PRIVATE-REASONING" not in event.text for event in events)


async def test_an_acp_session_is_loaded_next_turn_without_hearing_its_history_again(agent):
    events, seen = await agent("resume", session="s1")
    assert sent(seen, "session/load")[0]["params"]["sessionId"] == "s1" and not sent(seen, "session/new")
    assert sent(seen, "session/prompt")[0]["params"]["sessionId"] == "s1"
    assert [event.text for event in events if event.kind == "session"] == ["s1"]
    assert [event.text for event in events if event.kind in ("text_delta", "message")] == ["ok", "ok"]
    assert events[-1] == Event("final", "ok")


@pytest.mark.parametrize("mode", ["lost", "unloadable"])
async def test_an_acp_session_that_cannot_be_loaded_starts_anew_with_the_history_in_the_request(agent, mode):
    events, seen = await agent(mode, session="s1", fresh_context=lambda: "question with history")
    assert sent(seen, "session/new") and Event("context_reset") in events
    assert sent(seen, "session/prompt")[0]["params"] == {"sessionId": "s2", "prompt": [{"type": "text", "text": "question with history"}]}
    assert events[-1] == Event("final", "ok")


@pytest.mark.parametrize("mode,kind", [("refusal", "refused"), ("signed_out", "auth_expired")])
async def test_an_acp_turn_that_ends_without_an_answer_says_why(agent, mode, kind):
    events, _ = await agent(mode)
    assert events[-1].kind == "error" and events[-1].text == kind


async def test_an_interrupted_acp_turn_is_cancelled_by_its_session():
    told = []

    async def send(value):
        told.append(value)

    driver = SimpleNamespace(turn="s2", child=SimpleNamespace(send=send))
    await Fake().stop(driver)
    await Fake().stop(SimpleNamespace(turn=None, child=SimpleNamespace(send=send)))
    assert told == [{"jsonrpc": "2.0", "method": "session/cancel", "params": {"sessionId": "s2"}}]


def test_acp_usage_counts_new_input_apart_from_the_cache():
    assert acp_usage(USAGE) == Usage(input=1200, cache_read=8000, cache_write=300, output=80, reasoning=40)
    assert Fake().spent(USAGE) == acp_usage(USAGE)


@pytest.mark.parametrize("mode, kept", [("passing", True), ("internal", True), ("broken", False)])
async def test_a_passing_failure_to_load_keeps_the_acp_session(agent, monkeypatch, mode, kept):
    monkeypatch.setattr(acp, "RESUME_WAITS_S", (0, 0))
    events, seen = await agent(mode, session="s1", fresh_context=lambda: "question with history")
    assert len(sent(seen, "session/load")) == (2 if kept else 3) and bool(sent(seen, "session/new")) is not kept
    assert sent(seen, "session/prompt")[0]["params"]["sessionId"] == ("s1" if kept else "s2")
    assert (Event("context_reset") in events) is not kept and events[-1] == Event("final", "ok")


async def test_a_sign_in_met_while_loading_keeps_the_acp_session_for_later(agent):
    events, seen = await agent("signed_out_loading", session="s1")
    assert (events[-1].kind, events[-1].text) == ("error", "auth_expired") and not sent(seen, "session/new")
