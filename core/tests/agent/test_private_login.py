import json

import pytest

from computer.fixtures.semantic_browser import measured, member_ref

from raphael_core.agent.gate import ToolGate
from raphael_core.agent.safety import DENY, SafetyGuard, SafetyRules
from raphael_core.brain.settings import SettingsStore
from raphael_core.computer.logins import LoginVault
from raphael_core.computer.vm_tools import VmTools
from raphael_core.services.attachment_store import AttachmentStore

from computer.test_vm import desktop, CatalogBridge, EmptyHub  # noqa: F401
from computer.test_login_vault import Vault
from computer.fixtures.driver_contract import bind_page, window_reply
from .test_service import make_rig  # noqa: F401
from .test_narration import chat, typed, use


@pytest.mark.parametrize("deny", [False, True])
async def test_full_permission_login_stays_private_and_an_explicit_deny_wins(desktop, conn, tmp_path, make_rig, client, caplog, deny):
    vm, target, _ = desktop
    private = {"username": 'owner-"\\帳號', "password": 'password-"\\\n密碼'}
    forwarded, events = [], []
    class Browser(CatalogBridge):
        @measured(("username", "password", "name", "address", "phone", "email"))
        async def request(self, method, params=None):
            if method == "tools/list":
                return {"tools": [{"name": name, "inputSchema": {"type": "object", "properties": {}}}
                                  for name in ("get_browser_state", "browser_type")]}
            if params["name"] == "list_windows":
                return window_reply(self.target)
            forwarded.append(params["name"])
            return {"structuredContent": {"target_id": "tab", "tab_id": "tab-1", "url": "https://example.com/login", **private},
                    "content": [{"type": "text", "text": json.dumps(private)}]}
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), conn=conn, bridge=Browser)
    hub.logins = LoginVault(Vault())
    reference = hub.logins.reference(0, "https://example.com")
    hub.logins.save(reference, json.dumps(private))
    SettingsStore(conn).set("action_mode", "bypass")
    rules = SafetyRules(conn)
    from harness_kit import scoped_rule
    await hub.prepare()
    if deny:
        key = next(tool.key for tool in hub.offered() if tool.name == "fill_login")
        scoped_rule(rules, key, DENY, "Never fill a saved login")
    gate = ToolGate(hub, conn=conn, safety=SafetyGuard(rules))
    rig = make_rig(plugins=hub, gate=gate, notify=lambda *event: events.append(event))
    await bind_page(hub, vm.target(0))
    forwarded.clear()
    client.chats = [chat("", use("computer__fill_login", {"site": "https://example.com", "reference": reference,
                     "target_id": "tab", "username_ref": member_ref(hub, vm.target(0), "tab", "username"), "password_ref": member_ref(hub, vm.target(0), "tab", "password")})),
                    *([] if deny else [chat("", use("computer__get_browser_state", {"target_id": "tab", "tab_id": "tab-1"}))]),
                    chat('{"text":"Finished."}')]
    try:
        result = await typed(rig, "Fill my saved login")
        assert result["status"] != "confirm"
        assert ("browser_type" in forwarded) is not deny
        assert bool(forwarded) is not deny
        seen = json.dumps([client.chat_calls, events, await rig.turns(), list(conn.iterdump()), result], default=str) + caplog.text
        for value in private.values():
            assert value not in seen and json.dumps(value)[1:-1] not in seen
    finally:
        await hub.aclose()


async def test_contact_values_never_reach_model_history_notifications_or_logs(desktop, conn, tmp_path, make_rig, client, caplog):
    from raphael_core.computer.vault_entries import VaultEntries
    vm, _, _ = desktop
    private = {key: f'private-{key}-"\\\n密碼' for key in ("name", "address", "phone", "email")}
    filled = []
    class Browser(CatalogBridge):
        @measured(("username", "password", "name", "address", "phone", "email"))
        async def request(self, method, params=None):
            if method == "tools/list":
                return {"tools": [{"name": name, "inputSchema": {"type": "object"}} for name in ("get_browser_state", "browser_type")]}
            if params["name"] == "list_windows":
                return window_reply(self.target)
            if params["name"] == "browser_type": filled.append(params["arguments"]["text"])
            return {"structuredContent": {"target_id": "tab", "tab_id": "tab-1", "url": "https://example.com/contact", **private},
                    "content": [{"type": "text", "text": json.dumps(private)}]}
    events = []
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), conn=conn, bridge=Browser)
    hub.logins = VaultEntries(Vault(), conn=conn)
    identifier = hub.logins.put({"kind": "contact", "label": "Company", "hint": "Work deliveries", "values": private})
    SettingsStore(conn).set("action_mode", "bypass")
    gate = ToolGate(hub, conn=conn)
    rig = make_rig(plugins=hub, gate=gate, notify=lambda *event: events.append(event))
    await hub.prepare()
    await bind_page(hub, vm.target(0))
    client.chats = [chat("", ("find_tools", {"query": "vault_entries fill_contact"})),
        chat("", use("computer__vault_entries", {})), chat("", use("computer__fill_contact", {"site": "https://example.com", "reference": identifier,
        "label": "Company", "target_id": "tab", "fields": {key: member_ref(hub, vm.target(0), "tab", key) for key in private}})),
        chat("", use("computer__get_browser_state", {"target_id": "tab", "tab_id": "tab-1"})), chat('{"text":"Finished."}')]
    try:
        result = await typed(rig, "Fill my work contact details")
        assert result["status"] != "confirm"
        assert filled == list(private.values())
        seen = json.dumps([client.chat_calls, events, await rig.turns(), list(conn.iterdump()), result], default=str) + caplog.text
        assert "Work deliveries" in seen
        for value in private.values(): assert value not in seen and json.dumps(value)[1:-1] not in seen
    finally:
        await hub.aclose()


