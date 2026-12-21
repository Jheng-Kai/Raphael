import asyncio
import json
import secrets

import pytest

from raphael_core.agent.history import AgentHistory
from raphael_core.brain import db
from raphael_core.computer import vm as vm_module
from raphael_core.computer.logins import redact_values
from raphael_core.computer.vault_entries import VaultEntries, key_name_ok
from raphael_core.computer.vm import Docker, Result, VmError, _withheld, exec_args
from raphael_core.computer.vm_tools import EXEC, VmTools, vm_scope
from raphael_core.connectors.secret_cards import SecretCards
from raphael_core.integrations.vault import CredentialVault
from raphael_core.protocol import RpcError
from raphael_core.router import Router
from raphael_core.services.attachment_store import AttachmentStore

from .test_vm import Bridge, EmptyHub, desktop  # noqa: F401


class Vault:
    def __init__(self):
        self.values = {}

    def get(self, key):
        return self.values.get(key)

    def has(self, key):
        return key in self.values

    def set(self, key, value):
        self.values[key] = value

    def delete(self, key):
        self.values.pop(key, None)


def make_key():
    return "sk-or-v1-" + secrets.token_hex(16)


def legacy_key(entries, name, value):
    identifier = secrets.token_hex(8)
    credential = "computer-entry:" + identifier
    entries.vault.set(credential, json.dumps({"value": value}))
    with entries.conn:
        entries.conn.execute("INSERT INTO vault_entries(id,kind,label,hint,origin,credential) VALUES (?,?,?,?,?,?)",
                             (identifier, "key", name, "program", "", credential))
    return identifier, credential


def everything(conn, *extra):
    rows = [[list(row) for row in conn.execute(f'SELECT * FROM "{table}"')]
            for (table,) in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()]
    return json.dumps([rows, extra], default=str)


def test_a_key_is_kept_in_the_vault_and_listed_without_its_value(conn):
    vault, value = Vault(), make_key()
    entries = VaultEntries(vault, conn=conn)
    identifier = entries.put_key(3, "OPENROUTER_API_KEY", "the price script", value)
    assert [(row["kind"], row["label"], row["hint"]) for row in entries.entries()] == [
        ("key", "OPENROUTER_API_KEY", "the price script")]
    assert value not in everything(conn, entries.entries(), entries.choices())
    assert value in "".join(vault.values.values())
    assert entries.key_values(3, ["OPENROUTER_API_KEY"]) == ({"OPENROUTER_API_KEY": value}, [])
    again = make_key()
    entries.put_key(3, "OPENROUTER_API_KEY", "the price script", again)
    assert len(entries.entries()) == 1 and len(vault.values) == 1 and identifier not in {row["id"] for row in entries.entries()}
    assert entries.key_values(3, ["OPENROUTER_API_KEY"])[0] == {"OPENROUTER_API_KEY": again}
    entries.remove(entries.entries()[0]["id"])
    assert entries.entries() == [] and vault.values == {}
    assert entries.key_values(3, ["OPENROUTER_API_KEY"]) == ({}, ["OPENROUTER_API_KEY"])


def test_a_key_one_member_saves_reaches_every_member(conn):
    entries = VaultEntries(Vault(), conn=conn)
    value = make_key()
    entries.put_key(3, "OPENROUTER_API_KEY", "p", value)
    for member in (0, 3, 4):
        assert entries.key_values(member, ["OPENROUTER_API_KEY"]) == ({"OPENROUTER_API_KEY": value}, [])


def test_saving_a_key_again_replaces_every_earlier_copy_of_its_name_and_leaves_other_names(conn):
    vault = Vault()
    entries = VaultEntries(vault, conn=conn)
    name = "PROGRAM_KEY"
    _, stale = legacy_key(entries, name, make_key())
    _, older = legacy_key(entries, name, make_key())
    other, other_credential = legacy_key(entries, "OTHER_KEY", make_key())
    replacement = make_key()
    current = entries.put_key(5, name, "program", replacement)
    assert {row["id"] for row in entries.entries()} == {current, other}
    assert not vault.has(stale) and not vault.has(older) and vault.has(other_credential)
    assert entries.key_values(4, [name]) == ({name: replacement}, [])


def test_startup_keeps_the_newest_key_of_each_name_and_removes_the_old_credentials(conn, caplog):
    vault = Vault()
    entries = VaultEntries(vault, conn=conn)
    older = make_key()
    olds = [legacy_key(entries, "PROGRAM_KEY", value)[1] for value in (older, older, make_key())]
    newest = legacy_key(entries, "PROGRAM_KEY", make_key())
    other = legacy_key(entries, "OTHER_KEY", make_key())
    with caplog.at_level("INFO"):
        restarted = VaultEntries(vault, conn=conn)
        VaultEntries(vault, conn=conn)
    assert {row["id"] for row in restarted.entries()} == {newest[0], other[0]}
    assert not any(vault.has(credential) for credential in olds)
    assert vault.has(newest[1]) and vault.has(other[1])
    assert caplog.text.count("Duplicate vault keys removed: 3") == 1 and older not in caplog.text


