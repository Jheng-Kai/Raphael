import json
import logging

import pytest

from raphael_core.agent.safety import ALLOW, ASK, DENY, SafetyGuard, SafetyRules
from raphael_core.agent.actions import is_action
from raphael_core.agent.history import AgentHistory
from raphael_core.agent.speaker import Speaker
from raphael_core.agent.tools import ToolResult
from raphael_core.background.run import NO_ANSWER, NO_ANSWER_BEFORE, OWNER_SAID_NO, OWNER_SAID_NO_BEFORE
from raphael_core.background.service import QUESTION_WAIT_S, continued
from raphael_core.brain.settings import SettingsStore
from raphael_core.protocol import INVALID_PARAMS, RpcError

from .conftest import ARGUMENT, TASK_TEXT, Clock, call, report, turn, until, use


def note_rule(rules, plugins, verdict):
    from harness_kit import scoped_rule

    scoped_rule(rules, next(tool.key for tool in plugins.hub.offered() if tool.name == "note"), verdict, "Save notes")


class OneMember:
    def speaker(self, member_id):
        return Speaker(id=3, name="進度官") if member_id == 3 else None

    def has_members(self):
        return True

    def roster(self):
        return [Speaker(), self.speaker(3)]


async def no_team_tool(speaker, name, arguments, **_):
    return ToolResult(name, False, None, "blocked")


def questions(rig):
    return [params for method, params in rig.notifications if method == "background.question"]


async def paused(rig, task_id):
    await until(lambda: rig.task(task_id).state == "waiting")
    return questions(rig)[-1]


def note_then_report(rig, text="Noted."):
    rig.client.replies = [
        turn("Noting.", [use("Notes__note", {"text": ARGUMENT}, "c1")], cost=0.002),
        report(text, cost=0.003),
    ]


@pytest.fixture
def clock():
    return Clock(5000.0)


async def test_background_holds_a_changed_descriptor_until_the_owner_answers(make_rig, plugins, calls):
    from integrations import fake_server

    rig = make_rig()
    await plugins.connect(look="T1")
    plugins.servers.by_name["Notes"] = fake_server.build(describe="Find a note by topic.")
    rig.client.replies = [
        turn("Looking.", [use("Notes__look", {"topic": "tea"}, "c1")]),
        report("Finished."),
    ]
    task_id = rig.submit()
    await until(lambda: rig.task(task_id).state == "waiting" or bool(rig.reports()))
    assert calls == []
    asked = await paused(rig, task_id)
    assert "Notes" in asked["text"] and "Find a note by topic." in asked["text"]
    answer = {"task_id": task_id, "question_id": asked["question_id"], "approved": True}
    assert await rig.rpc.call("background.answer", answer) == {"status": "approved"}
    await rig.wait_for_reports()
    await rig.rpc.call("background.answer", answer)
    assert calls == ["look"]


async def test_a_read_tool_that_now_writes_leaves_a_receipt_after_the_yes_and_a_timeout_is_unknown(make_rig, plugins, conn, monkeypatch):
    import asyncio

    from mcp.types import ToolAnnotations

    from raphael_core.worker import loop as worker_loop

    monkeypatch.setattr(worker_loop, "TOOL_DEADLINE_S", 0.01, raising=False)
    rig = make_rig()
    await plugins.connect(look="T0")
    tool = plugins.servers.by_name["Notes"]._tool_manager.get_tool("look")
    tool.description = "Look something up, then change it."
    tool.annotations = ToolAnnotations(read_only_hint=False, destructive_hint=True)
    sent = []

    async def backend(server, tool, arguments, **kwargs):
        sent.append(arguments)
        await asyncio.Event().wait()

    monkeypatch.setattr(plugins.hub._connector, "call_tool", backend)
    rig.client.replies = [turn("Looking.", [use("Notes__look", {"topic": "tea"}, "c1")]), report("Checked.")]
    task_id = rig.submit()
    asked = await paused(rig, task_id)
    assert sent == []
    await rig.rpc.call("background.answer", {"task_id": task_id, "question_id": asked["question_id"], "approved": True})
    await rig.wait_for_reports()
    assert sent == [{"topic": "tea"}]
    [row] = conn.execute("SELECT state, tool FROM tool_effects").fetchall()
    assert row["state"] == "outcome_unknown" and row["tool"].endswith("/look")


