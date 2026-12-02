import asyncio
from types import SimpleNamespace

import pytest

from raphael_core.brain.openrouter import OpenRouterError
from second_conversation import another_conversation

from .test_service import make_rig, until  # noqa: F401
from .test_narration import typed
from .test_owner_questions import wired  # noqa: F401
from .test_unread_steering import answer, settled
from .test_send_now import ask_with_file
from .test_background_unread_steering import start_task
from background.conftest import Rig as BackgroundRig, plugins, report  # noqa: F401


def held_task(agent, background, way="done"):
    state = SimpleNamespace(started=asyncio.Event(), release=asyncio.Event(), cut=False)

    async def thinking(**kwargs):
        state.started.set()
        try:
            await state.release.wait()
        except asyncio.CancelledError:
            state.cut = True
            raise
        if way == "failed":
            raise OpenRouterError(400, "bad_request", "The request was refused")
        return report("The visit is planned.")

    background.client.replies = [thinking]
    origin, task_id = start_task(agent, background)
    return state, origin, task_id


async def declined(*args, **kwargs):
    return False


async def say(agent, kind):
    if kind == "file":
        return await ask_with_file(agent, "with-file", "Request B")
    params = {"session_id": "said", "text": "Request B", "ui_language": "en", "source": kind}
    return await asyncio.wait_for(agent.call("agent.ask", params), 2)


@pytest.mark.parametrize("kind", ["app", "voice", "file"])
async def test_a_message_the_background_work_does_not_take_waits_until_that_work_ends(wired, client, monkeypatch, kind):
    agent, background = wired
    state, _, task_id = held_task(agent, background)
    await asyncio.wait_for(state.started.wait(), 5)
    monkeypatch.setattr(background.service, "steer", declined)
    client.chats = [answer("Answer to B")]
    said = await say(agent, kind)
    assert said == {"status": "queued", "turn_id": said["turn_id"]}
    await asyncio.sleep(0.05)
    assert agent.service._inbox.get(said["turn_id"])["state"] == "queued"
    assert not client.chat_calls and not agent.service._drains
    state.release.set()
    await until(lambda: settled(agent, said["turn_id"]) and not agent.service._drains)
    assert background.task(task_id).state == "done"
    assert agent.service._inbox.get(said["turn_id"])["outcome"] == "completed"
    assert agent.service.turn(said["turn_id"]).text == "Answer to B"
    assert len(client.chat_calls) == 1 and "Request B" in str(client.chat_calls[0]["messages"])


@pytest.mark.parametrize("way", ["failed", "stopped", "worker gone"])
async def test_the_queue_starts_by_itself_however_the_background_work_ends(wired, client, way):
    agent, background = wired
    state, _, task_id = held_task(agent, background, way)
    await asyncio.wait_for(state.started.wait(), 5)
    client.chats = [answer("Answer to B")]
    said = await say(agent, "file")
    assert said["status"] == "queued"
    if way == "stopped":
        await background.rpc.call("worker.cancel", {"task_id": task_id})
    elif way == "worker gone":
        background.links.last.kill()
    state.release.set()
    await until(lambda: settled(agent, said["turn_id"]) and not agent.service._drains)
    assert background.task(task_id).state != "running"
    assert agent.service._inbox.get(said["turn_id"])["outcome"] == "completed"
    assert len(client.chat_calls) == 1


async def test_a_message_queued_behind_background_work_starts_once_after_a_restart(wired, make_rig, conn, plugins, client,
                                                                                  monkeypatch):
    agent, background = wired
    state, _, task_id = held_task(agent, background)
    await asyncio.wait_for(state.started.wait(), 5)
    monkeypatch.setattr(background.service, "steer", declined)
    said = await say(agent, "app")
    assert said["status"] == "queued"
    await background.service.aclose()
    assert background.task(task_id).state not in ("queued", "running")
    assert not client.chat_calls
    fresh = BackgroundRig(conn, plugins)
    try:
        client.chats = [answer("Answer to B")]
        restarted = make_rig(background=fresh.service, plugins=plugins.hub, gate=fresh.gate)
        restarted.service.start()
        await until(lambda: settled(restarted, said["turn_id"]) and not restarted.service._drains)
        assert restarted.service._inbox.get(said["turn_id"])["outcome"] == "completed"
        assert len(client.chat_calls) == 1
    finally:
        await fresh.close()


