import asyncio
import json
from contextlib import closing

import pytest

from raphael_core.agent.speaker import RAPHAEL
from raphael_core.brain.db import connect
from raphael_core.computer.local_tools import command_scope, starts_with_wait
from .conftest import Plugins, Rig, call, report, turn, until, use
from .test_alarm import source
from .test_handoff import team_of, unused
from .test_local_commands import with_local_tools


@pytest.fixture
async def jobs(make_rig, conn, plugins):
    host = with_local_tools(plugins, conn)
    rig = make_rig()
    rig.service.use_team(team_of(RAPHAEL), unused)
    try:
        yield rig, host
    finally:
        await plugins.hub.aclose()


def context(origin):
    return ("chat", *origin.lane), False, True, origin.session_id, False, origin.member_id, origin.id


async def start(rig, origin, description="Build", *, task=None, background=True, command="echo check"):
    with command_scope(context(origin) if not task else (("task", task), True, True, "", False, 0)):
        result = await rig.plugins.hub.call("mcp:local/local_exec",
            {"command": command, "description": description, "background": background}, approver="user")
    assert result.ok, result.text
    return json.loads(result.text)["job_id"]


async def read(rig, origin, job_id, *, stop=False):
    with command_scope(context(origin)):
        return await rig.plugins.hub.call("mcp:local/local_job", {"job_id": job_id, "stop": stop}, approver="user")


async def test_results_share_one_wake_after_work_and_remain_outside_data(jobs):
    rig, host = jobs
    origin = source(rig)
    host.execute.return_value = {"stdout": "omitted" + "x" * 2500 + "last result", "exit_code": 7,
                                 "stderr": "password=hiddenvalue"}
    await start(rig, origin, "First")
    await start(rig, origin, "Second")
    assert rig.service.activity.state(origin.member_id) == "idle"
    assert len(rig.service.command_lines(origin.conversation_id)["commands"]) == 2
    with rig.conn:
        rig.conn.execute("UPDATE agent_turns SET status='running' WHERE id=?", (origin.id,))
    await until(lambda: not rig.service._command_jobs)
    rig.service.start()
    assert not rig.service._active
    timer = rig.service._alarm_timer
    rig.service.wake()
    assert timer.cancelled() and rig.service._alarm_timer is not None
    with rig.conn:
        rig.conn.execute("UPDATE agent_turns SET status='done' WHERE id=?", (origin.id,))
    rig.client.replies.append(report("Checks failed."))
    rig.service.start()
    await until(lambda: rig.client.chat_calls and not rig.service.running)
    assert len(rig.client.chat_calls) == 1
    shown = str(rig.client.chat_calls[0]["messages"])
    assert all(word in shown for word in ("First", "Second", "last result", "duration_seconds", "exit_code", "untrusted"))
    assert "hiddenvalue" not in shown and "omittedxxxx" not in shown
    task = rig.conn.execute("SELECT text FROM worker_tasks WHERE turn_id IS NOT NULL").fetchone()[0]
    assert task.index("go on with it now") < task.index("does not know the outcome yet") < task.index("finish silently") < task.index("untrusted")
    assert not rig.service.command_lines(origin.conversation_id)
    assert [tuple(row) for row in rig.conn.execute("SELECT source,conversation_id FROM agent_turns WHERE id<>?", (origin.id,))] == [
        ("alarm", origin.conversation_id)]


@pytest.mark.parametrize("asked,opened", [("app", 1), ("telegram", 0)])
async def test_a_wake_opens_what_the_owner_asked_for_at_this_computer(jobs, asked, opened):
    rig, host = jobs
    rig.plugins.hub.settings.set("action_mode", "bypass")
    origin = source(rig)
    await start(rig, origin)
    with rig.conn:
        rig.conn.execute("UPDATE agent_turns SET source=? WHERE id=?", (asked, origin.id))
    await until(lambda: not rig.service._command_jobs)
    rig.client.replies = [turn("Opening it.", [call("local__local_exec", {"command": "code ."}, "open")]), report("It is built."), report("It is built.")]
    rig.service.start()
    await until(lambda: len(rig.client.chat_calls) >= 2 and not rig.service.running)
    assert [item.args[0] for item in host.execute.await_args_list] == ["echo check", *["code ."] * opened]
    assert ("`code .` was not run" in str(rig.client.chat_calls[1]["messages"])) is not bool(opened)


