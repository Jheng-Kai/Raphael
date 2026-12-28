import json
import sys
from pathlib import Path
import asyncio
from threading import get_ident

from raphael_core.agent.cli.models import claude_cli_models, claude_models, claude_rows, agy_models, codex_models
from raphael_core.agent.cli.discovery import brain_ref, brain_effort
from raphael_core.brain.model_ref import split_api_ref

import pytest
from cli_signin_kit import access


@pytest.fixture(autouse=True)
def no_program_read(monkeypatch):
    monkeypatch.setattr("raphael_core.agent.cli.models.claude_registry", lambda command: [])


def test_quick_effort_uses_cached_supported_levels_and_driver_mapping(tmp_path):
    from raphael_core.agent.cli.discovery import CliBrains
    brains = CliBrains(home=tmp_path, environ={})
    brains._models["codex"] = [
        {"id": "cli:codex:fast", "is_default": True, "reasoning_efforts": ["low", "medium"]},
        {"id": "cli:codex:plain", "reasoning_efforts": []},
    ]
    brains._models["gemini"] = [{"id": "cli:gemini:argon", "reasoning_efforts": ["low", "high"],
        "effort_models": {"low": "cli:gemini:argon-low", "high": "cli:gemini:argon-high"}}]
    assert brains.with_effort("cli:codex", "high") == "cli:codex:fast?effort=low"
    assert brains.with_effort("cli:codex:fast?effort=high", "medium") == "cli:codex:fast?effort=medium"
    assert brains.with_effort("cli:codex:plain", "low") == "cli:codex:plain"
    assert brains.with_effort("cli:gemini:argon-high", "low") == "cli:gemini:argon-low"


def test_claude_config_resolves_alias_default(tmp_path):
    folder = tmp_path / ".claude"
    folder.mkdir()
    (folder / "settings.json").write_text(json.dumps({"model": "opus"}))
    models = claude_models(folder)
    assert [m["id"] for m in models] == ["cli:claude:opus", "cli:claude:fable", "cli:claude:sonnet", "cli:claude:haiku"]
    assert next(m for m in models if m["is_default"])["id"] == "cli:claude:opus"
    assert all(m["name"].startswith("Claude ") and m["description"] for m in models)
    assert all(m["reasoning_efforts"] == ["low", "medium", "high", "xhigh", "max"] for m in models)


CLAUDE_INITIALIZE = [
    {"value": "default", "resolvedModel": "claude-opus-5-5", "displayName": "Default (recommended)", "supportedEffortLevels": ["low", "max"]},
    {"value": "opus", "resolvedModel": "claude-opus-5-5", "displayName": "Opus 5.5", "description": "For complex work", "supportsEffort": True,
     "supportedEffortLevels": ["low", "medium", "high", "xhigh", "max"]},
    {"value": "fable", "resolvedModel": "claude-fable-5-1", "displayName": "Fable 5.1", "description": "For your toughest challenges",
     "supportedEffortLevels": ["low", "medium", "high", "xhigh", "max"]},
    {"value": "claude-haiku-4-5-20251001", "resolvedModel": "claude-haiku-4-5-20251001", "displayName": "Haiku 4.5", "description": "Fastest"},
    {"value": "bad value", "displayName": "Refused"},
]


def test_claude_lists_what_the_cli_says_and_each_model_its_own_depths():
    models = claude_rows(CLAUDE_INITIALIZE, {})
    assert [m["id"] for m in models] == ["cli:claude:claude-opus-5-5", "cli:claude:claude-fable-5-1", "cli:claude:claude-haiku-4-5-20251001"]
    assert models[0]["name"] == "Claude Opus 5.5" and models[0]["is_default"] and not models[1]["is_default"]
    assert models[1]["reasoning_efforts"] == ["low", "medium", "high", "xhigh", "max"] and models[1]["default_effort"] == "high"
    assert models[2]["reasoning_efforts"] == [] and models[2]["default_effort"] is None


