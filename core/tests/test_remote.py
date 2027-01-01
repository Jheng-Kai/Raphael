import re
from pathlib import Path

import pytest

from raphael_core import keychain
from raphael_core.agent.owner_questions import OWNER_CARDS
from raphael_core.agent.phone_questions import ACTIONS, OWNER_KINDS, allowed
from raphael_core.agent.policy import Action
from raphael_core.app import App
from raphael_core.management import ACTIONS as MANAGEMENT
from raphael_core.remote import read, turn_view, write
from raphael_core.worker.web_names import WEB_ACTIONS

ROOT = Path(__file__).resolve().parents[2]


def test_every_owner_question_has_a_phone_decision():
    assert OWNER_KINDS.keys() == OWNER_CARDS | {"add_mcp_server"}
    assert len(OWNER_KINDS) == 8
    assert set(WEB_ACTIONS) <= ACTIONS.keys()
    assert {name for name, safe in OWNER_KINDS.items() if safe} == {"ask_owner"}
    for tool in ("unknown", "mcp:computer/fill_card", "management_batch", "cli_permission", "local", "safety", "pairing", "full_permission"):
        assert not allowed(Action(tool))
    assert allowed(Action("web_read"))
    assert not allowed(Action("web_read", descriptor_approval=True))


def test_private_turn_does_not_forward_other_cards_or_commands():
    turn = dict(id=1, status="confirm", text="command", secrets=[{}], pairings=[{}], permissions=[{"always": True}],
                attachments=[{"id": "one", "path": "hidden"}], messages=[{"kind": "progress", "text": "hidden"}])
    result = turn_view(turn)
    assert "text" not in result and result["attachments"] == [{"id": "one"}]
    assert all(item["open_computer"] for item in result["cards"]) and len(result["cards"]) == 3
    assert not {"secrets", "pairings", "permissions"} & result.keys()
    turn["messages"].append({"kind": "media", "text": '{"attachment":{"id":"image","mime":"image/png","path":"hidden"}}'})
    assert turn_view(turn)["messages"][-1] == {"kind": "media", "attachment": {"id": "image", "mime": "image/png"}}


async def test_phone_document_is_sealed_even_without_prompts(memory_keyring, monkeypatch, tmp_path):
    path = tmp_path / "secrets.bin"
    door = keychain.Keychain(asks=False)
    monkeypatch.setattr(keychain, "DOOR", door)
    door.seal(path)
    assert await read({}) is None and not path.exists()
    document = {"secret": "test-endpoint-secret", "phones": [{"name": "test-device"}]}
    await write(document)
    door.seal(path)
    assert await read({}) == document
    assert b"test-endpoint-secret" not in path.read_bytes() and b"test-device" not in path.read_bytes()


async def test_only_named_methods_cross_the_phone_boundary(tmp_path):
    app = App(data_dir=tmp_path / "data", memory_dir=tmp_path / "memory", fake_llm=True)
    try:
        shell = ROOT / "app/src-tauri/src"
        source = (shell / "remote/allow.rs").read_text(encoding="utf-8")
        catalog = set(app.methods())
        source = source.split("#[cfg(test)]")[0]
        accepted = {method for method in catalog if f'"{method}"' in source}
        assert accepted == {"settings.get", "settings.set", "members.list", "members.picture", "members.read", "conversations.list",
                            "agent.history.side.list", "agent.history.side.read", "agent.history.side.ask",
                            "agent.history.list", "agent.history.stop", "agent.history.subagent", "attachments.upload",
                            "attachments.get", "attachments.info", "owner_questions.answer", "background.waiting.list", "background.answer",
                            "integrations.draft_send", "integrations.draft_discard", "messages.search", "agent.react",
                            "members.create", "members.update", "members.unread", "members.set_avatar",
                            "members.library", "members.library_file", "members.skills.list", "rooms.list",
                            "rooms.create", "rooms.update", "rooms.messages", "rooms.send", "rooms.react",
                            "rooms.thread_open", "rooms.stop", "routines.list", "routines.create",
                            "routines.update", "routines.run", "proactive.overview", "proactive.task",
                            "proactive.task_finish", "proactive.step_answer", "proactive.step_assign",
                            "proactive.proposal_start", "proactive.proposal_like", "proactive.proposal_skip",
                            "proactive.proposal_dismiss", "usage.allowances", "members.set_fast", "pages.state"}
        window = (shell / "commands.rs").read_text(encoding="utf-8")
        internal = {"remote.read", "remote.write", "remote.call"}
        assert internal <= catalog
        assert not internal.intersection(item.rpc for item in MANAGEMENT)
        assert not re.search(r'"remote\.', window)
        result = await app.call("remote.call", {"method": "members.list", "peer": "example", "params": {}})
        assert result["members"][0]["id"] == 0
    finally:
        await app.aclose()