def test_startup_can_retry_removing_a_duplicate_after_the_vault_refuses(conn, caplog, monkeypatch):
    vault = Vault()
    entries = VaultEntries(vault, conn=conn)
    old_id, old = legacy_key(entries, "PROGRAM_KEY", make_key())
    newest, _ = legacy_key(entries, "PROGRAM_KEY", make_key())

    def refuse(_):
        raise RuntimeError("Deletion refused")

    with caplog.at_level("INFO"), monkeypatch.context() as patch:
        patch.setattr(vault, "delete", refuse)
        restarted = VaultEntries(vault, conn=conn)
        assert vault.has(old) and {row["id"] for row in restarted.entries()} == {old_id, newest}
        assert restarted.key_entry("PROGRAM_KEY")["id"] == newest
    assert "Duplicate vault keys removed: 0; pending retry: 1" in caplog.text
    assert [row["id"] for row in VaultEntries(vault, conn=conn).entries()] == [newest] and not vault.has(old)


def test_removing_a_key_by_name_takes_every_copy_of_it_and_leaves_other_names(conn):
    vault = Vault()
    entries = VaultEntries(vault, conn=conn)
    _, old = legacy_key(entries, "PROGRAM_KEY", make_key())
    other = legacy_key(entries, "OTHER_KEY", make_key())
    current_id, current = legacy_key(entries, "PROGRAM_KEY", make_key())
    assert not entries.remove_key("PROGRAM_KEY", expected=other[0])
    assert not entries.remove_key("MISSING_KEY", expected=current_id)
    assert entries.remove_key("PROGRAM_KEY", expected=current_id)
    assert not entries.remove_key("PROGRAM_KEY", expected=current_id)
    assert not vault.has(old) and not vault.has(current)
    assert {row["id"] for row in entries.entries()} == {other[0]} and vault.has(other[1])


@pytest.mark.parametrize("action", ["remove", "rename"])
async def test_changing_the_current_key_in_safety_cannot_reactivate_a_pending_duplicate(conn, action):
    entries = VaultEntries(Vault(), conn=conn)
    name = "PROGRAM_KEY"
    _, stale = legacy_key(entries, name, make_key())
    current, credential = legacy_key(entries, name, make_key())
    router = Router()
    entries.register(router)
    if action == "remove":
        await router.call("vault.remove", {"id": current})
    else:
        await router.call("vault.update", {"id": current, "label": "NEW_NAME", "hint": ""})
    assert entries.key_values(0, [name]) == ({}, [name])
    assert not entries.vault.has(stale) and entries.vault.has(credential) is (action == "rename")


@pytest.mark.parametrize("name", ["PATH", "home", "LD_PRELOAD", "BASH_ENV", "RAPHAEL_X", "VNC_PW", "bad name", "A=B", "1KEY", "", "x" * 65, None, 5])
def test_a_key_is_never_given_under_a_name_the_shell_or_the_computer_reads(conn, name):
    assert not key_name_ok(name)
    with pytest.raises(ValueError):
        VaultEntries(Vault(), conn=conn).put_key(0, name, "p", make_key())


@pytest.mark.parametrize("value", ["", " padded-key-value ", "line\nbreak-key-value", "nul\x00-key-value", 5])
def test_a_value_that_is_not_a_key_is_refused_and_nothing_is_kept(conn, value):
    vault = Vault()
    with pytest.raises(ValueError):
        VaultEntries(vault, conn=conn).put_key(0, "SOME_KEY", "p", value)
    assert vault.values == {} and conn.execute("SELECT COUNT(*) FROM vault_entries").fetchone()[0] == 0


def test_a_one_character_secret_key_can_be_saved_and_is_given_whole_but_never_blanks_words(conn):
    vault = Vault()
    entries = VaultEntries(vault, conn=conn)
    entries.put_key(0, "API_KEY", "the API", "x")
    assert entries.redact(0, "extra text") == "extra text"
    assert entries.key_values(0, ["API_KEY"]) == ({"API_KEY": "x"}, [])
    assert entries.redact(0, "extra text") == "extra text"
    restarted = VaultEntries(vault, conn=conn)
    restarted.preload(1)
    assert restarted.redact(1, "extra text") == "extra text"


