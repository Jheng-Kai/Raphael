from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from harness_kit import cli_send

from raphael_core.agent.gate import ToolGate
from raphael_core.agent.permissions import PermissionCards
from raphael_core.computer.vm import LocalVm
from raphael_core.computer.vm_tools import VmTools
from raphael_core.services.attachment_store import AttachmentStore
from computer.test_vm import Runtime, Bridge, EmptyHub, container
from .conftest import decision
from .test_narration import use
from .test_permission_cards import chat, finished, typed
from .test_service import make_rig  # noqa: F401


@pytest.fixture
async def computer_owner(tmp_path, conn, make_rig, client):
    runtime = Runtime()
    vm = LocalVm(tmp_path, runner=runtime)
    async def start(target):
        runtime.raw = container(vm, target, runtime)
        return {"ready": True}
    vm.start = AsyncMock(side_effect=start)
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), conn=conn, bridge=Bridge)
    cards = PermissionCards(conn)
    rig = make_rig(plugins=hub, gate=ToolGate(hub, conn=conn), permissions=cards)
    client.decisions.append(decision("answer"))
    client.chats = [chat("I will create it.", ("computer__vm_exec", {"command": "printf hello"})), finished("File created.")]
    return rig, vm, hub, cards


async def test_a_member_never_asked_uses_its_computer_from_the_first_step_with_no_card(computer_owner, client, conn):
    rig, vm, hub, cards = computer_owner
    reply = await typed(rig, "Use the computer to create a file")
    assert reply["status"] == "done" and reply["text"] == "File created."
    assert "confirm" not in reply
    first = {tool["function"]["name"] for tool in client.chat_calls[0]["tools"]}
    assert {"computer__vm_exec", "computer__computer_status"} <= first and "computer__get_desktop_state" not in first
    assert not any("request_computer" in name or "computer-access" in name for name in first)
    assert vm.start.await_count >= 1
    assert conn.execute("SELECT COUNT(*) FROM computer_grants").fetchone()[0] == 0


@pytest.mark.parametrize("mode", ["ask", "direct", "plan", "bypass"])
async def test_every_permission_mode_offers_the_same_computer_tools_without_a_question(computer_owner, mode):
    rig, vm, hub, cards = computer_owner
    rig.settings.set("action_mode", "direct")
    await hub.prepare(0)
    baseline = sorted(tool.key for tool in hub.offered_for(0))
    rig.settings.set("action_mode", mode)
    await hub.prepare(0)
    names = sorted(tool.key for tool in hub.offered_for(0))
    assert names == baseline and any(key.endswith("vm_exec") for key in names)
    assert not any("request_computer" in key for key in names)


async def test_turns_without_computer_calls_never_probe_or_start(computer_owner, client):
    rig, vm, hub, cards = computer_owner
    for _ in range(2):
        client.decisions.append(decision("answer"))
        client.chats = [finished("Hello.")]
        reply = await typed(rig, "Hello")
        assert reply["status"] == "done"
        names = {tool["function"]["name"] for tool in client.chat_calls[-1]["tools"]}
        assert "computer__get_desktop_state" not in names and "computer__vm_exec" in names
    vm.start.assert_not_awaited()
    assert vm.run.calls == []


async def test_a_pc_without_docker_keeps_the_offline_catalog(computer_owner, client):
    rig, vm, hub, cards = computer_owner
    vm.desktop = SimpleNamespace(installed=lambda: False)
    client.chats = [finished("Hello.")]
    assert (await typed(rig, "Hello"))["status"] == "done"
    assert {tool["function"]["name"] for tool in client.chat_calls[-1]["tools"] if tool["function"]["name"].startswith("computer__")} == {"computer__computer_status", "computer__vm_exec"}
    vm.start.assert_not_awaited()
    assert vm.run.calls == []


@pytest.mark.parametrize("failure", ["docker_missing", "absent", "docker_stopped"])
async def test_a_missing_docker_routes_work_to_local_tools_without_changing_the_choice(
        tmp_path, conn, make_rig, client, failure):
    from raphael_core.brain.settings import SettingsStore
    from raphael_core.computer.host_computer import HostComputerTools
    from raphael_core.computer.local_tools import LocalTools
    from raphael_core.computer.vm import VmError
    from raphael_core.computer.vm_tools import BROWSER_OPEN, ENGINE_FAILURES

    settings = SettingsStore(conn)
    settings.set("computer_vm_mode", "per-bot")
    settings.set("local_commands_seen", True)
    vm = LocalVm(tmp_path, runner=Runtime(), settings=settings)
    vm.desktop = SimpleNamespace(installed=lambda: failure != "docker_missing")
    vm.start = AsyncMock(side_effect=VmError(failure))
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), conn=conn, bridge=Bridge)
    hub.start_retry_s = 0
    hub.host_computer = HostComputerTools(vm, conn, BROWSER_OPEN)
    with conn:
        hub.set_computer_mode(0, "docker")
    host = AsyncMock()
    host.execute.return_value = {"exit_code": 0, "stdout": "local output", "stderr": "", "truncated": False}
    local = LocalTools(hub, conn, host=host)
    local.owner_files.member_folders = vm.local_folders
    rig = make_rig(plugins=local, gate=ToolGate(local, conn=conn), permissions=PermissionCards(conn))
    rig.settings.set("action_mode", "ask")
    file = vm.local_folders(0)[0] / "report.txt"
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text("local report", encoding="utf-8")
    client.chats = [chat("", ("computer__vm_exec", {"command": "pwd"}))]
    if failure == "docker_stopped":
        client.chats.extend([finished("Docker Desktop is not running.")] * 3)
        assert (await typed(rig))["status"] == "done"
        assert ENGINE_FAILURES[failure] in client.chat_calls[1]["messages"][-1]["content"]
        host.execute.assert_not_awaited()
        await hub.aclose()
        return
    client.chats += [chat("", ("local__local_exec", {"command": "pwd"})),
                     chat("", ("owner_files__read_file", {"path": str(file)})),
                     chat("", ("computer_chrome__browser_tabs", {})), finished("Ready.")]
    result = await typed(rig, "Run pwd and read the report")
    assert result["status"] == "confirm"
    host.execute.assert_not_awaited()
    first = {tool["function"]["name"] for tool in client.chat_calls[0]["tools"]}
    note = str(client.chat_calls[1]["messages"][-1])
    for name in ("local__local_exec", "owner_files__read_file", "computer_chrome__browser_tabs"):
        assert name in first and name in note
    assert "install Docker" not in note and "this PC" in note
    await rig.confirm(result["confirm"]["id"])
    host.execute.assert_awaited_once()
    messages = str(client.chat_calls[-1]["messages"])
    assert "local output" in messages and "local report" in messages
    assert hub.computer_mode(0) == "docker"
    await hub.aclose()