async def test_asking_the_keychain_again_tells_the_phone_link(tmp_path, monkeypatch):
    app = App(data_dir=tmp_path / "data", memory_dir=tmp_path / "memory", fake_llm=True)
    told = []
    try:
        monkeypatch.setattr(app, "notify", lambda method, params: told.append((method, params, keychain.DOOR.refused)))
        keychain.DOOR._refused = True
        assert await app.call("keychain.ask_again", {}) == {"refused": False}
        assert told == [("keychain.asked_again", {}, False)]
    finally:
        await app.aclose()


async def test_a_picture_and_its_message_survive_a_core_restart(tmp_path):
    import base64
    directory = tmp_path / "data"
    picture = base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * 64).decode()

    async def call(method, **params):
        return await app.call("remote.call", {"peer": "example", "method": method, "params": params})

    app = App(data_dir=directory, memory_dir=tmp_path / "memory", fake_llm=True)
    try:
        token = (await call("attachments.upload", action="begin", mime="image/png", name="photo.png", size=72))["token"]
        await call("attachments.upload", action="append", offset=0, token=token, data=picture)
        image = await call("attachments.upload", action="finish", token=token)
        request = dict(member_id=0, request_id="first", text="Describe it", attachments=[image])
        sent = await call("agent_ask_text", **request)
        turn = sent["turn_id"]
        assert sent["conversation_id"] == app.agent.turn(turn).conversation_id
        assert turn and (await call("attachments.get", id=image["stored_id"]))["data"] == picture
        assert (await call("attachments.info", id=image["stored_id"]))["size"] == 72
        assert (await call("agent.history.list", member_id=0))["turns"][0]["id"] == turn
    finally:
        await app.aclose()
    app = App(data_dir=directory, memory_dir=tmp_path / "memory", fake_llm=True)
    try:
        assert await call("agent_ask_text", **request) == dict(sent, redelivered=True)
    finally:
        await app.aclose()


def test_new_builtin_and_computer_question_kinds_require_a_decision():
    from raphael_core.agent.gate import ToolGate
    from raphael_core.agent.phone_questions import BATCHES, CLOSED, ORDINARY, COMPUTER
    from raphael_core.computer.vm_catalog import DRIVER_TOOLS

    computer_only = set("""
        ask_main connection_disconnect connection_enable
        connection_refresh connection_set_icon connection_tool connection_tools connections_list
        connector_disconnect connector_update conversation_list dictation_clear dictation_delete
        member_manage room_create room_delete room_manage room_members side_chats skill_manage
        task_manage
    """.split())
    builtins = {name for name in ToolGate()._registry._tiers if not name.startswith("settings_")}
    assert builtins - ACTIONS.keys() - OWNER_KINDS.keys() - ORDINARY - CLOSED - BATCHES - {"cli_permission"} == computer_only
    assert ORDINARY | CLOSED <= builtins
    assert DRIVER_TOOLS.keys() - COMPUTER == {'clipboard_write', 'clipboard_read'}
    for name in computer_only | CLOSED:
        assert not allowed(Action(name))
