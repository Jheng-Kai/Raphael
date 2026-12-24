import asyncio
import json
from pathlib import Path

import httpx
import pytest

from raphael_core.agent.tools import Tools
from raphael_core.answer_forms import forms_plain_text
from raphael_core.background.snapshot import take_snapshot


def recorded():
    return json.loads((Path(__file__).parent / "fixtures/cards_data.json").read_bytes())


async def call(name, arguments, responses=None):
    from raphael_core.agent.card_tools import data_card
    requests = []

    async def handle(request):
        assert responses is not None
        assert request.headers["User-Agent"].startswith("Raphael/")
        assert 0 < request.extensions["timeout"]["read"] <= 15
        requests.append(request)
        item = responses.pop(0)
        if isinstance(item, Exception):
            raise item
        return httpx.Response(item) if isinstance(item, int) else httpx.Response(200, json=item)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
        result = await data_card(Tools(None, http=client), name, arguments)
        return result, requests


def unpack(result, kind):
    assert result.ok and result.data["card_use"]
    card = result.data["card"]
    assert card.startswith("```" + kind + "\n") and card.endswith("\n```")
    plain = forms_plain_text(card)
    assert "```" not in plain and "{" not in plain
    return json.loads(card.splitlines()[1]), plain


def test_data_cards_are_found_without_changing_the_default_offer():
    names = {"stock_quote", "finance_card", "sports_scores"}
    offered = take_snapshot(None)
    assert offered.definitions == take_snapshot(None, turned_off=names).definitions
    for name in names:
        assert name not in offered.refs
        assert [row["function"]["name"] for row in offered.find(name)[0]] == [name]
        assert offered.reveal(name).key == name
        assert name not in offered.listed()


@pytest.mark.parametrize("query,tool", [("crypto", "stock_quote"), ("Bitcoin", "stock_quote"), ("ETF", "stock_quote"), ("portfolio", "finance_card")])
def test_members_can_find_market_and_portfolio_cards_by_subject(query, tool):
    assert tool in [row["function"]["name"] for row in take_snapshot(None).find(query)[0]]


async def test_small_fractional_holdings_keep_the_value_and_return():
    row = dict(name="Fund", symbol="F", shares=0.000001, avgCost=1, price=1.1234)
    result, _ = await call("finance_card", dict(kind="holdings", rows=[row]))
    form, _ = unpack(result, "holdings")
    assert form["rows"][0]["value"] == 0.0000011234
    assert form["rows"][0]["percent"] == 12.34


async def test_stock_resolves_names_and_hands_five_ranges_and_the_reading():
    r = recorded()
    result, requests = await call("stock_quote", {"query": "Apple"}, [r["search"], r["1d"], r["5d"], r["1y"]])
    assert result.untrusted
    assert requests[0].url.params["q"] == "Apple"
    assert all(req.url.path.endswith("/chart/AAPL") for req in requests[1:])
    assert [req.url.params["range"] for req in requests[1:]] == ["1d", "5d", "1y"]
    form, plain = unpack(result, "stock")
    [q] = form["quotes"]
    assert (q["price"], q["previous"], q["open"], q["volume"]) == (327.68, 332.67, 332.21, 39657586)
    assert q["yearHigh"] == 360.83 and q["yearLow"] == 243.42
    assert set(q["series"]) == {"1D", "5D", "1M", "6M", "1Y"}
    assert 1 < len(q["series"]["1M"]) < len(q["series"]["6M"]) < len(q["series"]["1Y"])
    assert all(1 <= len(values) <= 48 for values in q["series"].values())
    assert all(s in plain for s in ("Apple", "AAPL", "USD", "327.68", "▼", "1.5%", "Yahoo Finance", q["updated"]))


async def test_names_and_crypto_are_resolved_before_chart_requests():
    r = recorded()
    for query, search, symbol in [("台積電", "2330.TW", "2330.TW"), ("BTC", "BTC", "BTC-USD")]:
        quotes = r["btc"] if query == "BTC" else r["taiwan"]
        result, requests = await call("stock_quote", {"query": query}, [quotes, 404])
        assert requests[0].url.params["q"] == search and requests[1].url.path.endswith("/" + symbol)
        assert not result.ok and result.error == "not_found"


async def test_holdings_compute_value_and_return_without_reading_a_bank():
    rows = [dict(name="Index", symbol="ETF", shares=2.5, avgCost=8, price=10),
            dict(name="Other", symbol="OTH", shares=3, avgCost=5, value=12)]
    result, requests = await call("finance_card", dict(kind="holdings", rows=rows, currency="EUR"))
    form, plain = unpack(result, "holdings")
    assert not requests and form["total"] == 37
    assert form["rows"][0] == dict(name="Index", symbol="ETF", shares=2.5, avgCost=8, value=25, gain=5, percent=25)
    assert "EUR" in plain and "ETF" in plain and "-20%" in plain


async def test_spending_totals_categories_and_shares_from_the_given_rows():
    rows = [dict(category="Food", amount=0.1), dict(category="Coffee", amount=0.2), dict(category="Food", amount=0.5)]
    result, requests = await call("finance_card", dict(kind="spending", rows=rows, period="June", currency="USD"))
    form, plain = unpack(result, "spending")
    assert not requests and form["total"] == 0.8 and len(form["rows"]) == 2
    assert form["rows"][0] == dict(category="Food", amount=0.6, share=75)
    assert "June" in plain and "Coffee" in plain and "25%" in plain


