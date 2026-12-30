import asyncio
import json
import sqlite3
from contextlib import closing
from types import SimpleNamespace

from raphael_core.app import App
from raphael_core.memory.tool_events import record, skill_loads

from background.conftest import report, turn, use
from harness_kit import ScriptedModel

from .proactive_kit import STEPS
from .test_app_wiring import app, settled, started, until  # noqa: F401


def ask(app, member_id, text, session="own", **place):
    return app.call("agent.ask", {"session_id": session, "member_id": member_id, "text": text, "ui_language": "en",
                                  "source": "app", **place})


def turns_of(app, conversation_id):
    return [dict(row) for row in app._conn.execute(
        "SELECT * FROM agent_turns WHERE conversation_id = ? ORDER BY id", (conversation_id,))]


async def heard(app):
    notes = []
    app.set_notifier(lambda method, params: notes.append((method, params)))
    await app.call("settings.set", {"key": "raphael_notify", "value": True})
    return notes


def person(app, name):
    return app.members.find(name).id


async def out(app, member_id):
    active = (await app.call("proactive.overview"))["active"]
    [found] = [(task["conversation_id"], task["state"]) for task in active if task["out"] == member_id] or [None]
    return found


class Working:
    def __init__(self):
        self.reached, self.go = asyncio.Event(), asyncio.Event()

    async def __call__(self, **kwargs):
        self.reached.set()
        await self.go.wait()
        return report("Three lists collected.")


async def at_work(app, *replies, steps=STEPS[:1]):
    working = Working()
    app.background._client = ScriptedModel(working, *replies)
    task = await started(app, steps=steps)
    await asyncio.wait_for(working.reached.wait(), 90)
    return working, task


async def answered(app, turn_id):
    async def done():
        found = app.agent.turn(turn_id)
        return found if found is not None and found.status == "done" else None

    return await until(done)


async def test_members_do_their_steps_in_the_tasks_conversation_and_their_own_stay_untouched(app):
    notes = await heard(app)
    task = await settled(app, await started(app))
    researcher, writer = person(app, "Sample Researcher"), person(app, "Sample Writer")
    turns = (await app.call("agent.history.list", {"member_id": 0, "conversation_id": task["conversation_id"]}))["turns"]
    steps = [item for item in reversed(turns) if "task_step" in item]
    assert [(item["question"], item["member_id"], item["status"], item["task_step"]) for item in steps] == [
        (STEPS[0]["goal"], 0, "done", {"task_id": task["id"], "conversation_id": task["conversation_id"],
                                       "member_id": researcher, "member_name": "Sample Researcher"}),
        (STEPS[1]["goal"], 0, "done", {"task_id": task["id"], "conversation_id": task["conversation_id"],
                                       "member_id": writer, "member_name": "Sample Writer"})]
    assert [step["result"] for step in task["steps"]] == [item["text"] for item in steps]
    assert [tuple(row) for row in app._conn.execute("SELECT member_id, turn_id FROM worker_tasks ORDER BY id LIMIT 2")] == [
        (researcher, steps[0]["id"]), (writer, steps[1]["id"])]
    for member in (researcher, writer):
        assert turns_of(app, app.agent.conversations.main(member)) == [] and await out(app, member) is None
    told = {params["member_id"] for method, params in notes if method == "agent.turn" and params["turn_id"] in {item["id"] for item in steps}}
    assert told == {0}


async def test_a_member_answers_in_its_own_chat_while_its_step_runs(app):
    working, task = await at_work(app)
    researcher, writer = person(app, "Sample Researcher"), person(app, "Sample Writer")
    [step] = [item for item in turns_of(app, task["conversation_id"]) if item["question"] == STEPS[0]["goal"]]
    assert await out(app, researcher) == (task["conversation_id"], "running")
    assert await out(app, writer) is None and await out(app, 0) is None
    said = await ask(app, researcher, "Are you there?")
    assert not said.get("steered")
    other = await ask(app, writer, "And you?", session="other")
    assert (await answered(app, other["turn_id"])).text
    reply = await answered(app, said["turn_id"])
    assert reply.text and reply.conversation_id == app.agent.conversations.main(researcher)
    assert app.agent.turn(step["id"]).status == "running"
    working.go.set()
    await settled(app, task)
    assert app.agent.turn(step["id"]).status == "done" and await out(app, researcher) is None


