import json

import pytest

from raphael_core.answer_forms import forms_plain_text
from raphael_core.background.snapshot import take_snapshot

PHOTO = "https://images.example.test/trip.jpg"
URL = "https://example.test/details"
START = "2027-02-07T22:00:00-08:00"
END = "2027-02-09T05:00:00+08:00"
FLIGHT = {"airline": "Sky", "logo": PHOTO, "from": "SFO", "to": "TPE", "depart": START, "arrive": END,
          "stops": ["NRT"], "fare": 440, "currency": "USD", "bags": "One bag", "changes": "Allowed",
          "refund": "No refund", "fees": [{"name": "Seat", "amount": 12}], "tags": ["No change fee"], "url": URL}
HOTEL = {"name": "Bay", "stars": 4, "rating": {"value": 4.5, "scale": 5, "count": 81},
         "check_in": "2027-02-09", "check_out": "2027-02-11", "area": "Marina", "distance": "1 km from port",
         "nightly": 100, "total": 210, "currency": "USD", "photos": [PHOTO], "url": URL}
CAR = {"company": "City", "size": "Compact", "model": "Iris", "photo": PHOTO, "seats": 4, "bags": 2,
       "transmission": "Manual", "daily": 42.5, "total": 100, "currency": "USD", "pay": "counter",
       "pickup": "Pier", "opens": START, "closes": END, "phone": "+1 (202) 555-0142", "url": URL}
MOVIE = {"type": "movie", "title": "Shore", "start": START, "venue": "Plaza", "photo": PHOTO,
         "synopsis": "A trip", "cast": ["Lee", "Yu"], "director": "Kay", "runtime": 123,
         "rating": {"value": 8, "scale": 10}, "showtimes": [START, END], "url": URL}
EXAMPLES = {"flights": FLIGHT, "hotels": HOTEL, "cars": CAR, "events": MOVIE}


def fence(kind, **form):
    return "```" + kind + "\n" + json.dumps(form, ensure_ascii=False, separators=(",", ":")) + "\n```"


@pytest.mark.parametrize("kind,words", [
    ("flights", ["Sky", "SFO", "TPE", "15 h", "NRT", "USD 440", "One bag", "Allowed", "No refund", "Seat", "USD 12", "No change fee"]),
    ("hotels", ["Bay", "4.5/5", "81", "Marina", "1 km", "USD 100", "USD 210", "2027-02-11"]),
    ("cars", ["City", "Compact", "Iris", "Manual", "4 seats", "2 bags", "USD 42.5", "USD 100", "counter", "Pier", START, END, CAR["phone"]]),
    ("events", ["Shore", "Plaza", "A trip", "Lee", "Yu", "Kay", "123", "8/10", START, END]),
])
def test_travel_cards_are_ready_to_send_and_read_as_words(kind, words):
    data = {"title": "Choices", "items": [EXAMPLES[kind]], "source": "Guide"}
    card = fence(kind, **data)
    plain = forms_plain_text(card)
    assert plain.startswith("Choices\n") and plain.endswith("Source: Guide")
    assert all(word in plain for word in [*words, URL]) and PHOTO not in plain
    assert forms_plain_text(card[:-1]) == card[:-1]
    assert forms_plain_text(card[:-3].rstrip()) == plain
    from jsonschema import Draft202012Validator
    from raphael_core.agent.trip import SHOW_TRIP, show_trip
    Draft202012Validator(SHOW_TRIP["parameters"]).validate({"kind": kind, **data})
    result = show_trip({"kind": kind, **data})
    assert result.ok and result.untrusted and result.data["card_use"]
    assert result.data["card"] == card


def test_round_trips_sold_out_stays_and_non_movie_events_read_in_order():
    back = {**FLIGHT, "leg": "return", "airline": "Homebound"}
    plain = forms_plain_text(fence("flights", items=[back, FLIGHT]))
    assert plain.index("Outbound") < plain.index("Sky") < plain.index("Return") < plain.index("Homebound")
    sold = {k: v for k, v in HOTEL.items() if k not in ("nightly", "total", "currency")}
    plain = forms_plain_text(fence("hotels", items=[dict(sold, sold_out=True)]))
    assert "Sold out" in plain and "USD" not in plain
    events = [dict(type=t, title=t.title(), venue="Park", start=START, url=URL) for t in ("concert", "game")]
    plain = forms_plain_text(fence("events", items=events))
    assert "Concert" in plain and "Game" in plain and "```" not in plain


