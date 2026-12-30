from raphael_core.ui_words import ui_word, with_ui_words
import asyncio
import hashlib
import json
import logging
import re
import secrets
import sqlite3
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from ..clock import wall_clock_ms
from ..protocol import invalid_params
from ..worker import loop as worker_loop
from .effects import CURRENT_EFFECT_KEY, result_class
from ..worker.tool_results import CHECK_EXISTING_EFFECT, ResultClass
from .gate import ToolGate
from .history import AgentHistory
from .permissions import single_composio_call
from .plugins import PluginHub, PluginResult, PluginTool
from .policy import Action, Approval
from .safety import DENY, Proposed, call_scopes, narrow_scope

if TYPE_CHECKING:
    from .ledger import Ledger

logger = logging.getLogger(__name__)

LIMITS = {"to": 1000, "cc": 1000, "subject": 300, "body": 50_000}
STATES = ("draft", "sending", "sent", "failed", "discarded")
_SENDS = re.compile(r"(?:^|[^a-z])send(?:[^a-z]|$)", re.IGNORECASE)
_DRAFT = re.compile(r"draft", re.IGNORECASE)
RECIPIENT = ("to", "recipient_email")
CONNECTED_SENDERS = {"GMAIL_SEND_EMAIL": "email", "OUTLOOK_SEND_EMAIL": "email", "SLACK_SEND_MESSAGE": "slack"}
_ADDRESS = re.compile(r"[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+")
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_COLUMNS = ("kind, id, author_id, holder_id, conversation_id, turn_id, origin_turn_id, language, state, version, digest,"
            " send_via, to_addr, cc_addr, subject, body, offer_to, offer_state, error, sent_digest, created_at_ms,"
            " updated_at_ms, sent_at_ms")


DRAFT_FIRST_NOTE = (
    "Do not send this mail yourself. Write it with email_draft (mail) or slack_draft (Slack): the owner reviews it in this chat, edits it and sends it "
    "from the card, with the account you chose named in via. Then end your turn with one short sentence, and never say it was sent."
)


class DraftError(Exception):
    def __init__(self, kind: str, names: Iterable[str] = ()) -> None:
        super().__init__(kind)
        self.kind = kind
        self.names = list(names)


def is_mail_sender(tool: PluginTool) -> bool:
    if _DRAFT.search(tool.name) or not _SENDS.search(tool.name):
        return False
    props = tool.schema.get("properties") if isinstance(tool.schema, dict) else None
    if not isinstance(props, dict):
        return False
    text = lambda name: isinstance(props.get(name), dict) and props[name].get("type") == "string"  # noqa: E731
    return any(text(name) for name in RECIPIENT) and text("subject") and text("body")


def is_slack_sender(tool: PluginTool) -> bool:
    props = tool.schema.get('properties', {}) if isinstance(tool.schema, dict) else {}
    if not isinstance(props, dict):
        return False
    name = f'{tool.server} {tool.name}'.lower()
    return ('slack' in name and any(word in name for word in ('send', 'post_message', 'postmessage'))
            and not _DRAFT.search(tool.name) and all(isinstance(props.get(key), dict) and props[key].get('type') == 'string' for key in ('channel', 'text')))


@dataclass(frozen=True)
class Sender:
    key: str
    name: str
    kind: str
    tool: PluginTool
    slug: str = ""
    account: str = ""
    called: tuple[str, ...] = ()


def sends_message(tool: PluginTool, arguments: dict) -> str:
    call = single_composio_call(tool, arguments)
    if call is not None:
        return "" if call[1].get("attachment") else CONNECTED_SENDERS.get(call[0], "")
    if arguments.get("attachment") or arguments.get("attachments"):
        return ""
    return "email" if is_mail_sender(tool) else "slack" if is_slack_sender(tool) else ""


def slack_arguments(tool, to, body):
    if not to.strip() or not body.strip():
        raise DraftError('empty')
    return {'channel': to.strip(), 'text': body}


