import json
import os
import sys

import pytest

from raphael_core.agent.cli.brains import BRAINS
from raphael_core.agent.cli.brains.cursor import cursor_verdict
from raphael_core.agent.cli.discovery import CliBrains, brain_ref
from raphael_core.agent.cli.drivers import Driver, Event, cursor_home
from raphael_core.agent.cli.models import cursor_models, cursor_rows
from raphael_core.brain.meter import Usage, cursor as cursor_usage
from raphael_core.brain.model_ref import CLI_NAMES
from raphael_core.failures import classify

ENDPOINT = "http://127.0.0.1:1/mcp"
DENIED = ["Shell(*)", "Read(**)", "Write(**)", "WebFetch(*)"]
USAGE = {"inputTokens": 1200, "outputTokens": 80, "cacheReadTokens": 9000, "cacheWriteTokens": 300, "reasoningTokens": 40}


def test_cursor_is_a_cli_brain_named_by_its_own_command():
    assert brain_ref("cli:cursor:sonnet-4.5") == ("cursor", "sonnet-4.5")
    assert brain_ref("cli:cursor") == ("cursor", None)
    assert brain_ref("cli:agent:sonnet-4.5") is None
    assert CLI_NAMES["cursor"] == "Cursor"
    assert BRAINS["cursor"].login_command == "cursor-agent login"


def test_cursor_runs_the_newest_version_with_the_node_beside_it(tmp_path):
    root = tmp_path / "local" / "cursor-agent"

    def version(name, *, script=True):
        folder = root / "versions" / name
        folder.mkdir(parents=True)
        (folder / "node.exe").touch()
        if script:
            (folder / "index.js").touch()
        return folder

    version("2026.11.20-aaa111")
    version("2026.9.30-ccc333")
    newest = version("2026.12.02-5c6ebdc")
    version("2026.12.03-ddd444", script=False)
    version("2026.12.04-not-a-build")
    (root / "versions" / "promote-staged.cmd").touch()
    (root / "cursor-agent.cmd").write_text("@powershell -File cursor-agent.ps1 %*", encoding="utf-8")
    (root / "agent.cmd").write_text("@powershell -File agent.ps1 %*", encoding="utf-8")
    brains = CliBrains(home=tmp_path, environ={"LOCALAPPDATA": str(tmp_path / "local"), "PATH": ""})
    assert brains.command("cursor") == [str(newest / "node.exe"), str(newest / "index.js")]


@pytest.mark.skipif(sys.platform == "win32", reason="the linked launcher of macOS and Linux")
def test_cursor_is_found_through_its_link_on_mac_and_linux(tmp_path):
    target = tmp_path / "home" / ".local" / "share" / "cursor-agent" / "versions" / "2026.12.02-5c6ebdc" / "cursor-agent"
    target.parent.mkdir(parents=True)
    target.write_text("#!/bin/sh\n", encoding="utf-8")
    target.chmod(0o755)
    link = tmp_path / "home" / ".local" / "bin" / "cursor-agent"
    link.parent.mkdir(parents=True)
    link.symlink_to(target)
    brains = CliBrains(home=tmp_path / "home", environ={"PATH": ""})
    assert brains.command("cursor") == [str(target.resolve())]


@pytest.mark.parametrize("said,verdict", [
    ({"status": "authenticated", "isAuthenticated": True, "hasAccessToken": True, "userInfo": {"email": "someone@example.com"}}, True),
    ({"status": "partially-authenticated", "isAuthenticated": False, "hasAccessToken": True}, False),
    ({"status": "unauthenticated", "isAuthenticated": False, "hasAccessToken": False, "message": "Not logged in"}, False),
    ({"status": "error", "message": "Network unreachable"}, None),
])
def test_cursor_status_says_whether_it_is_signed_in(said, verdict):
    assert cursor_verdict(json.dumps(said, indent=2)) is verdict
    assert cursor_verdict("\x1b[2mUpdate available\x1b[22m\n" + json.dumps(said)) is verdict


def test_cursor_status_that_is_not_json_says_nothing():
    assert cursor_verdict("") is None and cursor_verdict("Error: something broke") is None and cursor_verdict("[1, 2]") is None


