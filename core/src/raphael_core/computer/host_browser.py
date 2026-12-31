# Adapted from milind-soni/OpenMausBot (Apache-2.0).

import asyncio
import errno
import json
import logging
import os
import platform
import plistlib
import re
import secrets
import shutil
import signal
import socket
import stat
import subprocess
import sys
import threading
import time
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit

import httpx

from ..messaging.channels.base import ChannelError
from ..messaging.channels.socket import GatewaySocket
from ..paths import owner_only_directory
from .host_desktop import DesktopChrome
from .host_jobs import JobTabs
from .host_view import Screencast

logger = logging.getLogger(__name__)
VIEWPORT = (1280, 900)
PAGE_CLOSE_GRACE = 0.6
ATTACH_IFRAMES = {"autoAttach": True, "waitForDebuggerOnStart": False, "flatten": True, "filter": [{"type": "iframe"}]}

FAVICON = """(async () => {
    const link = [...document.querySelectorAll('link[rel~="icon"]')].at(-1);
    const url = new URL(link?.href || "/favicon.ico", location.href);
    if (!["http:", "https:", "data:"].includes(url.protocol)) return "";
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.src = url.href;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 24;
    canvas.getContext("2d").drawImage(image, 0, 0, 24, 24);
    return canvas.toDataURL("image/png");
})()"""


class BrowserError(ValueError):
    pass


class ChromeProcessTree:
    def __init__(self, process):
        self.process = process
        self.job = None
        if os.name == "nt":
            from ..agent.cli.process import _WindowsJob
            self.job = _WindowsJob(process.pid)

    def empty(self):
        if self.job:
            return self.job.empty()
        try:
            os.killpg(self.process.pid, 0)
        except ProcessLookupError:
            return True
        return False

    async def close(self):
        try:
            async with asyncio.timeout(2):
                await self.process.wait()
                while not self.empty():
                    await asyncio.sleep(0.05)
        except TimeoutError:
            pass
        finally:
            if self.job:
                try:
                    if not self.job.empty():
                        self.job.terminate()
                        with suppress(TimeoutError):
                            async with asyncio.timeout(1):
                                while not self.job.empty():
                                    await asyncio.sleep(0.05)
                finally:
                    self.job.close()
            elif not self.empty():
                with suppress(ProcessLookupError):
                    os.killpg(self.process.pid, signal.SIGKILL)
        with suppress(TimeoutError):
            await asyncio.wait_for(self.process.wait(), 2)

    def detach(self):
        if self.job:
            self.job.release()


def process_alive(pid):
    if not isinstance(pid, int) or pid <= 0:
        return False
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        handle = kernel.OpenProcess(0x1000, False, pid)
        if not handle:
            return False
        try:
            code = wintypes.DWORD()
            return bool(kernel.GetExitCodeProcess(handle, ctypes.byref(code))) and code.value == 259
        finally:
            kernel.CloseHandle(handle)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


async def kill_process_tree(pid):
    if os.name == "nt":
        with suppress(OSError):
            killer = await asyncio.create_subprocess_exec(
                "taskkill.exe", "/PID", str(pid), "/T", "/F",
                creationflags=subprocess.CREATE_NO_WINDOW, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                await asyncio.wait_for(killer.wait(), 2)
            except TimeoutError:
                with suppress(ProcessLookupError):
                    killer.kill()
        return
    try:
        os.killpg(pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        with suppress(ProcessLookupError, PermissionError):
            os.kill(pid, signal.SIGKILL)


class LaunchedChrome:
    DETACHED = []

    def __init__(self, argv):
        self.popen = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                      stderr=subprocess.DEVNULL, start_new_session=True)

    @property
    def pid(self):
        return self.popen.pid

    @property
    def returncode(self):
        return self.popen.poll()

    async def wait(self):
        while (code := self.popen.poll()) is None:
            await asyncio.sleep(0.05)
        return code

    def kill(self):
        self.popen.kill()

    def detach(self):
        self.DETACHED.append(self.popen)


class AdoptedChrome:
    CLOSE_WAIT_S = 3

    def __init__(self, pid):
        self.pid = pid

    @property
    def returncode(self):
        return None if process_alive(self.pid) else 0

    async def wait(self):
        while process_alive(self.pid):
            await asyncio.sleep(0.05)
        return 0

    def kill(self):
        pass

    async def close(self):
        try:
            async with asyncio.timeout(self.CLOSE_WAIT_S):
                await self.wait()
        except TimeoutError:
            await kill_process_tree(self.pid)


def chrome_executable():
    if sys.platform == "win32":
        for variable in ("ProgramW6432", "ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"):
            if root := os.environ.get(variable):
                path = Path(root) / "Google/Chrome/Application/chrome.exe"
                if path.is_file():
                    return path
    elif sys.platform == "darwin":
        for root in (Path("/Applications"), Path.home() / "Applications"):
            path = root / "Google Chrome.app/Contents/MacOS/Google Chrome"
            if path.is_file():
                return path
    elif executable := shutil.which("google-chrome"):
        return Path(executable)
    return None


PERMISSIONS = (
    *(({"name": name}, "granted") for name in ("storage-access", "top-level-storage-access", "persistent-storage",
                                                "background-sync")),
    *(({"name": name}, "denied") for name in (
        "notifications", "geolocation", "camera", "microphone", "clipboard-read", "midi", "accelerometer", "gyroscope",
        "magnetometer", "ambient-light-sensor", "idle-detection", "local-network-access", "window-management",
        "display-capture", "nfc", "payment-handler")),
    ({"name": "midi", "sysex": True}, "denied"),
)
NO_PASSKEY = {"protocol": "ctap2", "ctap2Version": "ctap2_1", "transport": "internal", "hasResidentKey": True,
              "hasUserVerification": True, "isUserVerified": False, "automaticPresenceSimulation": True}
AUTH_PATTERNS = [{"urlPattern": "*", "resourceType": "Document", "requestStage": "Request"}]
AUTH_WAIT_S = 300
COOKIE_FIELDS = ("name", "value", "domain", "path", "secure", "httpOnly", "sameSite", "priority", "sourceScheme",
                 "sourcePort", "partitionKey")
SHOWN_RECORD = "raphael-shown-chrome.json"
AUTO_RECORD = "raphael-auto-certificates.json"
AUTO_ORIGINS = 64
AUTO_WAIT_S = 60
AUTO_WAIT_NO_PROMPT_S = 15
AUTO_SETTING = {"filters": [{}]}
DOWNLOADS = Path(".raphael") / "downloads"
IGNORE = "# Raphael's own files, such as members' downloads.\n*\n"
HANDLES = (hasattr(os, "O_NOFOLLOW") and hasattr(os, "O_DIRECTORY")
           and {os.open, os.mkdir, os.unlink} <= os.supports_dir_fd)
FOLDER = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
NEW_FILE = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0)


def place_by_handle(workspace, name, data):
    folders = [os.open(workspace, FOLDER)]
    try:
        for part in DOWNLOADS.parts:
            with suppress(FileExistsError):
                os.mkdir(part, dir_fd=folders[-1])
            folders.append(os.open(part, FOLDER, dir_fd=folders[-1]))
            if part == DOWNLOADS.parts[0]:
                try:
                    ignore = os.open(".gitignore", NEW_FILE, 0o644, dir_fd=folders[-1])
                except FileExistsError:
                    continue
                try:
                    with os.fdopen(ignore, "w", encoding="utf-8") as file:
                        file.write(IGNORE)
                except OSError:
                    with suppress(OSError):
                        os.unlink(".gitignore", dir_fd=folders[-1])
                    raise
        for index in range(1000):
            candidate = name if not index else f"{index}-{name}"
            try:
                output = os.open(candidate, NEW_FILE, 0o644, dir_fd=folders[-1])
            except FileExistsError:
                continue
            try:
                with os.fdopen(output, "wb") as file:
                    shutil.copyfileobj(data, file)
            except OSError:
                with suppress(OSError):
                    os.unlink(candidate, dir_fd=folders[-1])
                raise
            return workspace / DOWNLOADS / candidate
        return None
    finally:
        for folder in folders:
            os.close(folder)


def opened_path(descriptor):
    import ctypes
    import msvcrt
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.GetFinalPathNameByHandleW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_uint32, ctypes.c_uint32]
    kernel.GetFinalPathNameByHandleW.restype = ctypes.c_uint32
    buffer = ctypes.create_unicode_buffer(32768)
    length = kernel.GetFinalPathNameByHandleW(msvcrt.get_osfhandle(descriptor), buffer, len(buffer), 0)
    if not 0 < length < len(buffer):
        return None
    final = buffer.value
    return Path("\\\\" + final[8:] if final.startswith("\\\\?\\UNC\\") else final.removeprefix("\\\\?\\"))


