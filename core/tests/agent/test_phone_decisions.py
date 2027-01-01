import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from raphael_core.agent.card_facts import card_facts
from raphael_core.agent.gate import ToolGate
from raphael_core.agent.permissions import PermissionCards
from raphael_core.agent.phone_questions import allowed, background_card, check_background
from raphael_core.agent.policy import Action, Confirmations, Tier
from raphael_core.protocol import RpcError
from raphael_core.remote import Remote
from .test_drafts import desk, plugins, sent
from .test_local_commands import local_hub
from .test_narration import chat, typed, use
from .test_service import make_rig, until


def test_known_actions_and_batches_need_a_complete_safe_card():
    for name in ("mcp:owner_files/read_file", "mcp:owner_files/write_file", "mcp:computer-7/edit_file",
                 "mcp:calendar/new_action", "routine_create", "member_routine_update", "set_alarm"):
        assert allowed(Action(name, {"path": "report.txt"})), name
    assert allowed(Action("mcp:local/local_exec", {"command": "count reports"}))
    assert allowed(Action("cli_permission", {"command": "count reports"}))
    calls = [{"name": "routine_create", "arguments": {"title": "Lunch"}}]
    for batch in ("management_batch", "team_admin_batch"):
        assert allowed(Action(batch, {"operations": calls}))
        for name in ("new_kind", "mcp:computer-7/fill_card", "mcp:computer-7/fill_login", "request_secret",
                     "group_delete", "memory_clear", "memory_summary_clear", "settings_update", "action_mode",
                     "member_delete", "member_history_delete", "conversation_clear", "safety", "connect_app",
                     "add_mcp_server", "pairing", "remove_key", "mcp:local/unknown", "mcp:computer-7/unknown"):
            assert not allowed(Action(batch, {"operations": calls + [{"name": name, "arguments": {}}]})), name
    assert allowed(Action("mcp:service/payInvoice", {"key": "payment terms", "password": "key points"}))
    assert not allowed(Action("mcp:mail/send", descriptor_approval=True))
    assert not allowed(Action("mcp:local/local_exec", {"command": "read .env"}))
    assert allowed(Action("mcp:local/local_exec", {"command": "echo payment terms and key points"}))
    assert allowed(Action("mcp:mail/send", {"body": "4111 1111 1111 1112"}))
    assert not allowed(Action("mcp:mail/send", {"body": "4111 1111 1111 1111"}))


def test_destructive_ids_and_wrappers_stay_at_the_computer():
    from raphael_core.management import ACTIONS, publish
    for item in ACTIONS:
        if item.destructive:
            assert not allowed(Action(item.name)), item.name
            assert not allowed(Action(*publish(item.name, {}))), item.name
    assert not allowed(Action("memory_update", {"operations": [{"action": "add"}, {"action": "remove"}]}))
    assert not allowed(Action("memory_document_update", {"text": ""}))
    assert not allowed(Action("dictionary_manage", {"action": "unknown", "arguments": {}}))
    assert allowed(Action(*publish("member_routine_create", {"title": "Payment terms"})))
    assert allowed(Action("cli_permission", {"details": {"tool_name": "Write", "input": {"path": "keys.md"}}}))
    assert not allowed(Action("mcp:mail/send", {"body": 4111111111111111}))
    assert not allowed(Action("member_update", {"tools": []}))


def test_background_cards_keep_the_full_delivery_and_arm_only_once():
    body = "All the text " * 150
    action = Action("mcp:mail/send_message", {"to": "person@example.com", "body": body, "command": "deliver"})
    pending = Confirmations(lambda: 0).open("one", 3, action, Tier.T3, "en")
    facts = card_facts(action.tool, action.args, gate=ToolGate())
    ref = SimpleNamespace(name="send_message")
    paused = SimpleNamespace(pending=pending, waiting=SimpleNamespace(ref=ref, arguments=dict(action.args), facts=facts))
    item = dict(id=pending.id, task_id=25, digest=pending.digest, text="private", expires_at_ms=90, facts=facts)
    view = background_card(item, paused, None)
    assert view["task_id"] == 25
    assert view["facts"] == facts and [row["value"] for row in facts["fields"]] == [action.args["to"], body, "deliver"]
    assert not {"summary", "reason", "message", "explain", "detail", "always", "text"} & view.keys()
    assert background_card({**item, "permission": {**view, "kind": "tool", "always": True}}, paused, None) == view
    assert background_card(dict(item, digest="wrong"), paused, None) is None
    for now, digest, always in ((0.59, pending.digest, False), (1, "wrong", False), (1, pending.digest, True)):
        with pytest.raises(RpcError):
            check_background(paused, True, now, None, digest, always, False)
    check_background(paused, True, 0.6, None, pending.digest, False, False)
    check_background(paused, False, 0, None, pending.digest, False, False)
    paused.waiting.arguments["to"] = "other@example.com"
    with pytest.raises(RpcError):
        check_background(paused, True, 1, None, pending.digest, False, False)


