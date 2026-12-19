import asyncio

import pytest

from raphael_core.agent.gate import ToolGate
from raphael_core.agent.ledger import Ledger
from raphael_core.agent.safety import ALLOW, ASK, DENY, SafetyGuard, SafetyRules
from raphael_core.brain.settings import SettingsStore
from raphael_core.brain.spend import SpendTracker
from raphael_core.computer.run import ComputerRun

from .conftest import FakeModel, calculator, call, drive, element, reply
from .test_run import answering


def a_run(conn, shell, model, rules):
    async def no_app(name, approval=None):
        return None

    return ComputerRun(
        session_id="s-1",
        language="zh-TW",
        request="在小算盤按七",
        model="openai/gpt-6-luna",
        client=model,
        bridge=shell.bridge,
        gate=ToolGate(None, conn=conn, safety=SafetyGuard(rules)),
        ledger=Ledger(SpendTracker(conn, now_ms=lambda: 1_000)),
        over_budget=lambda: False,
        open_app=no_app,
    )


def click_button(final=False, **extra):
    return FakeModel(
        reply(call("computer_apps")),
        reply(call("computer_look", window=7)),
        reply(call("computer_act", window=7, element=3, action="click", final=final, **extra)),
        reply(content="好了。"),
    )


@pytest.mark.parametrize("mode", ["ask", "plan", "direct", "bypass"])
@pytest.mark.parametrize("name", ["Send", "傳送"])
async def test_desktop_send_obeys_the_seed_once_in_every_mode(conn, shell, mode, name):
    SettingsStore(conn).set("action_mode", mode)
    answering(shell, always=True, look=calculator(elements=[element(3, "Button", name)]))
    rules = SafetyRules(conn)
    rules.ensure_seeded("zh-TW")
    send = rules.rules()[2]
    lead = f"此操作符合安全規則「{send.action}」。"
    question = f"是否點擊「{name}」？"
    asked, final = await drive(a_run(conn, shell, click_button(), rules), [(True, False)])
    assert [q.text for q in asked] == [lead + question]
    assert asked[0].stored == lead + "是否執行這一步？" and not asked[0].always
    assert final.status == "done" and shell.ops().count("act") == 1
    assert dict(shell.requests)["act"] == {"window": 7, "element": 3, "action": "click", "confirmed": True}

    rules.update(send.id, verdict=DENY)
    model = click_button()
    asked, final = await drive(a_run(conn, shell, model, rules))
    assert not asked and shell.ops().count("act") == 1
    assert send.action in model.calls[-1]["messages"][-1]["content"]

    assert rules.delete(send.id)
    asked, final = await drive(a_run(conn, shell, click_button(), rules), [(True, False)])
    assert [q.text for q in asked] == ([question] if mode in ("ask", "plan") else [])
    assert final.status == "done" and shell.ops().count("act") == 2


async def test_a_step_a_rule_forbids_is_not_taken_and_the_model_is_told(conn, shell):
    answering(shell, always=True)
    rules = SafetyRules(conn)
    from harness_kit import scoped_rule
    scoped_rule(rules, "computer_act", DENY, "Press a key")
    model = click_button()
    run = a_run(conn, shell, model, rules)
    asked, final = await drive(run)
    assert asked == [] and "act" not in shell.ops()
    told = next(m for m in model.calls[3]["messages"] if m["role"] == "tool" and "computer_act" in m["content"])
    assert "「Press a key」 forbids this step" in told["content"]
    assert [(s.tool, s.outcome, s.reason) for s in run.take_steps() if s.tool == "click"] == [
        ("click", "blocked", "forbidden")
    ]
    assert final.status == "done"


