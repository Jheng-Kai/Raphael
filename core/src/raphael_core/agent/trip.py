import json

from ..answer_forms import _read
from ..cards_travel import TRAVEL_DEFS, TRAVEL_ITEMS, WORDS
from .card_tools import CARD_USE
from .tools import BESIDE_CARD, ToolResult

SHOW_TRIP = {
    "description": (
        "One travel or event card for flights, hotels, rental cars or events (movies, concerts, games). "
        "Mix sites. Found facts, HTTPS, each flight or hotel seller. "
        "Local times need offsets unless minutes given. [] if nonstop, inbound on one fare, fees in fare currency. "
        "Nightly and total unless sold out. Both car desk times or neither. Concert or game tickets. Movie details and showtimes. "
        "Send unchanged. No purchases."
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