def test_the_owner_default_in_their_settings_wins_over_the_cli_default():
    assert next(m for m in claude_rows(CLAUDE_INITIALIZE, {"model": "fable"}) if m["is_default"])["id"] == "cli:claude:claude-fable-5-1"


def _fake_claude(tmp_path, body):
    script = tmp_path / "claude.py"
    script.write_text("""import json, sys
if sys.argv[1:] == ["--setting-sources", "", "auth", "status", "--json"]:
    print(json.dumps({"loggedIn": True}))
    sys.exit(0)
""" + body, encoding="utf-8")
    return [sys.executable, str(script)]


async def test_claude_is_asked_on_its_control_channel_with_no_settings_and_no_message(tmp_path):
    command = _fake_claude(tmp_path, '''import json, sys
assert "--setting-sources" in sys.argv and sys.argv[sys.argv.index("--setting-sources") + 1] == ""
asked = json.loads(sys.stdin.readline())
assert asked["type"] == "control_request" and asked["request"]["subtype"] == "initialize"
print(json.dumps({"type": "system", "subtype": "init"}))
print(json.dumps({"type": "control_response", "response": {"subtype": "success", "response": {"models": json.loads(%r)}}}), flush=True)
''' % json.dumps(CLAUDE_INITIALIZE))
    models = await claude_cli_models(command, {**__import__("os").environ}, tmp_path)
    assert [m["id"] for m in models][:2] == ["cli:claude:claude-opus-5-5", "cli:claude:claude-fable-5-1"]


@pytest.mark.parametrize("told, known", [
    ({"fast_mode_state": "off", "fast_mode_disabled_reason": "extra_usage_disabled"}, [False]),
    ({"fast_mode_state": "on"}, [True]),
    ({"fast_mode_state": "off", "fast_mode_disabled_reason": "cooldown"}, []),
    ({}, []),
])
async def test_the_model_list_is_asked_with_fast_mode_set_so_usage_credits_that_are_off_or_on_again_are_known_before_a_turn(tmp_path, told, known):
    command = _fake_claude(tmp_path, '''import json, sys
assert json.loads(sys.argv[sys.argv.index("--settings") + 1]) == {"fastMode": True}
sys.stdin.readline()
print(json.dumps({"type": "control_response", "response": {"subtype": "success", "response": {"models": json.loads(%r), **json.loads(%r)}}}), flush=True)
''' % (json.dumps(CLAUDE_INITIALIZE), json.dumps(told)))
    seen = []
    models = await claude_cli_models(command, {**__import__("os").environ}, tmp_path, credits=seen.append)
    assert seen == known and models[0]["id"] == "cli:claude:claude-opus-5-5"


async def test_every_listing_is_asked_in_the_same_folder_so_claude_code_keeps_one_records_folder(tmp_path):
    seen = tmp_path / "seen.txt"
    command = _fake_claude(tmp_path, '''import json, os, sys
open(%r, "a", encoding="utf-8").write(os.getcwd() + "\\n")
sys.stdin.readline()
print(json.dumps({"type": "control_response", "response": {"subtype": "success", "response": {"models": json.loads(%r)}}}), flush=True)
''' % (str(seen), json.dumps(CLAUDE_INITIALIZE)))
    stable = tmp_path / ".raphael" / "cli-workspaces" / "models"
    for _ in range(2):
        await claude_cli_models(command, {**__import__("os").environ}, tmp_path, cwd=stable)
    assert seen.read_text(encoding="utf-8").splitlines() == [str(stable)] * 2


