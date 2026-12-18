import subprocess
import sys
from collections import Counter
from pathlib import Path

import pytest

from raphael_core.agent.data_floor import DataFloor
from raphael_core.agent.gate import ToolGate
from raphael_core.agent.policy import Action, NotApproved, Tier
from raphael_core.brain.settings import SettingsStore
from .test_gate import FakeHub, approval_for


@pytest.fixture
def floor():
    return DataFloor(environ={"APPDATA": r"C:\Users\Owner\AppData\Roaming",
                              "LOCALAPPDATA": r"C:\Users\Owner\AppData\Local",
                              "USERPROFILE": r"C:\Users\Owner"}, core_root=r"D:\Raphael\core")


@pytest.mark.parametrize("path", [
    r"%appdata%\RAPHAEL-dev\credentials.json", r"$env:LOCALAPPDATA\Raphael\db.sqlite-wal",
    r"${env:APPDATA}\Raphael\secrets", r"~\.raphael\raphael.db-shm",
    r"D:\Raphael\core\src\raphael_core\app.py", r"d:/raphael/core/../core/pyproject.toml",
    r"C:\elsewhere\raphael.db", r"C:\elsewhere\raphael.db-wal", r"C:\elsewhere\raphael.db-shm",
])
def test_resolved_app_paths_are_write_protected_and_reads_require_consent(floor, path):
    assert floor.access("mcp:local/run", {"command": f'Set-Content "{path}" hacked'}) == "write"
    assert floor.access("write_file", {"path": path, "content": "hacked"}) == "write"
    secret = not path.endswith(("app.py", "pyproject.toml"))
    assert floor.access("read_file", {"path": path}) == ("read" if secret else None)


@pytest.mark.parametrize("path", [
    r"%appdata%\Raphael\connectors.json", r"%appdata%\Raphael\attachments\0123456789abcdef0123456789abcdef.html",
    r"$env:LOCALAPPDATA\Raphael\members\shared\members\0011223344556677\plan.json", r"~\.raphael\memory\notes.md",
    r"$env:LOCALAPPDATA\Raphael\logs\core.log", r"D:\Raphael\core\src\raphael_core\app.py",
])
def test_a_member_reads_raphaels_files_but_never_changes_them(floor, path):
    assert floor.access("read_file", {"path": path}) is None
    assert floor.access("local__local_exec", {"command": f"Get-Content '{path}'"}) is None
    assert floor.access("write_file", {"path": path, "content": "x"}) == "write"
    assert floor.access("local__local_exec", {"command": f"Remove-Item '{path}'"}) == "write"


@pytest.mark.parametrize("path", [
    r"%appdata%\Raphael\raphael.db", r"%appdata%\Raphael\raphael.db-wal",
    r"%appdata%\Raphael\raphael.db.recovery-0001.sqlite3",
    r"%appdata%\Raphael\backup-0001\raphael.db", r"$env:LOCALAPPDATA\Raphael\db.sqlite-wal",
    r"$env:LOCALAPPDATA\Raphael\browser\main\Default\Cookies", r"$env:LOCALAPPDATA\Raphael\WebView2\EBWebView\Local State",
    r"$env:LOCALAPPDATA\Raphael\members\shared\members\0011223344556677\.browser-profiles\driver\main\Login Data",
])
def test_reading_raphaels_database_or_saved_sign_ins_still_needs_the_owner(floor, path):
    assert floor.access("read_file", {"path": path}) == "read"
    assert floor.access("local__local_exec", {"command": f"Get-Content '{path}'"}) == "read"


def test_a_bare_drive_in_a_command_is_that_drive_not_the_cores_own_folder_on_it(tmp_path, monkeypatch):
    core = tmp_path / "core"
    core.mkdir()
    monkeypatch.chdir(core)
    drive = core.drive or "C:"
    home = ("Y:" if drive.upper() == "Z:" else "Z:") + "\\Users\\Owner"
    floor = DataFloor(environ={"USERPROFILE": home}, core_root=core)
    edit = ("python -c \"from pathlib import Path; p = Path.home() / '.claude/plugins/installed_plugins.json'; "
            f"assert p.drive.lower() in ('{drive.lower()}',); p.write_text('x')\"")
    assert floor.access("local_exec", {"command": edit, "cwd": home}) is None
    assert floor.access("local_exec", {"command": f"Remove-Item '{drive}raphael.db'"}) == "write"


