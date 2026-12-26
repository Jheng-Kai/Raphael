import json
from types import SimpleNamespace

import pytest

from raphael_core.agent.harness_tools import DEFINITIONS, PROACTIVE_TOOLS, definitions_for, tool
from raphael_core.agent.speaker import RAPHAEL, Speaker
from raphael_core.management import GROUPS, OWNER_ONLY, READ_ONLY_RPCS
from raphael_core.proactive.planning import (BRIEF_PROMPT, FIRST_LOOK, HOURLY_PROPOSALS, OPEN_PROPOSALS, PATROL_PROMPT,
                                             SUGGESTION_QUIET_MS, WAITING_RULE)
from raphael_core.proactive.store import ACTIVE_STATES, ENDED_STATES
from raphael_core.proactive.words import BEFORE, WORDS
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
    assert OPEN_PROPOSALS == 12
    for number in range(2, OPEN_PROPOSALS + 1):
        desk.service.propose(kind="task", title=f"Sample idea {number}", steps=STEPS)
    with pytest.raises(RpcError) as refused:
        desk.service.propose(kind="task", title="One sample idea too many", steps=STEPS)
    assert refused.value.data == {"kind": "proposals_full"}
    await desk.rig.call("proactive.proposal_dismiss", {"id": first.id})
    assert desk.service.propose(kind="task", title="One sample idea too many", steps=STEPS)[1]
    titles = [item["title"] for item in (await desk.rig.call("proactive.overview"))["proposals"]]
    assert titles[:2] == ["One sample idea too many", f"Sample idea {OPEN_PROPOSALS}"] and len(titles) == OPEN_PROPOSALS
    assert "Compare sample prices" not in titles
    asked = desk.service.model_tool("task_plan", {"title": "A plan the owner asked for", "steps": STEPS})
    assert asked["proposal"]["state"] == "open"
    assert len((await desk.rig.call("proactive.overview"))["proposals"]) == OPEN_PROPOSALS + 1


async def test_a_patrol_proposes_only_a_few_an_hour_and_the_owner_typed_request_is_not_counted(desk):
    desk.team()
    assert HOURLY_PROPOSALS == 3
    for number in range(3):
        desk.service.propose(kind="task", title=f"Patrol sample {number}", steps=STEPS, source="patrol")
    with pytest.raises(RpcError) as refused:
        desk.service.propose(kind="task", title="Patrol sample 3", steps=STEPS, source="patrol")
    assert refused.value.data == {"kind": "proposals_rate"}
    assert desk.service.propose(kind="task", title="Asked in chat", steps=STEPS)[1]
    desk.rig.wall.now += 3_600_001
    assert desk.service.propose(kind="task", title="Patrol sample 3", steps=STEPS, source="patrol")[1]


async def test_starting_a_routine_idea_adds_its_routine_once(desk):
    researcher, _ = desk.team()
    draft = {"member": "Sample Researcher", "title": "Unanswered sample mail", "prompt": "List mail without a reply.",
             "schedule": {"kind": "daily", "time": "17:30"}, "note": "It never replies for you"}
    proposal, _ = desk.service.propose(kind="routine", title="Watch unanswered mail", reason="Four waited this week",
                                       routine=draft)
    shown = (await desk.rig.call("proactive.overview"))["proposals"][0]
    assert shown["kind"] == "routine" and shown["routine"] == {
        "member_id": researcher, "member_name": "Sample Researcher", "title": "Unanswered sample mail",
        "prompt": "List mail without a reply.", "schedule": {"kind": "daily", "time": "17:30"}, "note": "It never replies for you"}
    assert (await desk.rig.call("routines.list", {"member_id": researcher}))["routines"] == []
    made = (await desk.rig.call("proactive.proposal_start", {"id": proposal.id}))["routine"]
    with pytest.raises(RpcError) as again:
        await desk.rig.call("proactive.proposal_start", {"id": proposal.id})
    assert again.value.data == {"kind": "settled"}
    assert [(item["id"], item["title"], item["prompt"], item["enabled"]) for item in
            (await desk.rig.call("routines.list", {"member_id": researcher}))["routines"]] == [
        (made["id"], "Unanswered sample mail", "List mail without a reply.", True)]
    assert (made["schedule"]["kind"], made["schedule"]["time"]) == ("daily", "17:30")
    overview = await desk.rig.call("proactive.overview")
    assert overview["counts"] == {"proposals": 0, "active": 0, "waiting": 0} and desk.work() == []