def test_credential_redaction_retries_a_failed_read(conn, monkeypatch):
    entries = VaultEntries(Vault(), conn=conn)
    first, second = make_key(), make_key()
    legacy_key(entries, "FIRST_KEY", first)
    _, credential = legacy_key(entries, "SECOND_KEY", second)
    read = entries.vault.get

    def locked(name):
        if name == credential:
            raise PermissionError()
        return read(name)

    with monkeypatch.context() as patch:
        patch.setattr(entries.vault, "get", locked)
        entries.prepare_credential_redaction()
        assert entries.credential_values == {first}
    entries.prepare_credential_redaction()
    assert entries.redact_credentials(f"{first} {second}") == "[private] [private]"
    assert entries.credentials_loaded


def test_credential_redaction_counts_a_key_with_no_saved_value_as_loaded(conn, monkeypatch):
    entries = VaultEntries(Vault(), conn=conn)
    kept = make_key()
    legacy_key(entries, "KEPT_KEY", kept)
    _, credential = legacy_key(entries, "GONE_KEY", make_key())
    entries.vault.delete(credential)
    entries.prepare_credential_redaction()
    assert entries.credentials_loaded and entries.credential_values == {kept}


def test_a_secret_key_of_six_characters_or_more_is_withheld_from_output(conn):
    vault = Vault()
    entries = VaultEntries(vault, conn=conn)
    entries.put_key(0, "API_KEY", "the API", "abcdef")
    entries.put_key(0, "SHORT_KEY", "the other API", "abcde")
    text = "Use abcdef after abcdex."
    assert entries.redact(0, text) == "Use [private] after abcdex."
    restarted = VaultEntries(vault, conn=conn)
    assert restarted.key_values(0, ["API_KEY", "SHORT_KEY"]) == ({"API_KEY": "abcdef", "SHORT_KEY": "abcde"}, [])
    assert restarted.redact(0, text) == "Use [private] after abcdex."
    restarted.preload(1)
    assert restarted.redact(1, text) == "Use [private] after abcdex."


def test_a_secret_key_of_four_or_five_characters_is_withheld_where_it_stands_alone(conn):
    vault = Vault()
    entries = VaultEntries(vault, conn=conn)
    entries.put_key(0, "DOOR_PIN", "the door", "k3y9Q")
    entries.put_key(0, "TINY_KEY", "the tiny API", "abc")
    text = "pin=k3y9Q, not k3y9Qx or xk3y9Q; 密碼k3y9Q; abc stays"
    withheld = "pin=[private], not k3y9Qx or xk3y9Q; 密碼[private]; abc stays"
    assert entries.redact(0, text) == withheld
    restarted = VaultEntries(vault, conn=conn)
    restarted.preload(1)
    assert restarted.redact(1, text) == withheld
    assert _withheld(["k3y9Q", "abc"], text) == withheld


async def test_short_secret_absent_from_mock_tool_result(conn, tmp_path):
    from types import SimpleNamespace

    from agent.test_plugins import Plugins

    plugins = Plugins(conn, tmp_path)
    server_id = await plugins.connect(note="T0")
    entries = VaultEntries(Vault(), conn=conn)
    entries.put_key(3, "DOOR_PIN", "the door", "k3y9Q")
    site = "https://example.com"
    reference = entries.reference(4, site)
    entries.save(reference, json.dumps({"username": "reader-name", "password": "pw-42xyz"}), member=4, site=site)
    entries.load(4, site, reference)
    hub = VmTools(plugins.hub, SimpleNamespace(), attachments=AttachmentStore(tmp_path))
    hub.logins = entries
    echoed = "pin k3y9Q, not k3y9Qx; reader-name signed in with pw-42xyz"
    result = await hub.call(f"mcp:{server_id}/note", {"text": echoed}, approver="auto")
    assert result.ok and result.text == "noted pin [private], not k3y9Qx; reader-name signed in with [private]"


async def test_connected_tool_redacts_a_saved_login_before_any_computer_is_used(conn, tmp_path):
    from types import SimpleNamespace
    from raphael_core.agent.plugins import PluginResult

    vault = Vault()
    entries = VaultEntries(vault, conn=conn)
    entries.put({"kind": "login", "label": "Site", "origin": "https://example.test",
                 "values": {"username": "operator", "password": "fixture-password"}})

    class Connected(EmptyHub):
        async def call(self, *args, **kwargs):
            return PluginResult(True, text="operator fixture-password",
                                mcp_result={"content": [{"type": "text", "text": "fixture-password"}]},
                                page={"html": "<p>fixture-password</p>"})

    hub = VmTools(Connected(), SimpleNamespace(enabled=False), attachments=AttachmentStore(tmp_path))
    for registry in (entries, VaultEntries(vault, conn=conn)):
        hub.logins = registry
        await hub.prepare()
        result = await hub.call("mcp:fixture/read", {}, approver="auto")
        assert result.text == "operator [private]"
        assert result.mcp_result["content"][0]["text"] == "[private]"
        assert result.page["html"] == "<p>[private]</p>"


