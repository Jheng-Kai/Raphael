import json

import pytest
from harness_kit import message_args

from raphael_core.agent.chat_messages import RULES
from raphael_core.agent.cli.loop import CliLoop
from raphael_core.agent.persona import _CONVERSATION
from raphael_core.worker.loop import Outcome
from .test_answering import client, live_said, setup, typed  # noqa: F401

PARTS = ["I found the two files.", "The totals still differ."]


@pytest.mark.parametrize("who", ["member", "raphael"])
@pytest.mark.parametrize("brain", ["api", "cli"])
async def test_owner_turns_offer_one_tool_for_the_result_and_a_separate_decision(setup, client, monkeypatch, brain, who):
    rig, team = setup
    member_id = 0 if who == "raphael" else team.members.store.create_member(name="Writer", role="Writer", model="").id
    seen = []
    args = [message_args(PARTS[0]), {**message_args(PARTS[1], end_turn=True), "show_options": True,
                                    "question": "Compare the entries?", "options": ["Compare them"]}]
    if brain == "cli":
        rig.settings.set("agent_model", "cli:codex:test")

        async def work(loop):
            seen.append(loop.system)
            for i, arguments in enumerate(args):
                assert (await loop._tool(str(i), "send_message", arguments)).ok
            loop._queue.put_nowait(Outcome("done", final="Private."))

        monkeypatch.setattr(CliLoop, "_work", work)
    else:
        from agent.test_narration import chat
        client.chats = [chat("", *(("send_message", arguments) for arguments in args)), live_said("Private.")]
    answered = await typed(rig, "Explain your abilities.", member_id, language="en")
    assert answered["status"] == "done"
    system = seen[0] if brain == "cli" else client.chat_calls[0]["messages"][0]["content"]
    assert RULES in system
    assert system.count(_CONVERSATION) == (who == "member")
    stored = rig.service._history.messages([answered["turn_id"]])[answered["turn_id"]]
    said = [message["text"] for message in stored if message["kind"] == "reply"]
    assert said == PARTS
    [offer] = [json.loads(row["text"]) for row in stored if row["kind"] == "event"]
    assert offer == {"type": "next_step", "question": "Compare the entries?", "options": ["Compare them"]}
