import asyncio
import math
import re

from .codex_server import owner_server
from .discovery import cli_available
from .models import antigravity_usage, claude_answer
from .process import Child
from .records import workspace_root
from .signin import scoped
from ..quota import CLAUDE_PERIODS, CODEX_PERIODS, credit_state, timestamp

SUBSCRIPTIONS = (("codex", "Codex"), ("claude", "Claude"), ("gemini", "Antigravity"))
AGY_PERIODS = {"weekly": "weekly", "five hour": "fiveHour"}
AGY_LIMIT = re.compile(r"Gemini Models\t(.+) Limit Remaining\t(\d{1,3}(?:\.\d+)?)%(?:\t(\S*))?")


async def _local_login(brains, name):
    command = await asyncio.to_thread(brains.command, name)
    disconnected = brains.disconnected(name) if hasattr(brains, "disconnected") else False
    signed_in = await asyncio.to_thread(brains.logged_in, name) if command and not disconnected else False
    if hasattr(brains, "signins") and brains.signins.current(name).paid:
        return command, True, False
    return command, disconnected, signed_in


def include_credits(row, quotas):
    if not isinstance(row.get("credits"), dict):
        balances = getattr(quotas, "credits", None)
        if isinstance(balances, dict) and isinstance(credits := balances.get(row["id"]), dict):
            row["credits"] = dict(credits)
    return row


async def cached_allowances(brains, quotas):
    rows = []
    for name, label in SUBSCRIPTIONS:
        command, disconnected, signed_in = await _local_login(brains, name)
        windows = quotas.allowances(name)
        if cli_available(command, signed_in, disconnected) or command and not disconnected and signed_in is None and windows:
            rows.append(include_credits({"id": name, "name": label, "windows": windows,
                                         "source": "reported" if windows else "unavailable"}, quotas))
    return {"brains": rows, "quotas": quotas.list()}


async def read_allowances(brains):
    rows, readings = [], []
    for name, label in SUBSCRIPTIONS:
        command, disconnected, signed_in = await _local_login(brains, name)
        if cli_available(command, signed_in, disconnected):
            rows.append({"id": name, "name": label, "windows": []})
            readings.append(_reading(READERS[name], brains, command))
    for row, reading in zip(rows, await asyncio.gather(*readings), strict=True):
        row.update(reading)
    return {"brains": rows}


async def _reading(read, brains, command):
    try:
        return await read(brains, command)
    except (OSError, ValueError, TypeError, AttributeError, TimeoutError):
        return {"windows": []}


def _window(period, used, reset):
    if period and type(used) in (int, float) and math.isfinite(used) and 0 <= used <= 100:
        return [{"period": period, "remaining_percent": round(100 - used, 2), "resets_at": reset}]
    return []


async def _codex(brains, command):
    async with owner_server(command, scoped(brains.environ, "codex"), child_type=Child) as request:
        result = await request("account/rateLimits/read", {})
    snapshot = (result.get("rateLimitsByLimitId") or {}).get("codex") or result.get("rateLimits") or {}
    windows = []
    for key in ("primary", "secondary"):
        window = snapshot.get(key) or {}
        reset = window.get("resetsAt")
        windows += _window(CODEX_PERIODS.get(window.get("windowDurationMins")), window.get("usedPercent"),
                           reset if type(reset) is int and reset > 0 else None)
    credits = credit_state(snapshot)
    return {"windows": windows, **({"credits": credits} if credits is not None else {})}


async def _claude(brains, command):
    told = await claude_answer(command, scoped(brains.environ, "claude"), {"subtype": "get_usage", "skip_behaviors": True},
                               cwd=workspace_root(brains.home) / "models", login=brains.signins.current("claude"), child_type=Child)
    limits = told.get("rate_limits") or {}
    windows = []
    for key, period in CLAUDE_PERIODS.items():
        window = limits.get(key) or {}
        reset = timestamp(window.get("resets_at"))
        windows += _window(period, window.get("utilization"), reset // 1000 if reset else None)
    return {"windows": windows}


async def _antigravity(brains, command):
    async with brains.antigravity_home("antigravity-usage") as (folder, _):
        listed = await antigravity_usage(command, scoped(brains.environ, "gemini"), gemini_dir=folder, child_type=Child)
    windows = []
    for limit, left, reset in AGY_LIMIT.findall(listed):
        stamp = timestamp(reset)
        windows += _window(AGY_PERIODS.get(limit.casefold()), 100 - float(left), stamp // 1000 if stamp else None)
    return {"windows": windows}


READERS = {"codex": _codex, "claude": _claude, "gemini": _antigravity}
