"""Tests for the ledger: every paid call of a request, written to the spend and added up."""

import asyncio
import logging
import subprocess
import sys
from contextlib import closing

import pytest

from raphael_core.agent import ledger as ledger_module
from raphael_core.agent.ledger import PURPOSE, Ledger
from raphael_core.agent.narration import NarratedLoop
from raphael_core.brain.db import connect
from raphael_core.brain.openrouter import ChatTurn, OpenRouterError
from raphael_core.brain.spend import SpendTracker
from raphael_core.worker.loop import Stop


@pytest.fixture
def spend(conn):
    return SpendTracker(conn, now_ms=lambda: 1_000)


def rows(conn):
    return [
        tuple(r)
        for r in conn.execute(
            "SELECT purpose, model, cost_usd, prompt_tokens, completion_tokens FROM spend"
            " ORDER BY id"
        )
    ]


def test_the_spend_of_the_assistant_has_its_own_purpose():
    assert PURPOSE == "agent"


def test_each_paid_call_is_one_row_of_the_spend_and_part_of_the_total(conn, spend):
    ledger = Ledger(spend)
    ledger.add(model="typesafe/jev-1.14", cost_usd=0.00004)
    ledger.add(model="openai/gpt-6-luna", cost_usd=0.001, prompt_tokens=800, completion_tokens=60)
    assert rows(conn) == [
        ("agent", "typesafe/jev-1.14", 0.00004, 0, 0),
        ("agent", "openai/gpt-6-luna", 0.001, 800, 60),
    ]
    assert ledger.total == pytest.approx(0.00104)
    assert spend.month_total() == pytest.approx(0.00104)


def test_a_ledger_starts_at_nothing_and_each_request_has_its_own(conn, spend):
    first, second = Ledger(spend), Ledger(spend)
    assert first.total == 0.0
    first.add(model="m", cost_usd=1.0)
    assert second.total == 0.0 and first.total == 1.0


def test_a_call_that_cost_nothing_is_still_written_down(conn, spend):
    Ledger(spend).add(model="m", cost_usd=0.0)
    assert rows(conn) == [("agent", "m", 0.0, 0, 0)]


@pytest.mark.parametrize("cost", [-1.0, float("nan"), float("inf")])
def test_a_cost_the_spend_refuses_counts_as_nothing_and_is_logged_by_its_type(
    conn, spend, caplog, cost
):
    ledger = Ledger(spend)
    with caplog.at_level(logging.WARNING, logger=ledger_module.logger.name):
        ledger.add(model="m", cost_usd=cost)
    assert rows(conn) == [] and ledger.total == 0.0
    assert "ValueError" in caplog.text


def test_a_database_that_fails_does_not_lose_the_request(conn, spend, caplog):
    conn.close()
    ledger = Ledger(spend)
    with caplog.at_level(logging.WARNING, logger=ledger_module.logger.name):
        ledger.add(model="m", cost_usd=0.5)  # not raised
    assert ledger.total == 0.5  # it was paid for all the same
    assert "ProgrammingError" in caplog.text


_PAID_CALL = """
import asyncio
import os
import sys
from pathlib import Path

from raphael_core.agent.ledger import Ledger
from raphael_core.agent.narration import NarratedLoop
from raphael_core.brain.db import connect
from raphael_core.brain.meter import Usage
from raphael_core.brain.openrouter import ChatTurn
from raphael_core.brain.spend import SpendTracker

database, accepted, mode = sys.argv[1:]
conn = connect(database)
conn.create_function("cut_power", 0, lambda: os._exit(47))
spend = SpendTracker(conn)
if mode == "crash":
    conn.execute("CREATE TEMP TRIGGER crash BEFORE INSERT ON spend BEGIN SELECT cut_power(); END")
elif mode == "db_failure":
    conn.execute("CREATE TEMP TRIGGER fail BEFORE INSERT ON spend BEGIN SELECT RAISE(ABORT, 'disk write failed'); END")

class Provider:
    async def chat_tools(self, **kwargs):
        Path(accepted).write_text("accepted", encoding="utf-8")
        if mode == "no_usage":
            os._exit(47)
        return ChatTurn("Paid answer.", [], "fake/model", 0.25, 12, 4, 1,
                        usage=Usage(input=8, cache_read=4, output=4, reported_cost=0.25))

loop = NarratedLoop(client=Provider(), model="fake/model", ledger=Ledger(spend), language="en",
                    plain=True, system="", user="", tools=[], progress=print, execute=None)
answer = asyncio.run(loop.chat([{"role": "user", "content": "A short request."}], []))
print(answer.content)
conn.close()
"""


