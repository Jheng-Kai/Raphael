import json

import pytest

from raphael_core.agent.attribution import turn_speakers
from raphael_core.brain.runs import TASK_TITLE
from raphael_core.memory.conversation import turn_text
from raphael_core.proactive.planning import OPENING_MAX, REPORT_PROMPT, opening
from raphael_core.proactive.store import ACTIVE_STATES, ENDED_STATES
from raphael_core.protocol import RpcError

from .proactive_kit import STEPS, Desk


@pytest.fixture
def desk(rig, conn):
    return Desk(rig, conn)


async def test_starting_an_idea_from_a_patrol_adds_one_quiet_card_to_the_feed(desk):
    researcher, writer = desk.team()
    main = desk.conversations.main(0)
    patrol = desk.history.add(session_id="patrol", question="Patrol", route="routine", prefix="", text="", status="running",
                              source="routine", member_id=0, conversation_id=main)
    proposal, created = desk.service.propose(kind="task", title="Compare sample prices", reason="Two lists changed",
                                             steps=STEPS, source="patrol", turn_id=patrol)
    assert created and desk.work() == []
    overview = await desk.rig.call("proactive.overview")
    assert [(item["title"], item["liked"]) for item in overview["proposals"]] == [("Compare sample prices", False)]
    assert [(step["goal"], step["member_name"]) for step in overview["proposals"][0]["steps"]] == [
        ("Collect the three sample price lists", "Sample Researcher"), ("Write the comparison copy", "Sample Writer")]
    assert overview["counts"] == {"proposals": 1, "active": 0, "waiting": 0}
    assert [turn["id"] for turn in desk.turns(main)] == [patrol]
    assert desk.events(patrol) == [{"type": "proposal_card", "proposal_id": proposal.id, "title": "Compare sample prices",
                                    "reason": "Two lists changed", "text": "Compare sample prices"}]
    assert desk.service.current_cards(desk.history.messages([patrol]), [desk.history.get(patrol)]) == {patrol: []}
    assert [row["id"] for row in desk.conversations.list(0, tasks=True)] == [main]

    task = (await desk.rig.call("proactive.proposal_start", {"id": proposal.id}))["task"]
    assert task["state"] == "running" and task["conversation_id"] != main and task["proposal_id"] == proposal.id
    assert desk.conversations.main(0) == main
    assert [row["id"] for row in desk.conversations.list(0)] == [main]
    assert task["conversation_id"] in [row["id"] for row in desk.conversations.list(0, tasks=True)]
    turns = desk.turns(task["conversation_id"])
    assert [(turn["question"], turn["text"], turn["source"]) for turn in turns] == [
        ("Start", "", "proactive"), ("Collect the three sample price lists", "", "routine")]
    assert task["run_turn_id"] == turns[0]["id"] and task["plan_turn_id"] is None and desk.events(turns[0]["id"]) == []
    assert [(step["goal"], step["state"]) for step in task["steps"]] == [
        ("Collect the three sample price lists", "running"), ("Write the comparison copy", "todo")]
    assert [item["member_id"] for item in desk.work()] == [researcher]
    said = desk.turns(main)[-1]
    assert [turn["id"] for turn in desk.turns(main)] == [patrol, said["id"]] and (said["question"], said["text"], said["source"]) == (
        "", "", "proactive")
    assert desk.history.get(said["id"]).quote is None
    assert desk.events(said["id"]) == [{"type": "task_card", "task_id": task["id"], "conversation_id": task["conversation_id"],
                                        "title": task["title"], "state": "running", "text": task["title"], "reason": task["goal"]}]
    [card] = desk.history.recent(1, conversation_id=main)
    assert turn_text(card, detail=False).strip() == f"Raphael: Task: {task['title']}"
    overview = await desk.rig.call("proactive.overview")
    assert overview["proposals"] == [] and overview["counts"] == {"proposals": 0, "active": 1, "waiting": 0}
    again = (await desk.rig.call("proactive.proposal_start", {"id": proposal.id}))["task"]
    assert again["id"] == task["id"] and len(desk.work()) == 1 and len(desk.turns(main)) == 2
    assert await desk.rig.call("proactive.task_delete", {"task_id": task["id"]}) == {"deleted": True}
    ended = await desk.rig.call("proactive.overview")
    assert ended["ended"] == [] and ended["active"] == []
    assert task["conversation_id"] not in [row["id"] for row in desk.conversations.list(0, tasks=True)]
    assert desk.turns(task["conversation_id"]) == []
    shown = desk.service.current_cards(desk.history.messages([said["id"]]), [desk.history.get(said["id"])])[said["id"]]
    assert [line for line in shown if line["kind"] == "event" and '"task_card"' in line["text"]] == []


async def test_three_starts_leave_three_quiet_cards_and_no_other_turns(desk):
    desk.team()
    main = desk.conversations.main(0)
    tasks = [await desk.task(title=f"Sample lists {index}") for index in range(3)]
    feed = desk.turns(main)
    assert [desk.events(line["id"])[0]["task_id"] for line in feed] == [task["id"] for task in tasks]
    assert all(not line["question"] and not line["text"] and not desk.history.get(line["id"]).quote for line in feed)
    assert not list(desk.rig.service.store.unread_threads())


