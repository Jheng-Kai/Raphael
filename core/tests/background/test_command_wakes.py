import asyncio
import json
from contextlib import closing

import pytest

from raphael_core.agent.speaker import RAPHAEL
from raphael_core.brain.db import connect
from raphael_core.computer.local_tools import command_scope, starts_with_wait
from .conftest import Plugins, Rig, call, report, turn, until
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
    return ("chat", origin.member_id, origin.conversation_id), False, True, origin.session_id, False, origin.member_id, origin.id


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
    assert not rig.service.command_lines(origin.conversation_id)
    assert [tuple(row) for row in rig.conn.execute("SELECT source,conversation_id FROM agent_turns WHERE id<>?", (origin.id,))] == [
        ("alarm", origin.conversation_id)]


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
