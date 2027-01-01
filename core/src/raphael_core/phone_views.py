from . import phone_lines
from .agent import phone_questions

COMPUTER_CARDS = {
    "connectors": "brains.signinFirst", "connection_proposals": "conn.form.type", "secrets": "vault.title",
    "pairings": "phone.pair", "templates": "cards.waiting", "computers": "members.panelTab.computer", "pages": "page.kind",
}
ACTIVITY = {
    "thinking": "work.thinking", "working": "agent.working", "searching": "agent.tool.webSearch",
    "computer": "members.panelTab.computer", "blocked": "members.waitingShort", "waiting": "agent.queued",
    "error": "agent.taskFailed", "done": "status.groupDone",
}
BUILTIN_TITLES = {
    "search_flights": "forms.flights", "search_hotels": "forms.hotels", "read_offers": "forms.products",
    "weather": "agent.tool.weather", "map": "agent.tool.map", "stock_quote": "forms.stock",
    "finance_card": "forms.finance", "sports_scores": "forms.scores", "show_items": "forms.showItems",
    "show_trip": "forms.showTrip", "web_search": "agent.tool.webSearch", "local_time": "agent.tool.time",
    "find_tools": "agent.tool.findTools", "ask_member": "agent.tool.askMember",
}
COMMAND_TITLES = {
    "open": "agent.cmd.open", "volume_up": "agent.cmd.volumeUp", "volume_down": "agent.cmd.volumeDown",
    "volume_mute": "agent.cmd.volumeMute", "media_play_pause": "agent.cmd.playPause",
    "media_next": "agent.cmd.next", "media_previous": "agent.cmd.previous", "lock_screen": "agent.cmd.lock",
    "copy_text": "agent.cmd.copy",
}
COMPUTER_TITLES = {
    "apps": "agent.computer.apps", "look": "agent.computer.look", "open": "agent.computer.open",
    "focus": "agent.computer.focus", "click": "agent.computer.click", "type": "agent.computer.type",
    "keys": "agent.computer.keys", "scroll": "agent.computer.scroll",
}
REASONS = {
    "password": "agent.reason.password", "handoff": "agent.reason.handoff",
    "refused_app": "agent.reason.refused_app", "interrupted": "agent.reason.interrupted",
    "forbidden": "agent.reason.forbidden", "bad_arguments": "agent.reason.bad_arguments",
    "auth_expired": "agent.reason.auth", "permission_denied": "agent.reason.denied",
    "tool_broken": "agent.reason.protocol", "unknown": "agent.reason.error", "auth": "agent.reason.auth",
    "missing_secret": "agent.reason.missing_secret", "denied": "agent.reason.denied", "declined": "cards.denied",
    "timeout": "agent.reason.timeout", "network": "agent.reason.network",
    "cli_stopped": "agent.reason.cliStopped", "not_found": "agent.reason.not_found",
    "unreadable": "agent.reason.unreadable", "blocked": "agent.reason.blocked",
    "approval_required": "agent.reason.approval_required", "descriptor_changed": "agent.reason.approval_required",
    "memory_refused": "agent.reason.memory_refused", "secret_store": "agent.reason.secret_store",
    "url_not_seen": "agent.reason.url_not_seen", "gone": "agent.reason.gone",
    "tool_error": "agent.reason.tool_error", "computer_fault": "agent.reason.computer_fault",
    "plan_excluded": "agent.reason.plan_excluded", "allowance_spent": "agent.reason.allowance_spent",
    "protocol": "agent.reason.protocol", "cancelled": "agent.reason.cancelled",
    "not_made": "agent.reason.not_made", "credits": "agent.reason.credits", "budget": "agent.reason.budget",
    "no_key": "agent.reason.no_key", "error": "agent.reason.error",
}
UNFINISHED_CAUSES = {
    "closed": "agent.unfinished.closed", "connection": "agent.unfinished.connection",
    "service": "agent.unfinished.service",
}
TASK_ENDS = {
    "limit": "agent.taskLimit", "failed": "agent.taskFailed", "interrupted": "agent.taskInterrupted",
}


def pick(item, fields):
    return {name: item[name] for name in fields.split() if name in item}


def title(key, **params):
    return {"title_key": key, "params": params}


def desktop(key, **params):
    return {**title(key, **params), "open_computer": True}


def members_view(result):
    return {"members": [member_view(row) for row in result["members"]],
            "groups": [pick(group, "id name position") for group in result["groups"]]}


def member_view(member):
    view = pick(member, "id name avatar avatar_rev role blurb pinned hidden chief group_id position preview last_at unread unread_kind "
                        "waiting activity main_conversation_id unread_from")
    if "unread_threads" in member:
        view["unread_threads"] = [pick(row, "conversation_id from kind") for row in member["unread_threads"]]
    if key := ACTIVITY.get(member.get("activity")):
        view.update(title(key))
    return view


