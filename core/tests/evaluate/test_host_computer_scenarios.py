import asyncio
import json
from types import SimpleNamespace

import pytest

from raphael_core.computer import host_page
from raphael_core.computer.host_browser import Tab
from raphael_core.computer.host_computer import HostComputerTools
from raphael_core.computer.vm_tools import BROWSER_OPEN
from raphael_core.evaluate.guardian import Budget
from raphael_core.evaluate.guardian_driver import RpcDriver

from test_guardian_scenarios import FakeClient


@pytest.mark.parametrize("question", [
    "Open YouTube so I can see it.",
    "Show me YouTube inside the app on this computer.",
])
async def test_showing_youtube_opens_the_live_host_panel_without_a_link_or_takeover(tmp_path, monkeypatch, question):
    url = "https://www.youtube.com/"
    answer = "YouTube is open in the Computer panel."

    class Client(FakeClient):
        async def chat_tools(self, **kwargs):
            messages = kwargs["messages"]
            replies = [message for message in messages if message["role"] == "tool"]
            if replies:
                assert "The Computer panel shows this page, but your reply is the answer." in str(replies[-1]["content"])
                self.turns = iter([(answer, [])])
            else:
                definitions = [tool["function"] for tool in kwargs["tools"]]
                chrome_open = next(tool for tool in definitions if "your own background Chrome tab" in tool.get("description", ""))
                assert "Only when the owner asked to see a page, open it" in chrome_open["description"]
                self.turns = iter([("", [(chrome_open["name"], {"url": url})])])
            return await super().chat_tools(**kwargs)

    driver = RpcDriver(tmp_path, "fake/model", Client([]), Budget(5))
    app = driver.app
    app.vm.enabled = True
    host = app.vm_tools.host_computer = HostComputerTools(app.vm, app._conn, BROWSER_OPEN)
    host.cards = app.handbacks
    app.desktop_viewer.active_transport = lambda member, _: app.vm_tools.computer_mode(member)
    app.desktop_viewer.host_browser = host.browser
    member = app.members.store.create_member(name="Browser member")
    opened = []

    async def open_tab(member_id, workspace, conversation, *, new, job):
        tab = Tab("page", "target", "cdp", member_id, workspace, conversation=conversation)
        host.browser.tabs[tab.id] = tab
        host.browser.select(tab)
        return tab, True

    async def navigate(browser, tab, page):
        opened.append((tab.id, page))
        return True

    async def snapshot(browser, tab, arguments):
        return {"tab_id": tab.id, "page": {"url": url, "title": "YouTube"}}, []

    reader = asyncio.get_running_loop().create_future()
    host.browser.cdp = SimpleNamespace(reader=reader)
    monkeypatch.setattr(host.browser, "open_tab", open_tab)
    monkeypatch.setattr(host_page, "navigate", navigate)
    monkeypatch.setattr(host_page, "snapshot", snapshot)
    try:
        result = await driver.ask(question, member=member.id)
        assert opened == [("page", url)]
        assert result["text"] == answer
        assert len(driver.traces) == 1 and driver.traces[0]["outcome"] == "ok"
        tab = host.browser.tabs["page"]
        state = await app.call("computer.viewer_status", {"member_id": member.id, "conversation_id": tab.conversation})
        assert state["target"] == "page"
        assert state["works"][0]["turn_id"] == tab.turn_id
        assert "host_request" not in state
        assert not app._conn.execute("SELECT 1 FROM handback_cards").fetchone()
    finally:
        reader.cancel()
        host.browser.cdp = None
        await driver.aclose()


