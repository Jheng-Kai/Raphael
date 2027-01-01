import base64
import contextlib
import logging
import re
import secrets
import threading
import time
from collections.abc import Callable
from pathlib import Path

import keyring
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from keyring.errors import KeyringError, KeyringLocked, PasswordDeleteError

from ._sealed import Document, SealedFile, SealedStoreError

logger = logging.getLogger(__name__)

class _Unread:
    def __repr__(self) -> str:
        return "UNREAD"


UNREAD = _Unread()
TELL_EVERY_S = 60.0
_DENIED = {-128, -25293}
NOT_FOUND = -25300
_MASTER_SERVICE = "Raphael Safe Storage"


class _MissingMaster(SealedStoreError):
    pass


class Refused(KeyringLocked):
    pass


def _was_refused(error: KeyringError) -> bool:
    if isinstance(error, KeyringLocked):
        return True
    cause = error.__cause__
    return bool(cause is not None and cause.args and cause.args[0] in _DENIED)


def _keychain_backend(backend: object) -> bool:
    try:
        from keyring.backends import macOS
    except Exception:
        return False
    return isinstance(backend, macOS.Keyring)


def _attributes_kept(service: str, account: str) -> bool:
    from ctypes import byref, c_void_p

    from keyring.backends.macOS import api

    found = api._found
    release = found.CFRelease
    release.argtypes, release.restype = (c_void_p,), None
    owned = [api.create_cf(service), api.create_cf(account), api.create_cf(True)]
    names = ("kSecClass", "kSecMatchLimit", "kSecAttrService", "kSecAttrAccount", "kSecReturnAttributes")
    values = (api.k_("kSecClassGenericPassword"), api.k_("kSecMatchLimitOne"), *owned)
    query = found.CFDictionaryCreate(None, (c_void_p * len(names))(*map(api.k_, names)), (c_void_p * len(values))(*values),
                                     len(names), found.kCFTypeDictionaryKeyCallBacks, found.kCFTypeDictionaryValueCallBacks)
    result = c_void_p()
    try:
        status = api.SecItemCopyMatching(query, byref(result))
    finally:
        for value in (query, result.value, *owned):
            if value:
                release(value)
    if status == 0:
        return True
    if status == api.error.item_not_found:
        return False
    raise KeyringError(f"Can't look in the keychain: {status}")


