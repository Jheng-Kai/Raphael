import os
import subprocess
import sys
import asyncio
import json
import tomllib

import pytest
from cli_signin_kit import calls, command as signed_cli
from raphael_core.agent.cli.codex_server import file_login
from raphael_core.agent.cli.signin import Login, run_login

from raphael_core.agent.cli.discovery import CliBrains, cli_available, resolve_command


def test_codex_reads_a_skill_list_as_a_toml_sequence_of_tables():
    from raphael_core.agent.cli.drivers import toml_value
    paths = [r"C:\Users\owner\AppData\Roaming\Raphael Dev\技能\write\SKILL.md", 'D:\\a "quoted" skill\\SKILL.md']
    value = toml_value([{"path": path, "enabled": True} for path in paths])
    assert tomllib.loads(f"value = {value}")["value"] == [{"path": path, "enabled": True} for path in paths]
    assert toml_value(["deferred", "code_mode"]) == '["deferred", "code_mode"]'
    assert (toml_value(False), toml_value(0), toml_value("catalog")) == ("false", "0", '"catalog"')


def test_a_cli_brain_edits_the_memory_by_the_fields_an_api_brain_is_given():
    from raphael_core.agent.answers import reply_schema
    from raphael_core.memory.growth import DEFINITIONS
    item = reply_schema(memory=True, plain=True)["properties"]["memory"]["items"]["properties"]
    tool = DEFINITIONS["memory_update"]["parameters"]["properties"]
    assert tool["target"]["enum"] == item["target"]["enum"]
    assert tool["operations"]["items"]["properties"]["action"]["enum"] == item["action"]["enum"]
    assert {"content", "old_text"} <= set(tool["operations"]["items"]["properties"]) & set(item)


async def test_claude_memory_uses_structured_output_without_an_unregistered_permission_tool(tmp_path):
    from raphael_core.agent.cli.drivers import Driver

    script = tmp_path / "memory_protocol.py"
    script.write_text('''import json, sys
schema = json.loads(sys.argv[sys.argv.index("--json-schema") + 1])
assert schema["required"] == ["actions"]
assert sys.argv[sys.argv.index("--setting-sources") + 1] == ""
assert "--disable-slash-commands" in sys.argv
assert "--permission-prompt-tool" not in sys.argv
json.loads(sys.stdin.readline())
print(json.dumps({"type": "result", "subtype": "success", "result": "",
                  "structured_output": {"actions": []}}), flush=True)
''', encoding="utf-8")
    schema = {"type": "object", "required": ["actions"], "properties": {"actions": {"type": "array"}}}
    driver = Driver("claude", [sys.executable, str(script)])
    events = [event async for event in driver.run(user="Synthetic owner turns", system="Capture memory",
        endpoint="http://127.0.0.1:1/mcp", token="ephemeral", permission=None, structured=schema)]
    assert events[-1].kind == "final" and json.loads(events[-1].text) == {"actions": []}


async def test_claude_listener_budget_allows_the_structured_result_turn(tmp_path):
    from raphael_core.agent.cli.drivers import Driver
    script = tmp_path / 'listener_protocol.py'
    script.write_text('''import json, sys
schema = json.loads(sys.argv[sys.argv.index('--json-schema') + 1])
assert schema['required'] == ['speak', 'urgency']
budget = int(sys.argv[sys.argv.index('--max-turns') + 1])
json.loads(sys.stdin.readline())
if budget < 2:
    print(json.dumps({'type':'result','subtype':'error_max_turns','is_error':True,'result':'Reached max turns'}), flush=True)
else:
    print(json.dumps({'type':'result','subtype':'success','result':'',
                      'structured_output':{'speak':True,'urgency':0.8}}), flush=True)
''', encoding='utf-8')
    schema = {'type':'object','required':['speak','urgency'],'properties':{'speak':{'type':'boolean'},'urgency':{'type':'number'}}}
    for budget in [1,3]:
        driver = Driver('claude',[sys.executable,str(script),'--max-turns',str(budget)])
        events = [event async for event in driver.run(user='Synthetic room',system='Listen',
            endpoint='http://127.0.0.1:1/mcp',token='ephemeral',permission=None,structured=schema)]
        assert events[-1].kind == ('error' if budget == 1 else 'final')
        if budget > 1:
            assert json.loads(events[-1].text) == {'speak':True,'urgency':.8}


async def test_claude_early_exit_keeps_stderr_private_and_logs_failure_kind(tmp_path, caplog):
    from raphael_core.agent.cli.drivers import Driver
    script = tmp_path / "missing_resume.py"
    script.write_text('''import sys
sys.stdin.readline()
print("No conversation found with session ID: missing", file=sys.stderr, flush=True)
print("Authorization: Bearer synthetic-private-credential", file=sys.stderr, flush=True)
sys.exit(1)
''', encoding="utf-8")
    driver = Driver("claude", [sys.executable, str(script)])
    events = [event async for event in driver.run(user="Synthetic question", system="Synthetic persona",
        endpoint="http://127.0.0.1:1/mcp", token="synthetic-private-credential", permission=None, session="missing")]
    error = events[-1]
    assert error.kind == "error" and error.text == "cli_stopped"
    assert "No conversation found with session ID" in error.data["detail"]
    assert "No conversation found with session ID" not in caplog.text
    assert "cli_stopped" in caplog.text
    assert "synthetic-private-credential" not in caplog.text + json.dumps(error.data)


async def test_codex_discovery_uses_the_app_server_even_when_the_file_is_unreadable(tmp_path, monkeypatch):
    monkeypatch.setattr("raphael_core.agent.cli.discovery.VERSION_CHECK_S", 60)
    home = tmp_path / "home"
    (home / ".codex").mkdir(parents=True)
    (home / ".codex" / "auth.json").write_text("not readable JSON", encoding="utf-8")
    brains = CliBrains(home=home, environ={}, commands={"codex": signed_cli(tmp_path, "codex")})
    result = await brains.list()
    codex = next(cli for cli in result["clis"] if cli["id"] == "codex")
    assert codex["installed"] and codex["logged_in"]
    assert codex["version"] == "synthetic 1.0"
    assert all(not cli["installed"] for cli in result["clis"] if cli["id"] != "codex")
    await brains.aclose()


def test_npm_shims_are_unwrapped_without_shell(tmp_path):
    entry = tmp_path / "node_modules" / "pkg" / "bin" / "cli.js"
    entry.parent.mkdir(parents=True)
    entry.write_text("", encoding="utf-8")
    node = tmp_path / "node.exe"
    node.touch()
    shim = tmp_path / "codex.cmd"
    shim.write_text('@"%~dp0\\node.exe" "%~dp0\\node_modules\\pkg\\bin\\cli.js" %*', encoding="utf-8")
    assert resolve_command(shim, {}) == [str(node), str(entry)]


def test_unknown_shim_fails_closed(tmp_path):
    shim = tmp_path / "codex.cmd"
    shim.write_text("echo unsafe & something", encoding="utf-8")
    with pytest.raises(ValueError):
        resolve_command(shim, {})


