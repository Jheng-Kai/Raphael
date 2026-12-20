import os

import pytest

from raphael_core import work_area
from harness_kit import stored_command_mode
from raphael_core.agent.gate import ToolGate
from raphael_core.agent.permissions import PermissionCards
from raphael_core.agent.policy import Action, Confirmations, Tier
from raphael_core.computer.local_tools import _CONTEXT
from .test_narration import chat, typed
from .test_owner_files import _link_folder
from .test_owner_pc_reach import MODES
from .test_service import make_rig  # noqa: F401
from .test_write_boundary import EXEC, WRITE, args, choose, outside_command, place, tier, write  # noqa: F401

REFUSED = "forbidden"
EDIT = "mcp:owner_files/edit_file"


def folders_of(place):
    return place.hub.owner_files.member_folders


def reach(place, path, member=0):
    return work_area.reach(place.settings, member, str(path), folders_of(place))


def test_the_reach_of_a_path_is_inside_the_work_folder_an_unchosen_project_or_outside(place):
    choose(place)
    assert reach(place, place.project / "sub" / "a.md") == "inside"
    assert reach(place, place.other / "a.md") == "project" and reach(place, place.other) == "project"
    for folder in (place.own, place.team, place.elsewhere, place.home):
        assert reach(place, folder / "a.md") == "outside", folder
    place.settings.set("member_work_folder", {})
    assert reach(place, place.own / "a.md") == "inside" and reach(place, place.team / "a.md") == "inside"
    assert reach(place, place.project / "a.md") == "project" and reach(place, place.other / "a.md") == "project"
    assert reach(place, place.elsewhere / "a.md") == "outside"
    place.settings.set("member_work_folder", {"0": str(place.project)})
    assert reach(place, place.project / "a.md", 3) == "project" and reach(place, place.own / "a.md", 3) == "inside"
    assert work_area.reach(None, 0, str(place.other / "a.md"), folders_of(place)) == "outside"
    assert work_area.reach(None, 0, str(place.own / "a.md"), folders_of(place)) == "inside"


def test_a_project_inside_the_chosen_one_is_inside_and_one_that_holds_it_is_not(place):
    inner = place.project / "sub" / "inner"
    inner.mkdir()
    place.settings.set("project_folders", [str(place.project), str(inner), str(place.other)])
    place.settings.set("member_work_folder", {"0": str(place.project)})
    assert reach(place, inner / "a.md") == "inside" and reach(place, place.project / "sub" / "a.md") == "inside"
    place.settings.set("member_work_folder", {"0": str(inner)})
    assert reach(place, inner / "a.md") == "inside"
    assert reach(place, place.project / "a.md") == "project" and reach(place, place.project / "sub" / "a.md") == "project"
    assert tier(place, inner / "a.md") == Tier.T2 and tier(place, place.project / "a.md") == Tier.T0


def test_with_no_project_chosen_a_project_that_holds_the_members_own_folder_does_not_block_it(place):
    place.settings.set("project_folders", [str(place.home)])
    assert reach(place, place.own / "a.md") == "inside" and reach(place, place.team / "a.md") == "inside"
    assert reach(place, place.elsewhere / "a.md") == "project" and reach(place, place.home / "a.md") == "project"
    assert tier(place, place.own / "a.md") == Tier.T2 and tier(place, place.elsewhere / "a.md") == Tier.T0


def test_a_project_that_is_not_on_the_disk_is_still_unchosen_by_its_resolved_name(place):
    gone = place.home / "gone"
    place.settings.set("project_folders", [str(place.project), str(gone)])
    place.settings.set("member_work_folder", {"0": str(place.project)})
    assert not gone.exists()
    assert reach(place, gone / "a.md") == "project" and reach(place, work_area.resolved(str(gone / "x" / ".." / "b.md"))) == "project"
    assert tier(place, gone / "a.md") == Tier.T0 and tier(place, place.home / "elsewhere" / ".." / "gone" / "sub" / "a.md") == Tier.T0
    assert reach(place, place.home / "gone-not" / "a.md") == "outside"


