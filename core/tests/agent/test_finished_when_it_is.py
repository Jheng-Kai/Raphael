import asyncio
from types import SimpleNamespace

import pytest

from raphael_core.members.service import MembersService

from .test_narration import chat, typed
from .test_service import make_rig  # noqa: F401


@pytest.fixture
async def told(make_rig, conn, tmp_path):  # noqa: F811
    notices = []
    members = MembersService(conn, tmp_path, background=SimpleNamespace(),
                             notify=lambda method, data: notices.append(data["kind"]) if method == "member.notice" else None)

    def changed(method, data):
        if method == "agent.turn" and not data.get("activity_only"):
            members.turn_arrived(data["turn_id"])

    rig = make_rig(team=members, notify=changed)
    members.register(rig.rpc)
    await rig.call("members.update", {"id": 0, "notify": True})
    yield rig, notices
    await members.aclose()


@pytest.mark.parametrize("words", [[], ["I meant tomorrow"], ["I meant tomorrow", "In the morning"]], ids=["none", "one", "two"])
async def test_words_that_join_running_work_do_not_tell_that_it_is_finished(told, client, words):
    rig, notices = told
    entered, release = asyncio.Event(), asyncio.Event()

    async def slow(**kwargs):
        entered.set()
        await release.wait()
        return chat("", ("local_time", {}))

    client.chats = [slow, chat("The meeting is tomorrow.")]
    working = asyncio.create_task(typed(rig, "Check the meeting time"))
    try:
        await asyncio.wait_for(entered.wait(), 5)
        for text in words:
            await typed(rig, text)
        assert notices == [] and not working.done()
    finally:
        release.set()
        await working
    assert notices == ["finished"] and all(text in str(client.chat_calls[-1]["messages"]) for text in words)
