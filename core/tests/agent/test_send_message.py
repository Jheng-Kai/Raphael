import asyncio
import json
from dataclasses import replace

import pytest
from harness_kit import message_args

from raphael_core.agent import progress_updates
from raphael_core.agent.chat_messages import Delivery, MESSAGE_LIMIT, TURN_LIMIT, units
from raphael_core.agent.cli import loop as cli
from raphael_core.agent.cli.drivers import Event
from raphael_core.brain.clis import CLI_IDS
from raphael_core.messaging.cards import LINKS

from background.conftest import Rig as BackgroundRig, plugins  # noqa: F401

from .test_live_replies import bodies
from .test_narration import chat, send, typed
from .test_service import make_rig, until  # noqa: F401

OPENING = "I will read the clock first."
TASK = "Please work out when I should leave"
BRAINS = CLI_IDS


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


async def test_an_api_model_that_is_silent_shows_nothing_and_is_asked_nothing_else(make_rig, client):
    rig = make_rig()
    held = asyncio.Event()

    async def hold(**kwargs):
        await held.wait()
        return chat("", send("Leave at nine."))

    client.chats = [hold, chat("Private.")]
    running = asyncio.create_task(typed(rig, TASK))
    await until(lambda: client.chat_calls)
    for _ in range(20):
        await asyncio.sleep(0)
    assert bodies(rig) == [] and progress(rig) == []
    held.set()
    await running
    assert bodies(rig) == ["Leave at nine."] and len(client.chat_calls) == 2 and not client.json_calls and not client.reminders.calls


async def test_a_cli_model_that_is_silent_shows_nothing_and_is_asked_nothing_else(make_rig, client, monkeypatch):
    rig = make_rig()
    started, held, runs = asyncio.Event(), asyncio.Event(), []

    async def run(driver, **kwargs):
        runs.append(kwargs["system"])
        started.set()
        await held.wait()
        [loop] = rig.service._cli_loops
        await loop._tool("only", "send_message", message_args("Leave at nine."))
        for event in final("Private."):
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
        for event in [*tool(0), *tool(1)]:
            yield event
        [loop] = rig.service._cli_loops
        await loop._tool("only", "send_message", message_args("Leave at nine."))
        yield Event("final", "")

    cli_brain(rig, monkeypatch, brain, run)
    result = await typed(rig, TASK)
    assert result["status"] == "done" and bodies(rig) == ["Leave at nine."] and progress(rig) == []


async def stop_at_work(rig, running):
    [turn] = await rig.turns()
    assert bodies(rig) == [OPENING] and rig.history.answered(turn["id"])
    stopped = await rig.call("agent.history.stop", {"session_id": turn["session_id"], "member_id": 0})
    assert "returned" not in stopped and bodies(rig) == [OPENING]
    await asyncio.gather(running, return_exceptions=True)


@pytest.mark.parametrize("brain", BRAINS)
async def test_stop_after_a_clis_own_opening_keeps_the_message(make_rig, monkeypatch, brain):
    rig = make_rig()
    held = asyncio.Event()

    async def run(driver, **kwargs):
        [loop] = rig.service._cli_loops
        await loop._tool("intro", "send_message", message_args(OPENING))
        for event in tool(0):
            yield event
        held.set()
        await asyncio.Event().wait()

    cli_brain(rig, monkeypatch, brain, run)
    running = asyncio.create_task(typed(rig, TASK))
    await asyncio.wait_for(held.wait(), 10)
    await until(lambda: OPENING in bodies(rig))
    await stop_at_work(rig, running)


async def test_stop_after_an_api_models_opening_keeps_the_message(make_rig, client):
    rig = make_rig()
    held = asyncio.Event()

    async def first(**kwargs):
        return chat("", send(OPENING), ("local_time", {}))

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

    client.chats = [chat("", send(OPENING), ("local_time", {})), hold]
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
        return chat("", ("send_message", message_args(OPENING, end_turn=True)))

    async def last(**kwargs):
        await finish.wait()
        return chat("", send("Leave at nine."))

    client.chats = [first, chat(note, send("Monday works for the visit."), ("local_time", {})), chat("Checking again.", ("local_time", {})), last, chat("Private.")]
    running = asyncio.create_task(typed(rig, TASK))
    await until(lambda: client.chat_calls)
    await typed(rig, "Use Monday")
    await typed(rig, "For the visit")
    release.set()
    await until(lambda: len(client.chat_calls) == 4)
    try:
        calls = [str(call["messages"]) for call in client.chat_calls]
        assert [text.count(progress_updates.HANDOVER) for text in calls] == [0, 1, 0, 0]
        assert bodies(rig) == [OPENING, "Monday works for the visit."]
        assert not any("Monday works" in line for line in progress(rig))
        work = next(turn for turn in await rig.turns() if turn["question"] == TASK)
        assert rig.history.answered(work["id"])
        assert len([m for m in work["messages"] if m["kind"] == "reply"]) == 2
    finally:
        finish.set()
        await running
    assert bodies(rig) == [OPENING, "Monday works for the visit.", "Leave at nine."]


