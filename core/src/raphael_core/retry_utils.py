# Adapted from NousResearch/hermes-agent (MIT); see core/packaging/licenses/NOTICES.md.

import random
import re
import threading
import time
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from typing import Any, Optional

_jitter_counter = 0
_jitter_lock = threading.Lock()

MODEL_SILENCE_S = 1800.0
STREAM_STALL_S = 600.0
CONNECT_TIMEOUT_S = 30.0
RETRY_AFTER_CAP_S = 600.0
ANNOUNCE_WAIT_S = 10.0


def parse_retry_after_seconds(value_or_headers: Any) -> Optional[float]:
    raw = value_or_headers
    if raw is not None and not isinstance(raw, (str, int, float)):
        getter = getattr(raw, "get", None)
        if not callable(getter):
            return None
        try:
            raw = getter("Retry-After")
            if raw is None:
                raw = getter("retry-after")
        except Exception:
            return None
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, (int, float)):
        return max(0.0, float(raw))
    text = str(raw).strip()
    if not text:
        return None
    try:
        return max(0.0, float(text))
    except (TypeError, ValueError):
        pass
    try:
        when = parsedate_to_datetime(text)
    except (TypeError, ValueError):
        return None
    if when is None:
        return None
    if when.tzinfo is None:
        when = when.replace(tzinfo=UTC)
    return max(0.0, (when - datetime.now(UTC)).total_seconds())


_QUOTA_RESET_DELAY_RE = re.compile(r"quotaResetDelay[:\s\"]+(\d+(?:\.\d+)?)(ms|s)", re.IGNORECASE)
_RESETS_IN_RE = re.compile(
    r"resets?\s+in\s+"
    r"(?:(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\b\s*)?"
    r"(?:(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes)\b\s*)?"
    r"(?:(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds)\b)?", re.IGNORECASE,
)
_RETRY_AFTER_SECONDS_RE = re.compile(r"retry\s+(?:after\s+|in\s+)?(\d+(?:\.\d+)?)\s*(?:sec|secs|seconds|s\b)", re.IGNORECASE)
_TRY_AGAIN_IN_RE = re.compile(
    r"try\s+again\s+in\s+"
    r"(?:(\d+(?:\.\d+)?)\s*(?:minutes?|mins?|m)(?![a-z])\s*)?"
    r"(?:(\d+(?:\.\d+)?)\s*(ms|seconds?|secs?|s)(?![a-z]))?", re.IGNORECASE,
)
_RESETS_IN_SECONDS_FIELD_RE = re.compile(r"resets_in_seconds\W{1,4}(\d+(?:\.\d+)?)", re.IGNORECASE)


def _quota_reset_seconds(m: re.Match[str]) -> float:
    value = float(m.group(1))
    return value / 1000.0 if m.group(2).lower() == "ms" else value


def _resets_in_seconds(m: re.Match[str]) -> Optional[float]:
    if not any(m.groups()):
        return None
    return float(m.group(1) or 0) * 3600 + float(m.group(2) or 0) * 60 + float(m.group(3) or 0)


def _try_again_in_seconds(m: re.Match[str]) -> Optional[float]:
    minutes, amount, unit = m.groups()
    if minutes is None and amount is None:
        return None
    seconds = float(amount or 0) / (1000.0 if (unit or "").lower() == "ms" else 1.0)
    return float(minutes or 0) * 60 + seconds


RETRY_DELAY_PATTERNS = (
    (_QUOTA_RESET_DELAY_RE, _quota_reset_seconds),
    (_RETRY_AFTER_SECONDS_RE, lambda m: float(m.group(1))),
    (_TRY_AGAIN_IN_RE, _try_again_in_seconds),
    (_RESETS_IN_SECONDS_FIELD_RE, lambda m: float(m.group(1))),
    (_RESETS_IN_RE, _resets_in_seconds),
)


def reset_delay_from_message(message: str) -> Optional[float]:
    if not message:
        return None
    for pattern, to_seconds in RETRY_DELAY_PATTERNS:
        m = pattern.search(message)
        if m and (seconds := to_seconds(m)) is not None:
            return seconds
    return None


def jittered_backoff(attempt: int, *, base_delay: float = 5.0, max_delay: float = 120.0, jitter_ratio: float = 0.5) -> float:
    global _jitter_counter
    with _jitter_lock:
        _jitter_counter += 1
        tick = _jitter_counter

    exponent = max(0, attempt - 1)
    delay = max_delay if (exponent >= 63 or base_delay <= 0) else min(base_delay * (2 ** exponent), max_delay)

    seed = (time.time_ns() ^ (tick * 0x9E3779B9)) & 0xFFFFFFFF
    return delay + random.Random(seed).uniform(0, jitter_ratio * delay)


def provider_retry_after_seconds(error: Any) -> Optional[float]:
    value = parse_retry_after_seconds(getattr(getattr(error, "response", None), "headers", None))
    if value is None:
        body = getattr(error, "body", None)
        if isinstance(body, dict):
            nested = body.get("error")
            value = parse_retry_after_seconds((nested if isinstance(nested, dict) else body).get("retry_after"))
    return value if value is not None and value > 0 else None


def retry_delay(step: float, retry_after: Optional[float] = None) -> float:
    wait = jittered_backoff(1, base_delay=step, max_delay=step, jitter_ratio=0.2)
    return wait if not retry_after else max(wait, min(retry_after, RETRY_AFTER_CAP_S))


class Outage:
    def __init__(self, quick, patient, *, patient_ok: bool) -> None:
        patient = tuple(patient)
        self._quick, self._patient, self._patient_ok = iter(quick), iter(patient), patient_ok
        self._last = patient[-1] if patient else 0.0
        self._settled = False
        self.told = False

    def wait(self, retry_after: Optional[float] = None) -> Optional[float]:
        step = next(self._quick, None)
        if step is None:
            if not self._patient_ok:
                return None
            self._settled = True
            step = next(self._patient, self._last)
        return retry_delay(step, retry_after)

    def announce(self, wait: float) -> bool:
        if self.told or not (self._settled or wait >= ANNOUNCE_WAIT_S):
            return False
        self.told = True
        return True
