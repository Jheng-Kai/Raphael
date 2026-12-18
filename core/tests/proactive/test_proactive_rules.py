import pytest

from raphael_core.agent.harness_tools import DEFINITIONS, PROACTIVE_TOOLS, definitions_for, tool
from raphael_core.agent.speaker import RAPHAEL, Speaker
from raphael_core.management import OWNER_ONLY, READ_ONLY_RPCS
from raphael_core.proactive.planning import BRIEF_PROMPT, PATROL_PROMPT
from raphael_core.proactive.words import WORDS
from raphael_core.protocol import RpcError
from raphael_core.ui_languages import LANGUAGES

from .proactive_kit import STEPS, Desk


@pytest.fixture
def desk(rig, conn):
    return Desk(rig, conn)


async def test_a_repeated_title_is_the_same_proposal_and_open_proposals_are_capped(desk):
    desk.team()
    first, created = desk.service.propose(kind="task", title="Compare sample prices", steps=STEPS)
    again, repeated = desk.service.propose(kind="task", title="compare SAMPLE prices", steps=STEPS)
    assert created and not repeated and again.id == first.id
    desk.settings.set("proactive_open_proposals", 2)
    desk.service.propose(kind="task", title="Second sample idea", steps=STEPS)
    with pytest.raises(RpcError) as refused:
        desk.service.propose(kind="task", title="Third sample idea", steps=STEPS)
    assert refused.value.data == {"kind": "proposals_full"}
    await desk.rig.call("proactive.proposal_dismiss", {"id": first.id})
    assert desk.service.propose(kind="task", title="Third sample idea", steps=STEPS)[1]
    assert [item["title"] for item in (await desk.rig.call("proactive.overview"))["proposals"]] == [
        "Third sample idea", "Second sample idea"]


async def test_a_patrol_proposes_only_a_few_an_hour_and_the_owner_typed_request_is_not_counted(desk):
    desk.team()
    assert desk.settings.get("proactive_hourly_proposals") == 3
    for number in range(3):
        desk.service.propose(kind="task", title=f"Patrol sample {number}", steps=STEPS, source="patrol")
    with pytest.raises(RpcError) as refused:
        desk.service.propose(kind="task", title="Patrol sample 3", steps=STEPS, source="patrol")
    assert refused.value.data == {"kind": "proposals_rate"}
    assert desk.service.propose(kind="task", title="Asked in chat", steps=STEPS)[1]
    desk.rig.wall.now += 3_600_001
    assert desk.service.propose(kind="task", title="Patrol sample 3", steps=STEPS, source="patrol")[1]


async def test_a_routine_proposal_only_hands_the_draft_to_the_add_routine_dialog(desk):
    researcher, _ = desk.team()
    draft = {"member": "Sample Researcher", "title": "Unanswered sample mail", "prompt": "List mail without a reply.",
             "schedule": {"kind": "daily", "time": "17:30"}, "note": "It never replies for you"}
    proposal, _ = desk.service.propose(kind="routine", title="Watch unanswered mail", reason="Four waited this week",
                                       routine=draft)
    shown = (await desk.rig.call("proactive.overview"))["proposals"][0]
    assert shown["kind"] == "routine" and shown["routine"]["member_name"] == "Sample Researcher"
    opened = await desk.rig.call("proactive.proposal_open", {"id": proposal.id})
    assert opened == {"routine": {"member_id": researcher, "member_name": "Sample Researcher", "title": "Unanswered sample mail",
                                  "prompt": "List mail without a reply.", "schedule": {"kind": "daily", "time": "17:30"},
                                  "note": "It never replies for you"}}
    assert (await desk.rig.call("routines.list", {"member_id": researcher}))["routines"] == []
    assert (await desk.rig.call("proactive.overview"))["counts"]["proposals"] == 1
    assert (await desk.rig.call("proactive.proposal_settle", {"id": proposal.id})) == {"settled": True}
    assert (await desk.rig.call("proactive.overview"))["counts"]["proposals"] == 0
    assert (await desk.rig.call("routines.list", {"member_id": researcher}))["routines"] == []


async def test_the_brief_and_the_patrol_are_off_and_unscheduled_until_the_owner_switches_one_on(desk):
    overview = await desk.rig.call("proactive.overview")
    assert [(item["key"], item["title"], item["enabled"], item["routine_id"]) for item in overview["builtin"]] == [
        ("brief", "Morning brief", False, None), ("patrol", "Patrol", False, None)]
    assert overview["builtin"][1]["schedule"] == {"kind": "every", "hours": 3, "from": "09:00", "to": "22:00"}
    assert overview["limits"] == {"proactive_open_proposals": 12, "proactive_hourly_proposals": 3,
                                  "proactive_step_attempts": 2, "connector_suggestion_quiet_days": 30}
    assert (await desk.rig.call("routines.list", {"member_id": 0}))["routines"] == []
    assert (await desk.rig.call("proactive.builtin_set", {"key": "patrol", "enabled": False}))["builtin"][1]["routine_id"] is None
    assert (await desk.rig.call("routines.list", {"member_id": 0}))["routines"] == []

    switched = (await desk.rig.call("proactive.builtin_set", {"key": "patrol", "enabled": True}))["builtin"][1]
    routines = (await desk.rig.call("routines.list", {"member_id": 0}))["routines"]
    assert switched["enabled"] and [item["id"] for item in routines] == [switched["routine_id"]]
    assert routines[0]["prompt"] == PATROL_PROMPT and routines[0]["schedule"]["hours"] == 3 and routines[0]["enabled"]
    off = (await desk.rig.call("proactive.builtin_set", {"key": "patrol", "enabled": False}))["builtin"][1]
    assert not off["enabled"] and off["routine_id"] == switched["routine_id"]
    assert (await desk.rig.call("routines.list", {"member_id": 0}))["routines"][0]["next_run"] is None
    assert desk.service.source_of_turn(None) == "chat"
    assert "proposal_create" in BRIEF_PROMPT and "change nothing" in PATROL_PROMPT


