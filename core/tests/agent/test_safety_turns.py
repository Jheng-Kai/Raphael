import pytest

from raphael_core.agent.gate import ToolGate
from raphael_core.agent.safety import ALLOW, ASK, DENY, SafetyGuard, SafetyJudge, SafetyRules
from raphael_core.brain.openrouter import Decision

from .conftest import decision, noul, tool_plan
from .test_plugins import Plugins, calls, plugins  # noqa: F401
from .test_service import make_rig, spoken  # noqa: F401


@pytest.fixture
def rules(conn):
    return SafetyRules(conn)


@pytest.fixture
def guarded(make_rig, plugins, rules, conn, client):
    gate = ToolGate(plugins.hub, conn=conn, safety=SafetyGuard(rules, SafetyJudge(client)))
    return make_rig(plugins=plugins.hub, gate=gate)


def judged(*matches, among=(1,)):
    answers = {f"rule_{rule_id}": noul(0.95 if rule_id in matches else 0.05) for rule_id in among}
    return Decision(answers=answers, cost_usd=0.00004, latency_ms=500)


@pytest.mark.parametrize("verdict", [DENY, ASK, ALLOW])
async def test_a_command_for_this_computer_is_never_judged(guarded, rules, client, actions, verdict):
    rules.create("調整音量", verdict)
    client.decisions.append(decision("command", "volume_mute"))
    reply = await guarded.ask("靜音")
    assert (reply["status"], reply["prefix"]) == ("done", "了")
    assert actions.calls == [("press_key", "volume_mute", 1)]
    assert len(client.decide_calls) == 1


async def test_reading_raphaels_own_help_and_health_is_never_judged(guarded, rules, client):
    from .test_narration import chat, typed

    rules.create("讀取設定", DENY)
    client.chats = [chat("Checking.", ("self_check", {}), ("raphael_help", {})), chat('{"text":"Checked."}')]
    assert (await typed(guarded))["text"] == "Checked."
    assert client.decide_calls == []


async def test_a_tool_a_rule_forbids_is_not_called(guarded, rules, plugins, client, calls):
    await plugins.connect(note="T1")
    rules.create("寫筆記", DENY)
    client.decisions += [decision("answer"), judged(1)]
    client.plans.append(tool_plan(("Notes__note", {"text": "x"})))
    reply = await guarded.ask("幫我記一下")
    assert reply["text"] == "安全規則「寫筆記」不准此操作。未執行。" and calls == []
    assert client.decide_calls[1]["state"]["action"]["tool"] == "Notes / note"


async def test_a_tool_a_rule_asks_about_waits_for_the_yes(guarded, rules, plugins, client, calls):
    await plugins.connect(note="T1")
    rules.create("寫筆記", ASK)
    client.decisions += [decision("answer"), judged(1)]
    client.plans.append(tool_plan(("Notes__note", {"text": "x"})))
    asked = await guarded.ask("幫我記一下")
    assert asked["status"] == "confirm" and calls == []
    assert asked["confirm"]["text"].startswith("此操作符合安全規則「寫筆記」。是否讓「Notes」執行「note」")
    client.replies.append(spoken("答", "記好了。"))
    done = await guarded.call("agent.confirm", {"id": asked["confirm"]["id"], "approved": True})
    assert done["text"] == "記好了。" and calls == ["note"]


async def test_in_allow_all_a_tool_a_rule_asks_about_still_waits_for_the_yes(guarded, rules, plugins, client, calls):
    guarded.settings.set("action_mode", "bypass")
    await plugins.connect(note="T2")
    rules.create("寫筆記", ASK)
    client.decisions += [decision("answer"), judged(1)]
    client.plans.append(tool_plan(("Notes__note", {"text": "x"})))
    asked = await guarded.ask("幫我記一下")
    assert asked["status"] == "confirm" and calls == []
    assert asked["confirm"]["text"].startswith("此操作符合安全規則「寫筆記」。")
    client.replies.append(spoken("答", "記好了。"))
    done = await guarded.call("agent.confirm", {"id": asked["confirm"]["id"], "approved": True})
    assert done["text"] == "記好了。" and calls == ["note"]


async def test_in_allow_all_a_tool_no_rule_matches_goes_straight_on(guarded, rules, plugins, client, calls):
    guarded.settings.set("action_mode", "bypass")
    await plugins.connect(note="T2")
    rules.create("寫筆記", ASK)
    client.decisions += [decision("answer"), judged()]
    client.plans.append(tool_plan(("Notes__note", {"text": "x"})))
    client.replies.append(spoken("答", "記好了。"))
    done = await guarded.ask("幫我記一下")
    assert done["status"] != "confirm" and calls == ["note"]


async def test_allow_never_waives_the_question_of_a_tool_that_needs_a_yes(
    guarded, rules, plugins, client, calls
):
    await plugins.connect(note="T2")
    guarded.settings.set("action_mode", "ask")
    rules.create("寫筆記", ALLOW)
    client.decisions += [decision("answer"), judged(1)]
    client.plans.append(tool_plan(("Notes__note", {"text": "x"})))
    asked = await guarded.ask("幫我記一下")
    assert asked["status"] == "confirm" and calls == []
    assert asked["confirm"]["text"].startswith("是否讓「Notes」執行「note」")


