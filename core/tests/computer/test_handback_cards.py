import asyncio

import pytest

from raphael_core.agent.history import AgentHistory
from raphael_core.computer import handback
from raphael_core.computer.handback import HandbackCards, HandbackStore
from raphael_core.protocol import RpcError
from raphael_core.router import Router


class Rig:
    def __init__(self, conn):
        self.router = Router()
        self.events = []
        self.now = [1_800_000_000_000]
        self.cards = HandbackCards(conn, notify=lambda m, p: self.events.append((m, p)), now_ms=lambda: self.now[0])
        self.cards.register(self.router)
        self.turn = AgentHistory(conn).add(session_id="s", question="看一下上傳頁", route="answer", prefix="", text="",
                                           status="done", source="app", member_id=0)

    def open(self):
        return self.cards.store.open(turn_id=self.turn, member_id=0, conversation_id=None, run_id="earlier",
                                     reason="sign_in", app="Browser", language="en", note="Sign in to continue.")

    async def done(self, card):
        return await self.router.call("integrations.card_done", {"id": card.id})

    async def stop(self, card):
        return await self.router.call("integrations.card_stop", {"id": card.id})

    def state(self, card):
        return self.cards.store.get(card.id)


@pytest.fixture
def rig(conn):
    return Rig(conn)


async def test_a_card_that_needs_the_owner_tells_them_and_waits_with_them_until_it_ends(rig):
    from types import SimpleNamespace
    told = []
    rig.cards.needs_owner = told.append
    waiting = asyncio.create_task(rig.cards.wait_for_browser(
        turn_id=rig.turn, member_id=4, conversation_id=7, language="zh-TW", reason="sign_in",
        tab=SimpleNamespace(closed=asyncio.Event())))
    await asyncio.sleep(0)
    card, = rig.cards.cards_of(rig.turn)
    assert told == [4] and rig.cards.store.waiting() == [(4, card.id, 7)]
    assert (await rig.done(card))["done"]
    await waiting
    assert told == [4] and rig.cards.store.waiting() == []


@pytest.mark.parametrize("source", ["voice", "app"])
async def test_sign_in_returns_only_the_waiting_spoken_session_to_chat(rig, conn, source):
    from types import SimpleNamespace

    turn = AgentHistory(conn).add(session_id="waiting", question="Read my messages", route="answer", prefix="", text="",
                                  status="running", source=source, member_id=0)
    waiting = asyncio.create_task(rig.cards.wait_for_browser(
        turn_id=turn, member_id=0, conversation_id=None, language="en", reason="sign_in",
        tab=SimpleNamespace(closed=asyncio.Event())))
    await asyncio.sleep(0)
    card, = rig.cards.cards_of(turn)
    expected = {"turn_id": turn, "member_id": 0}
    assert rig.events == [("agent.turn", {**expected, "waiting_session": "waiting"} if source == "voice" else expected)]
    assert not waiting.done()
    assert (await rig.done(card))["done"]
    await waiting
    assert rig.events[-1] == ("agent.turn", expected)


@pytest.mark.parametrize("finish", ["done", "stop"])
async def test_browser_handback_keeps_the_same_tab_and_only_resolves_once(rig, finish):
    from raphael_core.computer.host_browser import BrowserError

    from types import SimpleNamespace
    tab = SimpleNamespace(closed=asyncio.Event())
    waiting = asyncio.create_task(rig.cards.wait_for_browser(
        turn_id=rig.turn, member_id=0, conversation_id=None, language="zh-TW", reason="sign_in", tab=tab))
    await asyncio.sleep(0)
    card, = rig.cards.cards_of(rig.turn)
    assert card.view()["browser"]
    assert rig.cards.browser_request(0, None) == (tab, card)
    assert rig.cards.browser_request(0, 1) == (None, None)
    if finish == "done":
        assert (await rig.done(card))["done"]
        assert not (await rig.done(card))["done"]
        await waiting
        assert rig.state(card).state == "done"
    else:
        assert (await rig.stop(card))["stopped"]
        with pytest.raises(BrowserError, match="browser_handback_stopped"):
            await waiting
        assert rig.state(card).state == "stopped"


async def test_a_restart_while_the_owner_holds_the_computer_fails_the_card_and_resumes_nothing(rig, conn):
    card = rig.open()
    await rig.cards.aclose()
    restarted = HandbackCards(conn, now_ms=lambda: rig.now[0])
    again = restarted.store.get(card.id)
    assert (again.state, again.error) == ("failed", "interrupted")
    router = Router()
    restarted.register(router)
    result = await router.call("integrations.card_done", {"id": card.id})
    assert not result["done"] and result["card"]["state"] == "failed"


async def test_a_card_moves_only_along_its_edges(conn):
    store = HandbackStore(conn, lambda: 1)
    AgentHistory(conn).add(session_id="s", question="q", route="answer", prefix="", text="", status="done", source="app")
    card = store.open(turn_id=1, member_id=0, conversation_id=None, run_id="r" * 32, reason="sign_in", app="Chrome", language="en")
    assert store.open(turn_id=1, member_id=0, conversation_id=None, run_id="r" * 32, reason="payment", app="Chrome",
                      language="en").seq == 2
    states = list(handback.MOVES)
    for start in states:
        for to in states:
            with conn:
                conn.execute("UPDATE handback_cards SET state=? WHERE id=?", (start, card.id))
            moved = store.move(card.id, to)
            assert (moved is not None) == (to in handback.MOVES[start]), (start, to)


async def test_unknown_cards_and_calls_without_a_card_are_refused(rig):
    for method in ("integrations.card_done", "integrations.card_stop"):
        for params in ({}, {"id": 3}, {"id": "missing"}):
            with pytest.raises(RpcError):
                await rig.router.call(method, params)


async def test_the_cards_of_a_deleted_turn_go_with_it(rig, conn):
    card = rig.open()
    other = AgentHistory(conn).add(session_id="t", question="另一個", route="answer", prefix="", text="", status="done",
                                   source="app", member_id=0)
    conn.execute("INSERT INTO handback_cards (id, turn_id, seq, member_id, run_id, reason, language, state, created_at_ms,"
                 " updated_at_ms, expires_at_ms) VALUES ('x', ?, 1, 0, 'r', 'sign_in', 'en', 'done', 1, 1, 2)", (other,))
    AgentHistory(conn).delete(rig.turn)
    assert [row[0] for row in conn.execute("SELECT turn_id FROM handback_cards")] == [other]
