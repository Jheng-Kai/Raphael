import asyncio
import json
from types import SimpleNamespace

import pytest

from raphael_core.computer import host_page
from raphael_core.computer.host_browser import BrowserError, HostBrowser, Tab
from raphael_core.computer.host_computer import HostComputerTools


def node(role, name, backend):
    return {"ignored": False, "role": {"value": role}, "name": {"value": name}, "backendDOMNodeId": backend}


class FrameCdp:
    def __init__(self, *, remote=False, unreadable=False):
        self.reader = asyncio.get_running_loop().create_future()
        self.socket = SimpleNamespace(port=12345)
        self.main = {"id": "top", "url": "https://example.test/page"}
        self.child = {"id": "form-frame", "parentId": "top", "url": "https://example.test/form"}
        self.child_session = "child-session" if remote else "tab-session"
        if remote or unreadable:
            self.child["url"] = "https://frame.example.test/form?private=1"
        self.remote = remote
        self.unreadable = unreadable
        self.nodes = {"top": [node("Iframe", "", 33)], "form-frame": [node("combobox", "Colour", 4), node("button", "Preview", 5)]}
        self.text = {"top": "", "form-frame": "Drag the preview"}
        self.value = "red"
        self.calls = []
        self.stale_button = False
        self.private = ""

    async def call(self, method, params=None, *, session=None):
        self.calls.append((method, params, session))
        params = params or {}
        if method == "Page.getFrameTree":
            if session == "child-session":
                return {"frameTree": {"frame": self.child}}
            return {"frameTree": {"frame": self.main, **({} if self.remote else {"childFrames": [{"frame": self.child}]})}}
        if method == "Page.createIsolatedWorld":
            frame = params["frameId"]
            if frame == self.child["id"]:
                assert session == self.child_session
                if self.unreadable:
                    raise BrowserError("chrome_command_failed")
            else:
                assert frame == self.main["id"] and session == "tab-session"
            return {"executionContextId": 1 if frame == "top" else 2}
        if method == "Runtime.evaluate":
            frame = "top" if params["contextId"] == 1 else "form-frame"
            expression = params["expression"]
            value = True
            if "querySelectorAll" in expression:
                value = self.private if frame == "form-frame" else ""
            if "innerText" in expression:
                url = self.main["url"] if frame == "top" else self.child["url"]
                value = {"url": url, "title": "Example", "text": self.text[frame]}
                if frame == "form-frame" and self.value == "blue":
                    value["text"] += "\nBlue selected"
            if "elementFromPoint" in expression:
                value = {"name": "Preview", "role": "button"}
            return {"result": {"value": value}}
        if method == "Accessibility.getFullAXTree":
            frame = params.get("frameId", "top" if session == "tab-session" else "form-frame")
            assert session == ("tab-session" if frame == "top" else self.child_session)
            nodes = self.nodes[frame]
            if frame == "form-frame":
                nodes = [{**item, **({"value": {"value": self.value}} if item["backendDOMNodeId"] == 4 else {})} for item in nodes]
            return {"nodes": nodes}
        if method == "Accessibility.getPartialAXTree":
            return {"nodes": [item for nodes in self.nodes.values() for item in nodes if item["backendDOMNodeId"] == params["backendNodeId"]]}
        if method == "DOM.getFrameOwner":
            assert session == "tab-session" and params == {"frameId": "form-frame"}
            return {"backendNodeId": 33}
        if method == "DOM.describeNode":
            assert session == "tab-session" and params["backendNodeId"] == 33
            return {"node": {"frameId": "form-frame", "attributes": ["src", self.child["url"]]}}
        if method == "DOM.resolveNode":
            backend = params["backendNodeId"]
            assert params["executionContextId"] == (1 if backend == 33 else 2)
            assert session == ("tab-session" if backend == 33 else self.child_session)
            return {"object": {"objectId": str(backend)}}
        if method == "Runtime.callFunctionOn":
            backend = int(params["objectId"])
            assert session == ("tab-session" if backend == 33 else self.child_session)
            if params["functionDeclaration"] == host_page.FIELD_REASON:
                return {"result": {"value": ""}}
            args = [item["value"] for item in params["arguments"]]
            if backend == 4:
                assert args == ["select", "blue", False, False]
                self.value = args[1]
                return {"result": {"value": ""}}
            if backend == 33:
                point, = args
                return {"result": {"value": [point[0] + 120, point[1] + 230]}}
            if "selectNodeContents" in params["functionDeclaration"]:
                return {"result": {"value": [15, 25]}}
            if self.stale_button and backend == 5:
                self.nodes["form-frame"][-1] = node("button", "Preview", 6)
                return {"result": {"value": "browser_ref_changed"}}
            assert args[0] == "click"
            return {"result": {"value": ""}}
        return {}

    async def close(self):
        self.reader.cancel()


