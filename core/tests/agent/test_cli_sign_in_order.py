import asyncio
import threading
from types import SimpleNamespace
from unittest.mock import AsyncMock

from cli_signin_kit import command
from harness_kit import Wait
from raphael_core.agent.cli import discovery
from raphael_core.agent.cli.brains import cursor
from raphael_core.agent.cli.process import Child
from raphael_core.agent.cli.terminal_login import TerminalSignIn

from .test_cli_brains import SignInProcess
from .test_narration import typed
from .test_service import make_rig  # noqa: F401


async def finish_login(make_rig, monkeypatch, tmp_path, disconnect):
    process, settled, returned = SignInProcess(), asyncio.Event(), []
    monkeypatch.setattr(discovery, "sys", SimpleNamespace(platform="darwin"))
    monkeypatch.setattr(discovery, "TerminalSignIn", lambda argv: process)
    (tmp_path / ".codex").mkdir()
    (tmp_path / ".codex" / "auth.json").write_text("{}")
    brains = discovery.CliBrains(home=tmp_path, environ={}, commands={"codex": command(tmp_path, "codex")},
                                 notify=lambda *_: settled.set() if process.poll() is not None else None)
    rig = make_rig(cli_brains=brains)
    monkeypatch.setattr(brains, "_read_version", AsyncMock(return_value={}))
    monkeypatch.setattr(brains, "_needs_models", lambda name: False)
    brains.sign_in_lost("codex", "expired")
    brains.on_back.append(returned.append)
    assert await rig.call("brains.cli_login", {"id": "codex", "again": True}) == {"started": True}
    row = next(c for c in (await rig.call("brains.cli"))["clis"] if c["id"] == "codex")
    assert row["available"] and row["signing_in"] and row["sign_in_lost"] == "expired"
    if disconnect:
        await rig.call("brains.cli_disconnect", {"id": "codex"})
        assert rig.settings.get("disconnected_clis") == ["codex"]
    process.finish(0)
    await asyncio.wait_for(settled.wait(), 2)
    return rig.settings.get("disconnected_clis"), brains.available("codex"), returned


async def test_a_disconnect_wins_over_a_sign_in_that_ends_later(make_rig, monkeypatch, tmp_path):
    assert await finish_login(make_rig, monkeypatch, tmp_path, True) == (["codex"], False, [])


async def test_a_sign_in_that_ends_brings_the_cli_back(make_rig, monkeypatch, tmp_path):
    assert await finish_login(make_rig, monkeypatch, tmp_path, False) == ([], True, ["codex"])


async def stop_during_status(make_rig, monkeypatch, tmp_path, method):
    brains = discovery.CliBrains(home=tmp_path, environ={}, commands={"cursor": ["cursor-agent"]})
    path, = brains._credential_files("cursor")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.touch()
    monkeypatch.setattr(brains, "_read_version", AsyncMock(return_value={}))
    rig = make_rig(cli_brains=brains)
    await rig.call("brains.cli_disconnect", {"id": "cursor"})
    working = Wait(None)
    rig.client.chats = [working]
    turn = asyncio.create_task(typed(rig))
    await asyncio.wait_for(working.entered.wait(), 3)
    loop, probing, stopped = asyncio.get_running_loop(), asyncio.Event(), threading.Event()
    order = []

    async def status(command, environ):
        loop.call_soon_threadsafe(probing.set)
        stopped.wait(timeout=2)
        order.append("status")
        return True

    monkeypatch.setattr(cursor, "cursor_status", status)
    request = asyncio.create_task(rig.call(method, {"id": "cursor"} if method == "brains.cli_login" else {}))
    await asyncio.wait_for(probing.wait(), 4)
    await rig.call("agent.cancel", {"session_id": "live"})
    order.append("stop")
    stopped.set()
    await asyncio.gather(request, turn)
    assert (await rig.turns())[0]["status"] == "cancelled"
    return order


async def test_stop_is_carried_out_while_connecting_still_reads_the_status(make_rig, monkeypatch, tmp_path):
    assert await stop_during_status(make_rig, monkeypatch, tmp_path, "brains.cli_login") == ["stop", "status"]


async def test_stop_is_carried_out_while_the_list_still_reads_the_status(make_rig, monkeypatch, tmp_path):
    assert await stop_during_status(make_rig, monkeypatch, tmp_path, "brains.cli") == ["stop", "status"]


async def test_a_disconnect_wins_over_a_status_that_is_still_being_read(make_rig, monkeypatch, tmp_path):
    brains = discovery.CliBrains(home=tmp_path, environ={}, commands={"codex": ["codex"]})
    rig = make_rig(cli_brains=brains)
    reading, answered = threading.Event(), threading.Event()

    def logged_in(name):
        reading.set()
        answered.wait(timeout=2)
        return True

    monkeypatch.setattr(brains, "logged_in", logged_in)
    connecting = asyncio.create_task(rig.call("brains.cli_login", {"id": "codex"}))
    await asyncio.to_thread(reading.wait, 2)
    await rig.call("brains.cli_disconnect", {"id": "codex"})
    answered.set()
    assert await connecting == {"started": False}
    assert rig.settings.get("disconnected_clis") == ["codex"]


def test_antigravity_terminal_sign_in_disables_updates(monkeypatch):
    monkeypatch.setenv("AGY_CLI_DISABLE_AUTO_UPDATE", "false")
    window = TerminalSignIn(["agy"], opener=lambda *args, **kwargs: SimpleNamespace(returncode=0))
    try:
        lines = (window.folder / "sign-in.command").read_text(encoding="utf-8").splitlines()
        assert "export AGY_CLI_DISABLE_AUTO_UPDATE=true" in lines[:lines.index("agy")]
        assert Child(["agy", "models"]).environ["AGY_CLI_DISABLE_AUTO_UPDATE"] == "true"
    finally:
        window.terminate()
