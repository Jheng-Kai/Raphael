import asyncio
import gc
import os
import sqlite3
from collections.abc import Iterator
from pathlib import Path

import keyring
import keyring.backend
import keyring.backends.fail
import keyring.errors
import pytest
import shard_durations

from raphael_core.brain import db


class MemoryKeyring(keyring.backend.KeyringBackend):
    priority = 0

    def __init__(self) -> None:
        super().__init__()
        self.credentials: dict[str, tuple[str, str]] = {}
        self.restored_afterwards: keyring.backend.KeyringBackend | None = None

    def get_password(self, service, username):
        found = self.credentials.get(service)
        if found is None or found[0] != username:
            found = self.credentials.get(f"{username}@{service}")
        return None if found is None else found[1]

    def set_password(self, service, username, password):
        existing = self.credentials.get(service)
        if existing is not None:
            self.credentials[f"{existing[0]}@{service}"] = existing
        self.credentials[service] = (username, password)

    def delete_password(self, service, username):
        deleted = False
        for target in (service, f"{username}@{service}"):
            found = self.credentials.get(target)
            if found is not None and found[0] == username:
                del self.credentials[target]
                deleted = True
        if not deleted:
            raise keyring.errors.PasswordDeleteError(service)


def pytest_configure(config):
    keyring.set_keyring(keyring.backends.fail.Keyring())


@pytest.fixture(autouse=True)
def private_default_cli_home(tmp_path, monkeypatch):
    from raphael_core.agent.cli.discovery import CliBrains
    from raphael_core.integrations.imports import McpImports

    original_brains, original_imports = CliBrains.__init__, McpImports.__init__

    def brains_init(self, *, home=None, environ=None, **kwargs):
        if home is None:
            home = tmp_path / "default-cli-home"
            if environ is None:
                environ = {key: value for key, value in os.environ.items() if key != "CODEX_HOME"}
        original_brains(self, home=home, environ=environ, **kwargs)

    def imports_init(self, home=None):
        original_imports(self, home=tmp_path / "default-cli-home" if home is None else home)

    monkeypatch.setattr(CliBrains, "__init__", brains_init)
    monkeypatch.setattr(McpImports, "__init__", imports_init)


@pytest.fixture(autouse=True)
def no_window_from_another_test(monkeypatch):
    from raphael_core.brain import windows

    monkeypatch.setattr(windows, "_reported", {}, raising=False)
    monkeypatch.setattr(windows, "_catalog", None, raising=False)


@pytest.fixture(autouse=True)
def memory_keyring():
    backend = MemoryKeyring()
    backend.restored_afterwards = keyring.get_keyring()
    keyring.set_keyring(backend)
    yield backend
    keyring.set_keyring(backend.restored_afterwards)


@pytest.fixture(autouse=True)
def no_first_word_by_the_clock(monkeypatch):
    from raphael_core.agent import first_word

    async def never(seconds):
        await asyncio.Event().wait()

    monkeypatch.setattr(first_word, "wait", never)


@pytest.fixture(autouse=True)
def collect_garbage_after_each_test():
    yield
    gc.collect()


@pytest.fixture
def lock_file() -> Iterator:
    undo = []

    def lock(path: Path) -> None:
        if os.name == "nt":
            import ctypes
            from ctypes import wintypes
            kernel = ctypes.WinDLL("kernel32", use_last_error=True)
            kernel.CreateFileW.restype = wintypes.HANDLE
            kernel.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                                           wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
            handle = kernel.CreateFileW(str(path), 0x80000000, 0, None, 3, 0x80, None)
            assert handle not in (None, wintypes.HANDLE(-1).value), ctypes.get_last_error()
            undo.append(lambda: kernel.CloseHandle(handle))
        else:
            mode = path.stat().st_mode
            path.chmod(0)
            undo.append(lambda: path.chmod(mode))
        try:
            path.read_bytes()
        except PermissionError:
            return
        pytest.skip("this PC lets the file be read though it is locked")

    yield lock
    for release in reversed(undo):
        release()


@pytest.fixture
def conn() -> Iterator[sqlite3.Connection]:
    connection = db.connect(":memory:")
    yield connection
    connection.close()


def pytest_collection_modifyitems(config, items):
    keep_this_share(config, items)
    skip_model_tests(items)


def keep_this_share(config, items) -> None:
    wanted = os.environ.get("RAPHAEL_TEST_SHARE")
    if not wanted:
        return
    try:
        index, total = (int(part) for part in wanted.split("/"))
    except ValueError:
        raise pytest.UsageError(f"RAPHAEL_TEST_SHARE must look like 3/8, not {wanted!r}") from None
    if not 1 <= index <= total:
        raise pytest.UsageError(f"RAPHAEL_TEST_SHARE must name a share from 1 to {total}")
    files = [item.nodeid.split("::", 1)[0] for item in items]
    share = deal_files(files, total, shard_durations.read_record(shard_durations.RECORD))
    kept, dropped = [], []
    for item, file in zip(items, files, strict=True):
        (kept if share[file] == index else dropped).append(item)
    config.hook.pytest_deselected(items=dropped)
    items[:] = kept


def deal_files(files: list[str], shares: int, seconds: dict[str, float] | None = None) -> dict[str, int]:
    tests: dict[str, int] = {}
    for file in files:
        tests[file] = tests.get(file, 0) + 1
    return shard_durations.deal(tests, shares, seconds)


_RECORDED: dict[str, float] = {}


def pytest_runtest_logreport(report) -> None:
    if os.environ.get("RAPHAEL_RECORD_DURATIONS"):
        file = report.nodeid.split("::", 1)[0]
        _RECORDED[file] = _RECORDED.get(file, 0.0) + report.duration


def pytest_sessionfinish(session) -> None:
    target = os.environ.get("RAPHAEL_RECORD_DURATIONS")
    if target and _RECORDED:
        shard_durations.merge_into(Path(target), _RECORDED)


def skip_model_tests(items) -> None:
    if os.environ.get("RAPHAEL_TEST_MODELS") == "1":
        return
    skip = pytest.mark.skip(reason="needs the speech models: set RAPHAEL_TEST_MODELS=1")
    for item in items:
        if item.get_closest_marker("models"):
            item.add_marker(skip)
