import json
from uuid import uuid4

import pytest

from raphael_core.brain.settings import SettingsStore
from raphael_core.computer import host_page
from raphael_core.computer.host_computer import HostComputerTools
from raphael_core.computer.host_view import Screencast
from raphael_core.computer.vm import LocalVm
from raphael_core.computer.vm_tools import BROWSER_OPEN
from raphael_core.services.attachment_store import AttachmentStore, attachment_access

from .test_host_computer import add_tab, host_call
from .test_host_page_blockers import downloads_placed, staged
from .test_host_page_frames import FrameCdp, node


class DownloadPage(FrameCdp):
    def __init__(self, clicked):
        super().__init__()
        self.nodes = {"top": [node("button", "Download statement", 1)], "form-frame": []}
        self.clicked = clicked

    async def call(self, method, params=None, *, session=None):
        if method == "DOM.resolveNode":
            return {"object": {"objectId": str(params["backendNodeId"])}}
        if method == "Runtime.callFunctionOn":
            if params["functionDeclaration"] == host_page.ELEMENT_ACTION:
                await self.clicked()
            return {"result": {"value": ""}}
        if method == "Target.attachToTarget":
            return {"sessionId": "session-" + params["targetId"]}
        if session == "session-popup":
            return {"frameTree": {"frame": {"id": "popup", "url": "about:blank"}}} if method == "Page.getFrameTree" else {}
        return await super().call(method, params, session=session)


async def in_the_page(browser):
    return "top"


async def in_a_hidden_frame(browser):
    browser._event("Page.frameAttached", {"frameId": "hidden", "parentFrameId": "top"}, "tab-session")
    browser._event("Page.frameStartedLoading", {"frameId": "hidden"}, "tab-session")
    return "hidden"


def new_tab_opens(browser):
    browser._event("Target.targetCreated", {"targetInfo": {
        "type": "page", "targetId": "popup", "openerId": "target-tab", "title": "", "url": "about:blank"}}, None)


async def in_a_new_tab_still_being_set_up(browser):
    new_tab_opens(browser)
    return "popup"


async def in_a_new_tab(browser):
    new_tab_opens(browser)
    await browser.wait_popups(1)
    assert [tab.main_frame for tab in browser.member_tabs(1)] == ["top", "popup"]
    return "popup"


class Statements:
    def __init__(self, tmp_path, conn, place=in_the_page):
        self.tools = HostComputerTools(LocalVm(tmp_path.resolve(), settings=SettingsStore(conn)), conn, BROWSER_OPEN,
                                       attachments=AttachmentStore(tmp_path / "data", conn))
        self.browser, self.place, self.asked = self.tools.browser, place, 0
        page = self.browser.cdp = DownloadPage(self.download)
        tab = add_tab(self.browser, "tab", 1, self.tools.folders(1)[0])
        tab.session, tab.url, tab.main_frame = "tab-session", page.main["url"], "top"
        tab.cast = Screencast(self.browser, tab)
        tab.frames.add("top")

    async def download(self):
        self.asked += 1
        guid, frame = str(uuid4()), await self.place(self.browser)
        staged(self.browser, guid, b"%PDF-1.7 statement")
        self.browser._event("Browser.downloadWillBegin", {
            "guid": guid, "frameId": frame, "url": f"https://files.example.test/{guid}",
            "suggestedFilename": f"statement-{self.asked}.pdf"}, None)
        self.browser._event("Browser.downloadProgress", {"guid": guid, "state": "completed"}, None)

    async def look(self, conversation):
        with attachment_access(conversation, 1):
            return json.loads((await host_call(self.tools, "get_browser_state", {"tab_id": "tab"})).text)

    async def ask_for_one(self, conversation):
        state = await self.look(conversation)
        with attachment_access(conversation, 1):
            pressed = json.loads((await host_call(self.tools, "browser_click", {"ref": state["refs"][0]["ref"], "tab_id": "tab"})).text)
        assert pressed["status"] == "delivered"
        await self.browser.wait_popups(1)
        await downloads_placed(self.browser)
        told = pressed.get("downloads", []) + (await self.look(conversation)).get("downloads", [])
        return [file["name"] for file in told if file["attached"]]


