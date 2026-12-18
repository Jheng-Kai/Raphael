import asyncio
import json
import logging

import httpx
import pytest

from raphael_core.agent.history import AgentHistory
from raphael_core.agent.team_context import snapshot
from raphael_core.connectors.apps import APPS
from raphael_core.connectors.cards import Card, CardStore, ConnectorCards
from raphael_core.connectors.service import ConnectorsService
from raphael_core.connectors.store import Connector
from raphael_core.evaluate.google_fixture import CLIENT_ID, GoogleFixture
from raphael_core.integrations.service import IntegrationsService
from raphael_core.integrations.vault import MemoryVault
from raphael_core.protocol import RpcError
from raphael_core.router import Router

from test_connectors import Platform


class Rig:
    def __init__(self, tmp_path, conn, fixture, *, clock=None, transport=None, browser=None):
        self.conn, self.fixture = conn, fixture
        self.vault = MemoryVault()
        self.hub = IntegrationsService(conn, tmp_path, self.vault)
        self.router = Router()
        self.hub.register(self.router)
        self.connectors = ConnectorsService(tmp_path, self.vault, self.hub, transport=transport or fixture.transport,
                                            open_browser=browser or fixture.browser, sleep=lambda _: asyncio.sleep(0))
        self.connectors.register(self.router)
        self.events = []
        self.resumed = []
        self.now = clock or [1_800_000_000_000]
        self.cards = ConnectorCards(conn, self.router, self.connectors, notify=lambda m, p: self.events.append((m, p)),
                                    now_ms=lambda: self.now[0])
        self.cards.register(self.router)

        async def resume(turn_id):
            self.resumed.append(turn_id)
        self.cards.resume = resume
        self.turn = AgentHistory(conn).add(session_id="s", question="請找主旨含代號的信", route="answer", prefix="",
                                           text="", status="running", source="app", member_id=0)

    async def configure(self):
        await self.router.call("connectors.google.configure", {"client_id": CLIENT_ID, "gmail": "read", "calendar": "read"})

    def card(self, app="gmail"):
        return self.cards.show(turn_id=self.turn, member_id=0, conversation_id=None, app=APPS[app], language="zh-TW")

    async def connect(self, card):
        result = await self.router.call("integrations.card_connect", {"id": card.id})
        await self.cards.idle()
        return result, self.cards.store.get(card.id)


@pytest.fixture
def fixture():
    return GoogleFixture("n0nce")


async def test_a_card_signs_in_through_the_loopback_and_resumes_its_task_once(tmp_path, conn, fixture, caplog):
    caplog.set_level(logging.DEBUG)
    rig = Rig(tmp_path, conn, fixture)
    await rig.configure()
    card = rig.card()
    assert card.state == "pending" and not card.reconnect
    started, card = await rig.connect(card)
    assert started["started"] and started["card"]["state"] == "authorizing"
    assert (card.state, card.tool_count, card.resumed) == ("connected", 2, True)
    assert rig.resumed == [rig.turn]
    assert fixture.sign_ins == [{"url_digest": fixture.sign_ins[0]["url_digest"], "authorization_endpoint": True,
                                 "client": True, "pkce": True, "state_present": True, "loopback": True}]
    assert rig.cards.ready_tools(APPS["gmail"]) == ["gmail_search", "gmail_get_message"]
    assert await fixture.replay() is None
    again, card = await rig.connect(card)
    assert not again["started"] and card.state == "connected"
    assert rig.resumed == [rig.turn] and fixture.opened == 1
    seen = json.dumps(rig.events) + json.dumps(card.view()) + caplog.text + json.dumps(
        [list(row) for row in conn.execute("SELECT * FROM connect_cards")])
    assert fixture.secrets and not any(secret in seen for secret in fixture.secrets)
    assert ("agent.turn", {"turn_id": rig.turn, "member_id": 0}) in rig.events


