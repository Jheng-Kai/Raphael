import json
import re
from functools import partial

from ..agent.plugins import PluginResult
from .logins import origin


FRAME = "The field is inside an embedded frame. Saved values are typed only into the page's own fields; ask the owner to take over with request_takeover."
AMBIGUOUS = "The fields have the same name and cannot be told apart. Ask the owner to take over with request_takeover."
CHANGED = "The page or field could not be verified. Read the page again or ask the owner to take over with request_takeover."
PAYMENT = "The owner must finish payment through request_takeover. No further member action is allowed on this computer."
PAYMENT_PAGE = ("An earlier page still open in Raphael Chrome may show the filled card, so the owner must finish "
                "or close it there before you can open the browser again.")


class PaymentHolds(set):
    def __init__(self, conn):
        self.conn = conn
        rows = conn.execute("SELECT target FROM computer_payment_holds") if conn is not None else ()
        super().__init__(row[0] for row in rows)

    def add(self, key):
        if self.conn is not None:
            with self.conn:
                self.conn.execute("INSERT OR IGNORE INTO computer_payment_holds VALUES (?)", (key,))
        super().add(key)

    def discard(self, key):
        if self.conn is not None:
            with self.conn:
                self.conn.execute("DELETE FROM computer_payment_holds WHERE target=?", (key,))
        super().discard(key)


def payment_pages_gone(browser, member, filled, listing):
    if (member in browser.held or member in browser.handback or member in browser.owned_targets.values()
            or any(tab.member == member for tab in browser.tabs.values())):
        return False
    if not isinstance(listing, dict) or not isinstance(listing.get("targetInfos"), list):
        return False
    for info in listing["targetInfos"]:
        if (not isinstance(info, dict) or not isinstance(info.get("type"), str) or not info["type"]
                or not isinstance(info.get("targetId"), str) or not info["targetId"]):
            return False
        if info["type"] not in ("page", "webview", "tab"):
            continue
        target = info["targetId"]
        if filled is not None and target == filled.target:
            return False
        if target in browser.owned_targets:
            continue
        url = info.get("url")
        if info.get("openerId") or info.get("openerFrameId") or info["type"] != "page" or not isinstance(url, str):
            return False
        if filled is None and (not url or url not in ("about:blank", browser.startup_url)):
            return False
    return True


class SavedFieldRefused(ValueError):
    pass


def field_identity(row):
    if isinstance(row, dict) and "type" in row.get("actions", []) and all(
            isinstance(row.get(key), str) for key in ("frame", "role", "name")):
        return row["frame"], row["role"], row["name"]


def meanings(rows):
    return {row["ref"]: identity for row in rows
            if (identity := field_identity(row)) is not None and isinstance(row.get("ref"), str)}


def choices(logins):
    items = logins.choices() if hasattr(logins, "choices") else []
    return PluginResult(True, text=json.dumps({"entries": items}, ensure_ascii=False))


def unique_field(meaning, meanings):
    if meaning[0] != "main":
        raise SavedFieldRefused(FRAME)
    matches = [ref for ref, value in meanings.items() if value == meaning]
    if len(matches) > 1:
        raise SavedFieldRefused(AMBIGUOUS)
    if not matches:
        if any(value[1:] == meaning[1:] for value in meanings.values()):
            raise SavedFieldRefused(FRAME)
        raise SavedFieldRefused(CHANGED)
    return matches[0]


async def type_fields(meanings, fields, check_page, read, deliver, *, skip_empty):
    resolved = []
    for ref, text in fields:
        meaning = meanings[ref]
        unique_field(meaning, meanings)
        if any(previous == meaning for previous, _ in resolved):
            raise SavedFieldRefused(AMBIGUOUS)
        resolved.append((meaning, text))
    if skip_empty:
        resolved = [(meaning, text) for meaning, text in resolved if text]
    if not resolved:
        raise ValueError()
    for meaning, text in resolved:
        state, url, fresh = await read()
        ref = unique_field(meaning, fresh)
        await deliver(ref, meaning, text, url, partial(check_page, state, url))


async def fill(logins, member, args, kind, write, hold, *, failure_hint=None):
    login = kind == "login"
    if login and logins is None:
        return PluginResult(False, "login_missing", "Use request_secret with the HTTPS site, or request_takeover.")
    try:
        site = origin(args["site"])

        def load():
            if login:
                return logins.load(member, site, args["reference"])
            row, values = logins.entry(member, args["reference"], kind)
            if row["label"] != args["label"]:
                raise ValueError()
            return values

        values = load()
        refs = ({field: args[field + "_ref"] for field in ("username", "password")} if login else args["fields"])

        def check_page(state, url):
            if origin(url) != site or load() != values:
                raise ValueError()
            if kind == "card":
                amounts = re.findall(r"(?:NT\$|US\$|[$€£¥]|(?:USD|TWD|EUR|JPY)\s*)\s*\d[\d,.]*(?:\s*(?:USD|TWD|EUR|JPY))?", state)
                if args["amount"] not in (amounts or [""]):
                    raise ValueError()
                hold()

        await write([(ref, values[field]) for field, ref in refs.items()], check_page, skip_empty=not login)
        data = {"filled": True}
        if not login:
            data["owner_finishes"] = kind == "card"
        return PluginResult(True, text=json.dumps(data))
    except SavedFieldRefused as error:
        hint = str(error) if str(error) in (FRAME, AMBIGUOUS) else CHANGED
    except Exception:
        hint = failure_hint
    return PluginResult(False, "login_not_filled" if login else "entry_not_filled",
                        json.dumps({"filled": False, **({"hint": hint} if hint else {})}))
