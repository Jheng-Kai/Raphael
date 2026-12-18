import base64
import json
import os
from types import SimpleNamespace

import pytest

from raphael_core.agent.gate import ToolGate
from raphael_core.agent.policy import Action, Confirmations, Tier
from raphael_core.brain.settings import SettingsStore
from raphael_core.computer import host_page
from raphael_core.computer.host_browser import BrowserError, chrome_executable
from raphael_core.computer.host_computer import HostComputerTools
from raphael_core.computer.vault_entries import VaultEntries
from raphael_core.computer.vm import LocalVm
from raphael_core.computer.vm_tools import BROWSER_OPEN, VmTools, vm_scope

from .test_host_computer import add_tab
from .test_host_page_frames import FrameCdp, node
from .test_vault_entries import CARD, CONTACT, Vault
from .test_vm import EmptyHub


SITE = "https://example.test"
LOGIN = {"username": "private-account", "password": 'secret-pw-"\\密碼'}
FRAME = "The field is inside an embedded frame. Saved values are typed only into the page's own fields; ask the owner to take over with request_takeover."
AMBIGUOUS = "The fields have the same name and cannot be told apart. Ask the owner to take over with request_takeover."


class Form(FrameCdp):
    def __init__(self, fields):
        super().__init__()
        self.nodes["top"] = [node("textbox", name, index) for index, name in enumerate(fields, 1)]
        self.nodes["form-frame"] = []
        self.text["top"] = "Total NT$ 1,280"
        self.typed = []
        self.password = "password" in fields
        self.fail = ""

    async def call(self, method, params=None, *, session=None):
        if method == "Browser.close":
            return {}
        assert session == "tab-session"
        if method == "Runtime.evaluate" and params["contextId"] == 1 and "querySelectorAll" in params["expression"]:
            return {"result": {"value": "sign_in" if self.password else ""}}
        if method == "DOM.resolveNode":
            assert params["executionContextId"] == 1
            return {"object": {"objectId": str(params["backendNodeId"])}}
        if method == "Runtime.callFunctionOn":
            if params["functionDeclaration"] == host_page.FIELD_REASON:
                return {"result": {"value": "sign_in"}}
            args = [item["value"] for item in params["arguments"]]
            action, text, replace, name = args[:4]
            self.typed.append((params["objectId"], action, text, replace, name, args[-1]))
            self.text["top"] += "\n" + text
            if self.fail == "error":
                raise BrowserError(text)
            if self.fail == "echo":
                return {"result": {"value": text}}
            if self.fail == "revoked":
                self.revoke()
            return {"result": {"value": not self.fail}}
        if method.startswith("Input.") or method in ("Page.navigate", "Page.captureScreenshot"):
            pytest.fail(method)
        return await super().call(method, params, session=session)


def form_tools(tmp_path, conn, fields, member=1):
    vm = LocalVm(tmp_path, settings=SettingsStore(conn), enabled=False)
    hub = VmTools(EmptyHub(), vm, conn=conn, attachments=None)
    hub.logins = VaultEntries(Vault(), conn=conn)
    host = hub.host_computer = HostComputerTools(vm, conn, BROWSER_OPEN)
    form = host.browser.cdp = Form(fields)
    tab = add_tab(host.browser, "tab", member, tmp_path)
    tab.session, tab.url = "tab-session", form.main["url"]
    keys = {t.name: t.key for t in hub.offered_for(member) if t.key in host.routes}
    return hub, form, tab, keys


async def read_fields(hub, keys):
    result = await hub.call(keys["get_browser_state"], {"target_id": "tab"}, approver="auto")
    assert result.ok and not result.blocks
    return {row["name"]: row["ref"] for row in json.loads(result.text)["refs"] if "type" in row["actions"]}


def private(values, conn, caplog, *results):
    seen = repr(results) + caplog.text + repr(list(conn.iterdump()))
    for value in values.values():
        assert value not in seen and json.dumps(value)[1:-1] not in seen and repr(value)[1:-1] not in seen


@pytest.mark.parametrize("case", ["ok", "wrong-site", "origin", "frame", "duplicate", "fresh-frame", "fresh-duplicate",
                                  "changed", "replaced", "revoked", "error", "echo", "short"])
