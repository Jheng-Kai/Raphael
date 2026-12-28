import asyncio
import logging
import os
import shutil
import signal
import subprocess
import tempfile
from contextlib import ExitStack, contextmanager
from pathlib import Path

from ...brain.clis import CLIS
from ...storage import owner_only_directory

logger = logging.getLogger(__name__)

API_KEYS = frozenset(key for cli in CLIS for key in cli.keys) | {
    "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN", "RAPHAEL_CLI_SECRETS",
}
PRIVATE_PREFIX = "raphael-cli-"
NO_SELF_UPDATE = {"AGY_CLI_DISABLE_AUTO_UPDATE": "true"}


def subscription_env(environ=None, login=None):
    return {**{key: value for key, value in (os.environ if environ is None else environ).items()
               if key.upper() not in API_KEYS}, **NO_SELF_UPDATE, **(login.variables() if login else {})}


@contextmanager
def login_file(source, folder):
    target = folder / source.name
    if source.parent.resolve() == folder.resolve():
        yield
        return
    target.unlink(missing_ok=True)
    if source.is_file():
        folder.mkdir(parents=True, exist_ok=True)
        if os.name == "nt":
            target.hardlink_to(source)
        else:
            target.symlink_to(source.absolute())
    try:
        yield
    finally:
        target.unlink(missing_ok=True)


class PrivateFiles:
    def __init__(self):
        self._directory = tempfile.TemporaryDirectory(prefix=PRIVATE_PREFIX)
        self.path = Path(self._directory.name)
        self._links = ExitStack()

    def login(self, source, folder):
        self._links.enter_context(login_file(source, folder))

    async def secure(self):
        await secure_directory(self.path)

    def write(self, name, text):
        path = self.path / name
        descriptor = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
            stream.write(text)
        return str(path)

    async def aclose(self):
        self._links.close()
        for _ in range(40):
            try:
                await asyncio.to_thread(self._directory.cleanup)
                return
            except PermissionError:
                await asyncio.sleep(.05)
        await asyncio.to_thread(shutil.rmtree, self.path, ignore_errors=True)
        logger.warning("Could not remove a CLI run's private files at once")


async def secure_directory(path):
    owner_only_directory(path)


KILL_WAIT_S = 2


class _WindowsJob:
    def __init__(self, pid):
        import ctypes as c
        from ctypes import wintypes as w

        class Basic(c.Structure):
            _fields_ = [("process_time", c.c_longlong), ("job_time", c.c_longlong),
                        ("flags", w.DWORD), ("min_ws", c.c_size_t), ("max_ws", c.c_size_t),
                        ("active", w.DWORD), ("affinity", c.c_size_t), ("priority", w.DWORD), ("scheduling", w.DWORD)]

        class Limits(c.Structure):
            _fields_ = [("basic", Basic), ("io", c.c_ulonglong * 6),
                        ("process_memory", c.c_size_t), ("job_memory", c.c_size_t),
                        ("peak_process", c.c_size_t), ("peak_job", c.c_size_t)]

        self.kernel = c.WinDLL("kernel32", use_last_error=True)
        self.kernel.CreateJobObjectW.argtypes = [c.c_void_p, w.LPCWSTR]
        self.kernel.CreateJobObjectW.restype = w.HANDLE
        self.kernel.SetInformationJobObject.argtypes = [w.HANDLE, c.c_int, c.c_void_p, w.DWORD]
        self.kernel.OpenProcess.argtypes = [w.DWORD, w.BOOL, w.DWORD]
        self.kernel.OpenProcess.restype = w.HANDLE
        self.kernel.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
        self.kernel.CloseHandle.argtypes = [w.HANDLE]
        self.handle = self.kernel.CreateJobObjectW(None, None)
        self._limits = Limits()
        process = self.kernel.OpenProcess(0x0101, False, pid)
        try:
            if not (self.handle and process and self._kill_on_close(True)
                    and self.kernel.AssignProcessToJobObject(self.handle, process)):
                self.close()
                raise OSError("job_assignment")
        finally:
            if process:
                self.kernel.CloseHandle(process)

    def _kill_on_close(self, enabled):
        import ctypes as c

        self._limits.basic.flags = 0x2000 if enabled else 0
        return self.kernel.SetInformationJobObject(self.handle, 9, c.byref(self._limits), c.sizeof(self._limits))

    def release(self):
        if not self._kill_on_close(False):
            raise OSError("job_release")
        self.close()

    def empty(self):
        import ctypes as c
        from ctypes import wintypes as w

        class Accounting(c.Structure):
            _fields_ = [("times", c.c_longlong * 4), ("page_faults", w.DWORD),
                        ("total", w.DWORD), ("active", w.DWORD), ("terminated", w.DWORD)]

        query = self.kernel.QueryInformationJobObject
        query.argtypes = [w.HANDLE, c.c_int, c.c_void_p, w.DWORD, c.c_void_p]
        info = Accounting()
        return bool(query(self.handle, 1, c.byref(info), c.sizeof(info), None) and not info.active)

    def terminate(self):
        from ctypes import wintypes as w

        terminate = self.kernel.TerminateJobObject
        terminate.argtypes = [w.HANDLE, w.UINT]
        terminate(self.handle, 1)

    def close(self):
        if self.handle:
            self.kernel.CloseHandle(self.handle)
            self.handle = None


