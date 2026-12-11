import json
import sys
from types import SimpleNamespace

import pytest

from raphael_core.agent.cli import compact as compacting
from raphael_core.agent.cli import loop as cli_loop
from raphael_core.agent.cli.context import (OWNER_WORDS_TOKENS, context_tokens, fresh_user, line_hashes, resumed_user,
                                            section_delta, should_compact)
from raphael_core.agent.public_events import COMPACTED_EVENT
from raphael_core.brain.windows import DEFAULT_WINDOW, effective_window, fresh_budget, threshold_tokens
from raphael_core.memory.compression import FRESH_CONTEXT_CHARS
from raphael_core.memory.terms import estimate_tokens
from raphael_core.agent.cli.discovery import CliBrains
from raphael_core.agent.cli.drivers import Driver, Event
from raphael_core.agent.cli.loop import CliLoop, RECOVER, Sessions
from raphael_core.background.cli import RoomCliSessions
from raphael_core.worker.guards import wrap_untrusted

from agent.test_cli_recovery import recovery_rig


async def recorded_error_packets(driver, **kwargs):
    if driver.name == "claude":
        packet = {"type": "assistant", "isApiErrorMessage": True, "message": {"model": "<synthetic>",
            "content": [{"type": "text", "text": "Prompt is too long"}]}}
    elif driver.name == "gemini":
        packet = {"event": "step_update", "step_update": {"step_type": "agent_response", "state": "ERROR",
            "text": "Prompt is too long"}}
    else:
        packet = {"method": "item/completed", "params": {"item": {"type": "agentMessage", "status": "failed",
            "text": "Prompt is too long"}}}

    async def read():
        return packet

    async def send(_):
        pass

    driver._read = read
    driver.child = SimpleNamespace(process=None, stderr_tail=b"", send=send)
    stream = driver._claude() if driver.name == "claude" else driver._antigravity() if driver.name == "gemini" else driver._rpc(
        "Synthetic question", "Persona", "http://127.0.0.1:1/mcp", "fake", None, None)
    async for event in stream:
        yield event


def test_fresh_context_keeps_question_and_file_names_before_a_12k_tail():
    owner = "Compare these files. Do not edit any member."
    files = [SimpleNamespace(name="outline.pdf", mime="application/pdf"),
             SimpleNamespace(name="diagram.png", mime="image/png")]
    prompt = fresh_user(owner, files, ["Use the second version."], RECOVER, "Saved receipt 17.",
        turns=[(1, "Old context. " * 60_000), (2, "Most recent context.")],
        sections={"Memory": "tail" * 3000})
    assert prompt.startswith(f"<question>\n{owner}\n</question>")
    assert all(text in prompt for text in ("outline.pdf", "diagram.png", "Use the second version.",
                                          RECOVER, "Saved receipt 17.", "Most recent context.", "tail" * 3000))
    assert "Old context." not in prompt and estimate_tokens(prompt) <= fresh_budget(None)[1]


def test_fresh_context_never_silently_truncates_a_large_owner_request():
    window = 200_000
    prompt = fresh_user("x" * (FRESH_CONTEXT_CHARS + 1), (), (), RECOVER, "records", window=window)
    assert "x" * (FRESH_CONTEXT_CHARS + 1) in prompt
    with pytest.raises(ValueError, match="context_overflow"):
        fresh_user("x" * 4 * threshold_tokens(window), (), (), RECOVER, "records", window=window)
    assert "x" * 500_000 in fresh_user("x" * 500_000, (), (), RECOVER, "records", window=window)
    with pytest.raises(ValueError, match="context_overflow"):
        fresh_user("x" * 500_000, (), (), RECOVER, "records", window=window, reserve=20_000)


def test_every_cli_model_starts_from_the_one_default_window_before_it_reports_its_own():
    window = effective_window("cli:codex:gpt-unlisted")
    assert window == effective_window("cli:claude:unlisted") == DEFAULT_WINDOW
    document = "Step. " * 8_000
    assert document in fresh_user(document, (), (), RECOVER, "records", window=window, reserve=40_000)
    with pytest.raises(ValueError, match="context_overflow"):
        fresh_user(document, (), (), RECOVER, "records", window=64_000, reserve=40_000)


