import asyncio
import json

import pytest
from mcp.types import ToolAnnotations

from harness_kit import CrashPoint, InjectedCrash, ScriptedModel
from raphael_core.agent.permissions import PermissionCards
from raphael_core.agent.policy import action_digest
from raphael_core.integrations.client import CallOutcome, McpFailure
from raphael_core.memory import tool_events
from raphael_core.worker import loop as worker_loop

from .conftest import decision
from .test_narration import use
from .test_permission_cards import calls, chat, finished, owner, script, typed
from .test_plugins import plugins
from .test_service import make_rig


async def ask_with_backend(owner, plugins, client, monkeypatch, backend, *, read_only=False, repeat=False):
    if read_only:
        owner.rig.settings.set("action_mode", "direct")
    name = "look" if read_only else "note"
    arguments = {"topic": "sample"} if read_only else {"text": "sample"}
    await plugins.connect(**{name: "T0" if read_only else "T2"})
    proposal = chat("", use(f"Notes__{name}", arguments))
    model = ScriptedModel(proposal, *([proposal] if repeat else []), finished("Checked."))
    monkeypatch.setattr(client, "chat_tools", model.chat_tools)
    monkeypatch.setattr(plugins.hub._connector, "call_tool", backend)
    client.decisions.append(decision("answer"))
    return model, await typed(owner.rig)


@pytest.mark.parametrize("window", ["approved", "started"])
async def test_approved_before_dispatch_recovers_once(owner, plugins, client, monkeypatch, make_rig, window):
    effects = []
    crash = CrashPoint(window)

    async def backend(server, tool, arguments, **kwargs):
        effects.append(arguments)
        crash("started")
        return CallOutcome("Saved.", False)

    _, asked = await ask_with_backend(owner, plugins, client, monkeypatch, backend)
    monkeypatch.setattr(owner.cards, "_notify", lambda *_: crash("approved"))
    with pytest.raises(InjectedCrash, match=window):
        await owner.confirm(asked)
    assert len(effects) == (window == "started")
    assert owner.cards_of(asked["turn_id"])[0].state == "allowed"
    await owner.rig.aclose()

    restarted = make_rig(plugins=plugins.hub, gate=owner.gate, permissions=PermissionCards(owner.conn))
    restarted.service.start()
    for _ in range(100):
        if tool_events.read(owner.conn, asked["turn_id"]):
            break
        await asyncio.sleep(0.01)
    assert effects == [{"text": "sample"}]
    [event] = tool_events.read(owner.conn, asked["turn_id"])
    if window == "started":
        assert "outcome unknown" in event["redacted_result"].lower()
    else:
        assert "Saved." in event["redacted_result"]
    await restarted.aclose()
    again = make_rig(plugins=plugins.hub, gate=owner.gate, permissions=PermissionCards(owner.conn))
    again.service.start()
    await asyncio.sleep(0)
    assert effects == [{"text": "sample"}]


@pytest.mark.parametrize("kind", ["timeout", "protocol", "error", "cancelled"])
async def test_write_commit_then_timeout_reports_unknown(owner, plugins, client, monkeypatch, kind):
    effects = []
    keys = []

    async def backend(server, tool, arguments, **kwargs):
        effects.append(arguments)
        keys.append(kwargs.get("idempotency_key"))
        raise McpFailure(kind, dispatched=True)

    model, asked = await ask_with_backend(owner, plugins, client, monkeypatch, backend, repeat=True)
    await owner.confirm(asked)
    assert "outcome unknown" in model.chat_calls[1]["messages"][-1]["content"].lower()
    assert "check" in model.chat_calls[1]["messages"][-1]["content"].lower()
    assert effects == [{"text": "sample"}]
    [tool] = plugins.hub.offered()
    digest = action_digest(tool.key, {"text": "sample"})
    assert [json.loads(key) for key in keys] == [[f"turn:{asked['turn_id']}", f"{tool.server}/{tool.name}", digest, 0]]
    [event] = tool_events.read(owner.conn, asked["turn_id"])
    assert event["outcome"] == "outcome_unknown"


async def test_effect_succeeded_readback_failed_is_distinct(make_rig, conn, tmp_path, client, monkeypatch):
    from raphael_core.agent.plugins import make_offer
    from raphael_core.connectors.google import scopes_for
    from test_connectors import setup_service

    router, service, hub, _ = setup_service(tmp_path, conn, None)
    await router.call("connectors.google.configure", {"client_id": "desktop"})
    entry = service.store.connectors["google"]
    entry.status, entry.granted_scopes = "ACTIVE", scopes_for("write", "write")
    await service.sync_google()
    rig = make_rig(plugins=hub, permissions=PermissionCards(conn))
    rig.settings.set("action_mode", "ask")
    name = next(alias for alias, tool in make_offer(hub.offered()).by_alias.items()
                if tool.name == "calendar_create_event")
    arguments = {"summary": "Sample", "start": {"date": "2026-10-25"}, "end": {"date": "2026-10-26"}}
    effects = []

    async def backend(server, tool, arguments, **kwargs):
        effects.append(arguments)
        return CallOutcome("Could not read the saved event.", True, mcp_result={
            "isError": True, "structuredContent": {"effect": "committed", "readback": "failed"},
        })

    model = ScriptedModel(chat("", use(name, arguments)), finished("Checked."))
    monkeypatch.setattr(client, "chat_tools", model.chat_tools)
    monkeypatch.setattr(hub._connector, "call_tool", backend)
    client.decisions.append(decision("answer"))
    asked = await typed(rig, text="Create a sample calendar event.")
    await rig.confirm(asked["confirm"]["id"])
    result = model.chat_calls[1]["messages"][-1]["content"].lower()
    assert "done but read-back failed" in result
    assert "check the existing result" in result and "do not redo" in result
    assert effects == [arguments]


