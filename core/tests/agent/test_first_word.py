import asyncio
import dataclasses
import json

import httpx
import pytest

from raphael_core.agent import first_word, service
from raphael_core.agent.cli import loop as cli
from raphael_core.agent.cli.drivers import Event
from raphael_core.agent.history import _OPENINGS, AgentHistory

from .test_live_replies import bodies
from .test_narration import chat, typed
from .test_service import make_rig, until  # noqa: F401

OPENING = "I will read the clock first."
TASK = "Please work out when I should leave"
BRAINS = ["codex", "claude", "gemini"]


def progress(rig):
    return [row[0] for row in rig.conn.execute("SELECT text FROM agent_messages WHERE kind='progress' ORDER BY seq")]


def cli_brain(rig, monkeypatch, brain, run):
    rig.settings.set("agent_model", f"cli:{brain}:fake")
    monkeypatch.setattr(rig.service._cli_brains, "command", lambda name: ["fake"])
    monkeypatch.setattr(rig.service._cli_brains, "available", lambda *args, **kwargs: True)
    monkeypatch.setattr(cli.Driver, "run", run)


def said(text, index):
    return [Event("text_delta", text), Event("message", text, data={"id": f"said-{index}"})]


def tool(index):
    return [Event("tool_start", data={"id": str(index), "name": "local_time"}),
            Event("tool_end", data={"id": str(index), "ok": True})]


def final(text):
    return [Event("message", text, data={"id": "answer", "final": True}), Event("final", text)]


@pytest.mark.parametrize("brain", BRAINS)
async def test_the_first_plain_sentence_before_work_is_one_message_and_later_notes_stay_progress(make_rig, monkeypatch, brain):
    rig = make_rig()

    async def run(driver, **kwargs):
        for event in [*said(OPENING, 0), *tool(0), *said("Now the calendar.", 1), *tool(1), *final("Leave at nine.")]:
            yield event

    cli_brain(rig, monkeypatch, brain, run)
    await typed(rig, TASK)
    assert bodies(rig) == [OPENING, "Leave at nine."]
    assert any("Now the calendar." in line for line in progress(rig))
    assert not any(OPENING in line for line in progress(rig))


@pytest.mark.parametrize("brain", BRAINS)
async def test_an_opening_is_not_repeated_in_the_answer(make_rig, monkeypatch, brain):
    rig = make_rig()

    async def run(driver, **kwargs):
        for event in [*said(OPENING, 0), *tool(0), *final(f"{OPENING}\n<<<next message>>>\nLeave at nine.")]:
            yield event

    cli_brain(rig, monkeypatch, brain, run)
    await typed(rig, TASK)
    assert bodies(rig) == [OPENING, "Leave at nine."]


@pytest.mark.parametrize("text", ["I will read " + "a very long list of notes, " * 9, "- the clock\n- the calendar",
                                  "1. Read the clock", "| time | place |", "```\nls\n```", "First.\n\nThen second.",
                                  '{"looking": true}'])
def test_a_long_listed_or_coded_text_is_no_opening(text):
    assert not first_word.opening_line(text.strip())


async def test_a_listed_first_note_stays_progress(make_rig, monkeypatch):
    rig = make_rig()

    async def run(driver, **kwargs):
        for event in [*said("- the clock\n- the calendar", 0), *tool(0), *final("Leave at nine.")]:
            yield event

    cli_brain(rig, monkeypatch, "claude", run)
    await typed(rig, TASK)
    assert bodies(rig) == ["Leave at nine."] and progress(rig)


@pytest.mark.parametrize("content", [OPENING, json.dumps({"progress": OPENING}),
                                     json.dumps({"thinking": "Time first.", "progress": OPENING})])