async def test_a_member_whose_task_is_deleted_goes_on_with_its_own_chat(app):
    _working, task = await at_work(app)
    researcher = person(app, "Sample Researcher")
    said = await ask(app, researcher, "Are you there?")
    assert (await answered(app, said["turn_id"])).text
    await app.call("proactive.task_delete", {"task_id": task["id"]})
    again = await ask(app, researcher, "And now?", session="after")
    assert (await answered(app, again["turn_id"])).text and await out(app, researcher) is None


async def test_words_in_the_tasks_chat_reach_the_member_at_work_there(app):
    working, task = await at_work(app, report("Three lists collected, the newest first."))
    said = await ask(app, 0, "Put the newest first.", session="task", conversation_id=task["conversation_id"])
    assert said["steered"] is True
    working.go.set()
    done = await settled(app, task)
    results = ["Three lists collected.", "Three lists collected, the newest first."]
    assert done["steps"][0]["result"] == "\n\n".join(results)
    [step] = [item for item in turns_of(app, task["conversation_id"]) if item["question"] == STEPS[0]["goal"]]
    assert step["text"] == done["steps"][0]["result"]
    assert "Put the newest first." in json.dumps(app.background._client.chat_calls[-1]["messages"])


async def test_what_was_said_in_the_tasks_chat_goes_into_the_next_steps_brief_and_the_result(app):
    working, task = await at_work(app, report("Newest first."), report("The copy is written."), report("Both are finished."), steps=STEPS)
    await ask(app, 0, "Put the newest first.", session="task", conversation_id=task["conversation_id"])
    working.go.set()
    assert (await settled(app, task))["state"] == "review"
    heard = [json.dumps(made["messages"]) for made in app.background._client.chat_calls]
    assert [("- Put the newest first." in text) for text in heard] == [False, False, True, True]
    assert "in this task's conversation" not in heard[0]
    assert [("by no title" in text) for text in heard] == [True, True, True, False]


async def test_the_next_step_and_the_result_are_told_who_did_each_step(app):
    app.background._client = ScriptedModel(report("Three lists collected."), report("The copy is written."), report("Both are finished."))
    assert (await settled(app, await started(app, steps=STEPS)))["state"] == "review"
    heard = ["\n".join(str(message["content"]) for message in made["messages"]) for made in app.background._client.chat_calls]
    done = [f"- {name}: {step['goal']}\n{result}" for name, step, result in zip(
        ("Sample Researcher", "Sample Writer"), STEPS, ("Three lists collected.", "The copy is written."), strict=True)]
    assert [[line in text for line in done] for text in heard] == [[False, False], [True, False], [True, True]]


async def test_stop_in_the_tasks_chat_ends_the_step_and_in_the_members_own_chat_leaves_it_running(app):
    working, task = await at_work(app)
    researcher = person(app, "Sample Researcher")
    await app.background.stop_conversation(researcher, app.agent.conversations.main(researcher))
    assert await out(app, researcher) == (task["conversation_id"], "running")
    [step] = [item for item in turns_of(app, task["conversation_id"]) if item["question"] == STEPS[0]["goal"]]
    await app.call("agent.history.stop", {"session_id": step["session_id"], "member_id": 0, "turn_id": step["id"]})
    stopped = await settled(app, task)
    assert (stopped["state"], stopped["waiting"]["kind"]) == ("needs", "stuck") and await out(app, researcher) is None
    assert app.agent.turn(step["id"]).status == "cancelled"


async def test_a_member_starts_a_step_while_answering_in_its_own_chat(app):
    researcher = person(app, "Sample Researcher")
    app.agent._inflight_members["own"] = researcher
    working, task = await at_work(app)
    assert await out(app, researcher) == (task["conversation_id"], "running")
    del app.agent._inflight_members["own"]
    working.go.set()
    assert (await settled(app, task))["state"] == "review"