async def test_codex_child_is_isolated_and_borrows_only_nonrefreshable_login(tmp_path):
    from pathlib import Path
    from raphael_core.agent.cli.drivers import Driver

    owner = tmp_path / ".codex"
    owner.mkdir()
    credentials = owner / "auth.json"
    original = json.dumps({"auth_mode": "chatgpt", "OPENAI_API_KEY": "private-key",
        "tokens": {"id_token": "synthetic-id", "access_token": "synthetic-access",
                   "refresh_token": "owner-refresh", "account_id": "account"}, "last_refresh": "2020-01-01T00:00:00Z"})
    credentials.write_text(original, encoding="utf-8")
    (owner / "config.toml").write_text('[mcp_servers.personal]\ncommand="private-plugin"', encoding="utf-8")
    (owner / "AGENTS.md").write_text("private-instructions", encoding="utf-8")
    record = tmp_path / "record.json"
    script = tmp_path / "isolated.py"
    script.write_text('''import json, os, sys
from pathlib import Path
def send(value): print(json.dumps(value), flush=True)
record = {"command": sys.argv[2:], "environment": dict(os.environ), "cwd": os.getcwd()}
home = Path(os.environ["CODEX_HOME"])
assert not (home / "auth.json").exists()
record["home_files"] = sorted(p.name for p in home.iterdir())
for line in sys.stdin:
    msg = json.loads(line)
    if msg.get("method") == "initialize": send({"id":msg["id"], "result":{}})
    elif msg.get("method") == "account/login/start":
        record["auth"] = msg["params"]
        send({"id":msg["id"], "result":{}})
    elif msg.get("method") in ("thread/start", "thread/resume"):
        record["thread"] = msg
        send({"id":msg["id"], "result":{"thread":{"id":"isolated-thread"}}})
    elif msg.get("method") == "turn/start":
        Path(sys.argv[1]).write_text(json.dumps(record), encoding="utf-8")
        send({"method":"item/completed", "params":{"item":{"type":"agentMessage", "text":"Done"}}})
        send({"method":"turn/completed", "params":{"turn":{"status":"completed"}}})
        break
''', encoding="utf-8")
    environment = {**os.environ, "CODEX_HOME": str(owner), "CODEX_PROFILE": "personal",
        "CODEX_INTERNAL_ORIGINATOR_OVERRIDE": "personal-app", "OPENAI_BASE_URL": "https://personal.invalid",
        "OPENAI_API_KEY": "private-key", "CODEX_API_KEY": "private-key", "CODEX_ACCESS_TOKEN": "private-token"}
    (tmp_path / "workspace").mkdir()
    driver = Driver("codex", [sys.executable, str(script), str(record)], environ=environment)
    driver.login = file_login(credentials)
    events = [event async for event in driver.run(user="Create COO and PM", system="Raphael persona",
        endpoint="http://127.0.0.1:1/mcp", token="ephemeral", session="owner-thread", permission=None,
        cwd=str(tmp_path / "workspace"))]
    assert events[-1].kind == "final", events
    result = json.loads(record.read_text(encoding="utf-8"))
    assert result["thread"]["params"]["config"] == {"features.shell_tool": False, "features.apply_patch_freeform": False}
    child_env = result["environment"]
    home = Path(child_env["CODEX_HOME"])
    assert home == tmp_path / "workspace" / "home"
    assert child_env["HOME"] == child_env["USERPROFILE"] == str(home / "profile")
    assert {key for key in child_env if key.startswith("CODEX_")} == {"CODEX_HOME"}
    assert not any(key.startswith("OPENAI_") for key in child_env)
    assert child_env["RAPHAEL_MCP_TOKEN"] == "ephemeral"
    assert result["cwd"] == str(home / "workspace")
    command = result["command"]
    assert command[:2] == ["app-server", "--strict-config"]
    overrides = dict(item.split("=", 1) for item in command[3::2])
    assert command[2::2] == ["-c"] * len(overrides)
    for key, value in overrides.items():
        tomllib.loads(f"value = {value}")
    assert overrides["mcp_servers.raphael.url"] == '"http://127.0.0.1:1/mcp"'
    assert overrides["mcp_servers.raphael.bearer_token_env_var"] == '"RAPHAEL_MCP_TOKEN"'
    assert overrides["mcp_servers.raphael.omit_tools_from"] == '["deferred", "code_mode"]'
    assert overrides["mcp_servers.raphael.required"] == "true"
    assert overrides["mcp_servers.raphael.startup_readiness"] == '"catalog"'
    assert overrides["mcp_servers.raphael.tool_timeout_sec"] == "7200"
    assert overrides["project_doc_max_bytes"] == "0"
    assert overrides["skills.include_instructions"] == "false"
    assert overrides["features.skip_host_skill_discovery"] == "true"
    for feature in ("apps", "plugins", "remote_plugin", "hooks", "memories", "shell_tool", "multi_agent",
                    "browser_use", "computer_use", "code_mode", "view_image", "image_generation", "skill_search"):
        assert overrides[f"features.{feature}"] == "false"
    assert overrides["memories.generate_memories"] == overrides["memories.use_memories"] == "false"
    assert overrides["web_search"] == '"disabled"'
    assert overrides["history.persistence"] == '"none"' and overrides["agents.enabled"] == "false"
    assert overrides["tools.update_plan.enabled"] == overrides["tools.experimental_request_user_input.enabled"] == "false"
    assert set(overrides) == {
        "project_doc_max_bytes", "skills.include_instructions", "features.skip_host_skill_discovery",
        "features.apps", "features.plugins", "features.remote_plugin", "features.hooks", "features.memories",
        "features.shell_tool", "features.multi_agent", "features.browser_use", "features.computer_use",
        "features.code_mode", "features.code_mode_host", "features.view_image", "features.image_generation",
        "features.skill_search", "features.skill_mcp_dependency_install", "features.tool_suggest",
        "features.workspace_dependencies", "features.goals", "features.sleep_tool", "memories.generate_memories",
        "memories.use_memories", "include_apps_instructions", "tools.update_plan.enabled",
        "tools.experimental_request_user_input.enabled", "web_search", "history.persistence",
        "cli_auth_credentials_store", "agents.enabled",
        "mcp_servers.raphael.omit_tools_from", "mcp_servers.raphael.url",
        "mcp_servers.raphael.bearer_token_env_var",
        "mcp_servers.raphael.required", "mcp_servers.raphael.startup_readiness", "mcp_servers.raphael.tool_timeout_sec",
    }
    assert result["auth"] == {"type": "chatgptAuthTokens", "accessToken": "synthetic-access", "chatgptAccountId": "account"}
    assert overrides["cli_auth_credentials_store"] == '"ephemeral"'
    assert "auth.json" not in result["home_files"]
    assert "config.toml" not in result["home_files"] and "AGENTS.md" not in result["home_files"]
    assert not (home / "auth.json").exists()
    assert credentials.read_text(encoding="utf-8") == original
    assert result["thread"]["method"] == "thread/start"
    assert result["thread"]["params"]["cwd"] == result["cwd"]
    assert result["thread"]["params"]["developerInstructions"] == "Raphael persona"
    assert "ephemeral" not in json.dumps(result["thread"])
    assert next(event.text for event in events if event.kind == "session") == "raphael-codex-v1:isolated-thread"
    assert "owner-refresh" not in json.dumps(result)
    assert "synthetic-access" not in json.dumps(command) + json.dumps(child_env)
    for key in ("APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"):
        assert child_env[key] == str(home / "profile" / key.lower())
    updated = json.loads(original)
    updated["tokens"]["access_token"] = "next-access"
    credentials.write_text(json.dumps(updated), encoding="utf-8")
    resumed = Driver("codex", [sys.executable, str(script), str(record)], environ=environment)
    resumed.login = file_login(credentials)
    events = [event async for event in resumed.run(user="Continue", system="Raphael persona",
        endpoint="http://127.0.0.1:1/mcp", token="next-ephemeral", session="raphael-codex-v1:isolated-thread",
        permission=None, cwd=str(tmp_path / "workspace"))]
    assert events[-1].kind == "final"
    result = json.loads(record.read_text(encoding="utf-8"))
    assert result["environment"]["CODEX_HOME"] == str(home)
    assert result["auth"]["accessToken"] == "next-access"
    assert result["thread"]["method"] == "thread/resume"
    assert result["thread"]["params"]["threadId"] == "isolated-thread"
    assert not (home / "auth.json").exists()
    assert json.loads(credentials.read_text(encoding="utf-8")) == updated


async def test_codex_missing_isolated_session_restarts_once_without_owner_history(tmp_path):
    from raphael_core.agent.cli.drivers import Driver

    script = tmp_path / "missing.py"
    script.write_text('''import json, sys
def send(value): print(json.dumps(value), flush=True)
resumed = False
for line in sys.stdin:
    msg = json.loads(line)
    method = msg.get("method")
    if method == "initialize": send({"id":msg["id"], "result":{}})
    elif method == "thread/resume":
        assert not resumed and msg["params"]["threadId"] == "missing"
        resumed = True
        send({"id":msg["id"], "error":{"code":-32600,"message":"Rollout not found"}})
    elif method == "thread/start":
        assert resumed and "threadId" not in msg["params"]
        send({"id":msg["id"], "result":{"thread":{"id":"new"}}})
    elif method == "turn/start":
        assert msg["params"]["input"][0]["text"] == "<question>Keep the original request.</question>"
        send({"method":"item/completed", "params":{"item":{"type":"agentMessage", "text":"Fresh"}}})
        send({"method":"turn/completed", "params":{"turn":{"status":"completed"}}})
        break
''', encoding="utf-8")
    events = [event async for event in Driver("codex", [sys.executable, str(script)]).run(
        user="Continue", system="Persona", endpoint="http://127.0.0.1:1/mcp", token="ephemeral",
        fresh_context=lambda: "<question>Keep the original request.</question>",
        session="raphael-codex-v1:missing", cwd=str(tmp_path), permission=None)]
    assert events[-1].kind == "final" and events[-1].text == "Fresh"
    assert next(event.text for event in events if event.kind == "session") == "raphael-codex-v1:new"
    assert any(event.kind == "context_reset" for event in events)


