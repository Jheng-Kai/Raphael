import pytest

from integrations.conftest import Servers
from integrations.test_inventory import toolkit
from integrations.test_service import add
from raphael_core.agent.drafts import EmailDrafts
from raphael_core.agent.permissions import PermissionCards
from raphael_core.agent.plugins import tool_key
from raphael_core.agent.policy import Action
from raphael_core.agent.safety import ALLOW, ASK, DENY, SafetyRules, narrow_scope
from raphael_core.connectors.service import COMPOSIO_SERVER, META_EXECUTE

from .test_composio import READ, WRITE, envelope, guarded_composio  # noqa: F401
from .test_message_edits import team_rig  # noqa: F401
from .test_narration import chat, typed, use
from .test_permission_cards import finished
from .test_plugins import calls  # noqa: F401
from .test_service import make_rig  # noqa: F401

RUN = tool_key(COMPOSIO_SERVER, META_EXECUTE)
EXECUTE = "Composio__" + META_EXECUTE
UPDATE = "NOTION_UPDATE_PAGE"


def with_notion(connected):
    rig, fake, managed = connected
    notion = toolkit(managed, managed.hub, managed.vault, "notion", tools=(UPDATE,))
    managed._tool_catalog[notion.id] = [{"slug": UPDATE, "name": "Update page", "tags": ["updateHint"]}]
    rig.settings.set("action_mode", "ask")
    return rig, fake


def sent(fake):
    return [[call["tool_slug"] for call in item["arguments"]["tools"]] for item in fake.called]


@pytest.mark.parametrize("always", [True, False])
async def test_always_on_one_connected_app_still_asks_for_every_other_action(guarded_composio, client, always):
    rig, fake = with_notion(guarded_composio)
    client.chats = [chat("Checking.", (EXECUTE, envelope())), finished("Checked.")]
    await typed(rig, "Fetch my mail.")
    [card] = (await rig.turns())[0]["permissions"]
    assert (card["service"], card["tool"], card["always"]) == ("Gmail", READ, True)
    await rig.call("agent.confirm", {"id": card["id"], "approved": True, "always": always})
    if always:
        client.chats = [chat("Checking.", (EXECUTE, envelope())), finished("Checked.")]
        assert (await typed(rig, "Fetch my mail again."))["status"] == "done"
    client.chats = [chat("Updating.", (EXECUTE, envelope(UPDATE)))]
    assert (await typed(rig, "Rename the sample page."))["status"] == "confirm"
    assert sent(fake) == [[READ]] * (2 if always else 1)
    assert [rule.action for rule in SafetyRules(rig.conn).rules() if rule.scope] == (["Gmail：Find mail"] if always else [])


async def test_a_card_that_runs_several_actions_offers_no_always(guarded_composio, client):
    rig, fake = with_notion(guarded_composio)
    both = {"tools": [*envelope()["tools"], *envelope(UPDATE)["tools"]]}
    client.chats = [chat("Copying.", (EXECUTE, both))]
    asked = await typed(rig, "Put my mail on the sample page.")
    assert asked["status"] == "confirm" and "always" not in asked["confirm"] and not fake.called
    gate = rig.service._gate
    assert gate.always_allow(RUN, "Gmail", READ, "en", envelope()) and gate.waived(Action(RUN, envelope()))
    assert not gate.waived(Action(RUN, both)) and not gate.waived(Action(RUN, {"tools": []}))


def test_an_approval_that_covered_every_connected_app_ends_and_a_refusal_stays(conn):
    rules = SafetyRules(conn)
    allowed = rules.always(narrow_scope(RUN), "Composio：" + META_EXECUTE, "en")
    kept = rules.always(narrow_scope("mcp:notes/note"), "Notes：note", "en")
    rules.update(allowed.id, verdict=DENY)
    assert {rule.id for rule in SafetyRules(conn).rules() if rule.scope} == {allowed.id, kept.id}
    rules.update(allowed.id, verdict=ALLOW)
    assert [rule.id for rule in SafetyRules(conn).rules() if rule.scope] == [kept.id]


@pytest.mark.parametrize("app", ["Gmail", "Notes"])
async def test_auto_asks_before_a_write_after_any_connected_app_was_read(guarded_composio, client, calls, app):
    rig, fake, managed = guarded_composio
    managed.hub._connector._opener = servers = Servers()
    managed.hub.register(rig.rpc)
    await add(rig.rpc, servers)
    rig.settings.set("action_mode", "direct")
    read = (EXECUTE, envelope()) if app == "Gmail" else use("Notes__look", {"topic": "tea"})
    client.chats = [chat("Reading.", read), chat("Saving.", use("Notes__note", {"text": "Release review at 10 AM"}))]
    assert (await typed(rig, "Read it and save the time in Notes."))["status"] == "confirm"
    assert (sent(fake), calls) == (([[READ]], []) if app == "Gmail" else ([], ["look"]))
    [turn] = await rig.turns()
    assert "external_content" not in str(turn["steps"])


@pytest.mark.parametrize("verdict", [ASK, DENY])
async def test_a_rule_changed_to_never_holds_the_card_that_was_already_open(guarded_composio, team_rig, make_rig, conn, client, verdict):
    original, fake, managed = guarded_composio
    gate = original.service._gate
    rig = make_rig(team=team_rig.members, gate=gate, plugins=managed.hub, permissions=PermissionCards(conn),
                   drafts=EmailDrafts(conn, managed.hub, gate))
    rig.settings.set("action_mode", "direct")
    rig.settings.set("raphael_draft_first", False)
    rules = SafetyRules(conn)
    client.chats = [chat("Ready.", (EXECUTE, envelope(WRITE))), finished("Done.")]
    asked = await typed(rig, "Send the lunch reply.")
    rule = next(rule for rule in rules.rules() if rule.kind == "send")
    assert asked["status"] == "confirm" and not fake.called
    rules.update(rule.id, verdict=verdict)
    await rig.confirm(asked["confirm"]["id"])
    assert sent(fake) == ([] if verdict == DENY else [[WRITE]])
    told = str(client.chat_calls[-1]["messages"][-1]["content"])
    assert (rule.action in told) == (verdict == DENY)
