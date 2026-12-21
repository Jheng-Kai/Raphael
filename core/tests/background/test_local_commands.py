from unittest.mock import AsyncMock

import pytest

from harness_kit import stored_command_mode
from raphael_core.agent.owner_questions import OWNER
from raphael_core.computer.local_tools import LocalTools
from raphael_core.protocol import RpcError
from .conftest import call, turn, report, until
from .test_run import rig  # noqa: F401

CLI_START_S = 30.0


def with_local_tools(plugins, conn, **result):
    host = AsyncMock()
    host.execute.return_value = result or {"exit_code": 0, "stdout": "cpu", "stderr": "", "truncated": False}
    plugins.hub = LocalTools(plugins.hub, conn, host=host)
    return host


async def test_routine_timeout_is_a_failed_step_in_task_and_conversation_history(make_rig, plugins, conn):
    from raphael_core.agent.history import AgentHistory
    host = with_local_tools(plugins, conn, timed_out=True, stdout="Partial synthetic output", exit_code=None)
    stored_command_mode(plugins.hub.settings, "always")
    plugins.hub.settings.set("local_commands_seen", True)
    rig = make_rig()
    history = AgentHistory(conn)
    origin = history.add(session_id="routine:sample", question="Check samples", route="routine", source="routine",
                         prefix="", text="", status="running")
    rig.client.replies = [turn("Checking.", [call("local__local_exec", {"command": "Get-Process"}, "cpu")]), report("The command timed out.")]
    task = rig.submit("Check samples")
    rig.service.attach_turn(task, origin)
    await rig.wait_for_reports()
    task_step = next(s for s in rig.steps(task) if s.tool == "local_exec")
    history_step = next(s for s in history.steps([origin])[origin] if s.tool == "local_exec")
    assert task_step.outcome == history_step.outcome == "timeout"
    assert task_step.reason == history_step.reason == "timeout"
    assert host.execute.await_count == 1


async def test_a_background_member_reads_the_partial_output_of_a_command_that_timed_out(make_rig, plugins, conn):
    waiting = "Waiting for the database at /home/cua/workspace/db.sock"
    with_local_tools(plugins, conn, exit_code=None, stdout="first line\n" + "test line passed\n" * 400 + "last line",
                     stderr=waiting, timed_out=True, truncated=False)
    stored_command_mode(plugins.hub.settings, "always")
    plugins.hub.settings.set("local_commands_seen", True)
    rig = make_rig()
    rig.client.replies = [turn("Testing.", [call("local__local_exec", {"command": "Get-Process"}, "tests")]), report("No database.")]
    rig.submit("Run the tests")
    await rig.wait_for_reports()
    told = rig.client.chat_calls[-1]["messages"][-1]["content"]
    assert 'status="error"' in told
    for said in ("first line", "last line", waiting, "timed out and was stopped", "Use background:true for long commands"):
        assert said in told, said


async def test_event_routine_skips_a_command_that_requires_confirmation(make_rig, plugins, conn):
    host = with_local_tools(plugins, conn)
    stored_command_mode(plugins.hub.settings, "always")
    plugins.hub.settings.set("local_commands_seen", True)
    plugins.hub.settings.set("action_mode", "ask")
    rig = make_rig()
    rig.client.replies = [turn("Checking.", [call("local__local_exec", {"command": "Get-Process"}, "cpu")]), report("Checked.")]
    task_id = rig.service.submit(session_id="routine:9:event:synthetic", routine_id=9, text="Prepare a draft from untrusted event data", language="en", model="fake/model")
    from .test_members import ended
    finished = await ended(rig, task_id)
    assert "approval" in finished.full_report and rig.service.waiting_questions() == []
    host.execute.assert_not_awaited()


@pytest.mark.parametrize("choice", ["once", "always", "never"])
@pytest.mark.parametrize("brain", ["api", "cli"])
async def test_live_background_command_waits_thirty_minutes_and_resumes_only_from_app(make_rig, plugins, conn, tmp_path, choice, brain):
    host = with_local_tools(plugins, conn)
    plugins.hub.settings.set("action_mode", "ask")
    rig = make_rig()
    rig.client.replies = [turn("Checking CPU.", [call("local__local_exec", {"command": "Get-Process", "description": "List what uses the CPU"}, "cpu")]), report("Checked.")]
    if brain == "cli":
        from members.test_cli_brains import fake_mcp
        fake_mcp(rig, tmp_path, [("local__local_exec", {"command": "Get-Process", "description": "List what uses the CPU"})], allowed=choice != "never")
    task_id = rig.submit("幫我看一下為甚麼我電腦 CPU 使用率這麼高", model="cli:claude" if brain == "cli" else "fake/model")
    await until(lambda: rig.task(task_id).state == "waiting", timeout=CLI_START_S)
    [question] = rig.service.waiting_questions()
    assert question["expires_at_ms"] - question["created_at_ms"] == 30 * 60 * 1000
    assert question["permission"]["kind"] == "local_access"
    assert "Get-Process" in question["permission"]["summary"]
    assert question["permission"]["explain"] == "List what uses the CPU"
    assert "Get-Process" not in question["text"]
    if brain == "cli":
        assert rig.service._cli_loops[task_id].approval_wait_s == 1800 + 60
    host.execute.assert_not_awaited()
    with pytest.raises(RpcError):
        rig.service.answer(task_id, question["id"], True, source="telegram", answerer=OWNER)
    assert rig.service.answer(task_id, question["id"], True, digest="wrong", answerer=OWNER) == "changed"
    assert rig.service.answer(task_id, question["id"], choice != "never", always=choice == "always", never=choice == "never",
                              digest=question["permission"]["digest"], answerer=OWNER) in ("approved", "denied")
    await rig.wait_for_reports()
    assert host.execute.await_count == (0 if choice == "never" else 1)
    assert plugins.hub.settings.get("local_commands_mode") == {"once": "ask", "always": "ask", "never": "never"}[choice]
    assert "Get-Process" not in str(rig.steps(task_id))