async def test_a_cancelled_sign_in_never_connects_and_can_be_tried_again(tmp_path, conn, fixture):
    fixture.mode = "hold"
    rig = Rig(tmp_path, conn, fixture)
    await rig.configure()
    card = rig.card()
    await rig.router.call("integrations.card_connect", {"id": card.id})
    while not fixture.opened:
        await asyncio.sleep(0.01)
    assert rig.cards.store.get(card.id).state == "authorizing"
    assert (await rig.router.call("integrations.card_cancel", {"id": card.id}))["cancelled"]
    await rig.cards.idle()
    card = rig.cards.store.get(card.id)
    assert card.state == "cancelled" and not rig.cards.ready_tools(APPS["gmail"]) and not rig.resumed
    fixture.mode = "approve"
    _, card = await rig.connect(card)
    assert card.state == "connected" and rig.resumed == [rig.turn]


async def test_a_refused_callback_fails_without_connecting(tmp_path, conn, fixture):
    fixture.mode = "deny"
    rig = Rig(tmp_path, conn, fixture)
    await rig.configure()
    _, card = await rig.connect(rig.card())
    assert (card.state, card.error, card.resumed) == ("failed", "denied", False)
    assert not rig.cards.ready_tools(APPS["gmail"]) and not rig.resumed


async def test_a_forged_callback_keeps_authorizing_until_a_valid_callback(tmp_path, conn, fixture):
    fixture.mode = "forged"

    async def browser(url):
        await fixture.browser(url)
        pending = rig.cards.store.get(card.id)
        assert (pending.state, pending.error, pending.resumed) == ("authorizing", "", False)
        assert not rig.cards.ready_tools(APPS["gmail"]) and not rig.resumed
        assert not rig.vault.get("connectors:google:refresh_token")
        fixture.mode = "approve"
        await fixture.browser(url)

    rig = Rig(tmp_path, conn, fixture, browser=browser)
    await rig.configure()
    card = rig.card()
    _, connected = await rig.connect(card)
    assert (connected.state, connected.error, connected.resumed) == ("connected", "", True)
    assert rig.cards.ready_tools(APPS["gmail"]) == ["gmail_search", "gmail_get_message"]
    assert rig.resumed == [rig.turn] and fixture.opened == 2
    assert await fixture.replay() is None
    _, connected = await rig.connect(connected)
    assert connected.state == "connected" and rig.resumed == [rig.turn] and fixture.opened == 2


async def test_a_grant_without_the_apps_scope_is_never_connected(tmp_path, conn):
    fixture = GoogleFixture("n0nce", scopes="calendar-only")
    rig = Rig(tmp_path, conn, fixture)
    await rig.configure()
    gmail, calendar = rig.card("gmail"), rig.card("googlecalendar")
    _, gmail = await rig.connect(gmail)
    assert (gmail.state, gmail.error) == ("failed", "scope")
    _, calendar = await rig.connect(calendar)
    assert (calendar.state, calendar.tool_count) == ("connected", 1) and fixture.opened == 1
    assert not rig.resumed


async def test_a_turn_with_two_cards_resumes_once_when_both_are_connected(tmp_path, conn, fixture):
    rig = Rig(tmp_path, conn, fixture)
    await rig.configure()
    gmail, calendar = rig.card("gmail"), rig.card("googlecalendar")
    await rig.connect(gmail)
    assert not rig.resumed
    await rig.connect(calendar)
    assert rig.resumed == [rig.turn]
    assert rig.card("gmail") is None


async def test_an_expired_card_starts_no_sign_in(tmp_path, conn, fixture):
    rig = Rig(tmp_path, conn, fixture)
    await rig.configure()
    card = rig.card()
    rig.now[0] += 24 * 3600 * 1000
    result, card = await rig.connect(card)
    assert not result["started"] and card.state == "expired"
    assert fixture.opened == 0 and not rig.resumed
    assert rig.cards.views([rig.turn])[rig.turn][0]["state"] == "expired"


