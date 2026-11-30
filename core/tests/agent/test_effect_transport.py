from contextlib import asynccontextmanager

import pytest

from raphael_core.agent.effects import result_class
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
