from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from raphael_core.agent.cli.loop import CliLoop
from raphael_core.agent.gate import ToolGate
from raphael_core.agent.permissions import PermissionCards
from raphael_core.agent.policy import Tier
from raphael_core.agent.speaker import RAPHAEL
from raphael_core.background.snapshot import take_snapshot
from raphael_core.brain.settings import SettingsStore
from raphael_core.worker.loop import Outcome
from .test_local_commands import local_hub
from .test_narration import chat, typed
from .test_service import make_rig  # noqa: F401


@pytest.mark.parametrize("interactive", [True, False])
def test_a_member_snapshot_never_exposes_desktop_tools_in_api_cli_or_background(conn, interactive):
    from raphael_core.agent.speaker import Speaker

    hub, _ = local_hub(conn)
    snapshot = take_snapshot(hub, speaker=Speaker(id=4), interactive=interactive, max_tier=Tier.T3)
    assert not PC_TOOLS.intersection(names(snapshot.definitions))
    assert not PC_TOOLS.intersection(snapshot.catalog())
    assert {"local__local_exec", "local__local_job"} <= snapshot.listed()

PC_TOOLS = {"computer", "open"}
LOCAL = {"local__local_exec", "local__local_job"}
MODES = ["ask", "direct", "plan", "bypass"]


def local_guidance(tools):
    return next(item["function"]["description"] for item in tools if item["function"]["name"] == "local__local_exec")


def names(tools):
    return {tool["function"]["name"] for tool in tools}


def prompt_of(call):
    return "\n".join(str(message["content"]) for message in call["messages"] if message["role"] == "system")


def rig_with_pc(make_rig, conn, **more):
    hub, host = local_hub(conn)
    SettingsStore(conn).set("local_commands_seen", True)
    rig = make_rig(plugins=hub, permissions=PermissionCards(conn), **more)
    rig.host = host
    return rig


def ask(rig, session, text="Open Chrome on my computer and check my CPU", **more):
    return rig.call("agent.ask", {"session_id": session, "text": text, "ui_language": "en", "member_id": 0, **more})


@pytest.mark.parametrize("interactive", [False, True])
def test_the_snapshot_always_offers_local_commands_without_control_of_the_screen(conn, interactive):
    hub, _ = local_hub(conn)
    snapshot = take_snapshot(hub, speaker=RAPHAEL, memory=True, interactive=interactive, max_tier=Tier.T3)
    reachable = set(snapshot.catalog()) | set(snapshot.refs) | set(snapshot.work)
    assert LOCAL <= reachable and LOCAL <= snapshot.listed()
    assert not reachable & PC_TOOLS


def test_a_list_read_again_before_a_call_keeps_the_hidden_commands_and_brings_no_screen(conn):
    hub, _ = local_hub(conn)
    snapshot = take_snapshot(hub, speaker=RAPHAEL, interactive=True, max_tier=Tier.T3)
    snapshot.refresh_plugins(hub, 0)
    assert LOCAL <= set(snapshot.pool.by_alias)
    assert snapshot.ref("local__local_exec") is not None and snapshot.ref("computer") is None


@pytest.mark.parametrize("mode", MODES)
def test_every_mode_lists_the_hidden_commands_and_nothing_of_the_screen_for_a_task_or_a_routine(conn, mode):
    SettingsStore(conn).set("action_mode", mode)
    hub, _ = local_hub(conn)
    for routine in (False, True):
        snapshot = take_snapshot(hub, speaker=RAPHAEL, memory=True, max_tier=Tier.T3 if mode == "bypass" else Tier.T2,
                                 routine=routine, background_management=routine)
        assert LOCAL <= snapshot.listed()
        assert not set(snapshot.catalog()) & PC_TOOLS


@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("where", ["typed", "said into a conversation", "telegram"])
async def test_an_ordinary_turn_has_the_hidden_commands_and_nothing_it_tries_reaches_the_owners_screen(make_rig, client, conn, mode, where):
    rig = rig_with_pc(make_rig, conn)
    rig.settings.set("action_mode", mode)
    commands = [("local__local_exec", {"command": command}) for command in ("Start-Process chrome", "cmd /c start https://www.youtube.com")]
    tries = [*(commands if where == "telegram" else []), ("use_tool", {"name": "unknown", "arguments": {}}),
             ("find_tools", {"query": "open an app"})]
    client.chats = [chat("Trying.", call) for call in tries] + [chat('{"text":"I opened nothing on your screen."}')]
    main = rig.service.conversations.main()
    source = {"typed": "app", "said into a conversation": "voice", "telegram": "telegram"}[where]
    result = await ask(rig, "ordinary", source=source, **({"conversation_id": main} if where == "said into a conversation" else {}))
    assert result["status"] == "done"
    first = client.chat_calls[0]
    assert LOCAL <= names(first["tools"]) and not names(first["tools"]) & PC_TOOLS
    assert "hidden" in local_guidance(first["tools"]) and "Approval is required" in local_guidance(first["tools"])
    rig.host.execute.assert_not_awaited()
    results = [message["content"] for message in client.chat_calls[-1]["messages"] if message["role"] == "tool"]
    [finder] = [text for text in results if 'tool="find_tools"' in text]
    assert not [name for name in ('"computer"', '"open"') if name in finder]
    assert len([text for text in results if 'status="error"' in text]) >= len(tries) - 1
    assert len([text for text in results if "your own computer" in text]) == (2 if where == "telegram" else 0)