async def parallel(app):
    workers = [Working() for _ in range(6)]
    app.background._client = ScriptedModel(*workers)
    tasks = [app.proactive.model_tool("task_plan", {"title": f"Sample prices {i}", "steps": STEPS[:1], "start": True})["task"]
             for i in range(len(workers))]
    await asyncio.wait_for(asyncio.gather(*(one.reached.wait() for one in workers)), 30)
    return workers, tasks


async def test_six_tasks_share_one_member_while_it_answers_its_chat_and_stop_ends_only_one(app):
    workers, tasks = await parallel(app)
    researcher = person(app, "Sample Researcher")
    assert len({task["conversation_id"] for task in tasks}) == 6
    overview = await app.call("proactive.overview")
    assert len(overview["active"]) == 6
    assert all(task["out"] == researcher and task["state"] == "running" for task in overview["active"])
    reply = await ask(app, researcher, "Are you there?")
    assert reply["status"] == "done" and (await answered(app, reply["turn_id"])).text
    assert all(app.agent.turn(step_of(app, task)).status == "running" for task in tasks)
    await app.background.stop_conversation(0, tasks[0]["conversation_id"])
    assert (await settled(app, tasks[0]))["state"] == "needs"
    assert all(app.agent.turn(step_of(app, task)).status == "running" for task in tasks[1:])
    for worker in workers:
        worker.go.set()
    for task in tasks[1:]:
        assert (await settled(app, task))["state"] == "review"


async def test_a_task_of_one_step_has_its_members_report_as_the_result_and_says_so_once(app):
    notes = await heard(app)
    working, task = await at_work(app)
    working.go.set()
    done = await settled(app, task)
    said = [item for item in turns_of(app, task["conversation_id"]) if item["text"]]
    assert done["state"] == "review" and [item["text"] for item in said] == ["Three lists collected."]
    assert app._conn.execute("SELECT count(*) FROM worker_tasks").fetchone()[0] == 1
    assert app._conn.execute("SELECT report_turn_id FROM proactive_tasks").fetchone()[0] == said[0]["id"]
    assert list(app.members.store.unread_threads()) == [(0, task["conversation_id"], said[0]["id"])]
    assert done["report_turn_id"] == said[0]["id"]
    assert [data["kind"] for method, data in notes if method == "member.notice"] == ["finished"]
    assert [params["member_id"] for method, params in notes if method == "member.notice"] == [0]


async def test_a_step_among_others_gives_no_notice_and_no_light_of_its_own(app):
    notes = await heard(app)
    task = await settled(app, await started(app))
    lights = [first for member, thread, first in app.members.store.unread_threads() if thread == task["conversation_id"]]
    [result] = [row[0] for row in app._conn.execute("SELECT report_turn_id FROM proactive_tasks")]
    assert lights == [result] and task["report_turn_id"] == result
    assert list(app.members.store.unread_threads()) == [(0, task["conversation_id"], result)]
    assert [data["kind"] for method, data in notes if method == "member.notice"] == ["finished"]
    assert [params["member_id"] for method, params in notes if method == "member.notice"] == [0]


async def test_the_result_assembled_from_steps_alone_lights_its_task_and_gives_one_notice(app, monkeypatch):
    notes = await heard(app)
    original = app.proactive.model_of
    monkeypatch.setattr(app.proactive, "model_of", lambda speaker: original(speaker) if speaker.id else "")
    done = await settled(app, await started(app))
    result = done["report_turn_id"]
    assert all(step["result"] in app.agent.turn(result).text for step in done["steps"])
    assert list(app.members.store.unread_threads()) == [(0, done["conversation_id"], result)]
    assert [data["kind"] for method, data in notes if method == "member.notice"] == ["finished"]
    [card] = turns_of(app, app.agent.conversations.main(0))
    assert not card["question"] and not card["text"]


