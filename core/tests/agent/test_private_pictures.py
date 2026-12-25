import base64
import json
import re

import pytest

from computer.fixtures.driver_contract import bind_page, catalog, window_reply
from computer.fixtures.semantic_browser import measured, member_ref
from computer.test_login_vault import Vault
from computer.test_vm import CatalogBridge, EmptyHub, Runtime, container
from raphael_core.agent.gate import ToolGate
from raphael_core.brain.settings import SettingsStore
from raphael_core.computer.vault_entries import VaultEntries
from raphael_core.computer.vm import LocalVm
from raphael_core.computer.vm_tools import VmTools
from raphael_core.services.attachment_store import AttachmentStore
from .test_narration import chat, typed, use
from .test_service import make_rig

SITE = "https://shop.example"
CONTACT = {"name": "Sample Owner", "address": "221B Sample Street", "phone": "0000", "email": "owner@sample.example"}


def pictures(call):
    found = re.findall(r"data:image/[a-z]+;base64,([A-Za-z0-9+/=]+)", json.dumps(call["messages"]))
    return [base64.b64decode(data) for data in found]


async def look_at_the_desktop(conn, tmp_path, make_rig, client, monkeypatch, *, crash, fill=True, writable=True):
    form = {}

    class Page(CatalogBridge):
        @measured(("address",))
        async def request(self, method, params=None):
            if method == "tools/list":
                return catalog(("get_browser_state", "get_desktop_state", "browser_type"))
            if params["name"] == "list_windows":
                return window_reply(self.target)
            if params["name"] == "browser_type":
                form["address"] = params["arguments"]["text"]
            return {"structuredContent": {"target_id": "tab", "tab_id": "tab-1", "url": SITE + "/delivery"}, "content": []}

    monkeypatch.setattr("raphael_core.computer.rfb_view.capture",
                        lambda *_: b"\x89PNG\r\n\x1a\n" + form.get("address", "").encode())
    settings, runtime, vault = SettingsStore(conn), Runtime(), Vault()
    settings.set("computer_vm_mode", "shared")
    settings.set("action_mode", "bypass")
    hubs = []

    async def core():
        vm = LocalVm(tmp_path, settings=settings, runner=runtime, conn=conn, clock=lambda: 0)
        await vm.recover()
        hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), conn=conn, bridge=Page)
        hub.logins = VaultEntries(vault, conn=conn)
        hubs.append(hub)
        return hub, make_rig(plugins=hub, gate=ToolGate(hub, conn=conn))

    try:
        hub, rig = await core()
        target = await hub.vm.seat(0)
        runtime.raw = container(hub.vm, target, runtime)
        entry = hub.logins.put({"kind": "contact", "label": "Home", "values": CONTACT})
        await hub.prepare()
        await bind_page(hub, target)
        if fill:
            if not writable:
                conn.execute("CREATE TEMP TRIGGER reject_mark BEFORE INSERT ON computer_private_pages "
                             "BEGIN SELECT RAISE(ABORT, 'unavailable'); END")
            fields = {"address": member_ref(hub, target, "tab", "address")}
            client.chats = [chat("", use("computer__fill_contact", {"site": SITE, "reference": entry, "label": "Home",
                                                                     "target_id": "tab", "fields": fields})),
                            chat('{"text":"Filled."}')]
            await typed(rig, "Fill in my delivery address")
            if not writable:
                assert not form
                return
            assert form == {"address": CONTACT["address"]}
        if crash:
            hub, rig = await core()
            await hub.prepare()
        assert runtime.raw["State"]["Running"] and not any(args[0] in ("stop", "rm", "restart") for args, _ in runtime.calls)
        client.chats = [chat("", use("computer__get_desktop_state", {})), chat('{"text":"Looked."}')]
        await typed(rig, "What is on your screen?")
        return pictures(client.chat_calls[-1])
    finally:
        for hub in hubs:
            await hub.aclose()


async def test_a_filled_address_stays_out_of_pictures_after_a_crash(conn, tmp_path, make_rig, client, monkeypatch):
    seen = await look_at_the_desktop(conn, tmp_path, make_rig, client, monkeypatch, crash=True)
    assert not [picture for picture in seen if CONTACT["address"].encode() in picture]


async def test_a_filled_address_stays_out_of_pictures_in_the_same_core(conn, tmp_path, make_rig, client, monkeypatch):
    assert await look_at_the_desktop(conn, tmp_path, make_rig, client, monkeypatch, crash=False) == []


@pytest.mark.parametrize("crash", [False, True])
async def test_a_desktop_with_no_private_page_is_pictured(conn, tmp_path, make_rig, client, monkeypatch, crash):
    assert len(await look_at_the_desktop(conn, tmp_path, make_rig, client, monkeypatch, crash=crash, fill=False)) == 1


async def test_an_address_is_not_typed_when_its_mark_cannot_be_saved(conn, tmp_path, make_rig, client, monkeypatch):
    await look_at_the_desktop(conn, tmp_path, make_rig, client, monkeypatch, crash=False, writable=False)
