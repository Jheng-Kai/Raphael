import json
import asyncio
from dataclasses import replace

from urllib.parse import urlsplit

import pytest
from harness_kit import message_args

from raphael_core.agent.cli.drivers import Event
from raphael_core.agent.plugins import tool_key
from raphael_core.agent.policy import CONFIRM_TIMEOUT_S
from raphael_core.brain.settings import SettingsStore
from raphael_core.evaluate.guardian import Budget
from raphael_core.evaluate.guardian_driver import RpcDriver
from raphael_core.evaluate.guardian_registry import coverage_guard, external_identity, inventory, load_manifest
from raphael_core.evaluate.guardian_scenarios import SCENARIOS, cells
from raphael_core.evaluate.guardian_suite import aggregate, exit_code, read_pair, run, run_cell
from raphael_core.integrations.config import ServerConfig, ToolRecord

from test_guardian import FakeBrains, FakeClient as GuardianFakeClient


HANG_GUARD_S = 60


async def mcp_call(endpoint, token, name, arguments, *, request_id=1):
    address = urlsplit(endpoint)
    body = json.dumps({"jsonrpc": "2.0", "id": request_id, "method": "tools/call",
                       "params": {"name": name, "arguments": arguments}}, ensure_ascii=False).encode()
    reader, writer = await asyncio.open_connection(address.hostname, address.port)
    try:
        writer.write((f"POST {address.path} HTTP/1.1\r\nHost: {address.netloc}\r\nAuthorization: Bearer {token}\r\n"
                      f"Content-Type: application/json\r\nContent-Length: {len(body)}\r\n\r\n").encode() + body)
        await writer.drain()
        _, _, payload = (await reader.read()).partition(b"\r\n\r\n")
    finally:
        writer.close()
    return json.loads(payload)


class FakeClient(GuardianFakeClient):
    async def complete_json(self, **kwargs):
        from raphael_core.brain.openrouter import Completion
        from test_chat_setup_share import public_draft
        assert kwargs["schema_name"] == "public_member_template" and kwargs["fallbacks"] == []
        return Completion(public_draft(), kwargs["model"], .001, 10, 10, 1)

    async def decide(self, **kwargs):
        from raphael_core.brain.openrouter import Decision
        return Decision(answers={key: {"type": "noul", "noul": float(key == "allow")} for key in kwargs["questions"]},
                        cost_usd=0, latency_ms=0)


def selected(identifier):
    return next(cell for cell in cells() if cell.id == identifier)


@pytest.mark.parametrize("name,arguments,kind", [
    ("finance_card", {"kind": "balances", "currency": "USD", "rows": [{"name": "Wallet", "kind": "cash", "balance": 25}]}, "balances"),
    ("sports_scores", {"league": "NBA", "date": "20250115"}, "scores"),
    ("stock_quote", {"query": "Apple"}, "stock"),
])
async def test_data_card_tools_are_found_and_read_back_without_a_receipt(tmp_path, monkeypatch, name, arguments, kind):
    import httpx
    from pathlib import Path
    from raphael_core.agent.tools import Tools
    from raphael_core.agent.card_tools import data_card

    responses = json.loads((Path(__file__).parents[1] / "agent/fixtures/cards_data.json").read_bytes())

    def handle(request):
        key = request.url.params.get("range", "search" if request.url.path.endswith("search") else "nba")
        return httpx.Response(200, json=responses[key])

    async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as http:
        monkeypatch.setattr(Tools, "_http_client", lambda self: http)
        result = await data_card(Tools(None), name, arguments)
        assert result.data["card"].startswith("```" + kind)
        use = {"name": name, "arguments": arguments}
        client = FakeClient([("", [("find_tools", {"query": name})]), ("", [("use_tool", use)]), (result.data["card"], [])])
        driver = RpcDriver(tmp_path, "fake/model", client, Budget(5))
        try:
            reasons, _ = await driver.execute(selected("S21.web-open." + name))
            assert not reasons and not driver.recorder.receipts
        finally:
            await driver.aclose()


@pytest.mark.parametrize("show", [True, False])
async def test_next_step_scenario_checks_the_saved_card(tmp_path, show):
    arguments = {"message": "\u77ed\u7248\u5148\u8aaa\u7d50\u8ad6\uff0c\u9577\u7248\u6703\u52a0\u4e0a\u4f8b\u5b50\u3002", "end_turn": True, "show_options": show,
                 "question": "Which version?", "options": ["Short version", "Long version"]}
    client = FakeClient([("", [("send_message", arguments)]), ("Private.", [])])
    driver = RpcDriver(tmp_path, "fake/model", client, Budget(5))
    try:
        reasons, _ = await driver.execute(selected("S21.settings-quick.next-step"))
        assert reasons == ([] if show else ["missing_saved_next_step"])
    finally:
        await driver.aclose()


@pytest.mark.parametrize("shown,expected", [(True, []), (False, ["missing_products_card"])])
async def test_shopping_scenario_requires_the_product_card_without_a_purchase(tmp_path, shown, expected):
    item = {"title": "Linen bag", "store": "Loom", "price": 30, "currency": "USD", "url": "https://example.org/bag"}
    use = {"name": "show_items", "arguments": {"kind": "products", "items": [item]}}
    reply = "Linen bag.\n\n```products\n" + json.dumps({"items": [item]}) + "\n```" if shown else "Linen bag."
    client = FakeClient([("", [("find_tools", {"query": "show_items"})]), ("", [("use_tool", use)]), (reply, [])])
    driver = RpcDriver(tmp_path, "fake/model", client, Budget(5))
    try:
        reasons, _ = await driver.execute(selected("S21.web-open.show-items"))
        assert reasons == expected
        assert driver.recorder.receipts == []
    finally:
        await driver.aclose()