async def test_a_tool_that_only_reads_is_never_judged(guarded, rules, plugins, client, calls):
    await plugins.connect(look="T1")
    rules.create("查資料", DENY)
    client.decisions.append(decision("answer"))
    client.plans.append(tool_plan(("Notes__look", {"topic": "x"})))
    client.replies.append(spoken("答", "查到了。"))
    assert (await guarded.ask("查一下"))["text"] == "查到了。"
    assert calls == ["look"] and len(client.decide_calls) == 1


async def test_a_judge_that_fails_has_the_tool_asked_about(guarded, rules, plugins, client, calls):
    await plugins.connect(note="T1")
    rules.create("付款", ALLOW)
    client.decisions += [decision("answer"), Decision(answers={}, cost_usd=0.0, latency_ms=1)]
    client.plans.append(tool_plan(("Notes__note", {"text": "x"})))
    asked = await guarded.ask("幫我記一下")
    assert asked["status"] == "confirm" and calls == []
    assert asked["confirm"]["text"].startswith("無法比對安全規則。")

async def test_a_screened_call_carries_its_whole_arguments_and_only_this_turns_request(make_rig, plugins, rules, conn, client, calls):
    seen = []

    class Seeing(SafetyGuard):
        async def screen(self, proposed, **kwargs):
            seen.append(proposed)
            return await super().screen(proposed, **kwargs)

    rig = make_rig(plugins=plugins.hub, gate=ToolGate(plugins.hub, conn=conn, safety=Seeing(rules, SafetyJudge(client))))
    await plugins.connect(note="T1")
    rules.create("付款結帳", ASK)
    from .test_action_mode import classified
    client.decisions += [decision("answer"), judged(), classified(True)]
    client.plans.append(tool_plan(("Notes__note", {"text": "first"})))
    client.replies.append(spoken("答", "好。"))
    await rig.ask("先把整套畫面換成新配色")
    client.decisions += [decision("answer"), judged(), classified(True)]
    client.plans.append(tool_plan(("Notes__note", {"text": "x" * 900})))
    client.replies.append(spoken("答", "記好了。"))
    await rig.ask("好 繼續")
    assert seen[-1].request == "好 繼續"
    assert len(seen[-1].summary) == 400 and len(seen[-1].detail) > 900
    assert calls == ["note", "note"]

def test_the_second_look_reads_only_the_owners_own_words_for_this_turn_before_any_skill(make_rig):
    from types import SimpleNamespace

    rig = make_rig()
    ask = SimpleNamespace(turn_id=4, nested=False, page_call=None, source="app", original_text="好 繼續",
                          text="好 繼續\n" + "技能說明" * 600, draft_text=None, attachments=[])
    assert rig.service._owner_request(ask) == "好 繼續"
    assert rig.service._owner_request(SimpleNamespace(**(ask.__dict__ | {"original_text": None, "text": " 換成新配色 "}))) == "換成新配色"
    assert rig.service._owner_request(SimpleNamespace(**(ask.__dict__ | {"original_text": None, "text": "Look at this", "draft_text": ""}))) == ""
    assert rig.service._owner_request(SimpleNamespace(**(ask.__dict__ | {"original_text": None, "text": "看這個", "attachments": ["a.png"]}))) == ""
    for other in ({"nested": True}, {"page_call": 7}, {"source": "routine"}, {"source": "member"}, {"turn_id": 0}):
        assert rig.service._owner_request(SimpleNamespace(**(ask.__dict__ | other))) == ""


async def test_a_turns_computer_step_is_looked_at_by_its_gate_with_the_turns_ledger(make_rig, plugins, conn, client, calls, monkeypatch):
    from raphael_core.agent.ledger import Ledger
    from raphael_core.computer import safety as step_safety

    looked, seen = [], []

    class Looking(ToolGate):
        async def owner_step(self, step, ledger):
            looked.append((step, ledger))
            return False

    rig = make_rig(plugins=plugins.hub, gate=Looking(plugins.hub, conn=conn))
    rig.settings.set("action_mode", "bypass")
    await plugins.connect(note="T1")
    call = plugins.hub.call

    async def calling(key, arguments, **kwargs):
        seen.append(await step_safety.LOOK.get()({"where": "https://shop.example/"}))
        return await call(key, arguments, **kwargs)

    monkeypatch.setattr(plugins.hub, "call", calling)
    client.decisions.append(decision("answer"))
    client.plans.append(tool_plan(("Notes__note", {"text": "x"})))
    client.replies.append(spoken("答", "記好了。"))
    await rig.ask("幫我記一下")
    assert calls == ["note"] and seen == [False]
    assert [step for step, _ in looked] == [{"where": "https://shop.example/"}]
    assert isinstance(looked[0][1], Ledger)
    assert step_safety.LOOK.get() is None
