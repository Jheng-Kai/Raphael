import asyncio

import pytest

from raphael_core.worker.loop import Call, Stop, Turn
from raphael_core.worker.owner_input import OwnerInput

from .test_loop import FakeHost, ask, report, run
from .test_runner import core, spec, calling, final  # noqa: F401


def test_each_ticket_is_told_once_at_the_moment_its_words_are_read():
    told = []
    inbox = OwnerInput()
    inbox.on_read = told.append
    inbox.add("Keep the prices", ticket=1)
    inbox.add("Said on a phone")
    assert told == []
    assert [message["content"] for message in inbox.drain()] == ["Keep the prices", "Said on a phone"]
    inbox.mark_consumed(1)
    inbox.add("And the totals", ticket=2)
    inbox.mark_consumed(2)
    assert told == [1, 2] and inbox.consumed(1) and inbox.consumed(2)


def test_a_hand_off_keeps_ticketed_words_unread_for_their_inbox_and_gives_back_the_rest():
    told = []
    inbox = OwnerInput()
    inbox.on_read = told.append
    inbox.add("Said on a phone")
    inbox.add("Keep the prices", ticket=5)
    assert inbox.set_aside() == [{"role": "user", "content": "Said on a phone"}]
    assert inbox.closed and not inbox.add("Too late", ticket=6)
    assert inbox.leftover() == [5] and told == [] and not inbox.consumed(5)


async def test_worker_delivers_owner_words_after_the_running_tool_without_cancelling_it(core):
    started, release = asyncio.Event(), asyncio.Event()

    async def tool():
        started.set()
        await release.wait()
        return {"ok": True, "content": "Saved"}

    core.chats = [calling(), final()]
    core.tools = [tool]
    running = asyncio.create_task(core.a.request("task.run", spec()))
    await asyncio.wait_for(started.wait(), 2)
    assert (await core.a.request("task.steer", {"task_id": 7, "text": "Keep the original file too"}))["accepted"]
    release.set()
    assert (await running)["status"] == "done"
    assert core.chat_requests[-1]["messages"][-1] == {"role": "user", "content": "Keep the original file too"}
    assert len(core.tool_requests) == 1
    assert not (await core.a.request("task.steer", {"task_id": 7, "text": "Too late"}))["accepted"]


async def test_worker_checks_the_inbox_when_a_final_reply_returns_and_hands_that_reply_to_the_host(core):
    started, release = asyncio.Event(), asyncio.Event()

    async def finishing():
        started.set()
        await release.wait()
        return final("Old result")

    core.chats = [finishing, final("New result")]
    running = asyncio.create_task(core.a.request("task.run", spec()))
    await asyncio.wait_for(started.wait(), 2)
    assert (await core.a.request("task.steer", {"task_id": 7, "text": "One more condition"}))["accepted"]
    release.set()
    assert "New result" in (await running)["final"]
    assert len(core.answered) == 1 and "Old result" in core.answered[0]


@pytest.mark.parametrize("refused", [False, True])
async def test_words_said_while_a_call_is_cut_off_are_read_by_the_request_that_asks_again(refused):
    inbox, told = OwnerInput(), []
    inbox.on_read = told.append

    async def cut():
        inbox.add("Keep the prices", ticket=1)
        return Turn("", [Call("c1", "Notes__look", None, '{"topic": "te')], finish_reason="length")

    work = Turn("", [ask("Notes__look", {"topic": "tea"}, "c2")])
    host = FakeHost([cut, *([Stop("failed", "bad_request")] if refused else []), work, report()])
    outcome = await run(host, owner_input=inbox)
    assert outcome.status == "done" and [name for _, name, _ in host.tool_calls] == ["Notes__look"]
    assert host.rooms == ([1, 2, 1, 1] if refused else [1, 2, 1])
    words = {"role": "user", "content": "Keep the prices"}
    assert all(asked[2] == words and asked.count(words) == 1 for asked in host.conversations[1:])
    assert [message["role"] for message in host.conversations[-1]] == ["system", "user", "user", "assistant", "tool"]
    assert told == [1]


@pytest.mark.parametrize("finish,incomplete", [("length", True), ("stop", False)])
async def test_the_host_is_told_when_the_reply_it_shows_before_new_words_was_cut_off(core, finish, incomplete):
    started, release = asyncio.Event(), asyncio.Event()

    async def finishing():
        started.set()
        await release.wait()
        return {"content": "and the last part", "calls": [], "finish_reason": finish}

    core.chats = [*({"content": f"part {n} ", "calls": [], "finish_reason": "length"} for n in range(4)), finishing, final("New result")]
    running = asyncio.create_task(core.a.request("task.run", spec()))
    await asyncio.wait_for(started.wait(), 2)
    assert (await core.a.request("task.steer", {"task_id": 7, "text": "One more condition"}))["accepted"]
    release.set()
    done = await running
    assert "New result" in done["final"] and "part 0" not in done["final"]
    assert core.answered == ["part 0 part 1 part 2 part 3 and the last part"] and core.cut_off == [incomplete]
