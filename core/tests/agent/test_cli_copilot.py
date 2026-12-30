import json
import os
import sys

import pytest
from cli_signin_kit import command as cli_command

from raphael_core.agent.cli.brains import BRAINS
from raphael_core.agent.cli.discovery import CliBrains, brain_ref
from raphael_core.agent.cli.drivers import Driver, Event
from raphael_core.brain.model_ref import CLI_NAMES

ENDPOINT = "http://127.0.0.1:1/mcp"
COMPUTER = "http://127.0.0.1:2/mcp"
BUILT_IN = ("bash,powershell,list_bash,list_powershell,read_bash,read_powershell,stop_bash,stop_powershell,write_bash,"
            "write_powershell,apply_patch,create,edit,view,str_replace_editor,list_agents,read_agent,task,write_agent,"
            "ask_user,glob,grep,rg,skill,web_fetch,store_memory,vote_memory,read_memories")
LOCKED = ["--acp", "--stdio", "--no-auto-update", "--disable-builtin-mcps", "--no-ask-user", f"--excluded-tools={BUILT_IN}",
          "--deny-tool=shell,write,read,url,memory"]
OUTSIDE = {"COPILOT_GITHUB_TOKEN": "never-child", "GH_TOKEN": "never-child", "GITHUB_TOKEN": "never-child",
           "COPILOT_ALLOW_ALL": "true", "COPILOT_PROVIDER_BASE_URL": "http://127.0.0.1:9/v1", "COPILOT_HOME": "elsewhere"}
SUFFIX = ".exe" if sys.platform == "win32" else ""


def test_copilot_is_a_cli_brain_named_by_its_own_command():
    assert brain_ref("cli:copilot:gpt-5") == ("copilot", "gpt-5")
    assert brain_ref("cli:copilot") == ("copilot", None)
    assert CLI_NAMES["copilot"] == "GitHub Copilot"
    assert BRAINS["copilot"].login_command == "copilot login"


def launcher(folder):
    folder.mkdir(parents=True)
    path = folder / ("copilot" + SUFFIX)
    path.write_text("#!/bin/sh\n", encoding="utf-8")
    path.chmod(0o755)
    return path


def test_copilot_is_never_the_editors_installer_shim(tmp_path):
    launcher(tmp_path / "Code" / "bin" / "copilot-shim")
    environ = {"PATH": str(tmp_path / "Code" / "bin" / "copilot-shim"), "LOCALAPPDATA": str(tmp_path / "local")}
    assert CliBrains(home=tmp_path / "home", environ=environ).command("copilot") is None
    real = launcher(tmp_path / "home" / ".local" / "bin")
    assert CliBrains(home=tmp_path / "home", environ=environ).command("copilot") == [str(real.resolve())]


def test_copilot_is_found_where_its_windows_installer_puts_it(tmp_path):
    real = launcher(tmp_path / "local" / "GitHubCopilotCLI")
    brains = CliBrains(home=tmp_path / "home", environ={"PATH": "", "LOCALAPPDATA": str(tmp_path / "local")})
    assert brains.command("copilot") == [str(real.resolve())]


@pytest.mark.parametrize("moved", [False, True])
def test_copilot_rechecks_its_session_when_the_config_stamp_changes(tmp_path, moved):
    folder = tmp_path / "moved" if moved else tmp_path / "home" / ".copilot"
    brains = CliBrains(home=tmp_path / "home", commands={"copilot": cli_command(tmp_path, "copilot", "signed_out")},
                       environ={"PATH": "", **({"COPILOT_HOME": str(folder)} if moved else {})})
    assert brains.logged_in("copilot") is False and brains._credential_stamp("copilot") == (None,)
    cli_command(tmp_path, "copilot")
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "config.json").write_text("not json", encoding="utf-8")
    os.utime(folder / "config.json", ns=(10**9, 10**9))
    assert brains.logged_in("copilot") is True and brains._credential_stamp("copilot") == (10**9,)