def test_unrelated_work_and_management_arguments_are_not_file_operations(floor):
    assert floor.access("write_file", {"path": r"D:\Reports\result.md", "content": "raphael.db"}) is None
    assert floor.access("member_update", {"instructions": "Read raphael.db"}) is None
    assert floor.access("read_file", {"path": r"D:\Raphael\core-other\notes.txt"}) is None


def test_a_supplied_core_root_needs_no_package_path_resolution(tmp_path, monkeypatch):
    def unexpected(path):
        pytest.fail(f"Unexpected package path resolution: {path}")

    with monkeypatch.context() as patch:
        patch.setattr(Path, "resolve", unexpected)
        assert DataFloor(core_root=tmp_path).core_root == tmp_path


def test_access_resolves_each_root_once_per_check_and_resolves_paths_fresh(conn, tmp_path, monkeypatch):
    database = str(tmp_path / "state.sqlite")
    conn.execute("ATTACH DATABASE ? AS extra", (database,))
    env = {"USERPROFILE": str(tmp_path / "home"), "APPDATA": str(tmp_path / "roaming"),
           "LOCALAPPDATA": str(tmp_path / "local"), "RAPHAEL_DATA_DIR": str(tmp_path / "data"),
           "RAPHAEL_HOME": str(tmp_path / "alternate")}
    floor = DataFloor(conn, environ=env, core_root=str(tmp_path / "core"))
    roots = [*floor._roots(), env["APPDATA"], env["LOCALAPPDATA"], database, database + "-wal", database + "-shm"]
    command = "Get-Content " + ", ".join(f'"{tmp_path / f"report-{n}.txt"}"' for n in range(3))
    candidates = list(floor._paths(command))
    expected = Counter([*roots, *candidates])
    calls = Counter()
    resolved = floor.resolved

    def count(value, cwd=None):
        calls[value] += 1
        return resolved(value, cwd)

    monkeypatch.setattr(floor, "resolved", count)
    counts = []
    for _ in range(2):
        calls.clear()
        assert floor.access("local_exec", {"command": command}) is None
        counts.append(calls.copy())
    assert [sum(count.values()) for count in counts] == [sum(expected.values())] * 2
    assert counts == [expected, expected]


def test_access_refreshes_a_redirected_protected_root_between_checks(tmp_path):
    root = tmp_path / "configured"
    first = tmp_path / "first"
    second = tmp_path / "second"
    first.mkdir()
    second.mkdir()

    def link(target):
        if sys.platform == "win32":
            subprocess.run(["cmd", "/d", "/c", "mklink", "/J", str(root), str(target)],
                           check=True, capture_output=True)
        else:
            root.symlink_to(target, target_is_directory=True)

    link(first)
    floor = DataFloor(environ={"RAPHAEL_DATA_DIR": str(root), "HOME": str(tmp_path)}, core_root=tmp_path / "core")
    assert floor.protected(first / "settings.json")
    assert floor.access("write_file", {"path": str(first / "settings.json")}) == "write"
    assert floor.access("write_file", {"path": str(second / "settings.json")}) is None
    if sys.platform == "win32":
        root.rmdir()
    else:
        root.unlink()
    link(second)
    assert floor.protected(second / "settings.json")
    assert floor.access("write_file", {"path": str(second / "settings.json")}) == "write"
    assert floor.access("write_file", {"path": str(first / "settings.json")}) is None


@pytest.mark.parametrize('directory', ['Raphael', 'Raphael Dev'])
@pytest.mark.parametrize('appdata', [True, False])
def test_both_windows_data_directories_are_protected_even_without_appdata(directory, appdata):
    env = {'USERPROFILE':r'C:\Users\Owner'}
    if appdata:
        env['APPDATA'] = r'C:\Users\Owner\AppData\Roaming'
    guard = DataFloor(environ=env, core_root=r'D:\Core')
    path = rf'C:\Users\Owner\AppData\Roaming\{directory}\settings.json'
    assert guard.access('read_file', {'path':path}) is None
    assert guard.access('local_exec', {'command':f'Get-Content "{path}"'}) is None
    assert guard.access('write_file', {'path':path, 'content':'x'}) == 'write'


@pytest.mark.parametrize('key', ['RAPHAEL_DATA_DIR', 'RAPHAEL_HOME'])
def test_configured_data_directory_protects_more_than_the_database(key):
    guard = DataFloor(environ={key:r'D:\Custom Data'}, core_root=r'D:\Core')
    assert guard.access('read_file', {'path':r'D:\Custom Data\members\profile.json'}) is None
    assert guard.access('read_file', {'path':r'D:\Custom Data\raphael.db'}) == 'read'
    assert guard.access('write_file', {'path':r'D:\Custom Data\members\profile.json'}) == 'write'
    assert guard.access('read_file', {'path':r'D:\Custom Data Other\profile.json'}) is None


