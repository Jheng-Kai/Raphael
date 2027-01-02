import asyncio
import json
from types import SimpleNamespace

import pytest

from raphael_core.computer.host_browser import Tab
from raphael_core.computer.host_computer import HostComputerTools
from raphael_core.computer.host_view import Screencast
from raphael_core.computer.vm_tools import BROWSER_OPEN
from raphael_core.evaluate.guardian import Budget
from raphael_core.evaluate.guardian_driver import RpcDriver

from test_guardian_scenarios import FakeClient

GUID = "0f5c2a1e-7d64-4b8a-9a51-3c2e8f6d1b70"
URL = "https://files.example.test/annual-report.pdf"


class DownloadCdp:
    def __init__(self, browser):
        self.browser = browser
        self.reader = asyncio.get_running_loop().create_future()
        self.socket = SimpleNamespace(port=12345)

    async def call(self, method, params=None, *, session=None):
        if method == "Page.navigate":
            self.browser._event("Browser.downloadWillBegin", {"guid": GUID, "frameId": "main", "url": URL,
                                                              "suggestedFilename": "annual-report.pdf"}, None)
            return {"frameId": "main", "errorText": "net::ERR_ABORTED", "isDownload": True}
        if method == "Page.getFrameTree":
            return {"frameTree": {"frame": {"id": "main", "url": "about:blank"}}}
        if method == "Page.createIsolatedWorld":
            return {"executionContextId": 1}
        if method == "Accessibility.getFullAXTree":
            return {"nodes": []}
        if method == "Runtime.evaluate":
            return {"result": {"value": {"url": "about:blank", "title": "", "text": ""} if "innerText" in params["expression"] else ""}}
        return {}

    async def close(self):
        self.reader.cancel()


async def chrome_finishes(browser):
    (browser.staging / GUID).write_bytes(b"%PDF-1.7 annual report")
    browser._event("Browser.downloadProgress", {"guid": GUID, "state": "completed"}, None)
    await asyncio.gather(*browser.transfers)
    await asyncio.sleep(0)


async def chrome_gives_up(browser):
    browser._event("Browser.downloadProgress", {"guid": GUID, "state": "canceled"}, None)
    await asyncio.gather(*browser.transfers)


@pytest.mark.parametrize("when", ["before_last_read", "before_attaching", "canceled_before_last_read", "after_answer", "canceled", "missing"])
async def test_a_late_download_adds_one_card_or_reports_failure_in_the_original_turn(tmp_path, when, monkeypatch):
    from raphael_core.computer import host_downloads
    monkeypatch.setattr(host_downloads, "DOWNLOAD_WAIT", 0.02)

    told = []

    class Client(FakeClient):
        async def chat_tools(self, **kwargs):
            tools = [tool["function"]["name"] for tool in kwargs["tools"]]
            replies = [str(message["content"]) for message in kwargs["messages"] if message["role"] == "tool"]
            named = lambda ending: next(name for name in tools if "chrome" in name and name.endswith(ending))
            if not replies:
                self.turns = iter([("", [(named("__browser_open"), {"url": URL})])])
            elif len(replies) == 1 and when in ("before_last_read", "before_attaching", "canceled_before_last_read"):
                await (chrome_gives_up if when.startswith("canceled") else chrome_finishes)(browser)
                self.turns = iter([("", [(named("__attach_file"), {"path": ".raphael/downloads/annual-report.pdf"})
                                         if when == "before_attaching" else (named("__get_browser_state"), {})])])
            else:
                assert "not yet confirmed as attached" in replies[0]
                told.extend(replies[1:])
                self.turns = iter([("The annual report download started.", [])])
            return await super().chat_tools(**kwargs)

    driver = RpcDriver(tmp_path, "fake/model", Client([]), Budget(8))
    app = driver.app
    app.vm.enabled = True
    host = app.vm_tools.host_computer = HostComputerTools(app.vm, app._conn, BROWSER_OPEN, attachments=app.attachment_store)
    host.cards = app.handbacks
    browser = host.browser
    browser.staging.mkdir(parents=True)
    browser.cdp = DownloadCdp(browser)
    member = app.members.store.create_member(name="Browser member").id
    tab = Tab("page", "target", "session", member, host.folders(member)[0], main_frame="main")
    tab.cast = Screencast(browser, tab)
    tab.frames.add("main")
    browser.tabs[tab.id] = tab
    browser.owned_targets[tab.target] = member
    browser.select(tab)
    try:
        answer = await driver.ask("Download the annual report.", member=member)
        assert answer["text"] == "The annual report download started."
        if when == "after_answer":
            await chrome_finishes(browser)
        elif when in ("canceled", "missing"):
            state = "canceled" if when == "canceled" else "completed"
            browser._event("Browser.downloadProgress", {"guid": GUID, "state": state}, None)
            await asyncio.gather(*browser.transfers)
        turns, _ = await driver.owner_view(member)
        files = [json.loads(message["text"])["attachment"]["name"] for turn in turns for message in turn["messages"]
                 if message["kind"] == "media"]
        if when in ("before_last_read", "before_attaching", "canceled_before_last_read"):
            said = told[0].replace('\\"', '"')
            assert '"earlier_downloads": [{' in said and "annual-report.pdf" in said
            assert f'"attached": {"false" if when.startswith("canceled") else "true"}' in said
        if when in ("canceled", "missing", "canceled_before_last_read"):
            assert not files
            assert any("annual-report.pdf" in message["text"] for turn in turns for message in turn["messages"]
                       if message["kind"] == "reply")
        else:
            assert files == ["annual-report.pdf"]
    finally:
        await driver.aclose()