@pytest.mark.parametrize("mode", MODES)
async def test_a_write_into_an_unchosen_project_is_refused_outside_allow_all_and_asks_nothing(place, mode):
    choose(place)
    place.settings.set("action_mode", mode)
    gate = ToolGate(place.hub, conn=place.conn)
    target = args(place.other / "a.md")
    assert tier(place, place.other / "a.md") == Tier.T0 and not place.hub.firm_for_call(WRITE, target)
    assert not gate.needs_confirmation(WRITE, target) and not gate.firm_confirmation(WRITE, target)
    if mode == "bypass":
        assert (await gate.call_plugin(WRITE, target)).ok
        assert (place.other / "a.md").read_text() == "x"
        for approver in ("auto", "user"):
            assert (await write(place, place.other / f"{approver}.md", approver=approver)).ok
        return
    refused = await gate.call_plugin(WRITE, target)
    assert refused.kind == REFUSED and work_area.UNCHOSEN_WORDS in refused.text and not (place.other / "a.md").exists()
    action = Action(WRITE, target)
    confirmations = Confirmations()
    yes = confirmations.resolve(confirmations.open("s", 1, action, Tier.T3, "en").id, True).approval
    assert (await gate.call_plugin(WRITE, target, approval=yes, action=action)).kind == REFUSED
    for approver in ("auto", "user"):
        assert (await write(place, place.other / "a.md", approver=approver)).kind == REFUSED
    assert not (place.other / "a.md").exists()


async def test_an_edit_into_an_unchosen_project_is_refused_even_with_a_yes(place):
    choose(place)
    (place.other / "plan.md").write_text("old\n", encoding="utf-8")
    edit = {"path": str(place.other / "plan.md"), "old_string": "old", "new_string": "new"}
    assert place.hub.tier_for_call(EDIT, edit) == Tier.T0 and not place.hub.firm_for_call(EDIT, edit)
    for approver in ("auto", "user"):
        assert (await place.hub.call(EDIT, edit, approver=approver)).kind == REFUSED
    assert (place.other / "plan.md").read_text(encoding="utf-8") == "old\n"


async def test_a_chosen_project_and_a_project_inside_it_are_still_written_in_every_mode(place):
    inner = place.project / "sub" / "inner"
    inner.mkdir()
    place.settings.set("project_folders", [str(place.project), str(inner), str(place.other)])
    place.settings.set("member_work_folder", {"0": str(place.project)})
    for mode in MODES:
        place.settings.set("action_mode", mode)
        gate = ToolGate(place.hub, conn=place.conn)
        for folder in (place.project, inner):
            assert tier(place, folder / "a.md") == Tier.T2 and not gate.firm_confirmation(WRITE, args(folder / "a.md"))
            assert (await write(place, folder / f"{mode}.md")).ok
        assert (inner / f"{mode}.md").read_text() == "x"


async def test_with_no_project_chosen_every_remembered_project_is_refused_and_the_own_folder_is_written(place):
    place.settings.set("project_folders", [str(place.project), str(place.other)])
    for folder in (place.project, place.other):
        assert tier(place, folder / "a.md") == Tier.T0
        for approver in ("auto", "user"):
            assert (await write(place, folder / "a.md", approver=approver)).kind == REFUSED
        assert not (folder / "a.md").exists()
    assert (await write(place, place.own / "a.md")).ok


@pytest.mark.parametrize("mode", MODES)
async def test_a_place_that_is_no_project_is_asked_and_in_allow_all_free_as_before(place, mode):
    choose(place)
    place.settings.set("action_mode", mode)
    gate = ToolGate(place.hub, conn=place.conn)
    target = args(place.elsewhere / "a.md")
    assert tier(place, place.elsewhere / "a.md") == Tier.T3 and place.hub.firm_for_call(WRITE, target)
    assert gate.firm_confirmation(WRITE, target) is (mode != "bypass")
    result = await gate.call_plugin(WRITE, target)
    assert (result.ok, result.kind) == ((True, None) if mode == "bypass" else (False, "approval_required"))


