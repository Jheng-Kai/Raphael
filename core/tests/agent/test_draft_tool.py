import json
from dataclasses import replace

import pytest

from raphael_core.agent.actions import is_action
from raphael_core.agent.drafts import EmailDrafts
from raphael_core.agent.gate import ToolGate
from raphael_core.agent.harness_tools import HarnessToolError
from raphael_core.agent.permissions import PermissionCards
from raphael_core.agent.safety import SafetyGuard, SafetyRules
from raphael_core.agent.service import ALLOWED_NOTE, _Ask
from raphael_core.agent.speaker import RAPHAEL
from raphael_core.brain.openrouter import ChatToolCall, ChatTurn

from .conftest import decision
from .test_narration import use
from .test_drafts import SENT, connect_mail, sent
from .test_plugins import calls, plugins  # noqa: F401
from .test_service import make_rig  # noqa: F401


def chat(text, *tool_calls):
    return ChatTurn(text, [ChatToolCall(str(n), name, args, json.dumps(args)) for n, (name, args) in enumerate(tool_calls)],
                    "fake/model", 0.3, 10, 10, 1)


def finished(text="好了。"):
    return chat(json.dumps({"prefix": "Answer", "text": text, "detail": ""}))


async def typed(rig, text="Reply to the mail", session="live"):
    return await rig.call("agent.ask", {"session_id": session, "text": text, "ui_language": "en", "source": "app"})


MAIL = {"to": "a@b.co", "subject": "Re: lunch", "body": "Thursday works."}


class Office:
    def __init__(self, conn, plugins, make_rig):
        self.conn = conn
        self.rules = SafetyRules(conn)
        self.gate = ToolGate(plugins.hub, conn=conn, safety=SafetyGuard(self.rules))
        self.cards = PermissionCards(conn)
        self.drafts = EmailDrafts(conn, plugins.hub, self.gate)
        self.rig = make_rig(plugins=plugins.hub, gate=self.gate, permissions=self.cards, drafts=self.drafts)

    async def turn(self):
        turns = (await self.rig.call("agent.history.list", {"limit": 20}))["turns"]
        return turns[0]


@pytest.fixture
async def office(conn, plugins, make_rig):
    await connect_mail(plugins)
    return Office(conn, plugins, make_rig)


async def test_a_member_writes_the_mail_as_a_draft_and_cannot_send_it(office, client):
    client.decisions.append(decision("answer"))
    client.chats = [chat("I will write it.", ("email_draft", {**MAIL, "cc": "c@d.co"})), finished("The draft is waiting for you.")]
    result = await typed(office.rig)
    assert result["status"] == "done" and SENT == []
    assert result["text"] == "" and not client.reminders.calls
    turn = await office.turn()
    [card] = turn["drafts"]
    assert (card["mode"], card["state"], card["version"]) == ("card", "draft", 1)
    assert (card["to"], card["cc"], card["subject"], card["body"]) == ("a@b.co", "c@d.co", "Re: lunch", "Thursday works.")
    assert card["from"]["name"] == "Mail" and card["digest"]
    told = [m["content"] for m in client.chat_calls[1]["messages"] if m["role"] == "tool"][-1]
    assert "cannot send it" in told and "never say the mail was sent" in told
    assert "email_draft" in [tool["function"]["name"] for tool in client.chat_calls[0]["tools"]]


async def test_a_member_that_sends_mail_by_itself_is_told_to_write_a_draft(office, client, plugins):
    client.decisions.append(decision("answer"))
    client.chats = [chat("Sending.", use("Mail__send_email", MAIL)), chat("Writing a draft.", ("email_draft", MAIL)), finished()]
    await typed(office.rig)
    assert SENT == []
    told = [m["content"] for m in client.chat_calls[1]["messages"] if m["role"] == "tool"][-1]
    assert "Do not send this mail yourself" in told and "email_draft" in told
    [card] = (await office.turn())["drafts"]
    assert card["state"] == "draft"
    assert ("send_email", "blocked", "blocked") in [
        (step["tool"], step["outcome"], step["reason"]) for step in (await office.turn())["steps"]]


