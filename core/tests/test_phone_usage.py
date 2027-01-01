import asyncio
import json
from pathlib import Path

import pytest

from raphael_core.app import App
from raphael_core.protocol import RpcError

CONTRACT = Path(__file__).resolve().parents[2] / "app/src-tauri/link/contract"
STAMP = 1900000000000
RESET = 1900003600


def sample(name):
    return json.loads((CONTRACT / (name + ".json")).read_text(encoding="utf-8"))


@pytest.fixture
async def phone(tmp_path):
    app = App(data_dir=tmp_path / "data", memory_dir=tmp_path / "memory", fake_llm=True)

    async def call(method, *, peer="example", **params):
        return await app.call("remote.call", {"peer": peer, "connection": None, "method": method, "params": params})

    try:
        yield app, call
    finally:
        await app.aclose()


def signed_in(app, monkeypatch, *names):
    brains = app.agent._cli_brains
    monkeypatch.setattr(brains, "command", lambda name: ["never-started"] if name in names else None)
    monkeypatch.setattr(brains, "logged_in", lambda name: True)


def status(monkeypatch, app, answer):
    original = app.call

    async def call(method, params=None):
        if method == "status.get":
            if isinstance(answer, Exception):
                raise answer
            return {"openrouter": answer, "last": {"text": "private"}}
        return await original(method, params)

    monkeypatch.setattr(app, "call", call)


def key(state="ok", error=None, monthly=3.25, limit=20, left=16.75):
    return {"state": state, "error": error, "key": {"label": "private"},
            "usage": {"monthly": monthly, "limit": limit, "limit_remaining": left, "total": 99}}


async def test_the_phone_reads_usage_without_starting_a_program(phone, monkeypatch):
    app, call = phone
    brains = app.agent._cli_brains
    asked = []

    def probe(*args):
        asked.append(args)
        raise AssertionError("A cached read starts no program")

    monkeypatch.setattr(brains, "command", lambda name: ["never-started"])
    monkeypatch.setattr(brains.signins, "read", probe)
    monkeypatch.setattr("raphael_core.agent.cli.allowances.read_allowances", probe)
    status(monkeypatch, app, key())
    quotas = app.agent.quotas
    monkeypatch.setattr(quotas, "now_ms", lambda: STAMP)

    def record(provider, windows, **extra):
        quotas.record(provider, {"windows": [dict(zip(("period", "remaining_percent", "resets_at", "status"), row, strict=True))
                                             for row in windows], **extra})

    record("codex", [("fiveHour", 6, RESET, "allowed_warning"), ("weekly", 62, 1900500000, "allowed")],
           credits={"has_credits": True, "unlimited": False, "balance": 12.5})
    record("claude", [("fiveHour", 0, RESET, "rejected"), ("weekly", 100, 1900500000, "allowed")])
    expected = sample("usage.allowances")
    assert await call("usage.allowances") == expected["result"]
    status(monkeypatch, app, key(limit=None, left=None))
    assert await call("usage.allowances", refresh=False) == expected["examples"][0]["result"]
    status(monkeypatch, app, RuntimeError("private failure"))
    assert await call("usage.allowances") == {name: expected["result"][name] for name in ("brains", "quotas")}
    assert not asked


async def test_only_what_the_phone_draws_crosses_the_link(phone, monkeypatch):
    app, call = phone
    expected = sample("usage.allowances")["examples"]
    live = expected[1]["result"]
    asked = []
    original = app.call

    async def core(method, params=None):
        if method == "usage.allowances":
            asked.append(params)
            if not params["refresh"]:
                return {"brains": [], "quotas": []}
            row = dict(live["brains"][0], account="private", email="private", error="private")
            row["windows"] = [{"period": "fiveHour", "remaining_percent": 81, "resets_at": RESET, "detail": "private"}]
            return {"brains": [row], "quotas": [], "chatgpt": {"email": "private"}}
        if method == "status.get":
            return {"openrouter": key("error", "auth") if params == {} and asked[-1]["refresh"] else {"state": "no_key"}}
        return await original(method, params)

    monkeypatch.setattr(app, "call", core)
    assert await call("usage.allowances", refresh=True) == live
    assert await call("usage.allowances") == expected[2]["result"]
    assert asked == [{"refresh": True}, {"refresh": False}]
    assert "private" not in json.dumps([live, expected])


