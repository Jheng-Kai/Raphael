import asyncio
from contextlib import asynccontextmanager

import httpx
import pytest

from raphael_core.agent.history import AgentHistory
from raphael_core.computer.handback import HANDBACK_WAIT_MS, HandbackCards

from .test_host_viewer import Cdp, expect_eventually, fake_tab, frame_for, host_frames, host_viewer

A_MINUTE = 60_000


@asynccontextmanager
async def sign_in_request(tmp_path, conn, **limits):
    wall = [1_790_000_000_000]
    viewer, browser = host_viewer(tmp_path)
    browser.cdp = Cdp(browser)
    cards = viewer.handbacks = HandbackCards(conn, None, now_ms=lambda: wall[0], **limits)
    cards.release_browser = viewer.finish_browser_card
    turn_id = AgentHistory(conn).add(session_id="sleep", question="Read my bills", route="answer", prefix="", text="",
                                     status="running", source="app", member_id=0)
    tab = fake_tab(browser, 0, 10, turn_id=turn_id)
    waiting = asyncio.create_task(cards.wait_for_browser(
        turn_id=turn_id, member_id=0, conversation_id=10, reason="sign_in", language="en", tab=tab, browser=browser))
    try:
        await expect_eventually(lambda: cards.browser_request(0, 10)[0] is tab)

        def asleep(milliseconds):
            wall[0] += milliseconds
            card = cards.views([turn_id])[turn_id][0]
            return card["state"], [identifier for _, identifier, _ in cards.store.waiting()] == [card["id"]]

        async def sign_in_and_press_done():
            request = (await viewer.status({"member_id": 0, "conversation_id": 10}))["host_request"]
            opened = await viewer.open({"member_id": 0, "conversation_id": 10})
            async with httpx.AsyncClient(trust_env=False, timeout=5) as client, \
                    host_frames(client, opened["url"].removesuffix("host.html")) as lines:
                await frame_for(lines, tab)
                control = {**opened, "takeover": request["request_id"]}
                assert (await viewer.control({**control, "held": True}))["control"] == "owner"
                assert (await viewer.control({**control, "held": False}))["control"] == "member"
            await asyncio.wait({waiting}, timeout=1)

        yield cards, turn_id, waiting, asleep, sign_in_and_press_done
    finally:
        waiting.cancel()
        await asyncio.gather(waiting, return_exceptions=True)
        await viewer.aclose()
        await browser.aclose()


@pytest.mark.parametrize("slept", [0, HANDBACK_WAIT_MS - A_MINUTE, HANDBACK_WAIT_MS + A_MINUTE, 20 * HANDBACK_WAIT_MS])
async def test_a_sign_in_request_is_there_after_the_computer_slept_and_done_ends_it(tmp_path, conn, slept):
    async with sign_in_request(tmp_path, conn) as (cards, turn_id, waiting, asleep, sign_in_and_press_done):
        assert asleep(slept) == ("control", True)
        await sign_in_and_press_done()
        assert waiting.done() and waiting.exception() is None
        assert cards.store.for_turns([turn_id])[turn_id][0].state == "done"


async def test_a_request_nobody_answers_ends_with_its_card_and_an_older_one_expires_by_the_clock(tmp_path, conn):
    async with sign_in_request(tmp_path, conn, wait_ms=50) as (cards, turn_id, waiting, asleep, _):
        left = cards.store.open(turn_id=turn_id, member_id=0, conversation_id=10, run_id="browser:left", reason="sign_in", app="Chrome", language="en")
        await asyncio.wait({waiting}, timeout=2)
        assert str(waiting.exception()) == "browser_handback_expired"
        asleep(A_MINUTE)
        assert {card.state for card in cards.store.for_turns([turn_id])[turn_id]} == {"expired"} and cards.store.get(left.id).state == "expired"
