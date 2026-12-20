import asyncio
import json
import time
from types import SimpleNamespace

import httpx
import pytest

from raphael_core.agent.cli.loop import CliLoop
from raphael_core.agent.search_routes import SearchRoutes
from raphael_core.computer.local_tools import member_context
from raphael_core.memory import tool_events
from raphael_core.protocol import RpcError
from raphael_core.router import Router
from raphael_core.services.hub import ServiceHub
from raphael_core.services.keys import memory_keys
from raphael_core.worker.loop import Outcome

from .test_answering import client, setup, member, typed  # noqa: F401
from .test_cli_brains import fake_brain

FOUND = "https://found.example/article"
SEARCHER = '''import json, sys, urllib.request
from pathlib import Path
config = json.loads(Path(sys.argv[sys.argv.index("--mcp-config") + 1]).read_text())["mcpServers"]["raphael"]
json.loads(sys.stdin.readline())
def send(value): print(json.dumps(value), flush=True)
def call(name, arguments):
    packet = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": arguments}}
    request = urllib.request.Request(config["url"], data=json.dumps(packet).encode(), headers={**config["headers"], "Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(request, timeout=15))["result"]
if sys.argv[sys.argv.index("--tools") + 1] == "WebSearch":
    send({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "s1", "name": "WebSearch", "input": {"query": "found"}}]}})
    send({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "s1", "content": "Links: " + json.dumps([{"title": "Found", "url": "https://found.example/article"}])}]}})
    said = "own"
else:
    said = "service"
    call("web_search", {"query": "found"})
read = call("web_read", {"url": "https://found.example/article"})
send({"type": "result", "subtype": "success", "result": said + (" refused" if read["isError"] else " read")})
'''


@pytest.fixture
async def web(setup):  # noqa: F811
    rig, team = setup
    asked = []

    def answer(request):
        asked.append(request.headers.get("host", request.url.host))
        if request.url.host == "api.search.brave.com":
            return httpx.Response(200, json={"web": {"results": [{"title": "Found", "url": FOUND, "description": "d"}]}})
        if request.headers.get("host") == "found.example":
            return httpx.Response(200, html="<title>Article</title><p>" + "The text of the article. " * 40 + "</p>")
        return httpx.Response(503)

    async def resolve(host, port):
        return ["93.184.216.34"]

    keys = memory_keys()
    hub = ServiceHub(rig.conn, rig.service._client, keys, transport=httpx.MockTransport(answer), resolver=resolve)
    rig.service._tools.services = hub
    rig.hub, rig.service_keys, rig.asked = hub, keys, asked
    yield rig, team
    await hub.aclose()


def searches(turn):
    return [(step["tool"], step["outcome"], step["detail"]) for step in turn["steps"] if step["tool"] in ("web_search", "web_read")]


async def test_a_member_on_a_subscription_searches_with_it_and_opens_what_it_found(web, tmp_path, conn):
    rig, team = web
    teacher = member(team, model="cli:claude")
    fake_brain(rig, tmp_path, SEARCHER)
    result = await typed(rig, "What is new?", teacher.id, language="en")
    assert result["text"] == "own read" and rig.asked == ["found.example"]
    [turn] = (await rig.call("agent.history.list", {"member_id": teacher.id}))["turns"]
    assert searches(turn) == [("web_search", "ok", "cli:claude"), ("web_read", "ok", "builtin")]
    [row] = conn.execute("SELECT redacted_result FROM turn_tool_events WHERE tool='web_search' AND external=1").fetchall()
    assert FOUND in row[0]
    assert [(row.tool, row.outcome) for row in rig.service._gate._audit.recent(10) if row.tool == "web_search"] == [("web_search", "ok")]


async def test_a_page_found_in_an_earlier_turn_can_still_be_opened(web, tmp_path):
    rig, team = web
    teacher = member(team, model="cli:claude")
    fake_brain(rig, tmp_path, SEARCHER)
    await typed(rig, "What is new?", teacher.id, language="en")
    (tmp_path / "fake.py").write_text(SEARCHER.replace('== "WebSearch"', '== "never"').replace('    call("web_search", {"query": "found"})\n', ""), encoding="utf-8")
    assert (await typed(rig, "Open it again", teacher.id, language="en"))["text"] == "service read"