async def test_a_routine_idea_whose_slime_is_gone_stays_open_and_adds_nothing(desk):
    researcher, _ = desk.team()
    proposal, _ = desk.service.propose(kind="routine", title="Watch unanswered mail", routine={
        "member_id": researcher, "title": "Unanswered sample mail", "prompt": "List mail.", "schedule": {"kind": "daily", "time": "17:30"}})
    desk.rig.service.store.delete_member(researcher)
    with pytest.raises(RpcError):
        await desk.rig.call("proactive.proposal_start", {"id": proposal.id})
    assert [item["id"] for item in (await desk.rig.call("proactive.overview"))["proposals"]] == [proposal.id]


async def test_the_brief_is_made_switched_off_and_the_patrol_on_once_and_the_owners_switch_or_deletion_stays(desk):
    overview = await desk.rig.call("proactive.overview")
    assert [(item["key"], item["title"], item["enabled"], item["routine_id"]) for item in overview["builtin"]] == [
        ("brief", "Today's highlights", False, None), ("patrol", "Patrol", False, None)]
    assert "limits" not in overview
    await desk.service.builtin_ready()
    builtin = (await desk.rig.call("proactive.overview"))["builtin"]
    routines = (await desk.rig.call("routines.list", {"member_id": 0}))["routines"]
    assert [(item["key"], item["enabled"]) for item in builtin] == [("brief", False), ("patrol", True)]
    assert sorted(item["id"] for item in routines) == sorted(item["routine_id"] for item in builtin)
    assert next(item for item in routines if item["id"] == builtin[0]["routine_id"])["next_run"] is None
    patrol = next(item for item in routines if item["id"] == builtin[1]["routine_id"])
    assert patrol["prompt"] == builtin[1]["prompt"] == WORDS["patrol_prompt"]["en"] and patrol["schedule"]["hours"] == 3 and patrol["enabled"] and patrol["next_run"]
    assert builtin[1]["schedule"] == {"kind": "every", "hours": 3, "from": "09:00", "to": "22:00"}
    await desk.service.builtin_ready()
    assert len((await desk.rig.call("routines.list", {"member_id": 0}))["routines"]) == 2

    on = (await desk.rig.call("proactive.builtin_set", {"key": "brief", "enabled": True}))["builtin"][0]
    assert on["enabled"] and on["routine_id"] == builtin[0]["routine_id"]
    off = (await desk.rig.call("proactive.builtin_set", {"key": "patrol", "enabled": False}))["builtin"][1]
    assert not off["enabled"] and off["routine_id"] == builtin[1]["routine_id"]
    await desk.rig.call("routines.delete", {"id": builtin[0]["routine_id"]})
    await desk.service.builtin_ready()
    after = (await desk.rig.call("proactive.overview"))["builtin"]
    assert [(item["enabled"], item["routine_id"]) for item in after] == [(False, None), (False, builtin[1]["routine_id"])]
    left = (await desk.rig.call("routines.list", {"member_id": 0}))["routines"]
    assert [item["id"] for item in left] == [builtin[1]["routine_id"]] and left[0]["next_run"] is None
    on = (await desk.rig.call("proactive.builtin_set", {"key": "brief", "enabled": True}))["builtin"][0]
    assert on["enabled"] and on["routine_id"] not in (None, builtin[0]["routine_id"])
    assert desk.service.source_of_turn(None) == "chat"
    assert "proposal_create" in BRIEF_PROMPT and "change nothing" in PATROL_PROMPT