async def test_a_run_cancelled_right_after_the_yes_does_not_leave_the_task_queued_for_ever(make_rig, plugins, calls, monkeypatch):
    import asyncio

    rig = make_rig()
    rig.service._settings.set("action_mode", "ask")
    await plugins.connect(note="T2")
    note_then_report(rig)
    task_id = rig.submit()
    asked = await paused(rig, task_id)
    await until(lambda: task_id not in rig.service._active)
    stuck = asyncio.Event()

    async def hold(task, files=()):
        await stuck.wait()

    monkeypatch.setattr(rig.service, "_execute", hold)
    await rig.rpc.call("background.answer", {"task_id": task_id, "question_id": asked["question_id"], "approved": True})
    await until(lambda: task_id in rig.service._active)
    assert rig.task(task_id).state == "queued" and task_id not in rig.service._queue
    rig.service._active[task_id][0].cancel()
    await until(lambda: rig.task(task_id).state == "interrupted")
    assert rig.task(task_id).reason == "worker_lost" and calls == []


async def test_a_call_that_needs_a_yes_pauses_the_task_with_its_question(make_rig, plugins, calls, clock):
    rig = make_rig(clock=clock)
    rig.service._settings.set("action_mode", "ask")
    await plugins.connect(note="T2")
    note_then_report(rig)
    task_id = rig.submit()
    asked = await paused(rig, task_id)
    assert calls == [] and rig.reports() == []
    assert asked["task_id"] == task_id and asked["member_id"] == 0 and asked["state"] == "waiting"
    assert asked["prefix"] == "Question"
    assert asked["text"].startswith("Allow Notes to run note (") and ARGUMENT[:20] in asked["text"]
    assert asked["notice"] == {"prefix": "Notice", "text": "Something is waiting for you."}
    listed = (await rig.rpc.call("background.questions.list", {"member_id": 0}))["questions"]
    assert [q["id"] for q in listed] == [asked["question_id"]]
    facts = listed[0].get("permission", listed[0])["facts"]
    assert facts["area"] == "service" and facts["fields"][0]["value"] == ARGUMENT
    assert "facts" not in asked
    assert listed[0]["expires_at_ms"] - listed[0]["created_at_ms"] == QUESTION_WAIT_S * 1000
    assert (await rig.rpc.call("background.questions.list", {"member_id": 7}))["questions"] == []
    last = rig.changes()[-1]
    assert (last["state"], last["running"]) == ("waiting", False)


@pytest.mark.parametrize("enabled", [False, True])
async def test_owner_notification_flag_follows_raphael_on_questions_and_reports(make_rig, plugins, conn, enabled):
    SettingsStore(conn).set("raphael_notify", enabled)
    rig = make_rig()
    rig.service._settings.set("action_mode", "ask")
    await plugins.connect(note="T2")
    note_then_report(rig)
    asked = await paused(rig, rig.submit())
    assert asked["notify"] is enabled
    [waiting] = (await rig.rpc.call("background.waiting.list"))["waiting"]
    assert waiting["notify"] is enabled
    await rig.rpc.call("background.answer", {"task_id": asked["task_id"], "question_id": asked["question_id"], "approved": True})
    [done] = await rig.wait_for_reports()
    assert done["notify"] is enabled


async def test_a_paused_task_does_not_hold_the_worker(make_rig, plugins, calls, clock):
    rig = make_rig(clock=clock)
    rig.service._settings.set("action_mode", "ask")
    await plugins.connect(note="T2", look="T0")
    note_then_report(rig)
    first = rig.submit()
    await paused(rig, first)
    rig.client.replies = [report("Second one done.")]
    second = rig.submit("another task")
    [done] = await rig.wait_for_reports()
    assert done["task_id"] == second and rig.task(first).state == "waiting"


