import asyncio
import json
from types import SimpleNamespace

import pytest

from agent.conftest import actions, client
from agent.test_gate import approval_for
from agent.test_permission_cards import chat, finished, typed, use
from agent.test_service import Rig
from background.test_run import Rig as Task
from raphael_core.agent.gate import ToolGate
from raphael_core.agent.permissions import PermissionCards
from raphael_core.agent.policy import Action
from raphael_core.agent.safety import ALLOW, ASK, DENY, PASS, SafetyGuard, SafetyRules
from raphael_core.brain.settings import SettingsStore
from raphael_core.computer import host_page, safety
from raphael_core.computer.host_computer import HostComputerTools
from raphael_core.computer.vm import LocalVm
from raphael_core.computer.vm_tools import BROWSER_OPEN, VmTools, vm_scope
from raphael_core.services.attachment_store import AttachmentStore

from .test_host_computer import add_tab
from .test_smooth_computer import key
from .test_vm import CatalogBridge, EmptyHub, desktop


@pytest.mark.parametrize("word", [
    "submit", "share", "upload", "remove", "discard", "uninstall", "提交", "分享", "公開", "上傳", "移除", "解除安裝",
    "公開する", "アップロード", "共有", "アンインストール",
])
def test_confirm_words_without_a_fixed_rule(word):
    step = dict(action="click", name=word, role="Button", declared_final=False)
    assert safety.confirm_by_name(word) and safety.judge(**step) == safety.CONFIRM
    assert safety.step_kinds(step) == set()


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
    ("click", {"x": 5, "y": 9}, "button", "Send", "mousePressed"),
    ("browser_click", {"x": 5, "y": 9}, "button", "傳送", "mousePressed"),
    ("press_key", {"key": "Enter"}, "textbox", "Message", "keyUp"),
])
async def test_page_send_waits_once_before_delivery(conn, page, client, actions, mode, name, arguments, role, label, delivery):
    page.settings.set("action_mode", mode)
    page.target.update(role=role, name=label)
    tool = page.tools[name]
    client.chats = [chat("", use(tool.alias_group + "__" + name, arguments)), finished("Done.")]
    cards = PermissionCards(conn)
    rig = Rig(conn, client, actions, plugins=page.hub, gate=page.gate, permissions=cards)
    try:
        asked = await typed(rig)
        assert asked["status"] == "confirm" and not page.inputs
        [card] = cards.store.for_turns([asked["turn_id"]])[asked["turn_id"]]
        assert page.rules.rules()[2].action in card.reason
        done = await rig.confirm(asked["confirm"]["id"])
        assert done["status"] == "done" and page.inputs.count(delivery) == 1
    finally:
        await rig.aclose()


@pytest.mark.parametrize("mode", ["ask", "plan", "direct", "bypass"])
@pytest.mark.parametrize("allowed", [False, True])
async def test_no_target_read_without_held_page_rules(page, mode, allowed, monkeypatch):
    page.settings.set("action_mode", mode)
    for rule in page.rules.rules():
        if rule.kind in ("send", "pay"):
            if allowed:
                page.rules.update(rule.id, verdict=ALLOW)
            else:
                assert page.rules.delete(rule.id)
    monkeypatch.setattr(page.browser, "tab", lambda *_: pytest.fail("unexpected target read"))
    for name, arguments in (("browser_click", {"ref": "r1"}), ("click", {"x": 1, "y": 2}), ("press_key", {"key": "Enter"})):
        result = await page.screen(name, **arguments)
        assert result.verdict == (ASK if mode in ("ask", "plan") else PASS.verdict)
        assert not result.rule


@pytest.mark.parametrize("role,label", [
    ("link", "產品發布"), ("link", "购买指南"), ("heading", "Send"), ("StaticText", "Send"),
    ("button", "Submit"), ("button", "Share"), ("button", "Remove"), ("button", "Delete"),
])
async def test_only_an_acting_page_control_matches_a_rule(page, role, label):
    page.target.update(role=role, name=label)
    for arguments in ({"ref": "r1"}, {"x": 2, "y": 3}):
        assert (await page.screen("browser_click", **arguments)).verdict == PASS.verdict


async def test_page_submit_message_payment_and_dialog(page):
    pay, _, send = page.rules.rules()
    page.target.update(role="Edit", name="Search", editable=True, submits=True, submitName="Submit")
    assert (await page.screen("press_key", key="Enter")).verdict == PASS.verdict
    page.target.update(name="Address", submitName="Send")
    assert (await page.screen("press_key", key="Enter")).verdict == PASS.verdict
    page.target.update(name="Comment", actions=["type"])
    assert (await page.screen("type_text", text="Ready")).verdict == PASS.verdict
    assert (await page.screen("type_text", text="Ready\n")).rule == send.action
    assert (await page.screen("browser_type", ref="r1", text="Ready\n")).rule == send.action
    page.target.update(name="Pay", role="button", actions=["click"], editable=False)
    assert (await page.screen("browser_click", ref="r1")).rule == pay.action
    assert (await page.screen("press_key", key="Space")).rule == pay.action
    page.tab.dialog = {"dialog_id": "d", "type": "confirm"}
    page.tab.dialog_text = "Send now?"
    assert (await page.screen("browser_dialog", action="dismiss", dialog_id="d")).verdict == PASS.verdict
    assert (await page.screen("browser_dialog", action="accept", dialog_id="d")).rule == send.action
    assert not page.inputs


@pytest.mark.parametrize("reason", ["sign_in", "payment"])
async def test_private_fields_still_reach_the_owner(page, reason):
    page.target.update(name="Card number", role="textbox", reason=reason)
    assert (await page.screen("click", x=1, y=2)).verdict == PASS.verdict
    async with page.browser.action_lock(page.tab):
        result = await host_page.viewport_action(page.browser, page.tab, "click", {"x": 1, "y": 2}, "user")
    assert result["owner_needed"] == reason and not page.inputs


