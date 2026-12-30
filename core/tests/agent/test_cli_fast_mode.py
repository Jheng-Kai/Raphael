import json
import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from raphael_core.agent.cli import discovery, loop as cli
from raphael_core.agent.cli.discovery import CliBrains
from raphael_core.agent.cli.drivers import Driver, Event
from raphael_core.agent.cli.models import claude_rows, codex_models
from raphael_core.brain.settings import SettingsStore, checked
from .test_memory_turns import memory  # noqa: F401
from .test_narration import typed
from .test_service import make_rig  # noqa: F401

CLAUDE = [{"value": "opus", "resolvedModel": "claude-opus-5-5", "displayName": "Opus 5.5",
           "supportedEffortLevels": ["low", "high"], "supportsFastMode": True},
          {"value": "sonnet", "resolvedModel": "claude-sonnet-5-5", "displayName": "Sonnet 5.5",
           "supportedEffortLevels": ["low", "high"]}]
FAST, PLAIN = "cli:claude:claude-opus-5-5", "cli:claude:claude-sonnet-5-5"


def brains_with(conn, tmp_path, changed=None):
    brains = CliBrains(home=tmp_path, environ={}, settings=SettingsStore(conn),
                       notify=(lambda *args: changed.append(args)) if changed is not None else None)
    brains._models["claude"] = claude_rows(CLAUDE, {"model": "opus"})
    return brains


def test_a_claude_model_runs_fast_only_when_claude_code_says_it_can():
    assert {model["id"]: model["fast"] for model in claude_rows(CLAUDE, {})} == {FAST: True, PLAIN: False}


async def test_a_codex_model_runs_fast_only_when_it_lists_the_priority_tier(tmp_path):
    script = tmp_path / "models.py"
    script.write_text('''import json, sys
for line in sys.stdin:
    p = json.loads(line)
    if p.get("method") == "initialize":
        print(json.dumps({"id": p["id"], "result": {}}), flush=True)
    elif p.get("method") == "model/list":
        print(json.dumps({"id": p["id"], "result": {"data": [
            {"id": "quick", "model": "quick", "displayName": "Quick", "serviceTiers": [{"id": "priority", "name": "Fast"}]},
            {"id": "flex", "model": "flex", "displayName": "Flex", "serviceTiers": [{"id": "flex", "name": "Flex"}]},
            {"id": "plain", "model": "plain", "displayName": "Plain"}], "nextCursor": None}}), flush=True)
''', encoding="utf-8")
    models = await codex_models([sys.executable, str(script)], {}, tmp_path / "config.toml")
    assert {model["id"]: model["fast"] for model in models} == {"cli:codex:quick": True, "cli:codex:flex": False, "cli:codex:plain": False}


def test_fast_members_are_member_ids_each_kept_once(conn):
    assert checked("fast_members", [3, 0, 3]) == ("fast_members", [3, 0])
    for wrong in ([-1], ["3"], [True], [1.5]):
        with pytest.raises((TypeError, ValueError)):
            checked("fast_members", wrong)
    store = SettingsStore(conn)
    assert store.get("fast_members") == [] and store.all()["fast_members"] == []


def test_no_member_can_switch_fast_mode_on_for_itself():
    from raphael_core.management import OWNER_ONLY_SETTINGS, resolve
    from raphael_core.protocol import RpcError

    assert "fast_members" in OWNER_ONLY_SETTINGS
    with pytest.raises(RpcError, match="belongs to the owner"):
        resolve("settings_update", {"key": "fast_members", "value": [3]})


def test_a_member_runs_fast_only_when_the_owner_switched_it_on_and_its_model_can(conn, tmp_path):
    brains = brains_with(conn, tmp_path)
    assert not brains.fast_for(3, FAST + "?effort=high")
    brains.settings.set("fast_members", [3])
    assert brains.fast_for(3, FAST + "?effort=high") and brains.fast_for(3, "cli:claude:opus") and brains.fast_for(3, "cli:claude")
    assert not brains.fast_for(3, PLAIN + "?effort=high")
    assert not brains.fast_for(4, FAST) and not brains.fast_for(3, "anthropic/claude-opus-5-5")


