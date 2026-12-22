import asyncio

import pytest

from raphael_core.members.library import snapshot

from .test_narration import chat, typed
from .test_service import make_rig  # noqa: F401


def page(title):
    return chat("", ("show_page", dict(title=title, html=f"<p>{title}</p>")))


def titles(view):
    return [card["title"] for card in view["pages"]]


def library(rig):
    return sorted(item["name"] for item in snapshot(rig.conn, 0)["files"])


async def edit(rig, turn_id, session, text):
    return await rig.call("agent.ask", {"member_id": 0, "session_id": session, "text": text, "source": "app", "ui_language": "en",
                                        "replace_turn_id": turn_id})


async def version(rig, turn_id, number):
    return (await rig.call("agent.history.version", {"turn_id": turn_id, "version": number}))["turn"]


@pytest.mark.parametrize("words", ["Here is the report.", ""])
async def test_an_edit_leaves_the_page_of_each_earlier_answer_with_its_version(make_rig, client, words):
    rig = make_rig()
    client.chats = [page("Spring report"), chat(words)]
    turn_id = (await typed(rig, "Report on spring"))["turn_id"]
    client.chats = [page("Summer report"), chat("Here is summer.")]
    await edit(rig, turn_id, "two", "Report on summer")
    client.chats = [chat("Four.")]
    await edit(rig, turn_id, "three", "What is two and two?")
    [newest] = await rig.turns()
    assert (newest["version"], newest["versions"], titles(newest)) == (3, 3, [])
    assert [titles(await version(rig, turn_id, number)) for number in (1, 2, 3)] == [["Spring report"], ["Summer report"], []]
    assert library(rig) == ["Spring report", "Summer report"]
    client.chats = [chat("Yes.")]
    await typed(rig, "Are you sure?")
    assert not any("Spring report" in str(call["messages"]) or "Summer report" in str(call["messages"]) for call in client.chat_calls[-2:])
    assert (await rig.call("agent.history.delete", {"turn_id": turn_id}))["deleted"] == 1
    assert library(rig) == [] and rig.conn.execute("SELECT COUNT(*) FROM page_revisions").fetchone()[0] == 0


async def test_an_edit_taken_back_gives_the_page_back_to_the_answer_it_belongs_to(make_rig, client):
    rig = make_rig()
    client.chats = [page("Spring report"), chat("Here is the report.")]
    turn_id = (await typed(rig, "Report on spring"))["turn_id"]
    thinking = asyncio.Event()

    async def never(**kwargs):
        thinking.set()
        await asyncio.Event().wait()

    client.chats = [never]
    asked = asyncio.create_task(edit(rig, turn_id, "two", "Report on summer"))
    await asyncio.wait_for(thinking.wait(), 5)
    stopped = await rig.call("agent.history.stop", {"session_id": "two", "member_id": 0, "turn_id": turn_id})
    await asyncio.gather(asked, return_exceptions=True)
    assert [item["text"] for item in stopped["returned"]] == ["Report on summer"]
    [current] = await rig.turns()
    assert (current["question"], titles(current), "versions" in current) == ("Report on spring", ["Spring report"], False)
    client.chats = [chat("Yes.")]
    await typed(rig, "Is it done?")
    assert "Spring report" in str(client.chat_calls[-1]["messages"])