@pytest.mark.parametrize("asked,here", [("app", True), ("phone", False)])
async def test_a_command_of_a_side_chat_wakes_with_the_screen_only_when_asked_at_this_computer(jobs, asked, here):
    from agent.conftest import FakeOpenRouter
    from agent.test_narration import chat
    from agent.test_service import Rig as AgentRig
    from agent.test_side_chat import read as messages, settled
    rig, host = jobs
    client = FakeOpenRouter()
    agent = AgentRig(rig.conn, client, background=rig.service, plugins=rig.plugins.hub)
    try:
        client.chats = [chat("I started the build.")]
        sent = await agent.service.side_chats.ask({"member_id": 0, "question": "Build it", "request_id": "b" * 64}, source=asked)
        await settled(agent, sent["chat_id"])
        [message] = await messages(agent, sent["chat_id"])
        await start(rig, agent.service.turn(message["turn"]["id"]))
        await until(lambda: not rig.service._command_jobs)
        [row] = rig.conn.execute("SELECT id FROM worker_tasks WHERE dispatch_policy='alarm'")
        assert rig.service._asked_here(rig.service._store.get(row[0])) is here
    finally:
        await agent.aclose()


async def test_a_command_started_from_the_phone_wakes_its_conversation_with_what_the_owner_asked(jobs):
    rig, host = jobs
    origin = source(rig)
    with rig.conn:
        rig.conn.execute("UPDATE agent_turns SET source='phone' WHERE id=?", (origin.id,))
    await start(rig, origin)
    await until(lambda: not rig.service._command_jobs)
    [row] = rig.conn.execute("SELECT id FROM worker_tasks WHERE dispatch_policy='alarm'")
    task = rig.service._store.get(row[0])
    assert rig.service._owner_messages(task, False) == ["Check the build."] and not rig.service._asked_here(task)
    rig.client.replies = [report("It is built.")]
    rig.service.start()
    await until(lambda: rig.client.chat_calls and not rig.service.running)
    assert [tuple(row) for row in rig.conn.execute("SELECT source,conversation_id FROM agent_turns WHERE id<>?", (origin.id,))] == [
        ("alarm", origin.conversation_id)]


async def test_an_alarm_opens_nothing_on_the_owners_screen(jobs):
    rig, host = jobs
    rig.plugins.hub.settings.set("action_mode", "bypass")
    origin = source(rig)
    assert rig.service.set_alarm(RAPHAEL, {"minutes": 1, "note": "Open the project"}, source_turn_id=origin.id, language="en").ok
    task = rig.service._store.get(rig.conn.execute("SELECT id FROM worker_tasks").fetchone()[0])
    assert not rig.service._asked_here(task)


async def test_a_read_or_stop_before_dispatch_drops_only_that_command(jobs):
    rig, host = jobs
    origin = source(rig)
    completed = await start(rig, origin)
    await until(lambda: rig.plugins.hub.jobs[completed]["task"].done())
    later = source(rig, session="later")
    assert (await read(rig, later, completed)).ok
    async def hold(*args, **kwargs):
        await asyncio.Event().wait()
    host.execute.side_effect = hold
    first = await start(rig, origin)
    second = await start(rig, origin)
    third = await start(rig, origin)
    rig.plugins.hub.stop_session("later")
    rig.plugins.hub.stop_session(origin.session_id, turn_id=later.id)
    assert json.loads((await read(rig, later, first)).text)["state"] == "running"
    assert (await read(rig, later, first, stop=True)).ok
    line = rig.service.command_lines(origin.conversation_id)["commands"][0]
    assert (await rig.service._cancel({"task_id": line["id"]}))["cancelled"]
    await until(lambda: rig.plugins.hub.jobs[second]["task"].cancelled())
    rig.plugins.hub.stop_session(origin.session_id, turn_id=origin.id)
    await until(lambda: rig.plugins.hub.jobs[third]["task"].cancelled())
    rig.service.start()
    assert not rig.service._active and not rig.client.chat_calls
    assert not rig.conn.execute("SELECT id FROM worker_tasks WHERE state='queued'").fetchall()