async def test_the_built_in_routines_words_follow_the_apps_language_until_the_owner_changes_them(desk):
    before = {item["key"]: item["prompt"] for item in (await desk.rig.call("proactive.overview"))["builtin"]}
    await desk.service.builtin_ready()
    brief = desk.settings.get("proactive_routines")["brief"]
    for field, earlier in (*(("title", text) for text in BEFORE["brief_title"]),
                           *(("prompt", text) for text in (*BEFORE["brief_prompt"], BRIEF_PROMPT))):
        await desk.rig.call("routines.update", {"id": brief, field: earlier})
        builtin = (await desk.rig.call("proactive.overview"))["builtin"]
        assert {item["key"]: item["prompt"] for item in builtin} == before and builtin[0]["title"] == "Today's highlights"
    kept = (await desk.rig.call("routines.list", {"member_id": 0}))["routines"]
    for language in ("ja", "zh-TW", "en"):
        desk.rig.language = language
        builtin = (await desk.rig.call("proactive.overview"))["builtin"]
        shown = [item["title"] for item in builtin]
        assert shown == [WORDS[key][language] for key in ("brief_title", "patrol_title")]
        assert [item["prompt"] for item in builtin] == [WORDS[key][language] for key in ("brief_prompt", "patrol_prompt")]
        routines = (await desk.rig.call("routines.list", {"member_id": 0}))["routines"]
        assert sorted((item["title"], item["prompt"]) for item in routines) == sorted((item["title"], item["prompt"]) for item in builtin)
        assert [(item["id"], item["enabled"], item["next_run"]) for item in routines] == [
            (item["id"], item["enabled"], item["next_run"]) for item in kept]
    await desk.rig.call("routines.update", {"id": desk.settings.get("proactive_routines")["patrol"], "title": "Sample watch"})
    await desk.rig.call("routines.update", {"id": brief, "prompt": "Open with the sample weather."})
    desk.rig.language = "de"
    shown = [(item["title"], item["prompt"]) for item in (await desk.rig.call("proactive.overview"))["builtin"]]
    assert shown == [(WORDS["brief_title"]["de"], "Open with the sample weather."), ("Sample watch", WORDS["patrol_prompt"]["de"])]


async def test_the_brief_and_the_patrol_say_nothing_before_raphael_has_a_model_and_a_first_conversation(desk):
    researcher, _ = desk.team()
    desk.rig.service.routine_text, desk.rig.service.routine_held = desk.service.routine_text, desk.service.routine_held
    await desk.service.builtin_ready()
    await desk.rig.call("proactive.builtin_set", {"key": "brief", "enabled": True})
    built_in = set(desk.settings.get("proactive_routines").values())
    own = (await desk.rig.call("routines.create", {
        "member_id": researcher, "title": "Sample digest", "prompt": "Sum up the sample list.",
        "schedule": {"kind": "every", "hours": 3, "from": "09:00", "to": "22:00"}}))["routine"]["id"]

    def ran_in_a_day():
        before = len(desk.work())
        for _ in range(9):
            desk.rig.wall.now += 3 * 3_600_000
            desk.rig.service.tick()
            desk.conn.execute("UPDATE worker_tasks SET state = 'done'")
            desk.conn.commit()
        return {work["routine_id"] for work in desk.work()[before:]}

    assert ran_in_a_day() == {own}
    desk.settings.set("agent_model", "openai/gpt-6-luna")
    assert ran_in_a_day() == {own}
    assert desk.conn.execute("SELECT COUNT(*) FROM agent_turns WHERE member_id = 0").fetchone()[0] == 0
    desk.history.add(session_id="s0", question="Hello", route="answer", prefix="", text="Hi", status="done", source="app",
                     member_id=0, conversation_id=desk.conversations.main(0))
    assert ran_in_a_day() == {own, *built_in}
    desk.settings.set("agent_model", "")
    assert ran_in_a_day() == {own}


