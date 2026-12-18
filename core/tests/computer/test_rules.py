import asyncio

import pytest

from raphael_core.agent.gate import ToolGate
from raphael_core.agent.ledger import Ledger
from raphael_core.agent.safety import ALLOW, ASK, DENY, SafetyGuard, SafetyRules
from raphael_core.brain.settings import SettingsStore
from raphael_core.brain.spend import SpendTracker
from raphael_core.computer.run import ComputerRun

from .conftest import FakeModel, call, drive, reply
from .test_run import answering


class ScriptedJudge:
    def __init__(self, matches):
        self.matches = matches
        self.shown = []

    async def matching(self, proposed, rules, ledger):
        self.shown.append(proposed)
        return None if self.matches is None else frozenset(self.matches)


def a_run(conn, shell, model, rules, judge):
    async def no_app(name, approval=None):
        return None

    return ComputerRun(
        session_id="s-1",
        language="zh-TW",
        request="在小算盤按七",
        model="openai/gpt-6-luna",
        client=model,
        bridge=shell.bridge,
        gate=ToolGate(None, conn=conn, safety=SafetyGuard(rules, judge)),
        ledger=Ledger(SpendTracker(conn, now_ms=lambda: 1_000)),
        over_budget=lambda: False,
        open_app=no_app,
    )


def press_seven(final=False):
    return FakeModel(
        reply(call("computer_apps")),
        reply(call("computer_look", window=7)),
        reply(call("computer_act", window=7, element=3, action="click", final=final)),
        reply(content="好了。"),
    )


async def test_a_step_a_rule_forbids_is_not_taken_and_the_model_is_told(conn, shell):
    answering(shell, always=True)
    rules = SafetyRules(conn)
    rules.create("按計算機", DENY)
    model = press_seven()
    run = a_run(conn, shell, model, rules, ScriptedJudge({1}))
    asked, final = await drive(run)
    assert asked == [] and "act" not in shell.ops()
    told = next(m for m in model.calls[3]["messages"] if m["role"] == "tool" and "computer_act" in m["content"])
    assert "「按計算機」 forbids this step" in told["content"]
    assert [(s.tool, s.outcome, s.reason) for s in run.take_steps() if s.tool == "click"] == [
        ("click", "blocked", "forbidden")
    ]
    assert final.status == "done"


async def test_a_step_a_rule_asks_about_waits_for_the_yes_and_is_not_confirmed(conn, shell):
    answering(shell, always=True)
    rules = SafetyRules(conn)
    rules.create("按計算機", ASK)
    judge = ScriptedJudge({1})
    run = a_run(conn, shell, press_seven(), rules, judge)
    asked, final = await drive(run, [(True, False)])
    assert [q.text for q in asked] == ["此操作符合安全規則「按計算機」。是否點擊「七」？"]
    act = dict(shell.requests)["act"]
    assert act == {"window": 7, "element": 3, "action": "click"}
    assert judge.shown[0].tool == "computer_act" and '"element":"七"' in judge.shown[0].summary
    assert final.status == "done"


async def test_in_allow_all_a_step_a_rule_asks_about_still_waits_for_the_yes(conn, shell):
    SettingsStore(conn).set("action_mode", "bypass")
    answering(shell, always=True)
    rules = SafetyRules(conn)
    rules.create("按計算機", ASK)
    run = a_run(conn, shell, press_seven(), rules, ScriptedJudge({1}))
    asked, final = await drive(run, [(True, False)])
    assert [q.text for q in asked] == ["此操作符合安全規則「按計算機」。是否點擊「七」？"]
    assert final.status == "done"


async def test_in_allow_all_a_step_that_sends_is_not_asked_about_without_a_rule(conn, shell):
    SettingsStore(conn).set("action_mode", "bypass")
    answering(shell, always=True)
    rules = SafetyRules(conn)
    rules.create("付款", ASK)
    run = a_run(conn, shell, press_seven(final=True), rules, ScriptedJudge(set()))
    asked, final = await drive(run, [])
    assert asked == [] and final.status == "done"


async def test_no_to_a_step_a_rule_asked_about_ends_the_run(conn, shell):
    answering(shell, always=True)
    rules = SafetyRules(conn)
    rules.create("按計算機", ASK)
    run = a_run(conn, shell, press_seven(), rules, ScriptedJudge({1}))
    asked, final = await drive(run, [(False, False)])
    assert len(asked) == 1 and final.status == "denied" and "act" not in shell.ops()