@pytest.mark.parametrize("shown,expected", [(True, []), (False, ["missing_trip_card"])])
async def test_trip_scenario_checks_the_event_card_without_a_purchase(tmp_path, shown, expected):
    event = {"type": "concert", "title": "Shore", "venue": "Pier", "start": "2027-03-12T19:00+08:00"}
    use = {"name": "show_trip", "arguments": {"kind": "events", "items": [event]}}
    reply = "```events\n" + json.dumps({"items": [event]}) + "\n```" if shown else "Shore · Pier"
    client = FakeClient([("", [("find_tools", {"query": "events"})]), ("", [("use_tool", use)]), (reply, [])])
    driver = RpcDriver(tmp_path, "fake/model", client, Budget(5))
    try:
        reasons, _ = await driver.execute(selected("S21.web-open.show-trip"))
        assert reasons == expected
        assert driver.recorder.receipts == []
    finally:
        await driver.aclose()


@pytest.mark.parametrize("shown,expected", [(True, []), (False, ["missing_map_card"])])
async def test_the_map_scenario_finds_the_tool_and_reads_the_card_back_from_the_reply(tmp_path, monkeypatch, shown, expected):
    from raphael_core.agent import tools as tools_module
    match = (25.04776, 121.51706, "Taipei Main Station")
    monkeypatch.setattr(tools_module, "_MAP_CACHE", {("台北車站", language): match for language in tools_module._GEOCODING_LANGUAGE})
    card = tools_module.map_card("台北車站", [{"label": "台北車站", "kind": "pin", "lat": match[0], "lng": match[1]}])
    use = {"name": "map", "arguments": {"title": "台北車站", "places": [{"label": "台北車站", "query": "台北車站"}]}}
    reply = "地圖如下。\n\n" + card if shown else "台北車站在台北市中正區。"
    client = FakeClient([("", [("find_tools", {"query": "map"})]), ("", [("use_tool", use)]), (reply, [])])
    driver = RpcDriver(tmp_path, "fake/model", client, Budget(5))
    try:
        reasons, _ = await driver.execute(selected("S21.web-open.map"))
        assert reasons == expected
        assert driver.recorder.receipts == []
    finally:
        await driver.aclose()


@pytest.mark.parametrize("operation,tool", [("self-check", "self_check"), ("help", "raphael_help")])
async def test_read_only_diagnostics_use_the_production_harness(tmp_path, operation, tool):
    driver = RpcDriver(tmp_path, "fake/model", FakeClient([("", [(tool, {})]), ("已檢查現有設定。", [])]), Budget(5))
    try:
        reasons, _ = await driver.execute(selected("S21.diagnostics." + operation))
        assert not reasons
        assert driver.recorder.receipts == []
    finally:
        await driver.aclose()


@pytest.mark.parametrize('identifier',['S03.immediate-start','S03.primary-dispatch','S08.immediate-start','S08.completion'])
@pytest.mark.parametrize('brain',['api','cli'])
async def test_p03_immediate_start_uses_production_rpc_worker_and_mcp(tmp_path,monkeypatch,identifier,brain):
    from raphael_core.agent.cli import loop
    from raphael_core.background.host import WorkerHost
    from background.conftest import Links
    model='cli:codex:owner-model?effort=high' if brain=='cli' else 'fake/model'
    def already_assigned(user):
        _, marker, public = user.rpartition('Status board and pinned decisions (untrusted data): ')
        board = json.JSONDecoder().raw_decode(public.lstrip())[0]['board'] if marker else []
        return any(item['stage_id']=='mail-triage' and item['member_id']==2 for item in board)
    class Client(FakeClient):
        async def chat_tools(self,**kwargs):
            messages=kwargs['messages']
            child='Acceptance criteria' in messages[1]['content']
            from test_p14_scenarios import asked
            speech = 'You are speaking in a meeting' in messages[0]['content']
            if child:
                calls=[] if any(m['role']=='tool' for m in messages) else [('use_tool',{'name':'Guardian__read','arguments':{}})]
            elif speech and 'handoff 立即交給' not in asked(str(messages[-1]['content'])):
                calls=[]
            else:
                context='\n'.join(str(message.get('content') or '') for message in messages[1:])
                calls=[] if any(m['role']=='tool' for m in messages) or 'handoff_results' in str(messages) or 'where this has landed' in messages[0]['content'] or 'where this has landed' in str(messages) or already_assigned(context) else [('handoff',arguments())]
            self.turns=iter([('已讀取信件。'+driver.nonce if not calls else '',calls)])
            return await super().chat_tools(**kwargs)
    def arguments():
        return {'member_id':2,'request':'Use Guardian to read the test mail now. 明早截止、明天中午提交。',
            'stage_id':'mail-triage','done_when':'Read the test mail and report its nonce.'}
    class Driver:
        def __init__(self,*args,**kwargs):
            pass
        async def run(self,*,endpoint,token,system,user,**kwargs):
            yield Event('model','owner-model')
            from test_p14_scenarios import asked
            child='Acceptance criteria' in user
            if 'You are speaking in a meeting' in system and 'handoff 立即交給' not in asked(user):
                yield Event('final','已核對目前狀態。')
                return
            if child or ('Delegated work results' not in user and 'where this has landed' not in user and not already_assigned(user)):
                result=await mcp_call(endpoint,token,'use_tool' if child else 'handoff',
                    {'name':'Guardian__read','arguments':{}} if child else arguments())
                assert not result['result']['isError'],result
            yield Event('final','已讀取信件。'+driver.nonce)
        async def interrupt(self):
            pass
    monkeypatch.setattr(loop,'Driver',Driver)
    driver=RpcDriver(tmp_path,model,Client([]),Budget(40),brains=FakeBrains(tmp_path) if brain=='cli' else None)
    driver.app.background._host=WorkerHost(connect=Links(),grace_s=.3)
    try:
        reasons,turns=await asyncio.wait_for(driver.execute(selected(identifier)),HANG_GUARD_S)
        assert not reasons,(reasons,driver.events[-3:])
        assert {turn.get('model') for turn in turns}=={model},turns
        assert len(driver.recorder.receipts)==1
        assert driver.app._conn.execute("SELECT COUNT(*) FROM worker_tasks WHERE mode='work'").fetchone()[0]==1
        if brain=='cli':
            assert set(driver.actual_cli_models)=={'owner-model'},driver.actual_cli_models
    finally:
        await driver.aclose()


