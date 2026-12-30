import json

from raphael_core.answer_forms import forms_plain_text


BAG = {"title": "Linen bag", "price": 30, "currency": "USD", "store": "Loom", "url": "https://example.org/bag"}
PHOTO = "https://example.org/photo.jpg"


def fence(kind, data):
    return f"```{kind}\n{json.dumps(data, ensure_ascii=False, separators=(',', ':'))}\n```"


def card_words(kind, **body):
    from jsonschema import Draft202012Validator
    from raphael_core.agent.show_items import DEFINITION, show_items
    arguments = {"kind": kind, **body}
    Draft202012Validator(DEFINITION["parameters"]).validate(arguments)
    result = show_items(arguments)
    assert result.ok and result.untrusted and result.data["card_use"]
    card = result.data["card"]
    assert card == fence(kind, body)
    words = forms_plain_text(card)
    assert "```" not in words and PHOTO not in words
    return words


def rejected(kind, **body):
    from raphael_core.agent.show_items import show_items
    result = show_items({"kind": kind, **body})
    assert not result.ok and result.error == "bad_arguments" and result.data is None
    card = fence(kind, body)
    assert forms_plain_text(card) == card


def test_show_items_offers_one_object_and_rejects_fields_from_other_kinds():
    from raphael_core.agent.show_items import DEFINITION
    parameters = DEFINITION["parameters"]
    assert parameters["type"] == "object"
    assert not {"oneOf", "anyOf", "allOf"} & parameters.keys()
    assert set(parameters["properties"]["kind"]["enum"]) == {"products", "shipment", "places"}
    assert set(parameters["required"]) == {"kind", "items"}
    assert parameters["additionalProperties"] is False

    order = {"store": "Loom", "order": "A-123", "status": "ordered"}
    place = {"name": "Fern", "address": "Pine Street", "category": "Cafe"}
    rejected("products", items=[order])
    rejected("shipment", items=[place])
    rejected("places", items=[BAG])
    rejected("products", items=[BAG, place])
    rejected("shipment", items=[order], similar=[BAG])
    rejected("places", items=[place], pairs=[BAG])
    rejected("places", items=[place], verdict="Best value")


def test_products_keep_deals_options_and_related_rows_in_words():
    bag = dict(BAG, photo=PHOTO, old_price=40, rating={"value": 4.5, "count": 18},
               sizes=["S", "M", "L"], colours=["Blue"], about="Wash by hand")
    words = card_words("products", title="Bags", items=[bag], similar=[dict(BAG, sold_out=True)],
                       pairs=[BAG], source="Catalogue")
    for part in ["Bags", "Linen bag", "USD 30", "USD 40", "25% off", "4.5/5 (18)", "Loom", "Sold out",
                 "S, M, L", "Blue", "Wash by hand", "Similar", "Pairs well with", BAG["url"], "Catalogue"]:
        assert part in words
    assert "Best value" in card_words("products", items=[bag, BAG], verdict="Best value")
    assert card_words("products", items=[BAG] * 12).count("Linen bag") == 12
    for patch in [{"price": True}, {"price": -1}, {"price": "10"}, {"currency": "$"}, {"old_price": 29},
                  {"rating": {"value": 4}}, {"rating": {"value": 6, "count": 4}},
                  {"rating": {"value": 0, "count": 1.5}}, {"photo": "data:image/svg+xml,x"},
                  {"url": "https://user:pass@example.org"}, {"url": "https:///"}, {"buy": True},
                  {"sizes": ["X"] * 25}, {"about": "x" * 161}, {"colours": [None]}, {"sold_out": 1}]:
        rejected("products", items=[{**BAG, **patch}])
    for items in [[], [BAG] * 13, [dict(BAG, url=PHOTO + "x" * 1950)] * 12]:
        rejected("products", items=items)
    rejected("products", items=[BAG], verdict="Only one")
    rejected("products", items=[BAG] * 5, verdict="Too many")
    rejected("products", items=[BAG], pairs=[dict(BAG, url="http://example.org")])
    rejected("products", items=[BAG], similar=[])
    rejected("products", items=[BAG], title=" ", source=" ")


def test_an_unpriced_product_has_neither_an_amount_nor_a_currency():
    bag = {k: v for k, v in BAG.items() if k not in ("price", "currency")}
    words = card_words("products", items=[bag])
    assert "Loom" in words and "USD" not in words
    for patch in ({"price": 5}, {"currency": "EUR"}, {"old_price": 6}):
        rejected("products", items=[{**bag, **patch}])


