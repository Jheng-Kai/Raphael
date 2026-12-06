from unittest.mock import AsyncMock, Mock
from types import SimpleNamespace

import pytest

from raphael_core.agent.gate import ToolGate
from raphael_core.agent.policy import Action, NotApproved, Tier
from raphael_core.brain.settings import SettingsStore
from raphael_core.computer.viewer import DesktopViewer
from raphael_core.computer.vm import LocalVm
from raphael_core.computer.vm_tools import VmTools, vm_scope
from raphael_core.background.tasks import TaskStore
from raphael_core.router import Router
from raphael_core.services.attachment_store import AttachmentStore
from .test_vm import Runtime, Bridge, EmptyHub, container


@pytest.mark.parametrize("member", [0, 7])
@pytest.mark.parametrize("mode", ["shared", "per-bot"])
@pytest.mark.parametrize("state", ["missing", "stopped", "running"])
async def test_every_member_is_offered_the_computer_without_a_question_and_nothing_starts(tmp_path, conn, member, mode, state):
    runtime = Runtime()
    settings = SettingsStore(conn)
    settings.set("computer_vm_mode", mode)
    vm = LocalVm(tmp_path, runner=runtime, settings=settings)
    if state != "missing":
        runtime.raw = container(vm, vm.target(member), runtime)
        runtime.raw["State"]["Running"] = state == "running"
    vm.start = AsyncMock()
    vm.launch = Mock()
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), conn=conn, bridge=Bridge)
    before = len(runtime.calls)
    await hub.prepare(member)
    names = [tool.name for tool in hub.offered_for(member)]
    assert "get_desktop_state" in names and "vm_exec" in names and "request_computer" not in names
    assert hub.has_own_computer(member)
    assert conn.execute("SELECT COUNT(*) FROM computer_grants").fetchone()[0] == 0
    vm.start.assert_not_awaited()
    vm.launch.assert_not_called()
    assert len(runtime.calls) == before
    assert not vm.seats.rows


async def test_a_never_asked_member_calls_the_computer_and_the_call_starts_it(tmp_path, conn):
    runtime = Runtime()
    vm = LocalVm(tmp_path, runner=runtime)
    async def start(target):
        runtime.raw = container(vm, target, runtime)
    vm.start = AsyncMock(side_effect=start)
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), conn=conn, bridge=Bridge)
    await hub.prepare(7)
    tool = next(tool for tool in hub.offered_for(7) if tool.name == "get_desktop_state")
    with vm_scope(("turn", 7, 1)):
        assert (await hub.call(tool.key, {}, approver="auto")).ok
    vm.start.assert_awaited()
    assert conn.execute("SELECT COUNT(*) FROM computer_grants").fetchone()[0] == 0


async def test_a_call_on_a_computer_that_is_no_longer_the_members_own_is_refused(tmp_path, conn):
    runtime = Runtime()
    settings = SettingsStore(conn)
    settings.set("computer_vm_mode", "per-bot")
    vm = LocalVm(tmp_path, runner=runtime, settings=settings)
    runtime.raw = container(vm, vm.target(7), runtime)
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), conn=conn, bridge=Bridge)
    await hub.prepare(7)
    tool = next(tool for tool in hub.offered_for(7) if tool.name == "get_desktop_state")
    before = len(runtime.calls)
    settings.set("computer_vm_mode", "shared")
    with vm_scope(("turn", 7, 1)):
        result = await hub.call(tool.key, {}, approver="auto")
    assert not result.ok
    assert result.kind == 'computer_changed'
    assert all(args[:2] == ['container', 'inspect'] or 'wmctrl' in args for args, _ in runtime.calls[before:])


async def test_a_room_speaker_is_offered_the_computer_the_same_way(tmp_path, conn):
    vm = LocalVm(tmp_path, runner=Runtime())
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), conn=conn, bridge=Bridge)
    await hub.prepare(3)
    await hub.prepare(9)
    in_private = [tool.name for tool in hub.offered_for(3)]
    in_room = [tool.name for tool in hub.offered_for(9)]
    assert in_private == in_room and "vm_exec" in in_room
    assert "request_computer" not in in_room


