import json
from collections import defaultdict
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from ..protocol import invalid_params
from ..worker.context import (DEFAULT_WINDOW, LARGE_WINDOW, SHARE_OF_LARGE_WINDOW, SHARE_OF_WINDOW, backstop_tokens,
                              reply_reserve, threshold_tokens)
from .meter import PRICE_WEIGHTS, billing_of
from .model_ref import compacts_itself
from .settings import DEFAULTS

from .spend import _day_start_ms
from .windows import known_window, price_of

CONTEXT_HISTORY = 200
_PER_MTOK = 1_000_000


def plan_equivalent(price, prompt, output, read, written, written_long, reported):
    if reported and reported > 0:
        return reported
    if price is None or price.input_per_mtok is None or price.output_per_mtok is None:
        return None
    cached = {"cache_read": read, "cache_write": written, "cache_write_long": written_long}
    weighted = max(0, prompt - read - written - written_long) + sum(
        max(0, count) * PRICE_WEIGHTS[key] for key, count in cached.items())
    return (price.input_per_mtok * weighted + price.output_per_mtok * max(0, output)) / _PER_MTOK


def grouped(rows, days, labels=None):
    values = defaultdict(lambda: [0] * len(days))
    indices = {day: i for i, day in enumerate(days)}
    for day, key, value in rows:
        values[key][indices[day]] += value
    ranked = sorted(values, key=lambda key: (-sum(values[key]), key))
    total = sum(sum(v) for v in values.values())
    if len(ranked) > 5:
        values["__other__"] = [sum(values[key][i] for key in ranked[5:]) for i in range(len(days))]
        ranked = [*ranked[:5], "__other__"]
    return {"total": total, "series": [
        {"key": key, "label": (labels or {}).get(key, key), "values": values[key], "total": sum(values[key]),
         "share": sum(values[key]) / total if total else 0}
        for key in ranked
    ]}


def tool_group(kind, tool, server):
    if kind == "model":
        return None
    if kind in ("computer", "command") or tool == "computer":
        return "computer"
    if server and server != "Raphael":
        return f"connection:{server}"
    if tool == "web_search":
        return "web_search"
    if tool == "web_read":
        return "web_read"
    if tool and tool.startswith("routine_"):
        return "routines"
    if tool == "ask_member":
        return "ask_member"
    if tool and (tool.startswith("memory_") or tool == "history_search"):
        return "memory"
    if tool in ("read_attachment", "show", "file_read", "read_file"):
        return "files"
    return "other"


def _parts(makeup):
    for part, value in makeup.items():
        if part == "estimated":
            continue
        if isinstance(value, dict):
            yield from ((part, name, count) for name, count in value.items() if isinstance(count, int) and count > 0)
        elif isinstance(value, int) and value > 0:
            yield part, None, value


def _event(text):
    try:
        value = json.loads(text)
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}


def _after(compaction, prompt, makeup):
    at, event = compaction
    if makeup is None:
        return None
    talk = sum(count for part, _, count in _parts(makeup) if part in ("messages", "tool_results"))
    fixed = max(0, prompt - talk)
    if type(event.get("tokens")) is int:
        used = event["tokens"]
    elif type(event.get("messages")) is int:
        used = fixed + event["messages"]
    else:
        return None
    return {"at_ms": at, "used": used, "makeup": {**makeup, "messages": max(0, used - fixed), "tool_results": {}}}


def _makeup(text):
    try:
        value = json.loads(text) if text else None
    except ValueError:
        return None
    return value if isinstance(value, dict) else None


