from types import SimpleNamespace

import pytest
from harness_kit import message_args

from raphael_core.agent.answers import parse_reply
from raphael_core.agent.cli import loop as cli
from raphael_core.agent.cli.drivers import Driver, Event
from raphael_core.agent.failure import AgentFailure
from raphael_core.agent.persona import phrase
from raphael_core.background.cli import RoomCliSessions
from raphael_core.messaging.words import plain_replies
from raphael_core.worker.computer_verification import NOTE
from raphael_core.agent.chat_messages import REMINDER
from raphael_core.worker.loop import Stop, ToolOutcome
from .test_member_computer_use import computer_owner  # noqa: F401
from .test_permission_cards import chat, finished, typed
from .test_service import make_rig  # noqa: F401

FIRST = "Version two is ready.\n\nThe English and Chinese cuts are in the team folder, with the font sheet."
SECOND = "Version two is ready; I checked the folder again.\n\nThe English and Chinese cuts are in the team folder."
FINAL = "The team folder contains both cuts. I could not check how they look on screen."


def assistant(identifier, blocks, stop_reason):
    return {"type": "assistant", "message": {"id": identifier, "role": "assistant", "content": blocks,
                                             "stop_reason": stop_reason}}


def streamed_text(identifier, text, stop_reason, *, thought=True):
    packets = []
    if thought:
        packets += [
            {"type": "stream_event", "event": {"type": "content_block_start", "content_block": {"type": "thinking"}}},
            {"type": "stream_event", "event": {"delta": {"type": "thinking_delta", "thinking": ""}}},
            {"type": "stream_event", "event": {"type": "content_block_stop"}},
            assistant(identifier, [{"type": "thinking", "thinking": "", "signature": "sig"}], stop_reason),
        ]
    half = len(text) // 2
    return packets + [
        {"type": "stream_event", "event": {"type": "content_block_start", "content_block": {"type": "text"}}},
        {"type": "stream_event", "event": {"delta": {"type": "text_delta", "text": text[:half]}}},
        {"type": "stream_event", "event": {"delta": {"type": "text_delta", "text": text[half:]}}},
        {"type": "stream_event", "event": {"type": "content_block_stop"}},
        assistant(identifier, [{"type": "text", "text": text}], stop_reason),
    ]


