import asyncio
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from harness_kit import CrashPoint, InjectedCrash, ScriptedModel
from raphael_core.agent.effects import builtin_writes
from raphael_core.agent.harness_tools import DEFINITIONS
from raphael_core.agent.policy import Tier
from raphael_core.agent.tools import ToolResult
from raphael_core.background.snapshot import take_snapshot
from raphael_core.computer import run as computer_run
from raphael_core.computer.handback import HandbackCards
from raphael_core.computer.run import ComputerRuns
from raphael_core.memory import tool_events
from raphael_core.members import activity
from raphael_core.members.service import MembersService
from raphael_core.worker import loop as worker_loop

from background.test_run import Rig
from computer.conftest import FakeShell, calculator, call, reply, windows
from computer.test_handback import Desktop, hands_over
from .conftest import decision
from .test_narration import chat, use
from .test_plugins import plugins
from .test_service import make_rig


@pytest.mark.parametrize(("name", "arguments"), [
    ("show", {}), ("show_page", {}), ("update_page", {}), ("request_secret", {}),
    ("connect_app", {}), ("connect_messaging", {}), ("computer_hand_over", {}),
    ("computer", {"action": "screenshot"}), ("computer", {"action": "read"}),
])
def test_observations_and_display_tools_do_not_create_effects(name, arguments):
    assert not builtin_writes(name, Tier.T0, arguments)


@pytest.mark.parametrize("action", ["click", "type", "key", "scroll", "drag"])
def test_computer_input_is_an_effect(action):
    assert builtin_writes("computer", Tier.T0, {"action": action})


def test_delegated_desktop_request_from_the_tool_list_is_an_effect():
    required = DEFINITIONS["computer"]["parameters"]["required"]
    arguments = {field: "Open the sample document" for field in required}
    assert builtin_writes("computer", Tier.T0, arguments)


async def test_a_crash_in_delegated_desktop_work_recovers_as_unknown(conn, client, make_rig, monkeypatch):
    shell = FakeShell()
    runs = ComputerRuns(shell.bridge)
    entered = []
    crash = CrashPoint("desktop_started")

    def lose_process(run):
        entered.append(run.request)
        crash("desktop_started")

    monkeypatch.setattr(runs, "begin", lose_process)
    arguments = {field: "Open the sample document" for field in DEFINITIONS["computer"]["parameters"]["required"]}
    model = ScriptedModel(chat("", use("computer", arguments)))
    monkeypatch.setattr(client, "chat_tools", model.chat_tools)
    rig = make_rig(computer=runs)
    with pytest.raises(InjectedCrash, match="desktop_started"):
        await rig.call("agent.ask", {"session_id": "desktop", "source": "overlay", "destination": "quick",
                                     "ui_language": "en", "text": "Open the sample document on this desktop."})
    assert entered == list(arguments.values())
    [turn] = rig.history.for_session("desktop")
    await rig.aclose()

    restarted = make_rig()
    restarted.service.start()
    await asyncio.sleep(0)
    assert [event["outcome"] for event in tool_events.read(conn, turn.id)] == ["outcome_unknown"]


async def test_a_delegated_desktop_receipt_completes_after_confirmation(conn, client, make_rig, monkeypatch):
    shell = FakeShell()
    shell.handlers.update(apps=windows(), look=calculator(), act={"method": "invoke"}, allow={})
    arguments = {field: "Press the calculator button" for field in DEFINITIONS["computer"]["parameters"]["required"]}
    model = ScriptedModel(
        chat("", use("computer", arguments)),
        reply(call("computer_apps")),
        reply(call("computer_look", window=7)),
        reply(call("computer_act", window=7, element=3, action="click", final=False)),
        reply(content="Pressed the button."),
        chat('{"text":"The button was pressed."}'),
    )
    monkeypatch.setattr(client, "chat_tools", model.chat_tools)
    rig = make_rig(computer=ComputerRuns(shell.bridge))
    rig.settings.set("action_mode", "ask")
    asked = await rig.call("agent.ask", {"session_id": "desktop", "source": "overlay", "destination": "quick",
                                       "ui_language": "en", "text": "Press the calculator button on this desktop."})
    assert asked["status"] == "confirm"
    assert not tool_events.read(conn, asked["turn_id"])
    step = await rig.confirm(asked["confirm"]["id"])
    await rig.confirm(step["confirm"]["id"])
    assert shell.ops().count("act") == 1
    [event] = tool_events.read(conn, asked["turn_id"])
    assert event["outcome"] == "ok"
    assert "Pressed the button." in event["redacted_result"]