async def test_only_input_in_a_message_box_can_type_a_send(page):
    assert (await page.screen("type_text", text="Ready\n")).verdict == PASS.verdict
    page.target.update(role="text", name="Message")
    assert (await page.screen("press_key", key="Enter")).verdict == PASS.verdict
    page.target.update(role="menuitem", name="Publish")
    assert (await page.screen("press_key", key="Enter")).rule == page.rules.rules()[2].action
    page.target.update(role="input", name="Pay", submits=True)
    assert (await page.screen("click", x=2, y=4)).rule == page.rules.rules()[0].action


@pytest.mark.parametrize("role,search", [("searchbox", False), ("Edit", True)])
async def test_searching_messages_does_not_send_one(page, role, search):
    page.target.update(role=role, name="Search message", editable=True, search=search)
    assert (await page.screen("press_key", key="Enter")).verdict == PASS.verdict


async def test_unreadable_page_releases_the_lock_without_a_rule(page, monkeypatch):
    async def unavailable(*args):
        assert page.tab.lock.locked()
        page.reads.append(True)
        await asyncio.Future()

    monkeypatch.setattr(host_page, "evaluate", unavailable)
    result = await page.screen("click", x=2, y=3)
    assert result.verdict == PASS.verdict and page.reads == [True] and not page.tab.lock.locked()
    assert (await page.screen("browser_click", ref="missing")).verdict == PASS.verdict


async def test_page_send_stops_in_a_routine_and_on_direct_dispatch(conn, page):
    send = page.rules.rules()[2]
    tool = page.tools["browser_click"]
    task = Task(conn, page, can_wait=False, gate=page.gate)
    task.run.from_routine = True
    result = await task.tool(tool.alias_group + "__" + tool.name, {"ref": "r1"}, "c1")
    assert result["kind"] == "not_made" and send.action in result["content"]
    [(name, kind, reason)] = task.run.denials
    assert name == tool.name and kind == "approval_required" and send.action in reason
    page.rules.update(send.id, verdict=DENY)
    result = await page.screen("browser_click", ref="r1")
    assert result.verdict == DENY and result.rule == send.action
    for action in (None, Action(tool.key, {"ref": "r1"})):
        blocked = await page.gate.call_plugin(tool.key, {"ref": "r1"}, action=action)
        assert not blocked.ok and blocked.kind == "forbidden" and send.action in blocked.text
    assert not page.inputs


async def test_direct_page_approval_only_covers_one_matching_click(page):
    tool = page.tools["click"]
    action = Action(tool.key, {"x": 3, "y": 4})
    approval = approval_for(action)
    with vm_scope(("turn", 0, 1), turn_id=1, private=True):
        async def click():
            return await page.gate.call_plugin(tool.key, action.args, action=action, approval=approval)

        assert (await click()).ok
        assert not (await click()).ok
        assert page.inputs == ["mousePressed", "mouseReleased"]


async def test_named_window_controls_stop_the_batch_before_delivery(desktop, tmp_path, conn):
    vm, target, _ = desktop

    class Driver(CatalogBridge):
        calls = []

        async def request(self, method, params=None):
            if method == "tools/call" and params["name"] == "get_window_state":
                self.calls.append((method, params))
                return {"structuredContent": {"elements": [
                    {"element_token": "s00000001:1", "role": "push button", "label": "Send"},
                    {"element_token": "s00000001:2", "role": "entry", "name": "Comment", "focused": True},
                ]}, "content": []}
            return await super().request(method, params)

    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=Driver)
    await hub.prepare()
    rules = SafetyRules(conn)
    gate = ToolGate(hub, conn=conn, safety=SafetyGuard(rules))
    window = {"pid": 1, "window_id": 1}
    click = {**window, "element_token": "s00000001:1"}
    try:
        state = await gate.call_plugin(key(hub, "get_window_state"), {**window, "tree_format": "elements"})
        assert state.ok
        before = len(Driver.calls)
        for name, args in (("click", click), ("press_key", {**window, "key": "Enter"})):
            result = await gate.screen_action(key(hub, name), args, language="en", ledger=None)
            assert result.verdict == ASK and result.rule == rules.rules()[2].action
        assert len(Driver.calls) == before
        first = {"name": "click", "arguments": window}
        result = await gate.call_plugin(key(hub, "run_steps"), {
            "steps": [first, {"name": "click", "arguments": click}, first],
            "observation": {"name": "get_window_state", "arguments": window},
        })
        assert not result.ok and result.kind == "approval_required"
        data = json.loads(result.text)
        assert data["completed_steps"] == 1 and data["failed_step"] == 2 and "by itself" in result.text
        assert rules.rules()[2].action in data["reason"]
        assert [args["name"] for method, args in Driver.calls[before:] if method == "tools/call"
                and args["name"] != "list_windows"] == ["click"]
        tab = {"target_id": "t", "tab_id": "a"}
        hub._observe_page(target, {**tab, "refs": [{"ref": "r", "role": "button", "name": "Send"}]})
        result = await gate.screen_action(key(hub, "browser_click"), {**tab, "ref": "r"}, language="en", ledger=None)
        assert result.verdict == ASK and result.rule == rules.rules()[2].action
        hub._observe_page(target, {**tab, "refs": []})
        result = await gate.screen_action(key(hub, "browser_click"), {**tab, "ref": "r"}, language="en", ledger=None)
        assert result.verdict == PASS.verdict
    finally:
        await hub.aclose()
