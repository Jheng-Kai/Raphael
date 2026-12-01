"""Spend tracking: what the paid calls cost, and whether this month's limit is used up.

Every paid call is one row of the `spend` table, with the cost the API reported for it. The month
and the day are local calendar ones: each starts at midnight in the tracker's time zone and ends
where the next one starts. In Taipei, a call made at 01:00 on the 1st counts for the new month
although it is still the old month in UTC.
"""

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
    """The moment `day` starts in `zone`, in milliseconds since the epoch.

    This is plain arithmetic on aware datetimes. The platform's local-time functions are avoided on
    purpose: on Windows they fail (OSError) for instants near the epoch, which a test clock can use.
    """
    return (datetime(day.year, day.month, day.day, tzinfo=zone) - _EPOCH) // _ONE_MS


def _month_range(day: date) -> tuple[date, date]:
    """The first day of the month `day` is in, and the first day of the month after it."""
    first = day.replace(day=1)
    return first, date(first.year + first.month // 12, first.month % 12 + 1, 1)


class SpendTracker:
    """Records what each paid call cost and answers how much has been spent.

    `now_ms` is the clock (milliseconds since the epoch) and is read on every call, so the month
    and the day follow it. `tz` is the time zone of the months and days. With the default, None,
    it is this machine's local zone: its UTC offset is looked up on every call, so it follows a
    machine that moves between zones. That offset is today's, used for every date, so in a zone with
    summer time a day or month that began before the last clock change is cut an hour off, and a
    call made in that hour counts for the neighbouring day or month. A zone that knows its own
    rules (zoneinfo) has no such error.
    """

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
    ) -> str:
        request_id = uuid4().hex
        with self._conn:
            self._conn.execute(
                "INSERT INTO pending_spend (request_id, created_at_ms, estimate) VALUES (?, ?, ?)",
                (request_id, self._now_ms(), json.dumps(self._charge(
                    purpose, model, cost_usd, 0, 0, None, job, billing, member_id, True, "cut", None, retry_of,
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
    ) -> None:
        """Write down one paid call, made now.

        `usage` is the call's exact split (brain/meter.py): its cache reads and writes, its reasoning and the
        cost the provider reported. `job` names the kind of work, `billing` "api" or "subscription". All of it
        stays internal; the month's total still rests on `cost_usd` alone.

        Raises ValueError, and stores nothing, for a cost that is negative or not a finite number:
        it would lower the month's total or ruin it, and the monthly limit rests on that total.
        """
        charge = self._charge(purpose, model, cost_usd, prompt_tokens, completion_tokens,
                              usage, job, billing, member_id, estimated, stop_reason, duration_ms, retry_of)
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
                member_id, estimated, stop_reason, duration_ms, retry_of) -> tuple:
        if not (math.isfinite(cost_usd) and cost_usd >= 0):
            raise ValueError(f"cost_usd must be a finite number, 0 or more, not {cost_usd!r}")
        usage = Usage() if usage is None else usage
        return (purpose, model, cost_usd, prompt_tokens, completion_tokens, job or purpose, billing,
                usage.cache_read, usage.cache_write, usage.cache_write_long, usage.reasoning,
                usage.reported_cost, member_id, int(estimated), stop_reason, duration_ms, retry_of)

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
            " reasoning_tokens, reported_cost_usd, member_id, estimated, stop_reason, duration_ms, retry_of)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
            " ON CONFLICT(request_id) DO NOTHING",
            (created_at_ms, request_id, *charge),
        )

    def month_total(self) -> float:
        """What has been spent this calendar month, in US dollars."""
        zone, today = self._zone_and_today()
        first, following = _month_range(today)
        return self._spent_between(_day_start_ms(first, zone), _day_start_ms(following, zone))

    def bill(self, period: str) -> dict:
        """The ledger bill by purpose, using the sidebar's clock and calendar zone.

        Costs survive history deletion. Full calendar periods deliberately use the same
        half-open month boundaries as month_total(), including any future-dated rows.
        """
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
        # Keep SQL's row-order total identical to month_total(), rather than summing
        # rounded or regrouped amounts in the UI.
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
        """What has been spent today, in US dollars."""
        zone, today = self._zone_and_today()
        return self._spent_between(
            _day_start_ms(today, zone), _day_start_ms(today + _ONE_DAY, zone)
        )

    def forecast_month_end(self) -> float:
        """What the month will have cost by its last day, if every day costs the average so far.

        That is the month's total, divided by the days gone (today counts as a whole one) and
        multiplied by the days in the month. It is 0.0 while nothing has been spent.
        """
        zone, today = self._zone_and_today()
        first, following = _month_range(today)
        spent = self._spent_between(_day_start_ms(first, zone), _day_start_ms(following, zone))
        return spent / today.day * (following - first).days

    def is_over(self, limit_usd: float | None) -> bool:
        """Whether this month's total has reached `limit_usd`. Being at the limit is being over; None is no limit, never
        reached."""
        return limit_usd is not None and self.month_total() >= limit_usd

    def daily_totals(self, days: int = 30) -> list[float]:
        """What was spent on each of the last `days` days, the oldest first and today last.

        Raises ValueError for fewer than one day.
        """
        if days < 1:
            raise ValueError(f"days must be at least 1, not {days}")
        zone, today = self._zone_and_today()
        first = today - timedelta(days=days - 1)
        # Day i runs from starts[i] to starts[i + 1]; the last start is the start of tomorrow.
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
        """The time zone in force now, and the date it is now in that zone."""
        zone = self._tz
        if zone is None:
            zone = datetime.now(UTC).astimezone().tzinfo
        moment = _EPOCH + timedelta(milliseconds=self._now_ms())
        return zone, moment.astimezone(zone).date()

    def _spent_between(self, start_ms: int, end_ms: int) -> float:
        """What was spent from `start_ms` up to, but not including, `end_ms`."""
        row = self._conn.execute(
            "SELECT COALESCE(SUM(cost_usd), 0.0) FROM spend"
            " WHERE created_at_ms >= ? AND created_at_ms < ?",
            (start_ms, end_ms),
        ).fetchone()
        return float(row[0])