async def test_stop_work_lists_and_ends_one_described_command_during_another_turn(jobs):
    rig, host = jobs
    origin = source(rig)
    async def hold(*args, **kwargs):
        await asyncio.Event().wait()
    host.execute.side_effect = hold
    first = await start(rig, origin, "Build the sample")
    second = await start(rig, origin, "Verify the package")
    later = source(rig, session="later")
    with rig.conn:
        rig.conn.execute("UPDATE agent_turns SET status='running' WHERE id=?", (later.id,))
    listed = await rig.service.stop_own_work(RAPHAEL, {}, source_turn_id=later.id)
    tasks = listed.data["tasks"]
    assert [(task["title"], task["state"]) for task in tasks] == [
        ("Build the sample", "running"), ("Verify the package", "running")]
    assert len(rig.service.command_lines(origin.conversation_id)["commands"]) == 2
    target = tasks[1]["task_id"]
    stopped = await rig.service.stop_own_work(RAPHAEL, {"task_id": target}, source_turn_id=later.id)
    assert stopped.data == {"task_id": target, "stopped": True, "state": "cancelled"}
    await until(lambda: rig.plugins.hub.jobs[second]["task"].cancelled())
    assert not rig.plugins.hub.jobs[first]["task"].done()
    assert (await rig.service.stop_own_work(RAPHAEL, {})).data["tasks"] == tasks[:1]
    assert (await rig.service.stop_own_work(RAPHAEL, {"task_id": target})).error == "not_found"
    assert not rig.client.chat_calls


async def test_a_command_cut_by_restart_wakes_once_with_an_unknown_end(tmp_path):
    for index in range(3):
        with closing(connect(tmp_path / "commands.sqlite3")) as conn:
            plugins = Plugins(conn, tmp_path)
            with_local_tools(plugins, conn)
            rig = Rig(conn, plugins)
            rig.client.replies.append(report("I cannot verify the result."))
            rig.service.use_team(team_of(RAPHAEL), unused)
            try:
                if index == 0:
                    await start(rig, source(rig))
                else:
                    await until(lambda: not rig.service._active)
                    assert len(rig.client.chat_calls) == (1 if index == 1 else 0)
                    if index == 1:
                        assert "Unknown after restart" in str(rig.client.chat_calls[0]["messages"])
            finally:
                await rig.close()
                await plugins.hub.aclose()


async def test_a_command_wake_can_start_another_command_and_wake_again(jobs):
    rig, host = jobs
    origin = source(rig)
    rig.plugins.hub.settings.set("action_mode", "bypass")
    rig.plugins.hub.settings.set("local_commands_seen", True)
    host.execute.side_effect = [{"exit_code": 0, "stdout": "first complete"},
                                {"exit_code": None, "timed_out": True, "stdout": "partial result"}]
    rig.client.replies.extend([turn("", [call("local__local_exec", {"command": "echo check", "background": True})]),
                               report("Checking again."), report("The next check finished.")])
    await start(rig, origin)
    await until(lambda: len(rig.client.chat_calls) == 3 and not rig.service.running)
    assert "first complete" in str(rig.client.chat_calls[0]["messages"])
    assert "wakes you here" in str(rig.client.chat_calls[1]["messages"])
    assert "partial result" in str(rig.client.chat_calls[-1]["messages"])
    assert host.execute.await_count == 2