def test_shipment_keeps_one_order_and_all_delivery_states():
    order = {"store": "Loom", "order": "A-123", "arrival": "2026-12-20",
             "photos": [PHOTO], "tracking": "https://example.org/track"}
    for status in ("ordered", "shipped", "in_transit", "out_for_delivery", "delivered", "problem"):
        words = card_words("shipment", items=[dict(order, status=status)])
        assert all(part in words for part in ("Loom", "A-123", status.replace("_", " "), order["arrival"], order["tracking"]))
    order["status"] = "ordered"
    for patch in [{"order": 1}, {"arrival": "2026-02-29"}, {"tracking": "javascript:alert(1)"}, {"photos": [PHOTO] * 5},
                  {"photos": ["http://example.org/photo.png"]}, {"status": "unknown"}, {"pay": True}]:
        rejected("shipment", items=[{**order, **patch}])
    rejected("shipment", items=[order, order])
    rejected("shipment", items=[order], verdict="ok")


def test_places_match_map_pins_and_keep_the_origin_and_rating_source():
    cafe = {"name": "Fern", "address": "Pine Street", "category": "Cafe", "photo": PHOTO,
            "rating": {"value": 4.6, "count": 128, "source": "City guide"}, "price_level": 2,
            "status": "closed", "opens_at": "08:00", "phone": "+12025550123", "website": "https://example.org/fern",
            "distance": {"label": "Station", "km": 0.7}}
    places = [cafe, dict(cafe, name="Moss", status="open", pin=1)]
    del places[1]["opens_at"]
    places[0]["pin"] = 2
    words = card_words("places", items=places)
    for part in ["2. Fern", "1. Moss", "Cafe", "Pine Street", "4.6/5 (128) · City guide", "$$", "Station 0.7 km",
                 "Opens at 08:00", "Open now", "+12025550123", cafe["website"], "https://www.google.com/maps/dir/"]:
        assert part in words
    points = [{"label": name, "kind": kind, "lat": 10, "lng": 10} for name, kind in
              [("Home", "home"), ("Moss", "pin"), ("Work", "work"), ("Fern", "pin")]]
    pair = fence("places", {"items": [{"name": "Fern", "address": "Pine Street", "category": "Cafe"}]})
    map_card = fence("map", {"title": "Stops", "points": points})
    assert forms_plain_text(pair + "\n" + map_card).startswith("2. Fern")
    partial = fence("places", {"items": [{"name": name, "address": "Pine Street", "category": "Cafe"}
                                         for name in ("Fern", "Unresolved")]})
    words = forms_plain_text(map_card + "\n" + partial)
    assert "2. Fern · Cafe" in words and "\nUnresolved · Cafe" in words
    for patch in [{"phone": "tel:+1234"}, {"phone": "*123#"}, {"status": "later"}, {"status": "open"},
                  {"price_level": 5}, {"distance": {"km": 1}}, {"distance": {"label": "Home", "km": -1}},
                  {"rating": {"value": 5, "count": 1}}, {"rating": {"value": 4, "count": 1, "source": ""}},
                  {"website": "http://example.org"}, {"photo": "javascript:alert(1)"}, {"pin": 13}]:
        rejected("places", items=[{**cafe, **patch}])
    rejected("places", items=[cafe, cafe])
    rejected("places", items=[cafe] * 13)


def test_shop_cards_are_strict_bounded_and_convert_only_whole_json():
    from raphael_core.agent.show_items import show_items
    for kind in ("products", "shipment", "places"):
        assert show_items({"kind": kind, "items": []}).error == "bad_arguments"
        assert show_items({"kind": kind, "items": [None]}).error == "bad_arguments"
    for kind in (None, "map", "board", ["products"]):
        assert show_items({"kind": kind, "items": [BAG]}).error == "bad_arguments"
    for value in [float("nan"), float("inf"), 1e13]:
        rejected("products", items=[dict(BAG, price=value)])
    for source in [fence("products", {"items": [BAG]})[:-6], fence("places", {"items": [BAG]}),
                   fence("shipment", {"items": [{}]}), fence("products", {"items": [dict(BAG, title="x" * 24000)]})]:
        assert forms_plain_text(source) == source


def test_web_search_gives_a_separate_card_hint_only_until_cards_are_known():
    from raphael_core.worker.loop import ToolOutcome
    from raphael_core.worker.tool_guardrails import CARD_GUIDE, ToolGuardrails
    guards = ToolGuardrails()
    page = ToolOutcome(True, content="Untrusted results")
    assert guards.after_call("web_search", {}, page).note == CARD_GUIDE
    assert CARD_GUIDE not in page.content
    guards.restart()
    assert not guards.after_call("web_search", {"query": "elsewhere"}, page).note
    guards = ToolGuardrails()
    assert not guards.after_call("map", {}, page).note
    assert guards.after_call("web_read", {}, page).note == CARD_GUIDE
    for name in ("show_items", "show_trip", "finance_card", "stock_quote", "sports_scores",
                 "search_flights", "search_hotels", "read_offers"):
        guards = ToolGuardrails()
        guards.after_call(name, {}, page)
        assert not guards.after_call("web_search", {}, page).note
