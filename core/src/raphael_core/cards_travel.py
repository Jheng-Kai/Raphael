import math
import re
from datetime import date, datetime
from urllib.parse import urlsplit

from jsonschema import Draft202012Validator

from .card_fields import COUNT, PRICE, record, rows


def _integer(low, high):
    return {"type": "integer", "minimum": low, "maximum": high}


WORDS = {"type": "string", "minLength": 1, "maxLength": 160, "pattern": r"\S"}
_HTTPS_FIELD = {"type": "string", "maxLength": 2000, "pattern": (
    r"^https://(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z][a-zA-Z0-9-]{0,62}"
    r"""(?::[1-9][0-9]{0,4})?(?:[/?#][^\s<>"'\\\x00-\x1f\x7f]*)?$"""
)}
_SOURCE_URL = re.compile(_HTTPS_FIELD["pattern"])
_DATE = {"type": "string", "pattern": r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$"}
_TIME_FIELD = {"type": "string", "pattern": (
    r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]{1,3})?)?"
    r"(?:Z|[+-](?:(?:0[0-9]|1[0-3]):[0-5][0-9]|14:00))$"
)}
_CURRENCY = {"type": "string", "pattern": "^[A-Z]{3}$"}
_RATING = {"type": "number", "minimum": 0, "maximum": 100}
_FLIGHT_TIME = {"type": "string", "pattern": _TIME_FIELD["pattern"][:-1] + "?$"}
TRAVEL_DEFS = {"words": WORDS, "https": _HTTPS_FIELD, "time": _TIME_FIELD, "flightTime": _FLIGHT_TIME}
_WORD = {"$ref": "#/$defs/words"}
_URL = {"$ref": "#/$defs/https"}
_TIME = {"$ref": "#/$defs/time"}
_SEGMENT = {"airline": _WORD, "from": _WORD, "to": _WORD, "depart": {"$ref": "#/$defs/flightTime"},
            "arrive": {"$ref": "#/$defs/flightTime"}, "stops": rows(_WORD, 8, 0), "minutes": _integer(1, 10080)}
_FLIGHT = record(
    "airline from to depart arrive stops fare currency", **_SEGMENT, seller=_WORD, logo=_URL, fare=PRICE, currency=_CURRENCY,
    inbound=record("airline from to depart arrive stops", **_SEGMENT),
    leg={"enum": ["outbound", "return"]}, bags=_WORD, changes=_WORD, refund=_WORD,
    fees=rows(record("name amount", name=_WORD, amount=PRICE), 8), tags=rows(_WORD, 8), url=_URL,
)
_HOTEL = record(
    "name check_in check_out", name=_WORD, check_in=_DATE, check_out=_DATE, photos=rows(_URL, 12),
    stars=_integer(1, 5), rating=record("value scale count", value=_RATING, scale={"enum": [5, 10]}, count=COUNT),
    area=_WORD, distance=_WORD, seller=_WORD, nightly=PRICE, total=PRICE, currency=_CURRENCY, sold_out={"type": "boolean"}, url=_URL,
)
_CAR = record(
    "company size model seats bags transmission daily total currency pay pickup",
    company=_WORD, size=_WORD, model=_WORD, seats=_integer(1, 50), bags=_integer(0, 50), transmission=_WORD,
    daily=PRICE, total=PRICE, currency=_CURRENCY, pay={"enum": ["counter", "now"]}, pickup=_WORD,
    opens=_TIME, closes=_TIME, phone={"type": "string", "pattern": r"^\+?[0-9][() 0-9-]{4,30}[0-9]$"},
    photo=_URL, url=_URL,
)
_MOVIE = dict(synopsis={**WORDS, "maxLength": 1200}, cast=rows(_WORD, 20), director=_WORD, runtime=_integer(1, 1440),
              rating=record("value scale", value=_RATING, scale=_integer(1, 100), count=COUNT),
              showtimes=rows(_TIME, 96))
_EVENT = record(
    "type title start venue", type={"enum": ["movie", "concert", "game"]}, title=_WORD, start=_TIME, venue=_WORD,
    photo=_URL, url=_URL, **_MOVIE,
)
TRAVEL_ITEMS = {"flights": _FLIGHT, "hotels": _HOTEL, "cars": _CAR, "events": _EVENT}
_time = datetime.fromisoformat
_VALIDATORS = {
    kind: Draft202012Validator({"$defs": TRAVEL_DEFS, **record("items", title=WORDS, source=WORDS, items=rows(schema, 24))})
    for kind, schema in TRAVEL_ITEMS.items()
}


def _valid_values(value):
    if isinstance(value, dict):
        return all(_valid_values(v) for v in value.values())
    if isinstance(value, list):
        return all(_valid_values(v) for v in value)
    if isinstance(value, str):
        return all(ord(c) >= 32 and not 0xd800 <= ord(c) <= 0xdfff for c in value)
    return not isinstance(value, float) or math.isfinite(value)


