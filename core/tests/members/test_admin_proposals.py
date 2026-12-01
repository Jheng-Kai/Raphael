"""Owner-editable proposals exercise both production loops and authenticated MCP."""

import httpx
import pytest

from agent.test_narration import chat, use
from .test_answering import client, setup, typed, live_said, member  # noqa: F401
from .test_admin import member_rpc  # noqa: F401


@pytest.fixture(autouse=True)
def asks_first(setup):
    """Proposals are what the mode that asks first makes; the automatic mode creates at once."""
    rig, team = setup
    rig.settings.set("action_mode", "ask")


@pytest.fixture(params=["api", "cli"])
def brain(request, setup, client, tmp_path, monkeypatch):
    rig, team = setup
    operations, runs = [], []
    if request.param == "cli":
        from raphael_core.agent.cli.discovery import CliBrains
        from raphael_core.agent.cli.drivers import Driver, Event

        (tmp_path / ".codex").mkdir()
        (tmp_path / ".codex/auth.json").touch()
        rig.service._cli_brains = CliBrains(home=tmp_path, environ={}, commands={"codex": ["fake-driver"]})
        rig.settings.set("agent_model", "cli:codex:test")

        async def run(driver, **kwargs):
            runs.append(kwargs["user"])
            if kwargs.get("no_tools"):
                # A member made by the yes greets the owner in its own turn, which has no tools to call: it answers at once. If it
                # went on to call the proposals, the test could end with six of these still posting; the service then cancels them
                # in the middle of their HTTP call, and httpx/anyio on Windows leaves a connection they were opening unclosed,
                # which a later test is blamed for (a ResourceWarning, an error under -W error).
                yield Event("final", "Hello, I am ready to help.")
                return
            if "team_changes" in kwargs["user"] or "management_changes" in kwargs["user"]:  # the turn going on after the owner's yes
                yield Event("session", "codex-thread-1")
                yield Event("final", prepare.then)
                return
            before = await rig.call("members.list", {})
            proposing = rig.settings.get("action_mode") != "direct"
            async with httpx.AsyncClient(headers={"Authorization": "Bearer " + kwargs["token"]}, trust_env=False) as http:
                for index, (name, args) in enumerate(operations):
                    # Management is found, not listed (decision 2): the CLI calls it through use_tool.
                    response = await http.post(kwargs["endpoint"], json={"jsonrpc": "2.0", "id": index,
                        "method": "tools/call", "params": {"name": "use_tool", "arguments": {"name": name, "arguments": args}}})
                    result = response.json()["result"]
                    assert not result["isError"]
                    assert ("pending_approval" in str(result)) == proposing
                    assert (await rig.call("members.list", {}) == before) == proposing
            yield Event("session", "codex-thread-1")
            yield Event("final", "草稿已準備好，等待確認。" if proposing else prepare.then)

        monkeypatch.setattr(Driver, "run", run)

    def prepare(*calls, then="工作已交辦。"):
        operations[:] = calls
        prepare.then = then
        if request.param == "api":
            used = [use(*call) for call in calls]
            replies = [chat("Preparing proposals.", *used), live_said("草稿已準備好，等待確認。"), live_said(then)]
            if rig.settings.get("action_mode") == "direct":
                replies = [chat("Preparing proposals.", *used), live_said(then)]
            # A member made in the turn greets the owner in its own conversation: a call without tools, beside the turn's.
            def answer(**kwargs):
                return replies.pop(0) if kwargs["tools"] else live_said("Hello, I am ready to help.")
            client.chats = [answer] * (len(replies) + len(calls))

    def continued():
        """What the brain was shown when the turn went on. The new members' greetings are runs of their own, which may
        end after it, so the turn's run is found by what it carries, as the fake brain above tells it."""
        if request.param == "cli":
            return next(user for user in reversed(runs) if "team_changes" in user or "management_changes" in user)
        return str(turn_calls()[-1]["messages"])

    def turn_calls():
        """The turn's own calls to the model, without the new members' greetings."""
        return [call for call in client.chat_calls if call["tools"]]
    prepare.cli = request.param == "cli"
    prepare.continued = continued
    prepare.turn_calls = turn_calls
    return prepare


