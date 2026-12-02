import json
import logging
import math
import sqlite3
from bisect import bisect_right
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta, tzinfo
from uuid import uuid4

from ..clock import wall_clock_ms
from .meter import Usage

_EPOCH = datetime(1970, 1, 1, tzinfo=UTC)
_ONE_DAY = timedelta(days=1)
_ONE_MS = timedelta(milliseconds=1)
logger = logging.getLogger(__name__)


def _day_start_ms(day: date, zone: tzinfo) -> int:
    return (datetime(day.year, day.month, day.day, tzinfo=zone) - _EPOCH) // _ONE_MS


def _month_range(day: date) -> tuple[date, date]:
    first = day.replace(day=1)
    return first, date(first.year + first.month // 12, first.month % 12 + 1, 1)


class SpendTracker:
    def __init__(
        self,
        conn: sqlite3.Connection,
        now_ms: Callable[[], int] = wall_clock_ms,
        tz: tzinfo | None = None,
    ) -> None:
        self._conn = conn
        self._now_ms = now_ms
        self._tz = tz

    def begin(
        self, *, purpose: str, model: str, cost_usd: float, job: str | None,
        billing: str | None, member_id: int | None, retry_of: str | None = None,
        conversation_id: int | None = None, turn_id: int | None = None, task_id: int | None = None,
        context_window: int | None = None,
    ) -> str:
        request_id = uuid4().hex
        with self._conn:
            self._conn.execute(
                "INSERT INTO pending_spend (request_id, created_at_ms, estimate) VALUES (?, ?, ?)",
                (request_id, self._now_ms(), json.dumps(self._charge(
                    purpose, model, cost_usd, 0, 0, None, job, billing, member_id, True, "cut", None, retry_of,
                    conversation_id, turn_id, task_id, context_window, None, "request",
                ))),
            )
        return request_id

    def sent(self, request_id: str) -> None:
        with self._conn:
            self._conn.execute("UPDATE pending_spend SET sent = 1 WHERE request_id = ?", (request_id,))

    def discard(self, request_id: str) -> None:
        with self._conn:
            self._conn.execute("DELETE FROM pending_spend WHERE request_id = ?", (request_id,))

    def reconcile(self) -> None:
        try:
            with self._conn:
                self._conn.execute("DELETE FROM pending_spend WHERE sent = 0 AND receipt IS NULL")
            pending = self._conn.execute("SELECT request_id FROM pending_spend ORDER BY created_at_ms").fetchall()
            for (request_id,) in pending:
                self._post_pending(request_id)
        except sqlite3.Error as exc:
            logger.warning("Could not reconcile provider spend: %s", type(exc).__name__)

    def record(
        self,
        *,
        purpose: str,
        model: str | None,
        cost_usd: float,
        prompt_tokens: int,
        completion_tokens: int,
        usage: Usage | None = None,
        job: str | None = None,
        billing: str | None = None,
        member_id: int | None = None,
        request_id: str | None = None,
        estimated: bool = False,
        stop_reason: str | None = None,
        duration_ms: int | None = None,
        retry_of: str | None = None,
        conversation_id: int | None = None,
        turn_id: int | None = None,
        task_id: int | None = None,
        context_window: int | None = None,
        makeup: dict | None = None,
        grain: str = "request",
    ) -> None:
        charge = self._charge(purpose, model, cost_usd, prompt_tokens, completion_tokens,
                              usage, job, billing, member_id, estimated, stop_reason, duration_ms, retry_of,
                              conversation_id, turn_id, task_id, context_window, makeup, grain)
        if request_id is not None:
            with self._conn:
                self._conn.execute(
                    "UPDATE pending_spend SET receipt = ? WHERE request_id = ? AND receipt IS NULL",
                    (json.dumps(charge), request_id),
                )
                if self._conn.execute(
                    "SELECT 1 FROM pending_spend WHERE request_id = ?", (request_id,),
                ).fetchone() is None:
                    self._insert(self._now_ms(), request_id, charge)
                    return
            self._post_pending(request_id)
            return
        with self._conn:
            self._insert(self._now_ms(), None, charge)

    @staticmethod
    def _charge(purpose, model, cost_usd, prompt_tokens, completion_tokens, usage, job, billing,
                member_id, estimated, stop_reason, duration_ms, retry_of,
                conversation_id, turn_id, task_id, context_window, makeup, grain) -> tuple:
        if not (math.isfinite(cost_usd) and cost_usd >= 0):
            raise ValueError(f"cost_usd must be a finite number, 0 or more, not {cost_usd!r}")
        usage = Usage() if usage is None else usage
        return (purpose, model, cost_usd, prompt_tokens, completion_tokens, job or purpose, billing,
                usage.cache_read, usage.cache_write, usage.cache_write_long, usage.reasoning,
                usage.reported_cost, member_id, int(estimated), stop_reason, duration_ms, retry_of,
                conversation_id, turn_id, task_id, context_window,
                None if makeup is None else json.dumps(makeup, separators=(",", ":")), grain)

    def _post_pending(self, request_id: str) -> None:
        with self._conn:
            row = self._conn.execute(
                "SELECT created_at_ms, COALESCE(receipt, estimate) FROM pending_spend WHERE request_id = ?", (request_id,),
            ).fetchone()
            if row is not None:
                self._insert(row[0], request_id, json.loads(row[1]))
                self._conn.execute("DELETE FROM pending_spend WHERE request_id = ?", (request_id,))

    def _insert(self, created_at_ms: int, request_id: str | None, charge) -> None:
        self._conn.execute(
            "INSERT INTO spend (created_at_ms, request_id, purpose, model, cost_usd, prompt_tokens,"
            " completion_tokens, job, billing, cache_read_tokens, cache_write_tokens, cache_write_long_tokens,"
            " reasoning_tokens, reported_cost_usd, member_id, estimated, stop_reason, duration_ms, retry_of,"
            " conversation_id, turn_id, task_id, context_window, makeup, grain)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
            " ON CONFLICT(request_id) DO NOTHING",
            (created_at_ms, request_id, *charge),
        )

    def month_total(self) -> float:
        zone, today = self._zone_and_today()
        first, following = _month_range(today)
        return self._spent_between(_day_start_ms(first, zone), _day_start_ms(following, zone))

    def bill(self, period: str) -> dict:
        zone, today = self._zone_and_today()
        if period == "month":
            first, following = _month_range(today)
        elif period == "last_month":
            following = today.replace(day=1)
            first = (following - _ONE_DAY).replace(day=1)
        elif period == "week":
            first = today - timedelta(days=today.weekday())
            following = first + timedelta(days=7)
        elif period == "all":
            first = following = None
        else:
            raise ValueError("Unknown bill period")
        where, args = "", ()
        if first is not None:
            where = " WHERE created_at_ms >= ? AND created_at_ms < ?"
            args = (_day_start_ms(first, zone), _day_start_ms(following, zone))
        total = float(self._conn.execute(
            "SELECT COALESCE(SUM(cost_usd), 0.0) FROM spend" + where, args
        ).fetchone()[0])
        amounts = dict.fromkeys(("agent", "stt", "cleanup", "memory"), 0.0)
        for purpose, cost in self._conn.execute(
            "SELECT purpose, SUM(cost_usd) FROM spend" + where + " GROUP BY purpose", args
        ):
            key = purpose if purpose in amounts or purpose in ("image", "video") else "other"
            amounts[key] = amounts.get(key, 0.0) + float(cost)
        return {"cost_usd": total, "purposes": [
            {"purpose": purpose, "cost_usd": cost, "share": cost / total if total else 0.0}
            for purpose, cost in amounts.items()
        ]}

    def today_total(self) -> float:
        zone, today = self._zone_and_today()
        return self._spent_between(
            _day_start_ms(today, zone), _day_start_ms(today + _ONE_DAY, zone)
        )

    def forecast_month_end(self) -> float:
        zone, today = self._zone_and_today()
        first, following = _month_range(today)
        spent = self._spent_between(_day_start_ms(first, zone), _day_start_ms(following, zone))
        return spent / today.day * (following - first).days

    def is_over(self, limit_usd: float | None) -> bool:
        return limit_usd is not None and self.month_total() >= limit_usd

    def daily_totals(self, days: int = 30) -> list[float]:
        if days < 1:
            raise ValueError(f"days must be at least 1, not {days}")
        zone, today = self._zone_and_today()
        first = today - timedelta(days=days - 1)
        starts = [_day_start_ms(first + timedelta(days=i), zone) for i in range(days + 1)]
        totals = [0.0] * days
        rows = self._conn.execute(
            "SELECT created_at_ms, cost_usd FROM spend"
            " WHERE created_at_ms >= ? AND created_at_ms < ?",
            (starts[0], starts[-1]),
        )
        for created_at_ms, cost_usd in rows:
            totals[bisect_right(starts, created_at_ms) - 1] += cost_usd
        return totals

    def _zone_and_today(self) -> tuple[tzinfo, date]:
        zone = self._tz
        if zone is None:
            zone = datetime.now(UTC).astimezone().tzinfo
        moment = _EPOCH + timedelta(milliseconds=self._now_ms())
        return zone, moment.astimezone(zone).date()

    def _spent_between(self, start_ms: int, end_ms: int) -> float:
        row = self._conn.execute(
            "SELECT COALESCE(SUM(cost_usd), 0.0) FROM spend"
            " WHERE created_at_ms >= ? AND created_at_ms < ?",
            (start_ms, end_ms),
        ).fetchone()
        return float(row[0])