async def test_without_a_google_or_composio_setup_the_card_fails_and_no_browser_opens(tmp_path, conn, fixture):
    rig = Rig(tmp_path, conn, fixture)
    _, card = await rig.connect(rig.card())
    assert (card.state, card.error) == ("failed", "needs_composio_key") and fixture.opened == 0


async def test_composio_connects_the_same_card_when_it_is_the_setup(tmp_path, conn):
    opened = []

    async def browser(url):
        opened.append(url)
    platform = Platform()
    rig = Rig(tmp_path, conn, GoogleFixture("n0nce"), transport=httpx.MockTransport(platform), browser=browser)
    rig.vault.set("connectors:composio:key", "ak_test")
    _, card = await rig.connect(rig.card())
    assert (card.state, card.tool_count) == ("connected", 3) and len(opened) == 1
    assert rig.resumed == [rig.turn]


async def test_an_expired_sign_in_makes_a_reconnect_card(tmp_path, conn, fixture):
    rig = Rig(tmp_path, conn, fixture)
    await rig.configure()
    await rig.connect(rig.card())
    fixture.expire_access()
    rig.connectors.google.forget_access()
    with pytest.raises(Exception):
        await rig.connectors.call_google("gmail_search", {"q": "n0nce"})
    assert rig.connectors.store.connectors["google"].status == "EXPIRED"
    turn = AgentHistory(conn).add(session_id="t", question="再找一次", route="answer", prefix="", text="",
                                  status="running", source="app", member_id=0)
    card = rig.cards.show(turn_id=turn, member_id=0, conversation_id=None, app=APPS["gmail"], language="zh-TW")
    assert card.reconnect and card.state == "pending"
    _, card = await rig.connect(card)
    assert (card.state, card.reconnect, card.tool_count) == ("connected", True, 2)
    assert rig.resumed == [rig.turn, turn]


async def test_explicit_reconnect_signs_in_even_when_the_current_tools_are_ready(tmp_path, conn, fixture):
    rig = Rig(tmp_path, conn, fixture)
    await rig.configure()
    await rig.connect(rig.card())
    opened = fixture.opened
    turn = AgentHistory(conn).add(session_id="reconnect", question="Reconnect Gmail", route="answer", prefix="", text="", status="done", source="app")
    card = rig.cards.show(turn_id=turn, member_id=0, conversation_id=None, app=APPS["gmail"], language="en", reconnect=True)
    assert card.reconnect and rig.cards.ready_tools(APPS["gmail"])
    _, card = await rig.connect(card)
    assert card.state == "connected" and fixture.opened == opened + 1


async def test_the_roster_counts_the_apps_tools_after_the_card_connects(tmp_path, conn, fixture):
    rig = Rig(tmp_path, conn, fixture)
    await rig.configure()

    class Team:
        _connections = staticmethod(rig.hub.connections)

        @staticmethod
        def roster():
            return []

        @staticmethod
        def primary_id():
            return 0
    before = snapshot(Team, 0, "en")
    assert [(app["id"], app["state"], app["tools"]) for app in before.apps] == [("google", "needs_sign_in", 0)]
    _, card = await rig.connect(rig.card())
    after = snapshot(Team, 0, "en")
    assert [(app["id"], app["state"], app["tools"]) for app in after.apps] == [("google", "ready", 3)]
    assert after.revision != before.revision and card.tool_count == 2


async def test_an_unknown_inventory_is_never_connected(tmp_path, conn, fixture):
    rig = Rig(tmp_path, conn, fixture)

    class Broken:
        @staticmethod
        def _connections():
            raise OSError("unreadable")

        @staticmethod
        def roster():
            return []

        @staticmethod
        def primary_id():
            return 0
    assert snapshot(Broken, 0, "en").inventory_state == "unknown"

    def unreadable(*args):
        raise ValueError("unreadable store")
    rig.connectors.tool_available = unreadable
    card = rig.card()
    assert card is not None and card.state == "pending"


