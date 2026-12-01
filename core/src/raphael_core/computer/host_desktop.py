import asyncio
import ctypes as c
import secrets
import subprocess
from ctypes import wintypes as w


CREATE_BREAKAWAY_FROM_JOB = 0x01000000
ERROR_ACCESS_DENIED = 5


class StartupInfo(c.Structure):
    _fields_ = [
        ("cb", w.DWORD), ("reserved", w.LPWSTR), ("desktop", w.LPWSTR), ("title", w.LPWSTR),
        ("x", w.DWORD), ("y", w.DWORD), ("width", w.DWORD), ("height", w.DWORD),
        ("columns", w.DWORD), ("rows", w.DWORD), ("fill", w.DWORD), ("flags", w.DWORD),
        ("show", w.WORD), ("reserved_size", w.WORD), ("reserved_data", c.c_void_p),
        ("stdin", w.HANDLE), ("stdout", w.HANDLE), ("stderr", w.HANDLE),
    ]


class ProcessInformation(c.Structure):
    _fields_ = [("process", w.HANDLE), ("thread", w.HANDLE), ("pid", w.DWORD), ("tid", w.DWORD)]


class DesktopChrome:
    def __init__(self, argv, visible=False):
        import _winapi as win

        self.win = win
        self.user = c.WinDLL("user32", use_last_error=True)
        self.user.CreateDesktopW.argtypes = [w.LPCWSTR, w.LPCWSTR, c.c_void_p, w.DWORD, w.DWORD, c.c_void_p]
        self.user.CreateDesktopW.restype = w.HANDLE
        self.user.CloseDesktop.argtypes = [w.HANDLE]
        self.kernel = c.WinDLL("kernel32", use_last_error=True)
        self.kernel.CreateProcessW.argtypes = [
            w.LPCWSTR, w.LPWSTR, c.c_void_p, c.c_void_p, w.BOOL, w.DWORD,
            c.c_void_p, w.LPCWSTR, c.POINTER(StartupInfo), c.POINTER(ProcessInformation),
        ]
        self.kernel.ResumeThread.argtypes = [w.HANDLE]
        self.kernel.ResumeThread.restype = w.DWORD
        name = f"RaphaelChrome-{secrets.token_hex(8)}"
        self.desktop = None if visible else self.user.CreateDesktopW(name, None, None, 0, 0x10000000, None)
        if not visible and not self.desktop:
            raise c.WinError(c.get_last_error())
        self.info = ProcessInformation()
        startup = StartupInfo(cb=c.sizeof(StartupInfo), desktop=None if visible else name)
        command = c.create_unicode_buffer(subprocess.list2cmdline(argv))
        flags = 0x00000004 | subprocess.CREATE_NO_WINDOW
        created = self._create(argv[0], command, flags | CREATE_BREAKAWAY_FROM_JOB if visible else flags, startup)
        if not created and visible and c.get_last_error() == ERROR_ACCESS_DENIED:
            created = self._create(argv[0], command, flags, startup)
        if not created:
            error = c.WinError(c.get_last_error())
            self.close()
            raise error

    def _create(self, executable, command, flags, startup):
        return self.kernel.CreateProcessW(executable, command, None, None, False, flags,
                                          None, None, c.byref(startup), c.byref(self.info))

    @property
    def pid(self):
        return self.info.pid

    @property
    def returncode(self):
        if self.win.WaitForSingleObject(self.info.process, 0) == 0:
            return self.win.GetExitCodeProcess(self.info.process)
        return None

    def resume(self):
        if self.kernel.ResumeThread(self.info.thread) == 0xffffffff:
            raise c.WinError(c.get_last_error())
        self.win.CloseHandle(self.info.thread)
        self.info.thread = None

    def kill(self):
        self.win.TerminateProcess(self.info.process, 1)

    async def wait(self):
        while (code := self.returncode) is None:
            await asyncio.sleep(0.05)
        return code

    def close(self):
        if self.info.thread:
            self.win.CloseHandle(self.info.thread)
        if self.info.process:
            self.win.CloseHandle(self.info.process)
        if self.desktop:
            self.user.CloseDesktop(self.desktop)