class Keychain:
    def __init__(self, *, asks: bool | None = None, look: Callable[[str, str], bool] | None = None,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._asks = asks
        self._look = look
        self._clock = clock
        self._state = threading.Lock()
        self._asking = threading.Lock()
        self._backend: object = None
        self._file: SealedFile | None = None
        self._cipher: AESGCM | None = None
        self._kept: dict[tuple[str, str], str] = {}
        self._present: dict[tuple[str, str], bool] = {}
        self._refused = False
        self._told_at: float | None = None
        self._lookup_failed = False
        self.on_key_missing: Callable[[Path], None] = lambda path: None
        self.on_refused: Callable[[], None] = lambda: None

    def seal(self, path: Path | None) -> None:
        with self._asking, self._state:
            self._file = SealedFile(path) if path is not None else None
            self._cipher = None
            self._kept.clear()
            self._present.clear()
            self._refused, self._told_at = False, None

    def _asks_now(self) -> bool:
        backend = keyring.get_keyring()
        with self._state:
            if backend is not self._backend:
                self._backend, self._kept, self._present, self._refused, self._told_at = backend, {}, {}, False, None
                self._cipher = None
                if self._file is not None:
                    self._file = SealedFile(self._file.path)
        return _keychain_backend(backend) if self._asks is None else self._asks

    def asks(self) -> bool:
        return self._asks_now()

    @property
    def refused(self) -> bool:
        self._asks_now()
        with self._state:
            return self._refused

    def ask_again(self) -> None:
        with self._state:
            self._refused, self._told_at = False, None

    def _tell(self) -> None:
        with self._state:
            now = self._clock()
            if self._told_at is not None and now - self._told_at < TELL_EVERY_S:
                return
            self._told_at = now
        try:
            self.on_refused()
        except Exception:
            pass

    def read(self, service: str, account: str) -> str | None:
        if not self._asks_now():
            with self._asking:
                return _read_whole(service, account)
        with self._asking:
            store = self._file
            if store is None:
                return self._read_item(service, account)
            try:
                known, value = self._sealed_value(store, store.load(), service, account)
            except _MissingMaster:
                pass
            else:
                if known:
                    return value
                if not self._legacy_kept(service, account):
                    return None
            with store.editing() as doc:
                value = None
                try:
                    known, value = self._sealed_value(store, doc, service, account)
                    if not known:
                        value = self._read_item(service, account)
                        if value is not None:
                            self._save(store, doc, service, account, value)
                except _MissingMaster:
                    self._tell_key_missing(store.path)
                return value

    def _sealed_value(self, store: SealedFile, doc: Document, service: str, account: str) -> tuple[bool, str | None]:
        if account in doc.names.get(service, ()):
            return True, doc.unlock(self._master(store, doc))[service][account]
        if account in doc.moved.get(service, ()):
            return True, None
        return False, None

    def _read_item(self, service: str, account: str) -> str | None:
        key = (service, account)
        with self._state:
            if key in self._kept:
                return self._kept[key]
            refused = self._refused
        if refused:
            self._tell()
            raise Refused("The owner refused Raphael the Keychain")
        try:
            value = keyring.get_password(service, account)
        except KeyringError as error:
            if not _was_refused(error):
                raise
            with self._state:
                self._refused = True
            self._tell()
            raise Refused("The owner refused Raphael the Keychain") from None
        with self._state:
            self._present[key] = value is not None
            if value is not None:
                self._kept[key] = value
        return value

    def _master(self, store: SealedFile, doc: Document) -> AESGCM:
        if self._cipher is None:
            account = str(store.path.parent)
            encoded = self._read_item(_MASTER_SERVICE, account)
            if encoded is None:
                if doc.box is not None:
                    raise _MissingMaster("Missing master key")
                raw = secrets.token_bytes(32)
                self._save_master(store, raw)
            else:
                try:
                    raw = base64.b64decode(encoded, validate=True)
                    if len(raw) != 32:
                        raise ValueError
                except ValueError:
                    raise SealedStoreError("Invalid master key") from None
            self._cipher = AESGCM(raw)
        return self._cipher

    def _save_master(self, store: SealedFile, raw: bytes) -> None:
        keyring.set_password(_MASTER_SERVICE, str(store.path.parent), base64.b64encode(raw).decode("ascii"))

    @contextlib.contextmanager
    def _open_for_change(self, store: SealedFile, doc: Document):
        try:
            cipher = self._master(store, doc)
        except _MissingMaster:
            raw = secrets.token_bytes(32)
            cipher = AESGCM(raw)
            with store.set_aside() as backup:
                yield Document({}, doc.moved, None), cipher
                self._save_master(store, raw)
            self._cipher = cipher
            self._tell_key_missing(backup)
        else:
            doc.unlock(cipher)
            yield doc, cipher

    def _tell_key_missing(self, path: Path) -> None:
        with contextlib.suppress(Exception):
            self.on_key_missing(path)

    def _save(self, store: SealedFile, doc: Document, service: str, account: str, value: str | None, *, cipher=None) -> None:
        if cipher is None:
            cipher = self._master(store, doc)
        values = doc.unlock(cipher).copy()
        accounts = values.get(service, {}).copy()
        if value is None:
            accounts.pop(account, None)
        else:
            accounts[account] = value
        if accounts:
            values[service] = accounts
        else:
            values.pop(service, None)
        moved = {**doc.moved, service: sorted({*doc.moved.get(service, ()), account})}
        store.save(cipher, values, moved)

    def _legacy_kept(self, service: str, account: str) -> bool:
        return service != _MASTER_SERVICE and self._kept_now(service, account)

    def _sealed_peek(self, store: SealedFile, service: str, account: str) -> str | None | _Unread:
        doc = store.load()
        cipher = self._cipher
        if cipher is not None and doc.box is not None:
            doc.unlock(cipher)
        if account in doc.names.get(service, ()):
            return UNREAD if doc.values is None else doc.values[service][account]
        if account in doc.moved.get(service, ()):
            return None
        return UNREAD if self._legacy_kept(service, account) else None

    def _kept_now(self, service: str, account: str) -> bool:
        key = (service, account)
        with self._state:
            if key in self._kept:
                return True
            present = self._present.get(key)
        if present is None:
            present = (self._look or _attributes_kept)(service, account)
            with self._state:
                self._present[key] = present
        return present

    def peek(self, service: str, account: str) -> "str | None | _Unread":
        if not self._asks_now():
            with self._asking:
                return _read_whole(service, account)
        try:
            store = self._file
            if store is not None:
                return self._sealed_peek(store, service, account)
            with self._state:
                if (service, account) in self._kept:
                    return self._kept[(service, account)]
            present = self._kept_now(service, account)
        except Exception as error:
            with self._state:
                first, self._lookup_failed = not self._lookup_failed, True
            if first:
                logger.warning("The Keychain could not say whether an item is kept: %s", type(error).__name__)
            return UNREAD
        return UNREAD if present else None

    def has(self, service: str, account: str) -> bool:
        if not self._asks_now():
            return keyring.get_password(service, account) is not None
        store = self._file
        if store is not None:
            return self._sealed_peek(store, service, account) is not None
        return self._kept_now(service, account)

    def write(self, service: str, account: str, value: str) -> None:
        asks = self._asks_now()
        with self._asking:
            if asks and self._file is not None:
                with self._file.editing() as doc:
                    with self._open_for_change(self._file, doc) as (current, cipher):
                        self._save(self._file, current, service, account, value, cipher=cipher)
                return
            if not asks:
                _write_whole(service, account, value)
                return
            keyring.set_password(service, account, value)
            if asks:
                with self._state:
                    self._kept[(service, account)], self._present[(service, account)] = value, True

    def remove(self, service: str, account: str) -> None:
        asks = self._asks_now()
        with self._asking:
            store = self._file
            if not asks:
                _remove_whole(service, account)
                return
            if store is None:
                self._delete_item(service, account, asks)
                return
            with store.editing() as doc:
                present = account in doc.names.get(service, ())
                legacy = service != _MASTER_SERVICE and (self._look or _attributes_kept)(service, account)
                if not present and not legacy:
                    raise PasswordDeleteError("No such item")
                with self._open_for_change(store, doc) as (current, cipher):
                    if legacy:
                        try:
                            self._delete_item(service, account, True)
                        except PasswordDeleteError as error:
                            cause = error.__cause__
                            if not (cause and cause.args and cause.args[0] == NOT_FOUND):
                                if not present and doc.knows(service, account):
                                    raise KeyringError(type(error).__name__) from None
                                raise
                    self._save(store, current, service, account, None, cipher=cipher)

    def _delete_item(self, service: str, account: str, asks: bool) -> None:
        try:
            keyring.delete_password(service, account)
        finally:
            if asks:
                with self._state:
                    self._kept.pop((service, account), None)
                    self._present.pop((service, account), None)


PIECE_CHARS = 600
PIECES = "raphael-pieces-v1:"


def _piece_names(service: str, value: str | None) -> list[str]:
    if value is None or not value.startswith(PIECES):
        return []
    token, _, count = value[len(PIECES):].partition(":")
    if not re.fullmatch(r"[0-9a-f]{32}", token) or not count.isdigit() or int(count) < 1:
        raise KeyringError("Invalid pieces of a credential")
    return [f"{service}#{token}:{number}" for number in range(int(count))]


def _write_whole(service: str, account: str, value: str) -> None:
    old = _piece_names(service, keyring.get_password(service, account))
    new: list[str] = []
    try:
        if len(value) <= PIECE_CHARS and not value.startswith(PIECES):
            keyring.set_password(service, account, value)
        else:
            pieces = [value[i : i + PIECE_CHARS] for i in range(0, len(value), PIECE_CHARS)]
            manifest = f"{PIECES}{secrets.token_hex(16)}:{len(pieces)}"
            new = _piece_names(service, manifest)
            for name, piece in zip(new, pieces, strict=True):
                keyring.set_password(name, account, piece)
            keyring.set_password(service, account, manifest)
    except Exception:
        for name in new:
            with contextlib.suppress(Exception):
                keyring.delete_password(name, account)
        raise
    for name in old:
        with contextlib.suppress(PasswordDeleteError):
            keyring.delete_password(name, account)


def _read_whole(service: str, account: str) -> str | None:
    value = keyring.get_password(service, account)
    names = _piece_names(service, value)
    if not names:
        return value
    pieces = [keyring.get_password(name, account) for name in names]
    return None if None in pieces else "".join(piece or "" for piece in pieces)


def _remove_whole(service: str, account: str) -> None:
    for name in _piece_names(service, keyring.get_password(service, account)):
        with contextlib.suppress(PasswordDeleteError):
            keyring.delete_password(name, account)
    keyring.delete_password(service, account)


DOOR = Keychain()


def read(service: str, account: str) -> str | None:
    return DOOR.read(service, account)


def peek(service: str, account: str) -> "str | None | _Unread":
    return DOOR.peek(service, account)


def has(service: str, account: str) -> bool:
    return DOOR.has(service, account)


def write(service: str, account: str, value: str) -> None:
    DOOR.write(service, account, value)


def remove(service: str, account: str) -> None:
    DOOR.remove(service, account)


def asks() -> bool:
    return DOOR.asks()


def filled(value: "str | None | _Unread") -> bool:
    return value is UNREAD or bool(isinstance(value, str) and value.strip())