def draft_digest(send_via: str, to: str, cc: str, subject: str, body: str) -> str:
    text = json.dumps({"via": send_via, "to": to, "cc": cc, "subject": subject, "body": body},
                      ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _addresses(to: str, cc: str) -> tuple[list[str], list[str]]:
    recipients, copies = ([part for part in re.split(r"[,;\s]+", field.strip()) if part] for field in (to, cc))
    if not recipients or not all(_ADDRESS.fullmatch(part) for part in [*recipients, *copies]):
        raise DraftError("invalid_recipient")
    return recipients, copies


def mail_arguments(tool: PluginTool, to: str, cc: str, subject: str, body: str) -> dict[str, str]:
    props = tool.schema.get("properties", {})
    recipients, copies = _addresses(to, cc)
    arguments = {next(name for name in RECIPIENT if name in props): ", ".join(recipients), "subject": subject, "body": body}
    if copies:
        if "cc" not in props:
            raise DraftError("cc_unsupported")
        arguments["cc"] = ", ".join(copies)
    if not subject.strip() or not body.strip():
        raise DraftError("empty")
    return arguments


def connected_arguments(sender: Sender, to: str, cc: str, subject: str, body: str) -> dict[str, Any]:
    if sender.kind == "slack":
        channel = slack_arguments(sender.tool, to, body)["channel"]
        values: dict[str, Any] = {"channel": channel, "markdown_text": body}
    else:
        recipients, copies = _addresses(to, cc)
        if not subject.strip() or not body.strip():
            raise DraftError("empty")
        values = {"subject": subject, "body": body}
        if sender.slug == "GMAIL_SEND_EMAIL":
            values.update(recipient_email=recipients[0], **({"extra_recipients": recipients[1:]} if recipients[1:] else {}),
                          **({"cc": copies} if copies else {}))
        else:
            values.update(to=", ".join(recipients), **({"cc_emails": copies} if copies else {}))
    return {"tools": [{"tool_slug": sender.slug, "arguments": values, **({"account": sender.account} if sender.account else {})}]}


def send_arguments(sender: Sender, draft: "Draft") -> dict[str, Any]:
    if sender.slug:
        return connected_arguments(sender, draft.to, draft.cc, draft.subject, draft.body)
    if sender.kind == "slack":
        return slack_arguments(sender.tool, draft.to, draft.body)
    return mail_arguments(sender.tool, draft.to, draft.cc, draft.subject, draft.body)


def connected_failure(text: str) -> bool:
    try:
        reply = json.loads(text)
    except ValueError:
        return False
    if not isinstance(reply, dict):
        return False
    data = reply.get("data") if isinstance(reply.get("data"), dict) else {}
    results = data.get("results") if isinstance(data.get("results"), list) else []
    return (reply.get("successful") is False or bool(reply.get("error")) or bool(data.get("error_count"))
            or any(isinstance(item, dict) and item.get("error") for item in results))


def clean_field(name: str, value: Any) -> str:
    if not isinstance(value, str):
        raise invalid_params(f"{name} must be text")
    text = _CONTROL.sub("", value.replace("\r\n", "\n").replace("\r", "\n"))
    if name != "body":
        text = " ".join(text.split())
    else:
        text = text.strip("\n")
    if len(text) > LIMITS[name]:
        raise invalid_params(f"{name} is too long")
    return text


@dataclass(frozen=True)
class Draft:
    id: str
    author_id: int
    holder_id: int
    conversation_id: int | None
    turn_id: int
    origin_turn_id: int
    language: str
    state: str
    version: int
    digest: str
    send_via: str
    to: str
    cc: str
    subject: str
    body: str
    offer_to: int | None
    offer_state: str
    error: str
    sent_digest: str
    created_at_ms: int
    updated_at_ms: int
    sent_at_ms: int | None
    kind: str = "email"


def _draft(row: sqlite3.Row) -> Draft:
    return Draft(row["id"], row["author_id"], row["holder_id"], row["conversation_id"], row["turn_id"],
                 row["origin_turn_id"], row["language"], row["state"], row["version"], row["digest"], row["send_via"],
                 row["to_addr"], row["cc_addr"], row["subject"], row["body"], row["offer_to"], row["offer_state"],
                 row["error"], row["sent_digest"], row["created_at_ms"], row["updated_at_ms"], row["sent_at_ms"], row["kind"])


class DraftStore:
    def __init__(self, conn: sqlite3.Connection, now_ms: Callable[[], int] = wall_clock_ms) -> None:
        self._conn, self._now_ms = conn, now_ms
        with conn:
            conn.execute("UPDATE email_drafts SET state='failed', error=?, updated_at_ms=?"
                         " WHERE state='sending' OR state='failed' AND error='interrupted'", (ResultClass.OUTCOME_UNKNOWN, now_ms()))

    def create(self, *, author_id: int, turn_id: int, conversation_id: int | None, language: str, send_via: str, to: str,
               cc: str, subject: str, body: str, offer_to: int | None, kind: str = "email") -> Draft:
        draft_id, now = secrets.token_hex(8), self._now_ms()
        digest = draft_digest(send_via, to, cc, subject, body)
        with self._conn:
            self._conn.execute(
                "INSERT INTO email_drafts (id, author_id, holder_id, conversation_id, turn_id, origin_turn_id, language,"
                " state, version, digest, send_via, to_addr, cc_addr, subject, body, offer_to, offer_state, created_at_ms,"
                " updated_at_ms, kind) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (draft_id, author_id, author_id, conversation_id, turn_id, turn_id, language, digest, send_via, to, cc,
                 subject, body, offer_to, "pending" if offer_to is not None else "", now, now, kind))
            self._version(draft_id, 1, digest, send_via, to, cc, subject, body, by_owner=False)
        return self.get(draft_id)  # type: ignore[return-value]

    def _version(self, draft_id: str, version: int, digest: str, send_via: str, to: str, cc: str, subject: str, body: str,
                 *, by_owner: bool) -> None:
        self._conn.execute(
            "INSERT INTO email_draft_versions (draft_id, version, digest, send_via, to_addr, cc_addr, subject, body, by_owner,"
            " at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (draft_id, version, digest, send_via, to, cc, subject, body, int(by_owner), self._now_ms()))

    def get(self, draft_id: str) -> Draft | None:
        row = self._conn.execute(f"SELECT {_COLUMNS} FROM email_drafts WHERE id=?", (draft_id,)).fetchone()
        return None if row is None else _draft(row)

    def versions(self, draft_id: str) -> list[dict]:
        return [{"version": row["version"], "digest": row["digest"], "by_owner": bool(row["by_owner"])}
                for row in self._conn.execute("SELECT version, digest, by_owner FROM email_draft_versions WHERE draft_id=?"
                                              " ORDER BY version", (draft_id,))]

    def shown_in(self, turn_ids: Iterable[int]) -> dict[int, list[Draft]]:
        ids = sorted({int(turn_id) for turn_id in turn_ids})
        found: dict[int, list[Draft]] = {}
        for start in range(0, len(ids), 500):
            chunk = ids[start:start + 500]
            marks = ",".join("?" * len(chunk))
            rows = self._conn.execute(
                f"SELECT {_COLUMNS} FROM email_drafts WHERE turn_id IN ({marks}) OR origin_turn_id IN ({marks})"
                " ORDER BY created_at_ms, rowid", [*chunk, *chunk])
            wanted = set(chunk)
            for draft in map(_draft, rows):
                for turn_id in {draft.turn_id, draft.origin_turn_id} & wanted:
                    found.setdefault(turn_id, []).append(draft)
        return found

    def open_in_chat(self, holder_id: int, conversation_id: int | None, kind: str | None = None, chat_id=None) -> Draft | None:
        place = ("turn_id IN (SELECT turn_id FROM agent_side_chat WHERE chat_id=?)" if chat_id else
                 "NOT EXISTS (SELECT 1 FROM agent_turns WHERE id=email_drafts.turn_id AND (scope='room' OR source='panel'))")
        row = self._conn.execute(
            f"SELECT {_COLUMNS} FROM email_drafts WHERE holder_id=? AND conversation_id IS ? AND state='draft'"
            " AND (? IS NULL OR kind=?)"
            f" AND {place} ORDER BY created_at_ms DESC, rowid DESC LIMIT 1",
            (holder_id, conversation_id, kind, kind, *([chat_id] if chat_id else []))).fetchone()
        return None if row is None else _draft(row)

    def open_in_room(self, holder_id: int, room_id: int, thread_id: int | None) -> Draft | None:
        row = self._conn.execute(
            f"SELECT {_COLUMNS} FROM email_drafts WHERE holder_id=? AND conversation_id IS NULL AND state='draft'"
            " AND turn_id IN (SELECT id FROM agent_turns WHERE scope='room' AND room_id=? AND thread_id IS ?)"
            " ORDER BY created_at_ms DESC, rowid DESC LIMIT 1", (holder_id, room_id, thread_id)).fetchone()
        return None if row is None else _draft(row)

    def revise(self, draft: Draft, *, send_via: str, to: str, cc: str, subject: str, body: str, by_owner: bool,
               base_digest: str | None = None, turn_id: int | None = None, offer_to: int | None = None) -> Draft | None:
        digest = draft_digest(send_via, to, cc, subject, body)
        version, now = draft.version + 1, self._now_ms()
        with self._conn:
            moved = self._conn.execute(
                "UPDATE email_drafts SET version=?, digest=?, send_via=?, to_addr=?, cc_addr=?, subject=?, body=?, state='draft',"
                " error='', updated_at_ms=?, turn_id=COALESCE(?, turn_id), offer_to=COALESCE(?, offer_to),"
                " offer_state=CASE WHEN ? IS NULL THEN offer_state ELSE 'pending' END"
                " WHERE id=? AND digest=? AND state IN ('draft','failed')",
                (version, digest, send_via, to, cc, subject, body, now, turn_id, offer_to, offer_to, draft.id,
                 draft.digest if base_digest is None else base_digest)).rowcount
            if not moved:
                return None
            self._version(draft.id, version, digest, send_via, to, cc, subject, body, by_owner=by_owner)
        return self.get(draft.id)

    def claim_send(self, draft_id: str, digest: str) -> bool:
        with self._conn:
            return self._conn.execute(
                "UPDATE email_drafts SET state='sending', error='', updated_at_ms=? WHERE id=? AND digest=? AND state='draft'",
                (self._now_ms(), draft_id, digest)).rowcount > 0

    def release(self, draft_id: str, error: str) -> None:
        with self._conn:
            self._conn.execute("UPDATE email_drafts SET state='draft', error=?, updated_at_ms=? WHERE id=? AND state='sending'",
                               (error, self._now_ms(), draft_id))

    def finish(self, draft_id: str, digest: str, *, ok: bool, error: str = "") -> None:
        now = self._now_ms()
        with self._conn:
            if ok:
                self._conn.execute("UPDATE email_drafts SET state='sent', error='', sent_digest=?, sent_at_ms=?, updated_at_ms=?"
                                   " WHERE id=? AND state='sending'", (digest, now, now, draft_id))
            else:
                self._conn.execute("UPDATE email_drafts SET state='failed', error=?, updated_at_ms=? WHERE id=? AND state='sending'",
                                   (error, now, draft_id))

    def discard(self, draft_id: str) -> bool:
        with self._conn:
            return self._conn.execute(
                "UPDATE email_drafts SET state='discarded', updated_at_ms=? WHERE id=? AND state IN ('draft','failed')",
                (self._now_ms(), draft_id)).rowcount > 0

    def answer_offer(self, draft_id: str, accept: bool, *, turn_id: int | None, conversation_id: int | None) -> bool:
        now = self._now_ms()
        with self._conn:
            if accept:
                return self._conn.execute(
                    "UPDATE email_drafts SET holder_id=offer_to, turn_id=?, conversation_id=?, offer_state='', updated_at_ms=?"
                    " WHERE id=? AND offer_state='pending' AND state='draft'", (turn_id, conversation_id, now, draft_id)).rowcount > 0
            return self._conn.execute(
                "UPDATE email_drafts SET offer_state='declined', updated_at_ms=? WHERE id=? AND offer_state='pending'",
                (now, draft_id)).rowcount > 0


class EmailDrafts:
    def __init__(self, conn: sqlite3.Connection, plugins: PluginHub | None, gate: ToolGate, *,
                 notify: Callable[[str, dict], None] | None = None, now_ms: Callable[[], int] = wall_clock_ms) -> None:
        from .conversations import Conversations

        self.store = DraftStore(conn, now_ms)
        self._conn, self._plugins, self._gate, self._notify, self._now_ms = conn, plugins, gate, notify, now_ms
        self._history = AgentHistory(conn, now_ms)
        self._conversations = Conversations(conn, now_ms)
        self.approve: Callable[[Action, int, str], Approval] | None = None
        self.ledger: Callable[[], "Ledger"] | None = None
        self.names: Callable[[int], str] = lambda member_id: ""
        self.colleague: Callable[[str], int | None] = lambda name: None

    def register(self, router) -> None:
        router.register("integrations.draft_save", self._save)
        router.register("integrations.draft_send", self._send)
        router.register("integrations.draft_discard", self._discard)
        router.register("integrations.draft_handover", self._handover)

    def senders(self, kind: str | None = None) -> list[Sender]:
        if self._plugins is None:
            return []
        found = []
        try:
            for tool in self._plugins.offered():
                if is_mail_sender(tool):
                    found.append(Sender(tool.key, tool.server, "email", tool))
                elif is_slack_sender(tool):
                    found.append(Sender(tool.key, tool.server, "slack", tool))
                elif tool.name == "COMPOSIO_MULTI_EXECUTE_TOOL":
                    found.extend(self._connected_senders(tool))
        except Exception as exc:
            logger.warning("Could not list the tools that send mail: %s", type(exc).__name__)
            return []
        return sorted((sender for sender in found if kind in (None, sender.kind)),
                      key=lambda sender: (sender.name.casefold() != "gmail", sender.name.casefold(), sender.tool.name))

    def _connected_senders(self, tool: PluginTool) -> Iterable[Sender]:
        managed = getattr(self._plugins, "managed", None)
        for entry in managed.store.connectors.values() if managed is not None else ():
            if entry.kind != "composio" or entry.draft_only:
                continue
            accounts = [account for account in entry.accounts if account["status"] == "ACTIVE"]
            name = entry.name or entry.id.removeprefix("composio:").replace("_", " ").title()
            for slug in CONNECTED_SENDERS.keys() & set(managed.ready_tools_of(entry)):
                for account in accounts:
                    several = len(accounts) > 1
                    called = [account[key] for key in ("label", "display_name", "alias", "id") if account.get(key)]
                    yield Sender(f"{tool.key}#{slug}@{account['id']}", f"{name} ({called[0]})" if several else name,
                                 CONNECTED_SENDERS[slug], tool, slug, account["id"] if several else "",
                                 tuple(form.casefold() for each in called for form in (each, f"{name} ({each})")))

    def sender(self, key: str, kind: str | None = None) -> Sender | None:
        return next((sender for sender in self.senders(kind) if sender.key == key), None)

    def _named(self, via: str | None, kind: str) -> list[Sender]:
        wanted = (via or "").strip().casefold()
        return [sender for sender in self.senders(kind) if wanted and (
            wanted in (sender.key.casefold(), sender.name.casefold(), sender.tool.server.casefold(), sender.tool.name.casefold())
            or sender.key.casefold().startswith(f"mcp:{wanted}/") or sender.name.casefold().startswith(f"{wanted} (")
            or wanted in sender.called)]

    def choose_sender(self, via: str | None, kind: str = "email") -> str:
        found = self._named(via, kind) or self.senders(kind)
        if found and found[0].account and len(found) > 1:
            names = [sender.name for sender in found]
            raise DraftError("several_accounts", [name if names.count(name) == 1 else sender.account for name, sender in zip(names, found)])
        return found[0].key if found else ""

    def write(self, *, author_id: int, turn_id: int, conversation_id: int | None, language: str, to: str, cc: str, subject: str,
              body: str, via: str | None, hand_to: str | None, revise: bool, kind: str = "email") -> tuple[Draft, str]:
        origin = self._history.get(turn_id)
        if kind not in ('email', 'slack') or (kind == 'slack' and (origin is None or not origin.owner_chat)):
            raise DraftError('private_chat_only')
        offer = None
        if hand_to:
            offer = self.colleague(hand_to)
            if offer is None or offer == author_id:
                raise DraftError("unknown_member")
        existing = None
        if revise:
            existing = (self.store.open_in_room(author_id, origin.room_id, origin.thread_id)
                        if origin is not None and origin.scope == "room"
                        else self.store.open_in_chat(author_id, conversation_id, kind, origin.chat_id if origin else None))
        draft = None
        if existing is not None and (existing.author_id != author_id or existing.kind != kind):
            existing = None
        kept = existing is not None and existing.send_via and not self._named(via, kind)
        send_via = existing.send_via if kept else self.choose_sender(via, kind)
        if existing is not None:
            draft = self.store.revise(existing, send_via=send_via, to=to, cc=cc, subject=subject, body=body,
                                      by_owner=False, turn_id=turn_id, offer_to=offer)
        if draft is None:
            draft = self.store.create(author_id=author_id, turn_id=turn_id, conversation_id=conversation_id, language=language,
                                      send_via=send_via, to=to, cc=cc, subject=subject, body=body, offer_to=offer, kind=kind)
        self._changed(draft)
        return draft, self.names(offer) if offer is not None and draft.offer_state == "pending" else ""

    def views(self, turn_ids: Iterable[int]) -> dict[int, list[dict]]:
        found = self.store.shown_in(turn_ids)
        if not found:
            return {}
        senders = self.senders()
        shown: dict[int, list[dict]] = {}
        for turn_id, drafts in found.items():
            for draft in drafts:
                if draft.turn_id == turn_id:
                    shown.setdefault(turn_id, []).append(self._card(draft, senders))
                elif draft.holder_id != draft.author_id:
                    shown.setdefault(turn_id, []).append({
                        "id": draft.id, "mode": "handed", "state": draft.state, "holder_id": draft.holder_id,
                        "holder_name": self.names(draft.holder_id)})
        return shown

    def _card(self, draft: Draft, found: list[Sender]) -> dict:
        senders = [{"key": sender.key, "name": sender.name} for sender in found if sender.kind == draft.kind]
        names = {sender["key"]: sender["name"] for sender in senders}
        offer = None
        if draft.offer_state == "pending" and draft.offer_to is not None:
            offer = {"member_id": draft.offer_to, "name": self.names(draft.offer_to)}
        author = self.names(draft.author_id) if draft.holder_id != draft.author_id else ""
        return {"kind": draft.kind, "id": draft.id, "mode": "card", "state": draft.state, "version": draft.version, "digest": draft.digest,
                "from": {"key": draft.send_via, "name": names.get(draft.send_via, "")}, "senders": senders, "to": draft.to,
                "cc": draft.cc, "subject": draft.subject, "body": draft.body, "offer": offer,
                "error": draft.error or None, "holder_id": draft.holder_id, "author_name": author}

    def _of(self, params: dict) -> Draft:
        draft_id = params.get("id")
        draft = self.store.get(draft_id) if isinstance(draft_id, str) and draft_id else None
        if draft is None or self._conn.execute("SELECT 1 FROM agent_turns WHERE id=?", (draft.turn_id,)).fetchone() is None:
            raise invalid_params("There is no such draft")
        origin = self._history.get(draft.turn_id)
        if draft.kind == 'slack' and not origin.owner_chat:
            raise invalid_params('Slack drafts require a private conversation')
        return draft

    def _view(self, draft_id: str) -> dict | None:
        draft = self.store.get(draft_id)
        return None if draft is None else self._card(draft, self.senders())

    async def _save(self, params: dict) -> dict:
        draft = self._of(params)
        base = params.get("digest")
        if not isinstance(base, str):
            raise invalid_params("digest must be text")
        fields = {name: clean_field(name, params[name]) if name in params else getattr(draft, name)
                  for name in ("to", "cc", "subject", "body")}
        via = params.get("via", draft.send_via)
        if not isinstance(via, str) or (via and via != draft.send_via and self.sender(via, draft.kind) is None):
            raise invalid_params("via must send this draft's message type")
        if draft.state not in ("draft", "failed") or base != draft.digest:
            return {"draft": self._view(draft.id), "saved": False}
        unchanged = fields == {"to": draft.to, "cc": draft.cc, "subject": draft.subject, "body": draft.body} and via == draft.send_via
        if unchanged:
            return {"draft": self._view(draft.id), "saved": False}
        revised = self.store.revise(draft, send_via=via, by_owner=True, base_digest=base, **fields)
        if revised is not None:
            self._changed(revised)
        return {"draft": self._view(draft.id), "saved": revised is not None}

    async def _discard(self, params: dict) -> dict:
        draft = self._of(params)
        done = self.store.discard(draft.id)
        if done:
            self._changed(self.store.get(draft.id) or draft)
        return {"draft": self._view(draft.id), "discarded": done}

    async def _handover(self, params: dict) -> dict:
        draft = self._of(params)
        choice = params.get("choice")
        if choice not in ("yes", "no"):
            raise invalid_params("choice must be yes or no")
        if draft.offer_state != "pending" or draft.offer_to is None or draft.state != "draft":
            return {"draft": self._view(draft.id), "handed": False}
        if choice == "no":
            done = self.store.answer_offer(draft.id, False, turn_id=None, conversation_id=None)
            self._changed(self.store.get(draft.id) or draft)
            return {"draft": self._view(draft.id), "handed": False, "declined": done}
        colleague = draft.offer_to
        conversation = self._conversations.main(colleague)
        subject = draft.subject or ""
        turn_id = self._history.add(
            session_id=f"draft-{draft.id}-{draft.version}", question="", route="draft", prefix="",
            text=_RECEIVED[draft.language if draft.language in _RECEIVED else "en"].format(
                name=self.names(draft.author_id), subject=subject),
            status="done", source="draft", member_id=colleague, conversation_id=conversation)
        if not self.store.answer_offer(draft.id, True, turn_id=turn_id, conversation_id=conversation):
            self._history.delete(turn_id)
            return {"draft": self._view(draft.id), "handed": False}
        moved = self.store.get(draft.id)
        assert moved is not None
        self._changed(moved)
        self._notify_turn(draft.origin_turn_id, draft.author_id)
        return {"draft": self._view(draft.id), "handed": True}

    async def _send(self, params: dict, *, phone=False) -> dict:
        draft = self._of(params)
        digest = params.get("digest")
        if not isinstance(digest, str):
            raise invalid_params("digest must be text")
        retry_version = params.get("retry_version")
        if retry_version is not None:
            if (type(retry_version) is not int or retry_version != draft.version or draft.state != "failed"
                    or digest != draft.digest or draft.error == ResultClass.OUTCOME_UNKNOWN):
                return {"draft": self._view(draft.id), "sent": False}
            draft = self.store.revise(draft, send_via=draft.send_via, to=draft.to, cc=draft.cc,
                                      subject=draft.subject, body=draft.body, by_owner=True, base_digest=digest)
            if draft is None:
                return {"draft": self._view(params["id"]), "sent": False}
        if digest != draft.digest or draft.state != "draft":
            return {"draft": self._view(draft.id), "sent": False}
        sender = self.sender(draft.send_via, draft.kind)
        if sender is None:
            return await self._refused(draft, "no_sender")
        tool = sender.tool
        try:
            arguments = send_arguments(sender, draft)
        except DraftError as error:
            return await self._refused(draft, error.kind)
        if not self.store.claim_send(draft.id, digest):
            return {"draft": self._view(draft.id), "sent": False}
        self._changed(self.store.get(draft.id) or draft)
        language = draft.language
        ledger = self.ledger() if self.ledger is not None else None
        screening = await self._gate.screen(
            Proposed(tool.key, call_scopes(tool.key, arguments), (narrow_scope(tool.key),), frozenset({"send"})),
            language=language, ledger=ledger)
        if screening.verdict == DENY:
            self._gate.record_unrun(tool.key, outcome="blocked")
            self.store.release(draft.id, "forbidden")
            self._changed(self.store.get(draft.id) or draft)
            return {"draft": self._view(draft.id), "sent": False}
        change = await self._gate.descriptor_change(tool.key)
        if phone and change is not None:
            self.store.release(draft.id, "descriptor_changed")
            self._changed(self.store.get(draft.id) or draft)
            return {"draft": self._view(draft.id), "sent": False}
        action = Action(tool.key, arguments) if change is None else Action(
            tool.key, arguments, change.fingerprint, descriptor_approval=True, descriptor_shape=change.shape,
            descriptor_seen=False)
        assert self.approve is not None, "the agent gives the drafts the door of the gate"
        approval = self.approve(action, draft.turn_id, language)
        from ..integrations.client import MCP_DISPATCH_STATE, McpDispatchState

        token = CURRENT_EFFECT_KEY.set(f"draft:{draft.id}:{draft.version}")
        dispatch = McpDispatchState()
        dispatch_token = MCP_DISPATCH_STATE.set(dispatch)
        try:
            async with asyncio.timeout(worker_loop.TOOL_DEADLINE_S):
                result = await self._gate.call_plugin(tool.key, arguments, approval=approval, action=action)
        except TimeoutError:
            terminal = result_class(False, "timeout", writes=dispatch.sent is not False)
            result = PluginResult(False, "timeout", result_class=terminal)
        except asyncio.CancelledError:
            error = "cancelled" if dispatch.sent is False else ResultClass.OUTCOME_UNKNOWN
            self.store.finish(draft.id, digest, ok=False, error=error)
            self._changed(self.store.get(draft.id) or draft)
            raise
        finally:
            MCP_DISPATCH_STATE.reset(dispatch_token)
            CURRENT_EFFECT_KEY.reset(token)
        if sender.slug and result.ok and connected_failure(result.text):
            result = PluginResult(False, "tool_error", result.text, result_class=ResultClass.FAILED_BEFORE_EFFECT)
        terminal = result_class(result.ok, result.kind, writes=True, explicit=result.result_class)
        error = ResultClass.OUTCOME_UNKNOWN if terminal in CHECK_EXISTING_EFFECT else result.kind or "error"
        self.store.finish(draft.id, digest, ok=result.ok, error="" if result.ok else error)
        after = self.store.get(draft.id) or draft
        self._changed(after)
        return {"draft": self._view(draft.id), "sent": result.ok}

    async def _refused(self, draft: Draft, kind: str) -> dict:
        with self._conn:
            self._conn.execute("UPDATE email_drafts SET error=?, updated_at_ms=? WHERE id=? AND state='draft'",
                               (kind, self._now_ms(), draft.id))
        self._changed(self.store.get(draft.id) or draft)
        return {"draft": self._view(draft.id), "sent": False}

    def _changed(self, draft: Draft) -> None:
        self._notify_turn(draft.turn_id, draft.holder_id)
        if draft.origin_turn_id != draft.turn_id:
            self._notify_turn(draft.origin_turn_id, draft.author_id)

    def _notify_turn(self, turn_id: int, member_id: int) -> None:
        if self._notify is not None:
            self._notify("agent.turn", {"turn_id": turn_id, "member_id": member_id})


_RECEIVED: Mapping[str, str] = with_ui_words({
    "zh-TW": "{name}把一封郵件草稿「{subject}」交給你，等使用者編輯後寄出。",
    "en": "{name} handed you an email draft, \"{subject}\", for the owner to edit and send.",
    "ja": "{name}からメールの下書き「{subject}」が届きました。オーナーが編集して送信します。",
})