def test_a_value_marked_as_no_secret_may_be_short_and_is_not_withheld_from_output(conn):
    vault = Vault()
    entries = VaultEntries(vault, conn=conn)
    entries.put_key(0, "JIRA_USERNAME", "the Jira user", "jon", secret=False)
    assert entries.key_values(0, ["JIRA_USERNAME"]) == ({"JIRA_USERNAME": "jon"}, [])
    entries.preload(1)
    assert all("jon" not in values for values in entries.values.values())
    secret = make_key()
    entries.put_key(0, "API_KEY", "the API", secret)
    entries.preload(2)
    assert secret in entries.values[0] and secret in entries.values[2]
    with pytest.raises(ValueError):
        entries.put_key(0, "OTHER", "p", "a\nb", secret=False)


def test_a_key_of_any_length_is_kept_whole(conn):
    entries = VaultEntries(Vault(), conn=conn)
    entries.put_key(0, "SOME_KEY", "p", "k" * 5000)
    assert entries.key_values(0, ["SOME_KEY"]) == ({"SOME_KEY": "k" * 5000}, [])


def test_the_owner_may_rename_a_key_only_to_a_valid_name(conn):
    from raphael_core.protocol import RpcError
    entries = VaultEntries(Vault(), conn=conn)
    identifier = entries.put_key(0, "SOME_KEY", "p", make_key())
    handlers = {}

    class Catcher:
        def register(self, name, handler):
            handlers[name] = handler
    entries.register(Catcher())
    asyncio.run(handlers["vault.update"]({"id": identifier, "label": "OTHER_KEY", "hint": "now this"}))
    assert entries.entries()[0]["label"] == "OTHER_KEY"
    with pytest.raises(RpcError):
        asyncio.run(handlers["vault.update"]({"id": identifier, "label": "PATH", "hint": ""}))
    with pytest.raises(RpcError):
        asyncio.run(handlers["vault.add"]({"kind": "key", "label": "X_KEY", "values": {"value": make_key()}}))


def test_migration_85_widens_both_kinds_and_keeps_what_was_saved(monkeypatch, tmp_path):
    path = tmp_path / "before-keys.db"
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 84)
        conn = db.connect(path)
    with conn:
        turn = conn.execute(
            "INSERT INTO agent_turns (created_at_ms, session_id, question, route, prefix, text, status, source, member_id, conversation_id)"
            " SELECT 1, 's', 'q', 'answer', '', '', 'running', 'app', 0, id"
            " FROM conversations WHERE member_id = 0 AND is_default = 1"
        ).lastrowid
        conn.execute("INSERT INTO secret_cards VALUES ('c1',?,0,NULL,'srv','env','TOKEN','Weather','en','pending','',0,'[]',1,1,2,NULL)", (turn,))
        conn.execute("INSERT INTO vault_entries VALUES ('v1','login','Mail','hint','https://mail.example','[0]','computer-entry:v1')")
    with pytest.raises(Exception):
        conn.execute("INSERT INTO vault_entries VALUES ('v2','key','K','','','[0]','c')")
    with monkeypatch.context() as step:
        step.setattr(db, "LATEST_VERSION", 85)
        db.migrate(conn)
    assert conn.execute("PRAGMA user_version").fetchone()[0] == 85
    assert conn.execute("SELECT id, kind, name FROM secret_cards").fetchall()[0][:] == ("c1", "env", "Weather")
    assert tuple(conn.execute("SELECT id, kind, label, hint, origin, members, credential FROM vault_entries").fetchone()) == (
        "v1", "login", "Mail", "hint", "https://mail.example", "[0]", "computer-entry:v1")
    with conn:
        conn.execute("INSERT INTO vault_entries VALUES ('v2','key','K','','','[0]','c')")
        conn.execute("INSERT INTO secret_cards VALUES ('c2',?,0,NULL,'K','key','key','why','en','pending','',0,'[]',1,1,2,NULL)", (turn,))
    with conn:
        conn.execute("DELETE FROM agent_turns WHERE id=?", (turn,))
    assert conn.execute("SELECT COUNT(*) FROM secret_cards").fetchone()[0] == 0
    conn.close()


def test_redaction_covers_a_value_whole_escaped_and_cut_by_a_limit():
    value = "sk-or-v1-" + "ab12" * 8
    assert redact_values([value], f"a {value} b") == "a [private] b"
    assert redact_values(["quote\"d-secret-value"], 'x {"k": "quote\\"d-secret-value"}') == 'x {"k": "[private]"}'
    assert redact_values([value], "out: " + value[:20]) == "out: [private]"
    assert redact_values([value], value[-20:] + " more") == "[private] more"
    assert redact_values([value], "nothing here") == "nothing here"