PASS_THROUGH = (getattr(os, "O_SEARCH", 0) or getattr(os, "O_PATH", 0) or os.O_RDONLY) | FOLDER


def opened_without_links(path):
    folder = os.open(path.anchor, PASS_THROUGH)
    try:
        for part in path.parts[1:-1]:
            inner = os.open(part, PASS_THROUGH, dir_fd=folder)
            os.close(folder)
            folder = inner
        return os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
    finally:
        os.close(folder)


async def made_off_loop(make, *args):
    lock, state = threading.Lock(), {"made": None, "abandoned": False}

    def run():
        made = make(*args)
        with lock:
            state["made"] = made
            abandoned = state["abandoned"]
        if abandoned:
            shutil.rmtree(made.parent, ignore_errors=True)
        return made

    try:
        return await asyncio.shield(asyncio.ensure_future(asyncio.to_thread(run)))
    except asyncio.CancelledError:
        with lock:
            state["abandoned"] = True
            made = state["made"]
        if made is not None:
            shutil.rmtree(made.parent, ignore_errors=True)
        raise


def opened_in(file, folder):
    if os.name != "nt":
        return Path(os.path.realpath(file.name)).parent == folder
    final = opened_path(file.fileno())
    return final is not None and os.path.normcase(os.path.dirname(final)) == os.path.normcase(str(folder))


def created(path):
    if os.name != "nt":
        file = path.open("xb")
        made = os.fstat(file.fileno())

        def remove():
            with suppress(OSError):
                there = os.stat(path)
                if (there.st_dev, there.st_ino) == (made.st_dev, made.st_ino):
                    os.unlink(path)

        return file, remove
    import ctypes
    import msvcrt
    from ctypes import wintypes
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD,
                                   wintypes.DWORD, wintypes.HANDLE]
    kernel.CreateFileW.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.SetFileInformationByHandle.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    kernel.SetFileInformationByHandle.restype = wintypes.BOOL
    handle = kernel.CreateFileW(str(path), 0x40000000 | 0x00010000 | 0x80, 0x1, None, 1, 0x80, None)
    if handle is None or handle == ctypes.c_void_p(-1).value:
        error = ctypes.get_last_error()
        if error in (80, 183):
            raise FileExistsError(errno.EEXIST, os.strerror(errno.EEXIST), str(path))
        raise ctypes.WinError(error)

    class Disposition(ctypes.Structure):
        _fields_ = [("DeleteFile", wintypes.BOOLEAN)]

    def dispose(opened):
        kernel.SetFileInformationByHandle(opened, 4, ctypes.byref(Disposition(True)), ctypes.sizeof(Disposition))

    try:
        descriptor = msvcrt.open_osfhandle(handle, os.O_WRONLY | os.O_BINARY)
    except OSError:
        dispose(handle)
        kernel.CloseHandle(handle)
        raise
    try:
        file = os.fdopen(descriptor, "wb")
    except OSError:
        dispose(handle)
        os.close(descriptor)
        raise
    return file, lambda: dispose(msvcrt.get_osfhandle(file.fileno()))


def create_in(folder, name, write):
    try:
        file, remove = created(folder / name)
    except FileExistsError:
        return False
    with file:
        if not opened_in(file, folder):
            remove()
            return None
        try:
            write(file)
            file.flush()
        except OSError:
            remove()
            raise
    return True


def place_by_path(workspace, name, data):
    folder = workspace / DOWNLOADS
    for part in (folder.parent, folder):
        if part.is_symlink() or part.is_junction():
            return None
        part.mkdir(exist_ok=True)
        if part.resolve() != part:
            return None
    if create_in(folder.parent, ".gitignore", lambda file: file.write(IGNORE.encode())) is None:
        return None
    for index in range(1000):
        candidate = name if not index else f"{index}-{name}"
        placed = create_in(folder, candidate, lambda file: shutil.copyfileobj(data, file))
        if placed is None:
            return None
        if placed:
            return folder / candidate
    return None


def headless_chrome(shown=False):
    return not shown and sys.platform == "darwin" and os.environ.get("RAPHAEL_MAC_HEADED") != "1"


def mac_chrome_version(executable):
    try:
        with open(Path(executable).parents[1] / "Info.plist", "rb") as file:
            version = plistlib.load(file).get("CFBundleShortVersionString", "")
    except (OSError, IndexError, ValueError, plistlib.InvalidFileException):
        return ""
    return version if isinstance(version, str) and re.fullmatch(r"\d+(?:\.\d+){1,3}", version) else ""


def mac_user_agent(version):
    return (f"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) "
            f"Chrome/{version.split('.')[0]}.0.0.0 Safari/537.36")


def mac_user_agent_metadata(version):
    major = version.split(".")[0]
    return {
        "brands": [{"brand": "Google Chrome", "version": major}, {"brand": "Chromium", "version": major},
                   {"brand": "Not_A Brand", "version": "24"}],
        "fullVersionList": [{"brand": "Google Chrome", "version": version}, {"brand": "Chromium", "version": version},
                            {"brand": "Not_A Brand", "version": "24.0.0.0"}],
        "fullVersion": version, "platform": "macOS", "platformVersion": "",
        "architecture": "arm" if platform.machine() == "arm64" else "x86", "model": "", "mobile": False,
        "bitness": "64", "wow64": False,
    }


def mac_screen():
    try:
        import ctypes

        class Rect(ctypes.Structure):
            _fields_ = [(name, ctypes.c_double) for name in ("x", "y", "width", "height")]

        graphics = ctypes.CDLL("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")
        graphics.CGMainDisplayID.restype = ctypes.c_uint32
        graphics.CGDisplayBounds.argtypes = [ctypes.c_uint32]
        graphics.CGDisplayBounds.restype = Rect
        bounds = graphics.CGDisplayBounds(graphics.CGMainDisplayID())
        size = round(bounds.width), round(bounds.height)
    except (OSError, AttributeError, ValueError):
        size = (0, 0)
    return size if 1280 <= size[0] <= 8192 and 960 <= size[1] <= 8192 else (1512, 982)


def window_arguments(mac_version, screen=(1512, 982), shown=False):
    if shown:
        return []
    if headless_chrome():
        return ["--headless=new", f"--screen-info={{0,0 {screen[0]}x{screen[1]}}}",
                *([f"--user-agent={mac_user_agent(mac_version)}"] if mac_version else [])]
    return ["--window-position=-32000,-32000"]


def dialog_message(message):
    if len(message) <= 2000:
        return {"message": message}
    return {"message": f"{message[:1000]}\n…\n{message[-1000:]}", "omitted": len(message) - 2000}


def startup_pages(startup_url, shown=False):
    return [startup_url] if headless_chrome(shown) else [startup_url, "about:blank"]


def page_url(value):
    try:
        url = urlsplit(value)
        if value == "about:blank" or (url.scheme in ("http", "https") and url.hostname and not url.username
                                      and not url.password and not any(ord(char) < 32 for char in value)):
            return value
    except ValueError:
        pass
    raise BrowserError("browser_url")


def auto_wait_s():
    return AUTO_WAIT_S if sys.platform == "darwin" else min(AUTO_WAIT_S, AUTO_WAIT_NO_PROMPT_S)


def certificate_origin(url):
    try:
        parts = urlsplit(url)
        host, port = parts.hostname, parts.port
    except ValueError:
        return None
    if parts.scheme != "https" or not host or parts.username or parts.password or any(ord(char) < 32 for char in url):
        return None
    return f"https://{f'[{host}]' if ':' in host else host.lower()}:{port or 443}"


def write_auto_select(profile, origins):
    file = Path(profile) / "Default" / "Preferences"
    try:
        preferences = json.loads(file.read_text(encoding="utf-8")) if file.exists() else {}
    except (OSError, ValueError):
        return False
    if not isinstance(preferences, dict):
        return False
    settings = preferences.get("profile")
    settings = settings.get("content_settings") if isinstance(settings, dict) else None
    settings = settings.get("exceptions") if isinstance(settings, dict) else None
    before = settings.get("auto_select_certificate") if isinstance(settings, dict) else None
    before = before if isinstance(before, dict) else {}
    stamp = str(int((time.time() + 11644473600) * 1_000_000))
    wanted = {}
    for origin in origins:
        pattern = f"{origin},*"
        kept = before.get(pattern)
        wanted[pattern] = kept if isinstance(kept, dict) and kept.get("setting") == AUTO_SETTING else {
            "last_modified": stamp, "setting": AUTO_SETTING}
    if wanted == before:
        return True
    target = preferences
    for key in ("profile", "content_settings", "exceptions"):
        if not isinstance(target.get(key), dict):
            target[key] = {}
        target = target[key]
    if wanted:
        target["auto_select_certificate"] = wanted
    else:
        target.pop("auto_select_certificate", None)
    temporary = file.with_name(file.name + ".raphael")
    try:
        file.parent.mkdir(parents=True, exist_ok=True)
        temporary.write_text(json.dumps(preferences, separators=(",", ":")), encoding="utf-8")
        os.replace(temporary, file)
    except OSError:
        logger.warning("Raphael's Chrome could not be told which certificate to choose", exc_info=True)
        with suppress(OSError):
            temporary.unlink()
        return False
    return True