async def test_a_pc_without_docker_offers_the_catalog_and_reports_the_missing_installation_on_use(tmp_path, conn):
    vm = LocalVm(tmp_path, runner=Runtime())
    vm.desktop = Mock(installed=Mock(return_value=False))
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), conn=conn, bridge=Bridge)
    await hub.prepare(7)
    offered = {tool.name: tool for tool in hub.offered_for(7)}
    assert {"computer_status", "vm_exec"} <= offered.keys() and hub.has_own_computer(7)
    with vm_scope(("turn", 7, 1)):
        result = await hub.call(offered["vm_exec"].key, {"command": "pwd"}, approver="auto")
    assert not result.ok and result.kind == "docker_missing"


async def test_computer_tools_off_offer_nothing(tmp_path, conn):
    vm = LocalVm(tmp_path, runner=Runtime(), enabled=False)
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), conn=conn, bridge=Bridge)
    await hub.prepare(7)
    assert [t.name for t in hub.offered_for(7)] == ["computer_status"] and not hub.has_own_computer(7)


@pytest.mark.parametrize("mode", ["ask", "direct", "plan", "bypass"])
async def test_every_permission_mode_keeps_the_gate_of_the_computers_tools(tmp_path, conn, mode):
    settings = SettingsStore(conn)
    settings.set("action_mode", mode)
    vm = LocalVm(tmp_path, runner=Runtime(), settings=settings)
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), conn=conn, bridge=Bridge)
    await hub.prepare(7)
    tools = {tool.name: tool for tool in hub.offered_for(7)}
    assert "request_computer" not in tools and tools["vm_exec"].tier == Tier.T0 and tools["click"].tier == Tier.T0
    assert tools["fill_card"].tier == Tier.T3
    gate = ToolGate(hub, conn=conn)
    card = Action(tools["fill_card"].key, {})
    with pytest.raises(NotApproved):
        gate.check(card, None)
    assert gate.is_vm_tool(tools["click"].key) and not gate.is_vm_tool(tools["fill_card"].key)
    assert not gate.is_vm_tool(tools["fill_login"].key) and not gate.is_vm_tool(tools["dataset"].key)


async def test_a_routine_of_a_never_asked_member_runs_a_gesture_and_stops_at_the_card_entry(tmp_path, conn):
    runtime = Runtime()
    vm = LocalVm(tmp_path, runner=runtime)
    runtime.raw = container(vm, vm.target(7), runtime)
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), conn=conn, bridge=Bridge)
    await hub.prepare(7)
    tools = {tool.name: tool for tool in hub.offered_for(7)}
    gate = ToolGate(hub, conn=conn)
    task = TaskStore(conn).create(session_id="routine", language="en", text="Look at the screen", member_id=7)
    reply = await gate.call_plugin(tools["get_desktop_state"].key, {}, task_id=task)
    assert reply.ok
    refused = await gate.call_plugin(tools["fill_card"].key, {}, task_id=task)
    assert not refused.ok and refused.kind == "blocked"
    assert conn.execute("SELECT COUNT(*) FROM computer_grants").fetchone()[0] == 0


async def test_the_worker_still_cannot_drive_the_owners_own_desktop(tmp_path, conn):
    vm = LocalVm(tmp_path, runner=Runtime())
    gate = ToolGate(VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), conn=conn, bridge=Bridge), conn=conn)
    with pytest.raises(NotApproved):
        gate.check(Action("computer_open", {}), None, worker=True)


async def test_status_and_a_preview_never_launch_but_an_open_wakes_a_stopped_computer(tmp_path, conn):
    runtime = Runtime()
    vm = LocalVm(tmp_path, runner=runtime)
    VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), conn=conn, bridge=Bridge)
    vm.launch = Mock()
    viewer = DesktopViewer(vm)
    try:
        status = await viewer.status({"member_id": 7})
        assert "granted" not in status
        await viewer.open({"member_id": 7, "preview": True})
        vm.launch.assert_not_called()
        await viewer.open({"member_id": 7})
        vm.launch.assert_called_once_with(vm.target(7))
    finally:
        await viewer.aclose()