def status_rig(tmp_path):
    said, asked = tmp_path / "said.json", tmp_path / "asked"
    script = tmp_path / "cursor_status.py"
    script.write_text(f'''import sys
from pathlib import Path
asked = Path({str(asked)!r})
asked.write_text(str(int(asked.read_text()) + 1) if asked.exists() else "1")
assert sys.argv[1:] == ["status", "--format", "json"]
print(Path({str(said)!r}).read_text())
''', encoding="utf-8")
    files = [tmp_path / "roaming" / "Cursor" / "auth.json", tmp_path / "xdg" / "cursor" / "auth.json",
             tmp_path / "home" / ".cursor" / "auth.json"]
    brains = CliBrains(home=tmp_path / "home", commands={"cursor": [sys.executable, str(script)]},
                       environ={"APPDATA": str(tmp_path / "roaming"), "XDG_CONFIG_HOME": str(tmp_path / "xdg"), "PATH": ""})
    return brains, files, said, lambda: int(asked.read_text()) if asked.exists() else 0


def test_cursor_sign_in_comes_from_its_status_once_per_change_of_its_sign_in_file(tmp_path):
    brains, files, said, asked = status_rig(tmp_path)
    said.write_text(json.dumps({"status": "authenticated", "isAuthenticated": True}), encoding="utf-8")
    assert brains.logged_in("cursor") is True and asked() == 1
    for path in files:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("{}", encoding="utf-8")
    assert brains.logged_in("cursor") is True and asked() == 2
    assert brains.logged_in("cursor") is True and asked() == 2
    said.write_text(json.dumps({"status": "unauthenticated", "isAuthenticated": False}), encoding="utf-8")
    for path in files:
        os.utime(path, ns=(10**9, 10**9))
    assert brains.logged_in("cursor") is False and asked() == 3
    said.write_text(json.dumps({"status": "error", "message": "offline"}), encoding="utf-8")
    brains.invalidate("cursor")
    assert brains.logged_in("cursor") is False and asked() == 4
    said.write_text(json.dumps({"isAuthenticated": True, "status": "authenticated"}))
    brains.invalidate("cursor")
    assert brains.logged_in("cursor") is True and asked() == 5


async def test_cursor_row_offers_its_own_sign_in_command(tmp_path):
    brains, files, said, _ = status_rig(tmp_path)
    said.write_text(json.dumps({"status": "unauthenticated", "isAuthenticated": False}))
    row = next(item for item in (await brains.list())["clis"] if item["id"] == "cursor")
    await brains.aclose()
    assert row["name"] == "Cursor" and row["login_command"] == "cursor-agent login"
    assert row["installed"] and row["logged_in"] is False and not row["available"]


def test_cursor_signs_in_with_its_login_command_in_a_visible_console(tmp_path, monkeypatch):
    from raphael_core.agent.cli import discovery
    from .test_cli_brains import SignInProcess
    if os.name != "nt":
        pytest.skip("Windows visible console contract")
    calls = []
    monkeypatch.setattr(discovery.subprocess, "Popen", lambda *args, **kwargs: calls.append((args, kwargs)) or SignInProcess(held=False))
    brains = CliBrains(home=tmp_path, environ={"CURSOR_API_KEY": "secret", "PATH": ""}, commands={"cursor": ["node.exe", "index.js"]})
    assert brains.login("cursor") == {"started": True}
    assert calls[0][0][0] == ["node.exe", "index.js", "login"]
    assert calls[0][1]["creationflags"] & discovery.subprocess.CREATE_NEW_CONSOLE
    assert "CURSOR_API_KEY" not in calls[0][1]["env"]


def test_disconnecting_cursor_forgets_the_server_token_of_every_conversation(tmp_path):
    kept = tmp_path / ".raphael" / "cli-workspaces" / "1" / "cli" / "2" / "cursor" / "workspace" / ".cursor" / "mcp.json"
    kept.parent.mkdir(parents=True)
    kept.write_text(json.dumps({"mcpServers": {"raphael": {"headers": {"Authorization": "Bearer old"}}}}), encoding="utf-8")
    brains = CliBrains(home=tmp_path, environ={}, commands={"cursor": ["fake"]})
    assert brains.disconnect("cursor") == {"disconnected": True}
    assert not kept.exists() and brains.disconnected("cursor")


