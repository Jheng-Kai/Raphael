"""What a run's model call costs: written once when it is paid for, never when it was not sent."""

import asyncio

import pytest

from raphael_core.brain.openrouter import OpenRouterError
from raphael_core.brain.spend import SpendTracker

from .conftest import FakeModel, reply

MESSAGES = [{"role": "user", "content": "Press seven."}]


def spend_rows(conn):
    return [tuple(row) for row in conn.execute("SELECT estimated, request_id IS NOT NULL FROM spend")]


def pending(conn):
    return conn.execute("SELECT COUNT(*) FROM pending_spend").fetchone()[0]


async def test_a_paid_call_is_one_row_keyed_by_its_request(make_run, conn):
    run = make_run(FakeModel(reply(content="Done.")))
    await run._chat(MESSAGES, [])
    assert spend_rows(conn) == [(0, 1)] and pending(conn) == 0


async def test_a_call_the_provider_refused_is_not_charged(make_run, conn):
    run = make_run(FakeModel(OpenRouterError(402, "credits", "no credit")))
    with pytest.raises(Exception):
        await run._chat(MESSAGES, [])
    SpendTracker(conn).reconcile()
    assert spend_rows(conn) == [] and pending(conn) == 0


async def test_a_call_that_failed_before_it_was_sent_is_not_charged_at_the_next_start(make_run, conn):
    run = make_run(FakeModel(RuntimeError("the request could not be built")))
    with pytest.raises(RuntimeError):
        await run._chat(MESSAGES, [])
    SpendTracker(conn).reconcile()
    assert spend_rows(conn) == [] and pending(conn) == 0


async def test_cancelling_a_call_that_was_sent_records_one_marked_estimate_at_once(make_run, conn):
    started = asyncio.Event()

    async def silent(messages):
        started.set()
        await asyncio.sleep(30)

    run = make_run(FakeModel(silent))
    task = asyncio.ensure_future(run._chat(MESSAGES, []))
    await asyncio.wait_for(started.wait(), 2)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert spend_rows(conn) == [(1, 1)] and pending(conn) == 0
    SpendTracker(conn).reconcile()
    assert spend_rows(conn) == [(1, 1)]
