import json
import os
import sys

import pytest

from raphael_core.agent.cli.discovery import CliBrains
from raphael_core.agent.cli.drivers import Driver
from raphael_core.brain.settings import SettingsStore

from .test_cli_recovery import recovery_rig


def chosen(conn, tmp_path, member=5):
    project = tmp_path / "Repo"
    project.mkdir()
    settings = SettingsStore(conn)
    settings.set("project_folders", [str(project)])
    settings.set("member_work_folder", {str(member): str(project)})
    return settings, project


def test_the_brains_name_the_chosen_project_only_while_it_is_there(conn, tmp_path):
    settings, project = chosen(conn, tmp_path)
    brains = CliBrains(home=tmp_path, environ={}, settings=settings)
    assert brains.work_folder(5) == str(project)
    assert brains.work_folder(6) is None
    project.rmdir()
    assert brains.work_folder(5) is None
    assert CliBrains(home=tmp_path, environ={}).work_folder(5) is None


@pytest.mark.parametrize("brain", ["claude", "codex", "gemini", "cursor", "copilot"])
async def test_a_loop_hands_the_chosen_project_to_the_cli_and_keeps_its_private_workspace(monkeypatch, tmp_path, conn, brain):
    from raphael_core.agent.cli.drivers import Event

    async def play(loop, attempt):
        yield Event("final", "Done.")

    settings, project = chosen(conn, tmp_path)
    rig = recovery_rig(monkeypatch, tmp_path, play, brain=brain)
    rig.loop.brains.work_folder = CliBrains(home=tmp_path, environ={}, settings=settings).work_folder
    await rig.loop.run()
    assert rig.calls[0]["project"] == str(project)
    assert rig.calls[0]["cwd"] != str(project) and str(tmp_path) in rig.calls[0]["cwd"]
    rig = recovery_rig(monkeypatch, tmp_path, play, brain=brain, member_id=6)
    rig.loop.brains.work_folder = CliBrains(home=tmp_path, environ={}, settings=settings).work_folder
    await rig.loop.run()
    assert "project" not in rig.calls[0]


@pytest.mark.parametrize("brain", ["claude", "codex", "gemini", "cursor", "copilot"])
async def test_a_command_never_starts_in_the_folder_the_cli_program_itself_runs_in(monkeypatch, tmp_path, brain):
    from raphael_core.agent.cli.drivers import Event
    chosen_folder = str(tmp_path / "Repo")

    async def play(loop, attempt):
        own = rig.calls[0]["cwd"]
        await loop._tool("1", "local__local_exec", {"command": "ls", "cwd": own})
        await loop._tool("2", "local__local_exec", {"command": "pwd", "cwd": os.path.join(own, "home", "workspace")})
        await loop._tool("3", "use_tool", {"name": "local__local_exec", "arguments": {"command": "date", "cwd": own}})
        await loop._tool("4", "local__local_exec", {"command": "ls", "cwd": chosen_folder})
        await loop._tool("5", "local__local_exec", {"command": f"ls {own}", "cwd": own + "-other"})
        yield Event("final", "Done.")

    rig = recovery_rig(monkeypatch, tmp_path, play, brain=brain)
    await rig.loop.run()
    own = rig.calls[0]["cwd"]
    assert [arguments for _, arguments in rig.effects] == [
        {"command": "ls"}, {"command": "pwd"}, {"name": "local__local_exec", "arguments": {"command": "date"}},
        {"command": "ls", "cwd": chosen_folder}, {"command": f"ls {own}", "cwd": own + "-other"}]


CLAUDE = '''import json, os, sys
open(sys.argv[1], "w").write(json.dumps({"cwd": os.getcwd(), "command": sys.argv[2:]}))
json.loads(sys.stdin.readline())
print(json.dumps({"type": "result", "subtype": "success", "is_error": False, "result": "ok"}), flush=True)
'''

CODEX = '''import json, os, sys
from pathlib import Path
def send(value): print(json.dumps(value), flush=True)
record = {"cwd": os.getcwd()}
for line in sys.stdin:
    msg = json.loads(line)
    if msg.get("method") == "initialize": send({"id": msg["id"], "result": {}})
    elif msg.get("method") == "thread/start":
        record["thread"] = msg["params"]
        send({"id": msg["id"], "result": {"thread": {"id": "t"}}})
    elif msg.get("method") == "turn/start":
        Path(sys.argv[1]).write_text(json.dumps(record), encoding="utf-8")
        send({"method": "item/completed", "params": {"item": {"type": "agentMessage", "text": "Done"}}})
        send({"method": "turn/completed", "params": {"turn": {"status": "completed"}}})
        break
'''

ANTIGRAVITY = '''import json, os, sys
open(sys.argv[1], "w").write(json.dumps({"cwd": os.getcwd(), "command": sys.argv[2:]}))
sys.stdin.readline()
'''

CURSOR = '''import json, os, sys
from pathlib import Path
args = sys.argv[2:]
workspace = Path(args[args.index("--workspace") + 1])
Path(sys.argv[1]).write_text(json.dumps({"cwd": os.getcwd(), "agents": (workspace / "AGENTS.md").read_text(encoding="utf-8")}),
                             encoding="utf-8")
print(json.dumps({"type": "result", "subtype": "success", "is_error": False, "result": "ok", "session_id": "s"}), flush=True)
'''