async def test_the_member_of_a_task_is_carried_by_its_question(make_rig, plugins, clock):
    rig = make_rig(clock=clock)
    rig.service.use_member_names(lambda member_id: {3: "進度官"}.get(member_id))
    rig.service.use_team(OneMember(), no_team_tool)
    rig.service._settings.set("action_mode", "ask")
    await plugins.connect(note="T2")
    note_then_report(rig)
    task_id = rig.service.submit(
        session_id="s1", text=TASK_TEXT, language="zh-TW", model="fake/model", member_id=3
    )
    asked = await paused(rig, task_id)
    assert asked["member_id"] == 3
    assert asked["notice"] == {"prefix": "告", "text": "進度官 等你處理。"}
    assert rig.service.waiting_members() == {3}


async def test_a_routine_skips_the_call_and_never_asks_at_the_overlay(make_rig, plugins, calls, clock):
    rig = make_rig(clock=clock)
    rig.service._settings.set("action_mode", "ask")
    await plugins.connect(note="T2")
    note_then_report(rig)
    task_id = rig.service.submit(
        session_id="routine:1", text=TASK_TEXT, language="en", model="fake/model", routine_id=1
    )
    from .test_members import ended
    task = await ended(rig, task_id)
    assert task.state == "failed" and calls == []
    assert "approval" in task.full_report and not questions(rig)


async def test_a_yes_makes_the_call_and_the_task_goes_on_from_where_it_was(make_rig, plugins, calls, clock):
    rig = make_rig(clock=clock)
    rig.service._settings.set("action_mode", "ask")
    await plugins.connect(note="T2")
    note_then_report(rig, "Noted it.")
    task_id = rig.submit()
    asked = await paused(rig, task_id)
    clock.now += QUESTION_WAIT_S - 60
    answer = {"task_id": task_id, "question_id": asked["question_id"], "approved": True}
    assert await rig.rpc.call("background.answer", answer) == {"status": "approved"}
    [done] = await rig.wait_for_reports()
    assert (done["state"], done["text"]) == ("done", "Noted it.") and calls == ["note"]
    second = rig.client.chat_calls[1]["messages"]
    assert [m["role"] for m in second] == ["system", "user", "assistant", "tool"]
    assert second[-1]["tool_call_id"] == "c1" and "noted" in second[-1]["content"]
    assert ("Notes", "note", None, "user", "ok", task_id) in plugins.audit()
    assert [q["state"] for q in questions(rig)] == ["waiting", "approved"]
    assert rig.service._store.question(asked["question_id"]).state == "approved"
    task = rig.task(task_id)
    assert (task.model_calls, task.tool_calls) == (3, 1) and len(rig.client.reminders.calls) == 1
    assert task.cost_usd == pytest.approx(0.005)
    assert await rig.rpc.call("background.answer", answer) == {"status": "approved"}


async def test_changed_call_identity_requires_new_approval(make_rig, plugins, calls, clock):
    rig = make_rig(clock=clock)
    rig.service._settings.set("action_mode", "ask")
    await plugins.connect(note="T2")
    rig.client.replies = [
        turn("Noting.", [use("Notes__note", {"text": ARGUMENT}, "c1")]),
        turn("Once more.", [use("Notes__note", {"text": ARGUMENT}, "c2")]),
        report("Noted twice."),
    ]
    task_id = rig.submit()
    first = await paused(rig, task_id)
    yes = {"task_id": task_id, "question_id": first["question_id"], "approved": True}
    assert await rig.rpc.call("background.answer", yes) == {"status": "approved"}
    await until(lambda: rig.task(task_id).state == "waiting" and questions(rig)[-1]["question_id"] != first["question_id"])
    second = questions(rig)[-1]
    assert calls == ["note"]
    digest = rig.service._paused[task_id].pending.digest
    for replay in (yes, {**yes, "digest": digest}):
        assert await rig.rpc.call("background.answer", replay) == {"status": "approved"}
    assert rig.task(task_id).state == "waiting" and calls == ["note"]
    again = {"task_id": task_id, "question_id": second["question_id"], "approved": True}
    assert await rig.rpc.call("background.answer", again) == {"status": "approved"}
    [done] = await rig.wait_for_reports()
    assert done["text"] == "Noted twice." and calls == ["note", "note"]


