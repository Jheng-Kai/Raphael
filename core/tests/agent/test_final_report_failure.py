from raphael_core.agent.persona import phrase
from raphael_core.brain.openrouter import OpenRouterError
from raphael_core.failures import Missing

from .test_narration import chat, typed
from .test_service import make_rig


async def rejected(rig, first):
    rig.client.chats = [*first, OpenRouterError(401, "auth", "Expired")]
    result = await typed(rig)
    assert len(rig.client.chat_calls) == len(first) + 1
    if first:
        assert rig.client.chat_calls[-1]["tools"] == []
    [turn] = await rig.turns()
    assert turn["status"] == "error"
    repairs = [step["missing"] for step in turn["steps"] if step.get("missing")]
    assert (result["text"], (turn.get("failure") or {}).get("kind"), repairs) == (
        phrase("en", "auth"), "auth_expired", [Missing("openrouter", "provider", "broken", "models").wire()])


async def test_auth_failure_on_final_report(make_rig):
    await rejected(make_rig(), [chat("", ("local_time", {})), chat("")])


async def test_auth_failure_on_first_request(make_rig):
    await rejected(make_rig(), [])