async def test_quick_questions_and_the_main_conversation_are_untouched_by_task_conversations(desk):
    desk.team()
    main = desk.conversations.main(0)
    task = await desk.task()
    desk.rig.wall.now += 60_000
    await desk.start(task)
    assert desk.conversations.main(0) == main
    assert desk.conversations.destination(0, None, quick=True) == main
    assert desk.conversations.destination(0, task["conversation_id"], quick=False) == task["conversation_id"]
    with pytest.raises(RpcError):
        desk.conversations.destination(0, task["conversation_id"], quick=True)
    assert desk.conversations.is_task(task["conversation_id"]) and not desk.conversations.is_task(main)
    desk.rig.service.store.mark_unread(0, 1, 0)
    assert desk.rig.service.store.mark_read(0, main)
    desk.rig.service.store.mark_unread(0, 1, 0)
    assert not desk.rig.service.store.mark_read(0, task["conversation_id"])
    members = (await desk.rig.call("members.list", {"ui_language": "en"}))["members"]
    assert members[0]["main_conversation_id"] == main


async def test_every_speaker_plans_and_proposes_alike_and_a_plan_from_the_feed_leaves_a_card(desk):
    desk.team()
    assert PROACTIVE_TOOLS == {"proposal_create", "task_plan"}
    assert PROACTIVE_TOOLS <= {name for name, _ in definitions_for(RAPHAEL)}
    assert PROACTIVE_TOOLS <= {name for name, _ in definitions_for(Speaker(id=4, name="Sample"))}
    assert not PROACTIVE_TOOLS & {name for name, _ in definitions_for(Speaker(depth=1))}
    assert tool("proposal_create").deferred and not tool("task_plan").deferred
    assert DEFINITIONS["connect_app"]["parameters"]["properties"]["suggest"] == {"type": "boolean"}
    main = desk.conversations.main(0)
    asked = desk.history.add(session_id="s1", question="Plan the sample launch", route="answer", prefix="", text="",
                             status="running", source="app", conversation_id=main)
    made = desk.service.model_tool("task_plan", {"title": "Sample launch", "steps": STEPS}, conversation_id=main, turn_id=asked)
    task = made["task"]
    assert task["state"] == "planned" and desk.events(asked)[0]["type"] == "task_card"
    assert desk.events(asked)[0]["conversation_id"] == task["conversation_id"]
    changed = desk.service.model_tool("task_plan", {"title": "Sample launch", "steps": STEPS[:1]},
                                      conversation_id=task["conversation_id"])
    assert changed["task"]["id"] == task["id"] and len(desk.service.store.steps(task["id"])) == 1
    with pytest.raises(RpcError):
        desk.service.model_tool("task_plan", {"start": True}, conversation_id=main)
    started = desk.service.model_tool("task_plan", {"start": True}, conversation_id=task["conversation_id"])
    assert started["task"]["state"] == "running" and len(desk.work()) == 1
    with pytest.raises(RpcError) as fixed:
        desk.service.model_tool("task_plan", {"title": "Sample launch", "steps": STEPS}, conversation_id=task["conversation_id"])
    assert fixed.value.data == {"kind": "task_started"}
    proposed = desk.service.model_tool("proposal_create", {"kind": "task", "title": "Sample idea", "steps": STEPS})
    assert proposed["created"] and len(desk.work()) == 1


async def test_a_plan_names_real_members_and_keeps_within_its_limits(desk):
    desk.team()
    for steps in ([], [{"goal": ""}], [{"goal": "x", "member": "Nobody Sample"}], [{"goal": "x"}] * 9,
                  [{"goal": "x", "new_member": {"name": "Sample New"}}], [{"goal": "x", "extra": 1}]):
        with pytest.raises(RpcError):
            desk.service.clean_steps(steps)
    known = desk.service.clean_steps([{"goal": "x", "new_member": {"name": "Sample Writer", "role": "copy"}}])
    assert [step["kind"] for step in known] == ["work"] and known[0]["member_id"] is not None
    shared = desk.service.clean_steps([{"goal": "a", "new_member": {"name": "Sample New", "role": "review"}},
                                       {"goal": "b", "new_member": {"name": "Sample New", "role": "review"}}])
    assert [step["kind"] for step in shared] == ["create_member", "work", "work"]


async def test_a_dismissed_app_suggestion_stays_quiet_for_the_set_days_unless_the_owner_names_the_app(desk):
    assert desk.service.may_suggest("sample_app", False)
    desk.service.suggestion_dismissed("sample_app")
    assert not desk.service.may_suggest("sample_app", False)
    assert desk.service.may_suggest("sample_app", True) and desk.service.may_suggest("other_app", False)
    desk.rig.wall.now += 30 * 86_400_000
    assert desk.service.may_suggest("sample_app", False)
    desk.service.suggestion_dismissed("sample_app")
    desk.settings.set("connector_suggestion_quiet_days", 0)
    assert desk.service.may_suggest("sample_app", False)


def test_every_fixed_word_is_written_in_every_language_and_every_method_is_classified():
    for key, row in WORDS.items():
        assert set(row) == set(LANGUAGES) and all(text.strip() for text in row.values()), key
    assert {"proactive.overview", "proactive.task"} <= READ_ONLY_RPCS
    assert {"proactive.proposal_open", "proactive.proposal_dismiss", "proactive.proposal_settle", "proactive.task_start",
            "proactive.task_stop", "proactive.step_answer", "proactive.step_assign", "proactive.builtin_set"} <= set(OWNER_ONLY)
