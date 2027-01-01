import json

import pytest

from agent.test_narration import chat
from test_chat_setup_share import rig  # noqa: F401
from .test_answering import live_said
from .test_skill_import_limits import skill_folder
from .test_skill_packages import document


@pytest.mark.parametrize("skill", ["imported", "learned"])
async def test_a_member_with_an_imported_skill_can_be_shared_as_a_template(rig, tmp_path, skill):
    capabilities = rig.team.members.capabilities
    if skill == "imported":
        source = skill_folder(tmp_path / "downloads", "check-facts", {"refs/guide.md": "Public guide"})
        await rig.agent.call("members.skills.import", {"member_id": rig.member.id, "source": str(source)})
    else:
        capabilities.keep_skill(rig.member.id, "learned", document("check-facts"))
    assert [item["name"] for item in capabilities.owned_skills(rig.member.id)] == ["check-facts"]
    rig.brain.chats = [chat("", ("share_template", {"description": "I make public guides clear."})), live_said("Review the card.")]
    await rig.ask("share-template")
    [turn] = await rig.agent.turns(member_id=rig.member.id)
    told = json.dumps(rig.brain.chat_calls[-1]["messages"][-1], ensure_ascii=False)[:200]
    assert [card["state"] for card in turn.get("templates", [])] == ["draft"], told
    card = await rig.agent.call("members.template_card", {"id": turn["templates"][0]["id"]})
    [shared] = card["template"]["skills"]
    assert "check-facts" in shared["text"]
    if skill == "imported":
        assert shared["files"] == {"refs/guide.md": "Public guide"}
        assert str(source) not in json.dumps(card)


async def test_a_refused_skill_explains_why_the_template_cannot_be_shared(rig, tmp_path):
    source = skill_folder(tmp_path, "check-facts")
    await rig.agent.call("members.skills.import", {"member_id": rig.member.id, "source": str(source)})
    capabilities = rig.team.members.capabilities
    [skill] = capabilities.owned_skills(rig.member.id)
    capabilities._path(rig.member.id, skill["id"]).write_bytes(b"\xff")
    rig.brain.chats = [chat("", ("share_template", {"description": "I make public guides clear."})), live_said("Unable to share.")]
    await rig.ask("share-template")
    [turn] = await rig.agent.turns(member_id=rig.member.id)
    assert not turn.get("templates")
    told = json.dumps(rig.brain.chat_calls[-1]["messages"])
    assert "SKILL.md must be UTF-8" in told
    assert str(source) not in told