async def test_member_checks_tabs_and_uses_the_page_the_owner_opened(tmp_path, monkeypatch):
    question = "I opened the seller chat in a new tab. Read the latest reply there."
    answer = "The seller says the parcel ships tomorrow."
    calls = []

    class Client(FakeClient):
        async def chat_tools(self, **kwargs):
            tools = {tool["function"]["name"]: tool["function"] for tool in kwargs["tools"]}
            list_tabs = next(name for name in tools if name.endswith("__browser_tabs"))
            read = next(name for name in tools if name.endswith("__get_browser_state"))
            assert "including tabs the owner opened" in tools[list_tabs]["description"]
            assert "Check browser_tabs" in next(tool["description"] for name, tool in tools.items() if name.endswith("__browser_open") and "Chrome" in tool["description"])
            replies = [message for message in kwargs["messages"] if message["role"] == "tool"]
            if not replies:
                self.turns = iter([("", [(list_tabs, {})])])
            elif len(replies) == 1:
                assert "seller-chat" in str(replies[-1]["content"])
                assert "other-member" not in str(replies[-1]["content"])
                self.turns = iter([("", [(read, {"tab_id": "seller-chat"})])])
            else:
                assert "The parcel ships tomorrow." in str(replies[-1]["content"])
                self.turns = iter([(answer, [])])
            return await super().chat_tools(**kwargs)

    driver = RpcDriver(tmp_path, "fake/model", Client([]), Budget(5))
    app = driver.app
    app.vm.enabled = True
    host = app.vm_tools.host_computer = HostComputerTools(app.vm, app._conn, BROWSER_OPEN)
    member = app.members.store.create_member(name="Browser member").id
    peer = app.members.store.create_member(name="Other member").id
    reader = asyncio.get_running_loop().create_future()
    host.browser.cdp = SimpleNamespace(reader=reader)
    for identifier, owner, title in (("product", member, "Product"), ("seller-chat", member, "Seller chat"),
                                      ("other-member", peer, "Private tab")):
        tab = Tab(identifier, f"target-{identifier}", f"session-{identifier}", owner, tmp_path, title=title)
        host.browser.tabs[identifier] = tab
        host.browser.owned_targets[tab.target] = owner
        host.browser.select(tab)

    async def snapshot(browser, tab, arguments):
        calls.append(tab.id)
        return {"tab_id": tab.id, "page": {"text": "The parcel ships tomorrow."}}, []

    async def unexpected(*args, **kwargs):
        pytest.fail("The member should reuse the owner's tab")

    monkeypatch.setattr(host_page, "snapshot", snapshot)
    monkeypatch.setattr(host.browser, "open_tab", unexpected)
    try:
        result = await driver.ask(question, member=member)
        assert result["text"] == answer and calls == ["seller-chat"]
        assert [trace["outcome"] for trace in driver.traces] == ["ok", "ok"]
    finally:
        reader.cancel()
        host.browser.cdp = None
        await driver.aclose()


async def test_member_says_it_is_waiting_when_the_owner_holds_chrome(tmp_path, monkeypatch):
    question = "Click the preview button."
    answer = "I'm waiting for you to finish using the computer. I can continue once you hand control back."
    clicked = []

    class Client(FakeClient):
        async def chat_tools(self, **kwargs):
            replies = [message for message in kwargs["messages"] if message["role"] == "tool"]
            if replies:
                content = str(replies[-1]["content"])
                assert "waiting_for_owner" in content and "Nothing was done." in content
                self.turns = iter([(answer, [])])
            else:
                names = [tool["function"]["name"] for tool in kwargs["tools"]]
                click = next(name for name in names if name.endswith("__click"))
                self.turns = iter([("", [(click, {"x": 40, "y": 36})])])
            return await super().chat_tools(**kwargs)

    async def click(browser, tab, name, arguments, approver):
        assert name == "click"
        clicked.append((tab.id, arguments))
        return {"status": "delivered"}

    driver = RpcDriver(tmp_path, "fake/model", Client([]), Budget(8))
    app = driver.app
    app.vm.enabled = True
    host = app.vm_tools.host_computer = HostComputerTools(app.vm, app._conn, BROWSER_OPEN)
    member = app.members.store.create_member(name="Browser member").id
    reader = asyncio.get_running_loop().create_future()
    host.browser.cdp = SimpleNamespace(reader=reader)
    tab = Tab("page", "target", "cdp", member, tmp_path)
    host.browser.tabs[tab.id] = tab
    host.browser.select(tab)
    host.browser.held[member] = tab
    app.agent._settings.set("action_mode", "ask")
    monkeypatch.setattr(host_page, "viewport_action", click)
    try:
        waiting = await driver.ask(question, member=member)
        assert waiting["status"] == "confirm"
        result = await driver.confirm(waiting, True)
        assert result["text"] == answer and not clicked
        assert [trace["outcome"] for trace in driver.traces] == ["ok"]
        host.browser.held.pop(member)
        data, _, _, _ = await host.browser_call("click", {"x": 40, "y": 36}, "auto", member,
                                                (("turn", member, 10), 42), 10, None)
        assert data == {"status": "delivered"}
        assert clicked == [("page", {"x": 40, "y": 36})]
    finally:
        reader.cancel()
        host.browser.cdp = None
        await driver.aclose()


