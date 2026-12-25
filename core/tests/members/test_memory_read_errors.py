import pytest

from .test_answering import client, setup, live_said, member, typed  # noqa: F401


@pytest.mark.parametrize("encoding", ["utf-8", "big5"])
async def test_raphael_and_a_member_answer_when_shared_memory_has_a_different_encoding(setup, client, encoding):
    rig, team = setup
    rig.settings.set("memory_background", False)
    mira = member(team, name="Mira")
    shared = team.memory.homes.root / "shared/USER.md"
    shared.write_bytes("主人喜歡喝茶\n".encode(encoding))

    client.chats = [live_said("Good morning.")] * 2
    answers = [(await typed(rig, "Good morning", identifier, language="en"))["text"] for identifier in (0, mira.id)]

    assert answers == ["Good morning.", "Good morning."]
    for call in client.chat_calls:
        assert ("主人喜歡喝茶" in str(call["messages"])) == (encoding == "utf-8")
    assert shared.read_bytes() == "主人喜歡喝茶\n".encode(encoding)
