import json
from dataclasses import replace

from .test_live_replies import bodies
from .test_narration import chat, typed
from .test_service import make_rig


async def lookup(rig, truncated):
    intro, final = "I will check the time.", "It is noon."
    content = json.dumps({"messages": [intro]})
    rig.client.chats = [replace(chat(content, ("local_time", {})), finish_reason="length")] if truncated else []
    rig.client.chats.extend([chat(content, ("local_time", {})), chat(final)])
    assert (await typed(rig))["text"] == final
    if truncated:
        assert rig.client.chat_calls[1]["max_tokens"] > rig.client.chat_calls[0]["max_tokens"]
    events = rig.conn.execute("SELECT tool, outcome FROM turn_tool_events")
    assert [tuple(row) for row in events] == [("local_time", "ok")]
    assert bodies(rig) == [intro, final]


async def test_discarded_attempt_has_no_public_reply(make_rig):
    await lookup(make_rig(), True)


async def test_complete_call_publishes_once(make_rig):
    await lookup(make_rig(), False)


async def test_the_same_opening_on_two_complete_tool_turns_is_published_twice(make_rig):
    rig = make_rig()
    content = json.dumps({"messages": ["Checking again."]})
    rig.client.chats = [chat(content, ("local_time", {})), chat(content, ("local_time", {})), chat("Finished.")]
    await typed(rig)
    assert bodies(rig) == ["Checking again.", "Checking again.", "Finished."]


async def test_a_refused_retry_keeps_the_first_complete_message_without_running_the_cut_call(make_rig):
    from raphael_core.brain.openrouter import OpenRouterError

    rig = make_rig()
    content = json.dumps({"messages": ["I will check the time."]})
    rig.client.chats = [replace(chat(content, ("local_time", {})), finish_reason="length"),
                        OpenRouterError(400, "invalid_request", "No extra room"), chat("Could not check.")]
    await typed(rig)
    assert bodies(rig) == ["I will check the time.", "Could not check."]
    assert not rig.conn.execute("SELECT 1 FROM turn_tool_events").fetchone()