async def test_cli_list_and_its_model_refresh_read_local_metadata_off_the_loop(tmp_path, conn, monkeypatch):
    from raphael_core.agent.cli.discovery import CliBrains
    from raphael_core.brain.settings import SettingsStore

    brains = CliBrains(home=tmp_path, environ={}, commands={"claude": ["claude"]}, settings=SettingsStore(conn))
    loop_thread = get_ident()
    reads = []
    known_models = brains._known_models

    def models(name):
        reads.append(("models", get_ident()))
        return known_models(name)

    def logged_in(name):
        reads.append(("login", get_ident()))
        return True

    async def version(name, command):
        return {"version": "2.1.316"}

    async def list_models(*args, **kwargs):
        return [{"id": "cli:claude:sonnet", "name": "Claude Sonnet", "is_default": True}]

    monkeypatch.setattr(brains, "_known_models", models)
    monkeypatch.setattr(brains, "logged_in", logged_in)
    monkeypatch.setattr(brains, "_read_version", version)
    monkeypatch.setattr("raphael_core.agent.cli.discovery.claude_cli_models", list_models)
    try:
        result = await brains.list()
        await brains._model_refresh
        claude = next(item for item in result["clis"] if item["id"] == "claude")
        assert claude["available"] and claude["models"] and claude["version"] == "2.1.316"
        assert brains.settings.get("agent_model").startswith("cli:claude:")
        assert {kind for kind, _ in reads} == {"models", "login"}
        assert all(thread != loop_thread for _, thread in reads)
    finally:
        await brains.aclose()


async def test_the_claude_models_arrive_in_the_list_and_a_silent_cli_leaves_the_known_ones(tmp_path):
    from raphael_core.agent.cli.discovery import CliBrains
    import os
    folder = tmp_path / ".claude"
    folder.mkdir()
    (folder / ".credentials.json").write_text("{}")
    good = _fake_claude(tmp_path, '''import json, sys
if "--version" in sys.argv: print("2.1.316"); raise SystemExit
sys.stdin.readline()
print(json.dumps({"type": "control_response", "response": {"subtype": "success", "response": {"models": json.loads(%r)}}}), flush=True)
''' % json.dumps(CLAUDE_INITIALIZE))
    brains = CliBrains(home=tmp_path, environ=dict(os.environ), commands={"claude": good})
    try:
        before = next(c for c in (await brains.list())["clis"] if c["id"] == "claude")
        assert [m["id"] for m in before["models"]][0] == "cli:claude:opus" and len(before["models"]) == 4
        await brains._model_refresh
        after = next(c for c in (await brains.list())["clis"] if c["id"] == "claude")
        assert [m["id"] for m in after["models"]] == ["cli:claude:claude-opus-5-5", "cli:claude:claude-fable-5-1", "cli:claude:claude-haiku-4-5-20251001"]
        assert brains.model_name("cli:claude:fable?effort=max") == "Claude Fable 5.1"
        assert brains.model_name("cli:claude:unknown") == "Claude Code"
        assert brains.model_name("openai/gpt") is None
    finally:
        await brains.aclose()
    silent = _fake_claude(tmp_path, 'import sys\nif "--version" in sys.argv: print("2.1.316")\n')
    brains = CliBrains(home=tmp_path, environ=dict(os.environ), commands={"claude": silent})
    try:
        await brains.list()
        await brains._model_refresh
        listed = next(c for c in (await brains.list())["clis"] if c["id"] == "claude")
        assert len(listed["models"]) == 4
    finally:
        await brains.aclose()


def test_agy_collapses_efforts_and_resolves_display_default(tmp_path, conn):
    settings = tmp_path / "settings.json"
    settings.write_text(json.dumps({"model": "Gemini Argon High"}))
    models = agy_models("gemini-4-argon-low\tGemini Argon Low\ngemini-4-argon-high\tGemini Argon High\n", settings)
    assert len(models) == 1
    assert models[0]["reasoning_efforts"] == ["low", "high"]
    assert models[0]["is_default"] and models[0]["default_effort"] == "high"
    assert models[0]["id"] == "cli:gemini:gemini-4-argon"
    assert models[0]["effort_models"]["low"] == "cli:gemini:gemini-4-argon-low"
    from raphael_core.agent.cli.discovery import CliBrains
    from raphael_core.brain.settings import SettingsStore
    brains = CliBrains(home=tmp_path, environ={}, settings=SettingsStore(conn))
    brains._models["gemini"] = models
    assert brains.antigravity_model(models[0]["id"]) == "gemini-4-argon-high"
    assert brains.antigravity_model(models[0]["id"] + "?effort=low") == "gemini-4-argon-low"
    brains._fill_models("gemini")
    assert brains.settings.get("agent_model") == brains.settings.get("quick_model") == "cli:gemini:gemini-4-argon-high"


