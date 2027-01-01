import json
from unittest.mock import AsyncMock

from raphael_core.agent.cli import allowances
from raphael_core.agent.cli.discovery import CliBrains

from .test_service import make_rig


async def refresh(make_rig, monkeypatch, tmp_path, live):
    monkeypatch.setattr(CliBrains, "logged_in", lambda self, name: name == "codex")
    (tmp_path / ".codex").mkdir()
    (tmp_path / ".codex" / "auth.json").write_text("{}")
    rig = make_rig(cli_brains=CliBrains(home=tmp_path, environ={}, commands={"codex": ["codex"]}))
    snapshot = {"primary": {"windowDurationMins": 300, "usedPercent": 100,
                            "resetsAt": rig.wall() // 1000 + 3600},
                "credits": {"hasCredits": True, "unlimited": False, "balance": "20636.3"}}
    child = AsyncMock()
    initialized = b'{"id":1,"result":{}}'
    limits = json.dumps({"id": 2, "result": {"rateLimits": snapshot}}).encode()
    child.process.stdout.readline.side_effect = [initialized, limits, initialized, TimeoutError()]
    monkeypatch.setattr(allowances, "Child", lambda *args, **kwargs: child)
    first = await rig.call("usage.allowances")
    credits = first["brains"][0]["credits"]
    assert credits["balance"] == 20636.3 and credits["has_credits"]
    result = await rig.call("usage.allowances", {"refresh": live})
    assert child.process.stdout.readline.await_count == (4 if live else 2)
    row, = result["brains"]
    assert row["source"] == "reported" and row["windows"][0]["status"] == "rejected"
    assert result["quotas"] == [] and rig.service.quotas.credits["codex"] == credits
    return row.get("credits"), credits


async def test_a_timed_out_allowance_refresh_keeps_the_last_credits(make_rig, monkeypatch, tmp_path):
    actual, expected = await refresh(make_rig, monkeypatch, tmp_path, True)
    assert actual == expected


async def test_a_cached_allowance_read_keeps_the_last_credits(make_rig, monkeypatch, tmp_path):
    actual, expected = await refresh(make_rig, monkeypatch, tmp_path, False)
    assert actual == expected


async def test_a_missing_credit_report_keeps_the_balance_until_the_provider_replaces_it(make_rig, monkeypatch):
    from .test_quota import _live_codex, _signed_in_codex

    rig, notices = _signed_in_codex(monkeypatch, make_rig)
    left = {"has_credits": True, "unlimited": True, "balance": None}
    spent = {"has_credits": False, "unlimited": False, "balance": 0.0}
    window = {"period": "fiveHour", "remaining_percent": 0, "resets_at": rig.wall() // 1000 + 3600}
    reads = AsyncMock(side_effect=[_live_codex(window, credits=left), _live_codex(), _live_codex(window),
                                  _live_codex(window, credits=spent), _live_codex()])
    monkeypatch.setattr(allowances, "read_allowances", reads)
    await rig.call("usage.allowances")
    notices.clear()
    for source in ("reported", "live"):
        result = await rig.call("usage.allowances")
        assert result["brains"][0]["source"] == source
        assert result["brains"][0]["credits"] == left and not result["quotas"]
    assert notices == []
    for source in ("live", "reported"):
        result = await rig.call("usage.allowances")
        assert result["brains"][0]["source"] == source
        assert result["brains"][0]["credits"] == spent and result["quotas"][0]["provider"] == "codex"