async def test_an_api_models_first_note_is_a_message_once(make_rig, client, content):
    rig = make_rig()
    client.chats = [chat(content, ("local_time", {})), chat(json.dumps({"progress": "Now the calendar."}), ("local_time", {})),
                    chat("Leave at nine.")]
    await typed(rig, TASK)
    assert bodies(rig) == [OPENING, "Leave at nine."]
    assert not any(OPENING in line for line in progress(rig))
    assert any("Now the calendar." in line for line in progress(rig))


async def test_an_api_note_after_a_silent_first_call_stays_progress(make_rig, client):
    rig = make_rig()
    client.chats = [chat("", ("local_time", {})), chat(OPENING, ("local_time", {})), chat("Leave at nine.")]
    await typed(rig, TASK)
    assert bodies(rig) == ["Leave at nine."]


async def test_an_api_model_that_is_silent_shows_nothing_and_is_asked_nothing_else(make_rig, client):
    rig = make_rig()
    held = asyncio.Event()

    async def hold(**kwargs):
        await held.wait()
        return chat("Leave at nine.")

    client.chats = [hold]
    running = asyncio.create_task(typed(rig, TASK))
    await until(lambda: client.chat_calls)
    for _ in range(20):
        await asyncio.sleep(0)
    assert bodies(rig) == [] and progress(rig) == []
    held.set()
    await running
    assert bodies(rig) == ["Leave at nine."] and len(client.chat_calls) == 1 and not client.json_calls


async def test_a_cli_model_that_is_silent_shows_nothing_and_is_asked_nothing_else(make_rig, client, monkeypatch):
    rig = make_rig()
    started, held, runs = asyncio.Event(), asyncio.Event(), []

    async def run(driver, **kwargs):
        runs.append(kwargs["system"])
        started.set()
        await held.wait()
        for event in final("Leave at nine."):
            yield event

    cli_brain(rig, monkeypatch, "claude", run)
    running = asyncio.create_task(typed(rig, TASK))
    await asyncio.wait_for(started.wait(), 10)
    for _ in range(20):
        await asyncio.sleep(0)
    assert bodies(rig) == [] and progress(rig) == []
    held.set()
    await running
    assert bodies(rig) == ["Leave at nine."] and len(runs) == 1 and not client.json_calls


async def test_an_api_models_tool_calls_without_words_publish_no_progress_line(make_rig, client):
    rig = make_rig()
    client.chats = [chat("", ("local_time", {})), chat("", ("local_time", {})), chat("Leave at nine.")]
    result = await typed(rig, TASK)
    assert result["status"] == "done" and bodies(rig) == ["Leave at nine."] and progress(rig) == []


@pytest.mark.parametrize("brain", BRAINS)
async def test_a_clis_tool_calls_without_words_publish_no_progress_line(make_rig, monkeypatch, brain):
    rig = make_rig()

    async def run(driver, **kwargs):
        for event in [*tool(0), *tool(1), *final("Leave at nine.")]:
            yield event

    cli_brain(rig, monkeypatch, brain, run)
    result = await typed(rig, TASK)
    assert result["status"] == "done" and bodies(rig) == ["Leave at nine."] and progress(rig) == []


async def call_over_mcp(kwargs, name):
    async with httpx.AsyncClient(headers={"Authorization": "Bearer " + kwargs["token"]}, trust_env=False) as http:
        await http.post(kwargs["endpoint"], json={"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": {}}})


async def test_the_same_words_of_one_step_are_one_progress_line(make_rig, monkeypatch):
    rig = make_rig()

    async def run(driver, **kwargs):
        for step, words in enumerate([OPENING, "Now the calendar.", "Now the mail.", "Now the calendar."]):
            yield Event("text_delta", words)
            await call_over_mcp(kwargs, "local_time")
            yield Event("message", words, data={"id": f"said-{step}"})
            for event in tool(step):
                yield event
        for event in final("Leave at nine."):
            yield event

    cli_brain(rig, monkeypatch, "gemini", run)
    await typed(rig, TASK)
    assert bodies(rig) == [OPENING, "Leave at nine."]
    lines = progress(rig)
    assert len(lines) == 3 and all(words in line for words, line in zip(["calendar", "mail", "calendar"], lines))


