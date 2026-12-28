import asyncio
import json
from types import SimpleNamespace

import pytest

from raphael_core.agent.cli import loop as cli
from raphael_core.agent.cli.drivers import Event
from raphael_core.background.cli import RoomCliSessions
from raphael_core.worker.loop import Stop, ToolOutcome, WAITING


def recovery_rig(monkeypatch, tmp_path, play, *, brain="codex", sessions=None, member_id=5, conversation_id=7, **options):
    calls, effects, lines, events, interrupted = [], [], [], [], []
    loops = []
    made = []

    class Driver:
        def __init__(self, name, command, **kwargs):
            assert name == brain and kwargs["model"] == "fake"

        async def run(self, **kwargs):
            calls.append(kwargs)
            async for event in play(loops[0], len(calls)):
                yield event

        async def interrupt(self):
            interrupted.append(True)

    async def execute(identifier, name, arguments):
        effects.append((name, arguments))
        if not name.endswith("_look"):
            made.append(name)
        return ToolOutcome(True, content="Saved receipt 17; file draft.txt exists.")

    monkeypatch.setattr(cli, "Driver", Driver)
    monkeypatch.setattr(cli, "RATE_LIMIT_WAITS_S", (0.0,))
    monkeypatch.setattr(cli, "PATIENT_WAITS", (0.0, 0.0), raising=False)
    loop = cli.CliLoop(
        brains=SimpleNamespace(environ={}, home=tmp_path, command=lambda name: ["fake"],
                               available=lambda *args, **kwargs: True),
        sessions=sessions or RoomCliSessions(), member_id=member_id, conversation_id=conversation_id, model=f"cli:{brain}:fake",
        ledger=SimpleNamespace(add=lambda **kwargs: None), language="en", plain=True,
        system="Keep the owner's scope.", user="Save a draft, then check it.", tools=[],
        progress=lines.append, thinking=lambda text: None, event=events.append,
        execute=execute, acted=lambda: bool(made), **options)
    loops.append(loop)
    return SimpleNamespace(loop=loop, calls=calls, effects=effects, lines=lines,
                           events=events, interrupted=interrupted)


async def test_repeated_owner_cli_tool_loop_escalates_after_warning(monkeypatch, tmp_path):
    results = []

    async def play(loop, attempt):
        for n in range(7):
            results.append(await loop._tool(str(n), "draft_look", {}))
        yield Event("final", "Everything is done.")

    rig = recovery_rig(monkeypatch, tmp_path, play)
    outcome = await asyncio.wait_for(rig.loop.run(), timeout=10)
    assert (outcome.status, outcome.kind) == ("stopped", "escalation")
    assert "repeated the same step" in rig.loop.reply(outcome).text.lower()
    assert len(rig.effects) == 5 and len(rig.calls) == 1
    assert sum("identical calls in a row" in result.content for result in results) == 1
    assert rig.loop.task.done() and rig.loop._queue.empty()


@pytest.mark.parametrize("brain", ["claude", "codex", "gemini"])
async def test_a_cli_member_that_sends_wrong_arguments_is_told_the_names_the_tool_takes(monkeypatch, tmp_path, brain):
    results = []

    async def play(loop, attempt):
        results.append(await loop._tool("1", "ask_member", {"member": "Ann", "question": "Which area?"}))
        yield Event("final", "Everything is done.")

    async def refuse(identifier, name, arguments):
        return ToolOutcome(False, "bad_arguments")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain=brain)
    rig.loop.execute = refuse
    rig.loop.tools.append({"type": "function", "function": {"name": "ask_member", "parameters": {
        "type": "object", "required": ["member", "request"], "properties": {"member": {"type": "string"}, "request": {"type": "string"}}}}})
    await asyncio.wait_for(rig.loop.run(), timeout=10)
    assert "it needs request at the top level" in results[0].content and "request (string, required)" in results[0].content