async def test_first_api_turn_offers_controls_and_refreshes_after_screen(computer_owner, client):
    rig, vm, hub, cards = computer_owner
    client.chats = [chat("Look first.", use("computer__get_desktop_state", {})),
                    chat("Click.", use("computer__click", {})),
                    chat("Check the result.", use("computer__get_window_state", {"pid": 7, "window_id": 9})), finished("Done.")]
    reply = await typed(rig, "Use the computer")
    assert reply["status"] == "done" and reply["text"] == "Done."
    first = {tool["function"]["name"] for tool in client.chat_calls[0]["tools"]}
    second = {tool["function"]["name"] for tool in client.chat_calls[1]["tools"]}
    assert {"computer__click", "computer__browser_open", "computer__browser_type"}.isdisjoint(first) and "find_tools" in first
    assert "computer__click" not in second and "use_tool" in second
    assert vm.start.await_count == 3
    before = vm.start.await_count
    client.decisions.append(decision("answer"))
    client.chats = [finished("Hello again.")]
    assert (await typed(rig, "Hello"))["status"] == "done"
    assert vm.start.await_count == before


@pytest.mark.parametrize("missing", [False, True], ids=["changed-schema", "missing-screen"])
async def test_real_catalog_replaces_bootstrap_schema_without_forwarding_bad_calls(computer_owner, client, missing):
    rig, vm, hub, cards = computer_owner
    sent = []
    class ChangedBridge(Bridge):
        async def request(self, method, params=None):
            sent.append(method)
            if method == "tools/list":
                return {"tools": [{"name": "click" if missing else "get_desktop_state", "description": "Live tool",
                    "inputSchema": {"type": "object", "properties": {"scope": {"type": "string"}}, "required": ["scope"]}}]}
            return await super().request(method, params)
    hub.bridge = ChangedBridge
    client.chats = [chat("Look.", use("computer__get_desktop_state", {})), finished("The tools changed.")]
    assert (await typed(rig, "Use the computer"))["status"] == "done"
    from raphael_core.background.snapshot import take_snapshot
    actual = {name: tool["function"] for name, tool in take_snapshot(hub).catalog().items()}
    if missing:
        assert "computer__get_desktop_state" not in actual and "computer__click" in actual
    else:
        assert actual["computer__get_desktop_state"]["parameters"]["required"] == ["scope"]
    assert sent == ["tools/call", "tools/call", "tools/list"]


@pytest.mark.parametrize("use_computer", [False, True])
async def test_cli_finds_docker_screen_tools_without_restarting(computer_owner, client, tmp_path, monkeypatch, use_computer):
    import httpx
    from raphael_core.agent.cli.discovery import CliBrains
    from raphael_core.agent.cli.drivers import Event
    rig, vm, hub, cards = computer_owner
    brains = CliBrains(home=tmp_path, environ={}, commands={"codex": ["never-spawn"]})
    monkeypatch.setattr(brains, "available", lambda *args, **kwargs: True)
    rig.service._cli_brains = brains
    rig.settings.set("agent_model", "cli:codex:test")
    sessions = []

    async def run(driver, **kwargs):
        sessions.append(kwargs.get("session"))
        yield Event("session", "screen-thread")
        async with httpx.AsyncClient(headers={"Authorization": "Bearer " + kwargs["token"]}) as http:
            async def rpc(endpoint, method, params=None):
                response = await http.post(kwargs[endpoint], json={
                    "jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}})
                return response.json()["result"]
            names = {tool["name"] for tool in (await rpc("computer_endpoint", "tools/list"))["tools"]}
            assert names == {"computer__computer_status", "computer__vm_exec"}
            if use_computer:
                for name, arguments in (("get_desktop_state", {}), ("click", {}),
                                        ("get_window_state", {"pid": 7, "window_id": 9})):
                    alias = "computer__" + name
                    found = await rpc("endpoint", "tools/call", {"name": "find_tools", "arguments": {"query": alias}})
                    assert alias in found["content"][0]["text"] and not found["isError"]
                    result = await rpc("endpoint", "tools/call", {"name": "use_tool",
                                       "arguments": {"name": alias, "arguments": arguments}})
                    assert not result["isError"]
            await cli_send(kwargs, "Finished.")
            yield Event("final", "Private.")

    monkeypatch.setattr("raphael_core.agent.cli.loop.Driver.run", run)
    assert (await typed(rig, "Help me"))["text"] == "Finished."
    if use_computer:
        assert sessions == [None]
        assert vm.start.await_count == 3
    else:
        assert sessions == [None]
        vm.start.assert_not_awaited()
        assert vm.run.calls == []


