import asyncio

import pytest

from .test_service import make_rig, until  # noqa: F401
from .test_narration import chat, send, typed


@pytest.mark.parametrize("source", ("app", "voice"))
async def test_owner_input_reaches_the_next_step_without_cancelling_the_tool(make_rig, client, source):
    rig = make_rig()
    started, release = asyncio.Event(), asyncio.Event()

    async def slow(**kwargs):
        started.set()
        await release.wait()
        return chat("Checking", ("local_time", {}))

    client.chats = [slow, chat("Done with the extra condition")]
    first = asyncio.create_task(typed(rig, "Start the work"))
    await started.wait()
    addition = await rig.call("agent.ask", {"text": "Also include the extra condition", "source": source,
                                            "session_id": "addition", "ui_language": "en"})
    assert addition["steered"] is True
    turns = await rig.turns()
    assert any(t["question"] == "Also include the extra condition" for t in turns)
    assert next(t for t in turns if t["question"] == "Also include the extra condition")["route"] == "owner_input"
    assert not first.done()
    release.set()
    await first
    assert any(m == {"role": "user", "content": "Also include the extra condition"}
               for m in client.chat_calls[-1]["messages"])


async def test_words_said_while_a_failed_model_call_waits_are_read_by_the_next_try(make_rig, client, monkeypatch):
    from raphael_core.agent import narration
    from raphael_core.brain.openrouter import OpenRouterError

    monkeypatch.setattr(narration, "RETRY_WAITS", (0.2,))
    monkeypatch.setattr(narration, "PATIENT_WAITS", (0.2,))
    rig = make_rig()
    failing = asyncio.Event()

    async def down(**kwargs):
        failing.set()
        raise OpenRouterError(503, "server", "down")

    client.chats = [chat("Checking", ("local_time", {})), down, chat("Done with the extra condition")]
    first = asyncio.create_task(typed(rig, "Start the work"))
    await asyncio.wait_for(failing.wait(), 2)
    assert (await typed(rig, "Also include the extra condition"))["steered"]
    assert (await first)["text"] == "Done with the extra condition"
    words = {"role": "user", "content": "Also include the extra condition"}
    assert len(client.chat_calls) == 3
    assert words not in client.chat_calls[1]["messages"] and client.chat_calls[2]["messages"][-1] == words


async def test_words_said_before_the_provider_names_a_smaller_output_are_read_by_the_next_try(make_rig, client):
    from raphael_core.brain.openrouter import OpenRouterError

    rig = make_rig()
    asking, release = asyncio.Event(), asyncio.Event()

    async def too_much(**kwargs):
        asking.set()
        await release.wait()
        raise OpenRouterError(400, "bad_request", f"max_tokens: {kwargs['max_tokens']} > 4000, which is the maximum allowed number of output tokens")

    client.chats = [chat("Checking", ("local_time", {})), too_much, chat("Done with the extra condition")]
    first = asyncio.create_task(typed(rig, "Start the work"))
    await asyncio.wait_for(asking.wait(), 2)
    assert (await typed(rig, "Also include the extra condition"))["steered"]
    release.set()
    assert (await first)["text"] == "Done with the extra condition"
    words = {"role": "user", "content": "Also include the extra condition"}
    assert len(client.chat_calls) == 3
    assert words not in client.chat_calls[1]["messages"] and client.chat_calls[2]["messages"][-1] == words
    assert 3800 < client.chat_calls[2]["max_tokens"] < 4000 - 64


async def test_messages_said_while_the_turn_starts_reach_its_first_model_call(make_rig, client, monkeypatch):
    rig = make_rig()
    starting, release = asyncio.Event(), asyncio.Event()
    narrated = rig.service._narrated

    async def held(ask, *args, **kwargs):
        if ask.text == "Start the report":
            starting.set()
            await release.wait()
        return await narrated(ask, *args, **kwargs)

    monkeypatch.setattr(rig.service, "_narrated", held)
    client.chats = [chat("Report with both conditions")]
    first = asyncio.create_task(typed(rig, "Start the report"))
    await asyncio.wait_for(starting.wait(), 2)
    second = await asyncio.wait_for(typed(rig, "Use the 2026 numbers"), .5)
    third = await asyncio.wait_for(typed(rig, "Keep it short"), .5)
    release.set()
    assert (await first)["text"] == "Report with both conditions"
    await until(lambda: not rig.service._drains)
    assert len(client.chat_calls) == 1
    said = [m["content"] for m in client.chat_calls[0]["messages"] if m["role"] == "user"]
    assert said[-2:] == ["Use the 2026 numbers", "Keep it short"]
    for message in (second, third):
        row = rig.service._inbox.get(message["turn_id"])
        assert (row["state"], row["outcome"]) == ("terminal", "steered")
        assert rig.service.turn(message["turn_id"]).route == "owner_input"


