import pytest

from raphael_core.agent.answers import MESSAGE_RULES
from raphael_core.agent.cli.loop import CliLoop
from raphael_core.agent.persona import _CONVERSATION
from raphael_core.worker.loop import Outcome
from .test_answering import client, live_said, setup, typed  # noqa: F401

BROKEN = "First part.\n<<<next message>>>\nWhat should I check next?"


@pytest.mark.parametrize("who", ["member", "raphael"])
@pytest.mark.parametrize("brain", ["api", "cli"])
async def test_an_owner_turn_is_told_how_to_write_and_its_break_parts_the_messages(setup, client, monkeypatch, brain, who):
    rig, team = setup
    member_id = 0 if who == "raphael" else team.members.store.create_member(name="Writer", role="Writer", model="").id
    seen = []
    if brain == "cli":
        rig.settings.set("agent_model", "cli:codex:test")

        async def work(loop):
            seen.append(loop.system)
            loop._queue.put_nowait(Outcome("done", final=BROKEN))

        monkeypatch.setattr(CliLoop, "_work", work)
    else:
        client.chats = [live_said(BROKEN)]
    answered = await typed(rig, "Explain your abilities.", member_id, language="en")
    assert answered["status"] == "done"
    system = seen[0] if brain == "cli" else client.chat_calls[0]["messages"][0]["content"]
    assert MESSAGE_RULES in system
    assert system.count(_CONVERSATION) == (who == "member")
    stored = rig.service._history.messages([answered["turn_id"]])[answered["turn_id"]]
    said = [message["text"] for message in stored if message["kind"] == "reply"]
    assert len(said) == 2
    assert "First part." in said[0] and "What should I check next?" in said[1]
    assert not any("next message>>>" in text for text in said)