async def test_a_model_that_says_nothing_after_its_opening_gave_no_answer(make_rig, client):
    rig = make_rig()
    client.chats = [chat(OPENING, ("local_time", {})), *[chat("")] * 4]
    result = await typed(rig, TASK)
    assert "gave no answer" in result["text"] and bodies(rig) == [OPENING, result["text"]]


def made(rig, **values):
    return dataclasses.replace(service._Ask("s", TASK, "en", source="app"), **values)


@pytest.mark.parametrize("values", [
    {"scope": "room"}, {"scope": "member"}, {"routine_id": 1}, {"quick": True}, {"source": "routine"},
    {"source": "greeting"}, {"source": "reaction"}, {"source": "connector"}, {"setup": "question"},
    {"background_owner": True}, {"page_call": "p"}, {"exchange_speakers": ("a", "b")},
])
def test_only_the_owners_own_private_turn_has_an_opening(make_rig, values):
    rig = make_rig()
    assert first_word.opening(made(rig, **values), rig.history) is None


def test_the_owners_own_private_turn_has_an_opening(make_rig):
    rig = make_rig()
    assert first_word.opening(made(rig), rig.history) is not None


@pytest.mark.parametrize("status", ["done", "cancelled", "error"])
def test_the_opening_of_a_turn_is_dropped_from_memory_when_the_turn_ends(conn, status):
    history = AgentHistory(conn)
    turn = history.add(session_id="s", question="Plan my day.", route="answer", prefix="", text="", status="running")
    with history.marking_opening(turn):
        history.add_message(turn, "reply", "Looking.")
    assert history.opening_lines(turn)
    history.resolve(turn, prefix="", text="", status=status)
    assert (conn, turn) not in _OPENINGS


async def stop_at_work(rig, running):
    [turn] = await rig.turns()
    assert [line.get("opening", False) for line in turn["messages"] if line["kind"] == "reply"] == [True]
    assert not rig.history.answered(turn["id"])
    stopped = await rig.call("agent.history.stop", {"session_id": turn["session_id"], "member_id": 0})
    assert [item["text"] for item in stopped["returned"]] == [TASK]
    assert await rig.turns() == []
    await asyncio.gather(running, return_exceptions=True)


@pytest.mark.parametrize("brain", BRAINS)
async def test_stop_after_a_clis_own_opening_and_a_tool_step_gives_the_words_back(make_rig, monkeypatch, brain):
    rig = make_rig()
    held = asyncio.Event()

    async def run(driver, **kwargs):
        for event in [*said(OPENING, 0), *tool(0)]:
            yield event
        held.set()
        await asyncio.Event().wait()

    cli_brain(rig, monkeypatch, brain, run)
    running = asyncio.create_task(typed(rig, TASK))
    await asyncio.wait_for(held.wait(), 10)
    await until(lambda: OPENING in bodies(rig))
    await stop_at_work(rig, running)


async def test_stop_after_an_api_models_opening_and_a_tool_step_gives_the_words_back(make_rig, client):
    rig = make_rig()
    held = asyncio.Event()

    async def first(**kwargs):
        return chat(OPENING, ("local_time", {}))

    async def hold(**kwargs):
        held.set()
        await asyncio.Event().wait()

    client.chats = [first, hold]
    running = asyncio.create_task(typed(rig, TASK))
    await asyncio.wait_for(held.wait(), 10)
    await stop_at_work(rig, running)