@pytest.mark.parametrize("found", [True, False])
async def test_codex_summarizes_its_own_thread_when_asked_and_never_starts_another(tmp_path, found):
    from raphael_core.agent.cli.drivers import Driver

    script = tmp_path / "compact.py"
    script.write_text('''import json, sys
def send(value): print(json.dumps(value), flush=True)
found = sys.argv[1] == "found"
for line in sys.stdin:
    msg = json.loads(line)
    method = msg.get("method")
    if method == "initialize": send({"id":msg["id"], "result":{}})
    elif method == "thread/resume":
        assert msg["params"]["threadId"] == "kept" and "developerInstructions" not in msg["params"]
        send({"id":msg["id"], "result":{"thread":{"id":"kept"}}} if found else {"id":msg["id"], "error":{"code":-32600,"message":"Rollout not found"}})
        if not found: break
    elif method == "thread/compact/start":
        assert msg["params"] == {"threadId": "kept"}
        send({"id":msg["id"], "result":{}})
        send({"method":"turn/started", "params":{"turn":{"id":"compact-turn"}}})
        send({"method":"item/completed", "params":{"item":{"type":"contextCompaction", "id":"c"}}})
        send({"method":"turn/completed", "params":{"turn":{"status":"completed"}}})
        break
    elif method in ("thread/start", "turn/start"):
        raise SystemExit("a summary never starts a thread or a turn")
''', encoding="utf-8")
    events = [event async for event in Driver("codex", [sys.executable, str(script), "found" if found else "lost"]).run(
        user="/compact", system="", endpoint="http://127.0.0.1:1/mcp", token="ephemeral", no_tools=True,
        session="raphael-codex-v1:kept", cwd=str(tmp_path), permission=None, compact=True)]
    kinds = [event.kind for event in events]
    assert ("compacted" in kinds and kinds[-1] == "final") if found else (kinds[-1] == "error" and "compacted" not in kinds)
    assert "context_reset" not in kinds


async def test_claude_code_is_sent_its_own_compact_command_with_its_slash_commands_on(tmp_path):
    from raphael_core.agent.cli.drivers import Driver

    script = tmp_path / "compact.py"
    script.write_text('''import json, sys
def send(value): print(json.dumps(value), flush=True)
assert "--disable-slash-commands" not in sys.argv and "--permission-prompt-tool" not in sys.argv
assert sys.argv[sys.argv.index("--resume") + 1] == "kept"
assert json.loads(sys.stdin.readline())["message"]["content"] == "/compact"
send({"type":"system", "subtype":"status", "status":"compacting", "session_id":"kept"})
send({"type":"system", "subtype":"compact_boundary", "session_id":"kept", "compact_metadata":{"trigger":"manual", "pre_tokens":55888, "post_tokens":15073}})
send({"type":"user", "message":{"role":"user", "content":"<local-command-stdout>Compacted </local-command-stdout>"}, "parent_tool_use_id":None})
send({"type":"result", "subtype":"success", "is_error":False, "num_turns":0, "result":"", "session_id":"kept", "usage":{"input_tokens":0, "output_tokens":0}})
''', encoding="utf-8")
    events = [event async for event in Driver("claude", [sys.executable, str(script)]).run(
        user="/compact", system="", endpoint="http://127.0.0.1:1/mcp", token="ephemeral", no_tools=True,
        session="kept", cwd=str(tmp_path), permission=None, compact=True)]
    [compacted] = [event for event in events if event.kind == "compacted"]
    assert compacted.data["post_tokens"] == 15073 and events[-1].kind == "final"


@pytest.mark.parametrize("cancel", [False, True])
async def test_codex_has_no_private_login_file_even_during_a_turn_or_on_cancellation(tmp_path, cancel):
    from pathlib import Path
    from raphael_core.agent.cli.drivers import Driver

    owner = tmp_path / ".codex"
    owner.mkdir()
    credentials = owner / "auth.json"
    original = json.dumps({"tokens": {"id_token": "synthetic-id", "access_token": "synthetic-access",
                                     "refresh_token": "owner-refresh", "account_id": "account"}})
    credentials.write_text(original, encoding="utf-8")
    marker = tmp_path / "auth-path.txt"
    script = tmp_path / "auth_cleanup.py"
    script.write_text('''import os, sys, time
from pathlib import Path
auth = Path(os.environ["CODEX_HOME"]) / "auth.json"
assert not auth.exists()
Path(sys.argv[1]).write_text(str(auth), encoding="utf-8")
if sys.argv[2] == "True": time.sleep(300)
''', encoding="utf-8")
    driver = Driver("codex", [sys.executable, str(script), str(marker), str(cancel)])
    driver.login = file_login(credentials)
    async def consume():
        return [event async for event in driver.run(user="Hi", system="Persona", endpoint="http://127.0.0.1:1/mcp",
            token="ephemeral", cwd=str(tmp_path), permission=None)]
    task = asyncio.create_task(consume())
    try:
        async with asyncio.timeout(10):
            while not (marker.is_file() and marker.read_text(encoding="utf-8")):
                await asyncio.sleep(.01)
        if cancel:
            assert not Path(marker.read_text(encoding="utf-8")).exists()
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
        else:
            events = await asyncio.wait_for(task, 10)
            assert events[-1].kind == "error"
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    assert not Path(marker.read_text(encoding="utf-8")).exists()
    assert credentials.read_text(encoding="utf-8") == original
    assert driver.child.process.returncode is not None


@pytest.mark.parametrize("content", ["not-json", "[]", '{"tokens":{"access_token":"secret"}}'])
async def test_codex_malformed_login_fails_without_launching_child_or_logging_content(tmp_path, caplog, content):
    owner = tmp_path / ".codex"
    owner.mkdir()
    auth = owner / "auth.json"
    auth.write_text(content, encoding="utf-8")
    command = signed_cli(tmp_path, "codex", "old")
    brains = CliBrains(home=tmp_path, commands={"codex": command}, environ={})
    assert await run_login(brains, "codex", command) is None
    assert calls(tmp_path, "codex") == ["probe stored"]
    assert "secret" not in caplog.text
    assert auth.read_text(encoding="utf-8") == content


@pytest.mark.parametrize(("answer_state", "has_answer"), [
    ("DONE", True), ("COMPLETED", True), ("ACTIVE", True), (None, True), (None, False),
])
async def test_antigravity_final_excludes_progress_from_the_turn_result(monkeypatch, answer_state, has_answer):
    from raphael_core.agent.cli.drivers import Driver, Event

    def step(**fields):
        return {"event": "step_update", "step_update": fields}

    progress = ["I will check the source.", "I will compare the results."]
    answer = "The two sources agree.\n\nHere is the report."
    packets = []
    for line in progress:
        packets.extend([
            step(step_type="agent_response", state="DONE", text=line),
            step(step_type="tool", state="ACTIVE", tool_name="read"),
            step(step_type="tool", state="DONE", tool_name="read"),
        ])
    if answer_state:
        packets.append(step(step_type="agent_response", state="ACTIVE", text_delta=answer[:15]))
        if answer_state != "ACTIVE":
            packets.append(step(step_type="agent_response", state=answer_state, text_delta=answer[15:]))
    aggregate = "\n".join([*progress, *([answer] if has_answer else [])])
    packets.append({"event": "result", "result": {"status": "SUCCESS", "response": aggregate}})
    packets = iter(packets)

    async def read():
        return next(packets)

    driver = Driver("gemini", [])
    monkeypatch.setattr(driver, "_read", read)
    events = [event async for event in driver._antigravity()]
    assert [event.text for event in events if event.kind == "message"][:2] == progress
    assert events[-1] == Event("final", answer if has_answer else "")


async def test_antigravity_final_keeps_words_only_the_result_carries(monkeypatch):
    from raphael_core.agent.cli.drivers import Driver, Event

    packets = iter([
        {"event": "step_update", "step_update": {"step_type": "agent_response", "state": "DONE", "text": "Working it out."}},
        {"event": "result", "result": {"status": "SUCCESS", "response": "Working it out.\nThe total is 42."}},
    ])

    async def read():
        return next(packets)

    driver = Driver("gemini", [])
    monkeypatch.setattr(driver, "_read", read)
    events = [event async for event in driver._antigravity()]
    assert events[-1] == Event("final", "Working it out.\nThe total is 42.")