def rig(tmp_path, **options):
    browser = HostBrowser(tmp_path)
    tab = Tab("tab", "target", "tab-session", 1, tmp_path)
    browser.tabs[tab.id] = tab
    browser.select(tab)
    cdp = browser.cdp = FrameCdp(**options)
    if cdp.remote:
        browser._event("Target.attachedToTarget", {"sessionId": "child-session", "targetInfo": {
            "type": "iframe", "targetId": cdp.child["id"], "url": cdp.child["url"],
        }}, tab.session)
    return browser, tab, cdp


async def tool(browser, name, arguments):
    tools = SimpleNamespace(browser=browser, page_call=HostComputerTools.page_call, payment_tabs={})
    data, _, _, _ = await HostComputerTools.browser_call(tools, name, arguments, "auto", 1, (("turn", 1, 10), 42), 10, None)
    return data


@pytest.mark.parametrize("remote", [False, True], ids=["same-origin", "attached-cross-origin"])
async def test_frame_state_and_select_use_the_frames_own_context(tmp_path, remote):
    browser, tab, cdp = rig(tmp_path, remote=remote)
    try:
        state = await tool(browser, "get_browser_state", {})
        refs = {row["name"]: row for row in state["refs"] if row["frame"] == "form-frame"}
        assert set(refs) == {"Colour", "Preview"}
        assert "[Frame form-frame]\nDrag the preview" in state["page"]["text"]
        state = await tool(browser, "get_browser_state", {"query": "COMBOBOX colour"})
        select, = state["refs"]
        assert select["frame"] == "form-frame"
        assert (await tool(browser, "browser_select", {"ref": select["ref"], "value": "blue"}))["status"] == "delivered"
        state = await tool(browser, "get_browser_state", {"query": "colour"})
        assert state["refs"][0]["frame"] == "form-frame"
        assert "Blue selected" in state["page"]["text"]
        if remote:
            assert ("Target.setAutoAttach", {"autoAttach": True, "waitForDebuggerOnStart": False, "flatten": True,
                                             "filter": [{"type": "iframe"}]}, "child-session") in cdp.calls
    finally:
        await browser.aclose()


@pytest.mark.parametrize("tree_lists_frame", [True, False])
async def test_an_unreadable_cross_origin_frame_names_its_origin_once(tmp_path, tree_lists_frame):
    browser, tab, cdp = rig(tmp_path, unreadable=True)
    cdp.remote = not tree_lists_frame
    state, _ = await host_page.snapshot(browser, tab, {})
    assert state["page"]["text"].splitlines() == ["[Frame form-frame] Cannot read content from https://frame.example.test."]
    assert {row["frame"] for row in state["refs"]} == {"main"}


@pytest.mark.parametrize("navigation", ["child", "remote-child", "main"])
async def test_navigation_during_state_only_invalidates_the_main_document(tmp_path, monkeypatch, navigation):
    browser, tab, cdp = rig(tmp_path, remote=navigation == "remote-child")
    original_call = cdp.call

    async def call(method, params=None, *, session=None):
        if method == "Accessibility.getFullAXTree" and "frameId" not in params:
            frame = cdp.main if navigation == "main" else cdp.child
            browser._event("Page.frameNavigated", {"frame": {**frame, "url": frame["url"] + "?next=1"}},
                           tab.session if navigation == "main" else cdp.child_session)
        return await original_call(method, params, session=session)

    monkeypatch.setattr(cdp, "call", call)
    try:
        if navigation == "main":
            with pytest.raises(BrowserError, match="browser_page_changed"):
                await tool(browser, "get_browser_state", {})
        else:
            state = await tool(browser, "get_browser_state", {})
            assert state["page"]["url"] == cdp.main["url"]
            assert any(row["name"] == "Preview" for row in state["refs"])
    finally:
        await browser.aclose()