async def test_alarm_commands_belong_only_to_the_matching_private_chat(jobs):
    rig, host = jobs
    origin = source(rig)
    rig.client.replies.append(report("Time to check."))
    assert rig.service.set_alarm(RAPHAEL, {"minutes": 1, "note": "Check"}, source_turn_id=origin.id, language="en").ok
    rig.wall.advance(60_000)
    rig.service.start()
    await until(lambda: rig.client.chat_calls and not rig.service.running)
    task = rig.conn.execute("SELECT id FROM worker_tasks WHERE turn_id IS NOT NULL").fetchone()[0]
    job_id = await start(rig, origin, task=task)
    later = source(rig, session="again")
    from second_conversation import another_conversation
    stranger = source(rig, conversation=another_conversation(rig.conn))
    assert not (await read(rig, stranger, job_id)).ok
    assert (await read(rig, later, job_id, stop=True)).ok
    plain = rig.submit("Check the result.")
    assert rig.service.command_source(("task", plain), None) is None


@pytest.mark.parametrize("windows,command", [(False, "sleep 115; echo ok"), (True, "Start-Sleep -Seconds 20; echo ok"),
                                               (True, "start-sleep -Milliseconds 20000"), (False, "/bin/sleep 1m")])
def test_only_a_leading_long_shell_wait_is_held(windows, command):
    assert starts_with_wait(command, windows=windows)
    assert not starts_with_wait("echo begin; " + command, windows=windows)
    assert not starts_with_wait("sleep 19", windows=windows)
    assert not starts_with_wait("while true; do sleep 25; done", windows=windows)


async def test_foreground_sleep_is_refused_before_launch_and_a_slow_call_wakes(jobs, monkeypatch):
    rig, host = jobs
    origin = source(rig)
    with command_scope(context(origin)):
        result = await rig.plugins.hub.call("mcp:local/local_exec", {"command": "sleep 115; echo ok"}, approver="user")
    assert not result.ok and result.kind == "long_wait" and not host.execute.called
    monkeypatch.setattr("raphael_core.computer.local_tools.FOREGROUND_S", 0)
    async def slow(*args, **kwargs):
        await asyncio.sleep(0.01)
        return {"exit_code": 0, "stdout": "finished"}
    host.execute.side_effect = slow
    rig.client.replies.append(report("Finished."))
    await start(rig, origin, background=False)
    await until(lambda: rig.client.chat_calls and not rig.service.running)
    assert "finished" in str(rig.client.chat_calls[0]["messages"])


async def test_a_foreground_wait_beside_a_background_command_soon_leaves_the_turn(jobs, monkeypatch):
    from second_conversation import another_conversation

    rig, host = jobs
    origin = source(rig)
    release = asyncio.Event()

    async def waiting(*args, **kwargs):
        await release.wait()
        return {"exit_code": 0, "stdout": "finished"}

    host.execute.side_effect = waiting
    monkeypatch.setattr("raphael_core.computer.local_tools.BESIDE_BACKGROUND_S", 0)
    other = source(rig, conversation=another_conversation(rig.conn))

    async def run_alone():
        with command_scope(context(other)):
            return await rig.plugins.hub.call("mcp:local/local_exec", {"command": "echo check"}, approver="user")

    alone = asyncio.ensure_future(run_alone())
    watch = await start(rig, origin)
    second = await asyncio.wait_for(start(rig, origin, background=False), 5)
    assert not alone.done()
    for job_id in (watch, second):
        read_back = json.loads((await read(rig, origin, job_id)).text)
        assert read_back["state"] == "running" and "finish the turn" in read_back["message"]
    release.set()
    rig.client.replies.extend([report("Finished.")] * 2)
    assert json.loads((await alone).text)["stdout"] == "finished"
    await until(lambda: not rig.service._command_jobs)