class UsageAnalytics:
    def __init__(self, conn, now_ms, tz=None, providers=None, settings=None):
        self.conn, self.now_ms, self.tz, self.providers, self.settings = conn, now_ms, tz, providers, settings

    async def context(self, params):
        conversation = params.get("conversation_id")
        if type(conversation) is not int or conversation <= 0:
            raise invalid_params("conversation_id must be a positive integer")
        rows = self.conn.execute(
            "SELECT created_at_ms,model,turn_id,prompt_tokens,completion_tokens,cache_read_tokens,cache_write_tokens,"
            "cache_write_long_tokens,reasoning_tokens,context_window,makeup FROM spend"
            " WHERE conversation_id=? AND purpose='agent' AND job IN ('chat','task','work','consult','room')"
            " AND grain='request' AND estimated=0"
            " AND prompt_tokens>0 ORDER BY created_at_ms DESC, id DESC LIMIT ?", (conversation, CONTEXT_HISTORY)).fetchall()
        if not rows:
            return {"conversation_id": conversation, "request": None}
        from ..agent.public_events import CONTEXT_COMPACTED
        at, model, turn, prompt, output, read, written, written_long, reasoning, window, makeup = rows[0]
        known = window or known_window(model)
        size, own = known or DEFAULT_WINDOW, compacts_itself(model)
        cap = 0 if (model or "").startswith("cli:") else (
            self.settings.get("memory_threshold_tokens_cap") if self.settings is not None
            else DEFAULTS["memory_threshold_tokens_cap"])
        limit = backstop_tokens(size) if own else threshold_tokens(size)
        conversation_limit = threshold_tokens(size, cap)
        events = [(found, _event(text)) for found, text in self.conn.execute(
            "SELECT m.at_ms, m.text FROM agent_messages m JOIN agent_turns t ON t.id = m.turn_id"
            " WHERE t.conversation_id=? AND m.kind='event' AND m.text LIKE ? AND m.at_ms >= ? ORDER BY m.at_ms",
            (conversation, f'%"{CONTEXT_COMPACTED}"%', rows[-1][0]))]
        events = [(found, event) for found, event in events
                  if event.get("type") == CONTEXT_COMPACTED and event.get("nothing") is not True]
        compactions = [found for found, _ in events]
        parts = _makeup(makeup)
        return {"conversation_id": conversation, "request": {
            "at_ms": at, "model": model, "turn_id": turn, "prompt": prompt, "used": prompt + output,
            "window": size, "window_default": not known, "reply_reserve": reply_reserve(size),
            "limit_share": SHARE_OF_LARGE_WINDOW if size >= LARGE_WINDOW else SHARE_OF_WINDOW, "limit": limit,
            "conversation_limit": conversation_limit if conversation_limit < limit and cap else None,
            "compacts_itself": own, "compactions": compactions,
            "input": prompt - read - written - written_long, "cache_read": read, "cache_write": written,
            "cache_write_long": written_long, "output": output, "reasoning": reasoning, "makeup": parts,
            "after": _after(events[-1], prompt, parts) if events and events[-1][0] > at else None,
            "history": [{"at_ms": row[0], "turn_id": row[2], "used": row[3] + row[4], "cache_read": row[5]}
                        for row in reversed(rows)]}}

    async def by_tool(self, params):
        zone, now, today, days, bounds = self._period(params)
        spent = {}

        def take(part, name, tokens, cost, reported):
            entry = spent.setdefault((part, name), {"part": part, "name": name, "tokens": 0, "cost_usd": 0.0,
                                                    "reported_cost_usd": 0.0})
            entry["tokens"] += tokens
            entry["cost_usd"] += cost
            entry["reported_cost_usd"] += reported

        first = self.conn.execute("SELECT MIN(created_at_ms) FROM spend WHERE makeup IS NOT NULL AND makeup != ''").fetchone()[0]
        since = first if first is not None and first > bounds[0] else None
        prices = {}
        for (prompt, output, read, written, written_long, cost, reported, makeup, model, billing) in self.conn.execute(
            "SELECT prompt_tokens,completion_tokens,cache_read_tokens,cache_write_tokens,cache_write_long_tokens,"
            "cost_usd,reported_cost_usd,makeup,model,billing FROM spend WHERE created_at_ms >= ? AND created_at_ms < ?",
            (bounds[1], bounds[1]) if first is None else (max(bounds[0], first), bounds[1]),
        ):
            if (billing or billing_of(model)) == "subscription":
                if model not in prices:
                    prices[model] = price_of(model)
                cost += plan_equivalent(prices[model], prompt, output, read, written, written_long, reported) or 0.0
            tokens = {key: max(0, count) for key, count in (
                ("input", prompt - read - written - written_long), ("cache_read", read), ("cache_write", written),
                ("cache_write_long", written_long), ("output", output))}
            weight = {key: count * PRICE_WEIGHTS[key] for key, count in tokens.items()}
            whole = sum(weight.values())
            reported = reported or 0.0
            if whole <= 0:
                take("unknown", None, 0, cost, reported)
                continue
            share = (whole - weight["output"]) / whole
            if tokens["output"]:
                take("output", None, tokens["output"], cost * (1 - share), reported * (1 - share))
            if share <= 0:
                continue
            parts = list(_parts(_makeup(makeup) or {}))
            counted = sum(count for _, _, count in parts)
            if not counted:
                take("unknown", None, max(0, prompt), cost * share, reported * share)
                continue
            for part, name, count in parts:
                take(part, name, count, cost * share * count / counted, reported * share * count / counted)
        return {"range": params["range"], "start_day": days[0], "end_day": days[-1],
                "tz": str(zone or now.astimezone().tzinfo), "today_day": today.isoformat(), "since_ms": since,
                "parts": sorted(spent.values(), key=lambda entry: (-entry["cost_usd"], -entry["tokens"], entry["part"],
                                                                  entry["name"] or ""))}

    def _period(self, params):
        zone = self.tz
        if params.get("range") not in ("7d", "30d"):
            raise invalid_params("range must be 7d or 30d")
        if "tz" in params:
            name = params["tz"]
            if not isinstance(name, str) or not name or len(name) > 100:
                raise invalid_params("tz must be an IANA time zone")
            try:
                zone = ZoneInfo(name)
            except (ValueError, ZoneInfoNotFoundError):
                raise invalid_params("tz must be an IANA time zone") from None
        now = datetime(1970, 1, 1, tzinfo=UTC) + timedelta(milliseconds=self.now_ms())
        today = now.astimezone(zone).date()
        end_text = params.get("end_day", today.isoformat())
        try:
            if not isinstance(end_text, str) or len(end_text) != 10:
                raise ValueError
            end = date.fromisoformat(end_text)
            if end.isoformat() != end_text or end.year < 2 or end.year > 9998:
                raise ValueError
        except ValueError:
            raise invalid_params("end_day must be YYYY-MM-DD within years 2 through 9998") from None
        count = 7 if params["range"] == "7d" else 30
        days = [(end - timedelta(days=count - 1 - i)).isoformat() for i in range(count)]
        def midnight(day):
            try:
                local_zone = zone or datetime(day.year, day.month, day.day).astimezone().tzinfo
            except (OSError, OverflowError, ValueError):
                raise invalid_params("end_day is outside the system time zone's supported range") from None
            return _day_start_ms(day, local_zone)

        return zone, now, today, days, (midnight(date.fromisoformat(days[0])), midnight(end + timedelta(days=1)))

    async def read(self, params):
        zone, now, today, days, bounds = self._period(params)
        count = len(days)

        def day(at):
            instant = datetime(1970, 1, 1, tzinfo=UTC) + timedelta(milliseconds=at)
            return instant.astimezone(zone).date().isoformat()

        costs = list(self.conn.execute(
            "SELECT created_at_ms,purpose,model,cost_usd,billing,member_id,prompt_tokens,completion_tokens,"
            "cache_read_tokens,cache_write_tokens,cache_write_long_tokens,reported_cost_usd FROM spend"
            " WHERE created_at_ms >= ? AND created_at_ms < ?", bounds))
        provider_labels = {"openrouter": "OpenRouter", "unknown": "unknown"}
        def provider(model):
            if not model:
                return "unknown"
            pid = model[1:].partition(":")[0] if model.startswith("@") else "openrouter"
            if self.providers:
                try:
                    provider_labels[pid] = self.providers.config(pid)["name"]
                except ValueError:
                    pass
            return pid

        cost_rows = {key: [] for key in ("purpose", "model", "provider", "billing")}
        spent = {"api_usd": 0.0, "plan_usd": 0.0, "unpriced": 0}
        plan_of = defaultdict(float)
        prices = {}
        for at, purpose, model, cost, billing, member, *tokens in costs:
            billing = billing or billing_of(model) or "api"
            spent["api_usd"] += cost
            if billing == "subscription":
                if model not in prices:
                    prices[model] = price_of(model)
                plan = plan_equivalent(prices[model], *tokens)
                if plan is None:
                    spent["unpriced"] += tokens[0] + tokens[1] > 0
                else:
                    spent["plan_usd"] += plan
                    plan_of[member] += plan
                    cost += plan
            model = model.partition("?effort=")[0] if model else model
            for key, value in (("purpose", purpose), ("model", model), ("provider", provider(model)),
                               ("billing", billing)):
                cost_rows[key].append((day(at), value or "unknown", cost))
        turns = list(self.conn.execute(
            "SELECT member_id,model,source,cost_usd,created_at_ms FROM agent_turns"
            " WHERE created_at_ms >= ? AND created_at_ms < ?", bounds))
        member_info = {row[0]: (row[1], row[2]) for row in self.conn.execute("SELECT id,name,role FROM members")}
        members = {}
        for mid, model, source, cost, at in turns:
            model = model.partition("?effort=")[0] if model else model
            if mid != 0 and mid not in member_info:
                continue
            if mid not in members:
                name, role = member_info.get(mid, ("Raphael", ""))
                members[mid] = {"id": mid, "name": name, "role": role,
                                "turns": 0, "cost_usd": 0, "models": {}}
            member = members[mid]
            member["turns"] += 1
            member["cost_usd"] += cost
            entry = member["models"].setdefault(model or "unknown", {"model": model or "unknown", "turns": 0, "cost_usd": 0})
            entry["turns"] += 1
            entry["cost_usd"] += cost
        for member in members.values():
            member["plan_usd"] = plan_of.get(member["id"], 0.0)
        member_total = sum(m["cost_usd"] + m["plan_usd"] for m in members.values())
        for member in members.values():
            member["share"] = (member["cost_usd"] + member["plan_usd"]) / member_total if member_total else 0
            member["models"] = sorted(member["models"].values(), key=lambda m: (-m["cost_usd"], -m["turns"], m["model"]))
            for model in member["models"]:
                if not model["cost_usd"] and model["model"].startswith(("cli:", "@chatgpt:", "@codex:")):
                    model["cost_usd"] = None
        calls = []
        tool_labels = {}
        for table in ("agent_steps", "worker_steps"):
            for at, kind, tool, server in self.conn.execute(
                f"SELECT at_ms,kind,tool,server FROM {table} WHERE at_ms >= ? AND at_ms < ?", bounds,
            ):
                key = tool_group(kind, tool, server)
                if key:
                    calls.append((day(at), key, 1))
                    if key.startswith("connection:"):
                        tool_labels[key] = server
        dictation = {"dictations": [0] * count, "words": [0] * count, "estimated": [False] * count,
                     "estimated_words": 0, "estimated_dictations": 0, "day_basis": "capture_local"}
        for at, n, words, estimated, ew, ed in self.conn.execute(
            "SELECT day,dictations,words,estimated,estimated_words,estimated_dictations FROM dictation_daily"
            " WHERE day >= ? AND day <= ?", (days[0], days[-1]),
        ):
            i = days.index(at)
            dictation["dictations"][i], dictation["words"][i] = n, words
            dictation["estimated"][i] = bool(estimated or ew or ed)
            dictation["estimated_words"] += ew
            dictation["estimated_dictations"] += ed
        return {
            "range": params["range"], "start_day": days[0], "end_day": days[-1],
            "days": days, "tz": str(zone or now.astimezone().tzinfo), "today_day": today.isoformat(),
            "cost_by": {key: grouped(rows, days, provider_labels if key == "provider" else None)
                        for key, rows in cost_rows.items()},
            "spend": spent,
            "members": sorted(members.values(), key=lambda m: (m["id"] != 0, -m["cost_usd"] - m["plan_usd"], -m["turns"],
                                                               m["id"])),
            "tools": grouped(calls, days, tool_labels),
            "messages_by": {key: grouped([(day(at), ((model or "").partition("?effort=")[0] if key == "model" else source) or "unknown", 1)
                                          for _, model, source, _, at in turns], days)
                            for key in ("model", "source")},
            "dictation": dictation,
        }
