from typing import Protocol

from keyring.errors import PasswordDeleteError

from .. import keychain

SERVICE_PREFIX = "Raphael plugin"
MAX_SECRET_CHARS = 1000


class SecretTooLong(ValueError):
    pass


class SecretVault(Protocol):
    def get(self, name: str) -> str | None:
        ...

    def set(self, name: str, value: str) -> None:
        ...

    def delete(self, name: str) -> None:
        ...

    def has(self, name: str) -> bool:
        ...

    def filled(self, name: str) -> bool:
        ...

    def read_in_run(self, name: str) -> bool:
        ...


def secret_name(server_id: str, kind: str, key: str) -> str:
    return f"{server_id}:{kind}:{key}"


def server_secret_name(server, kind: str, key: str) -> str:
    reference = server.header_refs.get(key) if kind == "header" and server.managed_by == "composio" else None
    return reference or secret_name(server.id, kind, key)


CHUNK_CHARS = 800


def _checked(value: str) -> str:
    if len(value) > MAX_SECRET_CHARS:
        raise SecretTooLong(f"A secret holds at most {MAX_SECRET_CHARS} characters")
    return value


def store_long(vault: SecretVault, name: str, value: str) -> None:
    before = _piece_count(vault, name)
    pieces = [value[i : i + CHUNK_CHARS] for i in range(0, len(value), CHUNK_CHARS)] or [""]
    for number, piece in enumerate(pieces, start=1):
        vault.set(f"{name}#{number}", piece)
    vault.set(name, str(len(pieces)))
    for number in range(len(pieces) + 1, before + 1):
        vault.delete(f"{name}#{number}")


def load_long(vault: SecretVault, name: str) -> str | None:
    count = _piece_count(vault, name)
    if count == 0:
        return None
    pieces = [vault.get(f"{name}#{number}") for number in range(1, count + 1)]
    return None if any(piece is None for piece in pieces) else "".join(p for p in pieces if p is not None)


def delete_long(vault: SecretVault, name: str) -> None:
    for number in range(1, _piece_count(vault, name) + 1):
        vault.delete(f"{name}#{number}")
    vault.delete(name)


def _piece_count(vault: SecretVault, name: str) -> int:
    count = vault.get(name)
    return int(count) if count is not None and count.isdigit() and int(count) <= 1000 else 0


class CredentialVault:
    _USERNAME = "secret"

    def _service(self, name: str) -> str:
        return f"{SERVICE_PREFIX} {name}"

    def get(self, name: str) -> str | None:
        return keychain.read(self._service(name), self._USERNAME)

    def has(self, name: str) -> bool:
        return keychain.has(self._service(name), self._USERNAME)

    def filled(self, name: str) -> bool:
        return keychain.filled(keychain.peek(self._service(name), self._USERNAME))

    def read_in_run(self, name: str) -> bool:
        return isinstance(keychain.peek(self._service(name), self._USERNAME), str)

    def set(self, name: str, value: str) -> None:
        _checked(value)
        self.delete(name)
        keychain.write(self._service(name), self._USERNAME, value)

    def delete(self, name: str) -> None:
        service = self._service(name)
        try:
            keychain.remove(service, self._USERNAME)
        except PasswordDeleteError as error:
            cause = error.__cause__
            if cause is not None and cause.args and cause.args[0] == keychain.NOT_FOUND:
                return
            if keychain.has(service, self._USERNAME):
                raise


class MemoryVault:
    def __init__(self) -> None:
        self._secrets: dict[str, str] = {}

    def get(self, name: str) -> str | None:
        return self._secrets.get(name)

    def set(self, name: str, value: str) -> None:
        self._secrets[name] = _checked(value)

    def delete(self, name: str) -> None:
        self._secrets.pop(name, None)

    def has(self, name: str) -> bool:
        return name in self._secrets

    def filled(self, name: str) -> bool:
        return keychain.filled(self._secrets.get(name))

    def read_in_run(self, name: str) -> bool:
        return name in self._secrets

    def names(self) -> list[str]:
        return sorted(self._secrets)