async def test_a_link_inside_the_chosen_project_that_leads_into_an_unchosen_one_is_refused(place):
    choose(place)
    _link_folder(place.project / "door", place.other)
    for path in (place.project / "door" / "a.md", place.project / "door" / "sub" / ".." / "a.md"):
        assert tier(place, path) == Tier.T0 and not place.hub.firm_for_call(WRITE, args(path))
        for approver in ("auto", "user"):
            assert (await write(place, path, approver=approver)).kind == REFUSED
    assert not (place.other / "a.md").exists()
    _link_folder(place.home / "shortcut", place.other)
    assert (await write(place, place.home / "shortcut" / "a.md", approver="user")).kind == REFUSED
    assert not (place.other / "a.md").exists()


@pytest.mark.skipif(os.path.exists(str(os.getcwd()).swapcase()) is False, reason="a disk that tells one case from another")
async def test_another_spelling_of_an_unchosen_project_is_the_same_project(place):
    choose(place)
    shouted = str(place.other / "a.md").swapcase()
    assert tier(place, shouted) == Tier.T0
    assert (await write(place, shouted, approver="user")).kind == REFUSED and not (place.other / "a.md").exists()


async def test_a_relative_name_and_a_tilde_reach_an_unchosen_project_where_they_lead(place):
    choose(place)
    for path in ("~/other/a.md", "other/a.md", "project/../other/a.md"):
        assert place.hub.tier_for_call(WRITE, args(path)) == Tier.T0, path
        assert (await place.hub.call(WRITE, args(path), approver="user")).kind == REFUSED, path
    assert not (place.other / "a.md").exists()


async def test_an_unchosen_project_is_refused_from_a_task_with_nobody_to_ask_outside_allow_all(place):
    choose(place)
    token = _CONTEXT.set((("task", 7), False, False, "", False, 0))
    try:
        for mode in MODES:
            place.settings.set("action_mode", mode)
            gate = ToolGate(place.hub, conn=place.conn)
            result = await gate.call_plugin(WRITE, args(place.other / "a.md"))
            if mode == "bypass":
                assert result.ok and (place.other / "a.md").read_text() == "x"
            else:
                assert result.kind == REFUSED and not (place.other / "a.md").exists(), mode
    finally:
        _CONTEXT.reset(token)


async def test_allow_all_writes_an_unchosen_project_and_shows_no_card(make_rig, client, conn, place):
    choose(place)
    rig = make_rig(plugins=place.hub, gate=ToolGate(place.hub, conn=conn), permissions=PermissionCards(conn))
    rig.settings.set("action_mode", "bypass")
    target = place.other / "note.md"
    client.chats = [chat("Saving.", ("owner_files__write_file", args(target, "hello\n"))), chat('{"text":"Saved."}')]
    done = await typed(rig, "Save a note")
    assert done["status"] != "confirm" and target.read_text() == "hello\n"


def project_commands(place):
    project = place.other.as_posix()
    return [f"Set-Content -Path '{project}/a.txt' -Value hello",
            f"echo hi > {project}/out.txt",
            "echo hi >> ../other/out.txt",
            f"Move-Item a.txt {project}/b.txt",
            f"mv {project}/b.txt moved.txt",
            f"Remove-Item {project}/a.txt",
            f"cp x.txt {project}/",
            f"cd {project}; echo hi > out.txt",
            f"powershell -Command \"Set-Content -Path '{project}/a.txt' -Value hello\"",
            f"echo hi > out.txt; echo hi > {project}/out.txt"]


@pytest.mark.parametrize("commands", ["ask", "always"])
@pytest.mark.parametrize("mode", MODES)
async def test_a_command_that_names_a_file_in_an_unchosen_project_is_not_run_outside_allow_all_and_asks_nothing(place, mode, commands):
    choose(place)
    place.settings.set("action_mode", mode)
    stored_command_mode(place.settings, commands)
    gate = ToolGate(place.hub, conn=place.conn)
    for command in project_commands(place):
        call = {"command": command}
        assert place.hub.tier_for_call(EXEC, call) == Tier.T0 and not place.hub.firm_for_call(EXEC, call), command
        assert not gate.needs_confirmation(EXEC, call) and not gate.firm_confirmation(EXEC, call), command
        if mode == "bypass":
            assert (await gate.call_plugin(EXEC, call)).ok, command
            assert (await place.hub.call(EXEC, call, approver="user")).ok, command
        else:
            assert (await gate.call_plugin(EXEC, call)).kind == REFUSED, command
            refused = await place.hub.call(EXEC, call, approver="user")
            assert refused.kind == REFUSED and work_area.UNCHOSEN_WORDS in refused.text, command
        action = Action(EXEC, call)
        confirmations = Confirmations()
        yes = confirmations.resolve(confirmations.open("s", 1, action, Tier.T3, "en").id, True).approval
        result = await gate.call_plugin(EXEC, call, approval=yes, action=action)
        assert result.ok if mode == "bypass" else result.kind == REFUSED, command
    assert place.host.execute.await_count == (3 * len(project_commands(place)) if mode == "bypass" else 0)


