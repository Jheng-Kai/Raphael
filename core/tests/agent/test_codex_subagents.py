import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from harness_kit import message_args

from raphael_core.agent.cli.brains import BRAINS
from raphael_core.agent.cli.discovery import CliBrains
from raphael_core.agent.cli.drivers import Driver, Event
from raphael_core.agent.cli.loop import CliLoop
from raphael_core.members.activity import Activity

from .test_accounting_cli import ledger_for, made_of, rows


def packet(method, thread="main", **params):
    return {"method": method, "params": {"threadId": thread, **params}}


def started(thread="main"):
    return packet("turn/started", thread, turn={"id": thread + "-turn", "rootTurnId": "main-turn", "status": "inProgress"})


def completed(thread="main", status="completed"):
    return packet("turn/completed", thread, turn={"id": thread + "-turn", "rootTurnId": "main-turn", "status": status})


def activity(kind, thread="child"):
    item = {"type": "subAgentActivity", "id": kind + "-" + thread, "kind": kind, "agentThreadId": thread,
            "agentPath": "/root/" + thread, "model": "small" if kind == "started" else None,
            "reasoningEffort": "xhigh" if kind == "started" else None}
    return [packet(method, turnId="main-turn", item=item) for method in ("item/started", "item/completed")]


def message(thread, text):
    item = {"type": "agentMessage", "id": thread + "-answer", "phase": "final_answer"}
    return [packet("item/started", thread, item={**item, "text": ""}),
            packet("item/agentMessage/delta", thread, itemId=item["id"], delta=text),
            packet("item/completed", thread, item={**item, "text": text})]


def usage(thread, tokens, window, count=1):
    last = {"inputTokens": tokens, "cachedInputTokens": 10, "cacheWriteInputTokens": 2, "outputTokens": 7,
            "reasoningOutputTokens": 3, "totalTokens": tokens + 7}
    return packet("thread/tokenUsage/updated", thread, turnId=thread + "-turn",
                  tokenUsage={"total": {key: value * count for key, value in last.items()},
                              "last": last, "modelContextWindow": window})


def connection(*packets):
    replies = [{"id": 1, "result": {}}, {"id": 2, "result": {"thread": {"id": "main"}, "model": "large"}},
               {"id": 3, "result": {"turn": {"id": "main-turn"}}}, started(), *packets]
    stdout = SimpleNamespace(readline=AsyncMock(side_effect=[json.dumps(p).encode() for p in replies]))
    return SimpleNamespace(send=AsyncMock(), cwd=".", kill=AsyncMock(), process=SimpleNamespace(returncode=None, stdout=stdout))


async def play(loop, monkeypatch, *packets):
    events = []

    async def run(self, **kwargs):
        self.child = connection(*packets)
        async for event in self._rpc(kwargs["user"], kwargs["system"], "", "", None, kwargs["permission"]):
            events.append(event)
            yield event

    monkeypatch.setattr(Driver, "run", run)
    server = SimpleNamespace(url="", token="", computer_url=None)
    assert await loop._attempt("codex", [], "large", server, None, ".") is None
    return events


def sent(driver):
    return [call.args[0] for call in driver.child.send.await_args_list]


def member(model, listed=({"id": "cli:codex:large", "reasoning_efforts": ["high", "ultra"], "persistent": True},)):
    brains = CliBrains(commands={})
    brains._models["codex"] = list(listed)
    return CliLoop(brains=brains, sessions=None, resume_session=False, member_id=5, model=model,
                   ledger=None, language="en", plain=True, system="", user="Count", tools=[],
                   progress=None, thinking=None, event=None, execute=None)


def test_only_codex_at_ultra_omits_the_instruction_against_native_subagents():
    from raphael_core.brain.clis import CLI_IDS
    from raphael_core.brain.model_ref import EFFORTS

    rule = "Never start a native CLI sub-agent. "
    plain = member("cli:codex:large").system
    assert rule in plain
    for name in CLI_IDS:
        assert member(f"cli:{name}:large").system == plain
        for effort in EFFORTS:
            assert member(f"cli:{name}:large?effort={effort}").system == plain
    assert member("cli:codex:large?effort=persistent").system == plain
    assert member("cli:codex:large?effort=ultra").system == plain.replace(rule, "")
    assert member("cli:codex:large?effort=ultra", [{"id": "cli:codex:large", "reasoning_efforts": ["high"]}]).system == plain