@pytest.mark.parametrize(("ending", "state"), [
    ("esc", "refused"), ("timeout", "failed_before_effect"), ("replacement", "refused"),
])
async def test_desktop_confirmation_exit_settles_effect(conn, client, make_rig, monkeypatch, ending, state):
    shell = FakeShell()
    shell.handlers.update(apps=windows(), look=calculator())
    runs = ComputerRuns(shell.bridge)
    if ending == "timeout":
        monkeypatch.setattr(computer_run, "CONFIRM_TIMEOUT_S", 0.05)
        monkeypatch.setattr(computer_run, "QUESTION_GRACE_S", 0)
    model = ScriptedModel(
        chat("", use("computer", {"request": "Press the calculator button"})),
        reply(call("computer_apps")),
        reply(call("computer_look", window=7)),
        chat('{"text":"Here is the new reply."}'),
    )
    monkeypatch.setattr(client, "chat_tools", model.chat_tools)
    rig = make_rig(computer=runs)
    rig.settings.set("action_mode", "ask")
    asked = await rig.call("agent.ask", {"session_id": "desktop", "source": "overlay", "destination": "quick",
                                       "ui_language": "en", "text": "Press the calculator button on this desktop."})
    assert asked["status"] == "confirm"
    turn_id = asked["turn_id"]
    query = "SELECT state FROM tool_effects WHERE turn_id=?"
    assert [row["state"] for row in conn.execute(query, (turn_id,))] == ["started"]

    run = runs.active
    if ending == "esc":
        await rig.call("agent.cancel", {"session_id": "desktop"})
    elif ending == "replacement":
        await rig.call("agent.ask", {"session_id": "replacement", "source": "overlay", "destination": "quick",
                                    "ui_language": "en", "text": "Read this sample instead.",
                                    "attachments": [{"name": "sample.txt", "mime": "text/plain", "data": "U2FtcGxlLg=="}]})
    await asyncio.wait_for(run.task, 3)

    assert [row["state"] for row in conn.execute(query, (turn_id,))] == [state]
    assert [event["outcome"] for event in tool_events.read(conn, turn_id)] == [state]
    assert "act" not in shell.ops()


@pytest.mark.parametrize("confirm_first", [False, True])
async def test_desktop_handback_keeps_the_effect_pending(conn, client, make_rig, monkeypatch, confirm_first):
    shell = FakeShell()
    Desktop(shell)
    if confirm_first:
        shell.handlers["apps"]["windows"][0]["always_allowed"] = False
    runs = ComputerRuns(shell.bridge)
    begin = runs.begin

    def start_with_handback(run):
        run._handback = True
        return begin(run)

    monkeypatch.setattr(runs, "begin", start_with_handback)
    cards = HandbackCards(conn, runs)
    model = ScriptedModel(
        chat("", use("computer", {"request": "Open the studio"})),
        *hands_over(),
        chat('{"text":"The computer is ready for sign-in."}'),
    )
    monkeypatch.setattr(client, "chat_tools", model.chat_tools)
    rig = make_rig(computer=runs, handbacks=cards)
    if confirm_first:
        rig.settings.set("action_mode", "ask")
    try:
        asked = await rig.call("agent.ask", {"session_id": "desktop", "source": "overlay", "destination": "quick",
                                           "ui_language": "en", "text": "Open the studio on this desktop."})
        if confirm_first:
            assert asked["status"] == "confirm"
            await rig.confirm(asked["confirm"]["id"])
        [card] = cards.cards_of(asked["turn_id"])
        assert card.state == "control"
        [receipt] = conn.execute("SELECT state, result FROM tool_effects WHERE turn_id=?", (asked["turn_id"],))
        assert (receipt["state"], receipt["result"]) == ("started", None)
        result = next(message["content"] for message in model.chat_calls[-1]["messages"]
                      if message["role"] == "tool" and '"paused": true' in message["content"])
        assert "Done. Use the existing result" not in result
    finally:
        await cards.aclose()


