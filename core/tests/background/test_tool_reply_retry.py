import json
from dataclasses import replace

import pytest

from raphael_core.agent.history import AgentHistory

from .conftest import call, turn
from .test_live_replies import bodies


@pytest.mark.parametrize("cut_again", [False, True])
async def test_the_background_task_only_publishes_the_retained_tool_reply(make_rig, cut_again):
    rig = make_rig()
    turn_id = AgentHistory(rig.conn).add(session_id="clock", question="Check the time", route="delegate",
                                        prefix="", text="", status="running")
    before_retry = []

    def lookup(text, cut):
        return replace(turn(json.dumps({"messages": [text]}), [call("local_time", {})]),
                       finish_reason="length" if cut else "tool_calls")

    async def retry(**kwargs):
        before_retry.extend(bodies(rig, turn_id))
        return lookup("I will check the time.", cut_again)

    rig.client.replies = [lookup("First draft.", True), retry, turn("Finished.")]
    task_id = rig.submit(session="clock")
    rig.service.attach_turn(task_id, turn_id)
    await rig.wait_for_reports()
    assert rig.task(task_id).state == "done"
    assert before_retry == []
    assert bodies(rig, turn_id) == ["I will check the time.", "Finished."]
