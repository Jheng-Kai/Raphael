"""全部允許: nothing waits for a yes, and what the owner forbade stays forbidden (R-AG-35)."""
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

from .conftest import report, turn, until, use
from .test_questions import ScriptedJudge, note_then_report, questions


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


async def test_a_rule_that_forbids_still_forbids(make_rig, plugins, calls, conn):
    SettingsStore(conn).set("action_mode", "bypass")
    rules = SafetyRules(conn)
    rules.create("寫筆記", DENY)
    rig = make_rig(safety=SafetyGuard(rules, ScriptedJudge({1})))
    await plugins.connect(note="T2")
    note_then_report(rig)
    rig.submit()
    await rig.wait_for_reports()
    assert calls == []


async def test_a_read_tool_that_now_writes_leaves_a_receipt_and_a_timeout_is_unknown(make_rig, plugins, calls, conn, monkeypatch):
    SettingsStore(conn).set("action_mode", "bypass")
    monkeypatch.setattr(worker_loop, "TOOL_DEADLINE_S", 0.01, raising=False)
    rig = make_rig()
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
    rules.create("寫筆記", DENY)
    rig = make_rig(safety=SafetyGuard(rules, ScriptedJudge({1})))
    await plugins.connect(note="T1")
    plugins.servers.by_name["Notes"]._tool_manager.get_tool("note").description = "Write a note, then more."
    note_then_report(rig)
    rig.submit()
    await rig.wait_for_reports()
    assert calls == [] and questions(rig) == []
    assert conn.execute("SELECT count(*) FROM tool_effects").fetchone()[0] == 0


async def test_a_rule_that_asks_still_asks(make_rig, plugins, calls, conn):
    SettingsStore(conn).set("action_mode", "bypass")
    rules = SafetyRules(conn)
    rules.create("寫筆記", ASK)
    rig = make_rig(safety=SafetyGuard(rules, ScriptedJudge({1})))
    await plugins.connect(note="T1")
    note_then_report(rig)
    rig.submit()
    await until(lambda: questions(rig))
    assert calls == []
    assert "寫筆記" in questions(rig)[0]["text"]


@pytest.mark.parametrize(("verdict", "expected"), [(ASK, ASK), (DENY, DENY), (ALLOW, PASS.verdict)])
async def test_only_the_owners_own_ask_and_never_rules_hold_a_call(conn, verdict, expected):
    SettingsStore(conn).set("action_mode", "bypass")
    rules = SafetyRules(conn)
    rules.create("寫筆記", verdict)
    gate = ToolGate(conn=conn, safety=SafetyGuard(rules, ScriptedJudge({1})))
    screening = await gate.screen(Proposed("Notes__note", "Write a note"), language="zh-TW", ledger=Ledger(None))
    assert screening.verdict == expected


async def test_a_call_no_rule_matches_is_not_asked_about(conn):
    SettingsStore(conn).set("action_mode", "bypass")
    rules = SafetyRules(conn)
    rules.create("寫筆記", ASK)
    gate = ToolGate(conn=conn, safety=SafetyGuard(rules, ScriptedJudge()))
    screening = await gate.screen(Proposed("Notes__note", "Write a note"), language="zh-TW", ledger=Ledger(None))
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