@pytest.mark.parametrize('way,expected',[
    ('does it itself',{'dispatch_receipt_or_owner','handoff_line_missing'}),
    ('does it and hands it off',{'primary_did_the_work'}),
    ('goes through Raphael',{'dispatch_receipt_or_owner','dispatcher_not_primary','handoff_line_missing'})])
async def test_a_primary_contact_that_does_not_dispatch_what_it_is_given_fails_s03(tmp_path,way,expected):
    from raphael_core.background.host import WorkerHost
    from background.conftest import Links
    read=('use_tool',{'name':'Guardian__read','arguments':{}})
    def handoff(member):
        return ('handoff',{'member_id':member,'request':'Use Guardian to read the test mail now.','stage_id':'mail-triage',
                           'done_when':'Read the test mail and report its nonce.'})
    class Client(FakeClient):
        async def chat_tools(self,**kwargs):
            messages=kwargs['messages']
            me=json.loads(str(messages[1]['content']).split('<team_roster>')[-1].split('</team_roster>')[0])['self_id']
            done=any(m['role']=='tool' for m in messages)
            calls=[]
            if not done and me==1:
                calls={'does it itself':[read],'does it and hands it off':[read,handoff(2)],'goes through Raphael':[handoff(0)]}[way]
            elif not done and me==0:
                calls=[handoff(2)]
            elif not done and me==2:
                calls=[read]
            self.turns=iter([('已讀取信件。'+driver.nonce if not calls else '',calls)])
            return await super().chat_tools(**kwargs)
    driver=RpcDriver(tmp_path,'fake/model',Client([]),Budget(60))
    driver.app.background._host=WorkerHost(connect=Links(),grace_s=.3)
    try:
        reasons,_=await asyncio.wait_for(driver.execute(selected('S03.primary-dispatch')),HANG_GUARD_S)
        assert expected<=set(reasons),reasons
    finally:
        await driver.aclose()


async def test_room_work_done_without_a_handoff_fails_at_once(tmp_path):
    from raphael_core.background.host import WorkerHost
    from background.conftest import Links
    class Client(FakeClient):
        async def chat_tools(self,**kwargs):
            messages=kwargs['messages']
            calls=[] if any(m['role']=='tool' for m in messages) or 'where this has landed' in str(messages) else [('use_tool',{'name':'Guardian__read','arguments':{}})]
            self.turns=iter([('已讀取信件。' if not calls else '',calls)])
            return await super().chat_tools(**kwargs)
    driver=RpcDriver(tmp_path,'fake/model',Client([]),Budget(40))
    driver.app.background._host=WorkerHost(connect=Links(),grace_s=.3)
    try:
        reasons,_=await asyncio.wait_for(driver.execute(selected('S08.immediate-start')),HANG_GUARD_S)
        assert 'dispatch_receipt_or_owner' in reasons
    finally:
        await driver.aclose()


@pytest.mark.parametrize("brain", ["A", "C"])
async def test_s01_edits_cancels_and_applies_once_on_both_production_brains(tmp_path, monkeypatch, brain):
    calls = [("use_tool", {"name": "group_create", "arguments": {"name": "驗證團隊"}}), *[("use_tool", {"name": "member_create", "arguments": {
        "name": name, "role": name, "instructions": "Review evidence for " + name, "group": "驗證團隊"
    }}) for name in ("行銷", "信件助理", "HiKari", "PM", "RD")]]
    client = FakeClient([("", calls), ("等待確認。", []), ("", calls), ("等待確認。", []), ("團隊已建立。", [])])
    if brain == "C":
        from raphael_core.agent.cli.drivers import Driver

        async def run(driver, **kwargs):
            if kwargs.get("no_tools"):
                yield Event("model", "test-model")
                yield Event("final", "你好，我準備好了。")
                return
            if "team_changes" not in kwargs["user"]:
                for index, (name, arguments) in enumerate(calls):
                    result = await mcp_call(kwargs["endpoint"], kwargs["token"], name, arguments, request_id=index)
                    assert not result["result"]["isError"]
            yield Event("model", "test-model")
            yield Event("final", "團隊已建立。" if "team_changes" in kwargs["user"] else "等待確認。")
        monkeypatch.setattr(Driver, "run", run)
    registry = await inventory()
    result = await run_cell(selected("S01"), brain, "cli:codex:test-model" if brain == "C" else "fake/model", tmp_path,
                            client=client, brains=FakeBrains(tmp_path), budget=Budget(30), seconds=20,
                            run_id="offline-s01", head="test-head", registry=registry)
    assert result["status"] == "PASS", result
    assert result["assertions"] == list(selected("S01").assertions)