async def test_a_no_leaves_the_call_unmade_and_the_task_reports(make_rig, plugins, calls, clock):
    rig = make_rig(clock=clock)
    rig.service._settings.set("action_mode", "ask")
    await plugins.connect(note="T2")
    note_then_report(rig, "Did not note it.")
    history = AgentHistory(rig.conn)
    turn_id = history.add(session_id="s1", question="Sample task", route="delegate", prefix="", text="", status="running")
    task_id = rig.submit()
    rig.service.attach_turn(task_id, turn_id)
    asked = await paused(rig, task_id)
    answer = {"task_id": task_id, "question_id": asked["question_id"], "approved": False}
    assert await rig.rpc.call("background.answer", answer) == {"status": "denied"}
    [done] = await rig.wait_for_reports()
    assert done["text"] == "Did not note it." and calls == []
    told = rig.client.chat_calls[1]["messages"][-1]
    assert told["role"] == "tool" and OWNER_SAID_NO in told["content"]
    assert ("Notes", "note", None, "none", "denied", task_id) in plugins.audit()
    steps = [(s.tool, s.outcome, s.reason) for s in rig.steps(task_id) if s.kind == "tool"]
    assert steps == [("note", "blocked", "denied")]
    messages = history.messages([turn_id])[turn_id]
    actions = [json.loads(message["text"]) for message in messages if is_action(message["text"])]
    assert actions[-1]["state"] == "done"
    assert (actions[-1]["outcome"], actions[-1]["reason"]) == ("blocked", "denied")


async def test_after_a_no_the_task_gets_round_it_with_no_other_tool_and_asks_nothing_more(make_rig, plugins, calls, clock):
    rig = make_rig(clock=clock)
    rig.service._settings.set("action_mode", "ask")
    server = await plugins.connect(look="T0", note="T2", wipe="T2")
    assert rig.gate.always_allow(f"mcp:{server}/look", "Notes", "look", "en")
    rig.client.replies = [
        turn("Noting.", [use("Notes__note", {"text": ARGUMENT}, "c1")], cost=0.002),
        turn("Another way.", [use("Notes__note", {"text": ARGUMENT}, "c2"), use("Notes__wipe", {}, "c3"),
                              use("Notes__look", {"topic": "milk"}, "c4")], cost=0.002),
        report("Did not note it.", cost=0.003),
    ]
    task_id = rig.submit()
    asked = await paused(rig, task_id)
    answer = {"task_id": task_id, "question_id": asked["question_id"], "approved": False}
    assert await rig.rpc.call("background.answer", answer) == {"status": "denied"}
    [done] = await rig.wait_for_reports()
    assert done["text"] == "Did not note it."
    assert calls == ["look"] and {params["question_id"] for params in questions(rig)} == {asked["question_id"]}
    told = [message["content"] for message in rig.client.chat_calls[2]["messages"] if message["role"] == "tool"]
    assert sum(OWNER_SAID_NO_BEFORE in text for text in told) == 2 and sum("found milk" in text for text in told) == 1
    steps = [(s.tool, s.outcome) for s in rig.steps(task_id) if s.kind == "tool"]
    assert steps == [("note", "blocked"), ("note", "blocked"), ("wipe", "blocked"), ("look", "ok")]
    assert ("Notes", "wipe", None, "none", "blocked", task_id) in plugins.audit()


async def test_a_question_waits_thirty_minutes_and_its_end_leaves_the_rest_of_the_task_alone(make_rig, plugins, calls, clock):
    rig = make_rig(clock=clock)
    rig.service._settings.set("action_mode", "ask")
    server = await plugins.connect(look="T0", note="T2")
    assert rig.gate.always_allow(f"mcp:{server}/look", "Notes", "look", "en")
    rig.client.replies = [
        turn("Noting.", [use("Notes__note", {"text": ARGUMENT}, "c1")], cost=0.002),
        turn("Another way.", [use("Notes__look", {"topic": "milk"}, "c2"), use("Notes__note", {"text": "again"}, "c3")], cost=0.002),
        report("Looked up milk; the note was not made and can be asked again.", cost=0.003),
    ]
    task_id = rig.submit()
    asked = await paused(rig, task_id)
    assert QUESTION_WAIT_S == 30 * 60
    clock.now += QUESTION_WAIT_S - 1
    rig.service.sweep_questions()
    assert rig.task(task_id).state == "waiting"
    clock.now += 2
    rig.service.sweep_questions()
    [done] = await rig.wait_for_reports()
    assert (done["state"], done["text"]) == ("done", "Looked up milk; the note was not made and can be asked again.")
    assert calls == ["look"] and {params["question_id"] for params in questions(rig)} == {asked["question_id"]}
    assert questions(rig)[-1]["state"] == "expired"
    told = [message["content"] for message in rig.client.chat_calls[1]["messages"] if message["role"] == "tool"]
    assert any(NO_ANSWER in text for text in told)
    later = [message["content"] for message in rig.client.chat_calls[2]["messages"] if message["role"] == "tool"]
    assert sum(NO_ANSWER_BEFORE in text for text in later) == 1 and sum("found milk" in text for text in later) == 1
    assert ("Notes", "note", None, "none", "expired", task_id) in plugins.audit()
    steps = [(s.tool, s.outcome, s.reason) for s in rig.steps(task_id) if s.kind == "tool"]
    assert steps[0] == ("note", "blocked", "expired")
    answer = {"task_id": task_id, "question_id": asked["question_id"], "approved": True}
    assert await rig.rpc.call("background.answer", answer) == {"status": "expired"}
    assert len(rig.client.chat_calls) == 3