@pytest.mark.parametrize("full", [False, True], ids=["many-frames", "full-refs"])
async def test_state_bounds_frame_reads_and_notes_before_main_text_is_lost(tmp_path, monkeypatch, full):
    browser, tab, cdp = rig(tmp_path)
    cdp.text["top"] = "Main text survives " * 800
    if full:
        cdp.nodes["top"] = [node("button", "Top", 100 + index) for index in range(200)]
    frames = [{"id": f"frame-{index}", "parentId": "top",
               "url": f"https://{'a' * 63}.{'b' * 63}.{'c' * 63}.example.test"} for index in range(205)]
    original_call = cdp.call
    visits = []

    async def call(method, params=None, *, session=None):
        if method == "Page.getFrameTree":
            return {"frameTree": {"frame": cdp.main, "childFrames": [
                {"frame": cdp.child}, *({"frame": frame} for frame in frames),
            ]}}
        if method == "Page.createIsolatedWorld" and params["frameId"] != "top":
            visits.append(params["frameId"])
            if params["frameId"] != cdp.child["id"]:
                raise BrowserError("chrome_command_failed")
        return await original_call(method, params, session=session)

    monkeypatch.setattr(cdp, "call", call)
    state, _ = await host_page.snapshot(browser, tab, {})
    page = state["page"]["text"]
    assert len(set(visits)) == (0 if full else 20)
    assert len(page) <= 12000 and page.count("Main text survives") > 500
    assert sum(len(line) + 1 for line in page.splitlines() if line.startswith("[Frame ")) <= 2000
    if not full:
        assert "Cannot read content" in page and "Drag the preview" in page


async def test_a_page_whose_own_refs_fill_the_list_keeps_its_screenshot_and_click_retry(tmp_path, monkeypatch):
    browser, tab, cdp = rig(tmp_path)
    cdp.nodes["top"] = [node("Iframe", "", 33), node("button", "Save", 90),
                        *(node("link", f"Story {index}", 100 + index) for index in range(200))]
    original_call = cdp.call
    pressed = []

    async def call(method, params=None, *, session=None):
        if method == "Page.captureScreenshot":
            return {"data": "cGljdHVyZQ=="}
        if method == "DOM.resolveNode" and params["backendNodeId"] in (90, 91):
            return {"object": {"objectId": str(params["backendNodeId"])}}
        if method == "Runtime.callFunctionOn" and params["objectId"] in ("90", "91") and params["functionDeclaration"] != host_page.FIELD_REASON:
            pressed.append(params["objectId"])
            if params["objectId"] == "90":
                cdp.nodes["top"][1] = node("button", "Save", 91)
                return {"result": {"value": "browser_ref_changed"}}
            return {"result": {"value": ""}}
        return await original_call(method, params, session=session)

    monkeypatch.setattr(cdp, "call", call)
    state, blocks = await host_page.snapshot(browser, tab, {"include_screenshot": True})
    assert [block["data"] for block in blocks] == ["cGljdHVyZQ=="]
    ref = next(row["ref"] for row in state["refs"] if row["name"] == "Save")
    result, _ = await host_page.act(browser, tab, "browser_click", {"ref": ref}, "auto")
    assert pressed == ["90", "91"] and result["status"] == "delivered"


