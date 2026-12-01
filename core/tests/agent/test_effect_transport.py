import asyncio
from contextlib import asynccontextmanager

import anyio
import httpx
import pytest

from raphael_core.agent.effects import EffectReceipts, result_class
from raphael_core.connectors.google import TOKEN, scopes_for
from raphael_core.integrations.pool import McpPool

from .test_plugins import plugins


@pytest.mark.parametrize("pooled", [False, True])
@pytest.mark.parametrize("after_dispatch", [False, True])
async def test_transport_deadline_only_makes_a_dispatched_write_uncertain(plugins, monkeypatch, pooled, after_dispatch):
    server_id = await plugins.connect(note="T0")
    connector = plugins.hub._connector
    original = connector._opener
    dispatched = []

    async def timeout(*args, **kwargs):
        dispatched.append(True)
        raise TimeoutError

    @asynccontextmanager
    async def opener(server, secrets):
        if not after_dispatch:
            raise TimeoutError
        async with original(server, secrets) as client:
            monkeypatch.setattr(client, "call_tool", timeout)
            yield client

    monkeypatch.setattr(connector, "_opener", opener)
    pool = McpPool() if pooled else None
    try:
        outcome = await plugins.hub.call(f"mcp:{server_id}/note", {"text": "sample"}, approver="auto", pool=pool)
    finally:
        if pool:
            await pool.aclose()
    assert dispatched == ([True] if after_dispatch else [])
    assert outcome.kind == "timeout"
    terminal = result_class(outcome.ok, outcome.kind, writes=True, explicit=getattr(outcome, "result_class", None))
    assert terminal == ("outcome_unknown" if after_dispatch else "failed_before_effect")


@pytest.mark.parametrize("pooled", [False, True])
@pytest.mark.parametrize("error", [anyio.EndOfStream, RuntimeError])
async def test_a_lost_write_reply_has_unknown_outcome(plugins, monkeypatch, pooled, error):
    server_id = await plugins.connect(note="T0")
    connector = plugins.hub._connector
    original = connector._opener
    applied = []

    @asynccontextmanager
    async def opener(server, secrets):
        async with original(server, secrets) as client:
            async def write(name, arguments, **kwargs):
                applied.append(arguments)
                raise error()

            monkeypatch.setattr(client, "call_tool", write)
            yield client

    monkeypatch.setattr(connector, "_opener", opener)
    pool = McpPool() if pooled else None
    try:
        outcome = await plugins.hub.call(f"mcp:{server_id}/note", {"text": "sample"}, approver="auto", pool=pool)
    finally:
        if pool:
            await pool.aclose()
    assert applied == [{"text": "sample"}]
    assert result_class(outcome.ok, outcome.kind, writes=True, explicit=outcome.result_class) == "outcome_unknown"


@pytest.mark.parametrize("pooled", [False, True])
@pytest.mark.parametrize("outer_deadline", [False, True])
async def test_google_token_timeout_leaves_the_write_unsent(tmp_path, conn, pooled, outer_deadline):
    from test_connectors import setup_service

    requests = []

    async def respond(request):
        requests.append(str(request.url))
        if outer_deadline:
            await asyncio.Event().wait()
        raise httpx.ReadTimeout("No token reply")

    router, service, hub, vault = setup_service(tmp_path, conn, respond)
    await router.call("connectors.google.configure", {"client_id": "desktop"})
    vault.set("connectors:google:refresh_token", "sample-token")
    entry = service.store.connectors["google"]
    entry.status, entry.granted_scopes = "ACTIVE", scopes_for("write", "write")
    await service.sync_google()
    tool = next(item for item in hub.offered() if item.name == "calendar_create_event")
    arguments = {"summary": "Sample", "start": {"date": "2026-10-25"}, "end": {"date": "2026-10-26"}}
    pool = McpPool() if pooled else None

    async def work():
        return await hub.call(tool.key, arguments, approver="user", pool=pool)

    try:
        outcome, terminal = await EffectReceipts(conn).dispatch(
            work, lambda item: (item.ok, item.kind, item.result_class),
            seconds=0.05 if outer_deadline else None, writes=True,
        )
    finally:
        if pool:
            await pool.aclose()
    assert requests == [TOKEN]
    assert outcome is None if outer_deadline else outcome.kind == "timeout"
    assert terminal == "failed_before_effect"


@pytest.mark.parametrize("stage", ["connect", "reply"])
async def test_google_write_distinguishes_connect_failure_from_a_lost_reply(tmp_path, conn, stage):
    from test_connectors import setup_service

    attempts = []
    scopes = scopes_for("write", "write")

    async def respond(request):
        if str(request.url) == TOKEN:
            return httpx.Response(200, json={"access_token": "sample-access", "expires_in": 3600,
                                             "scope": " ".join(scopes)})
        if stage == "connect":
            raise httpx.ConnectTimeout("No connection")
        await request.extensions["trace"]("http11.send_request_body.started", {})
        attempts.append(request.method)
        return httpx.Response(200, text="Reply could not be read")

    router, service, hub, vault = setup_service(tmp_path, conn, respond)
    await router.call("connectors.google.configure", {"client_id": "desktop"})
    vault.set("connectors:google:refresh_token", "sample-token")
    entry = service.store.connectors["google"]
    entry.status, entry.granted_scopes = "ACTIVE", scopes
    await service.sync_google()
    tool = next(item for item in hub.offered() if item.name == "calendar_create_event")
    arguments = {"summary": "Sample", "start": {"date": "2026-10-25"}, "end": {"date": "2026-10-26"}}
    outcome = await hub.call(tool.key, arguments, approver="user")
    assert attempts == (["POST"] if stage == "reply" else [])
    assert outcome.kind == ("protocol" if stage == "reply" else "timeout")
    assert result_class(outcome.ok, outcome.kind, writes=True, explicit=outcome.result_class) == (
        "outcome_unknown" if stage == "reply" else "failed_before_effect")
