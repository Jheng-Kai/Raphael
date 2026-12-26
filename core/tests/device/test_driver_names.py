import ctypes
import sys
import threading
from types import SimpleNamespace

import pytest

from raphael_core.device import driver_names

MINE, SYSTEM = 0x409, 0x404


class Kernel:
    def __init__(self, system):
        self.language, self.system = MINE, system

    def GetThreadUILanguage(self):
        return self.language

    def GetSystemDefaultUILanguage(self):
        return self.system

    def SetThreadUILanguage(self, language):
        self.language = language


@pytest.mark.parametrize(("system", "slow", "used", "tried"), [
    (SYSTEM, (), SYSTEM, [SYSTEM]),
    (SYSTEM, (SYSTEM,), MINE, [SYSTEM, MINE]),
    (SYSTEM, (SYSTEM, MINE), MINE, [SYSTEM, MINE]),
    (MINE, (), MINE, []),
])
def test_the_voice_library_reads_driver_names_in_the_language_windows_has_them_ready_in(monkeypatch, system, slow, used, tried):
    kernel, read, done = Kernel(system), [], threading.Event()

    def names(language):
        read.append(language)
        if language in slow:
            done.wait(10)

    monkeypatch.setattr(driver_names, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setattr(driver_names, "ctypes", SimpleNamespace(windll=SimpleNamespace(kernel32=kernel)))
    monkeypatch.setattr(driver_names, "_read_names", names)
    monkeypatch.setattr(driver_names, "_WAIT_S", 0.05)
    with driver_names.compiled_driver_names():
        assert (kernel.language, read) == (used, tried)
    done.set()
    assert kernel.language == MINE


@pytest.mark.skipif(sys.platform != "win32", reason="Windows keeps driver names per display language")
def test_reading_the_real_driver_names_leaves_the_threads_language_as_it_was():
    kernel = ctypes.windll.kernel32
    before = kernel.GetThreadUILanguage()
    with driver_names.compiled_driver_names():
        assert kernel.GetThreadUILanguage() in (before, kernel.GetSystemDefaultUILanguage())
    assert kernel.GetThreadUILanguage() == before