ASKED = {**MAIL, "ask_first": "Send the reply about lunch"}


async def test_in_allow_all_a_mail_that_needs_a_yes_is_asked_by_its_draft_and_not_by_a_second_card(office, client):
    office.rig.settings.set("action_mode", "bypass")
    client.decisions.append(decision("answer"))
    client.chats = [chat("Sending.", use("Mail__send_email", ASKED)), chat("Here it is.", ("email_draft", MAIL)), finished()]
    assert (await typed(office.rig))["status"] == "done"
    turn = await office.turn()
    [card] = turn["drafts"]
    assert card["state"] == "draft" and not turn.get("permissions") and SENT == []
    office.drafts.register(office.rig.rpc)
    await office.rig.call("integrations.draft_send", {"id": card["id"], "digest": card["digest"]})
    assert len(SENT) == 1 and not (await office.turn()).get("permissions")


async def test_in_allow_all_a_mail_nothing_asks_about_is_sent(office, client):
    office.rig.settings.set("action_mode", "bypass")
    client.decisions.append(decision("answer"))
    client.chats = [chat("Sending.", use("Mail__send_email", MAIL)), finished("Sent.")]
    assert (await typed(office.rig))["status"] == "done"
    assert len(SENT) == 1 and not (await office.turn()).get("drafts")


@pytest.mark.parametrize("case", ["no drafts for this member", "no draft card there"])
async def test_a_mail_that_no_draft_can_ask_about_keeps_the_permission_card(office, client, monkeypatch, case):
    office.rig.settings.set("action_mode", "bypass")
    if case == "no drafts for this member":
        monkeypatch.setattr(office.rig.service, "_speaker", lambda member_id: replace(RAPHAEL, draft_first=False))
    else:
        monkeypatch.setattr(office.rig.service, "_shows_drafts", lambda ask, kind: False)
    client.decisions.append(decision("answer"))
    client.chats = [chat("Sending.", use("Mail__send_email", ASKED))]
    assert (await typed(office.rig))["status"] == "confirm" and SENT == []


async def test_a_mail_under_a_never_rule_is_refused_and_not_drafted(office, client, conn):
    from raphael_core.agent.safety import DENY
    from .test_permission_cards import scoped_rule

    [key] = [tool.key for tool in office.gate.plugins.offered() if tool.name == "send_email"]
    scoped_rule(office.rules, key, DENY, "Send with Mail")
    client.decisions.append(decision("answer"))
    client.chats = [chat("Sending.", use("Mail__send_email", MAIL))]
    result = await typed(office.rig)
    assert "Send with Mail" in result["text"] and SENT == []
    assert len(client.chat_calls) == 1 and not (await office.turn()).get("drafts")


async def test_a_member_told_of_several_accounts_names_one_and_writes_one_draft(office, client, monkeypatch):
    from raphael_core.agent.drafts import Sender

    [plain] = office.drafts.senders("email")
    both = [Sender(f"{plain.key}#GMAIL_SEND_EMAIL@{ident}", f"Gmail ({ident}@b.co)", "email", plain.tool, "GMAIL_SEND_EMAIL", ident) for ident in ("home", "work")]
    monkeypatch.setattr(office.drafts, "senders", lambda kind=None: both)
    client.decisions.append(decision("answer"))
    client.chats = [chat("Here it is.", ("email_draft", MAIL)), chat("Again.", ("email_draft", {**MAIL, "via": "Gmail (work@b.co)"})), finished()]
    assert (await typed(office.rig))["status"] == "done"
    told = [m["content"] for m in client.chat_calls[1]["messages"] if m["role"] == "tool"][-1]
    assert "Gmail (home@b.co)" in told and "Gmail (work@b.co)" in told
    [card] = (await office.turn())["drafts"]
    assert card["from"]["key"] == both[1].key and SENT == []


