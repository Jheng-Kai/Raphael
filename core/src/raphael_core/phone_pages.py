import base64
import json
from pathlib import Path

from .agent.history import hidden_sql
from .agent.pages import Pages, is_report, phone_file
from .members.rooms import listed
from .phone_files import side_turns
from .phone_views import pick
from .protocol import RpcError, invalid_params
from .slime_ids import current_avatar

COLOURS = json.loads(Path(__file__).with_name("slime_colours.json").read_text(encoding="utf-8"))
RANGE = 8 * 1024 * 1024
RAPHAEL_AVATAR = "slime:blue-plain"
IN_HISTORY = ("(t.scope='private' AND t.source NOT IN ('panel','side') OR t.scope='exchange' AND t.peer_id IS NOT NULL "
              "AND t.source<>'panel' AND (t.source<>'side' OR t.peer_id=t.member_id))")


def in_history(app, turn_id):
    return app._conn.execute(
        f"SELECT 1 FROM agent_turns t WHERE t.id=? AND NOT {hidden_sql('t')} AND {IN_HISTORY}", (turn_id,)).fetchone() is not None


def room_messages(app, turn_id, *, visible_only=False):
    rows = app._conn.execute(
        "SELECT m.* FROM room_messages m JOIN rooms r ON r.id=m.room_id "
        "JOIN room_threads h ON h.room_id=r.id AND h.id=m.thread_id JOIN agent_turns t ON t.id=m.turn_id "
        f"WHERE m.turn_id=? AND NOT {hidden_sql('t')} AND (?=0 OR r.hidden=0)", (turn_id, visible_only)).fetchall()
    for row in rows:
        message = app.rooms._message(row)
        if listed(message):
            yield message


def in_room(app, turn_id):
    return any(room_messages(app, turn_id))


def in_side_chat(app, turn_id, params):
    return "chat_id" in params and any(turn.id == turn_id for _, turn in side_turns(app, params))


def seen(app, params):
    page = app.agent.pages.of(params)
    turn_id = page["turn_id"]
    if page["source"] != "html" or not (
            in_history(app, turn_id) or in_room(app, turn_id) or in_side_chat(app, turn_id, params)):
        raise invalid_params("unavailable page")
    return page


def colour(member_id, avatar):
    colours = COLOURS["colors"]
    spare = [value for name, value in colours.items() if name != "charcoal"]
    default = spare[abs(member_id) % len(spare)]
    avatar = current_avatar(avatar or "")
    if not avatar.startswith("slime:"):
        return default
    first, separator, rest = avatar[6:].partition(":")
    if first in COLOURS["characters"]:
        return COLOURS["characters"][first]
    if separator:
        return colours.get(rest.partition(":")[0], default)
    return colours.get(COLOURS["old"].get(first), default)


def named(value):
    if isinstance(value, dict):
        if type(value.get("member_id")) is int:
            yield value["member_id"]
        value = value.values()
    elif not isinstance(value, list):
        return
    for item in value:
        yield from named(item)


async def people(app, report):
    members = {row["id"]: row for row in (await app.call("members.list", {}))["members"]}
    return [{"id": member_id, "name": members[member_id]["name"],
             "colour": colour(member_id, RAPHAEL_AVATAR if member_id == 0 else members[member_id].get("avatar"))}
            for member_id in dict.fromkeys(named(report)) if member_id in members]


async def read(app, params):
    page = seen(app, params)
    theme = Pages.theme(params)
    head = pick(page, "title rev")
    if is_report(page):
        report = page["tool_input"]["report"]
        return {"kind": "report", **head, "report": report, "people": await people(app, report)}
    data = phone_file(page, theme, app.agent.pages.store.state(page["id"])).encode("utf-8")
    offset, length = params.get("offset", 0), params.get("length", RANGE)
    if type(offset) is not int or not 0 <= offset <= len(data) or type(length) is not int or length <= 0:
        raise invalid_params("invalid page range")
    part = data[offset:offset + min(length, RANGE)]
    return {"kind": "page", **head, "size": len(data), "offset": offset, "mime": "text/html",
            "data": base64.b64encode(part).decode("ascii")}


async def keep_state(app, params):
    page = seen(app, params)
    if is_report(page):
        raise invalid_params("unavailable page")
    try:
        return await app.call("pages.state", {"id": page["id"], "state": params.get("state")})
    except RpcError:
        raise invalid_params("unavailable page state") from None