def member_window(shown):
    if sys.platform == "darwin" and not headless_chrome(shown):
        return {"left": -32000, "top": -32000, "width": VIEWPORT[0], "height": VIEWPORT[1], "windowState": "minimized"}
    return {"left": -32000, "top": -32000} if os.name != "nt" or shown else {}


class DevTools:
    def __init__(self, socket, event):
        self.socket, self.event = socket, event
        self.sequence = 0
        self.pending = {}
        self.reader = asyncio.create_task(self.read())

    async def read(self):
        try:
            while True:
                message = await self.socket.recv()
                if reply := self.pending.get(message.get("id")):
                    if not reply.done():
                        reply.set_result(message)
                elif "method" in message:
                    self.event(message["method"], message.get("params", {}), message.get("sessionId"))
        except (OSError, EOFError, ChannelError, ValueError):
            pass
        finally:
            for reply in self.pending.values():
                if not reply.done():
                    reply.set_result({"error": {}})
            self.event("Browser.disconnected", {}, None)

    async def call(self, method, params=None, *, session=None):
        if self.reader.done():
            raise BrowserError("chrome_disconnected")
        self.sequence += 1
        identifier = self.sequence
        reply = self.pending[identifier] = asyncio.get_running_loop().create_future()
        try:
            async with asyncio.timeout(25):
                await self.socket.send({"id": identifier, "method": method, "params": params or {},
                                        **({"sessionId": session} if session else {})})
                result = await reply
        finally:
            self.pending.pop(identifier, None)
        if "error" in result:
            raise BrowserError("chrome_command_failed")
        return result.get("result", {})

    async def close(self):
        self.reader.cancel()
        await asyncio.gather(self.reader, return_exceptions=True)
        with suppress(OSError):
            await self.socket.__aexit__(None, None, None)


@dataclass(frozen=True)
class FrameSession:
    session: str
    parent: str
    url: str


@dataclass
class Tab:
    id: str
    target: str
    session: str
    member: int
    workspace: Path
    refs: dict = field(default_factory=dict)
    vault_private: bool = False
    frames: set = field(default_factory=set)
    frame_sessions: dict[str, FrameSession] = field(default_factory=dict)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock, repr=False)
    conversation: int | None = None
    turn_id: int | None = None
    work: tuple | None = None
    download_scopes: set = field(default_factory=set, repr=False)
    download_requests: dict = field(default_factory=dict, repr=False)
    download_action: tuple | None = field(default=None, repr=False)
    finished: bool = False
    disconnected: bool = False
    cast: Screencast | None = field(default=None, repr=False)
    closed: asyncio.Event = field(default_factory=asyncio.Event, repr=False)
    view_id: str = ""
    opener: "Tab | None" = field(default=None, repr=False)
    title: str = ""
    url: str = "about:blank"
    favicon: str = ""
    ready: bool = True
    requested: str = ""
    main_frame: str = ""
    viewport: tuple = (0, 0)
    document: int = 0
    dialog: dict | None = None
    dialog_text: str | None = ""
    dialog_opened: asyncio.Event = field(default_factory=asyncio.Event, repr=False)
    dialog_session: str | None = None
    auth: dict | None = None
    auth_request: str | None = field(default=None, repr=False)
    auth_opened: asyncio.Event = field(default_factory=asyncio.Event, repr=False)
    auth_timer: "asyncio.Task | None" = field(default=None, repr=False)
    chooser: dict | None = None
    chooser_node: int | None = field(default=None, repr=False)
    drag: dict | None = field(default=None, repr=False)
    close_lock: asyncio.Lock = field(default_factory=asyncio.Lock, repr=False)

    @property
    def view(self):
        return self.view_id or self.id