def test_agy_names_a_model_without_the_depth_it_writes_in_brackets(tmp_path):
    settings = tmp_path / "settings.json"
    settings.write_text(json.dumps({"model": "Gemini 4 Neon (XHigh)"}))
    listed = ("gemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-neon-xhigh\tGemini 4 Neon (XHigh)\n"
              "gemini-4-neon-low\tGemini 4 Neon (Low)\ngemini-pro-orchestrator-neon\tOrchestrator (Neon)\n")
    models = agy_models(listed, settings)
    assert [model["name"] for model in models] == ["Gemini 4 Neon", "Orchestrator (Neon)"]
    assert models[0]["reasoning_efforts"] == ["low", "high", "xhigh"]
    assert models[0]["is_default"] and models[0]["default_effort"] == "xhigh"


def fake_agy(tmp_path, *, signed_in=True, delay=0.0, refuse_code=1, name="agy.py"):
    marker = str(signed_in) if isinstance(signed_in, Path) else None
    script = tmp_path / name
    script.write_text(f"""import os, sys, time
args = sys.argv[1:]
if args == ["--version"]:
    print("agy 1.0")
elif args == ["login", "--status"]:
    print("unknown command login", file=sys.stderr)
    sys.exit(1)
else:
    assert args[0].startswith("--gemini_dir=") and args[1:] == ["models"], args
    folder = args[0].partition("=")[2]
    assert os.path.isdir(folder) and os.path.basename(folder) == ".gemini", folder
    assert os.path.dirname(folder) != {str(tmp_path)!r}, "the owner's own Gemini folder"
    time.sleep({delay!r})
    if (os.path.exists({marker!r}) if {marker!r} else {signed_in is True!r}):
        print("gemini-4-argon-low\\tGemini Argon Low")
        print("claude-opus-5-5-high\\tClaude Opus 5.5 High")
    else:
        print("Fetching available models...", file=sys.stderr)
        print("Error: Please sign in to view available models. Launch the CLI without arguments to sign in.", file=sys.stderr)
        sys.exit({refuse_code!r})
""", encoding="utf-8")
    return [sys.executable, str(script)]


async def test_antigravity_says_its_own_sign_in_and_lists_its_models_in_a_private_folder(tmp_path):
    from raphael_core.agent.cli.discovery import CliBrains

    folder = tmp_path / ".gemini"
    (folder / "antigravity-cli").mkdir(parents=True)
    (folder / "antigravity-cli" / "settings.json").write_text(json.dumps({"model": "Gemini Argon Low"}))
    brains = CliBrains(home=tmp_path, environ={}, commands={"gemini": fake_agy(tmp_path)})
    try:
        source = (await brains.list())["clis"][2]
        assert source["name"] == "Antigravity" and source["logged_in"] is True
        assert source["login_command"] == "agy"
        await asyncio.wait_for(brains._model_refresh, 5)
        source = (await brains.list())["clis"][2]
        assert source["logged_in"] is True and source["available"] is True
        assert [m["provider"] for m in source["models"]] == ["Google", "Anthropic"]
        assert source["models"][0]["is_default"]
    finally:
        await brains.aclose()


