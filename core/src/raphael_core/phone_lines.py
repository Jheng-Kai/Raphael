import json
import re

from .agent.phone_questions import contains_secret


def command_count(page):
    return {"running_commands": len(commands)} if (commands := page.get("commands")) else {}


def integers(item, fields):
    return {key: item[key] for key in fields.split() if type(item.get(key)) is int}


def name(value):
    if not isinstance(value, str) or not value.strip() or len(value) > 256 or contains_secret(value):
        return ""
    return "" if any(c in value for c in ("/", "\\", "\n", "\r", "\x00")) else value.strip()


def secret(card):
    from .connectors.secret_cards import MOVES
    from .messaging.cards import LINKS

    if not isinstance(card.get("id"), str) or not re.fullmatch("[a-f0-9]{16}", card["id"]) or card.get("state") not in MOVES:
        return {}
    kind = next((key for key in ("key", "login", "composio") if card.get(key)), "bot" if card.get("platform") else "service")
    label = name(card.get("name"))
    result = dict(id=card["id"], kind=kind, state=card["state"], resumed=card.get("resumed") is True)
    if kind == "login":
        from .computer.logins import origin
        site = card.get("name")
        if not isinstance(site, str) or not re.fullmatch(r"https://[a-z0-9.-]+", site) or not name(site.removeprefix("https://")):
            return {}
        try:
            if origin(site) != site:
                return {}
        except ValueError:
            return {}
        label = site
    elif kind == "key":
        result["purpose"] = name(card.get("purpose"))
    elif kind == "bot":
        platform = card["platform"]
        if platform not in LINKS:
            return {}
        result.update(platform=platform, link=LINKS[platform])
    elif kind == "service":
        result["label"] = name(card.get("secret"))
    result["name"] = label
    if card.get("error") in ("invalid", "vault", "gone", "offline", "key_refused"):
        result["error"] = card["error"]
    return result


def named(item, field, numbers):
    view = integers(item, numbers)
    if shown := name(item.get(field)):
        view[field] = shown
    return view


def waiting_at_card(turn):
    return (any(card.get("state") == "pending" for card in turn.get("permissions", ()))
            or any(card.get("state") in ("pending", "failed") for card in turn.get("secrets", ()))
            or any(not card.get("suggested") and card.get("state") in ("pending", "authorizing") for card in turn.get("connectors", ()))
            or any(card.get("state") == "control" for card in turn.get("computers", ()))
            or any(card.get("state") == "asked" for card in turn.get("owner_questions", ())))


def cards_held(turn):
    task = (turn.get("task") or {}).get("state")
    return (turn["status"] == "queued" or
            (turn["status"] == "running" or task in ("running", "queued")) and task != "waiting" and not waiting_at_card(turn))


def delegated(route, peer_id, member_id):
    return route in ("worker", "delegate") and peer_id is not None and peer_id != member_id


def exchange(turn):
    answer = any(m["kind"] == "reply" and m["text"].strip() for m in turn["messages"]) or bool(turn["text"].strip())
    waiting = turn["status"] == "confirm" or waiting_at_card(turn)
    running = not waiting and (turn["status"] in ("running", "queued") or (turn.get("task") or {}).get("state") in ("running", "queued"))
    note = turn["route"] in ("note", "note_read")
    state = "done" if note else "waiting" if waiting else "running" if running else "done" if answer else "failed"
    result = dict(state=state, count=int(bool(turn["question"].strip())) + int(not note and state == "done" and answer))
    if not running:
        end = turn["messages"][-1].get("at_ms") if turn["messages"] else turn["created_at_ms"]
        if type(end) is int:
            result["finished_at_ms"] = end
    return result


def receipt(turn):
    view = integers(turn, "id member_id peer_id conversation_id created_at_ms read_id")
    view["scope"] = "exchange"
    view["source"] = turn["source"] if turn["source"] in ("member", "side", "main") else "member"
    view["route"] = turn["route"] if turn["route"] in ("note", "note_read") else "exchange"
    view["status"] = turn["status"] if turn["status"] in ("queued", "running", "confirm", "done", "error", "cancelled") else "done"
    if turn["question"].strip() or turn["status"] not in ("running", "confirm") and (turn.get("detail") or turn["text"]).strip():
        view["exchange"] = exchange(turn)
    if any(turn.get(field) for field in ("permissions", "secrets", "connectors", "computers")):
        view["separate"] = True
    return view


def task_state(item):
    state = item.get("state")
    return state if state in ("queued", "running", "waiting", "withheld", "done", "interrupted", "cancelled") else "failed"


def handoff(item):
    view = named(item, "member_name", "task_id work_turn_id member_id from_member_id waiting_owner "
                 "created_at_ms started_at_ms finished_at_ms")
    view["state"] = task_state(item)
    if item.get("inform_only") is True:
        view["inform_only"] = True
    delivered = any(row.get("kind") == "artifact" and row.get("uri") for row in item.get("evidence", ()))
    answer = not item.get("inform_only") and view["state"] == "done" and (delivered or (item.get("result") or "").strip())
    view["count"] = int(bool((item.get("request") or "").strip())) + int(bool(answer))
    return view


def record(item):
    try:
        value = json.loads(item["text"])
        return value if isinstance(value, dict) else {}
    except (TypeError, ValueError):
        return {}