MODELS = ("\x1b[1mAvailable models\x1b[22m\n\n"
          "\x1b[36mauto\x1b[39m - Auto\n"
          "composer-1 - Composer 1 \x1b[2m(current)\x1b[22m\n"
          "sonnet-4.5 - Claude 4.5 Sonnet (default)\n"
          "gpt-5 - GPT-5\n"
          "gemini-2.5-pro\n"
          "grok-4 - Grok 4\n"
          "bad id! - Not a model\n\n"
          "\x1b[2mTip: use --model <id> (or /model in interactive mode) to switch.\x1b[22m\n")


def test_cursor_model_list_is_read_from_its_plain_listing():
    rows = cursor_rows(MODELS)
    assert [(row["id"], row["name"], row["provider"], row["is_default"]) for row in rows] == [
        ("cli:cursor:auto", "Auto", "Cursor", False),
        ("cli:cursor:composer-1", "Composer 1", "Cursor", True),
        ("cli:cursor:sonnet-4.5", "Claude 4.5 Sonnet", "Anthropic", False),
        ("cli:cursor:gpt-5", "GPT-5", "OpenAI", False),
        ("cli:cursor:gemini-2.5-pro", "gemini-2.5-pro", "Google", False),
        ("cli:cursor:grok-4", "Grok 4", "xAI", False)]
    assert all(brain_ref(row["id"]) for row in rows) and not any(row.get("reasoning_efforts") for row in rows)
    assert [row["is_default"] for row in cursor_rows("auto - Auto\nsonnet-4.5 - Sonnet (default)\n")] == [False, True]


@pytest.mark.parametrize("listing,code,expected", [
    (MODELS, 0, "listed"),
    ("Error: Authentication required. Run 'cursor-agent login', pass --api-key/--auth-token, or set CURSOR_API_KEY/CURSOR_AUTH_TOKEN.", 1, "signed_out"),
    ("Failed to load models: fetch failed", 1, "model_list_unavailable"),
])
async def test_cursor_models_are_asked_of_the_cli_and_a_signed_out_one_is_told_apart(tmp_path, listing, code, expected):
    script = tmp_path / "cursor_models.py"
    script.write_text(f'''import os, sys
assert sys.argv[1:] == ["models"] and os.environ["CURSOR_INVOKED_AS"] == "cursor-agent"
print({listing!r}, file=sys.stdout if {code} == 0 else sys.stderr)
sys.exit({code})
''', encoding="utf-8")
    if expected == "listed":
        assert await cursor_models([sys.executable, str(script)], dict(os.environ), cwd=tmp_path) == cursor_rows(MODELS)
    else:
        with pytest.raises(ValueError, match=expected):
            await cursor_models([sys.executable, str(script)], dict(os.environ), cwd=tmp_path)


def test_cursor_usage_counts_new_input_apart_from_the_cache():
    assert cursor_usage(USAGE) == Usage(input=1200, cache_read=9000, cache_write=300, output=80, reasoning=40)
    assert cursor_usage(None) == Usage()