@pytest.mark.parametrize("mode", ["ask", "always", "never", "bypass"])
async def test_a_task_that_would_open_something_on_the_owners_screen_is_sent_to_its_own_computer(make_rig, plugins, conn, mode):
    host = with_local_tools(plugins, conn)
    plugins.hub.settings.set("local_commands_seen", True)
    if mode == "bypass":
        plugins.hub.settings.set("action_mode", "bypass")
    else:
        stored_command_mode(plugins.hub.settings, mode)
    rig = make_rig()
    rig.client.replies = [turn("Opening YouTube.", [call("local__local_exec", {"command": "Start-Process https://www.youtube.com"}, "yt")]),
                          report("I opened nothing on the owner's screen.")]
    task_id = rig.submit("Open YouTube")
    await rig.wait_for_reports()
    assert rig.service.waiting_questions() == []
    host.execute.assert_not_awaited()
    tools = {item["function"]["name"] for item in rig.client.chat_calls[0]["tools"]}
    assert "local__local_exec" in tools and not tools & {"computer", "open", "lock_screen"}
    told = [message["content"] for message in rig.client.chat_calls[-1]["messages"] if message["role"] == "tool"]
    assert any("your own computer" in text for text in told)
    assert not [step for step in rig.steps(task_id) if step.tool == "local_exec" and step.outcome == "ok"]


async def test_a_cli_tasks_own_command_that_would_open_something_is_refused_under_allow_all(rig):
    from raphael_core.background.cli import member_loop
    rig.settings.set("action_mode", "bypass")
    task = rig.store.get(rig.task_id)
    loop = member_loop(None, None, task, rig.run, {"system": "Persona", "user": "Task", "tools": []},
                       wait_s=1, progress=lambda text: None)
    refused = await loop.execute("open", "cli_permission", {"command": "cmd /c start https://www.youtube.com"})
    hidden = await loop.execute("read", "cli_permission", {"command": "Get-Process"})
    assert not refused.ok and refused.kind == "shows_on_screen" and "your own computer" in refused.instruction
    assert hidden.ok


@pytest.mark.parametrize("approved", [False, True])
@pytest.mark.parametrize("code,reason", [(0, None), (1, None), (127, "routine_nothing")])
async def test_a_routine_that_ran_its_command_did_its_work_whatever_the_command_found_but_not_when_it_never_ran(make_rig, plugins, conn, code, reason, approved):
    from raphael_core.background.routine_outcome import failure

    with_local_tools(plugins, conn, exit_code=code, stdout="built", stderr="", truncated=False)
    if approved:
        plugins.hub.settings.set("action_mode", "ask")
    else:
        stored_command_mode(plugins.hub.settings, "always")
        plugins.hub.settings.set("local_commands_seen", True)
    rig = make_rig()
    runs, start = [], rig.host.run

    async def watched(run, *args, **kwargs):
        runs.append(run)
        return await start(run, *args, **kwargs)

    rig.host.run = watched
    rig.client.replies = [turn("Building.", [call("local__local_exec", {"command": "Get-Process"}, "build")])] + [report("Built.")] * 3
    task_id = rig.submit("Build it")
    if approved:
        await until(lambda: rig.task(task_id).state == "waiting")
        [card] = rig.service.waiting_questions()
        rig.service.answer(task_id, card["id"], True, digest=card["permission"]["digest"], answerer=OWNER)
    await rig.wait_for_reports()
    [step] = [step for step in rig.steps(task_id) if step.tool == "local_exec"]
    assert step.outcome == "ok" and runs[-1].acted
    assert failure(runs[-1].succeeded, runs[-1].last_refused, 1) == reason
    ledgers = [m for m in rig.client.chat_calls[-1]["messages"] if m["role"] == "user" and f"local_exec (exit {code})" in str(m["content"])]
    assert bool(ledgers) is bool(code)