async def test_a_step_a_rule_asks_about_waits_for_the_yes_and_is_not_confirmed(conn, shell):
    answering(shell, always=True)
    rules = SafetyRules(conn)
    rules.create("按計算機", ASK)
    model = click_button(ask_first="Check the number.")
    run = a_run(conn, shell, model, rules)
    asked, final = await drive(run, [(True, False)])
    assert [q.text for q in asked] == ["成員想先問你。 Check the number.\n是否點擊「七」？"]
    act = dict(shell.requests)["act"]
    assert act == {"window": 7, "element": 3, "action": "click"}
    assert "Check the number." not in str(model.calls[3]["messages"])
    assert final.status == "done"


async def test_in_allow_all_a_step_a_rule_asks_about_still_waits_for_the_yes(conn, shell):
    SettingsStore(conn).set("action_mode", "bypass")
    answering(shell, always=True)
    rules = SafetyRules(conn)
    rules.create("按計算機", ASK)
    run = a_run(conn, shell, click_button(ask_first="Check the number."), rules)
    asked, final = await drive(run, [(True, False)])
    assert [q.text for q in asked] == ["成員想先問你。 Check the number.\n是否點擊「七」？"]
    assert final.status == "done"


async def test_in_allow_all_a_step_that_sends_is_not_asked_about_without_a_rule(conn, shell):
    SettingsStore(conn).set("action_mode", "bypass")
    answering(shell, always=True)
    rules = SafetyRules(conn)
    rules.create("付款", ASK)
    run = a_run(conn, shell, click_button(final=True), rules)
    asked, final = await drive(run, [])
    assert asked == [] and final.status == "done"


async def test_no_to_a_step_a_rule_asked_about_ends_the_run(conn, shell):
    answering(shell, always=True)
    rules = SafetyRules(conn)
    rules.create("按計算機", ASK)
    run = a_run(conn, shell, click_button(ask_first="Check the number."), rules)
    asked, final = await drive(run, [(False, False)])
    assert len(asked) == 1 and final.status == "denied" and "act" not in shell.ops()


async def test_allow_never_waives_the_question_of_a_step_that_sends(conn, shell):
    SettingsStore(conn).set("action_mode", "ask")
    answering(shell, always=True)
    rules = SafetyRules(conn)
    rules.create("按計算機", ALLOW)
    run = a_run(conn, shell, click_button(final=True), rules)
    asked, final = await drive(run, [(True, False)])
    assert [q.text for q in asked] == ["是否點擊「七」？"]
    assert dict(shell.requests)["act"]["confirmed"] is True
    assert final.status == "done"


async def test_auto_ordinary_desktop_click_runs_with_only_the_members_calls(conn, shell):
    answering(shell, always=True)
    model = click_button()
    run = a_run(conn, shell, model, SafetyRules(conn))
    asked, final = await drive(run)
    assert not asked and final.status == "done" and "act" in shell.ops()
    assert len(model.calls) == 4


@pytest.mark.parametrize("scope", ["room", "background", "handback", "quick", "remote", "unknown"])
async def test_only_private_desktop_questions_can_wait_without_a_deadline(conn, shell, scope):
    from raphael_core.agent.policy import Action, CONFIRM_TIMEOUT_S, UNATTENDED_WAIT_S
    from raphael_core.agent.service import _Ask
    from raphael_core.computer.tools import USE_APP

    run = a_run(conn, shell, click_button(), SafetyRules(conn))
    if scope != "unknown":
        run.context = _Ask("s", "Operate", "en", scope="room" if scope == "room" else "private",
                           source="telegram" if scope == "remote" else "app", quick=scope == "quick",
                           background_owner=scope == "background")
    run.unattended = scope == "handback"
    waiting = asyncio.create_task(run._ask(Action(USE_APP, {"app": "test"}), "Open?", "Open?"))
    try:
        question = await asyncio.wait_for(run.next_event(), 2)
        expected = UNATTENDED_WAIT_S if scope == "handback" else CONFIRM_TIMEOUT_S
        assert question.timeout_ms == expected * 1000
        assert run._confirmations._pending[question.id].wait_s == expected
        assert run.answer(question.id, True)
        await waiting
    finally:
        waiting.cancel()
        await asyncio.gather(waiting, return_exceptions=True)
