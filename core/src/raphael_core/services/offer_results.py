import json
import math
import re
import unicodedata
from datetime import date
from html import unescape
from urllib.parse import urlsplit, urlunsplit

from ..answer_forms import _read
from .common import ServiceError


def minor_units(currency):
    if currency in ("BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "VND", "VUV", "XAF", "XOF", "XPF"):
        return 1
    if currency in ("BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"):
        return 1000
    return 10000 if currency in ("CLF", "UYW") else 100


def amount(value, currency):
    if type(value) in (int, float):
        raw = str(value)
    elif isinstance(value, str) and len(value) < 80:
        raw = value.strip()
    else:
        raise ValueError
    match = re.fullmatch(r"[^\d+\-.,]*([0-9][0-9.,'’\s]*[0-9]|[0-9])[^\d+\-.,]*", raw)
    if not match:
        raise ValueError
    prefix, suffix = raw[:match.start(1)].strip(), raw[match.end(1):].strip()
    unit = prefix or suffix
    if prefix and suffix or (unit and unit != currency and not (
            len(unit) <= 4 and unicodedata.category(unit[-1]) == "Sc" and re.fullmatch("[A-Z]{0,3}", unit[:-1]))):
        raise ValueError
    number = re.sub(r"\s", " ", match[1])
    places = len(str(minor_units(currency))) - 1
    decimal = None
    if tail := re.search(r"([.,])(\d+)$", number):
        if len(tail[2]) <= places and number.count(tail[1]) == 1:
            if len(tail[2]) == 3 and len(number) <= 7 and isinstance(value, str):
                raise ValueError
            decimal = tail[2]
            number = number[:tail.start()]
    if not re.fullmatch(r"[0-9]+|[0-9]{1,3}([.,'’ ])\d{3}(?:\1\d{3})*", number):
        raise ValueError
    number = re.sub(r"\D", "", number)
    price = float(number + "." + decimal) if decimal else int(number)
    if not 0 < price <= 1e12:
        raise ValueError
    return price


def clean(value, limit=160):
    if not isinstance(value, str):
        raise ValueError
    value = re.sub(r"(?is)<(script|style)\b[^>]*>.*?</\1>", "", unescape(value[:2048]))
    value = re.sub(r"<[^>]*>", "", value)
    value = re.sub(r"!?\[([^\]]*)\]\([^)]*\)", r"\1", value)
    text = " ".join("".join(c if c.isprintable() and c not in "<>\x60" else " " for c in value).split())
    if not text:
        raise ValueError
    return text[:limit]


def address(value):
    if not isinstance(value, str) or len(value) > 2000 or re.search(r"""[\s<>"'\\\x60\x00-\x1f\x7f]""", value):
        raise ValueError
    url = urlsplit(value)
    if (url.scheme != "https" or not url.hostname or url.username is not None or url.port is not None
            or not re.fullmatch(r"(?:[a-z0-9-]+\.)+[a-z]{2,63}", url.hostname)
            or url.hostname.endswith((".local", ".internal", ".localhost", ".lan"))):
        raise ValueError
    return value


def photo(value, product=False):
    try:
        url = address(value)
        parsed = urlsplit(url)
        if product and parsed.hostname == "cdn.shopify.com":
            query = [part for part in parsed.query.split("&") if part and not part.startswith("width=")]
            url = urlunsplit(parsed._replace(query="&".join([*query, "width=640"])))
        return url if len(url) <= 2000 else None
    except ValueError:
        return None


def score(value, count, maximum):
    if not re.fullmatch(r"\d{1,2}(?:[.,]\d{1,2})?", str(value)):
        return None
    number = float(str(value).replace(",", "."))
    if number > maximum or not re.fullmatch(r"\d{1,9}|\d{1,3}(?:[.,\s]\d{3}){1,2}", str(count)):
        return None
    return {"value": number, "count": int(re.sub(r"\D", "", str(count)))}


def product_page(value):
    url = urlsplit(address(value))
    query = "&".join(part for part in url.query.split("&") if not part.startswith(("_gsid=", "utm_")))
    return urlunsplit(url._replace(query=query))


def product(row, args):
    filtered = False
    for variant in row["variants"]:
        try:
            if variant["availability"]["available"] is not True:
                filtered = True
                continue
            if not any(m.get("type") == "shipping" and m.get("availability", {}).get("available") is True
                       for m in variant["fulfillment"]["methods"]):
                filtered = True
                continue
            price = variant["price"]
            if type(price["amount"]) is not int or not 0 <= price["amount"] <= 2**53 - 1:
                raise ValueError
            currency = price["currency"]
            if not re.fullmatch("[A-Z]{3}", currency):
                raise ValueError
            value = price["amount"] / minor_units(currency)
            if currency == args["currency"] and not args.get("min_price", 0) <= value <= args.get("max_price", 1e12):
                filtered = True
                continue
            item = {"title": clean(row["title"]), "store": clean(variant["seller"]["name"]), "price": value,
                    "currency": currency, "url": product_page(variant["url"])}
            for image in variant.get("media") or row.get("media") or []:
                if image.get("type") == "image" and (url := photo(image.get("url"), True)):
                    item["photo"] = url
                    break
            rating = variant.get("rating") or row.get("rating") or {}
            if rating.get("scale_max") == 5 and (found := score(rating.get("value"), rating.get("count"), 5)):
                item["rating"] = found
            return item, {"name": item["title"], **{k: v for k, v in item.items() if k not in ("title", "photo")}}
        except (LookupError, ValueError, TypeError, AttributeError):
            continue
    if filtered:
        return None
    raise ValueError


def hotel(row, args):
    if (row["arrival"], row["departure"]) != (args["check_in"], args["check_out"]):
        raise ValueError
    deals = []
    filtered = False
    for deal in row["deals"]:
        try:
            currency = deal["currency"]
            if currency != args["currency"]:
                raise ValueError
            nightly = amount(deal["price_per_night"], currency)
            total = amount(deal["price_per_stay"], currency)
            attrs = {v["id"] for v in deal.get("price_attributes", [])}
            if (nightly > args.get("max_nightly", 1e12) or args.get("breakfast") and "breakfastIncluded" not in attrs
                    or args.get("free_cancellation") and "freeCancellation" not in attrs):
                filtered = True
                continue
            deals.append(({"nightly": nightly, "total": total, "currency": currency, "seller": clean(deal["advertiser"]),
                           "url": address(deal["deal_url"])}, attrs))
        except (LookupError, ValueError, TypeError, AttributeError):
            continue
    if not deals and (filtered or not row["deals"]):
        return None
    best, attrs = min(deals, key=lambda d: d[0]["total"])
    item = {"name": clean(row["accommodation_name"]), "check_in": row["arrival"], "check_out": row["departure"], **best}
    if type(row.get("hotel_rating")) is int and 1 <= row["hotel_rating"] <= 5:
        item["stars"] = row["hotel_rating"]
    if image := photo(row.get("main_image")):
        item["photos"] = [image]
    if rating := score(row.get("review_rating"), row.get("review_count"), 10):
        item["rating"] = {"scale": 10, **rating}
    for source, field in (("country_city", "area"), ("distance", "distance")):
        if row.get(source):
            item[field] = clean(row[source])
    facts = {k: v for k, v in item.items() if k not in ("photos", "check_in", "check_out")}
    if "freeCancellation" in attrs or "nonRefundable" in attrs:
        facts["free_cancellation"] = "freeCancellation" in attrs
    if "breakfastIncluded" in attrs or "roomOnly" in attrs:
        facts["breakfast"] = "breakfastIncluded" in attrs
    return item, facts


def flight_number(value):
    return " " + value if isinstance(value, str) and re.fullmatch(r"[A-Z0-9]{2,3}[0-9]{1,4}[A-Z]?", value) else ""


def leg(data):
    seconds = data["durationSeconds"]
    route = data["route"]
    if (type(seconds) is not int or seconds <= 0 or not isinstance(route, list) or len(route) < 2
            or not all(re.fullmatch("[A-Z]{3}", code) for code in route)
            or route[0] != data["from"] or route[-1] != data["to"]):
        raise ValueError
    names = dict.fromkeys(clean(s["carrierName"], 60) + flight_number(s.get("flightNumber")) for s in data["segments"])
    return {"airline": clean(" / ".join(names)), "from": route[0], "to": route[-1], "stops": route[1:-1],
            "depart": data["departureTime"], "arrive": data["arrivalTime"], "minutes": max(1, (seconds + 30) // 60)}


def flight(row, args):
    if bool(row.get("inbound")) != ("return_date" in args):
        raise ValueError
    price = row["price"]
    if type(price) not in (int, float) or not math.isfinite(price) or not 0 < price <= 1e12:
        raise ValueError
    item = {**leg(row["outbound"]), "fare": price, "currency": args["currency"], "url": address(row["bookingUrl"])}
    if row.get("inbound"):
        item["inbound"] = leg(row["inbound"])
    for segment, key in ((item, "date"), (item.get("inbound"), "return_date")):
        if segment and (len(segment["stops"]) > args.get("max_stops", 8)
                        or abs((date.fromisoformat(segment["depart"][:10]) - date.fromisoformat(args[key])).days) > args.get("flexible_days", 0)):
            return None
    bags = row.get("baggage")
    if isinstance(bags, dict) and all(type(bags.get(k)) is int and 0 <= bags[k] <= 99 for k in ("personalItem", "cabinBag", "checkedBag")):
        bags = {key: bags[key] for key in ("personalItem", "cabinBag", "checkedBag")}
    else:
        bags = None
    facts = {"name": item["airline"], "price": price, **{k: v for k, v in item.items() if k not in ("fare", "airline")}}
    if bags:
        facts["bags"] = bags
    return item, facts


def content(result, kind):
    data = result.get("structuredContent")
    if not isinstance(data, dict):
        text = next((p["text"] for p in result["content"] if p.get("type") == "text"), "")
        data = json.loads(text[text.index("{"):])
    if data.get("error"):
        raise ServiceError("refused")
    if kind == "hotels":
        if "accommodations" in data:
            return data["accommodations"]
        output = data["output"]
        return json.loads(output) if isinstance(output, str) else output
    return data["products"] if kind == "products" else data


def offers(name, result, args):
    kind = name.removeprefix("search_")
    data = content(result, kind)
    if kind == "flights":
        if data["currency"] != args["currency"]:
            raise ServiceError("bad_response")
        data = data["itineraries"]
    if not isinstance(data, list):
        raise ServiceError("bad_response")
    convert = {"flights": flight, "hotels": hotel, "products": product}[kind]
    found = []
    filtered = False
    for row in data[:100]:
        try:
            pair = convert(row, args)
            if not pair:
                filtered = True
            elif _read(kind, json.dumps({"items": [pair[0]]}, ensure_ascii=False, allow_nan=False)) is not None:
                found.append(pair)
        except (LookupError, ValueError, TypeError, ArithmeticError, AttributeError):
            continue
    if not found and data and not filtered:
        raise ServiceError("bad_response")
    if not found:
        return []
    if kind == "flights":
        cheapest = min(found, key=lambda p: p[0]["fare"])
        quickest = min(found, key=lambda p: p[0]["minutes"] + p[0].get("inbound", {}).get("minutes", 0))
        first = [cheapest] if cheapest is quickest else [cheapest, quickest]
        found = first + [p for p in found if p is not cheapest and p is not quickest]
    return found[:12]