def step_view(step, gate):
    kind, tool, server = step["kind"], step.get("tool"), step.get("server")
    if step["outcome"] == "cancelled" or (kind == "model" and step["outcome"] == "ok"):
        return None
    if server == "Raphael" and tool == "next_step":
        return None
    if step["outcome"] == "ok" and ((server == "Raphael" and tool == "find_tools") or (kind == "computer" and tool in ("apps", "look"))):
        return None
    if kind == "model":
        key = "agent.stepThinking"
    elif not tool:
        key = "agent.stepUnknown"
    elif kind == "command":
        key = COMMAND_TITLES.get(tool, "agent.cmd.other")
    elif kind == "computer":
        key = COMPUTER_TITLES.get(tool, "agent.computer.other")
    elif server == "media" and tool in ("image_generate", "video_generate", "text_to_speech"):
        key = {"image_generate": "media.image", "video_generate": "media.video", "text_to_speech": "speech.output"}[tool]
    elif server and server != "Raphael":
        access = gate.call_kind(server, tool) if gate else None
        key = "agent.tool.read" if access == "read" else "agent.tool.write" if access else "work.appUse"
    else:
        key = BUILTIN_TITLES.get(tool, "agent.working")
    view = pick(step, "kind tool server outcome ms at_ms")
    params = {"p0": server} if key in ("agent.tool.read", "agent.tool.write", "work.appUse") else {}
    view.update(title(key, **params))
    if step["outcome"] != "ok":
        reason = step.get("reason")
        key = REASONS.get(reason, REASONS.get(step["outcome"], "agent.reason.error"))
        if reason in ("bad_url", "blocked_address", "redirects", "unsupported_type"):
            key = "missing.urlRead"
        if reason in ("encrypted", "bad_pdf", "no_text"):
            key = "missing." + reason
        if kind == "computer" and reason == "denied":
            key = "agent.reason.notAllowed"
        view["reason_key"] = key
    return view


def message_view(item, route=None):
    message = pick(item, "kind seq at_ms after_turn_id")
    kind = item["kind"]
    if kind == "thinking":
        return message if item["text"].strip() else None
    if kind in ("reply", "progress"):
        return {**message, "text": item["text"]}
    if data := phone_lines.record(item):
        if kind == "media":
            if isinstance(data.get("attachment"), dict):
                return {**message, "attachment": pick(data["attachment"], "id size mime name")}
            if data.get("type") in ("link", "image", "video", "pdf") and str(data.get("url")).startswith(("https://", "http://")):
                return {**message, "media": pick(data, "type url title site description")}
        if kind == "event":
            event = data.get("type")
            if event == "task_card":
                return {**message, event: pick(data, "task_id conversation_id state title text")}
            if event == "proposal_card":
                return {**message, event: pick(data, "proposal_id title reason")}
            if event == "context_compacted" and route == "compact":
                return {**message, **title("event.compactNothing" if data.get("nothing") else "event.compacted")}
            if event == "computer_woke" and (notice := phone_lines.name(data.get("text"))):
                return {**message, "notice": notice}
            if event == "next_step":
                choices, question = data.get("options"), data.get("question")
                if (isinstance(question, str) and isinstance(choices, list) and 1 <= len(choices) <= 2
                        and all(isinstance(value, str) for value in choices) and not phone_questions.contains_secret((question, choices))):
                    return {**message, "next_step": pick(data, "question options")}
            if event == "meeting" and (type(data.get("room_id")) is not int or data["room_id"] < 1):
                return None
            keys = {"job_set": "members.jobSetNotice", "renamed": "members.renamedNotice", "meeting": "rooms.meetingOpened",
                    "skill_learned": "skills.updatedNotice" if data.get("action") == "updated" else "skills.learnedNotice"}
            if event in ("calendar", "routine") and data.get("action") in ("created", "deleted", "updated"):
                keys[event] = f"event.{event}.{data['action']}"
            if isinstance(event, str) and event in keys and (name := phone_lines.name(data.get("name"))):
                return {**message, **title(keys[event], p0=name)}
    return {**message, **desktop("agent.fileGone")} if kind == "media" else None


def failure_view(turn):
    if not (failure := turn.get("failure")):
        return {}
    key = UNFINISHED_CAUSES.get(turn.get("unfinished_cause"), "agent.taskFailed")
    return {"failure": {"kind": failure["kind"], **title(key), "reason_key": REASONS.get(failure["kind"], "agent.reason.error")}}