@pytest.mark.parametrize("brain", BRAINS)
async def test_a_cli_handover_delivers_only_the_messages_sent(make_rig, monkeypatch, brain):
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
        loop = next(iter(rig.service._owner_loops.values()))
        await loop._tool("first", "send_message", message_args(OPENING, end_turn=True))
        ready.set()
        await resume.wait()
        if brain != "codex":
            words = await loop._words_meanwhile("a")
            if words:
                sent.append(words)
            await until(lambda: loop._responding)
        await loop._tool("answer", "send_message", message_args("Monday works."))
        for event in [*tool(1), *said("Looking again.", 2), *tool(2)]:
            yield event
        await loop._tool("last", "send_message", message_args("Leave at nine."))
        yield Event("final", "Private.")

    cli_brain(rig, monkeypatch, brain, run)
    monkeypatch.setattr(cli.Driver, "steer", steer)
    running = asyncio.create_task(typed(rig, TASK))
    await asyncio.wait_for(ready.wait(), 5)
    await typed(rig, "Use Monday")
    resume.set()
    await running
    assert len(sent) == 1 and progress_updates.HANDOVER in sent[0] and "Use Monday" in sent[0]
    assert bodies(rig) == [OPENING, "Monday works.", "Leave at nine."]
    assert not any("Monday works" in line for line in progress(rig))


@pytest.mark.parametrize("content", [None, "", "- Monday", "Monday " * 34])
async def test_handover_ends_at_a_final_answer_or_the_next_call_even_without_one_short_line(make_rig, client, content):
    rig = make_rig()
    release = asyncio.Event()

    async def first(**kwargs):
        await release.wait()
        return chat("", send(OPENING), ("local_time", {}))

    middle = [chat(content, ("local_time", {})), chat("Looking again.", ("local_time", {}))] if content is not None else []
    client.chats = [first, *middle, chat("", send("Monday works.")), chat("Private.")]
    running = asyncio.create_task(typed(rig, TASK))
    await until(lambda: client.chat_calls)
    await typed(rig, "Use Monday")
    release.set()
    await running
    assert bodies(rig) == [OPENING, "Monday works."]
    assert sum(progress_updates.HANDOVER in str(call["messages"]) for call in client.chat_calls) == 1


@pytest.mark.parametrize("answered", [False, True])
async def test_only_the_first_unanswered_tool_result_carries_a_follow_up(make_rig, client, answered):
    rig = make_rig()
    release = asyncio.Event()

    async def first(**kwargs):
        await release.wait()
        return chat("", send(OPENING), ("local_time", {}))

    client.chats = [first, chat("Private", *([send("Yes, after nine.")] if answered else []), ("local_time", {})),
                    chat("", ("local_time", {})), chat("Leave at nine.")]
    running = asyncio.create_task(typed(rig, TASK))
    await until(lambda: client.chat_calls)
    await typed(rig, "Do we have to wait?")
    release.set()
    await running
    results = [call["messages"][-1]["content"] for call in client.chat_calls if call["messages"][-1]["role"] == "tool"]
    assert [progress_updates.UNANSWERED in result for result in results] == [not answered, False]
    if not answered:
        assert results[0].index("</tool_result>") < results[0].index(progress_updates.UNANSWERED)
    assert all(progress_updates.UNANSWERED not in text for text in bodies(rig) + progress(rig))