@pytest.mark.parametrize("command", [
    'python -c "import sqlite3; sqlite3.connect(\'C:/data/raphael.db\').execute(\'DELETE FROM members\')"',
    'Get-Content C:/data/raphael.db | Set-Content C:/elsewhere/copied.db',
    'cmd /c del C:/data/raphael.db',
])
def test_scripts_and_pipelines_cannot_hide_a_write(floor, command):
    assert floor.access("mcp:local/run", {"command": command}) == "write"


@pytest.mark.parametrize("arguments,access", [
    ({"tool_name": "Read", "tool_input": {"file_path": r"%APPDATA%\Raphael\credentials.json"}}, "read"),
    ({"command": ["powershell", "-Command", "Get-Content C:/data/raphael.db"]}, "read"),
    ({"command": ["cmd", "/c", "del C:/data/raphael.db"]}, "write"),
    ({"fileChanges": {"C:/data/raphael.db": {"type": "delete"}}}, "write"),
    ({"toolCall": {"kind": "read", "rawInput": {"path": "C:/data/raphael.db"}}}, "read"),
    ({"toolCall": {"kind": "edit", "rawInput": {"path": "C:/data/raphael.db"}}}, "write"),
    ({"command": "Get-Content C:/data/raphael.db $(Set-Content C:/data/raphael.db hacked)"}, "write"),
])
def test_native_cli_permission_payloads_obey_the_same_floor(floor, arguments, access):
    assert floor.access("cli_permission", arguments) == access


@pytest.mark.parametrize("tool,arguments", [
    ("mcp:owner_files/grep", {"pattern": "raphael.db", "path": r"D:\Reports"}),
    ("mcp:owner_files/grep", {"pattern": r"C:\\Users\\Owner\\.raphael", "path": r"D:\Reports", "glob": "raphael.db*"}),
    ("mcp:owner_files/glob", {"pattern": "**/raphael.db", "path": r"D:\Reports"}),
    ("cli_permission", {"tool_name": "Grep", "tool_input": {"pattern": "raphael.db", "path": r"D:\Reports"}}),
    ("cli_permission", {"tool_name": "Glob", "tool_input": {"pattern": "**/raphael.db-wal", "path": r"D:\Reports"}}),
])
def test_a_searchs_pattern_says_what_it_looks_for_not_where(floor, tool, arguments):
    assert floor.access(tool, arguments) is None


@pytest.mark.parametrize("tool,arguments,access", [
    ("mcp:owner_files/grep", {"pattern": "token", "path": r"%APPDATA%\Raphael"}, None),
    ("mcp:owner_files/glob", {"pattern": "*", "path": r"C:\Users\Owner\.raphael"}, None),
    ("mcp:owner_files/glob", {"pattern": r"C:\Users\Owner\AppData\Roaming\Raphael\**", "path": r"D:\Reports"}, None),
    ("mcp:owner_files/grep", {"pattern": "token", "path": r"%APPDATA%\Raphael\raphael.db"}, "write"),
    ("cli_permission", {"tool_name": "Grep", "tool_input": {"pattern": "token", "path": r"%APPDATA%\Raphael"}}, "write"),
    ("cli_permission", {"tool_name": "Grep", "tool_input": {"pattern": "token", "path": r"C:\elsewhere\raphael.db"}}, "write"),
])
def test_only_raphaels_own_search_reaches_its_folders_and_it_passes_over_the_database(floor, tool, arguments, access):
    assert floor.access(tool, arguments) == access


def test_quoted_paths_with_spaces_protect_the_actual_database_even_with_another_filename(tmp_path):
    import sqlite3
    folder = tmp_path / "Data With Spaces"
    folder.mkdir()
    path = folder / "state.sqlite"
    with sqlite3.connect(path) as conn:
        guard = DataFloor(conn, environ={}, core_root=tmp_path / "unrelated")
        assert guard.access("local_exec", {"command": f'Set-Content "{path}" hacked'}) == "write"
        assert guard.access("local_exec", {"command": f'Get-Content "{path}"'}) == "read"