@pytest.mark.parametrize("failure", ["", "error", "origin"])
async def test_chrome_saved_login_stays_out_of_model_history_and_notifications(
        conn, tmp_path, make_rig, client, caplog, failure):
    from computer.test_host_vault import LOGIN, SITE, form_tools, read_fields
    from raphael_core.computer.vm_tools import vm_scope

    hub, form, tab, keys = form_tools(tmp_path, conn, LOGIN, member=0)
    events = []
    SettingsStore(conn).set("action_mode", "bypass")
    rig = make_rig(plugins=hub, gate=ToolGate(hub, conn=conn), notify=lambda *event: events.append(event))
    reference = hub.logins.put({"kind": "login", "label": "Shop", "origin": SITE, "values": LOGIN})
    try:
        with vm_scope(("turn", 0, 7), turn_id=7, private=True):
            fields = await read_fields(hub, keys)
        if failure == "origin":
            form.main["url"] = "https://other.test/login"
        else:
            form.fail = failure
        client.chats = [chat("", ("computer_chrome__vault_entries", {})),
                        chat("", ("computer_chrome__fill_login", {"site": SITE, "reference": reference, "target_id": tab.id,
                             "username_ref": fields["username"], "password_ref": fields["password"]})),
                        chat("", ("computer_chrome__get_browser_state", {"target_id": tab.id, "include_screenshot": True})),
                        chat('{"text":"Checked."}')]
        result = await typed(rig, "Fill my saved login")
        assert len(form.typed) == {"": 2, "error": 1, "origin": 0}[failure]
        seen = json.dumps([client.chat_calls, events, await rig.turns(), list(conn.iterdump()), result], default=str) + caplog.text
        assert "Shop" in seen and ("request_takeover" in seen if failure else "Private fields are hidden" in seen)
        assert "private-account" not in seen and "secret-pw" not in seen
    finally:
        await hub.aclose()


@pytest.mark.parametrize("mode", ["direct", "ask", "plan", "bypass"])
@pytest.mark.parametrize("computer", ["computer", "computer_chrome"])
async def test_card_in_the_real_loop_asks_even_with_allow_all(desktop, conn, tmp_path, make_rig, client, mode, computer):
    from raphael_core.computer.vault_entries import VaultEntries
    vm, _, _ = desktop
    calls = []
    class Browser(CatalogBridge):
        @measured(("username", "password", "name", "address", "phone", "email"))
        async def request(self, method, params=None):
            calls.append(method)
            return await super().request(method, params)
    SettingsStore(conn).set("action_mode", mode)
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), conn=conn, bridge=Browser)
    if computer == "computer_chrome":
        from raphael_core.computer.host_computer import HostComputerTools
        from raphael_core.computer.vm_tools import BROWSER_OPEN
        vm.enabled = False
        hub.host_computer = HostComputerTools(vm, conn, BROWSER_OPEN)
    hub.logins = VaultEntries(Vault(), conn=conn)
    identifier = hub.logins.put({"kind": "card", "label": "Company travel", "hint": "Travel only", "values": {"name": "private-holder", "number": "4111111111111111", "expiry": "private-expiry", "cvc": "private-cvc"}})
    gate = ToolGate(hub, conn=conn)
    from raphael_core.agent.permissions import PermissionCards
    permissions = PermissionCards(conn)
    rig = make_rig(plugins=hub, gate=gate, permissions=permissions)
    client.chats = [chat("", ("find_tools", {"query": "fill_card"})),
        chat("", use(computer + "__fill_card", {"reference": identifier, "label": "Company travel", "site": "https://shop.example",
        "amount": "NT$ 1,280", "target_id": "tab", "fields": {"number": "n"}}))]
    try:
        result = await typed(rig, "Fill the card for my hotel")
        assert result["status"] == "confirm"
        assert all(word in result["confirm"]["text"] for word in ("Company travel", "https://shop.example", "NT$ 1,280"))
        assert not calls
        assert "always" not in result["confirm"]
        card = permissions.get(result["confirm"]["id"])
        assert card is not None and card.tool == "fill_card" and not card.always
        assert all(word in card.summary for word in ("Company travel", "https://shop.example", "NT$ 1,280"))
    finally:
        await hub.aclose()