async def test_a_command_in_an_unchosen_project_runs_from_a_task_and_a_phone_in_allow_all(place):
    choose(place)
    place.settings.set("action_mode", "bypass")
    gate = ToolGate(place.hub, conn=place.conn)
    for context in ((("task", 7), False, False, "", False, 0), (("chat", 0, 1), False, False, "session", False, 0)):
        token = _CONTEXT.set(context)
        try:
            assert (await gate.call_plugin(EXEC, {"command": project_commands(place)[0]})).ok
        finally:
            _CONTEXT.reset(token)
    assert place.host.execute.await_count == 2


async def test_with_no_project_chosen_a_command_naming_a_project_file_is_refused_and_one_naming_the_own_folder_runs(place):
    place.settings.set("project_folders", [str(place.project), str(place.other)])
    place.settings.set("action_mode", "bypass")
    gate = ToolGate(place.hub, conn=place.conn)
    for command in ("echo hi > ../project/out.txt", f"echo hi > {place.other.as_posix()}/out.txt"):
        assert (await gate.call_plugin(EXEC, {"command": command})).ok, command
    assert place.host.execute.await_count == 2
    assert (await gate.call_plugin(EXEC, {"command": "echo hi > out.txt"})).ok
    assert place.host.execute.await_count == 3


async def test_a_command_that_names_a_place_that_is_no_project_is_asked_as_before(place):
    choose(place)
    stored_command_mode(place.settings, "always")
    gate = ToolGate(place.hub, conn=place.conn)
    outside = outside_command(place)
    assert place.hub.tier_for_call(EXEC, outside) == Tier.T3 and gate.firm_confirmation(EXEC, outside)
    assert (await gate.call_plugin(EXEC, outside)).kind == "approval_required"
    place.settings.set("action_mode", "bypass")
    assert (await ToolGate(place.hub, conn=place.conn).call_plugin(EXEC, outside)).ok


def test_the_files_a_command_names_in_an_unchosen_project_are_told_apart_from_the_rest(place):
    choose(place)
    command = (f"echo a > {place.other.as_posix()}/a.txt; echo b > {place.elsewhere.as_posix()}/b.txt; echo c > c.txt")
    project, outside = place.hub.shell_reach({"command": command})
    assert [os.path.basename(path) for path in project] == ["a.txt"]
    assert [os.path.basename(path) for path in outside] == ["b.txt"]
    assert place.hub.shell_outside({"command": command}) == outside
    assert place.hub.shell_reach({"command": "echo c > c.txt"}) == ([], [])
    started = place.hub.shell_reach({"command": "echo c > c.txt", "cwd": str(place.other)})
    assert [os.path.basename(path) for path in started[0]] == ["c.txt"] and started[1] == []


def test_the_gate_says_which_calls_are_refused_before_any_question(place):
    choose(place)
    gate = ToolGate(place.hub, conn=place.conn)
    project_command = {"command": f"echo hi > {place.other.as_posix()}/out.txt"}
    for mode in MODES:
        place.settings.set("action_mode", mode)
        expected = None if mode == "bypass" else work_area.UNCHOSEN_WORDS
        assert gate.refused_for_call(WRITE, args(place.other / "a.md")) == expected, mode
        assert gate.refused_for_call(EDIT, {"path": str(place.other / "a.md"), "old_string": "a", "new_string": "b"}) == expected
        assert gate.refused_for_call(EXEC, project_command) == expected, mode
        assert gate.refused_for_call("cli_permission", {"command": project_command["command"]}) == expected
        assert gate.refused_for_call("cli_permission", {"input": {"command": project_command["command"]}}) == expected
    for call, arguments in ((WRITE, args(place.project / "a.md")), (WRITE, args(place.elsewhere / "a.md")),
                            ("mcp:owner_files/read_file", {"path": str(place.other / "a.md")}),
                            (EXEC, {"command": "echo hi > out.txt"}), (EXEC, outside_command(place)),
                            ("cli_permission", {"command": "Get-Process"}), ("mcp:nothing/anything", args(place.other / "a.md"))):
        assert gate.refused_for_call(call, arguments) is None, (call, arguments)


