import json
import os
import sys
from pathlib import Path

import pytest

from raphael_core.agent.cli.drivers import Driver


async def test_codex_disables_native_skills_and_starts_with_text_only(tmp_path):
    record = tmp_path / "record.json"
    script = tmp_path / "cli.py"
    script.write_text('''import json, sys
from pathlib import Path
args = sys.argv[2:]
options = dict(item.split("=", 1) for item in args[3::2])
assert "skills.config" not in options and options["features.skip_host_skill_discovery"] == "true"
def send(value): print(json.dumps(value), flush=True)
for line in sys.stdin:
    msg = json.loads(line)
    if msg.get("method") == "initialize": send({"id":msg["id"], "result":{}})
    elif msg.get("method") == "thread/start": send({"id":msg["id"], "result":{"thread":{"id":"synthetic"}}})
    elif msg.get("method") == "turn/start":
        Path(sys.argv[1]).write_text(json.dumps({"include": options["skills.include_instructions"],
            "input": msg["params"]["input"]}))
        send({"method":"item/completed", "params":{"item":{"type":"agentMessage", "text":"Done"}}})
        send({"method":"turn/completed", "params":{"turn":{"status":"completed"}}})
        break
''', encoding="utf-8")
    environment = {**os.environ, "CODEX_HOME": str(tmp_path / "empty-codex"), "HOME": str(tmp_path), "USERPROFILE": str(tmp_path)}
    (tmp_path / "workspace").mkdir()
    driver = Driver("codex", [sys.executable, str(script), str(record)], home=tmp_path, environ=environment)
    events = [event async for event in driver.run(user="Plan the week", system="Use only MCP actions", endpoint="http://127.0.0.1:1/mcp",
        token="synthetic", permission=None, cwd=str(tmp_path / "workspace"))]
    assert events[-1].kind == "final", events
    result = json.loads(record.read_text())
    assert result["include"] == "false"
    assert result["input"] == [{"type": "text", "text": "Plan the week"}]

async def test_claude_skill_turn_does_not_set_auth_environment_or_read_credentials(tmp_path, monkeypatch):
    script = tmp_path / "claude.py"
    script.write_text('''import json, os, sys
args = sys.argv[1:]
assert "--plugin-dir" not in args and "--disable-slash-commands" in args
assert args[args.index("--setting-sources") + 1] == args[args.index("--tools") + 1] == ""
assert json.loads(args[args.index("--settings") + 1])["disableAllHooks"] is True
assert args[args.index("--allowedTools") + 1] == "mcp__raphael__*"
assert "CLAUDE_CONFIG_DIR" not in os.environ
assert "CLAUDE_CODE_OAUTH_TOKEN" not in os.environ
assert os.environ["HOME"] == os.environ["USERPROFILE"] == os.getcwd()
for line in sys.stdin:
    print(json.dumps({"type": "result", "subtype": "success", "result": "Normal login"}), flush=True)
    break
''', encoding="utf-8")
    read_text = Path.read_text

    def refuse_credentials(path, *args, **kwargs):
        if path.name in (".credentials.json", "credentials.json"):
            pytest.fail("Claude credentials must be managed only by the CLI")
        return read_text(path, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", refuse_credentials)
    environment = {key: value for key, value in os.environ.items()
                   if key not in ("CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN")}
    environment["HOME"] = environment["USERPROFILE"] = str(tmp_path)
    driver = Driver("claude", [sys.executable, str(script)], home=tmp_path, environ=environment)
    events = [event async for event in driver.run(user="Use assigned skill", system="Use only MCP actions",
        endpoint="http://127.0.0.1:1/mcp", token="synthetic", permission=None, cwd=str(tmp_path))]
    assert events[-1].kind == "final" and events[-1].text == "Normal login", events
    assert not (tmp_path / ".raphael/claude-brains").exists()