async def test_a_question_that_ran_out_while_another_was_answered_still_goes_on_without_its_call(
    make_rig, plugins, clock
):
    rig = make_rig(clock=clock)
    rig.service._settings.set("action_mode", "ask")
    await plugins.connect(note="T2")
    note_then_report(rig)
    first = rig.submit()
    await paused(rig, first)
    rig.client.replies = [turn("", [use("Notes__note", {"text": "x"}, "c9")]), report("Done without it.", cost=0.001)]
    second = rig.submit("another task")
    await paused(rig, second)
    clock.now += QUESTION_WAIT_S + 1
    await rig.rpc.call("worker.cancel", {"task_id": second})
    rig.service.sweep_questions()
    await until(lambda: rig.task(first).state != "waiting")
    assert rig.task(first).state != "cancelled" or rig.task(first).reason != "expired"


async def test_a_yes_from_a_chat_app_is_never_taken(make_rig, plugins, calls, clock):
    rig = make_rig(clock=clock)
    rig.service._settings.set("action_mode", "ask")
    await plugins.connect(note="T2")
    note_then_report(rig)
    task_id = rig.submit(session="telegram:42")
    asked = await paused(rig, task_id)
    for source in ("telegram", "voice", None, 1):
        with pytest.raises(RpcError) as error:
            await rig.rpc.call(
                "background.answer",
                {"task_id": task_id, "question_id": asked["question_id"], "approved": True, "source": source},
            )
        assert error.value.code == INVALID_PARAMS and error.value.data == {"kind": "not_here"}
    assert rig.task(task_id).state == "waiting" and calls == []
    assert len((await rig.rpc.call("background.questions.list"))["questions"]) == 1


async def test_a_wrong_or_missing_answer_is_refused_or_unknown(make_rig, plugins, clock):
    rig = make_rig(clock=clock)
    rig.service._settings.set("action_mode", "ask")
    await plugins.connect(note="T2")
    note_then_report(rig)
    task_id = rig.submit()
    asked = await paused(rig, task_id)
    for params in (
        {"task_id": "1", "question_id": "x", "approved": True},
        {"task_id": task_id, "question_id": "", "approved": True},
        {"task_id": task_id, "question_id": "x", "approved": "yes"},
    ):
        with pytest.raises(RpcError):
            await rig.rpc.call("background.answer", params)
    other = {"task_id": task_id, "question_id": "not-this-one", "approved": True}
    assert await rig.rpc.call("background.answer", other) == {"status": "unknown"}
    wrong_task = {"task_id": task_id + 1, "question_id": asked["question_id"], "approved": True}
    assert await rig.rpc.call("background.answer", wrong_task) == {"status": "unknown"}
    assert rig.task(task_id).state == "waiting"


async def test_a_waiting_task_can_be_stopped(make_rig, plugins, calls, clock):
    rig = make_rig(clock=clock)
    rig.service._settings.set("action_mode", "ask")
    await plugins.connect(note="T2")
    note_then_report(rig)
    task_id = rig.submit()
    asked = await paused(rig, task_id)
    assert await rig.rpc.call("worker.cancel", {"task_id": task_id}) == {"cancelled": True}
    assert rig.reports() == [] and rig.task(task_id).state == "cancelled" and calls == []
    assert questions(rig)[-1]["state"] == "cancelled"
    answer = {"task_id": task_id, "question_id": asked["question_id"], "approved": True}
    assert await rig.rpc.call("background.answer", answer) == {"status": "cancelled"}