async def test_a_card_moves_only_along_its_edges(conn):
    store = CardStore(conn, lambda: 1)
    AgentHistory(conn).add(session_id="s", question="q", route="answer", prefix="", text="", status="done", source="app")
    card = store.open(turn_id=1, member_id=0, conversation_id=None, app="gmail", language="en", reconnect=False)
    assert store.open(turn_id=1, member_id=0, conversation_id=None, app="gmail", language="en", reconnect=False).id == card.id
    assert store.move(card.id, "connected") is None
    assert store.move(card.id, "cancelled").state == "cancelled"
    assert store.move(card.id, "cancelled") is None
    assert store.move(card.id, "authorizing").state == "authorizing"
    assert store.move(card.id, "authorizing") is None
    assert store.move(card.id, "connected", tool_count=2).state == "connected"
    for to in ("failed", "cancelled", "authorizing", "expired"):
        assert store.move(card.id, to) is None
    assert store.claim_resume(1) and not store.claim_resume(1)


async def test_a_sign_in_cut_off_by_a_restart_is_interrupted(conn):
    store = CardStore(conn, lambda: 1)
    AgentHistory(conn).add(session_id="s", question="q", route="answer", prefix="", text="", status="done", source="app")
    card = store.open(turn_id=1, member_id=0, conversation_id=None, app="gmail", language="en", reconnect=False)
    store.move(card.id, "authorizing")
    restarted = CardStore(conn, lambda: 2)
    assert (restarted.get(card.id).state, restarted.get(card.id).error) == ("failed", "interrupted")


async def test_unknown_cards_are_refused(tmp_path, conn, fixture):
    rig = Rig(tmp_path, conn, fixture)
    for params in ({}, {"id": 3}, {"id": "missing"}):
        with pytest.raises(RpcError):
            await rig.router.call("integrations.card_connect", params)


def _shown(app, state, error):
    return Card("c", 1, 1, 1, app, "zh-TW", False, state, error, None, (), 0, 0, False, "", "", "").view()


def test_only_a_google_app_is_told_about_the_google_sign_in():
    other = _shown("twitter", "failed", "not_configured")
    assert other["error"] == "needs_composio_key" and other["missing"]["requirement"] == "composio_key"
    google = _shown("gmail", "failed", "not_configured")
    assert google["error"] == "not_configured" and google["missing"]["requirement"] == "google_client"


def test_a_card_that_timed_out_asks_for_no_setup():
    assert "missing" not in _shown("twitter", "expired", "not_configured")
    assert "missing" not in _shown("gmail", "expired", "needs_composio_key")


async def test_a_composio_card_signing_in_again_replaces_the_account_that_stopped(tmp_path, conn):
    deleted = []
    platform = Platform()

    def transport(request):
        path = request.url.path.removeprefix("/api/v3.1")
        if request.method == "DELETE" and path == "/connected_accounts/ca_dead":
            deleted.append(path)
            return httpx.Response(200, json={"success": True})
        return platform(request)

    async def browser(url):
        pass
    rig = Rig(tmp_path, conn, GoogleFixture("n0nce"), transport=httpx.MockTransport(transport), browser=browser)
    rig.vault.set("connectors:composio:key", "ak_test")
    rig.connectors.store.connectors["composio:gmail"] = Connector("composio:gmail", "composio", status="EXPIRED", name="Gmail",
        accounts=[{"id": "ca_dead", "status": "EXPIRED", "label": "公司信箱"}])
    card = rig.cards.show(turn_id=rig.turn, member_id=0, conversation_id=None, app=APPS["gmail"], language="zh-TW", reconnect=True)
    _, card = await rig.connect(card)
    assert card.state == "connected" and deleted == ["/connected_accounts/ca_dead"]
    assert [(a["id"], a["label"]) for a in rig.connectors.store.connectors["composio:gmail"].accounts] == [("ca_test", "公司信箱")]