async def test_allow_never_waives_the_question_of_a_step_that_sends(conn, shell):
    SettingsStore(conn).set("action_mode", "ask")
    answering(shell, always=True)
    rules = SafetyRules(conn)
    rules.create("按計算機", ALLOW)
    run = a_run(conn, shell, press_seven(final=True), rules, ScriptedJudge({1}))
    asked, final = await drive(run, [(True, False)])
    assert [q.text for q in asked] == ["是否點擊「七」？"]
    assert dict(shell.requests)["act"]["confirmed"] is True
    assert final.status == "done"


async def test_a_judge_that_fails_has_the_step_asked_about(conn, shell):
    answering(shell, always=True)
    rules = SafetyRules(conn)
    rules.create("付款", ALLOW)
    run = a_run(conn, shell, press_seven(), rules, ScriptedJudge(None))
    asked, _ = await drive(run, [(True, False)])
    assert [q.text for q in asked] == ["無法比對安全規則。是否點擊「七」？"]


async def test_auto_reviews_application_access_before_reading_its_window(conn, shell):
    answering(shell)
    reviewed = []

    class Block(ScriptedJudge):
        async def classify(self, context, name, arguments, ledger):
            reviewed.append(name)
            return "Unclear owner intent"

    model = FakeModel(reply(call("computer_apps")), reply(call("computer_look", window=7)), reply(content="Stopped."))
    run = a_run(conn, shell, model, SafetyRules(conn), Block(set()))
    asked, final = await drive(run)
    assert not asked and "look" not in shell.ops()
    assert reviewed == ["computer_use_app"]
    assert "Auto mode blocked this" in str(model.calls[-1]["messages"])


@pytest.mark.parametrize("stage", ["app", "step", "second_look", "classifier"])
async def test_stop_cancels_a_pending_desktop_safety_check(conn, shell, stage):
    answering(shell, always=stage == "step")
    started = asyncio.Event()
    cancelled = asyncio.Event()

    async def hold():
        started.set()
        try:
            await asyncio.Future()
        finally:
            cancelled.set()

    class WaitingJudge:
        async def matching(self, proposed, rules, ledger):
            if stage == "classifier":
                return frozenset()
            await hold()

        async def classify(self, context, name, arguments, ledger):
            await hold()

    judge = WaitingJudge()
    if stage == "second_look":
        from raphael_core.agent.safety import SafetyJudge
        from raphael_core.brain.openrouter import Decision

        class Decisions:
            async def decide(self, **request):
                return Decision({key: {"noul": True} for key in request["questions"]}, 0, 1)

            async def review(self, **request):
                await hold()

        judge = SafetyJudge(Decisions(), brain=Decisions())
    run = a_run(conn, shell, press_seven(), SafetyRules(conn), judge)
    run.start()
    try:
        await asyncio.wait_for(started.wait(), 2)
        run.stop("cancelled")
        await asyncio.wait_for(cancelled.wait(), 2)
        assert (await run.next_event()).kind == "stopped" and "act" not in shell.ops()
    finally:
        run.task.cancel()
        await asyncio.gather(run.task, return_exceptions=True)


async def test_auto_ordinary_desktop_click_needs_no_classifier(conn, shell):
    answering(shell, always=True)
    reviewed = []

    class Observe(ScriptedJudge):
        async def classify(self, context, name, arguments, ledger):
            reviewed.append(name)
            return None

    run = a_run(conn, shell, press_seven(), SafetyRules(conn), Observe(set()))
    asked, final = await drive(run)
    assert not asked and final.status == "done" and "act" in shell.ops()
    assert not reviewed


@pytest.mark.parametrize("scope", ["room", "background", "handback", "quick", "remote", "unknown"])
async def test_only_private_desktop_questions_can_wait_without_a_deadline(conn, shell, scope):
    from raphael_core.agent.policy import Action, CONFIRM_TIMEOUT_S, UNATTENDED_WAIT_S
    from raphael_core.agent.service import _Ask
    from raphael_core.computer.tools import USE_APP

    run = a_run(conn, shell, press_seven(), SafetyRules(conn), ScriptedJudge(set()))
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