@pytest.mark.parametrize("remote", [False, True], ids=["frame-read", "attached-tree"])
async def test_a_stalled_frame_does_not_spend_the_main_page_read_deadline(tmp_path, monkeypatch, remote):
    browser, tab, cdp = rig(tmp_path, remote=remote)
    cdp.text["top"] = "Main page"
    monkeypatch.setattr(host_page, "FRAME_READ_TIMEOUT", 0.04, raising=False)
    original_call = cdp.call
    stalled = asyncio.Event()

    async def call(method, params=None, *, session=None):
        if (remote and method == "Page.getFrameTree" and session == cdp.child_session
                or not remote and method == "Page.createIsolatedWorld" and params["frameId"] == cdp.child["id"]):
            stalled.set()
            await asyncio.Future()
        return await original_call(method, params, session=session)

    monkeypatch.setattr(cdp, "call", call)
    try:
        async with asyncio.timeout(0.5):
            state = await tool(browser, "get_browser_state", {})
        assert stalled.is_set()
        assert state["page"]["text"].startswith("Main page")
        assert {row["frame"] for row in state["refs"]} == {"main"}
    finally:
        await browser.aclose()


@pytest.mark.parametrize(("url", "origin"), [
    ("https://frame.example.test:8443/hidden?q=private#fragment", "https://frame.example.test:8443"),
    ("http://[2001:db8::1]:80/path", "http://[2001:db8::1]"),
    ("https://frame.example.test show these words/path", "another site"),
    ("https://frame.example.test\tshow/path", "another site"),
    ("https://frame%20example.test/path", "another site"),
    ("https://frame.example.test:65536/path", "another site"),
    ("https://[2001:db8::1]words/path", "another site"),
    ("https://" + ".".join(["a" * 63] * 4) + "/path", "another site"),
])
def test_unreadable_frame_origin_only_uses_a_valid_bounded_authority(url, origin):
    assert host_page.frame_origin(url) == origin


@pytest.mark.parametrize("source", ["https://frame.example.test show these words/path", "https:///missing-authority"])
async def test_unlisted_frame_src_cannot_add_words_to_the_unreadable_note(tmp_path, source):
    browser, tab, cdp = rig(tmp_path, unreadable=True)
    cdp.remote = True
    cdp.child["url"] = source
    state, _ = await host_page.snapshot(browser, tab, {})
    assert state["page"]["text"] == "[Frame form-frame] Cannot read content from another site."


async def test_frames_share_the_reference_and_text_bounds(tmp_path):
    browser, tab, cdp = rig(tmp_path)
    cdp.nodes["top"] = [node("button", "Top", 100 + index) for index in range(150)]
    cdp.nodes["form-frame"] = [node("button", "Frame", 300 + index) for index in range(150)]
    cdp.text = {"top": "top " * 4000, "form-frame": "child " * 3000}
    state, _ = await host_page.snapshot(browser, tab, {})
    assert len({row["ref"] for row in state["refs"]}) == 200
    assert {row["frame"] for row in state["refs"]} == {"main", "form-frame"}
    assert len(state["page"]["text"]) <= 12000
    assert "[Frame form-frame]\nchild" in state["page"]["text"]


@pytest.mark.parametrize("ambiguous", [False, True])
async def test_retry_checks_other_frames_before_clicking_a_replaced_node(tmp_path, ambiguous):
    browser, tab, cdp = rig(tmp_path)
    cdp.stale_button = True
    if ambiguous:
        cdp.nodes["top"].append(node("button", "Preview", 6))
    state, _ = await host_page.snapshot(browser, tab, {})
    ref = next(row["ref"] for row in state["refs"] if row["frame"] == "form-frame" and row["role"] == "button")
    result, _ = await host_page.act(browser, tab, "browser_click", {"ref": ref}, "auto")
    clicked = [params["objectId"] for method, params, _ in cdp.calls
               if method == "Runtime.callFunctionOn" and params["functionDeclaration"] != host_page.FIELD_REASON]
    assert clicked == (["5"] if ambiguous else ["5", "6"])
    assert result["status"] == ("browser_ref_changed" if ambiguous else "delivered")