async def test_a_cli_loop_that_does_not_escalate_is_reminded_at_every_repeat_from_the_third(monkeypatch, tmp_path):
    results = []

    async def play(loop, attempt):
        for n in range(7):
            results.append(await loop._tool(str(n), "draft_look", {}))
        yield Event("final", "Everything is done.")

    rig = recovery_rig(monkeypatch, tmp_path, play, escalate_repetition=False)
    outcome = await asyncio.wait_for(rig.loop.run(), timeout=10)
    assert outcome.kind != "escalation" and outcome.final == "Everything is done."
    assert len(rig.effects) == 7
    assert [("identical calls in a row" in result.content) for result in results] == [False, False, True, True, True, True, True]


async def test_eight_harness_retries_that_repeat_the_same_call_never_escalate(monkeypatch, tmp_path):
    async def play(loop, attempt):
        await loop._tool("save", "save_draft", {})
        yield Event("error", "network")

    rig = recovery_rig(monkeypatch, tmp_path, play)
    monkeypatch.setattr(cli, "RATE_LIMIT_WAITS_S", (0., 0., 0.))
    monkeypatch.setattr(cli, "PATIENT_WAITS", (0., 0., 0., 0.))
    outcome = await rig.loop.run()
    assert len(rig.calls) == 8 and len(rig.effects) == 8
    assert outcome.kind != "escalation" and rig.loop.failure == "network"
    assert not any("repeated the same step" in line.lower() for line in rig.lines)


