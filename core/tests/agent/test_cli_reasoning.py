import pytest

from raphael_core.agent.cli.drivers import Event

from .test_cli_recovery import recovery_rig

THOUGHT = "The user wants the AAPL price, so I should answer with the last close."
SETTING = "<thinking_mode>disabled</thinking_mode>"
LEADS = pytest.mark.parametrize("lead, thought", [(SETTING, []), (f"<think>{THOUGHT}</think>", [THOUGHT])])


async def test_reasoning_in_the_final_answer_is_thinking_and_not_the_reply(monkeypatch, tmp_path):
    async def play(loop, attempt):
        yield Event("final", f"<think>{THOUGHT}</think>AAPL closed at 190.")

    rig = recovery_rig(monkeypatch, tmp_path, play)
    thoughts = []
    rig.loop.thinking = thoughts.append
    result = await rig.loop.run()
    assert result.status == "done" and result.final == "AAPL closed at 190."
    assert thoughts == [THOUGHT]


async def test_reasoning_in_a_message_is_not_published_as_speech(monkeypatch, tmp_path):
    spoken = []

    async def play(loop, attempt):
        yield Event("message", f"<think>{THOUGHT}</think>AAPL closed at 190.", data={"id": "m1", "final": True})
        yield Event("final", "AAPL closed at 190.")

    rig = recovery_rig(monkeypatch, tmp_path, play, reply=spoken.append)
    thoughts = []
    rig.loop.thinking = thoughts.append
    result = await rig.loop.run()
    assert result.final == "AAPL closed at 190."
    assert spoken and all(THOUGHT not in "\n".join(reply.messages or [reply.text]) for reply in spoken)
    assert THOUGHT in thoughts


async def test_an_answer_that_was_only_reasoning_is_not_shown_as_one(monkeypatch, tmp_path):
    async def play(loop, attempt):
        yield Event("final", f"<think>{THOUGHT}")

    rig = recovery_rig(monkeypatch, tmp_path, play)
    result = await rig.loop.run()
    assert (result.status, result.kind, result.final) == ("stopped", "missing_terminal", "")
    assert len(rig.calls) == 2
    reply = rig.loop.reply(result)
    assert reply.text == "Codex CLI stopped before finishing its answer."


async def test_a_setting_the_model_wrote_before_its_answer_is_neither_the_reply_nor_thinking(monkeypatch, tmp_path):
    async def play(loop, attempt):
        yield Event("final", f"{SETTING}AAPL closed at 190.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="claude")
    thoughts = []
    rig.loop.thinking = thoughts.append
    result = await rig.loop.run()
    assert (result.status, result.final, thoughts) == ("done", "AAPL closed at 190.", [])


async def test_notes_and_tags_before_an_answer_are_in_neither_the_message_nor_the_kept_reply(monkeypatch, tmp_path):
    spoken = []
    whole = f"蛇No tools needed, just greet.\n\n{SETTING}早安，今天要忙什麼？"

    async def play(loop, attempt):
        yield Event("message", whole, data={"id": "m1", "final": True})
        yield Event("final", whole)

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="claude", reply=lambda reply: spoken.extend(reply.messages or [reply.text]))
    rig.loop.language = "zh-TW"
    result = await rig.loop.run()
    assert spoken == ["早安，今天要忙什麼？"]
    assert rig.loop.reply(result).text == "早安，今天要忙什麼？"


@LEADS
async def test_a_message_shown_before_the_next_one_is_written_has_nothing_before_its_words_and_is_shown_once(
        monkeypatch, tmp_path, lead, thought):
    spoken, thoughts = [], []
    whole = f"{lead}AAPL closed at 190.\n<<<next message>>>\nMSFT closed at 410."

    async def play(loop, attempt):
        yield Event("text_delta", f"{lead}AAPL closed at 190.\n<<<next message>>>\n")
        yield Event("text_delta", "MSFT closed at 410.")
        yield Event("message", whole, data={"id": "m1", "final": True})
        yield Event("final", whole)

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="claude", reply=lambda reply: spoken.extend(reply.messages or [reply.text]))
    rig.loop.thinking = thoughts.append
    assert (await rig.loop.run()).status == "done"
    assert spoken == ["AAPL closed at 190.", "MSFT closed at 410."]
    assert sorted(set(thoughts)) == thought


@LEADS
async def test_the_line_of_a_background_task_at_work_has_nothing_before_its_words(monkeypatch, tmp_path, lead, thought):
    async def play(loop, attempt):
        yield Event("text_delta", f"{lead}Looking up the last close.")
        yield Event("tool_start", data={"id": "t1", "name": "web_search"})
        yield Event("tool_end", data={"id": "t1", "ok": True})
        yield Event("final", "AAPL closed at 190.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="claude")
    thoughts = []
    rig.loop.thinking = thoughts.append
    assert (await rig.loop.run()).status == "done"
    assert (rig.lines, rig.loop.last_speech) == (["Looking up the last close."], "Looking up the last close.")
    assert thoughts == thought