async def test_codex_keeps_its_own_subagents_only_at_ultra(tmp_path, monkeypatch):
    commands = {}

    async def stream(self, driver, launch):
        commands[driver.effort] = launch.command
        yield Event("final", "Done.")

    monkeypatch.setattr(type(BRAINS["codex"]), "stream", stream)
    monkeypatch.setattr("raphael_core.agent.cli.codex_server.limits", AsyncMock(return_value={}))
    monkeypatch.setattr("raphael_core.agent.cli.drivers.Child.start", AsyncMock())
    for effort in ("", "high", "persistent", "ultra"):
        driver = Driver("codex", ["codex"], effort=effort)
        async for _ in driver.run(user="Count", system="", endpoint="", token="", permission=None, cwd=str(tmp_path)):
            pass
    assert {effort for effort, command in commands.items() if "agents.enabled=false" in command} == {"", "high", "persistent"}
    assert "ultra" in commands


@pytest.mark.parametrize("effort", ["ultra", "persistent"])
async def test_the_members_stored_effort_reaches_turn_start(monkeypatch, effort):
    loop = member("cli:codex:large?effort=" + effort)
    await play(loop, monkeypatch, *message("main", "Member answer."), completed())
    start = next(p for p in sent(loop.driver) if p.get("method") == "turn/start")
    assert start["params"]["effort"] == effort


@pytest.mark.parametrize("effort", ["ultra", "persistent"])
async def test_a_saved_effort_the_model_no_longer_offers_is_left_out_and_one_whose_list_is_not_read_yet_is_sent(monkeypatch, effort):
    loop = member("cli:codex:large?effort=" + effort, [{"id": "cli:codex:large", "reasoning_efforts": ["high"]}])
    await play(loop, monkeypatch, *message("main", "Member answer."), completed())
    start = next(p for p in sent(loop.driver) if p.get("method") == "turn/start")
    assert "effort" not in start["params"] and loop.answered_by == "cli:codex:large"
    loop = member("cli:codex:large?effort=" + effort, [])
    await play(loop, monkeypatch, *message("main", "Member answer."), completed())
    start = next(p for p in sent(loop.driver) if p.get("method") == "turn/start")
    assert start["params"]["effort"] == effort and loop.answered_by == "cli:codex:large?effort=" + effort


@pytest.mark.parametrize("status", ["completed", "failed"])
async def test_only_the_members_thread_answers_and_each_subagent_request_is_counted_once(conn, monkeypatch, status):
    packets = [
        *activity("started"), started("child"), usage("main", 300, 128000),
        packet("item/started", "child", item={"type": "fileChange", "id": "edit"}),
        packet("item/reasoning/summaryTextDelta", "child", delta="Private thought"),
        packet("item/completed", "child", item={"type": "contextCompaction"}),
        *message("child", "Partial answer."), usage("child", 80, 32000), usage("child", 80, 32000),
        usage("child", 80, 32000, 2), *activity("completed"),
        *([packet("error", "child", error={"message": "Failed"}, willRetry=False)] if status == "failed" else []),
        completed("child", status), *message("main", "Member answer."), completed()]
    states = []
    tracker = Activity(lambda method, data: states.append(data["state"]))
    loop = member("cli:codex:large?effort=ultra")
    loop.ledger = ledger_for(conn)
    children = []
    loop.subagent = children.append
    loop._subagent({"id": "unnamed", "kind": "started"})
    loop._subagent({"id": "unnamed", "kind": "completed"})
    assert children == []
    with tracker.turn(5) as turn:
        loop.activity_turn = turn
        events = await play(loop, monkeypatch, *packets)
        assert loop._queue.get_nowait().final == "Member answer."
    assert [event.text for event in events if event.kind in ("text_delta", "message", "final")] == ["Member answer."] * 3
    assert not any(event.kind in ("compacted", "tool_start", "thinking", "error") for event in events)
    assert {event.text for event in events if event.kind == "turn"} == {"main-turn"}
    assert [event.data for event in events if event.kind == "subagent"] == [
        {"id": "child", "kind": "started", "path": "/root/child", "model": "small", "effort": "xhigh"},
        {"id": "child", "kind": "completed", "path": "/root/child", "model": "small", "effort": None}]
    assert children[0]["state"] == "running" and children[-1]["state"] == ("done" if status == "completed" else "failed")
    assert len({child["key"] for child in children}) == 1
    assert all(child["name"] == "child" and child["model"] == "cli:codex:small?effort=xhigh" for child in children)
    assert "Partial answer" not in str(children) and "Private thought" not in str(children)
    assert states == ["thinking", "working", "thinking", "done", "idle"]
    assert (loop._usage["context_tokens"], loop._usage["context_window"]) == (307, 128000)
    assert loop.ledger.model == "cli:codex:large?effort=ultra"
    fields = ("model, job, grain, turn_id, prompt_tokens, cache_read_tokens, cache_write_tokens, "
              "completion_tokens, reasoning_tokens, context_window")
    assert rows(conn, fields) == [
        ("cli:codex:large?effort=ultra", "chat", "request", 11, 300, 10, 2, 7, 3, 128000),
        ("cli:codex:small", "subagent", "request", 11, 80, 10, 2, 7, 3, 32000),
        ("cli:codex:small", "subagent", "request", 11, 80, 10, 2, 7, 3, 32000)]
    assert made_of(conn)[1:] == [None, None]