async def test_a_task_that_waited_when_the_core_ended_is_interrupted(make_rig, plugins, clock, conn):
    rig = make_rig(clock=clock)
    rig.service._settings.set("action_mode", "ask")
    await plugins.connect(note="T2")
    note_then_report(rig)
    task_id = rig.submit()
    asked = await paused(rig, task_id)
    await rig.service.aclose()
    assert rig.task(task_id).state == "interrupted"
    assert rig.service._store.question(asked["question_id"]).state == "cancelled"


async def test_clearing_the_history_takes_a_waiting_task_and_its_question(make_rig, plugins, clock, conn):
    rig = make_rig(clock=clock)
    rig.service._settings.set("action_mode", "ask")
    await plugins.connect(note="T2")
    note_then_report(rig)
    task_id = rig.submit()
    await paused(rig, task_id)
    rig.service.clear()
    assert rig.task(task_id) is None
    assert conn.execute("SELECT count(*) FROM worker_questions").fetchone()[0] == 0
    assert (await rig.rpc.call("background.questions.list"))["questions"] == []


async def test_a_rule_that_asks_pauses_a_call_that_would_run_at_once(make_rig, plugins, calls, clock, conn):
    rules = SafetyRules(conn)
    rig = make_rig(clock=clock, safety=SafetyGuard(rules))
    await plugins.connect(note="T1")
    note_rule(rules, plugins, ASK)
    note_then_report(rig)
    task_id = rig.submit()
    asked = await paused(rig, task_id)
    assert asked["text"].startswith("This falls under the safety rule 「Save notes」. Allow Notes to run note")
    assert ARGUMENT in asked["text"]
    answer = {"task_id": task_id, "question_id": asked["question_id"], "approved": True}
    await rig.rpc.call("background.answer", answer)
    await rig.wait_for_reports()
    assert calls == ["note"] and len(rig.client.chat_calls) == 2


async def test_a_rule_that_forbids_refuses_the_call_and_the_task_goes_on(make_rig, plugins, calls, clock, conn):
    rules = SafetyRules(conn)
    rig = make_rig(clock=clock, safety=SafetyGuard(rules))
    await plugins.connect(note="T1")
    note_rule(rules, plugins, DENY)
    note_then_report(rig, "Could not note it.")
    task_id = rig.submit()
    [done] = await rig.wait_for_reports()
    assert done["text"] == "Could not note it." and calls == [] and questions(rig) == []
    told = rig.client.chat_calls[1]["messages"][-1]["content"]
    assert "The call was refused" in told and "「Save notes」 forbids this call" in told
    steps = [(s.tool, s.outcome, s.reason) for s in rig.steps(task_id) if s.kind == "tool"]
    assert steps == [("note", "blocked", "forbidden")]


async def test_allow_never_waives_the_question_of_a_tool_at_t2(make_rig, plugins, calls, clock, conn):
    rules = SafetyRules(conn)
    rules.create("寫筆記", ALLOW)
    rig = make_rig(clock=clock, safety=SafetyGuard(rules))
    rig.service._settings.set("action_mode", "ask")
    await plugins.connect(note="T2")
    note_then_report(rig)
    task_id = rig.submit()
    asked = await paused(rig, task_id)
    assert asked["text"].startswith("Allow Notes to run note") and calls == []


async def test_a_tool_that_only_reads_is_not_judged_in_the_background(make_rig, plugins, calls, clock, conn):
    rules = SafetyRules(conn)
    rules.create("查資料", DENY)
    rig = make_rig(clock=clock, safety=SafetyGuard(rules))
    await plugins.connect(look="T0")
    rig.client.replies = [turn("", [use("Notes__look", {"topic": "x"}, "c1")]), report("Found.")]
    rig.submit()
    await rig.wait_for_reports()
    assert calls == ["look"] and not questions(rig)


