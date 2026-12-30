import asyncio
from types import SimpleNamespace

import pytest

from raphael_core.brain.openrouter import OpenRouterError

from .conftest import use
from .test_local_command_flow import COMMAND, rig_with_command
from .test_narration import chat, send, typed
from .test_plugins import calls, plugins  # noqa: F401
from .test_service import make_rig, until  # noqa: F401


def heard(rig):
    told = []

    def notify(method, params):
        if method == "agent.spoken":
            told.append((params["state"], params["open"]))
        elif method == "agent.turn":
            rig.service.spoken.look()

    rig.service._notify = rig.service.spoken._notify = notify
    return told


async def say(rig, text="Check the time", session="spoken", **place):
    return await rig.call("agent.ask", {"session_id": session, "text": text, "ui_language": "en", "source": "voice", **place})


async def test_a_question_that_only_reads_is_answered_and_one_that_changes_something_is_done(make_rig, client, plugins, calls):
    rig = make_rig(plugins=plugins.hub)
    told = heard(rig)
    await plugins.connect(look="T0", note="T1")
    client.chats = [chat("", use("Notes__look", {"topic": "tea"})), chat("", send("Noon.")), chat("Private.")]
    await say(rig)
    assert "look" in calls and told == [("answered", False)]
    client.chats = [chat("", use("Notes__note", {"text": "milk"})), chat("", send("Kept.")), chat("Private.")]
    await say(rig, "Keep a note", session="spoken-2")
    assert "note" in calls and told == [("answered", False), ("done", False)]


async def test_a_card_is_said_once_and_the_answer_to_it_ends_the_words(make_rig, client, conn):
    rig, _, host = rig_with_command(make_rig, conn)
    rig.settings.set("action_mode", "ask")
    told = heard(rig)
    client.chats = [chat("", ("local__local_exec", {"command": COMMAND, "description": "Check the processes"})),
                    chat("", send("Done.")), chat("Private.")]
    asked = await say(rig)
    rig.service.spoken.look()
    assert told == [("waiting", False)]
    await rig.confirm(asked["confirm"]["id"])
    assert host.execute.called and told == [("waiting", False), ("done", False)]


async def test_a_refused_card_says_nothing_more(make_rig, client, conn):
    rig, _, _ = rig_with_command(make_rig, conn)
    rig.settings.set("action_mode", "ask")
    told = heard(rig)
    client.chats = [chat("", ("local__local_exec", {"command": COMMAND, "description": "Check the processes"})), chat("", send("Left as it was.")), chat("Private.")]
    asked = await say(rig)
    await rig.confirm(asked["confirm"]["id"], approved=False)
    assert [state for state, _ in told if state in ("done", "failed")] == []


async def test_work_that_breaks_is_said_and_work_that_is_stopped_is_not(make_rig, client):
    rig = make_rig()
    told = heard(rig)
    client.chats = [OpenRouterError(400, "bad_request", "no")]
    await say(rig)
    assert told == [("failed", False)]
    entered = asyncio.Event()

    async def slow(**kwargs):
        entered.set()
        await asyncio.Event().wait()

    client.chats = [slow]
    asked = asyncio.create_task(say(rig, session="spoken-stop"))
    await asyncio.wait_for(entered.wait(), 5)
    await rig.call("agent.history.stop", {"session_id": "spoken-stop", "member_id": 0})
    await asyncio.wait_for(asked, 5)
    rig.service.spoken.look()
    assert told == [("failed", False)] and not rig.service.spoken._told


async def test_words_that_join_running_work_wait_for_its_end(make_rig, client):
    rig = make_rig()
    told = heard(rig)
    started, release = asyncio.Event(), asyncio.Event()

    async def slow(**kwargs):
        started.set()
        await release.wait()
        return chat("", ("local_time", {}))

    client.chats = [slow, chat("", send("Both are in.")), chat("Private.")]
    first = asyncio.create_task(typed(rig, "Start the work"))
    await started.wait()
    assert (await say(rig, "Add the second one"))["steered"]
    rig.service.spoken.look()
    assert told == []
    release.set()
    await first
    assert told == [("answered", False)]


async def test_only_words_said_at_the_shortcut_are_followed(make_rig, client):
    rig = make_rig()
    told = heard(rig)
    client.chats = [chat("", send("One.")), chat("Private."), chat("", send("Two.")), chat("Private.")]
    await typed(rig, "Typed")
    await say(rig, conversation_id=rig.service.conversations.main())
    assert told == [] and not rig.service.spoken._told


async def test_the_open_conversation_is_named(make_rig, client):
    rig = make_rig()
    told = heard(rig)
    main = rig.service.conversations.main()
    rig.service.spoken.open_here = lambda turn: turn.conversation_id == main
    client.chats = [chat("", send("Noon.")), chat("Private.")]
    await say(rig)
    assert told == [("answered", True)]


@pytest.mark.parametrize("ended,state", [("done", "answered"), ("failed", "failed"), ("limit", "failed"), ("cancelled", None)])
async def test_work_handed_to_the_background_is_said_when_it_ends(make_rig, client, ended, state):
    rig = make_rig()
    told = heard(rig)
    task = SimpleNamespace(id=1, state="running")
    rig.service.spoken.background = SimpleNamespace(task_of_turn=lambda turn_id: task, steps=lambda task_id: [])
    client.chats = [chat("", send("Working on it.")), chat("Private.")]
    await say(rig)
    assert told == []
    task.state = ended
    rig.service.spoken.look()
    assert told == ([(state, False)] if state else [])


async def test_a_step_of_the_background_work_counts_as_done(make_rig, client):
    rig = make_rig()
    told = heard(rig)
    step = SimpleNamespace(kind="tool", tool="send_email", server="Mail", outcome="ok", at_ms=rig.wall())
    rig.service.spoken.background = SimpleNamespace(task_of_turn=lambda turn_id: SimpleNamespace(id=1, state="done"), steps=lambda task_id: [step])
    client.chats = [chat("", send("Sent.")), chat("Private.")]
    await say(rig)
    assert told == [("done", False)]
