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