async def test_a_codex_members_first_turn_after_a_start_reaches_codex_with_a_long_skill(monkeypatch, tmp_path):
    async def play(loop, attempt):
        yield Event("final", "Done with the skill.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="codex")
    request = "/weekly-report this week\n\n" + "Follow this step of the skill. " * 1000
    rig.loop.system = "Keep the owner's scope. " * 1250
    rig.loop.user = rig.loop.owner_text = request
    result = await rig.loop.run()
    assert result.final == "Done with the skill." and rig.loop.failure is None
    assert len(rig.calls) == 1 and request in rig.calls[0]["user"]


async def test_a_brain_whose_window_is_unknown_is_asked_and_never_refused_on_a_guess(monkeypatch, tmp_path):
    async def play(loop, attempt):
        yield Event("final", "Done.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="gemini")
    request = "/weekly-report this week\n\n" + "Follow this step of the skill. " * 1500
    rig.loop.system = "Keep the owner's scope. " * 1250
    rig.loop.user = rig.loop.owner_text = request
    result = await rig.loop.run()
    assert result.final == "Done." and rig.loop.failure is None
    assert len(rig.calls) == 1 and request in rig.calls[0]["user"]
    with pytest.raises(ValueError, match="context_overflow"):
        fresh_user(request, (), (), RECOVER, "records", window=8_000)


def test_the_fresh_budget_grows_with_the_models_window_and_leaves_room_for_the_turn():
    small, large = fresh_budget(50_000), fresh_budget(1_000_000)
    assert small[0] < large[0] and small[1] < large[1]
    assert fresh_budget(None) == fresh_budget(DEFAULT_WINDOW)
    assert small == (threshold_tokens(50_000), threshold_tokens(50_000) // 2)
    assert fresh_budget(50_000, reserve=10_000)[0] == small[0] - 10_000
    turns = [(number, f"turn {number} " + "w" * 9_000) for number in range(1, 41)]
    kept = [estimate_tokens(fresh_user("Q", (), (), RECOVER, "r", turns=turns, window=window)) for window in (50_000, 200_000)]
    assert kept[0] < kept[1] <= fresh_budget(200_000)[1] and kept[0] <= small[1]


def test_a_fresh_context_keeps_memory_and_summary_before_recent_turns_and_trims_the_oldest_turns():
    turns = [(number, f"[turn {number}] " + "t" * 3_000) for number in range(1, 31)]
    prompt = fresh_user("Current request", (), (), RECOVER, "records", turns=turns, summary="SUMMARY " * 500,
                        sections={"Team": "TEAM ROSTER", "Memory": "MEMORY SNAPSHOT"}, window=20_000)
    assert prompt.startswith("<question>\nCurrent request\n</question>")
    assert "SUMMARY " * 500 in prompt and "TEAM ROSTER" in prompt and "MEMORY SNAPSHOT" in prompt
    shown = [number for number in range(1, 31) if f"[turn {number}]" in prompt]
    assert 0 < len(shown) < 30 and shown == list(range(31 - len(shown), 31))
    assert estimate_tokens(prompt) <= fresh_budget(20_000)[1]
    assert prompt.index("MEMORY SNAPSHOT") < prompt.index("SUMMARY") < prompt.index(f"[turn {shown[0]}]")


def test_the_owners_own_words_outlive_the_turns_that_do_not_fit():
    turns = [(number, f"owner: said <{number:02}>\nRaphael: " + "r" * 2_000) for number in range(1, 21)]
    words = [(number, f"owner: said <{number:02}>") for number in range(1, 21)]
    prompt = fresh_user("Q", (), (), RECOVER, "r", turns=turns, owner_words=words, window=12_000)
    assert "The owner's own recent words" in prompt
    whole = [number for number in range(1, 21) if f"<{number:02}>\nRaphael:" in prompt]
    assert 0 < len(whole) < 20
    assert all(prompt.count(f"<{number:02}>") == 1 for number in range(1, 21))
    capped = fresh_user("Q", (), (), RECOVER, "r", owner_words=[(n, "o" * 1_000) for n in range(1, 200)], window=1_000_000)
    assert 0 < capped.count("o" * 1_000) <= OWNER_WORDS_TOKENS // 250


def test_the_summary_is_not_dropped_behind_recent_turns_and_each_part_is_whole():
    turns = [(number, "t" * 9_000) for number in range(1, 9)]
    prompt = fresh_user("Q", (), (), RECOVER, "r", turns=turns, summary="S" * 3_000, window=20_000)
    assert "S" * 3_000 in prompt and prompt.count("t" * 9_000) < 8
    assert all(part == "t" * 9_000 for part in prompt.split("\n\n") if part.startswith("t"))


def test_compacted_context_respects_the_token_budget_with_complete_request():
    prompt = fresh_user("Keep this request", (), (), RECOVER, "records",
        turns=[(1, "\u754c" * 4000), (2, "Recent context")], window=4_000)
    assert "Keep this request" in prompt and "Recent context" in prompt and "\u754c" not in prompt
    assert estimate_tokens(prompt) <= fresh_budget(4_000)[1]


def test_context_diffs_include_deletions_and_new_lines_without_old_roster():
    old = "First member\nRemoved member\nUnchanged member"
    diff = section_delta("Team", "Renamed member\nUnchanged member", line_hashes(old))
    assert "[0:2]" in diff and "Renamed member" in diff
    assert "Removed member" not in diff and "Unchanged member" not in diff
    assert section_delta("Team", old, line_hashes(old)) == ""


def test_resumed_context_includes_only_unseen_turns_and_changed_memory():
    prompt = resumed_user("Current question", {"Memory": "New memory"},
        [(3, "Already delivered"), (4, "New owner turn and answer")],
        {"turn": 3, "sections": {"Memory": line_hashes("Old memory")}})
    assert "Already delivered" not in prompt and "New owner turn and answer" in prompt
    assert "New memory" in prompt and "Old memory" not in prompt


async def test_a_resumed_cli_session_receives_a_new_exchange_note(monkeypatch, tmp_path):
    async def play(loop, attempt):
        yield Event("session", "native-session")
        yield Event("final", "I will remember the answer.")

    exchange_note = "(Between assistants)\nrequesting assistant: Weather?\nresponding assistant: Rain tomorrow."
    rig = recovery_rig(monkeypatch, tmp_path, play, brain="claude", owner_text="Remember the forecast.",
        resume_user="<question>Remember the forecast.</question>", context_turns=[(6, exchange_note)], turn_id=7)
    rig.loop.sessions.put(5, rig.loop.model, "native-session", 7)
    rig.loop.sessions.put_context(5, rig.loop.model, "native-session",
        {"turn": 5, "sections": {}, "tokens": 1000, "estimated_tokens": 0, "window": 100000}, 7)

    await rig.loop.run()

    assert rig.calls[0]["session"] == "native-session"
    assert "Rain tomorrow." in rig.calls[0]["user"]


@pytest.mark.parametrize("brain", ["claude", "codex", "gemini"])
@pytest.mark.parametrize("fails_again", [False, True])
async def test_overflow_keeps_explicit_owner_request_after_action(monkeypatch, tmp_path, brain, fails_again):
    published = []

    async def play(loop, attempt):
        if attempt == 1:
            await loop._tool("save", "save_draft", {})
        if attempt == 1 or fails_again:
            yield Event("error", "context_overflow")
        else:
            yield Event("final", "Compared the files.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain=brain, reply=published.append,
        owner_text="Compare outline.pdf; do not edit the team.",
        attachments=[SimpleNamespace(name="outline.pdf", mime="application/pdf", is_image=False)])
    rig.loop.sessions.put(5, rig.loop.model, "old", 7)
    rig.loop.user = "<question>Compare outline.pdf; do not edit the team.</question>" + "z" * 12000
    result = await rig.loop.run()
    assert len(rig.calls) == 2 and len(rig.effects) == 1
    assert rig.calls[0]["session"] == "old" and rig.calls[1]["session"] is None
    assert "<question>\nCompare outline.pdf; do not edit the team.\n</question>" in rig.calls[1]["user"]
    assert '"name": "outline.pdf"' in rig.calls[1]["user"]
    assert "Saved receipt 17" in rig.calls[1]["user"]
    assert not any("Prompt is too long" in reply.text for reply in published)
    if fails_again:
        assert not published and rig.loop.failure == "context_overflow"
        assert "Prompt is too long" not in result.final
    else:
        assert [reply.text for reply in published] == ["Compared the files."]


@pytest.mark.parametrize("brain", ["claude", "codex", "gemini"])
async def test_sixty_native_turns_submit_flat_deltas_and_fresh_gets_full_context(monkeypatch, tmp_path, brain):
    sessions = RoomCliSessions()
    calls = []

    class FakeDriver:
        def __init__(self, *args, **kwargs):
            pass

        async def run(self, **kwargs):
            calls.append(kwargs)
            yield Event("session", "same-native-session")
            yield Event("usage", data={"input_tokens": 1000, "context_window": 1000000})
            yield Event("final", "Complete.")

        async def interrupt(self):
            pass

    monkeypatch.setattr("raphael_core.agent.cli.loop.Driver", FakeDriver)
    history = []
    for index in range(60):
        current = f"<question>Request {index:02d}</question>"
        full = "\n".join(text for _, text in history) + "\n" + current
        loop = CliLoop(brains=SimpleNamespace(environ={}, home=tmp_path, command=lambda _: ["fake"],
            available=lambda *args, **kwargs: True), sessions=sessions, member_id=5, conversation_id=7,
            model=f"cli:{brain}:fake", ledger=SimpleNamespace(add=lambda **kwargs: None), language="en", plain=True,
            system="Persona", user=full, owner_text=f"Request {index:02d}", resume_user=current,
            context_turns=history[:], turn_id=index + 1, context_sections={"Team": "Team snapshot", "Memory": "Memory snapshot"},
            tools=[], progress=lambda _: None, thinking=lambda _: None, event=lambda _: None, execute=None)
        assert (await loop.run()).final == "Complete."
        history.append((index + 1, f"Earlier question {index:02d} and its answer. " + "h" * 200))
    assert calls[0]["session"] is None
    assert all(call["session"] == "same-native-session" for call in calls[1:])
    assert len({len(call["user"]) for call in calls[1:]}) == 1
    assert all("Earlier question" not in call["user"] for call in calls[1:])
    assert all("Team snapshot" not in call["user"] and "Memory snapshot" not in call["user"] for call in calls[1:])
    sessions.forget(5, f"cli:{brain}:fake", 7)
    loop.task = None
    loop._session = None
    loop._context_state = {}
    loop.user = full
    loop.owner_input.closed = False
    await loop.run()
    assert calls[-1]["session"] is None
    assert "Earlier question 00" in calls[-1]["user"] and "Earlier question 58" in calls[-1]["user"]


async def test_a_cli_is_told_the_apps_limit_so_it_compacts_there_within_a_turn(monkeypatch, tmp_path):
    from raphael_core.brain.windows import threshold_tokens
    sessions = RoomCliSessions()
    calls = []

    class FakeDriver:
        def __init__(self, *args, **kwargs):
            pass

        async def run(self, **kwargs):
            calls.append(kwargs)
            yield Event("session", "same-native-session")
            yield Event("usage", data={"input_tokens": 1000, "context_window": 1_000_000})
            yield Event("final", "Complete.")

        async def interrupt(self):
            pass

    monkeypatch.setattr("raphael_core.agent.cli.loop.Driver", FakeDriver)
    for index in range(2):
        current = f"<question>Request {index}</question>"
        loop = CliLoop(brains=SimpleNamespace(environ={}, home=tmp_path, command=lambda _: ["fake"],
            available=lambda *args, **kwargs: True), sessions=sessions, member_id=5, conversation_id=7,
            model="cli:claude:fake", ledger=SimpleNamespace(add=lambda **kwargs: None), language="en", plain=True,
            system="Persona", user=current, owner_text=f"Request {index}", resume_user=current,
            context_turns=[], turn_id=index + 1, context_sections={}, tools=[], progress=lambda _: None,
            thinking=lambda _: None, event=lambda _: None, execute=None)
        assert (await loop.run()).final == "Complete."
    assert "compact_at" not in calls[0]
    assert calls[1]["compact_at"] == threshold_tokens(1_000_000) == 495_904


def near_limit_rig(monkeypatch, tmp_path, brain, tokens, native, **options):
    async def play(loop, attempt):
        yield Event("session", loop._session or "new-session")
        yield Event("final", "Done.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain=brain, owner_text="Keep this request.",
        resume_user="<question>Keep this request.</question>", context_turns=[(4, "Most recent task.")], turn_id=5, **options)
    sessions = rig.loop.sessions
    sessions.put(5, rig.loop.model, "full-session", 7)
    sessions.put_context(5, rig.loop.model, "full-session", {"turn": 4, "tokens": tokens, "window": 10000}, 7)
    sent = []

    async def run(driver, **kwargs):
        sent.append({key: kwargs[key] for key in ("user", "session", "compact", "no_tools")})
        for event in native:
            yield event
    monkeypatch.setattr(compacting.Driver, "run", run)
    return rig, sessions, sent


@pytest.mark.parametrize("brain", ["gemini", "cursor", "copilot"])
@pytest.mark.parametrize("tokens", [7800, 9600])
async def test_measured_near_limit_compacts_before_starting_provider(monkeypatch, tmp_path, brain, tokens):
    folded = []

    async def refold():
        folded.append(list(rig.events))
        return {"context_summary": "Everything before the recent task.", "context_summary_through": 3,
                "context_turns": [(4, "Most recent task.")], "context_owner_words": ()}

    rig, sessions, sent = near_limit_rig(monkeypatch, tmp_path, brain, tokens, [], refold=refold)
    await rig.loop.run()
    assert sent == [] and len(rig.calls) == 1 and rig.calls[0]["session"] is None and rig.events == [COMPACTED_EVENT]
    assert folded == [[]] and rig.lines[0] == "Compacting the conversation"
    assert "Keep this request." in rig.calls[0]["user"] and "Most recent task." in rig.calls[0]["user"]
    assert "Everything before the recent task." in rig.calls[0]["user"]
    assert sessions.get_context(5, rig.loop.model, "new-session", 7)["window"] == 10000


@pytest.mark.parametrize(("reported", "saved"), [({}, None), ({"context_window": 200_000}, 200_000)])
async def test_a_conversation_keeps_only_a_window_its_cli_reported_never_one_it_was_given(monkeypatch, tmp_path, reported, saved):
    monkeypatch.setattr(cli_loop, "known_window", lambda model: 64_000)

    async def play(loop, attempt):
        yield Event("session", "kept-session")
        yield Event("usage", data={"input_tokens": 1200, **reported})
        yield Event("final", "Done.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="gemini", owner_text="Keep this request.",
        resume_user="<question>Keep this request.</question>", context_turns=[(4, "Most recent task.")], turn_id=5)
    rig.loop.sessions.put(5, rig.loop.model, "kept-session", 7)
    rig.loop.sessions.put_context(5, rig.loop.model, "kept-session", {"turn": 4, "tokens": 100}, 7)
    await rig.loop.run()
    assert rig.loop._context_window == 64_000
    assert rig.loop.sessions.get_context(5, rig.loop.model, "kept-session", 7).get("window") == saved


@pytest.mark.parametrize("brain", ["claude", "codex"])
@pytest.mark.parametrize("tokens", [threshold_tokens(10000), 7800, 9600])
async def test_a_cli_that_summarizes_itself_does_it_at_the_one_threshold_and_keeps_its_session(monkeypatch, tmp_path, brain, tokens):
    rig, sessions, sent = near_limit_rig(monkeypatch, tmp_path, brain, tokens, [
        Event("compacted", data={"post_tokens": 900}), Event("final", "")])
    await rig.loop.run()
    assert sent == [{"user": "/compact", "session": "full-session", "compact": True, "no_tools": True}]
    assert len(rig.calls) == 1 and rig.calls[0]["session"] == "full-session" and rig.events == [COMPACTED_EVENT]
    assert "Most recent task." not in rig.calls[0]["user"]
    assert sessions.get(5, rig.loop.model, 7) == "full-session"
    assert sessions.get_context(5, rig.loop.model, "full-session", 7)["tokens"] < threshold_tokens(10000)


@pytest.mark.parametrize("brain", ["claude", "codex"])
async def test_a_cli_under_the_threshold_is_not_asked_to_summarize(monkeypatch, tmp_path, brain):
    rig, sessions, sent = near_limit_rig(monkeypatch, tmp_path, brain, threshold_tokens(10000) - 1000, [])
    await rig.loop.run()
    assert sent == [] and rig.events == [] and rig.calls[0]["session"] == "full-session"


@pytest.mark.parametrize("brain", ["claude", "codex"])
@pytest.mark.parametrize("native", [
    [Event("error", "cli_stopped", {"reason": "CLI process ended before completion"})], [Event("final", "")]])
async def test_a_cli_that_cannot_summarize_its_session_starts_a_new_one_once_with_one_line(monkeypatch, tmp_path, brain, native):
    rig, sessions, sent = near_limit_rig(monkeypatch, tmp_path, brain, 7800, native)
    await rig.loop.run()
    assert len(sent) == 1 and len(rig.calls) == 1 and rig.calls[0]["session"] is None and rig.events == [COMPACTED_EVENT]
    assert "Keep this request." in rig.calls[0]["user"] and "Most recent task." in rig.calls[0]["user"]
    assert sessions.get(5, rig.loop.model, 7) == "new-session"
    assert sessions.get_context(5, rig.loop.model, "new-session", 7)["window"] == 10000


@pytest.mark.parametrize("brain", ["claude", "codex"])
async def test_a_cli_that_summarizes_its_own_conversation_leaves_one_line_and_keeps_its_session(monkeypatch, tmp_path, brain):
    async def play(loop, attempt):
        yield Event("session", "same-session")
        yield Event("compacted", data={"trigger": "auto", "pre_tokens": 180_000})
        yield Event("final", "Done.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain=brain, owner_text="Keep going.", turn_id=5)
    assert (await rig.loop.run()).final == "Done."
    assert rig.events == [COMPACTED_EVENT] and rig.loop._session == "same-session"


async def test_each_driver_reads_the_summary_its_cli_made_and_not_a_sub_agents(tmp_path):
    claude = Driver("claude", ["fake"])
    packets = iter([{"type": "system", "subtype": "compact_boundary", "session_id": "s", "parent_tool_use_id": "tool-1",
                     "compact_metadata": {"trigger": "auto", "pre_tokens": 90_000}},
                    {"type": "system", "subtype": "compact_boundary", "session_id": "s",
                     "compact_metadata": {"trigger": "auto", "pre_tokens": 180_000}},
                    {"type": "result", "subtype": "success", "result": "Done.", "session_id": "s"}])

    async def read():
        return next(packets)

    claude._read = read
    seen = []
    async for event in claude._claude():
        seen.append(event)
        if event.kind == "final":
            break
    assert [event.data for event in seen if event.kind == "compacted"] == [{"trigger": "auto", "pre_tokens": 180_000}]

    script = tmp_path / "codex.py"
    script.write_text("""import json, sys
def send(value): print(json.dumps(value), flush=True)
for line in sys.stdin:
    packet = json.loads(line)
    if packet.get('method') == 'initialize': send({'id': packet['id'], 'result': {}})
    elif packet.get('method') in ('thread/start', 'thread/resume'): send({'id': packet['id'], 'result': {'thread': {'id': 'kept'}}})
    elif packet.get('method') == 'turn/start':
        send({'method': 'turn/started', 'params': {'turn': {'id': 't'}}})
        send({'method': 'item/started', 'params': {'item': {'type': 'contextCompaction', 'id': 'c'}}})
        send({'method': 'item/completed', 'params': {'item': {'type': 'contextCompaction', 'id': 'c'}}})
        send({'method': 'item/completed', 'params': {'item': {'type': 'agentMessage', 'text': 'Finished'}}})
        send({'method': 'turn/completed', 'params': {'turn': {'status': 'completed'}}})
        break
""", encoding="utf-8")
    events = [event async for event in Driver("codex", [sys.executable, str(script)]).run(
        user="Count", system="Fake", endpoint="http://127.0.0.1:1/mcp", token="fake", permission=None)]
    assert [event.kind for event in events].count("compacted") == 1


def test_the_cli_reset_counts_tokens_not_bytes():
    at = int((200_000 - 8_192) * .75)
    assert not should_compact({"window": 200_000}, "", "界" * (at - 1))
    assert should_compact({"window": 200_000}, "", "界" * at)
    assert not should_compact({"window": 200_000}, "", "word " * ((at - 1) * 4 // 5))


def tool_call(identifier, name, arguments, result, *, ok=True):
    return [{"role": "assistant", "content": None, "tool_calls": [{"id": identifier, "type": "function",
             "function": {"name": name, "arguments": json.dumps(arguments)}}]},
            {"role": "tool", "tool_call_id": identifier, "content": wrap_untrusted(name, result, ok=ok)}]


@pytest.mark.parametrize("brain", ["claude", "codex", "gemini"])
async def test_an_over_budget_continuation_starts_afresh_with_the_owners_answer_first(monkeypatch, tmp_path, brain):
    earlier = [message for index in range(10)
               for message in tool_call(f"look-{index}", "find_app", {"query": "q" * 1500}, "e" * 1500, ok=False)]
    earlier += tool_call("ask", "ask_owner", {"question": "Which day?"}, json.dumps({"answer": "Wednesday after lunch"}))

    async def play(loop, attempt):
        yield Event("final", "Tuesday confirmed.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain=brain, owner_text="Arrange a visit.", tool_conversation=earlier)
    assert "Previous tool conversation" in rig.loop.user and "Wednesday after lunch" in rig.loop.user
    rig.loop.user += "z" * 1_100_000
    assert (await rig.loop.run()).final == "Tuesday confirmed."
    [call] = rig.calls
    assert call["session"] is None and len(call["user"]) <= FRESH_CONTEXT_CHARS
    assert '"status": "answered"' in call["user"]
    assert call["user"].index("Wednesday after lunch") < call["user"].index("find_app")


async def test_a_fresh_session_keeps_a_long_request_the_summary_and_memory_inside_the_models_window(monkeypatch, tmp_path):
    async def play(loop, attempt):
        yield Event("final", "Done.")

    request = "Q" + "y" * 30_000
    turns = [(number, f"[turn {number}] " + "t" * 12_000) for number in range(1, 41)]
    rig = recovery_rig(monkeypatch, tmp_path, play, brain="claude", owner_text=request, context_turns=turns,
                       context_summary="SUMMARY of the earlier talk", context_sections={"Memory": "MEMORY SNAPSHOT"})
    rig.loop.user = rig.loop.user + "z" * 1_100_000
    result = await rig.loop.run()
    [call] = rig.calls
    assert result.final == "Done." and not rig.loop.failure and call["session"] is None
    assert request in call["user"] and "SUMMARY of the earlier talk" in call["user"] and "MEMORY SNAPSHOT" in call["user"]
    shown = [number for number in range(1, 41) if f"[turn {number}]" in call["user"]]
    assert 0 < len(shown) < 40 and shown[-1] == 40


async def test_a_new_claude_code_loop_sends_a_long_request_whole(monkeypatch, tmp_path):
    async def play(loop, attempt):
        yield Event("final", "Done.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain="claude", owner_text="Keep this request.")
    rig.loop.user = "<question>Keep this request.</question>" + "z" * 60_000
    await rig.loop.run()
    assert rig.calls[0]["user"] == rig.loop.user


async def test_the_window_a_cli_reported_sizes_its_next_loop(monkeypatch, tmp_path):
    calls = []

    class FakeDriver:
        def __init__(self, *args, **kwargs):
            pass

        async def run(self, **kwargs):
            calls.append(kwargs)
            yield Event("usage", data={"input_tokens": 10, "context_window": 1_000_000})
            yield Event("final", "Done.")

        async def interrupt(self):
            pass

    monkeypatch.setattr("raphael_core.agent.cli.loop.Driver", FakeDriver)
    brains = CliBrains(home=tmp_path, environ={}, commands={"gemini": ["fake"]})
    monkeypatch.setattr(brains, "available", lambda *args, **kwargs: True)
    long = "<question>Request</question>" + "z" * 1_100_000

    async def submitted(model):
        loop = CliLoop(brains=brains, sessions=RoomCliSessions(), member_id=5, conversation_id=7, model=model,
            ledger=SimpleNamespace(add=lambda **kwargs: None), language="en", plain=True, system="Persona", user=long,
            owner_text="Request", tools=[], progress=lambda _: None, thinking=lambda _: None, event=lambda _: None,
            execute=None)
        await loop.run()
        return calls[-1]["user"]

    assert await submitted("cli:gemini:fake") != long
    assert await submitted("cli:gemini:fake?effort=high") == long
    assert await submitted("cli:gemini:other") != long

    async def version(name, command):
        return {"version": "1.0"}

    monkeypatch.setattr(brains, "logged_in", lambda name: True)
    monkeypatch.setattr(brains, "_read_version", version)
    brains._models["gemini"] = [{"id": "cli:gemini:fake", "name": "Fake"}, {"id": "cli:gemini:unused", "name": "Unused"}]
    listed = {row["id"]: row.get("context_length") for row in (await brains._one("gemini"))["models"]}
    assert listed == {"cli:gemini:fake": 1_000_000, "cli:gemini:unused": None}


def test_native_context_state_survives_restart_and_is_scoped_and_deleted(conn):
    sessions = Sessions(conn)
    conversation = sessions.conversations.main(0)
    sessions.put(0, "cli:claude", "native", conversation)
    state = {"turn": 12, "sections": {"Memory": line_hashes("Synthetic memory")}, "tokens": 10}
    sessions.put_context(0, "cli:claude", "native", state, conversation)
    restarted = Sessions(conn)
    assert restarted.get_context(0, "cli:claude", "native", conversation) == state
    assert restarted.get_context(1, "cli:claude", "native", conversation) is None
    assert restarted.get_context(0, "cli:claude", "other", conversation) is None
    assert "Synthetic memory" not in conn.execute("SELECT state FROM agent_conversation_cli_contexts").fetchone()[0]
    restarted.forget(0, "cli:claude", conversation)
    assert not conn.execute("SELECT * FROM agent_conversation_cli_contexts").fetchall()


@pytest.mark.parametrize("flag", ["model", "isApiErrorMessage"])
async def test_recorded_claude_synthetic_packet_is_an_error_not_an_answer(monkeypatch, flag):
    assistant = {"type": "assistant", "message": {"role": "assistant", "model": "claude",
        "content": [{"type": "text", "text": "Prompt is too long"}], "stop_reason": "end_turn"}}
    if flag == "model":
        assistant["message"]["model"] = "<synthetic>"
    else:
        assistant[flag] = True
    packets = iter([assistant, {"type": "result", "is_error": True, "result": "Prompt is too long"}])
    driver = Driver("claude", ["unused"])

    async def read():
        return next(packets)

    monkeypatch.setattr(driver, "_read", read)
    events = [event async for event in driver._claude()]
    assert not any(event.kind in ("message", "text_delta", "final") for event in events)
    assert events[-1].kind == "error" and events[-1].text == "context_overflow"


@pytest.mark.parametrize("brain", ["claude", "codex", "gemini"])
async def test_later_failure_keeps_a_real_message_already_published(monkeypatch, tmp_path, brain):
    published = []

    async def play(loop, attempt):
        if attempt == 1:
            yield Event("text_delta", "A complete real reply.")
            yield Event("message", "A complete real reply.", {"final": True})
        assert [reply.text for reply in published] == ["A complete real reply."]
        yield Event("error", "context_overflow")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain=brain, reply=published.append)
    await rig.loop.run()
    assert [reply.text for reply in published] == ["A complete real reply."]
    assert rig.loop.failure == "context_overflow"


def test_context_usage_counts_cached_native_history():
    assert context_tokens({"input_tokens": 10, "cache_read_input_tokens": 80, "cache_creation_input_tokens": 20}) == 110
    assert context_tokens({"context_tokens": 500, "inputTokens": 20}) == 500


def test_the_context_in_use_wins_over_a_whole_turns_totals():
    assert context_tokens({"context_tokens": 48_962, "inputTokens": 900_000, "outputTokens": 6_000}) == 48_962


async def test_an_antigravity_turn_of_many_steps_measures_its_last_request():
    steps = [{"input_tokens": 37_233, "cache_read_tokens": 0, "output_tokens": 1_873, "thinking_tokens": 1_737},
             {"input_tokens": 3_151, "cache_read_tokens": 42_847, "output_tokens": 2_964, "thinking_tokens": 2_579}]
    packets = iter([{"event": "init", "conversation_id": "kept"},
                    *({"event": "step_update", "step_update": {"step_type": "agent_response", "state": "DONE",
                                                                "id": str(index), "text": "Step.", "usage": usage}}
                      for index, usage in enumerate(steps)),
                    {"event": "result", "result": {"conversation_id": "kept", "status": "SUCCESS", "response": "Step.",
                                                   "usage": {"input_tokens": 809_728, "cache_read_tokens": 42_847,
                                                             "output_tokens": 4_837, "thinking_tokens": 4_316}}}])
    driver = Driver("gemini", ["unused"])

    async def read():
        return next(packets)

    driver._read = read
    usage = [event.data async for event in driver._antigravity() if event.kind == "usage"][-1]
    assert context_tokens(usage) == 3_151 + 42_847 + 2_964
    assert should_compact({"tokens": context_tokens(usage), "window": 1_048_576}, "", "Next question.") is False


@pytest.mark.parametrize("brain", ["claude", "codex", "gemini"])
async def test_successful_messages_publish_once_as_they_complete(monkeypatch, tmp_path, brain):
    published = []

    async def play(loop, attempt):
        yield Event("message", "First answer.", {"id": "one", "final": True})
        yield Event("message", "Second answer.", {"id": "two", "final": True})
        assert [reply.text for reply in published] == ["First answer.", "Second answer."]
        yield Event("final", "Second answer.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain=brain, reply=published.append)
    await rig.loop.run()
    assert [reply.text for reply in published] == ["First answer.", "Second answer."]


@pytest.mark.parametrize("brain", ["codex", "gemini"])
async def test_other_native_drivers_filter_error_assistant_packets(monkeypatch, brain):
    driver = Driver(brain, ["unused"])
    if brain == "gemini":
        packet = {"event": "step_update", "step_update": {"step_type": "agent_response", "state": "ERROR",
            "text": "Prompt is too long"}}
        stream = driver._antigravity()
    else:
        packet = {"method": "item/completed", "params": {"item": {"type": "agentMessage",
            "status": "failed", "text": "Prompt is too long"}}}
        driver.child = SimpleNamespace(send=lambda _: None)

        async def send(_):
            pass

        driver.child.send = send
        stream = driver._rpc("Question", "Persona", "http://127.0.0.1:1", "fake", None, None)

    async def read():
        return packet

    monkeypatch.setattr(driver, "_read", read)
    events = [event async for event in stream]
    assert [event.kind for event in events] == ["error"]
    assert events[0].text == "context_overflow"