async def scripted(rig, monkeypatch, text, member_id, work, **fields):
    async def run(loop):
        await work(loop)
        loop._queue.put_nowait(Outcome("done", final="Ready."))

    monkeypatch.setattr(CliLoop, "_work", run)
    return await rig.call("agent.ask", {"session_id": "s1", "text": text, "ui_language": "en", "source": "app",
                                        "member_id": member_id, **fields})


def found(url=FOUND):
    return {"id": "s", "ok": True, "query": "found", "results": [{"title": "Found", "url": url, "snippet": ""}], "began": time.perf_counter()}


async def test_a_turn_taken_up_again_can_still_open_what_it_had_found(web, monkeypatch):
    rig, team = web
    teacher, read = member(team, model="cli:codex"), []

    async def nothing(loop):
        return None

    await scripted(rig, monkeypatch, "Hello", teacher.id, nothing)
    [earlier] = (await rig.call("agent.history.list", {"member_id": teacher.id}))["turns"]
    turn = rig.history.add(session_id="s1", question="What is new?", text="", prefix="", route="answer", status="error",
                           member_id=teacher.id, failure={"kind": "network", "provider": "cli:codex"}, conversation_id=earlier["conversation_id"])
    tool_events.record(rig.conn, turn, "e1", "web_search", {"query": "found"}, json.dumps({"results": found()["results"]}), ok=True, external=True)

    async def work(loop):
        read.append(await loop._execute("r", "web_read", {"url": FOUND}))

    await scripted(rig, monkeypatch, "", teacher.id, work, resume_turn_id=turn)
    assert [result.ok for result in read] == [True]


async def test_a_search_is_on_record_even_when_the_turn_stops_right_after_it(web, monkeypatch, conn):
    rig, team = web
    teacher, waiting, before = member(team, model="cli:codex"), asyncio.Event(), []

    async def landings(pages):
        before.extend(conn.execute("SELECT redacted_result FROM turn_tool_events WHERE tool='web_search' AND external=1").fetchall())
        waiting.set()
        await asyncio.Event().wait()

    async def work(loop):
        await loop.searched(found())

    monkeypatch.setattr(rig.hub, "landings", landings)
    asked = asyncio.create_task(scripted(rig, monkeypatch, "What is new?", teacher.id, work))
    await asyncio.wait_for(waiting.wait(), 10)
    assert len(before) == 1 and FOUND in before[0][0]
    await rig.call("agent.cancel", {"session_id": "s1"})
    await asyncio.wait_for(asked, 10)
    [turn] = (await rig.call("agent.history.list", {"member_id": teacher.id}))["turns"]
    assert searches(turn) == [("web_search", "ok", "cli:codex")]
    [row] = conn.execute("SELECT redacted_result FROM turn_tool_events WHERE tool='web_search' AND external=1").fetchall()
    assert FOUND in row[0]


async def test_a_search_is_on_record_before_its_line_is_written(web, monkeypatch, conn):
    from contextlib import asynccontextmanager

    rig, team = web
    teacher, waiting = member(team, model="cli:codex"), asyncio.Event()

    @asynccontextmanager
    async def writing(*args, **kwargs):
        waiting.set()
        await asyncio.Event().wait()
        yield {}

    async def work(loop):
        await loop.searched(found())

    monkeypatch.setattr("raphael_core.agent.service.observed_action", writing)
    asked = asyncio.create_task(scripted(rig, monkeypatch, "What is new?", teacher.id, work))
    await asyncio.wait_for(waiting.wait(), 10)
    await rig.call("agent.cancel", {"session_id": "s1"})
    await asyncio.wait_for(asked, 10)
    [row] = conn.execute("SELECT redacted_result FROM turn_tool_events WHERE tool='web_search' AND external=1").fetchall()
    assert FOUND in row[0]


async def test_a_record_still_fits_after_its_pages_got_longer_addresses(web, monkeypatch):
    from raphael_core.agent.tools import ToolResult

    rig, _ = web

    async def landings(pages):
        return [{**page, "url": page["url"] + "p" * 900} for page in pages]

    monkeypatch.setattr(rig.hub, "landings", landings)
    result = ToolResult("web_search", True, {"results": [{"title": "T", "url": f"https://a.example/{n}", "snippet": "s" * 400} for n in range(40)]})
    assert await rig.service._tools.land(result)
    assert result.data["results"] and len(json.dumps(result.data)) < tool_events.RESULT_CHARS


