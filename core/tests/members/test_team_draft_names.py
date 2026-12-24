import asyncio
from types import SimpleNamespace

import pytest

from agent.conftest import FakeActions
from agent.test_narration import chat, use
from agent.test_service import Rig
from agent.test_unfinished_turn import retry
from raphael_core.agent.team_cards import proposal
from raphael_core.ui_languages import LANGUAGES

from .test_admin import member_rpc
from .test_admin_proposals import brain
from .test_answering import client, live_said, member, setup, typed

WORDS = "Plan each week around the launch, and write to me every Friday."


async def proposed(rig, client, second="Writer", first="Planner"):
    rig.settings.set("action_mode", "ask")
    client.chats = [
        chat("Planning the team.", use("member_create", {"name": first, "role": "Plans"}),
             use("member_create", {"name": second, "role": "Writes"})),
        live_said("Ready."), live_said("Done."), live_said("Hello."), live_said("Hello."),
    ]
    asked = await typed(rig, "Create a planner and a writer", 0, language="en")
    assert asked["status"] == "confirm"
    return asked["confirm"]


async def accept(rig, card, drafts):
    return await rig.call("agent.confirm", {"id": card["id"], "approved": True, "drafts": drafts})


async def test_one_taken_name_does_not_throw_away_what_the_owner_wrote_for_the_team(setup, client):
    rig, team = setup
    member(team, name="Nova", role="Ops")
    card = await proposed(rig, client)
    planner, writer = card["drafts"]
    edits = [{**planner, "instructions": WORDS, "group": "Launch"}, {**writer, "name": "Nova"}]
    before = team.members.store.members(), team.members.store.groups()
    again = await accept(rig, card, edits)
    assert again["status"] == "confirm"
    new = again["confirm"]
    assert new["id"] != card["id"] and new["drafts"] == edits
    assert "“Nova” is already taken" in new["text"]
    [turn] = await rig.turns()
    assert turn["status"] == "confirm" and turn["id"] == again["turn_id"]
    assert any("“Nova” is already taken" in m["text"] for m in turn["messages"] if m["kind"] == "reply")
    assert (team.members.store.members(), team.members.store.groups()) == before
    assert (await accept(rig, card, card["drafts"]))["turn_id"] == 0
    done = await accept(rig, new, [edits[0], {**edits[1], "name": "Nora"}])
    assert done["status"] == "done" and done["turn_id"] == again["turn_id"]
    roster = await rig.call("members.list", {})
    assert [item["name"] for item in roster["members"][1:]] == ["Nova", "Planner", "Nora"]
    assert roster["members"][2]["instructions"] == WORDS
    assert roster["members"][2]["group_id"] == roster["groups"][0]["id"]


async def test_a_taken_name_the_member_proposed_does_not_throw_away_what_the_owner_wrote(setup, client):
    rig, team = setup
    member(team, name="Nova", role="Ops")
    card = await proposed(rig, client, second="Nova")
    assert "“Nova” is already taken" in card["text"]
    planner, writer = card["drafts"]
    edits = [{**planner, "instructions": WORDS}, writer]
    again = await accept(rig, card, edits)
    assert again["status"] == "confirm" and again["confirm"]["drafts"] == edits
    assert not team.members.store.by_name("Planner")
    await rig.confirm(again["confirm"]["id"], approved=False)
    assert not team.members.store.by_name("Planner")


async def test_a_team_with_free_names_is_created_as_edited(setup, client):
    rig, team = setup
    member(team, name="Nova", role="Ops")
    card = await proposed(rig, client)
    assert "already taken" not in card["text"]
    planner, writer = card["drafts"]
    done = await accept(rig, card, [{**planner, "instructions": WORDS}, {**writer, "name": "Nora"}])
    assert done["status"] == "done"
    assert team.members.store.by_name("Planner").instructions == WORDS
    assert team.members.store.by_name("Nora")


@pytest.mark.parametrize("first, second", [
    ("Planner", "Planner"), ("Case Worker", "  case    WORKER "), ("Équipe", "ÉQUIPE"), ("Straße", "Strasse"),
])
async def test_duplicate_draft_names_are_flagged_before_acceptance_and_can_be_corrected(setup, client, first, second):
    rig, team = setup
    card = await proposed(rig, client, second=second, first=first)
    assert "already taken" in card["text"]
    again = await rig.confirm(card["id"])
    assert again["status"] == "confirm" and again["confirm"]["drafts"] == card["drafts"]
    assert not team.members.store.members()
    one, two = again["confirm"]["drafts"]
    done = await accept(rig, again["confirm"], [one, {**two, "name": "Writer"}])
    assert done["status"] == "done" and len(team.members.store.members()) == 2


async def test_a_name_taken_after_preview_keeps_only_the_remaining_edits_and_resumes_once(setup, brain):
    rig, team = setup
    rig.settings.set("action_mode", "ask")
    brain(*[("member_create", {"name": name, "role": name}) for name in ("First", "Second", "Lead Editor")])
    asked = await typed(rig, "Create the team", 0, language="en")
    card = asked["confirm"]
    assert "already taken" not in card["text"]
    member(team, name=" lead    editor ")
    _, second, lead = card["drafts"]
    again = await accept(rig, card, [{**second, "instructions": WORDS}, lead])
    assert again["status"] == "confirm"
    new = again["confirm"]
    assert "“Lead Editor” is already taken" in new["text"] and len(team.members.store.members()) == 1
    two, three = new["drafts"]
    assert two["instructions"] == WORDS
    done = await accept(rig, new, [two, {**three, "name": "Editor"}])
    assert done["text"] == "工作已交辦。" and done["turn_id"] == asked["turn_id"]
    assert [m.name for m in team.members.store.members()] == ["lead editor", "Second", "Editor"]
    assert "Editor" in brain.continued()


