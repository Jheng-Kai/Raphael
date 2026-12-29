import json
import asyncio
from unittest.mock import AsyncMock

import pytest

from harness_kit import stored_command_mode
from raphael_core.agent.gate import ToolGate
from raphael_core.agent.permissions import PermissionCards
from raphael_core.brain.settings import SettingsStore
from .test_narration import chat, typed
from .test_service import make_rig  # noqa: F401
from background.conftest import plugins  # noqa: F401


def local_hub(conn):
    from raphael_core.computer.local_tools import LocalTools
    from computer.test_vm import EmptyHub
    host = AsyncMock()
    host.execute.return_value = {"exit_code": 0, "stdout": "cpu data", "stderr": "", "truncated": False}
    return LocalTools(EmptyHub(), conn, host=host), host


async def test_local_command_checks_the_key_only_after_the_owner_approves(make_rig, client, conn, monkeypatch):
    from unittest.mock import Mock
    from computer.test_computer_keys import Vault, everything, make_key
    from raphael_core.computer.vault_entries import VaultEntries
    hub, host = local_hub(conn)
    entries = hub.delegate.logins = VaultEntries(Vault(), conn=conn)
    value = make_key()
    identifier = entries.put_key(0, "PROGRAM_KEY", "check", value)
    monkeypatch.setattr(entries.vault, "get", Mock(wraps=entries.vault.get))
    hub.settings.set("local_commands_seen", True)
    rig = make_rig(plugins=hub, gate=ToolGate(hub, conn=conn), permissions=PermissionCards(conn))
    rig.settings.set("action_mode", "ask")
    args = {"command": "run-check", "keys": ["PROGRAM_KEY"]}
    client.chats = [chat("Checking.", ("local__local_exec", args)), chat("The key is missing.")]
    result = await typed(rig, "Run the check")
    assert result["status"] == "confirm"
    card = rig.service._permissions.get(result["confirm"]["id"])
    assert args["command"] in card.summary and value not in str(card.view())
    assert card.view()["facts"]["command"] == args["command"]
    assert card.view()["facts"]["place"]
    entries.vault.get.assert_not_called()
    entries.remove(identifier)
    await rig.confirm(card.id)
    host.execute.assert_not_awaited()
    assert "request_secret" in str(client.chat_calls[-1]["messages"])
    assert value not in everything(conn, client.chat_calls, card.view())


async def test_imported_skill_script_uses_ordinary_local_command_approval(make_rig, client, conn, tmp_path):
    from raphael_core.members.capabilities import MemberCapabilities
    from raphael_core.members.store import MemberStore
    cap = MemberCapabilities(conn, tmp_path / "local/skills", MemberStore(conn))
    cap.skill_home = tmp_path / "synthetic-home"
    source = cap.skill_home / ".codex/skills/check"
    (source / "scripts").mkdir(parents=True)
    (source / "SKILL.md").write_text("---\nname: check\ndescription: Check data\n---\nUse scripts/check.py", encoding="utf-8")
    (source / "scripts/check.py").write_text("print('synthetic')", encoding="utf-8")
    skill = cap.import_local(0, "local:" + str(source.resolve()))
    command = 'python "' + str(cap._path(0, skill["id"]).parent / "scripts/check.py") + '"'
    hub, host = local_hub(conn)
    rig = make_rig(plugins=hub, permissions=PermissionCards(conn))
    rig.settings.set("action_mode", "ask")
    client.chats = [chat("Checking data.", ("local__local_exec", {"command": command})), chat("Checked.")]
    asked = await typed(rig, "Run the imported check skill")
    assert asked["status"] == "confirm"
    host.execute.assert_not_awaited()
    await rig.confirm(asked["confirm"]["id"])
    host.execute.assert_awaited_once()