class HostBrowser:
    SWAP_WAIT_S = 15

    def __init__(self, profile):
        self.profile = Path(profile)
        self.staging = self.profile / "downloads"
        self.lock = asyncio.Lock()
        self.process = self.cdp = None
        self.process_tree = None
        self.tabs, self.downloads = {}, {}
        self.download_to = None
        self.owned_targets = {}
        self.closing_sessions = {}
        self.startup_url = None
        self.mac_version = ""
        self.shown = False
        self.shown_since = 0.0
        self.signing_in = {}
        self.current = {}
        self.jobs = JobTabs()
        self.owner_closed = {}
        self.owner_closed_current = {}
        self.transfers = {}
        self.placed = {}
        self.held = {}
        self.handback = {}
        self.acknowledgements = set()
        self.background = set()
        self.popups = {}
        self.icons = {}
        self.changed = asyncio.Event()

    def notify_view(self):
        self.changed.set()
        self.changed = asyncio.Event()

    def member_tabs(self, member):
        return [tab for tab in self.tabs.values() if tab.member == member and tab.ready]

    def selected(self, member):
        return self.tabs.get(self.current.get(member))

    def job_tab(self, member, job, *, reads):
        shown, seen = self.selected(member), self.jobs.seen.get(job)
        if seen is None or reads and self.jobs.picked_since(seen, shown):
            return shown
        return self.tabs.get(seen.tab, shown if reads else None)

    def lost_tab(self, member, job, *, reads):
        seen = self.jobs.seen.get(job)
        if seen is None:
            return member in self.owner_closed_current
        return seen.tab not in self.tabs and (not reads or self.owner_closed.get(seen.tab) == member)

    @asynccontextmanager
    async def action_lock(self, tab):
        try:
            async with asyncio.timeout(2):
                await tab.lock.acquire()
        except TimeoutError:
            raise BrowserError("browser_tab_busy") from None
        try:
            if not self.live(tab):
                raise BrowserError("browser_tab_changed")
            yield
        finally:
            tab.lock.release()

    def live(self, tab):
        return self.cdp is not None and not self.cdp.reader.done() and self.tabs.get(tab.id) is tab

    @staticmethod
    def lineage(tab):
        while tab is not None:
            yield tab
            tab = tab.opener

    def related_tabs(self, first, second):
        return any(tab is first for tab in self.lineage(second)) or any(tab is second for tab in self.lineage(first))

    def handback_tab(self, tab):
        selected = self.selected(tab.member)
        if selected is not None and self.related_tabs(tab, selected):
            return selected
        return next((item for item in self.lineage(tab) if self.live(item)), None)

    def member_blocked(self, tab):
        handback = self.handback.get(tab.member)
        return self.held.get(tab.member) is tab or (handback is not None and self.related_tabs(tab, handback))

    def _forget_tab(self, tab):
        self.tabs.pop(tab.id, None)
        tab.frame_sessions.clear()
        tab.closed.set()
        if tab.auth_timer is not None:
            tab.auth_timer.cancel()
        if task := self.icons.pop(tab.id, None):
            task.cancel()
        if tab.cast is not None:
            tab.cast.close()
        if self.current.get(tab.member) == tab.id:
            self.current.pop(tab.member)
            previous = next((item for item in self.lineage(tab.opener) if self.tabs.get(item.id) is item),
                            next(iter(reversed(self.member_tabs(tab.member))), None))
            if previous is not None:
                self.select(previous)
        if self.held.get(tab.member) is tab:
            self.held[tab.member] = self.selected(tab.member)
        self.notify_view()

    def busy(self, member):
        if member in self.transfers.values():
            return True
        if self.cdp is None or self.cdp.reader.done():
            return False
        return (any(tab.member == member for tab in self.tabs.values())
                or any(owner == member for owner, _, _, _ in self.downloads.values()))

    def checked_url(self, url):
        checked = page_url(url)
        try:
            if urlsplit(checked).port != self.cdp.socket.port:
                return checked
        except ValueError:
            pass
        raise BrowserError("browser_url")

    async def _connect(self, endpoint=None):
        try:
            port, path = endpoint or (self.profile / "DevToolsActivePort").read_text(encoding="ascii").splitlines()
            if not 0 < int(port) < 65536 or not re.fullmatch(r"/devtools/browser/[0-9a-f-]{36}", path):
                return None
            socket = GatewaySocket("127.0.0.1", port=int(port), path=path, tls=False, message_limit=24_000_000)
            await socket.__aenter__()
        except (OSError, EOFError, ValueError, ChannelError, TimeoutError):
            return None
        return DevTools(socket, self._event)

    async def _connect_started(self, client, port):
        try:
            version = await client.get(f"http://127.0.0.1:{port}/json/version")
            version.raise_for_status()
            path = urlsplit(version.json()["webSocketDebuggerUrl"]).path
        except (httpx.HTTPError, ValueError, KeyError, TypeError):
            return None
        cdp = await self._connect((port, path))
        if cdp is None:
            return None
        accepted = False
        try:
            listing = await cdp.call("Target.getTargets")
            if any(info["url"] == self.startup_url for info in listing["targetInfos"]):
                (self.profile / "DevToolsActivePort").write_text(f"{port}\n{path}\n", encoding="ascii")
                accepted = True
                return cdp
        except (BrowserError, OSError):
            pass
        finally:
            if not accepted:
                await cdp.close()
        return None

    @staticmethod
    async def _startup_page(reader, writer):
        try:
            async with asyncio.timeout(2):
                await reader.readuntil(b"\r\n\r\n")
            writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            await writer.drain()
        except (OSError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
            pass
        finally:
            writer.close()
            with suppress(OSError):
                await writer.wait_closed()

    async def start(self):
        if self.cdp is not None and not self.cdp.reader.done():
            return False
        if self.cdp is not None and not await self._detach():
            await self._stop()
        executable = chrome_executable()
        if executable is None:
            raise BrowserError("chrome_missing")
        if self.profile.is_symlink() or self.staging.is_symlink():
            raise BrowserError("chrome_profile")
        owner_only_directory(self.profile)
        self.staging.mkdir(exist_ok=True)
        shutil.rmtree(self.profile / "uploads", ignore_errors=True)
        preferences = self.profile / "Default" / "Preferences"
        if not preferences.exists() and not preferences.parent.exists():
            preferences.parent.mkdir()
            preferences.write_text(json.dumps({"download": {"default_directory": str(self.staging),
                                                              "prompt_for_download": False}}), encoding="utf-8")
        if not self.shown and await self._adopt_shown():
            return False
        if (previous := await self._connect()) is not None:
            self.cdp = previous
            await self._stop()
            async with asyncio.timeout(5):
                while (previous := await self._connect()) is not None:
                    await previous.close()
                    await asyncio.sleep(0.1)
        write_auto_select(self.profile, self._auto_record()["origins"])
        marker = await asyncio.start_server(self._startup_page, "127.0.0.1", 0)
        try:
            self.startup_url = f"http://127.0.0.1:{marker.sockets[0].getsockname()[1]}/{secrets.token_hex(16)}"
            with socket.socket() as listener:
                listener.bind(("127.0.0.1", 0))
                port = listener.getsockname()[1]
            argv = [
                str(executable), f"--user-data-dir={self.profile}", "--remote-debugging-address=127.0.0.1",
                f"--remote-debugging-port={port}", "--no-first-run", "--no-default-browser-check",
                "--disable-background-mode", "--disable-background-networking", "--disable-session-crashed-bubble",
                "--window-size=1280,900", "--disable-backgrounding-occluded-windows",
                "--disable-renderer-backgrounding", "--disable-background-timer-throttling",
            ]
            pages = startup_pages(self.startup_url, self.shown)
            headless = headless_chrome(self.shown)
            self.mac_version = mac_chrome_version(executable) if headless else ""
            if os.name == "nt":
                self.process = DesktopChrome([*argv, *pages], visible=self.shown)
            elif self.shown:
                self.process = LaunchedChrome([*argv, *window_arguments(self.mac_version, None, True), *pages])
            else:
                screen = mac_screen() if headless else None
                self.process = await asyncio.create_subprocess_exec(
                    *argv, *window_arguments(self.mac_version, screen, self.shown), *pages, stdin=asyncio.subprocess.DEVNULL,
                    stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL, start_new_session=True)
            self.process_tree = ChromeProcessTree(self.process)
            if isinstance(self.process, DesktopChrome):
                self.process.resume()
            async with asyncio.timeout(20), httpx.AsyncClient(trust_env=False, timeout=1) as client:
                while self.cdp is None:
                    if self.process.returncode is not None:
                        raise BrowserError("chrome_start_failed")
                    self.cdp = await self._connect_started(client, port)
                    if self.cdp is None:
                        await asyncio.sleep(0.15)
            await self._configure_chrome()
            await self.cdp.call("Target.setDiscoverTargets", {"discover": True, "filter": [{"type": "page"}]})
            if self.shown:
                self.shown_since = time.time()
                self._write_shown_record()
            return True
        except BaseException:
            await self._stop()
            raise
        finally:
            marker.close()
            await marker.wait_closed()

    async def _configure_chrome(self):
        await self.cdp.call("Browser.setDownloadBehavior",
                            {"behavior": "allowAndName", "downloadPath": str(self.staging), "eventsEnabled": True})
        await asyncio.gather(*(self.cdp.call("Browser.setPermission", {"permission": permission, "setting": setting})
                               for permission, setting in PERMISSIONS), return_exceptions=True)

    def _write_shown_record(self):
        socket = getattr(self.cdp, "socket", None)
        record = {"version": 1, "pid": getattr(self.process, "pid", None), "port": getattr(socket, "port", None),
                  "path": getattr(socket, "path", ""), "started": self.shown_since or time.time()}
        if not isinstance(record["pid"], int) or not isinstance(record["port"], int):
            return False
        file = self.profile / SHOWN_RECORD
        temporary = file.with_name(file.name + ".tmp")
        try:
            temporary.write_text(json.dumps(record), encoding="ascii")
            os.replace(temporary, file)
        except OSError:
            logger.warning("Raphael's Chrome could not note that it is shown", exc_info=True)
            with suppress(OSError):
                temporary.unlink()
            return False
        return True

    def _shown_record(self):
        try:
            record = json.loads((self.profile / SHOWN_RECORD).read_text(encoding="ascii"))
        except (OSError, ValueError):
            return None
        if (not isinstance(record, dict) or record.get("version") != 1
                or not all(isinstance(record.get(key), int) and not isinstance(record.get(key), bool)
                           for key in ("pid", "port")) or not 0 < record["port"] < 65536
                or not isinstance(record.get("path"), str) or not isinstance(record.get("started"), (int, float))):
            return None
        return record

    def _forget_shown_record(self):
        with suppress(OSError):
            (self.profile / SHOWN_RECORD).unlink()

    def _auto_record(self):
        try:
            record = json.loads((self.profile / AUTO_RECORD).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            record = None
        if not isinstance(record, dict) or record.get("version") != 1:
            record = {}
        origins = record.get("origins")
        origins = [origin for origin in origins if isinstance(origin, str) and certificate_origin(origin) == origin
                   ] if isinstance(origins, list) else []
        return {"version": 1, "origins": list(dict.fromkeys(origins))[-AUTO_ORIGINS:], "told": record.get("told") is True}

    def _save_auto_record(self, record):
        file = self.profile / AUTO_RECORD
        temporary = file.with_name(file.name + ".tmp")
        try:
            temporary.write_text(json.dumps(record), encoding="utf-8")
            os.replace(temporary, file)
        except OSError:
            logger.warning("Raphael's Chrome could not note which certificates it chooses", exc_info=True)
            with suppress(OSError):
                temporary.unlink()

    def _remember_auto(self, origin):
        record = self._auto_record()
        record["origins"] = [item for item in record["origins"] if item != origin] + [origin]
        self._save_auto_record({**record, "origins": record["origins"][-AUTO_ORIGINS:]})

    def _forget_auto(self, origin):
        record = self._auto_record()
        if origin in record["origins"]:
            self._save_auto_record({**record, "origins": [item for item in record["origins"] if item != origin]})

    def _tell_keychain(self):
        record = self._auto_record()
        if sys.platform != "darwin" or record["told"]:
            return False
        self._save_auto_record({**record, "told": True})
        return True

    async def _adopt_shown(self):
        record = self._shown_record()
        cdp = None
        if record is not None and process_alive(record["pid"]):
            valid = re.fullmatch(r"/devtools/browser/[0-9a-f-]{36}", record["path"])
            cdp = await self._connect((record["port"], record["path"]) if valid else None)
        if cdp is None:
            self._forget_shown_record()
            return False
        self.cdp, self.process, self.process_tree = cdp, AdoptedChrome(record["pid"]), None
        self.shown, self.shown_since = True, float(record["started"])
        try:
            await self._configure_chrome()
            await self._keep_one_blank_page(cdp)
            await cdp.call("Target.setDiscoverTargets", {"discover": True, "filter": [{"type": "page"}]})
        except (BrowserError, OSError, TimeoutError):
            await self._stop()
            return False
        except BaseException:
            self.cdp = self.process = None
            self.shown = False
            with suppress(TimeoutError):
                async with asyncio.timeout(0.5):
                    await cdp.close()
            raise
        return True

    async def _keep_one_blank_page(self, cdp):
        listing = await cdp.call("Target.getTargets")
        pages = {info["targetId"]: info for info in listing["targetInfos"] if info["type"] == "page"}
        keep = next((target for target, info in pages.items() if info["url"] == "about:blank"), None)
        if keep is None:
            keep = (await cdp.call("Target.createTarget", {"url": "about:blank", "newWindow": True, "background": True,
                                                           **member_window(True)}))["targetId"]
        await self._close_pages(cdp, set(pages) - {keep})
        with suppress(BrowserError):
            await self._window_of(cdp, keep, self._tucked_bounds())

    async def _detach(self):
        cdp, process, tree = self.cdp, self.process, self.process_tree
        if not (self.shown and cdp is not None and process is not None and process.returncode is None
                and self._write_shown_record()):
            return False
        try:
            if tree is not None:
                tree.detach()
        except OSError:
            return False
        if isinstance(process, LaunchedChrome):
            process.detach()
        elif isinstance(process, DesktopChrome):
            process.close()
        self.cdp = self.process = self.process_tree = None
        await self._drop_state(keep_tabs=False)
        try:
            if not cdp.reader.done():
                with suppress(BrowserError, OSError, TimeoutError):
                    async with asyncio.timeout(4):
                        await self._keep_one_blank_page(cdp)
            with suppress(TimeoutError):
                async with asyncio.timeout(0.5):
                    await cdp.close()
        finally:
            await asyncio.gather(*self.transfers, return_exceptions=True)
            await asyncio.gather(*self.acknowledgements, return_exceptions=True)
        return True

    def _tab_for_session(self, session):
        return next((tab for tab in self.tabs.values()
                     if tab.session == session or any(frame.session == session for frame in tab.frame_sessions.values())), None)

    def _detach_frames(self, tab, session):
        sessions = {session}
        for frame_id, frame in list(tab.frame_sessions.items()):
            if frame.session in sessions or frame.parent in sessions:
                sessions.add(frame.session)
                del tab.frame_sessions[frame_id]
                tab.frames.discard(frame_id)
        if tab.dialog_session in sessions:
            tab.dialog = tab.dialog_session = None
            tab.dialog_opened.clear()
        tab.refs.clear()

    def _event(self, method, params, session):
        if method == "Browser.disconnected":
            if self.cdp is not None and self.cdp.reader is asyncio.current_task():
                for tab in list(self.tabs.values()):
                    tab.disconnected = True
                    self._forget_tab(tab)
        elif method == "Page.screencastFrame":
            task = asyncio.create_task(self._ack_frame(self.cdp, session, params["sessionId"]))
            self.acknowledgements.add(task)
            task.add_done_callback(self.acknowledgements.discard)
            for tab in self.tabs.values():
                if tab.session == session and tab.cast is not None:
                    tab.cast.frame(params)
                    break
        elif method == "Fetch.requestPaused":
            self._send(session, "Fetch.continueRequest", {"requestId": params["requestId"]})
        elif method == "Fetch.authRequired":
            self._auth_required(params, session)
        elif method == "Page.fileChooserOpened":
            for tab in self.tabs.values():
                if tab.session == session:
                    tab.chooser = {"chooser_id": secrets.token_hex(6),
                                   "mode": "multiple" if params.get("mode") == "selectMultiple" else "single"}
                    tab.chooser_node = params.get("backendNodeId")
                    self.notify_view()
                    break
        elif method == "Input.dragIntercepted":
            for tab in self.tabs.values():
                if tab.session == session:
                    tab.drag = params["data"]
                    break
        elif method in ("Target.targetCreated", "Target.targetInfoChanged"):
            info = params["targetInfo"]
            if info["type"] == "page":
                self._page_target(info)
        elif method == "Target.attachedToTarget":
            info = params["targetInfo"]
            if info["type"] == "iframe" and (tab := self._tab_for_session(session)) is not None:
                frame_id, child_session = info["targetId"], params["sessionId"]
                if previous := tab.frame_sessions.get(frame_id):
                    self._detach_frames(tab, previous.session)
                tab.frame_sessions[frame_id] = FrameSession(child_session, session, info.get("url", ""))
                tab.frames.add(frame_id)
                tab.refs.clear()
                self._send(child_session, "Page.enable", {})
                self._send(child_session, "Target.setAutoAttach", ATTACH_IFRAMES)
        elif method in ("Target.detachedFromTarget", "Target.targetDestroyed"):
            for tab in list(self.tabs.values()):
                if tab.session == params.get("sessionId") or tab.target == params.get("targetId"):
                    self._forget_tab(tab)
                elif any(frame.session == params.get("sessionId") for frame in tab.frame_sessions.values()):
                    self._detach_frames(tab, params["sessionId"])
                elif method == "Target.targetDestroyed" and (frame := tab.frame_sessions.get(params.get("targetId"))):
                    self._detach_frames(tab, frame.session)
            if method == "Target.targetDestroyed":
                self.owned_targets.pop(params["targetId"], None)
        elif method == "Page.frameNavigated":
            for tab in self.tabs.values():
                if tab.session == session:
                    tab.refs.clear()
                    tab.frames.add(params["frame"]["id"])
                    if "parentId" not in params["frame"]:
                        tab.document += 1
                        tab.main_frame = params["frame"]["id"]
                        if tab.chooser is not None or tab.auth is not None:
                            tab.chooser = tab.chooser_node = None
                            self._clear_auth(tab, tab.auth)
                            self.notify_view()
                        self._update_page(tab, url=params["frame"]["url"])
                elif any(frame.session == session for frame in tab.frame_sessions.values()):
                    tab.refs.clear()
                    tab.frames.add(params["frame"]["id"])
        elif method in ("Page.loadEventFired", "Page.navigatedWithinDocument"):
            for tab in self.tabs.values():
                if tab.session == session:
                    if method == "Page.navigatedWithinDocument" and params["frameId"] == tab.main_frame:
                        self._update_page(tab, url=params["url"])
                    if method == "Page.loadEventFired":
                        self._refresh_icon(tab)
                    break
        elif method == "Page.frameDetached":
            if (tab := self._tab_for_session(session)) is not None:
                tab.refs.clear()
                tab.frames.discard(params["frameId"])
        elif method == "Page.javascriptDialogOpening":
            if params.get("type") == "beforeunload" and session in self.closing_sessions:
                self.closing_sessions[session].set()
                return
            if (tab := self._tab_for_session(session)) is not None:
                kind, message = params.get("type", "alert"), str(params.get("message", ""))
                tab.dialog_text = message if len(message) <= 200_000 else None
                tab.dialog = {"dialog_id": secrets.token_hex(6), "type": kind, **dialog_message(message),
                              **({"default_prompt": str(params.get("defaultPrompt", ""))[:2000]} if kind == "prompt" else {})}
                tab.dialog_session = session
                tab.dialog_opened.set()
        elif method == "Page.javascriptDialogClosed":
            if (tab := self._tab_for_session(session)) is not None and tab.dialog_session == session:
                tab.dialog = tab.dialog_session = None
                tab.dialog_opened.clear()
        elif method == "Page.frameRequestedNavigation":
            tab = self._tab_for_session(session)
            if tab is not None and tab.download_action is not None:
                tab.download_requests.setdefault(params.get("url"), set()).add(tab.download_action[0])
        elif method == "Browser.downloadWillBegin":
            guid, frame = params["guid"], params["frameId"]
            for tab in self.tabs.values():
                if frame in tab.frames:
                    scopes = tab.download_requests.pop(params.get("url"), None) or tab.download_scopes
                    attachment_scope = next(iter(scopes)) if len(scopes) == 1 else None
                    self.downloads[guid] = (tab.member, tab.workspace, params["suggestedFilename"], attachment_scope)
                    break
        elif method == "Browser.downloadProgress" and params["state"] in ("completed", "canceled"):
            guid = params["guid"]
            download = self.downloads.pop(guid, None)
            if download and params["state"] == "completed":
                member, workspace, name, attachment_scope = download
                if self.download_to is not None:
                    workspace = self.download_to(member)
                task = asyncio.create_task(asyncio.to_thread(self._place_download, guid, workspace, name))
                self.transfers[task] = member
                task.add_done_callback(self.transfers.pop)
                task.add_done_callback(lambda done: self._placed(member, done, attachment_scope))

    def _page_target(self, info):
        target = info["targetId"]
        for tab in self.tabs.values():
            if tab.target == target:
                self._update_page(tab, title=info.get("title"), url=info.get("url"))
                return
        opener = info.get("openerId")
        if target in self.owned_targets or (member := self.owned_targets.get(opener)) is None:
            return
        self.owned_targets[target] = member
        parent = next((tab for tab in self.tabs.values() if tab.target == opener), None)
        pending = self.popups.get(opener)
        if parent or pending:
            task = asyncio.create_task(self._adopt_popup(self.cdp, info, member, parent, pending))
            self.popups[target] = task
            task.add_done_callback(lambda _: self._popup_finished(target))

    def _popup_finished(self, target):
        self.popups.pop(target, None)
        self.notify_view()

    async def wait_handback_closed(self, tab):
        while self.handback_tab(tab) is not None:
            await self.changed.wait()

    async def _adopt_popup(self, cdp, info, member, parent, pending):
        target = info["targetId"]
        if pending is not None:
            parent = await asyncio.shield(pending)
        if parent is None or self.cdp is not cdp or self.owned_targets.get(target) != member:
            return None
        try:
            async with asyncio.timeout(5):
                tab = await self._attach_tab(target, member, parent.workspace, parent.conversation,
                                             info=info, opener=parent)
        except (BrowserError, OSError, TimeoutError, KeyError):
            return None
        if self.owned_targets.get(target) != member or self.cdp is not cdp:
            self._forget_tab(tab)
            return None
        if self.held.get(member) is parent:
            self.held[member] = tab
            self.select(tab)
        else:
            self.select_for_member(tab)
        self.jobs.follow(parent, tab)
        return tab

    async def wait_popups(self, member):
        pending = [task for target, task in self.popups.items() if self.owned_targets.get(target) == member]
        if pending:
            await asyncio.gather(*(asyncio.shield(task) for task in pending), return_exceptions=True)

    def _update_page(self, tab, *, title=None, url=None):
        if title is not None:
            tab.title = title[:512]
        if url and url != tab.url:
            tab.url = url
            tab.favicon = ""
            if task := self.icons.pop(tab.id, None):
                task.cancel()

    def _refresh_icon(self, tab):
        if not tab.url.startswith(("https://", "http://")) or tab.id in self.icons:
            return
        task = self.icons[tab.id] = asyncio.create_task(self._read_icon(tab))
        task.add_done_callback(lambda done: self.icons.pop(tab.id, None) if self.icons.get(tab.id) is done else None)

    async def _read_icon(self, tab):
        from . import host_page

        try:
            async with asyncio.timeout(2):
                icon, _ = await host_page.evaluate(self, tab, FAVICON, await_promise=True)
                if isinstance(icon, str) and len(icon) < 8192 and icon.startswith("data:image/png;base64,"):
                    tab.favicon = icon
        except (BrowserError, OSError, TimeoutError, KeyError):
            pass

    @staticmethod
    async def _ack_frame(cdp, session, frame):
        if cdp is not None:
            with suppress(BrowserError, OSError, TimeoutError):
                await cdp.call("Page.screencastFrameAck", {"sessionId": frame}, session=session)

    def _placed(self, member, task, attachment_scope=None):
        if not task.cancelled() and task.exception() is None and (path := task.result()) is not None:
            self.placed.setdefault((member, attachment_scope), []).append(path)

    def take_downloads(self, member, attachment_scope=None):
        return self.placed.pop((member, attachment_scope), [])

    def _place_download(self, guid, workspace, suggested):
        name = re.sub(r'[\x00-\x1f<>:"/\\|?*]', "_", suggested)[:180].strip(" .")
        if not name or re.fullmatch(r"(?i)(CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(?:\..*)?", name):
            name = "download"
        if not re.fullmatch(r"[0-9a-f-]{36}", guid):
            return None
        source = self.staging / guid
        try:
            if workspace.resolve() != workspace or source.is_symlink():
                return None
            workspace.mkdir(parents=True, exist_ok=True)
            with source.open("rb") as data:
                placed = (place_by_handle if HANDLES else place_by_path)(workspace, name, data)
            if placed is not None:
                source.unlink()
            return placed
        except OSError:
            return None

    async def _take_startup_target(self):
        url, self.startup_url = self.startup_url, None
        if url is None:
            return None
        try:
            async with asyncio.timeout(3):
                while True:
                    listing = await self.cdp.call("Target.getTargets")
                    for info in listing["targetInfos"]:
                        if info["type"] == "page" and info["url"] == url:
                            return info["targetId"]
                    await asyncio.sleep(0.05)
        except TimeoutError:
            return None

    async def open_tab(self, member, workspace, conversation, *, new=False, job=None):
        async with self.lock:
            started = await self.start()
            tab = self.job_tab(member, job, reads=False) or self.selected(member)
            if new or tab is None or tab.work and tab.work[0] != job and not tab.finished:
                return await self.new_tab(member, workspace, conversation), started
            return tab, started

    async def restart_if_disconnected(self):
        if self.cdp is not None and self.cdp.reader.done():
            async with self.lock:
                await self.start()

    async def show_for_owner(self, tab):
        async with self.lock:
            if not self.live(tab):
                raise BrowserError("browser_tab_changed")
            fresh = not self.shown
            if fresh:
                await self._relaunch(tab, shown=True)
            await self._present(tab, fresh)

    async def sign_in_with_certificate(self, tab):
        origin = certificate_origin(tab.requested or tab.url)
        if origin is None or self.shown or not self.live(tab):
            return ""
        if origin in self._auto_record()["origins"]:
            self._forget_auto(origin)
            return "certificate_unmatched"
        self._remember_auto(origin)
        host = urlsplit(origin).hostname
        self.signing_in[tab.member] = {"host": host, "keychain": self._tell_keychain()}
        self.notify_view()
        navigation = None
        try:
            async with self.lock:
                if not self.live(tab):
                    raise BrowserError("browser_tab_changed")
                navigation = await self._relaunch(tab, shown=False, wait_first=True)
            if navigation is None:
                raise BrowserError("browser_tab_changed")
            try:
                async with asyncio.timeout(auto_wait_s()):
                    result = await navigation
            except TimeoutError:
                result = {"errorText": "net::ERR_SSL_CLIENT_AUTH_CERT_NEEDED"}
            error = result.get("errorText", "")
            if not error or result.get("isDownload"):
                tab.requested = ""
                return None
            self._forget_auto(origin)
            if error.startswith("net::ERR_SSL_CLIENT_AUTH_SIGNATURE_FAILED"):
                return "certificate_refused"
            if error.startswith(("net::ERR_SSL_CLIENT_AUTH_", "net::ERR_BAD_SSL_CLIENT_AUTH_")):
                return "certificate_unmatched"
            tab.requested = ""
            raise BrowserError("browser_navigation_failed")
        except BaseException:
            self._forget_auto(origin)
            raise
        finally:
            if navigation is not None and not navigation.done():
                navigation.cancel()
                await asyncio.gather(navigation, return_exceptions=True)
            self.signing_in.pop(tab.member, None)
            self.notify_view()

    async def _relaunch(self, first, *, shown, wait_first=False):
        held = []
        navigation = None
        try:
            try:
                async with asyncio.timeout(self.SWAP_WAIT_S):
                    for item in list(self.tabs.values()):
                        await item.lock.acquire()
                        held.append(item)
            except TimeoutError:
                raise BrowserError("browser_tab_busy") from None
            tabs = [first, *(item for item in self.tabs.values() if item is not first and item.ready)]
            urls = {item.id: self._reopen_url(item) for item in tabs}
            cookies = await self._session_cookies()
            await self._stop(keep_tabs=True)
            self.shown = shown
            try:
                await self.start()
                await self._restore_cookies(cookies)
                for item in tabs:
                    await self._rebind(item, first=item is first)
                for item in list(self.tabs.values()):
                    if item not in tabs:
                        self._forget_tab(item)
            except BaseException:
                await self._stop()
                raise
            for item in tabs:
                if urls[item.id]:
                    if wait_first and item is first:
                        navigation = asyncio.create_task(self.command(item, "Page.navigate", {"url": urls[item.id]}))
                    else:
                        self._send(item.session, "Page.navigate", {"url": urls[item.id]})
            self.notify_view()
            return navigation
        except BaseException:
            if navigation is not None:
                navigation.cancel()
            raise
        finally:
            for item in held:
                item.lock.release()

    @staticmethod
    def _openable(url):
        try:
            url = page_url(url)
        except BrowserError:
            return ""
        return "" if url == "about:blank" else url

    def _reopen_url(self, tab):
        return self._openable(tab.requested or tab.url)

    async def _session_cookies(self):
        try:
            listing = await self.cdp.call("Storage.getCookies")
        except (BrowserError, OSError, TimeoutError):
            return []
        return [{key: cookie[key] for key in COOKIE_FIELDS if key in cookie}
                for cookie in listing.get("cookies", []) if cookie.get("session")]

    async def _restore_cookies(self, cookies):
        if not cookies:
            return
        try:
            await self.cdp.call("Storage.setCookies", {"cookies": cookies})
        except BrowserError:
            for cookie in cookies:
                with suppress(BrowserError):
                    await self.cdp.call("Storage.setCookies", {"cookies": [cookie]})

    async def _rebind(self, tab, *, first):
        target = await self._take_startup_target() if first else None
        if target is None:
            target = await self._create_target()
        self.owned_targets[target] = tab.member
        session = (await self.cdp.call("Target.attachToTarget", {"targetId": target, "flatten": True}))["sessionId"]
        tab.target, tab.session = target, session
        tab.refs.clear()
        tab.frames.clear()
        tab.frame_sessions.clear()
        tab.viewport = (0, 0)
        tab.chooser = tab.chooser_node = None
        tab.dialog, tab.dialog_text = None, ""
        tab.dialog_session = None
        tab.dialog_opened.clear()
        self._clear_auth(tab, tab.auth)
        tab.ready = False
        await self._set_up_tab(tab)
        await tab.cast.restart()

    async def _window(self, tab, bounds):
        await self._window_of(self.cdp, tab.target, bounds)

    @staticmethod
    async def _window_of(cdp, target, bounds):
        window = (await cdp.call("Browser.getWindowForTarget", {"targetId": target}))["windowId"]
        await cdp.call("Browser.setWindowBounds", {"windowId": window, "bounds": bounds})

    @staticmethod
    def _tucked_bounds():
        return {"windowState": "minimized"} if sys.platform == "darwin" else {"left": -32000, "top": -32000}

    async def _present(self, tab, fresh):
        if not fresh:
            await self._window(tab, {"windowState": "normal"})
            await self._window(tab, {"left": 60, "top": 60, "width": VIEWPORT[0], "height": VIEWPORT[1] - 100})
            if url := self._openable(tab.requested):
                self._send(tab.session, "Page.navigate", {"url": url})
        await self.command(tab, "Page.bringToFront")

    async def tuck_away(self, tab):
        if self.shown and self.live(tab):
            await self._window(tab, self._tucked_bounds())

    async def _create_target(self):
        return (await self.cdp.call("Target.createTarget", {"url": "about:blank", "newWindow": True,
                                                            "background": True, **member_window(self.shown)}))["targetId"]

    async def new_tab(self, member, workspace, conversation=None, *, previous=None):
        target = await self._take_startup_target()
        if target is None:
            target = await self._create_target()
        self.owned_targets[target] = member
        try:
            tab = await self._attach_tab(target, member, workspace, conversation, opener=previous)
        except BaseException:
            await self._close_targets({target})
            raise
        self.select_for_member(tab)
        return tab

    async def _attach_tab(self, target, member, workspace, conversation, *, info=None, opener=None):
        session = (await self.cdp.call("Target.attachToTarget", {"targetId": target, "flatten": True}))["sessionId"]
        if self.owned_targets.get(target) != member:
            raise BrowserError("browser_tab_changed")
        previous = opener or self.selected(member)
        tab = Tab(secrets.token_urlsafe(18), target, session, member, workspace, conversation=conversation,
                  turn_id=opener.turn_id if opener else None, work=opener.work if opener else None,
                  finished=bool(opener and opener.finished), ready=False,
                  view_id=previous.view if previous else "", opener=opener)
        tab.cast = Screencast(self, tab)
        self.tabs[tab.id] = tab
        if info:
            self._update_page(tab, title=info.get("title"), url=info.get("url"))
        try:
            await self._set_up_tab(tab)
            return tab
        except BaseException:
            self._forget_tab(tab)
            raise

    async def _set_up_tab(self, tab):
        await self.command(tab, "Page.enable")
        with suppress(BrowserError):
            await self.command(tab, "Target.setAutoAttach", ATTACH_IFRAMES)
        await self.command(tab, "Page.setInterceptFileChooserDialog", {"enabled": True})
        await self.command(tab, "Fetch.enable", {"patterns": AUTH_PATTERNS, "handleAuthRequests": True})
        with suppress(BrowserError):
            await self.command(tab, "WebAuthn.enable", {"enableUI": False})
            await self.command(tab, "WebAuthn.addVirtualAuthenticator", {"options": NO_PASSKEY})
        if headless_chrome(self.shown):
            await self.command(tab, "Emulation.setFocusEmulationEnabled", {"enabled": True})
            if self.mac_version:
                await self.command(tab, "Emulation.setUserAgentOverride", {
                    "userAgent": mac_user_agent(self.mac_version),
                    "userAgentMetadata": mac_user_agent_metadata(self.mac_version)})
        await self.resize(tab, *VIEWPORT)
        tree = await self.command(tab, "Page.getFrameTree")
        frame = tree["frameTree"]["frame"]
        tab.main_frame = frame["id"]
        tab.frames.add(tab.main_frame)
        tab.ready = True
        self._refresh_icon(tab)

    async def resize(self, tab, width, height):
        async with tab.cast.lock:
            if tab.viewport != (width, height):
                await self.command(tab, "Emulation.setDeviceMetricsOverride", {
                    "width": width, "height": height, "deviceScaleFactor": 1, "mobile": False,
                })
                tab.viewport = (width, height)

    async def activate(self, tab):
        if not self.live(tab):
            raise BrowserError("browser_tab_changed")
        if not (sys.platform == "darwin" and not headless_chrome(self.shown)):
            await self.command(tab, "Page.bringToFront")
        if not self.live(tab):
            raise BrowserError("browser_tab_changed")
        self.select(tab)

    def select(self, tab):
        previous = self.current.get(tab.member)
        self.current[tab.member] = tab.id
        if previous != tab.id:
            self.notify_view()

    def select_for_member(self, tab):
        current = self.selected(tab.member)
        if current is None or not self.member_blocked(current) or self.member_blocked(tab):
            self.select(tab)

    async def answer_dialog(self, tab, dialog, accept, text=None):
        await self.frame_command(tab, tab.dialog_session, "Page.handleJavaScriptDialog",
                                 {"accept": accept, **({"promptText": text} if text is not None else {})})
        if tab.dialog is dialog:
            tab.dialog = tab.dialog_session = None
            tab.dialog_opened.clear()
        tab.refs.clear()

    def _send(self, session, method, params):
        cdp = self.cdp
        if cdp is None:
            return

        async def send():
            with suppress(BrowserError, OSError, TimeoutError):
                await cdp.call(method, params, session=session)

        task = asyncio.create_task(send())
        self.background.add(task)
        task.add_done_callback(self.background.discard)

    def _auth_required(self, params, session):
        challenge = params.get("authChallenge") or {}
        tab = next((tab for tab in self.tabs.values() if tab.session == session), None)
        if tab is None or challenge.get("source") == "Proxy":
            self._send(session, "Fetch.continueWithAuth",
                       {"requestId": params["requestId"], "authChallengeResponse": {"response": "CancelAuth"}})
            return
        if tab.auth is not None:
            self._send(session, "Fetch.continueWithAuth",
                       {"requestId": tab.auth_request, "authChallengeResponse": {"response": "CancelAuth"}})
            self._clear_auth(tab, tab.auth)
        tab.auth = auth = {"auth_id": secrets.token_hex(6), "origin": str(challenge.get("origin", ""))[:300],
                           "realm": str(challenge.get("realm", ""))[:300],
                           "scheme": str(challenge.get("scheme", "basic")).lower()[:40]}
        tab.auth_request = params["requestId"]
        tab.auth_opened.set()

        async def expire():
            await asyncio.sleep(AUTH_WAIT_S)
            if tab.auth is auth:
                tab.auth_timer = None
                with suppress(BrowserError, OSError, TimeoutError):
                    await self.answer_auth(tab, auth, None)

        tab.auth_timer = asyncio.create_task(expire())
        self.notify_view()

    def _clear_auth(self, tab, auth):
        if auth is None or tab.auth is not auth:
            return
        tab.auth = tab.auth_request = None
        tab.auth_opened.clear()
        if tab.auth_timer is not None and tab.auth_timer is not asyncio.current_task():
            tab.auth_timer.cancel()
        tab.auth_timer = None
        self.notify_view()

    async def answer_auth(self, tab, auth, credentials):
        request = tab.auth_request
        self._clear_auth(tab, auth)
        response = ({"response": "ProvideCredentials", "username": credentials[0], "password": credentials[1]}
                    if credentials is not None else {"response": "CancelAuth"})
        await self.command(tab, "Fetch.continueWithAuth", {"requestId": request, "authChallengeResponse": response})

    async def choose_files(self, tab, chooser, paths):
        if tab.chooser is not chooser:
            raise BrowserError("browser_chooser_changed")
        node = tab.chooser_node
        tab.chooser = tab.chooser_node = None
        self.notify_view()
        await self.command(tab, "DOM.setFileInputFiles", {"files": [str(path) for path in paths], "backendNodeId": node})

    async def member_upload(self, path, allowed, limit):
        try:
            descriptor = (opened_without_links(path) if HANDLES
                          else os.open(path, os.O_RDONLY | getattr(os, "O_BINARY", 0)))
        except (OSError, ValueError):
            raise BrowserError("browser_upload_path") from None
        source = os.fdopen(descriptor, "rb")
        try:
            status = os.fstat(source.fileno())
            if (not stat.S_ISREG(status.st_mode) or status.st_size > limit
                    or not HANDLES and ((really := opened_path(source.fileno())) is None or not allowed(really))):
                raise BrowserError("browser_upload_path")
        except BaseException:
            source.close()
            raise
        return await made_off_loop(self._copy_upload, source, path.name, limit)

    def _copy_upload(self, source, name, limit):
        with source:
            folder = self.profile / "uploads" / secrets.token_hex(8)
            folder.mkdir(parents=True)
            target = folder / name
            try:
                with target.open("xb") as copy:
                    left = limit
                    while chunk := source.read(min(1 << 20, left + 1)):
                        left -= len(chunk)
                        if left < 0:
                            raise BrowserError("browser_upload_path")
                        copy.write(chunk)
            except BaseException:
                shutil.rmtree(folder, ignore_errors=True)
                raise
        return target

    def owner_upload(self, source, name):
        folder = self.profile / "uploads" / secrets.token_hex(8)
        folder.mkdir(parents=True)
        target = folder / name
        try:
            try:
                os.link(source, target)
            except OSError:
                shutil.copyfile(source, target)
        except BaseException:
            shutil.rmtree(folder, ignore_errors=True)
            raise
        return target

    async def command(self, tab, method, params=None):
        cdp = self.cdp
        if cdp is None or self.tabs.get(tab.id) is not tab:
            raise BrowserError("browser_tab_changed")
        result = await cdp.call(method, params, session=tab.session)
        if method == "Input.dispatchMouseEvent" and tab.cast and params:
            tab.cast.point(params["x"], params["y"])
        return result

    async def frame_command(self, tab, session, method, params=None):
        if session in (None, tab.session):
            return await self.command(tab, method, params)
        if not self.live(tab) or not any(frame.session == session for frame in tab.frame_sessions.values()):
            raise BrowserError("browser_ref_changed")
        return await self.cdp.call(method, params, session=session)

    def tab(self, member, *identifiers):
        ids = {identifier for identifier in identifiers if identifier is not None}
        identifier = next(iter(ids), self.current.get(member))
        tab = self.tabs.get(identifier)
        if len(ids) > 1 or tab is None or tab.member != member or not tab.ready or not self.live(tab):
            raise BrowserError("browser_tab_required")
        return tab

    async def close_tab(self, tab, *, by_owner=False):
        was_current = self.selected(tab.member) is tab
        async with tab.close_lock:
            if by_owner:
                self.owner_closed[tab.id] = tab.member
                if len(self.owner_closed) > 512:
                    self.owner_closed.pop(next(iter(self.owner_closed)))
            try:
                await self._close_targets({tab.target})
            finally:
                if by_owner and tab.target in self.owned_targets:
                    self.owner_closed.pop(tab.id, None)
            if tab.target in self.owned_targets:
                raise BrowserError("chrome_command_failed")
            if self.tabs.get(tab.id) is tab:
                self._forget_tab(tab)
            if by_owner and was_current:
                self.owner_closed_current[tab.member] = tab.id

    async def _close_targets(self, targets):
        cdp = self.cdp
        if cdp is not None:
            await self._close_pages(cdp, targets & self.owned_targets.keys(), tracked=True)

    async def _close_pages(self, cdp, targets, *, tracked=False):
        remaining = set(targets)
        sessions = {tab.target: tab.session for tab in self.tabs.values()} if self.cdp is cdp else {}
        temporary = {}
        forced = set()

        def pending():
            if tracked:
                if self.cdp is not cdp or cdp.reader.done():
                    return False
                remaining.intersection_update(self.owned_targets)
            return bool(remaining)

        async def wait_for_pages():
            while pending():
                with suppress(BrowserError, OSError):
                    listing = await cdp.call("Target.getTargets")
                    gone = remaining - {info["targetId"] for info in listing["targetInfos"]}
                    remaining.difference_update(gone)
                    if tracked and self.cdp is cdp:
                        for target in gone:
                            self.owned_targets.pop(target, None)
                if pending():
                    await asyncio.sleep(0.05)

        async def request_close(target):
            try:
                await self._request_page_close(cdp, target, sessions.get(target), temporary)
            except (BrowserError, OSError, TimeoutError):
                if pending() and target in remaining:
                    with suppress(BrowserError, OSError, TimeoutError):
                        result = await cdp.call("Target.closeTarget", {"targetId": target})
                        if result.get("success"):
                            forced.add(target)

        try:
            if not pending():
                return
            requests = asyncio.gather(*(request_close(target) for target in remaining))
            try:
                with suppress(TimeoutError):
                    async with asyncio.timeout(PAGE_CLOSE_GRACE):
                        await asyncio.sleep(0)
                        await wait_for_pages()
            finally:
                requests.cancel()
                with suppress(asyncio.CancelledError):
                    await requests
            if pending():
                async with asyncio.timeout(2.4):
                    await asyncio.gather(*(cdp.call("Target.closeTarget", {"targetId": target})
                                           for target in remaining - forced), return_exceptions=True)
                    await wait_for_pages()
        except TimeoutError:
            pass
        finally:
            if tracked and self.cdp is cdp and cdp.reader.done():
                self.owned_targets.clear()
            if pending() and temporary:
                with suppress(TimeoutError):
                    async with asyncio.timeout(0.2):
                        await asyncio.gather(*(cdp.call("Target.detachFromTarget", {"sessionId": temporary[target]})
                                               for target in remaining & temporary.keys()), return_exceptions=True)

    async def _request_page_close(self, cdp, target, session, temporary):
        if session is None:
            session = (await cdp.call("Target.attachToTarget", {"targetId": target, "flatten": True}))["sessionId"]
            temporary[target] = session
            await cdp.call("Page.enable", session=session)
        beforeunload = self.closing_sessions[session] = asyncio.Event()

        async def accept():
            await beforeunload.wait()
            await cdp.call("Page.handleJavaScriptDialog", {"accept": True}, session=session)

        answer = asyncio.create_task(accept())
        try:
            await cdp.call("Page.close", session=session)
            await answer
        finally:
            self.closing_sessions.pop(session, None)
            answer.cancel()
            await asyncio.gather(answer, return_exceptions=True)

    async def _drop_state(self, *, keep_tabs):
        background = [*self.popups.values(), *self.icons.values(), *self.background]
        for task in background:
            task.cancel()
        await asyncio.gather(*background, return_exceptions=True)
        if not keep_tabs:
            self.shown = False
            for tab in list(self.tabs.values()):
                self._forget_tab(tab)
            self.current.clear()
            self.jobs.clear()
            self.held.clear()
            self.handback.clear()
        self.owned_targets.clear()
        self.startup_url = None
        self.downloads.clear()

    async def _stop(self, *, keep_tabs=False):
        cdp, process, tree = self.cdp, self.process, self.process_tree
        self.cdp = self.process = None
        self.process_tree = None
        if self.shown:
            self._forget_shown_record()
        if keep_tabs and cdp is not None:
            cdp.event = lambda *args: None
        await self._drop_state(keep_tabs=keep_tabs)
        try:
            if cdp is not None:
                try:
                    async with asyncio.timeout(2):
                        await cdp.call("Browser.close")
                except (BrowserError, TimeoutError, OSError):
                    pass
                with suppress(TimeoutError):
                    async with asyncio.timeout(0.5):
                        await cdp.close()
        finally:
            if tree is not None:
                try:
                    await tree.close()
                finally:
                    if isinstance(process, DesktopChrome):
                        process.close()
            elif isinstance(process, DesktopChrome):
                try:
                    if process.returncode is None:
                        process.kill()
                    with suppress(TimeoutError):
                        await asyncio.wait_for(process.wait(), 2)
                finally:
                    process.close()
            elif isinstance(process, AdoptedChrome):
                await process.close()
            elif process is not None and process.returncode is None:
                if os.name == "nt":
                    with suppress(OSError):
                        killer = await asyncio.create_subprocess_exec(
                            "taskkill.exe", "/PID", str(process.pid), "/T", "/F",
                            creationflags=subprocess.CREATE_NO_WINDOW, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                        try:
                            await asyncio.wait_for(killer.wait(), 2)
                        except TimeoutError:
                            with suppress(ProcessLookupError):
                                killer.kill()
                if process.returncode is None:
                    with suppress(ProcessLookupError):
                        process.kill()
                with suppress(TimeoutError):
                    await asyncio.wait_for(process.wait(), 2)
            await asyncio.gather(*self.transfers, return_exceptions=True)
            await asyncio.gather(*self.acknowledgements, return_exceptions=True)

    async def aclose(self):
        async with self.lock:
            if not await self._detach():
                await self._stop()