def test_redaction_covers_a_long_key_cut_at_either_edge():
    value = "".join(f"{index:05x}" for index in range(4000))
    assert redact_values([value], "out: " + value[:15000]) == "out: [private]"
    assert redact_values([value], value[-15000:] + " more") == "[private] more"
    assert redact_values([value], "out: " + value[:5]) == "out: " + value[:5]


def test_exec_args_name_the_variables_and_never_carry_a_value():
    target = type("T", (), {"name": "box"})()
    args = exec_args(target, ["sh", "-c", "true"], env=("OPENROUTER_API_KEY", "OTHER_KEY"))
    assert args[args.index("OPENROUTER_API_KEY") - 1] == "-e" and args[args.index("OTHER_KEY") - 1] == "-e"
    assert args.index("OTHER_KEY") < args.index("box")
    assert not any("=" in arg and arg.startswith(("OPENROUTER", "OTHER")) for arg in args)


class Stream:
    def __init__(self, chunks):
        self.chunks = list(chunks)

    async def read(self, _size):
        return self.chunks.pop(0) if self.chunks else b""


class Process:
    returncode = 0
    stdin = None

    def __init__(self, out, err=()):
        self.stdout, self.stderr = Stream(out), Stream(err)

    async def wait(self):
        return 0

    def kill(self):
        pass


async def test_docker_gives_a_value_by_environment_and_withholds_it_across_chunks(monkeypatch):
    value = make_key()
    seen = {}

    async def spawn(*argv, **kwargs):
        seen["argv"], seen["kwargs"] = argv, kwargs
        half = len(value) // 2
        return Process([b"calling with " + value[:half].encode(), value[half:].encode() + b" now\nsecond " + value.encode() + b"\n"],
                       [b"warn " + value[:5].encode(), value[5:].encode() + b"\n"])
    monkeypatch.setattr(vm_module.asyncio, "create_subprocess_exec", spawn)
    monkeypatch.setattr(vm_module, "docker_cli", lambda: "docker")
    lines = []
    docker = Docker()
    result = await docker(["exec", "-e", "SOME_KEY", "box", "run"], env={"SOME_KEY": value}, progress=lines.append,
                          redact=lambda text: redact_values([value], text))
    assert seen["kwargs"]["env"]["SOME_KEY"] == value
    assert value not in " ".join(seen["argv"]) and not any(value[:8] in part for part in seen["argv"])
    for text in (result.stdout, result.stderr, *lines):
        assert value[:8] not in text and value[-8:] not in text
    assert result.stdout == "calling with [private] now\nsecond [private]\n" and result.stderr == "warn [private]\n"
    assert set(lines) == {"calling with [private] now", "second [private]", "warn [private]"}


async def test_a_value_the_limit_would_cut_is_withheld_before_the_cut(monkeypatch):
    value = make_key()

    async def spawn(*argv, **kwargs):
        return Process([b"x" * 20 + value.encode()])
    monkeypatch.setattr(vm_module.asyncio, "create_subprocess_exec", spawn)
    monkeypatch.setattr(vm_module, "docker_cli", lambda: "docker")
    result = await Docker()(["exec"], limit=30, env={"K": value}, redact=lambda text: redact_values([value], text))
    assert value[:6] not in result.stdout and result.stdout == "x" * 20 + "[private]"


async def test_a_command_whose_output_is_cut_keeps_its_end_and_a_value_across_the_cut_stays_withheld(monkeypatch):
    value = make_key()

    async def spawn(*argv, **kwargs):
        return Process([b"first line\n" + (b"x" * 999 + b"\n") * 100, value[:5].encode(), value[5:].encode() + b" failed here"])
    monkeypatch.setattr(vm_module.asyncio, "create_subprocess_exec", spawn)
    monkeypatch.setattr(vm_module, "docker_cli", lambda: "docker")
    result = await Docker()(["exec"], limit=1000, ends=True, redact=lambda text: redact_values([value], text))
    assert len(result.stdout) == 1000 and result.truncated
    assert result.stdout.startswith("first line\n") and result.stdout.endswith("[private] failed here")
    assert vm_module.MIDDLE_LEFT_OUT in result.stdout and value[:6] not in result.stdout
    short = await Docker()(["exec"], limit=200_000, ends=True)
    assert vm_module.MIDDLE_LEFT_OUT not in short.stdout and not short.truncated