async def test_a_step_that_asks_stands_on_its_card_in_the_tasks_chat_and_only_the_task_lights(app):
    notes = await heard(app)
    app.background._client = ScriptedModel(
        turn("", [use("ask_owner", {"question": "Which sample list first?", "options": ["The first", "The second"]}, "c1")]),
        report("Three lists collected."))
    task = await settled(app, await started(app, steps=STEPS[:1]))
    researcher = person(app, "Sample Researcher")
    assert task["waiting"] == {"kind": "card", "step_id": task["steps"][0]["id"], "member_id": researcher, "member_name": "Sample Researcher",
                               "text": "Which sample list first?"}
    assert await out(app, researcher) == (task["conversation_id"], "needs")
    [asked] = app.background.owner_questions.pending()
    turns = (await app.call("agent.history.list", {"member_id": 0, "conversation_id": task["conversation_id"]}))["turns"]
    assert [card["id"] for item in turns for card in item.get("owner_questions", [])] == [asked["id"]]
    members = (await app.call("members.list", {}))["members"]
    lit = {member["id"]: {card["conversation_id"] for card in member["waiting_cards"]} for member in members}
    assert lit[0] == {task["conversation_id"]} and lit[researcher] == set()
    assert {params["member_id"] for method, params in notes if method == "member.notice"} == {0}
    await app.call("owner_questions.answer", {"id": asked["id"], "answer": "The first"})
    assert (await settled(app, task, past=("needs", "running")))["state"] == "review"


async def check_waiting_feed(app, task, notes, waits):
    main = app.agent.conversations.main(0)
    assert main not in [thread for _, thread, _ in app.members.store.unread_threads()]
    [start] = (await app.call("agent.history.list", {"member_id": 0, "conversation_id": main}))["turns"]
    assert (start["question"], start["text"]) == ("", "")
    [card] = [json.loads(line["text"]) for line in start["messages"] if line["kind"] == "event"]
    assert (card["type"], card["task_id"], card["state"]) == ("task_card", task["id"], "needs")
    overview = await app.call("proactive.overview")
    assert overview["counts"]["waiting"] == 1 and overview["active"][0]["status"]
    assert app.proactive.waiting_cards() == [(0, f"proactive:{task['id']}", task["conversation_id"])]
    assert [(data["member_id"], data["kind"]) for method, data in notes if method == "member.notice"] == [(0, "needs_input")] * waits


async def check_outcome_feed(app, task, notes, waits):
    assert (await settled(app, task, past=("needs", "running")))["state"] == "review"
    feed = turns_of(app, app.agent.conversations.main(0))
    assert [(line["question"], line["text"]) for line in feed] == [("", "")]
    assert (await app.call("proactive.overview"))["active"][0]["status"] == "Three lists collected."
    assert [data["kind"] for method, data in notes if method == "member.notice"] == ["needs_input"] * waits + ["finished"]


async def test_three_questions_update_one_task_card_and_each_gives_one_notice_without_a_feed_message(app):
    notes = await heard(app)
    questions = ["Which sample list first?", "Which sample list next?", "Which sample list last?"]
    app.background._client = ScriptedModel(
        *(turn("", [use("ask_owner", {"question": text}, f"c{i}")]) for i, text in enumerate(questions)),
        report("Three lists collected."))
    task = await started(app, steps=STEPS[:1])

    async def pending():
        return app.background.owner_questions.pending()

    for index, text in enumerate(questions, 1):
        [asked] = await until(pending)
        assert asked["question"] == text
        assert (await settled(app, task))["waiting"]["kind"] == "card"
        await check_waiting_feed(app, task, notes, index)
        assert (await app.call("proactive.overview"))["active"][0]["status"] == text
        await app.call("owner_questions.answer", {"id": asked["id"], "answer": f"List {index}"})
    await check_outcome_feed(app, task, notes, 3)


async def test_a_stuck_step_updates_one_task_card_and_reports_in_its_task_once(app):
    notes = await heard(app)
    _, task = await at_work(app, report("Three lists collected."))
    await app.background.stop_conversation(0, task["conversation_id"])
    stuck = await settled(app, task)
    assert stuck["waiting"]["kind"] == "stuck"
    await check_waiting_feed(app, task, notes, 1)
    await app.call("proactive.step_assign", {"task_id": task["id"], "step_id": stuck["waiting"]["step_id"],
                                             "member_id": person(app, "Sample Writer")})
    await check_outcome_feed(app, task, notes, 1)