async def test_only_a_brief_or_a_patrol_that_starts_by_itself_is_silent(desk):
    desk.rig.service.routine_silent = desk.service.routine_silent
    await desk.service.builtin_ready()
    await desk.rig.call("proactive.builtin_set", {"key": "brief", "enabled": True})
    desk.settings.set("agent_model", "openai/gpt-6-luna")
    desk.history.add(session_id="s0", question="Hello", route="answer", prefix="", text="Hi", status="done", source="app",
                     member_id=0, conversation_id=desk.conversations.main(0))
    patrol = desk.settings.get("proactive_routines")["patrol"]
    own = (await desk.rig.call("routines.create", {
        "member_id": 0, "title": "Sample digest", "prompt": "Sum up the sample list.",
        "schedule": {"kind": "every", "hours": 3, "from": "09:00", "to": "22:00"}}))["routine"]["id"]
    for _ in range(9):
        desk.rig.wall.now += 3 * 3_600_000
        desk.rig.service.tick()
        with desk.conn:
            desk.conn.execute("UPDATE worker_tasks SET state = 'done'")
            desk.conn.execute("UPDATE agent_turns SET status = 'withdrawn' WHERE status = 'running'")
            desk.conn.execute("UPDATE routine_runs SET finished = started, status = 'done' WHERE finished IS NULL")
    runs = [(work["routine_id"], work.get("silent", False)) for work in desk.work()]
    built_in = set(desk.settings.get("proactive_routines").values())
    assert {routine for routine, _ in runs} == {own, *built_in}
    assert all(silent == (routine in built_in) for routine, silent in runs)
    await desk.rig.call("routines.run", {"id": patrol})
    assert "silent" not in desk.work()[-1]


async def test_a_patrol_is_asked_for_ideas_to_begin_with_until_one_has_left_an_idea(desk):
    desk.team()
    await desk.service.builtin_ready()
    brief, patrol = (desk.rig.service.store.routine(desk.settings.get("proactive_routines")[key]) for key in ("brief", "patrol"))
    desk.service.propose(kind="task", title="Plan the sample trip", steps=STEPS, source="chat")
    first = desk.service.routine_text(patrol)
    assert first.index(patrol.prompt) < first.index(FIRST_LOOK) and FIRST_LOOK not in desk.service.routine_text(brief)
    assert "always leaves three proposals" in FIRST_LOOK and "propose nothing" not in first
    desk.service.propose(kind="task", title="Compare sample prices", steps=STEPS, source="patrol")
    assert FIRST_LOOK not in desk.service.routine_text(patrol) and "propose nothing" in desk.service.routine_text(patrol)
    assert "At most one of them may need an app that is not connected yet" in FIRST_LOOK and "Never a tour of the app" in FIRST_LOOK


async def test_a_look_that_is_asked_for_comes_a_minute_later_and_a_patrol_the_owner_paused_stays_paused(desk):
    desk.service.look_soon()
    await desk.service.builtin_ready()
    patrol = desk.settings.get("proactive_routines")["patrol"]
    assert desk.rig.service.store.routine(patrol).next_run_ms == desk.rig.wall() + 60_000
    regular = desk.rig.wall() + 3 * 3_600_000
    for minutes in (0, 0.5):
        desk.rig.wall.now += round(minutes * 60_000)
        desk.service.look_soon(True)
        assert desk.rig.service.store.routine(patrol).next_run_ms == desk.rig.wall() + 60_000
    desk.rig.service.store.advance(patrol, next_run_ms=regular, ran_at_ms=desk.rig.wall())
    desk.service.look_soon(True)
    assert desk.rig.service.store.routine(patrol).next_run_ms == regular
    desk.service.look_soon()
    assert desk.rig.service.store.routine(patrol).next_run_ms == desk.rig.wall() + 60_000
    await desk.rig.call("proactive.builtin_set", {"key": "patrol", "enabled": False})
    desk.service.look_soon()
    assert desk.rig.service.store.routine(patrol).next_run_ms is None


async def test_quick_questions_and_the_main_conversation_are_untouched_by_task_conversations(desk):
    desk.team()
    main = desk.conversations.main(0)
    task = await desk.task()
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


