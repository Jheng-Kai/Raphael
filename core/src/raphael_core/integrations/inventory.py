import logging
import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass

from .icons import MAX_ENCODED_ICON

logger = logging.getLogger(__name__)
ICON_IMAGE = re.compile(r"data:image/(?:png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}")

READY = "ready"
DUPLICATE = "duplicate"
DISABLED = "disabled"
NO_TOOLS = "no_tools"
NEEDS_SIGN_IN = "needs_sign_in"
NEEDS_SECRET = "needs_secret"
ERROR = "error"
UNCHECKED = "unchecked"
UNKNOWN = "unknown"

COMPLETE = "complete"
PARTIAL = "partial"

_PRIORITY = {"google": 0, "composio": 1}


def app_state(*, enabled: bool, status: str, error: str | None, tools: int, waiting: bool = False) -> str:
    if not enabled:
        return DISABLED
    if error == "auth" or waiting:
        return NEEDS_SIGN_IN
    if error == "missing_secret":
        return NEEDS_SECRET
    if error or status == "error":
        return ERROR
    if status == "unchecked":
        return UNCHECKED
    return READY if tools > 0 else NO_TOOLS


def unreadable(identifier: str, name: str, enabled: bool = False) -> dict:
    return {"id": identifier, "name": name, "enabled": enabled, "status": UNCHECKED, "error": None, "tools": 0,
            "state": UNKNOWN, "services": [], "source": None}


def mark_duplicates(entries: list[dict]) -> list[dict]:
    claimed: set[str] = set()
    order = sorted(range(len(entries)), key=lambda i: (_PRIORITY.get(entries[i].get("source"), 2), i))
    for index in order:
        entry = entries[index]
        if entry["state"] != READY:
            continue
        services = set(entry.get("services") or ())
        if services and services <= claimed:
            entry["state"] = DUPLICATE
        else:
            claimed |= services
    return entries


def summarize(entries: list[Mapping]) -> tuple[str, int | None]:
    if any(entry.get("state") == UNKNOWN for entry in entries):
        return PARTIAL, None
    return COMPLETE, sum(1 for entry in entries if entry.get("state") == READY)


def legacy_state(app: Mapping) -> str:
    status = app.get("status", UNKNOWN)
    return (NEEDS_SIGN_IN if app.get("error") == "auth" else NEEDS_SECRET if app.get("error") == "missing_secret"
            else status)


def public_app(app: Mapping, *, reasons: bool = False) -> dict:
    state = app["state"] if "state" in app else legacy_state(app)
    icon = app.get("icon_image")
    has_icon = (isinstance(icon, str) and len(icon) - icon.find(",") - 1 <= MAX_ENCODED_ICON
                and ICON_IMAGE.fullmatch(icon))
    return {"id": app["id"], "name": app["name"], "enabled": bool(app["enabled"]), "state": state,
            "tools": app["tools"] if type(app.get("tools")) is int else 0, "connected": state == READY,
            **({"error": app["error"]} if reasons and state == ERROR and isinstance(app.get("error"), str) else {}),
            **({"last_used_at": app["last_used_at"]} if type(app.get("last_used_at")) is int else {}),
            **({"plugin": app["plugin"][:100]} if isinstance(app.get("plugin"), str) else {}),
            **({"logo": app["logo"][:500]} if isinstance(app.get("logo"), str) and app["logo"].startswith("https://") else {}),
            **({"icon_image": icon} if has_icon else {}),
            **({"aliases": list(app["services"])} if app.get("services") else {})}


@dataclass(frozen=True)
class Inventory:
    state: str
    count: int | None
    apps: list[dict]

    def wire(self) -> dict:
        return {"state": self.state, "count": self.count, "apps": self.apps}


def read_inventory(read: Callable[[], list[dict]], *, reasons: bool = False) -> Inventory:
    try:
        apps = [public_app(entry, reasons=reasons) for entry in read()]
    except Exception as exc:
        logger.warning("Could not list the connections: %s", type(exc).__name__)
        return Inventory("unknown", None, [])
    state, count = summarize(apps)
    return Inventory(state, count, apps)
