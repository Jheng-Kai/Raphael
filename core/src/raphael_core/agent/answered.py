import json

from ..messaging.words import compose
from .persona import phrase
from .side_place import lane_sql


def answered_through(history, turn, view, payload):
    questions = view.get("owner_questions", [])
    placeholder = None
    if turn.route == "delegate" and turn.text:
        language = json.loads(payload or "{}").get("language", "en")
        if turn.text == phrase(language, "handoff") or any(turn.text == question.get("question") for question in questions):
            placeholder = compose(turn.prefix, turn.text, None)
    through = history.answer_through(turn.id, placeholder=placeholder)
    if view.get("member_reactions") or view.get("drafts") or view["pages"] or view.get("templates"):
        through = max(through, turn.id)
    for question in questions:
        if (question["kind"] == "ask_owner" and question["state"] == "answered"
                and question["result"].get("by_member") is None):
            through = max(through, question.get("after_turn_id", turn.id))
    return through


def left_unanswered(conn, turn, through):
    where, args = lane_sql(turn.lane, "i")
    return conn.execute(
        "SELECT i.*,t.session_id FROM agent_inbox i JOIN agent_turns t ON t.id=i.turn_id"
        f" WHERE t.scope=? AND {where}"
        " AND ((i.turn_id=? AND i.state IN ('started','terminal') AND ?=0 AND t.source!='side')"
        " OR (i.steered_into=? AND i.outcome='steered' AND t.route='owner_input'"
        " AND COALESCE(json_extract(i.payload_json,'$.read_id'),t.id)>?))"
        " ORDER BY json_extract(i.payload_json,'$.read_id'), i.seq",
        (turn.scope, *args, turn.id, through, turn.id, through),
    ).fetchall()
