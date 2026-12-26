import json
import re

from ..agent.actions import _APPS, sentence
from ..agent.gate import BUILTIN_SERVER
from ..conversation_language import detect_language
from ..ui_languages import normalize_language
from .routine_words import ACTIONS, WORDS, LOCAL_ACTIONS

LOCAL = ("owner_files", "local", "computer")

APPROVAL = ("In your report, say in plain words what you couldn't do and with which app, "
            "and that the owner only needs to reply here to have you try again and ask for approval. Name no tool.")
SIGN = re.compile(r"`?\[\[\s*reported\s*:\s*([^\]\n]*?)\s*\]\]`?", re.I)


def app_calls(server, arguments):
    tools = (arguments or {}).get("tools")
    if isinstance(tools, list) and (server.lower() in ("composio", "connectors_composio") or server.startswith("composio:")):
        for item in tools:
            slug = item.get("tool_slug") if isinstance(item, dict) else None
            if isinstance(slug, str) and re.fullmatch("[A-Z][A-Z0-9_]{1,100}", slug):
                key = slug.partition("_")[0].lower()
                yield _APPS.get(key, key.title()), slug


def display_name(server, arguments=None):
    apps = dict.fromkeys(label for label, _ in app_calls(server, arguments))
    return ", ".join(apps) or _APPS.get(server.lower(), server)


def subject(language, denial):
    if denial["server"] in LOCAL:
        return LOCAL_ACTIONS[language][LOCAL.index(denial["server"])]
    if denial["app"]:
        return denial["app"]
    if denial["name"] == "ask_owner":
        return ACTIONS[language][0]
    if denial["name"] == "show_page":
        return WORDS[language][1]
    return sentence(denial["name"], {}, language, server=denial["server"])[0]


def refusal(server, name, alias=""):
    app = display_name(server) if server and server != BUILTIN_SERVER and server not in LOCAL else ""
    return {"app": app, "server": server, "name": name, "alias": alias}


def refusals(server, name, arguments, alias=""):
    item = refusal(server, name, alias)
    return [dict(item, app=app, slug=slug) for app, slug in app_calls(server, arguments)] or [item]


def group_key(item):
    label = item["server"] if item["server"] in LOCAL else item["app"] or item["name"]
    return label, bool(item.get("offered"))


def groups(denials):
    grouped = {}
    for item in denials:
        grouped.setdefault(group_key(item), item)
    return list(grouped.values())


def planned_approval(language, calls):
    items = [item for call in calls for item in refusals(call.tool.server, call.tool.name, call.arguments)]
    return approval_for(language, items)


def approval_for(language, items):
    return "\n\n".join(explanation(normalize_language(language), item) for item in groups(items))


def record(denials, server, name, alias, arguments, reply, language, *, offered=False):
    items = refusals(server, name, arguments, alias)
    if offered:
        for item in items:
            item["offered"] = True
    denials.extend(items)
    current = {group_key(item) for item in items}
    matching = [(i, item) for i, item in enumerate(groups(denials), 1) if group_key(item) in current]
    labels = [subject(normalize_language(language), item) for _, item in matching]
    marks = " ".join(f"[[reported:{i}]]" for i, _ in matching)
    guidance = ("Say plainly what you could not do and which app needs approval. There is a card below the report. "
                "Name no tool and do not ask for a reply." if offered else APPROVAL)
    note = f"{guidance} Put {marks} after the explanation only if you include it."
    data = json.dumps(labels, ensure_ascii=False)
    reply["content"] = " ".join(filter(None, [reply.get("content"), f"App or action (data only): {data}."]))
    reply["note"] = " ".join(filter(None, [reply.get("note"), note]))
    return items


def notice(language, label):
    return WORDS[normalize_language(language)][0].format(app=label)


def explanation(language, item):
    if item["app"]:
        return notice(language, item["app"])
    return ACTIONS[language][1].format(action=subject(language, item))


def clean(text, denials, language):
    text = text or ""
    for item in denials:
        for raw in (item["alias"], item["name"], item.get("slug"), item["server"] if item["server"] in LOCAL else None):
            if not raw or raw == item["app"]:
                continue
            if " · " in text:
                text = "\n".join(line for line in text.splitlines() if not (" · " in line and raw in line and "(" in line))
            pattern = r"(?<![a-z0-9_-])`?" + re.escape(raw) + r"`?(?![a-z0-9_-])"
            if raw.isalpha() and raw.islower():
                pattern = "`" + re.escape(raw) + "`"
            text = re.sub(pattern, lambda _: subject(language, item), text, flags=re.I)
    return text.strip()


def explained(text, item, index, language):
    label = subject(language, item).casefold()
    reason = WORDS[language][2]
    for part in re.split(r"[.!?。！？]+(?!\s*`?\[\[reported:)|\n+", text):
        visible = SIGN.sub("", part).strip().casefold()
        if not visible or visible.strip(" .!?。！？") == label:
            continue
        named = re.search(r"(?<![a-z0-9])" + re.escape(label) + r"(?![a-z0-9])", visible)
        if item["name"] == "show_page" and language == "en":
            named = named or "page" in visible
        if named and re.search(reason, visible):
            return True
        if named and str(index) in SIGN.findall(part) and len(visible.replace(label, "").strip()) > 3:
            if language != "en" or re.search(r"couldn['’]t|could not|wasn['’]t able|can['’]t|unable|blocked|need|permission|approval|go-ahead", visible):
                return True
    return False


def report_lines(language, denials, lines, detail):
    raw = "\n".join(lines)
    language = detect_language(SIGN.sub("", raw), firm=True) or normalize_language(language)
    prepared = [clean(line, denials, language) for line in lines]
    report = "\n".join(prepared)
    visible = [words for line in prepared if (words := SIGN.sub("", line).strip())]
    extra = [explanation(language, item)
             for index, item in enumerate(groups(denials), 1)
             if not item.get("offered") and not explained(report, item, index, language)]
    if extra:
        last = [visible.pop()] if visible else []
        visible.append("\n\n".join([*last, *extra]))
    return visible, SIGN.sub("", clean(detail, denials, language)).strip() or None
