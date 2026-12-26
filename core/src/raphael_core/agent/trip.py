import json

from ..answer_forms import _read
from ..cards_travel import TRAVEL_DEFS, TRAVEL_ITEMS, WORDS
from .card_tools import CARD_USE
from .tools import BESIDE_CARD, ToolResult

SHOW_TRIP = {
    "description": (
        "Show travel and event results for flights, hotels, rental cars, movies, concerts or games. "
        "Only use found facts and HTTPS images and links. No buying or booking. "
        "Choose one kind. Schemas follow the listed kinds. Give local times with offsets unless a flight gives minutes. Use inbound for a return on one fare. "
        "For each flight, give the airline and stop airports, [] for nonstop. Fees use the fare currency. "
        "Give hotel nightly and total prices with currency unless sold out. Include both car desk times or neither. "
        "Events can link to concert or game tickets. Only a movie has film details, runtime in minutes and showtimes. "
        "Omit unknown optional fields. "
        "Put the returned card in the reply unchanged."
    ),
    "parameters": {
        "$defs": TRAVEL_DEFS,
        "type": "object",
        "properties": {
            "kind": {"type": "string", "enum": list(TRAVEL_ITEMS)},
            "items": {"type": "array", "minItems": 1, "maxItems": 24, "items": {"anyOf": list(TRAVEL_ITEMS.values())}},
            "title": WORDS, "source": WORDS,
        },
        "required": ["kind", "items"],
        "additionalProperties": False,
    },
}


def show_trip(arguments: dict) -> ToolResult:
    kind = arguments.get("kind")
    if isinstance(kind, str) and kind in TRAVEL_ITEMS:
        form = {key: value for key, value in arguments.items() if key != "kind"}
        try:
            source = json.dumps(form, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
            if _read(kind, source) is not None:
                data = {"card": f"```{kind}\n{source}\n```", "card_use": CARD_USE + BESIDE_CARD}
                return ToolResult("show_trip", True, data, untrusted=True, detail="external_content")
        except (ValueError, TypeError, RecursionError, OverflowError):
            pass
    return ToolResult("show_trip", False, None, "bad_arguments",
                      instruction="Check the fields for this kind, local times with offsets and HTTPS links. Use fewer results if needed.")
