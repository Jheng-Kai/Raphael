import pytest

from .conftest import decision, tool_plan
from .test_draft_tool import MAIL, office  # noqa: F401
from .test_drafts import FAILING, Desk, connected_desk, desk, sent, sent_calls  # noqa: F401
from .test_message_edits import team_rig  # noqa: F401
from .test_narration import chat, typed
from .test_pages import _tool_reply
from .test_plugins import calls, plugins, tools_offered  # noqa: F401
from .test_service import make_rig, spoken  # noqa: F401


async def test_a_mail_whose_send_was_cut_off_by_a_crash_is_not_sent_again_unchanged(desk, plugins, sent, monkeypatch):
    class PowerLoss(BaseException):
        pass

    deliver = plugins.hub._connector.call_tool

    async def deliver_then_stop(*args, **kwargs):
        await deliver(*args, **kwargs)
        raise PowerLoss

    draft, _, turn = desk.write()
    with monkeypatch.context() as patch:
        patch.setattr(plugins.hub._connector, "call_tool", deliver_then_stop)
        with pytest.raises(PowerLoss):
            await desk.call("draft_send", id=draft.id, digest=draft.digest)
    assert len(sent) == 1 and desk.drafts.store.get(draft.id).state == "sending"
    restarted = Desk(desk.conn, plugins)
    [card] = restarted.drafts.views([turn])[turn]
    retry = await restarted.call("draft_send", id=card["id"], digest=card["digest"], retry_version=card["version"])
    assert (len(sent), card["state"], card["error"], retry["sent"]) == (1, "failed", "outcome_unknown", False)
    edited = await restarted.call("draft_save", id=card["id"], digest=card["digest"], body="Did my last mail arrive?")
    assert (await restarted.call("draft_send", id=card["id"], digest=edited["draft"]["digest"]))["sent"] and len(sent) == 2


async def test_a_mail_that_surely_did_not_go_can_be_retried_after_a_restart(desk, plugins, sent):
    draft, _, turn = desk.write()
    FAILING.append(True)
    try:
        assert not (await desk.call("draft_send", id=draft.id, digest=draft.digest))["sent"]
    finally:
        FAILING.pop()
    restarted = Desk(desk.conn, plugins)
    [card] = restarted.drafts.views([turn])[turn]
    retry = await restarted.call("draft_send", id=card["id"], digest=card["digest"], retry_version=card["version"])
    assert retry["sent"] and len(sent) == 1


@pytest.fixture
def mail_chat(office, team_rig, make_rig):
    rig = make_rig(team=team_rig.members, gate=office.gate, plugins=office.gate.plugins,
                   permissions=office.cards, drafts=office.drafts)
    office.drafts.register(rig.rpc)
    return rig


async def quick_mail(rig, client, sent):
    rig.settings.set("action_mode", "ask")
    client.decisions.append(decision("answer"))
    client.plans.append(tool_plan(("Mail__send_email", MAIL)))
    client.replies.append(spoken("Answer", "The message has not been sent."))
    result = await rig.ask("Email the lunch reply to a@b.co", language="en")
    assert "Mail__send_email" in tools_offered(client)
    assert not sent and not (await rig.turns())[0].get("drafts")
    assert result["status"] == "confirm", [line for call in client.json_calls for line in call["user"].splitlines()
                                            if "email_draft" in line]


async def test_a_quick_request_that_can_show_no_draft_asks_before_it_sends(mail_chat, client, sent):
    await quick_mail(mail_chat, client, sent)


async def test_a_quick_request_asks_as_much_with_the_draft_preference_off(mail_chat, client, sent):
    mail_chat.settings.set("raphael_draft_first", False)
    await quick_mail(mail_chat, client, sent)