def _valid_leg(item):
    start, end = _time(item["depart"]), _time(item["arrive"])
    if "minutes" in item:
        return True
    return start.tzinfo is not None and end.tzinfo is not None and end > start


def _valid_item(kind, item):
    for key in ("logo", "photo", "url"):
        if key in item and not _valid_url(item[key]):
            return False
    if "rating" in item and item["rating"]["value"] > item["rating"]["scale"]:
        return False
    if kind == "flights":
        return _valid_leg(item) and ("inbound" not in item or "leg" not in item and _valid_leg(item["inbound"]))
    if kind == "hotels":
        prices = {"nightly", "total", "currency"}
        return (date.fromisoformat(item["check_in"]) < date.fromisoformat(item["check_out"])
                and (prices <= item.keys() or (item.get("sold_out") and not prices.intersection(item)))
                and all(_valid_url(photo) for photo in item.get("photos", [])))
    if kind == "cars":
        digits = sum(c.isdigit() for c in item.get("phone", ""))
        return (("phone" not in item or 6 <= digits <= 15)
                and (("opens" not in item and "closes" not in item)
                     or ("opens" in item and "closes" in item and _time(item["opens"]) < _time(item["closes"]))))
    _time(item["start"])
    if item["type"] != "movie" and _MOVIE.keys() & item.keys():
        return False
    for when in item.get("showtimes", []):
        _time(when)
    return True


def _valid_url(value):
    return bool(urlsplit(value).hostname) and urlsplit(value).port != 0


def _segment(item):
    minutes = item.get("minutes")
    if not minutes:
        elapsed = _time(item["arrive"]) - _time(item["depart"])
        minutes = max(1, int(elapsed.total_seconds() / 60 + 0.5))
    via = ", ".join(item["stops"]) or "Nonstop"
    return [item["airline"], f'{item["from"]} {item["depart"]} → {item["to"]} {item["arrive"]}',
             f"{minutes // 60} h {minutes % 60} min", via, *item.get("tags", [])]


def _flight(item, price):
    lines = _segment(item)
    if "inbound" in item:
        lines.extend(_segment(item["inbound"]))
    lines += [f'{key.title()}: {item[key]}' for key in ("bags", "changes", "refund") if key in item]
    lines += [f'{fee["name"]}: {price(fee["amount"])}' for fee in item.get("fees", [])]
    return [*lines, price(item["fare"]), item.get("seller")]


def _line(kind, item):
    def price(amount):
        return f'{item["currency"]} {amount}'

    if kind == "flights":
        parts = _flight(item, price)
    elif kind == "hotels":
        parts = [item["name"], f'{item["check_in"]} – {item["check_out"]}', item.get("area"), item.get("distance")]
        if "stars" in item:
            parts.append(f'{item["stars"]} stars')
        parts += ["Sold out"] if item.get("sold_out") else [f'{price(item["nightly"])} per night', f'{price(item["total"])} total']
        parts.append(item.get("seller"))
    elif kind == "cars":
        parts = [item["company"], item["size"], item["model"], f'{item["seats"]} seats', f'{item["bags"]} bags',
                 item["transmission"], f'{price(item["daily"])} per day', f'{price(item["total"])} total',
                 "Pay now" if item["pay"] == "now" else "Pay at the counter", item["pickup"]]
        if "opens" in item:
            parts.append(f'{item["opens"]} – {item["closes"]}')
        parts.append(item.get("phone"))
    else:
        parts = [item["title"], item["start"], item["venue"], item.get("synopsis")]
        if "director" in item:
            parts.append("Director: " + item["director"])
        if "cast" in item:
            parts.append("Cast: " + ", ".join(item["cast"]))
        if "runtime" in item:
            parts.append(f'{item["runtime"]} min')
        if "showtimes" in item:
            parts.append("Showtimes: " + ", ".join(sorted(item["showtimes"])))
    if rating := item.get("rating"):
        parts.append(f'{rating["value"]}/{rating["scale"]}' + (f' ({rating["count"]})' if "count" in rating else ""))
    return " · ".join(filter(None, parts))


def travel_text(kind, form, source):
    if len(source.encode("utf-16-le")) > 48000 or not _VALIDATORS[kind].is_valid(form) or not _valid_values(form):
        return None
    label = form.get("source", "")
    if re.match(r"\s*(?:[a-zA-Z][a-zA-Z0-9+.-]*:\S|//)", label) and not (_SOURCE_URL.fullmatch(label) and _valid_url(label)):
        return None
    items = form["items"]
    if not all(_valid_item(kind, item) for item in items):
        return None
    lines = [form.get("title", kind.title())]
    if kind == "flights":
        items = sorted(items, key=lambda item: item.get("leg") == "return")
    leg = None
    for item in items:
        if kind == "flights" and items[-1].get("leg") == "return" and item.get("leg", "outbound") != leg:
            leg = item.get("leg", "outbound")
            lines.append(leg.title())
        lines.append(_line(kind, item))
        if "url" in item:
            lines.append("   " + item["url"])
    if "source" in form:
        lines.append("Source: " + form["source"])
    return "\n".join(lines)