async def test_what_the_cli_reports_about_fast_mode_reaches_its_row_and_the_screen_is_told_once(conn, tmp_path):
    changed = []
    brains = brains_with(conn, tmp_path, changed)
    brains.fast_reported("claude", None)
    assert changed == []
    brains.fast_reported("claude", "extra_usage_disabled")
    brains.fast_reported("claude", "extra_usage_disabled")
    assert changed == [("brains.changed", {})]
    assert (await brains._one("claude"))["fast_off"] == "extra_usage_disabled"
    brains.fast_reported("claude", None)
    assert len(changed) == 2 and (await brains._one("claude"))["fast_off"] is None
    brains.fast_reported("claude", "extra_usage_disabled")
    brains.invalidate("claude")
    assert (await brains._one("claude"))["fast_off"] is None


async def test_the_model_list_sets_and_clears_only_its_own_usage_credits_report_and_an_answer_from_before_a_turn_report_or_signing_in_again_changes_nothing(conn, tmp_path, monkeypatch):
    from raphael_core.agent.cli.brains import BRAINS
    brains = brains_with(conn, tmp_path)
    answers = []

    async def listed(command, environ, folder, *, cwd=None, credits=None, login=None):
        on = answers.pop(0)
        if on == "a turn reported meanwhile":
            brains.fast_reported("claude", "extra_usage_disabled")
            on = True
        if on == "signed in again":
            brains.invalidate("claude")
            on = False
        credits(on)
        return []

    monkeypatch.setattr(discovery, "claude_cli_models", listed)
    seen = []
    for answer, before in [(False, None), (True, None), (True, "cooldown"), ("a turn reported meanwhile", None), ("signed in again", None)]:
        if before:
            brains.fast_reported("claude", before)
        answers.append(answer)
        await BRAINS["claude"].list_models(brains, ["claude"])
        seen.append(brains._fast_off.get("claude"))
    assert seen == ["extra_usage_disabled", None, "cooldown", "extra_usage_disabled", None]


@pytest.mark.parametrize("fast", [False, True])
async def test_claude_code_is_started_in_fast_mode_only_for_a_fast_turn(tmp_path, fast):
    seen = tmp_path / "seen.json"
    script = tmp_path / "launch.py"
    script.write_text(f"import json, sys\njson.dump(sys.argv, open({str(seen)!r}, 'w'))\n", encoding="utf-8")
    driver = Driver("claude", [sys.executable, str(script)], fast=fast)
    async for _ in driver.run(user="question", system="persona", endpoint="http://127.0.0.1:1/mcp", token="ephemeral", permission=None):
        pass
    argv = json.loads(seen.read_text(encoding="utf-8"))
    settings = json.loads(argv[argv.index("--settings") + 1])
    assert settings == {"disableAllHooks": True, "autoCompactEnabled": True, **({"fastMode": True} if fast else {})}


@pytest.mark.parametrize(("fast", "init", "said"), [
    (True, {"fast_mode_state": "on"}, [None]),
    (True, {"fast_mode_state": "off", "fast_mode_disabled_reason": "extra_usage_disabled"}, ["extra_usage_disabled"]),
    (True, {"fast_mode_state": "off"}, ["unavailable"]),
    (False, {"fast_mode_state": "off", "fast_mode_disabled_reason": "sdk_opt_in_required"}, []),
])
async def test_claude_codes_own_report_says_whether_the_turn_runs_fast(fast, init, said):
    driver = Driver("claude", [], fast=fast)
    driver.child = SimpleNamespace(send=AsyncMock())
    driver._read = AsyncMock(side_effect=[
        {"type": "system", "subtype": "init", "session_id": "s", **init},
        {"type": "result", "subtype": "success", "result": "ok", "usage": {}}])
    events = [event async for event in driver._claude()]
    assert [event.data["off"] for event in events if event.kind == "speed"] == said


