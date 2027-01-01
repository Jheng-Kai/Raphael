import asyncio

import pytest

from raphael_core.protocol import BUSY, RpcError
from test_app import WORDS, loud, make_app, make_kit  # noqa: F401


async def ready_to_restart(app):
    reply = await app.call("members.reserve_update", {})
    await app.call("members.reserve_update", {"release": True})
    return reply["reserved"]


async def test_an_update_that_waited_for_members_leaves_the_owner_time_to_finish_a_dictation(make_app):
    kit = make_kit(script=[loud(1.0)])
    app = make_app(kit)
    member = app.members.activity
    with member.turn(0):
        assert not await ready_to_restart(app)
        await app.call("dictation.start", {"session_id": "mail"})
        assert kit.mics[-1].open
    try:
        assert not await ready_to_restart(app), "the update restarts Raphael while the owner is speaking"
    finally:
        await app.call("dictation.cancel", {"session_id": "mail"})


async def test_an_update_leaves_a_dictation_time_to_be_written_out(make_app):
    kit = make_kit(script=[loud(1.0)])
    app = make_app(kit)
    entered, gate = asyncio.Event(), asyncio.Event()
    echo = app.client.openrouter.complete_json

    async def slow(**kwargs):
        entered.set()
        await gate.wait()
        return await echo(**kwargs)

    app.client.openrouter.complete_json = slow
    await app.call("dictation.start", {"session_id": "mail"})
    stopping = asyncio.ensure_future(app.call("dictation.stop", {"session_id": "mail", "target_app": None}))
    await asyncio.wait_for(entered.wait(), 10)
    try:
        assert not await ready_to_restart(app), "the update restarts Raphael before the dictated words are pasted"
    finally:
        gate.set()
        await stopping


async def test_the_update_goes_on_once_the_dictation_is_over(make_app):
    app = make_app(make_kit(script=[loud(1.0)]))
    await app.call("dictation.start", {"session_id": "mail"})
    result = await app.call("dictation.stop", {"session_id": "mail", "target_app": None})
    assert result["text"] == WORDS
    assert await ready_to_restart(app)


async def test_a_working_member_holds_the_update(make_app):
    app = make_app(make_kit())
    with app.members.activity.turn(0):
        assert not await ready_to_restart(app)
    assert await ready_to_restart(app)


async def test_a_reserved_update_blocks_new_recordings_until_released(make_app):
    app = make_app(make_kit())
    assert (await app.call("members.reserve_update"))["reserved"]
    with pytest.raises(RpcError) as caught:
        await app.call("dictation.start", {"session_id": "later"})
    assert caught.value.code == BUSY
    await app.call("members.reserve_update", {"release": True})
    await app.call("dictation.start", {"session_id": "later"})
    await app.call("dictation.cancel", {"session_id": "later"})
    assert await ready_to_restart(app)