async def test_a_task_waiting_only_on_a_colleague_leaves_the_conversation_free(wired, client):
    agent, background = wired
    conversation = agent.service.conversations.main()
    origin = agent.history.add(session_id="work", question="Plan the visit", route="delegate", prefix="", text="",
                               status="running", source="app", conversation_id=conversation)
    store = background.service._store
    task_id = store.create(session_id="work", language="en", text="Plan the visit")
    background.service.attach_turn(task_id, origin)
    assert background.service.busy(0, conversation)
    store.start(task_id)
    store.pause_for_children(task_id, {"spec": {"task_id": task_id, "system": "", "user": "Plan the visit"}, "messages": []})
    assert not background.service.busy(0, conversation)
    client.chats = [answer("Answer to B")]
    said = await say(agent, "file")
    assert said["text"] == "Answer to B"


async def test_a_quick_question_waits_for_the_background_task_queued_in_its_conversation(wired, client, conn):
    agent, background = wired
    first, _, first_task = held_task(agent, background)
    await asyncio.wait_for(first.started.wait(), 5)
    quick = another_conversation(conn)
    origin = agent.history.add(session_id="later", question="Sort the photos", route="delegate", prefix="", text="",
                               status="running", source="app", conversation_id=quick)
    later = background.service.submit(session_id="later", text="Sort the photos", language="en", model="fake/model")
    background.service.attach_turn(later, origin)
    background.client.replies.append(report("The photos are sorted."))
    assert background.task(later).state == "queued"

    async def reply(**kwargs):
        assert background.task(later).state == "done"
        return answer("Answer to B")

    client.chats = [reply]
    said = await asyncio.wait_for(agent.call("agent.ask", {"session_id": "quick", "text": "Request B", "ui_language": "en",
                                                            "source": "app", "destination": "quick",
                                                            "conversation_id": quick}), 2)
    assert said == {"status": "queued", "turn_id": said["turn_id"]}
    assert not client.chat_calls
    first.release.set()
    await until(lambda: settled(agent, said["turn_id"]) and not agent.service._drains)
    assert background.task(first_task).state == "done"
    assert agent.service.turn(said["turn_id"]).text == "Answer to B"
    assert len(client.chat_calls) == 1


async def test_send_now_ends_the_background_task_and_starts_the_message_once_it_has_ended(wired, client):
    agent, background = wired
    state, _, task_id = held_task(agent, background)
    await asyncio.wait_for(state.started.wait(), 5)
    service = background.service

    async def reply(**kwargs):
        assert background.task(task_id).state == "cancelled" and state.cut
        assert task_id not in service._runs and task_id not in service._active
        return answer("Answer to B")

    client.chats = [reply]
    queued = await say(agent, "file")
    assert queued["status"] == "queued"
    sent = await agent.call("agent.history.send_now", {"session_id": "with-file", "member_id": 0, "turn_id": queued["turn_id"]})
    assert sent == {"sent": True, "stopped": True}
    assert background.task(task_id).state == "cancelled" and state.cut
    assert task_id not in service._runs and task_id not in service._active
    await until(lambda: settled(agent, queued["turn_id"]) and not agent.service._drains)
    assert agent.service._inbox.get(queued["turn_id"])["outcome"] == "completed"
    assert agent.service.turn(queued["turn_id"]).text == "Answer to B"
    assert len(client.chat_calls) == 1 and len(background.client.chat_calls) == 1
    assert not [params for method, params in background.notifications if method == "worker.report"]


async def test_words_the_ended_task_still_held_go_ahead_of_the_message_sent_now(wired, client):
    agent, background = wired
    state, _, task_id = held_task(agent, background)
    await asyncio.wait_for(state.started.wait(), 5)
    held = await asyncio.wait_for(typed(agent, "Request A"), 2)
    assert held["steered"] is True
    assert background.service.words_held() == {held["turn_id"]}
    client.chats = [answer("Answer to A"), answer("Answer to B")]
    queued = await say(agent, "file")
    assert queued["status"] == "queued"
    sent = await agent.call("agent.history.send_now", {"session_id": "with-file", "member_id": 0, "turn_id": queued["turn_id"]})
    assert sent["sent"] is True
    await until(lambda: settled(agent, held["turn_id"]) and settled(agent, queued["turn_id"]) and not agent.service._drains)
    assert background.task(task_id).state == "cancelled"
    assert [agent.service.turn(said["turn_id"]).text for said in (held, queued)] == ["Answer to A", "Answer to B"]
    first, second = (str(call["messages"]) for call in client.chat_calls)
    assert "Request A" in first and "Request B" not in first and "Request B" in second
    assert "Request A" not in str(background.client.chat_calls)