async def test_stop_after_an_opening_and_a_reply_keeps_both(make_rig, client):
    rig = make_rig()

    async def hold(**kwargs):
        await asyncio.Event().wait()

    client.chats = [chat(OPENING, ("local_time", {})), hold]
    running = asyncio.create_task(typed(rig, TASK))
    await until(lambda: OPENING in bodies(rig))
    [turn] = await rig.turns()
    rig.history.add_message(turn["id"], "reply", "Leave at nine.")
    assert rig.history.answered(turn["id"])
    stopped = await rig.call("agent.history.stop", {"session_id": turn["session_id"], "member_id": 0})
    assert "returned" not in stopped
    await asyncio.gather(running, return_exceptions=True)
    [ended] = await rig.turns()
    assert bodies(rig) == [OPENING, "Leave at nine."] and ended["status"] == "cancelled"
    assert rig.history.answered(ended["id"])
    assert not any("opening" in line for line in ended["messages"])


@pytest.mark.parametrize("note", ["Monday works for the visit.", json.dumps({"progress": "Monday works for the visit."})])
async def test_one_line_after_a_burst_of_owner_input_is_a_reply_and_counts_as_given(make_rig, client, note):
    rig = make_rig()
    release, finish = asyncio.Event(), asyncio.Event()

    async def first(**kwargs):
        await release.wait()
        return chat(OPENING, ("local_time", {}))

    async def last(**kwargs):
        await finish.wait()
        return chat("Monday works for the visit.\n<<<next message>>>\nLeave at nine.")

    client.chats = [first, chat(note, ("local_time", {})), chat("Checking again.", ("local_time", {})), last]
    running = asyncio.create_task(typed(rig, TASK))
    await until(lambda: client.chat_calls)
    await typed(rig, "Use Monday")
    await typed(rig, "For the visit")
    release.set()
    await until(lambda: len(client.chat_calls) == 4)
    try:
        calls = [str(call["messages"]) for call in client.chat_calls]
        assert [text.count(first_word.HANDOVER) for text in calls] == [0, 1, 0, 0]
        assert bodies(rig) == [OPENING, "Monday works for the visit."]
        assert not any("Monday works" in line for line in progress(rig))
        work = next(turn for turn in await rig.turns() if turn["question"] == TASK)
        assert rig.history.answered(work["id"])
        assert [line.get("opening", False) for line in work["messages"] if line["kind"] == "reply"] == [True, False]
    finally:
        finish.set()
        await running
    assert bodies(rig) == [OPENING, "Monday works for the visit.", "Leave at nine."]


@pytest.mark.parametrize("brain", BRAINS)
async def test_a_cli_handover_publishes_only_the_next_plain_line(make_rig, monkeypatch, brain):
    rig = make_rig()
    ready, resume = asyncio.Event(), asyncio.Event()
    sent = []

    async def steer(driver, text, **kwargs):
        sent.append(text)
        if queued := kwargs.get("queued"):
            queued.set_result(None)
        return True

    async def run(driver, **kwargs):
        yield Event("turn", "active")
        for event in tool(0):
            yield event
        ready.set()
        await resume.wait()
        loop = next(iter(rig.service._owner_loops.values()))
        if brain != "codex":
            words = await loop._words_meanwhile("a")
            if words:
                sent.append(words)
            await until(lambda: loop._responding)
        for event in [*said("Monday works.", 1), *tool(1), *said("Looking again.", 2), *tool(2),
                      *final("Monday works.\n<<<next message>>>\nLeave at nine.")]:
            yield event

    cli_brain(rig, monkeypatch, brain, run)
    monkeypatch.setattr(cli.Driver, "steer", steer)
    running = asyncio.create_task(typed(rig, TASK))
    await asyncio.wait_for(ready.wait(), 5)
    await typed(rig, "Use Monday")
    resume.set()
    await running
    assert len(sent) == 1 and first_word.HANDOVER in sent[0] and "Use Monday" in sent[0]
    assert bodies(rig) == ["Monday works.", "Leave at nine."]
    assert not any("Monday works" in line for line in progress(rig))