@pytest.mark.parametrize("mode,command,external,waiting", [
    ("ask", "Get-Process", False, True),
    ("always", "Get-Process", False, True),
    ("never", "Get-Process", False, False),
    ("always", "Remove-Item C:\\work\\old -Recurse", False, True),
    ("always", "Get-Process", True, True),
])
async def test_cpu_question_calls_local_command_without_a_desktop(make_rig, client, conn, mode, command, external, waiting):
    hub, host = local_hub(conn)
    settings = SettingsStore(conn)
    stored_command_mode(settings, mode)
    settings.set("local_commands_seen", True)
    rig = make_rig(plugins=hub, permissions=PermissionCards(conn))
    rig.settings.set("action_mode", "ask")
    if external:
        rig.seed("Read a page", "Outside text", conversation_id=rig.service.conversations.main())
        client.chats = [chat("Checking the page.", ("web_search", {"query": "cpu"}))]
        from raphael_core.agent.tools import ToolResult
        rig.service._tools.web_search = AsyncMock(return_value=ToolResult("web_search", True, {"text": "outside"}, untrusted=True))
    else:
        client.chats = []
    client.chats += [chat("Checking CPU usage.", ("local__local_exec", {"command": command})), chat('{"text":"Checked."}')]
    result = await typed(rig, "幫我看一下為甚麼我電腦 CPU 使用率這麼高")
    if external:
        result = await rig.confirm(result["confirm"]["id"])
        assert "always" not in result["confirm"]
    assert (result["status"] == "confirm") == waiting
    offered = client.chat_calls[0]["tools"]
    assert any(t["function"]["name"] == "local__local_exec" for t in offered)
    assert not any(t["function"]["name"] == "computer" for t in offered)
    assert not rig.actions.calls
    if waiting:
        host.execute.assert_not_awaited()
        card = rig.service._permissions.get(result["confirm"]["id"])
        assert command in card.summary and card.expires_at_ms == 0
        await rig.confirm(result["confirm"]["id"])
    assert host.execute.await_count == (0 if mode == "never" else 1)
    turn = (await rig.turns())[0]
    assert command not in json.dumps(turn["steps"])
    if mode == "never":
        assert "turn them back on" in str(client.chat_calls[-1]["messages"])


async def test_a_question_said_into_a_conversation_gets_the_card_a_typed_one_gets(make_rig, client, conn):
    hub, host = local_hub(conn)
    SettingsStore(conn).set("local_commands_seen", True)
    rig = make_rig(plugins=hub, permissions=PermissionCards(conn))
    rig.settings.set("action_mode", "ask")
    client.chats = [chat("Checking CPU usage.", ("local__local_exec", {"command": "Get-Process"})), chat('{"text":"Checked."}')]
    result = await rig.call("agent.ask", {"session_id": "live", "text": "CPU?", "ui_language": "en", "source": "voice", "member_id": 0,
                                          "conversation_id": rig.service.conversations.main()})
    assert result["status"] == "confirm"
    host.execute.assert_not_awaited()
    assert rig.service._permissions.get(result["confirm"]["id"]).view()["kind"] == "local_command"
    await rig.confirm(result["confirm"]["id"])
    assert host.execute.await_count == 1


OPENS = "Start-Process https://www.youtube.com"


@pytest.mark.parametrize("mode", ["ask", "always", "bypass"])
@pytest.mark.parametrize("command", [OPENS, "code C:\\work"])
async def test_a_conversation_that_asks_to_open_something_here_follows_the_permission_mode(make_rig, client, conn, mode, command):
    hub, host = local_hub(conn)
    SettingsStore(conn).set("local_commands_seen", True)
    rig = make_rig(plugins=hub, permissions=PermissionCards(conn))
    rig.settings.set("action_mode", "ask")
    if mode == "bypass":
        rig.settings.set("action_mode", "bypass")
    else:
        stored_command_mode(rig.settings, mode)
    client.chats = [chat("Opening it.", ("local__local_exec", {"command": command})), chat('{"text":"It is open."}')]
    result = await typed(rig, "Open it on this computer")
    if mode != "bypass":
        assert result["status"] == "confirm" and command in result["confirm"]["text"]
        host.execute.assert_not_awaited()
        result = await rig.confirm(result["confirm"]["id"])
    assert result["status"] == "done"
    assert host.execute.await_count == 1 and host.execute.await_args.args[0] == command


@pytest.mark.parametrize("source", ["telegram", "slack", "discord"])
async def test_a_message_from_a_phone_opens_nothing_on_the_owners_screen(make_rig, client, conn, source):
    hub, host = local_hub(conn)
    rig = make_rig(plugins=hub, permissions=PermissionCards(conn))
    rig.settings.set("action_mode", "bypass")
    client.chats = [chat("Opening it.", ("local__local_exec", {"command": OPENS})), chat('{"text":"Nobody is there to see it."}')]
    result = await rig.call("agent.ask", {"session_id": "phone", "text": "Open YouTube on my computer", "ui_language": "en",
                                          "source": source, "member_id": 0})
    assert result["status"] == "done"
    host.execute.assert_not_awaited()
    [told] = [message["content"] for message in client.chat_calls[-1]["messages"] if message["role"] == "tool"]
    assert f"`{OPENS}` was not run" in told and "your own computer" in told


