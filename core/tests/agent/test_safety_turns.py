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

@pytest.mark.parametrize("earlier, owner_words", [(None, "先把整套畫面換成新配色\n\n好 繼續"), ("routine", "好 繼續")])
async def test_a_screened_call_carries_its_fuller_arguments_and_the_conversations_latest_requests(
        make_rig, plugins, rules, conn, client, calls, earlier, owner_words):
    seen = []

    class Seeing(SafetyGuard):
        async def screen(self, proposed, **kwargs):
            seen.append(proposed)
            return await super().screen(proposed, **kwargs)

    rig = make_rig(plugins=plugins.hub, gate=ToolGate(plugins.hub, conn=conn, safety=Seeing(rules, SafetyJudge(client))))
    await plugins.connect(note="T1")
    rules.create("付款結帳", ASK)
    client.decisions += [decision("answer"), judged()]
    client.plans.append(tool_plan(("Notes__note", {"text": "first"})))
    client.replies.append(spoken("答", "好。"))
    await rig.ask("先把整套畫面換成新配色")
    if earlier:
        conn.execute("UPDATE agent_turns SET source = ?", (earlier,))
    client.decisions += [decision("answer"), judged()]
    client.plans.append(tool_plan(("Notes__note", {"text": "x" * 900})))
    client.replies.append(spoken("答", "記好了。"))
    await rig.ask("好 繼續")
    assert seen[-1].request == owner_words
    assert len(seen[-1].summary) == 400 and len(seen[-1].detail) > 900
    assert calls == ["note", "note"]

def test_the_second_look_reads_only_words_the_owner_already_sent_in_order(make_rig):
    from types import SimpleNamespace

    rig = make_rig()

    def said(question, **kwargs):
        return rig.history.add(**{"session_id": "s1", "question": question, "route": "answer", "prefix": "", "text": "",
                                  "status": "done", "source": "app", **kwargs})

    said("先把整套畫面換成新配色")
    said("update_page", session_id="page-1")
    said("每天早上的市場摘要", source="routine")
    current = said("好 繼續", status="running")
    said("改成寄給客戶", status="queued")
    ask = SimpleNamespace(turn_id=current, nested=False, page_call=None, source="app", speaker=SimpleNamespace(id=0),
                          conversation_id=None, original_text="好 繼續", text="好 繼續\n" + "技能說明" * 600)
    assert rig.service._requests(ask) == "先把整套畫面換成新配色\n\n好 繼續"
    assert rig.service._requests(SimpleNamespace(**(ask.__dict__ | {"original_text": None, "text": "長" * 1500}))).endswith("\n\n" + "長" * 1000)
    for other in ({"nested": True}, {"page_call": 7}, {"source": "routine"}, {"turn_id": 0}):
        assert rig.service._requests(SimpleNamespace(**(ask.__dict__ | other))) == ""
