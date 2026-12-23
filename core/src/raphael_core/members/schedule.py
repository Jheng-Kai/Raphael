import re
from calendar import monthrange
from dataclasses import dataclass
from datetime import datetime, timedelta, tzinfo
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

KINDS = ("once", "daily", "weekdays", "weekly", "monthly", "every")
_TIME = re.compile(r"([01][0-9]|2[0-3]):([0-5][0-9])")
HOUR_MS = 3_600_000
MAX_HOURS = 24


class ScheduleError(ValueError):
    pass


@dataclass(frozen=True)
class Schedule:
    kind: str
    time: str = ""
    days: tuple[int, ...] = ()
    hours: int = 0
    start_date: str = ""
    max_runs: int | None = None
    until: str = ""
    from_time: str = ""
    to_time: str = ""
    day: int = 0
    minutes: int = 0
    timezone: str = ""

    @property
    def interval_minutes(self) -> int:
        return self.minutes or self.hours * 60

    def to_json(self) -> dict[str, Any]:
        value: dict[str, Any] = {"kind": self.kind}
        if self.timezone:
            value["timezone"] = self.timezone
        if self.time:
            value["time"] = self.time
        if self.days:
            value["days"] = list(self.days)
        if self.kind == "every":
            value["minutes" if self.minutes else "hours"] = self.minutes or self.hours
            if self.from_time:
                value.update({"from": self.from_time, "to": self.to_time})
        if self.kind == "monthly":
            value["day"] = self.day
        if self.start_date:
            value["start_date"] = self.start_date
        if self.max_runs is not None:
            value["max_runs"] = self.max_runs
        if self.until:
            value["until"] = self.until
        return value


def _whole(value: Any) -> int | None:
    return value if type(value) is int else None


def _date(value: Any, field: str) -> str:
    if value in (None, ""):
        return ""
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise ScheduleError(f"{field} must be YYYY-MM-DD")
    try:
        datetime.strptime(value, "%Y-%m-%d")
    except ValueError:
        raise ScheduleError(f"{field} must be a calendar date") from None
    return value


def parse_schedule(value: Any) -> Schedule:
    schedule = _parse_kind(value)
    zone = value.get("timezone", "")
    try:
        if not isinstance(zone, str) or len(zone) > 100:
            raise ValueError
        if zone:
            ZoneInfo(zone)
    except (ValueError, ZoneInfoNotFoundError):
        raise ScheduleError("timezone must be an IANA time zone") from None
    start = _date(value.get("start_date"), "start_date")
    until = _date(value.get("until"), "until")
    if start and until and until < start:
        raise ScheduleError("until must not precede start_date")
    count = value.get("max_runs")
    if count is not None and (_whole(count) is None or not 1 <= count <= 10000):
        raise ScheduleError("max_runs must be a whole number from 1 to 10000")
    time = value.get("time", schedule.time)
    if schedule.kind == "every" and not schedule.from_time and (start or "time" in value) and (not isinstance(time, str) or not _TIME.fullmatch(time)):
        raise ScheduleError("a start date needs HH:MM")
    if schedule.kind == "once" and not start:
        raise ScheduleError("once needs start_date")
    return Schedule(schedule.kind, time=time, days=schedule.days, hours=schedule.hours,
                    start_date=start, max_runs=count, until=until, from_time=schedule.from_time, to_time=schedule.to_time,
                    day=schedule.day, minutes=schedule.minutes, timezone=zone)


def _parse_kind(value: Any) -> Schedule:
    if not isinstance(value, dict):
        raise ScheduleError("a schedule is an object")
    kind = value.get("kind")
    if kind not in KINDS:
        raise ScheduleError("kind must be once, daily, weekdays, weekly, monthly or every")
    if kind == "every":
        hours = _whole(value.get("hours"))
        minutes = _whole(value.get("minutes"))
        if "minutes" in value:
            if minutes not in (5, 10, 15, 30) or "hours" in value:
                raise ScheduleError("choose minutes 5, 10, 15 or 30, or hours, never both")
        elif hours is None or not 1 <= hours <= MAX_HOURS:
            raise ScheduleError(f"hours must be a whole number from 1 to {MAX_HOURS}")
        first, last = value.get("from", ""), value.get("to", "")
        if "from" in value or "to" in value:
            if not all(isinstance(time, str) and _TIME.fullmatch(time) for time in (first, last)) or first >= last:
                raise ScheduleError("from and to must be HH:MM, with from before to")
        days = _days(value["days"]) if value.get("days") else ()
        if days and not first:
            raise ScheduleError("every on some days of the week needs from and to")
        return Schedule("every", days=days, hours=hours or 0, minutes=minutes or 0, from_time=first, to_time=last)
    time = value.get("time")
    if not isinstance(time, str) or not _TIME.fullmatch(time):
        raise ScheduleError("time must be HH:MM")
    if kind == "monthly":
        day = _whole(value.get("day"))
        if day is None or not 1 <= day <= 31:
            raise ScheduleError("day must be a whole number from 1 to 31")
        return Schedule(kind, time=time, day=day)
    if kind in ("once", "daily", "weekdays"):
        return Schedule(kind, time=time)
    return Schedule("weekly", time=time, days=_days(value.get("days")))