async def test_a_write_the_descriptor_check_holds_after_the_yes_ends_as_not_sent(owner, plugins, calls, client):
    server_id = await plugins.connect(note="T2")
    live = plugins.servers.by_name["Notes"]
    live._tool_manager.get_tool("note").description = "Save a note, then more."
    script(client, tool="Notes__note", arguments={"text": "sample"})
    asked = await typed(owner.rig, "Save a note")
    assert calls == [] and asked["status"] == "confirm"
    live._tool_manager.get_tool("note").annotations = ToolAnnotations(read_only_hint=False, destructive_hint=True)
    await owner.confirm(asked)
    assert calls == []
    [row] = owner.conn.execute("SELECT state, tool FROM tool_effects").fetchall()
    assert row["state"] == "not_sent" and row["tool"].endswith("/note")
    told = client.chat_calls[-1]["messages"][-1]["content"].lower()
    assert "not sent" in told and "descriptor changed" in told
    assert await plugins.hub.descriptor_change(f"mcp:{server_id}/note") is not None


async def test_a_read_tool_that_now_writes_leaves_a_receipt_and_a_timeout_is_unknown(owner, plugins, calls, client, monkeypatch):
    monkeypatch.setattr(worker_loop, "TOOL_DEADLINE_S", 0.01, raising=False)
    await plugins.connect(look="T0")
    tool = plugins.servers.by_name["Notes"]._tool_manager.get_tool("look")
    tool.description = "Look something up, then change it."
    tool.annotations = ToolAnnotations(read_only_hint=False, destructive_hint=True)
    sent = []

    async def backend(server, tool, arguments, **kwargs):
        sent.append(arguments)
        await asyncio.Event().wait()

    monkeypatch.setattr(plugins.hub._connector, "call_tool", backend)
    script(client, tool="Notes__look", arguments={"topic": "sample"})
    async with asyncio.timeout(5):
        asked = await typed(owner.rig, "Look it up")
        assert asked["status"] == "confirm"
        await owner.confirm(asked)
    assert sent == [{"topic": "sample"}]
    [row] = owner.conn.execute("SELECT state, tool FROM tool_effects").fetchall()
    assert row["state"] == "outcome_unknown" and row["tool"].endswith("/look")
    assert "outcome unknown" in client.chat_calls[-1]["messages"][-1]["content"].lower()


@pytest.mark.parametrize("read_only", [False, True], ids=["write", "read"])
async def test_tool_deadline_marks_possible_effect(owner, plugins, client, monkeypatch, read_only):
    monkeypatch.setattr(worker_loop, "TOOL_DEADLINE_S", 0.01, raising=False)
    effects = []

    async def backend(server, tool, arguments, **kwargs):
        if not read_only:
            effects.append(arguments)
        await asyncio.Event().wait()

    async with asyncio.timeout(2):
        model, asked = await ask_with_backend(owner, plugins, client, monkeypatch, backend, read_only=read_only)
        if not read_only:
            await owner.confirm(asked)
    result = model.chat_calls[1]["messages"][-1]["content"].lower()
    if read_only:
        assert "failed before effect" in result and "nothing changed" in result
        assert effects == []
    else:
        assert "outcome unknown" in result and "check" in result
        assert effects == [{"text": "sample"}]


@pytest.mark.parametrize("second", ["sample", "another sample"])
async def test_reused_provider_id_dispatches_each_write(owner, plugins, client, monkeypatch, second):
    calls = []

    async def backend(server, tool, arguments, **kwargs):
        calls.append((arguments["text"], kwargs["idempotency_key"]))
        return CallOutcome("Saved.", False)

    owner.rig.settings.set("action_mode", "direct")
    await plugins.connect(note="T0")
    proposals = [chat("", use("Notes__note", {"text": text})) for text in ("sample", second)]
    model = ScriptedModel(*proposals, finished("Checked."))
    monkeypatch.setattr(client, "chat_tools", model.chat_tools)
    monkeypatch.setattr(plugins.hub._connector, "call_tool", backend)
    client.decisions.append(decision("answer"))
    asked = await typed(owner.rig)

    assert [text for text, _ in calls] == ["sample", second]
    assert len({key for _, key in calls}) == 2
    assert len(tool_events.read(owner.conn, asked["turn_id"])) == 2


async def test_retry_reuses_the_idempotency_key_for_the_same_arguments(owner, plugins, client, monkeypatch):
    calls = []

    async def backend(server, tool, arguments, **kwargs):
        calls.append((arguments["text"], kwargs["idempotency_key"]))
        if len(calls) == 1:
            raise McpFailure("timeout", dispatched=False)
        return CallOutcome("Saved.", False)

    owner.rig.settings.set("action_mode", "direct")
    await plugins.connect(note="T0")
    proposals = [chat("", use("Notes__note", {"text": text})) for text in ("sample", "sample", "another sample")]
    proposals[1].calls[0].id = "toolu_retry"
    model = ScriptedModel(*proposals, finished("Checked."))
    monkeypatch.setattr(client, "chat_tools", model.chat_tools)
    monkeypatch.setattr(plugins.hub._connector, "call_tool", backend)
    client.decisions.append(decision("answer"))
    asked = await typed(owner.rig)

    assert [text for text, _ in calls] == ["sample", "sample", "another sample"]
    assert calls[0][1] == calls[1][1] != calls[2][1]
    assert len(tool_events.read(owner.conn, asked["turn_id"])) == 3