@pytest.mark.parametrize("place", [in_a_hidden_frame, in_a_new_tab_still_being_set_up, in_a_new_tab])
async def test_a_file_the_page_downloads_in_a_new_tab_or_a_hidden_frame_reaches_the_conversation(tmp_path, conn, place):
    statements = Statements(tmp_path, conn, place)
    try:
        assert await statements.ask_for_one("conversation:3") == ["statement-1.pdf"]
    finally:
        await statements.tools.aclose()


async def test_a_file_reaches_the_conversation_that_asked_when_the_tab_served_another_before(tmp_path, conn):
    statements = Statements(tmp_path, conn)
    try:
        assert await statements.ask_for_one("conversation:3") == ["statement-1.pdf"]
        assert await statements.ask_for_one("conversation:5") == ["statement-2.pdf"]
    finally:
        await statements.tools.aclose()


async def test_every_file_the_page_downloads_itself_reaches_its_one_conversation(tmp_path, conn):
    statements = Statements(tmp_path, conn)
    try:
        assert await statements.ask_for_one("conversation:3") == ["statement-1.pdf"]
        assert await statements.ask_for_one("conversation:3") == ["statement-2.pdf"]
        assert not list(statements.browser.staging.iterdir())
    finally:
        await statements.tools.aclose()


@pytest.mark.parametrize("state", ["completed", "canceled"])
async def test_a_failed_or_canceled_download_is_named_without_a_card(tmp_path, conn, monkeypatch, state):
    statements = Statements(tmp_path, conn)
    browser = statements.browser
    guid = str(uuid4())

    async def navigate(browser, tab, url):
        browser._event("Browser.downloadWillBegin", {"guid": guid, "frameId": "top", "suggestedFilename": "lost.pdf"}, None)
        browser._event("Browser.downloadProgress", {"guid": guid, "state": state}, None)
        return False

    monkeypatch.setattr(host_page, "navigate", navigate)
    try:
        with attachment_access("conversation:3", 1):
            result = await host_call(statements.tools, "browser_navigate", {"url": "https://files.example.test/report"})
        data = json.loads(result.text)
        assert data["status"] == "download_failed"
        file, = data["downloads"]
        assert not file["attached"] and "id" not in file and file["name"] == "lost.pdf"
        assert file["error"] == ("download_canceled" if state == "canceled" else "download_failed")
    finally:
        await statements.tools.aclose()


async def test_an_inflight_download_stays_with_its_request_after_another_action(tmp_path, conn, monkeypatch):
    from raphael_core.computer import host_downloads

    statements = Statements(tmp_path, conn)
    browser = statements.browser
    monkeypatch.setattr(host_downloads, "DOWNLOAD_WAIT", 0.01)
    guid = str(uuid4())

    async def navigate(browser, tab, url):
        browser._event("Browser.downloadWillBegin", {"guid": guid, "frameId": "top", "suggestedFilename": "first.pdf"}, None)
        return False

    monkeypatch.setattr(host_page, "navigate", navigate)
    try:
        with attachment_access("conversation:3", 1):
            result = await host_call(statements.tools, "browser_navigate", {"url": "https://files.example.test/report"})
        assert json.loads(result.text)["status"] == "download_started"
        assert await statements.ask_for_one("conversation:5") == ["statement-1.pdf"]
        staged(browser, guid, b"%PDF-1.7 first")
        browser._event("Browser.downloadProgress", {"guid": guid, "state": "completed"}, None)
        await downloads_placed(browser)
        assert "downloads" not in await statements.look("conversation:5")
        file, = (await statements.look("conversation:3"))["downloads"]
        assert file["name"] == "first.pdf" and file["attached"]
    finally:
        await statements.tools.aclose()


