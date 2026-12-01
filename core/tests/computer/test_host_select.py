"""A drop-down list on a page in the app's own Chrome opens as a menu of the Computer panel: headless Chrome draws no popup."""

import asyncio
import json
import os
from types import SimpleNamespace

import httpx
import pytest

from raphael_core.agent.history import AgentHistory
from raphael_core.computer.host_browser import chrome_executable
from raphael_core.computer.host_computer import HostComputerTools
from raphael_core.computer.vm_tools import BROWSER_OPEN
from raphael_core.computer.host_view import (
    SELECT_CHOOSE,
    SELECT_GROUP,
    SELECT_LABEL_CHARS,
    SELECT_MENU,
    SELECT_OPTIONS,
    HostInputGate,
    select_menu,
)

from .test_host_viewer import Cdp, fake_tab, host_frames, host_viewer

MENU = {
    "options": [
        {"label": "This month", "group": "", "disabled": False},
        {"label": "Last month", "group": "", "disabled": False},
        {"label": "Next year", "group": "Later", "disabled": True},
    ],
    "selected": 0,
    "rect": {"x": 40, "y": 60, "width": 120, "height": 24},
}


class SelectCdp(Cdp):
    def __init__(self, browser, *, found=True, menu=MENU):
        super().__init__(browser)
        self.found, self.menu = found, menu
        self.chosen = []

    async def call(self, method, params=None, *, session=None):
        if method == "Runtime.evaluate" and params.get("objectGroup") == SELECT_GROUP:
            self.calls.append((method, params, session))
            return {"result": {"type": "object", "objectId": "select-1"} if self.found else
                    {"type": "object", "subtype": "null", "value": None}}
        if method == "Runtime.callFunctionOn":
            self.calls.append((method, params, session))
            if params["functionDeclaration"] == SELECT_MENU:
                return {"result": {"type": "object", "value": self.menu}}
            assert params["functionDeclaration"] == SELECT_CHOOSE and params["objectId"] == "select-1"
            self.chosen.append(params["arguments"][0]["value"])
            return {"result": {"type": "boolean", "value": True}}
        return await super().call(method, params, session=session)


@pytest.fixture
async def panel(tmp_path):
    viewer, browser = host_viewer(tmp_path)
    tab = fake_tab(browser, 1, 10)
    card = SimpleNamespace(id="request", turn_id=23, reason="sign_in", note="")
    viewer.handbacks = SimpleNamespace(
        browser_request=lambda member, conversation: (tab, card) if (member, conversation) == (1, 10) else (None, None),
        finish=lambda value: None,
    )
    try:
        yield viewer, browser, tab, card
    finally:
        await viewer.aclose()


async def owner_posts(viewer, tab, card, events):
    opened = await viewer.open({"member_id": 1, "conversation_id": 10})
    base = opened["url"].removesuffix("host.html")
    headers = {"Origin": viewer.origin}
    replies = []
    async with httpx.AsyncClient(trust_env=False, timeout=5) as client, host_frames(client, base) as lines:
        await anext(lines)
        assert (await viewer.control({"session": opened["session"], "takeover": card.id, "held": True}))["control"] == "owner"
        for event in events:
            replies.append(await client.post(base + "host-input", json={**event, "target": tab.id}, headers=headers))
    return replies


PRESS = {"type": "mousePressed", "x": 50, "y": 70, "button": "left", "buttons": 1, "count": 1}
RELEASE = {**PRESS, "type": "mouseReleased", "buttons": 0}


async def test_a_drop_down_the_owner_clicks_opens_as_the_panel_s_menu_and_takes_the_choice(panel):
    viewer, browser, tab, card = panel
    cdp = browser.cdp = SelectCdp(browser)

    press, release, pick, again = await owner_posts(viewer, tab, card, [
        PRESS, RELEASE, {"type": "select", "index": 1}, {"type": "select", "index": 1},
    ])

    assert press.status_code == 200 and press.json() == {"select": MENU}
    assert release.status_code == 204 and pick.status_code == 204
    assert not [call for call in cdp.calls if call[0] == "Input.dispatchMouseEvent"]
    assert cdp.chosen == [1]
    assert again.status_code == 403
    assert ("Runtime.releaseObjectGroup", {"objectGroup": SELECT_GROUP}, tab.session) in cdp.calls


async def test_a_click_beside_a_drop_down_reaches_the_page_as_before(panel):
    viewer, browser, tab, card = panel
    cdp = browser.cdp = SelectCdp(browser, found=False)

    press, release, pick = await owner_posts(viewer, tab, card, [PRESS, RELEASE, {"type": "select", "index": 0}])

    assert (press.status_code, release.status_code, pick.status_code) == (204, 204, 403)
    assert [call[1]["type"] for call in cdp.calls if call[0] == "Input.dispatchMouseEvent"] == ["mousePressed", "mouseReleased"]
    assert not cdp.chosen


