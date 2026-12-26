import pytest

from raphael_core.agent.answers import MESSAGE_RULES
from raphael_core.agent.cli.loop import CliLoop
from raphael_core.agent.narration import CLI_PROGRESS_RULES, NARRATION_RULES, PUBLIC_PROGRESS_RULES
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


@pytest.mark.parametrize("step", [
    "If you can answer now, just answer.",
    "When it takes work, say one short line back before you begin, as a colleague who was just asked would: "
    "it answers their words and mood, and never starts like your last one.",
    "While you work, speak only when there is a result, a decision, something in the way or a changed plan.",
    "The answer opens with the result",
    "nothing you already said.",
])
def test_every_member_is_told_the_four_steps(step):
    assert step in MESSAGE_RULES
    assert all(MESSAGE_RULES in rules for rules in (PUBLIC_PROGRESS_RULES, CLI_PROGRESS_RULES, NARRATION_RULES))


def test_no_member_is_told_to_speak_before_every_batch_of_tool_calls():
    for rules in (PUBLIC_PROGRESS_RULES, CLI_PROGRESS_RULES, NARRATION_RULES):
        assert "Before EVERY" not in rules and "Before tool calls, content must be" not in rules
        assert "Between steps, say what you found or changed" in rules
    assert "every field is optional, and with nothing to say leave content empty:" in NARRATION_RULES
