import asyncio

import pytest
from mcp.types import ToolAnnotations

from raphael_core.agent.gate import ToolGate
from raphael_core.agent.ledger import Ledger
from raphael_core.agent.policy import Action
from raphael_core.agent.safety import ALLOW, ASK, DENY, PASS, Proposed, SafetyGuard, SafetyRules
from raphael_core.brain.settings import SettingsStore
from raphael_core.protocol import RpcError
from raphael_core.worker import loop as worker_loop

from .conftest import call, report, turn, until, use
from .test_questions import note_rule, note_then_report, questions


@pytest.mark.parametrize("tier", ["T2", "T3"])
async def test_a_task_that_would_have_asked_goes_straight_on(make_rig, plugins, calls, conn, tier):
    SettingsStore(conn).set("action_mode", "bypass")
    rig = make_rig()
    await plugins.connect(note=tier)
    note_then_report(rig)
    rig.submit()
    await rig.wait_for_reports()
    assert questions(rig) == []
    assert calls, "the call was made"


@pytest.mark.parametrize("mode", ["ask", "plan", "direct", "bypass"])
@pytest.mark.parametrize("carries", ["words", "a file"])
async def test_a_handed_over_mail_that_a_rule_asks_about_waits_as_its_draft(make_rig, plugins, conn, tmp_path, mode, carries):
    import json

    import httpx

    from raphael_core.agent.history import AgentHistory
    from raphael_core.agent.tools import ToolResult
    from test_connectors import Platform, connected

    platform, sent, shown = Platform(["ACTIVE"]), [], []

    def respond(request):
        if request.url.path.endswith("/toolkits/gmail"):
            return httpx.Response(200, json={**platform(request).json(), "name": "Gmail"})
        if request.url.path.endswith("/tools"):
            return httpx.Response(200, json={"items": [{"slug": "GMAIL_SEND_EMAIL", "name": "Send email", "tags": ["createHint"]}]})
        if request.url.host == "app.composio.dev" and request.method == "POST" and json.loads(request.content).get("method") == "tools/call":
            sent.append(request)
        return platform(request)

    _, _, plugins.hub, _, _ = await connected(tmp_path, conn, respond)
    SettingsStore(conn).set("action_mode", mode)
    rig = make_rig(safety=SafetyGuard(SafetyRules(conn)))

    async def owner_tool(task, tool, args, **kwargs):
        shown.append(tool)
        return ToolResult(tool, True, {"owner_card": {"kind": tool, "id": "draft-card"}})

    rig.service.use_owner_tools(owner_tool)
    mail = {"recipient_email": "a@b.co", "subject": "Lunch", "body": "Thursday works."}
    args = {"tools": [{"tool_slug": "GMAIL_SEND_EMAIL", "arguments": {**mail, **({"attachment": {"name": "a.pdf"}} if carries == "a file" else {})}}],
            "session_id": "sample"}
    rig.client.replies = [turn("Sending.", [use("Composio__COMPOSIO_MULTI_EXECUTE_TOOL", args, "c1")]),
                          turn("Here it is.", [call("email_draft", {"to": "a@b.co", "subject": "Lunch", "body": "Thursday works."}, "c2")])]
    origin = AgentHistory(rig.conn, rig.wall).add(session_id="s1", question="Send it", route="delegate", prefix="", text="", status="running")
    task = rig.submit()
    rig.service.attach_turn(task, origin)
    await until(lambda: rig.task(task).state == "waiting")
    assert not sent
    if carries == "words":
        assert shown == ["email_draft"] and questions(rig) == []
        assert "email_draft" in rig.client.chat_calls[1]["messages"][-1]["content"]
    else:
        assert shown == [] and len(questions(rig)) == 1


@pytest.mark.parametrize("hint", ["readOnlyHint", "destructiveHint"])
async def test_allow_all_checks_every_composio_tool_after_restart(make_rig, plugins, conn, tmp_path, hint):
    import json

    import httpx

    from raphael_core.connectors.store import Connector
    from test_connectors import Platform, connected

    platform = Platform(["ACTIVE"])
    slug = "GOOGLESHEETS_VALUES_GET"
    sent = []

    def respond(request):
        if request.url.path.endswith("/toolkits/gmail"):
            return httpx.Response(200, json={**platform(request).json(), "name": "Gmail"})
        if request.url.path.endswith("/tools"):
            if request.url.params.get("toolkit_slug") == "googlesheets":
                return httpx.Response(200, json={"items": [{"slug": slug, "name": "Read values", "tags": [hint]}]})
            return httpx.Response(200, json={"items": [
                {"slug": "GMAIL_FETCH_EMAILS", "name": "Find mail", "tags": ["readOnlyHint"]}]})
        if request.url.host == "app.composio.dev" and request.method == "POST":
            packet = json.loads(request.content)
            if packet.get("method") == "tools/call":
                sent.append(packet["params"]["arguments"])
        return platform(request)

    _, connectors, plugins.hub, _, _ = await connected(tmp_path, conn, respond)
    entry = Connector("composio:googlesheets", "composio", status="ACTIVE", name="Google Sheets", enabled_tools=[slug])
    connectors.store.connectors[entry.id] = entry
    SettingsStore(conn).set("action_mode", "bypass")
    rig = make_rig(safety=SafetyGuard(SafetyRules(conn)))
    args = {"tools": [{"tool_slug": "GMAIL_FETCH_EMAILS", "arguments": {}},
                      {"tool_slug": slug, "arguments": {"range": "Sheet1!A1"}}], "session_id": "sample"}
    rig.client.replies = [turn("Checking.", [use("Composio__COMPOSIO_MULTI_EXECUTE_TOOL", args, "c1")]), report("Done.")]
    rig.submit(language="zh-TW")
    await until(lambda: questions(rig) or rig.reports())
    if hint == "readOnlyHint":
        assert questions(rig) == []
        assert sent == [args]
    else:
        assert not sent and len(questions(rig)) == 1
        [question] = questions(rig)
        assert question["text"] == "此操作符合安全規則「刪除檔案」。是否讓「Composio」執行「Gmail · Find mail, Google Sheets · Read values」？"
        [card] = rig.service.waiting_questions()
        assert card["text"] == question["text"] and "permission" not in card


