import json

from .agent import phone_questions

COMPUTER_CARDS = {
    "connectors": "brains.signinFirst", "secrets": "vault.title", "pairings": "phone.pair",
    "templates": "cards.waiting", "connection_proposals": "conn.form.type", "computers": "members.panelTab.computer",
    "review": "cards.waiting", "pages": "page.kind", "handoffs": "work.colleague", "delegates": "work.colleague",
    "routine": "members.routineLine", "task_step": "composer.block.tasks", "resumed_apps": "cards.connected",
    "resumed_secrets": "vault.title", "resumed_computers": "members.panelTab.computer",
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


def desktop(key):
    return {**title(key), "open_computer": True}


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
    if kind in ("reply", "progress", "thinking"):
        return {**message, "text": item["text"]}
    try:
        data = json.loads(item["text"])
    except (ValueError, TypeError):
        data = None
    if isinstance(data, dict):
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
            if event == "computer_woke":
                return {**message, **title("work.computer")}
            keys = {"job_set": "members.jobSetNotice", "renamed": "members.renamedNotice", "meeting": "rooms.meetingOpened",
                    "skill_learned": "skills.updatedNotice" if data.get("action") == "updated" else "skills.learnedNotice"}
            if event in ("calendar", "routine") and data.get("action") in ("created", "deleted", "updated"):
                keys[event] = f"event.{event}.{data['action']}"
            if isinstance(event, str) and event in keys:
                return {**message, **title(keys[event], p0=data.get("name", ""))}
    return {**message, **desktop("agent.fileGone")} if kind == "media" else None


def owner_view(item):
    if not phone_questions.OWNER_KINDS.get(item["kind"]) or phone_questions.contains_secret(
            [item.get(key) for key in ("question", "subtitle", "options", "descriptions")]):
        return desktop("brains.signinFirst" if item["kind"] == "connect_app" else "cards.waiting")
    view = pick(item, "id turn_id task_id member_id kind question options descriptions multiple free_text subtitle skip state "
                      "created_at_ms after_turn_id after_message_seq")
    if item.get("result"):
        view["result"] = pick(item["result"], "state answer skipped")
    return view


def draft_view(item):
    if (item.get("mode") != "card" or item.get("offer") or item.get("kind") not in ("email", "slack")
            or phone_questions.contains_secret([item.get(key) for key in ("subject", "body", "to", "cc")])):
        return desktop("mail.title")
    view = pick(item, "kind id state version digest to cc subject body author_name")
    view["from"] = pick(item["from"], "key name")
    return view


def waiting_permissions(app):
    result = {}
    background = app.background
    if background._paused:
        for item in background.waiting_questions():
            paused = background._paused[item["task_id"]]
            if card := phone_questions.background_card(item, paused, background._gate):
                result.setdefault(paused.pending.turn_id, {})[item["id"]] = card
    return result


def turn_view(turn, gate=None, pending=lambda _: None, waiting=None):
    result = pick(turn, "id member_id session_id conversation_id created_at_ms question status source "
                        "route quote peer_id steering queue_seq read_id version versions unfinished_cause")
    if turn["status"] != "confirm":
        result["text"] = turn["text"]
    for key in ("reactions", "member_reactions"):
        if turn.get(key):
            result[key] = turn[key]
    result["attachments"] = [pick(item, "id size mime name") for item in turn["attachments"]]
    result["messages"] = [view for item in turn["messages"] if (view := message_view(item, turn.get("route")))]
    result["steps"] = [view for step in turn.get("steps", []) if (view := step_view(step, gate))]
    if failure := turn.get("failure"):
        key = UNFINISHED_CAUSES.get(turn.get("unfinished_cause"), "agent.taskFailed")
        result["failure"] = {"kind": failure["kind"], **title(key),
                             "reason_key": REASONS.get(failure["kind"], "agent.reason.error")}
        result["text"] = ""
    if task := turn.get("task"):
        result["task"] = pick(task, "id state progress progress_at_ms member_id member_name")
        if task.get("state") in TASK_ENDS:
            result["task"].update(title(TASK_ENDS[task["state"]]))
    live = (waiting or {}).get(turn["id"], {})
    cards = [desktop(key) for kind, key in COMPUTER_CARDS.items() if turn.get(kind)]
    if turn.get("task", {}) and turn["task"].get("routine_permissions"):
        cards.append(desktop("members.routineLine"))
    for field, project in (("drafts", draft_view), ("owner_questions", owner_view),
                           ("permissions", lambda card: phone_questions.permission_view(card, pending(card.get("id"))))):
        for card in turn.get(field, []):
            if field == "owner_questions" and card.get("kind") == "ask_owner" and (card.get("result") or {}).get("by") == "message":
                continue
            if field == "permissions" and card.get("id") in live:
                continue
            view = project(card)
            if view is None:
                continue
            if view.get("open_computer"):
                cards.append(view)
            else:
                result.setdefault(field, []).append(view)
    if live:
        result.setdefault("permissions", []).extend(live.values())
    if cards:
        result["cards"] = cards
    return result