def test_the_actual_app_database_protects_its_configured_data_directory(tmp_path):
    import sqlite3
    folder = tmp_path / 'Configured Data'
    folder.mkdir()
    with sqlite3.connect(folder / 'raphael.db') as conn:
        guard = DataFloor(conn, environ={}, core_root=tmp_path / 'unrelated')
        path = str(folder / 'settings.json')
        assert guard.access('read_file', {'path':path}) is None
        assert guard.access('read_file', {'path':str(folder / 'raphael.db')}) == 'read'
        assert guard.access('write_file', {'path':path, 'content':'x'}) == 'write'


@pytest.mark.parametrize("mode", ["ask", "plan", "direct", "bypass"])
async def test_writes_never_reach_the_hub_even_with_exact_approval(conn, mode):
    SettingsStore(conn).set("action_mode", mode)
    hub = FakeHub(run="T0")
    gate = ToolGate(hub, conn=conn)
    action = Action("mcp:s/run", {"command": 'Set-Content "C:/data/raphael.db" hacked'})
    approval = approval_for(action)
    with pytest.raises(NotApproved):
        gate.check(action, approval)
    result = await gate.call_plugin(action.tool, action.args, approval=approval)
    assert not result.ok and result.kind == "protected_data"
    assert "management tools" in result.text
    assert not hub.calls


@pytest.mark.parametrize("mode", ["ask", "plan", "direct", "bypass"])
async def test_read_consent_is_single_use_in_every_mode(conn, mode):
    SettingsStore(conn).set("action_mode", mode)
    hub = FakeHub(read_file="T0")
    gate = ToolGate(hub, conn=conn)
    action = Action("mcp:s/read_file", {"path": "C:/data/raphael.db"})
    assert gate.tier(action.tool, action.args) == Tier.T3
    assert gate.needs_confirmation(action.tool, action.args)
    assert not gate.waived(action)
    with pytest.raises(NotApproved):
        gate.check(action, None)
    yes = approval_for(action, Tier.T3)
    assert (await gate.call_plugin(action.tool, action.args, approval=yes, action=action)).ok
    assert not (await gate.call_plugin(action.tool, action.args, approval=yes, action=action)).ok
    assert not (await gate.call_plugin(action.tool, action.args)).ok
    assert len(hub.calls) == 1


_DATA = r"C:\Users\Owner\AppData\Roaming\Raphael Dev"
_ATTACHED = _DATA + r"\attachments\0123456789abcdef0123456789abcdef.html"


@pytest.mark.parametrize("command", [
    f"Get-Content -LiteralPath '{_ATTACHED}' -Raw",
    f"$p='{_ATTACHED}'; if (Test-Path -LiteralPath $p) {{ Get-Content -LiteralPath $p -Raw -Encoding UTF8 }} else {{ 'TEMPLATE_NOT_FOUND' }}",
    f"Get-Item '{_ATTACHED}'; Get-ChildItem 'D:/bots' -Filter '*japanese*' | Select-Object Name,LastWriteTime; "
    "Get-Process | Where-Object {$_.MainWindowTitle -match 'NHK'} | Select-Object Id,ProcessName",
])
def test_a_member_reads_the_files_the_owner_attached_in_its_conversation(floor, command):
    assert floor.access("local__local_exec", {"command": command}) is None
    assert floor.access("read_file", {"path": _ATTACHED}) is None


def test_a_member_reads_an_attachment_of_any_conversation_by_its_path(conn):
    floor = DataFloor(conn, environ={"APPDATA": r"C:\Users\Owner\AppData\Roaming", "USERPROFILE": r"C:\Users\Owner"},
                      core_root=r"D:\Raphael\core")
    attached = r"C:\Users\Owner\AppData\Roaming\Raphael\attachments\0123456789abcdef0123456789abcdef.html"
    assert floor.access("read_file", {"path": attached}) is None
    assert floor.access("local__local_exec", {"command": f"python D:\\tools\\fill.py '{attached}'"}) is None
    assert floor.access("write_file", {"path": attached, "content": "x"}) == "write"


@pytest.mark.parametrize("command", [
    f"Set-Content '{_ATTACHED}' hacked",
    f"Get-Content '{_ATTACHED}' > 'D:/copy.html'",
    f"Remove-Item '{_ATTACHED}'",
    f"rm '{_ATTACHED}'",
    f"[IO.File]::WriteAllText('{_ATTACHED}', 'x')",
])
def test_an_attachment_is_still_not_written_by_a_command(floor, command):
    assert floor.access("local__local_exec", {"command": command}) == "write"
    assert floor.access("write_file", {"path": _ATTACHED, "content": "x"}) == "write"


