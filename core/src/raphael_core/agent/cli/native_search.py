import json
import os
import re

from ...services.hub import SEARCH_REDIRECT
from ...services.web import SNIPPET_CHARS, TITLE_CHARS

HOOK = "raphael-search"
REFUSAL = "Use the raphael web_search tool for this search."
SHOWN_RESULTS = 40
STORED_CHARS = 24_000
_ASKED = 'Web search results for query: "{}"'
_LINKS = re.compile(r"\s*Links: (?=\[)")
_MORE_LINKS = re.compile(r"\s*\nLinks: (?=\[)")
_SOURCES = re.compile(r"^Sources:[ \t]*$", re.M)
_SOURCE = re.compile(r"^\[\d+\] \[(.*)\]\((" + re.escape(SEARCH_REDIRECT) + r"\S+)\)$", re.M)


def _pages(items):
    pages = {}
    for item in items:
        if not isinstance(item, dict) or not isinstance(url := item.get("url"), str):
            continue
        if not url.lower().startswith(("http://", "https://")) or url in pages:
            continue
        title, snippet = item.get("title"), item.get("snippet")
        pages[url] = {"title": " ".join(title.split())[:TITLE_CHARS] if isinstance(title, str) else "", "url": url,
                      "snippet": " ".join(snippet.split())[:SNIPPET_CHARS] if isinstance(snippet, str) else ""}
        if len(pages) == SHOWN_RESULTS:
            break
    return fitting(list(pages.values()))


def _stored(text):
    return len(json.dumps(text, ensure_ascii=False))


def _cut(text, room):
    if _stored(text) - 2 <= room:
        return text
    used = 0
    for at, letter in enumerate(text):
        used += _stored(letter) - 2
        if used > room:
            return text[:at]
    return text


def fitting(pages):
    kept, used = [], 0
    for page in pages:
        size = _stored({**page, "snippet": ""}) + 2
        if used + size <= STORED_CHARS:
            kept.append(page)
            used += size
    room = (STORED_CHARS - used) // len(kept) if kept else 0
    return [{**page, "snippet": _cut(page["snippet"], room)} for page in kept]


def claude_pages(content, query=""):
    if isinstance(content, list):
        content = "\n".join(part.get("text", "") for part in content if isinstance(part, dict) and part.get("type") == "text")
    content = content.removeprefix(_ASKED.format(query)) if isinstance(content, str) else ""
    found, links = [], _LINKS.match(content)
    while links:
        try:
            items, end = json.JSONDecoder().raw_decode(content, links.end())
        except (ValueError, RecursionError):
            break
        found.extend(items if isinstance(items, list) else [])
        links = _MORE_LINKS.match(content, end)
    return _pages(found)


def codex_search(item):
    action = item.get("action") if isinstance(item.get("action"), dict) else {}
    kind = str(action.get("type") or "search").replace("_", "").lower()
    if kind == "search":
        queries = action.get("queries") if isinstance(action.get("queries"), list) else []
        query = action.get("query") or item.get("query") or next((text for text in queries if isinstance(text, str) and text), "")
        return {"query": str(query), "results": _pages(item.get("results") or [])}
    if kind == "openpage" and isinstance(action.get("url"), str):
        return {"url": action["url"], "results": []}
    return None


def antigravity_pages(text):
    listed = _SOURCES.split(text)[1:] if isinstance(text, str) else []
    return _pages({"title": title, "url": url} for title, url in _SOURCE.findall(listed[-1] if listed else ""))


def antigravity_hooks(config, *, native):
    path, answer = config / "hooks.json", config / "search-refusal.json"
    if native:
        path.unlink(missing_ok=True)
        return
    answer.write_text(json.dumps({"decision": "deny", "reason": REFUSAL}), encoding="utf-8")
    command = f'type "{answer}"' if os.name == "nt" else f'cat "{answer}"'
    path.write_text(json.dumps({HOOK: {"PreToolUse": [{"matcher": "search_web", "hooks": [
        {"type": "command", "command": command, "timeout": 10}]}]}}), encoding="utf-8")