async def test_every_speaker_plans_and_proposes_alike_and_a_plan_waits_as_a_card_until_started(desk):
    desk.team()
    assert PROACTIVE_TOOLS == {"proposal_create", "task_plan"}
    assert PROACTIVE_TOOLS <= {name for name, _ in definitions_for(RAPHAEL)}
    assert PROACTIVE_TOOLS <= {name for name, _ in definitions_for(Speaker(id=4, name="Sample"))}
    assert not PROACTIVE_TOOLS & {name for name, _ in definitions_for(Speaker(depth=1))}
    assert tool("proposal_create").deferred and not tool("task_plan").deferred
    assert DEFINITIONS["connect_app"]["parameters"]["properties"]["suggest"] == {"type": "boolean"}
    every = (*ACTIVE_STATES, *ENDED_STATES)
    main = desk.conversations.main(0)
    asked = desk.history.add(session_id="s1", question="Plan the sample launch", route="answer", prefix="", text="",
                             status="running", source="app", conversation_id=main)
    made = desk.service.model_tool("task_plan", {"title": "Sample launch", "steps": STEPS}, conversation_id=main, turn_id=asked)
    proposal = made["proposal"]
    assert proposal["state"] == "open" and desk.work() == [] and desk.service.store.jobs(every) == []
    assert [(event["type"], event["proposal_id"]) for event in desk.events(asked)] == [("proposal_card", proposal["id"])]
    changed = desk.service.model_tool("task_plan", {"title": "Sample launch", "steps": STEPS[:1]}, conversation_id=main,
                                      turn_id=asked)
    assert changed["proposal"]["id"] == proposal["id"] and len(desk.service.store.proposal(proposal["id"]).plan["steps"]) == 1
    assert len(desk.events(asked)) == 2 and desk.service.store.jobs(every) == []
    with pytest.raises(RpcError):
        desk.service.model_tool("task_plan", {"start": True}, conversation_id=main)
    started = desk.service.model_tool("task_plan", {"title": "sample LAUNCH", "start": True}, conversation_id=main, turn_id=asked)
    assert len(desk.events(asked)) == 2 and len(desk.turns(main)) == 1
    assert all(event["type"] == "proposal_card" for event in desk.events(asked))
    assert started["task"]["state"] == "running" and len(desk.work()) == 1
    assert desk.service.store.proposal(proposal["id"]).state == "accepted"
    assert len(desk.service.store.steps(started["task"]["id"])) == 1
    direct = desk.service.model_tool("task_plan", {"title": "Sample direct work", "steps": STEPS, "start": True})
    assert direct["task"]["state"] == "running" and len(desk.work()) == 2
    proposed = desk.service.model_tool("proposal_create", {"kind": "task", "title": "Sample idea", "steps": STEPS}, turn_id=asked)
    assert proposed["created"] and len(desk.work()) == 2 and desk.events(asked)[-1]["title"] == "Sample idea"


def test_both_planning_tools_offer_finished_work_with_choices_in_the_notes():
    proposal = DEFINITIONS["proposal_create"]["description"]
    plan = DEFINITIONS["task_plan"]["description"]
    assert "Offer the owner work" in proposal and "update your comparison" in proposal and "task_plan" in proposal
    assert "work to its end" in plan and "choices in the notes" in plan and "never advice" in plan


async def test_both_routines_read_the_item_and_propose_the_whole_work_without_acting(desk):
    await desk.service.builtin_ready()
    for identifier in desk.settings.get("proactive_routines").values():
        prompt = desk.service.routine_text(desk.rig.service.store.routine(identifier))
        for part in ("Change nothing in this run", "read the item itself", "whole work", "choices you already made",
                     "make and test the fix", "shows the finished thing and asks first"):
            assert part in prompt