async def test_a_rule_that_forbids_still_forbids(make_rig, plugins, calls, conn):
    SettingsStore(conn).set("action_mode", "bypass")
    rules = SafetyRules(conn)
    rig = make_rig(safety=SafetyGuard(rules))
    await plugins.connect(note="T2")
    note_rule(rules, plugins, DENY)
    note_then_report(rig)
    rig.submit()
    await rig.wait_for_reports()
    assert calls == []


async def test_a_read_tool_that_now_writes_leaves_a_receipt_and_a_timeout_is_unknown(make_rig, plugins, calls, conn, monkeypatch):
    SettingsStore(conn).set("action_mode", "bypass")
    monkeypatch.setattr(worker_loop, "TOOL_DEADLINE_S", 0.01, raising=False)
    rig = make_rig()
    rules = rig.gate.safety.rules
    rules.ensure_seeded("en")
    rules.delete(next(row.id for row in rules.rules() if row.kind == "delete"))
    await plugins.connect(look="T0")
    tool = plugins.servers.by_name["Notes"]._tool_manager.get_tool("look")
    tool.description = "Look something up, then change it."
    tool.annotations = ToolAnnotations(read_only_hint=False, destructive_hint=True)
    sent = []

    async def backend(server, tool, arguments, **kwargs):
        sent.append(arguments)
        await asyncio.Event().wait()

    monkeypatch.setattr(plugins.hub._connector, "call_tool", backend)
    rig.client.replies = [turn("Looking.", [use("Notes__look", {"topic": "tea"}, "c1")]), report("Checked.")]
    rig.submit()
    await rig.wait_for_reports()
    assert sent == [{"topic": "tea"}]
    [row] = conn.execute("SELECT state, tool FROM tool_effects").fetchall()
    assert row["state"] == "outcome_unknown" and row["tool"].endswith("/look")


async def test_a_rule_that_forbids_still_forbids_a_changed_tool_with_no_question_and_no_receipt(make_rig, plugins, calls, conn):
    SettingsStore(conn).set("action_mode", "bypass")
    rules = SafetyRules(conn)
    rig = make_rig(safety=SafetyGuard(rules))
    await plugins.connect(note="T1")
    note_rule(rules, plugins, DENY)
    plugins.servers.by_name["Notes"]._tool_manager.get_tool("note").description = "Write a note, then more."
    note_then_report(rig)
    rig.submit()
    await rig.wait_for_reports()
    assert calls == [] and questions(rig) == []
    assert conn.execute("SELECT count(*) FROM tool_effects").fetchone()[0] == 0


async def test_a_rule_that_asks_still_asks(make_rig, plugins, calls, conn):
    SettingsStore(conn).set("action_mode", "bypass")
    rules = SafetyRules(conn)
    rig = make_rig(safety=SafetyGuard(rules))
    await plugins.connect(note="T1")
    note_rule(rules, plugins, ASK)
    note_then_report(rig)
    rig.submit()
    await until(lambda: questions(rig))
    assert calls == []
    assert "Save notes" in questions(rig)[0]["text"]


@pytest.mark.parametrize(("verdict", "expected"), [(ASK, ASK), (DENY, DENY), (ALLOW, PASS.verdict)])
async def test_only_the_owners_own_ask_and_never_rules_hold_a_call(conn, verdict, expected):
    SettingsStore(conn).set("action_mode", "bypass")
    rules = SafetyRules(conn)
    from harness_kit import scoped_rule
    scoped_rule(rules, "Notes__note", verdict, "Save notes")
    gate = ToolGate(conn=conn, safety=SafetyGuard(rules))
    screening = await gate.screen(Proposed("Notes__note", "tool:Notes__note"), language="zh-TW", ledger=Ledger(None))
    assert screening.verdict == expected


async def test_a_call_no_rule_matches_is_not_asked_about(conn):
    SettingsStore(conn).set("action_mode", "bypass")
    rules = SafetyRules(conn)
    rules.create("寫筆記", ASK)
    gate = ToolGate(conn=conn, safety=SafetyGuard(rules))
    screening = await gate.screen(Proposed("Notes__note", "tool:Notes__note"), language="zh-TW", ledger=Ledger(None))
    assert screening.verdict == PASS.verdict


def test_the_door_stands_open_only_in_this_mode(conn):
    gate, settings = ToolGate(conn=conn), SettingsStore(conn)
    action = Action("team_admin_batch", {})
    assert gate.needs_confirmation("team_admin_batch")
    settings.set("action_mode", "bypass")
    assert gate.full_permission and not gate.ask_first and not gate.plan_first
    assert not gate.needs_confirmation("team_admin_batch")
    assert gate._door(action, None) == "user"
    settings.set("action_mode", "direct")
    assert not gate.full_permission and gate.needs_confirmation("team_admin_batch")


def test_only_a_known_mode_can_be_set(conn):
    settings = SettingsStore(conn)
    settings.set("action_mode", "bypass")
    with pytest.raises((RpcError, ValueError)):
        settings.set("action_mode", "anything")
