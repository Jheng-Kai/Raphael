import os
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing

import keyring.errors
import pytest

from raphael_core import keychain
from raphael_core.brain.db import connect
from raphael_core.brain.openrouter import KeyInfo
from raphael_core.brain.providers.secrets import ProviderCredentialStore
from raphael_core.brain.secrets import CredentialKeyStore
from raphael_core.brain.service import Brain
from raphael_core.router import Router

from test_keychain import asking as asking, fresh_door, refuse, sealed as sealed

FIRST, AGAIN = "sk-or-v1-first", "sk-or-v1-again"


class OpenRouter:
    async def key_info(self, key=None, timeout_s=5.0):
        return KeyInfo(label="mine", limit=None, limit_remaining=None, limit_reset=None, usage_daily=0.0, usage_monthly=0.0)


def running(conn, door):
    keys, router = CredentialKeyStore(door=door), Router()
    Brain(conn, OpenRouter(), keys).register(router)
    return keys, router


@pytest.mark.parametrize("since", ["nothing-changed", "macos-made-a-new-login-keychain", "the-data-folder-has-a-new-path"])
async def test_a_key_can_be_saved_again_when_the_old_ones_cannot_be_read(asking, memory_keyring, tmp_path, since):
    data = tmp_path / "Raphael"
    data.mkdir()
    with closing(connect(":memory:")) as conn:
        keys, router = running(conn, fresh_door(asking, data / "secrets.bin"))
        assert (await router.call("secrets.set_openrouter_key", {"key": FIRST}))["valid"]
        assert keys.get() == FIRST

        if since == "macos-made-a-new-login-keychain":
            memory_keyring.credentials.clear()
        elif since == "the-data-folder-has-a-new-path":
            data = data.rename(tmp_path / "Moved")

        keys, router = running(conn, fresh_door(asking, data / "secrets.bin"))
        assert await router.call("secrets.status") == {"has_key": True}
        assert (await router.call("secrets.set_openrouter_key", {"key": AGAIN}))["valid"]
        assert keys.get() == AGAIN


def lose_master(door, path):
    door.write("app", "saved", "old")
    door.backend.delete_password("Raphael Safe Storage", str(path.parent))
    door.seal(path)
    return path.read_bytes()


def test_a_read_without_the_master_tells_the_owner_and_changes_no_file(asking, sealed):
    old = lose_master(asking, sealed)
    asking.backend.set_password("app", "older", "legacy")
    told, before = [], set(sealed.parent.iterdir())
    asking.on_key_missing = told.append
    assert asking.read("app", "saved") is None
    assert asking.read("app", "older") == "legacy"
    assert asking.read("app", "never-saved") is None
    assert told == [sealed, sealed]
    assert sealed.read_bytes() == old and set(sealed.parent.iterdir()) == before
    assert asking.backend.get_password("Raphael Safe Storage", str(sealed.parent)) is None


def test_a_master_that_comes_back_opens_the_same_file(asking, sealed):
    asking.write("app", "saved", "kept")
    master = asking.backend.get_password("Raphael Safe Storage", str(sealed.parent))
    lose_master(asking, sealed)
    assert asking.read("app", "saved") is None
    asking.backend.set_password("Raphael Safe Storage", str(sealed.parent), master)
    assert asking.read("app", "saved") == "old"


def test_removing_what_was_never_saved_changes_no_file(asking, sealed):
    old = lose_master(asking, sealed)
    told = []
    asking.on_key_missing = told.append
    with pytest.raises(keyring.errors.PasswordDeleteError):
        asking.remove("app", "never-saved")
    assert not told and sealed.read_bytes() == old


@pytest.mark.parametrize("operation", ["write", "remove"])
def test_a_save_or_removal_without_the_master_starts_a_new_file_and_keeps_the_original(asking, sealed, operation):
    old = lose_master(asking, sealed)
    backups = []
    asking.on_key_missing = backups.append
    asking.reads.clear()
    assert asking.has("app", "saved") and asking.peek("app", "saved") is keychain.UNREAD
    assert not asking.reads and not backups and sealed.read_bytes() == old
    if operation == "write":
        asking.write("app", "another", "next")
    else:
        asking.remove("app", "saved")
    backup, = backups
    assert backup.parent == sealed.parent and backup != sealed and backup.read_bytes() == old
    assert sealed.is_file() and sealed.read_bytes() != old
    assert not asking.has("app", "saved")
    reopened = fresh_door(asking, sealed)
    assert reopened.read("app", "saved") is None
    assert reopened.read("app", "another") == ("next" if operation == "write" else None)
    reopened.write("app", "saved", "replacement")
    assert asking.read("app", "saved") == "replacement"
    assert backup.read_bytes() == old
    if os.name == "posix":
        assert not (backup.stat().st_mode | sealed.stat().st_mode) & 0o077


def test_a_new_file_keeps_each_old_one_and_does_not_bring_back_migrated_keys(asking, sealed):
    asking.backend.set_password("app", "saved", "legacy")
    first = lose_master(asking, sealed)
    backups = []
    asking.on_key_missing = backups.append
    asking.write("app", "another", "first")
    assert fresh_door(asking, sealed).read("app", "saved") is None
    second = lose_master(asking, sealed)
    asking.write("app", "another", "second")
    assert len(set(backups)) == 2
    assert [path.read_bytes() for path in backups] == [first, second]


