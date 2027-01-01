import re
from urllib.parse import urlsplit

from . import phone_lines, phone_pages
from .agent.phone_questions import contains_secret
from .phone_messages import visible_member
from .protocol import RpcError, invalid_params


METHODS = {"secrets.save": "integrations.card_save", "secrets.resume": "integrations.card_resume",
           "secrets.close": "integrations.card_close", "secrets.guide": "connectors.toolkit"}
UNAVAILABLE = "unavailable secret card"


def visible(app, card):
    turn = app.agent.turn(card.turn_id)
    if (not turn or not visible_member(app, turn.member_id) or card.member_id != turn.member_id
            or card.conversation_id is not None and card.conversation_id != turn.conversation_id):
        return False
    if turn.scope == "room":
        return any(item["id"] == card.id for row in phone_pages.room_messages(app, turn.id, visible_only=True)
                   for item in row.get("turn", {}).get("secrets", ()))
    if not phone_pages.in_history(app, turn.id):
        return False
    app.agent.conversations.get(turn.conversation_id, turn.member_id)
    return turn.scope != "exchange" or "exchange" in phone_lines.receipt(app.agent._turn_views([turn])[0])


async def guide(app, name):
    if not name:
        return {}
    if name.startswith("https://"):
        url = name
    else:
        slug = re.sub("[^a-z0-9_-]", "", name.lower())
        try:
            plan = await app.call(METHODS["secrets.guide"], {"toolkit": slug})
        except RpcError:
            return {}
        url = plan.get("guide_url")
    if (not isinstance(url, str) or not url.startswith("https://") or contains_secret(url)
            or re.search(r"[\s\\\x00-\x1f]", url)):
        return {}
    try:
        parsed = urlsplit(url)
        if parsed.hostname and parsed.username is None and parsed.port != 0:
            return {"url": url}
    except ValueError:
        pass
    return {}


async def call(app, method, params):
    saving = method == "secrets.save"
    identifier = params.get("id")
    if (set(params) != ({"id", "value"} if saving else {"id"})
            or not isinstance(identifier, str) or not re.fullmatch("[a-f0-9]{16}", identifier)
            or saving and (not isinstance(params["value"], str) or not 1 <= len(params["value"]) <= 8192)):
        raise invalid_params(UNAVAILABLE)
    card = app.secret_cards.store.get(identifier)
    if not card or not visible(app, card):
        raise invalid_params(UNAVAILABLE)
    view = phone_lines.secret(card.view())
    if not view:
        raise invalid_params(UNAVAILABLE)
    if method == "secrets.guide":
        name = card.name if card.kind in ("header", "env") and card.name.startswith("https://") else view["name"]
        return await guide(app, name)
    if method == "secrets.close" and app.cards.store.get(identifier):
        raise invalid_params(UNAVAILABLE)
    try:
        result = await app.call(METHODS[method], params)
    except RpcError:
        raise invalid_params(UNAVAILABLE) from None
    if method == "secrets.close":
        return {"closed": result["closed"]}
    field = "saved" if saving else "resumed"
    return {field: result[field], "secret": phone_lines.secret(result["card"])}