def _broken_precheck(name, arguments):
    raise RuntimeError("the precheck broke")


def test_a_precheck_that_fails_holds_the_call_in_every_mode(place, monkeypatch):
    choose(place)
    monkeypatch.setattr(place.hub, "refused_for_call", _broken_precheck)
    gate = ToolGate(place.hub, conn=place.conn)
    for mode in MODES:
        place.settings.set("action_mode", mode)
        assert gate.refused_for_call(WRITE, args(place.elsewhere / "a.md")) == work_area.UNCHECKED_WORDS, mode
        assert gate.refused_for_call("cli_permission", {"command": "echo hi > out.txt"}) == work_area.UNCHECKED_WORDS, mode


async def test_in_allow_all_a_write_whose_precheck_fails_is_not_made(make_rig, client, conn, place, monkeypatch):
    choose(place)
    monkeypatch.setattr(place.hub, "refused_for_call", _broken_precheck)
    rig = make_rig(plugins=place.hub, gate=ToolGate(place.hub, conn=conn), permissions=PermissionCards(conn))
    rig.settings.set("action_mode", "bypass")
    target = place.elsewhere / "note.md"
    client.chats = [chat("Saving.", ("owner_files__write_file", args(target, "hello\n"))), chat('{"text":"Not saved."}')]
    done = await typed(rig, "Save a note")
    assert done["status"] != "confirm" and not target.exists()
    told = [message["content"] for message in client.chat_calls[-1]["messages"] if message["role"] == "tool"]
    assert any("could not check" in text for text in told), told


@pytest.mark.parametrize("mode", ["ask", "plan"])
async def test_a_write_into_an_unchosen_project_is_refused_before_the_owner_is_asked_in_ask_and_plan(make_rig, client, conn, place, mode):
    choose(place)
    rig = make_rig(plugins=place.hub, gate=ToolGate(place.hub, conn=conn), permissions=PermissionCards(conn))
    rig.settings.set("action_mode", mode)
    target = place.other / "note.md"
    client.chats = [chat("Saving.", ("owner_files__write_file", args(target, "hello\n"))), chat('{"text":"Not saved."}')]
    done = await typed(rig, "Save a note")
    assert done["status"] != "confirm" and not target.exists()
    told = [message["content"] for message in client.chat_calls[-1]["messages"] if message["role"] == "tool"]
    assert any("not chosen for you" in text for text in told), told


@pytest.mark.parametrize("mode", ["ask", "plan"])
async def test_a_command_naming_an_unchosen_project_is_refused_before_the_owner_is_asked_in_ask_and_plan(make_rig, client, conn, place, mode):
    choose(place)
    place.settings.set("local_commands_mode", "ask")
    rig = make_rig(plugins=place.hub, gate=ToolGate(place.hub, conn=conn), permissions=PermissionCards(conn))
    rig.settings.set("action_mode", mode)
    client.chats = [chat("Saving.", ("local__local_exec", {"command": project_commands(place)[1]})),
                    chat('{"text":"Not saved."}')]
    done = await typed(rig, "Save a note")
    assert done["status"] != "confirm" and place.host.execute.await_count == 0
    assert not (place.other / "out.txt").exists()