@pytest.mark.parametrize("where, email, slack", [
    ({}, True, True), ({"source": "telegram"}, False, False), ({"peer": 1}, False, False), ({"quick": True}, False, False),
    ({"scope": "room"}, False, False), ({"scope": "room", "background_owner": True}, True, False),
])
def test_where_a_draft_card_can_be_shown(where, email, slack):
    from raphael_core.agent.service import AgentService

    ask = _Ask("s", "Send it", "en", **{"source": "app", **where})
    assert (AgentService._shows_drafts(ask, "email"), AgentService._shows_drafts(ask, "slack")) == (email, slack)


async def test_a_mail_app_that_only_keeps_drafts_is_not_a_way_to_send(office, client):
    client.decisions.append(decision("answer"))
    client.chats = [chat("Keeping it.", use("Mail__create_draft", MAIL)), finished()]
    await typed(office.rig)
    assert SENT == [] and "drafts" not in await office.turn()


async def test_without_draft_first_a_direct_send_is_a_call_like_any_other_through_the_gate(office, client, monkeypatch):
    monkeypatch.setattr(office.rig.service, "_speaker", lambda member_id: replace(RAPHAEL, draft_first=False))
    office.rules.ensure_seeded("en")
    assert office.rules.delete(next(rule.id for rule in office.rules.rules() if rule.kind == "send"))
    client.decisions.append(decision("answer"))
    client.chats = [chat("Sending.", use("Mail__send_email", MAIL)), finished("Sent.")]
    result = await typed(office.rig)
    assert result["status"] == "done" and SENT == [{"to": "a@b.co", "cc": "", "subject": "Re: lunch", "body": "Thursday works."}]


async def test_without_draft_first_an_ask_first_of_the_owner_still_asks_and_the_answer_is_a_card(office, client, monkeypatch):
    monkeypatch.setattr(office.rig.service, "_speaker", lambda member_id: replace(RAPHAEL, draft_first=False))
    office.rules.ensure_seeded("en")
    client.decisions.append(decision("answer"))
    client.chats = [chat("Sending.", use("Mail__send_email", {**MAIL, "ask_first": "Send the reply about lunch"})), finished("Sent.")]
    asked = await typed(office.rig)
    assert asked["status"] == "confirm" and SENT == []
    [card] = (await office.turn())["permissions"]
    assert (card["kind"], card["service"], card["tool"], card["state"], card["always"]) == ("tool", "Mail", "send_email", "pending", False)
    assert card["explain"] == "Send the reply about lunch"
    done = await office.rig.call("agent.confirm", {"id": asked["confirm"]["id"], "approved": True, "digest": card["digest"]})
    assert done["text"] == "Sent." and len(SENT) == 1
    told = [m["content"] for m in client.chat_calls[-1]["messages"] if m["role"] == "tool"][-1]
    assert ALLOWED_NOTE in told
    events = [json.loads(m["text"]) for m in (await office.turn())["messages"] if is_action(m["text"])]
    assert len({event["id"] for event in events}) == 1
    assert [event["state"] for event in events] == ["running", "paused", "running", "done"] and events[-1]["outcome"] == "ok"


async def test_without_draft_first_a_no_to_the_question_sends_nothing(office, client, monkeypatch):
    monkeypatch.setattr(office.rig.service, "_speaker", lambda member_id: replace(RAPHAEL, draft_first=False))
    office.rules.ensure_seeded("en")
    client.decisions.append(decision("answer"))
    client.chats = [chat("Sending.", use("Mail__send_email", {**MAIL, "ask_first": "Send the reply about lunch"}))]
    asked = await typed(office.rig)
    await office.rig.call("agent.confirm", {"id": asked["confirm"]["id"], "approved": False})
    assert SENT == [] and (await office.turn())["permissions"][0]["state"] == "denied"
    events = [json.loads(m["text"]) for m in (await office.turn())["messages"] if is_action(m["text"])]
    assert (events[-1]["state"], events[-1]["outcome"], events[-1]["reason"]) == ("done", "blocked", "declined")
    assert len({event["id"] for event in events}) == 1


