import json
from datetime import date

import httpx
from jsonschema import Draft202012Validator

from ..card_fields import record, rows
from ..services.common import ServiceError
from ..services.offer_client import DEADLINE, SERVICES
from ..ui_languages import fixed_language
from ..worker.guards import MIN_RESULT_CHARS
from .offer_words import BAGS
from .tools import DISABLED, ToolResult

CODE = {"type": "string", "pattern": "^[A-Z]{3}$", "maxLength": 3}
COUNTRY = {"type": "string", "pattern": "^[A-Z]{2}$", "maxLength": 2}
DAY = {"type": "string", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$", "maxLength": 10}
TEXT = {"type": "string", "pattern": r"^[^\x00-\x1f<>]+$", "maxLength": 160}
AIRPORT = {**TEXT, "maxLength": 100}
CABINS = {"economy": "M", "premium economy": "W", "business": "C", "first": "F"}
LANGUAGE = {"zh-TW": "ZH_HANT_TW", "zh-CN": "ZH_HANS_CN", "ja": "JA_JP", "ko": "KO_KR", "en": "EN_US",
            "es": "ES_ES", "fr": "FR_FR", "de": "DE_DE", "it": "IT_IT", "pt-BR": "PT_BR", "ru": "RU_RU",
            "vi": "VI_VN", "id": "ID_ID", "tr": "TR_TR", "th": "TH_TH"}


def integer(low, high):
    return {"type": "integer", "minimum": low, "maximum": high}


READ_OFFERS = {
    "description": (
        "Shopping products and prices from any store. Use web search for product pages in named stores first or local stores. "
        "Read up to 12 seen HTTPS pages together for one card. Say when a requested site could not be read. "
        "For sign-in prices use the browser or computer under its rules, let the person sign in alone, then show_items. "
        "Never bypass a refusal or a bot check."
    ),
    "parameters": record("urls", urls=rows({"type": "string", "maxLength": 2000, "pattern": r"^https://[^\s]+$"}, 12)),
}
CHOICE = " After a choice open or link the offer. Payment is up to the person or needs their approval."


SEARCHES = {
    "search_flights": {
        "description": "Flight card from Kiwi.com only. City, airport or IATA code, one way or return in the requested currency. Try a named site first and say if unreadable. Mix other sites with show_trip.",
        "parameters": record("from to date currency", **{"from": AIRPORT}, to=AIRPORT, date=DAY, return_date=DAY,
                             flexible_days=integer(0, 3), adults=integer(1, 9), children=integer(0, 8),
                             infants=integer(0, 4), cabin={"enum": list(CABINS)}, max_stops=integer(0, 8), currency=CODE),
    },
    "search_hotels": {
        "description": "Hotels on trivago only. Give place or hotel, home country and currency. Try named sites first, report failures and use show_trip for other sites.",
        "parameters": {**record("check_in check_out country currency", place=TEXT, hotel=TEXT, check_in=DAY, check_out=DAY,
                                 adults=integer(1, 48), rooms=integer(1, 6), children_ages=rows(integer(0, 17), 47, 0),
                                 country=COUNTRY, currency=CODE, breakfast={"type": "boolean"},
                                 free_cancellation={"type": "boolean"}, max_nightly=integer(1, 2147483647)),
                       "if": {"required": ["place"]}, "then": {"not": {"required": ["hotel"]}}, "else": {"required": ["hotel"]}},
    },
}
VALIDATORS = {k: Draft202012Validator(v["parameters"]) for k, v in SEARCHES.items()}


def validate(name, args):
    if not VALIDATORS[name].is_valid(args):
        raise ValueError
    for value in args.values():
        if isinstance(value, str) and (not value.strip() or not value.isprintable()):
            raise ValueError
        if isinstance(value, float):
            raise ValueError
    if name == "search_flights":
        start = date.fromisoformat(args["date"])
        adults = args.get("adults", 1)
        if (adults + args.get("children", 0) > 9 or args.get("infants", 0) > adults
                or "return_date" in args and date.fromisoformat(args["return_date"]) < start):
            raise ValueError
    elif name == "search_hotels":
        adults, rooms = args.get("adults", 1), args.get("rooms", 1)
        ages = args.get("children_ages", [])
        if (date.fromisoformat(args["check_in"]) >= date.fromisoformat(args["check_out"])
                or rooms > adults or adults + len(ages) > 8 * rooms or any(type(age) is not int for age in ages)):
            raise ValueError


async def parameters(tools, name, a, language):
    currency = a["currency"]
    if name == "search_flights":
        flex = a.get("flexible_days", 0)
        data = {"flyFrom": a["from"], "flyTo": a["to"], "currency": currency,
                "departureDate": date.fromisoformat(a["date"]).strftime("%d/%m/%Y"), "departureDateFlexDays": flex,
                "adults": a.get("adults", 1), "children": a.get("children", 0), "infants": a.get("infants", 0)}
        if "return_date" in a:
            data.update(returnDate=date.fromisoformat(a["return_date"]).strftime("%d/%m/%Y"), returnDateFlexDays=flex)
        if "cabin" in a:
            data["cabinClass"] = CABINS[a["cabin"]]
        if "max_stops" in a:
            data["max_sector_stopovers"] = a["max_stops"]
        return data
    ages = a.get("children_ages", [])
    data = {"arrival": a["check_in"], "departure": a["check_out"], "country": a["country"], "currency": currency,
            "language": LANGUAGE.get(language, "EN_US"), "adults": a.get("adults", 1), "children": len(ages), "rooms": a.get("rooms", 1)}
    if ages:
        data["children_ages"] = "-".join(map(str, ages))
    if "hotel" in a:
        data["query"] = a["hotel"]
    else:
        point = await tools._map_lookup(a["place"], language, tools._clock() + DEADLINE)
        if not point:
            raise ServiceError("not_found")
        data.update(latitude=point[0], longitude=point[1])
    if "max_nightly" in a:
        data["price_range"] = {"budgetType": "PRICE_PER_NIGHT", "maxPrice": a["max_nightly"]}
    filters = {field: True for key, field in [("breakfast", "breakfastIncluded"), ("free_cancellation", "freeCancellation")] if a.get(key)}
    if filters:
        data["filters"] = filters
    return data


def failed(name, kind):
    cause = {"not_found": "found no matching offers", "unavailable": "is unavailable", "timeout": "timed out",
             "refused": "refused the search", "bad_response": "returned an unreadable result", "declined": "was not approved for this turn"}
    if kind == "bad_arguments":
        return ToolResult(name, False, None, kind)
    text = f"{SERVICES[name][2]} {cause[kind]}. Search the web and show what you find with show_trip."
    return ToolResult(name, False, None, kind, instruction=text)


async def search_offers(tools, name, args, language):
    from .trip import show_trip
    if tools.services is None:
        return failed(name, "unavailable")
    try:
        validate(name, args)
    except (ValueError, TypeError, ArithmeticError, RecursionError):
        return failed(name, "bad_arguments")
    try:
        results = await tools.services.offers.search(name, args, lambda: parameters(tools, name, args, language))
        if not results:
            return failed(name, "not_found")
        kind = name.removeprefix("search_")
        for count in range(len(results), 0, -1):
            selected = results[:count]
            items = [dict(item, bags=BAGS[fixed_language(language)].format(**facts["bags"])) if "bags" in facts else item
                     for item, facts in selected]
            card = show_trip({"kind": kind, "items": items, "source": SERVICES[name][2]})
            if not card.ok:
                continue
            data = {**card.data, "results": [facts for _, facts in selected]}
            data["card_use"] += CHOICE
            if len(json.dumps(data, ensure_ascii=False)) < MIN_RESULT_CHARS - 150:
                return ToolResult(name, True, data, untrusted=True, detail="external_content")
        return failed(name, "bad_response")
    except (TimeoutError, httpx.TimeoutException):
        return failed(name, "timeout")
    except ServiceError as error:
        return failed(name, error.kind if error.kind in ("refused", "bad_response", "not_found", "bad_arguments") else "unavailable")
    except httpx.HTTPError:
        return failed(name, "unavailable")
    except (ValueError, TypeError, LookupError, ArithmeticError, AttributeError, RecursionError):
        return failed(name, "bad_response")


async def read_offers(tools, arguments, seen):
    from ..services.product_pages import read_pages
    from ..worker.web_names import page_urls
    from .show_items import show_items
    name = "read_offers"
    urls = page_urls(name, arguments)
    if not urls:
        return ToolResult(name, False, None, "bad_arguments")
    if seen is None or not all(seen.seen(url) for url in urls):
        return ToolResult(name, False, None, "url_not_seen", instruction="Use only URLs from this chat or its tool results.")
    if not tools.services or not tools.services.enabled("read"):
        return ToolResult(name, False, None, DISABLED if tools.services else "unavailable")
    items, problems = await read_pages(tools.services.fetcher, urls)
    when = tools._now().isoformat(timespec="seconds")
    result = {"read_at": when, "pages_unread": problems}
    for count in range(len(items), 0, -1):
        selected = items[:count]
        body = [{k: v for k, v in item.items() if k != "brand"} for item in selected]
        card = show_items({"kind": "products", "items": body, "source": when})
        if not card.ok:
            continue
        facts = [{k: v for k, v in item.items() if k != "photo"} for item in selected]
        data = {**result, **card.data, "results": facts}
        data["card_use"] += " Mention unreadable requested sites and leave unknown prices unstated." + CHOICE
        if len(json.dumps(data, ensure_ascii=False)) < MIN_RESULT_CHARS - 150:
            return ToolResult(name, True, data, untrusted=True, detail="external_content")
    return ToolResult(name, False, result, "not_found" if not items else "bad_response", untrusted=True, detail="external_content",
                      instruction="Say which requested stores could not be read. Do not infer prices or retry refused pages.")
