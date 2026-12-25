import ctypes
import sys
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from ctypes import wintypes
from uuid import UUID

_WAIT_S = 0.5
_DISPLAY_ADAPTERS = UUID("4d36e968-e325-11ce-bfc1-08002be10318").bytes_le
_PRESENT = 2
_DESCRIPTION = 0


class _Device(ctypes.Structure):
    _fields_ = [("size", wintypes.DWORD), ("kind", ctypes.c_byte * 16), ("node", wintypes.DWORD), ("reserved", ctypes.c_size_t)]


def _read_names(language: int) -> None:
    ctypes.windll.kernel32.SetThreadUILanguage(language)
    setup = ctypes.WinDLL("setupapi")
    setup.SetupDiGetClassDevsW.restype = ctypes.c_void_p
    adapters = ctypes.c_void_p(setup.SetupDiGetClassDevsW(_DISPLAY_ADAPTERS, None, None, _PRESENT))
    device, name, at = _Device(size=ctypes.sizeof(_Device)), ctypes.create_unicode_buffer(512), 0
    while setup.SetupDiEnumDeviceInfo(adapters, at, ctypes.byref(device)):
        setup.SetupDiGetDeviceRegistryPropertyW(adapters, ctypes.byref(device), _DESCRIPTION, None, name, ctypes.sizeof(name), None)
        at += 1
    setup.SetupDiDestroyDeviceInfoList(adapters)


@contextmanager
def compiled_driver_names() -> Iterator[None]:
    if sys.platform != "win32":
        yield
        return
    kernel = ctypes.windll.kernel32
    mine, system = kernel.GetThreadUILanguage(), kernel.GetSystemDefaultUILanguage()
    for language in (system, mine) if mine != system else ():
        reading = threading.Thread(target=_read_names, args=(language,), daemon=True)
        reading.start()
        reading.join(_WAIT_S)
        if not reading.is_alive():
            kernel.SetThreadUILanguage(language)
            break
    try:
        yield
    finally:
        kernel.SetThreadUILanguage(mine)
