import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from cli_signin_kit import calls, command
from raphael_core.agent.cli.discovery import CliBrains

from raphael_core.agent.cli import allowances


@pytest.mark.asyncio
@pytest.mark.parametrize(("duration", "period"), [(10080, "weekly"), (43200, "monthly")])
async def test_only_public_subscription_windows_leave_the_child(monkeypatch, duration, period):
    stream = SimpleNamespace(readline=AsyncMock(side_effect=[
        b'{"id":1,"result":{}}\n',
        json.dumps({"id": 2, "result": {"accountId": "private", "rateLimits": {
            "primary": {"usedPercent": 30, "windowDurationMins": 300, "resetsAt": 123},
            "secondary": {"usedPercent": 70, "windowDurationMins": duration, "resetsAt": 456},
        }}}).encode(),
    ]))
    child = SimpleNamespace(start=AsyncMock(), send=AsyncMock(), kill=AsyncMock(),
                            process=SimpleNamespace(stdout=stream))
    monkeypatch.setattr(allowances, "Child", lambda *a, **k: child)
    brains = SimpleNamespace(command=lambda name: ["codex.exe"] if name == "codex" else None, logged_in=lambda name: True, environ={})
    assert await allowances.read_allowances(brains) == {"brains": [{"id": "codex", "name": "Codex", "windows": [
        {"period": "fiveHour", "remaining_percent": 70, "resets_at": 123},
        {"period": period, "remaining_percent": 30, "resets_at": 456},
    ]}]}
    assert child.send.await_args_list[2].args[0]["method"] == "account/rateLimits/read"
    child.kill.assert_awaited_once()


@pytest.mark.asyncio
async def test_unavailable_or_signed_out_cli_is_omitted():
    brains = SimpleNamespace(command=lambda name: None, logged_in=lambda name: False, environ={})
    assert await allowances.read_allowances(brains) == {"brains": []}


async def test_disconnected_clis_never_probe_live_allowances(monkeypatch):
    brains = SimpleNamespace(command=lambda name: [name], logged_in=lambda name: True,
                             disconnected=lambda name: True, environ={})
    def unexpected(*args, **kwargs):
        raise AssertionError("A disconnected CLI must not run")
    monkeypatch.setattr(allowances, "Child", unexpected)
    assert await allowances.read_allowances(brains) == {"brains": []}


@pytest.mark.asyncio
async def test_signed_in_clis_remain_visible_when_live_query_fails(monkeypatch):
    child = SimpleNamespace(start=AsyncMock(side_effect=OSError()), kill=AsyncMock())
    monkeypatch.setattr(allowances, "Child", lambda *a, **k: child)
    brains = SimpleNamespace(command=lambda name: [name], logged_in=lambda name: True, environ={})
    result = await allowances.read_allowances(brains)
    assert [(row["id"], row["name"], row["windows"]) for row in result["brains"]] == [
        ("codex", "Codex", []), ("claude", "Claude", []), ("gemini", "Antigravity", []),
    ]


async def test_claude_and_antigravity_report_what_is_left_without_a_turn(tmp_path):
    brains = CliBrains(home=tmp_path, commands={name: command(tmp_path, name) for name in ("claude", "gemini")}, environ={})
    assert await allowances.read_allowances(brains) == {"brains": [
        {"id": "claude", "name": "Claude", "windows": [
            {"period": "fiveHour", "remaining_percent": 73, "resets_at": 1798468200},
            {"period": "weekly", "remaining_percent": 97.5, "resets_at": None}]},
        {"id": "gemini", "name": "Antigravity", "windows": [
            {"period": "weekly", "remaining_percent": 79, "resets_at": 1798934912},
            {"period": "fiveHour", "remaining_percent": 100, "resets_at": None}]},
    ]}
    assert (await brains._one("claude"))["available"]
    assert calls(tmp_path, "claude") == calls(tmp_path, "gemini") == ["probe stored", "usage stored"]


@pytest.mark.parametrize("name", ["claude", "codex"])
async def test_a_connected_cli_key_has_no_subscription_allowance(tmp_path, name):
    brains = CliBrains(home=tmp_path, commands={name: command(tmp_path, name, "api")}, environ={})
    assert (await brains.sign_in(name))["reconnected"]
    assert await allowances.read_allowances(brains) == {"brains": []}
    quotas = SimpleNamespace(allowances=lambda _: [{"period": "weekly"}], list=lambda: [])
    assert await allowances.cached_allowances(brains, quotas) == {"brains": [], "quotas": []}
    assert calls(tmp_path, name) == ["probe stored"]