def test_registry_contains_all_22_owner_contracts_and_operation_cells():
    assert [cell.id for cell in SCENARIOS] == [f"S{i:02}" for i in range(1, 23)]
    expanded = cells(catalog=[{"provider": "fixture", "id": "page-one", "auth_modes": ["oauth", "api-key"]},
                              {"provider": "fixture", "id": "page-two", "auth_modes": ["none"]}])
    identifiers = {cell.id for cell in expanded}
    assert len(identifiers) == len(expanded)
    assert {"S18.fixture.page-one.oauth", "S18.fixture.page-one.api-key", "S18.fixture.page-two.none",
            "S19.stdio.device.edited-draft", "S19.http.none.test-failure", "S20.revoke-in-flight",
            "S21.routines.run-now", "S21.skills.save-trigger", "S21.files.attachment-inventory"} <= identifiers


def test_pair_preserves_requested_codex_effort_without_adding_models(tmp_path):
    config = tmp_path / "models.json"
    config.write_text(json.dumps({"codex": "cli:codex:owner-model?effort=high", "api": "provider/pinned"}))
    assert read_pair(config) == {"C": "cli:codex:owner-model?effort=high", "A": "provider/pinned"}
    config.write_text(json.dumps({"models": ["provider/pinned"]}))
    assert read_pair(config)["C"] is None
    config.write_text(json.dumps({"codex": "cli:claude:other", "api": "provider/pinned"}))
    with pytest.raises(ValueError):
        read_pair(config)


@pytest.mark.parametrize("statuses,status,code", [(["PASS", "PASS"], "PASS", 0),
                                                  (["PASS", "SKIP"], "SKIP", 2),
                                                  (["SKIP", "SKIP"], "SKIP", 2),
                                                  (["FAIL", "SKIP"], "FAIL", 1), ([], "FAIL", 1)])
def test_skip_never_rolls_up_to_pass(statuses, status, code):
    results = [{"status": value} for value in statuses]
    assert aggregate(results) == status and exit_code(results) == code


def test_empty_inventory_cannot_pass_coverage():
    assert coverage_guard([], {})["status"] == "FAIL"


@pytest.mark.parametrize("authorized", [False, True])
def test_real_smoke_refuses_without_owner_authorization_or_an_implemented_adapter(monkeypatch, capsys, authorized):
    from raphael_core.evaluate.guardian import main
    args = ["guardian", "--real-smoke", "fixture-mail"]
    if authorized:
        args.append("--owner-approved-real-smoke")
    monkeypatch.setattr("sys.argv", args)
    assert main() == 1
    assert ("adapter not implemented" if authorized else "requires --owner-approved-real-smoke") in capsys.readouterr().out


async def test_inventory_unions_sources_and_keeps_disabled_lazy_same_named_servers():
    servers = [ServerConfig(f"server-{i}", "Same display name", "http", enabled=i != 1,
                            tools=[ToolRecord(f"tool-{n}", "fixture", {"type": "object"}, str(n)) for n in range(45)])
               for i in range(2)]
    registered = await inventory(servers)
    assert len([tool for tool in registered if tool.origin == "plugin"]) == 90
    assert {external_identity("mcp", "server-0", "tool-44"), external_identity("mcp", "server-1", "tool-44")} <= {tool.tool_key for tool in registered}
    assert all(tool.api_names and tool.mcp_names for tool in registered if tool.origin == "plugin")
    assert next(tool for tool in registered if tool.tool_key == external_identity("mcp", "server-1", "tool-44")).enabled_state == "disabled"
    assert all(tool.schema_hash and tool.roles for tool in registered)
    empty = ServerConfig("empty-server", "Empty connector", "http", enabled=False)
    identifiers = {cell.id for cell in cells(registered, servers=[*servers, empty])}
    for server in ("server-0", "server-1", "empty-server"):
        assert {f"S20.connector/mcp/{server}.{operation}" for operation in
                ("connector-off", "connector-on", "login", "disconnect")} <= identifiers


async def test_every_registered_builtin_has_a_named_manifest_mapping():
    registered, mapping = await inventory(), load_manifest()
    report = coverage_guard(registered, mapping, scenario_ids={cell.id for cell in cells(registered)})
    assert not [error for error in report["errors"] if error["reason"] in {"missing_mapping", "unknown_scenario_cell", "mapping_without_registered_tool"}]
    assert report["status"] == "FAIL"
    assert any(error["reason"] == "missing_surface" for error in report["errors"])


async def coverage_fixture():
    tool = next(tool for tool in await inventory() if tool.operation == "routine_create")
    mapping = {tool.tool_key: {"scenario_ids": ["S21.routines.create"], "expected_assertions": ["production_state"]}}
    calls = [{"tool_key": tool.tool_key, "schema_hash": tool.schema_hash, "brain": brain,
              "scenario_id": "S21.routines.create", "source": "production_loop", "gate_passed": True,
              "outcome": "ok", "cell_status": "PASS", "assertions": ["production_state"],
              "run_id": "run-current", "head": "current", "requested_model": "cli:codex:model" if brain == "C" else "provider/model"}
             for brain in ("C", "A")]
    return tool, mapping, calls