@pytest.mark.parametrize("event", [
    {**PRESS, "button": "right"}, {**PRESS, "count": 2}, {**PRESS, "modifiers": 2},
])
async def test_only_a_plain_left_click_looks_for_a_drop_down(event):
    sent = []

    async def command(tab, method, params):
        sent.append(method)

    gate = HostInputGate(SimpleNamespace(command=command), object(), lambda: True)
    assert await gate.dispatch(event) is True
    assert sent == ["Input.dispatchMouseEvent"]


FORM = (b'<style>body{margin:0} select{position:absolute;left:20px;top:20px;width:160px;height:28px}'
        b' iframe{position:absolute;left:20px;top:100px;width:300px;height:120px;border:4px solid}</style>'
        b'<select id="range"><option>This month</option><option>Last month</option>'
        b'<optgroup label="Later" disabled><option>Next year</option></optgroup></select>'
        b'<iframe src="/frame"></iframe>'
        b'<script>window.changes = 0; range.addEventListener("change", () => window.changes++);</script>')
FRAMED = (b'<style>body{margin:0} select{position:absolute;left:30px;top:40px;width:120px;height:24px}</style>'
          b'<select id="size"><option>Small</option><option>Large</option></select>')


async def serve_form(reader, writer):
    try:
        try:
            request = await reader.readuntil(b"\r\n\r\n")
        except (asyncio.IncompleteReadError, ConnectionError):
            return
        content = FRAMED if request.split(b" ")[1] == b"/frame" else FORM
        writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: "
                     + str(len(content)).encode() + b"\r\nConnection: close\r\n\r\n" + content)
        await writer.drain()
    finally:
        writer.close()


@pytest.mark.skipif(chrome_executable() is None or bool(os.environ.get("CI")), reason="Google Chrome is unavailable or this is CI")
async def test_a_native_drop_down_in_real_headless_chrome_opens_as_a_menu_in_the_page_and_in_a_frame(tmp_path, conn):
    viewer, _ = host_viewer(tmp_path.resolve())
    tools = HostComputerTools(viewer.vm, conn, BROWSER_OPEN)
    browser = tools.browser
    turn_id = AgentHistory(conn).add(session_id="native-select", question="Choose last month", route="answer",
                                     prefix="", text="", status="running", source="app", member_id=0)
    site = await asyncio.start_server(serve_form, "127.0.0.1", 0)
    async with site:
        try:
            key = next(tool.key for tool in tools.offered(0) if tool.name == "browser_open")
            page = await tools.call(key, {"url": f"http://127.0.0.1:{site.sockets[0].getsockname()[1]}"}, member=0,
                                    scope=("turn", 0, 10), turn_id=turn_id, conversation_id=10, private=True,
                                    approver="auto", language="en", announce=None)
            assert page.ok, page.text
            tab = browser.tabs[json.loads(page.text)["tab_id"]]
            gate = HostInputGate(browser, tab, lambda: True)

            async def value(expression):
                return (await browser.command(tab, "Runtime.evaluate", {"expression": expression, "returnByValue": True}))["result"]["value"]

            for _ in range(50):
                if await value("Boolean(document.querySelector('iframe').contentDocument?.querySelector('#size'))"):
                    break
                await asyncio.sleep(0.1)
            menu = (await gate.dispatch({**PRESS, "x": 60, "y": 34}))["select"]
            assert [(option["label"], option["group"], option["disabled"]) for option in menu["options"]] == [
                ("This month", "", False), ("Last month", "", False), ("Next year", "Later", True)]
            assert menu["selected"] == 0 and (menu["rect"]["x"], menu["rect"]["y"]) == (20, 20)
            assert await gate.dispatch(RELEASE) is True
            assert await gate.dispatch({"type": "select", "index": 2}) is False
            assert await value("range.selectedIndex") == 0
            await gate.dispatch({**PRESS, "x": 60, "y": 34})
            assert await gate.dispatch({"type": "select", "index": 1}) is True
            assert await value("[range.value, window.changes]") == ["Last month", 1]

            framed = (await gate.dispatch({**PRESS, "x": 80, "y": 152}))["select"]
            assert [option["label"] for option in framed["options"]] == ["Small", "Large"]
            assert (framed["rect"]["x"], framed["rect"]["y"]) == (54, 144)
            assert await gate.dispatch({"type": "select", "index": 1}) is True
            assert await value("document.querySelector('iframe').contentDocument.querySelector('#size').value") == "Large"
        finally:
            await browser.aclose()


def test_what_a_page_says_its_options_are_is_bounded_and_checked():
    long = {**MENU, "options": [{"label": "x" * 1_000, "group": "g" * 1_000}] * (SELECT_OPTIONS + 50)}
    menu = select_menu(long)
    assert len(menu["options"]) == SELECT_OPTIONS
    assert {len(option["label"]) for option in menu["options"]} == {SELECT_LABEL_CHARS}
    assert {option["disabled"] for option in menu["options"]} == {False}
    for broken in (None, [], {**MENU, "rect": {"x": "1"}}, {**MENU, "selected": "0"},
                   {**MENU, "options": [{"label": 3, "group": ""}]}, {**MENU, "options": ["Last month"]}):
        assert select_menu(broken) is None
