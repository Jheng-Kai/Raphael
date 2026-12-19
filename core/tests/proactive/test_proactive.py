import pytest

from raphael_core.protocol import RpcError

from .proactive_kit import STEPS, Desk


@pytest.fixture
def desk(rig, conn):
    return Desk(rig, conn)


async def test_a_proposal_waits_as_a_card_until_the_owner_starts_it_and_then_runs_in_its_own_conversation(desk):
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
        ("Collect the three sample price lists", ""), ("Write the comparison copy", "Sample Writer")]
    assert overview["counts"] == {"proposals": 1, "active": 0, "waiting": 0}
    assert [turn["id"] for turn in desk.turns(main)] == [patrol]
    assert desk.events(patrol) == [{"type": "proposal_card", "proposal_id": proposal.id, "title": "Compare sample prices",
                                    "reason": "Two lists changed", "text": "Compare sample prices"}]
    assert [row["id"] for row in desk.conversations.list(0, tasks=True)] == [main]

    task = (await desk.rig.call("proactive.proposal_start", {"id": proposal.id}))["task"]
    assert task["state"] == "running" and task["conversation_id"] != main and task["proposal_id"] == proposal.id
    assert desk.conversations.main(0) == main
    assert [row["id"] for row in desk.conversations.list(0)] == [main]
    assert task["conversation_id"] in [row["id"] for row in desk.conversations.list(0, tasks=True)]
    turns = desk.turns(task["conversation_id"])
    assert [(turn["question"], turn["text"], turn["source"]) for turn in turns] == [
        ("Start", "Started. I tick each step here as it finishes.", "app")]
    assert task["run_turn_id"] == turns[0]["id"] and task["plan_turn_id"] is None and desk.events(turns[0]["id"]) == []
    assert [(step["goal"], step["state"]) for step in task["steps"]] == [
        ("Collect the three sample price lists", "running"), ("Write the comparison copy", "todo")]
    assert [item["member_id"] for item in desk.work()] == [researcher]
    overview = await desk.rig.call("proactive.overview")
    assert overview["proposals"] == [] and overview["counts"] == {"proposals": 0, "active": 1, "waiting": 0}
    again = (await desk.rig.call("proactive.proposal_start", {"id": proposal.id}))["task"]
    assert again["id"] == task["id"] and len(desk.work()) == 1


async def test_started_steps_run_one_after_another_as_the_suited_member_and_the_result_is_filed(desk):
    researcher, writer = desk.team()
    main = desk.conversations.main(0)
    task = await desk.task()
    assert task["state"] == "running"
    run = desk.turns(task["conversation_id"])[-1]
    assert (run["question"], run["text"], run["source"]) == ("Start", "Started. I tick each step here as it finishes.", "app")
    assert [item["member_id"] for item in desk.work()] == [researcher]
    assert "Your step (1 of 2): Collect the three sample price lists" in desk.work()[0]["text"]
    assert [step["state"] for step in task["steps"]] == ["running", "todo"]
    worked = desk.turns(desk.conversations.main(researcher))[-1]
    assert (worked["question"], worked["route"], worked["source"]) == ("Collect the three sample price lists", "routine", "routine")

    desk.end(desk.worker(task, 1))
    task = await desk.view(task)
    assert [(step["state"], step["result"]) for step in task["steps"]] == [
        ("done", "Three lists collected: 10, 12 and 15 a month."), ("running", "")]
    assert [item["member_id"] for item in desk.work()] == [researcher, writer]
    assert "- Collect the three sample price lists: Three lists collected: 10, 12 and 15 a month." in desk.work()[1]["text"]

    desk.end(desk.worker(task, 2), text="Copy written in the shared folder.")
    task = await desk.view(task)
    assert task["state"] == "done" and task["done"] == task["total"] == 2 and task["page_id"]
    last = desk.turns(task["conversation_id"])[-1]
    assert last["text"] == "All done. The results are on the page below."
    page = desk.service._pages.store.get(task["page_id"])
    assert page["turn_id"] == last["id"] and page["title"] == "Compare sample prices · results"
    assert "Copy written in the shared folder." in page["html"] and "Sample Writer" in page["html"]
    feed = desk.turns(main)[-1]
    assert feed["text"] == "Finished: Compare sample prices"
    assert desk.events(feed["id"])[0] | {"text": ""} == {
        "type": "task_card", "task_id": task["id"], "conversation_id": task["conversation_id"],
        "title": "Compare sample prices", "state": "done", "text": ""}
    overview = await desk.rig.call("proactive.overview")
    assert overview["active"] == [] and [item["id"] for item in overview["ended"]] == [task["id"]]
    assert [item["page_id"] for item in overview["pages"]] == [task["page_id"]]


async def test_the_plan_travels_with_its_turns_so_the_checklist_ticks_live(desk):
    desk.team()
    task = await desk.task()
    plans = desk.service.plans_for_turns([task["run_turn_id"], 999])
    assert set(plans) == {task["run_turn_id"]}
    assert plans[task["run_turn_id"]]["role"] == "run" and len(plans[task["run_turn_id"]]["steps"]) == 2
    turned = [params["turn_id"] for method, params in desk.notes if method == "agent.turn"]
    assert task["run_turn_id"] in turned
    assert ("proactive.changed", {"task_id": task["id"], "conversation_id": task["conversation_id"]}) in desk.notes


async def test_a_failed_step_goes_to_the_next_suited_member(desk):
    researcher, writer = desk.team()
    task = await desk.task()
    desk.end(desk.worker(task, 1), "failed", text="The source was unreachable.")
    task = await desk.view(task)
    step = task["steps"][0]
    assert (step["state"], step["member_id"], step["attempts"]) == ("running", writer, 2)
    assert step["result"] == "Sample Researcher could not finish it, so Sample Writer takes over"
    assert [item["member_id"] for item in desk.work()] == [researcher, writer]
    assert task["state"] == "running"
    desk.end(desk.worker(task, 1))
    assert (await desk.view(task))["steps"][0]["state"] == "done"


