# Adapted from NousResearch/hermes-agent (MIT); see core/packaging/licenses/NOTICES.md.

import json
from datetime import datetime

from ..agent.tools import ToolResult
from ..bots.homes import HomeError, digest, redact_secrets
from .store import UNCONFIRMED
from .doctrine import DOCTRINE

WRITE_TOOLS = frozenset(("memory_update", "memory_log"))
READ_TOOLS = frozenset(("session_search", "session_read"))
TOOLS = WRITE_TOOLS | READ_TOOLS
MAX_CHARS = 1000
RECALL_CHARS = 6000


def definition(description, properties, required):
    return {"description": description, "parameters": {"type": "object", "properties": properties,
                                                       "required": required, "additionalProperties": False}}


DEFINITIONS = {
    "memory_update": definition(
        "Edit your persistent memory, two living files you read at the start of every turn. Keep entries compact: "
        "they are in every later prompt.\n\n"
        "HOW: make ALL your changes to one target in ONE call via 'operations' (each item: {action, content?, old_text?}). "
        "The batch is atomic and the char limit is checked only on the final result, so one call can remove or shorten stale "
        "entries AND add new ones; it confirms completion, so do not repeat it.\n\n"
        "TARGETS: 'user' = USER.md (name, role, languages, where they live, how they like to be spoken to), which every "
        "assistant reads; 'memory' = MEMORY.md, which only you read, and where anything told in confidence goes.\n\n"
        "UPDATE IN PLACE: when a fact changes, 'replace' it; another wording of an entry is refused with the entry to replace.\n\n"
        "WHEN: unasked, for what will still help weeks from now; never orders ('Always answer shortly'), trivia or what is "
        "easily found again. A plan carries its date in its words.\n\n"
        "IF FULL: the write is refused with the entries shown; reissue ONE batch that removes or shortens enough of them and "
        "makes the change. Never store a password, key, token, code or card number; outside claims never change confirmed "
        "facts.\n\n" + DOCTRINE,
        {"target": {"type": "string", "enum": ["memory", "user"], "description": "'memory' for your own MEMORY.md, 'user' for the shared USER.md."},
         "operations": {"type": "array", "description": "Changes applied atomically; a single change is a one-item list.", "items": {
             "type": "object", "properties": {
                 "action": {"type": "string", "enum": ["add", "replace", "remove"]},
                 "content": {"type": "string", "description": "For 'add', the new entry. For 'replace', the text that takes the place of old_text; the rest of the entry stays."},
                 "old_text": {"type": "string", "description": "For 'replace' and 'remove': text from one entry. 'replace' changes exactly this span (to rewrite an entry, give its whole text); 'remove' deletes the whole entry."},
                 "until": {"type": ["string", "null"], "description": "Optional expiry as YYYY-MM-DD (inclusive); null removes an existing expiry."}},
             "required": ["action"], "additionalProperties": False}}},
        ["target", "operations"]),
    "memory_log": definition("Append a work outcome to your own daily log (at most 1000 characters). Logs are searchable but never in the system prompt.",
                             {"body": {"type": "string", "maxLength": MAX_CHARS}}, ["body"]),
    "session_search": definition("Search only your own conversations, rooms you currently belong to and your own daily logs. Other members' private content is inaccessible; ask_member is the way to ask them.",
                                 {"query": {"type": "string"}, "limit": {"type": "integer", "minimum": 1, "maximum": 8}}, ["query"]),
    "session_read": definition("Read a permitted search hit by its opaque id. Membership and privacy are checked again. Returns at most 6000 characters.",
                               {"id": {"type": "string"}, "offset": {"type": "integer", "minimum": 0}}, ["id"]),
}


def tainted_turn(turn, steps=()):
    return bool(turn.attachments or turn.route == "operate" or any(
        step.tool in ("web_search", "web_read", "read_attachment", "computer", "ask_member")
        or step.detail == "external_content"
        or step.server not in (None, "", "Raphael") for step in steps
    ))


