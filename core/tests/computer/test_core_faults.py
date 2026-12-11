import asyncio
import logging

import pytest

from raphael_core.computer.vm_bridge import CuaBridge, call_driver_tool
from raphael_core.computer.vm_tools import VmTools
from raphael_core.failures import classify
from raphael_core.services.attachment_store import AttachmentStore
from .test_vm import CatalogBridge, EmptyHub, per_bot_desktop as desktop  # noqa: F401


def tool(hub, name):
    return next(item for item in hub.offered() if item.name == name)


async def test_a_screen_read_that_breaks_in_the_core_says_where_and_is_no_bare_elapsed_time(desktop, tmp_path, caplog):
    vm, _, _ = desktop

    class Broken(CatalogBridge):
        calls = []

        async def request(self, method, params=None):
            if method == "tools/call" and (params or {}).get("name") == "list_windows":
                raise KeyError("window_id")
            return await super().request(method, params)

    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=Broken)
    await hub.prepare()
    caplog.set_level(logging.WARNING)
    try:
        result = await hub.call(tool(hub, "list_windows").key, {}, approver="auto")
    finally:
        await hub.aclose()
    assert not result.ok and result.kind == "computer_fault"
    said = result.text.splitlines()[0]
    assert said.startswith("Raphael's own computer layer failed") and "KeyError" in said
    line = next(record.getMessage() for record in caplog.records if "failed in the core" in record.getMessage())
    assert "list_windows" in line and "KeyError at test_core_faults.py:" in line and "window_id" not in line
    failure = classify({"kind": result.kind, "message": result.text}, record=False)
    assert failure.kind == "tool_broken"


async def test_a_read_that_answers_still_says_how_long_it_took(desktop, tmp_path):
    vm, _, _ = desktop
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=CatalogBridge)
    await hub.prepare()
    try:
        result = await hub.call(tool(hub, "get_window_state").key, {"pid": 7, "window_id": 9}, approver="auto")
    finally:
        await hub.aclose()
    assert result.ok and "Elapsed:" in result.text


async def test_a_request_on_a_connection_another_call_closed_is_a_closed_connection():
    bridge = CuaBridge(None, None)
    assert bridge.process is None
    with pytest.raises(ConnectionError):
        await bridge.request("tools/call", {"name": "list_windows", "arguments": {}})
    assert bridge.pending == {}


async def test_a_fill_waiting_for_the_bridge_writer_checks_the_entry_before_writing(conn, monkeypatch):
    from raphael_core.computer.vault_entries import VaultEntries
    from raphael_core.integrations.vault import MemoryVault

    entries = VaultEntries(MemoryVault(), conn=conn)
    identifier = entries.put({"kind": "login", "label": "Site", "origin": "https://example.test",
                              "values": {"username": "reader", "password": "fixture-password"}})
    bridge = CuaBridge(None, None)
    async def unexpected_write(packet):
        pytest.fail("A removed entry reached the driver")
    monkeypatch.setattr(bridge, "_write", unexpected_write)
    async with bridge.lock:
        task = asyncio.create_task(call_driver_tool(bridge, "browser_type", {},
                                   before_dispatch=lambda: entries.entry(1, identifier, "login")))
        await asyncio.sleep(0)
        entries.remove(identifier)
    with pytest.raises(ValueError, match="entry_missing"):
        await task