@pytest.mark.parametrize("brain,native", [(name, False) for name in BRAINS]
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
                await loop._tool("answer", "send_message", message_args("Yes, until nine."))
            yield tool(index)[0]
            if not native:
                results.append((await loop._tool(str(index), "local_time", {})).content)
            yield tool(index)[1]
            if native and index == 0:
                await until(lambda: len(sent) == 2)
        await loop._tool("last", "send_message", message_args("Time to leave."))
        for event in final("Private."):
            yield event

    cli_brain(rig, monkeypatch, brain, run)
    monkeypatch.setattr(cli.Driver, "steer", steer)
    running = asyncio.create_task(typed(rig, TASK))
    await asyncio.wait_for(ready.wait(), 5)
    await typed(rig, "Do we have to wait?")
    resume.set()
    await running
    if native:
        assert [progress_updates.UNANSWERED in message for message in sent] == [False, True]
    else:
        assert [progress_updates.UNANSWERED in result for result in results] == [True, False, False]
    assert bodies(rig) == ["Yes, until nine.", "Time to leave."]


def test_length_counts_prose_but_not_cards_tables_code_or_link_addresses():
    assert (MESSAGE_LIMIT, TURN_LIMIT) == (700, 1400)
    assert units("\u4e00" * 350) == units("e" * 700) == 700
    target = "https://example.org/" + "a" * 900
    assert units(f"[item]({target})") == 6
    assert units(f"Lead\n| A | B |\n|---|---|\n| {target} | X |\nEnd") == 7
    for name in ("python", "products", "flights", "chart"):
        assert units(f"Intro\n```{name}\n{target}\n```\nEnd") == 8


def test_empty_and_long_sends_are_returned_without_delivery_and_exact_resubmission_is_whole():
    shown = []
    delivery = Delivery(shown.append)
    for text in (" ", "\n", None):
        assert not delivery.send("empty", {"message": text}).ok
    long = "a" * 701
    result = delivery.send("one", {"message": long})
    assert not result.ok and all(n in result.content for n in ("701", "700"))
    assert not shown and not delivery.answer(long)
    assert delivery.send("two", {"message": long}).ok
    assert delivery.send("two", {"message": long}).ok
    assert [reply.text for reply in shown] == [long]
    returned = delivery.send("three", {"message": "b" * 700})
    assert not returned.ok and not any(c.isdigit() for c in returned.content)
    assert delivery.send("four", {"message": "c" * 700}).ok
    assert not delivery.send("five", {"message": "d" * 901}).ok
    delivery.worked()
    assert delivery.send("six", {"message": "e" * 901}).ok
    assert [reply.text for reply in shown] == [long, "c" * 700, "e" * 901]


async def test_returned_messages_are_private_until_an_accepted_call(make_rig, client):
    rig = make_rig()
    long = "a" * 701
    client.chats = [chat("", send("")), chat("", send(long)), chat("", send(long)), chat("Private.")]
    await typed(rig)
    assert bodies(rig) == [long]
    assert all("Nothing was sent" in call["messages"][-1]["content"] for call in client.chat_calls[1:3])
    assert not client.reminders.calls


@pytest.mark.parametrize("second", ["tool", "text", "empty", "failure"])
async def test_missing_send_is_reminded_once_in_the_same_api_session(make_rig, client, second):
    rig = make_rig()
    first = "The original answer."
    client.chats = [chat(first)]
    if second == "tool":
        client.reminders.replies = [chat("", send("Sent."))]
        client.chats.append(chat("Private."))
    if second == "text":
        client.reminders.replies = [chat("The last answer.")]
    if second == "failure":
        from raphael_core.brain.openrouter import OpenRouterError
        client.reminders.replies = [OpenRouterError(401, "auth", "Unavailable")]
    await typed(rig)
    [call] = client.reminders.calls
    assert call["messages"][-2]["content"] == first
    assert any(definition["function"]["name"] == "send_message" for definition in call["tools"])
    assert bodies(rig) == [{"tool": "Sent.", "text": "The last answer."}.get(second, first)]


@pytest.mark.parametrize("second", ["Done.", "I have already reported it.", "<reply>The work is complete.</reply>"])
async def test_unreported_work_gets_one_prompt_and_a_private_ending_stays_private(make_rig, client, second):
    rig = make_rig()
    client.chats = [chat("", send(OPENING), ("local_time", {})), chat("Private.")]
    client.reminders.replies = [chat(second)]
    await typed(rig)
    assert len(client.reminders.calls) == 1
    assert bodies(rig) == ([OPENING, "The work is complete."] if second.startswith("<reply>") else [OPENING])


async def test_voice_in_chat_also_delivers_only_complete_messages(make_rig, client):
    rig = make_rig()
    client.chats = [chat("Private.", send("The answer.")), chat("Private ending.")]
    result = await rig.call("agent.ask", {"source": "voice", "session_id": "spoken", "text": TASK, "ui_language": "en", "quick": False})
    assert result["text"] == "The answer." and bodies(rig) == ["The answer."]
    assert not client.reminders.calls


def test_a_sent_answer_keeps_the_label_of_its_turn():
    delivery = Delivery(lambda reply: None, prefix="Answer")
    delivery.send("1", {"message": "It is noon."})
    assert (delivery.answer("").prefix, delivery.answer("").text) == ("Answer", "It is noon.")


@pytest.mark.parametrize("failure", ["network", "rate_limit", "timeout", "cost", "stop"])
async def test_the_last_api_answer_survives_a_failed_reminder_but_not_a_stop(make_rig, client, failure):
    from harness_kit import provider_error
    from raphael_core.worker.loop import Stop

    rig = make_rig()
    entered = asyncio.Event()

    async def unavailable(**kwargs):
        entered.set()
        if failure == "stop":
            await asyncio.Event().wait()
        if failure == "cost":
            raise Stop("limit_cost")
        if failure == "timeout":
            raise TimeoutError
        raise provider_error(429 if failure == "rate_limit" else 0, failure, "Unavailable", retry_after=60)

    client.chats = [chat("Leave at nine.")]
    client.reminders.replies = [unavailable]
    running = asyncio.create_task(typed(rig))
    await asyncio.wait_for(entered.wait(), 3)
    if failure == "stop":
        await rig.call("agent.history.stop", {"session_id": "live", "member_id": 0})
        await asyncio.gather(running, return_exceptions=True)
        assert not bodies(rig)
    else:
        assert (await asyncio.wait_for(running, 3))["text"] == "Leave at nine."
        assert bodies(rig) == ["Leave at nine."] and not progress(rig)
    assert len(client.reminders.calls) == len(client.chat_calls) == 1


@pytest.mark.parametrize("brain", BRAINS)
@pytest.mark.parametrize("failure", ["exited", "closed", "empty", "rate_limit", "network", "timeout", "stop"])
async def test_a_cli_reminder_does_not_wait_or_retry_after_the_answer(make_rig, monkeypatch, brain, failure):
    from types import SimpleNamespace

    rig = make_rig()
    calls = []
    answer = "Leave at nine."
    entered = asyncio.Event()

    async def run(driver, **kwargs):
        calls.append(kwargs)
        if len(calls) == 1:
            yield Event("session", "active")
            if failure in ("exited", "closed"):
                stream = asyncio.StreamReader()
                if failure == "closed":
                    stream.feed_eof()
                process = SimpleNamespace(returncode=0 if failure == "exited" else None, stdout=stream)
                driver.child = SimpleNamespace(process=process)
            try:
                yield Event("final", answer)
            finally:
                driver.child = None
            return
        entered.set()
        if failure in ("exited", "closed", "timeout", "stop"):
            await asyncio.Event().wait()
        elif failure == "network":
            raise ConnectionError
        elif failure == "rate_limit":
            yield Event("error", "rate_limit")

    if failure == "timeout":
        monkeypatch.setattr(cli, "REMINDER_WAIT_S", .05)
    cli_brain(rig, monkeypatch, brain, run)
    running = asyncio.create_task(typed(rig))
    if failure == "stop":
        await asyncio.wait_for(entered.wait(), 3)
        await rig.call("agent.history.stop", {"session_id": "live", "member_id": 0})
        await asyncio.gather(running, return_exceptions=True)
        assert not bodies(rig)
    else:
        assert (await asyncio.wait_for(running, 3))["text"] == "Leave at nine."
        assert bodies(rig) == ["Leave at nine."] and not progress(rig)
    assert len(calls) == (1 if failure in ("exited", "closed") else 2)
    if len(calls) == 2:
        assert calls[1]["session"] == "active" and "send_message" in calls[1]["user"]
    else:
        calls.clear()
        answer = ""
        empty = await asyncio.wait_for(typed(rig, "Anything else?"), 3)
        assert len(calls) == 1
        assert empty["text"] == f"{cli.NAMES[brain]} stopped before finishing its answer."


@pytest.mark.parametrize("brain", BRAINS)
async def test_an_unread_message_at_cli_finish_follows_the_first_answer_once(make_rig, monkeypatch, brain):
    rig = make_rig()
    ready, resume = asyncio.Event(), asyncio.Event()
    calls = []

    async def run(driver, **kwargs):
        calls.append(kwargs)
        yield Event("session", "active")
        if len(calls) == 1:
            ready.set()
            await resume.wait()
            yield Event("final", "The time is nine.")
        else:
            from harness_kit import cli_send
            await cli_send(kwargs, "It is Monday.")
            yield Event("final", "Private.")

    cli_brain(rig, monkeypatch, brain, run)
    running = asyncio.create_task(typed(rig, "What time is it?"))
    await asyncio.wait_for(ready.wait(), 3)
    try:
        await asyncio.wait_for(typed(rig, "And the date?"), 3)
    finally:
        resume.set()
        await running
    await until(lambda: not rig.service._drains)
    assert bodies(rig) == ["The time is nine.", "It is Monday."]
    assert len(calls) == 2 and calls[1]["user"].count("And the date?") == 1


@pytest.mark.parametrize("failed", [True, False])
async def test_words_arriving_during_an_api_reminder_do_not_replace_the_first_answer(make_rig, client, failed):
    rig = make_rig()
    ready, resume = asyncio.Event(), asyncio.Event()

    async def reminder(**kwargs):
        ready.set()
        await resume.wait()
        if failed:
            raise ConnectionError
        return chat("")

    client.chats = [chat("The time is nine."), chat("", send("It is Monday.")), chat("Private.")]
    client.reminders.replies = [reminder]
    running = asyncio.create_task(typed(rig, "What time is it?"))
    try:
        await asyncio.wait_for(ready.wait(), 3)
        await asyncio.wait_for(typed(rig, "And the date?"), 3)
    finally:
        resume.set()
        await running
    await until(lambda: not rig.service._drains)
    assert bodies(rig) == ["The time is nine.", "It is Monday."]
    assert str(client.chat_calls[1]["messages"]).count("And the date?") == 1
    assert len(client.reminders.calls) == 1


@pytest.mark.parametrize("brain", BRAINS)
async def test_a_cli_delivery_reminder_finishes_before_the_next_message_is_read(make_rig, monkeypatch, brain):
    from harness_kit import cli_send

    rig = make_rig()
    ready, resume = asyncio.Event(), asyncio.Event()
    calls, steered = [], []

    async def steer(driver, words, **kwargs):
        steered.append(words)
        return True

    async def run(driver, **kwargs):
        calls.append(kwargs)
        yield Event("session", "active")
        yield Event("turn", "active")
        if len(calls) == 1:
            yield Event("final", "The time is nine.")
        elif len(calls) == 2:
            ready.set()
            await resume.wait()
        else:
            await cli_send(kwargs, "It is Monday.")
            yield Event("final", "Private.")

    cli_brain(rig, monkeypatch, brain, run)
    monkeypatch.setattr(cli.Driver, "steer", steer)
    running = asyncio.create_task(typed(rig, "What time is it?"))
    try:
        await asyncio.wait_for(ready.wait(), 3)
        await asyncio.wait_for(typed(rig, "And the date?"), 3)
    finally:
        resume.set()
        await running
    await until(lambda: not rig.service._drains)
    assert bodies(rig) == ["The time is nine.", "It is Monday."]
    assert not steered and len(calls) == 3 and calls[2]["user"].count("And the date?") == 1


@pytest.mark.parametrize("brain", ["api", "member", *BRAINS])
@pytest.mark.parametrize("finish", ["network", "refused", "timeout", "silent"])
async def test_an_answer_after_an_opening_survives_only_an_unfinished_reminder(tmp_path, monkeypatch, client, brain, finish):
    from harness_kit import provider_error
    from raphael_core.brain.db import connect
    from raphael_core.members.service import MembersService
    from .conftest import FakeActions, FakeBackground
    from .test_service import Rig

    path = tmp_path / "history.sqlite3"
    answer = "Leave at nine."
    expected = [OPENING] if finish == "silent" else [OPENING, answer]
    reminders = []

    async def reminder(**kwargs):
        reminders.append(kwargs)
        if finish == "silent":
            return chat("")
        if finish == "timeout":
            raise TimeoutError
        raise provider_error(403 if finish == "refused" else 0, finish, "Unavailable")

    async def run(driver, **kwargs):
        if reminders or bodies(rig):
            await reminder(**kwargs)
            yield Event("final", "")
            return
        [loop] = rig.service._cli_loops
        assert (await loop._tool("first", "send_message", message_args(OPENING))).ok
        for event in tool(1):
            yield event
        yield Event("final", answer)

    def open_history(model):
        conn = connect(path)
        team = MembersService(conn, tmp_path, background=FakeBackground()) if brain == "member" else None
        return Rig(conn, model, FakeActions(), team=team), team

    rig, team = open_history(client)
    member_id = team.store.create_member(name="Guide", role="Plan trips").id if team else 0
    if brain in ("api", "member"):
        client.chats = [chat("", send(OPENING), ("local_time", {})), chat(answer)]
        client.reminders.replies = [reminder]
    else:
        cli_brain(rig, monkeypatch, brain, run)
    try:
        result = await asyncio.wait_for(typed(rig, member_id=member_id), 3)
        assert result["status"] == "done" and len(reminders) == 1
        assert bodies(rig) == expected
    finally:
        await rig.aclose()
        if team:
            await team.aclose()
        rig.conn.close()

    fresh = type(client)()
    opened, team = open_history(fresh)
    try:
        opened.service.start()
        await until(lambda: not opened.service._drains)
        assert bodies(opened) == expected and not fresh.chat_calls
    finally:
        await opened.aclose()
        if team:
            await team.aclose()
        opened.conn.close()


@pytest.mark.parametrize("brain", BRAINS)
async def test_a_program_exiting_after_work_keeps_the_answer_below_its_opening(make_rig, monkeypatch, brain):
    from types import SimpleNamespace

    rig = make_rig()
    calls = []

    async def run(driver, **kwargs):
        calls.append(kwargs)
        [loop] = rig.service._cli_loops
        assert (await loop._tool("opening", "send_message", message_args(OPENING))).ok
        for event in tool(1):
            yield event
        driver.child = SimpleNamespace(process=SimpleNamespace(returncode=0))
        try:
            yield Event("final", "Leave at nine.")
        finally:
            driver.child = None

    cli_brain(rig, monkeypatch, brain, run)
    await asyncio.wait_for(typed(rig), 3)
    assert len(calls) == 1 and bodies(rig) == [OPENING, "Leave at nine."]


@pytest.mark.parametrize("source", ["app", "connector", "voice", *LINKS])
async def test_the_silence_marker_is_never_a_sent_or_spoken_answer(make_rig, client, source):
    rig = make_rig()
    client.chats = [chat("(pass)")]
    result = await rig.call("agent.ask", {"session_id": "quiet", "source": source, "text": "All clear",
                                          "ui_language": "en", "quick": False})
    assert result["status"] == "done" and result["text"] == ""
    assert not bodies(rig) and not client.reminders.calls
    turn = rig.history.get(result["turn_id"])
    assert turn.status == "done" and not turn.text and not turn.detail
    assert turn.question == "All clear"


@pytest.mark.parametrize("corrected", [True, False])
async def test_a_silent_finish_cannot_hide_a_tool_refusal(make_rig, client, corrected):
    rig = make_rig()
    client.chats = [chat("", ("local_time", {"note": "x" * 20_000}))]
    if corrected:
        client.chats.append(chat("", ("local_time", {})))
    client.chats.extend([chat("(pass)"), chat("(pass)")])
    result = await typed(rig)
    turn = rig.history.get(result["turn_id"])
    assert "(pass)" not in turn.text and "(pass)" not in str(bodies(rig))
    assert turn.status == ("done" if corrected else "error")
    assert bool(turn.text) == (not corrected)


def test_the_silence_marker_never_becomes_a_tool_message():
    shown = []
    delivery = Delivery(shown.append)
    assert not delivery.send("marker", {"message": "(pass)"}).ok
    assert delivery.send("real", {"message": "The example uses (pass)."}).ok
    delivery.received()
    assert not delivery.answered("(pass)", "en", plain=True, incomplete=False)
    assert [reply.text for reply in shown] == ["The example uses (pass)."]


@pytest.mark.parametrize("language, written, shown", [
    ("en", "Done.\n<< next message >>\nShall I go on?", "Done.\n\nShall I go on?"),
    ("en", "<think>plan it</think>Done.", "Done."),
    ("zh-TW", "<system-reminder>\nToday is a day.\n</system-reminder>\u597d\u4e86\uff0c\u5df2\u7d93\u4fee\u597d\u3002", "\u597d\u4e86\uff0c\u5df2\u7d93\u4fee\u597d\u3002"),
])
def test_a_sent_message_carries_none_of_the_marks_a_model_writes_for_itself(language, written, shown):
    sent = []
    delivery = Delivery(sent.append, language=language)
    assert delivery.send("one", {"message": written}).ok
    assert [reply.text for reply in sent] == delivery.sent == [shown]


def test_a_message_of_nothing_but_marks_is_returned():
    sent = []
    delivery = Delivery(sent.append)
    for text in ("<<<next message>>>", "<think>plan it</think>"):
        assert delivery.send(text, {"message": text}).kind == "bad_arguments"
    assert not sent


@pytest.mark.parametrize("mark", ["<<<next message>>>", "<< next message >>"])
async def test_a_conversation_from_before_the_message_tool_never_shows_the_old_line(make_rig, client, mark):
    rig = make_rig()
    client.chats = [chat("Private.", send(f"First.\n{mark}\nSecond.")), chat("Private.")]
    await typed(rig)
    client.chats = [chat(f"Third.\n{mark}\nFourth.")]
    client.reminders.replies = [chat(f"Third.\n{mark}\nFourth.")]
    await typed(rig)
    assert bodies(rig) == ["First.\n\nSecond.", "Third.\n\nFourth."]


async def test_a_message_saved_with_the_old_line_is_shown_and_read_without_it(make_rig, client):
    rig = make_rig()
    client.chats = [chat("Private.", send("Sent.")), chat("Private.")]
    await typed(rig)
    history = rig.service._history
    with history._conn:
        history._conn.execute("UPDATE agent_messages SET text='One.\n<< next message >>\nTwo.' WHERE kind='reply'")
        history._conn.execute("UPDATE agent_turns SET text='One.\n<< next message >>\nTwo.', detail='A.\n<<<next message>>>\nB.'")
    turn = history.get(1)
    assert (turn.text, turn.detail) == ("One.\n\nTwo.", "A.\n\nB.")
    assert [line["text"] for line in history.messages([1])[1] if line["kind"] == "reply"] == ["One.\n\nTwo."]


def test_seven_updates_after_work_leave_space_for_the_whole_result():
    shown = []
    delivery = Delivery(shown.append)
    lengths = [83, 76, 121, 101, 110, 99, 140]
    for index, size in enumerate(lengths):
        delivery.worked()
        assert delivery.send(index, {"message": "\u4e00" * size}).ok
    result = "\u4e8c" * 300
    assert delivery.send("last", {"message": result, "end_turn": True}).ok
    assert [units(r.text) for r in shown] == [*(n * 2 for n in lengths), 600]
    assert shown[-1].text == result and delivery.returns == 0


def test_the_combined_limit_returns_only_once_between_steps():
    shown = []
    delivery = Delivery(shown.append)
    for group in range(2):
        delivery.worked()
        for i in range(5):
            outcome = delivery.send(str((group, i)), {"message": str(group * 5 + i) * 700})
            assert outcome.ok == (i != 2)
    assert len(shown) == 8 and delivery.returns == 2


def test_a_shortened_message_goes_out_even_when_it_is_still_long():
    shown = []
    delivery = Delivery(shown.append)
    assert delivery.send("one", {"message": "a" * 900}).kind == "too_long"
    assert delivery.send("two", {"message": "b" * 750, "end_turn": True}).ok
    assert [reply.text for reply in shown] == ["b" * 750]


@pytest.mark.parametrize("told", [True, False], ids=["replies-told", "replies-untold"])
def test_a_returned_message_is_not_lost_behind_what_was_written_with_it(told):
    shown, calls = [], iter(range(20))
    delivery = Delivery(shown.append)

    def reply(*messages):
        if told:
            delivery.read()
        return [delivery.send(str(next(calls)), message).ok for message in messages]

    listed, short, close = {"message": "a" * 900}, {"message": "The list."}, {"message": "Shall I start?", "end_turn": True}
    assert reply(listed, close) == [False, not told]
    assert delivery.passes() is None or told
    assert reply(short, close) == [True, True]
    assert sorted({line.text for line in shown}) == ["Shall I start?", "The list."]
    assert not told or [line.text for line in shown] == ["The list.", "Shall I start?"]


async def test_a_claude_reply_keeps_the_order_of_its_messages_when_the_first_is_returned(make_rig, monkeypatch):
    rig = make_rig()
    close = ("send_message", message_args("Shall I start?", end_turn=True))

    async def run(driver, **kwargs):
        [loop] = rig.service._cli_loops
        yield Event("request", data={"id": "first", "model": "", "usage": {}, "sidechain": False})
        assert [(await loop._tool(key, *call)).ok for key, call in (("0", send("a" * 900)), ("1", close))] == [False, False]
        yield Event("request", data={"id": "side", "model": "", "usage": {}, "sidechain": True})
        assert not (await loop._tool("2", *close)).ok
        yield Event("request", data={"id": "second", "model": "", "usage": {}, "sidechain": False})
        assert [(await loop._tool(key, *call)).ok for key, call in (("3", send("The list.")), ("4", close))] == [True, True]
        assert not (await loop._tool("5", *send("One more thing."))).ok
        yield Event("final", "")

    cli_brain(rig, monkeypatch, "claude", run)
    assert (await typed(rig))["status"] == "done"
    assert bodies(rig) == ["The list.", "Shall I start?"]


@pytest.mark.parametrize("brain", ["api", *BRAINS])
async def test_a_question_card_waits_for_the_message_that_was_returned_before_it(make_rig, conn, plugins, client, monkeypatch, brain):
    background = BackgroundRig(conn, plugins)
    rig = make_rig(background=background.service, plugins=plugins.hub, gate=background.gate)
    listed, card = send("a" * 900), ("ask_owner", {"question": "Shall I clean this list?", "options": ["Yes", "No"]})
    short = send("Two branches are left.")
    if brain == "api":
        client.chats = [chat("", listed, card), chat("", short, card)]
    else:
        async def run(driver, **kwargs):
            [loop] = rig.service._cli_loops
            assert not (await loop._tool("0", *listed)).ok
            refused = await loop._tool("1", *card)
            assert not refused.ok and "returned message" in refused.content
            assert (await loop._tool("2", *short)).ok
            await loop._tool("3", *card)
            yield Event("final", "")

        cli_brain(rig, monkeypatch, brain, run)
    try:
        await typed(rig)
        [turn] = await rig.turns()
        assert bodies(rig) == ["Two branches are left."]
        [question] = turn["owner_questions"]
        assert question["question"] == "Shall I clean this list?"
        [reply] = [message["seq"] for message in turn["messages"] if message["kind"] == "reply"]
        assert question["after_message_seq"] >= reply
    finally:
        await background.close()


def test_a_final_message_survives_retry_until_new_work_or_input():
    shown = []
    delivery = Delivery(shown.append)
    last = {"message": "Ready.", "end_turn": True}
    assert delivery.send("last", last).ok
    delivery.retry()
    assert delivery.send("last", last).ok
    assert not delivery.send("repeat", last).ok
    assert not delivery.send("again", {"message": "Everything is done."}).ok
    assert delivery.ending("Private.") == "" and delivery.answer("Private.").messages == ["Ready."]
    delivery.received()
    assert delivery.send("next", {"message": "Yes.", "end_turn": True}).ok
    delivery.worked()
    assert delivery.ending("The result.")
    assert delivery.send("work", {"message": "The result."}).ok
    assert [r.text for r in shown] == ["Ready.", "Yes.", "The result."]


@pytest.mark.parametrize("brain", ["api", *BRAINS])
async def test_a_complete_reply_refuses_more_words_until_work_resumes(make_rig, client, monkeypatch, brain):
    rig = make_rig()
    answer = {**message_args("It is nine.", end_turn=True), "show_options": True}
    extra = message_args("Finished.")
    second = message_args("The next train leaves at ten.", end_turn=True)
    if brain == "api":
        client.chats = [chat("", ("send_message", answer), ("send_message", extra)), chat("", ("local_time", {})),
                        chat("", ("send_message", second), ("send_message", extra)), chat("Private closing text.")]
    else:
        async def run(driver, **kwargs):
            [loop] = rig.service._cli_loops
            assert (await loop._tool("one", "send_message", answer)).ok
            assert not (await loop._tool("two", "send_message", extra)).ok
            for event in tool(1):
                yield event
            assert (await loop._tool("three", "send_message", second)).ok
            assert not (await loop._tool("four", "send_message", extra)).ok
            yield Event("final", "Private closing text.")

        cli_brain(rig, monkeypatch, brain, run)
    assert (await typed(rig))["status"] == "done"
    assert bodies(rig) == [answer["message"], second["message"]]
    [turn] = await rig.turns()
    assert not any(json.loads(line["text"]).get("type") == "next_step" for line in turn["messages"] if line["kind"] == "event")
    assert not client.reminders.calls


@pytest.mark.parametrize("brain", ["api", *BRAINS])
async def test_a_turn_goes_on_after_handing_work_over_and_reads_its_result_with_the_next_call(make_rig, client, monkeypatch, brain):
    rig = make_rig()
    clock = rig.service._tools.local_time
    ready = ["", "The comparison found two gaps."]
    asked = []
    monkeypatch.setattr(rig.service._tools, "local_time", lambda: replace(clock(), handed_over=not asked))
    monkeypatch.setattr(rig.service._background, "ended_work",
                        lambda owner, turn_id: (asked.append((owner, turn_id)), ready.pop(0))[1], raising=False)
    work, told, answer = ("local_time", {}), send("The comparison has started."), send("Two gaps, and my own part is done.")
    if brain == "api":
        client.chats = [chat("", told), chat("", work), chat("", work), chat("", answer), chat("")]
    else:
        async def run(driver, **kwargs):
            [loop] = rig.service._cli_loops
            assert (await loop._tool("0", *told)).ok
            first, second = [await loop._tool(str(index), *work) for index in (1, 2)]
            assert first.ok and second.ok and "found two gaps" in second.content + second.note
            assert (await loop._tool("3", *answer)).ok
            yield Event("final", "")

        cli_brain(rig, monkeypatch, brain, run)
    assert (await typed(rig))["status"] == "done"
    assert bodies(rig) == ["The comparison has started.", "Two gaps, and my own part is done."] and not client.reminders.calls
    [turn] = await rig.turns()
    assert asked == [(("chat", turn["member_id"], turn["conversation_id"]), turn["id"])] * 2
    if brain == "api":
        assert ["found two gaps" in str(call["messages"]) for call in client.chat_calls] == [False] * 3 + [True] * 2


def test_a_turn_that_ends_with_a_hand_over_the_owner_knows_of_owes_nothing_and_own_work_after_it_does():
    delivery = Delivery(lambda reply: None)
    delivery.worked()
    delivery.noted(True)
    assert delivery.ending("")
    assert delivery.send("one", {"message": "I start the comparison."}).ok
    delivery.worked()
    delivery.noted(True)
    assert delivery.ending("") == ""
    delivery.worked()
    delivery.noted(False)
    assert delivery.ending("")


@pytest.mark.parametrize("opening", [False, True])
async def test_the_delivery_note_identifies_the_unsent_text_and_requests_the_whole_result(make_rig, client, opening):
    rig = make_rig()
    text = "The train is delayed and the next one leaves at ten."
    client.chats = ([chat("", send(OPENING), ("local_time", {}))] if opening else []) + [chat(text), chat("Private.")]

    async def after_note(**request):
        original, note = request["messages"][-2:]
        assert original["content"] == text
        guidance = note["content"]
        understood = all(part in guidance for part in ("text you just wrote did not reach", "whole result", "send_message"))
        return chat("", send(text if understood else "All results have been reported."))

    client.reminders.replies = [after_note]
    await typed(rig)
    assert len(client.reminders.calls) == 1
    assert bodies(rig) == ([OPENING, text] if opening else [text])


async def test_waiting_work_reopens_a_completed_reply_when_its_result_arrives():
    from raphael_core.worker.turn_waits import TurnWaits

    waits = TurnWaits(None, turn_id=27)
    done = asyncio.get_running_loop().create_future()
    waits.commands["job"] = done
    shown = []
    delivery = Delivery(shown.append)
    assert delivery.send("one", {"message": OPENING, "end_turn": True}).ok
    done.set_result({"exit_code": 0})
    assert "exit_code" in await waits.finish(delivery)
    assert delivery.ending("The result.")
    assert delivery.send("two", {"message": "The check passed.", "end_turn": True}).ok
    assert not await waits.finish(delivery)
    assert delivery.ending("Private.") == ""
    assert [m.text for m in shown] == [OPENING, "The check passed."]