async def test_a_draft_with_no_mailbox_tells_the_member_to_show_the_connect_card(conn, plugins, make_rig, client):
    office = Office(conn, plugins, make_rig)
    client.decisions.append(decision("answer"))
    client.chats = [chat("Writing.", ("email_draft", MAIL)), finished()]
    await typed(office.rig)
    told = [m["content"] for m in client.chat_calls[1]["messages"] if m["role"] == "tool"][-1]
    assert "connect_app" in told and "do not write it again" in told and "End this turn now" not in told
    [card] = (await office.turn())["drafts"]
    assert card["state"] == "draft" and card["senders"] == []


async def test_a_draft_for_a_colleague_nobody_knows_is_an_error_the_model_sees(office, client):
    client.decisions.append(decision("answer"))
    client.chats = [chat("Writing.", ("email_draft", {**MAIL, "hand_to": "沒有這個人"})), finished("I could not.")]
    await typed(office.rig)
    told = [m["content"] for m in client.chat_calls[1]["messages"] if m["role"] == "tool"][-1]
    assert "unknown_member" in told or "refused" in told
    assert "drafts" not in await office.turn()


async def test_a_draft_without_a_subject_or_body_is_a_bad_call(office, client):
    client.decisions.append(decision("answer"))
    client.chats = [chat("Writing.", ("email_draft", {"to": "a@b.co", "subject": "", "body": ""})), finished()]
    await typed(office.rig)
    told = [m["content"] for m in client.chat_calls[1]["messages"] if m["role"] == "tool"][-1]
    assert "email_draft refused these arguments" in told and "subject (string, required)" in told
    assert "drafts" not in await office.turn()


async def test_a_revision_updates_the_draft_in_the_chat_instead_of_writing_another(office, client):
    client.decisions.append(decision("answer"))
    client.chats = [chat("Writing.", ("email_draft", MAIL)), finished("Done.")]
    await typed(office.rig)
    first = (await office.turn())["drafts"][0]
    client.decisions.append(decision("answer"))
    client.chats = [chat("Shortening.", ("email_draft", {**MAIL, "body": "Thursday.", "revise": True})), finished("Shortened.")]
    await typed(office.rig, "Make it shorter", session="live-2")
    turn = await office.turn()
    [card] = turn["drafts"]
    assert (card["id"], card["version"], card["body"]) == (first["id"], 2, "Thursday.") and card["digest"] != first["digest"]
    assert office.drafts.store.versions(card["id"])[0]["digest"] == first["digest"]


@pytest.mark.parametrize(
    ("source", "scope", "quick", "peer"),
    [
        ("voice", "private", True, None),
        ("telegram", "private", False, None),
        ("app", "private", True, None),
        ("app", "private", False, 1),
        ("member", "exchange", False, 1),
        ("app", "room", False, None),
    ],
)
async def test_a_room_an_exchange_a_quick_question_and_a_phone_are_never_shown_a_draft(office, source, scope, quick, peer):
    turn = office.conn.execute("INSERT INTO agent_turns (session_id, question, route, prefix, text, status, created_at_ms)"
                               " VALUES ('s', 'q', 'answer', '', '', 'done', 1)").lastrowid
    ask = _Ask(session_id="s", text="Write to Ann", language="en", source=source, scope=scope, quick=quick, peer=peer, turn_id=turn)
    with pytest.raises(HarnessToolError) as refused:
        office.rig.service._show_draft(ask, MAIL)
    assert str(refused.value) == "private_chat_only"
    assert office.conn.execute("SELECT COUNT(*) FROM email_drafts").fetchone()[0] == 0
    assert office.drafts.views([turn]) == {}


async def test_a_refusal_in_a_room_tells_the_model_to_say_one_line_and_not_the_mail(office):
    from raphael_core.agent.service import _HARNESS_NOTES

    note = _HARNESS_NOTES["private_chat_only"]
    assert "one short sentence" in note and "Do not put the mail's text" in note