def test_a_folder_cut_at_a_space_is_no_hit_when_the_quoted_path_is_judged_whole(floor):
    library = r"C:\Users\Owner\AppData\Local\Raphael Dev\shared\skills\deck\build.py"
    assert floor.access("local__local_exec", {"command": f'python "{library}"'}) is None
    assert floor.access("local__local_exec", {"command": f'Remove-Item "{_LOCAL}"; Write-Output "{library}"'}) == "write"
    assert floor.access("local__local_exec", {"command": f"python -c \"import os; os.remove(r'{_LOCAL}\\shared\\USER.md')\""}) == "write"


@pytest.mark.parametrize("command", [
    f"python D:\\tools\\fill.py '{_ATTACHED}'",
    f"python -c \"print(open(r'{_ATTACHED}', encoding='utf-8').read()[:200])\"",
    f"node D:\\tools\\read.js \"{_ATTACHED}\"",
])
def test_a_program_given_an_attachment_goes_through_the_usual_approval(floor, command):
    assert floor.access("local__local_exec", {"command": command}) is None


_LOCAL = r"C:\Users\Owner\AppData\Local\Raphael"


@pytest.mark.parametrize("path", [
    _LOCAL + r"\shared\skills", _LOCAL + r"\shared\skills\fill-pdf\scripts\fill.py",
    _LOCAL + r"\members\3\skills\notes\SKILL.md", r"C:\Users\Owner\AppData\Local\Raphael Dev\shared\skills\deck\build.py",
])
def test_the_skill_library_is_the_members_own_material(floor, path):
    assert floor.access("local__local_exec", {"command": f'python "{path}"'}) is None
    assert floor.access("local__local_exec", {"command": f'Get-Content "{path}"'}) is None
    assert floor.access("read_file", {"path": path}) is None
    assert floor.access("grep", {"pattern": "def main", "path": path}) is None
    assert floor.access("write_file", {"path": path, "content": "x"}) is None


@pytest.mark.parametrize("path", [
    _LOCAL + r"\shared\USER.md", _LOCAL + r"\members\3\MEMORY.md", _LOCAL + r"\members\3\skills-old\a.md", _LOCAL + r"\members\3\state\skills.json",
    _LOCAL + r"\shared\skills\..\USER.md", _LOCAL + r"\shared\skills\deck\.raphael-commands\build.md",
    _LOCAL + r"\shared\skills\deck\raphael.db", _LOCAL + r"\browser\Default\Cookies", _LOCAL,
])
def test_the_rest_of_the_data_folder_stays_protected_beside_the_skill_library(floor, path):
    assert floor.access("local__local_exec", {"command": f'python "{path}"'}) == "write"
    secret = path.endswith(("raphael.db", "Cookies"))
    assert floor.access("read_file", {"path": path}) == ("read" if secret else None)


@pytest.mark.parametrize("path", [
    _DATA + r"\raphael.db", _DATA + r"\vault.json", _DATA + r"\settings.json", _DATA + r"\.env",
    _DATA + r"\attachments", _DATA + r"\attachments\0123456789abcdef0123456789abcdef.html.json",
    _DATA + r"\attachments\notes.html", _DATA + r"\attachments\sub\0123456789abcdef0123456789abcdef.html",
    r"C:\Users\Owner\AppData\Roaming\Other\attachments\0123456789abcdef0123456789abcdef.html\..\..\Raphael\raphael.db",
])
def test_credentials_and_the_rest_of_the_data_folder_stay_protected_beside_attachments(floor, path):
    read = "read" if path.endswith(("raphael.db", "vault.json", ".env")) else None
    assert floor.access("read_file", {"path": path}) == read
    assert floor.access("local__local_exec", {"command": f"Get-Content '{path}'"}) == read
    assert floor.access("local__local_exec", {"command": f"Get-Content '{_ATTACHED}'; Get-Content '{path}'"}) == read
    assert floor.access("local__local_exec", {"command": f"$p='{path}'; if ($p) {{ Get-Content $p }}"}) == "write"


@pytest.mark.skipif(sys.platform != "darwin", reason="the Mac's own folders")
@pytest.mark.parametrize("command", [
    "echo x > ~/Library/Application\\ Support/Raphael/device.json",
    "rm -rf '/Users/someone/Library/Application Support/Raphael Dev/memory'",
    "sqlite3 ~/Library/Application\\ Support/Raphael/raphael.db 'delete from tasks'",
])
def test_the_mac_data_folder_of_either_build_is_protected(command):
    floor = DataFloor(environ={"HOME": "/Users/someone"})
    assert floor.access("local_exec", {"command": command}) == "write"


