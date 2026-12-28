import json

import pytest
from harness_kit import message_args

from raphael_core.agent.cli import loop as cli
from raphael_core.agent.cli.drivers import Event
from raphael_core.messaging.words import plain_replies
from .test_service import make_rig  # noqa: F401
from .test_memory_turns import memory  # noqa: F401
from .test_narration import chat, send, typed


def replies(rig):
    return [row[0] for row in rig.conn.execute("SELECT text FROM agent_messages WHERE kind='reply' ORDER BY turn_id,seq")]


def bodies(rig):
    return plain_replies(replies(rig))


@pytest.mark.parametrize("brain", ["codex", "claude", "gemini"])
async def test_cli_provider_error_packets_never_become_foreground_replies(make_rig, monkeypatch, brain):
    from .test_cli_context import recorded_error_packets

    rig = make_rig()
    rig.settings.set("agent_model", f"cli:{brain}:fake")
    monkeypatch.setattr(rig.service._cli_brains, "command", lambda name: ["fake"])
    monkeypatch.setattr(rig.service._cli_brains, "available", lambda *args, **kwargs: True)
    monkeypatch.setattr(cli.Driver, "run", recorded_error_packets)
    await typed(rig)
    assert rig.history.latest_by_member()[0].status == "error"
    assert all("Prompt is too long" not in message for message in replies(rig))


@pytest.mark.parametrize("envelope", [False, True])
async def test_three_replies_are_stored_and_notified_around_two_tools(make_rig, client, envelope):
    snapshots = []
    states = []
    rig = None
    def notify(method, data):
        if rig and method == "agent.turn":
            current = bodies(rig)
            if current and (not snapshots or snapshots[-1] != current):
                states.append(rig.history.get(data["turn_id"]).status)
                snapshots.append(current)
    rig = make_rig(notify=notify)
    words = ["I will prepare the template.", "One reusable memory belongs in it.", "The template is ready."]
    def content(index):
        return json.dumps({"messages": [words[index]], "thinking": "Public choice.", "progress": "Checking."}) if envelope else "```json\n" + json.dumps({"messages": [words[index]]}) + "\n```"
    async def second(**kwargs):
        assert bodies(rig) == words[:1] and snapshots == [words[:1]]
        return chat(content(1), send(words[1]), ("local_time", {}))
    async def final(**kwargs):
        assert bodies(rig) == words[:2] and snapshots == [words[:1], words[:2]]
        return chat("Private.", send(words[2]))
    client.chats = [chat(content(0), send(words[0]), ("local_time", {})), second, final, chat("Receipt only")]
    await typed(rig)
    assert bodies(rig) == words
    assert snapshots == [words[:1], words[:2], words]
    assert states == ["running"] * 3
    assert rig.history.latest_by_member()[0].status == "done"
    assert all("Receipt" not in message for message in replies(rig))


async def test_a_model_failure_keeps_the_already_published_reply(make_rig, client):
    from raphael_core.brain.openrouter import OpenRouterError
    rig = make_rig()
    client.chats = [chat("", send("I will check the saved setup."), ("local_time", {})), OpenRouterError(401, "auth", "Fake sign-in failure")]
    await typed(rig)
    assert bodies(rig)[0] == "I will check the saved setup."
    assert rig.history.latest_by_member()[0].status == "error"