@pytest.mark.parametrize("answer,block", [
    (None, None),
    ({"state": "no_key"}, None),
    ({"state": "unknown", "usage": None}, None),
    ({"state": "error", "error": "network", "usage": None}, {"state": "unreadable"}),
    ({"state": "ok", "usage": {"monthly": None}}, {"state": "unreadable"}),
    (key("error", "auth"), {"state": "unreadable"}),
    (key("error", "network"), {"state": "spend", "monthly_usd": 3.25, "limit_usd": 20, "remaining_usd": 16.75}),
    (key(limit=0, left=-2), {"state": "spend", "monthly_usd": 3.25, "limit_usd": None, "remaining_usd": 0}),
    (key(monthly=float("nan")), {"state": "unreadable"}),
])
async def test_the_openrouter_block_follows_the_window(phone, monkeypatch, answer, block):
    app, call = phone
    signed_in(app, monkeypatch)
    status(monkeypatch, app, answer)
    result = await call("usage.allowances")
    assert result.get("openrouter") == block
    assert ("openrouter" in result) == (block is not None)


async def test_two_phones_share_one_live_read(phone, monkeypatch):
    app, call = phone
    release = asyncio.Event()
    reads = []

    async def live(brains):
        reads.append(brains)
        await release.wait()
        return {"brains": []}

    monkeypatch.setattr("raphael_core.agent.cli.allowances.read_allowances", live)
    status(monkeypatch, app, {"state": "no_key"})
    asked = [asyncio.create_task(call("usage.allowances", peer=peer, refresh=True)) for peer in ("one", "two")]
    for _ in range(20):
        await asyncio.sleep(0)
    release.set()
    assert await asyncio.gather(*asked) == [{"brains": [], "quotas": []}] * 2
    assert len(reads) == 1


async def test_fast_mode_changes_one_member_and_needs_a_model_that_has_it(phone, monkeypatch):
    app, call = phone
    member = (await app.call("members.create", {"name": "Mira"}))["member"]["id"]
    changes = []
    app.set_notifier(lambda method, params: changes.append((method, params)))
    original = app.call

    def row(identifier, name, fast):
        return {"id": identifier, "name": name, "fast": fast, "reasoning_efforts": ["high"], "default_effort": "high"}

    def program(identifier, models, off=None):
        return {"id": identifier, "installed": True, "available": True, "models": models, "fast_off": off}

    clis = [program("codex", [row("cli:codex:atlas", "Atlas", True)], "unavailable"),
            program("claude", [row("cli:claude:summit", "Summit", True), row("cli:claude:brook", "Brook", False)])]

    async def services(method, params=None):
        if method == "brains.cli":
            return {"clis": clis}
        if method == "models.catalog":
            return {"llm": []}
        if method == "providers.list":
            return {"providers": []}
        if method == "chatgpt.status":
            return {"signed_in": False}
        return await original(method, params)

    monkeypatch.setattr(app, "call", services)
    settings = app.agent._settings
    settings.set("agent_model", "cli:claude:brook")
    await call("members.set_model", member_id=member, model="cli:claude:summit?effort=high")
    example = sample("members.set_fast")
    assert await call("members.set_fast", member_id=member, fast=True) == dict(example["result"], member_id=member)
    assert settings.get("fast_members") == [member]
    assert changes[-1] == ("settings.changed", {})
    listed = await call("members.models", member_id=member)
    assert listed == dict(sample("members.models")["examples"][1]["result"], member_id=member)
    with pytest.raises(RpcError):
        await call("members.set_fast", member_id=0, fast=True)
    assert settings.get("fast_members") == [member]
    assert not (await call("members.models", member_id=0))["fast"]

    settings.set("agent_model", "cli:codex:atlas")
    await asyncio.gather(call("members.set_fast", peer="two", member_id=0, fast=True),
                         call("members.set_fast", member_id=member, fast=True))
    assert sorted(settings.get("fast_members")) == [0, member]
    await call("members.set_model", member_id=member, model="cli:claude:brook?effort=high")
    with pytest.raises(RpcError):
        await call("members.set_fast", member_id=member, fast=True)
    changes.clear()
    assert await call("members.set_fast", member_id=member, fast=False) == {"member_id": member, "fast": False}
    assert settings.get("fast_members") == [0]
    assert changes == [("settings.changed", {})]
    assert await call("members.set_fast", **example["examples"][0]["params"]) == example["examples"][0]["result"]
    assert settings.get("fast_members") == []
    for fast in (True, False):
        with pytest.raises(RpcError):
            await call("members.set_fast", member_id=member + 100, fast=fast)
    with pytest.raises(RpcError):
        await call("settings.set", key="fast_members", value=[member])