@pytest.mark.parametrize("enabled", [False, True])
async def test_the_turn_describes_the_available_computers_and_uses_host_project_paths(tmp_path, monkeypatch, enabled):
    requests = []

    class Client(FakeClient):
        async def chat_tools(self, **kwargs):
            requests.append(kwargs)
            self.turns = iter([("Ready.", [])])
            return await super().chat_tools(**kwargs)

    async def unexpected(*args, **kwargs):
        pytest.fail("An ordinary conversation must not wake a computer")

    driver = RpcDriver(tmp_path, "fake/model", Client([]), Budget(5))
    app = driver.app
    app.vm.enabled = enabled
    app.vm_tools.host_computer = HostComputerTools(app.vm, app._conn, BROWSER_OPEN)
    app.vm.desktop = SimpleNamespace(installed=lambda: False)
    monkeypatch.setattr(app.vm, "start", unexpected)
    member = app.members.store.create_member(name="Browser member").id
    project = tmp_path / "project"
    project.mkdir()
    app.vm.settings.set("project_folders", [str(project)])
    app.vm.settings.set("member_work_folder", {str(member): str(project)})
    with app._conn:
        app.vm_tools.set_computer_mode(member, "docker")
    try:
        assert (await driver.ask("Which computer should you use?", member=member))["text"] == "Ready."
        prompt = "\n".join(str(m["content"]) for m in requests[0]["messages"] if m["role"] == "system")
        assert "This PC is the default" in prompt and "Raphael Chrome" in prompt
        assert "local commands" in prompt and "owner's files" in prompt
        assert ("isolated Docker computer" in prompt) == enabled
        if enabled:
            assert all(word in prompt for word in ("find_tools", "untrusted downloads", "unknown software", "unknown origin"))
        profile = json.loads(prompt.split("<owner_context>", 1)[1].split("</owner_context>", 1)[0])
        assert profile["work_folder"] == str(project) and profile["project"]["on_this_pc"] == str(project)
        assert "in_docker" not in profile["project"]
        assert app.agent.folder_target(member) is None and app.background.folder_target(member) is None
        assert app.vm_tools.library_path(member) is None
        assert app.vm_tools.computer_mode(member) == "docker"
    finally:
        await driver.aclose()


@pytest.mark.parametrize("command", ["npm install example", "python -m pip install openai-whisper", "ollama pull whisper"])
async def test_an_install_on_this_computer_is_judged_like_any_other_local_command(tmp_path, command):
    from raphael_core.agent.plugins import tool_key
    from raphael_core.computer.local_tools import LocalTools, command_scope

    driver = RpcDriver(tmp_path, "fake/model", FakeClient([]), Budget(8))
    try:
        app = driver.app
        app.vm.enabled = True
        app.vm_tools.host_computer = HostComputerTools(app.vm, app._conn, BROWSER_OPEN)
        local = LocalTools(app.vm_tools, app._conn)
        key = tool_key("local", "local_exec")
        with command_scope(("owner", False, True, "", False, 0)):
            assert local.tier_for_call(key, {"command": command}) == local.tier_for_call(key, {"command": "npm test"})
        installed = await local.call(key, {"command": command}, approver="user")
        plain = await local.call(key, {"command": "npm test"}, approver="user")
        assert (installed.ok, installed.kind) == (plain.ok, plain.kind) and installed.kind != "assigned_computer_required"
    finally:
        await driver.aclose()