async def test_phone_can_only_answer_the_displayed_command_once(make_rig, client, conn):
    hub, host = local_hub(conn)
    rig = make_rig(plugins=hub, permissions=PermissionCards(conn))
    rig.settings.set("action_mode", "ask")
    command = "echo payment terms and key points"
    client.chats = [chat("Checking.", ("local__local_exec", {"command": command})), chat('{"text":"Checked."}')]
    asked = await typed(rig, "Check the processor load")
    prompt = asked["confirm"]
    card = prompt["phone"]
    assert prompt["facts"]["command"] == command and prompt["facts"]["place"]
    assert card["after_seq"] >= 0 and "always" not in card
    pending = rig.service._confirmations.pending(prompt["id"])
    assert pending.phone == dict(card, facts=prompt["facts"])
    answer = dict(id=prompt["id"], approved=True, source="phone", digest=card["digest"])
    for extra in ({"always": True}, {"never": True}, {"digest": "stale"}, {"drafts": []}):
        with pytest.raises(RpcError):
            await rig.call("agent.confirm", {**answer, **extra})
    original = pending.action.args["command"]
    pending.action.args["command"] = "different"
    with pytest.raises(RpcError):
        await rig.call("agent.confirm", answer)
    pending.action.args["command"] = original
    assert not host.execute.await_count
    await rig.call("agent.confirm", answer)
    with pytest.raises(RpcError):
        await rig.call("agent.confirm", answer)
    assert host.execute.await_count == 1 and hub.settings.get("local_commands_mode") == "ask"


def contract(name):
    path = Path(__file__).resolve().parents[3] / "app/src-tauri/link/contract" / (name + ".json")
    return json.loads(path.read_text(encoding="utf-8"))["result"]


def remote_desk(desk):
    return Remote(SimpleNamespace(agent=SimpleNamespace(turn=desk.drafts._history.get),
                                  drafts=desk.drafts, register=desk.router.register, call=desk.router.call))


async def test_phone_sends_only_the_current_draft_and_cannot_approve_a_descriptor(desk, monkeypatch, sent):
    remote = remote_desk(desk)
    draft, _, turn = desk.write(to="reader@example.com", subject="Visits", body="Friday")
    request = dict(peer="one", method="integrations.draft_send", params={"id": draft.id, "digest": draft.digest})
    saved = await desk.call("draft_save", id=draft.id, digest=draft.digest, body="Payment terms and key points")
    with pytest.raises(RpcError):
        await remote.call(request)
    request["params"]["digest"] = saved["draft"]["digest"]
    with monkeypatch.context() as patch:
        patch.setattr(desk.gate, "descriptor_change", AsyncMock(return_value=object()))
        assert await remote.call(request) == {"sent": False}
        assert not sent
    assert await remote.call(request) == contract("integrations.draft_send")
    assert await remote.call(request) == {"sent": False}
    assert len(sent) == 1 and sent[0]["body"] == "Payment terms and key points"
    other, _, _ = desk.write(body="Leave this unsent")
    assert await remote.call(dict(peer="one", method="integrations.draft_discard",
                                  params={"id": other.id, "digest": other.digest})) == contract("integrations.draft_discard")
    assert len(sent) == 1


@pytest.mark.parametrize("error, shown", [("", None), ("no_sender", "no_sender"), ("http_500", "other")])
async def test_phone_learns_why_a_draft_was_not_sent(desk, error, shown):
    from raphael_core.phone_views import draft_view
    draft, _, turn = desk.write(to="reader@example.com", subject="Visits", body="Friday")
    await desk.drafts._refused(draft, error)
    card, = desk.drafts.views([turn])[turn]
    view = draft_view(card)
    assert view.get("error") == shown and view["state"] == "draft"


async def test_secret_drafts_cannot_be_read_or_sent(desk, sent):
    from raphael_core.phone_views import draft_view
    draft, _, turn = desk.write(body="4111 1111 1111 1111")
    card, = desk.drafts.views([turn])[turn]
    assert draft_view(card) == {"title_key": "mail.title", "params": {}, "open_computer": True}
    with pytest.raises(RpcError):
        await remote_desk(desk).call(dict(peer="one", method="integrations.draft_send",
                                          params={"id": draft.id, "digest": draft.digest}))
    assert not sent


def test_masked_fields_and_truncated_values_still_bind_the_complete_action():
    record = SimpleNamespace(input_schema={"properties": {"reference": {"writeOnly": True}}})
    gate = ToolGate()

    def shown(suffix, reference):
        action = Action("mcp:Notes/post", {"text": "a" * 20000 + suffix, "reference": reference})
        facts = card_facts(action.tool, action.args, gate=gate, record=record)
        pending = Confirmations().open("one", 3, action, Tier.T2, "en")
        paused = SimpleNamespace(pending=pending, waiting=SimpleNamespace(ref=SimpleNamespace(name="post"), arguments=action.args, facts=facts))
        card = dict(id=pending.id, source="background", state="pending", kind="tool",
                    facts=facts, expires_at_ms=90, digest=pending.digest, message=action.args, summary=reference)
        assert background_card({"permission": dict(card, kind="unknown")}, paused, gate) is None
        assert facts["incomplete"] is True
        assert background_card({"permission": card}, paused, gate) is None
        with pytest.raises(RpcError):
            check_background(paused, True, 1, gate, pending.digest, False, False)
        return facts, pending.digest

    first, digest = shown("one", "hidden value")
    assert "hidden value" not in str(first) and first["fields"][1]["value"].endswith("\u2026")
    for other, changed in [shown("two", "hidden value"), shown("one", "changed value")]:
        assert first == other and digest != changed