async def test_a_steered_message_is_read_back_inside_the_turn_it_joined_before_its_answer(make_rig, client):
    rig = make_rig()
    started, release = asyncio.Event(), asyncio.Event()

    async def slow(**kwargs):
        started.set()
        await release.wait()
        return chat("", send("Checking"), ("local_time", {}))

    client.chats = [slow, chat("", send("Report for 2026")), chat("Private."), chat("Next answer")]
    first = asyncio.create_task(typed(rig, "Write the report"))
    await asyncio.wait_for(started.wait(), 2)
    assert (await typed(rig, "Use the 2026 numbers"))["steered"]
    release.set()
    await first
    await typed(rig, "What comes next?")
    [prompt] = [m["content"] for m in client.chat_calls[-1]["messages"]
                if m["role"] == "user" and "Write the report" in str(m["content"])]
    assert "owner: Write the report\nRaphael: Checking\nowner: Use the 2026 numbers\nRaphael: Report for 2026" in prompt
    assert prompt.count("Use the 2026 numbers") == 1


async def test_history_places_steered_words_after_what_the_member_said_before_reading_them(make_rig, client):
    rig = make_rig()
    started, release = asyncio.Event(), asyncio.Event()

    async def slow(**kwargs):
        started.set()
        await release.wait()
        return chat("Checking.", send("I found the totals."), ("local_time", {}))

    client.chats = [slow, chat("", send("Finished the report")), chat("Private."), chat("Next answer")]
    first = asyncio.create_task(typed(rig, "Write the report"))
    await asyncio.wait_for(started.wait(), 2)
    try:
        extra = await typed(rig, "Include shipping")
        [waiting, work] = await rig.turns()
        assert waiting["steering"] and "read_id" not in waiting
        assert waiting["queue_seq"] > 0
        assert not rig.service._conversation_of(0).context().turns
    finally:
        release.set()
        await first
    await typed(rig, "What comes next?")
    [prompt] = [m["content"] for m in client.chat_calls[-1]["messages"]
                if m["role"] == "user" and "Write the report" in str(m["content"])]
    assert prompt.index("Raphael: I found the totals.") < prompt.index("owner: Include shipping") < prompt.index("Finished the report")
    assert prompt.count("Include shipping") == 1
    read = rig.history.get(extra["turn_id"])
    assert read.route == "owner_input"
    replies = [m for m in rig.history.messages([work["id"]])[work["id"]] if m["kind"] == "reply"]
    assert replies[0]["after_turn_id"] < read.read_id <= replies[1]["after_turn_id"]


async def test_history_places_steered_words_after_the_message_they_answered_and_leaves_thinking_out(make_rig, client):
    rig = make_rig()
    started, release = asyncio.Event(), asyncio.Event()

    async def slow(**kwargs):
        started.set()
        await release.wait()
        return chat("The old module looks weak.", send("I will replace the module."), ("local_time", {}))

    client.chats = [slow, chat("", send("Checking the rest."), ("local_time", {})), chat("", send("Kept the module")), chat("Private."), chat("Next answer")]
    first = asyncio.create_task(typed(rig, "Review the project"))
    await asyncio.wait_for(started.wait(), 2)
    await typed(rig, "Keep that module unchanged")
    release.set()
    result = await first
    kinds = [m["kind"] for m in rig.history.messages([result["turn_id"]])[result["turn_id"]] if m["kind"] != "event"]
    assert kinds == ["reply", "reply", "reply"]
    await typed(rig, "What comes next?")
    [prompt] = [m["content"] for m in client.chat_calls[-1]["messages"]
                if m["role"] == "user" and "Review the project" in str(m["content"])]
    order = ["owner: Review the project", "Raphael: I will replace the module.", "owner: Keep that module unchanged",
             "Raphael: Checking the rest.", "Raphael: Kept the module"]
    assert [prompt.index(line) for line in order] == sorted(prompt.index(line) for line in order)
    assert "The old module looks weak" not in prompt


async def test_a_file_waits_for_its_own_turn_and_words_typed_behind_it_join_that_turn_at_its_first_step(make_rig, client):
    from raphael_core.services.attachments import Attachment
    rig = make_rig()
    started, release = asyncio.Event(), asyncio.Event()

    async def slow(**kwargs):
        started.set()
        await release.wait()
        return chat("Report done")

    client.chats = [slow, chat("File read for 2026")]
    first = asyncio.create_task(typed(rig, "Write the report"))
    await asyncio.wait_for(started.wait(), 2)
    filed = await asyncio.wait_for(rig.service.ask("file", "Read the attached file", "en", "app",
                                                   attachments=[Attachment("sample.txt", "text/plain", b"example")]), .5)
    behind = await asyncio.wait_for(typed(rig, "Use the 2026 numbers"), .5)
    assert filed["status"] == behind["status"] == "queued"
    release.set()
    assert (await first)["text"] == "Report done"
    await until(lambda: len(client.chat_calls) == 2 and not rig.service._drains)
    assert "Use the 2026 numbers" not in str(client.chat_calls[0]["messages"])
    said = str(client.chat_calls[1]["messages"])
    assert said.index("Read the attached file") < said.index("Use the 2026 numbers")
    assert rig.service._inbox.get(filed["turn_id"])["outcome"] == "completed"
    assert rig.service._inbox.get(behind["turn_id"])["outcome"] == "steered"