async def test_antigravity_that_says_it_is_signed_out_is_signed_out_until_its_sign_in_changes(tmp_path):
    from raphael_core.agent.cli.discovery import CliBrains

    item = ["stamp 1"]
    marker = tmp_path / "signed-in"
    brains = CliBrains(home=tmp_path, environ={}, commands={"gemini": fake_agy(tmp_path, signed_in=marker)},
                       credentials=lambda: item[0])
    try:
        source = (await brains.list())["clis"][2]
        assert source["logged_in"] is False and not source["available"] and source["models"] == []
        assert brains.signins.current("gemini").legacy
        marker.touch()
        assert (await brains.list())["clis"][2]["logged_in"] is False
        item[0] = "stamp 2"
        brains.invalidate("gemini")
        assert (await brains.list())["clis"][2]["logged_in"] is True
        assert not brains._needs_models("gemini")
    finally:
        await brains.aclose()


def test_the_retired_gemini_clis_files_are_no_sign_in_of_antigravity(tmp_path):
    from raphael_core.agent.cli.discovery import CliBrains

    (tmp_path / ".gemini").mkdir()
    (tmp_path / ".gemini" / "oauth_creds.json").write_text("{}")
    (tmp_path / ".gemini" / "google_accounts.json").write_text("{}")
    brains = CliBrains(home=tmp_path, environ={}, commands={"gemini": fake_agy(tmp_path, signed_in=False)})
    assert brains.logged_in("gemini") is False and not brains.available("gemini")


async def test_only_models_listed_say_antigravity_is_signed_in(tmp_path):
    from raphael_core.agent.cli.models import antigravity_models

    folder = tmp_path / "private" / ".gemini"
    folder.mkdir(parents=True)
    settings = tmp_path / "settings.json"
    with pytest.raises(ValueError, match="signed_out"):
        await antigravity_models(fake_agy(tmp_path, signed_in=False, refuse_code=0), {}, settings, gemini_dir=folder)
    with pytest.raises(ValueError, match="signed_out"):
        await antigravity_models(fake_agy(tmp_path, signed_in=False), {}, settings, gemini_dir=folder)
    empty = tmp_path / "empty.py"
    empty.write_text("print('Fetching available models...')\n", encoding="utf-8")
    with pytest.raises(ValueError, match="model_list_unavailable"):
        await antigravity_models([sys.executable, str(empty)], {}, settings, gemini_dir=folder)
    listed = await antigravity_models(fake_agy(tmp_path), {}, settings, gemini_dir=folder)
    assert [model["provider"] for model in listed] == ["Google", "Anthropic"]


async def test_a_refused_antigravity_run_has_agy_asked_again_at_the_next_read(tmp_path):
    from raphael_core.agent.cli.discovery import CliBrains

    marker = tmp_path / "signed-in"
    marker.touch()
    brains = CliBrains(home=tmp_path, environ={}, commands={"gemini": fake_agy(tmp_path, signed_in=marker)})
    try:
        await brains.list()
        await asyncio.wait_for(brains._model_refresh, 5)
        assert (await brains.list())["clis"][2]["logged_in"] is True and not brains._needs_models("gemini")
        marker.unlink()
        brains.sign_in_lost("gemini", "expired")
        assert brains._needs_models("gemini")
        await brains.list()
        await asyncio.wait_for(brains._model_refresh, 5)
        source = (await brains.list())["clis"][2]
        assert source["logged_in"] is False and not source["available"]
    finally:
        await brains.aclose()


def test_antigravity_windows_executable_keeps_gemini_id(tmp_path):
    from raphael_core.agent.cli.discovery import CliBrains

    executable = tmp_path / "agy" / "bin" / "agy.exe"
    executable.parent.mkdir(parents=True)
    executable.touch()
    brains = CliBrains(home=tmp_path, environ={"PATH": "", "LOCALAPPDATA": str(tmp_path)})
    assert brains.command("gemini") == [str(executable)]


