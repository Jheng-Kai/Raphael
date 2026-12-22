import pytest

from agent.test_narration import chat, use
from raphael_core.management import publish
from raphael_core.members.store import MemberError
from .test_admin import member_rpc  # noqa: F401
from .test_answering import client, setup, member, typed, live_said  # noqa: F401
from .test_skill_packages import archive, document, upload


async def copied(setup, client, original):
    rig, team = setup
    rig.settings.set("action_mode", "direct")
    client.chats = [chat("", use(*publish("member_duplicate", {"id": original.id}))), live_said("Copied.")]
    result = await typed(rig, f"Make a copy of {original.name}", 0, language="en")
    assert result["status"] == "done"
    [copy] = [each for each in team.members.store.members() if each.id != original.id]
    return team.members, copy


@pytest.mark.parametrize("tools", [("gmail",), None])
async def test_a_copy_may_use_only_the_apps_the_original_may_use(setup, client, tools):
    original = member(setup[1], name="Writer", role="Write", tools=None if tools is None else list(tools))
    service, copy = await copied(setup, client, original)
    assert copy.role == "Write"
    assert copy.tools == tools
    assert service.speaker(copy.id).uses_plugin("mcp:notion/update_page") == service.speaker(original.id).uses_plugin("mcp:notion/update_page")


@pytest.mark.parametrize("files", [{"form.md": b"The form"}, {}])
async def test_a_copy_has_its_skills_whole(setup, client, files):
    rig, team = setup
    original = member(team, name="Writer", role="Write")
    text = document("report") + ("\nFill form.md." if files else "")
    package = archive([("report/SKILL.md", text.encode()), *((f"report/{name}", data) for name, data in files.items())])
    await rig.call("members.skills.import", {"member_id": original.id, **upload("report.zip", package)})
    service, copy = await copied(setup, client, original)
    assert text in service.skill_read(copy.id, "report")
    for name, data in files.items():
        assert service.skill_file(original.id, "report", name) == data.decode()
        try:
            said = service.skill_file(copy.id, "report", name)
        except MemberError as error:
            said = str(error)
        assert said == data.decode()
