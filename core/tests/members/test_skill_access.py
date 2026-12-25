import pytest

from agent.test_narration import chat, use
from raphael_core.management import publish
from .test_answering import client, live_said, member, setup, typed  # noqa: F401
from .test_skill_packages import document


def names(team, member_id):
    return sorted(skill["name"] for skill in team.members.capabilities.skills(member_id, details=False))


async def approved(rig, client, action, arguments):
    client.chats = [chat("", use(*publish(action, arguments))), live_said("Say yes."), live_said("Done.")]
    asked = await typed(rig, "Set up the skill for the chosen members", 0, language="en")
    assert asked["status"] == "confirm", asked
    await rig.confirm(asked["confirm"]["id"])


@pytest.mark.parametrize("name", ["pdf-fill", "invoice"])
async def test_installing_for_one_member_keeps_the_teams_skills_available(setup, client, name):
    rig, team = setup
    team.members.register(rig.rpc)
    ada, bob = member(team, name="Ada"), member(team, name="Bob")
    await rig.call("skills.library.import", {"text": document("pdf-read")})
    assert names(team, bob.id) == ["pdf-read"]
    await approved(rig, client, "member_library_import", {"text": document(name), "access": [ada.id]})
    assert names(team, ada.id) == sorted(["pdf-read", name])
    assert names(team, bob.id) == ["pdf-read"]
    assert len((await rig.call("skills.library.list", {}))["packages"]) == 2


@pytest.mark.parametrize("name", ["client-letter", "letter"])
async def test_installing_for_everyone_keeps_a_restricted_skill_restricted(setup, client, name):
    rig, team = setup
    team.members.register(rig.rpc)
    ada, bob = member(team, name="Ada"), member(team, name="Bob")
    await rig.call("skills.library.import", {"text": document("client-prices"), "access": [ada.id]})
    assert names(team, bob.id) == []
    await approved(rig, client, "member_library_import", {"text": document(name), "access": "all"})
    assert names(team, bob.id) == [name]
    assert names(team, ada.id) == sorted(["client-prices", name])


@pytest.mark.parametrize("action", ["import", "update"])
@pytest.mark.parametrize("who", ["raphael", "member"])
async def test_skill_access_can_be_limited_to_raphael_or_one_member(setup, client, who, action):
    rig, team = setup
    team.members.register(rig.rpc)
    ada = member(team, name="Ada")
    target, other = (0, ada.id) if who == "raphael" else (ada.id, 0)
    arguments = {"text": document("notes")}
    if action == "update":
        package = (await rig.call("skills.library.import", arguments))["package"]
        arguments = {"key": package["key"]}
    await approved(rig, client, "member_library_" + action, {**arguments, "access": [target]})
    [package] = (await rig.call("skills.library.list", {}))["packages"]
    assert package["access"] == [target]
    assert names(team, target) == ["notes"]
    assert names(team, other) == []


async def test_two_skills_chosen_for_the_same_member_can_be_shared_independently(rig):
    for name in ("pdf-read", "pdf-fill"):
        await rig.call("skills.library.import", {"text": document(name), "access": [0]})
    packages = (await rig.call("skills.library.list", {}))["packages"]
    assert [package["name"] for package in packages] == ["pdf-fill", "pdf-read"]
    await rig.call("skills.library.update", {"key": packages[0]["key"], "access": "all"})
    assert (await rig.call("skills.library.list", {}))["packages"][1]["access"] == [0]