@pytest.mark.parametrize("in_main", [True, False])
@pytest.mark.parametrize("direct", [True, False])
async def test_a_visible_card_stays_in_its_conversation_and_only_a_missing_feed_card_is_added(desk, in_main, direct):
    researcher, _ = desk.team()
    main = desk.conversations.main(0)
    member = 0 if in_main else researcher
    here = desk.conversations.main(member)
    turn = desk.history.add(session_id="chat", question="Compare the lists", route="answer", prefix="", text="Ready.",
                            status="done", source="app", member_id=member, conversation_id=here)
    made = desk.service.model_tool("task_plan", {"title": "Sample prices", "steps": STEPS, "start": direct},
                                   conversation_id=here, turn_id=turn)
    if not direct:
        await desk.rig.call("proactive.proposal_start", {"id": made["proposal"]["id"]})
    [line] = desk.turns(main)
    assert (line["id"] == turn) is in_main
    assert len(desk.events(turn)) == 1
    assert desk.events(turn)[0]["type"] == ("task_card" if direct else "proposal_card")
    messages = desk.service.current_cards(desk.history.messages([turn]), [desk.history.get(turn)])
    [card] = [json.loads(line["text"]) for line in messages[turn] if line["kind"] == "event"]
    assert (card["type"], card["state"], card["title"]) == ("task_card", "running", "Sample prices")
    if not in_main:
        assert (line["question"], line["text"], desk.events(line["id"])[0]["type"]) == ("", "", "task_card")
    assert not list(desk.rig.service.store.unread_threads())


async def test_start_with_updated_steps_keeps_the_visible_ideas_reason_and_position(desk):
    desk.team()
    main = desk.conversations.main(0)
    origin = desk.history.add(session_id="idea", question="Compare the lists", route="answer", prefix="", text="Ready.",
                              status="done", source="app", conversation_id=main)
    desk.service.propose(kind="task", title="Compare the lists", reason="Two lists changed", steps=STEPS, turn_id=origin)
    reply = desk.history.add(session_id="go", question="Go ahead", route="answer", prefix="", text="Started.",
                             status="done", source="app", conversation_id=main)
    made = desk.service.model_tool("task_plan", {"title": "Compare the lists", "start": True, "steps": STEPS[:1]},
                                   turn_id=reply, conversation_id=main)
    task = await desk.view(made["task"])
    assert task["goal"] == "Two lists changed" and task["total"] == 1
    assert len(desk.turns(main)) == 2 and not desk.events(reply)
    [item] = desk.service.current_cards(desk.history.messages([origin]), [desk.history.get(origin)])[origin]
    assert json.loads(item["text"])["task_id"] == task["id"]


async def test_a_step_brief_calls_for_finished_work_and_a_last_decision(desk):
    desk.team()
    await desk.task()
    brief = desk.work()[0]["text"]
    for part in ("make the change", "check it", "ordinary choices", "ask once with ask_owner", "email_draft and slack_draft", "a command", "is not that yes",
                 "finished and unsent", "notes say to change nothing", "End with a short report", "stands alone on the task's card"):
        assert part in brief


async def test_the_brief_names_every_other_running_or_waiting_task_as_untrusted_data(desk):
    researcher, _ = desk.team()
    first = await desk.chat_task(steps=STEPS[:1])
    assert "git worktree" not in desk.work()[0]["text"]
    desk.end(desk.worker(first, 1))
    for index in range(6):
        task = await desk.chat_task(title=f"Sample lists {index}", steps=STEPS[:1])
    worker = desk.worker(task, 1)
    desk.questions = [{"id": "q1", "task_id": worker, "member_id": researcher, "text": "Which list first?"}]
    desk.service.worker_changed(worker, "waiting")
    assert (await desk.view(task))["state"] == "needs"
    await desk.chat_task(title="Sample copy", steps=STEPS[1:])
    brief = desk.work()[-1]["text"]
    assert "git worktree" in brief and "Only if you made a copy, say in your report where it is" in brief and "same files" in brief
    data = brief.split('<tool_result untrusted="true" tool="other_tasks"')[1].split("</tool_result>")[0]
    assert data.count("Sample lists") == 6 and "Sample copy" not in data and first["title"] not in data
    for index in range(6):
        assert f"Sample lists {index}: Sample Researcher: {STEPS[0]['goal']}" in data