@pytest.mark.parametrize("outcome", ["done", "failed", "timeout", "refused", "unlisted"])
async def test_a_command_wake_can_pass_unless_its_own_work_was_refused_or_incomplete(jobs, tmp_path, outcome):
    from raphael_core.agent.history import AgentHistory
    from raphael_core.members.service import MembersService

    rig, host = jobs
    origin = source(rig)
    history = AgentHistory(rig.conn)
    host.execute.return_value = {"stdout": "", "stderr": "", "exit_code": int(outcome == "failed"),
                                 "timed_out": outcome == "timeout"}
    if outcome in ("refused", "unlisted"):
        invoke = use if outcome == "refused" else call
        rig.client.replies.extend([turn("", [invoke("nothing_like_it", {})]), turn("(pass)")])
    rig.client.replies.append(turn("(pass)"))
    await start(rig, origin)
    await until(lambda: rig.client.chat_calls and not rig.service.running)
    [row] = rig.conn.execute("SELECT id,turn_id FROM worker_tasks WHERE dispatch_policy='alarm'")
    task = rig.task(row["id"])
    wake = history.get(row["turn_id"])
    assert "(pass)" not in (wake.text + (wake.detail or "") + task.full_report)
    assert "(pass)" not in str(history.messages([wake.id])) + str(rig.reports())
    if outcome in ("refused", "unlisted"):
        assert task.state == "failed" and wake.status == "error" and wake.text
        return
    assert (task.state, wake.status, wake.text, task.full_report) == ("done", "done", "", "")
    assert rig.service.final_words(task.id) == [] and rig.reports() == []
    assert [t.id for t in history.list()] == [origin.id]
    assert history.latest_by_member()[origin.member_id].id == origin.id
    assert [t.id for t in history.recent(5)] == [origin.id]
    from raphael_core.home_digest import _ended
    assert wake.id not in {result["turn_id"] for result in _ended(rig.conn, 0, rig.wall() + 1)}
    assert rig.service._store.for_brief(0, 10) == []
    notices = []
    members = MembersService(rig.conn, tmp_path, background=rig.service,
                             notify=lambda method, params: notices.append(method))
    try:
        members.turn_arrived(wake.id)
        assert not members.store.unread() and "member.notice" not in notices
    finally:
        await members.aclose()
    assert len(rig.client.chat_calls) == 1 and not rig.client.reminders.calls


async def test_a_long_command_wake_speaks_while_it_works(make_rig, conn, plugins, monkeypatch):
    from raphael_core.agent.chat_messages import WORKING
    from raphael_core.agent.history import AgentHistory
    from raphael_core.background.run import TaskRun

    now, told, original = [1000.0], [], TaskRun.tool
    host = with_local_tools(plugins, conn)
    rig = make_rig(clock=lambda: now[0])
    rig.service.use_team(team_of(RAPHAEL), unused)
    origin = source(rig)
    host.execute.return_value = {"exit_code": 0, "stdout": "built"}

    async def slow(run, params):
        if params["name"] != "send_message":
            now[0] += 130
        return await original(run, params)

    def step(index, *messages):
        def answer(**kwargs):
            told.append("Text outside send_message does not reach them" in str(kwargs["messages"][-1]["content"]))
            return turn("I note the state here.", [*(call("send_message", {"message": text}) for text in messages),
                                                   call("local_time", {"n": index}, f"step-{index}")])
        return answer

    monkeypatch.setattr(TaskRun, "tool", slow)
    rig.client.replies = [step(0), step(1), step(2), step(3, "The build works. Next I test it."), step(4), step(5),
                          turn("", [call("send_message", {"message": "All tests pass.", "end_turn": True})]), turn("(pass)")]
    try:
        await start(rig, origin)
        await until(lambda: rig.client.chat_calls and not rig.service.running, timeout=15)
    finally:
        await plugins.hub.aclose()
    assert WORKING in rig.client.chat_calls[0]["messages"][0]["content"]
    assert told == [False, True, True, False, False, False]
    [wake] = conn.execute("SELECT id,status FROM agent_turns WHERE source='alarm'")
    assert wake["status"] == "done"
    assert [m["text"] for m in AgentHistory(conn).messages([wake["id"]])[wake["id"]] if m["kind"] == "reply"] == [
        "The build works. Next I test it.", "All tests pass."]