async def test_a_composio_card_that_reconnects_an_app_still_read_as_connected_takes_its_one_accounts_place(tmp_path, conn):
    deleted = []
    platform = Platform()

    def transport(request):
        path = request.url.path.removeprefix("/api/v3.1")
        if request.method == "DELETE" and path == "/connected_accounts/ca_main":
            deleted.append((path, request.url.params.get("revoke_on_delete")))
            return httpx.Response(200, json={"success": True})
        return platform(request)

    async def browser(url):
        pass
    rig = Rig(tmp_path, conn, GoogleFixture("n0nce"), transport=httpx.MockTransport(transport), browser=browser)
    rig.vault.set("connectors:composio:key", "ak_test")
    rig.connectors.store.connectors["composio:gmail"] = Connector("composio:gmail", "composio", status="ACTIVE", name="Gmail",
        accounts=[{"id": "ca_main", "status": "ACTIVE", "label": "Jack"}])
    card = rig.cards.show(turn_id=rig.turn, member_id=0, conversation_id=None, app=APPS["gmail"], language="zh-TW", reconnect=True)
    _, card = await rig.connect(card)
    assert card.state == "connected" and deleted == [("/connected_accounts/ca_main", None)]
    assert [(a["id"], a["label"]) for a in rig.connectors.store.connectors["composio:gmail"].accounts] == [("ca_test", "Jack")]


async def test_an_app_composio_no_longer_connects_gets_its_card_even_while_the_list_says_connected(tmp_path, conn):
    listing = [None]
    platform = Platform()

    def transport(request):
        if request.method == "GET" and request.url.path.endswith("/connected_accounts"):
            return httpx.Response(200, json={"items": listing[0] if listing[0] is not None else [
                {"id": "ca_test", "status": "ACTIVE", "toolkit": {"slug": "gmail"}}]})
        return platform(request)

    async def browser(url):
        pass
    rig = Rig(tmp_path, conn, GoogleFixture("n0nce"), transport=httpx.MockTransport(transport), browser=browser)
    rig.vault.set("connectors:composio:key", "ak_test")
    _, card = await rig.connect(rig.card())
    assert card.state == "connected" and rig.cards.ready_tools(APPS["gmail"])
    await rig.cards.verify(APPS["gmail"])
    assert rig.card() is None
    listing[0] = []
    await rig.cards.verify(APPS["gmail"])
    assert not rig.cards.ready_tools(APPS["gmail"]) and rig.connectors.store.connectors["composio:gmail"].status == "INACTIVE"
    later = AgentHistory(conn).add(session_id="s", question="again", route="answer", prefix="", text="", status="running",
                                   source="app", member_id=0)
    again = rig.cards.show(turn_id=later, member_id=0, conversation_id=None, app=APPS["gmail"], language="zh-TW")
    assert again is not None and again.state == "pending"


def _stalled_on(path_end, platform, release):
    async def transport(request):
        if request.url.path.endswith(path_end):
            await release.wait()
        return platform(request)
    return httpx.MockTransport(transport)


async def test_a_card_whose_sign_in_page_cannot_be_made_fails_instead_of_waiting_for_a_browser_that_never_opens(tmp_path, conn):
    opened, release = [], asyncio.Event()

    async def browser(url):
        opened.append(url)
    rig = Rig(tmp_path, conn, GoogleFixture("n0nce"), transport=_stalled_on("/link", Platform(), release), browser=browser)
    rig.vault.set("connectors:composio:key", "ak_test")
    rig.cards._start_s = 0.2
    card = rig.card()
    started = await rig.router.call("integrations.card_connect", {"id": card.id})
    assert started["started"] and started["card"]["state"] == "authorizing"
    try:
        await asyncio.wait_for(rig.cards.idle(), 5)
    finally:
        release.set()
    card = rig.cards.store.get(card.id)
    assert (card.state, card.error) == ("failed", "no_answer") and not opened and not rig.resumed
    assert not rig.connectors.login_pending
    _, again = await rig.connect(card)
    assert again.state == "connected" and opened == ["https://connect.composio.dev/link/lt_private"]