@pytest.mark.parametrize("status", [-128, -25293, -25308, -25291])
def test_an_unanswered_keychain_read_never_moves_the_file(asking, sealed, monkeypatch, status):
    asking.write("app", "saved", "old")
    asking.seal(sealed)
    backups = []
    asking.on_key_missing = backups.append
    before = sealed.read_bytes(), set(sealed.parent.iterdir()), asking.backend.credentials.copy()
    failure = keyring.errors.KeyringLocked() if status == -128 else keyring.errors.KeyringError()
    failure.__cause__ = Exception(status)
    refuse(asking, monkeypatch, failure)
    with pytest.raises(keyring.errors.KeyringError):
        asking.read("app", "saved")
    with pytest.raises(keyring.errors.KeyringError):
        asking.write("app", "another", "new")
    with pytest.raises(keyring.errors.KeyringError):
        asking.remove("app", "saved")
    assert not backups and before == (sealed.read_bytes(), set(sealed.parent.iterdir()), asking.backend.credentials)


def test_a_failed_keychain_write_restores_the_old_file_and_can_be_retried(asking, sealed, monkeypatch):
    old = lose_master(asking, sealed)
    backups = []
    asking.on_key_missing = backups.append

    def failed(*args):
        raise keyring.errors.PasswordSetError()

    with monkeypatch.context() as patch:
        patch.setattr(asking.backend, "set_password", failed)
        with pytest.raises(keyring.errors.PasswordSetError):
            asking.write("app", "new", "value")
    assert not backups and sealed.read_bytes() == old and asking.has("app", "saved")
    asking.write("app", "new", "value")
    assert len(backups) == 1 and backups[0].read_bytes() == old
    assert fresh_door(asking, sealed).read("app", "new") == "value"


def test_a_provider_can_read_before_replacing_a_lost_key(asking, sealed):
    provider = ProviderCredentialStore("provider:example")
    provider.set("first")
    asking.backend.credentials.clear()
    asking.seal(sealed)
    provider.set("second")
    asking.seal(sealed)
    assert provider.get() == "second"


def test_a_master_that_another_writer_just_saved_is_used(asking, sealed, monkeypatch):
    asking.write("app", "saved", "kept")
    asking.seal(sealed)
    original = asking.backend.get_password
    backups = []
    asking.on_key_missing = backups.append

    def missing_once(service, account):
        monkeypatch.setattr(asking.backend, "get_password", original)
        return None

    monkeypatch.setattr(asking.backend, "get_password", missing_once)
    assert asking.read("app", "saved") == "kept"
    assert not backups


@pytest.mark.parametrize("subscribed", [True, False])
async def test_the_window_learns_where_the_encrypted_file_is(asking, sealed, subscribed):
    from raphael_core.app import App

    old = lose_master(asking, sealed)
    data = sealed.parent
    app = App(data_dir=data, models_dir=data / "models", memory_dir=data / "memory")
    events = []

    def receive(method, params):
        if method.startswith("keychain."):
            events.append((method, params))

    try:
        if subscribed:
            app.set_notifier(receive)
        for _ in range(2):
            assert asking.read("app", "saved") is None
        assert events == ([("keychain.key_missing", {"path": str(sealed)})] if subscribed else [])
        assert await app.call("secrets.status") == {"has_key": False, "locked_file": str(sealed)}
        asking.remove("app", "saved")
        backup, = data.glob("secrets.saved-*.bin")
        assert events[1:] == ([("keychain.key_missing", {"path": str(backup)})] if subscribed else [])
        assert await app.call("secrets.status") == {"has_key": False, "locked_file": str(backup)}
        assert backup.read_bytes() == old
    finally:
        await app.aclose()


@pytest.mark.parametrize("stage", ["archive", "replace"])
def test_a_failed_file_move_keeps_the_original_and_creates_no_master(asking, sealed, monkeypatch, stage):
    old = lose_master(asking, sealed)
    files = set(sealed.parent.iterdir())
    backups = []
    asking.on_key_missing = backups.append
    replace = os.replace

    def interrupted(source, target):
        if source == sealed and stage == "archive" or stage == "replace" and target == sealed and "saved-" not in source.name:
            raise PermissionError
        replace(source, target)

    monkeypatch.setattr(os, "replace", interrupted)
    with pytest.raises(PermissionError):
        asking.write("app", "new", "value")
    assert sealed.read_bytes() == old and set(sealed.parent.iterdir()) == files
    assert not backups and not asking.backend.credentials


def test_concurrent_writers_keep_both_new_keys_and_only_one_backup(asking, sealed):
    old = lose_master(asking, sealed)
    backups = []
    start = threading.Barrier(2)

    def save(account):
        door = fresh_door(asking, sealed)
        door.on_key_missing = backups.append
        start.wait(5)
        door.write("app", account, account)

    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(save, ["first", "second"]))
    assert len(backups) == 1 and backups[0].read_bytes() == old
    assert [asking.read("app", account) for account in ["first", "second"]] == ["first", "second"]


@pytest.mark.parametrize("operation", ["write", "remove"])
def test_failed_replacement_keeps_the_original_store_and_missing_master(asking, sealed, monkeypatch, operation):
    original = lose_master(asking, sealed)
    before = set(sealed.parent.iterdir())
    backups = []
    asking.on_key_missing = backups.append
    save = keychain.SealedFile.save

    def fail_after_save(store, cipher, values, moved):
        assert (values == {"app": {"another": "next"}} if operation == "write" else not values)
        save(store, cipher, values, moved)
        raise OSError("write failed")

    monkeypatch.setattr(keychain.SealedFile, "save", fail_after_save)
    with pytest.raises(OSError):
        if operation == "write":
            asking.write("app", "another", "next")
        else:
            asking.remove("app", "saved")
    assert sealed.read_bytes() == original and set(sealed.parent.iterdir()) == before
    assert asking.backend.get_password("Raphael Safe Storage", str(sealed.parent)) is None
    assert not backups