async def test_chrome_login_checks_the_remembered_and_fresh_tab_and_never_echoes(tmp_path, conn, caplog, case):
    hub, form, tab, keys = form_tools(tmp_path, conn, LOGIN)
    reference = hub.logins.put({"kind": "login", "label": "Shop", "origin": SITE, "values": LOGIN})
    form.revoke = lambda: hub.logins.remove(reference)
    nodes = form.nodes["top"]
    with vm_scope(("turn", 1, 3), turn_id=5, private=True):
        if case == "frame":
            form.nodes["form-frame"].append(nodes.pop(0))
        if case == "duplicate":
            nodes.append(node("textbox", "username", 10))
        refs = await read_fields(hub, keys)
        if case == "origin":
            form.main["url"] = "https://wrong.test/"
        if case == "fresh-frame":
            form.nodes["form-frame"].append(nodes.pop(0))
        if case == "fresh-duplicate":
            nodes.extend(node("textbox", f"field-{i}", 100 + i) for i in range(host_page.REF_LIMIT))
            nodes.append(node("textbox", "username", 10))
        if case == "changed":
            nodes[0] = node("textbox", "changed", 1)
        if case == "replaced":
            nodes[0] = node("textbox", "username", 10)
        if case in ("error", "echo", "short", "revoked"):
            form.fail = case
        args = {"site": "https://wrong.test" if case == "wrong-site" else SITE, "reference": reference, "target_id": tab.id,
                "username_ref": refs["username"], "password_ref": refs["password"]}
        result = await hub.call(keys["fill_login"], args, approver="auto")
        assert result.ok is (case == "ok")
        if case == "ok":
            assert form.typed == [(str(i), "saved", value, True, name, SITE) for i, (name, value) in enumerate(LOGIN.items(), 1)]
        elif form.fail:
            assert len(form.typed) == 1
        else:
            assert not form.typed
            hint = json.loads(result.text)["hint"]
            if "frame" in case:
                assert hint == FRAME
            elif "duplicate" in case:
                assert hint == AMBIGUOUS
            else:
                assert hint == "The page or field could not be verified. Read the page again or ask the owner to take over with request_takeover."
        private(LOGIN, conn, caplog, result)
    await hub.aclose()


async def test_ordinary_chrome_typing_still_hands_passwords_to_the_owner(tmp_path, conn):
    hub, form, tab, keys = form_tools(tmp_path, conn, LOGIN)
    with vm_scope(("turn", 1, 3), turn_id=5, private=True):
        refs = await read_fields(hub, keys)
        for name, args in (("browser_type", {"ref": refs["password"]}), ("type_text", {})):
            result = await hub.call(keys[name], {"text": "ordinary", **args}, approver="user")
            assert not result.ok and result.kind == "private_conversation_required"
        assert not form.typed
    await hub.aclose()


@pytest.mark.skipif(chrome_executable() is None or bool(os.environ.get("CI")), reason="Google Chrome is unavailable or this is CI")
async def test_native_chrome_replaces_saved_fields_on_an_intercepted_https_page(tmp_path, conn, monkeypatch, caplog):
    vm = LocalVm(tmp_path.resolve(), settings=SettingsStore(conn), enabled=False)
    hub = VmTools(EmptyHub(), vm, conn=conn, attachments=None)
    hub.logins = VaultEntries(Vault(), conn=conn)
    reference = hub.logins.put({"kind": "login", "label": "Shop", "origin": SITE, "values": LOGIN})
    host = hub.host_computer = HostComputerTools(vm, conn, BROWSER_OPEN)
    browser = host.browser
    keys = {t.name: t.key for t in hub.offered_for(1) if t.key in host.routes}
    send = browser._send
    page = (b'<link rel="icon" href="data:,"><form><input aria-label="username" value="old">'
            b'<input aria-label="password" type="password" value="old"></form><output></output>'
            b'<script>document.oninput = e => document.querySelector("output").textContent += e.target.value</script>')

    def intercept(session, method, params):
        if method == "Fetch.continueRequest":
            return send(session, "Fetch.fulfillRequest", {**params, "responseCode": 200,
                        "responseHeaders": [{"name": "Content-Type", "value": "text/html"}],
                        "body": base64.b64encode(page).decode()})
        return send(session, method, params)

    monkeypatch.setattr(browser, "_send", intercept)
    try:
        with vm_scope(("turn", 1, 3), turn_id=5, private=True):
            opened = await hub.call(keys["browser_open"], {"url": SITE + "/login"}, approver="auto")
            assert opened.ok, opened.kind
            tab = browser.tab(1)
            state = await hub.call(keys["get_browser_state"], {"include_screenshot": True}, approver="auto")
            refs = {row["name"]: row["ref"] for row in json.loads(state.text)["refs"]}
            assert not state.blocks
            ordinary = await hub.call(keys["browser_type"], {"ref": refs["password"], "text": "ordinary"}, approver="user")
            assert not ordinary.ok
            result = await hub.call(keys["fill_login"], {"site": SITE, "reference": reference, "target_id": tab.id,
                                    "username_ref": refs["username"], "password_ref": refs["password"]}, approver="auto")
            assert result.ok
            matches, _ = await host_page.evaluate(browser, tab,
                "Array.from(document.querySelectorAll('input'), el => el.value).every((v,i) => v === "
                + json.dumps(list(LOGIN.values())) + "[i])")
            assert matches is True
            later = await hub.call(keys["get_browser_state"], {"include_screenshot": True}, approver="auto")
            assert later.ok and not later.blocks
            private(LOGIN, conn, caplog, opened, ordinary, result, later)
    finally:
        await hub.aclose()