async def test_a_subagents_success_does_not_hide_the_members_failure():
    driver = Driver("codex", [], effort="ultra")
    driver.child = connection(*activity("started"), started("child"), *message("child", "Partial answer."),
                              completed("child"), completed(status="failed"))
    events = [event async for event in driver._rpc("Count", "", "", "", None, None)]
    assert [event.data for event in events if event.kind == "subagent_end"] == [{"id": "child", "kind": "completed"}]
    assert events[-1].kind == "error"
    assert not any(event.kind in ("final", "message", "text_delta") for event in events)


async def test_stopping_codex_interrupts_the_member_and_each_still_running_subagent():
    driver = Driver("codex", [], effort="ultra")
    driver.child = connection(*activity("started", "done"), started("done"), completed("done"),
                              *activity("started", "first"), started("first"), *activity("started", "second"), started("second"),
                              packet("item/agentMessage/delta", delta="Working"))
    async for event in driver._rpc("Count", "", "", "", None, None):
        if event.kind == "text_delta":
            await driver.interrupt()
            break
    stops = [p for p in sent(driver) if p.get("method") == "turn/interrupt"]
    assert len({p["id"] for p in stops}) == 3
    assert sorted((p["params"]["threadId"], p["params"]["turnId"]) for p in stops) == [
        ("first", "first-turn"), ("main", "main-turn"), ("second", "second-turn")]
    driver.child.kill.assert_awaited_once()


async def test_a_side_chat_requests_a_temporary_thread_and_accepts_only_its_own_tool_server():
    driver = Driver(next(name for name, brain in BRAINS.items() if brain.sandbox == "read-only"), [])
    driver.ephemeral = True
    driver.child = connection({**packet("mcpServer/elicitation/request", serverName="raphael"), "id": 11},
                              {**packet("mcpServer/elicitation/request", serverName="computer"), "id": 12},
                              *message("main", "The file is ready."), completed())
    events = [event async for event in driver._rpc("Which file?", "", "", "", None, AsyncMock())]
    assert events[-1].text == "The file is ready."
    assert next(p["params"] for p in sent(driver) if p.get("method") == "thread/start")["ephemeral"]
    answers = {p["id"]: p["result"]["action"] for p in sent(driver) if p.get("id") in (11, 12)}
    assert answers == {11: "accept", 12: "decline"}