@pytest.mark.parametrize("selected,actual,accepted", [
    ("explicit-model", "different-model", False),
    ("explicit-model", "openai/Explicit-Model", True),
    ("known-alias", "explicit-model", True),
    (None, "different-model", True),
])
async def test_codex_checks_reported_model_before_sending_turn(selected, actual, accepted):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from raphael_core.agent.cli.drivers import Driver
    driver = Driver("codex", [], model=selected)
    driver.model_aliases = ("explicit-model",) if selected == "known-alias" else ()
    driver.child = SimpleNamespace(send=AsyncMock(), cwd=".")
    driver._read = AsyncMock(side_effect=[
        {"id": 1, "result": {}}, {"id": 2, "result": {"model": actual, "thread": {"id": "t"}}},
        {"method": "turn/completed", "params": {"turn": {"status": "completed"}}}])
    events = [event async for event in driver._rpc("hello", "", "", "", None, None)]
    methods = [call.args[0]["method"] for call in driver.child.send.await_args_list]
    assert ("turn/start" in methods) == accepted
    if not accepted:
        assert events[-1].kind == "model_mismatch"
        assert (events[-1].text, events[-1].data["actual"]) == (selected, actual)


async def test_codex_public_model_list_protocol_pagination_hidden_and_config_default(tmp_path):
    script = tmp_path / "models.py"
    script.write_text('''import json, sys
def send(id, result):
    print(json.dumps({"jsonrpc":"2.0","id":id,"result":result}), flush=True)
initialized = False
for line in sys.stdin:
    p=json.loads(line)
    if p.get("method")=="initialize":
        send(p["id"], {})
    elif p.get("method")=="initialized":
        initialized=True
    elif p.get("method")=="model/list":
        assert initialized
        if p["params"].get("cursor"):
            send(p["id"], {"data":[{"id":"small","model":"small","displayName":"Small","isDefault":False,"supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"high"}],"defaultReasoningEffort":"high"}],"nextCursor":None})
        else:
            send(p["id"], {"data":[{"id":"hidden","hidden":True},{"id":"large","model":"large","displayName":"Large","isDefault":True}],"nextCursor":"page2"})
''', encoding="utf-8")
    config = tmp_path / "config.toml"
    config.write_text('model = "small"\nmodel_reasoning_effort = "low"\n')
    models = await codex_models([sys.executable, str(script)], {}, config)
    assert [m["id"] for m in models] == ["cli:codex:large", "cli:codex:small"]
    assert [m["is_default"] for m in models] == [False, True]
    assert models[1]["reasoning_efforts"] == ["low", "high"]
    assert models[1]["default_effort"] == "low"


