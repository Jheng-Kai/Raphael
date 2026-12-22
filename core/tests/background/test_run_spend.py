import asyncio

import httpx
import pytest

from brain.test_cut_stream import cut_stream, paid_stream
from raphael_core.agent.ledger import Ledger
from raphael_core.background.run import summary_reply
from raphael_core.brain.openrouter import OpenRouterClient, OpenRouterError, TextCompletion
from raphael_core.brain.spend import SpendTracker

from .conftest import turn
from .test_run import Rig, stop_of


@pytest.fixture
async def rig(conn, plugins):
    rig = Rig(conn, plugins)
    yield rig
    await rig.meteo.http.aclose()


def spend_rows(conn):
    return [tuple(row) for row in conn.execute("SELECT estimated, request_id IS NOT NULL FROM spend ORDER BY id")]


def pending(conn):
    return conn.execute("SELECT COUNT(*) FROM pending_spend").fetchone()[0]


async def test_a_paid_task_call_is_one_row_keyed_by_its_request(rig, conn):
    rig.client.replies = [turn("Done.")]
    await rig.chat()
    assert spend_rows(conn) == [(0, 1)] and pending(conn) == 0


async def test_a_task_call_the_provider_refused_is_not_charged(rig, conn):
    rig.client.replies = [OpenRouterError(401, "auth", "bad key")]
    await stop_of(rig.chat())
    SpendTracker(conn).reconcile()
    assert spend_rows(conn) == [] and pending(conn) == 0


async def test_a_task_call_that_failed_before_it_was_sent_is_not_charged(rig, conn):
    rig.client.replies = [RuntimeError("the request could not be built")]
    assert await stop_of(rig.chat()) == ("failed", "error")
    SpendTracker(conn).reconcile()
    assert spend_rows(conn) == [] and pending(conn) == 0


async def test_a_task_call_whose_reply_was_lost_is_charged_once_at_once(rig, conn, monkeypatch):
    monkeypatch.setattr("raphael_core.failures.RETRY_WAITS", (0, 0, 0))
    rig.client.replies = [RuntimeError("the request timed out")] * 4
    assert await stop_of(rig.chat()) == ("failed", "error")
    assert pending(conn) == 0
    assert spend_rows(conn) == [(1, 1)] * 4
    SpendTracker(conn).reconcile()
    assert len(spend_rows(conn)) == 4


@pytest.mark.parametrize(("first", "rows"), [
    (lambda: cut_stream("openrouter"), [(1, 1), (0, 1)]),
    (lambda: httpx.Response(429, json={"error": {"message": "Rate limited"}}), [(0, 1)]),
], ids=["cut after it began", "refused"])
async def test_a_task_reply_cut_after_it_began_is_charged_beside_its_retry(conn, plugins, monkeypatch, first, rows):
    monkeypatch.setattr("raphael_core.failures.RETRY_WAITS", (0,))
    replies = iter([first(), paid_stream()])
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda request: next(replies))) as http:
        rig = Rig(conn, plugins, client=OpenRouterClient(lambda: "sk-or-v1-test", http=http), model="openai/gpt-6-luna")
        try:
            await rig.chat()
        finally:
            await rig.meteo.http.aclose()
    assert spend_rows(conn) == rows and pending(conn) == 0
    assert rig.run.ledger.total == pytest.approx(sum(row[0] for row in conn.execute("SELECT cost_usd FROM spend")))
    first_id, retry_of = [row[0] for row in conn.execute("SELECT request_id FROM spend ORDER BY id")][0], [
        row[0] for row in conn.execute("SELECT retry_of FROM spend ORDER BY id")][-1]
    assert retry_of == (first_id if len(rows) == 2 else None)


async def test_cancelling_a_task_call_that_was_sent_records_one_marked_estimate_at_once(rig, conn):
    started = asyncio.Event()

    async def silent(**kwargs):
        started.set()
        await asyncio.sleep(30)

    rig.client.replies = [silent]
    task = asyncio.ensure_future(rig.chat())
    await asyncio.wait_for(started.wait(), 2)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert spend_rows(conn) == [(1, 1)] and pending(conn) == 0


async def test_stopping_a_task_after_its_call_was_sent_records_one_marked_estimate_at_once(rig, conn):
    started = asyncio.Event()

    async def silent(**kwargs):
        started.set()
        await asyncio.sleep(30)

    rig.client.replies = [silent]
    waiting = asyncio.ensure_future(rig.chat())
    await asyncio.wait_for(started.wait(), 2)
    rig.run.cancel()
    assert await stop_of(waiting) == ("cancelled", None)
    assert spend_rows(conn) == [(1, 1)] and pending(conn) == 0


class Summaries:
    def __init__(self, outcome):
        self.outcome = outcome
        self.started = asyncio.Event()

    async def chat_text(self, **kwargs):
        self.started.set()
        if isinstance(self.outcome, BaseException):
            raise self.outcome
        if callable(self.outcome):
            return await self.outcome()
        return self.outcome


def summary(conn, provider):
    return summary_reply(provider, "fake/model", system="Summarise.", user="A long task.", max_tokens=100,
                         ledger=Ledger(SpendTracker(conn, now_ms=lambda: 1_000)))


def completion():
    return TextCompletion("Summary.", "fake/model", 0.01, 10, 5, 20, [])


async def test_a_summary_call_is_one_row_keyed_by_its_request(conn):
    await summary(conn, Summaries(completion()))
    assert spend_rows(conn) == [(0, 1)] and pending(conn) == 0


async def test_a_summary_call_the_provider_refused_is_not_charged(conn):
    with pytest.raises(OpenRouterError):
        await summary(conn, Summaries(OpenRouterError(402, "credits", "no credit")))
    SpendTracker(conn).reconcile()
    assert spend_rows(conn) == [] and pending(conn) == 0


async def test_a_summary_call_that_failed_before_it_was_sent_is_not_charged(conn):
    with pytest.raises(RuntimeError):
        await summary(conn, Summaries(RuntimeError("the request could not be built")))
    SpendTracker(conn).reconcile()
    assert spend_rows(conn) == [] and pending(conn) == 0


async def test_cancelling_a_summary_call_that_was_sent_records_one_marked_estimate_at_once(conn):
    async def silent():
        await asyncio.sleep(30)

    provider = Summaries(silent)
    task = asyncio.ensure_future(summary(conn, provider))
    await asyncio.wait_for(provider.started.wait(), 2)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert spend_rows(conn) == [(1, 1)] and pending(conn) == 0
