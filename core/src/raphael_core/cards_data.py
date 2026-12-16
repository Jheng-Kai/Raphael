import re
from datetime import date, datetime
from decimal import Decimal

from .answer_forms import _keys, _list, _number, _optional, _words

FINANCE = ("holdings", "spending", "balances", "transactions")
ACCOUNTS = ("checking", "savings", "credit_card", "cash")
RANGES = ("1D", "5D", "1M", "6M", "1Y")
LOGO = re.compile(r"https://a\.espncdn\.com/i/teamlogos/(?:[\w-]+/){1,6}[\w-]+\.png", re.ASCII)
STATS = ("open", "high", "low", "volume", "yearHigh", "yearLow")
QUOTE_WORDS = ("name", "symbol", "exchange", "currency")


def _text(value):
    return _words(value) and len(value.encode("utf-16-le")) <= 320


def _require(condition):
    if not condition:
        raise ValueError


def _amount(n):
    return _number(n) and n >= 0


def _decimal(n):
    _require(_number(n))
    return Decimal(str(n))


def _rounded(n, places=12):
    result = round(n, places)
    _require(abs(result) <= 10 ** 12)
    return int(result) if result == int(result) else float(result)


def _date(day):
    return isinstance(day, str) and date.fromisoformat(day).isoformat() == day


def _time(value):
    return (_text(value) and re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:Z|[+-]\d\d:\d\d)", value)
            and datetime.fromisoformat(value).tzinfo is not None)


def _holding(row):
    field = "price" if "price" in row else "value"
    _require(_keys(row, ("name", "symbol", "shares", "avgCost", field))
             and _text(row["name"]) and _text(row["symbol"])
             and all(_amount(row[k]) for k in ("shares", "avgCost", field)) and row["shares"] > 0)
    shares = _decimal(row["shares"])
    cost = shares * _decimal(row["avgCost"])
    value = _rounded(_decimal(row[field]) * (shares if field == "price" else 1))
    gain = _decimal(value) - cost
    return dict(name=row["name"], symbol=row["symbol"], shares=row["shares"], avgCost=row["avgCost"],
                value=value, gain=_rounded(gain), percent=_rounded(gain * 100 / cost, 2) if cost else None)


def finance_form(kind, rows, **options):
    _require(kind in FINANCE and _list(rows, 100) and all(isinstance(row, dict) for row in rows)
             and _keys(options, (), ("period", "currency")) and _optional(options, "period", _text)
             and _optional(options, "currency", lambda c: isinstance(c, str) and re.fullmatch("[A-Z]{3}", c)))
    if kind == "holdings":
        rows = [_holding(row) for row in rows]
    elif kind == "balances":
        _require(all(_keys(r, ("name", "kind", "balance")) and _text(r["name"])
                     and r["kind"] in ACCOUNTS and _number(r["balance"]) for r in rows))
    elif kind == "transactions":
        _require(all(_keys(r, ("date", "merchant", "category", "amount")) and _date(r["date"])
                     and _text(r["merchant"]) and _text(r["category"]) and _number(r["amount"]) for r in rows))
        rows = sorted(rows, key=lambda r: r["date"], reverse=True)
    else:
        grouped = {}
        for row in rows:
            _require(_keys(row, ("category", "amount")) and _text(row["category"]) and _amount(row["amount"]))
            label = row["category"].strip()
            grouped[label] = grouped.get(label, 0) + _decimal(row["amount"])
        rows = [dict(category=label, amount=_rounded(amount)) for label, amount in grouped.items()]
    key = {"holdings": "value", "balances": "balance"}.get(kind, "amount")
    total = sum(_decimal(row[key]) for row in rows)
    if kind == "spending":
        for row in rows:
            row["share"] = _rounded(_decimal(row["amount"]) * 100 / total, 2) if total else 0
    return dict(rows=rows, total=_rounded(total), **options)