@pytest.mark.parametrize("content", [None, "", "- Monday", "Monday " * 34])
async def test_handover_ends_at_a_final_answer_or_the_next_call_even_without_one_short_line(make_rig, client, content):
    rig = make_rig()
    release = asyncio.Event()

    async def first(**kwargs):
        await release.wait()
        return chat(OPENING, ("local_time", {}))

    middle = [chat(content, ("local_time", {})), chat("Looking again.", ("local_time", {}))] if content is not None else []
    client.chats = [first, *middle, chat("Monday works.")]
    running = asyncio.create_task(typed(rig, TASK))
    await until(lambda: client.chat_calls)
    await typed(rig, "Use Monday")
    release.set()
    await running
    assert bodies(rig) == [OPENING, "Monday works."]
    assert sum(first_word.HANDOVER in str(call["messages"]) for call in client.chat_calls) == 1


@pytest.mark.parametrize("answered", [False, True])
async def test_only_the_first_unanswered_tool_result_carries_a_follow_up(make_rig, client, answered):
    rig = make_rig()
    release = asyncio.Event()

    async def first(**kwargs):
        await release.wait()
        return chat(OPENING, ("local_time", {}))

    client.chats = [first, chat("Yes, after nine." if answered else "", ("local_time", {})),
                    chat("", ("local_time", {})), chat("Leave at nine.")]
    running = asyncio.create_task(typed(rig, TASK))
    await until(lambda: client.chat_calls)
    await typed(rig, "Do we have to wait?")
    release.set()
    await running
    results = [call["messages"][-1]["content"] for call in client.chat_calls if call["messages"][-1]["role"] == "tool"]
    assert [first_word.UNANSWERED in result for result in results] == [not answered, False]
    if not answered:
        assert results[0].index("</tool_result>") < results[0].index(first_word.UNANSWERED)
    assert all(first_word.UNANSWERED not in text for text in bodies(rig) + progress(rig))


@pytest.mark.parametrize("brain,native", [(name, False) for name in [*BRAINS, "cursor", "copilot"]]
                         + [("claude", True), ("codex", True)])
async def test_the_cli_result_repeats_a_missed_handover_once_and_shows_the_answer(make_rig, monkeypatch, brain, native):
    rig = make_rig()
    results, sent = [], []
    ready, resume = asyncio.Event(), asyncio.Event()

    async def steer(driver, text, **kwargs):
        sent.append(text)
        if queued := kwargs.get("queued"):
            queued.set_result(None)
        return True

    async def run(driver, **kwargs):
        [loop] = rig.service._cli_loops
        yield Event("turn", "active")
        ready.set()
        await resume.wait()
        if brain != "codex":
            await loop._words_meanwhile("earlier")
        await until(lambda: loop._responding)
        for index in range(3):
            if index == 1:
                for event in said("Yes, until nine.", index):
                    yield event
            yield tool(index)[0]
            if not native:
                results.append((await loop._tool(str(index), "local_time", {})).content)
            yield tool(index)[1]
            if native and index == 0:
                await until(lambda: len(sent) == 2)
        for event in final("Time to leave."):
            yield event

    cli_brain(rig, monkeypatch, brain, run)
    monkeypatch.setattr(cli.Driver, "steer", steer)
    running = asyncio.create_task(typed(rig, TASK))
    await asyncio.wait_for(ready.wait(), 5)
    await typed(rig, "Do we have to wait?")
    resume.set()
    await running
    if native:
        assert [first_word.UNANSWERED in message for message in sent] == [False, True]
    else:
        assert [first_word.UNANSWERED in result for result in results] == [True, False, False]
    assert bodies(rig) == ["Yes, until nine.", "Time to leave."]


def test_the_openings_of_one_database_are_never_read_for_another(conn):
    history = AgentHistory(conn)
    turn = history.add(session_id="s", question="Plan my day.", route="answer", prefix="", text="", status="running")
    with history.marking_opening(turn):
        history.add_message(turn, "reply", "Looking.")
    held = [key[0] for key in _OPENINGS if key[1] == turn]
    assert any(saved is conn for saved in held)
