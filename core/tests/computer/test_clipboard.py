import ctypes

import pytest

from raphael_core.computer.clipboard import CF_UNICODETEXT, WindowsClipboard, copy_to_owner


class FakeUser32:
    def __init__(self, kernel32):
        self.calls = []
        self.open_failures = 0
        self.set_fails = False
        self.clipboard = None
        self.kernel32 = kernel32

    def OpenClipboard(self, owner):
        self.calls.append("open")
        if self.open_failures:
            self.open_failures -= 1
            return 0
        return 1

    def EmptyClipboard(self):
        self.calls.append("empty")
        self.clipboard = None
        return 1

    def SetClipboardData(self, fmt, handle):
        self.calls.append("set")
        if self.set_fails:
            return 0
        self.clipboard = (fmt, self.kernel32.read(handle))
        return handle

    def CloseClipboard(self):
        self.calls.append("close")
        return 1


class FakeKernel32:
    def __init__(self):
        self.buffers = {}
        self.freed = []
        self.locked = []
        self.unlocked = []
        self.fail_alloc = False
        self.fail_lock = False

    def GlobalAlloc(self, flags, size):
        if self.fail_alloc:
            return 0
        buffer = ctypes.create_string_buffer(size)
        address = ctypes.addressof(buffer)
        self.buffers[address] = (buffer, size)
        return address

    def GlobalLock(self, handle):
        self.locked.append(handle)
        return 0 if self.fail_lock else handle

    def GlobalUnlock(self, handle):
        self.unlocked.append(handle)
        return 1

    def GlobalFree(self, handle):
        self.freed.append(handle)
        return 0

    def read(self, handle):
        buffer, size = self.buffers[handle]
        return ctypes.string_at(ctypes.addressof(buffer), size)


class Rig:
    def __init__(self):
        self.kernel32 = FakeKernel32()
        self.user32 = FakeUser32(self.kernel32)
        self.sleeps = []
        self.clipboard = WindowsClipboard(user32=self.user32, kernel32=self.kernel32, sleep=self.sleeps.append)


@pytest.fixture
def rig():
    return Rig()


def test_text_is_put_on_the_clipboard_as_utf16_with_its_terminator(rig):
    rig.clipboard.copy_to_clipboard("台北 24°C ☁")
    fmt, data = rig.user32.clipboard
    assert fmt == CF_UNICODETEXT == 13
    assert data == "台北 24°C ☁\0".encode("utf-16-le")
    assert rig.user32.calls == ["open", "empty", "set", "close"]
    assert rig.kernel32.freed == []
    assert rig.kernel32.locked == rig.kernel32.unlocked


def test_a_clipboard_that_is_busy_is_tried_again_a_few_times(rig):
    rig.user32.open_failures = 3
    rig.clipboard.copy_to_clipboard("x")
    assert rig.user32.calls.count("open") == 4 and rig.user32.clipboard is not None
    assert len(rig.sleeps) == 3


def test_a_clipboard_that_stays_busy_is_an_error_and_the_memory_is_freed(rig):
    rig.user32.open_failures = 100
    with pytest.raises(OSError):
        rig.clipboard.copy_to_clipboard("x")
    assert rig.user32.clipboard is None
    assert len(rig.kernel32.freed) == 1 and "close" not in rig.user32.calls


def test_a_clipboard_that_refuses_the_data_is_closed_and_the_memory_freed(rig):
    rig.user32.set_fails = True
    with pytest.raises(OSError):
        rig.clipboard.copy_to_clipboard("x")
    assert rig.user32.calls[-1] == "close"
    assert len(rig.kernel32.freed) == 1


@pytest.mark.parametrize("failing", ["fail_alloc", "fail_lock"])
def test_memory_that_cannot_be_had_is_an_error(rig, failing):
    setattr(rig.kernel32, failing, True)
    with pytest.raises(OSError):
        rig.clipboard.copy_to_clipboard("x")
    assert rig.user32.calls == []


def test_the_mac_puts_text_on_the_clipboard_in_utf8_with_pbcopy(monkeypatch):
    recorded = []
    monkeypatch.setattr("sys.platform", "darwin")
    monkeypatch.setattr("subprocess.run", lambda args, **kw: recorded.append((args, kw)))
    copy_to_owner("拉斐爾 ok")
    [(args, options)] = recorded
    assert args == ["/usr/bin/pbcopy"]
    assert options["input"] == "拉斐爾 ok".encode()
    assert options["env"]["LANG"] == "en_US.UTF-8"
    assert options["check"]
