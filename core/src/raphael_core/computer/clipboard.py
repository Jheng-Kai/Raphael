import ctypes
import os
import subprocess
import sys
import time
from collections.abc import Callable
from typing import Any

CF_UNICODETEXT = 13
GMEM_MOVEABLE = 0x0002
CLIPBOARD_ATTEMPTS = 10
CLIPBOARD_RETRY_S = 0.05


def _bind_user32() -> Any:
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.OpenClipboard.argtypes = [wintypes.HWND]
    user32.OpenClipboard.restype = wintypes.BOOL
    user32.EmptyClipboard.argtypes = []
    user32.EmptyClipboard.restype = wintypes.BOOL
    user32.CloseClipboard.argtypes = []
    user32.CloseClipboard.restype = wintypes.BOOL
    user32.SetClipboardData.argtypes = [wintypes.UINT, wintypes.HANDLE]
    user32.SetClipboardData.restype = wintypes.HANDLE
    return user32


def _bind_kernel32() -> Any:
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.GlobalAlloc.argtypes = [wintypes.UINT, ctypes.c_size_t]
    kernel32.GlobalAlloc.restype = wintypes.HGLOBAL
    kernel32.GlobalLock.argtypes = [wintypes.HGLOBAL]
    kernel32.GlobalLock.restype = wintypes.LPVOID
    kernel32.GlobalUnlock.argtypes = [wintypes.HGLOBAL]
    kernel32.GlobalUnlock.restype = wintypes.BOOL
    kernel32.GlobalFree.argtypes = [wintypes.HGLOBAL]
    kernel32.GlobalFree.restype = wintypes.HGLOBAL
    return kernel32


class WindowsClipboard:
    def __init__(
        self,
        *,
        user32: Any = None,
        kernel32: Any = None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._user32 = user32
        self._kernel32 = kernel32
        self._sleep = sleep

    @property
    def user32(self) -> Any:
        if self._user32 is None:
            self._user32 = _bind_user32()
        return self._user32

    @property
    def kernel32(self) -> Any:
        if self._kernel32 is None:
            self._kernel32 = _bind_kernel32()
        return self._kernel32

    def copy_to_clipboard(self, text: str) -> None:
        data = (text + "\0").encode("utf-16-le")
        kernel32, user32 = self.kernel32, self.user32
        handle = kernel32.GlobalAlloc(GMEM_MOVEABLE, len(data))
        if not handle:
            raise OSError("No memory for the clipboard")
        try:
            pointer = kernel32.GlobalLock(handle)
            if not pointer:
                raise OSError("The clipboard memory could not be locked")
            try:
                ctypes.memmove(pointer, data, len(data))
            finally:
                kernel32.GlobalUnlock(handle)
            self._open_clipboard()
            try:
                user32.EmptyClipboard()
                if not user32.SetClipboardData(CF_UNICODETEXT, handle):
                    raise OSError("The clipboard did not take the text")
                handle = None
            finally:
                user32.CloseClipboard()
        finally:
            if handle:
                kernel32.GlobalFree(handle)

    def _open_clipboard(self) -> None:
        for attempt in range(CLIPBOARD_ATTEMPTS):
            if self.user32.OpenClipboard(None):
                return
            if attempt < CLIPBOARD_ATTEMPTS - 1:
                self._sleep(CLIPBOARD_RETRY_S)
        raise OSError("The clipboard is busy")


def copy_to_owner(text: str) -> None:
    if sys.platform == "darwin":
        subprocess.run(["/usr/bin/pbcopy"], input=text.encode("utf-8"), capture_output=True,
                       timeout=10, check=True, env={**os.environ, "LANG": "en_US.UTF-8", "LC_ALL": "en_US.UTF-8"})
    else:
        WindowsClipboard().copy_to_clipboard(text)
