import pytest

from agent.test_narration import chat
from raphael_core.protocol import RpcError

from .test_answering import client, live_said, member, setup, typed  # noqa: F401


@pytest.mark.parametrize("note, password", [
    ("The guest Wi-Fi password is hunter22", "hunter22"), ("The guest Wi-Fi password is sunflower22", "sunflower22"),
    ("The guest Wi-Fi password is marmalade", "marmalade"), ("The guest Wi-Fi 密碼：marmalade", "marmalade"),
])
async def test_a_password_a_member_writes_in_its_log_is_kept_nowhere(setup, client, conn, note, password):  # noqa: F811
    rig, team = setup
    client.chats = [chat("Noting it.", ("memory_log", {"body": note})), live_said("Noted.")]
    assert (await typed(rig, "Write down what you set up", 0, language="en"))["text"] == "Noted."
    [log] = (team.memory.homes.home(0) / "memory/log").glob("*.md")
    [event] = conn.execute("SELECT redacted_args FROM turn_tool_events WHERE tool='memory_log'").fetchall()
    found = team.memory.session_search(0, "guest").data["hits"]
    for kept in (log.read_text(encoding="utf-8"), event[0], found[0]["snippet"]):
        assert "guest" in kept and password[1:] not in kept


@pytest.mark.parametrize("password", ["hunter22", "sunflower22"])
async def test_a_password_is_refused_as_a_memory_and_in_a_shared_member(setup, client, password):  # noqa: F811
    rig, team = setup
    entry = f"辦公室 Wi-Fi 密碼 {password}"
    client.chats = [chat("Saving it.", ("memory_update", {"target": "memory", "operations": [{"action": "add", "content": entry}]})),
                    live_said("I may not keep passwords.")]
    await typed(rig, "Remember how to get on the office network", 0, language="en")
    assert team.memory.own(0).entries() == []
    team.members.register(rig.rpc)
    shop = member(team, name="Shop", instructions=f"登入商店後台回覆客人，帳號 shop 密碼 {password}")
    with pytest.raises(RpcError, match="Remove private credentials"):
        await rig.call("members.template", {"action": "export", "id": shop.id})