async def test_input_after_the_loop_finishes_starts_a_new_turn(make_rig, client):
    rig = make_rig()
    client.chats = [chat("First answer"), chat("Second answer")]
    await typed(rig, "First request")
    result = await typed(rig, "Arrived at the finish boundary")
    assert not result.get("steered")
    assert result["text"] == "Second answer"


async def test_input_during_a_plain_final_keeps_both_answers_in_read_order(make_rig, client):
    rig = make_rig()
    started, release = asyncio.Event(), asyncio.Event()

    async def finishing(**kwargs):
        started.set()
        await release.wait()
        return chat("The old answer")

    client.chats = [finishing, chat("Answer including the addition"), chat("Next answer")]
    first = asyncio.create_task(typed(rig, "Start"))
    await asyncio.wait_for(started.wait(), 2)
    extra = await typed(rig, "The final condition")
    assert extra["steered"]
    release.set()
    result = await first
    assert result["text"] == "The old answer\n\nAnswer including the addition"
    assert client.chat_calls[-1]["messages"][-1] == {"role": "user", "content": "The final condition"}
    from raphael_core.messaging.words import plain_replies
    replies = [m for m in rig.history.messages([result["turn_id"]])[result["turn_id"]] if m["kind"] == "reply"]
    assert plain_replies([m["text"] for m in replies]) == ["The old answer", "Answer including the addition"]
    await typed(rig, "What comes next?")
    [prompt] = [m["content"] for m in client.chat_calls[-1]["messages"]
                if m["role"] == "user" and "The final condition" in str(m["content"])]
    assert replies[0]["after_turn_id"] < rig.history.get(extra["turn_id"]).read_id <= replies[1]["after_turn_id"]
    assert prompt.count("The old answer") == prompt.count("Answer including the addition") == 1
    assert prompt.index("The old answer") < prompt.index("owner: The final condition") < prompt.index("Answer including the addition")
    assert prompt.count("The final condition") == 1


async def test_a_running_tool_finishes_once_before_owner_input_reaches_the_model(make_rig, client, monkeypatch):
    from raphael_core.agent.tools import ToolResult
    rig = make_rig()
    started, release = asyncio.Event(), asyncio.Event()
    completed = []

    async def search(*args):
        started.set()
        await release.wait()
        completed.append("search")
        return ToolResult("web_search", True, {"answer": "Found"})

    monkeypatch.setattr(rig.service._tools, "web_search", search)
    client.chats = [chat("Searching", ("web_search", {"query": "original"})), chat("Done")]
    first = asyncio.create_task(typed(rig, "Search"))
    await asyncio.wait_for(started.wait(), 2)
    assert (await typed(rig, "Include 2026"))["steered"]
    assert not first.done()
    release.set()
    await first
    assert completed == ["search"]
    from raphael_core.agent.progress_updates import HANDOVER
    *_, request, result, note, words = client.chat_calls[-1]["messages"]
    assert [request["role"], result["role"]] == ["assistant", "tool"]
    assert HANDOVER in note["content"] and words == {"role": "user", "content": "Include 2026"}


async def test_input_after_admission_closes_becomes_a_new_turn_even_before_the_old_rpc_returns(make_rig, client, monkeypatch):
    rig = make_rig()
    finalizing, release = asyncio.Event(), asyncio.Event()
    answer = rig.service._answer

    async def hold(*args, **kwargs):
        reply = await answer(*args, **kwargs)
        if reply.get("text") == "First answer":
            finalizing.set()
            await release.wait()
        return reply

    monkeypatch.setattr(rig.service, "_answer", hold)
    client.chats = [chat("First answer"), chat("Second answer")]
    first = asyncio.create_task(typed(rig, "First request"))
    await asyncio.wait_for(finalizing.wait(), 2)
    second = asyncio.create_task(typed(rig, "Last instant"))
    release.set()
    await first
    assert (await second)["status"] == "queued"
    await until(lambda: any(t.text == "Second answer" for t in rig.service._history.list()))
    assert {turn["question"] for turn in await rig.turns()} == {"First request", "Last instant"}