def test_only_complete_cards_can_be_answered_from_a_phone():
    gate = ToolGate()
    for args in ({"password": "violet"}, {"key": "green"}, {"item": {"password": "blue"}},
                 {"text": "x" * 20001}):
        action = Action("mcp:Notes/post", args)
        facts = card_facts(action.tool, args, gate=gate)
        pending = Confirmations().open("one", 1, action, Tier.T2, "en")
        item = dict(id=pending.id, digest=pending.digest, facts=facts, expires_at_ms=0)
        paused = SimpleNamespace(pending=pending, waiting=SimpleNamespace(ref=SimpleNamespace(name="post"), facts=facts))
        assert facts["incomplete"] and background_card(item, paused, gate) is None
    assert not card_facts("mcp:Notes/post", {"text": "[redacted]"}, gate=gate).get("incomplete")


async def test_phone_turn_shares_the_window_facts_then_keeps_only_the_outcome(make_rig, client, conn):
    hub, host = local_hub(conn)
    shown = []

    def notify(method, params):
        if method == "agent.asked":
            shown.append(params["confirm"])

    rig = make_rig(plugins=hub, permissions=PermissionCards(conn), notify=notify)
    rig.settings.set("action_mode", "ask")
    client.chats = [chat("Checking.", ("local__local_exec", {"command": "list-files"})), chat('{"text":"Checked."}')]
    remote = Remote(SimpleNamespace(agent=rig.service, _conn=conn, register=lambda *args: None, call=rig.call,
                                    background=SimpleNamespace(_paused={})))

    async def history():
        params = {"member_id": 0, "conversation_id": rig.service.conversations.main(0)}
        result = await remote.call({"method": "agent.history.list", "peer": "one", "params": params})
        return result["turns"][0]["permissions"]

    await rig.service.ask("phone-42", "List the files", "en", "phone", channel_message="42")
    await until(lambda: shown)
    prompt, = shown
    pending, = await history()
    assert pending == dict(prompt["phone"], facts=prompt["facts"])
    assert pending["facts"]["command"] == "list-files" and pending["state"] == "pending"
    await rig.call("agent.confirm", dict(id=pending["id"], source="phone", approved=False, digest=pending["digest"]))
    closed, = await history()
    assert closed == dict(id=pending["id"], source="ask", state="denied", facts=pending["facts"], after_seq=pending["after_seq"])
    assert not host.execute.await_count


@pytest.mark.parametrize("name, arguments, area", [
    ("connection_tools", {"id": "notes", "tools": ["write_page"], "enabled": True}, "connections"),
    ("connection_enable", {"id": "notes", "enabled": True}, "connections"),
    ("member_command_save", {"member_id": 0, "name": "timetable", "template": "Check the departures. {input}"}, None),
])
async def test_an_approval_asked_in_the_window_waits_in_its_phone_conversation(
        make_rig, client, conn, tmp_path, name, arguments, area):
    from members.test_answering import Team, member
    from raphael_core.management import publish

    changed = []
    team = Team(conn, tmp_path)
    rig = make_rig(team=team.members, permissions=PermissionCards(conn),
                   notify=lambda method, params: changed.append(params) if method == "agent.turn" else None)
    team.members.register(rig.rpc)
    rig.settings.set("action_mode", "ask")
    reader = member(team, name="Reader")
    client.chats = [chat("One moment.", use(*publish(name, arguments))), chat("Done.")]
    remote = Remote(SimpleNamespace(agent=rig.service, _conn=conn, register=lambda *args: None, call=rig.call,
                                    background=SimpleNamespace(_paused={})))
    conversation = rig.service.conversations.main(reader.id)

    async def latest():
        result = await remote.call({"method": "agent.history.list", "peer": "one", "params": {
            "member_id": reader.id, "conversation_id": conversation}})
        return result["turns"][0]

    try:
        reply = await typed(rig, "Turn it on", member_id=reader.id)
        assert changed[-1]["turn_id"] == reply["turn_id"]
        confirm, turn = reply["confirm"], await latest()
        if area:
            assert turn["cards"] == [{"title_key": "cards.waiting", "params": {}, "open_computer": True,
                                      "kind": "permission", "state": "pending", "area": area}]
            assert "permissions" not in turn and "phone" not in confirm
        else:
            assert turn["permissions"] == [dict(confirm["phone"], facts=confirm["facts"])]
            assert "cards" not in turn
        await rig.call("agent.confirm", dict(id=confirm["id"], approved=False))
        settled = await latest()
        assert not any(card["state"] == "pending" for card in settled.get("cards", []) + settled.get("permissions", []))
    finally:
        await team.memory.aclose()
