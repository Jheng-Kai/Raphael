import sqlite3
from types import SimpleNamespace

import pytest

from raphael_core.agent.conversations import Conversations
from raphael_core.agent.drafts import DraftStore
from raphael_core.agent.history import AgentHistory
from raphael_core.brain import db
from raphael_core.members.service import MembersService
from second_conversation import main_conversation

from .test_drafts import NAMES, desk, make, turn_in  # noqa: F401
from .test_narration import chat, typed
from .test_plugins import plugins  # noqa: F401
from .test_service import make_rig  # noqa: F401

FIELDS = dict(to="a@example.org", subject="Report", body="First draft")


@pytest.fixture
async def mail_rig(make_rig, desk, tmp_path):
    team = MembersService(desk.conn, tmp_path, background=SimpleNamespace())
    yield make_rig(plugins=desk.plugins.hub, drafts=desk.drafts, team=team)
    await team.aclose()


async def written(rig, client, desk, **offer):
    client.chats = [chat("", ("email_draft", {**FIELDS, **offer})), chat("Draft ready.")]
    asked = await typed(rig, "Write to the client", member_id=1)
    [draft] = next(turn for turn in await rig.turns(member_id=1) if turn["id"] == asked["turn_id"])["drafts"]
    return asked["turn_id"], draft


async def test_editing_a_change_to_a_draft_gives_the_draft_back_to_the_message_that_wrote_it(mail_rig, client, desk):
    rig = mail_rig
    first, draft = await written(rig, client, desk)
    assert (await desk.call("draft_save", id=draft["id"], digest=draft["digest"], body="The owner's words"))["saved"]
    client.chats = [chat("", ("email_draft", {**FIELDS, "body": "Shorter", "revise": True})), chat("Shorter now.")]
    second = (await typed(rig, "Make it shorter", member_id=1))["turn_id"]
    client.chats = [chat("How much shorter?")]
    await rig.call("agent.ask", {"member_id": 1, "session_id": "edit", "text": "Make it much shorter", "source": "app",
                                 "ui_language": "en", "replace_turn_id": second})
    cards = {turn["id"]: [(card["id"], card["body"]) for card in turn.get("drafts", [])] for turn in await rig.turns(member_id=1)}
    assert cards == {first: [(draft["id"], "Shorter")], second: []}
    assert [version["by_owner"] for version in desk.drafts.store.versions(draft["id"])] == [False, True, False]
    client.chats = [chat("", ("email_draft", {**FIELDS, "body": "Much shorter", "revise": True})), chat("Done.")]
    third = (await typed(rig, "One line", member_id=1))["turn_id"]
    kept = desk.drafts.store.get(draft["id"])
    assert (kept.turn_id, kept.body, kept.version) == (third, "Much shorter", 4)


@pytest.mark.parametrize("gone", ["edited", "deleted", "cleared"])
async def test_a_draft_a_colleague_took_over_stays_with_them(mail_rig, client, desk, gone):
    rig = mail_rig
    turn_id, draft = await written(rig, client, desk, hand_to=NAMES[2])
    assert (await desk.call("draft_handover", id=draft["id"], choice="yes"))["handed"]
    assert (await desk.call("draft_save", id=draft["id"], digest=draft["digest"], body="The owner's words"))["saved"]
    if gone == "edited":
        client.chats = [chat("Sure.")]
        await rig.call("agent.ask", {"member_id": 1, "session_id": "edit", "text": "Never mind", "source": "app",
                                     "ui_language": "en", "replace_turn_id": turn_id})
    elif gone == "deleted":
        await rig.call("agent.history.delete", {"member_id": 1, "turn_id": turn_id})
    else:
        await rig.call("conversations.clear", {"id": rig.service.conversations.main(1)})
    [taken_over] = await rig.turns(member_id=2)
    assert [(card["id"], card["holder_id"], card["body"]) for card in taken_over["drafts"]] == [(draft["id"], 2, "The owner's words")]
    assert [version["by_owner"] for version in desk.drafts.store.versions(draft["id"])] == [False, True]
    assert not any(turn.get("drafts") for turn in await rig.turns(member_id=1))


@pytest.mark.parametrize("order", [(0, 1), (1, 0)])
def test_a_draft_goes_with_the_last_of_its_messages(conn, order):
    store, history = DraftStore(conn, lambda: 5), AgentHistory(conn)
    draft = make(store, conn)
    turns = [draft.turn_id, turn_in(conn)]
    store.revise(draft, send_via=draft.send_via, to=draft.to, cc=draft.cc, subject=draft.subject, body="New", by_owner=False, turn_id=turns[1])
    history.delete(turns[order[0]])
    assert store.get(draft.id).turn_id == turns[order[1]]
    history.delete(turns[order[1]])
    assert store.get(draft.id) is None and not store.versions(draft.id)


def test_an_installed_database_learns_to_keep_them(monkeypatch, tmp_path):
    path = tmp_path / "installed.db"
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 126)
        old.setattr(Conversations, "main", lambda self, member_id=0: main_conversation(self.conn, member_id))
        conn = db.connect(path)
        store = DraftStore(conn, lambda: 5)
        draft = make(store, conn)
        store.revise(draft, send_via=draft.send_via, to=draft.to, cc=draft.cc, subject=draft.subject, body="New", by_owner=False,
                     turn_id=turn_in(conn))
    conn.close()
    upgraded = db.connect(path)
    upgraded.row_factory = sqlite3.Row
    AgentHistory(upgraded).delete(draft.turn_id)
    assert DraftStore(upgraded, lambda: 5).get(draft.id).body == "New"
    upgraded.close()


async def test_a_main_draft_and_a_panel_draft_can_only_revise_their_own_versions(mail_rig, client, desk):
    from .test_side_chat import ask, read, side
    rig = mail_rig
    _, main = await written(rig, client, desk)

    def revise(body, **offer):
        client.chats = [chat("", ("email_draft", {**FIELDS, "body": body, "revise": True, **offer})), chat("Ready.")]

    revise("Panel version")
    key = await ask(rig, "Prepare another version", member_id=1)
    [entry] = await read(rig, key, member_id=1)
    [draft] = entry["turn"]["drafts"]
    assert draft["body"] == "Panel version" and draft["id"] != main["id"]
    revise("Main revision")
    await typed(rig, "Shorten it", member_id=1)
    assert desk.drafts.store.get(main["id"]).body == "Main revision"
    revise("Panel revision", hand_to=NAMES[2])
    await ask(rig, "Shorten this too", member_id=1, chat_id=key)
    _, latest = await read(rig, key, member_id=1)
    assert latest["state"] == "waiting" and latest["turn"]["drafts"][0]["id"] == draft["id"]
    assert desk.drafts.store.get(draft["id"]).body == "Panel revision"
    await side(rig, "stop", member_id=1, chat_id=key, id=latest["id"])
    assert desk.drafts.store.get(draft["id"]).state == "discarded"
    assert desk.drafts.store.get(main["id"]).state == "draft"
