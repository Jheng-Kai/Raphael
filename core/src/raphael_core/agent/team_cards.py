import json

from ..members.draft_names import taken_name
from ..ui_words import with_ui_words
from .policy import Action, NotApproved
from .safety import asked_batch
from .team_admin import BATCH_TOOLS, proposal_operations


def edited_drafts(action, drafts, groups):
    if "drafts" not in action.args and (drafts is not None or groups is not None):
        raise NotApproved("team_admin_batch")
    if not drafts:
        return drafts
    proposed = {item["id"]: item for item in action.args["drafts"]}
    edited = []
    for item in drafts:
        key = item.get("id")
        shown = proposed.get(key, {}) if isinstance(key, str) else {}
        if item.get("model_changes") != shown.get("model_changes"):
            raise NotApproved("team_admin_batch")
        edited.append({k: v for k, v in item.items() if k in ("id", "member_id") or k not in shown or v != shown[k]})
    return edited


async def proposal(team, ask, operations=None, conflict=None):
    if operations is None:
        operations = proposal_operations([{"name": call.tool.key, "arguments": call.arguments} for call in ask.admin_pending])
    language = ask.language
    drafts, groups = await team.admin_drafts(operations, language)
    action = Action("team_admin_batch", {"operations": operations, "drafts": drafts, "groups": groups})
    text = "\n\n".join(team.admin_confirmation(op["name"], op["arguments"], language, question=False) for op in operations)
    text = asked_batch(language, ask.admin_screenings, text)
    text += with_ui_words({"en": "\n\nAllow all these changes?", "zh-TW": "\n\n允許以上所有變更嗎？", "ja": "\n\nすべての変更を許可しますか？"})[language]
    if name := conflict or taken_name(team.store, operations):
        warning = with_ui_words({
            "en": "“{name}” is already taken.",
            "zh-TW": "「{name}」已經有人用了。",
            "ja": "「{name}」はすでに使われています。",
        })[language].format(name=name)
        return action, warning + "\n\n" + text, warning
    return action, text, ""


def new_warning(history, turn_id, warning):
    from .answers import pending_replies

    saved = [m["text"] for m in history.messages([turn_id]).get(turn_id, []) if m["kind"] == "reply"]
    return bool(pending_replies(saved, [warning]))


def remember(conn, card_id, action):
    with conn:
        conn.execute(
            "UPDATE permission_cards SET message=? WHERE id=? AND tool='team_admin_batch' AND state='pending'",
            (json.dumps({"team": action.args}, ensure_ascii=False), card_id),
        )


def interrupted_operations(conn, ask):
    row = conn.execute(
        "SELECT c.message,c.digest,c.state FROM permission_cards c JOIN agent_turns t ON t.id=c.turn_id"
        " WHERE c.turn_id=? AND c.member_id=? AND c.conversation_id=? AND c.source='ask'"
        " AND c.tool='team_admin_batch' AND t.status='expired' ORDER BY c.rowid DESC LIMIT 1",
        (ask.resume_turn_id, ask.speaker.id, ask.conversation_id),
    ).fetchone()
    if not row or row["state"] != "expired":
        return None
    try:
        args = json.loads(row["message"])["team"]
        operations = args["operations"]
        if (operations and Action("team_admin_batch", args).digest == row["digest"]
                and all(op["name"] in BATCH_TOOLS for op in operations)):
            return operations
    except (KeyError, TypeError, ValueError):
        pass
    return None