@pytest.mark.parametrize("conflict", [False, True])
async def test_a_second_press_during_approval_cannot_create_another_team_or_replace_the_edits(setup, client, monkeypatch, conflict):
    rig, team = setup
    card = await proposed(rig, client)
    entered, release = asyncio.Event(), asyncio.Event()
    apply = team.members.admin_batch

    async def wait(*args, **kwargs):
        entered.set()
        await release.wait()
        return await apply(*args, **kwargs)

    monkeypatch.setattr(team.members, "admin_batch", wait)
    first = asyncio.create_task(accept(rig, card, card["drafts"]))
    try:
        await asyncio.wait_for(entered.wait(), 2)
        if conflict:
            member(team, name="Writer")
        other = await accept(rig, card, [])
        assert other["turn_id"] == 0
    finally:
        release.set()
        result = await first
    if conflict:
        assert result["status"] == "confirm" and result["confirm"]["drafts"] == card["drafts"]
        assert [m.name for m in team.members.store.members()] == ["Writer"]
    else:
        assert result["status"] == "done"
        assert [m.name for m in team.members.store.members()] == ["Planner", "Writer"]


@pytest.mark.parametrize("edited", [False, True])
async def test_continue_after_restart_restores_the_team_and_requires_fresh_approval(setup, client, edited):
    rig, team = setup
    card = await proposed(rig, client)
    member(team, name="Writer")
    if edited:
        planner, writer = card["drafts"]
        card = (await accept(rig, card, [{**planner, "instructions": WORDS}, writer]))["confirm"]
    [turn] = await rig.turns()
    count = len(client.chat_calls)
    restarted = Rig(rig.conn, client, FakeActions(), team=team.members, memory=team.memory)
    team.members.register(restarted.rpc)
    try:
        assert (await restarted.confirm(card["id"]))["turn_id"] == 0
        resumed = await retry(restarted, turn["id"])
        assert resumed["status"] == "confirm" and len(client.chat_calls) == count
        new = resumed["confirm"]
        assert new["id"] != card["id"] and new["drafts"] == card["drafts"]
        assert "“Writer” is already taken" in new["text"]
        assert [m.name for m in team.members.store.members()] == ["Writer"]
        planner, writer = new["drafts"]
        done = await accept(restarted, new, [planner, {**writer, "name": "Nora"}])
        assert done["status"] == "done"
        assert team.members.store.by_name("Planner").instructions == (WORDS if edited else "")
        created = team.members.store.by_name("Nora")
        continuation, = [call for call in client.chat_calls[count:] if call["tools"]]
        words = str(continuation["messages"])
        assert "team_changes" in words and f'"id": {created.id}' in words
        assert "Create a planner and a writer" in words
    finally:
        await restarted.aclose()


async def test_a_rename_can_keep_its_own_name_and_release_the_previous_one(setup, client):
    rig, team = setup
    existing = member(team, name="Planner")
    rig.settings.set("action_mode", "ask")
    client.chats = [chat("Preparing.", use("member_update", {"id": existing.id, "name": "PLANNER"}),
                         use("member_create", {"name": "Writer", "role": "Writes"})),
                    live_said("Ready."), live_said("Done."), live_said("Hello.")]
    card = (await typed(rig, "Update the team", 0, language="en"))["confirm"]
    assert "already taken" not in card["text"]
    one, two = card["drafts"]
    done = await accept(rig, card, [{**one, "name": "Lead"}, {**two, "name": "Planner"}])
    assert done["status"] == "done"
    assert team.members.store.member(existing.id).name == "Lead"
    assert team.members.store.by_name("Planner").id != existing.id


async def test_the_conflict_names_the_draft_in_each_interface_language(setup):
    rig, team = setup
    member(team, name="Nova")
    warnings = set()
    for language in LANGUAGES:
        ask = SimpleNamespace(language=language, admin_screenings=[])
        _, text, warning = await proposal(team.members, ask, [{"name": "member_create", "arguments": {"name": "Nova"}}])
        assert warning and text.startswith(warning) and "Nova" in warning
        warnings.add(warning)
    assert len(warnings) == len(LANGUAGES)


async def test_a_group_name_conflict_keeps_the_edited_group_and_member_together(setup, client):
    rig, team = setup
    rig.settings.set("action_mode", "ask")
    existing = team.members.store.create_group("Design")
    client.chats = [chat("Preparing.", use("group_create", {"name": "Launch"}),
                         use("member_create", {"name": "Editor", "role": "Writes", "group": "Launch"})),
                    live_said("Ready."), live_said("Done."), live_said("Hello.")]
    card = (await typed(rig, "Create a group and an editor", 0, language="en"))["confirm"]

    async def rename(card, name):
        group, = card["groups"]
        draft, = card["drafts"]
        return await rig.call("agent.confirm", {"id": card["id"], "approved": True,
                              "drafts": [{**draft, "instructions": WORDS, "group": name}],
                              "groups": [{**group, "name": name}]})

    again = await rename(card, "DESIGN")
    assert again["status"] == "confirm" and "“DESIGN” is already taken" in again["confirm"]["text"]
    assert team.members.store.groups() == [existing] and not team.members.store.members()
    assert again["confirm"]["groups"][0]["name"] == "DESIGN"
    assert again["confirm"]["drafts"][0]["instructions"] == WORDS
    done = await rename(again["confirm"], "Planning")
    assert done["status"] == "done"
    assert team.members.store.by_name("Editor").group_id == team.members.store.group_by_name("Planning").id