@pytest.mark.parametrize("brain", ["codex", "claude", "gemini", "cursor", "copilot"])
async def test_cli_messages_are_live_and_the_terminal_echo_is_not_added_again(make_rig, monkeypatch, tmp_path, brain):
    notes = []
    rig = make_rig(notify=lambda method, data: notes.append(method))
    rig.settings.set("agent_model", f"cli:{brain}:fake")
    monkeypatch.setattr(rig.service._cli_brains, "command", lambda name: ["fake"])
    monkeypatch.setattr(rig.service._cli_brains, "available", lambda *args, **kwargs: True)
    words = ["I will prepare it.", "I found the reusable part.", "It is ready."]
    class FakeDriver:
        actual_model = None
        def __init__(self, *args, **kwargs):
            pass
        async def run(self, **kwargs):
            for index, word in enumerate(words):
                yield Event("text_delta", word[:4])
                assert bodies(rig) == words[:index]
                yield Event("text_delta", word[4:])
                before = notes.count("agent.turn")
                yield Event("message", word, data={"id": str(index), "final": True})
                assert bodies(rig) == words[:index]
                [loop] = rig.service._cli_loops
                assert (await loop._tool(f"sent-{index}", "send_message", message_args(word))).ok
                assert notes.count("agent.turn") == before + 1
                assert bodies(rig) == words[:index + 1]
                if index < 2:
                    yield Event("tool_start", data={"id": str(index), "name": "local_time"})
                    yield Event("tool_end", data={"id": str(index), "ok": True})
            yield Event("final", words[-1])
    monkeypatch.setattr(cli, "Driver", FakeDriver)
    await typed(rig)
    assert bodies(rig) == words


@pytest.mark.parametrize("brain", ["codex", "claude", "gemini"])
async def test_a_sent_message_needs_no_final_words_or_wrap_up(make_rig, monkeypatch, brain):
    rig = make_rig()
    rig.settings.set("agent_model", f"cli:{brain}:fake")
    monkeypatch.setattr(rig.service._cli_brains, "command", lambda name: ["fake"])
    monkeypatch.setattr(rig.service._cli_brains, "available", lambda *args, **kwargs: True)
    attempts = []

    async def run(driver, **kwargs):
        attempts.append(kwargs)
        [loop] = rig.service._cli_loops
        await loop._tool("answer", "send_message", message_args("The recorded result."))
        assert bodies(rig) == ["The recorded result."]
        yield Event("final", "")

    monkeypatch.setattr(cli.Driver, "run", run)
    result = await typed(rig)
    assert len(attempts) == 1
    assert result["status"] == "done" and result["text"] == "The recorded result."
    assert bodies(rig) == ["The recorded result."]


async def test_only_the_missing_answer_survives_the_final_reminder(make_rig, client):
    rig = make_rig()
    client.chats = [chat(json.dumps({"thinking": "Public explanation.", "progress": "Checking.",
                                    "reasoning": "PRIVATE", "tool_output": "RAW"}), ("local_time", {})),
                    chat(json.dumps({"text": "Complete.", "detail": "Receipt"}))]
    await typed(rig)
    assert bodies(rig) == ["Complete."]
    assert all("PRIVATE" not in text and "RAW" not in text for text in replies(rig))


@pytest.mark.parametrize("brain", ["api", "codex", "claude", "gemini"])
async def test_each_message_uses_owner_script_without_rewriting_code_or_japanese(make_rig, client, monkeypatch, brain):
    rig = make_rig()
    rig.settings.set("languages", ["zh-TW"])
    original = ["这个软件已检查。", "日本の学校へ行きます。", '```python\nprint("这个软件")\n```']
    expected = ["這個軟體已檢查。", original[1], original[2]]
    if brain == "api":
        async def final(**kwargs):
            assert bodies(rig) == expected
            return chat("Done.")
        client.chats = [chat("", *map(send, original)), final]
    else:
        rig.settings.set("agent_model", f"cli:{brain}:fake")
        monkeypatch.setattr(rig.service._cli_brains, "command", lambda name: ["fake"])
        monkeypatch.setattr(rig.service._cli_brains, "available", lambda *args, **kwargs: True)
        async def run(driver, **kwargs):
            for index, word in enumerate(original):
                [loop] = rig.service._cli_loops
                await loop._tool(str(index), "send_message", message_args(word))
                assert bodies(rig) == expected[:index + 1]
            yield Event("final", "Done.")
        monkeypatch.setattr(cli.Driver, "run", run)
    await typed(rig)
    assert bodies(rig) == expected


