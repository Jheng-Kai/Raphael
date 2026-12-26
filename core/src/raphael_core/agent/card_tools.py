import asyncio
import calendar
import json
import re
from datetime import datetime, timezone
from urllib.parse import quote

import httpx

from .. import __version__
from ..answer_forms import _keys, _list, _number, _read, _words
from ..cards_data import ACCOUNTS, FINANCE, LOGO, finance_form
from .tools import BESIDE_CARD, ToolResult

DEADLINE = 35
YAHOO = "https://query1.finance.yahoo.com"
ESPN = "https://site.api.espn.com/apis/site/v2/sports"
LEAGUES = {
    "NBA": "basketball/nba", "WNBA": "basketball/wnba", "NFL": "football/nfl", "MLB": "baseball/mlb",
    "NHL": "hockey/nhl", "MLS": "soccer/usa.1", "Premier League": "soccer/eng.1", "La Liga": "soccer/esp.1",
    "Serie A": "soccer/ita.1", "Bundesliga": "soccer/ger.1", "Champions League": "soccer/uefa.champions",
    "College Football": "football/college-football", "College Basketball": "basketball/mens-college-basketball",
}
ALIASES = {"epl": "Premier League", "ucl": "Champions League", "ncaa football": "College Football",
           "ncaa basketball": "College Basketball", "ncaaf": "College Football", "ncaab": "College Basketball"}
SYMBOLS = {"台積電": "2330.TW", "臺積電": "2330.TW", "台积电": "2330.TW", "比特幣": "BTC-USD", "蘋果": "AAPL"}
WORD = {"type": "string", "minLength": 1, "maxLength": 160}
CARD_USE = "Put card in the reply exactly as returned. Never write the block yourself."


def _definition(description, properties, required):
    return {"description": description + " " + CARD_USE,
            "parameters": {"type": "object", "properties": properties, "required": required, "additionalProperties": False}}


CARD_TOOLS = {
    "stock_quote": _definition(
        "Quote a stock, ETF, mutual fund, index or cryptocurrency (crypto such as Bitcoin) by name or symbol on Yahoo Finance. Get the price, change and chart. For a comparison give a list of up to five.",
        {"query": {"oneOf": [WORD, {"type": "array", "items": WORD, "minItems": 1, "maxItems": 5}]}}, ["query"]),
    "finance_card": _definition(
        "Show portfolio or other financial data only from rows the owner provided. No bank access. One currency per card. "
        "Holdings rows: name, symbol, shares, avgCost, price or value. Spending: category, amount. "
        "Balances: name, kind (" + ", ".join(ACCOUNTS) + "), balance (negative for debt). "
        "Transactions: date (YYYY-MM-DD), merchant, category, amount (positive in, negative out). Use numbers, not formatted amounts.",
        {"kind": {"type": "string", "enum": list(FINANCE)}, "period": WORD, "currency": {"type": "string", "pattern": "^[A-Z]{3}$"},
         "rows": {"type": "array", "items": {"type": "object"}, "minItems": 1, "maxItems": 100}}, ["kind", "rows"]),
    "sports_scores": _definition(
        "Read the ESPN scoreboard for games, results and start times. Leagues: " + ", ".join(LEAGUES) + ".",
        {"league": WORD, "date": {"type": "string", "description": "YYYYMMDD"}}, ["league"]),
}


class NotFound(Exception):
    pass


async def _get(client, url, params, deadline):
    remaining = deadline - asyncio.get_running_loop().time()
    if remaining <= 0:
        raise TimeoutError
    async with client.stream("GET", url, params=params, headers={"User-Agent": f"Raphael/{__version__}"},
                             timeout=min(12, remaining)) as response:
        if response.status_code == 404:
            raise NotFound
        response.raise_for_status()
        data = bytearray()
        async for chunk in response.aiter_bytes():
            data.extend(chunk)
            if len(data) > 4_000_000:
                raise ValueError
        return json.loads(data)


def _series(points, since=0):
    values = [price for stamp, price in points if stamp >= since]
    if not values:
        raise ValueError
    if len(values) <= 48:
        return values
    return [values[round(i * (len(values) - 1) / 47)] for i in range(48)]


def _months_before(stamp, count):
    end = datetime.fromtimestamp(stamp, timezone.utc)
    year, month = divmod(end.year * 12 + end.month - 1 - count, 12)
    return end.replace(year=year, month=month + 1, day=min(end.day, calendar.monthrange(year, month + 1)[1])).timestamp()