@pytest.mark.parametrize("ending", ["done", "unknown", "receipt-write-error"])
@pytest.mark.parametrize("desktop_available", [True, False], ids=["desktop-available", "replay-only"])
async def test_resuming_a_desktop_handback_replays_the_final_outcome(conn, client, make_rig, monkeypatch,
                                                                   ending, desktop_available):
    shell = FakeShell()
    desktop = Desktop(shell)
    runs = ComputerRuns(shell.bridge)
    begin = runs.begin
    started = []

    def start_with_handback(run):
        started.append(run.request)
        run._handback = True
        return begin(run)

    monkeypatch.setattr(runs, "begin", start_with_handback)
    cards = HandbackCards(conn, runs)
    request = use("computer", {"request": "Open the studio"})
    desktop_result = RuntimeError("Desktop work failed") if ending == "unknown" else reply(content="The studio is open.")
    model = ScriptedModel(
        chat("", request),
        *hands_over(),
        chat('{"text":"Sign in to continue."}'),
        desktop_result,
        chat("", request, call_id="resumed_desktop"),
        chat('{"text":"Checked the desktop result."}'),
    )
    monkeypatch.setattr(client, "chat_tools", model.chat_tools)
    rig = make_rig(computer=runs, handbacks=cards)
    if desktop_available:
        monkeypatch.setattr(rig.service, "_owner_screen", lambda ask: True)
    try:
        asked = await rig.call("agent.ask", {"session_id": "desktop", "source": "overlay", "destination": "quick",
                                           "ui_language": "en", "text": "Open the studio on this desktop."})
        [card] = cards.cards_of(asked["turn_id"])
        failed_write = Mock(side_effect=OSError("Receipt write failed"))
        if ending == "receipt-write-error":
            monkeypatch.setattr(rig.service._effects, "finish", failed_write)
        desktop.signed_in = True
        assert cards.finish(card)["done"]
        await asyncio.wait_for(asyncio.gather(*cards._tasks), 5)

        if ending == "receipt-write-error":
            failed_write.assert_called_once()
        assert cards.store.get(card.id).state == "done"
        assert started == ["Open the studio"]
        result = next(message["content"] for message in model.chat_calls[-1]["messages"]
                      if message.get("tool_call_id") == "resumed_desktop")
        assert '"paused": true' not in result
        expected = "The studio is open." if ending == "done" else "Outcome unknown"
        assert expected in result
    finally:
        await cards.aclose()


@pytest.mark.parametrize(("ending", "state"), [("esc", "stopped"), ("timeout", "expired")])
async def test_desktop_handback_exit_settles_effect_without_resuming(conn, client, make_rig, monkeypatch, ending, state):
    shell = FakeShell()
    Desktop(shell)
    runs = ComputerRuns(shell.bridge)
    begin = runs.begin

    def start_with_handback(run):
        run._handback = True
        if ending == "timeout":
            run.limits = replace(run.limits, handback_s=0.05)
        return begin(run)

    monkeypatch.setattr(runs, "begin", start_with_handback)
    cards = HandbackCards(conn, runs)
    model = ScriptedModel(
        chat("", use("computer", {"request": "Open the studio"})),
        *hands_over(),
        chat('{"text":"Sign in to continue."}'),
    )
    monkeypatch.setattr(client, "chat_tools", model.chat_tools)
    rig = make_rig(computer=runs, handbacks=cards)
    resume = AsyncMock(wraps=cards.resume)
    monkeypatch.setattr(cards, "resume", resume)
    try:
        asked = await rig.call("agent.ask", {"session_id": "desktop", "source": "overlay", "destination": "quick",
                                           "ui_language": "en", "text": "Open the studio on this desktop."})
        turn_id = asked["turn_id"]
        [card] = cards.cards_of(turn_id)
        if ending == "esc":
            assert cards.stop(card)["stopped"]
        await asyncio.wait_for(asyncio.gather(*cards._tasks), 5)

        assert cards.store.get(card.id).state == state
        [receipt] = conn.execute("SELECT state FROM tool_effects WHERE turn_id=?", (turn_id,))
        assert receipt["state"] == "outcome_unknown"
        assert [event["outcome"] for event in tool_events.read(conn, turn_id)] == ["outcome_unknown"]
        resume.assert_not_called()
    finally:
        await cards.aclose()