async def test_a_completed_or_cleared_turn_cannot_receive_a_late_reply(make_rig):
    from raphael_core.agent.answers import Reply
    from raphael_core.agent.service import _Ask
    rig = make_rig()
    turn_id = rig.history.add(session_id="late", question="Stop", route="answer", prefix="", text="Stopped", status="cancelled")
    ask = _Ask(session_id="late", text="Stop", language="en", turn_id=turn_id)
    rig.service._publish_reply(ask, Reply("Answer", "LATE", None))
    assert replies(rig) == []
    rig.history.delete(turn_id)
    rig.service._publish_reply(ask, Reply("Answer", "LATE", None))
    assert replies(rig) == [] and rig.history.get(turn_id) is None


@pytest.mark.parametrize(("brain", "tool"), [("claude", "mcp__raphael__send_message"), ("codex", "send_message")])
@pytest.mark.parametrize(("said_before", "repeat"), [(False, False), (False, True), (True, True)])
async def test_the_cli_shows_the_whole_sent_answer_and_buttons_once_despite_private_words(make_rig, monkeypatch, brain, tool, said_before, repeat):
    rig = make_rig()
    rig.settings.set("agent_model", f"cli:{brain}:fake")
    monkeypatch.setattr(rig.service._cli_brains, "command", lambda name: ["fake"])
    monkeypatch.setattr(rig.service._cli_brains, "available", lambda *args, **kwargs: True)
    answer = ("My advice is to fix main first, then pick each fix into the release. "
              + "Every fix lands in main before the release. " * 12).strip()

    async def run(driver, **kwargs):
        yield Event("message", "I will read the notes first.", data={"id": "opening"})
        yield Event("tool_start", data={"id": "read", "name": "local_time"})
        yield Event("tool_end", data={"id": "read", "ok": True})
        if said_before:
            yield Event("message", answer, data={"id": "early"})
        yield Event("tool_start", data={"id": "reply", "name": tool})
        [loop] = rig.service._cli_loops
        args = {**message_args(answer, end_turn=True), "show_options": True}
        assert (await loop._tool("answer", "send_message", args)).ok
        yield Event("tool_end", data={"id": "reply", "name": tool, "ok": True})
        private = answer if repeat else "Settle it with a button."
        yield Event("message", private, data={"id": "last", "final": True})
        yield Event("final", private)
    monkeypatch.setattr(cli.Driver, "run", run)
    await typed(rig)
    assert len(answer) > 400 and bodies(rig) == [answer]
    [turn] = await rig.turns()
    assert [json.loads(row["text"]) for row in turn["messages"] if row["kind"] == "event"] == [
        {"type": "next_step", "question": "Continue?", "options": ["Continue"]}]
    progress = [row[0] for row in rig.conn.execute("SELECT text FROM agent_messages WHERE kind='progress' ORDER BY seq")]
    assert not any("My advice" in line for line in progress)


async def test_structured_final_messages_are_stored_individually_once(make_rig, client):
    from .conftest import completion, decision
    snapshots = []
    rig = make_rig(notify=lambda method, data: snapshots.append(bodies(rig)) if method == "agent.turn" else None)
    words = ["First.", "Second.", "Third."]
    client.decisions.append(decision("chat"))
    client.replies.append(completion({"prefix": "Answer", "messages": words}))
    await rig.ask("Explain", language="en")
    assert bodies(rig) == words
    assert [current for previous, current in zip([[], *snapshots], snapshots) if previous != current] == [words[:1], words[:2], words]


async def test_quick_lookup_data_is_private_until_the_structured_result(make_rig, client, memory):
    from .conftest import completion, decision
    rig = make_rig(memory=memory)
    first, last = "I will check the earlier conversation.", "The review is ready."
    async def finish(**kwargs):
        assert bodies(rig) == []
        assert rig.history.latest_by_member()[0].status == "running"
        return completion({"messages": [first, last]})
    client.decisions.append(decision("chat"))
    client.replies = [completion({"messages": [first], "need": {"search": "earlier"}}), finish]
    try:
        await rig.ask("Check our earlier discussion", language="en")
        assert bodies(rig) == [first, last]
    finally:
        await memory.aclose()
