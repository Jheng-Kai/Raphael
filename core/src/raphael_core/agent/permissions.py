import json
import logging
import re
import sqlite3
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from typing import TYPE_CHECKING

from ..clock import wall_clock_ms
from ..protocol import invalid_params
from .persona import parenthesized, phrase
from .plugins import PREVIEW_CHARS, preview
from .policy import UNATTENDED_WAIT_MS

if TYPE_CHECKING:
    from ..computer.run import ComputerRuns
    from .plugins import PluginTool

logger = logging.getLogger(__name__)

STATES = ("pending", "allowed", "always", "denied", "expired", "cancelled")
_COLUMNS = ("id, turn_id, member_id, conversation_id, source, kind, service, tool, summary, reason, digest, always,"
            " language, state, created_at_ms, expires_at_ms, message, context_only, descriptor_change, explain")

SETTLED_VALUE_CHARS = 2_000
_MESSAGE_FIELDS = ("workspace", "to", "cc", "subject", "thread", "body")
_MESSAGE_ALIASES = {
    "workspace": ("workspace", "team_id"),
    "to": ("to", "recipient_email", "channel", "channel_id", "chat_id", "user_id", "to_number"),
    "cc": ("cc",),
    "subject": ("subject",),
    "thread": ("thread_ts", "thread_id", "thread"),
    "body": ("body", "message_body", "markdown_text", "text", "message", "content", "fallback_text", "body_text"),
}


def single_composio_call(tool: "PluginTool", arguments: dict) -> tuple[str, dict] | None:
    calls = routed_calls(tool, arguments)
    return (calls[0]["tool_slug"], calls[0]["arguments"]) if calls and len(calls) == 1 else None


def routed_calls(tool, arguments):
    if tool.name != "COMPOSIO_MULTI_EXECUTE_TOOL":
        return None
    calls = arguments.get("tools")
    if not isinstance(calls, list):
        return []
    for call in calls:
        if not isinstance(call, dict):
            return []
        slug, values = call.get("tool_slug"), call.get("arguments")
        if not isinstance(slug, str) or not re.fullmatch(r"[A-Z][A-Z0-9_]+", slug) or not isinstance(values, dict):
            return []
    return calls


def refusal_key(tool, arguments: dict) -> str:
    call = single_composio_call(tool, arguments)
    return call[0] if call else tool.key


def permission_identity(tool: "PluginTool", arguments: dict, connectors: Iterable = ()) -> tuple[str, str]:
    from ..services.offer_client import SERVICES
    if tool.name in SERVICES and tool.key == tool.name:
        return SERVICES[tool.name][2], tool.name
    if tool.name != "COMPOSIO_MULTI_EXECUTE_TOOL":
        return tool.server, tool.name
    call = single_composio_call(tool, arguments)
    if call is None:
        return "", tool.name
    return routed_identity(call[0], connectors)


def routed_identity(slug, connectors):
    entries = [entry for entry in connectors if entry.kind == "composio" and entry.id.startswith("composio:")
               and slug.startswith(entry.id.removeprefix("composio:").upper() + "_")]
    if entries:
        entry = max(entries, key=lambda item: len(item.id))
        return entry.name or entry.id.removeprefix("composio:").replace("_", " ").title(), slug
    return slug.split("_")[0].title(), slug


def action_name(tool, arguments, plugins):
    if tool.name != "COMPOSIO_MULTI_EXECUTE_TOOL":
        return tool.server, tool.name
    slug = arguments["tools"][0]["tool_slug"]
    lookup = getattr(getattr(plugins, "managed", None), "execution_names", None)
    return lookup and lookup(slug) or (tool.server, slug.replace("_", " ").title())


def plugin_question(language, tool, arguments, managed, name=None, limit=PREVIEW_CHARS):
    from .offer_words import DISCLOSURE
    if tool.name in DISCLOSURE and tool.key == tool.name:
        return DISCLOSURE[tool.name][language]
    server, action = tool.server, name or tool.name
    if tool.name == "COMPOSIO_MULTI_EXECUTE_TOOL":
        calls = arguments.get("tools")
        lookup = getattr(managed, "execution_names", None) if tool.key == f"mcp:connectors_composio/{tool.name}" else None
        names = []
        for call in calls if isinstance(calls, list) else ():
            slug = call.get("tool_slug") if isinstance(call, dict) else None
            if not isinstance(slug, str) or not re.fullmatch(r"[A-Za-z0-9_.-]{1,128}", slug):
                return phrase(language, "confirm_plugin", server=server, tool=action, what="")
            pair = lookup(slug) if lookup else None
            names.append(pair or (server, slug.replace("_", " ").title()))
        if len(names) == 1:
            server, action = names[0]
        elif names:
            action = ", ".join(f"{app} · {title}" for app, title in names)
        return phrase(language, "confirm_plugin", server=server, tool=action, what="")
    return phrase(language, "confirm_plugin", server=server, tool=action, what=parenthesized(language, preview(arguments, limit)))