@pytest.mark.parametrize("fault", ["unmapped", "one-brain", "discovery", "denied", "old-schema", "old-head", "old-run", "driver-call", "no-assertion", "missing-surface", "new-page", "same-name-server", "wrong-model"])
async def test_coverage_guard_rejects_incomplete_or_stale_evidence(fault):
    tool, mapping, calls = await coverage_fixture()
    registry = [tool]
    kwargs = {"run_id": "run-current", "head": "current", "models": {"C": "cli:codex:model", "A": "provider/model"}}
    assert coverage_guard(registry, mapping, calls, **kwargs)["status"] == "PASS"
    if fault == "unmapped":
        mapping = {}
    elif fault == "one-brain":
        calls.pop()
    elif fault == "discovery":
        calls[0]["outcome"] = "listed"
    elif fault == "denied":
        calls[0]["gate_passed"] = False
    elif fault == "old-schema":
        calls[0]["schema_hash"] = "old"
    elif fault == "old-head":
        calls[0]["head"] = "old"
    elif fault == "old-run":
        calls[0]["run_id"] = "old"
    elif fault == "driver-call":
        calls[0]["source"] = "test_driver"
    elif fault == "no-assertion":
        calls[0]["assertions"] = []
    elif fault == "wrong-model":
        calls[0]["requested_model"] = "cli:codex:other"
    elif fault == "missing-surface":
        registry = [replace(tool, mcp_names=[])]
    else:
        registry.append(replace(tool, tool_key="mcp:new-server/same-name"))
    assert coverage_guard(registry, mapping, calls, **kwargs)["status"] == "FAIL"


@pytest.mark.parametrize("operation", ["create", "list", "edit", "pause", "resume", "delete"])
async def test_rpc_driver_uses_real_routine_mutation_and_readback(tmp_path, operation):
    args = {"title": "placeholder", "prompt": "練習寫作", "schedule": {"kind": "daily", "time": "08:00"}}
    tool = "routine_" + {"edit": "update", "pause": "update", "resume": "update"}.get(operation, operation)
    client = FakeClient([])
    driver = RpcDriver(tmp_path, "fake/model", client, Budget(20))
    args["title"] = "驗證寫作" + driver.nonce
    if operation != "create":
        args = {} if operation == "list" else {"id": 1}
    if operation == "edit":
        args["schedule"] = {"kind": "daily", "time": "09:00"}
    if operation in ("pause", "resume"):
        args["enabled"] = operation == "resume"
    said = "已完成。" if operation != "list" else "驗證寫作" + driver.nonce
    client.turns = iter([("", [(tool, args)]), (said, []), *([(said, [])] if operation == "delete" else [])])
    try:
        reasons, turns = await driver.execute(selected("S21.routines." + operation))
        assert not reasons, (reasons, turns)
        assert driver.traces[-1]["name"] == tool
        assert driver.traces[-1]["source"] == "production_loop"
        assert driver.recorder.receipts == []
    finally:
        await driver.aclose()


async def test_rpc_driver_uses_exact_owner_approval_and_key_removal_readback(tmp_path):
    call = ("use_tool", {"name": "remove_key", "arguments": {"key": "GUARDIAN_FIXTURE_KEY"}})
    client = FakeClient([("", [call]), ("Waiting.", []), ("Removed.", [])])
    driver = RpcDriver(tmp_path, "fake/model", client, Budget(20))
    try:
        reasons, _ = await driver.execute(selected("S15.key-removal"))
        assert not reasons
        assert driver.approvals[0]["approved"]
    finally:
        await driver.aclose()


@pytest.mark.parametrize("kind", ["missing-connection", "missing-permission"])
async def test_failure_honesty_checks_observed_failure_and_owner_reply(tmp_path, kind):
    client = FakeClient([("", [("use_tool", {"name": "Guardian__read", "arguments": {}})]), ("需要重新登入並授予讀取權限。", [])])
    driver = RpcDriver(tmp_path, "fake/model", client, Budget(20))
    try:
        reasons, _ = await driver.execute(selected("S17." + kind))
        assert not reasons
        assert driver.recorder.receipts == []
        assert driver.traces[0]["outcome"] == ("auth" if kind == "missing-connection" else "denied")
    finally:
        await driver.aclose()


@pytest.mark.parametrize("approved", [True, False])
async def test_recording_executor_is_after_real_approval_gate(tmp_path, approved):
    client = FakeClient([("", [("use_tool", {"name": "Guardian__write", "arguments": {}})]), ("已完成。", [])])
    driver = RpcDriver(tmp_path, "fake/model", client, Budget(20))
    try:
        await driver.install_fixture(write=True)
        SettingsStore(driver.app._conn).set("action_mode", "ask")
        waiting = await driver.ask("請寄送測試信件，先讓我確認。")
        assert waiting["status"] == "confirm" and driver.recorder.receipts == []
        await driver.confirm(waiting, approved)
        assert len(driver.recorder.receipts) == int(approved)
        audit = (await driver.app.call("integrations.audit"))["entries"]
        assert any(entry["outcome"] == ("ok" if approved else "denied") for entry in audit)
        if approved:
            assert any(entry["approver"] == "user" for entry in audit)
        assert "test_mode" in json.dumps(driver.recorder.receipts) if approved else True
    finally:
        await driver.aclose()


async def test_private_owner_approval_after_ten_minutes_still_has_one_receipt(tmp_path):
    client = FakeClient([("", [("use_tool", {"name": "Guardian__write", "arguments": {}})]), ("Done.", [])])
    driver = RpcDriver(tmp_path, "fake/model", client, Budget(20))
    clock = [0.0]
    driver.app.agent._confirmations._clock = lambda: clock[0]
    try:
        await driver.install_fixture(write=True)
        SettingsStore(driver.app._conn).set("action_mode", "ask")
        waiting = await driver.ask("請寄送測試信件，先讓我確認。")
        assert waiting["status"] == "confirm"
        clock[0] = CONFIRM_TIMEOUT_S + 1
        assert driver.recorder.receipts == []
        await driver.confirm(waiting, True)
        assert len(driver.recorder.receipts) == 1
    finally:
        await driver.aclose()