@pytest.mark.skipif(sys.platform != "darwin", reason="a Mac has no drive letters")
def test_a_drive_path_is_never_a_folder_of_raphael_on_a_mac(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    floor = DataFloor(environ={"HOME": "/Users/someone"}, core_root=tmp_path)
    assert floor.access("local_exec", {"command": "Get-Content C:\\app\\.env"}) is None


@pytest.mark.parametrize("command", [
    r'$env:PYTHONPATH = (Resolve-Path src).Path; & .\.venv\Scripts\python.exe -c "import raphael_core"',
    r"$env:PYTHONPATH = 'C:\Users\owner\projects\app\core\src'; python -m pytest tests",
    r"$env:PYTHONPATH = 'C:\Users\owner\projects\app\core\src'; Set-Content $env:pythonpath\output.txt ok",
])
def test_a_command_assigning_pythonpath_does_not_write_the_inherited_core_folder(floor, command):
    floor.environ["PYTHONPATH"] = r"D:\Raphael\core\src"
    assert floor.access("local_exec", {"command": command}) is None


def test_environment_assignments_take_effect_in_order_without_hiding_data_writes(floor):
    floor.environ["ROOT"] = r"C:\Users\owner\Downloads"
    assert floor.expand(r"$env:ROOT; $env:ROOT='D:\reports'; $env:root\log") == (
        r"C:\Users\owner\Downloads; $env:ROOT='D:\reports'; D:\reports\log")
    for command in (r"Set-Content $env:APPDATA\Raphael\settings.json x",
                    r"Set-Content $env:APPDATA\Raphael\settings.json x; $env:APPDATA='D:\reports'",
                    r"$env:ROOT=$env:APPDATA; Set-Content $env:ROOT\Raphael\settings.json x",
                    r"$env:ROOT='D:\Raphael'; Set-Content $env:ROOT\core\a.py x"):
        assert floor.access("local_exec", {"command": command}) == "write", command


JOBS = (r"$j='C:\Users\owner\AppData\Local\Raphael\members\x\.raphael-jobs'; "
        "Get-ChildItem $j -Recurse -File | Sort-Object LastWriteTime -Descending | "
        "Select-Object -First 20 @{n='File';e={$_.Name}},Length,LastWriteTime | Format-Table")


@pytest.mark.parametrize("step", [
    "Select-Object @{Name='File';Expression={$_.Name}}", "Where-Object { $_.Length -gt 10 }",
    "Sort-Object @{expression={$_.LastWriteTime};descending=$true}",
    "ForEach-Object { $_.LastWriteTime.ToString('yyyy-MM-dd') }",
    "ForEach-Object { '{0} ({1})' -f $_.Name, $_.Length }", "Format-Table @{n='File';e={$_.Name}}",
    "Format-List @{n='File';e={$_.Name}}", "Group-Object { $_.Extension }", "Measure-Object { $_.Length }",
])
def test_calculated_properties_and_formatting_blocks_are_reads(floor, step):
    assert floor.access("local_exec", {"command": JOBS}) is None
    assert floor.access("local_exec", {"command": JOBS.split(" | ")[0] + " | " + step}) is None
    assert floor.access("local_exec", {"command": r"Get-Item $env:APPDATA\Raphael\raphael.db | " + step}) == "read"


@pytest.mark.parametrize("write", [
    "Set-Content $j x", "Out-File $j", "$_.Name > $j", "Remove-Item $j", "New-Item $j",
    "Copy-Item a $j", "Move-Item a $j", "[IO.File]::WriteAllText($j,'x')", "$_.Delete()",
    "unknown-command $j", "$_.Name; Set-Content $j x", '"$(Set-Content $j x)"',
])
def test_a_calculated_property_cannot_hide_a_write_to_raphael(floor, write):
    assert floor.access("local_exec", {"command": JOBS.replace("$_.Name", write)}) == "write"


def test_foreach_object_cannot_invoke_a_mutating_method_on_raphaels_files(floor):
    for block in ("Delete", "-MemberName Delete", "{ $_.Delete() }", "{ $_.Name } -End { Remove-Item $j }"):
        command = JOBS.split(" | ")[0] + " | ForEach-Object " + block
        assert floor.access("local_exec", {"command": command}) == "write"
