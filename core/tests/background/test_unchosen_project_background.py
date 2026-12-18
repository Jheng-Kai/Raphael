import pytest

from raphael_core import work_area
from raphael_core.background.cli import member_loop
from .conftest import call, report, turn, until
from .test_local_commands import with_local_tools
from .test_run import Rig, rig  # noqa: F401


def projects(settings, tmp_path):
    chosen, other = tmp_path / "chosen", tmp_path / "other"
    for folder in (chosen, other):
        folder.mkdir()
    settings.set("project_folders", [str(chosen), str(other)])
    settings.set("member_work_folder", {"0": str(chosen)})
    return chosen, other


@pytest.mark.parametrize("mode", ["ask", "plan"])
async def test_a_task_is_not_asked_about_a_command_that_names_a_file_in_an_unchosen_project(make_rig, plugins, conn, tmp_path, mode):
    host = with_local_tools(plugins, conn)
    settings = plugins.hub.settings
    chosen, other = projects(settings, tmp_path)
    settings.set("action_mode", mode)
    settings.set("local_commands_mode", "ask")
    settings.set("local_commands_seen", True)
    rig = make_rig()
    command = f"echo hi > {other.as_posix()}/out.txt"
    rig.client.replies = [turn("Saving.", [call("local__local_exec", {"command": command}, "w")]), report("It was refused.")]
    task_id = rig.submit("Save a note")
    await until(lambda: rig.task(task_id).state not in ("queued", "running"))
    assert rig.task(task_id).state != "waiting" and rig.service.waiting_questions() == []
    host.execute.assert_not_awaited()
    assert not (other / "out.txt").exists()
    step = next(step for step in rig.steps(task_id) if step.tool == "local_exec")
    assert step.outcome == "blocked" and step.reason == "forbidden"


@pytest.mark.parametrize("mode", ["ask", "plan"])
async def test_a_task_is_not_asked_about_a_write_of_the_owners_file_tools_into_an_unchosen_project(make_rig, plugins, conn, tmp_path, mode):
    with_local_tools(plugins, conn)
    settings = plugins.hub.settings
    chosen, other = projects(settings, tmp_path)
    settings.set("action_mode", mode)
    rig = make_rig()
    arguments = {"path": str(other / "note.md"), "content": "hello"}
    rig.client.replies = [turn("Saving.", [call("owner_files__write_file", arguments, "w")]), report("It was refused.")]
    task_id = rig.submit("Save a note")
    await until(lambda: rig.task(task_id).state not in ("queued", "running"))
    assert rig.task(task_id).state != "waiting" and rig.service.waiting_questions() == []
    assert not (other / "note.md").exists()
    step = next(step for step in rig.steps(task_id) if step.tool == "write_file")
    assert step.outcome == "blocked" and step.reason == "forbidden"


async def test_a_cli_tasks_own_command_that_names_a_file_in_an_unchosen_project_is_refused_before_any_card_outside_allow_all(conn, plugins, tmp_path):
    with_local_tools(plugins, conn)
    rig = Rig(conn, plugins)
    try:
        chosen, other = projects(rig.settings, tmp_path)
        task = rig.store.get(rig.task_id)
        loop = member_loop(None, None, task, rig.run, {"system": "Persona", "user": "Task", "tools": []},
                           wait_s=1, progress=lambda text: None)
        for mode in ("direct", "ask", "plan", "bypass"):
            rig.settings.set("action_mode", mode)
            refused = await loop.execute("write", "cli_permission", {"command": f"echo hi > {other.as_posix()}/out.txt"})
            if mode == "bypass":
                assert refused.ok
            else:
                assert not refused.ok and refused.kind == "forbidden" and work_area.UNCHOSEN_WORDS in refused.instruction, mode
    finally:
        await rig.meteo.http.aclose()


@pytest.mark.parametrize("ruleset", ["scoped", "worded", "mixed"])
@pytest.mark.parametrize("verdict", ["ask", "deny"])
@pytest.mark.parametrize("native", [False, True])
async def test_background_project_commands_respect_owner_rules_in_allow_all(conn, plugins, tmp_path, native, verdict, ruleset):
    from raphael_core.agent.safety import SafetyGuard, SafetyRules
    from raphael_core.worker.loop import Stop
    from .test_questions import ScriptedJudge

    host = with_local_tools(plugins, conn)
    rig = Rig(conn, plugins)
    try:
        chosen, other = projects(rig.settings, tmp_path)
        rig.settings.set("action_mode", "bypass")
        rules = SafetyRules(conn)
        from raphael_core.agent.safety import narrow_scope
        key = "cli_permission" if native else "mcp:local/local_exec"
        worded = rules.create("Change the other project", "deny" if ruleset == "mixed" else verdict)
        if ruleset == "scoped":
            assert rules.delete(worded.id)
        if ruleset != "worded":
            rule = rules.always(narrow_scope(key), "Write a project file", "en")
            rules.update(rule.id, verdict=verdict)
        judge = ScriptedJudge({worded.id} if ruleset != "scoped" else set())
        rig.gate._safety = SafetyGuard(rules, judge)
        rig.run.can_wait = True
        task = rig.store.get(rig.task_id)
        loop = member_loop(None, None, task, rig.run, {"system": "Persona", "user": "Task", "tools": []},
                           wait_s=1, progress=lambda text: None)
        tool = "cli_permission" if native else "local__local_exec"
        action = loop.execute("write", tool, {"command": f"echo hi > {other.as_posix()}/out.txt"})
        if verdict == "ask" and ruleset != "mixed":
            with pytest.raises(Stop):
                await action
            assert rig.run.waiting and rig.run.waiting.ref.name == ("cli_permission" if native else "local_exec")
        else:
            result = await action
            assert not result.ok and result.kind == "forbidden"
        if ruleset == "scoped" or ruleset == "mixed" and verdict == "deny":
            assert not judge.shown
        else:
            assert [action.tool for action in judge.shown] == [key]
        host.execute.assert_not_awaited()
    finally:
        await rig.meteo.http.aclose()