async def test_the_core_has_no_revoke_method_and_no_grant_is_written(tmp_path, conn):
    vm = LocalVm(tmp_path, runner=Runtime())
    viewer = DesktopViewer(vm)
    router = Router()
    viewer.register(router)
    try:
        assert not hasattr(viewer, "revoke")
        assert "computer.revoke" not in router.methods() and "computer.viewer_open" in router.methods()
        await viewer.open({"member_id": 7})
        assert conn.execute("SELECT COUNT(*) FROM computer_grants").fetchone()[0] == 0
    finally:
        await viewer.aclose()


async def test_the_maintenance_rpc_needs_no_grant(tmp_path, conn, monkeypatch):
    vm = LocalVm(tmp_path, runner=Runtime())
    viewer = DesktopViewer(vm)
    maintained = AsyncMock()
    monkeypatch.setattr("raphael_core.computer.lifecycle.maintain", maintained)
    viewer.status = AsyncMock(return_value={"state": "stopped"})
    try:
        target = vm.target(7)
        await viewer.lifecycle({"member_id": 7, "action": "restart", "host": target.remote, "target": target.key})
        maintained.assert_awaited_once()
    finally:
        await viewer.aclose()


def test_the_unused_grant_table_survives_an_upgrade_untouched(tmp_path):
    import sqlite3
    from raphael_core.brain import db
    path = tmp_path / "grants.db"
    raw = sqlite3.connect(path)
    for version in range(1, 45):
        step = db._MIGRATIONS[version]
        step(raw) if callable(step) else raw.executescript(step)
    raw.close()
    conn = db.connect(path)
    assert conn.execute("SELECT COUNT(*) FROM computer_grants").fetchone()[0] == 0
    conn.close()


CHOSEN = frozenset({"web_search", "web_read", "weather", "local_time", "50a816b0b31c"})


async def test_a_member_with_a_list_of_chosen_tools_keeps_its_own_computer(tmp_path, conn):
    from raphael_core.agent.speaker import Speaker
    vm = LocalVm(tmp_path, runner=Runtime())
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), conn=conn, bridge=Bridge)
    await hub.prepare(7)
    offered = hub.offered_for(7)
    assert any(tool.name == "vm_exec" for tool in offered)
    for chosen in (CHOSEN, frozenset(), None):
        member = Speaker(id=7, name="小葵", tools=chosen)
        assert all(member.uses_plugin(tool.key) for tool in offered)
    assert not Speaker(id=7, tools=CHOSEN).uses_plugin("mcp:connectors_other/send")
    assert Speaker(id=7, tools=CHOSEN).uses_plugin("mcp:50a816b0b31c/search")


async def test_the_tools_a_member_with_a_list_sees_are_the_tools_it_can_call(tmp_path, conn):
    from raphael_core.agent.speaker import Speaker
    from raphael_core.background.snapshot import take_snapshot
    vm = LocalVm(tmp_path, runner=Runtime())
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), conn=conn, bridge=Bridge)
    await hub.prepare(7)
    for chosen in (CHOSEN, None):
        member = Speaker(id=7, name="小葵", tools=chosen)
        snapshot = take_snapshot(hub, speaker=member, interactive=True, max_tier=Tier.T3)
        listed = {item["function"]["name"] for item in snapshot.definitions}
        assert {"computer__vm_exec", "computer__computer_status"} <= listed
        assert "computer__get_desktop_state" in snapshot.hidden()
        assert "computer" not in set(snapshot.refs) | set(snapshot.work)
        assert all(snapshot.tool_allowed(tool.key) for tool in hub.offered_for(7))


async def test_a_missing_docker_installation_keeps_its_discoverable_tools(tmp_path, conn):
    from raphael_core.agent.persona import _SHARED_CONTRACT
    from raphael_core.agent.speaker import Speaker
    from raphael_core.background.snapshot import take_snapshot
    vm = LocalVm(tmp_path, runner=Runtime())
    vm.desktop = Mock(installed=Mock(return_value=False))
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), conn=conn, bridge=Bridge)
    await hub.prepare(7)
    snapshot = take_snapshot(hub, speaker=Speaker(id=7, tools=CHOSEN), interactive=True, max_tier=Tier.T3)
    assert {name for name in snapshot.listed() if name.startswith("computer__")} == {"computer__computer_status", "computer__vm_exec"}
    assert "computer__get_desktop_state" in snapshot.hidden()
    assert "With no computer tool listed, say so plainly; promise none." in _SHARED_CONTRACT
