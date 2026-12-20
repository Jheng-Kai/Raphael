from agent.test_narration import chat
from .test_answering import client, setup, member, typed, live_said  # noqa: F401


async def test_connect_app_reads_an_app_held_as_connected_at_composio_before_it_says_so(setup, client):
    rig, team = setup
    order = []

    class Cards:
        async def resolve(self, ident):
            from raphael_core.connectors.apps import APPS
            return APPS[ident]

        def needs_composio_key(self, app):
            return False

        async def verify(self, app):
            order.append(("read", app.id))

        async def setup_guide(self, app):
            return {}

        def show(self, **kwargs):
            order.append(("show", kwargs["reconnect"]))

    rig.service._cards = Cards()
    secretary = member(team)
    client.chats = [chat("", ("connect_app", {"app": "gmail"})), live_said("它已連接。")]
    await typed(rig, "看我的信", secretary.id)
    assert order == [("read", "gmail"), ("show", False)]
    order.clear()
    client.chats = [chat("", ("connect_app", {"app": "gmail", "reconnect": True})), live_said("請重新登入。")]
    await typed(rig, "重新連 Gmail", secretary.id)
    assert order == [("show", True)]


async def test_a_suggested_app_is_one_card_a_reply_that_the_answer_does_not_wait_for_and_a_closed_one_stays_closed(setup, client):
    rig, team = setup
    shown, cards, closed = [], {}, set()

    class Card:
        id, state, suggested = "c1", "pending", True

    class Cards:
        async def resolve(self, ident):
            from raphael_core.connectors.apps import APPS
            return APPS[ident]

        def needs_composio_key(self, app):
            return False

        async def verify(self, app):
            return None

        async def setup_guide(self, app):
            return {}

        def cards_of(self, turn_id):
            return cards.get(turn_id, [])

        def views(self, turn_ids):
            return {}

        def show(self, **kwargs):
            shown.append((kwargs["app"].id, kwargs["suggested"]))
            cards.setdefault(kwargs["turn_id"], []).append(Card)
            return Card

    class Proactive:
        def may_suggest(self, app):
            return app not in closed

        def task_note(self, conversation_id):
            return ""

    rig.service._cards = Cards()
    rig.service.proactive = Proactive()
    secretary = member(team)
    gmail = ("connect_app", {"app": "gmail", "suggest": True})
    client.chats = [chat("", gmail), chat("", ("connect_app", {"app": "googlecalendar", "suggest": True})), live_said("整理好了。")]
    assert (await typed(rig, "整理今天的待辦", secretary.id))["status"] == "done"
    assert shown == [("gmail", True)]

    def told(words, since=0):
        return any(words in str(call["messages"][-1].get("content")) for call in client.chat_calls[since:])

    assert told("not waiting for it") and told("One suggested app a reply")
    assert not told("closed this suggestion not long ago")
    closed.add("gmail")
    before = len(client.chat_calls)
    client.chats = [chat("", gmail), live_said("好。")]
    assert (await typed(rig, "再整理一次", secretary.id))["status"] == "done"
    assert shown == [("gmail", True)]
    assert told("closed this suggestion not long ago", before) and not told("not waiting for it", before)
    client.chats = [chat("", gmail), chat("", ("connect_app", {"app": "gmail"})), live_said("好。")]
    await typed(rig, "Gmail 可以幫我做什麼", secretary.id)
    assert shown == [("gmail", True), ("gmail", False)] and told("show its card without suggest", before)