def test_cursor_keeps_its_own_settings_but_never_widens_what_it_may_do(tmp_path):
    config = tmp_path / "config" / "cli-config.json"
    config.parent.mkdir(parents=True)
    config.write_text(json.dumps({"version": 1, "editor": {"vimMode": True}, "approvalMode": "unrestricted",
                                  "permissions": {"allow": ["Shell(*)"], "deny": []}, "autoAcceptWebSearch": True,
                                  "sandbox": {"mode": "disabled", "readBoundary": "system"}}), encoding="utf-8")
    project, folder = cursor_home(tmp_path, ENDPOINT, "ephemeral", "persona", computer_endpoint="http://127.0.0.1:2/mcp")
    settings = json.loads(config.read_text(encoding="utf-8"))
    assert folder == tmp_path / "config" and project == tmp_path / "workspace"
    assert settings["version"] == 1 and settings["editor"] == {"vimMode": True}
    assert settings["approvalMode"] == "allowlist" and settings["autoAcceptWebSearch"] is False
    assert settings["permissions"] == {"allow": ["Mcp(raphael:*)", "Mcp(computer:*)"], "deny": DENIED}
    assert settings["sandbox"] == {"mode": "disabled", "readBoundary": "workspace"}
    servers = json.loads((project / ".cursor" / "mcp.json").read_text(encoding="utf-8"))["mcpServers"]
    assert servers == {"raphael": {"url": ENDPOINT, "headers": {"Authorization": "Bearer ephemeral"}},
                       "computer": {"url": "http://127.0.0.1:2/mcp", "headers": {"Authorization": "Bearer ephemeral"}}}
    assert (project / "AGENTS.md").read_text(encoding="utf-8") == "persona"
    config.write_text("not json", encoding="utf-8")
    cursor_home(tmp_path, ENDPOINT, "ephemeral", "persona\nrules\n")
    settings = json.loads(config.read_text(encoding="utf-8"))
    assert settings["permissions"] == {"allow": ["Mcp(raphael:*)"], "deny": DENIED}
    assert (project / "AGENTS.md").read_bytes() == b"persona\nrules\n", "the bytes Cursor reads are the bytes measured"


FAKE_CURSOR = r'''import json, os, sys
from pathlib import Path
mode, record = sys.argv[1], Path(sys.argv[2])
args = sys.argv[3:]
workspace = Path(args[args.index("--workspace") + 1])
config = Path(os.environ["CURSOR_CONFIG_DIR"])
def read(path):
    return path.read_text(encoding="utf-8") if path.exists() else None
record.write_text(json.dumps({"args": args, "cwd": os.getcwd(),
    "env": {key: os.environ[key] for key in ("CURSOR_CONFIG_DIR", "CURSOR_DATA_DIR", "CURSOR_INVOKED_AS", "CURSOR_API_KEY",
                                             "CURSOR_AUTH_TOKEN", "OPENAI_API_KEY") if key in os.environ},
    "home": {key: os.environ.get(key) for key in ("HOME", "USERPROFILE", "APPDATA")},
    "agents": read(workspace / "AGENTS.md"), "mcp": json.loads(read(workspace / ".cursor" / "mcp.json")),
    "config": json.loads(read(config / "cli-config.json"))}), encoding="utf-8")
def send(value): print(json.dumps(value), flush=True)
def say(text, stamp=True, call=None):
    send({"type": "assistant", "message": {"role": "assistant", "content": [{"type": "text", "text": text}]}, "session_id": "next",
          **({"model_call_id": call} if call else {}), **({"timestamp_ms": 1} if stamp else {})})
def tool(subtype, call, body):
    send({"type": "tool_call", "subtype": subtype, "call_id": call, "tool_call": body, "session_id": "next", "timestamp_ms": 1})
def result(text):
    send({"type": "result", "subtype": "success", "duration_ms": 10, "duration_api_ms": 8, "is_error": False, "result": text,
          "session_id": "next", "request_id": "r1", "usage": %(usage)r})
if mode == "signed_out":
    print("Error: Authentication required. Please run 'cursor-agent login' first, or set CURSOR_API_KEY environment variable.", file=sys.stderr, flush=True)
    sys.exit(1)
if mode == "usage_limit":
    print("[resource_exhausted] You've hit your usage limit for this plan.", file=sys.stderr, flush=True)
    sys.exit(1)
if mode == "silent_exit":
    sys.exit(1)
send({"type": "system", "subtype": "init", "apiKeySource": "login", "cwd": os.getcwd(), "session_id": "next",
      "model": "Claude 4.5 Sonnet", "permissionMode": "default"})
send({"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": args[-1]}]}, "session_id": "next"})
if mode in ("replacement", "similar"):
    say("Use the ")
    send({"type": "retry", "subtype": "starting", "is_resume": False})
    if mode == "replacement":
        say("Go east.", stamp=False)
        result("Use the Go east.")
    else:
        result("Use the green path.")
    sys.exit(0)
if mode == "retry":
    say("Partial")
    say("Partial")
    send({"type": "retry", "subtype": "starting", "attempt": 1, "is_resume": False, "session_id": "next"})
    say("Fresh")
    say("Fresh", stamp=False)
    result("PartialFresh")
    sys.exit(0)
if mode == "answer":
    say("Let me ")
    say("look.")
    say("Let me look.")
    mcp = {"name": "raphael-routine_list", "args": {}, "toolCallId": "t1", "providerIdentifier": "raphael::mcpScope:project",
           "toolName": "routine_list"}
    tool("started", "c1", {"mcpToolCall": {"args": mcp}})
    send({"type": "thinking", "subtype": "delta", "text": "PRIVATE-REASONING", "session_id": "next", "timestamp_ms": 1})
    tool("completed", "c1", {"mcpToolCall": {"args": mcp, "result": {"success": {"content": [{"text": {"text": "[]"}}], "isError": False}}}})
    tool("started", "c2", {"readToolCall": {"args": {"path": "notes.txt"}}})
    tool("completed", "c2", {"readToolCall": {"args": {"path": "notes.txt"}, "result": {"rejected": {"reason": "Blocked by permissions configuration"}}}})
    say("Done")
    say("Done")
    say(".")
    say("DoneDone.", stamp=False)
    result("Let me look.DoneDone.")
    sys.exit(0)
result("ok")
''' % {"usage": USAGE}