async def test_codex_rows_keep_ultra_last_and_offer_persistent_separately_only_when_listed(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from raphael_core.agent.cli.discovery import CliBrains

    def row(name, *levels):
        return {"model": name, "supportedReasoningEfforts": [{"reasoningEffort": level} for level in levels]}

    listed = [row("large", "ultra", "low", "persistent", "max"), row("small", "ultra", "high"), row("plain", "low")]
    read = AsyncMock(side_effect=[json.dumps({"id": 1, "result": {}}), json.dumps({"id": 2, "result": {"data": listed}})])
    child = SimpleNamespace(start=AsyncMock(), send=AsyncMock(), kill=AsyncMock(),
                            process=SimpleNamespace(stdout=SimpleNamespace(readline=read)))
    monkeypatch.setattr("raphael_core.agent.cli.models.Child", lambda *args, **kwargs: child)
    brains = CliBrains(home=tmp_path, commands={"codex": ["fake"]})
    brains._models["codex"] = await codex_models(["fake"], {}, tmp_path / "config.toml")
    monkeypatch.setattr(brains, "logged_in", lambda name: True)
    monkeypatch.setattr(brains, "_read_version", AsyncMock(return_value={}))
    large, small, plain = (await brains._one("codex"))["models"]
    assert large["reasoning_efforts"] == ["low", "max", "ultra"] and large["persistent"] is True
    assert small["reasoning_efforts"] == ["high", "ultra"] and "persistent" not in small
    assert plain == {"id": "cli:codex:plain", "name": "plain", "is_default": False, "aliases": [],
                     "fast": False, "description": "", "reasoning_efforts": ["low"], "default_effort": None}


@pytest.mark.parametrize("effort", ["ultra", "persistent"])
def test_only_codex_recognizes_its_extra_efforts(effort):
    from raphael_core.brain.clis import CLI_IDS

    for name in CLI_IDS:
        model = f"cli:{name}:large?effort={effort}"
        assert brain_ref(model) == ((name, "large") if name == "codex" else None)
        assert brain_effort(model) == (effort if name == "codex" else None)
    rows = claude_rows([{"value": "opus", "supportedEffortLevels": ["high", effort]}], {})
    assert rows[0]["reasoning_efforts"] == ["high"] and "persistent" not in rows[0]
    for reference in ("test/large", "@chatgpt:large", "@openrouter:test/large"):
        with pytest.raises(ValueError):
            split_api_ref(f"{reference}?effort={effort}")


def test_effort_ref_keeps_model_separate_from_transport_setting():
    assert brain_ref("cli:codex:small?effort=high") == ("codex", "small")
    assert brain_effort("cli:codex:small?effort=high") == "high"
    assert brain_ref("cli:codex:small?effort=arbitrary") is None


async def test_discovery_returns_before_model_refresh_and_new_login_populates_cache(tmp_path):
    from raphael_core.agent.cli.discovery import CliBrains

    script = tmp_path / "cached.py"
    script.write_text('''import json, sys, time
if "--version" in sys.argv:
    print("fake 1.0")
    sys.exit(0)
for line in sys.stdin:
    p=json.loads(line)
    if p.get("method")=="initialize":
        print(json.dumps({"id":p["id"],"result":{}}),flush=True)
    elif p.get("method")=="getAuthStatus":
        from pathlib import Path
        signed = (Path(__file__).parent / ".codex" / "auth.json").exists()
        print(json.dumps({"id":p["id"],"result":{"authMethod":"chatgpt" if signed else None,"authToken":%r}}),flush=True)
    elif p.get("method")=="model/list":
        time.sleep(.15)
        print(json.dumps({"id":p["id"],"result":{"data":[{"id":"small","displayName":"Small","isDefault":True}]}}),flush=True)
    else:
        assert p.get("method")=="initialized"
''' % access(), encoding="utf-8")
    refreshed = asyncio.Event()
    brains = CliBrains(home=tmp_path, environ={}, commands={"codex": [sys.executable, str(script)]},
                       notify=lambda *_: refreshed.set())
    try:
        result = await brains.list()
        assert result["clis"][1]["logged_in"] is False
        await asyncio.sleep(.02)
        (tmp_path / ".codex").mkdir()
        (tmp_path / ".codex" / "auth.json").touch()
        result = await brains.list()
        assert result["clis"][1]["models"] == []
        refreshed.clear()
        await asyncio.wait_for(refreshed.wait(), 30)
        result = await brains.list()
        assert result["clis"][1]["models"][0]["id"] == "cli:codex:small"
        assert result["clis"][1]["models"][0]["is_default"]
    finally:
        await brains.aclose()


def test_persisted_cli_references_share_the_discovery_display_names():
    from raphael_core.brain.model_ref import CLI_NAMES, cli_name
    from raphael_core.agent.cli.discovery import NAMES
    assert NAMES is CLI_NAMES
    for reference, expected in (("cli:claude?effort=low", "Claude Code"),
                                ("cli:codex:sample?effort=high", "Codex CLI"),
                                ("cli:gemini", "Antigravity"),
                                ("@chatgpt:sample", None), (None, None)):
        assert cli_name(reference) == expected