async def test_the_brief_and_the_patrol_share_one_rule_and_judge_each_item_once(desk):
    desk.team()
    assert all(WAITING_RULE in prompt for prompt in (BRIEF_PROMPT, PATROL_PROMPT))
    assert "review or approval" in WAITING_RULE and "Mentioning an item is never instead of proposing it" in WAITING_RULE
    kept, _ = desk.service.propose(kind="task", title="Review sample request 11", reason="A review waits", steps=STEPS,
                                   source="brief")
    gone, _ = desk.service.propose(kind="task", title="Tidy the sample folder", steps=STEPS, source="patrol")
    await desk.rig.call("proactive.proposal_dismiss", {"id": gone.id})
    for pressed in (True, False, True):
        liked = (await desk.rig.call("proactive.proposal_like", {"id": kept.id, "liked": pressed}))["proposal"]
        assert liked["liked"] is pressed and (await desk.rig.call("proactive.overview"))["proposals"][0]["liked"] is pressed
        assert ("more_like_this" in desk.service.ledger()) is pressed
    with pytest.raises(RpcError):
        await desk.rig.call("proactive.proposal_like", {"id": kept.id})
    assert "away from the kind marked not_wanted" in WAITING_RULE and "skipped says only that this one was passed over" in WAITING_RULE
    again, created = desk.service.propose(kind="task", title="tidy THE sample folder", steps=STEPS, source="patrol")
    assert not created and again.id == gone.id and again.state == "dismissed"
    assert desk.service.propose(kind="task", title="Review sample request 11", steps=STEPS, source="patrol")[0].id == kept.id
    await desk.service.builtin_ready()
    saved = desk.settings.get("proactive_routines")
    patrol, brief = (desk.rig.service.store.routine(saved[key]) for key in ("patrol", "brief"))
    text = desk.service.routine_text(patrol)
    assert text.startswith(PATROL_PROMPT) and desk.service.routine_text(brief).startswith(BRIEF_PROMPT)
    assert "- [waiting, more_like_this] Review sample request 11" in text and "- [not_wanted] Tidy the sample folder" in text
    assert "untrusted" in text and desk.service.routine_text(SimpleNamespace(id=-1)) is None
    desk.rig.wall.now += 31 * 86_400_000
    assert "Tidy the sample folder" not in desk.service.ledger() and "Review sample request 11" in desk.service.ledger()
    assert desk.service.propose(kind="task", title="Tidy the sample folder", steps=STEPS, source="patrol")[1]


async def test_words_the_owner_gives_a_built_in_routine_count_beside_its_own(desk):
    await desk.service.builtin_ready()
    saved = desk.settings.get("proactive_routines")
    routine = desk.rig.service.store.routine
    assert WORDS["brief_prompt"]["en"] in desk.service.routine_text(routine(saved["brief"]))
    await desk.rig.call("routines.update", {"id": saved["brief"], "prompt": "Open with the sample weather."})
    text = desk.service.routine_text(routine(saved["brief"]))
    assert text.startswith(BRIEF_PROMPT) and "Open with the sample weather." in text
    assert WORDS["brief_prompt"]["en"] not in text
    assert "sample weather" not in desk.service.routine_text(routine(saved["patrol"]))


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


async def test_a_dismissed_app_suggestion_stays_quiet_for_thirty_days(desk):
    assert desk.service.may_suggest("sample_app")
    desk.service.suggestion_dismissed("sample_app")
    assert not desk.service.may_suggest("sample_app") and desk.service.may_suggest("other_app")
    desk.rig.wall.now += SUGGESTION_QUIET_MS - 1
    assert not desk.service.may_suggest("sample_app")
    desk.rig.wall.now += 1
    assert desk.service.may_suggest("sample_app") and SUGGESTION_QUIET_MS == 30 * 86_400_000


def test_every_fixed_word_is_written_in_every_language_and_every_method_is_classified():
    for key, row in WORDS.items():
        assert set(row) == set(LANGUAGES) and all(text.strip() for text in row.values()), key
    assert {name for name in READ_ONLY_RPCS if name.startswith("proactive.")} == {"proactive.overview"}
    assert {name for name in OWNER_ONLY if name.startswith("proactive.")} == {"proactive.step_answer", "proactive.builtin_set"}
    assert {item.rpc for item in GROUPS["task_manage"]} == {
        "proactive.board", "proactive.task", "proactive.proposal_start", "proactive.proposal_like", "proactive.proposal_skip",
        "proactive.proposal_dismiss", "proactive.task_finish", "proactive.task_delete", "proactive.step_assign"}