def shortened(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[:limit - 1] + "…"


def settled_facts(facts: dict) -> dict:
    return {**facts, **{rows: [{**row, "value": shortened(row["value"], SETTLED_VALUE_CHARS)} if "value" in row else row
                               for row in facts[rows]] for rows in ("fields", "more") if rows in facts}}


def plain_words(value: object) -> str:
    return " ".join(value.split())[:500] if isinstance(value, str) else ""


def _message_fields(value: object) -> dict[str, str] | None:
    if not isinstance(value, dict) or not isinstance(value.get("body"), str):
        return None
    return {key: value[key] for key in _MESSAGE_FIELDS if isinstance(value.get(key), str) and value[key]}


def message_preview(tool: "PluginTool", arguments: dict) -> dict[str, str] | None:
    call = single_composio_call(tool, arguments)
    if tool.name == "COMPOSIO_MULTI_EXECUTE_TOOL" and call is None:
        return None
    name, values = call if call else (tool.name, arguments)
    props = tool.schema.get("properties", {}) if isinstance(tool.schema, dict) else {}
    return message_content(name, values, None if call else props)[0]


def message_field(name: str) -> str:
    return next((key for key, aliases in _MESSAGE_ALIASES.items() if name in aliases), name)


def message_content(name, values, props=None):
    words = re.split(r"[^A-Z0-9]+", re.sub(r"([a-z])([A-Z])", r"\1_\2", name).upper())
    if (not {"SEND", "POST", "REPLY"}.intersection(words) or {"DRAFT", "DELETE", "LIST", "GET", "SETTINGS"}.intersection(words)
            or re.search(r"(?:^|_)SEND_AS(?:_|$)", name.upper())):
        return None, values
    if props is not None and not isinstance(props, dict):
        return None, values
    remaining = dict(values)

    def text(names: tuple[str, ...]) -> str:
        for key in names:
            declared = props is None or (isinstance(props.get(key), dict) and props[key].get("type") == "string")
            if declared and isinstance(values.get(key), str) and values[key]:
                remaining.pop(key, None)
                return values[key]
        return ""
    result = {key: value for key, aliases in _MESSAGE_ALIASES.items() if (value := text(aliases))}
    return (_message_fields(result), remaining) if result.get("to") and result.get("body") else (None, values)


@dataclass(frozen=True)
class PermissionCard:
    id: str
    turn_id: int
    member_id: int
    conversation_id: int | None
    source: str
    kind: str
    service: str
    tool: str
    summary: str
    reason: str
    digest: str
    always: bool
    language: str
    state: str
    created_at_ms: int
    expires_at_ms: int
    message: dict[str, str] | None = None
    context_only: bool = False
    descriptor_change: bool = False
    explain: str = ""
    save_failed: bool = False
    after_seq: int | None = None
    facts: dict | None = None

    @property
    def leaves_a_line(self) -> bool:
        return self.state not in ("pending", "cancelled") and self.after_seq is not None and bool(self.facts) and self.tool != "team_admin_batch"

    def view(self) -> dict:
        kind = ("local_access" if self.kind == "app" else "local_command") if self.tool == "local_exec" and self.kind in ("app", "step") else self.kind
        if self.descriptor_change:
            kind = "tool_descriptor"
        return {"id": self.id, "source": self.source, "kind": kind, "service": self.service, "tool": self.tool,
                "summary": self.summary, "reason": self.reason or None, "digest": self.digest, "always": self.always,
                "state": self.state, "expires_at_ms": self.expires_at_ms,
                **({"after_seq": self.after_seq} if self.after_seq is not None else {}),
                **({"facts": self.facts if self.state == "pending" else settled_facts(self.facts)} if self.facts else {}),
                **({"save_failed": True} if self.save_failed else {}),
                **({"message": dict(self.message)} if self.message else {}), **({"explain": self.explain} if self.explain else {})}


def _card(row: sqlite3.Row) -> PermissionCard:
    message = json.loads(row["message"])
    return PermissionCard(row["id"], row["turn_id"], row["member_id"], row["conversation_id"], row["source"],
                          row["kind"], row["service"], row["tool"], row["summary"], row["reason"], row["digest"],
                          bool(row["always"]), row["language"], row["state"], row["created_at_ms"], row["expires_at_ms"],
                          _message_fields(message), bool(row["context_only"]), bool(row["descriptor_change"]), row["explain"],
                          isinstance(message, dict) and message.get("save_failed") is True,
                          message.get("after_seq") if isinstance(message, dict) else None,
                          message.get("facts") if isinstance(message, dict) else None)


class PermissionCardStore:
    def __init__(self, conn: sqlite3.Connection, now_ms: Callable[[], int] = wall_clock_ms) -> None:
        self._conn, self._now_ms = conn, now_ms
        with conn:
            conn.execute("UPDATE permission_cards SET state='expired', updated_at_ms=? WHERE state='pending'", (now_ms(),))

    def open(self, *, card_id: str, turn_id: int, member_id: int, conversation_id: int | None, source: str, kind: str,
             service: str, tool: str, summary: str, reason: str, digest: str, always: bool, language: str,
             wait_ms: int, message: dict[str, str] | None = None, context_only: bool = False,
             descriptor_change: bool = False, explain: str = "", facts: dict | None = None) -> PermissionCard:
        now = self._now_ms()
        fields = _message_fields(message) or {}
        if facts:
            fields["facts"] = facts
        with self._conn:
            if position := self._conn.execute(
                    "SELECT coalesce((SELECT max(seq) FROM agent_messages WHERE turn_id=t.id), 0)"
                    " FROM agent_turns t WHERE id=? AND (source IN ('panel','side')"
                    " OR source IN ('app','connector','voice') AND scope='private')", (turn_id,)).fetchone():
                fields["after_seq"] = position[0]
            self._conn.execute(
                "INSERT OR IGNORE INTO permission_cards (id, turn_id, member_id, conversation_id, source, kind, service,"
                " tool, summary, reason, digest, always, language, state, created_at_ms, updated_at_ms, expires_at_ms,"
                " message, context_only, descriptor_change, explain)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?)",
                (card_id, turn_id, member_id, conversation_id, source, kind, service, tool, summary, reason, digest,
                 int(always), language, now, now, now + wait_ms if wait_ms else 0, json.dumps(fields),
                 int(context_only), int(descriptor_change), explain[:500]))
        return self.get(card_id)  # type: ignore[return-value]

    def expire_due(self) -> None:
        now = self._now_ms()
        with self._conn:
            self._conn.execute(
                "UPDATE permission_cards SET state='expired', updated_at_ms=? WHERE state='pending' AND (expires_at_ms>0 AND expires_at_ms<=?"
                " OR turn_id NOT IN (SELECT id FROM agent_turns WHERE status='confirm') AND source='ask')", (now, now))

    def get(self, card_id: str) -> PermissionCard | None:
        self.expire_due()
        row = self._conn.execute(f"SELECT {_COLUMNS} FROM permission_cards WHERE id=?", (card_id,)).fetchone()
        return None if row is None else _card(row)

    def views(self, turn_ids: Iterable[int]) -> dict[int, list[dict]]:
        return {turn_id: views for turn_id, cards in self.for_turns(turn_ids).items()
                if (views := [card.view() for card in cards if not card.context_only or card.leaves_a_line])}

    def for_turns(self, turn_ids: Iterable[int]) -> dict[int, list[PermissionCard]]:
        self.expire_due()
        ids = sorted({int(turn_id) for turn_id in turn_ids})
        found: dict[int, list[PermissionCard]] = {}
        for start in range(0, len(ids), 500):
            chunk = ids[start:start + 500]
            rows = self._conn.execute(
                f"SELECT {_COLUMNS} FROM permission_cards WHERE turn_id IN ({','.join('?' * len(chunk))})"
                " ORDER BY created_at_ms, rowid", chunk)
            for card in map(_card, rows):
                found.setdefault(card.turn_id, []).append(card)
        return found

    def move(self, card_id: str, to: str, *, persist=None, save_failed=False) -> PermissionCard | None:
        if to not in STATES or to == "pending":
            raise ValueError("not a state a card moves to")
        with self._conn:
            moved = self._conn.execute(
                "UPDATE permission_cards SET state=?, updated_at_ms=? WHERE id=? AND state='pending'",
                (to, self._now_ms(), card_id)).rowcount
            if moved and save_failed:
                self._conn.execute("UPDATE permission_cards SET message=json_set(message,'$.save_failed',json('true')) WHERE id=?", (card_id,))
            if moved and persist is not None:
                persist()
        return self.get(card_id) if moved else None

    def settle_turn(self, turn_id: int, to: str) -> list[PermissionCard]:
        with self._conn:
            ids = [row["id"] for row in self._conn.execute(
                "SELECT id FROM permission_cards WHERE turn_id=? AND state='pending'", (turn_id,))]
            for card_id in ids:
                self._conn.execute("UPDATE permission_cards SET state=?, updated_at_ms=? WHERE id=? AND state='pending'",
                                   (to, self._now_ms(), card_id))
        return [card for card in (self.get(card_id) for card_id in ids) if card is not None]


AT_A_CHAT = ("app", "connector", "voice")


def qualifies(*, source: str, quick: bool, nested: bool, scope: str) -> bool:
    return source in AT_A_CHAT and not quick and not nested and scope == "private"


AT_THIS_COMPUTER = ("voice", "overlay", "app")


def owner_screen(*, source: str, quick: bool, nested: bool) -> bool:
    return quick and not nested and source in AT_THIS_COMPUTER


def asked_here(ask) -> bool:
    return (ask.source in AT_THIS_COMPUTER and not ask.nested and ask.scope == "private" and not ask.background_owner
            and not ask.page_call and (ask.side is None or ask.side.typed))


class PermissionCards:
    def __init__(self, conn: sqlite3.Connection, computer: "ComputerRuns | None" = None, *,
                 notify: Callable[[str, dict], None] | None = None, now_ms: Callable[[], int] = wall_clock_ms) -> None:
        self.store = PermissionCardStore(conn, now_ms)
        self._conn, self._computer, self._notify = conn, computer, notify

    def register(self, router) -> None:
        router.register("integrations.card_allow", self._allow)
        router.register("integrations.card_always", self._always)
        router.register("integrations.card_deny", self._deny)

    def show(self, *, card_id: str, turn_id: int, member_id: int, conversation_id: int | None, source: str, kind: str,
             service: str, tool: str, summary: str, reason: str, digest: str, always: bool, language: str,
             wait_ms: int, message: dict[str, str] | None = None, context_only: bool = False,
             descriptor_change: bool = False, explain: str = "", facts: dict | None = None) -> PermissionCard:
        card = self.store.open(card_id=card_id, turn_id=turn_id, member_id=member_id, conversation_id=conversation_id,
                               source=source, kind=kind, service=service, tool=tool, summary=summary, reason=reason,
                               digest=digest, always=always, language=language, wait_ms=wait_ms, message=message,
                               context_only=context_only, descriptor_change=descriptor_change, explain=explain, facts=facts)
        self._changed(card)
        return card

    def answered(self, card_id: str, state: str, *, persist=None, save_failed=False) -> PermissionCard | None:
        moved = self.store.move(card_id, state, persist=persist, save_failed=save_failed)
        if moved is not None:
            self._changed(moved)
        return moved

    def views(self, turn_ids: Iterable[int]) -> dict[int, list[dict]]:
        return self.store.views(turn_ids)

    def settle(self, turn_id: int, state: str) -> None:
        for card in self.store.settle_turn(turn_id, state):
            self._changed(card)

    def get(self, card_id: str) -> PermissionCard | None:
        return self.store.get(card_id)

    def _card(self, params: dict) -> PermissionCard:
        card_id = params.get("id")
        card = self.store.get(card_id) if isinstance(card_id, str) and card_id else None
        if card is None or self._conn.execute("SELECT 1 FROM agent_turns WHERE id=?", (card.turn_id,)).fetchone() is None:
            raise invalid_params("There is no such card")
        digest = params.get("digest")
        if digest is not None and not isinstance(digest, str):
            raise invalid_params("digest must be text")
        return card

    async def _allow(self, params: dict) -> dict:
        return await self._answer(params, approved=True, always=False)

    async def _always(self, params: dict) -> dict:
        return await self._answer(params, approved=True, always=True)

    async def _deny(self, params: dict) -> dict:
        return await self._answer(params, approved=False, always=False)

    async def _answer(self, params: dict, *, approved: bool, always: bool) -> dict:
        card = self._card(params)
        digest = params.get("digest")
        if card.state != "pending" or card.source != "run":
            return {"card": card.view(), "answered": False}
        if (digest is not None and digest != card.digest) or (always and not card.always):
            return {"card": card.view(), "answered": False}
        run = None if self._computer is None else self._computer.for_question(card.id)
        if run is None:
            gone = self.store.move(card.id, "expired") or card
            self._changed(gone)
            return {"card": gone.view(), "answered": False}
        moved = self.store.move(card.id, "denied" if not approved else "always" if always else "allowed")
        if moved is None:
            return {"card": (self.store.get(card.id) or card).view(), "answered": False}
        if not run.answer(card.id, approved, always, card.digest):
            logger.warning("A permission card's run did not take its answer")
        self._changed(moved)
        return {"card": moved.view(), "answered": True}

    def _changed(self, card: PermissionCard) -> None:
        if self._notify is not None:
            self._notify("agent.turn", {"turn_id": card.turn_id, "member_id": card.member_id})


RUN_WAIT_MS = UNATTENDED_WAIT_MS