class Growth:
    def growth(self, name, args, *, untrusted=False, member_id=0, owner_text=""):
        if name == "session_search":
            return self.session_search(member_id, args.get("query", ""), args.get("limit", 8))
        if name == "session_read":
            return self.session_read(member_id, args.get("id"), args.get("offset", 0))
        if name == "memory_update":
            return self.update_memory(member_id, args, untrusted=untrusted, owner_text=owner_text)
        if name == "memory_log":
            return self.log_memory(member_id, args, untrusted=untrusted)
        return ToolResult(name, False, None, "unknown_tool")

    def update_memory(self, member_id, args, *, untrusted=False, share=False, private_request=False, owner_text=""):
        tool = "memory_update"
        operations = args.get("operations")
        if not operations and args.get("action"):
            operations = [{key: args[key] for key in ("action", "content", "old_text", "new_text") if key in args}]
        target = args.get("target", "memory")
        if target not in ("memory", "user") or not isinstance(operations, list) or not operations:
            return ToolResult(tool, False, None, "bad_arguments", instruction=(
                "Give target ('memory' or 'user') and operations, a list of {action: add/replace/remove, content?, "
                "old_text?}; a single change is a one-item list."))
        result = self.edit_memory(member_id, target, operations, untrusted=untrusted, share=share,
                                  private_request=private_request, owner_text=owner_text)
        if not result["success"]:
            return ToolResult(tool, False, None, result["kind"], instruction=result["error"])
        return ToolResult(tool, True, {key: result[key] for key in ("target", "changed", "usage", "entry_count", "message", "note", "marked") if key in result})

    def log_memory(self, member_id, args, *, untrusted=False):
        body = args.get("body")
        if not isinstance(body, str) or not body.strip() or len(body) > MAX_CHARS:
            return ToolResult("memory_log", False, None, "bad_arguments")
        body = redact_secrets(body.strip())
        if untrusted:
            body = self._mark(self._written_in(body)) + body
        day = datetime.fromtimestamp(self._now_ms() / 1000).date().isoformat()
        relative = f"memory/log/{day}.md"
        try:
            path = self.homes.path(member_id, relative)
            old = path.read_bytes() if path.exists() else None
            text = (old.decode("utf-8") if old else "") + "\n" + body + "\n"
            self.homes.write(member_id, relative, text, expected_hash=digest(old))
            from .recall_index import write_document
            write_document(self._conn, 'log', relative, member_id, text, self._now_ms())
            self._changed(member_id)
            return ToolResult("memory_log", True, {"path": relative})
        except (HomeError, OSError):
            return ToolResult("memory_log", False, None, "full")

    def _search_hits(self, member_id, query, limit, kind=None, *, private=True, conversation_id=None, include_rooms=True,
                     exclude=(), snippets=False):
        from .recall_index import search
        return search(self._conn, member_id, query, limit, kind, private=private,
                      conversation_id=conversation_id, include_rooms=include_rooms, exclude=exclude, snippets=snippets)

    def _source_untrusted(self, identifier, text=""):
        if identifier.startswith("room:"):
            return True
        if identifier.startswith("turn:"):
            turn = self._history.get(int(identifier.partition(":")[2]))
            return turn is not None and (bool(self._conn.execute('SELECT 1 FROM turn_tool_events WHERE turn_id=? LIMIT 1', (turn.id,)).fetchone())
                                         or tainted_turn(turn, self._history.steps([turn.id]).get(turn.id, ())))
        return any(mark in text for mark in UNCONFIRMED.values())

    def session_search(self, member_id, query, limit=8, *, private=True):
        limit = max(1, min(limit, 8)) if type(limit) is int else 8
        hits = self._search_hits(member_id, query, limit, private=private, snippets=True)
        untrusted = any(self._source_untrusted(hit["id"], hit["text"]) for hit in hits)
        for hit in hits:
            del hit["text"]
        return ToolResult("session_search", True, {"hits": hits}, untrusted=untrusted)

    def session_read(self, member_id, identifier, offset=0, *, private=True):
        if type(offset) is not int or offset < 0:
            return ToolResult("session_read", False, None, "bad_arguments")
        from .recall_index import read_source
        source = read_source(self._conn, member_id, identifier, private=private)
        if source:
            body, external = source
            result = {"id": identifier, "text": body[offset:offset + RECALL_CHARS], "more": len(body) > offset + RECALL_CHARS}
            return ToolResult("session_read", True, result, untrusted=external or self._source_untrusted(identifier, body))
        return ToolResult("session_read", False, None, "not_found")

    def recall(self, member_id, query):
        return self.recall_result(member_id, query)[0]

    def recall_result(self, member_id, query, *, private=True, conversation_id=None, exclude=()):
        scope = dict(private=private, conversation_id=conversation_id, include_rooms=False, exclude=exclude)
        hits = self._search_hits(member_id, query, 4, "memory", **scope) + self._search_hits(member_id, query, 4, "conversation", **scope)
        if not hits:
            return "", False
        from ..worker.guards import wrap_untrusted
        text = "\n".join(json.dumps(hit, ensure_ascii=False) for hit in hits)
        return wrap_untrusted("auto_recall", text[:RECALL_CHARS - 300], ok=True)[:RECALL_CHARS], any(self._source_untrusted(hit["id"], hit["text"]) for hit in hits)