async def _quote(client, query, deadline):
    query = SYMBOLS.get(query.strip(), query.strip())
    found = await _get(client, YAHOO + "/v1/finance/search", {"q": query}, deadline)
    matches = [item for item in found["quotes"] if item.get("quoteType") in ("EQUITY", "ETF", "MUTUALFUND", "INDEX", "CRYPTOCURRENCY")
               and _words(item.get("symbol"))]
    if not matches:
        raise NotFound
    wanted = "BTC-USD" if query.upper() == "BTC" else query.upper()
    match = next((item for item in matches if item["symbol"].upper() == wanted), matches[0])
    symbol = match["symbol"]
    if not re.fullmatch(r"[A-Za-z0-9^][A-Za-z0-9.=^_-]{0,39}", symbol):
        raise ValueError
    url = YAHOO + "/v8/finance/chart/" + quote(symbol, safe="")
    history = {}
    for span, interval in (("1d", "5m"), ("5d", "30m"), ("1y", "1d")):
        response = await _get(client, url, {"range": span, "interval": interval}, deadline)
        chart = response["chart"]["result"][0]
        if chart["meta"]["symbol"].upper() != symbol.upper():
            raise ValueError
        quote_data = chart["indicators"]["quote"][0]
        if span == "1d":
            meta = chart["meta"]
            digits = min(8, max(2, int(meta.get("priceHint", 2))))
            opening = next((round(n, digits) for n in quote_data.get("open", []) if _number(n)), None)
        history[span] = [(stamp, round(price, digits)) for stamp, price in zip(chart["timestamp"], quote_data["close"], strict=True)
                         if _number(stamp) and _number(price)]
    year = history["1y"]
    end = year[-1][0]
    series = {"1D": _series(history["1d"]), "5D": _series(history["5d"]),
              "1M": _series(year, _months_before(end, 1)), "6M": _series(year, _months_before(end, 6)), "1Y": _series(year)}
    previous = meta.get("previousClose") or meta.get("chartPreviousClose")
    if previous is None and len(year) >= 2:
        previous = year[-2][1]
    return dict(name=meta.get("longName") or meta.get("shortName") or match["shortname"], symbol=symbol,
                exchange=meta.get("fullExchangeName") or meta["exchangeName"], currency=meta["currency"],
                price=meta["regularMarketPrice"], previous=previous, open=opening, high=meta.get("regularMarketDayHigh"),
                low=meta.get("regularMarketDayLow"), volume=meta.get("regularMarketVolume"),
                yearHigh=meta.get("fiftyTwoWeekHigh"), yearLow=meta.get("fiftyTwoWeekLow"),
                updated=datetime.fromtimestamp(meta["regularMarketTime"], timezone.utc).isoformat(), series=series)


def _game(event):
    competition = event["competitions"][0]
    status = event["status"]
    info = status["type"]
    state = {"pre": "scheduled", "in": "live", "post": "final"}[info["state"]]
    state = {"STATUS_POSTPONED": "postponed", "STATUS_CANCELED": "canceled"}.get(info.get("name"), state)
    start = datetime.fromisoformat(event["date"])
    if start.tzinfo is None:
        raise ValueError
    game = dict(start=start.astimezone().isoformat(), status=state, teams=[])
    if venue := (competition.get("venue") or {}).get("fullName"):
        game["venue"] = venue
    if state == "live":
        game["detail"] = info.get("shortDetail") or status.get("displayClock") or str(status["period"])
    for item in competition["competitors"]:
        team = item["team"]
        row = {"name": team["displayName"]}
        if state in ("live", "final"):
            if not re.fullmatch(r"[0-9]{1,3}", str(item["score"])):
                raise ValueError
            row["score"] = int(item["score"])
        logo = team.get("logo")
        if _words(logo) and LOGO.fullmatch(logo):
            row["logo"] = logo
        game["teams"].append(row)
    return game


async def _fetch(client, kind, query, params, deadline):
    if kind == "stock":
        return {"source": "Yahoo Finance", "quotes": [await _quote(client, name, deadline) for name in query]}
    response = await _get(client, f"{ESPN}/{LEAGUES[query]}/scoreboard", params, deadline)
    if response["events"] == []:
        raise NotFound
    return {"league": query, "games": [_game(e) for e in response["events"]]}


def _card(name, kind, form):
    source = json.dumps(form, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    if _read(kind, source) is None:
        raise ValueError
    data = {"card": f"```{kind}\n{source}\n```", "card_use": CARD_USE + BESIDE_CARD}
    return ToolResult(name, True, data, untrusted=name != "finance_card",
                      detail="external_content" if name != "finance_card" else None)


async def data_card(tools, name, args):
    invalid = ToolResult(name, False, None, "bad_arguments")
    params = {}
    try:
        if name == "finance_card":
            if not _keys(args, ("kind", "rows"), ("period", "currency")):
                return invalid
            return _card(name, args["kind"], finance_form(**args))
        if name == "stock_quote":
            if not _keys(args, ("query",)):
                return invalid
            kind = "stock"
            query = args["query"]
            if isinstance(query, str):
                query = [query]
            if not _list(query, 5) or not all(map(_words, query)):
                return invalid
        elif name == "sports_scores":
            if not _keys(args, ("league",), ("date",)) or not _words(args["league"]):
                return invalid
            kind = "scores"
            key = args["league"].strip().casefold()
            query = ALIASES.get(key) or next((n for n in LEAGUES if n.casefold() == key), None)
            if not query:
                return ToolResult(name, False, None, "unknown_league", instruction="Choose a league from " + ", ".join(LEAGUES) + ".")
            if "date" in args:
                if not isinstance(args["date"], str) or not re.fullmatch("[0-9]{8}", args["date"]):
                    return invalid
                datetime.strptime(args["date"], "%Y%m%d")
                params = {"dates": args["date"]}
        else:
            return invalid
    except (KeyError, ValueError, TypeError, ArithmeticError):
        return invalid
    deadline = asyncio.get_running_loop().time() + DEADLINE
    try:
        async with asyncio.timeout_at(deadline):
            form = await _fetch(tools._http_client(), kind, query, params, deadline)
            return _card(name, kind, form)
    except (httpx.TimeoutException, TimeoutError):
        cause = "timeout"
    except NotFound:
        cause = "not_found"
    except httpx.HTTPError:
        cause = "network"
    except (ValueError, KeyError, IndexError, TypeError, AttributeError, ArithmeticError, RecursionError, OSError):
        cause = "bad_response"
    return ToolResult(name, False, None, cause)