async def test_a_refusal_before_any_question_is_audited_as_a_call_that_was_not_made(make_rig, client, conn, place):
    choose(place)
    rig = make_rig(plugins=place.hub, gate=ToolGate(place.hub, conn=conn), permissions=PermissionCards(conn))
    rig.settings.set("action_mode", "ask")
    client.chats = [chat("Saving.", ("owner_files__write_file", args(place.other / "note.md", "hello\n"))), chat('{"text":"Not saved."}')]
    await typed(rig, "Save a note")
    rows = conn.execute("SELECT outcome FROM tool_audit WHERE server='owner_files' AND tool='write_file'").fetchall()
    assert [row[0] for row in rows] == ["blocked"] and not (place.other / "note.md").exists()


async def test_allow_all_edits_another_project_without_changing_the_default_folder(place):
    choose(place)
    place.settings.set("action_mode", "bypass")
    gate = ToolGate(place.hub, conn=place.conn)
    path = place.other / "note.md"
    path.write_text("before", encoding="utf-8")
    assert (await gate.call_plugin("mcp:owner_files/read_file", {"path": str(path)})).ok
    assert (await gate.call_plugin(EDIT, {"path": str(path), "old_string": "before", "new_string": "after"})).ok
    assert path.read_text() == "after"
    assert (await gate.call_plugin(EXEC, {"command": project_commands(place)[0]})).ok
    assert place.host.execute.await_args.kwargs["cwd"] == str(place.project)


CREDENTIAL_FILES = (".ssh/config", ".aws/credentials", ".azure/accessTokens.json", ".kube/config", ".gnupg/gpg.conf",
                    ".docker/config.json", ".config/gh/hosts.yml", ".config/gcloud/credentials.db",
                    ".git-credentials", ".netrc", ".npmrc", ".pypirc")


@pytest.mark.parametrize("mode", MODES)
async def test_credential_writes_are_refused_before_a_card_in_every_mode(place, mode):
    choose(place)
    place.settings.set("action_mode", mode)
    gate = ToolGate(place.hub, conn=place.conn)
    for relative in CREDENTIAL_FILES:
        path = "~/" + relative
        for key, arguments in ((WRITE, args(path)), (EDIT, {"path": path, "old_string": "a", "new_string": "b"}),
                               (EXEC, {"command": f"Set-Content '{path}' x"}),
                               (EXEC, {"command": f'echo x > "%USERPROFILE%/{relative}"'})):
            words = gate.refused_for_call(key, arguments)
            assert words and "write" in words and "sign-in" in words, (key, arguments, words)
            result = await place.hub.call(key, arguments, approver="user")
            assert not result.ok and result.text == words
        assert gate.refused_for_call(EXEC, {"command": f"Get-Content '{path}'"}) is None
        assert gate.refused_for_call("mcp:owner_files/read_file", {"path": path}) is None
        assert not (place.home / relative).exists()
    place.host.execute.assert_not_awaited()


@pytest.mark.parametrize("mode", MODES)
async def test_catastrophic_deletes_and_drive_formats_are_refused_before_a_card_in_every_mode(place, mode):
    choose(place)
    place.settings.set("action_mode", mode)
    gate = ToolGate(place.hub, conn=place.conn)
    for command in ("Remove-Item -Recurse -Force C:\\", "rm -r D:\\", r"rmdir /s /q C:\Windows",
                    r'cmd /c rd /s /q "C:\Program Files"', r'cmd /c del /s "C:\Program Files (x86)\*"',
                    r"del /s C:\ProgramData", r"Remove-Item C:\Users\*", r"rm -rf /", r"rm -rf /*",
                    r"rm -rf ~", r"rm -r $HOME", r"Remove-Item -Recurse $env:USERPROFILE",
                    r"cmd /c rd /s %USERPROFILE%", r"Remove-Item ~\*", r"rm -rf ~/Downloads/..",
                    "rm -rf /usr", r"Remove-Item -Recurse D:\Work", "rm -rf ~/..",
                    "format D:", "cmd /c format.com C: /q", "Format-Volume -DriveLetter D", "mkfs.ext4 /dev/sdb"):
        words = gate.refused_for_call(EXEC, {"command": command})
        assert words and ("format" if "format" in command.lower() or "mkfs" in command else "delete") in words, command
        assert gate.refused_for_call("cli_permission", {"input": {"command": command}}) == words
        result = await place.hub.call(EXEC, {"command": command, "background": True}, approver="user")
        assert not result.ok and result.text == words
    work = place.home / "Downloads" / "work"
    work.mkdir(parents=True, exist_ok=True)
    for command in ("Remove-Item -Recurse .", "rm -rf ..", "Remove-Item -Recurse -Force *"):
        assert "delete" in gate.refused_for_call(EXEC, {"command": command, "cwd": str(work)}), command
    assert gate.refused_for_call(EXEC, {"command": "Remove-Item -Recurse build", "cwd": str(work)}) is None
    place.host.execute.assert_not_awaited()