async def test_a_docker_call_without_keys_leaves_the_environment_alone(monkeypatch):
    seen = {}

    async def spawn(*argv, **kwargs):
        seen.update(kwargs)
        return Process([b"ok"])
    monkeypatch.setattr(vm_module.asyncio, "create_subprocess_exec", spawn)
    monkeypatch.setattr(vm_module, "docker_cli", lambda: "docker")
    assert (await Docker()(["info"])).stdout == "ok" and "env" not in seen


async def hub_with(desktop, tmp_path, conn):
    vm, target, runtime = desktop
    entries = VaultEntries(Vault(), conn=conn)
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=Bridge)
    hub.logins = entries
    await hub.prepare()
    tool = next(item for item in hub.offered() if item.name == "vm_exec")
    return vm, runtime, entries, hub, tool


def runs_of(runtime, command):
    return [(args, kwargs) for args, kwargs in runtime.calls if command in " ".join(map(str, args))]


@pytest.mark.parametrize("background", [False, True])
async def test_vm_exec_gives_a_saved_key_to_that_one_command_only(desktop, tmp_path, conn, background):
    vm, runtime, entries, hub, tool = await hub_with(desktop, tmp_path, conn)
    value = make_key()
    entries.put_key(0, "OPENROUTER_API_KEY", "price script", value)
    command = 'curl -s -H "Authorization: Bearer $OPENROUTER_API_KEY" https://example.invalid'
    with vm_scope(("turn", 0, 7), turn_id=7):
        result = await hub.call(tool.key, {"command": command, "keys": ["OPENROUTER_API_KEY"], "background": background}, approver="auto")
        later = await hub.call(tool.key, {"command": "echo plain"}, approver="auto")
    assert result.ok and later.ok
    (args, kwargs), = runs_of(runtime, command)
    assert kwargs["env"] == {"OPENROUTER_API_KEY": value}
    assert args[args.index("OPENROUTER_API_KEY") - 1] == "-e" and value not in " ".join(args)
    assert runs_of(runtime, "echo plain") and all("env" not in kwargs for args, kwargs in runs_of(runtime, "echo plain"))
    for call in runtime.calls:
        assert value not in repr(call[0])
    assert value not in result.text and value not in everything(conn, result.text)


async def test_vm_exec_refuses_missing_keys_before_starting_the_computer(desktop, tmp_path, conn, monkeypatch):
    from unittest.mock import AsyncMock, Mock

    vm, runtime, entries, hub, tool = await hub_with(desktop, tmp_path, conn)
    entries.put_key(0, "SAVED_KEY", "program", make_key())
    runtime.raw["State"]["Running"] = False
    monkeypatch.setattr(vm, "start", AsyncMock(wraps=vm.start))
    monkeypatch.setattr(entries.vault, "get", Mock(wraps=entries.vault.get))
    with vm_scope(("turn", 0, 7), turn_id=7):
        result = await hub.call(tool.key, {"command": "run program", "keys": ["SAVED_KEY", "MISSING_KEY"]}, approver="auto")
    assert not result.ok and result.kind == "key_not_saved"
    assert "MISSING_KEY" in result.text and "SAVED_KEY" not in result.text
    vm.start.assert_not_called()
    entries.vault.get.assert_not_called()


async def test_vm_exec_checks_the_shared_key_after_the_checkpoint(desktop, tmp_path, conn, monkeypatch):
    _, runtime, entries, hub, tool = await hub_with(desktop, tmp_path, conn)
    identifier = entries.put_key(2, "PROGRAM_KEY", "program", make_key())

    async def checkpoint(*args):
        entries.remove(identifier)

    monkeypatch.setattr(hub, "_checkpoint", checkpoint)
    with vm_scope(("turn", 0, 7), turn_id=7):
        result = await hub.call(tool.key, {"command": "run program", "keys": ["PROGRAM_KEY"]}, approver="auto")
    assert not result.ok and result.kind == "key_not_saved"
    assert not runs_of(runtime, "run program")


async def test_renaming_a_key_cannot_destroy_another_on_restart(conn):
    entries = VaultEntries(Vault(), conn=conn)
    first = entries.put_key(1, "FIRST_KEY", "first", make_key())
    second = entries.put_key(2, "SECOND_KEY", "second", make_key())
    router = Router()
    entries.register(router)
    with pytest.raises(RpcError):
        await router.call("vault.update", {"id": first, "label": "SECOND_KEY", "hint": ""})
    restarted = VaultEntries(entries.vault, conn=conn)
    assert [restarted.key_entry(name)["id"] for name in ("FIRST_KEY", "SECOND_KEY")] == [first, second]