@pytest.mark.parametrize(("fast", "end", "said"), [
    (True, {"fast_mode_state": "cooldown"}, [None, "unavailable"]),
    (True, {"fast_mode_state": "on"}, [None, None]),
    (True, {}, [None]),
    (False, {"fast_mode_state": "off", "fast_mode_disabled_reason": "sdk_opt_in_required"}, []),
])
async def test_a_speed_claude_code_changes_during_the_turn_is_reported_when_the_turn_ends(fast, end, said):
    driver = Driver("claude", [], fast=fast)
    driver.child = SimpleNamespace(send=AsyncMock())
    driver._read = AsyncMock(side_effect=[
        {"type": "system", "subtype": "init", "session_id": "s", "fast_mode_state": "on"},
        {"type": "result", "subtype": "success", "result": "ok", "usage": {}, **end}])
    events = [event async for event in driver._claude()]
    assert [event.data["off"] for event in events if event.kind == "speed"] == said


@pytest.mark.parametrize(("fast", "echo", "tier", "said"), [
    (True, "priority", "priority", [None]),
    (True, None, "priority", ["unavailable"]),
    (False, "default", "default", []),
    (False, "priority", "default", []),
])
async def test_codex_is_told_the_speed_of_every_turn_and_its_answer_says_whether_it_runs_fast(fast, echo, tier, said):
    driver = Driver("codex", [], fast=fast)
    driver.child = SimpleNamespace(send=AsyncMock(), cwd=".")
    driver._read = AsyncMock(side_effect=[
        {"id": 1, "result": {}}, {"id": 2, "result": {"thread": {"id": "t"}, "serviceTier": echo}},
        {"method": "turn/completed", "params": {"turn": {"status": "completed"}}}])
    events = [event async for event in driver._rpc("hello", "", "", "", "kept", None)]
    sent = {call.args[0].get("method"): call.args[0].get("params") for call in driver.child.send.await_args_list}
    assert sent["thread/resume"]["serviceTier"] == tier
    assert [event.data["off"] for event in events if event.kind == "speed"] == said


@pytest.mark.parametrize(("fast", "tier"), [(True, "priority"), (False, "default")])
async def test_a_codex_compaction_runs_at_the_members_speed_whatever_the_thread_last_ran_at(fast, tier):
    driver = Driver("codex", [], fast=fast)
    driver.child = SimpleNamespace(send=AsyncMock(), cwd=".")
    driver._read = AsyncMock(side_effect=[
        {"id": 1, "result": {}}, {"id": 2, "result": {"thread": {"id": "t"}, "serviceTier": "priority"}},
        {"method": "thread/compacted", "params": {}}, {"method": "turn/completed", "params": {"turn": {"status": "completed"}}}])
    events = [event async for event in driver._rpc("", "", "", "", "kept", None, compact=True)]
    sent = {call.args[0].get("method"): call.args[0].get("params") for call in driver.child.send.await_args_list}
    assert sent["thread/resume"]["serviceTier"] == tier
    assert not [event for event in events if event.kind == "speed"]


@pytest.mark.parametrize("switched", [False, True])
async def test_a_turn_starts_its_cli_at_the_members_speed_and_keeps_what_the_cli_reports(make_rig, monkeypatch, switched):
    rig = make_rig()
    brains = rig.service._cli_brains
    rig.settings.set("agent_model", FAST + "?effort=high")
    rig.settings.set("fast_members", [0] if switched else [])
    brains._models["claude"] = claude_rows(CLAUDE, {"model": "opus"})
    monkeypatch.setattr(brains, "command", lambda name: ["fake"])
    monkeypatch.setattr(brains, "logged_in", lambda name: True)
    started = []

    class FakeDriver:
        actual_model = None

        def __init__(self, *args, fast=False, **kwargs):
            started.append(fast)
            self.fast = fast

        async def run(self, **kwargs):
            if self.fast:
                yield Event("speed", data={"off": "extra_usage_disabled"})
            yield Event("message", "Done.", data={"id": "answer", "final": True})
            yield Event("final", "Done.")

    monkeypatch.setattr(cli, "Driver", FakeDriver)
    await typed(rig)
    assert started and all(fast is switched for fast in started)
    assert brains._fast_off == ({"claude": "extra_usage_disabled"} if switched else {})
