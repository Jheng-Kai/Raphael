import asyncio
import logging
import re
from dataclasses import dataclass, field
from pathlib import Path

logger = logging.getLogger(__name__)
DOWNLOAD_WAIT = 0.75


@dataclass
class DownloadBatch:
    scope: str | None
    turn_id: int | None
    language: str
    task_id: int | None = None
    collecting: bool = True
    started: asyncio.Event = field(default_factory=asyncio.Event)
    pending: set = field(default_factory=set)
    ready: list = field(default_factory=list)

    async def wait(self, expected):
        try:
            async with asyncio.timeout(DOWNLOAD_WAIT):
                if expected:
                    await self.started.wait()
                while self.pending:
                    await asyncio.wait(self.pending)
        except TimeoutError:
            pass


@dataclass
class Download:
    member: int
    workspace: Path
    name: str
    batch: DownloadBatch | None
    finished: asyncio.Future


def filename(suggested):
    name = re.sub(r'[\x00-\x1f<>:"/\\|?*]', "_", suggested)[:180].strip(" .")
    if not name or re.fullmatch(r"(?i)(CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(?:\..*)?", name):
        return "download"
    return name


def begin(browser, params):
    guid, frame = params["guid"], params["frameId"]
    if guid in browser.downloads or not re.fullmatch(r"[0-9a-f-]{36}", guid):
        return
    tab = next((tab for tab in browser.tabs.values() if frame in tab.frames or frame == tab.target), None)
    if tab is not None:
        member, workspace, batch = tab.member, tab.workspace, tab.download_batch
        for index, (url, original) in enumerate(tab.pending_downloads):
            if params.get("url") == url:
                tab.pending_downloads.pop(index)
                batch = original
                break
    elif frame in browser.popup_downloads:
        member, workspace, batch = browser.popup_downloads[frame]
    else:
        return
    finished = asyncio.get_running_loop().create_future()
    browser.downloads[guid] = Download(member, workspace, filename(params["suggestedFilename"]), batch, finished)
    if batch is not None:
        batch.started.set()
        batch.pending.add(finished)


def finish(browser, guid, completed):
    download = browser.downloads.pop(guid, None)
    if download is None:
        return
    task = asyncio.create_task(_deliver(browser, guid, download, completed))
    browser.transfers[task] = download.member
    task.add_done_callback(browser.transfers.pop)


def disconnected(browser):
    for guid in list(browser.downloads):
        finish(browser, guid, False)
    browser.popup_downloads.clear()


async def _deliver(browser, guid, download, completed):
    batch, member = download.batch, download.member
    try:
        path = None
        if completed:
            try:
                workspace = browser.download_to(member) if browser.download_to else download.workspace
                path = await asyncio.to_thread(browser._place_download, guid, workspace, download.name)
            except (OSError, ValueError, RuntimeError):
                pass
        result = path or {"name": download.name, "attached": False,
                          "error": "download_failed" if completed else "download_canceled"}
        if batch is not None and batch.collecting:
            batch.ready.append(result)
        elif batch is not None and browser.late_download and await browser.late_download(member, batch, result):
            return
        else:
            browser.placed.setdefault((member, batch.scope if batch else None), []).append(result)
    except Exception as error:
        logger.warning("Chrome download could not be delivered (%s)", type(error).__name__)
    finally:
        if batch is not None:
            batch.pending.discard(download.finished)
        download.finished.set_result(None)