def cursor_driver(tmp_path, mode, **options):
    script = tmp_path / "cursor_agent.py"
    script.write_text(FAKE_CURSOR, encoding="utf-8")
    record = tmp_path / "record.json"
    environ = {**os.environ, "CURSOR_API_KEY": "never-child", "CURSOR_AUTH_TOKEN": "never-child", "OPENAI_API_KEY": "never-child"}
    return Driver("cursor", [sys.executable, str(script), mode, str(record)], environ=environ, **options), record


async def run(driver, **options):
    values = {"user": "question", "system": "persona", "endpoint": ENDPOINT, "token": "ephemeral", "permission": None, **options}
    return [event async for event in driver.run(**values)]


async def test_cursor_runs_with_a_home_of_its_own_so_the_accounts_skill_folders_stay_out(tmp_path):
    workspace = tmp_path / "conversation" / "cursor"
    script = tmp_path / "cursor_agent.py"
    script.write_text(FAKE_CURSOR, encoding="utf-8")
    record = tmp_path / "record.json"
    driver = Driver("cursor", [sys.executable, str(script), "answer", str(record)],
                    environ={**os.environ, "HOME": "owner", "USERPROFILE": "owner", "APPDATA": "signed-in"})
    await run(driver, cwd=str(workspace))
    profile = workspace / "profile"
    assert json.loads(record.read_text(encoding="utf-8"))["home"] == {"HOME": str(profile), "USERPROFILE": str(profile), "APPDATA": "signed-in"}
    assert profile.is_dir() and not any(profile.iterdir())