@pytest.mark.parametrize("mode,estimated", [("crash", 0), ("no_usage", 1), ("db_failure", 0)])
def test_paid_provider_receipt_survives_crash_before_ledger(tmp_path, mode, estimated):
    database, accepted = tmp_path / "spend.db", tmp_path / "accepted"
    child = subprocess.run(
        [sys.executable, "-c", _PAID_CALL, str(database), str(accepted), mode],
        capture_output=True, text=True, timeout=20,
    )
    assert child.returncode == (0 if mode == "db_failure" else 47), child.stderr
    assert accepted.read_text(encoding="utf-8") == "accepted"
    if mode == "db_failure":
        assert child.stdout.strip() == "Paid answer."
    request_id = None
    for _ in range(2):
        with closing(connect(database, reconcile_spend=True)) as reopened:
            assert len(rows(reopened)) == 1
            row = reopened.execute("SELECT * FROM spend").fetchone()
            assert row["request_id"]
            assert request_id is None or row["request_id"] == request_id
            request_id = row["request_id"]
            assert row["estimated"] == estimated
            if estimated:
                assert row["cost_usd"] > 0
                assert row["reported_cost_usd"] is None
            else:
                assert rows(reopened) == [("agent", "fake/model", 0.25, 12, 4)]
                assert row["reported_cost_usd"] == 0.25
                assert row["cache_read_tokens"] == 4


@pytest.mark.parametrize("fail_first_insert", [False, True])
def test_recording_the_same_request_twice_keeps_its_first_charge(conn, spend, fail_first_insert):
    ledger = Ledger(spend)
    request_id = ledger.begin("fake/model", 0.02)
    if fail_first_insert:
        conn.execute(
            "CREATE TEMP TRIGGER fail BEFORE INSERT ON spend BEGIN SELECT RAISE(ABORT, 'write failed'); END"
        )
    ledger.add(model="fake/model", cost_usd=0.25, request_id=request_id)
    if fail_first_insert:
        assert rows(conn) == []
        conn.execute("DROP TRIGGER fail")
    ledger.add(model="fake/model", cost_usd=0.5, request_id=request_id)
    assert rows(conn) == [("agent", "fake/model", 0.25, 0, 0)]
    assert ledger.total == 0.25
    assert len(ledger.calls) == 1


def pending(conn):
    return conn.execute("SELECT COUNT(*) FROM pending_spend").fetchone()[0]


def test_a_request_that_was_never_sent_is_not_charged_at_the_next_start(tmp_path):
    database = tmp_path / "unsent.db"
    with closing(connect(database)) as first:
        Ledger(SpendTracker(first)).begin("fake/model", 0.02)
    for _ in range(2):
        with closing(connect(database, reconcile_spend=True)) as reopened:
            assert rows(reopened) == [] and pending(reopened) == 0


def test_a_request_sent_and_never_answered_is_one_marked_estimate_at_the_next_start(tmp_path):
    database = tmp_path / "cut.db"
    with closing(connect(database)) as first:
        ledger = Ledger(SpendTracker(first))
        ledger.sent(ledger.begin("fake/model", 0.02))
    for _ in range(2):
        with closing(connect(database, reconcile_spend=True)) as reopened:
            assert rows(reopened) == [("agent", "fake/model", 0.02, 0, 0)]
            assert tuple(reopened.execute("SELECT estimated, stop_reason, duration_ms FROM spend").fetchone()) == (1, "cut", None)
            assert pending(reopened) == 0


def test_a_failing_pending_write_does_not_stop_the_call_and_the_charge_is_still_recorded(conn, spend):
    conn.execute("CREATE TEMP TRIGGER fail BEFORE INSERT ON pending_spend BEGIN SELECT RAISE(ABORT, 'write failed'); END")
    ledger = Ledger(spend)
    request_id = ledger.begin("fake/model", 0.02)
    ledger.sent(request_id)
    ledger.add(model="fake/model", cost_usd=0.25, request_id=request_id)
    assert request_id is None
    assert rows(conn) == [("agent", "fake/model", 0.25, 0, 0)] and ledger.total == 0.25


def test_a_charge_whose_pending_row_was_removed_by_another_start_is_still_recorded(conn, spend):
    ledger = Ledger(spend)
    request_id = ledger.begin("fake/model", 0.02)
    ledger.sent(request_id)
    conn.execute("DELETE FROM pending_spend WHERE request_id = ?", (request_id,))
    ledger.add(model="fake/model", cost_usd=0.25, request_id=request_id)
    assert rows(conn) == [("agent", "fake/model", 0.25, 0, 0)]
    assert conn.execute("SELECT request_id FROM spend").fetchone()[0] == request_id


def test_a_charge_that_another_start_already_reconciled_is_not_charged_twice(conn, spend):
    ledger = Ledger(spend)
    request_id = ledger.begin("fake/model", 0.02)
    ledger.sent(request_id)
    SpendTracker(conn, now_ms=lambda: 1_000).reconcile()
    assert rows(conn) == [("agent", "fake/model", 0.02, 0, 0)]
    ledger.add(model="fake/model", cost_usd=0.25, request_id=request_id)
    assert rows(conn) == [("agent", "fake/model", 0.02, 0, 0)]


class Silent:
    def __init__(self):
        self.started = asyncio.Event()

    async def chat_tools(self, **kwargs):
        self.started.set()
        await asyncio.sleep(30)