def owner_view(item):
    if not phone_questions.OWNER_KINDS.get(item["kind"]) or phone_questions.contains_secret(
            [item.get(key) for key in ("question", "subtitle", "options", "descriptions")]):
        return desktop("brains.signinFirst" if item["kind"] == "connect_app" else "cards.waiting")
    view = pick(item, "id turn_id task_id member_id kind question options descriptions multiple free_text subtitle skip state "
                      "created_at_ms after_turn_id after_message_seq")
    if item.get("result"):
        view["result"] = pick(item["result"], "state answer skipped")
        if item["result"].get("by") == "message":
            view["result"]["by"] = "message"
    return view


DRAFT_ERRORS = ("no_sender", "invalid_recipient", "cc_unsupported", "empty", "forbidden", "descriptor_changed", "outcome_unknown")


def draft_view(item):
    if (item.get("mode") != "card" or item.get("offer") or item.get("kind") not in ("email", "slack")
            or phone_questions.contains_secret([item.get(key) for key in ("subject", "body", "to", "cc")])):
        return desktop("mail.title")
    view = pick(item, "kind id state version digest to cc subject body author_name")
    view["from"] = pick(item["from"], "key name")
    if item.get("error"):
        view["error"] = item["error"] if item["error"] in DRAFT_ERRORS else "other"
    return view


def waiting_permissions(app):
    result = {}
    background = app.background
    if background._paused:
        for item in background.waiting_questions():
            paused = background._paused[item["task_id"]]
            if card := phone_questions.background_card(item, paused, background._gate):
                result.setdefault(paused.pending.turn_id, {})[item["id"]] = card
    for pending in app.agent._confirmations.open_now():
        card = app.agent._confirmation_cards.get(pending.id)
        if card and card.context_only and card.state == "pending":
            view = phone_questions.permission_view(card.view(), pending)
            result.setdefault(card.turn_id, {})[card.id] = closed_permission(card.view()) if view.get("open_computer") else view
    return result


def page_reference(card):
    return {"page": pick(card, "id rev kind")} if card.get("source") == "html" else {}


def computer_card(kind, key, card):
    view = desktop(key)
    if kind == "pages":
        view.update(page_reference(card))
        if label := phone_lines.name(card.get("title")):
            view["report" if card.get("kind") == "report" else "title"] = label
    if kind == "pairings":
        platform = card.get("platform")
        if platform in ("telegram", "slack", "discord"):
            return desktop("cards.pairTitle", p0=platform.title())
    if kind in ("templates", "connectors", "connection_proposals", "secrets"):
        fields = card.get("fields") if kind == "connection_proposals" else card
        label = phone_lines.name(fields.get("name")) if isinstance(fields, dict) else ""
        state = card.get("state")
        if kind == "secrets" and (state == "pending" or state == "failed" and card.get("error") != "gone"):
            if card.get("platform") and label:
                return desktop("cards.botTitle", p0=label)
            if card.get("key"):
                return desktop("cards.keyTitle")
            if label:
                return desktop("cards.connect", p0=label)
        if (kind == "connectors" and label and state in ("pending", "failed", "cancelled")
                and card.get("needs") in ("key", "own_app", "own_server", "own_google")):
            return desktop("cards.connect", p0=label)
        if label:
            view["title"] = label
    return view


def page_cards(turn):
    return [computer_card("pages", COMPUTER_CARDS["pages"], card) for card in turn.get("pages", ())]


def computer_cards(turn):
    for kind, key in COMPUTER_CARDS.items():
        delayed = kind in ("pairings", "templates", "connection_proposals", "pages")
        for card in turn.get(kind, ()):
            if kind == "computers" and (turn.get("scope") == "room" or card.get("state") != "control"):
                continue
            view = computer_card(kind, key, card)
            if kind == "secrets" and (secret := phone_lines.secret(card)):
                view["secret"] = secret
            yield view, delayed or kind == "connectors" and card.get("suggested")
    for card in (turn.get("task") or {}).get("routine_permissions", ()):
        if card.get("state") in ("pending", "expired") or card.get("explain") or card.get("save_failed"):
            yield desktop("members.routineLine"), False


def closed_permission(card):
    state = card.get("state")
    view = {**desktop("cards.waiting"), "kind": "permission",
            "state": state if state in ("allowed", "always", "denied", "expired") else "pending"}
    facts = card.get("facts")
    if isinstance(facts, dict) and (area := facts.get("area")) in (
            "computer", "files", "members", "groups", "changes", "tasks", "skills", "routines",
            "settings", "connections", "payments", "web"):
        view["area"] = area
    return view