async def test_what_a_member_starts_from_a_step_is_its_own_doing(app):
    working, task = await at_work(app)
    researcher, writer = person(app, "Sample Researcher"), person(app, "Sample Writer")
    speaker = app.members.speaker(researcher)
    [step] = [item for item in turns_of(app, task["conversation_id"]) if item["question"] == STEPS[0]["goal"]]
    room = (await app.call("rooms.create", {"name": "Sample room", "member_ids": [researcher, writer]}))["room"]
    posted = app.rooms.post(researcher, {"room_id": room["id"], "text": "The lists are in."}, step["id"])
    assert posted["member_id"] == researcher
    alarm = app.background.set_alarm(speaker, {"minutes": 30, "note": "Look at the lists again"}, source_turn_id=step["id"], language="en")
    assert alarm.ok
    [(rings, where)] = app._conn.execute("SELECT member_id, schedule_provenance FROM worker_tasks WHERE dispatch_policy = 'alarm'").fetchall()
    assert rings == researcher and json.loads(where)["conversation_id"] == app.agent.conversations.main(researcher)
    working.go.set()


async def test_the_files_words_and_use_of_a_step_stay_with_the_member_who_did_it(app):
    app.background._client = ScriptedModel(report("The zebra price list is the cheapest."))
    task = await settled(app, await started(app, steps=STEPS[:1]))
    researcher = person(app, "Sample Researcher")
    [step] = [item for item in turns_of(app, task["conversation_id"]) if item["question"] == STEPS[0]["goal"]]
    assert [found.id for found in app.agent._history.search("zebra", member_id=researcher)] == [step["id"]]
    assert [found.id for found in app.agent._history.search("zebra", member_id=0, conversation_id=task["conversation_id"])] == [step["id"]]
    assert app.agent._history.search("zebra", member_id=person(app, "Sample Writer")) == []
    used = {member["id"]: member["turns"] for member in (await app.call("usage.analytics", {"range": "7d"}))["members"]}
    assert used[researcher] == 1


def step_of(app, task):
    [step] = [item for item in turns_of(app, task["conversation_id"]) if item["question"] == STEPS[0]["goal"]]
    return step["id"]


async def test_after_a_restart_six_tasks_of_one_member_resume_in_their_own_conversations(app, tmp_path):
    _, tasks = await parallel(app)
    researcher = person(app, "Sample Researcher")
    later = tmp_path / "later"
    later.mkdir()
    with closing(sqlite3.connect(later / "raphael.db")) as left:
        app._conn.backup(left)
    again = App(data_dir=later, fake_llm=True, load_kit=lambda: SimpleNamespace())
    workers = [Working() for _ in tasks]
    again.background._client = ScriptedModel(*workers)
    try:
        again.agent.start()
        again.background.start()
        await asyncio.wait_for(asyncio.gather(*(one.reached.wait() for one in workers)), 30)
        for task in tasks:
            [step] = again.proactive.store.steps(task["id"])
            worker = again.background.task(step.worker_task_id)
            assert worker.session_id.startswith(f"proactive:{task['id']}:") and worker.member_id == researcher
            assert again.agent.turn(worker.turn_id).conversation_id == task["conversation_id"]
        assert (await ask(again, researcher, "Are you there?"))["status"] == "done"
        for one in workers:
            one.go.set()
        for task in tasks:
            assert (await settled(again, task))["state"] == "review"
    finally:
        for one in workers:
            one.go.set()
        await again.aclose()


async def test_the_window_hears_when_a_step_starts_waits_resumes_and_ends(app):
    seen = []

    async def look():
        seen.append([(task["state"], task["out"]) for task in (await app.call("proactive.overview"))["active"]])

    app.set_notifier(lambda method, params: method == "proactive.changed" and asyncio.ensure_future(look()))
    app.background._client = ScriptedModel(
        turn("", [use("ask_owner", {"question": "Which sample list first?"}, "c1")]), report("Three lists collected."))
    task = await settled(app, await started(app, steps=STEPS[:1]))
    [asked] = app.background.owner_questions.pending()
    await app.call("owner_questions.answer", {"id": asked["id"], "answer": "The first"})
    await settled(app, task, past=("needs", "running"))
    await asyncio.sleep(0.2)
    researcher = person(app, "Sample Researcher")
    told = [state for index, state in enumerate(seen) if index == 0 or state != seen[index - 1]]
    assert told[-4:] == [[("running", researcher)], [("needs", researcher)], [("running", researcher)], [("review", None)]]