@pytest.mark.parametrize("kind,bad", [
    ("flights", {"depart": "2027-02-07T22:00"}), ("flights", {"arrive": START}),
    ("flights", {"logo": "data:image/png;base64,eA=="}), ("flights", {"currency": "US"}),
    ("flights", {"fees": [{"amount": -1, "name": "Seat"}]}), ("flights", {"tags": [""]}),
    ("flights", {"fare": True}), ("flights", {"stops": [1]}), ("flights", {"fare": "400"}),
    ("hotels", {"check_in": "2027-02-29"}), ("hotels", {"check_out": "2027-02-01"}),
    ("hotels", {"stars": 6}), ("hotels", {"photos": [PHOTO, "http://example.test/x"]}),
    ("hotels", {"rating": {"value": 5, "count": 4}}), ("hotels", {"total": -1}),
    ("cars", {"pay": "book"}), ("cars", {"phone": "+1-800;ext=55"}), ("cars", {"bags": 2.5}),
    ("cars", {"opens": "08:00"}), ("cars", {"url": "https://user@example.test"}),
    ("events", {"showtimes": [START, "12:00"]}), ("events", {"start": "2027-01-10T15:00+25:00"}),
    ("events", {"type": "game"}), ("events", {"rating": {"value": 11, "scale": 10}}),
    ("events", {"url": "javascript:alert(1)"}), ("events", {"cast": ["x"] * 21}),
])
def test_bad_travel_fields_never_make_a_card(kind, bad):
    from raphael_core.agent.trip import show_trip
    items = [EXAMPLES[kind], {**EXAMPLES[kind], **bad}]
    card = fence(kind, items=items)
    assert forms_plain_text(card) == card
    result = show_trip({"kind": kind, "items": items})
    assert not result.ok and result.error == "bad_arguments" and not result.data


def test_show_trip_rejects_unknown_keys_empty_oversized_or_nonfinite_results():
    from raphael_core.agent.trip import show_trip
    data = {"kind": "flights", "items": [FLIGHT]}
    for change in ({"kind": "map"}, {"kind": []}, {"buy": True}, {"items": []}, {"items": [FLIGHT] * 25},
                   {"items": [dict(FLIGHT, logo=PHOTO + "x" * 1700)] * 14}, {"source": " "}, {"title": "x" * 161},
                   {"items": [dict(FLIGHT, fare=float("nan"))]}, {"items": [dict(FLIGHT, book=URL)]}):
        assert not show_trip({**data, **change}).ok


def test_untrusted_source_links_and_invalid_json_never_become_trip_text():
    for source in ["http://example.test", "javascript:alert(1)", "//example.test/path", "https://"]:
        card = fence("flights", source=source, items=[FLIGHT])
        assert forms_plain_text(card) == card
    card = fence("flights", items=[dict(FLIGHT, fare=float("nan"))])
    assert forms_plain_text(card) == card


def test_trip_discovery_leaves_every_default_offer_alone():
    for interactive in (False, True):
        offer = take_snapshot(None, interactive=interactive)
        assert offer.definitions == take_snapshot(None, interactive=interactive, turned_off={"show_trip"}).definitions
        for query in (*EXAMPLES, "flight", "hotel", "car", "event", "travel", "concert", "movie", "game"):
            assert "show_trip" in [item["function"]["name"] for item in offer.find(query)[0]], query
        assert "show_trip" not in offer.refs
        assert offer.reveal("show_trip").name == "show_trip"
        assert "show_trip" not in offer.listed()


def test_a_local_return_flight_requires_durations_and_has_a_single_fare():
    from raphael_core.agent.trip import show_trip
    inbound = {"airline": "Moon", "from": "TPE", "to": "SFO", "depart": "2027-02-09T15:00",
               "arrive": "2027-02-10T19:00", "stops": [], "minutes": 600}
    flight = {**FLIGHT, "depart": "2027-02-07T22:00", "arrive": "2027-02-07T15:20", "minutes": 560, "inbound": inbound}
    result = show_trip({"kind": "flights", "items": [flight]})
    plain = forms_plain_text(result.data["card"])
    assert "9 h 20 min" in plain and "10 h 0 min" in plain and "Moon" in plain and plain.count("USD 440") == 1
    for bad in [{"minutes": 0}, {"minutes": 10081}, {"minutes": 1.1}, {"leg": "return"}, {"arrive": "2027-02-30T12:00"},
                {"inbound": {**inbound, "fare": 10}}, {"inbound": {k: v for k, v in inbound.items() if k != "minutes"}}]:
        assert not show_trip({"kind": "flights", "items": [{**flight, **bad}]}).ok
    del flight["minutes"]
    assert not show_trip({"kind": "flights", "items": [flight]}).ok


def test_hotel_seller_and_score_keep_the_source_scale():
    from raphael_core.agent.trip import show_trip
    rating = {"value": 8.6, "count": 40, "scale": 10}
    hotel = {**HOTEL, "seller": "Inn desk", "rating": rating}
    result = show_trip({"kind": "hotels", "items": [hotel]})
    plain = forms_plain_text(result.data["card"])
    assert "Inn desk" in plain and "8.6/10 (40)" in plain
    for bad in [{"seller": ""}, {"rating": {**rating, "scale": 9}}, {"rating": {**rating, "value": 11}}]:
        assert not show_trip({"kind": "hotels", "items": [{**hotel, **bad}]}).ok


@pytest.mark.parametrize("kind", ["flights", "hotels"])
def test_each_offer_names_its_own_seller_in_a_mixed_trip_card(kind):
    from raphael_core.agent.trip import show_trip
    items = [dict(EXAMPLES[kind], seller=seller, url=f"https://{seller}.example/trip") for seller in ("guide", "desk")]
    result = show_trip({"kind": kind, "items": items})
    assert result.ok
    words = forms_plain_text(result.data["card"])
    assert words.count("guide") == words.count("desk") == 2
    assert not show_trip({"kind": kind, "items": [dict(items[0], seller="")]}).ok
