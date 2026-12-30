import asyncio
import json
from pathlib import Path

import pytest

from cli_signin_kit import access, calls, command
from raphael_core.agent.cli.discovery import CliBrains
from raphael_core.agent.cli.drivers import Driver
from raphael_core.agent.cli.signin import run_login
from raphael_core.background.host import worker_environment
from raphael_core.brain.settings import SettingsStore

CREDENTIALS = {
    "CLAUDE_CODE_OAUTH_TOKEN": "synthetic-setup", "ANTHROPIC_API_KEY": "synthetic-key",
    "OPENAI_API_KEY": "synthetic-paid", "CODEX_API_KEY": "synthetic-paid", "CURSOR_API_KEY": "synthetic-cursor",
    "COPILOT_GITHUB_TOKEN": "synthetic-first", "GH_TOKEN": "synthetic-second", "GITHUB_TOKEN": "synthetic-third",
}


async def turn(brains, name, root, *, model=None, session=None):
    argv = brains.command(name)
    login = await run_login(brains, name, argv)
    if not login:
        return None
    root.mkdir(exist_ok=True)
    driver = Driver(name, argv, environ=brains.environ, home=brains.home, model=model)
    driver.login, driver.signins = login, brains.signins
    async with asyncio.timeout(6):
        events = [event async for event in driver.run(user="One question", system="Answer", cwd=str(root), permission=None, session=session,
                  endpoint="http://127.0.0.1:1/mcp", token="local-only")]
    assert events[-1].kind == "final", events
    return events[-1].text


@pytest.mark.parametrize("name, source", [
    *((name, source) for name in ("claude", "codex", "gemini", "cursor", "copilot") for source in ("stored", "signed_out")),
    ("claude", "CLAUDE_CODE_OAUTH_TOKEN"), ("claude", "ANTHROPIC_API_KEY"), ("claude", "api"),
    ("codex", "api"), ("codex", "OPENAI_API_KEY"), ("codex", "CODEX_API_KEY"), ("cursor", "CURSOR_API_KEY"),
    ("copilot", "COPILOT_GITHUB_TOKEN"), ("copilot", "GH_TOKEN"), ("copilot", "GITHUB_TOKEN"),
])
async def test_cli_verdict_row_and_turn_use_the_same_sign_in(tmp_path, conn, name, source, caplog):
    argv = command(tmp_path, name, source)
    environ = dict(CREDENTIALS)
    if source == "stored":
        environ.pop("CLAUDE_CODE_OAUTH_TOKEN")
    settings = SettingsStore(conn)
    brains = CliBrains(home=tmp_path, commands={name: argv}, environ=environ, settings=settings)
    row = await brains._one(name)
    signed = source != "signed_out"
    paid = source in ("api", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "CODEX_API_KEY")
    assert row["installed"] and row["logged_in"] is signed and row["pay_per_use"] is paid
    assert row["available"] is (signed and not paid)
    workspace = tmp_path / "member"
    if paid:
        assert await turn(brains, name, workspace) is None
        assert await brains.sign_in(name) == {"started": False, "reconnected": True}
        brains = CliBrains(home=tmp_path, commands={name: argv}, environ=environ, settings=settings)
        assert (await brains._one(name))["available"]
    before = calls(tmp_path, name)
    assert await turn(brains, name, workspace) == ("Done" if signed else None)
    after = calls(tmp_path, name)[len(before):]
    variable = source if source in environ and name != "codex" else "stored"
    assert after == (["turn " + variable] if signed else []) + (["refresh stored"] if name == "codex" and source == "stored" else [])
    if name == "codex" and source == "stored":
        assert brains.signins.current(name).token == access(signature="renewed")
    public = json.dumps([row, settings.cli_access(name), worker_environment(environ)]) + caplog.text
    assert all(secret not in public for secret in (*environ.values(), access()))
    assert not list(workspace.rglob("auth.json"))
    assert not any(secret.encode() in path.read_bytes() for path in workspace.rglob("*") if path.is_file() for secret in environ.values())
    brains.disconnect(name)
    assert not (await brains._one(name))["available"]
    assert await turn(brains, name, workspace) is None