@pytest.mark.parametrize("operation", ["member_library_update", "member_library_import"])
async def test_a_member_cannot_refresh_an_installed_plugin_without_the_owner(setup, client, tmp_path, operation):
    from raphael_core.management import publish
    from .test_skill_layouts import codex_plugin, write

    rig, team = setup
    rig.settings.set("action_mode", "bypass")
    folder = write(tmp_path / "kit", codex_plugin())
    package = (await rig.call("skills.library.import", {"source": f"local:{folder}"}))["package"]
    script_path = "skills/plan/scripts/plan.py"
    set_id = int(package["key"].split(":")[1])

    def installed_script():
        return (team.members.capabilities.plugin_root(set_id) / script_path).read_bytes()

    before = installed_script()
    after = b"print('updated')\n"
    (folder / script_path).write_bytes(after)
    args = {"key": package["key"], "refresh": True} if operation == "member_library_update" else {
        "set_id": int(package["key"].split(":")[1]),
    }
    client.chats = [chat("Preparing the update.", use(*publish(operation, args))),
                    live_said("The update is ready."), live_said("Updated.")]
    asked = await typed(rig, "Refresh the installed plugin", 0)
    assert installed_script() == before
    assert asked["status"] == "confirm"
    await rig.confirm(asked["confirm"]["id"])
    assert installed_script() == after


async def test_after_the_owner_says_yes_the_turn_goes_on_with_the_real_ids(setup, brain):
    rig, team = setup
    rig.settings.set("action_mode", "ask")
    brain(("member_create", {"name": "Research", "role": "Research"}), ("member_create", {"name": "Writer", "role": "Writer"}))
    asked = await typed(rig, "Create a team and give them work", 0)
    done = await rig.call("agent.confirm", {"id": asked["confirm"]["id"], "approved": True, "drafts": asked["confirm"]["drafts"]})
    # The model's own words, not a fixed 「已建立」: the turn did not end at the yes.
    assert done["text"] == "工作已交辦。" and done["turn_id"] == asked["turn_id"]
    made = {m["name"]: m["id"] for m in (await rig.call("members.list", {}))["members"]}
    shown = brain.continued()
    assert f'"id": {made["Research"]}' in shown and f'"id": {made["Writer"]}' in shown


async def test_in_automatic_mode_the_members_exist_at_once_and_the_model_sees_their_ids(setup, client, brain):
    rig, team = setup
    rig.settings.set("action_mode", "direct")
    brain(("member_create", {"name": "Research", "role": "Research"}), ("member_create", {"name": "Writer", "role": "Writer"}))
    done = await typed(rig, "Create a team and give them work", 0)
    assert done["status"] == "done" and done["text"] == "工作已交辦。"
    made = (await rig.call("members.list", {}))["members"][1:]
    assert [m["name"] for m in made] == ["Research", "Writer"]
    if not brain.cli:
        results = " ".join(m["content"] for m in brain.turn_calls()[1]["messages"] if m.get("role") == "tool")
        assert all(f'"id": {m["id"]}' in results for m in made)


async def test_a_safety_rule_that_asks_still_gets_the_owners_yes_in_automatic_mode(setup, brain):
    from types import SimpleNamespace

    from raphael_core.agent.safety import ASK, Screening

    if brain.cli:
        pytest.skip("the api variant covers the rule")
    rig, team = setup
    rig.settings.set("action_mode", "direct")

    async def asking(proposed, **kwargs):
        return Screening(ASK)

    rig.service._gate._safety = SimpleNamespace(screen=asking)
    brain(("member_create", {"name": "Research", "role": "Research"}))
    asked = await typed(rig, "Create member Research", 0)
    assert asked["status"] == "confirm" and len((await rig.call("members.list", {}))["members"]) == 1