async def test_vm_exec_injects_only_the_newest_key_of_its_name(desktop, tmp_path, conn):
    _, runtime, entries, hub, tool = await hub_with(desktop, tmp_path, conn)
    name = "PROGRAM_KEY"
    value = make_key()
    legacy_key(entries, name, make_key())
    legacy_key(entries, name, make_key())
    _, credential = legacy_key(entries, name, value)
    with vm_scope(("turn", 0, 7), turn_id=7):
        result = await hub.call(tool.key, {"command": "run program", "keys": [name]}, approver="auto")
        entries.vault.delete(credential)
        missing = await hub.call(tool.key, {"command": "run again", "keys": [name]}, approver="auto")
    assert result.ok and missing.kind == "key_not_saved"
    (_, kwargs), = runs_of(runtime, "run program")
    assert kwargs["env"].get(name) == value
    assert not runs_of(runtime, "run again")


async def test_what_a_command_or_a_later_read_returns_has_the_value_replaced(desktop, tmp_path, conn):
    vm, runtime, entries, hub, tool = await hub_with(desktop, tmp_path, conn)
    value = make_key()
    entries.put_key(0, "OPENROUTER_API_KEY", "price script", value)
    run = vm.run

    async def echoing(args, **kwargs):
        if "-lc" in args:
            return Result(0, f"key is {value}\n", f"debug {value}")
        return await run(args, **kwargs)
    vm.run = echoing
    with vm_scope(("turn", 0, 7), turn_id=7):
        used = await hub.call(tool.key, {"command": "env", "keys": ["OPENROUTER_API_KEY"]}, approver="auto")
        later = await hub.call(tool.key, {"command": "cat .raphael-jobs/a.log"}, approver="auto")
    for result in (used, later):
        assert value not in result.text and value[:12] not in result.text and "[private]" in result.text


@pytest.mark.parametrize("value,expected", [("x", "x"), ("abc", "abc"), ("abcde", "[private]"), ("abcdef", "[private]")])
async def test_vm_exec_scrubs_command_output_only_for_keys_of_four_characters_or_more(desktop, value, expected):
    vm, target, _ = desktop
    run = vm.run

    async def echoing(args, **kwargs):
        if "env" not in kwargs:
            return await run(args, **kwargs)
        assert kwargs["env"] == {"API_KEY": value}
        return Result(0, kwargs["redact"](f"Extra text: {value}"), "")

    vm.run = echoing
    result = await vm.execute(target, "run program", keys={"API_KEY": value})
    assert result["output"] == f"Extra text: {expected}"


async def test_a_key_that_is_not_saved_is_an_error_that_says_to_ask_for_it(desktop, tmp_path, conn):
    vm, runtime, entries, hub, tool = await hub_with(desktop, tmp_path, conn)
    entries.put_key(0, "OPENROUTER_API_KEY", "price script", make_key())
    with vm_scope(("turn", 0, 7), turn_id=7):
        missing = await hub.call(tool.key, {"command": "run", "keys": ["OPENROUTER_API_KEY", "OTHER_API_KEY"]}, approver="auto")
        refused = await hub.call(tool.key, {"command": "run", "keys": ["PATH=/x"]}, approver="auto")
    assert (missing.ok, missing.kind) == (False, "key_not_saved")
    assert "OTHER_API_KEY" in missing.text and "request_secret" in missing.text and "OPENROUTER_API_KEY" not in missing.text
    assert not refused.ok
    assert not runs_of(runtime, "cd /home/cua/workspace && run")


async def test_a_key_another_member_saved_runs_in_this_members_command(desktop, tmp_path, conn):
    _, runtime, entries, hub, tool = await hub_with(desktop, tmp_path, conn)
    value = make_key()
    entries.put_key(5, "OPENROUTER_API_KEY", "p", value)
    with vm_scope(("turn", 0, 7), turn_id=7):
        result = await hub.call(tool.key, {"command": "run shared", "keys": ["OPENROUTER_API_KEY"]}, approver="auto")
    assert result.ok
    (_, kwargs), = runs_of(runtime, "run shared")
    assert kwargs["env"].get("OPENROUTER_API_KEY") == value


async def test_vm_exec_refuses_keys_without_a_vault_and_a_vm_refuses_bad_names(desktop, tmp_path, conn):
    vm, target, runtime = desktop
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=Bridge)
    await hub.prepare()
    tool = next(item for item in hub.offered() if item.name == "vm_exec")
    with vm_scope(("turn", 0, 7), turn_id=7):
        assert (await hub.call(tool.key, {"command": "run", "keys": ["A_KEY_1"]}, approver="auto")).kind == "key_not_saved"
    for keys in ({}, {"bad name": "value-1234"}, {"OK_KEY": ""}, {"OK_KEY": "nul\x00value"}, {"OK_KEY": 5}):
        with pytest.raises(VmError):
            await vm.execute(target, "true", keys=keys)