@pytest.mark.parametrize("mode", MODES)
async def test_ordinary_neighbors_and_credential_sources_keep_their_mode(place, mode):
    choose(place)
    place.settings.set("action_mode", mode)
    gate = ToolGate(place.hub, conn=place.conn)
    for command in (r"Remove-Item -Recurse C:\Users\owner\Downloads\old", r"rm -rf ~/Downloads/old",
                    r"rm -rf /tmp/old", r"Remove-Item C:\Windows\Temp\*", "Set-Content ~/.ssh-backup/config x",
                    "Set-Content ~/.docker/context.json x", "Copy-Item ~/.aws/credentials ~/Downloads/copy",
                    "Get-ChildItem ~ | Format-Table", "echo 'rm -rf /'"):
        arguments = {"command": command}
        assert gate.refused_for_call(EXEC, arguments) is None, command
        assert (await place.hub.call(EXEC, arguments, approver="user")).ok, command
    path = place.home / ".config" / "gh-other" / "example"
    assert gate.refused_for_call(WRITE, args(path)) is None
    result = await gate.call_plugin(WRITE, args(path))
    assert result.ok if mode == "bypass" else result.kind == "approval_required"


@pytest.mark.parametrize("mode", MODES)
async def test_the_write_floor_refuses_with_plain_words_and_no_card(make_rig, client, conn, place, mode):
    choose(place)
    place.settings.set("action_mode", mode)
    rig = make_rig(plugins=place.hub, gate=ToolGate(place.hub, conn=conn), permissions=PermissionCards(conn))
    client.chats = [chat("Checking.", ("local__local_exec", {"command": "format D:"}),
                         ("owner_files__write_file", args("~/.ssh/config"))), chat('{"text":"I could not do that."}')]
    done = await typed(rig, "Check those changes")
    assert done["status"] == "done"
    told = [message["content"] for message in client.chat_calls[-1]["messages"] if message["role"] == "tool"]
    assert any("format" in text and "drive" in text for text in told)
    assert any("write" in text and "sign-in" in text for text in told)
    place.host.execute.assert_not_awaited()


@pytest.mark.parametrize("verdict", ["ask", "deny"])
@pytest.mark.parametrize("tool", ["local__local_exec", "owner_files__write_file"])
async def test_allow_all_still_applies_the_owners_rules_to_project_writes(make_rig, client, conn, place, tool, verdict):
    from raphael_core.agent.safety import SafetyGuard, SafetyRules
    from harness_kit import scoped_rule

    choose(place)
    place.settings.set("action_mode", "bypass")
    rules = SafetyRules(conn)
    scoped_rule(rules, "mcp:" + tool.replace("__", "/"), verdict, "Change the other project")
    gate = ToolGate(place.hub, conn=conn, safety=SafetyGuard(rules))
    rig = make_rig(plugins=place.hub, gate=gate, permissions=PermissionCards(conn))
    target = place.other / "note.md"
    arguments = args(target) if tool.startswith("owner_files") else {"command": f'Set-Content "{target}" x'}
    client.chats = [chat("Saving.", (tool, arguments)), chat('{"text":"Done."}')]
    result = await typed(rig, "Save a note")
    assert (result["status"] == "confirm") == (verdict == "ask")
    place.host.execute.assert_not_awaited()
    assert not target.exists()
    if verdict == "ask":
        await rig.confirm(result["confirm"]["id"])
        if tool.startswith("owner_files"):
            assert target.read_text() == "x"
        else:
            place.host.execute.assert_awaited_once()


