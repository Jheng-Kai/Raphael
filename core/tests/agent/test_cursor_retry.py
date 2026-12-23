from raphael_core.messaging.words import plain_replies

from .test_narration import typed
from .test_service import claude_child, make_rig, prediction_cli, rig


PRICE = "The price is $50."


async def price_replies(rig, child, discarded, *, resume=False, output="stream"):
    def say(text, **fields):
        child.packet(type="assistant", session_id="next", message={"role": "assistant",
                     "content": [{"type": "text", "text": text}]}, **fields)

    rig.settings.set("agent_model", "cli:cursor:sonnet-4.5")
    child.packet(type="system", subtype="init", session_id="next")
    say(discarded, timestamp_ms=1)
    say(discarded, timestamp_ms=1)
    child.packet(type="retry", subtype="starting", attempt=1, is_resume=resume, session_id="next")
    if output == "stream":
        say(PRICE, timestamp_ms=2)
    if output != "result":
        say(PRICE)
    child.packet(type="result", subtype="success", session_id="next", result=discarded + PRICE)
    answer = await typed(rig, "Give the price and terms in separate messages.")
    turn = rig.history.get(answer["turn_id"])
    assert turn.status == "done"
    return plain_replies([m["text"] for m in rig.history.messages([turn.id])[turn.id] if m["kind"] == "reply"])


async def test_replaced_cursor_messages_stay_out_of_history(rig, prediction_cli, claude_child):
    discarded = "The price is $90.\n<<<next message>>>\nThe old price applies."
    assert await price_replies(rig, claude_child, discarded) == [PRICE]


async def test_a_replaced_cursor_partial_stays_out_of_history(rig, prediction_cli, claude_child):
    assert await price_replies(rig, claude_child, "The price is $90.") == [PRICE]


async def test_a_cursor_replacement_with_only_a_complete_message_ignores_the_combined_result(rig, prediction_cli, claude_child):
    assert await price_replies(rig, claude_child, "The price is $90.", output="message") == [PRICE]


async def test_a_cursor_resume_keeps_the_earlier_part_of_the_answer(rig, prediction_cli, claude_child):
    terms = "Shipping is included.\n<<<next message>>>\n"
    assert await price_replies(rig, claude_child, terms, resume=True) == ["Shipping is included.", PRICE]


async def test_a_cursor_replacement_with_only_a_result_omits_the_discarded_prefix(rig, prediction_cli, claude_child):
    assert await price_replies(rig, claude_child, "The price is $90.", output="result") == [PRICE]