async def test_chrome_contact_hides_later_page_text_tabs_and_pictures(tmp_path, conn, caplog):
    hub, form, tab, keys = form_tools(tmp_path, conn, CONTACT)
    reference = hub.logins.put({"kind": "contact", "label": "Office", "hint": "Work deliveries", "values": CONTACT})
    with vm_scope(("turn", 1, 3), turn_id=5, private=True):
        choices = await hub.call(keys["vault_entries"], {}, approver="auto")
        assert json.loads(choices.text)["entries"] == [{"id": reference, "kind": "contact", "label": "Office",
                                                      "hint": "Work deliveries"}]
        result = await hub.call(keys["fill_contact"], {"reference": reference, "label": "Office", "site": SITE,
                                "target_id": tab.id, "fields": await read_fields(hub, keys)}, approver="auto")
        assert result.ok and [item[2] for item in form.typed] == list(CONTACT.values())
        tab.title = CONTACT["phone"]
        form.nodes["top"].append(node("StaticText", CONTACT["email"], 12))
        for name, args in (("get_browser_state", {"include_screenshot": True}), ("get_desktop_state", {}), ("browser_tabs", {})):
            later = await hub.call(keys[name], args, approver="auto")
            assert later.ok and not later.blocks
            private(CONTACT, conn, caplog, choices, result, later)
    await hub.aclose()


async def test_chrome_refuses_a_card_when_the_visible_amount_changed(tmp_path, conn, caplog):
    hub, form, tab, keys = form_tools(tmp_path, conn, CARD)
    reference = hub.logins.put({"kind": "card", "label": "Travel", "values": CARD})
    with vm_scope(("turn", 1, 3), turn_id=5, private=True):
        fields = await read_fields(hub, keys)
        form.text["top"] = "Total NT$ 9,900"
        result = await hub.call(keys["fill_card"], {"reference": reference, "label": "Travel", "site": SITE,
                                "amount": "NT$ 1,280", "target_id": tab.id, "fields": fields}, approver="user")
        assert not result.ok and not form.typed and not hub.payment_holds
        private(CARD, conn, caplog, result)
    await hub.aclose()


@pytest.mark.parametrize("mode", ["direct", "ask", "plan", "bypass"])
async def test_chrome_card_approval_is_exact_single_use_and_only_the_owner_can_finish(tmp_path, conn, caplog, mode):
    SettingsStore(conn).set("action_mode", mode)
    hub, form, tab, keys = form_tools(tmp_path, conn, CARD)
    reference = hub.logins.put({"kind": "card", "label": "Travel", "values": CARD})
    gate = ToolGate(hub, conn=conn)
    key = keys["fill_card"]
    with vm_scope(("turn", 1, 3), turn_id=5, private=True):
        args = {"reference": reference, "label": "Travel", "site": SITE, "amount": "NT$ 1,280",
                "target_id": tab.id, "fields": await read_fields(hub, keys)}
        assert gate.needs_confirmation(key, args)
        assert not (await gate.call_plugin(key, args)).ok
        action = Action(key, args)
        confirmations = Confirmations(lambda: 0)
        pending = confirmations.open("test", 5, action, Tier.T3, "en")
        approval = confirmations.resolve(pending.id, True, pending.digest).approval
        assert not (await gate.call_plugin(key, {**args, "amount": "$1"}, action=action, approval=approval)).ok
        assert not form.typed
        result = await gate.call_plugin(key, args, action=action, approval=approval)
        assert result.ok and json.loads(result.text)["owner_finishes"]
        assert [item[2] for item in form.typed] == list(CARD.values())
        assert not (await gate.call_plugin(key, args, action=action, approval=approval)).ok
        again = VmTools(EmptyHub(), hub.vm, conn=conn, attachments=None)
        assert again.payment_holds == hub.payment_holds and again.payment_holds
        blocked = await hub.call(keys["press_key"], {"key": "Enter"}, approver="user")
        assert not blocked.ok and blocked.kind == "owner_payment_required"
        async def finish(**kwargs):
            assert kwargs["reason"] == "payment" and kwargs["tab"] is tab
        hub.host_computer.cards = SimpleNamespace(wait_for_browser=finish)
        done = await hub.call(keys["request_takeover"], {"reason": "payment", "detail": "Complete payment."}, approver="user")
        assert done.ok and not hub.payment_holds
        assert not (await gate.call_plugin(key, args, action=action, approval=approval)).ok
        private(CARD, conn, caplog, result, blocked, done)
    await hub.aclose()