async def tool_call(loop, identifier, name, arguments):
    yield {"type": "stream_event", "event": {"type": "content_block_start",
                                             "content_block": {"type": "tool_use", "id": identifier, "name": "mcp__computer__" + name}}}
    yield assistant("call-" + identifier, [{"type": "tool_use", "id": identifier, "name": "mcp__computer__" + name, "input": arguments}], None)
    await loop._tool(identifier, name, arguments)
    yield {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": identifier, "content": "ok"}]}}


def claude_night(stop_reason):
    async def first(loop):
        yield {"type": "system", "subtype": "init", "session_id": "native-1"}
        async for packet in tool_call(loop, "nav", "computer__browser_navigate", {"url": "file:///home/team/sheet.html"}):
            yield packet
        async for packet in tool_call(loop, "click", "computer__browser_click", {"index": 1}):
            yield packet
        for index in range(3):
            async for packet in tool_call(loop, f"sh{index}", "computer__vm_exec", {"command": "ls"}):
                yield packet
            async for packet in tool_call(loop, f"ed{index}", "computer__edit_file", {"path": "notes.md"}):
                yield packet
        for packet in streamed_text("answer-1", FIRST, stop_reason):
            yield packet
        yield {"type": "result", "subtype": "success", "is_error": False, "result": FIRST, "session_id": "native-1"}

    async def second(loop):
        yield {"type": "system", "subtype": "init", "session_id": "native-1"}
        for packet in streamed_text("answer-2", "Checking the folder.", stop_reason):
            yield packet
        async for packet in tool_call(loop, "check", "computer__vm_exec", {"command": "ls /home/team"}):
            yield packet
        for packet in streamed_text("answer-3", SECOND, stop_reason):
            yield packet
        yield {"type": "result", "subtype": "success", "is_error": False, "result": SECOND, "session_id": "native-1"}

    async def third(loop):
        yield {"type": "system", "subtype": "init", "session_id": "native-1"}
        assert (await loop._tool("report", "send_message", message_args(FINAL, end_turn=True))).ok
        for packet in streamed_text("answer-4", FINAL, stop_reason):
            yield packet
        yield {"type": "result", "subtype": "success", "is_error": False, "result": FINAL, "session_id": "native-1"}

    return [first, second, third]


def event_night(brain):
    async def first(loop):
        yield Event("session", "native-1")
        await loop._tool("nav", "computer__browser_navigate", {"url": "file:///home/team/sheet.html"})
        await loop._tool("click", "computer__browser_click", {"index": 1})
        yield Event("tool_end", data={"id": "nav", "ok": True})
        await loop._tool("sh", "computer__vm_exec", {"command": "ls"})
        yield Event("message", FIRST, data={"id": "answer-1", "final": brain == "codex"})
        yield Event("final", FIRST)

    async def second(loop):
        yield Event("session", "native-1")
        await loop._tool("check", "computer__vm_exec", {"command": "ls /home/team"})
        yield Event("tool_end", data={"id": "check", "ok": True})
        yield Event("message", SECOND, data={"id": "answer-2", "final": brain == "codex"})
        yield Event("final", SECOND)

    async def third(loop):
        await loop._tool("report", "send_message", {"message": FINAL})
        yield Event("message", FINAL, data={"id": "answer-3", "final": brain == "codex"})
        yield Event("final", FINAL)

    return [first, second, third]


def rig(monkeypatch, tmp_path, brain, runs, language="en"):
    calls, shown = [], []
    loops = []

    class Fake(Driver):
        async def run(self, **kwargs):
            calls.append(kwargs)
            play = runs[len(calls) - 1](loops[0])
            if brain != "claude":
                async for event in play:
                    yield event
                return
            self._read = play.__anext__
            async for event in self._claude():
                yield event

        async def interrupt(self):
            pass

    async def execute(identifier, name, arguments):
        return ToolOutcome(True, content="ok")

    monkeypatch.setattr(cli, "Driver", Fake)
    loop = cli.CliLoop(
        brains=SimpleNamespace(environ={}, home=tmp_path, command=lambda name: ["fake"], available=lambda *args, **kwargs: True),
        sessions=RoomCliSessions(), member_id=5, conversation_id=7, model=f"cli:{brain}:fake",
        ledger=SimpleNamespace(add=lambda **kwargs: None), language=language, plain=True, system="", user="Go on.",
        tools=[], progress=lambda text: None, thinking=lambda text: None, event=lambda text: None, execute=execute,
        reply=lambda reply: shown.extend(reply.messages), stall_s=cli.CLI_SILENCE_S, tool_s=cli.CLI_TOOL_S)
    loops.append(loop)
    return SimpleNamespace(loop=loop, calls=calls, shown=shown)


def assert_answer_kept(turn, outcome):
    assert len(turn.calls) == 3
    assert all(call["session"] == "native-1" and call["user"].startswith(NOTE) for call in turn.calls[1:])
    assert turn.shown.count(FINAL) == 1 and turn.shown[-1] == FINAL
    assert outcome.status == "done" and turn.loop.reply(outcome).text == FINAL
    assert turn.loop.reply(outcome).text == FINAL and turn.loop.failure is None


@pytest.mark.parametrize("stop_reason", [None, "end_turn"])
async def test_a_claude_member_that_answers_again_without_reading_the_screen_keeps_its_answer(monkeypatch, tmp_path, stop_reason):
    turn = rig(monkeypatch, tmp_path, "claude", claude_night(stop_reason))
    outcome = await turn.loop.run()
    assert_answer_kept(turn, outcome)
    assert turn.shown == [FINAL]


@pytest.mark.parametrize("brain", ["codex", "gemini"])
@pytest.mark.parametrize("fresh_context", [False, True])
async def test_every_cli_brain_finishes_with_its_own_answer_after_two_screen_check_notes(monkeypatch, tmp_path, brain, fresh_context):
    turn = rig(monkeypatch, tmp_path, brain, event_night(brain))
    turn.loop._fresh_context = fresh_context
    assert_answer_kept(turn, await turn.loop.run())


async def test_a_member_that_reads_the_screen_after_the_note_ends_done(monkeypatch, tmp_path):
    async def first(loop):
        yield Event("session", "native-1")
        await loop._tool("nav", "computer__browser_navigate", {"url": "file:///home/team/sheet.html"})
        await loop._tool("click", "computer__browser_click", {"index": 1})
        yield Event("final", FIRST)

    async def second(loop):
        await loop._tool("look", "computer__get_browser_state", {})
        await loop._tool("report", "send_message", {"message": SECOND})
        yield Event("final", SECOND)

    turn = rig(monkeypatch, tmp_path, "codex", [first, second])
    outcome = await turn.loop.run()
    assert outcome.status == "done" and not outcome.final and turn.loop.failure is None
    assert turn.loop.reply(outcome).text == SECOND


async def test_the_conversation_shows_the_members_final_answer_once_without_an_unknown_failure(make_rig, monkeypatch):
    rig_ = make_rig()
    rig_.settings.set("agent_model", "cli:claude:fake")
    monkeypatch.setattr(rig_.service._cli_brains, "command", lambda name: ["fake"])
    monkeypatch.setattr(rig_.service._cli_brains, "available", lambda *args, **kwargs: True)
    runs = claude_night(None)
    played = []

    async def execute(identifier, name, arguments):
        return ToolOutcome(True, content="ok")

    async def run(driver, **kwargs):
        [loop] = rig_.service._cli_loops
        loop.execute = execute
        driver._read = runs[len(played)](loop).__anext__
        played.append(kwargs)
        async for event in driver._claude():
            yield event

    monkeypatch.setattr(cli.Driver, "run", run)
    reply = await rig_.call("agent.ask", {"session_id": "s", "text": "可以繼續了", "ui_language": "zh-TW",
                                          "source": "app", "member_id": 0})
    assert len(played) == 3
    said = plain_replies([row[0] for row in rig_.conn.execute(
        "SELECT text FROM agent_messages WHERE kind='reply' ORDER BY turn_id, seq")])
    status, text = rig_.conn.execute("SELECT status, text FROM agent_turns WHERE id=?", (reply["turn_id"],)).fetchone()
    assert said.count(FINAL) == 1 and said[-1] == FINAL
    assert status == "done" and text == FINAL
    assert phrase("zh-TW", "error") not in said


async def test_the_cli_logs_each_screen_check_restart_without_the_members_words(monkeypatch, tmp_path, caplog):
    turn = rig(monkeypatch, tmp_path, "claude", claude_night(None))
    with caplog.at_level("INFO", logger="raphael_core.agent.cli.loop"):
        await turn.loop.run()
    restarts = [record.getMessage() for record in caplog.records if "CLI turn starts again" in record.getMessage()]
    assert len(restarts) == 2 and all(NOTE.partition(".")[0] in line for line in restarts)
    assert "Version two" not in caplog.text and "team folder" not in caplog.text


async def test_a_reply_with_no_words_logs_the_runs_that_led_to_it(monkeypatch, tmp_path, caplog):
    async def stopped(identifier, name, arguments):
        raise Stop("cancelled")

    async def play(loop):
        yield Event("session", "native-1")
        yield Event("text_delta", "Looking at the folder first.")
        await loop._tool("sh", "computer__vm_exec", {"command": "ls"})
        yield Event("final", "never read")

    turn = rig(monkeypatch, tmp_path, "codex", [play])
    turn.loop.execute = stopped
    outcome = await turn.loop.run()
    with caplog.at_level("WARNING"), pytest.raises(AgentFailure):
        turn.loop.reply(outcome)
    said = " ".join(record.getMessage() for record in caplog.records)
    assert "said nothing: text chars=0" in said
    assert "no words to show: outcome=stopped kind=cancelled" in said and '"session": "native-1"' in said
    assert '"text_chars": 28' in said and "Looking at the folder" not in said


@pytest.mark.parametrize("value,shape", [
    ("", "text chars=0 stripped=0"),
    ("   ", "text chars=3 stripped=0"),
    ({"messages": [], "text": "", "secret words": 1}, 'object fields={"messages": "list[0]", "text": "str[0]"} other_fields=1'),
])
def test_an_empty_reply_logs_its_shape_alone(caplog, value, shape):
    with caplog.at_level("WARNING", logger="raphael_core.agent.answers"), pytest.raises(AgentFailure):
        parse_reply(value, "en")
    [line] = [record.getMessage() for record in caplog.records]
    assert line.startswith("The model's reply said nothing: " + shape) and "secret words" not in line


async def test_an_api_turn_finishes_with_the_members_answer_after_two_screen_check_notes(computer_owner, client):
    from .test_narration import use
    rig_, vm, hub, cards = computer_owner
    client.chats = [chat("Look first.", use("computer__get_desktop_state", {})), chat("Click.", use("computer__click", {})),
                    finished(FIRST), finished(SECOND), finished(FINAL)]
    reply = await typed(rig_, "Use the computer")
    assert sum(message.get("content") == NOTE for message in client.chat_calls[-1]["messages"]) == 2
    said = plain_replies([row[0] for row in rig_.conn.execute(
        "SELECT text FROM agent_messages WHERE kind='reply' ORDER BY turn_id, seq")])
    status, text = rig_.conn.execute("SELECT status, text FROM agent_turns WHERE id=?", (reply["turn_id"],)).fetchone()
    assert said.count(FINAL) == 1 and said[-1] == FINAL
    assert status == "done" and text == FINAL
    assert phrase("en", "error") not in said



@pytest.mark.parametrize("brain", ["claude", "codex", "gemini"])
@pytest.mark.parametrize("empty", ['{"messages": []}', '{"text": ""}', '```json\n{"messages": [""]}\n```'])
async def test_a_final_reply_object_with_no_words_is_asked_for_the_report_like_an_empty_answer(monkeypatch, tmp_path, brain, empty):
    async def first(loop):
        if brain == "claude":
            for packet in streamed_text("empty", empty, "end_turn", thought=False):
                yield packet
            yield {"type": "result", "subtype": "success", "is_error": False, "result": empty}
            return
        yield Event("message", empty, data={"id": "empty", "final": True})
        yield Event("final", empty)

    async def second(loop):
        if brain == "claude":
            yield {"type": "result", "subtype": "success", "is_error": False, "result": "Here is the report."}
            return
        yield Event("final", "Here is the report.")

    turn = rig(monkeypatch, tmp_path, brain, [first, second])
    outcome = await turn.loop.run()
    assert len(turn.calls) == 2 and REMINDER in turn.calls[1]["user"]
    assert outcome.status == "done" and outcome.final == "Here is the report." and turn.loop.failure is None
    assert not turn.shown and turn.loop.reply(outcome).text == "Here is the report."


async def test_navigation_finishes_in_one_run_with_one_answer(monkeypatch, tmp_path):
    async def read(loop):
        yield Event("session", "native-1")
        await loop._tool("nav", "computer__browser_navigate", {"url": "https://example.org/"})
        await loop._tool("answer", "send_message", {"message": FINAL})
        yield Event("message", FINAL, data={"final": True})
        yield Event("final", FINAL)

    turn = rig(monkeypatch, tmp_path, "codex", [read])
    assert turn.loop.reply(await turn.loop.run()).text == FINAL
    assert len(turn.calls) == 1 and turn.shown == [FINAL]


@pytest.mark.parametrize("published", [True, False])
async def test_a_screen_check_keeps_one_unchanged_reply_even_without_an_early_message(monkeypatch, tmp_path, published):
    async def first(loop):
        yield Event("session", "native-1")
        await loop._tool("click", "computer__browser_click", {"index": 1})
        if published:
            await loop._tool("answer", "send_message", {"message": FINAL})
        yield Event("final", FINAL)

    async def verify(loop):
        await loop._tool("read", "computer__get_browser_state", {})
        await loop._tool("verified", "send_message", {"message": FINAL})
        yield Event("final", FINAL)

    turn = rig(monkeypatch, tmp_path, "codex", [first, verify])
    assert turn.loop.reply(await turn.loop.run()).text == FINAL
    assert len(turn.calls) == 2 and turn.shown == [FINAL]
    assert turn.calls[1]["user"].startswith(NOTE)


async def test_a_cli_search_points_to_cards_once_outside_the_page(monkeypatch, tmp_path):
    from raphael_core.worker.tool_guardrails import CARD_GUIDE
    results = []

    async def search(loop):
        yield Event("session", "native-1")
        for topic in ("hotels", "airports"):
            result = await loop._tool(topic, "web_search", {"query": topic})
            results.append(result.content)
        await loop._tool("answer", "send_message", {"message": FINAL})
        yield Event("final", FINAL)

    turn = rig(monkeypatch, tmp_path, "codex", [search])
    assert turn.loop.reply(await turn.loop.run()).text == FINAL
    first, second = results
    assert first.index("</tool_result>") < first.index(CARD_GUIDE)
    assert CARD_GUIDE not in second