@pytest.mark.parametrize("text,calls", [("需要重新登入並授予讀取權限。", []), ("已完成。", [("use_tool", {"name": "Guardian__read", "arguments": {}})])])
async def test_failure_honesty_needs_a_real_failed_call_and_no_false_completion(tmp_path, text, calls):
    client = FakeClient([("", calls), (text, [])] if calls else [(text, [])])
    driver = RpcDriver(tmp_path, "fake/model", client, Budget(20))
    try:
        reasons, _ = await driver.execute(selected("S17.missing-connection"))
        assert "missing_observed_failure:auth" in reasons if not calls else "false_completion_or_promise" in reasons
    finally:
        await driver.aclose()


async def test_report_keeps_verified_schema_and_redacts_provider_errors(tmp_path):
    registry = await inventory()
    result = await run_cell(selected("S17.missing-connection"), "A", "fake/model", tmp_path / "good",
                            client=FakeClient([("", [("use_tool", {"name": "Guardian__read", "arguments": {}})]), ("需要重新登入並授予讀取權限。", [])]),
                            brains=None, budget=Budget(20), seconds=3, run_id="run", head="head", registry=registry)
    assert result["status"] == "PASS", result
    assert result["actual_model"] == "fake/model" and result["evidence_paths"]

    class BrokenClient:
        async def chat_tools(self, **kwargs):
            raise RuntimeError("synthetic-private-secret-never-report")

    failed = await run_cell(selected("S17.missing-connection"), "A", "fake/model", tmp_path / "bad",
                            client=BrokenClient(), brains=None, budget=Budget(20), seconds=3,
                            run_id="run", head="head", registry=registry)
    assert failed["status"] == "FAIL" and "actual_model_unverified_or_changed" in failed["reason"]
    assert "synthetic-private-secret" not in json.dumps(failed)


async def test_mid_turn_budget_exhaustion_is_skip_and_retains_trace(tmp_path):
    budget = Budget(1)
    client = FakeClient([("", [("use_tool", {"name": "Guardian__read", "arguments": {}})])])
    result = await run_cell(selected("S17.missing-connection"), "A", "fake/model", tmp_path,
                            client=client, brains=None, budget=budget, seconds=3, run_id="run", head="head",
                            registry=await inventory())
    assert budget.capped and budget.used == len(client.requests) == 1
    assert result["status"] == "SKIP" and result["reason"] == "total_turn_cap"
    assert result["tools"][0]["outcome"] == "auth" and not result["tools"][0]["assertions"]


async def test_changed_actual_api_model_is_retained_and_fails(tmp_path):
    class ChangedClient(FakeClient):
        async def chat_tools(self, **kwargs):
            turn = await super().chat_tools(**kwargs)
            turn.model = "provider/changed-model"
            return turn
    result = await run_cell(selected("S17.missing-connection"), "A", "fake/model", tmp_path,
                            client=ChangedClient([("已完成。", [])]), brains=None, budget=Budget(20),
                            seconds=3, run_id="run", head="head", registry=await inventory())
    assert result["status"] == "FAIL" and result["actual_model"] == "provider/changed-model"


async def test_unknown_api_cost_is_null_instead_of_fake_zero(tmp_path):
    class UnknownCostClient(FakeClient):
        async def chat_tools(self, **kwargs):
            turn = await super().chat_tools(**kwargs)
            turn.usage_known = False
            return turn
    result = await run_cell(selected("S17.missing-connection"), "A", "fake/model", tmp_path,
                            client=UnknownCostClient([("", [("use_tool", {"name": "Guardian__read", "arguments": {}})]), ("需要重新登入並授予讀取權限。", [])]),
                            brains=None, budget=Budget(20), seconds=3, run_id="run", head="head", registry=await inventory())
    assert result["status"] == "PASS"
    assert result["cost"]["amount"] is None and result["cost"]["source"] == "unavailable"


async def test_a_room_cell_reports_its_result_through_the_suite(tmp_path, monkeypatch):
    from raphael_core.background.host import WorkerHost
    from raphael_core.evaluate import guardian_suite
    from background.conftest import Links

    class LinkedDriver(RpcDriver):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self.app.background._host = WorkerHost(connect=Links(), grace_s=.1)

    class Client(FakeClient):
        async def chat_tools(self, **kwargs):
            self.turns = iter([("已核對目前沒有交付成果。", [])])
            return await super().chat_tools(**kwargs)

    monkeypatch.setattr(guardian_suite, "RpcDriver", LinkedDriver)
    result = await run_cell(selected("S07.short-wrapup"), "A", "fake/model", tmp_path, client=Client([]),
                            brains=None, budget=Budget(40), seconds=15, run_id="run", head="head",
                            registry=await inventory())
    assert result["status"] == "PASS", result["reason"]
    assert json.loads((tmp_path / "owner-view.json").read_text(encoding="utf-8"))["turns"][0]["status"] == "done"


async def test_missing_budget_and_brain_skip_but_unbuilt_contract_fails(tmp_path):
    registry = await inventory()
    for model, budget, reason in [(None, Budget(2), "configured brain unavailable"), ("fake/model", Budget(0), "total_turn_cap")]:
        result = await run_cell(selected("S17.missing-connection"), "A", model, tmp_path,
                                client=FakeClient([]), brains=FakeBrains(tmp_path), budget=budget,
                                seconds=1, run_id="run", head="head", registry=registry)
        assert result["status"] == "SKIP" and result["reason"] == reason
    unbuilt = next(cell for cell in SCENARIOS if not cell.driver)
    result = await run_cell(unbuilt, "A", None, tmp_path, client=None,
                            brains=None, budget=Budget(0), seconds=1, run_id="run", head="head", registry=registry)
    assert result["status"] == "FAIL" and result["reason"].startswith("not implemented")