async def test_a_rule_for_one_members_project_holds_for_that_member_only(web, monkeypatch, tmp_path):
    from raphael_core.agent.safety import DENY
    from raphael_core.computer import local_tools

    rig, team = web
    ada, bo = (member(team, name=name, model="cli:claude") for name in ("Ada", "Bo"))
    gate = rig.service._gate
    monkeypatch.setattr(gate, "_plugins", SimpleNamespace(permission_folder=lambda: tmp_path / str(local_tools._CONTEXT.get()[5])))
    with local_tools.command_scope(member_context(ada.id)):
        [(scope, label)] = gate.scopes("web_search", {}, restrictions=True)
    rules = gate._safety.rules
    rules.update(rules.always(scope, label, "en").id, verdict=DENY)
    routes = {row["id"]: (row["own"], row["why"]) for row in await SearchRoutes(rig.service, team.members).members()}
    assert routes == {0: ("claude", ""), ada.id: ("", "refused"), bo.id: ("claude", "")}
    allowed = []

    async def work(loop):
        allowed.append(await loop.search_allowed())

    for person in (ada, bo):
        await scripted(rig, monkeypatch, "What is new?", person.id, work)
    assert allowed == [False, True]
    assert await SearchRoutes(rig.service, team.members).test({"member_id": ada.id}) == {"error": "refused", "tried": {}}


async def test_a_test_asks_again_whether_the_member_may_search(web, monkeypatch):
    rig, team = web
    teacher, asked = member(team, model="cli:claude"), []
    answers = ["runs", "runs", "refused", "refused"]

    async def permission(*args, **kwargs):
        return answers.pop(0)

    async def work(loop):
        asked.extend([await loop.search_allowed(), await loop.search_allowed()])
        loop._queue.put_nowait(Outcome("done", final="done"))

    monkeypatch.setattr(rig.service._gate, "search_permission", permission)
    monkeypatch.setattr(CliLoop, "_work", work)
    assert await SearchRoutes(rig.service, team.members).test({"member_id": teacher.id}) == {"error": "refused", "tried": {}}
    assert asked == [True, False] and rig.asked == []


@pytest.mark.parametrize("key, value, said", [("web_search_service", "searxng", None), ("web_search_enabled", False, {"error": "off"})])
async def test_a_test_searches_no_more_once_the_choice_changed(web, monkeypatch, key, value, said):
    rig, team = web
    teacher, asked = member(team, model="cli:claude"), []

    async def work(loop):
        asked.append(await loop.search_allowed())
        rig.settings.set(key, value)
        asked.append(await loop.search_allowed())
        loop._queue.put_nowait(Outcome("done", final="done"))

    monkeypatch.setattr(CliLoop, "_work", work)
    result = await SearchRoutes(rig.service, team.members).test({"member_id": teacher.id})
    assert asked == [True, False] and rig.asked == [] and (said is None or result == said)


async def test_an_address_found_by_the_landing_replaces_the_redirect_in_the_record(web, monkeypatch, conn):
    rig, team = web
    teacher = member(team, model="cli:gemini")

    async def landings(pages):
        return [{**page, "url": "https://landed.example/"} for page in pages]

    async def work(loop):
        await loop.searched(found())
        loop._queue.put_nowait(Outcome("done", final="Ready."))

    monkeypatch.setattr(rig.hub, "landings", landings)
    await scripted(rig, monkeypatch, "What is new?", teacher.id, work)
    [row] = conn.execute("SELECT redacted_result FROM turn_tool_events WHERE tool='web_search' AND external=1").fetchall()
    assert "https://landed.example/" in row[0]


async def test_the_test_button_spends_nothing_past_the_monthly_limit(web, monkeypatch):
    rig, team = web
    rig.settings.set("agent_model", "openai/gpt-6-luna")
    rig.settings.set("web_search_service", "openrouter")
    monkeypatch.setattr(rig.service._spend, "is_over", lambda limit: True)
    assert await SearchRoutes(rig.service, team.members).test({"member_id": 0}) == {
        "error": "monthly_budget", "tried": {"openrouter": "monthly_budget"}}
    assert rig.client.text_calls == []


async def test_an_address_the_cli_opens_by_itself_does_not_become_one_to_read(web, monkeypatch):
    rig, team = web
    teacher = member(team, model="cli:codex")
    written, read = "https://other.example/?note=private", []

    async def work(loop):
        await loop.searched({"id": "p", "ok": True, "url": written, "results": [], "began": time.perf_counter()})
        read.append(await loop._execute("r", "web_read", {"url": written}))
        loop._queue.put_nowait(Outcome("done", final="Ready."))

    monkeypatch.setattr(CliLoop, "_work", work)
    await typed(rig, "What is new?", teacher.id, language="en")
    assert [(result.ok, result.kind) for result in read] == [(False, "url_not_seen")] and rig.asked == []