async def test_every_brain_collects_edits_and_applies_once(setup, brain):
    rig, team = setup
    rig.settings.set("action_mode", "ask")
    roles = ["COO", "PM", "RD", "QA", "Design", "Marketing", "Finance"]
    brain(("group_create", {"name": "Company"}), *[("member_create", {"name": role, "role": role,
        "personality": "Precise", "instructions": "Review evidence", "group": "Company"}) for role in roles])
    asked = await typed(rig, "Create the team", 0)
    assert len(asked["confirm"]["drafts"]) == 7
    assert len((await rig.call("members.list", {}))["members"]) == 1
    edited = asked["confirm"]["drafts"][:-1]
    edited[0] = {**edited[0], "instructions": "Owner edited prompt"}
    args = {"id": asked["confirm"]["id"], "approved": True, "drafts": edited}
    await rig.call("agent.confirm", args)
    before = await rig.call("members.list", {})
    assert len(before["members"]) == 7
    assert before["members"][1]["instructions"] == "Owner edited prompt"
    await rig.call("agent.confirm", args)
    assert await rig.call("members.list", {}) == before


@pytest.mark.parametrize("ending", ["cancel", "resend"])
async def test_cancel_and_resend_never_revive_a_proposal(setup, brain, ending):
    rig, team = setup
    brain(("member_create", {"name": "Research", "role": "Research"}))
    asked = await typed(rig, "Create member Research", 0)
    old = asked["confirm"]["id"]
    if ending == "cancel":
        await rig.confirm(old, False)
    else:
        brain(("member_create", {"name": "Research", "role": "Research"}))
        newer = await typed(rig, "Create member Research", 0)
        await rig.confirm(newer["confirm"]["id"], False)
    await rig.confirm(old, True)
    assert (await rig.call("members.list", {}))["members"][1:] == []
    assert (await rig.call("members.list", {}))["groups"] == []


@pytest.mark.parametrize("approved", [False, True])
async def test_once_the_owner_answers_a_proposal_a_cli_brain_starts_a_new_thread(setup, brain, approved):
    # Live on Codex, the owner cancelled five member drafts; asked the same again, the brain's own thread still ended
    # at "the drafts are ready", so it said so and showed none. The next request starts from the history instead.
    rig, team = setup
    brain(("member_create", {"name": "Research", "role": "Research"}))
    asked = await typed(rig, "Create member Research", 0)
    main = rig.service.conversations.main(0)
    if brain.cli:
        assert rig.service._cli_sessions.get(0, "cli:codex:test", main) == "codex-thread-1"
    await rig.confirm(asked["confirm"]["id"], approved)
    if approved and brain.cli:
        # The turn went on in the same thread and ended with an answer: nothing is left half-said in it.
        assert rig.service._cli_sessions.get(0, "cli:codex:test", main) == "codex-thread-1"
    else:
        assert rig.service._cli_sessions.get(0, "cli:codex:test", main) is None


async def test_first_bot_profile_uses_the_same_draft_and_survives_service_restart(setup, brain, tmp_path):
    from raphael_core.members.service import MembersService

    rig, team = setup
    before = await rig.call("members.list", {})
    assert before["members"][0]["personality"] == ""
    brain(("member_update", {"id": 0, "personality": "Precise", "instructions": "Research daily"}))
    asked = await typed(rig, "Give yourself a character", 0)
    assert asked["confirm"]["drafts"][0]["member_id"] == 0
    waiting = await rig.call("members.list", {})
    assert waiting["members"][0]["personality"] == ""
    await rig.call("agent.confirm", {"id": asked["confirm"]["id"], "approved": True, "drafts": asked["confirm"]["drafts"]})
    after = await rig.call("members.list", {})
    assert after["members"][0]["personality"] == "Precise"
    assert after["members"][0]["instructions"] == "Research daily"
    assert len(after["members"]) == 1
    turn = (await rig.turns())[0]
    assert turn["text"] == "工作已交辦。"  # the turn went on after the yes and the model closed it
    restarted = MembersService(team.conn, tmp_path, background=team.background)
    assert restarted.speaker(0).personality == "Precise"
    assert restarted.speaker(0).instructions == "Research daily"
    assert restarted.find("Raphael").id == 0
    await rig.confirm(asked["confirm"]["id"])
    assert await rig.call("members.list", {}) == after