async def test_a_subagents_approval_and_elicitation_are_answered_without_erasing_the_members_reply():
    approve = AsyncMock(return_value="once")
    driver = Driver("codex", [], effort="ultra")
    driver.child = connection(*activity("started"), started("child"), *message("main", "Member answer."),
                              {**packet("item/commandExecution/requestApproval", "child", command="echo hello"), "id": 10},
                              {**packet("mcpServer/elicitation/request", "child", serverName="raphael"), "id": 11},
                              completed("child"), completed())
    events = [event async for event in driver._rpc("Count", "", "", "", None, approve)]
    assert events[-1].text == "Member answer."
    assert approve.await_args.args[0]["threadId"] == "child"
    assert {p["id"]: p["result"] for p in sent(driver) if "result" in p} == {
        10: {"decision": "accept"}, 11: {"action": "accept", "content": {}}}


async def test_codex_file_changes_are_declined_without_an_owner_prompt():
    approve = AsyncMock(return_value="once")
    driver = Driver("codex", [])
    driver.child = connection({**packet("item/fileChange/requestApproval"), "id": 10},
                              {**packet("applyPatchApproval"), "id": 11}, *message("main", "Done"), completed())
    events = [event async for event in driver._rpc("Edit", "", "", "", None, approve)]
    assert events[-1].text == "Done"
    approve.assert_not_called()
    replies = {p["id"]: p["result"]["decision"] for p in sent(driver) if "result" in p}
    assert replies[10] == "decline"
    assert replies[11]["denied"]["rejection"]


def test_antigravity_denies_native_files_and_commands_but_keeps_raphael_tools(tmp_path):
    from raphael_core.agent.cli.drivers import antigravity_home

    home = antigravity_home(tmp_path, "endpoint", "token", "system", computer_endpoint="computer")
    path = home / ".gemini" / "antigravity-cli" / "settings.json"
    permissions = json.loads(path.read_text())["permissions"]
    assert permissions["allow"] == ["mcp(raphael/*)", "mcp(computer/*)"]
    assert {"read_file(*)", "write_file(*)", "command(*)"} <= set(permissions["deny"])


async def test_child_words_and_tools_stay_on_the_matching_child_turn(monkeypatch):
    loop = member("cli:codex:large?effort=ultra")
    children = []
    loop.subagent = children.append
    item = {"type": "mcpToolCall", "tool": "map", "id": "lookup", "arguments": {"query": "private"}, "status": "completed"}
    def child(method, data, turn="child-turn"):
        return packet("item/" + method, "child", turnId=turn, item=data)
    words = {"type": "agentMessage", "text": "Looking", "phase": "commentary"}
    await play(loop, monkeypatch, *activity("started"), started("child"), child("completed", words, "stray"),
               child("completed", words), child("started", item), child("completed", item),
               child("completed", {**words, "text": "Found", "phase": "final_answer"}),
               completed("child"), *message("main", "Main"), completed())
    assert [row.get("text", row.get("outcome")) for row in children[1:-1]] == ["Looking", "in_progress", "ok", "Found"]
    assert "private" not in str(children) and loop._queue.get_nowait().final == "Main"


async def test_a_native_piece_sends_only_to_its_own_view(monkeypatch):
    from raphael_core.agent.chat_messages import Delivery
    loop = member("cli:codex:large?effort=ultra")
    children, parent = [], []
    loop.subagent = children.append
    loop.delivery = Delivery(parent.append, offers=True)
    def start(thread, turn, message):
        return packet("item/started", thread, turnId=turn, item={
            "type": "mcpToolCall", "tool": "send_message", "arguments": {"message": message}})

    async def run(driver, **kwargs):
        driver.child = connection(*activity("started"), started("child"),
                                  start("child", "not-current", "Private."), start("child", "child-turn", "Progress."),
                                  start("main", "main-turn", "Sent."), *message("main", "Private."), completed())
        async for event in driver._rpc(kwargs["user"], kwargs["system"], "", "", None, kwargs["permission"]):
            if event.kind == "message":
                assert "Private." not in driver.message_turns
                assert (await loop._tool("child", "send_message", {"message": "Progress."})).ok
                assert (await loop._tool("parent", "send_message", message_args("Sent."))).ok
            yield event

    monkeypatch.setattr(Driver, "run", run)
    server = SimpleNamespace(url="", token="", computer_url=None)
    assert await loop._attempt("codex", [], "large", server, None, ".") is None
    assert [reply.text for reply in parent] == ["Sent."] and loop.delivery.offer is None
    assert [row["text"] for row in children if row.get("kind") == "progress"] == ["Progress."]