async def test_claude_setup_token_from_settings_is_used_only_without_an_environment_token(tmp_path):
    folder = tmp_path / "claude-config"
    folder.mkdir()
    token = "CLAUDE_CODE_OAUTH_TOKEN"
    (folder / "settings.json").write_text(json.dumps({"env": {token: "synthetic-settings", "ANTHROPIC_API_KEY": "ignored",
                                                              "HTTP_PROXY": "ignored"}}))
    brains = CliBrains(home=tmp_path, commands={"claude": command(tmp_path, "claude", token)},
                       environ={"CLAUDE_CONFIG_DIR": str(folder)})
    assert (await brains._one("claude"))["available"]
    assert brains.signins.current("claude").variables() == {token: "synthetic-settings"}
    brains.environ[token] = "synthetic-shell"
    assert await turn(brains, "claude", tmp_path / "work") == "Done"
    assert brains.signins.current("claude").variables() == {token: "synthetic-shell"}
    assert calls(tmp_path, "claude").count("probe " + token) == 2


@pytest.mark.parametrize("session", [None, "raphael-codex-v1:test-thread"])
async def test_codex_passes_only_valid_profile_limits_on_every_start(tmp_path, session):
    config = tmp_path / "selected" / "config.toml"
    config.parent.mkdir()
    brains = CliBrains(home=tmp_path, commands={"codex": command(tmp_path, "codex")}, environ={"CODEX_HOME": str(config.parent)})
    workspace = tmp_path / "member"

    async def start(text):
        config.write_text(text)
        assert await turn(brains, "codex", workspace, model="gpt-5.4-mini", session=session) == "Done"
        return json.loads((tmp_path / "codex.limits").read_text())

    base = 'profile = "work"\nmodel_context_window = 220000\nmodel_auto_compact_token_limit = 180000\n'
    selected = base + "[profiles.work]\nmodel_context_window = 380000\n"
    assert await start(selected) == {"model_context_window": 380000, "model_auto_compact_token_limit": 180000}
    assert await start(selected + "model_auto_compact_token_limit = 270000") == {
        "model_context_window": 380000, "model_auto_compact_token_limit": 270000}
    assert await start("model_context_window = 1000000\nmodel_auto_compact_token_limit = 500000") == {
        "model_context_window": 400000, "model_auto_compact_token_limit": 400000}
    assert await start(base + "[profiles.work]\nmodel_context_window = -200\nmodel_auto_compact_token_limit = true") == {
        "model_context_window": 220000, "model_auto_compact_token_limit": 180000}
    assert await start('model_context_window = "many"\nmodel_auto_compact_token_limit = 0') == {}
    assert await start("[bad") == {}
    assert await start("") == {}


@pytest.mark.parametrize("name", ["claude", "codex", "gemini", "cursor", "copilot"])
async def test_unclear_status_preserves_the_last_answer_and_retries_after_a_short_expiry(tmp_path, name):
    now = [0]
    brains = CliBrains(home=tmp_path, commands={name: command(tmp_path, name, "unclear")}, environ={}, clock=lambda: now[0])
    unknown = await brains._one(name)
    assert unknown["logged_in"] is None and not unknown["available"]
    command(tmp_path, name)
    now[0] += 4
    assert (await brains._one(name))["available"]
    command(tmp_path, name, "unclear")
    probes = calls(tmp_path, name)
    assert (await brains._one(name))["available"] and probes == calls(tmp_path, name)
    now[0] += 31
    assert (await brains._one(name))["available"] and probes != calls(tmp_path, name)
    command(tmp_path, name, "signed_out")
    now[0] += 4
    row = await brains._one(name)
    assert row["logged_in"] is False and not row["available"]


