import asyncio
from types import SimpleNamespace

import pytest

from agent.conftest import actions, client
from agent.test_permission_cards import chat, finished, typed, use
from agent.test_service import Rig
from raphael_core.agent.gate import ToolGate
from raphael_core.agent.permissions import PermissionCards
from raphael_core.agent.safety import ASK, PASS, SafetyGuard, SafetyRules
from raphael_core.brain.settings import SettingsStore
from raphael_core.computer import host_page
from raphael_core.computer.host_computer import HostComputerTools
from raphael_core.computer.vm import LocalVm
from raphael_core.computer.vm_tools import BROWSER_OPEN, VmTools

from .test_host_computer import add_tab
from .test_vm import EmptyHub


@pytest.fixture
async def page(conn, tmp_path, monkeypatch):
    settings = SettingsStore(conn)
    settings.set("action_mode", "bypass")
    vm = LocalVm(tmp_path, settings=settings)
    vm.enabled = False
    hub = VmTools(EmptyHub(), vm, attachments=None, conn=conn)
    host = hub.host_computer = HostComputerTools(vm, conn, BROWSER_OPEN)
    browser = host.browser
    browser.cdp = SimpleNamespace(reader=asyncio.get_running_loop().create_future())
    tab = add_tab(browser, "tab", 0, tmp_path)
    tools = {tool.name: tool for tool in host.offered(0)}
    rules = SafetyRules(conn)
    rules.ensure_seeded("en")
    gate = ToolGate(hub, conn=conn, safety=SafetyGuard(rules))
    target = {"role": "button", "name": "Send", "actions": ["click"]}
    tab.refs["r1"] = (7, target)
    reads, inputs = [], []

    async def evaluate(browser, current, expression):
        assert current is tab and tab.lock.locked()
        if host_page.INPUT_TARGET in expression:
            reads.append(expression)
            return target, 42
        return "", 42

    async def on_ref(browser, current, backend, function, *args, **kwargs):
        if function == host_page.ELEMENT_ACTION:
            inputs.append("click")

    async def command(current, method, params):
        if method.startswith("Input."):
            inputs.append(params.get("type", method))

    async def screen(name, **arguments):
        return await gate.screen_action(tools[name].key, arguments, language="en", ledger=None)

    monkeypatch.setattr(host_page, "evaluate", evaluate)
    monkeypatch.setattr(host_page, "on_ref", on_ref)
    monkeypatch.setattr(browser, "command", command)
    try:
        yield SimpleNamespace(settings=settings, hub=hub, browser=browser, tab=tab, tools=tools, target=target,
                              rules=rules, gate=gate, screen=screen, inputs=inputs, reads=reads)
    finally:
        browser.cdp = None
        await hub.aclose()


@pytest.mark.parametrize("mode", ["ask", "plan", "direct", "bypass"])
@pytest.mark.parametrize("name,arguments,role,label,delivery", [
    ("browser_click", {"ref": "r1"}, "button", "Send", "click"),
    ("browser_click", {"ref": "r1"}, "button", "傳送", "click"),
    ("browser_click", {"ref": "r1"}, "button", "보내기", "click"),
    ("click", {"x": 5, "y": 9}, "button", "Send", "mousePressed"),
    ("browser_click", {"x": 5, "y": 9}, "button", "傳送", "mousePressed"),
    ("press_key", {"key": "Enter"}, "textbox", "Message", "keyUp"),
])
async def test_a_page_control_the_member_asks_about_waits_once(conn, page, client, actions, mode, name, arguments, role, label, delivery):
    page.settings.set("action_mode", mode)
    page.target.update(role=role, name=label)
    tool = page.tools[name]
    arguments = {**arguments, "ask_first": "Send the finished mail"}
    client.chats = [chat("", use(tool.alias_group + "__" + name, arguments)), finished("Done.")]
    cards = PermissionCards(conn)
    rig = Rig(conn, client, actions, plugins=page.hub, gate=page.gate, permissions=cards)
    try:
        asked = await typed(rig)
        assert asked["status"] == "confirm" and not page.inputs
        [card] = cards.store.for_turns([asked["turn_id"]])[asked["turn_id"]]
        assert card.explain == "Send the finished mail"
        done = await rig.confirm(asked["confirm"]["id"])
        assert done["status"] == "done" and page.inputs.count(delivery) == 1
    finally:
        await rig.aclose()


@pytest.mark.parametrize("mode", ["ask", "plan", "direct", "bypass"])
async def test_a_control_is_never_judged_by_its_name(page, mode, monkeypatch):
    page.settings.set("action_mode", mode)
    monkeypatch.setattr(page.browser, "tab", lambda *_: pytest.fail("unexpected target read"))
    for name, arguments in (("browser_click", {"ref": "r1"}), ("click", {"x": 1, "y": 2}), ("press_key", {"key": "Enter"})):
        result = await page.screen(name, **arguments)
        assert result.verdict == (ASK if mode in ("ask", "plan") else PASS.verdict)
        assert not result.rule


@pytest.mark.parametrize("reason", ["sign_in", "payment"])
async def test_private_fields_still_reach_the_owner(page, reason):
    page.target.update(name="Card number", role="textbox", reason=reason)
    assert (await page.screen("click", x=1, y=2)).verdict == PASS.verdict
    async with page.browser.action_lock(page.tab):
        result = await host_page.viewport_action(page.browser, page.tab, "click", {"x": 1, "y": 2}, "user")
    assert result["owner_needed"] == reason and not page.inputs