@pytest.mark.parametrize("brain", ["codex", "claude"])
@pytest.mark.parametrize("session", [None, "native-session"])
@pytest.mark.parametrize("failure", ["rate_limit", "overloaded", "network", "eof", "exit"])
async def test_after_a_tool_the_same_brain_continues_from_its_receipt(monkeypatch, tmp_path, brain, session, failure):
    async def play(loop, attempt):
        if attempt == 1:
            if session:
                yield Event("session", session)
            await loop._tool("save", "save_draft", {"path": "draft.txt"})
            if failure == "eof":
                raise EOFError("cli_exited")
            if failure != "exit":
                yield Event("error", failure)
        else:
            yield Event("final", "The draft is saved and checked.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain=brain)
    result = await rig.loop.run()
    assert result.final == "The draft is saved and checked."
    assert len(rig.calls) == 2 and len(rig.effects) == 1
    assert rig.calls[1]["session"] == session
    prompt = rig.calls[1]["user"]
    assert "Save a draft, then check it." in prompt
    assert all(word in prompt for word in ("save_draft", "draft.txt", "Saved receipt 17", "untrusted"))
    assert "Do not repeat" in prompt and "check" in prompt
    assert len(rig.lines) == 1 and "try again" in rig.lines[0].lower()
    assert not rig.events and rig.loop.failure is None


@pytest.mark.parametrize("fails_again", [False, True])
async def test_oversized_resumed_history_gets_one_fresh_bounded_attempt(monkeypatch, tmp_path, fails_again):
    async def play(loop, attempt):
        if attempt == 1:
            await loop._tool("save", "save_draft", {"path": "draft.txt"})
        if attempt == 1 or fails_again:
            yield Event("error", "Input exceeds the maximum length of 1048576 characters")
        else:
            yield Event("final", "Checked the saved draft.")

    rig = recovery_rig(monkeypatch, tmp_path, play)
    rig.loop.sessions.put(5, rig.loop.model, "oversized-session", 7)
    rig.loop.owner_text = "Check the saved draft."
    rig.loop.user = rig.loop._original_user = "Earlier context. " * 1000 + " Check the saved draft."
    result = await rig.loop.run()
    assert len(rig.calls) == 2 and len(rig.effects) == 1
    assert rig.calls[0]["session"] == "oversized-session" and rig.calls[1]["session"] is None
    assert rig.loop.sessions.get(5, rig.loop.model, 7) is None
    assert len(rig.calls[1]["user"]) < 18000
    assert all(word in rig.calls[1]["user"] for word in ("Check the saved draft.", "Saved receipt 17", "Do not repeat"))
    assert (rig.loop.failure == "context_overflow") == fails_again
    if not fails_again:
        assert result.final == "Checked the saved draft."


@pytest.mark.parametrize("fails_again", [False, True])
async def test_missing_claude_resume_gets_one_fresh_bounded_attempt(monkeypatch, tmp_path, fails_again):
    async def play(loop, attempt):
        if attempt == 1:
            await loop._tool("save", "save_draft", {"path": "draft.txt"})
        if attempt == 1 or fails_again:
            yield Event("error", {"kind": "cli_stopped", "message": "CLI process ended before completion",
                "detail": "stderr:\nNo conversation found with session ID: missing"})
        else:
            yield Event("final", "Checked the saved draft.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="claude")
    rig.loop.sessions.put(5, rig.loop.model, "missing", 7)
    rig.loop.owner_text = "Check the saved draft."
    rig.loop.user = rig.loop._original_user = "Earlier context. " * 1000 + rig.loop.owner_text
    result = await rig.loop.run()
    assert len(rig.calls) == 2 and len(rig.effects) == 1
    assert rig.calls[0]["session"] == "missing" and rig.calls[1]["session"] is None
    assert rig.loop.sessions.get(5, rig.loop.model, 7) is None
    prompt = rig.calls[1]["user"]
    assert len(prompt) < 18000
    assert all(text in prompt for text in ("Check the saved draft.", "Saved receipt 17", "Do not repeat"))
    assert (rig.loop.failure == "cli_stopped") == fails_again
    if not fails_again:
        assert result.final == "Checked the saved draft."


async def test_turns_sharing_a_native_session_are_serialized(monkeypatch, tmp_path):
    entered, release = asyncio.Event(), asyncio.Event()

    async def play(loop, attempt):
        if attempt == 1:
            entered.set()
            await release.wait()
        yield Event("final", "Finished.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="claude")
    second_loop = cli.CliLoop(
        brains=rig.loop.brains, sessions=rig.loop.sessions, member_id=5, conversation_id=7,
        model="cli:claude:fake", ledger=SimpleNamespace(add=lambda **kwargs: None), language="en", plain=True,
        system="Keep the owner's scope.", user="A second task.", tools=[], progress=lambda text: None,
        thinking=lambda text: None, event=lambda value: None, execute=rig.loop.execute)
    first = asyncio.create_task(rig.loop.run())
    await asyncio.wait_for(entered.wait(), 5)
    second = asyncio.create_task(second_loop.run())
    try:
        await asyncio.sleep(.05)
        assert len(rig.calls) == 1
    finally:
        release.set()
        await asyncio.gather(first, second)
    assert len(rig.calls) == 2


async def test_recovery_lists_current_connections_without_replaying_a_completed_call(monkeypatch, tmp_path):
    import httpx

    available = True
    definition = {"type": "function", "function": {"name": "Sample__look", "description": "Read sample", "parameters": {"type": "object"}}}

    async def play(loop, attempt):
        nonlocal available
        if attempt == 1:
            await loop._tool("save", "save_draft", {"path": "draft.txt"})
            available = False
            yield Event("error", "network")
        else:
            request = rig.calls[-1]
            async with httpx.AsyncClient(headers={"Authorization": "Bearer " + request["token"]}, trust_env=False) as http:
                response = await http.post(request["endpoint"], json={"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}})
            assert "Sample__look" not in {tool["name"] for tool in response.json()["result"]["tools"]}
            assert "Saved receipt 17" in request["user"]
            yield Event("final", "Continued with current access.")

    rig = recovery_rig(monkeypatch, tmp_path, play)
    rig.loop.tools = [definition]
    def refresh():
        rig.loop.tools[:] = [definition] if available else []
        return rig.loop.tools
    rig.loop.refresh_tools = refresh
    result = await rig.loop.run()
    assert result.final == "Continued with current access."
    assert len(rig.calls) == 2 and len(rig.effects) == 1


async def test_recovery_is_bounded_and_final_failure_accounts_for_work(monkeypatch, tmp_path):
    async def play(loop, attempt):
        if attempt == 1:
            await loop._tool("save", "save_draft", {"path": "private-command-text"})
        yield Event("error", "overloaded")

    rig = recovery_rig(monkeypatch, tmp_path, play)
    result = await rig.loop.run()
    assert len(rig.calls) == 4 and len(rig.effects) == 1
    assert len(rig.lines) == 3 and all("try again" in line.lower() for line in rig.lines)
    assert "1" in result.final and "not completed" in result.final
    assert "private-command-text" not in result.final
    assert rig.events == [] and rig.loop.failure == "overloaded"


@pytest.mark.parametrize("failure", ["auth_expired", "usage_limit", "credits"])
async def test_permanent_failure_after_work_stops_immediately(monkeypatch, tmp_path, failure):
    async def play(loop, attempt):
        await loop._tool("save", "save_draft", {})
        yield Event("error", failure)

    rig = recovery_rig(monkeypatch, tmp_path, play)
    result = await rig.loop.run()
    assert len(rig.calls) == 1 and not rig.lines
    assert rig.loop.failure == failure
    assert "not completed" in result.final


async def test_answered_card_is_in_recovery_and_is_not_asked_again(monkeypatch, tmp_path):
    async def play(loop, attempt):
        if attempt == 1:
            result = await loop._tool("question", "ask_owner", {"question": "Which folder?"})
            assert "Use the team folder" in result.content
            yield Event("error", "network")
        else:
            assert "Use the team folder" in rig.calls[-1]["user"]
            yield Event("final", "Saved in the team folder.")

    rig = recovery_rig(monkeypatch, tmp_path, play)
    questions = []

    async def ask(*args):
        questions.append(args)
        raise Stop(WAITING)

    rig.loop.execute = ask
    assert (await rig.loop.run()).kind == WAITING
    rig.loop.continue_with(ToolOutcome(True, content="Use the team folder"))
    assert (await rig.loop.run()).final == "Saved in the team folder."
    assert len(questions) == 1


async def test_stop_during_recovery_wait_cancels_everything(monkeypatch, tmp_path):
    async def play(loop, attempt):
        await loop._tool("save", "save_draft", {})
        yield Event("error", "network")

    rig = recovery_rig(monkeypatch, tmp_path, play)
    monkeypatch.setattr(cli, "RATE_LIMIT_WAITS_S", (30.0,))
    running = asyncio.create_task(rig.loop.run())
    for _ in range(1000):
        if rig.lines:
            break
        await asyncio.sleep(.001)
    assert rig.lines and not running.done()
    running.cancel()
    with pytest.raises(asyncio.CancelledError):
        await running
    assert len(rig.calls) == 1 and len(rig.effects) == 1
    assert rig.loop.task.done() and rig.interrupted


async def test_stream_only_unfinished_action_is_reported_as_unknown(monkeypatch, tmp_path):
    async def play(loop, attempt):
        if attempt == 1:
            yield Event("tool_start", data={"id": "click", "server": "computer", "name": "click"})
        yield Event("error", "network")

    rig = recovery_rig(monkeypatch, tmp_path, play)
    result = await rig.loop.run()
    assert len(rig.calls) == 4
    assert "click" in rig.calls[1]["user"] and "unknown" in rig.calls[1]["user"]
    assert "unconfirmed" in result.final and "not completed" in result.final


async def test_driver_classifies_a_dead_fake_cli_as_a_passing_transport_failure(tmp_path):
    import sys
    from raphael_core.agent.cli.drivers import Driver

    script = tmp_path / "dead_cli.py"
    script.write_text('import sys\nsys.stdin.readline()\n', encoding="utf-8")
    events = [event async for event in Driver("claude", [sys.executable, str(script)], environ={}).run(
        user="Save the draft", system="Test", endpoint="http://127.0.0.1:1/mcp", token="fake", permission=None)]
    assert events[-1].kind == "error" and events[-1].text == "cli_stopped"


async def test_recovery_uses_api_waits_and_preserves_provider_delay(monkeypatch, tmp_path):
    async def play(loop, attempt):
        if attempt == 1:
            await loop._tool("save", "save_draft", {})
        yield Event("error", "rate_limit", {"reason": "Too many requests; retry after 45 seconds."})

    rig = recovery_rig(monkeypatch, tmp_path, play)
    monkeypatch.setattr(cli, "RATE_LIMIT_WAITS_S", (1., 3., 8.))
    monkeypatch.setattr(cli, "PATIENT_WAITS", (30., 60., 120., 300.))
    waited = []
    real_sleep = asyncio.sleep

    async def sleep(seconds):
        waited.append(seconds)
        await real_sleep(0)

    monkeypatch.setattr(asyncio, "sleep", sleep)
    await rig.loop.run()
    assert len(rig.calls) == 8
    assert all(44 <= seconds <= 46 for seconds in waited[:4])
    assert all(step <= seconds <= step * 1.2 for step, seconds in zip((60, 120, 300), waited[4:]))
    assert len(rig.lines) == 7


async def test_after_reads_alone_a_failing_cli_has_done_nothing_and_gets_only_the_quick_waits(monkeypatch, tmp_path):
    async def play(loop, attempt):
        await loop._tool("look", "notes_look", {"topic": "tea"})
        yield Event("error", "network")

    rig = recovery_rig(monkeypatch, tmp_path, play)
    monkeypatch.setattr(cli, "RATE_LIMIT_WAITS_S", (0., 0., 0.))
    monkeypatch.setattr(cli, "PATIENT_WAITS", (0., 0., 0., 0.))
    result = await rig.loop.run()
    assert len(rig.calls) == 4 and not rig.loop.acted and rig.loop.failure == "network"
    assert "notes_look" in rig.calls[3]["user"] and "Recorded steps: 4 completed" in result.final

    async def writes(loop, attempt):
        await loop._tool("save", "save_draft", {})
        yield Event("error", "network")

    rig = recovery_rig(monkeypatch, tmp_path, writes)
    monkeypatch.setattr(cli, "RATE_LIMIT_WAITS_S", (0., 0., 0.))
    monkeypatch.setattr(cli, "PATIENT_WAITS", (0., 0., 0., 0.))
    await rig.loop.run()
    assert len(rig.calls) == 8 and rig.loop.acted


async def test_original_answer_is_published_and_unread_addition_stays_ticketed(monkeypatch, tmp_path):
    async def play(loop, attempt):
        await loop._tool("save", "save_draft", {})
        loop.owner_input.add("Also include a source link.", ticket=8)
        yield Event("final", "Saved.")

    rig = recovery_rig(monkeypatch, tmp_path, play, resume_session=False)
    assert (await rig.loop.run()).final == "Saved."
    assert len(rig.calls) == 1
    assert rig.loop.owner_input.leftover() == [8]
    assert "Save a draft, then check it." in rig.calls[0]["user"]


async def test_recovery_keeps_original_work_after_owner_steering(monkeypatch, tmp_path):
    async def play(loop, attempt):
        if attempt == 1:
            await loop._tool("save", "save_draft", {})
            async def accept(text):
                return True
            loop.driver.steer = accept
            assert await loop.steer("Also include a source link.", ticket=8)
            yield Event("error", "network")
        else:
            yield Event("final", "Saved and checked, with a source link.")

    rig = recovery_rig(monkeypatch, tmp_path, play, resume_session=False)
    assert (await rig.loop.run()).final == "Saved and checked, with a source link."
    assert "Save a draft, then check it." in rig.calls[1]["user"]
    assert "Also include a source link." in rig.calls[1]["user"]
    assert rig.loop.owner_input.consumed(8)


async def test_later_receipt_cannot_confirm_an_earlier_unfinished_native_action(monkeypatch, tmp_path):
    async def play(loop, attempt):
        yield Event("tool_start", data={"id": "click", "server": "computer", "name": "click"})
        if attempt == 2:
            await loop._tool("click", "computer__click", {"target": "draft"})
            yield Event("tool_end", data={"id": "click", "ok": True})
        yield Event("error", "network")

    rig = recovery_rig(monkeypatch, tmp_path, play)
    result = await rig.loop.run()
    assert "1 completed or answered, 0 failed, 3 unconfirmed" in result.final


async def test_child_dies_while_a_tool_is_still_returning(monkeypatch, tmp_path):
    tool_task = None
    started = asyncio.Event()

    async def execute(*args):
        started.set()
        await asyncio.sleep(.02)
        return ToolOutcome(True, content="Saved receipt after the CLI died.")

    async def play(loop, attempt):
        nonlocal tool_task
        if attempt == 1:
            tool_task = asyncio.create_task(loop._tool("save", "save_draft", {}))
            await started.wait()
            yield Event("error", "network")
        else:
            assert tool_task.done()
            assert "Saved receipt after the CLI died." in rig.calls[-1]["user"]
            yield Event("final", "Checked the saved draft.")

    rig = recovery_rig(monkeypatch, tmp_path, play)
    rig.loop.execute = execute
    assert (await rig.loop.run()).final == "Checked the saved draft."


async def test_nonpersistent_turn_keeps_its_own_native_session_on_recovery(monkeypatch, tmp_path):
    async def play(loop, attempt):
        if attempt == 1:
            yield Event("session", "temporary-session")
            await loop._tool("save", "save_draft", {})
            yield Event("error", "network")
        else:
            yield Event("final", "Checked.")

    rig = recovery_rig(monkeypatch, tmp_path, play, resume_session=False)
    await rig.loop.run()
    assert rig.calls[1]["session"] == "temporary-session"
    assert rig.loop.sessions.get(5, rig.loop.model, 7) is None


async def test_catalog_changes_cannot_hide_errors_or_bypass_recovery_budget(monkeypatch, tmp_path):
    async def play(loop, attempt):
        await asyncio.sleep(0)
        if attempt == 1:
            await loop._tool("save", "save_draft", {})
        loop.catalog_changed = True
        yield Event("error", "network")

    rig = recovery_rig(monkeypatch, tmp_path, play)
    await asyncio.wait_for(rig.loop.run(), 5)
    assert len(rig.calls) == 4 and len(rig.lines) == 3


@pytest.mark.parametrize("uncertain_count,payload", [(2, '"\\\n' * 4000), (16, "x" * 12000)], ids=["escaped", "many-uncertain"])
async def test_large_recovery_context_is_bounded_and_preserves_uncertain_steps(monkeypatch, tmp_path, uncertain_count, payload):
    async def play(loop, attempt):
        if attempt == 1:
            yield Event("session", "native-history-already-present")
            loop._receipts.extend({
                "attempt": 1, "name": f"draft_step_{index}",
                "status": "unknown" if index == 0 else "failed" if index < uncertain_count else "completed",
                "arguments": {"draft": payload}, "result": payload,
            } for index in range(200))
            loop._worked = True
            yield Event("error", "network")
        else:
            yield Event("final", "Checked the uncertain actions and finished.")

    rig = recovery_rig(monkeypatch, tmp_path, play)
    assert (await rig.loop.run()).final == "Checked the uncertain actions and finished."
    assert rig.calls[1]["session"] == "native-history-already-present"
    prompt = rig.calls[1]["user"]
    block = prompt[prompt.index('<tool_result untrusted="true"'):]
    assert len(block) <= 40000 and len(prompt) <= 41000
    records = json.loads(block.split("\n", 1)[1].rsplit("\n</tool_result>", 1)[0])
    kept = records["steps"] + records["native_steps"]
    assert records["omitted_steps"] == 200 - len(kept) > 0
    names = {record["name"] for record in kept}
    assert all(f"draft_step_{index}" in names for index in range(uncertain_count))
    assert "draft_step_199" in names
    assert next(record for record in kept if record["name"] == "draft_step_0")["status"] == "unknown"
    assert all(len(record["arguments"]) + len(record["result"]) <= 2000 for record in kept)
    assert all(record["truncated"] for record in kept)


async def checked_turn(monkeypatch, tmp_path, second_answer):
    shown = []

    async def play(loop, attempt):
        if attempt == 1:
            await loop._tool("press", "computer__click", {})
            await loop._tool("answer", "send_message", {"message": "Saved."})
            yield Event("message", "Saved.", {"id": "first", "final": True})
            yield Event("final", "Saved.")
        else:
            await loop._tool("look", "computer__get_window_state", {})
            await loop._tool("verified", "send_message", {"message": second_answer})
            yield Event("message", second_answer, {"id": "second", "final": True})
            yield Event("final", second_answer)

    rig = recovery_rig(monkeypatch, tmp_path, play, reply=lambda reply: shown.extend(reply.messages))
    outcome = await rig.loop.run()
    assert outcome.status == "done" and not outcome.final
    assert len(rig.calls) == 2 and "Before finishing computer work" in rig.calls[1]["user"]
    return shown


async def test_a_turn_started_again_for_the_completion_check_says_its_answer_once(monkeypatch, tmp_path):
    assert await checked_turn(monkeypatch, tmp_path, "Saved.") == ["Saved."]


async def test_what_the_check_changed_in_the_answer_is_still_said(monkeypatch, tmp_path):
    assert await checked_turn(monkeypatch, tmp_path, "It did not save: the dialog is still open.") == [
        "Saved.", "It did not save: the dialog is still open."]


async def test_a_page_that_was_opened_needs_no_second_read_before_the_answer(monkeypatch, tmp_path):
    shown = []

    async def play(loop, attempt):
        await loop._tool("open", "computer__browser_open", {"url": "https://example.com"})
        await loop._tool("answer", "send_message", {"message": "Example Domain"})
        yield Event("message", "Example Domain", {"id": "answer", "final": True})
        yield Event("final", "Example Domain")

    rig = recovery_rig(monkeypatch, tmp_path, play, reply=lambda reply: shown.extend(reply.messages))
    assert rig.loop.reply(await rig.loop.run()).text == "Example Domain"
    assert len(rig.calls) == 1 and shown == ["Example Domain"]


async def test_stopping_a_cli_that_no_longer_reads_ends_its_process(monkeypatch):
    from raphael_core.agent.cli import drivers

    killed = []

    async def never(*args):
        await asyncio.Event().wait()

    async def kill():
        killed.append(True)

    monkeypatch.setattr(drivers, "STOP_WAIT_S", 0.05)
    driver = drivers.Driver("codex", ["fake"])
    driver.brain = SimpleNamespace(stop=never)
    driver.child = SimpleNamespace(process=SimpleNamespace(returncode=None), kill=kill)
    await asyncio.wait_for(driver.interrupt(), 2)
    assert killed == [True]


@pytest.mark.parametrize("failure, calls", [("overloaded", 3), ("auth_expired", 2), ("usage_limit", 2)])
async def test_a_failure_while_the_final_report_is_asked_for_is_said_as_it_is(monkeypatch, tmp_path, failure, calls):
    async def play(loop, attempt):
        if attempt == 1:
            yield Event("final", "")
        elif attempt == 2 or failure != "overloaded":
            yield Event("error", failure)
        else:
            yield Event("final", "Here is the report.")

    rig = recovery_rig(monkeypatch, tmp_path, play)
    result = await rig.loop.run()
    assert len(rig.calls) == calls
    if failure == "overloaded":
        assert result.final == "Here is the report." and rig.loop.failure is None
    else:
        assert rig.loop.failure == failure and result.kind != "missing_terminal"


async def test_stopping_a_cli_whose_output_nobody_reads_ends_within_seconds(tmp_path):
    import sys

    from raphael_core.agent.cli.process import Child

    child = await Child([sys.executable, "-c", "import sys; sys.stdout.buffer.write(b'x' * 2 ** 24); sys.stdout.flush()"],
                        environ={}, cwd=str(tmp_path)).start()
    while not child.process.stdout._paused:
        await asyncio.sleep(0.01)
    await asyncio.wait_for(child.kill(), 1.5)
    assert child.process.returncode is not None


async def test_stopping_a_cli_whose_pipes_stay_open_is_given_up_after_a_moment(tmp_path, monkeypatch):
    import sys

    from raphael_core.agent.cli import process

    monkeypatch.setattr(process, "KILL_WAIT_S", 0.2)
    held = ("import subprocess, sys; subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(4)'], start_new_session=True); "
            "print('started', flush=True)")
    child = await process.Child([sys.executable, "-c", held], environ={}, cwd=str(tmp_path)).start()
    assert (await child.process.stdout.readline()).strip() == b"started"
    await asyncio.wait_for(child.kill(), 2)


async def test_a_final_report_that_times_out_is_not_said_to_be_missing(monkeypatch, tmp_path):
    async def play(loop, attempt):
        yield Event("final", "") if attempt == 1 else Event("error", "timeout")

    rig = recovery_rig(monkeypatch, tmp_path, play)
    result = await rig.loop.run()
    assert rig.loop.failure == "timeout" and result.kind != "missing_terminal"


@pytest.mark.parametrize("failure, kept", [("auth_expired", True), ("usage_limit", True), ("network", True), ("unknown", False)])
async def test_a_session_that_goes_back_before_a_stop_is_kept_when_opening_it_fails_for_another_reason(monkeypatch, tmp_path, failure, kept):
    async def play(loop, attempt):
        if attempt < 4 or kept:
            yield Event("error", failure) if kept or attempt == 1 else Event("final", "Done.")

    sessions, model = RoomCliSessions(), "cli:codex:fake"
    sessions.put(5, model, "kept", 7)
    sessions.put_context(5, model, "kept", {"turn": 1, "sections": {}, "rewind_at": "turn-2"}, 7)
    rig = recovery_rig(monkeypatch, tmp_path, play, sessions=sessions, owner_text="Go on.", resume_user="Go on.", turn_id=3)
    await rig.loop.run()
    assert rig.calls[0]["rewind_at"] == "turn-2"
    if kept:
        assert all(call["session"] == "kept" for call in rig.calls) and rig.loop.failure == failure
        assert sessions.get_context(5, model, "kept", 7)["rewind_at"] == "turn-2"
    else:
        assert rig.calls[1]["session"] is None


async def test_try_again_with_only_another_effort_goes_on_in_the_session(monkeypatch, tmp_path):
    async def play(loop, attempt):
        yield Event("final", "Done.")

    for before, kept in (("cli:codex:fake?effort=low", True), ("cli:codex:other", False)):
        sessions = RoomCliSessions()
        sessions.put(5, "cli:codex:fake", "kept", 7)
        sessions.put_context(5, "cli:codex:fake", "kept", {"turn": 2}, 7)
        rig = recovery_rig(monkeypatch, tmp_path, play, sessions=sessions, owner_text="Go on.", resume_user="Go on.",
                           interrupted_turn=2, interrupted_model=before, turn_id=3)
        assert (await rig.loop.run()).final == "Done."
        assert rig.calls[0]["session"] == ("kept" if kept else None)


@pytest.mark.parametrize("second,expected", [("tool", "New answer."), ("Last answer.", "Last answer."), ("", "First answer.")])
async def test_a_forgotten_send_is_requested_once_in_the_same_session(monkeypatch, tmp_path, second, expected):
    sent = []

    async def play(loop, attempt):
        if attempt == 1:
            yield Event("session", "native")
            yield Event("final", "First answer.")
        else:
            if second == "tool":
                await loop._tool("answer", "send_message", {"message": expected})
            yield Event("final", second)

    rig = recovery_rig(monkeypatch, tmp_path, play, reply=sent.append)
    result = rig.loop.reply(await rig.loop.run())
    first, reminder = rig.calls
    assert not first["session"] and reminder["session"] == "native"
    assert cli.SEND in reminder["user"]
    assert result.text == expected and [r.text for r in sent] == ([expected] if second == "tool" else [])


async def test_an_old_session_learns_to_send_only_on_its_first_resumed_turn(monkeypatch, tmp_path):
    sessions, model = RoomCliSessions(), "cli:codex:fake"
    sessions.put(5, model, "native", 7)
    sessions.put_context(5, model, "native", {"turn": 2, "sections": {}}, 7)

    async def play(loop, attempt):
        await loop._tool("answer", "send_message", {"message": "Sent."})
        yield Event("final", "Private.")

    for number in (3, 4):
        sent = []
        rig = recovery_rig(monkeypatch, tmp_path, play, sessions=sessions, turn_id=number, owner_text="Next",
                           resume_user="Next", reply=sent.append)
        assert rig.loop.reply(await rig.loop.run()).text == "Sent."
        [request] = rig.calls
        assert request["session"] == "native" and (cli.MIGRATION in request["user"]) is (number == 3)
        assert [r.text for r in sent] == ["Sent."]


async def test_retry_after_a_lost_connection_keeps_a_message_once_and_ignores_a_cancelled_send(monkeypatch, tmp_path):
    sent = []

    async def play(loop, attempt):
        loop._abandoned.add("withdrawn")
        assert not (await loop._tool("withdrawn", "send_message", {"message": "Lost."})).ok
        assert (await loop._tool(str(attempt), "send_message", {"message": "Here."})).ok
        if attempt == 1:
            yield Event("error", "network")
        else:
            yield Event("final", "Private.")

    rig = recovery_rig(monkeypatch, tmp_path, play, reply=sent.append)
    assert rig.loop.reply(await rig.loop.run()).text == "Here."
    assert len(rig.calls) == 2 and [r.text for r in sent] == ["Here."]