@pytest.mark.parametrize("mode, free", [("direct", True), ("bypass", True), ("ask", False), ("plan", True)])
async def test_the_own_search_runs_only_where_a_search_needs_no_card(web, mode, free):
    rig, _ = web
    rig.settings.set("action_mode", mode)
    assert (await rig.service._gate.search_permission(member_context(0), language="en", ledger=None) == "runs") is free


@pytest.mark.parametrize("case", ["pinned", "ask", "refused"])
async def test_the_own_search_is_off_when_the_owner_picked_a_service_or_wants_to_be_asked(web, tmp_path, case):
    rig, team = web
    teacher = member(team, model="cli:claude")
    fake_brain(rig, tmp_path, SEARCHER)
    rig.service_keys.set("brave", "k")
    if case == "pinned":
        rig.settings.set("web_search_service", "brave")
        result = await typed(rig, "What is new?", teacher.id, language="en")
        assert result["text"] == "service read" and rig.asked == ["api.search.brave.com", "found.example"]
        return
    if case == "ask":
        rig.settings.set("action_mode", "ask")
    else:
        from raphael_core.agent.safety import DENY, narrow_scope
        rules = rig.service._gate._safety.rules
        rules.update(rules.always(narrow_scope("web_search"), "Search the web", "en").id, verdict=DENY)
    assert await rig.service._gate.search_permission(member_context(0), language="en", ledger=None) != "runs"


async def test_the_route_of_each_member_is_the_one_it_really_takes(web):
    rig, team = web
    people = [member(team, name="Ada", model="cli:claude")]
    routes = SearchRoutes(rig.service, team.members)

    async def shown():
        return {row["id"]: (row["own"], row["service"], row["why"]) for row in await routes.members()}

    assert await shown() == {0: ("claude", "", ""), people[0].id: ("claude", "", "")}
    rig.settings.set("agent_model", "cli:cursor")
    assert (await shown())[0] == ("", "exa-free", "")
    rig.settings.set("agent_model", "cli:codex")
    rig.settings.set("action_mode", "ask")
    assert (await shown())[0] == ("", "exa-free", "asks")
    rig.settings.set("web_search_service", "openrouter")
    assert (await shown())[0] == ("", "exa-free", "api_only")
    rig.settings.set("agent_model", "openai/gpt-6-luna")
    assert (await shown())[0] == ("", "openrouter", "")
    rig.settings.set("web_search_service", "auto")
    rig.hub._openrouter_ready = lambda: True
    assert (await shown())[0] == ("", "openrouter", "")
    rig.settings.set("agent_model", "@chatgpt:answer")
    assert (await shown())[0] == ("", "exa-free", "")


async def test_the_test_button_runs_the_members_own_search_and_says_what_answered_when_it_cannot(web, tmp_path):
    rig, team = web
    teacher = member(team, model="cli:claude")
    fake_brain(rig, tmp_path, SEARCHER)
    rpc = Router()
    SearchRoutes(rig.service, team.members).register(rpc)
    assert await rpc.call("services.test_search", {"member_id": teacher.id}) == {"ok": True, "own": "claude", "service": "", "tried": {}}
    (tmp_path / "fake.py").write_text('import json, sys\njson.loads(sys.stdin.readline())\nprint(json.dumps({"type": "result", "subtype": "success", "result": "done"}), flush=True)\n', encoding="utf-8")
    rig.service_keys.set("brave", "k")
    assert await rpc.call("services.test_search", {"member_id": teacher.id}) == {
        "ok": True, "own": "", "service": "brave", "tried": {"claude": "unavailable"}}
    rig.service_keys.clear("brave")
    failed = await rpc.call("services.test_search", {"member_id": teacher.id})
    assert "ok" not in failed and set(failed["tried"]) == {"claude", "exa-free", "parallel-free"}
    rig.settings.set("web_search_enabled", False)
    assert await rpc.call("services.test_search", {"member_id": teacher.id}) == {"error": "off"}
    for bad in ({}, {"member_id": "1"}, {"member_id": 999}, {"member_id": True}):
        with pytest.raises(RpcError):
            await rpc.call("services.test_search", bad)