async def test_balances_sum_signed_accounts_in_one_currency():
    rows = [dict(name="Everyday", kind="checking", balance=100), dict(name="Card", kind="credit_card", balance=-40)]
    result, requests = await call("finance_card", dict(kind="balances", rows=rows, currency="TWD"))
    form, plain = unpack(result, "balances")
    assert not requests and form["total"] == 60 and "TWD" in plain and "credit card" in plain


async def test_transactions_keep_every_day_and_mark_money_in():
    rows = [dict(date=f"2026-01-{n:02}", merchant="Shop", category="Food", amount=-4) for n in range(1, 12)]
    rows.append(dict(date="2026-01-11", merchant="Pay", category="Salary", amount=50))
    result, requests = await call("finance_card", dict(kind="transactions", rows=rows))
    form, plain = unpack(result, "transactions")
    assert not requests and form["total"] == 6 and form["rows"][0]["date"] == "2026-01-11"
    assert plain.count("Shop") == 11 and "+50" in plain


@pytest.mark.parametrize("kind,row", [
    ("holdings", dict(name="X", symbol="X", shares=True, avgCost=8, price=10)),
    ("holdings", dict(name="X", symbol="X", shares=1e12, avgCost=8, price=10)),
    ("balances", dict(name="X", kind="loan", balance=1)),
    ("balances", dict(name="X", kind="cash", balance=1, extra=2)),
    ("spending", dict(category="X", amount=-1)),
    ("spending", dict(category="X", amount=float("nan"))),
    ("transactions", dict(date="2026-02-29", merchant="A", category="B", amount=5)),
])
async def test_finance_refuses_invalid_rows_without_partial_totals(kind, row):
    result, requests = await call("finance_card", dict(kind=kind, rows=[row]))
    assert not requests and not result.ok and result.error == "bad_arguments"


async def test_scores_use_the_league_date_venue_and_scoreboard_status():
    r = recorded()
    live = recorded()["nba"]["events"][0]
    live["status"].update(type={"state": "in", "shortDetail": "4:32 - 3rd"}, displayClock="4:32", period=3)
    result, requests = await call("sports_scores", dict(league="nba", date="20250115"),
                                  [{"events": [*r["nba"]["events"], *r["scheduled"]["events"], live]}])
    assert result.untrusted
    assert str(requests[0].url).endswith("/basketball/nba/scoreboard?dates=20250115")
    form, plain = unpack(result, "scores")
    assert form["league"] == "NBA"
    final, scheduled, playing = form["games"]
    assert final["status"] == "final" and final["teams"][1]["logo"].endswith("/ny.png")
    assert scheduled["status"] == "scheduled" and "score" not in scheduled["teams"][0]
    assert playing["status"] == "live" and "4:32" in plain
    assert all(s in plain for s in ("New York Knicks", "125", "119", "Xfinity Mobile Arena", "2026-12-"))
    soccer, requests = await call("sports_scores", {"league": "Premier League"}, [r["soccer"]])
    assert requests[0].url.path.endswith("/soccer/eng.1/scoreboard")
    assert unpack(soccer, "scores")[0]["games"][0]["status"] == "final"


async def test_unknown_leagues_and_invalid_dates_never_reach_the_network():
    result, requests = await call("sports_scores", {"league": "unknown"})
    assert not requests and not result.ok and all(n in result.instruction for n in ("NBA", "WNBA", "NFL", "MLB", "NHL", "MLS", "Premier League", "La Liga", "Serie A", "Bundesliga", "Champions League", "College Football", "College Basketball"))
    result, requests = await call("sports_scores", {"league": "NFL", "date": "20250230"})
    assert not requests and result.error == "bad_arguments"


@pytest.mark.parametrize("response,cause", [
    (httpx.ReadTimeout("late"), "timeout"), (httpx.ConnectError("offline"), "network"),
    ({"events": []}, "not_found"), ({"events": [{}]}, "bad_response"), (503, "network"),
])
async def test_network_failures_have_a_plain_cause_and_no_card(response, cause):
    result, _ = await call("sports_scores", {"league": "MLB"}, [response])
    assert not result.ok and result.error == cause and "card" not in (result.data or {})


async def test_all_quote_requests_share_one_deadline(monkeypatch):
    from raphael_core.agent import card_tools
    monkeypatch.setattr(card_tools, "DEADLINE", 0.05)
    requests = []

    async def delayed(request):
        requests.append(request)
        await asyncio.sleep(0.03)
        return httpx.Response(200, json=recorded()["search" if len(requests) == 1 else "1d"])

    async with httpx.AsyncClient(transport=httpx.MockTransport(delayed)) as client:
        result = await card_tools.data_card(Tools(None, http=client), "stock_quote", {"query": "Apple"})
        assert result.error == "timeout" and len(requests) <= 2


def test_invalid_cards_stay_as_source_in_external_messages():
    for kind, row in [("holdings", {}), ("spending", {"category": "Food", "amount": 10, "share": 20}),
                      ("balances", {"kind": "cash", "balance": 12, "name": "Bills"}),
                      ("transactions", {"date": "2025-02-29", "merchant": "A", "category": "B", "amount": 10})]:
        data = dict(rows=[row], currency="USD", total=10)
        card = f"```{kind}\n{json.dumps(data)}\n```"
        assert forms_plain_text(card) == card
    valid = '```balances\n{"currency":"EUR","total":1,"rows":[{"name":"A","kind":"cash","balance":1}]}\n```'
    assert "EUR" in forms_plain_text(valid) and "```" not in forms_plain_text(valid)
    assert forms_plain_text(valid[:-3]) == forms_plain_text(valid)
    for bad in (valid[:-6], valid.replace("A", "A" * 161), valid.replace("A", "A" * 24001), valid.replace("cash", "loan")):
        assert forms_plain_text(bad) == bad
