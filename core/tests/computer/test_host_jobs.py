import json
from types import SimpleNamespace

import httpx
import pytest

from raphael_core.brain.settings import SettingsStore
from raphael_core.computer.host_computer import HostComputerTools
from raphael_core.computer.viewer import DesktopViewer
from raphael_core.computer.vm import LocalVm
from raphael_core.computer.vm_tools import BROWSER_OPEN

from .test_host_computer import host_call
from .test_host_viewer import Cdp, host_frames

LETTER = "Dear landlord, my new address is"


class Pages(Cdp):
    def __init__(self, browser):
        super().__init__(browser)
        self.socket = SimpleNamespace(port=12345)

    async def call(self, method, params=None, *, session=None):
        answer = await super().call(method, params, session=session)
        if method == "Page.createIsolatedWorld":
            return {"executionContextId": 1}
        if method == "Accessibility.getFullAXTree":
            return {"nodes": []}
        if method == "Runtime.evaluate":
            expression = params["expression"]
            if "innerText" in expression:
                return {"result": {"value": {"url": "about:blank", "title": session, "text": session}}}
            if "elementFromPoint" in expression:
                return {"result": {"value": {"name": "Message", "role": "Edit", "editable": True}}}
            return {"result": {"value": ""}}
        return answer

    def reached(self, method="Input.insertText"):
        return [session for called, _, session in self.calls if called == method]


class Member:
    def __init__(self, root, conn):
        vm = LocalVm(root.resolve(), settings=SettingsStore(conn))
        self.tools = HostComputerTools(vm, conn, BROWSER_OPEN)
        self.browser = self.tools.browser
        self.cdp = self.browser.cdp = Pages(self.browser)

    async def call(self, name, arguments=None, **job):
        result = await host_call(self.tools, name, arguments or {}, **job)
        return SimpleNamespace(ok=result.ok, kind=result.kind, data=json.loads(result.text) if result.ok else {})

    async def open(self, url="https://mail.example.test/write", **job):
        opened = await self.call("browser_open", {"url": url, "new_tab": True}, **job)
        assert opened.ok
        assert (await self.call("get_desktop_state", **job)).data["tab_id"] == opened.data["tab_id"]
        return self.browser.tabs[opened.data["tab_id"]]

    async def popup(self, opener, name="popup"):
        self.browser._event("Target.targetCreated", {"targetInfo": {
            "type": "page", "targetId": name, "openerId": opener.target, "title": name, "url": "about:blank"}}, None)
        await self.browser.wait_popups(1)
        return self.browser.selected(1)

    async def owner_looks_at(self, tab):
        viewer = DesktopViewer(self.tools.vm)
        viewer.host_browser = self.browser
        viewer.active_transport = lambda member, conversation: "host"
        try:
            opened = await viewer.open({"member_id": 1, "conversation_id": 3})
            base = opened["url"].removesuffix("host.html")
            async with httpx.AsyncClient(trust_env=False, timeout=5) as client, host_frames(client, base) as lines:
                await anext(lines)
                selected = await client.post(base + "host-browser", headers={"Origin": viewer.origin},
                                             json={"action": "select", "tab": tab.id})
                assert selected.status_code == 204
        finally:
            await viewer.aclose()


@pytest.fixture
async def member(tmp_path, conn):
    made = Member(tmp_path, conn)
    yield made
    await made.tools.aclose()


async def another_job_opens_its_page(member):
    return await member.open("https://forum.example.test/reply", task_id=8, turn_id=2)


async def the_owner_looks_at_another_tab(member):
    letter = member.browser.selected(1)
    other = await member.browser.new_tab(1, letter.workspace, 3)
    member.browser.select(letter)
    await member.owner_looks_at(other)
    return other


