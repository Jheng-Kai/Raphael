import asyncio
import json
from types import SimpleNamespace

import pytest

from raphael_core.brain.settings import SettingsStore
from raphael_core.computer import host_page
from raphael_core.computer.host_computer import HostComputerTools
from raphael_core.computer.vm import LocalVm
from raphael_core.computer.vm_tools import BROWSER_OPEN
from raphael_core.protocol import RpcError
from raphael_core.services.artifacts import delivered_payloads
from raphael_core.services.attachment_store import AttachmentStore, attachment_access

from .test_host_computer import add_tab, host_call
from .test_host_page_blockers import GUID, downloads_placed, staged

INTERNAL = (".raphael", "git", "hidden", "folder")


async def downloaded(tmp_path, conn, monkeypatch, name="report.txt", data=b"download contents", scope=None, switch=False):
    store = AttachmentStore(tmp_path / "data", conn if scope else None)
    tools = HostComputerTools(LocalVm(tmp_path, settings=SettingsStore(conn)), conn, BROWSER_OPEN, attachments=store)
    browser = tools.browser
    browser.download_to = None
    browser.cdp = SimpleNamespace(reader=asyncio.get_running_loop().create_future())
    project = (tmp_path / "project").resolve()
    tab = add_tab(browser, "tab", 1, project)
    tab.frames.add("frame")
    async def snapshot(browser, tab, arguments):
        return {"tab_id": tab.id}, []

    monkeypatch.setattr(host_page, "snapshot", snapshot)
    if scope:
        async def navigate(browser, tab, name, arguments, approver):
            return {"status": "download_started"}, []

        with monkeypatch.context() as initiate:
            initiate.setattr(HostComputerTools, "page_call", staticmethod(navigate))
            with attachment_access(scope, "source"):
                assert (await host_call(tools, "browser_navigate", {"url": "https://example.test/download"})).ok
        if switch:
            with attachment_access("conversation:2", "foreign"):
                assert (await host_call(tools, "get_browser_state", {})).ok
    staged(browser, GUID, data)
    browser._event("Browser.downloadWillBegin", {"guid": GUID, "frameId": "frame", "suggestedFilename": name,
                                                 "url": "https://example.test/download"}, None)
    browser._event("Browser.downloadProgress", {"guid": GUID, "state": "completed"}, None)
    await downloads_placed(browser)
    return tools, store, project


async def test_download_stays_in_the_conversation_that_started_it(tmp_path, conn, monkeypatch):
    tools, store, _ = await downloaded(tmp_path, conn, monkeypatch, scope="conversation:1", switch=True)
    with attachment_access("conversation:2", "foreign"):
        foreign = await host_call(tools, "get_browser_state", {})
    assert "downloads" not in json.loads(foreign.text)
    with attachment_access("conversation:1", "source"):
        result = await host_call(tools, "get_browser_state", {})
        file, = json.loads(result.text)["downloads"]
        assert store.owned_path(file["id"]).read_bytes() == b"download contents"
    with pytest.raises(RpcError, match="unavailable"):
        store.owned_path(file["id"], "conversation:2")


async def test_a_member_hears_once_of_a_download_that_arrived_late_and_can_attach_it_again_later(tmp_path, conn, monkeypatch):
    tools, store, project = await downloaded(tmp_path, conn, monkeypatch, scope="conversation:1")
    tools.folders = lambda member: [project, project / "team"]
    path = project / ".raphael" / "downloads" / "report.txt"
    with attachment_access("conversation:1", "source"):
        file, = await tools.attach_downloads([path])
        tools.browser.take_downloads(1, "conversation:1")
        tools.arrived[1, "conversation:1"] = [(path, file)]
        with attachment_access("conversation:2", "foreign"):
            assert "earlier_downloads" not in json.loads((await host_call(tools, "get_browser_state", {})).text)
        first = json.loads((await host_call(tools, "attach_file", {"path": str(path)})).text)
        assert first["earlier_downloads"] == [file] and "attachment" not in first
        assert not any(word in first["earlier_downloads_note"].lower() for word in INTERNAL)
        assert "earlier_downloads" not in json.loads((await host_call(tools, "get_browser_state", {})).text)
        again = json.loads((await host_call(tools, "attach_file", {"path": str(path)})).text)
    assert again["attachment"]["name"] == "report.txt" and store.owned_path(again["attachment"]["id"], "conversation:1")


async def test_a_download_comes_back_as_an_attached_file_with_no_path(tmp_path, conn, monkeypatch):
    tools, store, project = await downloaded(tmp_path, conn, monkeypatch)
    result = await host_call(tools, "get_browser_state", {})
    assert result.ok
    [file] = json.loads(result.text)["downloads"]
    assert file["name"] == "report.txt" and file["mime"] == "text/plain" and file["size"] == len(b"download contents")
    assert store.path(file["id"]).read_bytes() == b"download contents"
    assert (project / ".raphael" / "downloads" / "report.txt").read_bytes() == b"download contents"
    assert not any(word in result.text.lower() for word in INTERNAL)
    assert "downloads" not in json.loads((await host_call(tools, "get_browser_state", {})).text)


async def test_the_result_is_the_file_card_data_of_the_members_turn(tmp_path, conn, monkeypatch):
    tools, store, _ = await downloaded(tmp_path, conn, monkeypatch, "Plan.pdf", b"%PDF-1.4 plan")
    result = await host_call(tools, "get_browser_state", {})
    [payload] = delivered_payloads(result.text, store)
    assert payload["attachment"]["name"] == "Plan.pdf" and payload["attachment"]["mime"] == "application/pdf"
    assert store.path(payload["attachment"]["id"]).read_bytes() == b"%PDF-1.4 plan"
    assert payload["attachment"]["size"] == len(b"%PDF-1.4 plan")


def test_only_the_stores_own_files_become_cards(tmp_path):
    store = AttachmentStore(tmp_path)
    page = json.dumps({"page": {"text": '"downloads": [{"id": "a.txt"}]'}})
    assert list(delivered_payloads(page, store)) == []
    forged = json.dumps({"downloads": [{"id": "0" * 32 + ".txt", "name": "x.txt", "mime": "text/plain"}]})
    assert list(delivered_payloads(forged, store)) == []
    assert list(delivered_payloads("not json", store)) == []


async def test_what_the_member_is_told_about_a_started_download_has_no_path_or_git(tmp_path, conn, monkeypatch):
    tools, _, _ = await downloaded(tmp_path, conn, monkeypatch)

    async def started(browser, tab, url):
        return False

    monkeypatch.setattr(host_page, "navigate", started)
    data, _ = await tools.page_work(tools.browser, tools.browser.tab(1), "browser_open", {"url": "https://example.test/f"}, "user")
    assert data["status"] == "download_started"
    note = data["note"].lower()
    assert "attached" in note and not any(word in note for word in INTERNAL)