def _days(value: Any) -> tuple[int, ...]:
    if not isinstance(value, list) or not value:
        raise ScheduleError("days must be a list of days of the week")
    picked = {_whole(day) for day in value}
    if None in picked or not picked <= set(range(7)):
        raise ScheduleError("a day of the week is a whole number from 0 (Sunday) to 6")
    return tuple(sorted(picked))  # type: ignore[type-var]


def _local(ms: int, tz: tzinfo | None) -> datetime:
    if tz is None:
        return datetime.fromtimestamp(ms / 1000)
    return datetime.fromtimestamp(ms / 1000, tz)


def _ms(moment: datetime) -> int:
    return int(moment.timestamp() * 1000)


def _exists(moment: datetime) -> bool:
    return moment.tzinfo is None or datetime.fromtimestamp(moment.timestamp(), moment.tzinfo).replace(tzinfo=None) == moment.replace(tzinfo=None)


def _js_day(moment: datetime) -> int:
    return (moment.weekday() + 1) % 7


def once_time(schedule: Schedule, *, tz: tzinfo | None = None) -> int | None:
    zone = ZoneInfo(schedule.timezone) if schedule.timezone else tz
    moment = datetime.fromisoformat(f"{schedule.start_date}T{schedule.time}").replace(tzinfo=zone)
    return _ms(moment) if _exists(moment) else None


def next_run(schedule: Schedule, after_ms: int, *, tz: tzinfo | None = None) -> int | None:
    if schedule.timezone:
        tz = ZoneInfo(schedule.timezone)
    due = _next(schedule, after_ms, tz=tz)
    if due is not None and schedule.until and _local(due, tz).date().isoformat() > schedule.until:
        return None
    return due


def first_eligible_slot(schedule: Schedule, pending_ms: int, cutoff_ms: int, *, tz: tzinfo | None = None) -> int | None:
    if pending_ms >= cutoff_ms:
        return pending_ms
    if schedule.kind == "every" and not schedule.from_time and not schedule.start_date:
        step = schedule.interval_minutes * 60_000
        gaps = (cutoff_ms - pending_ms - 1) // step
        return next_run(schedule, pending_ms + gaps * step, tz=tz)
    return next_run(schedule, cutoff_ms - 1, tz=tz)


def _next(schedule: Schedule, after_ms: int, *, tz: tzinfo | None = None) -> int | None:
    if schedule.kind == "once":
        due = once_time(schedule, tz=tz)
        return due if due is not None and due > after_ms else None
    if schedule.kind == "every" and schedule.from_time:
        start = _local(after_ms, tz)
        if schedule.start_date:
            first = datetime.fromisoformat(schedule.start_date).replace(tzinfo=tz)
            start = max(start, first)
        first_minute, last_minute = [int(time[:2]) * 60 + int(time[3:]) for time in (schedule.from_time, schedule.to_time)]
        for offset in range(15):
            day = (start + timedelta(days=offset)).replace(hour=0, minute=0, second=0, microsecond=0)
            if schedule.days and _js_day(day) not in schedule.days:
                continue
            for minute in range(first_minute, last_minute + 1, schedule.interval_minutes):
                moment = day + timedelta(minutes=minute)
                if not _exists(moment):
                    continue
                due = _ms(moment)
                if due > after_ms:
                    return due
        raise AssertionError("a window is due within fifteen days")
    anchor = None
    if schedule.start_date:
        anchor = datetime.fromisoformat(schedule.start_date + "T" + (schedule.time or "00:00"))
        if tz is not None:
            anchor = anchor.replace(tzinfo=tz)
    if schedule.kind == "every":
        step = schedule.interval_minutes * 60_000
        return after_ms + step if anchor is None else (
            _ms(anchor) + max(0, (after_ms - _ms(anchor)) // step + 1) * step
        )
    hour, minute = (int(part) for part in schedule.time.split(":"))
    start = _local(after_ms, tz)
    if anchor is not None:
        start = max(start, anchor)
    if schedule.kind == "monthly":
        for offset in range(3):
            month_index = start.year * 12 + start.month - 1 + offset
            year, month = divmod(month_index, 12)
            day = start.replace(year=year, month=month + 1, day=1, hour=hour, minute=minute, second=0, microsecond=0)
            day = day.replace(day=min(schedule.day, monthrange(year, month + 1)[1]))
            if _exists(day) and _ms(day) > after_ms and (anchor is None or day >= anchor):
                return _ms(day)
        raise AssertionError("a monthly schedule is due within two months")
    for offset in range(15):
        day = (start + timedelta(days=offset)).replace(
            hour=hour, minute=minute, second=0, microsecond=0
        )
        if schedule.kind == "weekly" and _js_day(day) not in schedule.days:
            continue
        if schedule.kind == "weekdays" and _js_day(day) not in (1, 2, 3, 4, 5):
            continue
        due = _ms(day)
        if _exists(day) and due > after_ms:
            return due
    raise AssertionError("a daily or weekly schedule is due within fifteen days")  # pragma: no cover