@pytest.mark.parametrize("name", ["claude", "codex", "gemini"])
async def test_driver_subscription_events_permissions_and_resume(tmp_path, name):
    from raphael_core.agent.cli.drivers import Driver

    script = tmp_path / "protocol.py"
    script.write_text('''import json, os, sys
name = sys.argv[1]
def send(value):
    print(json.dumps(value), flush=True)
assert all(key not in os.environ for key in ("ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY"))
if name == "claude":
    assert sys.argv[sys.argv.index("--setting-sources") + 1] == ""
    assert os.environ["CLAUDE_CODE_SILENT_TURN_REMINDER_TURNS"] == "100000"
    assert os.environ["CLAUDE_CODE_SILENT_TURN_REMINDER_SECONDS"] == "100000"
    assert os.environ["MCP_TOOL_TIMEOUT"] == "7200000"
    assert os.environ["CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT"] == "7200000"
    assert "--disable-slash-commands" in sys.argv
    assert "--resume" in sys.argv and "previous" in sys.argv
    assert sys.argv[sys.argv.index("--model")+1] == "chosen-model"
    assert sys.argv[sys.argv.index("--effort")+1] == "high"
    json.loads(sys.stdin.readline())
    send({"type":"system", "subtype":"init", "session_id":"next"})
    send({"type":"assistant", "message":{"content":[{"type":"thinking","thinking":"PRIVATE-REASONING"}]}})
    send({"type":"stream_event", "event":{"type":"content_block_delta", "delta":{"type":"text_delta", "text":"Hello"}}})
    send({"type":"stream_event", "event":{"type":"content_block_start", "content_block":{"type":"tool_use","name":"mcp__raphael__routine_list"}}})
    send({"type":"user", "message":{"content":[{"type":"tool_result","is_error":False}]}})
    send({"type":"result", "subtype":"success", "result":"Hello", "usage":{"input_tokens":4,"output_tokens":2}})
elif name == "gemini":
    assert "--disable-slash-commands" in sys.argv
    assert sys.argv[sys.argv.index("--conversation") + 1] == "previous"
    # Its private Gemini folder is named by --gemini_dir and its home stays the owner's, where agy reads its sign-in from
    # the system's store (R-CLI-SIGNIN-07).
    folder = next(arg.partition("=")[2] for arg in sys.argv if arg.startswith("--gemini_dir="))
    assert os.environ["HOME"] == os.environ["USERPROFILE"] == os.environ["RAPHAEL_TEST_OWNER"]
    assert not os.path.abspath(folder).startswith(os.path.abspath(os.environ["RAPHAEL_TEST_OWNER"]))
    config = json.load(open(os.path.join(folder, "config", "mcp_config.json"), encoding="utf-8"))
    assert config["mcpServers"]["raphael"]["headers"]["Authorization"] == "Bearer ephemeral"
    assert open(os.path.join(folder, "GEMINI.md"), encoding="utf-8").read() == "persona"
    assert json.loads(sys.stdin.readline())["message"]["content"] == "question"
    send({"event":"init", "conversation_id":"next", "init":{}})
    send({"event":"step_update", "step_update":{"step_type":"tool", "state":"ACTIVE", "tool_name":"call_mcp_tool"}})
    send({"event":"step_update", "step_update":{"step_type":"tool", "state":"DONE", "tool_name":"call_mcp_tool"}})
    send({"event":"step_update", "step_update":{"step_type":"agent_response", "state":"ACTIVE", "text_delta":"Hello"}})
    send({"event":"result", "result":{"conversation_id":"next", "status":"SUCCESS", "response":"Hello", "usage":{"input_tokens":4}}})
else:
    for line in sys.stdin:
        msg = json.loads(line)
        method = msg.get("method")
        if method == "initialize":
            send({"jsonrpc":"2.0", "id":msg["id"], "result":{}})
        elif method in ("thread/resume", "session/load"):
            assert msg["params"].get("threadId", msg["params"].get("sessionId")) == "previous"
            if name == "codex":
                assert msg["params"]["model"] == "chosen-model"
            send({"jsonrpc":"2.0", "id":msg["id"], "result":{"thread":{"id":"next"},"sessionId":"next"}})
        elif method in ("turn/start", "session/prompt"):
            if name == "codex":
                assert msg["params"]["effort"] == "high"
            send({"jsonrpc":"2.0", "id":"approval", "method":"item/commandExecution/requestApproval" if name=="codex" else "session/request_permission", "params":{"command":"echo hello", "options":[{"optionId":"yes","kind":"allow_once"},{"optionId":"no","kind":"reject_once"}]}})
            turn_id = msg["id"]
        elif msg.get("id") == "approval":
            assert "error" not in msg
            if name == "codex":
                assert msg["result"]["decision"] == "accept"
                send({"method":"item/reasoning/textDelta", "params":{"delta":"PRIVATE-REASONING"}})
                send({"method":"item/reasoning/summaryTextDelta", "params":{"delta":"Public summary"}})
                send({"method":"item/started", "params":{"item":{"type":"mcpToolCall","tool":"routine_list"}}})
                send({"method":"item/completed", "params":{"item":{"type":"mcpToolCall","tool":"routine_list","status":"completed"}}})
                send({"method":"item/agentMessage/delta", "params":{"delta":"Hello"}})
                send({"method":"item/completed", "params":{"item":{"id":"final", "type":"agentMessage", "text":"Hello"}}})
                send({"method":"turn/completed", "params":{"turn":{"status":"completed"}}})
            else:
                assert msg["result"]["outcome"]["optionId"] == "yes"
                send({"method":"session/update", "params":{"update":{"sessionUpdate":"agent_thought_chunk", "content":{"type":"text","text":"PRIVATE-REASONING"}}}})
                send({"method":"session/update", "params":{"update":{"sessionUpdate":"tool_call","toolCallId":"read-one","kind":"read","status":"in_progress"}}})
                send({"method":"session/update", "params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"read-one","status":"completed"}}})
                send({"method":"session/update", "params":{"update":{"sessionUpdate":"agent_message_chunk", "content":{"type":"text","text":"Hello"}}}})
                send({"id":turn_id,"result":{"stopReason":"end_turn"}})
''', encoding="utf-8")
    permissions = []

    async def permission(value):
        permissions.append(value)
        return "once"

    environ = {**os.environ, "OPENAI_API_KEY": "never-child"}
    if name == "gemini":
        owner = str(tmp_path / "owner")
        environ.update(HOME=owner, USERPROFILE=owner, RAPHAEL_TEST_OWNER=owner)
    driver = Driver(name, [sys.executable, str(script), name], model="chosen-model", effort="high", environ=environ)
    session = "raphael-codex-v1:previous" if name == "codex" else "previous"
    events = [event async for event in driver.run(user="question", system="persona", endpoint="http://127.0.0.1:1/mcp", token="ephemeral", session=session, permission=permission)]
    assert any(event.kind == "text_delta" and event.text == "Hello" for event in events)
    assert any(event.kind == "final" and event.text == "Hello" for event in events)
    assert any(event.kind == "session" for event in events)
    assert not any(event.kind == "error" for event in events)
    assert all("PRIVATE-REASONING" not in event.text for event in events)
    assert any(event.kind == "thinking" for event in events) == (name == "codex")
    assert {"tool_start", "tool_end"} <= {event.kind for event in events}
    assert len(permissions) == (1 if name == "codex" else 0)


@pytest.mark.parametrize(("name", "limit", "window"), [("claude", 495_904, "495904"), ("claude", 95_904, "100000"),
                                                        ("codex", 495_904, None)])
async def test_a_cli_compacts_by_itself_at_the_apps_limit_whatever_the_owners_own_setting(tmp_path, name, limit, window):
    from raphael_core.agent.cli.drivers import Driver
    seen = tmp_path / "seen.json"
    script = tmp_path / "launch.py"
    script.write_text(f"import json, os, sys\njson.dump({{'argv': sys.argv, 'env': dict(os.environ)}}, open({str(seen)!r}, 'w'))\n",
                      encoding="utf-8")
    owner = {"DISABLE_AUTO_COMPACT": "1", "DISABLE_COMPACT": "1", "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE": "95",
             "CLAUDE_CODE_AUTO_COMPACT_WINDOW": "900000"}
    driver = Driver(name, [sys.executable, str(script)], environ={**os.environ, **owner})
    async for _ in driver.run(user="question", system="persona", endpoint="http://127.0.0.1:1/mcp", token="ephemeral",
                              permission=None, compact_at=limit):
        pass
    launched = json.loads(seen.read_text(encoding="utf-8"))
    argv, env = launched["argv"], launched["env"]
    if name == "claude":
        settings = json.loads(argv[argv.index("--settings") + 1])
        assert settings == {"disableAllHooks": True, "autoCompactEnabled": True}
        assert env["CLAUDE_CODE_AUTO_COMPACT_WINDOW"] == window
        assert not {"DISABLE_AUTO_COMPACT", "DISABLE_COMPACT", "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE"} & set(env)
    else:
        assert f"model_auto_compact_token_limit={limit}" in argv