def test_copilot_signs_in_with_its_login_command_in_a_visible_console(tmp_path, monkeypatch):
    from raphael_core.agent.cli import discovery
    from .test_cli_brains import SignInProcess
    if os.name != "nt":
        pytest.skip("Windows visible console contract")
    calls = []
    monkeypatch.setattr(discovery.subprocess, "Popen", lambda *args, **kwargs: calls.append((args, kwargs)) or SignInProcess(held=False))
    brains = CliBrains(home=tmp_path, environ={**OUTSIDE, "PATH": ""}, commands={"copilot": ["copilot.exe"]})
    assert brains.login("copilot") == {"started": True}
    assert calls[0][0][0] == ["copilot.exe", "login"]
    assert calls[0][1]["creationflags"] & discovery.subprocess.CREATE_NEW_CONSOLE
    assert not {"COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"} & set(calls[0][1]["env"])


FAKE_COPILOT = r'''import json, os, sys
from pathlib import Path
mode, record = sys.argv[1], Path(sys.argv[2])
rules = Path.cwd() / "AGENTS.md"
seen = {"args": sys.argv[3:], "cwd": os.getcwd(), "rules": rules.read_text(encoding="utf-8") if rules.exists() else None,
        "env": {key: value for key, value in os.environ.items() if key.startswith(("COPILOT_", "GH_", "GITHUB_"))},
        "home": {key: os.environ.get(key) for key in ("HOME", "USERPROFILE", "APPDATA")}, "received": []}
def receive():
    line = sys.stdin.readline()
    if not line:
        sys.exit(0)
    seen["received"].append(json.loads(line))
    record.write_text(json.dumps(seen), encoding="utf-8")
    return seen["received"][-1]
def send(value):
    print(json.dumps(value), flush=True)
def reply(packet, result):
    send({"jsonrpc": "2.0", "id": packet["id"], "result": result})
reply(receive(), {"protocolVersion": 1, "agentCapabilities": {"loadSession": True}})
opened = receive()
if mode == "signed_out":
    send({"jsonrpc": "2.0", "id": opened["id"], "error": {"code": -32000, "message": "Authentication required"}})
    sys.exit(0)
if mode == "options":
    reply(opened, {"sessionId": "s1", "configOptions": [{"id": "mode", "name": "Mode", "category": "mode", "type": "select",
          "currentValue": "agent", "options": [{"value": "agent", "name": "Agent"}]},
        {"id": "model", "name": "Model", "category": "model", "type": "select", "currentValue": "gpt-5", "options": [
          {"value": "auto", "name": "Auto"},
          {"group": "anthropic", "name": "Anthropic", "options": [{"value": "claude-sonnet-4.5", "name": "Claude Sonnet 4.5"}]},
          {"value": "gpt-5", "name": "GPT-5"}, {"value": "bad id!", "name": "Not a model"}]}]})
    receive()
if mode == "models":
    reply(opened, {"sessionId": "s1", "models": {"currentModelId": "claude-sonnet-4.5", "availableModels": [
        {"modelId": "claude-sonnet-4.5", "name": "Claude Sonnet 4.5"}, {"modelId": "gemini-3-pro", "name": "Gemini 3 Pro"}]}})
    receive()
reply(opened, {"sessionId": "s1"})
prompt = receive()
send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "s1", "update": {
    "sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "ok"}}}})
reply(prompt, {"stopReason": "end_turn"})
'''


@pytest.fixture
def copilot(tmp_path):
    script = tmp_path / "copilot.py"
    script.write_text(FAKE_COPILOT, encoding="utf-8")
    record = tmp_path / "record.json"
    return lambda mode: [sys.executable, str(script), mode, str(record)], lambda: json.loads(record.read_text(encoding="utf-8"))