async def test_a_card_and_connect_apps_open_the_same_sign_in_page(tmp_path, conn):
    opened = []

    async def browser(url):
        opened.append(url)
    rig = Rig(tmp_path, conn, GoogleFixture("n0nce"), transport=httpx.MockTransport(Platform()), browser=browser)
    rig.vault.set("connectors:composio:key", "ak_test")
    from_apps = await rig.router.call("connectors.connect", {"toolkit": "gmail"})
    assert from_apps["connected"]
    turn = AgentHistory(conn).add(session_id="again", question="Reconnect Gmail", route="answer", prefix="", text="", status="running", source="app")
    card = rig.cards.show(turn_id=turn, member_id=0, conversation_id=None, app=APPS["gmail"], language="zh-TW", reconnect=True)
    _, card = await rig.connect(card)
    assert card.state == "connected" and len(opened) == 2 and opened[0] == opened[1]


async def test_a_card_signs_in_again_the_way_its_app_is_connected_when_the_owners_own_google_is_set_up_too(tmp_path, conn):
    opened = []

    async def browser(url):
        opened.append(url)
    rig = Rig(tmp_path, conn, GoogleFixture("n0nce"), transport=httpx.MockTransport(Platform()), browser=browser)
    rig.vault.set("connectors:composio:key", "ak_test")
    assert (await rig.router.call("connectors.connect", {"toolkit": "gmail"}))["connected"]
    await rig.configure()
    turn = AgentHistory(conn).add(session_id="again", question="Reconnect Gmail", route="answer", prefix="", text="", status="running", source="app")
    card = rig.cards.show(turn_id=turn, member_id=0, conversation_id=None, app=APPS["gmail"], language="zh-TW", reconnect=True)
    _, card = await asyncio.wait_for(rig.connect(card), 10)
    assert card.state == "connected" and opened == [opened[0], opened[0]]


async def test_a_card_says_why_when_the_browser_cannot_be_opened(tmp_path, conn):
    async def browser(url):
        raise OSError("no browser")
    rig = Rig(tmp_path, conn, GoogleFixture("n0nce"), transport=httpx.MockTransport(Platform()), browser=browser)
    rig.vault.set("connectors:composio:key", "ak_test")
    _, card = await rig.connect(rig.card())
    assert (card.state, card.error) == ("failed", "browser") and not rig.resumed
    view = rig.cards.view(card)
    assert (view["error"], view["retry"]) == ("browser", True)


async def test_a_suggested_card_never_holds_its_turn_and_closing_it_is_remembered(tmp_path, conn, fixture):
    rig = Rig(tmp_path, conn, fixture)
    closed = []

    class Proactive:
        def suggestion_dismissed(self, app):
            closed.append(app)

    rig.cards.proactive = Proactive()
    offered = rig.cards.show(turn_id=rig.turn, member_id=0, conversation_id=None, app=APPS["googlecalendar"], language="zh-TW",
                             suggested=True)
    assert offered.suggested and rig.cards.view(offered)["suggested"] is True
    assert [card.suggested for card in rig.cards.cards_of(rig.turn)] == [True]
    assert not rig.cards.store.claim_resume(rig.turn)
    needed = rig.card()
    assert not needed.suggested and "suggested" not in rig.cards.view(needed)
    assert rig.cards.store.move(needed.id, "authorizing") and rig.cards.store.move(needed.id, "connected", tool_count=2)
    assert rig.cards.store.get(offered.id).state == "pending"
    assert rig.cards.store.claim_resume(rig.turn) and not rig.cards.store.claim_resume(rig.turn)
    assert rig.cards.close(rig.cards.store.get(offered.id)).state == "cancelled" and closed == ["googlecalendar"]
    turn = AgentHistory(conn).add(session_id="t", question="再找一次", route="answer", prefix="", text="",
                                  status="running", source="app", member_id=0)
    plain = rig.cards.show(turn_id=turn, member_id=0, conversation_id=None, app=APPS["googlecalendar"], language="zh-TW")
    assert rig.cards.close(plain).state == "cancelled" and closed == ["googlecalendar"]
