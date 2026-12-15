import pytest

from raphael_core.integrations.vault import (
    CHUNK_CHARS,
    CredentialVault,
    MemoryVault,
    delete_long,
    load_long,
    secret_name,
    server_secret_name,
    store_long,
)


@pytest.fixture(params=["memory", "credential"])
def vault(request):
    return MemoryVault() if request.param == "memory" else CredentialVault()


def test_a_secret_round_trips_and_is_removed(vault):
    assert vault.get("a:env:TOKEN") is None
    vault.set("a:env:TOKEN", "s3cret")
    assert vault.get("a:env:TOKEN") == "s3cret"
    vault.delete("a:env:TOKEN")
    vault.delete("a:env:TOKEN")
    assert vault.get("a:env:TOKEN") is None


def test_setting_a_secret_again_replaces_it(vault):
    vault.set("a:env:TOKEN", "old")
    vault.set("a:env:TOKEN", "new")
    assert vault.get("a:env:TOKEN") == "new"


def test_each_secret_is_a_credential_of_its_own(memory_keyring):
    vault = CredentialVault()
    vault.set(secret_name("a", "env", "TOKEN"), "one")
    vault.set(secret_name("a", "header", "Authorization"), "two")
    vault.set(secret_name("b", "env", "TOKEN"), "three")
    assert sorted(memory_keyring.credentials) == [
        "Raphael plugin a:env:TOKEN",
        "Raphael plugin a:header:Authorization",
        "Raphael plugin b:env:TOKEN",
    ]
    assert vault.get(secret_name("a", "env", "TOKEN")) == "one"


def test_replacing_a_secret_leaves_exactly_one_credential(memory_keyring):
    vault = CredentialVault()
    vault.set("a:env:TOKEN", "old")
    vault.set("a:env:TOKEN", "new")
    assert memory_keyring.credentials == {"Raphael plugin a:env:TOKEN": ("secret", "new")}
    vault.delete("a:env:TOKEN")
    assert memory_keyring.credentials == {}


def test_the_openrouter_key_is_not_touched(memory_keyring):
    from raphael_core.brain.secrets import CredentialKeyStore

    CredentialKeyStore().set("sk-or-v1-abc")
    vault = CredentialVault()
    vault.set("a:env:TOKEN", "one")
    vault.delete("a:env:TOKEN")
    assert memory_keyring.credentials == {"Raphael": ("openrouter", "sk-or-v1-abc")}


def test_a_secret_of_any_length_is_kept_whole_in_pieces_the_credential_manager_can_hold(vault, memory_keyring):
    whole = "".join(chr(0x1F600 + i % 50) + chr(0x4E00 + i % 500) + "k" for i in range(3000))
    vault.set("a:env:TOKEN", whole)
    assert vault.get("a:env:TOKEN") == whole and vault.has("a:env:TOKEN") and vault.filled("a:env:TOKEN")
    assert all(len(secret.encode("utf-16-le")) <= 2560 for _, secret in memory_keyring.credentials.values())
    vault.set("a:env:TOKEN", "short")
    assert vault.get("a:env:TOKEN") == "short"
    vault.delete("a:env:TOKEN")
    assert vault.get("a:env:TOKEN") is None and memory_keyring.credentials == {}


def test_a_shorter_secret_leaves_none_of_the_longer_ones_pieces(memory_keyring):
    vault = CredentialVault()
    vault.set("a:env:TOKEN", "k" * 5000)
    assert len(memory_keyring.credentials) > 5
    vault.set("a:env:TOKEN", "short")
    assert list(memory_keyring.credentials.values()) == [("secret", "short")]


def test_a_long_value_is_split_over_numbered_credentials(memory_keyring):
    vault = CredentialVault()
    value = "".join(chr(0x4E00 + i % 500) + "a" for i in range(1500))
    store_long(vault, "a:oauth:tokens", value)
    assert load_long(vault, "a:oauth:tokens") == value
    names = sorted(memory_keyring.credentials)
    assert len(names) > 3 and all(name.startswith("Raphael plugin a:oauth:tokens") for name in names)
    assert all(len(secret) <= CHUNK_CHARS for _, secret in memory_keyring.credentials.values())


def test_a_short_long_value_and_a_missing_one(vault):
    assert load_long(vault, "a:oauth:client") is None
    store_long(vault, "a:oauth:client", "short")
    assert load_long(vault, "a:oauth:client") == "short"


def test_storing_a_shorter_value_leaves_none_of_the_old_pieces(memory_keyring):
    vault = CredentialVault()
    store_long(vault, "a:oauth:tokens", "x" * 3000)
    store_long(vault, "a:oauth:tokens", "y" * 100)
    assert load_long(vault, "a:oauth:tokens") == "y" * 100
    assert len(memory_keyring.credentials) == 2


def test_deleting_a_long_value_removes_every_piece(memory_keyring):
    vault = CredentialVault()
    store_long(vault, "a:oauth:tokens", "x" * 3000)
    delete_long(vault, "a:oauth:tokens")
    delete_long(vault, "a:oauth:tokens")
    assert memory_keyring.credentials == {}
    assert load_long(vault, "a:oauth:tokens") is None


def test_a_long_value_with_a_lost_piece_reads_as_nothing(vault):
    store_long(vault, "a:oauth:tokens", "x" * 3000)
    vault.delete("a:oauth:tokens#2")
    assert load_long(vault, "a:oauth:tokens") is None


def test_the_composio_key_header_is_read_from_the_one_saved_composio_key():
    from raphael_core.integrations.config import ServerConfig
    composio = ServerConfig(id="connectors_composio", name="Composio", transport="http", url="https://x.composio.dev/mcp",
                            headers=["x-api-key"], managed_by="composio", header_refs={"x-api-key": "connectors:composio:key"})
    own = ServerConfig(id="mine", name="Mine", transport="http", url="https://example.com/mcp", headers=["x-api-key"],
                       header_refs={"x-api-key": "connectors:composio:key"})
    assert server_secret_name(composio, "header", "x-api-key") == "connectors:composio:key"
    assert server_secret_name(own, "header", "x-api-key") == secret_name("mine", "header", "x-api-key")
    assert server_secret_name(composio, "env", "x-api-key") == secret_name("connectors_composio", "env", "x-api-key")
