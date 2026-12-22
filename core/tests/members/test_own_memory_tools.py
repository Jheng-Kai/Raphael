import json

import pytest

from agent.test_narration import chat, use

from .test_answering import client, live_said, member, setup, typed  # noqa: F401

MIRAS = "The owner's dentist is Dr. Lin.\n"
RAPHAELS = "The owner's wedding day is the third of May.\n"


@pytest.fixture
def two(setup):  # noqa: F811
    rig, team = setup
    team.members.register(rig.rpc)
    team.memory.register(rig.rpc)
    mira = member(team, name="Mira", instructions="")
    team.memory.own(0).edit_document(RAPHAELS, None)
    team.memory.own(mira.id).edit_document(MIRAS, None)
    rig.settings.set("action_mode", "direct")
    return rig, team, mira.id


@pytest.mark.parametrize("asked", ["Raphael", "Mira"])
async def test_a_member_told_to_clear_its_memory_forgets_and_no_other_member_does(two, client, asked):  # noqa: F811
    rig, team, mira = two
    own, other = (0, mira) if asked == "Raphael" else (mira, 0)
    kept = team.memory.own(other).read()
    client.chats = [chat("Looking for it.", ("find_tools", {"query": "clear memory"})), chat("Clearing it.", use("memory_clear", {})),
                    live_said("I ask you first."), live_said("My memory is empty now.")]
    question = await typed(rig, "Clear your memory", own, language="en")
    assert question["status"] == "confirm" and asked in question["confirm"]["text"]
    assert team.memory.own(own).read()
    assert (await rig.confirm(question["confirm"]["id"]))["text"] == "My memory is empty now."
    assert (team.memory.own(own).read(), team.memory.own(other).read()) == ("", kept)


@pytest.mark.parametrize("asked", ["Raphael", "Mira"])
async def test_a_member_told_to_rewrite_its_memory_reads_and_writes_its_own(two, client, asked):  # noqa: F811
    rig, team, mira = two
    own, other = (0, mira) if asked == "Raphael" else (mira, 0)
    mine, kept, shown = team.memory.own(own).read(), team.memory.own(other).read(), []

    def rewrite(**kwargs):
        answer = [message["content"] for message in kwargs["messages"] if message.get("role") == "tool"][-1]
        view = json.loads(answer[answer.index("\n{"):answer.rindex("}") + 1])
        shown.append(view["text"])
        return chat("Writing it.", use("memory_document_update", {"text": "The owner likes tea.", "revision": view["revision"]}))

    client.chats = [chat("Looking for it.", ("find_tools", {"query": "memory document"})),
                    chat("Reading it.", use("memory_document_read", {})), rewrite, live_said("I rewrote it.")]
    assert (await typed(rig, "Replace everything in your memory", own, language="en"))["text"] == "I rewrote it."
    assert shown == [mine]
    assert (team.memory.own(own).read(), team.memory.own(other).read()) == ("The owner likes tea.\n", kept)


async def test_a_member_still_reaches_the_shared_memory_and_that_of_a_member_it_names(two):
    _, team, mira = two
    admin = team.members.admin_tool
    assert (await admin(mira, "memory_document_read", {"member_id": 0}, interactive=True))["text"] == RAPHAELS
    shared = await admin(mira, "memory_document_read", {"space": "shared"}, interactive=True)
    await admin(mira, "memory_document_update", {"space": "shared", "text": "Tea at five.", "revision": shared["revision"]}, interactive=True)
    assert (await admin(0, "memory_document_read", {"space": "shared"}, interactive=True))["text"] == "Tea at five.\n"
    assert (team.memory.own(0).read(), team.memory.own(mira).read()) == (RAPHAELS, MIRAS)