@pytest.mark.parametrize("remote", [False, True], ids=["same-origin", "attached-cross-origin"])
async def test_drag_from_a_frame_ref_uses_top_level_coordinates(tmp_path, remote):
    browser, tab, cdp = rig(tmp_path, remote=remote)
    state, _ = await host_page.snapshot(browser, tab, {})
    ref = next(row["ref"] for row in state["refs"] if row["frame"] == "form-frame" and row["role"] == "button")
    result = await host_page.drag(browser, tab, {"ref": ref, "to_x": 300, "to_y": 400, "steps": 1, "duration_ms": 0}, "auto")
    assert result["status"] == "delivered"
    press, = [params for method, params, _ in cdp.calls if method == "Input.dispatchMouseEvent" and params["type"] == "mousePressed"]
    assert (press["x"], press["y"]) == (135, 255)


async def test_an_attached_frame_uses_its_actual_parent_inside_another_session(tmp_path, monkeypatch):
    browser, tab, cdp = rig(tmp_path, remote=True)
    outer = {"id": "outer", "parentId": "top", "url": "https://outer.example.test/"}
    middle = {"id": "middle", "parentId": "outer", "url": "https://outer.example.test/nested"}
    cdp.child["parentId"] = "middle"
    tab.frame_sessions.clear()
    for frame, session, parent in ((outer, "outer-session", tab.session), (cdp.child, cdp.child_session, "outer-session")):
        browser._event("Target.attachedToTarget", {"sessionId": session, "targetInfo": {
            "type": "iframe", "targetId": frame["id"], "url": frame["url"],
        }}, parent)
    original_call = cdp.call

    async def call(method, params=None, *, session=None):
        if session == "outer-session" and method == "Page.getFrameTree":
            return {"frameTree": {"frame": outer, "childFrames": [{"frame": middle}]}}
        if session == "outer-session" and method == "Page.createIsolatedWorld":
            raise BrowserError("chrome_command_failed")
        return await original_call(method, params, session=session)

    monkeypatch.setattr(cdp, "call", call)
    try:
        state, _ = await host_page.snapshot(browser, tab, {})
        ref = next(row["ref"] for row in state["refs"] if row["name"] == "Preview")
        frame = tab.refs[ref][0].frame
        assert frame.parent.id == "middle" and frame.parent.session == "outer-session"
        assert frame.parent.parent.id == "outer"
    finally:
        await browser.aclose()


@pytest.mark.parametrize("endpoint", ["source", "destination"])
async def test_drag_frame_ref_checks_for_private_forms_at_either_end(tmp_path, endpoint):
    browser, tab, cdp = rig(tmp_path, remote=True)
    try:
        state, _ = await host_page.snapshot(browser, tab, {})
        ref = next(row["ref"] for row in state["refs"] if row["name"] == "Preview")
        cdp.private = "sign_in"
        points = {"ref": ref, "to_x": 300, "to_y": 400} if endpoint == "source" else {
            "from_x": 300, "from_y": 400, "destination_ref": ref,
        }
        result = await host_page.drag(browser, tab, {**points, "steps": 1, "duration_ms": 0}, "auto")
        assert result.get("owner_needed") == "sign_in"
        assert not any(method.startswith("Input.") for method, _, _ in cdp.calls)
    finally:
        await browser.aclose()


async def test_a_sign_in_inside_a_frame_is_handed_to_the_owner(tmp_path):
    browser, tab, cdp = rig(tmp_path)
    cdp.private = "sign_in"
    state, _ = await host_page.snapshot(browser, tab, {})
    assert state["owner_needed"] == "sign_in" and "refs" not in state


async def test_detaching_an_iframe_invalidates_its_refs_and_keeps_the_tab(tmp_path):
    browser, tab, cdp = rig(tmp_path, remote=True)
    state, _ = await host_page.snapshot(browser, tab, {})
    assert any(row["frame"] == "form-frame" for row in state["refs"])
    browser._event("Target.detachedFromTarget", {"sessionId": cdp.child_session, "targetId": cdp.child["id"]}, tab.session)
    assert browser.live(tab) and not tab.refs
    with pytest.raises(BrowserError, match="browser_ref_changed"):
        await browser.frame_command(tab, cdp.child_session, "Page.getFrameTree")