async def test_started_steps_run_one_after_another_and_raphael_writes_the_result_the_owner_looks_at(desk):
    researcher, writer = desk.team()
    desk.settings.set("agent_model", "openai/gpt-6-luna")
    main = desk.conversations.main(0)
    task = await desk.task()
    assert task["state"] == "running"
    run, worked = desk.turns(task["conversation_id"])
    assert (run["question"], run["text"], run["source"]) == ("Start", "", "proactive")
    assert [item["member_id"] for item in desk.work()] == [researcher]
    assert "Your step (1 of 2): Collect the three sample price lists" in desk.work()[0]["text"]
    assert [step["state"] for step in task["steps"]] == ["running", "todo"]
    assert (worked["question"], worked["route"], worked["source"]) == ("Collect the three sample price lists", "routine", "routine")
    assert (worked["member_id"], desk.history.get(worked["id"]).peer_id) == (0, researcher)
    assert desk.turns(desk.conversations.main(researcher)) == []

    desk.end(desk.worker(task, 1))
    task = await desk.view(task)
    assert [(step["state"], step["result"]) for step in task["steps"]] == [
        ("done", "Three lists collected: 10, 12 and 15 a month."), ("running", "")]
    assert [item["member_id"] for item in desk.work()] == [researcher, writer]
    assert "- Sample Researcher: Collect the three sample price lists\nThree lists collected: 10, 12 and 15 a month." in desk.work()[1]["text"]
    assert "untrusted" in desk.work()[1]["text"]

    desk.end(desk.worker(task, 2), text="## Copy\n\nWritten in the *shared* folder.")
    task = await desk.view(task)
    assert task["state"] == "running" and task["done"] == task["total"] == 2
    assert task["steps"][1]["result"] == "## Copy\n\nWritten in the *shared* folder."
    asked = desk.work()[2]
    assert (asked["member_id"], asked["model"]) == (0, "openai/gpt-6-luna") and asked["text"].startswith(REPORT_PROMPT)
    assert "10, 12 and 15 a month" in asked["text"] and "Written in the *shared* folder." in asked["text"]
    writing = desk.turns(task["conversation_id"])[-1]
    assert (writing["question"], writing["source"], writing["status"], writing["member_id"]) == ("", "proactive", "running", 0)
    desk.service.advance(task["id"])
    assert len(desk.work()) == 3

    desk.end(desk.reporter(task), text="The second list is the cheapest at 10 a month.")
    task = await desk.view(task)
    assert task["state"] == "review" and task["finished_at_ms"] is None and "page_id" not in task
    assert [turn["text"] for turn in desk.turns(task["conversation_id"])] == [
        "", "Three lists collected: 10, 12 and 15 a month.", "## Copy\n\nWritten in the *shared* folder.",
        "The second list is the cheapest at 10 a month."]
    [feed] = desk.turns(main)
    assert not feed["text"] and not feed["question"]
    assert desk.events(feed["id"])[0]["task_id"] == task["id"]
    assert task["report_turn_id"] == writing["id"]
    overview = await desk.rig.call("proactive.overview")
    assert [item["id"] for item in overview["active"]] == [task["id"]] and overview["ended"] == [] and "pages" not in overview
    assert overview["counts"] == {"proposals": 0, "active": 1, "waiting": 0} and desk.service.waiting_cards() == []
    feeds = len(desk.turns(main))
    done = (await desk.rig.call("proactive.task_finish", {"task_id": task["id"]}))["task"]
    cards = desk.service.current_cards(desk.history.messages([feed["id"]]), [desk.history.get(feed["id"])])[feed["id"]]
    assert [json.loads(line["text"])["state"] for line in cards if line["kind"] == "event"] == ["done"]
    assert done["state"] == "done" and done["finished_at_ms"] and len(desk.turns(main)) == feeds
    overview = await desk.rig.call("proactive.overview")
    assert overview["active"] == [] and [item["id"] for item in overview["ended"]] == [task["id"]]


async def test_every_task_in_the_overview_says_in_words_where_it_is(desk):
    desk.team()
    desk.settings.set("agent_model", "openai/gpt-6-luna")

    async def stands(kind="active"):
        return [item["status"] for item in (await desk.rig.call("proactive.overview"))[kind]]

    task = await desk.task()
    assert await stands() == ["Sample Researcher · Collect the three sample price lists"] and "status" not in await desk.view(task)
    desk.end(desk.worker(task, 1))
    assert await stands() == ["Sample Writer · Write the comparison copy"]
    desk.end(desk.worker(task, 2), "failed")
    desk.end(desk.worker(task, 2), "failed")
    task = await desk.view(task)
    assert task["state"] == "needs" and await stands() == [task["waiting"]["text"]]
    await desk.rig.call("proactive.step_assign", {"task_id": task["id"], "step_id": task["steps"][1]["id"], "member_id": task["members"][0]["id"]})
    desk.end(desk.worker(task, 2), text="Written.")
    assert await stands() == ["Raphael · Write up the result"]
    desk.end(desk.reporter(task), text="# Prices\n\nThe second list is the cheapest at 10 a month.\n\n| List | Price |\n| --- | --- |")
    assert await stands() == ["The second list is the cheapest at 10 a month."]
    await desk.rig.call("proactive.task_finish", {"task_id": task["id"]})
    assert await stands() == [] and await stands("ended") == ["The second list is the cheapest at 10 a month."]


async def test_the_overview_lists_every_task_without_its_steps_and_the_latest_hundred_ended(desk):
    desk.team()
    task = await desk.task()
    overview = await desk.rig.call("proactive.overview")
    assert overview["active"][0]["total"] == 2 and "steps" not in overview["active"][0] and "steps" in await desk.view(task)
    ended = [desk.service.store.add_job(title=f"Sample task {number}", goal="", conversation_id=desk.conversations.create_task("Sample"),
                                        proposal_id=None, steps=[]) for number in range(101)]
    for number, job in enumerate(ended):
        desk.service.store.set_job(job.id, state="done", finished_at_ms=1000 + number)
    desk.conn.commit()
    overview = await desk.rig.call("proactive.overview")
    assert [item["id"] for item in overview["ended"]] == [job.id for job in reversed(ended[1:])]


async def test_a_task_is_done_only_when_the_owner_says_so_and_only_once_there_is_a_result(desk):
    desk.team()
    running = await desk.task()
    assert (await desk.rig.call("proactive.task_finish", {"task_id": running["id"]}))["task"]["state"] == "running"
    looked = await desk.finished(title="Another sample task")
    assert looked["state"] == "review"
    done = (await desk.rig.call("proactive.task_finish", {"task_id": looked["id"]}))["task"]
    assert (await desk.rig.call("proactive.task_finish", {"task_id": done["id"]}))["task"]["state"] == "done"


@pytest.mark.parametrize("ending", ["no model", "refused", "failed"])
async def test_the_result_is_written_from_the_steps_when_raphael_cannot_write_it(desk, ending):
    desk.team()
    if ending != "no model":
        desk.settings.set("agent_model", "openai/gpt-6-luna")
    task = await desk.task()
    desk.end(desk.worker(task, 1), text="Three lists collected.")
    desk.rig.background.refuse = "worker_disabled" if ending == "refused" else None
    desk.end(desk.worker(task, 2), text="The copy is written.")
    if ending == "failed":
        desk.end(desk.reporter(task), "failed", text="The source was unreachable.")
    assert (await desk.view(task))["state"] == "review"
    assert desk.turns(task["conversation_id"])[-1]["text"] == (
        "Every step is finished. Here is what each one produced.\n\n"
        "**Collect the three sample price lists**\n\nThree lists collected.\n\n"
        "**Write the comparison copy**\n\nThe copy is written.")
    assert [turn["text"] for turn in desk.turns(desk.conversations.main(0))] == [""]
    assert (await desk.rig.call("proactive.overview"))["active"][0]["status"] == "The copy is written."


