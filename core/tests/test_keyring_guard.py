import keyring
import keyring.backends.fail
import keyring.errors
import pytest
from keyring.backends.Windows import WinVaultKeyring

from raphael_core.brain.secrets import CredentialKeyStore


@pytest.fixture
def real_vault_forbidden(monkeypatch):
    def forbidden(self, *args, **kwargs):
        raise AssertionError("the real Windows Credential Manager was used")

    for name in ("get_password", "set_password", "delete_password"):
        monkeypatch.setattr(WinVaultKeyring, name, forbidden)


def test_a_credential_store_with_defaults_works_without_the_real_vault(real_vault_forbidden):
    store = CredentialKeyStore()
    store.set("sk-or-v1-abc")
    assert store.get() == "sk-or-v1-abc"
    store.clear()
    assert store.get() is None


@pytest.mark.parametrize("attempt", [1, 2])
def test_each_test_gets_a_new_empty_keyring(real_vault_forbidden, attempt):
    store = CredentialKeyStore()
    assert store.get() is None
    store.set(f"sk-or-v1-attempt-{attempt}")


def test_outside_a_test_the_keyring_refuses_every_use(memory_keyring):
    assert isinstance(memory_keyring.restored_afterwards, keyring.backends.fail.Keyring)
    with pytest.raises(keyring.errors.NoKeyringError):
        memory_keyring.restored_afterwards.get_password("Raphael", "openrouter")


def test_the_in_memory_keyring_keeps_what_an_overwrite_replaces(memory_keyring):
    keyring.set_password("Service", "user", "one")
    keyring.set_password("Service", "user", "two")
    assert keyring.get_password("Service", "user") == "two"
    assert memory_keyring.credentials == {
        "Service": ("user", "two"),
        "user@Service": ("user", "one"),
    }
    keyring.delete_password("Service", "user")
    assert memory_keyring.credentials == {}
    with pytest.raises(keyring.errors.PasswordDeleteError):
        keyring.delete_password("Service", "user")
