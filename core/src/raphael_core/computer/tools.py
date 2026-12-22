from dataclasses import dataclass, field
from typing import Any

from ..agent.policy import Tier
from ..system_words import for_this_system

FAST = "fast"


@dataclass(frozen=True)
class ToolSpec:
    name: str
    description: str
    parameters: dict[str, Any]
    lanes: frozenset[str] = field(default_factory=lambda: frozenset({FAST}))
    needs_presence: bool = True

    def definition(self) -> dict[str, Any]:
        return {
            "type": "function",
            "function": {
                "name": self.name,
                "description": self.description,
                "parameters": self.parameters,
            },
        }


ACTIONS = ("click", "type", "keys", "scroll", "focus")
DIRECTIONS = ("up", "down", "left", "right")
HAND_OVER_REASONS = ("sign_in", "password", "payment", "admin", "captcha", "other")
MAX_TEXT_CHARS = 1000

_WINDOW = {"type": "integer", "description": "The window's id, from computer_apps."}

APPS = ToolSpec(
    "computer_apps",
    "List the windows of the apps open on the desktop, with their ids. Call it first, and again "
    "when a new window (a dialog) may have opened.",
    {"type": "object", "properties": {}, "additionalProperties": False},
)
OPEN = ToolSpec(
    "computer_open",
    for_this_system("Open an installed app from the Start menu by its name (for example Calculator, Excel). Then "
                    "call computer_apps to find its window."),
    {
        "type": "object",
        "properties": {"name": {"type": "string", "description": "The app's name."}},
        "required": ["name"],
        "additionalProperties": False,
    },
)
LOOK = ToolSpec(
    "computer_look",
    "Read one window: its elements with their ids, roles, names, values and states. The ids are "
    "valid until the next look at that window.",
    {
        "type": "object",
        "properties": {"window": _WINDOW},
        "required": ["window"],
        "additionalProperties": False,
    },
)
ACT = ToolSpec(
    "computer_act",
    for_this_system(
        "Do one step in a window, then see the window again. click: press, toggle, select or expand "
        "the element. type: put text into the element (or the focused field): it replaces what a one-line "
        "field holds and is added to a longer text. keys: press a key or a "
        "shortcut such as ctrl+s, tab, enter (no Windows key, no alt+tab). scroll: scroll the element. "
        "focus: give the element the keyboard focus. Set final to true when the step sends, submits, "
        "posts, publishes, deletes, buys, orders or pays — pressing Enter to send a message included."),
    {
        "type": "object",
        "properties": {
            "window": _WINDOW,
            "element": {
                "type": "integer",
                "description": "The element's id from the latest look; leave out for keys or "
                "type into the focused field.",
            },
            "action": {"type": "string", "enum": list(ACTIONS)},
            "text": {"type": "string", "description": "The text to type (type only)."},
            "keys": {"type": "string", "description": "The key or shortcut (keys only)."},
            "direction": {"type": "string", "enum": list(DIRECTIONS)},
            "final": {
                "type": "boolean",
                "description": "True when this step sends, submits, deletes, buys or pays.",
            },
        },
        "required": ["window", "action", "final"],
        "additionalProperties": False,
    },
)
HAND_OVER = ToolSpec(
    "computer_hand_over",
    "Stop: the next step is the owner's to do (signing in, a password, a payment, an "
    "administrator prompt, a captcha).",
    {
        "type": "object",
        "properties": {"reason": {"type": "string", "enum": list(HAND_OVER_REASONS)}},
        "required": ["reason"],
        "additionalProperties": False,
    },
)

TOOLS = (APPS, OPEN, LOOK, ACT, HAND_OVER)
PRESENCE_TOOLS = frozenset(spec.name for spec in TOOLS if spec.needs_presence)

USE_APP = "computer_use_app"
ACT_FINAL = "computer_act_final"
GATE_TIERS = {
    APPS.name: Tier.T0,
    LOOK.name: Tier.T0,
    HAND_OVER.name: Tier.T0,
    OPEN.name: Tier.T1,
    ACT.name: Tier.T1,
    ACT_FINAL: Tier.T2,
    USE_APP: Tier.T2,
}


def definitions() -> list[dict[str, Any]]:
    return [spec.definition() for spec in TOOLS]