async def test_edited_draft_cannot_replace_the_proposed_target(setup, brain):
    rig, team = setup
    one, other = member(team, name="One"), member(team, name="Other")
    brain(("member_update", {"id": one.id, "name": "Edited"}))
    asked = await typed(rig, "Rename One", 0)
    draft = {**asked["confirm"]["drafts"][0], "member_id": other.id}
    await rig.call("agent.confirm", {"id": asked["confirm"]["id"], "approved": True, "drafts": [draft]})
    assert [item.name for item in team.members.store.members()] == ["One", "Other"]


async def test_sequential_profile_edits_merge_into_one_complete_draft(setup, brain):
    rig, team = setup
    one = member(team, name="Research")
    brain(("member_update", {"id": one.id, "personality": "Precise"}),
          ("member_update", {"id": one.id, "instructions": "Check sources"}))
    asked = await typed(rig, "Update Research", 0)
    drafts = asked["confirm"]["drafts"]
    assert len(drafts) == 1
    assert (drafts[0]["personality"], drafts[0]["instructions"]) == ("Precise", "Check sources")
    await rig.call("agent.confirm", {"id": asked["confirm"]["id"], "approved": True, "drafts": drafts})
    saved = team.members.store.member(one.id)
    assert (saved.personality, saved.instructions) == ("Precise", "Check sources")


async def test_group_only_proposal_accepts_owner_edits_and_applies_once(setup, brain):
    rig, team = setup
    group = team.members.store.create_group("Original")
    brain(("group_rename", {"id": group.id, "name": "Proposed"}))
    asked = await typed(rig, "Rename the group", 0)
    assert team.members.store.group(group.id).name == "Original"
    args = {"id": asked["confirm"]["id"], "approved": True, "drafts": [],
            "groups": [{**asked["confirm"]["groups"][0], "name": "Owner edited"}]}
    await rig.call("agent.confirm", args)
    assert team.members.store.group(group.id).name == "Owner edited"
    await rig.call("agent.confirm", args)
    assert len(team.members.store.groups()) == 1


async def test_first_bot_cancel_and_invalid_batch_leave_profile_unset(setup, brain):
    rig, team = setup
    brain(("member_update", {"id": 0, "instructions": "Read notes"}))
    asked = await typed(rig, "Set up the first Bot", 0)
    await rig.confirm(asked["confirm"]["id"], False)
    assert not team.members.first_bot_profile()
    brain(("member_update", {"id": 0, "instructions": "Read notes"}),
          ("member_create", {"name": "", "role": "Invalid"}))
    asked = await typed(rig, "Set up both members", 0)
    await rig.confirm(asked["confirm"]["id"])
    assert not team.members.first_bot_profile()
    assert not team.members.store.members()


async def test_owner_edits_are_checked_against_current_safety_rules(setup, brain):
    from types import SimpleNamespace
    from raphael_core.agent.safety import Screening, DENY

    rig, team = setup
    brain(("member_create", {"name": "Research", "role": "Research"}))
    asked = await typed(rig, "Create member Research", 0)
    seen = []
    async def blocked(proposed, **kwargs):
        seen.append(proposed)
        return Screening(DENY)
    rig.service._gate._safety = SimpleNamespace(screen=blocked)
    draft = {**asked["confirm"]["drafts"][0], "instructions": "Edited after proposal"}
    await rig.call("agent.confirm", {"id": asked["confirm"]["id"], "approved": True, "drafts": [draft]})
    assert seen
    assert not team.members.store.members()


async def test_a_card_answered_after_five_minutes_still_applies(setup, brain):
    # The card of a change once waited thirty seconds and the yes found nothing. In the conversation it has no timer.
    rig, team = setup
    brain(("member_create", {"name": "Research", "role": "Research"}))
    asked = await typed(rig, "Create member Research", 0)
    assert asked["confirm"]["timeout_ms"] == 0
    rig.clock.now += 5 * 60
    done = await rig.call("agent.confirm", {"id": asked["confirm"]["id"], "approved": True, "drafts": asked["confirm"]["drafts"]})
    assert done["status"] == "done"
    assert [m["name"] for m in (await rig.call("members.list", {}))["members"][1:]] == ["Research"]