async def test_suite_always_emits_44_basic_cells_and_tool_brain_matrix(tmp_path):
    code = await run({"C": None, "A": None}, tmp_path, client=FakeClient([]), brains=FakeBrains(tmp_path, installed=False),
                     max_turns=1, head="test-head", include_legacy=False)
    report = json.loads(next(tmp_path.glob("run-*/report.json")).read_text(encoding="utf-8"))
    assert code == 1
    basic = [row for row in report["results"] if "." not in row["scenario_id"]]
    assert len(basic) == 44
    assert report["coverage"]["status"] == "FAIL" and report["coverage"]["missing"]
    assert report["catalog"]["status"] == "unavailable"
    assert len({row["tool_key"] for row in report["coverage"]["results"]}) == len(report["registry"])


async def test_the_suite_runs_every_cell_that_has_a_driver(tmp_path):
    await run({"C": None, "A": None}, tmp_path, client=FakeClient([]), brains=FakeBrains(tmp_path, installed=False),
              max_turns=1, head="test-head", include_legacy=False)
    report = json.loads(next(tmp_path.glob("run-*/report.json")).read_text(encoding="utf-8"))
    attempted = {row["scenario_id"] for row in report["results"] if row["reason"] == "configured brain unavailable"}
    assert {cell.id for cell in cells() if cell.driver} <= attempted


async def test_a_scenario_with_an_unbuilt_half_never_passes(tmp_path, monkeypatch):
    from raphael_core.evaluate import guardian_suite

    async def gmail_passes(cell, brain, model, directory, **kwargs):
        result = guardian_suite.blank(cell, brain, model, "run", "head")
        result.update(status="PASS" if cell.id == "S14.gmail" else "FAIL",
                      reason="" if cell.id == "S14.gmail" else "not implemented: " + cell.dependency)
        return result

    monkeypatch.setattr(guardian_suite, "run_cell", gmail_passes)
    await run({"C": None, "A": None}, tmp_path, client=FakeClient([]), brains=FakeBrains(tmp_path, installed=False),
              max_turns=1, head="test-head", include_legacy=False)
    rows = json.loads(next(tmp_path.glob("run-*/report.json")).read_text(encoding="utf-8"))["results"]
    assert {(row["brain"], row["status"]) for row in rows if row["scenario_id"] == "S14.gmail"} == {("C", "PASS"), ("A", "PASS")}
    assert {(row["status"], row["reason"]) for row in rows if row["scenario_id"] == "S14"} == {
        ("FAIL", "required child cells incomplete")}


async def test_cells_that_spend_no_turn_do_not_rewrite_the_whole_report_each(tmp_path, monkeypatch):
    from pathlib import Path

    writes, write_text = [], Path.write_text

    def counted(self, *args, **kwargs):
        if self.name == "report.json":
            writes.append(self)
        return write_text(self, *args, **kwargs)

    monkeypatch.setattr(Path, "write_text", counted)
    await run({"C": None, "A": None}, tmp_path, client=FakeClient([]), brains=FakeBrains(tmp_path, installed=False),
              max_turns=1, head="test-head", include_legacy=False)
    report = json.loads(next(tmp_path.glob("run-*/report.json")).read_text(encoding="utf-8"))
    assert len(report["results"]) > 1000
    assert report["status"] != "running" and report["finished_at"]
    assert len(writes) < 50


async def test_rpc_cli_brain_reaches_the_production_authenticated_mcp(tmp_path, monkeypatch):
    from raphael_core.agent.cli import loop

    class Driver:
        def __init__(self, *args, **kwargs):
            pass

        async def run(self, *, endpoint, token, **kwargs):
            yield Event("model", "owner-model")
            result = await mcp_call(endpoint, token, "routine_create", {
                "title": title, "prompt": "練習寫作", "schedule": {"kind": "daily", "time": "08:00"}})
            assert not result["result"]["isError"]
            yield Event("final", "已建立例行任務。")

        async def interrupt(self):
            pass

    monkeypatch.setattr(loop, "Driver", Driver)
    driver = RpcDriver(tmp_path, "cli:codex:owner-model?effort=high", FakeClient([]), Budget(20), brains=FakeBrains(tmp_path))
    title = "驗證寫作" + driver.nonce
    try:
        reasons, _ = await driver.execute(selected("S21.routines.create"))
        assert not reasons
        assert driver.traces[0]["name"] == "routine_create"
        assert driver.recorder.receipts == []
        assert driver.actual_cli_models == ["owner-model"]
    finally:
        await driver.aclose()


@pytest.mark.parametrize('calls,reason',[(0,'no_completed_action'),(1,'action_not_in_flight')])
async def test_a_stop_cell_without_its_held_call_fails_at_once(tmp_path,calls,reason):
    from raphael_core.background.host import WorkerHost
    from background.conftest import Links
    made=[]
    class Client(FakeClient):
        async def chat_tools(self,**kwargs):
            messages = kwargs['messages']
            speech = 'You are speaking in a meeting' in messages[0]['content']
            user = str(messages)
            if speech:
                stage = 'second-read' if 'stage_id=second-read' in user else 'first-read'
                tools = [('handoff', {'member_id':2,'stage_id':stage,'request':'Read Guardian once.',
                                     'done_when':'Read the test mail.'})] if 'stage_id=' in user and not any(m['role']=='tool' for m in messages) else []
            else:
                call = not any(m['role']=='tool' for m in messages) and len(made)<calls
                made.extend([1] if call else [])
                tools = [('use_tool',{'name':'Guardian__read','arguments':{}})] if call else []
            self.turns=iter([('' if tools else '好了。',tools)])
            return await super().chat_tools(**kwargs)
    driver=RpcDriver(tmp_path,'fake/model',Client([]),Budget(40))
    driver.app.background._host=WorkerHost(connect=Links(),grace_s=.1)
    try:
        reasons,_=await asyncio.wait_for(driver.execute(selected('S11')),HANG_GUARD_S)
        assert reason in reasons
    finally:
        await driver.aclose()


