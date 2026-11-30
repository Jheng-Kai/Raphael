import asyncio

import pytest

from harness_kit import CrashPoint, InjectedCrash, ScriptedModel
from raphael_core.agent.effects import builtin_writes
from raphael_core.agent.harness_tools import DEFINITIONS
from raphael_core.agent.policy import Tier
from raphael_core.agent.tools import ToolResult
from raphael_core.background.snapshot import take_snapshot
from raphael_core.computer.run import ComputerRuns
from raphael_core.memory import tool_events
from raphael_core.worker import loop as worker_loop

from background.test_run import Rig
from computer.conftest import FakeShell, calculator, call, reply, windows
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
    asked = await rig.call("agent.ask", {"session_id": "desktop", "source": "overlay", "destination": "quick",
                                       "ui_language": "en", "text": "Press the calculator button on this desktop."})
    assert asked["status"] == "confirm"
    assert not tool_events.read(conn, asked["turn_id"])
    await rig.confirm(asked["confirm"]["id"])
    assert shell.ops().count("act") == 1
    [event] = tool_events.read(conn, asked["turn_id"])
    assert event["outcome"] == "ok"
    assert "Pressed the button." in event["redacted_result"]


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