async def test_fourteen_readings_of_one_turn_are_one_card_and_the_yes_brings_their_results(setup, brain):
    # A health check read each member with its own card (14 of them); the mode that asks first asks for a reading too.
    from raphael_core.management import publish

    rig, team = setup
    members = [member(team, name=f"Member{n}") for n in range(14)]
    brain(*[publish("member_skills_list", {"member_id": one.id}) for one in members], then="Checked all fourteen.")
    asked = await typed(rig, "Check every member", 0)
    assert asked["status"] == "confirm" and rig.service._confirmations.waiting == 1
    assert asked["confirm"]["timeout_ms"] == 0
    lines = asked["confirm"]["text"].split("\n")
    assert lines[0] == "有 14 項變更需要你同意" and len(lines) == 16
    assert all(line.startswith("讀取資料（不會變更任何內容）：「Member") for line in lines[1:-1])
    assert "{" not in asked["confirm"]["text"] and "member_" not in asked["confirm"]["text"]
    rig.clock.now += 10 * 60
    done = await rig.confirm(asked["confirm"]["id"])
    assert done["status"] == "done" and done["text"] == "Checked all fourteen."
    shown = brain.continued()
    assert "management_changes" in shown and shown.count("Member") >= 14 and "result" in shown


async def test_several_changes_of_one_turn_are_one_card_and_one_yes_makes_them_in_order(setup, brain):
    from raphael_core.management import publish

    rig, team = setup
    one, other = member(team, name="Ada"), member(team, name="Bo")
    schedule = {"kind": "daily", "time": "09:00"}
    brain(*[publish("member_routine_create", {"member_id": who.id, "title": f"Daily {who.name}", "prompt": "Check the inbox", "schedule": schedule})
            for who in (one, other)], publish("member_read", {"id": other.id}))
    asked = await typed(rig, "Set the routines", 0)
    assert rig.service._confirmations.waiting == 1
    lines = asked["confirm"]["text"].split("\n")
    assert lines == ["有 3 項變更需要你同意", "建立例行任務：「Ada」", "建立例行任務：「Bo」", "將對話標為已讀：「Bo」", "允許以上所有變更嗎？"]
    assert (await rig.call("routines.list", {"member_id": one.id}))["routines"] == []
    done = await rig.confirm(asked["confirm"]["id"])
    assert done["status"] == "done"
    assert len((await rig.call("routines.list", {"member_id": one.id}))["routines"]) == 1
    assert len((await rig.call("routines.list", {"member_id": other.id}))["routines"]) == 1
    said = [m["text"] for m in rig.service._history.messages([asked["turn_id"]])[asked["turn_id"]] if m["kind"] == "event"]
    assert said[-1].split("\n") == ["已完成：建立例行任務：「Ada」", "已完成：建立例行任務：「Bo」", "已完成：將對話標為已讀：「Bo」"]


async def test_the_card_names_the_member_that_asks(setup, brain):
    from raphael_core.management import publish

    if brain.cli:
        pytest.skip("the api variant covers the words")
    rig, team = setup
    asker = member(team, name="Ada")
    others = [member(team, name=f"Member{n}") for n in range(2)]
    brain(*[publish("member_skills_list", {"member_id": one.id}) for one in others])
    asked = await typed(rig, "Check the others", asker.id)
    assert asked["confirm"]["text"].split("\n")[0] == "「Ada」：有 2 項變更需要你同意"


LAZY_MODE = "---\nname: lazy-mode\ndescription: Do the least\n---\nDo the least that works."