@pytest.mark.parametrize("canceled", [False, True])
async def test_a_late_room_task_download_belongs_to_the_task_turn_unless_stopped(tmp_path, conn, monkeypatch, canceled):
    from raphael_core.agent.history import AgentHistory
    from raphael_core.computer import host_downloads
    from raphael_core.computer.handback import HandbackCards

    history, notices = AgentHistory(conn), []
    with conn:
        room = conn.execute("INSERT INTO rooms(name,created) VALUES ('Finance',1)").lastrowid
    thread = conn.execute("SELECT id FROM room_threads WHERE room_id=?", (room,)).fetchone()[0]
    scope = f"room:{room}:{thread}"
    turn = history.add(session_id="room", question="Get the statement", route="answer", prefix="", text="",
                       status="done", member_id=1, scope="room", room_id=room, thread_id=thread)
    with conn:
        conn.execute("INSERT INTO worker_tasks(id, created_at_ms, state, session_id, turn_id, language, text, member_id) "
                     "VALUES(42, 1, 'running', 'room', ?, 'en', 'Get the statement', 1)", (turn,))
    statements = Statements(tmp_path, conn)
    statements.tools.cards = HandbackCards(conn, notify=lambda method, data: notices.append((method, data)))
    browser = statements.browser
    monkeypatch.setattr(host_downloads, "DOWNLOAD_WAIT", 0.01)
    guid = str(uuid4())

    async def navigate(browser, tab, url):
        browser._event("Browser.downloadWillBegin", {"guid": guid, "frameId": "top", "suggestedFilename": "room.pdf"}, None)
        return False

    monkeypatch.setattr(host_page, "navigate", navigate)
    try:
        with attachment_access(scope, turn):
            result = await host_call(statements.tools, "browser_navigate", {"url": "https://files.example.test/report"},
                                     task_id=42, turn_id=0)
        assert json.loads(result.text)["download_pending"]
        with conn:
            conn.execute("UPDATE worker_tasks SET state=? WHERE id=42", ("cancelled" if canceled else "done",))
        staged(browser, guid, b"%PDF-1.7 room")
        browser._event("Browser.downloadProgress", {"guid": guid, "state": "completed"}, None)
        await downloads_placed(browser)
        messages = history.messages([turn]).get(turn, [])
        if canceled:
            assert not messages and not notices
        else:
            assert notices == [("agent.turn", {"turn_id": turn, "member_id": 1})]
            message, = messages
            assert message["kind"] == "media"
            file = json.loads(message["text"])["attachment"]
            assert statements.tools.attachments.owned_path(file["id"], scope).read_bytes() == b"%PDF-1.7 room"
    finally:
        await statements.tools.aclose()


async def test_a_download_announced_after_a_second_click_keeps_its_original_turn(tmp_path, conn, monkeypatch):
    from raphael_core.computer import host_downloads

    statements = Statements(tmp_path, conn)
    browser = statements.browser
    url = "https://files.example.test/report"
    guid = str(uuid4())
    monkeypatch.setattr(host_downloads, "DOWNLOAD_WAIT", 0.01)

    async def navigate(browser, tab, url):
        return False

    monkeypatch.setattr(host_page, "navigate", navigate)
    try:
        with attachment_access("conversation:3", 1):
            result = await host_call(statements.tools, "browser_navigate", {"url": url})
        assert json.loads(result.text)["status"] == "download_started"
        first = browser.tabs["tab"].download_batch
        assert await statements.ask_for_one("conversation:5") == ["statement-1.pdf"]
        assert browser.tabs["tab"].download_batch is not first
        browser._event("Browser.downloadWillBegin", {
            "guid": guid, "frameId": "top", "url": url, "suggestedFilename": "first.pdf"}, None)
        assert browser.downloads[guid].batch is first
        staged(browser, guid, b"%PDF-1.7 first")
        browser._event("Browser.downloadProgress", {"guid": guid, "state": "completed"}, None)
        await downloads_placed(browser)
        assert "downloads" not in await statements.look("conversation:5")
        file, = (await statements.look("conversation:3"))["downloads"]
        assert file["name"] == "first.pdf" and file["attached"]
    finally:
        await statements.tools.aclose()