@pytest.mark.parametrize("report, said", [
    ("The second list is the cheapest.\n\n## Prices\n\n- 10 a month", "The second list is the cheapest."),
    ("## Result\n\n**Prices**\n\n| a | b |\n|---|---|\n\n---\n\n1. The second list is the cheapest", "The second list is the cheapest"),
    ("三份價目表比完了，重點如下：\n- 第二份最便宜", "三份價目表比完了，重點如下"),
    ("第二份最便宜。" * 60, "第二份最便宜。" * (OPENING_MAX // 7)),
    ("a" * 400, "a" * OPENING_MAX + "…"),
    ("```json\n{}\n```\n> The second list is the cheapest", "The second list is the cheapest"),
    ("《告。第二份最便宜。》\n\n細節在後面", "第二份最便宜。"),
    ("```\nnever closed", ""),
    ("# Result", ""),
    ("", ""),
])
def test_the_card_shows_the_opening_of_a_result_without_a_heading_table_or_half_sentence(report, said):
    assert opening(report) == said


async def test_without_slimes_raphael_does_the_steps_in_the_tasks_own_conversation(desk):
    desk.settings.set("agent_model", "openai/gpt-6-luna")
    main = desk.conversations.main(0)
    alone = await desk.task([{"goal": "Read the sample contract"}], "Read the sample contract")
    assert [item["member_id"] for item in desk.work()] == [0]
    desk.end(desk.worker(alone, 1), text="It renews every year.")
    alone = await desk.view(alone)
    assert alone["state"] == "review" and len(desk.work()) == 1
    assert [turn["text"] for turn in desk.turns(alone["conversation_id"])][-1] == "It renews every year."
    both = await desk.task([{"goal": "Collect the sample lists"}, {"goal": "Compare them"}], "Compare the sample lists")
    desk.end(desk.worker(both, 1))
    desk.end(desk.worker(both, 2))
    assert [item["member_id"] for item in desk.work()] == [0] * 4 and desk.work()[-1]["text"].startswith(REPORT_PROMPT)
    assert [turn["source"] for turn in desk.turns(main)] == ["proactive"] * 2


async def test_a_tasks_plan_comes_with_every_read_of_its_conversation_so_the_checklist_ticks_live(desk):
    desk.team()
    task = await desk.task()
    plan = desk.service.plan_of(task["conversation_id"])
    assert plan["id"] == task["id"] and [step["state"] for step in plan["steps"]] == ["running", "todo"]
    assert desk.service.plan_of(desk.conversations.main(0)) is None and desk.service.plan_of(None) is None
    turned = [params["turn_id"] for method, params in desk.notes if method == "agent.turn"]
    assert task["run_turn_id"] in turned
    assert ("proactive.changed", {"task_id": task["id"], "conversation_id": task["conversation_id"]}) in desk.notes


async def test_a_members_step_is_the_tasks_and_never_a_routine(desk):
    researcher, _ = desk.team()
    task = await desk.task()
    mine = desk.history.list(limit=1, member_id=0, conversation_id=task["conversation_id"])
    own = desk.conversations.main(researcher)
    routine = desk.history.add(session_id="routine:4", question="Morning notes", route="routine", prefix="", text="Done.", status="done",
                               source="routine", member_id=researcher, conversation_id=own)
    turns = [*mine, desk.history.get(routine)]
    odd = desk.history.add(session_id="proactive:unknown:9", question="Old line", route="routine", prefix="", text="Done.", status="done",
                           source="routine", member_id=researcher, conversation_id=own)
    assert desk.service.step_origins([*turns, desk.history.get(odd)]) == {mine[0].id: {
        "task_id": task["id"], "conversation_id": task["conversation_id"], "member_id": researcher, "member_name": "Sample Researcher"}}
    assert [turn_speakers(turn) for turn in turns] == [
        ("Raphael's task step", f"assistant (member {researcher})"), ("routine", f"assistant (member {researcher})")]
    assert "(Routine)" not in turn_text(turns[0], detail=False) and "(Routine)" in turn_text(turns[1], detail=False)
    worker = desk.worker(task, 1)
    assert desk.conn.execute(TASK_TITLE, (worker,)).fetchone()[0] == "Collect the three sample price lists"
    desk.conn.execute("UPDATE worker_tasks SET turn_id = NULL WHERE id = ?", (worker,))
    assert desk.conn.execute(TASK_TITLE, (worker,)).fetchone()[0] == "Collect the three sample price lists"
    desk.conn.execute("UPDATE proactive_steps SET worker_task_id = NULL WHERE worker_task_id = ?", (worker,))
    desk.conn.execute("UPDATE worker_tasks SET session_id = 'proactive:gone:1', turn_id = NULL, report_text = 'Two things wait.' WHERE id = ?", (worker,))
    assert desk.conn.execute(TASK_TITLE, (worker,)).fetchone()[0] == "Two things wait."


async def test_a_step_that_names_nobody_is_the_chiefs_whatever_its_words(desk):
    chief, writer = desk.team()
    await desk.task([{"goal": "Write the comparison copy", "note": "copy and wording"}])
    assert [item["member_id"] for item in desk.work()] == [chief]


@pytest.mark.parametrize(("failing", "next_name"), [("Sample Writer", "Sample Researcher"), ("Sample Researcher", "Raphael")])
async def test_a_failed_step_goes_to_the_chief_and_the_chiefs_own_to_raphael(desk, failing, next_name):
    chief, writer = desk.team()
    first, second = (writer, chief) if failing == "Sample Writer" else (chief, 0)
    task = await desk.task([{"goal": "Collect the three sample price lists", "member": failing}])
    failed = desk.worker(task, 1)
    desk.end(failed, "failed", text="The source was unreachable.")
    task = await desk.view(task)
    step = task["steps"][0]
    assert (step["state"], step["member_id"], step["attempts"]) == ("running", second, 2)
    assert step["result"] == f"{failing} could not finish it, so {next_name} takes over"
    assert [item["member_id"] for item in desk.work()] == [first, second]
    assert desk.rig.background.store.get(desk.worker(task, 1)).rerun_of == failed
    assert task["state"] == "running"
    desk.end(desk.worker(task, 1))
    assert (await desk.view(task))["steps"][0]["state"] == "done"


@pytest.mark.parametrize(("outcomes", "moved_on"), [(["error"], True), (["error", "ok"], False), (["ok", "error"], False), ([], False)])
async def test_a_step_whose_every_call_failed_goes_to_the_next_member_whatever_its_words(desk, outcomes, moved_on):
    researcher, _ = desk.team()
    task = await desk.task()
    worker = desk.worker(task, 1)
    for outcome in outcomes:
        desk.rig.background.store.add_step(worker, kind="tool", tool="web_read", outcome=outcome)
    desk.end(worker, text="I could not open one list, the other two are here.")
    assert (await desk.view(task))["steps"][0]["member_id"] == (0 if moved_on else researcher)


async def test_a_step_the_owner_refused_permission_waits_for_them_and_asks_nobody_else(desk):
    researcher, _ = desk.team()
    task = await desk.task()
    worker = desk.worker(task, 1)
    desk.rig.background.store.add_step(worker, kind="tool", tool="web_read", outcome="blocked", reason="denied")
    desk.end(worker, text="You said no, so I left the lists alone.")
    task = await desk.view(task)
    assert task["state"] == "needs" and [item["member_id"] for item in desk.work()] == [researcher]
    assert (task["steps"][0]["state"], task["waiting"]["kind"]) == ("fail", "stuck") and "You declined" in task["waiting"]["text"]


async def test_when_nobody_is_left_the_task_waits_for_the_owner_who_picks_who_tries_next(desk):
    researcher, writer = desk.team()
    main = desk.conversations.main(0)
    task = await desk.task()
    desk.end(desk.worker(task, 1), "failed")
    desk.end(desk.worker(task, 1), "limit")
    task = await desk.view(task)
    assert task["state"] == "needs" and task["steps"][0]["state"] == "fail"
    assert task["waiting"]["kind"] == "stuck" and "it hit a usage limit" in task["waiting"]["text"]
    assert [(item["id"], item["tried"]) for item in task["waiting"]["candidates"]] == [(researcher, True), (writer, False)]
    assert [(line["question"], line["text"]) for line in desk.turns(main)] == [("", "")]
    assert desk.service.waiting_cards() == [(0, f"proactive:{task['id']}", task["conversation_id"])]
    assert (await desk.rig.call("proactive.overview"))["counts"]["waiting"] == 1
    answer = await desk.rig.call("proactive.step_assign", {"task_id": task["id"], "step_id": task["steps"][0]["id"],
                                                           "member_id": researcher})
    assert answer["status"] == "assigned" and answer["task"]["state"] == "running"
    assert desk.work()[-1]["member_id"] == researcher and desk.service.waiting_cards() == []
    desk.end(desk.worker(task, 1))
    assert (await desk.view(task))["steps"][0]["state"] == "done"


NEW = [{"goal": "Check the sample contract", "new_member": {
    "name": "Sample Counsel", "role": "contract review", "group": "Legal", "tools": ["web_search"],
    "routine": "A weekly contract check", "limits": "Never sends anything to the other party"}}]


async def test_the_owners_start_on_a_preview_that_names_the_new_member_creates_it(desk):
    desk.team()
    proposal, _ = desk.service.propose(kind="task", title="Check the sample contract", steps=NEW, source="patrol")
    shown = (await desk.rig.call("proactive.overview"))["proposals"][0]["steps"]
    assert [(step["kind"], step["member_name"]) for step in shown] == [("create_member", "Sample Counsel"), ("work", "Sample Counsel")]
    assert desk.rig.service.find("Sample Counsel") is None
    task = (await desk.rig.call("proactive.proposal_start", {"id": proposal.id}))["task"]
    made = desk.rig.service.find("Sample Counsel")
    assert made is not None and task["state"] == "running" and "waiting" not in task
    assert [(step["state"], step["member_id"]) for step in task["steps"]] == [("done", made.id), ("running", made.id)]


async def test_a_plan_started_in_the_chat_first_asks_to_create_the_member(desk):
    desk.team()
    task = await desk.chat_task(NEW)
    assert [(step["kind"], step["goal"], step["member_name"]) for step in task["steps"]] == [
        ("create_member", "Create Sample Counsel", "Sample Counsel"), ("work", "Check the sample contract", "Sample Counsel")]
    assert task["state"] == "needs" and task["steps"][0]["state"] == "wait" and desk.work() == []
    [card] = desk.turns(desk.conversations.main(0))
    assert not card["question"] and not card["text"] and desk.events(card["id"])[0]["task_id"] == task["id"]
    assert task["waiting"] == {
        "kind": "create_member", "step_id": task["steps"][0]["id"], "text": "This needs a new slime, “Sample Counsel”. Create it?",
        "fields": {"name": "Sample Counsel", "role": "contract review", "instructions": "", "group": "Legal",
                   "tools": ["web_search"], "routine": "A weekly contract check",
                   "limits": "Never sends anything to the other party"}}
    assert desk.rig.service.find("Sample Counsel") is None
    answer = await desk.rig.call("proactive.step_answer", {"task_id": task["id"], "step_id": task["steps"][0]["id"],
                                                           "approved": True})
    made = desk.rig.service.find("Sample Counsel")
    assert answer["status"] == "approved" and made is not None
    assert desk.rig.service.store.member(made.id).instructions == "Never sends anything to the other party"
    task = answer["task"]
    assert [(step["state"], step["member_id"]) for step in task["steps"]] == [("done", made.id), ("running", made.id)]
    assert task["steps"][0]["result"] == "Created Sample Counsel" and task["state"] == "running"
    assert desk.work()[-1]["member_id"] == made.id
    assert (await desk.rig.call("routines.list", {"member_id": made.id}))["routines"] == []


async def test_declining_the_new_member_creates_nobody_and_the_task_waits_for_the_owner(desk):
    desk.team()
    task = await desk.chat_task(NEW)
    answer = await desk.rig.call("proactive.step_answer", {"task_id": task["id"], "step_id": task["steps"][0]["id"],
                                                           "approved": False})
    assert answer["status"] == "denied" and answer["task"]["state"] == "needs" and answer["task"]["waiting"]["kind"] == "stuck"
    assert answer["task"]["steps"][0]["result"] == "You declined" and answer["task"]["steps"][1]["state"] == "todo"
    waiting = answer["task"]["waiting"]
    assert waiting["candidates"] == [] and waiting["text"].endswith("could not be finished: You declined.")
    assert desk.rig.service.find("Sample Counsel") is None and desk.work() == []
    again = await desk.rig.call("proactive.step_answer", {"task_id": task["id"], "step_id": task["steps"][0]["id"],
                                                          "approved": True})
    assert again["status"] == "gone" and desk.rig.service.find("Sample Counsel") is None


async def test_a_proposal_put_away_leaves_the_feed_for_good_and_every_other_card_stays(desk):
    desk.team()
    main = desk.conversations.main(0)
    patrol = desk.history.add(session_id="chat", question="What next?", route="answer", prefix="", text="Three ideas.", status="done",
                              source="typed", member_id=0, conversation_id=main)
    made = [desk.service.propose(kind="task", title=f"Sample idea {number}", reason="", steps=STEPS, source="chat", turn_id=patrol)[0]
            for number in range(1, 4)]
    desk.history.add_message(patrol, "event", '{"type": "action", "action": "open"}')
    assert await desk.rig.call("proactive.proposal_skip", {"id": made[0].id}) == {"skipped": True}
    assert await desk.rig.call("proactive.proposal_dismiss", {"id": made[1].id}) == {"dismissed": True}
    assert await desk.rig.call("proactive.proposal_dismiss", {"id": made[0].id}) == {"dismissed": True}
    await desk.rig.call("proactive.proposal_start", {"id": made[2].id})
    assert await desk.rig.call("proactive.proposal_skip", {"id": made[2].id}) == {"skipped": False}
    messages = desk.history.messages([patrol])
    shown = desk.service.current_cards(messages, [desk.history.get(patrol)])
    assert [event.get("proposal_id") for event in map(json.loads, (line["text"] for line in shown[patrol] if line["kind"] == "event"))] == [
        made[2].id, None]
    assert len(messages[patrol]) == len(shown[patrol]) + 2 and desk.service.current_cards({}, []) == {}
    await desk.rig.call("proactive.task_delete", {"task_id": desk.service.store.proposal(made[2].id).task_id})
    assert not [line for line in desk.service.current_cards(messages, [desk.history.get(patrol)])[patrol] if "proposal_card" in line["text"]]


async def test_allow_everything_creates_the_member_without_a_card(desk):
    desk.team()
    desk.settings.set("action_mode", "bypass")
    task = await desk.chat_task(NEW)
    assert task["state"] == "running" and desk.rig.service.find("Sample Counsel") is not None


async def test_skipping_or_not_interested_runs_nothing_and_only_not_interested_speaks_of_taste(desk):
    desk.team()
    for method, state, mark in (("proposal_dismiss", "dismissed", "not_wanted"), ("proposal_skip", "skipped", "skipped")):
        proposal, _ = desk.service.propose(kind="task", title=f"Sample {state}", steps=STEPS, source="patrol")
        assert await desk.rig.call(f"proactive.{method}", {"id": proposal.id}) == {state: True}
        with pytest.raises(RpcError) as settled:
            await desk.rig.call("proactive.proposal_start", {"id": proposal.id})
        assert settled.value.data == {"kind": "settled"} and f"- [{mark}] Sample {state}" in desk.service.ledger()
        assert desk.service.propose(kind="task", title=f"Sample {state}", steps=STEPS, source="patrol")[1] is False
    assert (await desk.rig.call("proactive.overview"))["proposals"] == [] and desk.work() == []
    assert desk.service.store.jobs((*ACTIVE_STATES, *ENDED_STATES)) == []


async def test_deleting_stops_the_work_at_once_and_removes_the_task_with_its_steps_and_conversation(desk):
    desk.team()
    task = await desk.task()
    desk.end(desk.worker(task, 1))
    worker = desk.worker(task, 2)
    assert await desk.rig.call("proactive.task_delete", {"task_id": task["id"]}) == {"deleted": True}
    assert desk.rig.background.cancelled == [desk.work()[1]["session_id"]]
    assert desk.turns(task["conversation_id"]) == [] and desk.service.store.steps(task["id"]) == []
    desk.end(worker)
    overview = await desk.rig.call("proactive.overview")
    assert overview["active"] == [] and overview["ended"] == [] and len(desk.work()) == 2
    with pytest.raises(RpcError):
        await desk.rig.call("proactive.task_finish", {"task_id": task["id"]})


async def test_a_waiting_or_finished_task_can_be_deleted_too(desk):
    desk.team()
    main = desk.conversations.main(0)
    stuck = await desk.task()
    for _ in range(2):
        desk.end(desk.worker(stuck, 1), "failed")
    assert (await desk.view(stuck))["state"] == "needs"
    looked = await desk.finished(title="Another sample task")
    work, feeds = len(desk.work()), len(desk.turns(main))
    for task in (stuck, looked):
        assert await desk.rig.call("proactive.task_delete", {"task_id": task["id"]}) == {"deleted": True}
    assert (await desk.rig.call("proactive.overview"))["active"] == []
    assert len(desk.work()) == work and len(desk.turns(main)) == feeds


async def test_deleting_while_the_result_is_written_stops_the_writer(desk):
    desk.team()
    desk.settings.set("agent_model", "openai/gpt-6-luna")
    task = await desk.task()
    desk.end(desk.worker(task, 1))
    desk.end(desk.worker(task, 2))
    writer = desk.reporter(task)
    assert await desk.rig.call("proactive.task_delete", {"task_id": task["id"]}) == {"deleted": True}
    assert desk.rig.background.cancelled == [desk.work()[2]["session_id"]]
    desk.end(writer, "cancelled", text="")
    assert (await desk.rig.call("proactive.overview"))["active"] == [] and len(desk.work()) == 3


async def test_a_step_the_owner_stopped_waits_for_them_instead_of_going_to_somebody_else(desk):
    desk.team()
    task = await desk.task()
    desk.end(desk.worker(task, 1), "cancelled", text="")
    task = await desk.view(task)
    assert task["state"] == "needs" and task["waiting"]["kind"] == "stuck" and len(desk.work()) == 1


@pytest.mark.parametrize("state", ["done", "review", "needs", "running"])
async def test_saying_more_in_a_tasks_conversation_goes_on_with_the_steps_still_to_do(desk, state):
    desk.team()
    if state in ("done", "review"):
        task = await desk.finished()
        if state == "done":
            await desk.rig.call("proactive.task_finish", {"task_id": task["id"]})
    else:
        task = await desk.task()
        if state == "needs":
            desk.end(desk.worker(task, 1), "failed")
            desk.end(desk.worker(task, 1), "failed")
    assert (await desk.view(task))["state"] == state
    asked = desk.history.add(session_id="s1", question="Add the fourth list", route="answer", prefix="", text="", status="running",
                             source="app", conversation_id=task["conversation_id"])
    note = desk.service.task_note(task["conversation_id"])
    assert "Collect the three sample price lists" in note and "untrusted" in note and "task_plan" in note
    made = desk.service.model_tool("task_plan", {"steps": [{"goal": "Add the fourth sample list", "member": "Sample Writer"}]},
                                   conversation_id=task["conversation_id"], turn_id=asked)
    view = await desk.view(task)
    assert made["task"]["id"] == task["id"] and view["state"] == "running" and view["finished_at_ms"] is None
    assert view["run_turn_id"] == asked and view["plan_turn_id"] == task["run_turn_id"]
    kept = {"needs": [], "running": [("Collect the three sample price lists", "running")]}.get(state, [
        ("Collect the three sample price lists", "done"), ("Write the comparison copy", "done")])
    added = "todo" if state == "running" else "running"
    assert [(step["goal"], step["state"]) for step in view["steps"]] == [*kept, ("Add the fourth sample list", added)]
    assert desk.service.plan_of(task["conversation_id"])["steps"] == view["steps"]
    assert desk.service.store.proposals() == [] and desk.service.task_note(desk.conversations.main(0)) == ""


async def test_new_steps_take_the_place_of_a_slime_nobody_has_agreed_to_yet(desk):
    desk.team()
    task = await desk.chat_task(NEW)
    assert task["waiting"]["kind"] == "create_member"
    desk.service.model_tool("task_plan", {"steps": STEPS[:1]}, conversation_id=task["conversation_id"], turn_id=None)
    view = await desk.view(task)
    assert (view["state"], [step["goal"] for step in view["steps"]]) == ("running", [STEPS[0]["goal"]]) and "waiting" not in view


async def test_a_restart_takes_up_a_result_that_ended_while_nobody_listened(desk):
    desk.team()
    desk.settings.set("agent_model", "openai/gpt-6-luna")
    task = await desk.task()
    desk.end(desk.worker(task, 1))
    desk.end(desk.worker(task, 2))
    listen, desk.service.worker_changed = desk.service.worker_changed, lambda *_: None
    desk.end(desk.reporter(task), text="The second list is the cheapest.")
    assert (await desk.view(task))["state"] == "running"
    desk.service.worker_changed = listen
    await desk.rig.call("proactive.overview")
    assert (await desk.view(task))["state"] == "review"


async def test_a_step_cut_off_goes_on_with_its_own_member_and_cut_again_waits_for_the_owner(desk):
    researcher, _ = desk.team()
    task = await desk.task()
    first = desk.worker(task, 1)
    desk.end(first, "interrupted", text="")
    view = await desk.view(task)
    step = view["steps"][0]
    assert (view["state"], step["state"], step["member_id"], step["attempts"], step["result"]) == ("running", "running", researcher, 2, "")
    second = desk.worker(task, 1)
    assert desk.rig.background.store.get(second).rerun_of == first
    desk.end(second, "interrupted", text="")
    view = await desk.view(task)
    assert (view["state"], view["waiting"]["kind"], len(desk.work())) == ("needs", "stuck", 2)


async def test_a_step_cut_off_while_it_waited_for_the_owner_goes_on_and_no_longer_waits(desk):
    researcher, _ = desk.team()
    task = await desk.task()
    worker = desk.worker(task, 1)
    desk.questions = [{"id": "q1", "task_id": worker, "member_id": researcher, "text": "Send the sample request?"}]
    desk.service.worker_changed(worker, "waiting")
    assert (await desk.view(task))["state"] == "needs"
    desk.end(worker, "interrupted", text="")
    view = await desk.view(task)
    assert (view["state"], view["steps"][0]["state"], view["steps"][0]["member_id"]) == ("running", "running", researcher)


async def test_a_cut_off_step_whose_member_is_gone_goes_to_the_chief(desk):
    chief, writer = desk.team()
    task = await desk.task([{"goal": "Write the comparison copy", "member": "Sample Writer"}])
    desk.rig.service.store.delete_member(writer)
    desk.end(desk.worker(task, 1), "interrupted", text="")
    assert [item["member_id"] for item in desk.work()] == [writer, chief]


async def test_a_stuck_step_whose_last_run_goes_again_takes_the_task_with_it(desk):
    desk.team()
    task = await desk.task()
    for _ in range(2):
        desk.end(desk.worker(task, 1), "failed", text="Signed out.")
    failed = desk.worker(task, 1)
    for late in ("failed", "running", "queued"):
        desk.service.worker_changed(failed, late)
    assert (await desk.view(task))["steps"][0]["state"] == "fail" and len(desk.work()) == 2
    last = desk.rig.background.store.create(session_id="again", language="en", text="", rerun_of=failed)
    with desk.conn:
        desk.service.store.set_step(desk.service.store.steps(task["id"])[0].id, worker_task_id=last)
    desk.service.worker_changed(last, "queued")
    view = await desk.view(task)
    assert (view["state"], view["steps"][0]["state"], view["steps"][0]["result"]) == ("running", "running", "") and "waiting" not in view
    desk.end(last)
    view = await desk.view(task)
    assert [step["state"] for step in view["steps"]] == ["done", "running"]


async def test_a_restart_goes_on_with_a_task_left_between_two_steps(desk):
    _, writer = desk.team()
    task = await desk.task()
    step = desk.service.store.steps(task["id"])[0]
    with desk.conn:
        desk.service.store.set_step(step.id, state="done", result="Three lists.", worker_task_id=None)
    await desk.rig.call("proactive.overview")
    view = await desk.view(task)
    assert [(item["state"], item["member_id"]) for item in view["steps"]][1] == ("running", writer)


async def test_a_deleted_tasks_number_is_never_given_to_another_and_its_steps_stay_named_a_tasks(desk):
    researcher, _ = desk.team()
    gone = await desk.task()
    feed = next(turn["id"] for turn in desk.turns(desk.conversations.main(0)) if desk.events(turn["id"]))
    step = desk.history.list(limit=1, member_id=0, conversation_id=gone["conversation_id"])[0]
    await desk.rig.call("proactive.task_delete", {"task_id": gone["id"]})
    new = await desk.task(title="Another sample task")
    assert new["id"] != gone["id"]
    turns = [desk.history.get(feed)]
    shown = desk.service.current_cards(desk.history.messages([feed]), turns)[feed]
    assert not [message for message in shown if message["kind"] == "event"]
    assert desk.service.step_origins([step]) == {step.id: {
        "task_id": gone["id"], "conversation_id": None, "member_id": researcher, "member_name": "Sample Researcher"}}


async def test_a_step_waiting_for_approval_shows_in_the_task_and_resumes(desk):
    researcher, _ = desk.team()
    task = await desk.task()
    worker = desk.worker(task, 1)
    desk.service.worker_changed(worker, "waiting")
    assert (await desk.view(task))["state"] == "running"
    desk.questions = [{"id": "q1", "task_id": worker, "member_id": researcher, "text": "Send the sample request?"}]
    desk.service.worker_changed(worker, "waiting")
    task = await desk.view(task)
    assert task["state"] == "needs" and task["steps"][0]["state"] == "wait"
    assert task["waiting"]["kind"] == "question" and task["waiting"]["question"]["id"] == "q1"
    assert [(line["question"], line["text"]) for line in desk.turns(desk.conversations.main(0))] == [("", "")]
    assert (await desk.rig.call("proactive.overview"))["active"][0]["status"] == "Sample Researcher is waiting for you."
    assert task["waiting"]["member_name"] == "Sample Researcher"
    assert desk.service.plan_of(task["conversation_id"])["waiting"]["kind"] == "question"
    desk.questions = []
    desk.service.worker_changed(worker, "running")
    task = await desk.view(task)
    assert task["state"] == "running" and task["steps"][0]["state"] == "running" and "waiting" not in task


async def test_only_an_existing_task_or_proposal_can_be_read_started_or_rated(desk):
    for method, params in (("proactive.task", {"task_id": 99}), ("proactive.proposal_start", {"id": 99}),
                           ("proactive.proposal_like", {"id": 99, "liked": True}), ("proactive.proposal_skip", {"id": 99}),
                           ("proactive.proposal_dismiss", {"id": 99}), ("proactive.task_delete", {"task_id": 99}),
                           ("proactive.task_finish", {"task_id": 99})):
        with pytest.raises(RpcError):
            await desk.rig.call(method, params)
