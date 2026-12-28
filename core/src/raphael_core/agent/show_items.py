import json

from ..answer_forms import forms_plain_text
from ..cards_shop import ITEM_SCHEMA, SHOP_KINDS
from .card_tools import CARD_USE
from .tools import BESIDE_CARD, ToolResult

DEFINITION = {
    "description": (
        "Show a product or compare shopping products, track deliveries (order tracking and delivery for a shipment), "
        "or offer places to choose from, such as restaurants, shops and sights, in a card using only facts you found. "
        "Give each product its store. Use HTTPS links and photos. Omit price and currency together if unknown, give an earlier price only if higher. "
        "Use a verdict only for 2–4 products. Give one shipment with an optional YYYY-MM-DD arrival. "
        "Use the map's pin labels for place names, its pin numbers for pin, and only distances from an owner-supplied point. "
        "Use opens_at only when closed. Put the returned card into the reply unchanged. Never buy or book."
    ),
    "parameters": ITEM_SCHEMA,
}


def show_items(arguments: dict) -> ToolResult:
    kind = arguments.get("kind")
    if kind in SHOP_KINDS:
        try:
            body = {k: v for k, v in arguments.items() if k != "kind"}
            source = json.dumps(body, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
            card = f"```{kind}\n{source}\n```"
            if forms_plain_text(card) != card:
                data = {"card": card, "card_use": CARD_USE + BESIDE_CARD}
                return ToolResult("show_items", True, data, untrusted=True, detail="external_content")
        except (ValueError, TypeError, RecursionError, OverflowError):
            pass
    return ToolResult("show_items", False, None, "bad_arguments",
                      instruction="Check the item fields, counts and links against the schema. Omit unknown details.")