def exchange_view(turn, live):
    view = phone_lines.receipt(turn)
    if not view.get("exchange"):
        return view
    questions = [{**desktop("cards.waiting"), "kind": q["kind"], "state": q["state"]}
                 for q in turn.get("owner_questions", ()) if q.get("kind") in ("ask_owner", "show_page")
                 and q.get("state") in ("answered", "asked", "cancelled") and (q.get("result") or {}).get("by") != "message"]
    cards = [q for q in questions if q["state"] != "asked"]
    held = phone_lines.cards_held(turn)
    for card, delayed in computer_cards(turn):
        if not (held and delayed) and card["title_key"] != "page.kind":
            cards.append(card)
    review = (turn.get("review") or {}).get("id")
    for item in turn.get("permissions", ()):
        if item.get("state") == "pending" and item.get("id") != review or (
                item.get("state") in ("allowed", "always", "denied", "expired") and item.get("after_seq") is not None):
            cards.append(closed_permission(item))
    cards.extend(card for card in live.values() if card.get("open_computer"))
    if not held:
        cards.extend({**desktop("mail.title"), "kind": row["kind"]} for row in turn.get("drafts", ())
                     if row.get("mode") == "card" and row.get("kind") in ("email", "slack"))
        cards.extend({**desktop("page.kind"), **page_reference(card)} for card in turn.get("pages", ()))
    cards.extend(q for q in questions if q["state"] == "asked")
    if cards:
        view["cards"] = cards
    return view


def turn_view(turn, gate=None, pending=lambda _: None, waiting=None):
    live = (waiting or {}).get(turn["id"], {})
    if turn.get("scope") == "exchange":
        return exchange_view(turn, live)
    result = pick(turn, "id member_id session_id conversation_id created_at_ms question status source "
                        "route quote peer_id steering queue_seq read_id version versions unfinished_cause")
    result.update(phone_lines.line_views(turn))
    if phone_lines.delegated(turn.get("route"), turn.get("peer_id"), turn.get("member_id")):
        if result.pop("question", "").strip():
            result["exchange"] = phone_lines.exchange(turn)
    if turn["status"] != "confirm":
        result["text"] = turn["text"]
    for key in ("reactions", "member_reactions"):
        if turn.get(key):
            result[key] = turn[key]
    result["attachments"] = [pick(item, "id size mime name") for item in turn["attachments"]]
    sent = phone_lines.sent_messages(turn)
    result["messages"] = [view for item in sent if (view := message_view(item, turn.get("route")))]
    phone_lines.position(turn, sent, result)
    result["steps"] = [view for step in turn.get("steps", []) if (view := step_view(step, gate))]
    if turn.get("failure"):
        result.update(failure_view(turn), text="")
    if task := turn.get("task"):
        result["task"] = pick(task, "id state progress progress_at_ms member_id member_name")
        if task.get("state") in TASK_ENDS:
            result["task"].update(title(TASK_ENDS[task["state"]]))
    held = turn.get("scope") != "room" and phone_lines.cards_held(turn)
    if phone_lines.waiting_at_card(turn) and turn.get("status") == "running":
        result["waiting_at_card"] = True
    cards = list(computer_cards(turn))
    deferred = {}
    for field, project in (("drafts", draft_view), ("owner_questions", owner_view),
                           ("permissions", lambda card: phone_questions.permission_view(card, pending(card.get("id"))))):
        for card in turn.get(field, []):
            if field == "drafts" and (card.get("mode") != "card" or turn.get("scope") == "room" and card.get("kind") == "slack"):
                continue
            if field == "owner_questions" and not phone_lines.shows_question(turn, card):
                continue
            if field == "permissions" and card.get("id") and (card["id"] in live or card["id"] == (turn.get("review") or {}).get("id")):
                continue
            view = project(card)
            if view is None:
                continue
            if view.get("open_computer"):
                if field == "permissions":
                    view = closed_permission(card)
                if field == "drafts" and card.get("kind") in ("email", "slack"):
                    view["kind"] = card["kind"]
                cards.append((view, field == "drafts"))
                if field == "drafts" and card.get("offer") and card.get("state") == "draft":
                    offer = card["offer"]
                    label = phone_lines.name(offer.get("name")) if isinstance(offer, dict) else ""
                    cards.append((desktop("mail.handover", p0=label) if label else desktop("cards.waiting"), True))
            else:
                destination = deferred if held and field == "drafts" else result
                destination.setdefault(field, []).append(view)
    for card in live.values():
        if card.get("open_computer"):
            cards.append((card, False))
        else:
            result.setdefault("permissions", []).append(card)
    visible = [card for card, delayed in cards if not held or not delayed]
    if visible:
        result["cards"] = visible
    if len(visible) < len(cards):
        deferred["cards"] = [card for card, _ in cards]
    if deferred:
        result["deferred"] = deferred
    return result
