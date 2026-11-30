import asyncio

import pytest

from harness_kit import CrashPoint, InjectedCrash, ScriptedModel
from raphael_core.agent.permissions import PermissionCards
from raphael_core.integrations.client import CallOutcome
from raphael_core.memory import tool_events

from .conftest import decision
from .test_narration import use
from .test_permission_cards import chat, finished, owner, typed
from .test_plugins import plugins
from .test_service import make_rig


async def test_recovery_continues_after_an_approved_effect_raises(owner, plugins, client, monkeypatch, make_rig):
    await plugins.connect(note="T2")
    asked = []
    for text in ("first", "second"):
        model = ScriptedModel(chat("", use("Notes__note", {"text": text})), finished("Saved."))
        monkeypatch.setattr(client, "chat_tools", model.chat_tools)
        client.decisions.append(decision("answer"))
        cards = PermissionCards(owner.conn)
        rig = make_rig(plugins=plugins.hub, gate=owner.gate, permissions=cards)
        asked.append(await typed(rig, text=f"Save the {text} example.", session=text))
        assert asked[-1].get("confirm"), (asked[-1], len(model.chat_calls))
        crash = CrashPoint("approved")
        with monkeypatch.context() as approval_boundary:
            approval_boundary.setattr(cards, "_notify", lambda *_: crash("approved"))
            with pytest.raises(InjectedCrash, match="approved"):
                await rig.confirm(asked[-1]["confirm"]["id"])
        await rig.aclose()
    attempts = []

    async def backend(server, name, arguments, **kwargs):
        attempts.append(arguments["text"])
        return CallOutcome(f"Saved the {arguments['text']} note.", False)

    monkeypatch.setattr(plugins.hub._connector, "call_tool", backend)
    failed = iter([True])
    owner.conn.create_function("fail_effect_publish", 1,
                               lambda turn_id: turn_id == asked[0]["turn_id"] and next(failed, False))
    owner.conn.executescript(
        "CREATE TEMP TRIGGER reject_one_effect BEFORE INSERT ON turn_tool_events "
        "WHEN fail_effect_publish(NEW.turn_id) BEGIN SELECT RAISE(ABORT, 'write failed'); END;"
    )
    restarted = make_rig(plugins=plugins.hub, gate=owner.gate, permissions=PermissionCards(owner.conn))
    restarted.service.start()
    await asyncio.gather(restarted.service._effect_recovery, return_exceptions=True)
    assert attempts == ["first", "second"]
    first, second = [tool_events.read(owner.conn, ask["turn_id"])[0] for ask in asked]
    assert first["outcome"] == "outcome_unknown"
    assert "Saved the second note." in second["redacted_result"]