def delegates(turn):
    tasks = [dict(named(item, "name", "task_id member_id created_at_ms waiting_owner"), state=task_state(item))
             for item in turn.get("delegates", ())]
    native = {}
    ended = turn["status"] not in ("confirm", "running") and (turn.get("task") or {}).get("state") not in ("running", "waiting", "queued")
    for item in sorted((m for m in turn["messages"] if m["kind"] == "event" and '"subagent"' in m["text"]), key=lambda m: m["seq"]):
        data = record(item)
        key, state = data.get("key"), data.get("state")
        if (data.get("type") != "subagent" or not isinstance(key, str) or not key or not name(data.get("name"))
                or state not in ("running", "done", "failed", "interrupted")):
            continue
        view = native.setdefault(key, {"created_at_ms": item["at_ms"]})
        view.update(name=name(data["name"]), state="interrupted" if ended and state == "running" else state)
    return sorted([*tasks, *native.values()], key=lambda task: task.get("created_at_ms", 0))


RENAMED = re.compile(r"^(?:\u5df2\u91cd\u65b0\u547d\u540d\u70ba |Renamed to |\u540d\u524d\u3092\u5909\u66f4\uff1a)")
SETTLED = re.compile(r"^(?:\u5df2\u5efa\u7acb|\u5df2\u66f4\u65b0|\u5df2\u5957\u7528\uff1a|Created |Updated |Applied: )"
                     r"|(?:\u3092\u4f5c\u6210\u3057\u307e\u3057\u305f|\u3092\u66f4\u65b0\u3057\u307e\u3057\u305f)$")


def settled_change(turn):
    text, detail = turn["text"].strip(), (turn.get("detail") or "").strip()
    if turn["status"] != "done" or not detail or text == detail:
        return {}
    if RENAMED.match(text) and (label := name(RENAMED.sub("", text))):
        return {"notice": {"title_key": "members.renamedNotice", "params": {"p0": label}}}
    return {"settled": True} if SETTLED.search(text) else {}


def line_views(turn):
    result = settled_change(turn)
    if turn.get("setup"):
        result["setup"] = True
    if routine := turn.get("routine"):
        result["routine"] = integers(routine, "id")
    if step := turn.get("task_step"):
        result["task_step"] = named(step, "member_name", "task_id conversation_id member_id")
    if turn.get("source") == "connector":
        apps = turn.get("resumed_app_names") or turn.get("resumed_apps", ())
        for field, values in (("resumed_apps", apps), ("resumed_secrets", turn.get("resumed_secrets", ()))):
            if names := [label for value in values if (label := name(value))]:
                result[field] = names
    if turn.get("scope") != "room":
        if handed := [named(item, "holder_name", "holder_id") for item in turn.get("drafts", ()) if item.get("mode") == "handed"]:
            result["forwarded"] = handed
        if hands := [handoff(item) for item in turn.get("handoffs", ()) if item.get("own_work") is not True]:
            result["handoffs"] = hands
        if tasks := delegates(turn):
            result["delegates"] = tasks
    return result


def sent_messages(turn):
    messages = turn["messages"]
    drafts, replaced, last = {}, set(), -1
    for item in messages:
        if item["kind"] == "reply" and item["text"].strip():
            last = max(last, item.get("seq", -1))
        if item["kind"] != "media":
            continue
        media = record(item)
        file = media.get("attachment")
        if media.get("draft") is True and isinstance(file, dict) and isinstance(file.get("id"), str):
            drafts[item["seq"]] = file["id"]
            if isinstance(media.get("replaces"), list):
                replaced.update(key for key in media["replaces"] if isinstance(key, str))
    if turn.get("unfinished_cause") and turn["status"] == "error":
        messages = [item for item in messages if not (item["kind"] == "reply" and item.get("seq") == last
                                                       and item["text"].strip() == turn["text"].strip())]
    if not drafts:
        return messages
    running = turn["status"] in ("running", "queued", "confirm")
    return [item for item in messages if item["seq"] not in drafts or
            (drafts[item["seq"]] not in replaced and (not running or item["seq"] < last))]


def position(turn, sent, view):
    if turn.get("scope") == "room":
        return
    shown = {row.get("seq") for row in view["messages"]}
    last = turn["id"]
    inline = set()
    for line in sent:
        arrival = line.get("after_turn_id")
        if line.get("seq") in shown or type(arrival) is not int or arrival <= turn["id"]:
            continue
        last = max(last, arrival)
        if line["kind"] == "event" and record(line).get("type") in (
                "job_set", "renamed", "meeting", "skill_learned", "computer_woke", "context_compacted"):
            inline.add(arrival)
    if last > turn["id"]:
        view["last_after_turn_id"] = last
    if inline:
        view["inline_after_turn_ids"] = sorted(inline)
    if not turn.get("question", "").strip() and not turn["text"].strip() and (
            (turn.get("detail") or "").strip() or any(row["text"].strip() for row in sent) or
            any(turn.get(field) for field in ("steps", "handoffs", "computers", "permissions", "drafts"))):
        view["thread_anchor"] = True


def shows_question(turn, item):
    if item["kind"] in ("ask_owner", "show_page"):
        return True
    return item.get("state") == "asked" and not any(
        other.get("id") == item.get("card_id") for field in ("secrets", "connectors", "drafts", "connection_proposals")
        for other in turn.get(field, ()))