async def test_cli_mcp_calls_the_same_command_gate(make_rig, conn, tmp_path, monkeypatch):
    from members.test_cli_brains import fake_mcp
    hub, host = local_hub(conn)
    rig = make_rig(plugins=hub, permissions=PermissionCards(conn))
    rig.settings.set("action_mode", "ask")
    rig.settings.set("agent_model", "cli:claude")
    monkeypatch.setattr("raphael_core.agent.cli.loop.CONFIRM_TIMEOUT_S", .01)
    fake_mcp(rig, tmp_path, [("local__local_exec", {"command": "Get-Process"})])
    asked = await typed(rig, "幫我看一下為甚麼我電腦 CPU 使用率這麼高")
    assert asked["status"] == "confirm"
    host.execute.assert_not_awaited()
    await asyncio.sleep(.18)
    assert all(not loop._resume.done() for loop in rig.service._cli_loops)
    await rig.confirm(asked["confirm"]["id"])
    host.execute.assert_awaited_once()


@pytest.mark.parametrize("choice", ["once", "always", "never", "deny"])
async def test_first_command_consent_is_scoped_has_no_timer_and_refuses_remote_answers(make_rig, client, conn, choice):
    from raphael_core.protocol import RpcError
    hub, host = local_hub(conn)
    rig = make_rig(plugins=hub, permissions=PermissionCards(conn))
    rig.settings.set("action_mode", "ask")
    client.chats = [chat("Checking CPU.", ("local__local_exec", {"command": "Get-Process"})), chat('{"text":"Checked."}')]
    asked = await typed(rig, "幫我看一下為甚麼我電腦 CPU 使用率這麼高")
    qid = asked["confirm"]["id"]
    assert asked["confirm"]["timeout_ms"] == 0
    card = rig.service._permissions.get(qid)
    assert card.view()["kind"] == "local_access" and card.expires_at_ms == 0
    with pytest.raises(RpcError):
        await rig.call("agent.confirm", {"id": qid, "approved": True, "source": "telegram"})
    await rig.call("agent.confirm", {"id": qid, "approved": choice in ("once", "always"), "always": choice == "always", "never": choice == "never"})
    assert hub.settings.get("local_commands_seen")
    assert hub.settings.get("local_commands_mode") == {"once": "ask", "always": "ask", "never": "never", "deny": "ask"}[choice]
    assert host.execute.await_count == (1 if choice in ("once", "always") else 0)


@pytest.mark.parametrize("mode,waiting", [("ask", True), ("always", True), ("never", False)])
async def test_background_model_calls_local_tool(conn, plugins, mode, waiting):
    from background.test_run import Rig, MESSAGES
    from background.conftest import turn, call
    from raphael_core.background.snapshot import take_snapshot
    from raphael_core.protocol import RpcError
    hub, host = local_hub(conn)
    stored_command_mode(SettingsStore(conn), mode)
    SettingsStore(conn).set("action_mode", "ask")
    rig = Rig(conn, plugins, gate=ToolGate(hub, conn=conn), snapshot=take_snapshot(hub), can_wait=True)
    rig.client.replies = [turn("Checking CPU.", [call("local__local_exec", {"command": "Get-Process"}, "cpu")])]
    try:
        response = await rig.chat(MESSAGES)
        [proposed] = response["calls"]
        if waiting:
            with pytest.raises(RpcError) as error:
                await rig.tool(proposed["name"], proposed["arguments"])
            assert error.value.data["stop"] == "waiting"
            host.execute.assert_not_awaited()
        else:
            await rig.tool(proposed["name"], proposed["arguments"])
            host.execute.assert_not_awaited()
    finally:
        await rig.meteo.http.aclose()


def test_driver_schema_never_offers_a_model_session():
    from raphael_core.computer.vm_catalog import without_session
    schema = {"type": "object", "properties": {"session": {"type": "string"}, "pid": {"type": "integer"}}, "required": ["session", "pid"]}
    clean = without_session(schema)
    assert "session" not in clean["properties"] and clean["required"] == ["pid"]
    assert "session" in schema["properties"]