def _finance_text(kind, v):
    _require(_keys(v, ("total", "rows"), ("period", "currency")) and _list(v["rows"], 100) and _number(v["total"]))
    extra = {"holdings": ("gain", "percent"), "spending": ("share",)}.get(kind, ())
    rows = []
    for row in v["rows"]:
        _require(isinstance(row, dict) and all(_number(row[k]) or k == "percent" and row[k] is None for k in extra))
        rows.append({k: n for k, n in row.items() if k not in extra})
    options = {k: v[k] for k in ("period", "currency") if k in v}
    _require(finance_form(kind, rows, **options) == v)
    lines = [" · ".join(filter(None, [kind.title(), v.get("period"), v.get("currency"), str(v["total"])]))]
    for row in v["rows"]:
        if kind == "holdings":
            percent = f' ({row["percent"]}%)' if row["percent"] is not None else ""
            lines.append(f'{row["name"]} ({row["symbol"]}) · {row["shares"]} shares · average cost {row["avgCost"]} · value {row["value"]} · return {row["gain"]}{percent}')
        elif kind == "spending":
            lines.append(f'{row["category"]} · {row["amount"]} ({row["share"]}%)')
        elif kind == "balances":
            lines.append(f'{row["name"]} · {row["kind"].replace("_", " ")} · {row["balance"]}')
        else:
            lines.append(f'{row["date"]} · {row["merchant"]} · {row["category"]} · {row["amount"]:+}')
    return "\n".join(lines)


def _stock_text(v):
    _require(_keys(v, ("quotes", "source")) and v["source"] == "Yahoo Finance" and _list(v["quotes"], 5))
    lines = []
    for q in v["quotes"]:
        _require(_keys(q, (*QUOTE_WORDS, *STATS, "price", "previous", "updated", "series"))
                 and all(_text(q[k]) for k in QUOTE_WORDS) and _time(q["updated"])
                 and _amount(q["price"]) and _amount(q["previous"]) and q["previous"] > 0
                 and all(q[k] is None or _amount(q[k]) for k in STATS)
                 and _keys(q["series"], RANGES)
                 and all(_list(a, 48) and all(map(_amount, a)) for a in q["series"].values()))
        for low, high in (("low", "high"), ("yearLow", "yearHigh")):
            _require(q[low] is None or q[high] is None or q[low] <= q[high])
        change = _decimal(q["price"]) - _decimal(q["previous"])
        mark = "▼" if change < 0 else "▲" if change > 0 else "–"
        pct = _rounded(abs(change) * 100 / _decimal(q["previous"]), 2)
        lines.append(f'{q["name"]} ({q["symbol"]}, {q["exchange"]}) · {q["price"]} {q["currency"]} · {mark} {_rounded(abs(change))} ({pct}%)')
        labels = ("Open", "High", "Low", "Volume", "52-week high", "52-week low")
        lines.append(" · ".join([f'Previous close {q["previous"]}', *[f"{label} {q[k]}" for label, k in zip(labels, STATS) if q[k] is not None]]))
        lines.append(f'Yahoo Finance · {q["updated"]}')
    return "\n".join(lines)


def _scores_text(v):
    _require(_keys(v, ("league", "games")) and _text(v["league"]) and _list(v["games"], 64))
    lines = [v["league"]]
    for game in v["games"]:
        _require(_keys(game, ("teams", "start", "status"), ("venue", "detail")) and _time(game["start"])
                 and game["status"] in ("live", "scheduled", "final", "postponed", "canceled")
                 and _optional(game, "venue", _text) and _optional(game, "detail", _text)
                 and (game["status"] != "live" or "detail" in game)
                 and _list(game["teams"], 2) and len(game["teams"]) == 2)
        played = game["status"] in ("live", "final")
        teams = []
        for team in game["teams"]:
            _require(_keys(team, ("name", "score") if played else ("name",), ("logo",))
                     and _text(team["name"]) and _optional(team, "logo", lambda url: _text(url) and LOGO.fullmatch(url))
                     and (not played or type(team["score"]) is int and 0 <= team["score"] <= 999))
            teams.append(team["name"] + (f' {team["score"]}' if played else ""))
        status = game["start"] if game["status"] == "scheduled" else game["status"].title()
        lines.append(" · ".join(filter(None, [" vs ".join(teams), status, game.get("detail"), game.get("venue")])))
    return "\n".join(lines)


def data_text(kind, value):
    if kind == "stock":
        return _stock_text(value)
    if kind == "scores":
        return _scores_text(value)
    return _finance_text(kind, value)
