from datetime import date
from math import floor
from urllib.parse import quote

from jsonschema import Draft202012Validator

from .card_fields import COUNT, PRICE, record, rows

_TEXT_FIELD = {"type": "string", "minLength": 1, "maxLength": 160, "pattern": r"^(?![\s\S]*[\x00-\x1f\x7f\u2028\u2029\ud800-\udfff])(?=.*\S)"}
_LINK_FIELD = {"type": "string", "maxLength": 2000,
        "pattern": r"""^https://(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}(?:[/?#][^\s\x00-\x1f\x7f<>"'\\]*)?(?![\s\S])"""}
_WORD = {"$ref": "#/$defs/text"}
_URL = {"$ref": "#/$defs/https"}
_SCORE = {"type": "number", "minimum": 0, "maximum": 5}
_PRODUCT = record("title store url", title=_WORD, photo=_URL, store=_WORD, url=_URL,
                   price=PRICE, currency={"type": "string", "pattern": "^[A-Z]{3}$", "maxLength": 3},
                   old_price=PRICE, sold_out={"type": "boolean"}, rating=record("value count", value=_SCORE, count=COUNT),
                   sizes=rows(_WORD, 24), colours=rows(_WORD, 24), about=_WORD)
_PRODUCTS = rows({"$ref": "#/$defs/product"}, 12)
_SHIPMENT = record("store order status", store=_WORD, order=_WORD, photos=rows(_URL, 4), tracking=_URL,
                    arrival={"type": "string", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$", "maxLength": 10},
                    status={"enum": ["ordered", "shipped", "in_transit", "out_for_delivery", "delivered", "problem"]})
_PLACE = record("name category address", name=_WORD, category=_WORD, address=_WORD, photo=_URL, website=_URL,
                 pin={"type": "integer", "minimum": 1, "maximum": 12},
                 rating=record("value count source", value=_SCORE, count=COUNT, source=_WORD),
                 price_level={"type": "integer", "minimum": 1, "maximum": 4},
                 status={"enum": ["open", "closed"]}, opens_at=_WORD,
                 phone={"type": "string", "pattern": r"^\+?[0-9]{3,15}(?![\s\S])"},
                 distance=record("label km", label=_WORD, km={"type": "number", "minimum": 0, "maximum": 50000}))
_DEFS = {"text": _TEXT_FIELD, "https": _LINK_FIELD, "product": _PRODUCT}
_COMMON = {"title": _WORD, "source": _WORD}
_PRODUCT_OPTIONS = {"similar": _PRODUCTS, "pairs": _PRODUCTS, "verdict": _WORD}
_FORMS = {
    "places": {"items": rows(_PLACE, 12)},
    "shipment": {"items": rows(_SHIPMENT, 1)},
    "products": {"items": _PRODUCTS, **_PRODUCT_OPTIONS},
}
SHOP_KINDS = tuple(_FORMS)
ITEM_SCHEMA = {
    "$defs": _DEFS,
    **record(
        "kind items",
        kind={"type": "string", "enum": list(SHOP_KINDS),
              "description": "All items must match this kind. Only products can include similar, pairs or verdict."},
        items=rows({"anyOf": [form["items"]["items"] for form in _FORMS.values()]}, 12),
        **_COMMON, **_PRODUCT_OPTIONS,
    ),
}
_CHECK = Draft202012Validator({
    "$defs": _DEFS,
    "oneOf": [record("kind items", kind={"const": kind}, **_COMMON, **fields) for kind, fields in _FORMS.items()],
})


def _rating(rating):
    return f'{rating["value"]}/5 ({rating["count"]})' + (" · " + rating["source"] if "source" in rating else "")


def _product(p):
    parts = [p["title"]]
    if "price" in p:
        parts.append(f'{p["currency"]} {p["price"]}')
    if "old_price" in p:
        off = floor(100 * (p["old_price"] - p["price"]) / p["old_price"] + 0.5)
        parts.append(f'was {p["currency"]} {p["old_price"]} ({off}% off)')
    if p.get("sold_out"):
        parts.append("Sold out")
    if "rating" in p:
        parts.append(_rating(p["rating"]))
    parts.append(p["store"])
    for field, name in (("sizes", "Sizes"), ("colours", "Colours")):
        if field in p:
            parts.append(name + ": " + ", ".join(p[field]))
    if "about" in p:
        parts.append(p["about"])
    return " · ".join(parts) + "\n   " + p["url"]


def _products(v):
    if "verdict" in v and not 2 <= len(v["items"]) <= 4:
        return None
    lines = []
    for field, title in (("items", ""), ("similar", "Similar"), ("pairs", "Pairs well with")):
        if field not in v:
            continue
        if title:
            lines.append(title)
        for item in v[field]:
            if ("price" in item) != ("currency" in item):
                return None
            if "old_price" in item and ("price" not in item or item["old_price"] <= item["price"]):
                return None
            lines.append(_product(item))
        if field == "items" and "verdict" in v:
            lines.append(v["verdict"])
    return lines


def _places(items, pins):
    numbers = [int(p.get("pin", i)) for i, p in enumerate(items, 1)]
    if len(set(numbers)) != len(items):
        return None
    matched = [pins.get(p["name"]) for p in items] if pins else []
    if any(matched):
        numbers = [pin if matched.count(pin) == 1 else None for pin in matched]
    lines = []
    for number, p in zip(numbers, items):
        parts = [f'{number}. {p["name"]}' if number else p["name"], p["category"]]
        if "rating" in p:
            parts.append(_rating(p["rating"]))
        if "opens_at" in p:
            if p.get("status") != "closed":
                return None
            parts.append("Opens at " + p["opens_at"])
        elif "status" in p:
            parts.append("Open now" if p["status"] == "open" else "Closed")
        if "price_level" in p:
            parts.append("$" * int(p["price_level"]))
        parts.append(p["address"])
        if "distance" in p:
            distance = p["distance"]
            parts.append(f'{distance["label"]} {distance["km"]} km')
        if "phone" in p:
            parts.append(p["phone"])
        lines.append(" · ".join(parts))
        if "website" in p:
            lines.append("   " + p["website"])
        lines.append("   https://www.google.com/maps/dir/?api=1&destination=" + quote(p["address"], safe=""))
    return lines


def shop_text(kind, data, pins=None):
    if not isinstance(data, dict) or "kind" in data or not _CHECK.is_valid({"kind": kind, **data}):
        return None
    if kind == "places":
        lines = _places(data["items"], pins)
    elif kind == "shipment":
        order = data["items"][0]
        parts = [order["store"], "#" + order["order"], order["status"].replace("_", " ")]
        if "arrival" in order:
            parts.append("Expected " + date.fromisoformat(order["arrival"]).isoformat())
        lines = [" · ".join(parts)]
        if "tracking" in order:
            lines.append("   " + order["tracking"])
    else:
        lines = _products(data)
    if not lines:
        return None
    if "title" in data:
        lines.insert(0, data["title"])
    if "source" in data:
        lines.append("Source: " + data["source"])
    return "\n".join(lines)