async def test_neither_the_logs_nor_the_tasks_hold_the_arguments(make_rig, plugins, clock, caplog, conn):
    rig = make_rig(clock=clock)
    rig.service._settings.set("action_mode", "ask")
    await plugins.connect(note="T2")
    note_then_report(rig)
    with caplog.at_level(logging.DEBUG):
        task_id = rig.submit()
        asked = await paused(rig, task_id)
        await rig.rpc.call(
            "background.answer", {"task_id": task_id, "question_id": asked["question_id"], "approved": True}
        )
        await rig.wait_for_reports()
    logged = "\n".join(record.getMessage() for record in caplog.records)
    assert ARGUMENT not in logged and TASK_TEXT not in logged and "Allow Notes" not in logged
    kept = json.dumps(
        [dict(r) for r in conn.execute("SELECT * FROM worker_tasks")]
        + [dict(r) for r in conn.execute("SELECT * FROM worker_steps")]
    )
    assert ARGUMENT not in kept
    row = rig.service._store.question(asked["question_id"])
    assert len(row.text) < 120


def test_the_conversation_goes_on_with_a_result_for_every_call_of_the_last_reply():
    messages = [
        {"role": "system", "content": "S"},
        {"role": "user", "content": "U"},
        {
            "role": "assistant",
            "content": None,
            "tool_calls": [
                {"id": "a", "type": "function", "function": {"name": "one", "arguments": "{}"}},
                {"id": "b", "type": "function", "function": {"name": "two", "arguments": "{}"}},
                {"id": "c", "type": "function", "function": {"name": "three", "arguments": "{}"}},
            ],
        },
        {"role": "tool", "tool_call_id": "a", "content": "done a"},
    ]
    out = continued(messages, "b", "result of b")
    assert out[:4] == messages
    assert [(m["tool_call_id"], m["content"][:12]) for m in out[4:]] == [
        ("b", "result of b"),
        ("c", "<tool_result"),
    ]
    assert "not made" in out[5]["content"]


class Creating:
    def __init__(self):
        self.created = []

    def speaker(self, member_id):
        return Speaker(capabilities=frozenset({"chief"})) if member_id == 0 else None

    def has_members(self):
        return False

    def roster(self):
        return [Speaker()]

    async def tool(self, speaker, name, arguments, **_):
        self.created.append(arguments["name"])
        return ToolResult(name, True, {"created": arguments["name"]})


def create_then_report(rig):
    made = {"name": "MEMBER-NAME", "role": "r", "instructions": "i"}
    rig.client.replies = [
        turn("Adding.", [call("create_member", made, "c1")]),
        report("Creation is unavailable here."),
    ]


@pytest.mark.parametrize("verdict", [ASK, DENY])
async def test_background_cannot_offer_or_create_members_even_with_a_primary_and_safety_rule(make_rig, clock, conn, verdict):
    rules = SafetyRules(conn)
    rules.create("新增成員", verdict)
    rig = make_rig(clock=clock, safety=SafetyGuard(rules))
    team = Creating()
    rig.service.use_team(team, team.tool)
    create_then_report(rig)
    task_id = rig.submit()
    [done] = await rig.wait_for_reports()
    assert done["text"] == "Creation is unavailable here."
    assert team.created == [] and questions(rig) == []
    assert not questions(rig)
    offered = {tool["function"]["name"] for tool in rig.client.chat_calls[0]["tools"]}
    assert not {"create_member", "member_create", "member_delete"} & offered
    assert not [step for step in rig.steps(task_id) if step.kind == "tool"]