async def test_check_again_and_connect_reread_the_cli_environment_without_affecting_other_requests(tmp_path, monkeypatch):
    import os
    key = "CLAUDE_CODE_OAUTH_TOKEN"
    profile = {key: None, "HTTPS_PROXY": None, "NODE_EXTRA_CA_CERTS": None}
    monkeypatch.delenv("HTTPS_PROXY", raising=False)
    brains = CliBrains(home=tmp_path, commands={"claude": command(tmp_path, "claude", key)}, environ={}, profile=profile)
    brains._models_at["claude"] = asyncio.get_running_loop().time()
    refreshed = []

    async def refresh(name):
        if brains._needs_models(name):
            refreshed.append(name)

    monkeypatch.setattr(brains, "_refresh_one", refresh)
    try:
        assert not (await brains._one("claude"))["available"]
        update = {key: "synthetic-new", "HTTPS_PROXY": "https://proxy.invalid", "NODE_EXTRA_CA_CERTS": "certificate"}
        answer = await brains.list({"refresh": True, "_cli_profile": update})
        assert answer["clis"][0]["available"] and "synthetic-new" not in json.dumps(answer)
        await brains._model_refresh
        assert "claude" in refreshed
        assert brains.signins.current("claude").variables() == {key: "synthetic-new"}
        assert brains.environ["HTTPS_PROXY"] == update["HTTPS_PROXY"] and "HTTPS_PROXY" not in os.environ
        assert key not in worker_environment(brains.environ)
        assert "RAPHAEL_CLI_SECRETS" not in worker_environment({"RAPHAEL_CLI_SECRETS": "private"})
        assert await brains.sign_in("claude", profile={key: "synthetic-newer"}) == {"started": False, "reconnected": True}
        assert brains.signins.current("claude").variables() == {key: "synthetic-newer"}
        assert "HTTPS_PROXY" not in brains.environ
        assert "synthetic-newer" not in str(brains._credential_stamp("claude"))
        assert (await brains.list({"refresh": True, "_cli_profile": {}}))["clis"][0]["logged_in"] is False
    finally:
        await brains.aclose()


@pytest.mark.parametrize("name", ["claude", "codex"])
async def test_replacing_a_paid_key_requires_connect_again(tmp_path, conn, name):
    key = "ANTHROPIC_API_KEY" if name == "claude" else "OPENAI_API_KEY"
    brains = CliBrains(home=tmp_path, commands={name: command(tmp_path, name, key)}, environ={key: "synthetic-paid"},
                       settings=SettingsStore(conn))
    assert not (await brains._one(name))["available"]
    assert (await brains.sign_in(name))["reconnected"]
    assert (await brains._one(name))["available"]
    brains.environ[key] = "synthetic-different"
    assert not (await brains._one(name))["available"]
    assert await turn(brains, name, tmp_path / "member") is None
    assert not any(line.startswith("turn") for line in calls(tmp_path, name))


async def test_unknown_codex_method_falls_back_to_the_file_but_a_clear_no_wins(tmp_path):
    folder = tmp_path / "codex-config"
    folder.mkdir()
    auth = folder / "auth.json"
    auth.write_text(json.dumps({"tokens": {"access_token": access(), "refresh_token": "never-used"}}))
    brains = CliBrains(home=tmp_path, commands={"codex": command(tmp_path, "codex", "signed_out")}, environ={"CODEX_HOME": str(folder)})
    assert not (await brains._one("codex"))["available"]
    command(tmp_path, "codex", "old")
    brains.invalidate("codex")
    assert await turn(brains, "codex", tmp_path / "run") == "Done"
    assert "never-used" not in str(brains.signins.current("codex").__dict__)
    auth.write_text("{}")
    assert (await brains._one("codex"))["logged_in"] is False
    auth.write_text(json.dumps({"OPENAI_API_KEY": "synthetic-paid"}))
    row = await brains._one("codex")
    assert row["logged_in"] and row["pay_per_use"] and not row["available"]