async def test_cursor_streams_its_answer_tools_session_and_usage_with_only_raphaels_tools(tmp_path):
    workspace = tmp_path / "conversation" / "cursor"
    driver, record = cursor_driver(tmp_path, "answer", model="sonnet-4.5")
    events = await run(driver, session="previous", cwd=str(workspace))
    seen = json.loads(record.read_text(encoding="utf-8"))
    assert seen["args"] == ["-p", "--output-format", "stream-json", "--stream-partial-output", "--trust", "--approve-mcps",
                            "--workspace", str(workspace / "workspace"), "--model", "sonnet-4.5", "--resume", "previous", "--", "question\n"]
    assert os.path.realpath(seen["cwd"]) == os.path.realpath(workspace / "workspace")
    assert seen["env"] == {"CURSOR_CONFIG_DIR": str(workspace / "config"), "CURSOR_DATA_DIR": str(workspace / "config"),
                           "CURSOR_INVOKED_AS": "cursor-agent"}
    assert seen["agents"] == "persona"
    assert seen["mcp"] == {"mcpServers": {"raphael": {"url": ENDPOINT, "headers": {"Authorization": "Bearer ephemeral"}}}}
    assert seen["config"]["permissions"] == {"allow": ["Mcp(raphael:*)"], "deny": DENIED}
    assert seen["config"]["approvalMode"] == "allowlist" and seen["config"]["sandbox"]["readBoundary"] == "workspace"
    assert json.loads((workspace / "workspace" / ".cursor" / "mcp.json").read_text(encoding="utf-8")) == {"mcpServers": {}}
    assert [event.text for event in events if event.kind == "text_delta"] == ["Let me ", "look.", "Done", "Done", "."]
    assert [event.text for event in events if event.kind == "message"] == ["Let me look.", "DoneDone."]
    assert [event.data for event in events if event.kind in ("tool_start", "tool_end")] == [
        {"id": "c1", "name": "routine_list", "server": "raphael"}, {"id": "c1", "name": "routine_list", "ok": True},
        {"id": "c2", "name": "read", "server": ""}, {"id": "c2", "name": "read", "ok": False, "rejected": True}]
    assert [event.data for event in events if event.kind == "usage"] == [USAGE]
    assert {event.text for event in events if event.kind == "session"} == {"next"}
    assert events[-1] == Event("final", "DoneDone.")
    assert not any(event.kind in ("thinking", "error") for event in events)
    assert all("PRIVATE-REASONING" not in event.text for event in events)


@pytest.mark.parametrize("mode,expected", [("replacement", "Go east."), ("similar", "Use the green path.")])
async def test_a_retry_uses_the_replacement_without_trimming_a_shared_start(tmp_path, mode, expected):
    driver, _ = cursor_driver(tmp_path, mode)
    events = await run(driver)
    assert events[-1] == Event("final", expected)


async def test_a_cursor_retry_drops_the_words_of_the_attempt_it_replaced(tmp_path):
    driver, _ = cursor_driver(tmp_path, "retry")
    events = await run(driver)
    assert [event.text for event in events if event.kind == "message"] == ["Fresh"]
    assert events[-1] == Event("final", "Fresh")


@pytest.mark.parametrize("mode,kind,cause", [
    ("signed_out", "auth_expired", "signed_out"),
    ("usage_limit", "usage_limit", None),
    ("silent_exit", "cli_stopped", None),
])
async def test_cursor_failures_told_only_on_its_error_stream_are_classified(tmp_path, mode, kind, cause):
    driver, _ = cursor_driver(tmp_path, mode)
    events = await run(driver)
    assert events[-1].kind == "error" and events[-1].text == kind
    assert classify(events[-1].data).cause == cause
    assert "never-child" not in json.dumps(events[-1].data)


@pytest.mark.parametrize("user,prompt", [("status", "status\n"), ("-h", "-h\n"), ("two words", "two words")])
async def test_cursors_prompt_never_reads_as_one_of_its_commands_or_options(tmp_path, user, prompt):
    driver, record = cursor_driver(tmp_path, "plain")
    events = await run(driver, user=user)
    assert json.loads(record.read_text(encoding="utf-8"))["args"][-2:] == ["--", prompt]
    assert events[-1] == Event("final", "ok")


async def test_a_long_cursor_request_travels_in_its_instructions_file(tmp_path):
    driver, record = cursor_driver(tmp_path, "plain")
    user = "word " * 8000
    events = await run(driver, user=user, system="persona")
    seen = json.loads(record.read_text(encoding="utf-8"))
    assert sum(len(arg) for arg in seen["args"]) < 30000 and user not in seen["args"][-1]
    assert seen["agents"].startswith("persona") and seen["agents"].endswith(user)
    assert events[-1] == Event("final", "ok")


async def test_a_cursor_request_too_long_for_its_instructions_file_never_starts(tmp_path):
    driver, record = cursor_driver(tmp_path, "plain")
    events = await run(driver, user="u" * 60000, system="s" * 50000)
    assert events[-1].kind == "error" and events[-1].text == "context_overflow"
    assert not record.exists()