class Child:
    def __init__(self, command, *, environ=None, cwd=None, low_priority=True, login=None):
        self.command = list(command)
        self.environ = subscription_env(environ, login)
        self.cwd = cwd
        self.low_priority = low_priority
        self.process = None
        self._stderr = None
        self._job = None
        self._kill_lock = asyncio.Lock()
        self._closed = False
        self.stderr_tail = b""

    async def start(self):
        if sum(len(arg) + 3 for arg in self.command) > 30000:
            raise ValueError("command_too_long")
        priority = subprocess.BELOW_NORMAL_PRIORITY_CLASS if os.name == "nt" and self.low_priority else 0
        flags = {"creationflags": subprocess.CREATE_NO_WINDOW | priority} if os.name == "nt" else {"start_new_session": True}
        self.process = await asyncio.create_subprocess_exec(
            *self.command, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE, env=self.environ, cwd=self.cwd, limit=4 * 1024 * 1024,
            **flags,
        )
        if os.name == "nt":
            try:
                self._job = _WindowsJob(self.process.pid)
            except OSError:
                pass
        self._stderr = asyncio.create_task(self._drain())
        return self

    async def _drain(self):
        while chunk := await self.process.stderr.read(65536):
            if self.stderr_tail is not None:
                tail = self.stderr_tail + chunk
                self.stderr_tail = tail if len(tail) <= 16384 else tail[-16384:].partition(b"\n")[2]

    async def send(self, value):
        import json
        self.process.stdin.write((json.dumps(value, ensure_ascii=False) + "\n").encode())
        await self.process.stdin.drain()

    async def kill(self):
        async with self._kill_lock:
            if self._closed:
                return
            await self._kill()
            self._closed = True

    async def _discard(self):
        try:
            while await self.process.stdout.read(65536):
                pass
        except (OSError, RuntimeError):
            pass

    async def _ended(self):
        discarding = asyncio.create_task(self._discard())
        try:
            await asyncio.wait_for(self.process.wait(), KILL_WAIT_S)
        except TimeoutError:
            if (transport := getattr(self.process, "_transport", None)) is not None:
                transport.close()
        finally:
            discarding.cancel()
            await asyncio.gather(discarding, return_exceptions=True)

    async def _kill(self):
        if self.process is None:
            return
        if self._job:
            self._job.close()
        elif os.name == "nt" and self.process.returncode is None:
            killer = await asyncio.create_subprocess_exec(
                "taskkill.exe", "/PID", str(self.process.pid), "/T", "/F",
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
            try:
                await asyncio.wait_for(killer.wait(), 5)
            except TimeoutError:
                killer.kill()
                await killer.wait()
        elif os.name != "nt":
            try:
                os.killpg(self.process.pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
        if self.process.returncode is None:
            self.process.kill()
        await self._ended()
        if self._stderr:
            try:
                await asyncio.wait_for(asyncio.shield(self._stderr), .25)
            except (TimeoutError, OSError):
                pass
            self._stderr.cancel()
            await asyncio.gather(self._stderr, return_exceptions=True)