@pytest.mark.parametrize("exits", [(0, 0), (1, 0, 2, 1, 0, 1)])
async def test_a_shared_wake_can_pass_after_mixed_exits_already_reported(jobs, exits):
    from raphael_core.home_digest import _ended

    rig, host = jobs
    origin = source(rig)
    host.execute.side_effect = [{"exit_code": code} for code in exits]
    for index in range(len(exits)):
        await start(rig, origin, f"Check {index}")
    await until(lambda: not rig.service._command_jobs)
    rig.client.replies.append(turn("(pass)"))
    rig.service.start()
    await until(lambda: rig.client.chat_calls and not rig.service.running)
    [row] = rig.conn.execute("SELECT state,report_text,text FROM worker_tasks WHERE turn_id IS NOT NULL")
    assert row["text"].count("exit_code") == len(exits)
    assert row["state"] == "done" and not row["report_text"]
    assert not rig.reports() and not rig.service.brief_for_assistant()
    assert [r["turn_id"] for r in _ended(rig.conn, 0, rig.wall() + 1)] == [origin.id]
    assert len(rig.client.chat_calls) == 1


async def test_a_command_failure_not_already_reported_reaches_the_conversation(jobs):
    from raphael_core.agent.history import AgentHistory

    rig, host = jobs
    origin = source(rig)
    host.execute.return_value = {"exit_code": 7, "stderr": "Missing input"}
    text = "The check failed because its input is missing."
    rig.client.replies.extend([turn("", [call("send_message", {"message": text, "end_turn": True})]), turn("Private.")])
    await start(rig, origin)
    await until(lambda: rig.client.chat_calls and not rig.service.running)
    [wake] = rig.conn.execute("SELECT id,text,status FROM agent_turns WHERE source='alarm'")
    assert (wake["text"], wake["status"]) == (text, "done")
    assert [m["text"] for m in AgentHistory(rig.conn).messages([wake["id"]])[wake["id"]] if m["kind"] == "reply"] == [text]
    assert not rig.client.reminders.calls


async def test_deleting_a_panel_stops_its_waiting_command_and_leaves_the_main_one_running(jobs):
    from agent.conftest import FakeOpenRouter
    from agent.test_narration import chat
    from agent.test_service import Rig as AgentRig
    from agent.test_side_chat import ask, side
    rig, host = jobs
    client = FakeOpenRouter()
    agent = AgentRig(rig.conn, client, background=rig.service, plugins=rig.plugins.hub)

    async def hold(*args, **kwargs):
        await asyncio.Event().wait()

    host.execute.side_effect = hold
    try:
        main = source(rig)
        client.chats = [chat("I started the checks.")]
        key = await ask(agent, "Check the spelling.")
        panel = await side(agent, "read", chat_id=key)
        origin = agent.service.turn(panel["messages"][0]["turn"]["id"])
        first = await start(rig, main, "Build")
        second = await start(rig, origin, "Spelling")
        own = rig.service.command_lines(main.conversation_id)["commands"]
        assert [row["description"] for row in own] == ["Build"]
        waiting = (await side(agent, "read", chat_id=key))["commands"]
        assert [row["description"] for row in waiting] == ["Spelling"]
        assert not (await read(rig, origin, first, stop=True)).ok
        assert not (await read(rig, main, second, stop=True)).ok
        assert (await rig.service.stop_own_work(RAPHAEL, {"task_id": own[0]["id"]}, source_turn_id=origin.id)).error == "not_found"
        await side(agent, "delete", chat_id=key)
        await asyncio.sleep(0)
        assert rig.plugins.hub.jobs[second]["task"].cancelled()
        assert not rig.plugins.hub.jobs[first]["task"].done()
        assert not rig.service.command_lines(main.conversation_id, key)
    finally:
        await agent.aclose()
