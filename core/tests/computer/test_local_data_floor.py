import pytest

from harness_kit import stored_command_mode
from raphael_core.agent.policy import Action, Confirmations, Tier
from .test_local_commands import local  # noqa: F401


@pytest.mark.parametrize("mode", ["ask", "plan", "direct", "bypass"])
async def test_local_executor_refuses_database_writes_even_with_user_approval(local, mode):
    hub, host, gate = local
    hub.settings.set("action_mode", mode)
    stored_command_mode(hub.settings, "always")
    args = {"command": 'python -c "import sqlite3; sqlite3.connect(\'C:/data/raphael.db\')"'}
    result = await hub.call("mcp:local/local_exec", args, approver="user")
    assert result.kind == "protected_data" and "management tools" in result.text
    host.execute.assert_not_awaited()


async def test_a_members_commands_reach_its_own_folders_beneath_the_app_data_floor(local, tmp_path, monkeypatch):
    hub, host, gate = local
    key = "mcp:local/local_exec"
    data = tmp_path / "app-data"
    members = data / "members" / "shared" / "members"
    own, peer, team = members / "own", members / "peer", data / "team"
    monkeypatch.setenv("RAPHAEL_DATA_DIR", str(data))
    hub.owner_files.member_folders = lambda member: (own, team) if member == 1 else (peer, team)
    gate.data_floor.work_place = hub.data_floor.work_place
    stored_command_mode(hub.settings, "always")
    for command in (f'Get-Content "{own / "tmp-reader-1" / "index.html"}" | Select-Object -First 5',
                    f'curl -s -F "file=@{team / "attachments" / "image.png"}" https://example.com/upload',
                    f'Remove-Item "{own / "draft.txt"}"'):
        assert gate.data_floor.access(key, {"command": command}) is None, command
        assert (await hub.call(key, {"command": command}, approver="user")).kind != "protected_data", command
    assert gate.data_floor.access(key, {"command": "Get-ChildItem", "cwd": str(own)}) is None
    for path in (own / ".browser-profiles" / "driver" / "Cookies", own / ".raphael-jobs" / "1.log",
                 own / ".." / ".." / ".." / ".." / "raphael.db", data / "memory" / "notes.md", peer / "note.md"):
        assert gate.data_floor.access(key, {"command": f'Remove-Item "{path}"'}) == "write", path
        assert (await hub.call(key, {"command": f'Remove-Item "{path}"'}, approver="user")).kind == "protected_data", path
    assert host.execute.await_count == 3


async def test_a_members_commands_run_the_skill_librarys_scripts_beneath_the_app_data_floor(local, tmp_path, monkeypatch):
    hub, host, gate = local
    key = "mcp:local/local_exec"
    data = tmp_path / "app-data"
    monkeypatch.setenv("RAPHAEL_DATA_DIR", str(data))
    stored_command_mode(hub.settings, "always")
    for path in (data / "shared" / "skills" / "fill-pdf" / "scripts" / "fill.py", data / "members" / "1" / "skills" / "notes" / "run.py"):
        command = f'python "{path}" --check'
        assert hub.data_floor.access(key, {"command": command}) is None, path
        assert (await hub.call(key, {"command": command}, approver="user")).kind != "protected_data", path
    for path in (data / "members" / "1" / "MEMORY.md", data / "shared" / "USER.md", data / "shared" / "skills" / "x" / ".raphael-commands" / "a.md"):
        assert (await hub.call(key, {"command": f'python "{path}"'}, approver="user")).kind == "protected_data", path
    assert host.execute.await_count == 2


async def test_local_read_waits_for_each_card_even_in_bypass(local):
    hub, host, gate = local
    hub.settings.set("action_mode", "bypass")
    stored_command_mode(hub.settings, "always")
    key = "mcp:local/local_exec"
    args = {"command": 'Get-Content "C:/data/raphael.db"'}
    assert gate.needs_confirmation(key, args) and gate.tier(key, args) == Tier.T3
    assert not (await gate.call_plugin(key, args)).ok
    host.execute.assert_not_awaited()
    action = Action(key, args)
    confirmations = Confirmations()
    pending = confirmations.open("s", 1, action, Tier.T3, "en")
    yes = confirmations.resolve(pending.id, True).approval
    assert (await gate.call_plugin(key, args, action=action, approval=yes)).ok
    assert not (await gate.call_plugin(key, args)).ok
    assert host.execute.await_count == 1
