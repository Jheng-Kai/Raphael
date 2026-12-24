from .test_message_edits import team_rig
from .test_narration import chat, typed, use
from .test_plugins import calls, plugins
from .test_service import make_rig


async def allowed(make_rig, team_rig, plugins, calls, client, take_away):
    await plugins.connect(note="T2")
    rig = make_rig(team=team_rig.members, plugins=plugins.hub)
    team_rig.members.register(rig.rpc)
    rig.settings.set("action_mode", "ask")
    client.chats = [chat("Saving.", use("Notes__note", {"text": "example"})), chat("Finished.")]
    asked = await typed(rig, "Save an example", member_id=team_rig.member)
    assert asked["status"] == "confirm"
    if take_away:
        await rig.call("members.update", {"id": team_rig.member, "tools": []})
    await rig.confirm(asked["confirm"]["id"])
    [told] = [m["content"] for m in client.chat_calls[-1]["messages"] if m["role"] == "tool"]
    return calls, told


async def test_withdrawing_a_tool_before_approval_reports_no_call(make_rig, team_rig, plugins, calls, client):
    made, told = await allowed(make_rig, team_rig, plugins, calls, client, True)
    assert made == []
    assert "Not sent." in told and "so it was made" not in told


async def test_the_member_hears_when_the_approved_call_was_made(make_rig, team_rig, plugins, calls, client):
    made, told = await allowed(make_rig, team_rig, plugins, calls, client, False)
    assert made == ["note"] and "so it was made" in told