@pytest.mark.parametrize("meanwhile", [another_job_opens_its_page, the_owner_looks_at_another_tab])
@pytest.mark.parametrize("step", [
    ("type_text", {"text": LETTER}, "Input.insertText"), ("press_key", {"key": "Tab"}, "Input.dispatchKeyEvent"),
    ("scroll", {"x": 640, "y": 450, "direction": "down"}, "Input.dispatchMouseEvent"),
    ("click", {"x": 640, "y": 700}, "Input.dispatchMouseEvent"),
], ids=lambda step: step[0])
async def test_a_step_is_done_on_the_page_the_job_looked_at(member, meanwhile, step):
    letter = await member.open()
    other = await meanwhile(member)
    assert member.browser.selected(1) is other
    name, arguments, method = step
    assert (await member.call(name, arguments, approver="user")).ok
    assert set(member.cdp.reached(method)) == {letter.session}


async def test_a_read_follows_the_owner_to_the_tab_they_opened_and_the_next_step_goes_there(member):
    letter = await member.open()
    other = await the_owner_looks_at_another_tab(member)
    assert (await member.call("get_desktop_state")).data["tab_id"] == other.id
    assert (await member.call("type_text", {"text": LETTER})).ok
    assert member.cdp.reached() == [other.session]
    assert (await member.call("get_desktop_state", {"tab_id": letter.id})).ok
    assert (await member.call("get_desktop_state")).data["tab_id"] == letter.id


async def test_a_read_stays_with_the_job_when_another_job_opened_the_shown_tab(member):
    letter = await member.open()
    await another_job_opens_its_page(member)
    assert (await member.call("get_desktop_state")).data["tab_id"] == letter.id


async def test_a_page_the_job_opened_from_its_own_becomes_the_one_it_works_on(member):
    letter = await member.open()
    popup = await member.popup(letter)
    assert popup.opener is letter
    assert (await member.call("type_text", {"text": LETTER})).ok
    assert member.cdp.reached() == [popup.session]
    assert (await member.call("get_desktop_state", {"tab_id": letter.id})).ok
    assert (await member.call("type_text", {"text": LETTER})).ok
    assert member.cdp.reached() == [popup.session, letter.session]


async def test_a_step_for_a_page_that_closed_itself_is_not_done_on_the_one_below(member):
    letter = await member.open()
    popup = await member.popup(letter)
    assert (await member.call("get_desktop_state")).data["tab_id"] == popup.id
    member.browser._event("Target.targetDestroyed", {"targetId": popup.target}, None)
    assert member.browser.selected(1) is letter
    answer = await member.call("type_text", {"text": LETTER})
    assert answer.kind == "tab_closed" and answer.data["tab_id"] == letter.id
    assert member.cdp.reached() == []
    assert (await member.call("type_text", {"text": LETTER})).ok
    assert member.cdp.reached() == [letter.session]


async def test_a_page_opened_without_asking_for_a_new_tab_leaves_the_one_another_job_works_on(member):
    letter = await member.open()
    opened = await member.call("browser_open", {"url": "https://forum.example.test/reply"}, task_id=8, turn_id=2)
    assert opened.ok and opened.data["tab_id"] != letter.id
    again = await member.call("browser_open", {"url": "https://mail.example.test/sent"})
    assert again.data["tab_id"] == letter.id
    member.tools.finish_work(turn_id=1)
    later = await member.call("browser_open", {"url": "https://news.example.test"}, task_id=9, turn_id=3)
    assert later.data["tab_id"] not in (letter.id, opened.data["tab_id"])


@pytest.mark.parametrize("step", [("click", {"x": 640, "y": 700}), ("press_key", {"key": "Enter"})], ids=lambda step: step[0])
async def test_a_yes_is_not_spent_on_a_page_that_came_after_the_question(member, step):
    letter = await member.open()
    letter.document += 1
    answer = await member.call(*step, approver="user")
    assert not answer.ok and answer.kind == "browser_page_changed"
    assert member.cdp.reached("Input.dispatchMouseEvent") == member.cdp.reached("Input.dispatchKeyEvent") == []
    assert (await member.call("get_desktop_state")).ok
    assert (await member.call(*step, approver="user")).ok