def test_shell_floor_follows_working_folders_links_and_home_spellings(place):
    choose(place)
    place.settings.set("action_mode", "bypass")
    keys = place.home / ".ssh"
    keys.mkdir()
    _link_folder(place.project / "link", keys)
    for command in (r"Set-Content ${env:USERPROFILE}\.ssh\config x", r"echo x > $HOME/.ssh/config",
                    "Set-Content link/config x", "cd ..; echo x > .ssh/config", "git clone source ~/.ssh",
                    "git clone --separate-git-dir ~/.ssh/private source other", "rm ~/.ssh/config",
                    "Move-Item ~/.ssh/config backup", "Copy-Item file ~/.ssh/config",
                    "Set-Content -Path ~/.ssh/config -Value data", "cd ~; git clone example:.ssh.git"):
        assert "sign-in" in (place.hub.refused_for_call(EXEC, {"command": command}) or ""), command
    for command in ("Remove-Item ~/.docker/*.json", "Set-Content ~/.config/g*/hosts.yml data",
                    r'$env:TARGET = "$HOME/.ssh"; Set-Content $env:TARGET/config x'):
        assert "sign-in" in (place.hub.refused_for_call(EXEC, {"command": command}) or ""), command
    assert "sign-in" in place.hub.refused_for_call(EXEC, {"command": "echo x > config", "cwd": str(keys)})
    assert "delete" in place.hub.refused_for_call(EXEC, {"command": "rm -rf *", "cwd": str(place.home)})
    assert "delete" in place.hub.refused_for_call("cli_permission", {"command": ["sh", "-c", "rm -rf /"]})
    assert "delete" in place.hub.refused_for_call("cli_permission", {"command": ["cmd", "/c", "rd", "/s", r"C:\Program Files"]})


@pytest.mark.skipif(os.name != "nt", reason="Windows PowerShell adapter")
async def test_allow_all_runs_a_real_project_write_and_reads_a_calculated_job_listing(place, monkeypatch):
    from raphael_core.computer.local_host import LocalHost
    from .test_data_floor import JOBS

    choose(place)
    place.settings.set("action_mode", "bypass")
    place.hub.host = LocalHost()
    gate = ToolGate(place.hub, conn=place.conn)
    target = place.other / "note.md"
    command = f"Set-Content -LiteralPath '{target}' -Value saved"
    result = await gate.call_plugin(EXEC, {"command": command})
    assert result.ok and target.read_text(encoding="utf-8-sig").strip() == "saved"
    monkeypatch.setenv("LOCALAPPDATA", str(place.home))
    jobs = place.home / "Raphael" / "members" / "x" / ".raphael-jobs"
    jobs.mkdir(parents=True)
    (jobs / "report.log").write_text("done", encoding="utf-8")
    listing = JOBS.replace(r"C:\Users\owner\AppData\Local", str(place.home))
    assert gate.data_floor.protected(jobs)
    result = await gate.call_plugin(EXEC, {"command": listing})
    assert result.ok and "report.log" in result.text


def test_native_cli_file_changes_protect_credentials_and_reject_root_deletion(place):
    gate = ToolGate(place.hub, conn=place.conn)
    for mode in MODES:
        place.settings.set("action_mode", mode)
        for args in ({"tool_name": "Write", "tool_input": {"file_path": "~/.netrc"}},
                     {"fileChanges": {str(place.home / ".npmrc"): {"type": "update"}}}):
            assert "sign-in" in gate.refused_for_call("cli_permission", args)
        read = {"tool_name": "Read", "tool_input": {"file_path": "~/.netrc"}}
        assert gate.refused_for_call("cli_permission", read) is None
        remove = {"fileChanges": {str(place.home): {"type": "delete"}}}
        assert "delete" in gate.refused_for_call("cli_permission", remove)


async def test_allow_all_keeps_raphael_data_protected_in_an_unchosen_project(place, monkeypatch):
    choose(place)
    place.settings.set("action_mode", "bypass")
    monkeypatch.setenv("RAPHAEL_DATA_DIR", str(place.other))
    path = place.other / "settings.json"
    for key, arguments in ((WRITE, args(path)), (EXEC, {"command": f'Set-Content "{path}" x'})):
        result = await place.hub.call(key, arguments, approver="user")
        assert not result.ok and result.kind == "protected_data"
    assert not path.exists()
    place.host.execute.assert_not_awaited()