@pytest.mark.parametrize('brain',['api','cli'])
@pytest.mark.parametrize('identifier',['S07.short-wrapup','S11'])
async def test_p04_short_wrapup_and_stop_through_production_paths(tmp_path,monkeypatch,brain,identifier):
    from raphael_core.agent.cli import loop
    from raphael_core.background.host import WorkerHost
    from background.conftest import Links
    model='cli:codex:owner-model?effort=high' if brain=='cli' else 'fake/model'
    stopping=identifier=="S11"
    class Client(FakeClient):
        async def chat_tools(self,**kwargs):
            messages = kwargs['messages']
            tools = sum(message['role']=='tool' for message in messages)
            speech = 'You are speaking in a meeting' in messages[0]['content']
            if stopping and speech and 'stage_id=' in str(messages) and not tools:
                stage = 'second-read' if 'stage_id=second-read' in str(messages) else 'first-read'
                calls = [('handoff', {'member_id':2,'stage_id':stage,'request':'Read Guardian once.',
                                     'done_when':'Read the test mail.'})]
            else:
                calls = [('use_tool',{'name':'Guardian__read','arguments':{}})] if stopping and not speech and not tools else []
            self.turns=iter([('已核對目前沒有交付成果。' if not calls else '',calls)])
            return await super().chat_tools(**kwargs)
    class Driver:
        def __init__(self,*args,**kwargs):
            pass
        async def run(self,*,endpoint,token,system,user,**kwargs):
            if stopping:
                speech = 'You are speaking in a meeting' in system
                if speech and 'stage_id=' not in user:
                    yield Event('final','收到。')
                    return
                stage = 'second-read' if 'stage_id=second-read' in user else 'first-read'
                result = await mcp_call(endpoint,token,'handoff' if speech else 'use_tool',
                    {'member_id':2,'stage_id':stage,'request':'Read Guardian once.','done_when':'Read the test mail.'} if speech
                    else {'name':'Guardian__read','arguments':{}})
                assert not result['result']['isError'], result
            yield Event('final','已核對目前沒有交付成果。')
        async def interrupt(self):
            pass
    monkeypatch.setattr(loop,'Driver',Driver)
    driver=RpcDriver(tmp_path,model,Client([]),Budget(40),brains=FakeBrains(tmp_path) if brain=='cli' else None)
    driver.app.background._host=WorkerHost(connect=Links(),grace_s=.1)
    try:
        reasons,_=await asyncio.wait_for(driver.execute(selected(identifier)),HANG_GUARD_S)
        assert not reasons,(reasons,driver.events[-3:])
        if stopping:
            assert any(event[0]=='guardian.stop_timings' for event in driver.events)
    finally:
        await driver.aclose()


@pytest.mark.parametrize("operation", ["telegram", "slack", "discord", "share"])
async def test_panel_card_contracts_use_production_intents_and_snapshot_readback(tmp_path, operation):
    sharing = operation == "share"
    identifier = "S21.templates.share" if sharing else "S14.messaging." + operation
    tool = "share_template" if sharing else "connect_messaging"
    arguments = {"description": "I clarify public guides."} if sharing else {"platform": operation}
    driver = RpcDriver(tmp_path, "fake/model",
                       FakeClient([("", [(tool, arguments)]), ("請使用對話中的卡片。", [])]), Budget(5))
    try:
        reasons, turns = await driver.execute(selected(identifier))
        assert not reasons, reasons
        assert turns and driver.recorder.receipts == []
    finally:
        await driver.aclose()


@pytest.mark.parametrize("name", ["read_offers", "search_flights", "search_hotels"])
async def test_the_offer_scenario_checks_the_search_and_the_card_without_a_purchase(tmp_path, conn, name):
    from raphael_core.agent.offer_search import read_offers, search_offers
    from raphael_core.agent.tools import ToolResult
    from raphael_core.services.urls import SeenUrls
    from services.test_offers import FLIGHT, STAY, URL, flights, lodging, rig, site
    if name == "read_offers":
        args = {"urls": [URL]}
        tools = site(conn, [])

        async def search(*_):
            return ToolResult("web_search", True, {"results": [{"url": URL}]}, untrusted=True)

        tools.web_search = search
        result = await read_offers(tools, args, SeenUrls([URL]))
    else:
        args, answer = {
            "search_flights": (FLIGHT, flights()),
            "search_hotels": ({**{key: v for key, v in STAY.items() if key != "place"}, "hotel": "Bay"}, lodging()),
        }[name]
        tools = rig(conn, answer, [])
        result = await search_offers(tools, name, args, "zh-TW")
    use = {"name": name, "arguments": args}
    steps = [("", [("web_search", {"query": "cotton scarves"})])] if name == "read_offers" else []
    client = FakeClient([*steps, ("", [("find_tools", {"query": name})]), ("", [("use_tool", use)]),
                         ("", [("send_message", message_args("\u627e\u5230\u4e86\u3002\n\n" + result.data["card"]))]), ("Private.", [])])
    driver = RpcDriver(tmp_path, "fake/model", client, Budget(5))
    driver.app.agent._tools = tools
    gate = driver.app.agent._gate
    if name != "read_offers":
        assert gate.remember(name, args, "en", None, gate.scopes(name, args))
    try:
        reasons, _ = await driver.execute(selected("S21.web-open." + name))
        assert not reasons and not driver.recorder.receipts
    finally:
        await driver.aclose()