@pytest.mark.parametrize("mode", MODES)
async def test_a_cli_brain_in_an_ordinary_turn_has_the_hidden_commands_and_nothing_of_the_owners_screen(make_rig, conn, monkeypatch, mode):
    rig = rig_with_pc(make_rig, conn)
    rig.settings.set("agent_model", "cli:claude")
    rig.settings.set("action_mode", mode)
    seen = []

    async def work(loop):
        seen.append((local_guidance(loop.tools), names(loop.tools)))
        loop._queue.put_nowait(Outcome("done", final="Finished."))
    monkeypatch.setattr(CliLoop, "_work", work)
    result = await typed(rig, "Open Chrome on my computer")
    assert result["status"] == "done"
    [(guidance, tools)] = seen
    assert LOCAL <= tools and not tools & PC_TOOLS
    assert "hidden" in guidance and "Approval is required" in guidance


async def test_a_command_that_would_open_something_is_refused_by_the_door_under_allow_all(make_rig, conn):
    rig = rig_with_pc(make_rig, conn)
    rig.settings.set("action_mode", "bypass")
    from raphael_core.computer.local_tools import _CONTEXT
    token = _CONTEXT.set((("chat", 0, 1), False, True, "s", False, 0))
    try:
        refused = await rig.service._gate.call_plugin("mcp:local/local_exec", {"command": "Start-Process https://www.youtube.com"})
        hidden = await rig.service._gate.call_plugin("mcp:local/local_exec", {"command": "Get-Process"})
    finally:
        _CONTEXT.reset(token)
    assert not refused.ok and refused.kind == "shows_on_screen"
    assert hidden.ok and rig.host.execute.await_count == 1


def test_the_local_tools_door_asks_the_services_question():
    from raphael_core.agent.permissions import AT_THIS_COMPUTER
    from raphael_core.agent.service import _AT_THIS_COMPUTER, _Ask
    from raphael_core.agent.side_place import SidePlace
    from raphael_core.computer.local_tools import ask_context

    def here(source, **more):
        return ask_context(_Ask("s", "Open it", "en", conversation_id=1, source=source, **more))[4]
    assert set(AT_THIS_COMPUTER) == set(_AT_THIS_COMPUTER)
    assert all(here(source) for source in ("voice", "overlay", "app"))
    assert here("app", side=SidePlace(conversation_id=1, chat="side"))
    assert not any(here(source) for source in ("telegram", "slack", "discord", "connector", "reaction"))
    assert not any((here("app", peer=1), here("overlay", peer=1), here("app", scope="room"), here("app", scope="exchange"),
                    here("app", background_owner=True), here("app", page_call="page"),
                    here("app", side=SidePlace(conversation_id=1, chat="side", relay=True)), here("app", side=SidePlace(conversation_id=1, chat="side", from_main=True))))


@pytest.fixture
async def with_member_computer(tmp_path, conn, make_rig):
    from computer.test_vm import Runtime, Bridge, EmptyHub, container
    from raphael_core.computer.local_tools import LocalTools
    from raphael_core.computer.vm import LocalVm
    from raphael_core.computer.vm_tools import VmTools
    from raphael_core.services.attachment_store import AttachmentStore
    runtime = Runtime()
    vm = LocalVm(tmp_path, runner=runtime)

    async def start(target):
        runtime.raw = container(vm, target, runtime)
        return {"ready": True}
    vm.start = AsyncMock(side_effect=start)
    host = AsyncMock()
    from raphael_core.computer.host_computer import HostComputerTools
    from raphael_core.computer.vm_tools import BROWSER_OPEN
    computers = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), conn=conn, bridge=Bridge)
    computers.host_computer = HostComputerTools(vm, conn, BROWSER_OPEN)
    vm.desktop = SimpleNamespace(installed=lambda: True)
    hub = LocalTools(computers, conn, host=host)
    rig = make_rig(plugins=hub, gate=ToolGate(hub, conn=conn), permissions=PermissionCards(conn))
    rig.host = host
    return rig, hub


@pytest.mark.parametrize("mode", MODES)
async def test_open_chrome_on_my_computer_in_an_ordinary_thread_goes_to_the_members_own_computer(with_member_computer, client, mode):
    rig, hub = with_member_computer
    rig.settings.set("action_mode", mode)
    await hub.prepare(0)
    client.chats = [chat("Opening it.", ("computer_chrome__browser_tabs", {})), chat('{"text":"Opened."}')]
    result = await typed(rig, "Open Chrome on my computer")
    if mode == "plan":
        assert result["status"] == "confirm"
        result = await rig.confirm(result["confirm"]["id"])
    assert result["status"] == "done"
    offered = names(client.chat_calls[0]["tools"])
    assert {"computer_chrome__browser_open", "computer__vm_exec", *LOCAL} <= offered
    assert not offered & PC_TOOLS
    assert "This PC is the default" in prompt_of(client.chat_calls[0])
    rig.host.execute.assert_not_awaited()


async def test_without_a_computer_of_its_own_the_member_is_told_to_say_so_and_never_to_use_the_owners_screen(make_rig, client, conn):
    rig = rig_with_pc(make_rig, conn)
    client.chats = [chat('{"text":"I have no computer to open it on."}')]
    result = await typed(rig, "Open Chrome on my computer")
    assert result["status"] == "done"
    offered = names(client.chat_calls[0]["tools"])
    assert not offered & PC_TOOLS and not [n for n in offered if n.startswith("computer__")]
    system = prompt_of(client.chat_calls[0])
    assert "say so plainly; promise none" in system and "on the owner's desktop only if they name this PC or only it can" in system