@pytest.mark.parametrize("name", ["claude", "codex", "gemini"])
@pytest.mark.parametrize("state", ["failed", "exhausted_with_answer", "recovered"])
async def test_driver_quota_notifications_and_terminal_events(tmp_path, monkeypatch, name, state):
    from raphael_core.agent.cli.drivers import Driver
    from .test_quota import NOW

    monkeypatch.setattr("raphael_core.agent.cli.drivers.wall_clock_ms", lambda: NOW)
    script = tmp_path / "quota_protocol.py"
    script.write_text('''import json, sys
name, state, reset = sys.argv[1:4]
def send(packet): print(json.dumps(packet), flush=True)
def finish():
    if state != "recovered":
        limits = {"primary": {"usedPercent": 100, "resetsAt": int(reset)}}
        if name == "codex": send({"method":"account/rateLimits/updated", "params":{"rateLimits":limits}})
        else: send({"type":"rate_limit_event", "event":"rate_limit_event", "rateLimits":limits})
    if name == "codex":
        if state != "failed":
            send({"method":"item/agentMessage/delta", "params":{"delta":"Public answer."}})
            send({"method":"item/completed", "params":{"item":{"id":"final", "type":"agentMessage", "text":"Public answer."}}})
        send({"method":"turn/completed", "params":{"turn":{"status":"failed" if state == "failed" else "completed"}}})
    elif name == "claude":
        send({"type":"result", "subtype":"error_during_execution" if state == "failed" else "success",
              "is_error":state == "failed", "result":"PRIVATE-DIAGNOSTIC" if state == "failed" else "Public answer."})
    else:
        send({"event":"result", "result":{"status":"ERROR" if state == "failed" else "SUCCESS",
              "error":"PRIVATE-DIAGNOSTIC" if state == "failed" else "", "response":"Public answer."}})
if name == "codex":
    for line in sys.stdin:
        request = json.loads(line)
        method = request.get("method")
        if method == "initialize": send({"id":request["id"], "result":{}})
        elif method == "thread/start": send({"id":request["id"], "result":{"thread":{"id":"one"}}})
        elif method == "turn/start":
            finish()
            break
else:
    json.loads(sys.stdin.readline())
    finish()
''', encoding="utf-8")
    recorded = []
    driver = Driver(name, [sys.executable, str(script), name, state, str(NOW // 1000 + 3600)],
                    quota=lambda *value: recorded.append(value))
    events = [event async for event in driver.run(user="hello", system="persona", endpoint="http://127.0.0.1:1/mcp",
                                                 token="ephemeral", permission=None)]
    expected = {"exhausted": False} if state == "recovered" else {"exhausted": True, "reset_at_ms": NOW + 3600000}
    assert recorded == [(name, expected)]
    assert events[-1].kind == ("error" if state == "failed" else "final")
    assert events[-1].text == ("usage_limit" if state == "failed" else "Public answer.")
    assert all("PRIVATE-DIAGNOSTIC" not in event.text for event in events)


@pytest.mark.parametrize("shape,expected", [
    ("notified", ("error", "rate_limit")), ("snake_case", ("error", "rate_limit")),
    ("retried", ("final", "Public answer.")), ("exhausted", ("error", "usage_limit")), ("other", ("error", "unknown")),
    ("overloaded", ("error", "overloaded")), ("overloaded_snake", ("error", "overloaded")),
])
async def test_codex_too_many_requests_is_a_rate_limit_unless_the_plan_is_exhausted(tmp_path, monkeypatch, shape, expected):
    from raphael_core.agent.cli.drivers import Driver
    from .test_quota import NOW

    monkeypatch.setattr("raphael_core.agent.cli.drivers.wall_clock_ms", lambda: NOW)
    script = tmp_path / "rate_limited.py"
    script.write_text('''import json, sys
shape, reset = sys.argv[1:3]
def send(packet): print(json.dumps(packet), flush=True)
camel = {"message":"exceeded retry limit, last status: 429 Too Many Requests",
         "codexErrorInfo":{"responseTooManyFailedAttempts":{"httpStatusCode":429}}}
snake = {"message":"exceeded retry limit, last status: 429","codex_error_info":{"response_too_many_failed_attempts":{"http_status_code":429}}}
overloaded = {"message":"Selected model is at capacity. Please try a different model.","codexErrorInfo":"serverOverloaded"}
overloaded_snake = {"message":"model busy","codex_error_info":"server_overloaded"}
for line in sys.stdin:
    request = json.loads(line)
    method = request.get("method")
    if method == "initialize": send({"id":request["id"], "result":{}})
    elif method == "thread/start": send({"id":request["id"], "result":{"thread":{"id":"one"}}})
    elif method == "turn/start":
        if shape == "exhausted":
            send({"method":"account/rateLimits/updated", "params":{"rateLimits":{"primary":{"usedPercent":100, "resetsAt":int(reset)}}}})
        if shape in ("notified", "exhausted", "retried"):
            send({"method":"error", "params":{"error":camel, "willRetry":shape == "retried", "threadId":"one", "turnId":"t"}})
        if shape == "retried":
            send({"method":"item/completed", "params":{"item":{"id":"final", "type":"agentMessage", "text":"Public answer."}}})
            send({"method":"turn/completed", "params":{"turn":{"id":"t", "status":"completed"}}})
        else:
            error = {"snake_case": snake, "other": {"message":"PRIVATE-DIAGNOSTIC"}, "overloaded": overloaded,
                     "overloaded_snake": overloaded_snake}.get(shape, camel)
            send({"method":"turn/completed", "params":{"turn":{"id":"t", "status":"failed", "error":error}}})
        break
''', encoding="utf-8")
    environ = {key: value for key, value in os.environ.items() if not key.upper().startswith(("CODEX_", "OPENAI_"))}
    environ["USERPROFILE"] = environ["HOME"] = str(tmp_path)
    driver = Driver("codex", [sys.executable, str(script), shape, str(NOW // 1000 + 3600)], environ=environ, home=tmp_path)
    events = [event async for event in driver.run(user="hello", system="persona", endpoint="http://127.0.0.1:1/mcp",
                                                 token="ephemeral", permission=None, cwd=str(tmp_path / "workspace"))]
    assert (events[-1].kind, events[-1].text) == expected
    assert all("PRIVATE-DIAGNOSTIC" not in event.text and "429" not in event.text for event in events)


@pytest.mark.parametrize("shape,expected", [("limited", "rate_limit"), ("exhausted", "usage_limit"), ("other", "server")])
async def test_claude_api_429_is_a_rate_limit_unless_the_plan_window_is_rejected(tmp_path, monkeypatch, shape, expected):
    from raphael_core.agent.cli.drivers import Driver
    from .test_quota import NOW

    monkeypatch.setattr("raphael_core.agent.cli.drivers.wall_clock_ms", lambda: NOW)
    script = tmp_path / "claude_429.py"
    script.write_text('''import json, sys
shape, reset = sys.argv[1:3]
def send(packet): print(json.dumps(packet), flush=True)
json.loads(sys.stdin.readline())
if shape == "exhausted":
    send({"type":"rate_limit_event", "rate_limit_info":{"status":"rejected", "rateLimitType":"five_hour", "resetsAt":int(reset)}})
send({"type":"result", "subtype":"success", "is_error":True, "terminal_reason":"api_error",
      "api_error_status":500 if shape == "other" else 429, "result":"PRIVATE-DIAGNOSTIC"})
''', encoding="utf-8")
    driver = Driver("claude", [sys.executable, str(script), shape, str(NOW // 1000 + 3600)])
    events = [event async for event in driver.run(user="hello", system="persona", endpoint="http://127.0.0.1:1/mcp",
                                                 token="ephemeral", permission=None, cwd=str(tmp_path))]
    assert (events[-1].kind, events[-1].text) == ("error", expected)
    assert all("PRIVATE-DIAGNOSTIC" not in event.text for event in events)


async def test_discovery_reports_changes_without_reading_credentials(tmp_path, monkeypatch):
    from pathlib import Path
    command = signed_cli(tmp_path, "codex", "signed_out")
    changed = []
    brains = CliBrains(home=tmp_path, environ={}, commands={"codex": command}, notify=lambda *args: changed.append(args))
    monkeypatch.setattr(brains, "_needs_models", lambda _name: False)
    assert (await brains.list())["clis"][1]["logged_in"] is False
    (tmp_path / ".codex").mkdir()
    credentials = tmp_path / ".codex" / "auth.json"
    credentials.touch()
    signed_cli(tmp_path, "codex")
    read_text = Path.read_text
    def forbid_read(path, *args, **kwargs):
        assert path.name not in ("auth.json", "oauth_creds.json", "google_accounts.json", ".credentials.json", "credentials.json")
        return read_text(path, *args, **kwargs)
    monkeypatch.setattr(Path, "read_text", forbid_read)
    assert (await brains.list())["clis"][1]["logged_in"] is True
    assert changed == [("brains.changed", {})]
    await brains.aclose()


def test_known_windows_directory_and_powershell_shim(tmp_path):
    npm = tmp_path / "npm"
    npm.mkdir()
    entry = npm / "entry.mjs"
    entry.touch()
    node = npm / "node.exe"
    node.touch()
    (npm / "claude.ps1").write_text('& "$basedir/node$exe" "$basedir/entry.mjs" $args', encoding="utf-8")
    brains = CliBrains(home=tmp_path, environ={"APPDATA": str(tmp_path), "PATH": ""})
    assert brains.command("claude") == [str(node), str(entry)]
    assert brains.command("codex") is None


def alive(pid):
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        handle = kernel.OpenProcess(0x1000, False, pid)
        if not handle:
            return False
        try:
            code = wintypes.DWORD()
            assert kernel.GetExitCodeProcess(handle, ctypes.byref(code))
            return code.value == 259
        finally:
            kernel.CloseHandle(handle)
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


async def test_cancel_kills_fake_cli_and_descendant_and_deletes_private_files(tmp_path):
    from raphael_core.agent.cli.drivers import Driver
    marker = tmp_path / "pids.json"
    script = tmp_path / "tree.py"
    script.write_text('''import json, os, subprocess, sys, time
from pathlib import Path
child=subprocess.Popen([sys.executable,"-c","import time; time.sleep(300)"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
marker=Path(sys.argv[1])
pending=marker.with_suffix(".tmp")
pending.write_text(json.dumps([os.getpid(),child.pid,sys.argv[sys.argv.index("--mcp-config")+1]]))
pending.replace(marker)
print(json.dumps({"type":"system","subtype":"init","session_id":"one"}),flush=True)
time.sleep(300)
''', encoding="utf-8")
    driver = Driver("claude", [sys.executable, str(script), str(marker)])
    async def permission(_):
        return "deny"
    async def consume():
        async for event in driver.run(user="hi", system="private persona", endpoint="http://127.0.0.1:1/mcp", token="private-token", permission=permission):
            pass
    task = asyncio.create_task(consume())
    try:
        async with asyncio.timeout(30):
            while True:
                try:
                    parent, descendant, config = json.loads(marker.read_text())
                    break
                except (FileNotFoundError, PermissionError):
                    await asyncio.sleep(.01)
        assert alive(parent) and alive(descendant)
    finally:
        task.cancel()
        outcome, = await asyncio.gather(task, return_exceptions=True)
    assert isinstance(outcome, asyncio.CancelledError), repr(outcome)
    from pathlib import Path
    assert not alive(parent) and not alive(descendant)
    assert not Path(config).parent.exists()


async def test_private_files_are_removed_once_a_dying_child_lets_go(monkeypatch):
    import tempfile
    from pathlib import Path
    from raphael_core.agent.cli.process import PrivateFiles
    files = PrivateFiles()
    files.write("token.txt", "private-token")
    cleanup, attempts = tempfile.TemporaryDirectory.cleanup, []
    def held_once(directory):
        attempts.append(1)
        if len(attempts) == 1:
            raise PermissionError(13, "The process cannot access the file because it is being used by another process")
        cleanup(directory)
    monkeypatch.setattr(tempfile.TemporaryDirectory, "cleanup", held_once)
    await files.aclose()
    assert len(attempts) == 2 and not Path(files.path).exists()


class SignInProcess:
    def __init__(self, code=0, held=True):
        import threading
        self.code, self.ended, self.stopped, self.released = None, threading.Event(), False, False
        if not held:
            self.finish(code)

    def finish(self, code):
        self.code = code
        self.ended.set()

    def wait(self):
        self.ended.wait(10)
        return self.code

    def poll(self):
        return self.code

    def terminate(self):
        self.stopped = True
        self.finish(1)

    def release(self):
        self.released = True


def test_login_launches_only_the_unwrapped_command_in_a_visible_console(tmp_path, monkeypatch):
    from raphael_core.agent.cli import discovery
    calls = []
    monkeypatch.setattr(discovery.subprocess, "Popen", lambda *args, **kwargs: calls.append((args, kwargs)) or SignInProcess(held=False))
    brains = CliBrains(home=tmp_path, environ={"OPENAI_API_KEY": "secret", "PATH": "some-path"}, commands={"codex": ["fake-node", "fake-entry.js"]})
    if os.name != "nt":
        pytest.skip("Windows visible console contract")
    assert brains.login("codex") == {"started": True}
    assert calls[0][0][0] == ["fake-node", "fake-entry.js", "login"]
    assert calls[0][1]["creationflags"] & discovery.subprocess.CREATE_NEW_CONSOLE
    assert "OPENAI_API_KEY" not in calls[0][1]["env"]


async def test_large_prompts_use_stdin_and_private_files_not_command_arguments(tmp_path):
    from raphael_core.agent.cli.drivers import Driver
    from raphael_core.agent.cli.process import Child
    script = tmp_path / "large.py"
    script.write_text('''import json, sys
from pathlib import Path
assert sum(len(arg) for arg in sys.argv)<30000
assert len(Path(sys.argv[sys.argv.index("--append-system-prompt-file")+1]).read_text(encoding="utf-8"))==50000
assert len(json.loads(sys.stdin.readline())["message"]["content"])==50000
print(json.dumps({"type":"result","subtype":"success","result":"Done"}),flush=True)
''', encoding="utf-8")
    async def permission(_):
        return "deny"
    driver = Driver("claude", [sys.executable, str(script)])
    events = [event async for event in driver.run(user="u" * 50000, system="s" * 50000,
              endpoint="http://127.0.0.1:1/mcp", token="ephemeral", permission=permission)]
    assert events[-1].kind == "final" and events[-1].text == "Done"
    with pytest.raises(ValueError, match="command_too_long"):
        await Child([sys.executable, "x" * 30000]).start()


def test_antigravity_never_starts_its_own_updater_from_a_process_raphael_starts(monkeypatch):
    from raphael_core.agent.cli.process import Child, subscription_env
    monkeypatch.setenv("AGY_CLI_DISABLE_AUTO_UPDATE", "false")
    assert Child(["agy", "models"]).environ["AGY_CLI_DISABLE_AUTO_UPDATE"] == "true"
    assert subscription_env({"PATH": "bin"}) == {"PATH": "bin", "AGY_CLI_DISABLE_AUTO_UPDATE": "true"}


def test_antigravity_is_found_in_its_own_folder(tmp_path):
    agy = tmp_path / "agy" / "bin"
    agy.mkdir(parents=True)
    (agy / "agy.exe").touch()
    brains = CliBrains(home=tmp_path, environ={"LOCALAPPDATA": str(tmp_path), "PATH": ""})
    assert brains.command("gemini") == [str((agy / "agy.exe").resolve())]


async def test_disconnect_purges_raphael_credentials_hides_models_and_reconnects_without_login_window(tmp_path, conn, monkeypatch):
    from raphael_core.agent.cli import discovery
    from raphael_core.brain.settings import SettingsStore

    home = tmp_path / "home"
    claude_cred = home / ".claude" / ".credentials.json"
    codex_cred = home / ".codex" / "auth.json"
    gemini_cred = home / ".gemini" / "GEMINI.md"
    gemini_item = ["stamp"]
    for path, content in ((claude_cred, "user-claude"), (codex_cred, "user-codex"), (gemini_cred, "user-gemini")):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")

    copied_auth = home / ".raphael" / "cli-workspaces" / "1" / "cli" / "session-1" / "codex" / "home" / "auth.json"
    copied_cfg = copied_auth.parent / "config.toml"
    copied_auth.parent.mkdir(parents=True, exist_ok=True)
    copied_auth.write_text("raphael-copy", encoding="utf-8")
    copied_cfg.write_text("cli_auth_credentials_store = 'file'\n", encoding="utf-8")

    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    copied_mcp = home / ".raphael" / "cli-workspaces" / "1" / "cli" / "0" / "gemini" / "home" / ".gemini" / "config" / "mcp_config.json"
    copied_mcp.parent.mkdir(parents=True, exist_ok=True)
    copied_mcp.write_text("{}", encoding="utf-8")

    events = []
    settings = SettingsStore(conn)
    commands = {name: signed_cli(tmp_path, name) for name in ("claude", "codex", "gemini")}
    brains = CliBrains(
        home=home,
        environ={},
        commands=commands,
        notify=lambda method, payload: events.append((method, payload)),
        settings=settings,
        credentials=lambda: gemini_item[0],
    )
    monkeypatch.setattr(brains, "_needs_models", lambda _name: False)
    brains._models["codex"] = [{"id": "cli:codex:gpt-5", "name": "GPT-5", "is_default": True}]
    brains._models["gemini"] = [{"id": "cli:gemini:pro", "name": "Gemini Pro", "is_default": True}]

    try:
        before = {c["id"]: c for c in (await brains.list())["clis"] if c["id"] not in ("cursor", "copilot")}
        assert all(c["available"] and not c["disconnected"] and c["models"] for c in before.values())

        for name in ("codex", "claude", "gemini"):
            assert brains.disconnect(name) == {"disconnected": True}
        assert settings.get("disconnected_clis") == ["codex", "claude", "gemini"]
        restarted = CliBrains(home=home, environ={}, commands={"codex": commands["codex"]}, settings=SettingsStore(conn))
        assert restarted.disconnected("codex") and not restarted.available("codex")
        assert not copied_auth.exists() and copied_cfg.exists()
        assert not copied_mcp.exists()
        assert claude_cred.read_text(encoding="utf-8") == "user-claude"
        assert codex_cred.read_text(encoding="utf-8") == "user-codex"
        assert gemini_cred.read_text(encoding="utf-8") == "user-gemini"

        after = {c["id"]: c for c in (await brains.list())["clis"] if c["id"] not in ("cursor", "copilot")}
        assert all(c["logged_in"] is True and c["disconnected"] is True and c["available"] is False and c["models"] == [] for c in after.values())
        assert ("brains.changed", {}) in events

        popen_calls = []
        fake_popen = lambda *args, **kwargs: popen_calls.append((args, kwargs)) or SignInProcess(held=False)  # noqa: E731

        events.clear()
        with monkeypatch.context() as patch:
            patch.setattr(discovery.subprocess, "Popen", fake_popen)
            assert brains.login("claude") == {"started": False, "reconnected": True}
            assert brains.login("codex") == {"started": False, "reconnected": True}
        assert popen_calls == []
        assert settings.get("disconnected_clis") == ["gemini"]
        assert events == [("brains.changed", {}), ("brains.changed", {})]

        reconnected = {c["id"]: c for c in (await brains.list())["clis"]}
        assert reconnected["claude"]["available"] is True and reconnected["claude"]["models"]
        assert reconnected["codex"]["available"] is True

        gemini_item[0] = None
        signed_cli(tmp_path, "gemini", "signed_out")
        brains.invalidate("gemini")
        assert await asyncio.to_thread(brains.logged_in, "gemini") is False
        if os.name == "nt":
            monkeypatch.setattr(discovery.subprocess, "Popen", fake_popen)
            assert brains.login("gemini") == {"started": True}
            assert len(popen_calls) == 1
            assert settings.get("disconnected_clis") == []
        elif sys.platform == "darwin":
            monkeypatch.setattr(discovery, "TerminalSignIn", lambda argv: popen_calls.append(argv) or SignInProcess(held=False))
            assert brains.login("gemini") == {"started": True}
            assert popen_calls == [[*commands["gemini"], "login"]]
            assert settings.get("disconnected_clis") == []
    finally:
        await brains.aclose()


@pytest.mark.parametrize("installed", [False, True])
@pytest.mark.parametrize("logged_in", [False, True, None])
@pytest.mark.parametrize("disconnected", [False, True])
def test_cli_availability_requires_install_login_and_connection(installed, logged_in, disconnected):
    assert cli_available(installed, logged_in, disconnected) is (installed and logged_in is True and not disconnected)


def test_failed_login_does_not_reconnect_or_launch_an_uninstalled_cli(tmp_path, monkeypatch):
    from raphael_core.agent.cli import discovery
    brains = CliBrains(home=tmp_path, environ={}, commands={"codex": ["fake.exe"]})
    brains.disconnect("codex")
    def fail(*args, **kwargs):
        raise OSError("login window unavailable")
    monkeypatch.setattr(discovery.subprocess, "Popen", fail)
    monkeypatch.setattr(discovery, "TerminalSignIn", fail)
    with pytest.raises((OSError, ValueError)):
        brains.login("codex")
    assert brains.disconnected("codex")
    brains.commands.clear()
    with pytest.raises(ValueError, match="cli_missing"):
        brains.login("codex")
    assert brains.disconnected("codex")

def antigravity_sign_in(tmp_path, monkeypatch, *, signed_in, item, look_s=0.01, delay=0.0, window=None, clock=None):
    from raphael_core.agent.cli import discovery
    from .test_cli_models import fake_agy

    made = []
    opened = lambda *args, **kwargs: made.append((window or SignInProcess)()) or made[-1]  # noqa: E731
    if sys.platform == "darwin":
        monkeypatch.setattr(discovery, "TerminalSignIn", opened)
    else:
        monkeypatch.setattr(discovery.subprocess, "Popen", opened)
    monkeypatch.setattr(discovery, "SIGNIN_LOOK_S", look_s)
    brains = CliBrains(home=tmp_path, environ={}, commands={"gemini": fake_agy(tmp_path, signed_in=signed_in, delay=delay)},
                       credentials=lambda: item[0], **({"clock": clock} if clock else {}))
    brains.signins._answers["gemini"] = Login(False, legacy=True)
    back = []
    brains.on_back.append(back.append)
    return brains, made, back


async def _settled(brains, name="gemini", seconds=10):
    deadline = asyncio.get_running_loop().time() + seconds
    while brains._signed.get(name) is None or brains._signing_in(name):
        assert asyncio.get_running_loop().time() < deadline, "the sign-in was never settled"
        await asyncio.sleep(0.01)
    return brains._signed[name]


WINDOWS_OR_MAC = pytest.mark.skipif(os.name != "nt" and sys.platform != "darwin", reason="a sign-in window is a Mac's or Windows'")


@WINDOWS_OR_MAC
async def test_antigravitys_sign_in_is_found_in_the_system_store_while_its_window_stays_open(tmp_path, monkeypatch):
    item, marker = [None], tmp_path / "signed-in"
    brains, made, back = antigravity_sign_in(tmp_path, monkeypatch, signed_in=marker, item=item)
    try:
        assert brains.login("gemini") == {"started": True}
        row = (await brains.list())["clis"][2]
        assert row["signing_in"] is True and row["login_result"] is None
        await asyncio.sleep(0.2)
        assert brains._signing_in("gemini") and made[0].code is None
        item[0] = "20261125114948Z"
        marker.touch()
        assert await _settled(brains) == "done"
        assert made[0].released and not made[0].stopped and made[0].code is None, "the window is the owner's to close"
        assert back == ["gemini"] and brains.logged_in("gemini") is True
        await brains.list()
        if brains._model_refresh:
            await asyncio.wait_for(brains._model_refresh, 5)
        row = (await brains.list())["clis"][2]
        assert row["signing_in"] is False and row["login_result"] == "done" and row["available"] is True
    finally:
        await brains.aclose()


@WINDOWS_OR_MAC
async def test_an_item_already_there_is_no_sign_in_until_it_is_written_anew(tmp_path, monkeypatch):
    item = ["20261125090000Z"]
    marker = tmp_path / "changed"
    brains, made, back = antigravity_sign_in(tmp_path, monkeypatch, signed_in=marker, item=item)
    try:
        assert brains.login("gemini", again=True) == {"started": True}
        deadline = asyncio.get_running_loop().time() + 10
        while "gemini" not in brains.signins._cache:
            assert asyncio.get_running_loop().time() < deadline, "agy was never asked"
            await asyncio.sleep(0.01)
        await asyncio.sleep(0.1)
        assert brains._signing_in("gemini") and brains._signed.get("gemini") is None and back == []
        assert brains.logged_in("gemini") is False
        item[0] = "20261125114948Z"
        marker.touch()
        assert await _settled(brains) == "done" and back == ["gemini"]
    finally:
        await brains.aclose()


@WINDOWS_OR_MAC
async def test_antigravitys_sign_in_kept_where_no_item_says_is_found_by_asking_agy(tmp_path, monkeypatch):
    brains, made, back = antigravity_sign_in(tmp_path, monkeypatch, signed_in=True, item=[None])
    try:
        brains.login("gemini")
        assert await _settled(brains) == "done"
        assert made[0].released and not made[0].stopped and back == ["gemini"]
        assert brains.logged_in("gemini") is True and brains.signins.current("gemini").legacy
    finally:
        await brains.aclose()


@WINDOWS_OR_MAC
@pytest.mark.parametrize("code", [0, 1])
@pytest.mark.parametrize("signed", [True, False])
async def test_antigravitys_window_closed_is_judged_by_its_sign_in_not_its_exit(tmp_path, monkeypatch, signed, code):
    item = [None]
    marker = tmp_path / "changed"
    brains, made, back = antigravity_sign_in(tmp_path, monkeypatch, signed_in=marker, item=item, look_s=60, delay=0.3)
    try:
        brains.login("gemini")
        if signed:
            marker.touch()
            item[0] = "20261125114948Z"
        made[0].finish(code)
        if not signed:
            await asyncio.sleep(0.1)
            row = (await brains.list())["clis"][2]
            assert row["signing_in"] is True and row["login_result"] is None
        assert await _settled(brains) == ("done" if signed else "stopped")
        assert back == (["gemini"] if signed else [])
    finally:
        await brains.aclose()


class SlowToEnd(SignInProcess):
    def terminate(self):
        self.stopped = True


@WINDOWS_OR_MAC
async def test_a_window_this_app_ended_is_never_settled_done(tmp_path, monkeypatch):
    item = [None]
    brains, made, back = antigravity_sign_in(tmp_path, monkeypatch, signed_in=False, item=item, window=SlowToEnd)
    try:
        brains.login("gemini")
        brains.cancel_login("gemini")
        item[0] = "20261125114948Z"
        await asyncio.sleep(0.2)
        assert brains._signed.get("gemini") is None and back == []
        made[0].finish(1)
        deadline = asyncio.get_running_loop().time() + 5
        while "gemini" in brains._signing:
            assert asyncio.get_running_loop().time() < deadline
            await asyncio.sleep(0.01)
        assert brains._signed.get("gemini") is None and not brains._cancelled, "a cancel tells no failure and stays its own"
        item[0] = None
        brains.login("gemini")
        made[1].finish(1)
        assert await _settled(brains) == "stopped"
    finally:
        await brains.aclose()


@WINDOWS_OR_MAC
async def test_a_look_that_fails_after_the_window_closed_still_settles(tmp_path, monkeypatch):
    told = []
    brains, made, back = antigravity_sign_in(tmp_path, monkeypatch, signed_in=False, item=[None], look_s=60)
    brains.notify = lambda method, payload: told.append(method)

    async def failing(*args, **kwargs):
        raise PermissionError("an unreadable folder on PATH")

    monkeypatch.setattr(brains, "_sign_in_there", failing)
    try:
        brains.login("gemini")
        told.clear()
        made[0].finish(1)
        assert await _settled(brains) == "stopped" and told == ["brains.changed"]
    finally:
        await brains.aclose()


@WINDOWS_OR_MAC
async def test_agy_is_asked_less_often_the_longer_its_window_stays_open(tmp_path, monkeypatch):
    from raphael_core.agent.cli import discovery

    now = [0.0]
    item = [None]
    brains, made, back = antigravity_sign_in(tmp_path, monkeypatch, signed_in=False, item=item, clock=lambda: now[0])
    asks = []

    async def ask(command):
        asks.append(now[0])
        return [] if item[0] else None

    monkeypatch.setattr(brains, "_ask_antigravity", ask)

    async def at(moment, expected):
        now[0] = moment
        await asyncio.sleep(0.1)
        assert len(asks) == expected, (moment, asks)

    try:
        brains.login("gemini")
        await at(0, 1)
        await at(discovery.SIGNIN_ASK_S - 1, 1)
        await at(discovery.SIGNIN_ASK_S, 2)
        await at(discovery.SIGNIN_ASK_FAST_FOR_S, 3)
        await at(discovery.SIGNIN_ASK_FAST_FOR_S + discovery.SIGNIN_ASK_S, 3)
        await at(discovery.SIGNIN_ASK_FAST_FOR_S + discovery.SIGNIN_ASK_LATER_S, 4)
        await at(discovery.SIGNIN_ASK_UNTIL_S + 1, 4)
        await at(discovery.SIGNIN_ASK_UNTIL_S + 10 * discovery.SIGNIN_ASK_LATER_S, 4)
        item[0] = "20261125114948Z"
        assert await _settled(brains) == "done"
    finally:
        await brains.aclose()


def test_a_released_mac_window_is_never_ended_by_the_sign_in_time(tmp_path):
    import threading
    from raphael_core.agent.cli.terminal_login import TerminalSignIn
    ok = lambda args, **kwargs: subprocess.CompletedProcess(args, 0)  # noqa: E731
    window = TerminalSignIn(["agy"], opener=ok, timeout_s=0.02, poll_s=0.01)
    window.release()
    ended = []
    follow = threading.Thread(target=lambda: ended.append(window.wait()))
    follow.start()
    follow.join(0.2)
    assert follow.is_alive() and window.poll() is None, "the time a sign-in may take ended it"
    (window.folder / "code.part").write_text("0\n", encoding="utf-8")
    os.replace(window.folder / "code.part", window.folder / "code")
    follow.join(5)
    assert ended == [0] and not window.folder.exists()


@pytest.mark.skipif(os.name != "nt", reason="Windows priority classes")
async def test_a_cli_brain_gives_way_to_the_owners_window(monkeypatch):
    from raphael_core.agent.cli import process as cli_process
    seen = {}

    async def stop_here(*args, **kwargs):
        seen.update(kwargs)
        raise OSError("Synthetic spawn stop")

    monkeypatch.setattr(cli_process.asyncio, "create_subprocess_exec", stop_here)
    with pytest.raises(OSError):
        await cli_process.Child(["sample"]).start()
    assert seen["creationflags"] & subprocess.BELOW_NORMAL_PRIORITY_CLASS


@pytest.mark.skipif(os.name != "nt", reason="Windows priority classes")
@pytest.mark.parametrize("start", ["model list", "run"])
async def test_antigravity_starts_at_normal_priority_since_below_it_it_never_answers(monkeypatch, tmp_path, start):
    from raphael_core.agent.cli import process as cli_process
    from raphael_core.agent.cli.drivers import Driver
    from raphael_core.agent.cli.models import antigravity_models
    seen = []
    spawn = cli_process.asyncio.create_subprocess_exec

    async def stop_here(*args, **kwargs):
        if args[0] != "agy":
            return await spawn(*args, **kwargs)
        seen.append(kwargs)
        raise OSError("Synthetic spawn stop")

    monkeypatch.setattr(cli_process.asyncio, "create_subprocess_exec", stop_here)
    if start == "model list":
        with pytest.raises(OSError):
            await antigravity_models(["agy"], {}, tmp_path / "settings.json", gemini_dir=tmp_path / ".gemini", cwd=tmp_path)
    else:
        owner = str(tmp_path / "owner")
        driver = Driver("gemini", ["agy"], environ={"HOME": owner, "USERPROFILE": owner})

        async def permission(value):
            return "once"

        try:
            [event async for event in driver.run(user="question", system="persona", endpoint="http://127.0.0.1:1/mcp",
                                                 token="ephemeral", permission=permission)]
        except OSError:
            pass
    assert seen
    assert seen[0]["creationflags"] & subprocess.CREATE_NO_WINDOW
    assert not seen[0]["creationflags"] & subprocess.BELOW_NORMAL_PRIORITY_CLASS


def test_a_vendor_cli_waits_for_our_tools_as_long_as_the_loop_gives_a_call_in_flight():
    from raphael_core.agent.cli.drivers import MCP_TOOL_S
    from raphael_core.agent.cli.loop import CLI_TOOL_S
    assert MCP_TOOL_S == CLI_TOOL_S


def test_a_mac_signs_in_in_a_terminal_window_that_reports_how_the_cli_ended(tmp_path):
    from pathlib import Path
    from raphael_core.agent.cli.process import API_KEYS
    from raphael_core.agent.cli.terminal_login import TerminalSignIn
    opened = []
    sign_in = TerminalSignIn(["fake node", "entry.js", "login"], opener=lambda args, **kwargs: opened.append(args)
                             or subprocess.CompletedProcess(args, 0), poll_s=0.01)
    script = Path(opened[0][-1])
    assert opened[0][:3] == ["/usr/bin/open", "-a", "Terminal"] and script.suffix == ".command"
    text = script.read_text(encoding="utf-8")
    assert "'fake node' entry.js login" in text and all(key in text.split("unset ", 1)[1].splitlines()[0] for key in API_KEYS)
    assert sign_in.poll() is None
    (sign_in.folder / "code").write_text("0\n", encoding="utf-8")
    assert sign_in.wait() == 0 and sign_in.poll() == 0 and not sign_in.folder.exists()


@pytest.mark.skipif(os.name == "nt", reason="a Mac's Terminal window; on Windows os.kill(pid, 0) sends CTRL_C_EVENT to the console")
def test_a_mac_window_closed_by_its_close_button_ends_hung_up(tmp_path):
    from raphael_core.agent.cli.terminal_login import HUNG_UP, TerminalSignIn
    ok = lambda args, **kwargs: subprocess.CompletedProcess(args, 0)  # noqa: E731
    window = TerminalSignIn(["agy"], opener=ok, poll_s=0.01)
    text = (window.folder / "sign-in.command").read_text(encoding="utf-8")
    assert f"; exit {HUNG_UP}' HUP" in text and text.index("trap ") < text.index("\nagy\n")
    (window.folder / "pid").write_text(f"{os.getpid()}\n", encoding="utf-8")
    assert window.poll() is None
    ended = subprocess.Popen([sys.executable, "-c", "pass"])
    ended.wait()
    (window.folder / "pid").write_text(f"{ended.pid}\n", encoding="utf-8")
    assert window.poll() == HUNG_UP and window.wait() == HUNG_UP and not window.folder.exists()


def test_a_terminal_window_is_never_looked_at_through_os_kill_on_windows(tmp_path, monkeypatch):
    from raphael_core.agent.cli import terminal_login
    from raphael_core.agent.cli.terminal_login import TerminalSignIn
    ok = lambda args, **kwargs: subprocess.CompletedProcess(args, 0)  # noqa: E731
    window = TerminalSignIn(["agy"], opener=ok, poll_s=0.01)
    (window.folder / "pid").write_text(f"{os.getpid()}\n", encoding="utf-8")
    sent = []
    monkeypatch.setattr(terminal_login.os, "name", "nt")
    monkeypatch.setattr(terminal_login.os, "kill", lambda *args: sent.append(args))
    assert window.poll() is None
    window.terminate()
    assert sent == [] and window.wait() == 1


def test_a_mac_sign_in_that_is_stopped_or_cannot_open_ends_as_a_failure(tmp_path):
    from raphael_core.agent.cli.terminal_login import TerminalSignIn
    ok = lambda args, **kwargs: subprocess.CompletedProcess(args, 0)  # noqa: E731
    sign_in = TerminalSignIn(["codex", "login"], opener=ok)
    sign_in.terminate()
    assert sign_in.wait() == 1
    timed_out = TerminalSignIn(["codex", "login"], opener=ok, timeout_s=0.02, poll_s=0.01)
    assert timed_out.wait() == 1
    with pytest.raises(OSError):
        TerminalSignIn(["codex", "login"], opener=lambda args, **kwargs: subprocess.CompletedProcess(args, 1))