async def test_what_a_member_hands_on_or_splits_from_a_step_goes_out_in_its_own_name(app):
    working, task = await at_work(app, report("Two of them."), report("The list is worded."))
    researcher, writer, step = person(app, "Sample Researcher"), person(app, "Sample Writer"), step_of(app, task)
    speaker = app.members.speaker(researcher)
    split = await app.background.delegate(speaker, {"goal": "Count the lists"}, source_turn_id=step, language="en")
    assert split.ok and "Two of them." in json.dumps(split.data)
    handed = app.background.handoff(speaker, {"member_id": writer, "request": "Word the list", "stage_id": "words",
                                              "done_when": "The list is worded"}, source_turn_id=step, language="en")
    assert handed.ok
    [(asker, where)] = app._conn.execute("SELECT t.peer_id, t.conversation_id FROM worker_tasks w JOIN agent_turns t ON t.id = w.turn_id"
                                         " WHERE w.mode = 'work' AND w.member_id = ?", (writer,)).fetchall()
    assert (asker, where) == (researcher, app.agent.conversations.main(writer))
    assert app._conn.execute("SELECT member_id FROM worker_tasks WHERE mode = 'delegate'").fetchone()[0] == researcher
    assert await out(app, writer) is None and await out(app, researcher) == (task["conversation_id"], "running")
    working.go.set()


async def test_a_member_that_leads_the_team_opens_a_meeting_from_a_step_in_its_own_name(app):
    _working, task = await at_work(app)
    researcher, writer = person(app, "Sample Researcher"), person(app, "Sample Writer")
    opened = await app.rooms.meeting({"member_ids": [researcher, writer], "agenda": "Which list goes first?"}, "en", step_of(app, task))
    [posted] = app._conn.execute("SELECT member_id FROM room_messages WHERE id = ?", (opened["message_id"],)).fetchone()
    assert posted == researcher


async def test_a_page_a_skill_and_a_reaction_of_a_step_go_to_the_member_who_did_it(app):
    app.background._client = ScriptedModel(
        turn("", [use("show_page", {"title": "Sample prices", "html": "<p>1</p>"}, "c1")]), report("Three lists collected."))
    task = await settled(app, await started(app, steps=STEPS[:1]))
    researcher, step = person(app, "Sample Researcher"), step_of(app, task)
    turns = (await app.call("agent.history.list", {"member_id": 0, "conversation_id": task["conversation_id"]}))["turns"]
    assert [(item["id"], page["title"]) for item in turns for page in item.get("pages", [])] == [(step, "Sample prices")]
    kept = {member: (await app.call("members.library", {"member_id": member}))["files"] for member in (0, researcher)}
    assert [(file["title"], file["turn_id"]) for file in kept[researcher]] == [("Sample prices", None)] and kept[0] == []
    record(app._conn, step, "c2", "skill_read", {"name": "Sample skill"}, "Read it", ok=True)
    assert [[load.name for load in skill_loads(app._conn, member)] for member in (researcher, 0)] == [["Sample skill"], []]
    await app.call("agent.react", {"member_id": 0, "conversation_id": task["conversation_id"], "turn_id": step,
                                   "message_key": "reply", "emoji": "\N{THUMBS UP SIGN}", "active": True})
    assert app._conn.execute("SELECT count(*) FROM agent_turns WHERE source = 'reaction'").fetchone()[0] == 0


async def test_a_screen_the_window_cannot_show_is_told_to_the_member_at_work(app):
    working, task = await at_work(app, report("Three lists collected."))
    assert await app.agent.computer_view_problem(person(app, "Sample Researcher"), task["conversation_id"], "vm", "open the screen")
    working.go.set()
    await settled(app, task)
    assert "could not open the screen" in json.dumps(app.background._client.chat_calls[-1]["messages"])