@pytest.mark.parametrize("computer,allowed", [(None, "raphael"), (COMPUTER, "raphael,computer")])
async def test_a_copilot_run_has_its_own_home_and_only_raphaels_tools(tmp_path, copilot, computer, allowed):
    command, seen = copilot
    workspace = tmp_path / "conversation" / "copilot"
    runner = {key: value for key, value in os.environ.items() if not key.upper().startswith(("GH_", "GITHUB_"))}
    driver = Driver("copilot", command("answer"), model="gpt-5", environ={**runner, **OUTSIDE})
    events = [event async for event in driver.run(user="question", system="persona", endpoint=ENDPOINT, token="ephemeral",
                                                  permission=None, cwd=str(workspace), computer_endpoint=computer)]
    assert events[-1] == Event("final", "ok")
    said = seen()
    assert said["args"] == [*LOCKED, f"--allow-tool={allowed}", "--model=gpt-5"]
    assert said["env"] == {"COPILOT_HOME": str(workspace / "home")}
    assert os.path.realpath(said["cwd"]) == os.path.realpath(workspace / "workspace") and said["rules"] == "persona"
    assert said["received"][0]["params"]["clientCapabilities"] == {"fs": {"readTextFile": False, "writeTextFile": False},
                                                                   "terminal": False}


async def test_a_copilot_run_has_a_home_of_its_own_so_the_accounts_skill_folders_stay_out(tmp_path, copilot):
    command, seen = copilot
    workspace = tmp_path / "conversation" / "copilot"
    driver = Driver("copilot", command("answer"), environ={**os.environ, "HOME": "owner", "USERPROFILE": "owner", "APPDATA": "signed-in"})
    events = [event async for event in driver.run(user="question", system="persona", endpoint=ENDPOINT, token="ephemeral",
                                                  permission=None, cwd=str(workspace))]
    assert events[-1] == Event("final", "ok")
    profile = workspace / "profile"
    assert seen()["home"] == {"HOME": str(profile), "USERPROFILE": str(profile), "APPDATA": "signed-in"}
    assert profile.is_dir() and not any(profile.iterdir())


async def test_a_copilot_run_without_a_chosen_model_uses_its_own_default(tmp_path, copilot):
    command, seen = copilot
    driver = Driver("copilot", command("answer"), environ=dict(os.environ))
    events = [event async for event in driver.run(user="question", system="persona", endpoint=ENDPOINT, token="ephemeral",
                                                  permission=None, cwd=str(tmp_path / "conversation" / "copilot"))]
    assert events[-1] == Event("final", "ok") and not any(arg.startswith("--model") for arg in seen()["args"])


@pytest.mark.parametrize("mode,rows", [
    ("options", [("cli:copilot:auto", "Auto", "GitHub", False),
                 ("cli:copilot:claude-sonnet-4.5", "Claude Sonnet 4.5", "Anthropic", False),
                 ("cli:copilot:gpt-5", "GPT-5", "OpenAI", True)]),
    ("models", [("cli:copilot:claude-sonnet-4.5", "Claude Sonnet 4.5", "Anthropic", True),
                ("cli:copilot:gemini-3-pro", "Gemini 3 Pro", "Google", False)]),
])
async def test_copilot_models_are_the_ones_its_new_session_offers(tmp_path, copilot, mode, rows):
    command, seen = copilot
    brains = CliBrains(home=tmp_path / "home", environ={**OUTSIDE, "PATH": ""}, commands={"copilot": command(mode)})
    models = await BRAINS["copilot"].list_models(brains, brains.command("copilot"))
    assert [(row["id"], row["name"], row["provider"], row["is_default"]) for row in models] == rows
    assert all(brain_ref(row["id"]) for row in models) and not any(row.get("reasoning_efforts") for row in models)
    said = seen()
    assert said["args"] == [*LOCKED, "--allow-tool=raphael"]
    assert said["env"] == {"COPILOT_HOME": str(tmp_path / "home" / ".raphael" / "cli-workspaces" / "models" / "copilot" / "home")}
    assert said["received"][1]["params"]["mcpServers"] == []
    assert not [packet for packet in said["received"] if packet.get("method") == "session/prompt"]


async def test_a_signed_out_copilot_lists_no_models(tmp_path, copilot):
    command, _ = copilot
    brains = CliBrains(home=tmp_path / "home", environ={"PATH": ""}, commands={"copilot": command("signed_out")})
    with pytest.raises(ValueError, match="model_list_unavailable"):
        await BRAINS["copilot"].list_models(brains, brains.command("copilot"))