COPILOT = '''import json, os, sys
from pathlib import Path
def send(value): print(json.dumps(value), flush=True)
for line in sys.stdin:
    msg = json.loads(line)
    if msg.get("method") == "initialize": send({"jsonrpc": "2.0", "id": msg["id"], "result": {"protocolVersion": 1}})
    elif msg.get("method") == "session/new": send({"jsonrpc": "2.0", "id": msg["id"], "result": {"sessionId": "s"}})
    elif msg.get("method") == "session/prompt":
        Path(sys.argv[1]).write_text(json.dumps({"cwd": os.getcwd(), "home": os.environ.get("COPILOT_HOME"),
                                                 "agents": Path("AGENTS.md").read_text(encoding="utf-8")}), encoding="utf-8")
        send({"jsonrpc": "2.0", "id": msg["id"], "result": {"stopReason": "end_turn"}})
        break
'''


def folders(tmp_path):
    project, private = tmp_path / "Repo", tmp_path / "private"
    project.mkdir()
    private.mkdir()
    return project, private


async def run(driver, private, project=None):
    options = {"project": str(project)} if project else {}
    return [event async for event in driver.run(user="hi", system="persona", endpoint="http://127.0.0.1:1/mcp", token="t",
                                                permission=None, cwd=str(private), **options)]


async def test_claude_code_is_started_in_the_project(tmp_path):
    project, private = folders(tmp_path)
    record, script = tmp_path / "record.json", tmp_path / "claude.py"
    script.write_text(CLAUDE, encoding="utf-8")
    await run(Driver("claude", [sys.executable, str(script), str(record)]), private, project)
    assert json.loads(record.read_text(encoding="utf-8"))["cwd"] == str(project)
    assert list(project.iterdir()) == []
    await run(Driver("claude", [sys.executable, str(script), str(record)]), private)
    assert json.loads(record.read_text(encoding="utf-8"))["cwd"] == str(private)


async def test_codex_tells_its_thread_the_project_while_it_runs_in_its_private_workspace(tmp_path):
    project, private = folders(tmp_path)
    record, script = tmp_path / "record.json", tmp_path / "codex.py"
    script.write_text(CODEX, encoding="utf-8")
    driver = Driver("codex", [sys.executable, str(script), str(record)], environ={"USERPROFILE": str(tmp_path), "HOME": str(tmp_path)}, home=tmp_path)
    events = await run(driver, private, project)
    assert events[-1].kind == "final"
    seen = json.loads(record.read_text(encoding="utf-8"))
    assert seen["thread"]["cwd"] == str(project) and seen["cwd"] != str(project)
    assert seen["thread"]["sandbox"] == "read-only"
    assert list(project.iterdir()) == []


async def test_antigravity_is_started_in_the_project_with_its_private_folder_beside_the_workspace(tmp_path):
    project, private = folders(tmp_path)
    record, script = tmp_path / "record.json", tmp_path / "agy.py"
    script.write_text(ANTIGRAVITY, encoding="utf-8")
    await run(Driver("gemini", [sys.executable, str(script), str(record)]), private, project)
    seen = json.loads(record.read_text(encoding="utf-8"))
    assert seen["cwd"] == str(project)
    assert f"--gemini_dir={private / 'home' / '.gemini'}" in seen["command"]
    assert (private / "home" / ".gemini" / "GEMINI.md").is_file() and list(project.iterdir()) == []


async def test_cursor_is_told_the_project_while_it_runs_in_its_private_workspace(tmp_path):
    project, private = folders(tmp_path)
    record, script = tmp_path / "record.json", tmp_path / "cursor.py"
    script.write_text(CURSOR, encoding="utf-8")
    events = await run(Driver("cursor", [sys.executable, str(script), str(record)]), private, project)
    assert events[-1].kind == "final"
    seen = json.loads(record.read_text(encoding="utf-8"))
    assert seen["cwd"] == str(private / "workspace")
    assert seen["agents"].startswith("persona") and str(project) in seen["agents"]
    assert list(project.iterdir()) == []
    await run(Driver("cursor", [sys.executable, str(script), str(record)]), private)
    assert json.loads(record.read_text(encoding="utf-8"))["agents"] == "persona"


async def test_copilot_is_told_the_project_while_it_runs_in_its_private_workspace(tmp_path):
    project, private = folders(tmp_path)
    record, script = tmp_path / "record.json", tmp_path / "copilot.py"
    script.write_text(COPILOT, encoding="utf-8")
    events = await run(Driver("copilot", [sys.executable, str(script), str(record)]), private, project)
    assert events[-1].kind == "final"
    seen = json.loads(record.read_text(encoding="utf-8"))
    assert seen["cwd"] == str(private / "workspace") and seen["home"] == str(private / "home")
    assert seen["agents"].startswith("persona") and str(project) in seen["agents"]
    assert list(project.iterdir()) == []
    await run(Driver("copilot", [sys.executable, str(script), str(record)]), private)
    assert json.loads(record.read_text(encoding="utf-8"))["agents"] == "persona"