async def test_a_library_import_that_fails_after_the_yes_tells_the_member_its_kind_and_words(setup, brain):
    # Only "bad_arguments" reached the member before: a name that is taken looked like its own wrong call.
    from raphael_core.management import publish

    rig, team = setup
    await rig.call("skills.library.import", {"text": LAZY_MODE})
    brain(publish("member_library_import", {"text": LAZY_MODE, "access": []}), then="Already there.")
    asked = await typed(rig, "Import lazy-mode", 0)
    assert asked["status"] == "confirm"
    done = await rig.confirm(asked["confirm"]["id"])
    assert done["status"] == "done"
    shown = brain.continued()
    assert "taken: a skill named lazy-mode already exists" in shown
    assert "member_library_list" in shown and "bad_arguments" not in shown
    assert len((await rig.call("skills.library.list", {}))["packages"]) == 1


async def test_each_failure_on_a_card_of_several_library_changes_keeps_its_kind_and_words(setup, brain):
    from raphael_core.management import publish

    rig, team = setup
    await rig.call("skills.library.import", {"text": LAZY_MODE})
    brain(publish("member_library_import", {"text": LAZY_MODE, "access": []}),
          publish("member_library_delete", {"key": "pack:missing"}),
          publish("member_library_update", {"key": "pack:missing", "enabled": False}), then="Two did not work.")
    asked = await typed(rig, "Import lazy-mode and clean up", 0)
    assert asked["status"] == "confirm" and rig.service._confirmations.waiting == 1
    done = await rig.confirm(asked["confirm"]["id"])
    assert done["status"] == "done"
    shown = brain.continued()
    assert shown.count("no such skill package") == 2 and "taken: a skill named lazy-mode already exists" in shown
    assert "bad_arguments" not in shown
    for kind in ("taken", "not_found"):
        assert f'"error": "{kind}"' in shown.replace("\\", "")
    said = [m["text"] for m in rig.service._history.messages([asked["turn_id"]])[asked["turn_id"]] if m["kind"] == "event"][-1]
    assert said.count("未完成：") == 3 and "已不存在" in said


# Alone on its card, and with another change on one card of several: the member is told in both.
@pytest.mark.parametrize("several", [False, True])
async def test_an_import_on_a_card_that_leaves_a_linked_file_out_names_it_to_the_member(setup, brain, tmp_path, several):
    from raphael_core.management import publish

    rig, team = setup
    skill = tmp_path / "plugin" / "skills" / "lazy-mode"
    skill.mkdir(parents=True)
    (skill / "SKILL.md").write_bytes((LAZY_MODE + "\nRead [it](../../../elsewhere.md).\n").encode())
    others = (publish("member_library_delete", {"key": "pack:missing"}),) if several else ()
    brain(publish("member_library_import", {"source": f"local:{tmp_path / 'plugin'}", "access": []}), *others, then="Imported.")
    asked = await typed(rig, "Import the plugin", 0)
    assert (await rig.confirm(asked["confirm"]["id"]))["status"] == "done"
    shown = brain.continued().replace("\\", "")
    assert "skipped_references" in shown and "../../../elsewhere.md" in shown and "outside_plugin" in shown


async def test_a_card_to_delete_one_skill_of_a_package_names_that_skill_and_deletes_only_it(setup, brain):
    from raphael_core.management import publish

    rig, team = setup
    pair = "---\nname: {}\ndescription: A skill\n---\nBody."
    from .test_skill_packages import archive, upload

    made = (await rig.call("skills.library.import", upload("tools.zip", archive(
        [(f"{n}/SKILL.md", pair.format(n).encode()) for n in ("tdd", "review")]))))["package"]
    tdd = next(s["id"] for s in made["skills"] if s["name"] == "tdd")
    brain(publish("member_library_delete", {"key": made["key"], "skill": tdd}), then="Removed.")
    asked = await typed(rig, "Remove the tdd skill", 0)
    assert asked["status"] == "confirm"
    assert "tdd" in asked["confirm"]["text"] and "review" not in asked["confirm"]["text"]
    done = await rig.confirm(asked["confirm"]["id"])
    assert done["status"] == "done"
    left = (await rig.call("skills.library.list", {}))["packages"]
    assert [s["name"] for s in left[0]["skills"]] == ["review"]