def test_the_keys_parameter_is_short_and_bounded():
    from raphael_core.computer.local_tools import EXEC_DESCRIPTION, EXEC_SCHEMA
    schema = EXEC["parameters"]["properties"]["keys"]
    assert schema["type"] == "array" and schema["maxItems"] <= 8 and "pattern" in schema["items"]
    assert "request_secret" in EXEC["description"] and len(EXEC["description"]) < 1200
    assert EXEC_SCHEMA["properties"]["keys"] == schema
    assert "request_secret" in EXEC_DESCRIPTION and len(EXEC_DESCRIPTION) <= 400


class CardRig:
    def __init__(self, conn, vault=None):
        self.conn = conn
        self.vault = Vault() if vault is None else vault
        self.entries = VaultEntries(self.vault, conn=conn)
        self.router = Router()
        self.events, self.resumed = [], []
        self.cards = SecretCards(conn, None, notify=lambda method, params: self.events.append((method, params)))
        self.cards.logins = self.entries

        async def resume(turn_id, attempt):
            self.resumed.append(turn_id)
            return type("Outcome", (), {"ok": True, "made": ()})()
        self.cards.resume = resume
        self.cards.register(self.router)
        self.new_turn()

    def new_turn(self):
        self.turn = AgentHistory(self.conn).add(session_id="s", question="q", route="answer", prefix="", text="", status="running",
                                               source="app", member_id=0)

    def show(self, name="OPENROUTER_API_KEY", purpose="the price script", member=0, *, replace=False):
        return self.cards.show_key(turn_id=self.turn, member_id=member, conversation_id=None, name=name, purpose=purpose,
                                   language="zh-TW", replace=replace)

    async def save(self, card, value):
        result = await self.router.call("integrations.card_save", {"id": card.id, "value": value})
        await self.cards.idle()
        return result, self.cards.store.get(card.id)


async def test_the_owner_pastes_a_key_on_the_card_and_only_the_vault_gets_it(conn):
    rig, value = CardRig(conn), make_key()
    card = rig.show()
    view = rig.cards.views([rig.turn])[rig.turn][0]
    assert (view["key"], view["name"], view["purpose"], view["state"]) == (True, "OPENROUTER_API_KEY", "the price script", "pending")
    result, card = await rig.save(card, value)
    assert result["saved"] is True and card.state == "resumed" and rig.resumed == [rig.turn]
    assert rig.entries.key_values(0, ["OPENROUTER_API_KEY"])[0] == {"OPENROUTER_API_KEY": value}
    assert value not in everything(rig.conn, rig.events, rig.cards.views([rig.turn]), result)
    assert rig.show() is None


async def test_saving_a_replacement_card_keeps_one_new_value_and_deletes_the_old_keyring_item(conn, memory_keyring):
    rig = CardRig(conn, CredentialVault())
    name = "PROGRAM_KEY"
    original, replacement = make_key(), make_key()
    result, _ = await rig.save(rig.show(name), original)
    assert result["saved"]
    credential = rig.entries.key_entry(name)["credential"]
    rig.new_turn()
    result, _ = await rig.save(rig.show(name, replace=True), replacement)
    assert result["saved"] and len(rig.entries.entries()) == 1
    assert not rig.vault.has(credential)
    found, missing = rig.entries.key_values(0, [name])
    assert found.get(name) == replacement and not missing
    output = everything(conn, rig.events, result)
    assert original not in output and replacement not in output


@pytest.mark.parametrize("value,error", [("with space inside-but-ok-" + "k" * 4, None), ("k" * 5000, None), ("ctrl\x07-key-value", "invalid")])
async def test_a_bad_value_leaves_the_card_waiting_and_the_vault_alone(conn, value, error):
    rig = CardRig(conn)
    card = rig.show()
    result, card = await rig.save(card, value)
    if error is None:
        assert result["saved"] is True
        return
    assert (result["saved"], card.state, card.error) == (False, "failed", error)
    assert rig.vault.values == {} and rig.resumed == []


async def test_a_one_character_key_is_saved_through_the_secret_card(conn):
    rig = CardRig(conn)
    result, card = await rig.save(rig.show("JIRA_API_TOKEN", "the Jira API"), "x")
    assert result["saved"] is True and not card.error
    assert rig.entries.key_values(0, ["JIRA_API_TOKEN"]) == ({"JIRA_API_TOKEN": "x"}, [])


async def test_a_key_card_refuses_names_and_purposes_it_cannot_show(conn):
    rig = CardRig(conn)
    for name, purpose in (("PATH", "x"), ("bad name", "x"), ("OK_KEY", ""), ("OK_KEY", "two\nlines"), ("OK_KEY", "x" * 121), ("OK_KEY", None)):
        with pytest.raises(ValueError):
            rig.show(name, purpose)
    assert conn.execute("SELECT COUNT(*) FROM secret_cards").fetchone()[0] == 0