async def test_a_member_who_gives_up_in_words_counts_as_failed(desk):
    researcher, writer = desk.team()
    task = await desk.task()
    desk.end(desk.worker(task, 1), text="I could not open the lists.")
    assert (await desk.view(task))["steps"][0]["member_id"] == writer


async def test_when_nobody_is_left_the_task_waits_for_the_owner_who_picks_who_tries_next(desk):
    researcher, writer = desk.team()
    main = desk.conversations.main(0)
    task = await desk.task()
    desk.end(desk.worker(task, 1), "failed")
    desk.end(desk.worker(task, 1), "limit")
    task = await desk.view(task)
    assert task["state"] == "needs" and task["steps"][0]["state"] == "fail"
    assert task["waiting"]["kind"] == "stuck" and "it hit a usage limit" in task["waiting"]["text"]
    assert [(item["id"], item["tried"]) for item in task["waiting"]["candidates"]] == [(researcher, True), (writer, True)]
    assert desk.turns(main)[-1]["text"] == "Waiting for you: Compare sample prices"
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


async def test_a_step_nobody_suits_first_asks_to_create_the_member(desk):
    desk.team()
    task = await desk.task(NEW)
    assert [(step["kind"], step["goal"], step["member_name"]) for step in task["steps"]] == [
        ("create_member", "Create Sample Counsel", "Sample Counsel"), ("work", "Check the sample contract", "Sample Counsel")]
    assert task["state"] == "needs" and task["steps"][0]["state"] == "wait" and desk.work() == []
    assert task["waiting"] == {
        "kind": "create_member", "step_id": task["steps"][0]["id"], "text": "This needs someone new, “Sample Counsel”. Create them?",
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


async def test_declining_the_new_member_creates_nobody_and_stops_the_task(desk):
    desk.team()
    task = await desk.task(NEW)
    answer = await desk.rig.call("proactive.step_answer", {"task_id": task["id"], "step_id": task["steps"][0]["id"],
                                                           "approved": False})
    assert answer["status"] == "denied" and answer["task"]["state"] == "stopped"
    assert answer["task"]["steps"][0]["result"] == "You declined" and answer["task"]["steps"][1]["state"] == "todo"
    assert desk.rig.service.find("Sample Counsel") is None and desk.work() == []
    assert desk.turns(task["conversation_id"])[-1]["text"] == "Stopped here. The remaining steps will not run."
    again = await desk.rig.call("proactive.step_answer", {"task_id": task["id"], "step_id": task["steps"][0]["id"],
                                                          "approved": True})
    assert again["status"] == "gone" and desk.rig.service.find("Sample Counsel") is None


async def test_allow_everything_creates_the_member_without_a_card(desk):
    desk.team()
    desk.settings.set("action_mode", "bypass")
    task = await desk.task(NEW)
    assert task["state"] == "running" and desk.rig.service.find("Sample Counsel") is not None


async def test_not_interested_runs_nothing_and_stopping_cancels_what_runs(desk):
    desk.team()
    proposal, _ = desk.service.propose(kind="task", title="Compare sample prices", steps=STEPS, source="patrol")
    assert await desk.rig.call("proactive.proposal_dismiss", {"id": proposal.id}) == {"dismissed": True}
    with pytest.raises(RpcError) as settled:
        await desk.rig.call("proactive.proposal_start", {"id": proposal.id})
    assert settled.value.data == {"kind": "settled"} and desk.work() == []
    assert desk.service.store.jobs(("running", "needs", "done", "stopped")) == []
    running = await desk.task(title="Another sample task")
    stopped = (await desk.rig.call("proactive.task_stop", {"task_id": running["id"]}))["task"]
    assert stopped["state"] == "stopped" and stopped["steps"][0]["state"] == "todo"
    assert desk.turns(running["conversation_id"])[-1]["text"] == "Stopped here. The remaining steps will not run."
    assert desk.rig.background.cancelled == [f"proactive:{running['id']}:{running['steps'][0]['id']}:1"]
    desk.end(desk.rig.background.store.get(1).id)
    assert (await desk.view(running))["state"] == "stopped" and len(desk.work()) == 1


async def test_a_step_waiting_for_approval_shows_in_the_task_and_resumes(desk):
    researcher, _ = desk.team()
    task = await desk.task()
    worker = desk.worker(task, 1)
    desk.questions = [{"id": "q1", "task_id": worker, "member_id": researcher, "text": "Send the sample request?"}]
    desk.service.worker_waiting(worker)
    task = await desk.view(task)
    assert task["state"] == "needs" and task["steps"][0]["state"] == "wait"
    assert task["waiting"]["kind"] == "question" and task["waiting"]["question"]["id"] == "q1"
    assert task["waiting"]["member_name"] == "Sample Researcher"
    assert desk.service.plans_for_turns([task["run_turn_id"]])[task["run_turn_id"]]["waiting"]["kind"] == "question"
    desk.questions = []
    desk.service.worker_changed(worker, "running")
    task = await desk.view(task)
    assert task["state"] == "running" and task["steps"][0]["state"] == "running" and "waiting" not in task


async def test_only_an_existing_task_or_proposal_can_be_read_started_or_rated(desk):
    for method, params in (("proactive.task", {"task_id": 99}), ("proactive.proposal_start", {"id": 99}),
                           ("proactive.proposal_more", {"id": 99}), ("proactive.proposal_dismiss", {"id": 99})):
        with pytest.raises(RpcError):
            await desk.rig.call(method, params)