def test_desktop_codex_is_the_last_mac_candidate(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from raphael_core.agent.cli import discovery
    from raphael_core.agent.cli.brains import codex

    monkeypatch.setattr(codex, "sys", SimpleNamespace(platform="darwin"))
    monkeypatch.setattr(discovery, "sys", SimpleNamespace(platform="linux"))
    desktop = tmp_path / "desktop" / "bin"
    desktop.mkdir(parents=True)
    monkeypatch.setattr(codex, "BUNDLED_BIN", desktop)
    local = tmp_path / ".local" / "bin"
    local.mkdir(parents=True)
    brains = CliBrains(home=tmp_path, environ={"PATH": ""})
    (desktop / "codex").touch()
    assert brains.command("codex") == [str(desktop / "codex")]
    (local / "codex").touch()
    assert brains.command("codex") == [str(local / "codex")]
    monkeypatch.setattr(codex, "sys", SimpleNamespace(platform="linux"))
    (local / "codex").unlink()
    assert brains.command("codex") is None


async def test_copilot_asks_the_host_cli_last_and_rejects_classic_tokens(tmp_path, monkeypatch):
    from raphael_core.agent.cli.brains import copilot

    uses = []
    monkeypatch.setattr(copilot.shutil, "which", lambda name, **kw: "fake-host-cli" if name == "gh" else None)

    async def token(argv, environ):
        assert argv == ["fake-host-cli", "auth", "token"]
        assert not set(environ).intersection(CREDENTIALS)
        uses.append(argv)
        return 0, "synthetic-host\n", ""

    monkeypatch.setattr(copilot, "output", token)
    brains = CliBrains(home=tmp_path, commands={"copilot": command(tmp_path, "copilot", "COPILOT_GITHUB_TOKEN")},
                       environ={"COPILOT_GITHUB_TOKEN": "ghp_rejected", "GH_TOKEN": "refused", "GITHUB_TOKEN": "refused-too"})
    row = await brains._one("copilot")
    assert row["available"] and row["models"] and len(uses) == 1
    assert calls(tmp_path, "copilot") == ["probe stored", "probe GH_TOKEN", "probe GITHUB_TOKEN", "probe COPILOT_GITHUB_TOKEN"]
    assert await turn(brains, "copilot", tmp_path / "member") == "Done" and len(uses) == 1
    chosen = brains.signins.current("copilot")
    assert chosen.token == "synthetic-host"
    brains.signins.remember("copilot", connected=False, rejected=[chosen.fingerprint()])
    brains.invalidate("copilot")
    assert (await brains._one("copilot"))["logged_in"] is False
    assert calls(tmp_path, "copilot").count("probe COPILOT_GITHUB_TOKEN") == 1


@pytest.mark.parametrize("name, source, argv", [
    ("claude", "CLAUDE_CODE_OAUTH_TOKEN", ["auth", "login"]),
    ("cursor", "CURSOR_API_KEY", ["login"]),
    ("copilot", "GH_TOKEN", ["login"]),
    ("codex", "OPENAI_API_KEY", ["login"]),
    ("gemini", "signed_out", ["login"]),
])
async def test_signing_in_retires_a_refused_token_and_uses_the_new_login_after_restart(tmp_path, conn, monkeypatch, name, source, argv):
    from types import SimpleNamespace
    from raphael_core.agent.cli import discovery
    from .test_cli_brains import SignInProcess, _settled

    monkeypatch.setattr(discovery, "sys", SimpleNamespace(platform="darwin"))
    process, started = SignInProcess(), []
    monkeypatch.setattr(discovery, "TerminalSignIn", lambda args: started.append(args) or process)
    environ = {source: CREDENTIALS[source]} if source in CREDENTIALS else {}
    prefix = command(tmp_path, name, source)
    settings = SettingsStore(conn)
    brains = CliBrains(home=tmp_path, commands={name: prefix}, environ=environ, settings=settings)
    try:
        row = await brains._one(name)
        if name == "gemini":
            assert row["login_command"] == "agy login" and not row["logged_in"]
        else:
            assert row["logged_in"]
            brains.sign_in_lost(name, "expired")
        assert await brains.sign_in(name, again=True) == {"started": True}
        assert started == [[*prefix, *argv]] and not brains._sign_in_watch
        command(tmp_path, name)
        process.finish(0)
        assert await _settled(brains, name) == "done" and not brains.sign_in_cause(name)
        assert not any(secret in str(settings.cli_access(name)) for secret in environ.values())
        before = len(calls(tmp_path, name))
        restarted = CliBrains(home=tmp_path, commands={name: prefix}, environ=environ, settings=settings)
        assert await turn(restarted, name, tmp_path / "reconnected") == "Done"
        assert calls(tmp_path, name)[before:][:2] == ["probe stored", "turn stored"]
        assert all(value not in restarted.signins.tokens(name).values() for value in environ.values())
        if source in environ:
            restarted.environ[source] = "synthetic-new-token"
            assert restarted.signins.tokens(name)[source] == "synthetic-new-token"
    finally:
        await brains.aclose()


async def test_a_refused_codex_refresh_cannot_change_accounts(tmp_path, monkeypatch):
    from raphael_core.agent.cli import codex_server
    from raphael_core.agent.cli.signin import Login

    driver = Driver("codex", command(tmp_path, "codex"), home=tmp_path, environ={})
    driver.login = Login(True, token="first", account="old-account")
    assert await codex_server.refresh(driver, {"previousAccountId": "old-account"}) is None
    assert calls(tmp_path, "codex") == ["refresh stored"]
    assert await codex_server.refresh(driver, {"previousAccountId": "another-account"}) is None
    assert calls(tmp_path, "codex") == ["refresh stored"]
    assert driver.login.token == "first"


async def test_cli_secrets_are_hidden_from_errors_and_native_diagnostics(tmp_path, caplog, monkeypatch):
    from raphael_core.agent.cli.signin import Login
    from .cli.test_native_diagnostics import opt_in

    opt_in(monkeypatch, tmp_path)
    key, value = "CLAUDE_CODE_OAUTH_TOKEN", "synthetic-settings-secret"
    script = tmp_path / "stopped.py"
    script.write_text('import os, sys\nprint(os.environ["CLAUDE_CODE_OAUTH_TOKEN"], file=sys.stderr)\n')
    import sys
    driver = Driver("claude", [sys.executable, str(script)], home=tmp_path, environ={})
    driver.login = Login(True, key, value)
    events = [event async for event in driver.run(user="Ask", system="Reply", cwd=str(tmp_path), permission=None,
              endpoint="http://127.0.0.1:1/mcp", token="private")]
    assert events[-1].kind == "error"
    assert value not in str(events) and value not in caplog.text
    assert value not in repr(driver.login)


async def test_a_stored_login_does_not_give_a_member_the_accounts_skill_folders(tmp_path, monkeypatch):
    import os
    from types import SimpleNamespace
    from raphael_core.agent.cli.brains import cursor

    tmp_path.joinpath("." + "agents", "skills").mkdir(parents=True)
    (tmp_path / "moved").mkdir()
    (tmp_path / "moved" / "config.json").write_text("{}")
    (tmp_path / "moved" / "mcp-config.json").write_text("{}")
    env = {"COPILOT_HOME": str(tmp_path / "moved"), "HOME": str(tmp_path)}
    copilot = CliBrains(home=tmp_path, environ=env, commands={"copilot": command(tmp_path, "copilot")})
    assert await turn(copilot, "copilot", tmp_path / "work") == "Done"
    assert not (tmp_path / "work" / "home" / "config.json").exists()
    copilot.environ["GH_TOKEN"] = "synthetic-second"
    command(tmp_path, "copilot", "GH_TOKEN")
    assert await turn(copilot, "copilot", tmp_path / "work") == "Done"
    assert calls(tmp_path, "copilot")[-3:] == ["probe stored", "probe GH_TOKEN", "turn GH_TOKEN"]
    token = tmp_path / ".gemini" / "antigravity-cli" / "antigravity-oauth-token"
    token.parent.mkdir(parents=True)
    token.write_text("synthetic-file")
    agy = CliBrains(home=tmp_path, environ=env, commands={"gemini": command(tmp_path, "gemini")})
    assert await turn(agy, "gemini", tmp_path / "work") == "Done"
    assert token.exists() and not list((tmp_path / "work").rglob(token.name))
    if os.name != "nt":
        monkeypatch.setattr(cursor, "sys", SimpleNamespace(platform="darwin"))
        (tmp_path / ".cursor").mkdir()
        login = tmp_path / ".cursor" / "auth.json"
        login.write_text("{}")
        brains = CliBrains(home=tmp_path, environ=env, commands={"cursor": command(tmp_path, "cursor")})
        assert await turn(brains, "cursor", tmp_path / "workspace") == "Done"
        assert login.exists() and not Path((tmp_path / "cursor.profile").read_text()).exists()


@pytest.mark.parametrize("source", ["unclear", "api", "signed_out"])
async def test_only_a_definite_sign_out_asks_a_member_to_sign_in_again(tmp_path, monkeypatch, source):
    from .test_cli_recovery import recovery_rig

    rig = recovery_rig(monkeypatch, tmp_path, None)
    rig.loop.brains = CliBrains(home=tmp_path, environ={}, commands={"codex": command(tmp_path, "codex", source)})
    result = await rig.loop.run()
    assert not rig.calls
    reason = rig.loop.failure_reason
    assert (reason.cause == "signed_out") is (source == "signed_out")
    assert (rig.loop.failure == "login") is (source == "signed_out")
    if source == "api":
        assert reason.missing.repair == "models" and "Settings" in result.final
    assert not rig.loop.brains.sign_in_cause("codex")


async def test_unexpected_cli_errors_keep_the_selected_credential_private(tmp_path, monkeypatch, caplog):
    from .cli.test_native_diagnostics import opt_in
    from .test_cli_recovery import recovery_rig
    from raphael_core.agent.cli.drivers import Event

    opt_in(monkeypatch, tmp_path)
    value = "synthetic-private-login"

    async def play(loop, attempt):
        loop.driver._diagnostic_secrets = [value]
        yield Event("session", "test")
        raise RuntimeError(value)

    rig = recovery_rig(monkeypatch, tmp_path, play)
    result = await rig.loop.run()
    assert rig.loop.failure and "loop-exception" in caplog.text
    assert value not in caplog.text + str(result) + str(rig.loop.failure_reason)


def executable(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.touch()
    return path


def test_windows_codex_prefers_installed_then_direct_then_numeric_desktop_builds(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from raphael_core.agent.cli import discovery
    from raphael_core.agent.cli.brains import codex

    windows = SimpleNamespace(platform="win32")
    monkeypatch.setattr(discovery, "sys", windows)
    monkeypatch.setattr(codex, "sys", windows)
    local = tmp_path / "local"
    desktop = local / "OpenAI" / "Codex" / "bin"
    alias = executable(local / "Microsoft" / "WindowsApps" / "codex.exe")
    is_file = Path.is_file

    def check(path):
        assert path != alias
        return is_file(path)

    monkeypatch.setattr(Path, "is_file", check)
    installed = executable(tmp_path / "tools" / "codex.exe")
    direct = executable(desktop / "codex.exe")
    older = executable(desktop / "0.99.8" / "codex.exe")
    newer = executable(desktop / "0.100.1" / "codex.exe")
    (desktop / "0.101.0").mkdir()
    env = {"PATH": f"{alias.parent};{installed.parent}", "LOCALAPPDATA": str(local), "USERPROFILE": str(tmp_path)}
    brains = CliBrains(home=tmp_path, environ=env)
    assert brains._credential_files("codex") == (tmp_path / ".codex" / "auth.json",)
    for path in (installed, direct, newer, older):
        assert brains.command("codex") == [str(path.resolve())]
        path.unlink()
    assert alias.exists() and brains.discovered_command("codex") is None
    assert brains.command("codex") is None
    assert brains.command("claude") is None


async def test_mac_claude_uses_the_latest_complete_desktop_build_and_its_cli_login(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from raphael_core.agent.cli import discovery
    from raphael_core.agent.cli.brains import claude
    from .test_cli_brains import SignInProcess

    mac = SimpleNamespace(platform="darwin")
    monkeypatch.setattr(claude, "sys", mac)
    monkeypatch.setattr(discovery, "sys", SimpleNamespace(platform="linux"))
    root = tmp_path / "Library" / "Application Support" / "Claude" / "claude-code"
    bundle = "claude.app/Contents/MacOS/claude"
    older = executable(root / "2.1.99" / "first" / bundle)
    newest = executable(root / "2.1.100" / "second" / bundle)
    (root / "2.2.0").mkdir()
    local = executable(tmp_path / ".local" / "bin" / "claude")
    brains = CliBrains(home=tmp_path, environ={"PATH": ""})
    assert brains.command("claude") == [str(local.resolve())]
    local.unlink()
    assert brains.command("claude") == [str(newest)]
    latest = executable(root / "2.2.0" / "third" / bundle)
    assert brains.command("claude") == [str(latest)]
    latest.unlink()
    assert brains.command("claude") == [str(newest)]
    probes, started = [], []

    async def status(argv, environ, login):
        probes.append(argv)
        return 0, json.dumps({"loggedIn": False}), ""

    async def version(name, argv):
        return {}

    process = SignInProcess()
    monkeypatch.setattr(claude, "output", status)
    monkeypatch.setattr(brains, "_read_version", version)
    monkeypatch.setattr(discovery, "TerminalSignIn", lambda args: started.append(args) or process)
    try:
        row = await brains._one("claude")
        assert row["installed"] and row["logged_in"] is False and not row["available"]
        assert probes == [[str(newest), "--setting-sources", "", "auth", "status", "--json"]]
        monkeypatch.setattr(discovery, "sys", mac)
        assert brains.login("claude", signed_in=False)["started"]
        assert brains.login("claude", signed_in=False)["running"]
        assert started == [[str(newest), "auth", "login"]]
    finally:
        process.finish(1)
        await brains.aclose()
    monkeypatch.setattr(discovery, "sys", SimpleNamespace(platform="linux"))
    newest.unlink()
    assert brains.command("claude") == [str(older)]
    monkeypatch.setattr(claude, "sys", SimpleNamespace(platform="win32"))
    assert brains.command("claude") is None
    older.unlink()
    monkeypatch.setattr(claude, "sys", mac)
    assert brains.command("claude") is None


@pytest.mark.parametrize("name", ["claude", "codex"])
async def test_a_binary_removed_between_discovery_and_launch_reports_not_installed_without_a_path(name, tmp_path):
    path = executable(tmp_path / "removed" / name)
    driver = Driver(name, [str(path)], home=tmp_path, environ={"PATH": ""})
    path.unlink()
    events = [event async for event in driver.run(user="Hello", system="Answer", cwd=str(tmp_path),
              permission=None, endpoint="", token="")]
    assert events[-1].kind == "error" and events[-1].data["cause"] == "not_installed"
    assert str(path) not in str(events)
