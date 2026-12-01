import contextlib
from typing import Protocol

from keyring.errors import PasswordDeleteError

from .. import keychain


class KeyStore(Protocol):
    def get(self) -> str | None:
        ...

    def set(self, key: str) -> None:
        ...

    def clear(self) -> None:
        ...

    def peek(self) -> "str | None | keychain._Unread":
        ...

    def filled(self) -> bool:
        ...


class CredentialKeyStore:
    def __init__(self, service: str = "Raphael", username: str = "openrouter", *, door=None) -> None:
        self._service = service
        self._username = username
        self._door = keychain if door is None else door

    def get(self) -> str | None:
        return self._door.read(self._service, self._username)

    def peek(self) -> "str | None | keychain._Unread":
        return self._door.peek(self._service, self._username)

    def filled(self) -> bool:
        return keychain.filled(self.peek())

    def set(self, key: str) -> None:
        self.clear()
        self._door.write(self._service, self._username, key)

    def clear(self) -> None:
        with contextlib.suppress(PasswordDeleteError):
            self._door.remove(self._service, self._username)


class MemoryKeyStore:
    def __init__(self) -> None:
        self._key: str | None = None

    def get(self) -> str | None:
        return self._key

    def peek(self) -> str | None:
        return self._key

    def filled(self) -> bool:
        return keychain.filled(self._key)

    def set(self, key: str) -> None:
        self._key = key

    def clear(self) -> None:
        self._key = None