def narrated(provider, spend):
    return NarratedLoop(client=provider, model="fake/model", ledger=Ledger(spend), language="en",
                        plain=True, system="", user="", tools=[], progress=print, execute=None)


async def test_cancelling_a_turn_after_its_request_was_sent_records_one_marked_estimate_at_once(conn, spend):
    provider = Silent()
    task = asyncio.ensure_future(narrated(provider, spend).chat([{"role": "user", "content": "A short request."}], []))
    await asyncio.wait_for(provider.started.wait(), 2)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert len(rows(conn)) == 1 and pending(conn) == 0
    assert conn.execute("SELECT estimated, request_id IS NOT NULL FROM spend").fetchone()[:] == (1, 1)


@pytest.mark.parametrize("partial, charged", [("Some words", True), ("", False)])
async def test_a_cut_stream_is_charged_once_per_request_only_when_words_arrived(conn, spend, monkeypatch, partial, charged):
    monkeypatch.setattr("raphael_core.agent.narration.RETRY_WAITS", (0.0, 0.0))
    monkeypatch.setattr("raphael_core.agent.narration.PATIENT_WAITS", (0.0,))
    attempts = []

    class Cut:
        async def chat_tools(self, **kwargs):
            attempts.append(1)
            error = OpenRouterError(0, "network", "The connection broke")
            error.partial = partial
            raise error

    with pytest.raises(Stop):
        await narrated(Cut(), spend).chat([{"role": "user", "content": "A short request."}], [])
    assert len(attempts) > 1 and pending(conn) == 0
    expected = [(1,)] * len(attempts) if charged else []
    assert [tuple(row) for row in conn.execute("SELECT estimated FROM spend WHERE request_id IS NOT NULL")] == expected


class Retried:
    def __init__(self, *answers, delay=0.0):
        self.answers, self.delay = list(answers), delay

    async def chat_tools(self, **kwargs):
        await asyncio.sleep(self.delay)
        answer = self.answers.pop(0)
        if isinstance(answer, BaseException):
            raise answer
        return answer


def cut_after(words):
    error = OpenRouterError(0, "network", "The connection broke")
    error.partial = words
    return error


def answered(finish_reason="stop"):
    return ChatTurn("Paid answer.", [], "fake/model", 0.25, 12, 4, 1, finish_reason=finish_reason)


async def test_a_cut_attempt_and_its_successful_retry_are_charged_once_each(conn, spend, monkeypatch):
    monkeypatch.setattr("raphael_core.agent.narration.RETRY_WAITS", (0.0,))
    await narrated(Retried(cut_after("Some words"), answered()), spend).chat([{"role": "user", "content": "A short request."}], [])
    first, second = conn.execute("SELECT request_id, estimated, cost_usd FROM spend ORDER BY id").fetchall()
    assert first["estimated"] == 1 and first["cost_usd"] > 0
    assert (second["estimated"], second["cost_usd"]) == (0, 0.25)
    assert first["request_id"] != second["request_id"] and pending(conn) == 0


async def test_the_ledger_links_a_retry_to_its_cut_attempt_and_says_why_and_how_long_each_ran(conn, spend, monkeypatch):
    monkeypatch.setattr("raphael_core.agent.narration.RETRY_WAITS", (0.0,))
    provider = Retried(cut_after("Some words"), answered("length"), delay=0.1)
    await narrated(provider, spend).chat([{"role": "user", "content": "A short request."}], [])
    first, second = conn.execute("SELECT request_id, stop_reason, duration_ms, retry_of FROM spend ORDER BY id").fetchall()
    assert (first["stop_reason"], first["retry_of"]) == ("cut", None)
    assert (second["stop_reason"], second["retry_of"]) == ("length", first["request_id"])
    assert first["duration_ms"] >= 50 and second["duration_ms"] >= 50


async def test_a_call_that_fails_for_good_leaves_a_row_that_names_the_failure(conn, spend):
    with pytest.raises(Stop):
        await narrated(Retried(OpenRouterError(401, "auth", "bad key")), spend).chat([{"role": "user", "content": "A short request."}], [])
    assert [tuple(row) for row in conn.execute("SELECT cost_usd, stop_reason FROM spend")] == [(0.0, "auth_expired")]


async def test_a_turn_cancelled_while_it_waits_to_try_again_is_not_charged_for_the_failed_request(conn, spend, monkeypatch):
    monkeypatch.setattr("raphael_core.failures.RETRY_WAITS", (30.0,))
    monkeypatch.setattr("raphael_core.agent.narration.RETRY_WAITS", (30.0,))
    waiting = asyncio.Event()

    class Failing:
        async def chat_tools(self, **kwargs):
            raise OpenRouterError(503, "server", "busy")

    loop = narrated(Failing(), spend)
    loop.progress = lambda text: waiting.set()
    task = asyncio.ensure_future(loop.chat([{"role": "user", "content": "A short request."}], []))
    await asyncio.wait_for(waiting.wait(), 2)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert rows(conn) == [] and pending(conn) == 0
