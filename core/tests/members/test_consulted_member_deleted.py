import asyncio

import pytest

from agent.test_narration import chat
from harness_kit import Wait

from .test_answering import client, live_said, member, setup, typed  # noqa: F401


@pytest.mark.parametrize("gone", ["the colleague it asked", "another member"])
async def test_a_request_goes_on_when_a_colleague_that_has_answered_is_deleted(setup, client, gone):  # noqa: F811
    rig, team = setup
    team.members.register(rig.rpc)
    editor, checker, other = (member(team, name=name) for name in ("Editor", "Checker", "Other"))
    writing = Wait(live_said("The report is ready."))
    client.chats = [chat("Asking.", ("ask_member", {"member": "Checker", "request": "Is the figure right?"})),
                    live_said("Yes, it is right."), lambda **kwargs: writing(**kwargs)]
    asking = asyncio.create_task(typed(rig, "Write the report", editor.id, language="en"))
    try:
        await asyncio.wait_for(writing.entered.wait(), 5)
        identifier = (checker if gone == "the colleague it asked" else other).id
        assert await rig.call("members.delete", {"id": identifier}) == {"deleted": True}
        writing.release()
        await asyncio.wait_for(asking, 5)
        [turn] = await rig.turns(member_id=editor.id)
        assert (turn["status"], turn["text"]) == ("done", "The report is ready.")
    finally:
        writing.release()
        asking.cancel()
        await asyncio.gather(asking, return_exceptions=True)