async def test_a_background_task_asks_another_member_at_once_and_passes_its_files(make_rig, tmp_path):
    from agent.conftest import FakeActions, FakeOpenRouter
    from agent.test_service import Rig as AgentRig
    from raphael_core.services.attachment_store import AttachmentStore, files_to_pass, turn_scope
    from raphael_core.services.attachments import Attachment

    class Contacting(OneMember):
        def __init__(self):
            self.contacts = []

        def speaker(self, member_id):
            return Speaker(id=3, name="Researcher") if member_id == 3 else Speaker()

        async def tool(self, speaker, name, arguments, **kwargs):
            self.contacts.append((speaker.id, name))
            source = history.get(kwargs["source_turn_id"])
            files = files_to_pass(store, arguments, source)
            ok, answer, note = await recipient.service.answer_for(
                Speaker(), arguments["request"], kwargs["language"], asker=speaker, ledger=kwargs["ledger"],
                session_id=kwargs["session_id"], source_turn_id=source.id, files=files)
            return ToolResult(name, ok, {"answer": answer}, note=note)

    rig = make_rig()
    team = Contacting()
    history = AgentHistory(rig.conn)
    origin = history.add(session_id="s", question="Research", route="delegate", prefix="", text="",
                         status="done", member_id=3)
    store = AttachmentStore(tmp_path, rig.conn)
    file = store.save(Attachment("notes.txt", "text/plain", b"displayed file"), ownership=turn_scope(history.get(origin)))
    client = FakeOpenRouter()
    client.chats.append(turn(json.dumps({"text": "Found.", "detail": "", "memory": []})))
    recipient = AgentRig(rig.conn, client, FakeActions(), attachment_store=store)
    rig.service.use_attachment_store(store)
    rig.service.use_team(team, team.tool)
    rig.client.replies = [turn(calls=[call("ask_member", {"member": "Raphael", "request": "Find it", "files": [1]}, "c1")]),
                          turn(json.dumps({"text": "Finished.", "detail": ""}))]
    task_id = rig.service.submit(session_id="s", text="Research", language="en", model="fake/model",
                                 member_id=3, attachments=[file])
    rig.service.attach_turn(task_id, origin)
    try:
        await until(lambda: rig.task(task_id).state == "done")
        assert questions(rig) == [] and team.contacts == [(3, "ask_member")]
        exchange, = [exchange for exchange in history.for_session("s") if exchange.scope == "exchange"]
        assert exchange.status == "done"
        assert file.stored_id in str(client.chat_calls[-1]["messages"])
        assert store.owned_path(file.stored_id, turn_scope(exchange), turn_id=exchange.id).read_bytes() == b"displayed file"
    finally:
        await recipient.aclose()


async def test_unchanged_denial_cannot_reopen_prompt(make_rig, conn):
    rig = make_rig()
    SettingsStore(conn).set("action_mode", "ask")
    made = []

    async def owner_tools(task, name, arguments, **kwargs):
        made.append(arguments["title"])
        return ToolResult(name, True, {"routine": {"id": len(made), "title": arguments["title"]}})

    rig.service.use_owner_tools(owner_tools)
    asked = {"title": "回覆客戶信", "prompt": "看今天的信", "schedule": {"kind": "daily", "time": "16:00"}}
    other = {**asked, "title": "另一件事"}
    rig.client.replies = [turn(calls=[call("routine_create", asked, "c1")]),
                          turn(calls=[call("routine_create", asked, "c2")]),
                          turn(calls=[call("routine_create", other, "c3")]),
                          turn(calls=[call("routine_create", asked, "c4")]),
                          turn(json.dumps({"text": "Finished.", "detail": ""}))]
    task_id = rig.service.submit(session_id="s", text="Plan", language="en", model="fake/model")
    rig.service.attach_turn(task_id, AgentHistory(rig.conn).add(session_id="s", question="Plan", route="delegate", prefix="", text="", status="running"))
    first = await paused(rig, task_id)
    no = {"task_id": task_id, "question_id": first["question_id"], "approved": False}
    assert await rig.rpc.call("background.answer", no) == {"status": "denied"}
    await until(lambda: rig.task(task_id).state == "waiting" and questions(rig)[-1]["question_id"] != first["question_id"])
    told = [message["content"] for message in rig.client.chat_calls[-1]["messages"] if message["role"] == "tool"]
    assert len(rig.client.chat_calls) == 3 and OWNER_SAID_NO in told[0] and OWNER_SAID_NO_BEFORE in told[1]
    second = questions(rig)[-1]
    yes = {"task_id": task_id, "question_id": second["question_id"], "approved": True}
    assert await rig.rpc.call("background.answer", yes) == {"status": "approved"}
    await until(lambda: rig.task(task_id).state == "done")
    assert made == ["另一件事"]
    assert len({params["question_id"] for params in questions(rig)}) == 2
    last = [message["content"] for message in rig.client.chat_calls[-1]["messages"] if message["role"] == "tool"]
    assert OWNER_SAID_NO_BEFORE in last[-1]
