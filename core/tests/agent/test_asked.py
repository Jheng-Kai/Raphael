import asyncio

import pytest

from raphael_core.agent.cli import loop as cli
from raphael_core.agent.cli.drivers import Event
from raphael_core.agent.permissions import PermissionCards
from raphael_core.brain.settings import SettingsStore
from .conftest import resume_connected

from .test_narration import chat, typed, use
from .test_plugins import plugins, calls  # noqa: F401
from .test_send_now import ask_with_file
from .test_service import make_rig, until  # noqa: F401
from .test_unread_steering import answer, use_fake_cli


def note(text):
    return chat("I will save it.", use("Notes__note", {"text": text}))


@pytest.fixture
async def asking(make_rig, plugins, calls, conn):
    await plugins.connect(note="T2")
    told = []
    rig = make_rig(plugins=plugins.hub, permissions=PermissionCards(conn), notify=lambda method, params: told.append(params) if method == "agent.asked" else None)
    rig.settings.set("action_mode", "ask")
    rig.told = told
    return rig


async def test_the_caller_that_waits_gets_every_question_of_its_turn_and_nothing_else_is_told(asking, client, calls):
    rig = asking
    client.chats = [note("first"), note("second"), answer("Saved both")]
    first = await typed(rig, "Save two notes")
    second = await rig.confirm(first["confirm"]["id"])
    assert second["status"] == "confirm"
    done = await rig.confirm(second["confirm"]["id"])
    assert done["status"] == "done" and len(calls) == 2
    assert rig.told == []


async def test_a_queued_message_that_needs_a_yes_asks_the_app_once_and_the_yes_carries_it_on(asking, client, calls):
    rig = asking
    running, release = asyncio.Event(), asyncio.Event()

    async def slow(**kwargs):
        running.set()
        await release.wait()
        return answer("Answer to A")

    client.chats = [slow, note("example"), answer("Saved it")]
    first = asyncio.create_task(typed(rig, "Request A"))
    await asyncio.wait_for(running.wait(), 2)
    queued = await ask_with_file(rig, "with-file", "Save an example")
    assert queued["status"] == "queued"
    release.set()
    assert (await first)["status"] == "done"
    await until(lambda: rig.told and not rig.service._drains)
    [asked] = rig.told
    assert (asked["status"], asked["turn_id"], asked["session_id"], asked["member_id"], asked["conversation_id"]) == (
        "confirm", queued["turn_id"], "with-file", 0, rig.service.conversations.main(0))
    card = rig.service._confirmation_cards.get(asked["confirm"]["id"])
    assert (card.turn_id, card.state, card.digest) == (queued["turn_id"], "pending", asked["confirm"]["digest"])
    done = await rig.confirm(asked["confirm"]["id"])
    assert done["status"] == "done" and len(calls) == 1
    assert len(rig.told) == 1


async def test_a_card_replaced_by_a_typed_message_whose_work_asks_again_asks_the_app(asking, client, calls):
    rig = asking
    client.chats = [note("example"), note("other"), answer("Saved the other one")]
    first = await typed(rig, "Save an example")
    assert first["status"] == "confirm" and rig.told == []
    assert (await asyncio.wait_for(typed(rig, "Save the other one instead"), 1))["steered"] is True
    await until(lambda: rig.told and not rig.service._inflight)
    [asked] = rig.told
    assert asked["session_id"] == rig.service.turn(first["turn_id"]).session_id
    assert (asked["turn_id"], asked["member_id"]) == (first["turn_id"], 0)
    assert asked["confirm"]["id"] != first["confirm"]["id"]
    await rig.confirm(asked["confirm"]["id"])
    assert len(calls) == 1 and len(rig.told) == 1


@pytest.mark.parametrize("way", ["a new message", "a message the work takes", "stop", "expiry"])
async def test_a_question_the_core_ends_by_itself_is_told_before_the_turn_changes(asking, client, calls, way):
    rig = asking
    client.chats = [note("example"), answer("No note then")]
    first = await typed(rig, "Save an example")
    card, heard = first["confirm"]["id"], []
    rig.service._notify = lambda method, params: heard.append((method, params))
    changed = rig.service._turn_changed
    rig.service._turn_changed = lambda turn_id, *args, **options: (heard.append(("changed", turn_id)), changed(turn_id, *args, **options))[1]
    if way == "a new message":
        rig.service._owner_loops.clear()
        await typed(rig, "Did I not allow that before?")
    elif way == "a message the work takes":
        assert (await typed(rig, "Did I not allow that before?"))["steered"] is True
        await until(lambda: not rig.service._inflight)
    elif way == "stop":
        await rig.call("agent.cancel", {"session_id": rig.service.turn(first["turn_id"]).session_id})
    else:
        rig.service._confirmations.pending(card).wait_s = 600
        rig.clock.now += 601
        rig.service._expire(rig.service._confirmations.sweep())
    over = ("agent.question_over", {"id": card})
    assert heard.count(over) == 1
    assert ("changed", first["turn_id"]) not in heard[:heard.index(over)]
    assert rig.service._confirmations.pending(card) is None and not calls


async def test_an_expired_cli_card_whose_work_asks_again_asks_the_app(asking, monkeypatch, tmp_path, calls):
    rig = asking

    class Driver:
        def __init__(self, *args, **kwargs):
            pass

        async def interrupt(self):
            pass

        async def run(self, **kwargs):
            loop = next(iter(rig.service._owner_loops.values()))
            for number, text in enumerate(("example", "again")):
                await loop._tool(f"n{number}", "use_tool", {"name": "Notes__note", "arguments": {"text": text}})
            yield Event("final", "Saved")

    monkeypatch.setattr(cli, "Driver", Driver)
    use_fake_cli(rig, monkeypatch, tmp_path)
    SettingsStore(rig.conn).set("agent_model", "cli:claude:fake")
    first = await asyncio.wait_for(rig.ask("Save an example"), 2)
    assert first["status"] == "confirm" and first["confirm"]["timeout_ms"] == 0 and rig.told == []
    rig.service._confirmations.pending(first["confirm"]["id"]).wait_s = 600
    rig.clock.now += 601
    await rig.confirm(first["confirm"]["id"])
    await until(lambda: rig.told)
    [asked] = rig.told
    assert (asked["turn_id"], asked["session_id"]) == (first["turn_id"], rig.service.turn(first["turn_id"]).session_id)
    assert asked["confirm"]["id"] != first["confirm"]["id"]
    await rig.confirm(asked["confirm"]["id"])
    await until(lambda: not rig.service._inflight)
    assert len(calls) == 1 and len(rig.told) == 1


async def test_a_turn_resumed_from_a_card_that_needs_a_yes_asks_the_app(asking, client):
    rig = asking
    turn_id = rig.seed("Save what I find", "Sign in first")
    client.chats = [note("example")]
    await resume_connected(rig, turn_id)
    [asked] = rig.told
    assert (asked["session_id"], asked["member_id"], asked["conversation_id"]) == (
        f"connect-{turn_id}", 0, rig.service.conversations.main(0))
    assert rig.service.turn(asked["turn_id"]).status == "confirm"