async def test_direct_desktop_handback_leaves_member_activity_idle(conn, client, make_rig, monkeypatch):
    shell = FakeShell()
    Desktop(shell)
    runs = ComputerRuns(shell.bridge)
    begin = runs.begin
    endings = []
    finish_state = activity.finish_state

    def start_with_handback(run):
        assert run.narration is None
        run._handback = True
        return begin(run)

    def observe_finish(status):
        endings.append(status)
        return finish_state(status)

    monkeypatch.setattr(runs, "begin", start_with_handback)
    monkeypatch.setattr(activity, "finish_state", observe_finish)
    cards = HandbackCards(conn, runs)
    model = ScriptedModel(*hands_over())
    monkeypatch.setattr(client, "chat_tools", model.chat_tools)
    client.decisions.append(decision("operate"))
    rig = make_rig(computer=runs, handbacks=cards)
    try:
        asked = await rig.ask("Open the studio on this desktop.", language="en")
        assert asked["status"] == "handback"
        assert endings and "waiting" not in endings
        assert rig.service.activity.state(0) == "idle"
    finally:
        await cards.aclose()


async def test_ask_member_uses_its_own_deadline(conn, plugins, monkeypatch):
    monkeypatch.setattr(worker_loop, "TOOL_DEADLINE_S", 0.01)
    async def exchange(name, arguments):
        await asyncio.sleep(0.03)
        return ToolResult(name, True, {"answer": "The requested answer."})

    rig = Rig(conn, plugins, team=exchange, snapshot=take_snapshot(plugins.hub, team=["ask_member"]))
    try:
        result = await rig.tool("ask_member", {"member": "Sample", "request": "What is the answer?"})
    finally:
        await rig.meteo.http.aclose()
    assert "The requested answer." in result["content"]


async def test_computer_server_reads_keep_the_general_deadline(conn, plugins, monkeypatch):
    from raphael_core.integrations.client import CallOutcome

    entered = []

    async def backend(server, name, arguments, **kwargs):
        entered.append(name)
        await asyncio.sleep(0.05)
        return CallOutcome("A late result.", False)

    await plugins.connect(name="computer", look="T0")
    monkeypatch.setattr(plugins.hub, "offered_for", lambda _: plugins.hub.offered(), raising=False)
    monkeypatch.setattr(plugins.hub._connector, "call_tool", backend)
    monkeypatch.setattr(worker_loop, "TOOL_DEADLINE_S", 0.01)
    rig = Rig(conn, plugins)
    try:
        result = await rig.tool("computer__look", {"topic": "sample"})
    finally:
        await rig.meteo.http.aclose()
    assert entered == ["look"]
    assert result["result_class"] == "failed_before_effect"


async def test_foreground_tool_deadlines_follow_the_tool_name(conn, client, plugins, make_rig, monkeypatch, tmp_path):
    monkeypatch.setattr(worker_loop, "TOOL_DEADLINE_S", 0.02)
    entered = []

    async def look(server, name, arguments, **kwargs):
        entered.append((server.name, name))
        await asyncio.Event().wait()

    async def colleague(*args, **kwargs):
        await asyncio.sleep(0.06)
        return True, "The requested answer.", ""

    async def desktop(**kwargs):
        await asyncio.sleep(0.06)
        return reply(content="The desktop task finished.")

    await plugins.connect(name="computer", look="T0")
    monkeypatch.setattr(plugins.hub, "offered_for", lambda _: plugins.hub.offered(), raising=False)
    monkeypatch.setattr(plugins.hub._connector, "call_tool", look)
    team = MembersService(conn, tmp_path, background=SimpleNamespace())
    team.store.create_member(name="Reader", role="Research")
    rig = make_rig(plugins=plugins.hub, team=team, computer=ComputerRuns(FakeShell().bridge))
    monkeypatch.setattr(rig.service, "answer_for", colleague)
    model = ScriptedModel(
        chat("", use("computer__look", {"topic": "sample"})),
        chat("", use("ask_member", {"member": "Reader", "request": "What is the answer?"})),
        chat('{"text":"Checked."}'),
        chat("", use("computer", {"request": "Check the sample document"})),
        desktop,
        chat('{"text":"Finished."}'),
    )
    monkeypatch.setattr(client, "chat_tools", model.chat_tools)
    async with asyncio.timeout(5):
        await rig.call("agent.ask", {"session_id": "typed", "source": "app",
                                    "ui_language": "en", "text": "Check the sample and ask Reader about it."})
        await rig.call("agent.ask", {"session_id": "desktop", "source": "overlay", "destination": "quick",
                                    "ui_language": "en", "text": "Check the sample document on this desktop."})
    assert entered == [("computer", "look")]
    assert "Failed before effect. Nothing changed." in model.chat_calls[1]["messages"][-1]["content"]
    assert "The requested answer." in model.chat_calls[2]["messages"][-1]["content"]
    assert "The desktop task finished." in model.chat_calls[-1]["messages"][-1]["content"]
