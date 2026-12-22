import pytest

from raphael_core.agent.safety import ALLOW, DENY, SafetyRules, narrow_scope

from .conftest import ARGUMENT, report, turn, use
from .test_questions import paused


@pytest.mark.parametrize("verdict", [None, DENY])
async def test_a_rule_changed_to_never_holds_a_task_that_already_asked(make_rig, plugins, calls, verdict):
    rig = make_rig()
    rig.service._settings.set("action_mode", "ask")
    server = await plugins.connect(note="T2")
    rig.client.replies = [turn("Noting.", [use("Notes__note", {"text": ARGUMENT}, "c1")], cost=0.002), report("Done.", cost=0.003)]
    task_id = rig.submit()
    asked = await paused(rig, task_id)
    if verdict:
        rules = SafetyRules(rig.conn)
        rule = rules.always(narrow_scope(f"mcp:{server}/note"), "Notes：note", "en")
        assert rule.verdict == ALLOW
        rules.update(rule.id, verdict=verdict)
    await rig.rpc.call("background.answer", {"task_id": task_id, "question_id": asked["question_id"], "approved": True})
    await rig.wait_for_reports()
    assert calls == ([] if verdict else ["note"])
    steps = [(step.tool, step.outcome) for step in rig.steps(task_id) if step.kind == "tool"]
    assert steps == [("note", "blocked" if verdict else "ok")]
    told = rig.client.chat_calls[1]["messages"][-1]["content"]
    assert ("Notes：note" in told) == bool(verdict)