def revise_work_mail(desk, disconnect):
    entry = desk.service.store.connectors["composio:gmail"]
    entry.accounts[0]["label"] = "personal@example.org"
    entry.accounts.append({"id": "ca_work", "status": "ACTIVE", "label": "work@example.org"})
    first, _, _ = desk.write(via="work@example.org")
    if disconnect:
        entry.accounts.pop()
    revised, _, turn = desk.write(body="Shorter.", revise=True)
    assert revised.id == first.id and revised.version == 2
    [card] = desk.drafts.views([turn])[turn]
    return first.send_via, card


async def test_a_revised_draft_whose_mailbox_is_gone_waits_for_the_owner_to_choose_one(connected_desk):
    work, card = revise_work_mail(connected_desk, True)
    result = await connected_desk.call("draft_send", id=card["id"], digest=card["digest"])
    assert (card["from"], result["sent"], len(sent_calls(connected_desk.fake))) == ({"key": work, "name": ""}, False, 0)


async def test_a_revised_draft_goes_from_the_mailbox_it_was_written_for(connected_desk):
    work, card = revise_work_mail(connected_desk, False)
    assert card["from"]["key"] == work and card["from"]["name"] == "Gmail (work@example.org)"
    assert (await connected_desk.call("draft_send", id=card["id"], digest=card["digest"]))["sent"]
    assert sent_calls(connected_desk.fake)[0][0]["account"] == "ca_work"


async def accept_revision(rig, client, target):
    async def offer(name, revise):
        fields = {**MAIL, "hand_to": name, "revise": revise, "body": "Yes." if revise else MAIL["body"]}
        client.chats = [chat("", ("email_draft", fields)), chat('{"text":"Ready for review."}')]
        await typed(rig, f"Revise the reply for {name}." if revise else f"Draft a reply for {name} to send.")
        return (await rig.turns())[0]["drafts"][0]

    first = await offer("Bob", False)
    card = await offer(target, True)
    assert card["id"] == first["id"] and card["version"] == 2
    assert f"whether {target} may send it" in _tool_reply(client)
    result = await rig.call("integrations.draft_handover", {"id": card["id"], "choice": "yes"})
    assert result["handed"]
    return card["offer"]["name"], result["draft"]["holder_id"]


async def test_a_revised_draft_is_offered_to_the_colleague_named_last(mail_chat, team_rig, client):
    team_rig.members.store.create_member(name="Bob", role="Editor")
    carol = team_rig.members.store.create_member(name="Carol", role="Reviewer")
    assert await accept_revision(mail_chat, client, "Carol") == ("Carol", carol.id)


async def test_a_revised_draft_can_be_offered_to_the_same_colleague_again(mail_chat, team_rig, client):
    bob = team_rig.members.store.create_member(name="Bob", role="Editor")
    assert await accept_revision(mail_chat, client, "Bob") == ("Bob", bob.id)


async def test_a_mailbox_named_that_is_not_there_changes_no_sender(connected_desk):
    entry = connected_desk.service.store.connectors["composio:gmail"]
    entry.accounts[0]["label"] = "personal@example.org"
    entry.accounts.append({"id": "ca_work", "status": "ACTIVE", "label": "work@example.org"})
    first, _, _ = connected_desk.write(via="work@example.org")
    entry.accounts.pop()
    left, _, _ = connected_desk.write(body="Shorter.", revise=True, via="work@example.org")
    chosen, _, _ = connected_desk.write(body="Shorter.", revise=True, via="Gmail")
    assert (left.send_via, chosen.send_via) == (first.send_via, connected_desk.drafts.senders()[0].key)


async def test_an_interrupted_send_recorded_by_an_earlier_version_is_uncertain_too(desk, plugins, sent):
    draft, _, turn = desk.write()
    with desk.conn as conn:
        conn.execute("UPDATE email_drafts SET state='failed', error='interrupted' WHERE id=?", (draft.id,))
    restarted = Desk(desk.conn, plugins)
    [card] = restarted.drafts.views([turn])[turn]
    retry = await restarted.call("draft_send", id=card["id"], digest=card["digest"], retry_version=card["version"])
    assert (card["error"], retry["sent"], sent) == ("outcome_unknown", False, [])
